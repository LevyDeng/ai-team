import { useEffect, useRef, useState } from 'react'
import { Terminal, type IDisposable } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { Check, Copy } from 'lucide-react'
// @ts-expect-error Untyped shared UMD module.
import pathLinks from '../../../../path-links.js'
import '../../../../terminal-ui.js'
import { actionError, desk, type TerminalEvent, type TerminalInfo } from '@/api/desk'

import { sessionsRequest, type TerminalChannel } from './terminal'
import { Button } from '@/components/ui/button'

interface TerminalWindow extends Window {
  relayPaths?: unknown
  relayTerminalUI?: {
    text(term: Terminal): string
    installLinks(term: Terminal, options: {
      openPath: (value: string) => Promise<unknown> | void
      openLink: (value: string) => Promise<unknown> | void
      error: (error: unknown) => void
    }): IDisposable
  }
}

const terminalWindow = window as TerminalWindow
terminalWindow.relayPaths ??= pathLinks

const mobileKeys = [
  ['Esc', '退出键', '\x1b'], ['Tab', '制表键', '\t'], ['Ctrl+C', '中断（Ctrl+C）', '\x03'],
  ['Ctrl+D', '文件结束符（Ctrl+D）', '\x04'], ['↑', '方向上', '\x1b[A'], ['↓', '方向下', '\x1b[B'],
  ['←', '方向左', '\x1b[D'], ['→', '方向右', '\x1b[C'], ['Enter', '回车', '\r'],
] as const

export default function TerminalView({ session, channel }: { session: TerminalInfo; channel: TerminalChannel }) {
  const host = useRef<HTMLDivElement>(null)
  const current = useRef<Terminal | null>(null)
  const projectIdRef = useRef(session.projectId)
  projectIdRef.current = session.projectId
  const selectionRef = useRef('')
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const id = session.id

  useEffect(() => () => { clearTimeout(copiedTimer.current) }, [])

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
    }).catch((reason) => {
      if (!active) return
      pending?.forEach(push)
      pending = undefined
      setError(actionError(reason, '无法读取终端历史。'))
    })
    const showError = (reason: unknown) => { if (active) setError(actionError(reason, '无法操作终端。')) }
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
      if (event.type !== 'keydown' || event.altKey) return true
      const key = event.key?.toLowerCase() || (event.code === 'KeyC' ? 'c' : event.code === 'KeyV' ? 'v' : '')
      const readOnly = Boolean(terminal.options.disableStdin)
      if (key === 'c' && (event.metaKey || (event.ctrlKey && (event.shiftKey || terminal.hasSelection() || readOnly)))) {
        event.preventDefault()
        event.stopPropagation()
        if (terminal.hasSelection()) {
          const text = terminal.getSelection()
          if (text) void api.copy(text).catch(showError)
        }
        return false
      }
      if (key === 'v' && (event.metaKey || (event.ctrlKey && event.shiftKey)) && !readOnly) {
        event.preventDefault()
        event.stopPropagation()
        void api['clipboard-text']().then((value) => { if (active) terminal.paste(value) }).catch(showError)
        return false
      }
      return true
    })

    let captured = ''
    const onMouseDown = (event: MouseEvent) => {
      captured = ''
      if (event.button === 2 && terminal.hasSelection()) {
        captured = terminal.getSelection()
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const text = captured || terminal.getSelection()
      captured = ''
      if (text) void api.copy(text).catch(showError)
      else if (!terminal.options.disableStdin) {
        void api['clipboard-text']().then((value) => { if (active) terminal.paste(value) }).catch(showError)
      }
    }
    node.addEventListener('mousedown', onMouseDown, true)
    node.addEventListener('contextmenu', onContextMenu)

    const linkDisposable = terminalWindow.relayTerminalUI?.installLinks(terminal, {
      openPath: (value) => api.open(value, projectIdRef.current),
      openLink: (value) => api.open(value, projectIdRef.current),
      error: showError,
    })

    fit()
    return () => {
      active = false
      clearTimeout(screenTimer)
      node.removeEventListener('mousedown', onMouseDown, true)
      node.removeEventListener('contextmenu', onContextMenu)
      linkDisposable?.dispose()
      resize.disconnect()
      unlisten()
      current.current = null
      terminal.dispose()
    }
  }, [id, channel])

  useEffect(() => {
    if (current.current) current.current.options.disableStdin = session.state !== 'ready'
  }, [id, session.state])

  function copyTerminal() {
    const term = current.current
    if (!term || !desk) return
    const text = selectionRef.current || term.getSelection() || terminalWindow.relayTerminalUI?.text(term) || ''
    selectionRef.current = ''
    if (!text) return
    void desk.copy(text).then(() => {
      setError('')
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1500)
    }).catch((reason) => setError(actionError(reason, '无法复制终端内容。')))
  }

  return <div className="terminal-view">
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, padding: '4px 6px 0' }}>
      <Button type="button" size="sm" variant="ghost"
        style={{ color: '#c8d5e0', height: 24, paddingInline: 8, fontSize: 12 }}
        title="复制选中文字；未选中时复制终端内容"
        onPointerDown={(event) => { event.preventDefault(); selectionRef.current = current.current?.getSelection() || '' }}
        onClick={copyTerminal}>
        {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
        {copied ? '已复制' : '复制'}
      </Button>
    </div>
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
