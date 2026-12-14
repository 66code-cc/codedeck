import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const adaptersRoot = join(root, 'registry', 'adapters')
const tiers = ['tier1-cli', 'tier2-gui']
const requiredKeys = [
  'id',
  'name',
  'vendor',
  'tier',
  'category',
  'description',
  'descriptionEn',
  'homepage',
  'install',
  'config',
  'session',
  'assets',
  'supportsEmbeddedPty',
  'supportsWorktree',
  'supportsCustomBaseUrl',
]

const seenIds = new Set()
const compiled = []
let errors = 0

for (const tier of tiers) {
  const dir = join(adaptersRoot, tier)
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  for (const file of files) {
    const full = join(dir, file)
    try {
      const data = JSON.parse(readFileSync(full, 'utf8'))
      for (const k of requiredKeys) {
        if (!(k in data)) {
          console.error(`[FAIL] ${tier}/${file}: missing required key "${k}"`)
          errors++
        }
      }
      if (data.tier !== tier) {
        console.error(`[FAIL] ${tier}/${file}: tier "${data.tier}" mismatches folder "${tier}"`)
        errors++
      }
      if (seenIds.has(data.id)) {
        console.error(`[FAIL] duplicate adapter id "${data.id}"`)
        errors++
      }
      seenIds.add(data.id)
      compiled.push(data)
    } catch (err) {
      console.error(`[FAIL] ${tier}/${file}: invalid JSON - ${err.message}`)
      errors++
    }
  }
}

if (errors > 0) {
  process.exit(1)
}

const outPath = join(adaptersRoot, 'index.json')
writeFileSync(outPath, JSON.stringify(compiled, null, 2) + '\n', 'utf8')
console.log(`[OK] Validated ${compiled.length} agent adapters (${compiled.filter((a) => a.tier === 'tier1-cli').length} Tier-1 CLI + ${compiled.filter((a) => a.tier === 'tier2-gui').length} Tier-2 GUI) -> ${outPath}`)
