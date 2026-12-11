import { useEffect, useRef } from 'react'
import { desk } from '@/api/desk'
import '../../../../workbench/usage-center.js'
import './usage-stats.css'

type StatsController = { load: () => Promise<void>; update: () => void; cancel: () => void }
type UsageWindow = Window & {
  deskUsage: {
    createStats: (panel: HTMLElement, api: NonNullable<typeof desk>, options: { showBreakdown: boolean }) => StatsController
  }
}

export function UsageStats({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const stats = useRef<StatsController>(null)

  useEffect(() => {
    const panel = host.current
    if (!desk || !panel) return
    const view = (window as unknown as UsageWindow).deskUsage.createStats(panel, desk, { showBreakdown: true })
    stats.current = view
    return () => {
      stats.current = null
      view.cancel()
      panel.replaceChildren()
    }
  }, [])

  useEffect(() => {
    const view = stats.current
    if (!active || !desk || !view) return
    void view.load()
    const unsubscribe = desk.on('message', ({ message }) => {
      if (message?.kind === 'assistant' && message.roleId && message.status !== 'running') view.update()
    })
    return () => { unsubscribe(); view.cancel() }
  }, [active])

  return <div className="v2-role-usage" ref={host} />
}
