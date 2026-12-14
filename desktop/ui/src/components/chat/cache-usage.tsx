import { useLayoutEffect, useRef } from 'react'
import '../../../../workbench/cache-usage-view.js'
import '../../../../workbench/cache-expiry.css'
import type { CacheUsage, CacheWindow, MessageCache } from '@/api/desk'

declare global {
  interface Window {
    relayCacheUsage: {
      message(input: MessageCache): { summary: string; rows: string[] } | undefined
      workflow(input: (CacheUsage & { steps: number }) | undefined): string
      watchExpiry(node: HTMLElement, entry: CacheWindow | undefined, model: string, name: string): () => void
    }
  }
}
const view = window.relayCacheUsage

export function CacheExpiryRing({ entry, model, name }: { entry?: CacheWindow; model: string; name: string }) {
  const ring = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => view.watchExpiry(ring.current!, entry, model, name), [entry, model, name])
  return <span ref={ring} className="cache-expiry-ring" role="progressbar" hidden />
}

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
