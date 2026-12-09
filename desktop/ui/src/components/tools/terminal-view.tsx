import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { actionError, desk, type QuotaAction, type QuotaSession, type TerminalEvent, type TerminalInfo } from '@/api/desk'

import { Button } from '@/components/ui/button'
import { sessionsRequest, type TerminalChannel } from './terminal'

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
    {error && <p role="alert">{error}</p>}
  </div>
}


export function QuotaTerminal({ value, back }: { value: QuotaSession; back: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const [status, setStatus] = useState('正在读取官方额度面板…')
  const [onboarding, setOnboarding] = useState(false)
  const id = value.id
  const run = (action: QuotaAction) => void desk?.['quota-action'](id, action).catch(() => setStatus('额度读取失败，可刷新重试。'))

  useEffect(() => {
    if (!host.current || !desk) return
    const api = desk
    const node = host.current
    const terminal = new Terminal({ fontSize: 12, disableStdin: true, convertEol: true,
      theme: { background: '#141a20', foreground: '#e5edf3' } })
    term.current = terminal
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(node)
    let active = true
    let revision = 0
    const updateSize = () => {
      if (!node.clientWidth || !node.clientHeight) return
      addon.fit()
      void api['quota-resize'](id, terminal.cols, terminal.rows).catch(() => {})
    }
    const observer = new ResizeObserver(updateSize)
    observer.observe(node)
    const stopListening = api.on('quota', (event) => {
      if (!active || event.id !== id) return
      if (event.type === 'reset') {
        revision++; terminal.reset(); setOnboarding(false); setStatus('正在读取官方额度面板…')
      } else if (event.type === 'data' && event.value) {
        const frame = revision
        terminal.write(event.value, () => {
          if (!active || frame !== revision) return
          const buffer = terminal.buffer.active
          const screen = Array.from({ length: terminal.rows }, (_, index) => buffer.getLine(buffer.baseY + index)?.translateToString() || '').join('\n').slice(-40000)
          const needsChoice = /Choose your color scheme|Terms of Service & Data Use|Do you trust the contents of this project/.test(screen)
          setOnboarding(needsChoice)
          setStatus(needsChoice ? '请先在官方面板中阅读并完成首次设置。' : '官方额度面板 · 可翻页或复制选中的内容。')
          void api['quota-screen'](id, screen).catch(() => {})
        })
      } else {
        setStatus(event.type === 'unsupported' ? '无法识别官方额度菜单，请更新 CLI 后重试。' : '额度查询已结束，可刷新重试。')
      }
    })
    updateSize()
    void api['quota-action'](id, 'refresh').catch(() => { if (active) setStatus('额度读取失败，可刷新重试。') })
    return () => { active = false; stopListening(); observer.disconnect(); terminal.dispose(); term.current = null }
  }, [id])

  return <>
    <h2>{value.title} · 原生额度</h2>
    <p role="status">{status}</p>
    <div className="tool-controls">
      <Button size="sm" variant="secondary" onClick={back}>返回用量列表</Button>
      <Button size="sm" variant="ghost" onClick={() => run('refresh')}>刷新额度</Button>
      <Button size="sm" variant="ghost" onClick={() => {
        const selection = term.current?.getSelection()
        if (selection) void desk?.copy(selection).catch(() => setStatus('无法复制所选内容。'))
        else setStatus('请先在额度面板中选中文字。')
      }}>复制选中内容</Button>
    </div>
    <div className="terminal-host quota-host" ref={host} />
    <div className="tool-controls">
      {([['up', '上移'], ['down', '下移'], ['pageUp', '上一页'], ['pageDown', '下一页']] as const).map(([action, label]) =>
        <Button key={action} size="sm" variant="ghost" onClick={() => run(action)}>{label}</Button>)}
      {onboarding && ([['left', '左移'], ['right', '右移'], ['confirm', '确认当前选择']] as const).map(([action, label]) =>
        <Button key={action} size="sm" variant="secondary" onClick={() => run(action)}>{label}</Button>)}
    </div>
  </>
}
