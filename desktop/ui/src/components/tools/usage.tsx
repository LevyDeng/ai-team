import { useEffect, useRef, useState } from 'react'
import { actionError, desk, type QuotaSession, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { QuotaReportView } from './quota-report'


export function UsageDialog({ snapshot, close }: { snapshot: WorkspaceSnapshot; close: () => void }) {
  const [refreshed, setRefreshed] = useState<WorkspaceSnapshot['accountUsage']>()
  const [busy, setBusy] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [quota, setQuota] = useState<QuotaSession>()
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function showGuide(roleId: string) {
    if (!desk || busy) return
    setBusy(roleId); setError('')
    const role = snapshot.roles.find((item) => item.id === roleId)
    if (role && role.engine === 'antigravity' && role.locationId === 'local' && role.provider === 'native') {
      if (role.enabled !== false) setQuota({ kind: 'quota', roleId, title: role.name })
      setBusy('')
      return
    }
    try {
      const result = await desk['usage-guide'](roleId)
      if (result?.kind === 'quota' && alive.current) setQuota(result)
    } catch (reason) { if (alive.current) setError(actionError(reason, '无法打开用量说明。')) }
    finally { if (alive.current) setBusy('') }
  }
  const results = (refreshed || snapshot.accountUsage || []).map((entry) => ({
    entry,
    names: entry.roleIds.map((id) => snapshot.roles.find((role) => role.id === id)?.name || id).join('、'),
  })).filter(({ names }) => names.toLowerCase().includes(query.trim().toLowerCase()))
  if (quota) return <QuotaReportView value={quota} back={() => setQuota(undefined)} />
  return <>
    <h2>帐号用量</h2>
    <input className="usage-search" type="search" placeholder="按角色筛选" aria-label="筛选用量角色"
      value={query} onChange={(event) => setQuery(event.target.value)} />
    {!results.length && <p className="tool-empty">没有匹配的用量记录。</p>}
    <div className="usage-results">
      {results.map(({ entry, names }) => <section className="usage-result" key={entry.id}>
        <header><strong>{names}</strong><span>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : '暂无数据'}{entry.cached ? ' · 缓存' : ''}</span></header>
        {entry.windows.map((window, index) => {
          const expired = window.resetsAt && window.resetsAt * 1000 <= Date.now()
          return <div key={index} className="usage-window">
            <span>{window.label}</span><span>{expired ? '待更新' : '剩余 ' + Math.max(0, 100 - window.usedPercent).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'}</span>
            <progress max={100} value={window.usedPercent} aria-label={window.label + ' 已用额度'} />
          </div>
        })}
        {entry.balances.map((balance, index) => <p key={index}>可用余额 · {balance.remaining} {balance.currency}</p>)}
        <div className="tool-controls">
          {entry.refreshable && !entry.nativeConsole && <Button size="sm" variant="secondary" disabled={!!busy || entry.loading} onClick={async () => {
            setError(''); setBusy(entry.id)
            try { setRefreshed((await desk!['account-usage'](entry.roleIds[0])).accountUsage) }
            catch (reason) { setError(actionError(reason, '无法刷新用量。')) }
            finally { setBusy('') }
          }}>{busy === entry.id || entry.loading ? '正在刷新…' : '刷新用量'}</Button>}
          {(entry.guide || entry.nativeConsole) && <Button size="sm" variant="ghost" disabled={!!busy}
            onClick={() => void showGuide(entry.roleIds[0])}>{entry.nativeConsole ? '查看原生额度' : '查看说明'}</Button>}
        </div>
      </section>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <footer><Button variant="secondary" onClick={close}>关闭</Button></footer>
  </>
}
