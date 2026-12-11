import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { actionError, desk, type QuotaSession, type UsageEntry, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { UsageStats } from './usage-stats'
const QuotaReportView = lazy(() => import('./quota-report').then(module => ({ default: module.QuotaReportView })))

const usageTabs = [['quota', '账户额度'], ['stats', '用量统计']] as const
type UsageTab = typeof usageTabs[number][0]
const usageTabKey = 'ai-team.usage-tab'

const engineNames: Record<string, string> = {
  codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', kimi: 'Kimi Code',
  cursor: 'Cursor Agent', codebuddy: 'WorkBuddy', workbuddy: 'WorkBuddy（兼容测试）',
  opencode: 'OpenCode', dsh: 'DeepSeek Harness（DSH）', 'custom-acp': '自定义 ACP',
  openai: 'OpenAI API', gemini: 'Gemini API', 'gemini-web': 'Gemini 网页版',
  deepseek: 'DeepSeek API', moonshot: 'Moonshot API',
}

type UsageWindow = UsageEntry['windows'][number] & { windowMinutes?: number }
type ExtendedUsageEntry = UsageEntry & { managed?: boolean; source?: string }

function formatWindowLabel(win: UsageWindow) {
  const minutes = win.windowMinutes
  const duration = minutes === 300 ? '5 小时' : minutes === 10080 ? '7 天' : minutes ? `${minutes} 分钟` : ''
  if (win.label === '5h') return duration || '5 小时'
  if (win.label === '7d') return duration || '7 天'
  const localized = win.label
    .replace(/\s*·\s*Primary\b/g, ' · 主要窗口')
    .replace(/\s*·\s*Secondary\b/g, ' · 次要窗口')
    .replace(/\bPrimary\b/g, '主要窗口')
    .replace(/\bSecondary\b/g, '次要窗口')
  return duration && !localized.includes(duration) ? `${localized}（${duration}）` : localized
}

function entryEngineLabel(entry: UsageEntry) {
  const key = entry.provider === 'native' ? entry.engine : (entry.provider || entry.engine)
  return (key && engineNames[key]) || (entry.engine && engineNames[entry.engine]) || entry.engine || entry.provider || ''
}

function entryHint(entry: ExtendedUsageEntry) {
  if (entry.engine === 'gemini-web') return '额度以 Gemini 网页上的提示为准。'
  if (entry.state === 'error') {
    return entry.updatedAt ? '刷新失败，正在显示上次同步的数据，请核对上次同步时间。' : '刷新失败，请检查安装、登录、网络和代理设置后重试。'
  }
  if (entry.state === 'not_signed_in') {
    return entry.engine === 'antigravity' ? '请先在角色的运行位置完成 Antigravity 登录。' : '请使用角色登录入口，或检查已保存的 API Key。'
  }
  if (entry.reason === 'custom_endpoint') return '自定义 API 地址的计费规则无法确定，请到服务商后台查看。'
  if (entry.reason === 'agy_cli_version') {
    return '直接显示额度需要 Antigravity CLI 1.5.28 或更新版本。' + (entry.nativeConsole ? '也可打开原生面板查看。' : '')
  }
  if (entry.reason === 'agy_cli_missing') return '未找到该角色的 Antigravity CLI，请检查运行位置和启动路径。'
  if (entry.reason === 'usage_unavailable' && entry.nativeConsole) return '本次未返回额度，可用原生面板查看。'
  if (entry.state === 'unsupported') {
    if (entry.engine === 'antigravity' && entry.provider === 'native') {
      return entry.nativeConsole ? '可点击“原生面板”查看。' : '请在对应服务器的官方 CLI 查看。'
    }
    if (entry.provider && entry.provider !== 'native') return '暂不支持自动查询，请到服务商控制台查看。'
    if (entry.locationId && entry.locationId !== 'local' && !entry.managed) return '请在对应服务器的官方 Agent 中查看额度。'
    return '暂不支持自动查询，请使用官方入口。'
  }
  if (!entry.windows.length && !entry.balances.length && entry.refreshable) return '点击刷新查询额度。'
  return ''
}

export function UsageDialog({ snapshot, close, focusRole, chatRoleIds }: {
  snapshot: WorkspaceSnapshot; close: () => void; focusRole?: string; chatRoleIds?: string[]
}) {
  const [tab, setTab] = useState<UsageTab>(() => {
    if (focusRole) return 'quota'
    try { return localStorage.getItem(usageTabKey) === 'usage-tab-stats' ? 'stats' : 'quota' }
    catch { return 'quota' }
  })
  function chooseTab(next: UsageTab) {
    setTab(next)
    try { localStorage.setItem(usageTabKey, 'usage-tab-' + next) } catch {}
  }
  const [refreshed, setRefreshed] = useState<{ base: WorkspaceSnapshot['accountUsage']; value: WorkspaceSnapshot['accountUsage'] }>()
  const [busy, setBusy] = useState('')
  const [scope, setScope] = useState<'all' | 'current'>('all')
  const [query, setQuery] = useState(focusRole ?? '')
  const [error, setError] = useState('')
  const [quota, setQuota] = useState<QuotaSession>()
  const anchorRef = useRef<HTMLHeadingElement>(null)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const dialog = anchorRef.current?.closest('dialog')
    if (!dialog) return
    dialog.classList.add('usage-dialog-wide')
    return () => { dialog.classList.remove('usage-dialog-wide') }
  }, [Boolean(quota)])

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

  async function refreshRoles(roleIds: string[], marker: string) {
    if (!desk || busy || !roleIds.length) return
    setError(''); setBusy(marker)
    try {
      const base = snapshot.accountUsage
      for (const roleId of roleIds) {
        const next = await desk['account-usage'](roleId)
        if (!alive.current) return
        if (next?.accountUsage) setRefreshed({ base, value: next.accountUsage })
      }
    } catch (reason) { if (alive.current) setError(actionError(reason, '无法刷新用量。')) }
    finally { if (alive.current) setBusy('') }
  }

  const currentRoles = new Set(chatRoleIds || [])
  const sourceEntries = (refreshed && refreshed.base === snapshot.accountUsage ? refreshed.value : snapshot.accountUsage) || []
  const needle = query.trim().toLowerCase()
  const results = sourceEntries.map((raw) => {
    const entry = raw as ExtendedUsageEntry
    const locationName = snapshot.locations.find(location => location.id === entry.locationId)?.name || ''
    const names = entry.roleIds.map((id) => snapshot.roles.find((role) => role.id === id)?.name || id).join('、')
    const engineLabel = entryEngineLabel(entry)
    const searchText = [
      names, engineLabel, entry.engine || '', entry.provider || '',
      entry.engine ? engineNames[entry.engine] || '' : '',
      entry.provider ? engineNames[entry.provider] || '' : '',
      locationName,
    ].join(' ').toLowerCase()
    return { entry, locationName, names, engineLabel, searchText }
  }).filter(({ entry, searchText }) =>
    (scope !== 'current' || entry.roleIds.some((id) => currentRoles.has(id))) &&
    (!needle || searchText.includes(needle))
  )
  const refreshableIds = results.filter(({ entry }) => entry.refreshable && entry.roleIds[0]).map(({ entry }) => entry.roleIds[0])

  if (quota) return <Suspense fallback={<p role="status">正在加载额度面板…</p>}><QuotaReportView value={quota} back={() => setQuota(undefined)} /></Suspense>
  return <>
    <h2 ref={anchorRef}>帐号用量</h2>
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
      <p className="tool-empty">按登录配置汇总，同一账号的额度共享。绿色是剩余可用额度，灰色是已用额度。</p>
      <div className="tool-controls" style={{ marginBottom: 8 }}>
        <select aria-label="显示范围" value={scope} onChange={(event) => setScope(event.target.value as 'all' | 'current')}>
          <option value="all">全部启用的角色</option>
          <option value="current">当前对话角色</option>
        </select>
        <input className="usage-search" style={{ flex: 1, minWidth: 140 }} type="search" placeholder="搜索角色、引擎或运行位置" aria-label="筛选用量角色"
          value={query} onChange={(event) => setQuery(event.target.value)} />
        <Button type="button" size="sm" variant="outline" disabled={!!busy || !refreshableIds.length}
          onClick={() => void refreshRoles(refreshableIds, '__all__')}>
          {busy === '__all__' ? '正在刷新…' : '刷新显示项'}
        </Button>
      </div>
      {!results.length && <p className="tool-empty">没有匹配的用量记录。</p>}
      <div className="usage-results">
        {results.map(({ entry, names, locationName, engineLabel }) => {
          const shared = entry.roleIds.length > 1 || entry.shared
          const metaParts = [
            engineLabel,
            entry.provider === 'native' ? '订阅 / 原生账号' : entry.provider ? 'API 计费' : '',
            shared ? '共用登录配置' : '',
          ].filter(Boolean)
          const hint = entryHint(entry)
          return <section className="usage-result" key={entry.id}>
            <header>
              <strong>{names}{locationName ? ' · ' + locationName : ''}</strong>
              <span>{entry.updatedAt ? '上次同步 · ' + new Date(entry.updatedAt).toLocaleString('zh-CN') : '暂无数据'}</span>
            </header>
            {!!metaParts.length && <p className="tool-empty">{metaParts.join(' · ')}</p>}
            {hint && <p role={entry.state === 'error' || entry.state === 'not_signed_in' ? 'status' : undefined} className={entry.state === 'error' || entry.state === 'not_signed_in' ? undefined : 'tool-empty'}>{hint}</p>}
            {entry.windows.map((rawWindow, index) => {
              const win = rawWindow as UsageWindow
              const label = formatWindowLabel(win)
              const expired = Boolean(win.resetsAt && win.resetsAt * 1000 <= Date.now())
              const remainingPercent = win.usedPercent === null ? null : 100 - win.usedPercent
              return <div key={index} className="usage-window">
                <span>{label}</span><span>{expired ? '待更新' : remainingPercent === null
                  ? win.remainingCount === undefined ? '未知' : '剩余 ' + win.remainingCount.toLocaleString('zh-CN')
                  : '剩余 ' + remainingPercent.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%'}</span>
                {!expired && remainingPercent !== null && <progress max={100} value={remainingPercent} aria-label={label + ' 剩余可用额度'} />}
                {expired ? <small>已到重置时间，请刷新</small> : win.resetsAt ? <small>{new Date(win.resetsAt * 1000).toLocaleString('zh-CN')} 重置</small> : null}
              </div>
            })}
            {entry.balances.map((balance, index) => <p key={index}>可用余额 · {balance.remaining} {balance.currency}</p>)}
            {entry.source === 'claude-cli-control' && entry.windows.some((win) => /fable/i.test(win.label)) &&
              <p className="tool-empty">模型专项额度与账号总额度分别展示，不相加。</p>}
            <div className="tool-controls">
              {entry.refreshable && <Button size="sm" variant="secondary" disabled={!!busy || entry.loading}
                onClick={() => void refreshRoles([entry.roleIds[0]], entry.id)}>
                {busy === entry.id || entry.loading ? '正在刷新…' : '刷新用量'}
              </Button>}
              {(entry.guide || entry.nativeConsole) && <Button size="sm" variant="ghost" disabled={!!busy}
                onClick={() => void showGuide(entry.roleIds[0])}>{entry.nativeConsole ? '原生面板' : '查看说明'}</Button>}
            </div>
          </section>
        })}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
    <section id="v2-usage-panel-stats" role="tabpanel" aria-labelledby="v2-usage-tab-stats" hidden={tab !== 'stats'}>
      <UsageStats active={tab === 'stats'} />
    </section>
    <footer><Button variant="secondary" onClick={close}>关闭</Button></footer>
  </>
}
