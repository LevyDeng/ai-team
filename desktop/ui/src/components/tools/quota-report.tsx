import { useEffect, useRef, useState } from 'react'
import { actionError, desk, type QuotaBucket, type QuotaReport, type QuotaSession } from '@/api/desk'
import { Button } from '@/components/ui/button'

const windowNames: Record<string, string> = { weekly: '每周额度', '5h': '5 小时额度' }
const groupName = (name: string) => name.replace(/\bmodels?\b/gi, '模型').replace(/\band\b/gi, '与').replace(/\s+/g, ' ').trim()
const bucketName = (bucket: QuotaBucket) => windowNames[bucket.window] || bucket.name
const percent = (remaining: number) => Math.round(remaining * 1000) / 10
const level = (remaining: number) => remaining < 0.2 ? 'low' : remaining < 0.5 ? 'medium' : 'high'

export function resetText(value: string, now = Date.now()) {
  const ms = Date.parse(value) - now
  if (!value || !Number.isFinite(ms)) return '暂无重置时间'
  if (ms <= 0) return '即将重置'
  const minutes = Math.ceil(ms / 60000), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60)
  return (days ? `${days} 天 ${hours} 小时` : hours ? `${hours} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`) + '后重置'
}

export function QuotaReportView({ value, back }: { value: QuotaSession; back: () => void }) {
  const [report, setReport] = useState<QuotaReport | undefined>(value.report)
  const [busy, setBusy] = useState(!value.report)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function refresh(initial = false) {
    if (!desk || (busy && !initial)) return
    setBusy(true); setError('')
    try { const next = await desk['quota-query'](value.roleId); if (alive.current) setReport(next) }
    catch (reason) { if (alive.current) setError(actionError(reason, '额度读取失败，请稍后重试。')) }
    finally { if (alive.current) setBusy(false) }
  }
  useEffect(() => { if (!value.report) void refresh(true) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <h2>{value.title} · Antigravity 额度</h2>
    <p role="status">{busy ? '正在读取额度…' : report ? `更新于 ${new Date(report.fetchedAt).toLocaleTimeString('zh-CN')}。同组模型共享每周与 5 小时额度。` : '额度读取失败。'}</p>
    <div className="tool-controls">
      <Button size="sm" variant="secondary" onClick={back}>返回用量列表</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void refresh()}>{busy ? '正在刷新…' : '刷新额度'}</Button>
    </div>
    <div className="quota-groups">
      {report?.groups.map((group) => <section className="quota-group" key={group.name}>
        <h3>{groupName(group.name)}</h3>
        {group.buckets.map((bucket) => <div className="quota-bucket" data-level={level(bucket.remaining)} key={bucket.id || bucket.name}>
          <div className="quota-bucket-head"><span>{bucketName(bucket)}</span><strong>剩余 {percent(bucket.remaining).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%</strong></div>
          <div className="quota-bar" role="progressbar" aria-label={`${groupName(group.name)} ${bucketName(bucket)} 剩余额度`}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(bucket.remaining)}><i style={{ width: `${percent(bucket.remaining)}%` }} /></div>
          <small title={bucket.resetTime ? new Date(bucket.resetTime).toLocaleString('zh-CN') : undefined}>{resetText(bucket.resetTime)}</small>
        </div>)}
      </section>)}
    </div>
    {error && <p role="alert">{error}</p>}
  </>
}
