import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { actionError, desk, type TerminalEvent, type TerminalInfo } from '@/api/desk'

import { sessionsRequest, type TerminalChannel } from './terminal'
import { Button } from '@/components/ui/button'

const mobileKeys = [
  ['Esc', '退出键', '\x1b'], ['Tab', '制表键', '\t'], ['Ctrl+C', '中断（Ctrl+C）', '\x03'],
  ['Ctrl+D', '文件结束符（Ctrl+D）', '\x04'], ['↑', '方向上', '\x1b[A'], ['↓', '方向下', '\x1b[B'],
  ['←', '方向左', '\x1b[D'], ['→', '方向右', '\x1b[C'], ['Enter', '回车', '\r'],
] as const

export default function TerminalView({ session, channel }: { session: TerminalInfo; channel: TerminalChannel }) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef<Terminal | null>(null)
  const [error, setError] = useState('')
  const id = session.id

  useEffect(() => {
    const node = host.current
    if (!node || !desk) return
    const api = desk
    const terminal = new Terminal({
      fontFamily: '"SF Mono", Menlo, Consolas, monospace', fontSize: 12, scrollback: 5000,
      cursorBlink: true, theme: { background: '#141a20', foreground: '#e5edf3' },
      disableStdin: true,
    })
    current.current = terminal
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(node)
    terminal.textarea?.setAttribute('aria-label', '终端输入')
    const fit = () => { if (node.clientHeight && node.clientWidth) addon.fit() }
    const resize = new ResizeObserver(fit)
    resize.observe(node)
    let active = true
    let lastSequence = 0
    let pending: Extract<TerminalEvent, { type: 'data' }>[] | undefined = []
    let screenTimer: ReturnType<typeof setTimeout> | undefined

    const push = (event: Extract<TerminalEvent, { type: 'data' }>) => {
      if (event.sequence <= lastSequence) return
      lastSequence = event.sequence
      terminal.write(event.data)
    }
    const unlisten = api.on(channel, (event) => {
      if (event.type !== 'data' || event.id !== id) return
      if (pending) pending.push(event)
      else push(event)
    })
    void sessionsRequest(channel).then((sessions) => {
      if (!active) return
      const initial = sessions.find((item) => item.id === id)
      lastSequence = initial?.sequence || 0
      if (initial?.output) terminal.write(initial.output)
      pending?.forEach(push)
      pending = undefined
    }).catch((error) => {
      if (!active) return
      pending?.forEach(push)
      pending = undefined
      setError(actionError(error, '无法读取终端历史。'))
    })
    const showError = (error: unknown) => { if (active) setError(actionError(error, '无法操作终端。')) }
    terminal.onData((text) => { void api[`${channel}-input`](id, text).catch(showError) })
    terminal.onResize(({ cols, rows }) => { void api[`${channel}-resize`](id, cols, rows).catch(showError) })
    if (channel === 'agent-terminal') terminal.onWriteParsed(() => {
      clearTimeout(screenTimer)
      screenTimer = setTimeout(() => {
        const buffer = terminal.buffer.active
        const lines = Array.from({ length: terminal.rows }, (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) || '')
        void api['agent-terminal-screen'](id, lines.join('\n').slice(-30000)).catch(() => {})
      }, 120)
    })
    terminal.attachCustomKeyEventHandler((event) => {
      const shortcut = event.metaKey || (event.ctrlKey && event.shiftKey)
      const key = event.key.toLowerCase()
      if (event.type !== 'keydown' || !shortcut || !['c', 'v'].includes(key)) return true
      if (key === 'c' && !terminal.hasSelection()) return true
      event.preventDefault()
      if (key === 'c') void api.copy(terminal.getSelection()).catch(showError)
      else if (!terminal.options.disableStdin) void api['clipboard-text']().then((value) => { if (active) terminal.paste(value) }).catch(showError)
      return false
    })
    fit()
    return () => {
      active = false
      clearTimeout(screenTimer)
      resize.disconnect()
      unlisten()
      current.current = null
      terminal.dispose()
    }
  }, [id, channel])

  useEffect(() => {
    if (current.current) current.current.options.disableStdin = session.state !== 'ready'
  }, [id, session.state])

  return <div className="terminal-view">
    <div className="terminal-host" ref={host} />
    {desk?.isMobileWeb && <div className="mobile-terminal-keys" role="group" aria-label="终端快捷键">
      {mobileKeys.map(([label, title, bytes]) => <Button key={label} type="button" size="sm" variant="outline"
        disabled={session.state !== 'ready'} aria-label={title} onPointerDown={event => event.preventDefault()}
        onClick={() => void desk?.[channel + '-input' as 'terminal-input' | 'agent-terminal-input'](id, bytes)
          .catch(reason => setError(actionError(reason, '无法发送终端快捷键。')))}>{label}</Button>)}
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>
}
