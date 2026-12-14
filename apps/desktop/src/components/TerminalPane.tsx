import React, { useEffect, useRef } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { ipc, isTauriRuntime } from '@/lib/ipc'

interface TerminalPaneProps {
  sessionId: string
  agentId: string
  worktreePath: string
  branch: string
  model: string | null
  active: boolean
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  sessionId,
  agentId,
  worktreePath,
  branch,
  model,
  active,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    if (!hostRef.current) return
    const term = new XTerm({
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.38,
      cursorBlink: true,
      theme: {
        background: '#0b0b0c',
        foreground: '#d6d6da',
        cursor: '#4b71fd',
        selectionBackground: 'rgba(75, 113, 253, 0.28)',
        black: '#18181c',
        red: '#e5484d',
        green: '#3fb67c',
        yellow: '#d9a23a',
        blue: '#4b71fd',
        magenta: '#8b7bff',
        cyan: '#38bdf8',
        white: '#ededee',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(hostRef.current)
    fit.fit()

    termRef.current = term
    fitRef.current = fit

    if (!isTauriRuntime()) {
      term.writeln(`\x1b[38;2;143;168;255m[CodeDeck PTY]\x1b[0m Agent: \x1b[1m${agentId}\x1b[0m · Branch: \x1b[32m${branch}\x1b[0m`)
      term.writeln(`\x1b[90mWorktree: ${worktreePath}\x1b[0m`)
      term.writeln(`\x1b[90mLocal Proxy: http://127.0.0.1:16660/s/${sessionId.slice(0, 8)} (Model: ${model || 'default'} · Smart Tier Routing ON)\x1b[0m`)
      term.writeln('')
      term.write(`\x1b[32m❯\x1b[0m ${agentId} `)
    }

    const onData = term.onData((data) => {
      if (isTauriRuntime()) {
        void ipc.writePtyInput(sessionId, data)
      } else {
        if (data === '\r') {
          term.writeln('')
          term.write(`\x1b[32m❯\x1b[0m `)
        } else {
          term.write(data)
        }
      }
    })

    let unlisten: (() => void) | null = null
    void ipc
      .listenEvent<{ sessionId: string; data: string }>('pty:output', (payload) => {
        if (payload.sessionId === sessionId) {
          term.write(payload.data)
        }
      })
      .then((fn) => {
        unlisten = fn
      })

    const ro = new ResizeObserver(() => {
      try {
        fit.fit()
        if (isTauriRuntime()) {
          void ipc.resizePty(sessionId, term.cols, term.rows)
        }
      } catch {
        // ignore resize race on unmount
      }
    })
    ro.observe(hostRef.current)

    return () => {
      ro.disconnect()
      onData.dispose()
      if (unlisten) unlisten()
      term.dispose()
    }
  }, [sessionId, agentId, worktreePath, branch, model])

  useEffect(() => {
    if (active && fitRef.current && termRef.current) {
      try {
        fitRef.current.fit()
        termRef.current.focus()
      } catch {
        // noop
      }
    }
  }, [active])

  return (
    <div
      ref={hostRef}
      className="w-full h-full"
      style={{
        display: active ? 'block' : 'none',
        background: 'var(--code-bg)',
      }}
    />
  )
}
