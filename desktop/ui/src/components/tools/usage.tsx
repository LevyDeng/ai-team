import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { actionError, desk, type QuotaSession, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { UsageStats } from './usage-stats'
const QuotaReportView = lazy(() => import('./quota-report').then(module => ({ default: module.QuotaReportView })))


const usageTabs = [['quota', '账户额度'], ['stats', '用量统计']] as const
type UsageTab = typeof usageTabs[number][0]
const usageTabKey = 'ai-team.usage-tab'

export function UsageDialog({ snapshot, close, focusRole }: { snapshot: WorkspaceSnapshot; close: () => void; focusRole?: string }) {
  const [tab, setTab] = useState<UsageTab>(() => {
    if (focusRole) return 'quota'
    try { return localStorage.getItem(usageTabKey) === 'usage-tab-stats' ? 'stats' : 'quota' }
    catch { return 'quota' }
  })
  function chooseTab(next: UsageTab) {
    setTab(next)
    try { localStorage.setItem(usageTabKey, 'usage-tab-' + next) } catch {}
  }
  const [refreshed, setRefreshed] = useState<WorkspaceSnapshot['accountUsage']>()
  const [busy, setBusy] = useState('')
  const [query, setQuery] = useState(focusRole ?? '')
  const [error, setError] = useState('')
  const [quota, setQuota] = useState<QuotaSession>()
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function showGuide(roleId: string) {
    if (!desk || busy) return
    setBusy(roleId); setError('')
    try {
      const result = await desk['usage-guide'](roleId)
      if (result?.kind === 'quota') {
        if (alive.current) setQuota(result)
        else void desk['quota-stop'](result.id).catch(() => {})
      }
    } catch (reason) { if (alive.current) setError(actionError(reason, '无法打开用量说明。')) }
    finally { if (alive.current) setBusy('') }
  }
  const results = (refreshed || snapshot.accountUsage || []).map((entry) => ({
    entry,
    locationName: snapshot.locations.find(location => location.id === entry.locationId)?.name,
    names: entry.roleIds.map((id) => snapshot.roles.find((role) => role.id === id)?.name || id).join('、'),
  })).filter(({ names }) => names.toLowerCase().includes(query.trim().toLowerCase()))
  if (quota) return <Suspense fallback={<p role="status">正在加载额度面板…</p>}><QuotaReportView value={quota} back={() => setQuota(undefined)} /></Suspense>
  return <>
    <h2>帐号用量</h2>
    <div className="v2-usage-tabs" role="tablist" aria-label="用量">
      {usageTabs.map(([id, label], index) => <Button key={id} type="button" role="tab"
        id={'v2-usage-tab-' + id} aria-controls={'v2-usage-panel-' + id}
        aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        variant={tab === id ? 'secondary' : 'ghost'} onClick={() => chooseTab(id)}
        onKeyDown={event => {
          const next = ({ ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 } as Record<string, number>)[event.key]
          if (next === undefined) return
          event.preventDefault()
          const selected = usageTabs[next][0]
          chooseTab(selected)
          document.getElementById('v2-usage-tab-' + selected)?.focus()
        }}>{label}</Button>)}
    </div>
    <section id="v2-usage-panel-quota" role="tabpanel" aria-labelledby="v2-usage-tab-quota" hidden={tab !== 'quota'}>
    <p className="tool-empty">绿色是剩余可用额度，灰色是已用额度。</p>
    <input className="usage-search" type="search" placeholder="按角色筛选" aria-label="筛选用量角色"
      value={query} onChange={(event) => setQuery(event.target.value)} />
    {!results.length && <p className="tool-empty">没有匹配的用量记录。</p>}
    <div className="usage-results">
      {results.map(({ entry, names, locationName }) => <section className="usage-result" key={entry.id}>
        <header><strong>{names}{locationName ? ' · ' + locationName : ''}</strong><span>{entry.updatedAt ? '上次同步 · ' + new Date(entry.updatedAt).toLocaleString('zh-CN') : '暂无数据'}</span></header>
        {entry.state === 'error' && <p role="status">{entry.updatedAt ? '刷新失败，正在显示上次同步的数据。' : '刷新失败，请检查 CLI 登录、网络和代理。'}</p>}
        {entry.state === 'not_signed_in' && <p role="status">{entry.engine === 'antigravity' ? '请先在角色的运行位置完成 Antigravity 登录。' : '请检查登录状态或 API 密钥。'}</p>}
        {entry.reason === 'agy_cli_version' && <p>直接显示额度需要 Antigravity CLI 1.5.28 或更新版本。</p>}
        {entry.reason === 'agy_cli_missing' && <p>未找到该角色的 Antigravity CLI，请检查运行位置和启动路径。</p>}
        {entry.reason === 'usage_unavailable' && entry.nativeConsole && <p>本次未返回额度，可用原生面板查看。</p>}
        {entry.windows.map((window, index) => {
          const expired = window.resetsAt && window.resetsAt * 1000 <= Date.now()
          const remainingPercent = window.usedPercent === null ? null : 100 - window.usedPercent
          return <div key={index} className="usage-window">
            <span>{window.label}</span><span>{expired ? '待更新' : remainingPercent === null
              ? window.remainingCount === undefined ? '未知' : '剩余 ' + window.remainingCount.toLocaleString('zh-CN')
              : '剩余 ' + remainingPercent.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'}</span>
            {!expired && remainingPercent !== null && <progress max={100} value={remainingPercent} aria-label={window.label + ' 剩余可用额度'} />}
            {window.resetsAt ? <small>{new Date(window.resetsAt * 1000).toLocaleString('zh-CN')} 重置</small> : null}
          </div>
        })}
        {entry.balances.map((balance, index) => <p key={index}>可用余额 · {balance.remaining} {balance.currency}</p>)}
        <div className="tool-controls">
          {entry.refreshable && <Button size="sm" variant="secondary" disabled={!!busy || entry.loading} onClick={async () => {
            setError(''); setBusy(entry.id)
            try { setRefreshed((await desk!['account-usage'](entry.roleIds[0])).accountUsage) }
            catch (reason) { setError(actionError(reason, '无法刷新用量。')) }
            finally { setBusy('') }
          }}>{busy === entry.id || entry.loading ? '正在刷新…' : '刷新用量'}</Button>}
          {(entry.guide || entry.nativeConsole) && <Button size="sm" variant="ghost" disabled={!!busy}
            onClick={() => void showGuide(entry.roleIds[0])}>{entry.nativeConsole ? '原生面板' : '查看说明'}</Button>}
        </div>
      </section>)}
    </div>
    {error && <p role="alert">{error}</p>}
    </section>
    <section id="v2-usage-panel-stats" role="tabpanel" aria-labelledby="v2-usage-tab-stats" hidden={tab !== 'stats'}>
      <UsageStats active={tab === 'stats'} />
    </section>
    <footer><Button variant="secondary" onClick={close}>关闭</Button></footer>
  </>
}
