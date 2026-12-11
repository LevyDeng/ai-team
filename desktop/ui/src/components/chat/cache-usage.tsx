import '../../../../workbench/cache-usage-view.js'
import type { CacheUsage, MessageCache } from '@/api/desk'

declare global {
  interface Window {
    relayCacheUsage: {
      message(input: MessageCache): { summary: string; rows: string[] } | undefined
      workflow(input: (CacheUsage & { steps: number }) | undefined): string
    }
  }
}
const view = window.relayCacheUsage

export function CacheUsageDetails({ usage }: { usage: MessageCache }) {
  const data = view.message(usage)
  if (!data) return null
  return <details className="message-cache-usage">
    <summary>{data.summary}</summary>
    <ol>{data.rows.map((row, index) => <li key={index}>{row}</li>)}</ol>
  </details>
}

export function WorkflowCacheSummary({ usage }: { usage?: CacheUsage & { steps: number } }) {
  const text = view.workflow(usage)
  return text ? <p className="workflow-cache-usage">{text}</p> : null
}
