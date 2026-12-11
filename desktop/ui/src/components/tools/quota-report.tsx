import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import '../../../../terminal-ui.js'
import '../../../../workbench/quota-view.js'
import { actionError, desk, type QuotaSession } from '@/api/desk'

type QuotaView = { open(value: QuotaSession): void; destroy(): void }
type QuotaWindow = Window & { createQuotaView(container: HTMLElement, options: {
  api: typeof desk; back(): void; error(error: unknown): void; TerminalClass: typeof Terminal; FitAddonClass: typeof FitAddon
}): QuotaView }

export function QuotaReportView({ value, back }: { value: QuotaSession; back: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const close = useRef(back)
  close.current = back
  const [error, setError] = useState('')
  useEffect(() => {
    if (!host.current || !desk) return
    const dialog = host.current.closest('dialog')
    dialog?.classList.add('native-quota-open')
    const view = (window as unknown as QuotaWindow).createQuotaView(host.current, {
      api: desk, back: () => close.current(),
      error: (reason) => setError(actionError(reason, '额度读取失败，请稍后重试。')),
      TerminalClass: Terminal, FitAddonClass: FitAddon,
    })
    view.open(value)
    return () => {
      dialog?.classList.remove('native-quota-open')
      view.destroy()
    }
  }, [value])
  return <><div ref={host} className="native-quota-host" />{error && <p role="alert">{error}</p>}</>
}
