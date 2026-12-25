import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import worker from './worker.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8095)
const HOST = process.env.HOST || '0.0.0.0'
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'))
const DB_PATH = path.join(DATA_DIR, 'plaza.sqlite')
const BUNDLES_DIR = path.join(DATA_DIR, 'bundles')
const MIGRATIONS_DIR = path.resolve(process.env.MIGRATIONS_DIR || path.join(__dirname, 'migrations'))
const AUTH_API_BASE = (process.env.AUTH_API_BASE || 'http://sub2api:8080').replace(/\/$/, '')

fs.mkdirSync(BUNDLES_DIR, { recursive: true })

const sqlite = new DatabaseSync(DB_PATH)
sqlite.exec('PRAGMA journal_mode = WAL;')
sqlite.exec('PRAGMA busy_timeout = 5000;')
sqlite.exec('PRAGMA foreign_keys = ON;')

// Run ordered SQL migrations idempotently
const migrationFiles = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
for (const file of migrationFiles) {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
  sqlite.exec(sql)
}

function toPlainObject(row) {
  if (row === undefined || row === null) return null
  return Object.assign({}, row)
}

// Minimal Cloudflare D1-compatible adapter backed by Node 24 built-in node:sqlite
const d1Adapter = {
  prepare(sql) {
    const runWith = (params) => {
      const stmt = sqlite.prepare(sql)
      return {
        async all() {
          const rows = stmt.all(...params).map(toPlainObject)
          return { results: rows, success: true, meta: {} }
        },
        async first() {
          const row = stmt.get(...params)
          return toPlainObject(row)
        },
        async run() {
          const info = stmt.run(...params)
          return { success: true, meta: { changes: Number(info.changes || 0) } }
        },
      }
    }
    return {
      bind(...params) {
        return runWith(params)
      },
      all() {
        return runWith([]).all()
      },
      first() {
        return runWith([]).first()
      },
      run() {
        return runWith([]).run()
      },
    }
  },
}

// Minimal Cloudflare R2-compatible local filesystem store with path traversal guard
const bundlesRoot = path.resolve(BUNDLES_DIR)
const r2Adapter = {
  async put(key, value) {
    const cleanKey = String(key || '').replace(/^\/+/, '')
    const dest = path.resolve(bundlesRoot, cleanKey)
    if (!dest.startsWith(bundlesRoot + path.sep)) {
      throw new Error('Invalid bundle key')
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (typeof value === 'string') {
      fs.writeFileSync(dest, value, 'utf8')
    } else if (value instanceof ArrayBuffer) {
      fs.writeFileSync(dest, Buffer.from(value))
    } else if (ArrayBuffer.isView(value)) {
      fs.writeFileSync(dest, Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    } else {
      fs.writeFileSync(dest, String(value ?? ''), 'utf8')
    }
    return { key: cleanKey }
  },
  async get(key) {
    const cleanKey = String(key || '').replace(/^\/+/, '')
    const dest = path.resolve(bundlesRoot, cleanKey)
    if (!dest.startsWith(bundlesRoot + path.sep) || !fs.existsSync(dest)) return null
    const buf = fs.readFileSync(dest)
    return {
      async text() {
        return buf.toString('utf8')
      },
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      },
    }
  },
}

const env = {
  DB: d1Adapter,
  BUNDLES: r2Adapter,
  AUTH_API_BASE,
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  FEEDBACK_WEBHOOK_URL: process.env.FEEDBACK_WEBHOOK_URL || '',
}

const MAX_BODY_BYTES = 2 * 1024 * 1024

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  try {
    const url = `http://${req.headers.host || 'localhost'}${req.url || '/'}`
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item)
      } else if (v !== undefined) {
        headers.set(k, v)
      }
    }
    const method = req.method || 'GET'
    const hasBody = method !== 'GET' && method !== 'HEAD'
    const body = hasBody ? await readRequestBody(req) : undefined
    const webReq = new Request(url, {
      method,
      headers,
      body: hasBody && body && body.length > 0 ? body : undefined,
    })

    const webRes = await worker.fetch(webReq, env)
    res.statusCode = webRes.status
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value)
    })
    const outBuf = Buffer.from(await webRes.arrayBuffer())
    res.end(outBuf)
  } catch (err) {
    console.error('[codedeck-plaza] request error:', err)
    res.statusCode = 500
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify({ error: 'internal server error' }))
  }
})

// Periodic catalog heartbeat (mirrors Cloudflare Cron 0 */6 * * *)
setInterval(() => {
  if (typeof worker.scheduled === 'function') {
    const pending = []
    worker
      .scheduled({}, env, { waitUntil: (p) => pending.push(p) })
      .then(() => Promise.allSettled(pending))
      .catch((err) => console.error('[codedeck-plaza] scheduled error:', err))
  }
}, 6 * 60 * 60 * 1000).unref()

server.listen(PORT, HOST, () => {
  console.log(`[codedeck-plaza] listening on http://${HOST}:${PORT} (db=${DB_PATH}, auth=${AUTH_API_BASE})`)
})
