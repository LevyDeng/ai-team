import { useEffect, useState } from 'react'
import { actionError, desk, themePreferences, type AppUpdate, type ThemePreference, type WorkspaceOverview, type WorkspaceSnapshot } from '@/api/desk'
import type { CliRow, PhoneState } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { switchToLegacy } from '@/components/workbench-menu'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'
import { About } from './about'

const panels = [{ id: 'general', label: '通用设置' }, { id: 'notifications', label: '通知设置' }, { id: 'cli', label: '更新中心' },
  { id: 'phone', label: '手机连接' }, { id: 'about', label: '关于' }] as const
export type SettingsSection = (typeof panels)[number]['id']

const palette: Record<ThemePreference, string[]> = {
  system: ['#fff', '#1a1e25', '#117342'], light: ['#e9edf0', '#fff', '#117342'],
  eyecare: ['#d3e1d4', '#e7f0e6', '#18683e'], 'warm-paper': ['#e0d6c4', '#f3ede1', '#276642'],
  'mist-blue': ['#d7e2ea', '#ecf1f5', '#1b637b'], dark: ['#12151a', '#1a1e25', '#18964c'],
  'forest-night': ['#101713', '#1b2520', '#59bb83'], 'warm-night': ['#151211', '#241e1b', '#65ba89'],
}
const themeDescriptions: Record<ThemePreference, string> = {
  system: '随系统浅色 / 深色自动切换',
  light: '清爽明亮的默认浅色界面',
  eyecare: '经典柔绿豆沙底色，减轻白屏刺眼',
  'warm-paper': '暖米纸张质感，降低蓝光与反差疲劳',
  'mist-blue': '柔和冷灰蓝，长时间阅读清爽专注',
  dark: '标准深灰夜间界面',
  'forest-night': '低反差暗绿夜色，文字柔和不刺眼',
  'warm-night': '暖棕暗底配象牙字色，适合深夜久看',
}
const inviteLimits = [1, 2, 3, 4, 5]

// Persist packaged app update state across settings section switches within the session.
let cachedPackagedUpdate: AppUpdate = {}

type FullCliRow = CliRow & { managed?: string }
type BatchResult = { operation?: string; checked?: number; installed?: number; started?: number; waiting?: number; skipped?: number; failed?: number }
type FullClaudeUpdate = NonNullable<WorkspaceSnapshot['claudeUpdate']> & {
  busy?: boolean; enabled?: boolean; preparedVersion?: string; target?: string
}
type FullPairing = NonNullable<PhoneState['pairing']> & { mode?: string }

const engineNames: Record<string, string> = {
  codex: 'Codex CLI', claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity',
  codebuddy: 'WorkBuddy', workbuddy: 'WorkBuddy', kimi: 'Kimi Code', cursor: 'Cursor Agent',
  dsh: 'DeepSeek Harness', mcode: 'MiniMax Code', zcode: 'ZCode',
}
const cliStatusText: Record<string, string> = {
  download_interrupted: '下载中断，已保留进度，下次更新可继续。',
  check_failed: '检查失败，请确认网络、代理和托管目录后重试。',
  replacement_blocked: '系统拒绝替换安装目录，可能是文件占用或权限限制。安装包已保留；请关闭其他正在使用该 Codex CLI 的终端，或检查目录权限后重试。',
  install_failed: '更新失败，请检查网络、Node.js 和目录权限后重新检查。',
  installed: '已安装，之后启动的任务将使用此版本。',
}
const claudePhases: Record<string, string> = {
  queued: '等待开始', downloading: '正在下载并安装新版…', verifying: '正在验证版本和接口…',
  checking_usage: '正在验证额度读取兼容性…', switching: '正在切换镜像…', complete: '已完成', failed: '操作失败',
}
const claudeReasons: Record<string, string> = {
  updated: '更新成功，后续新任务将使用新版。已有会话仍使用原版本。',
  prepared: '新版已下载并通过验证，点击一键更新即可应用。',
  rolled_back: '已回退，后续新任务将使用上一版。',
  up_to_date: '当前版本已是最新，无需更新。',
  insufficient_memory: '可用内存不足 1 GiB，请等服务器任务减少后重试。',
  insufficient_disk: 'Docker 所在磁盘可用空间不足 2 GiB。',
  image_changed: '镜像在更新期间发生变化，已保留当前版本，请重新检查。',
  installer_failed: '安装失败，当前镜像保留。',
  version_verification_failed: '新版版本验证失败，当前镜像保留。',
  protocol_verification_failed: '新版接口验证失败，当前镜像保留。',
  previous_missing: '尚无可回退的上一版镜像。',
  worker_interrupted: '更新进程已中断，点击检查更新核对状态。',
  connection_lost: '连接中断；服务器会继续更新，恢复连接后点击检查更新。',
  release_query_failed: '暂时无法取得官方版本信息，请稍后重试。',
  update_failed: '更新失败，当前镜像保留；可查看服务器更新日志。',
  operation_failed: '操作未完成，请检查服务器连接和 Docker 状态。',
}

function sameFilePath(a?: string, b?: string) {
  if (!a || !b) return false
  return a === b || (/^[a-z]:[\\/]/i.test(a) && a.toLowerCase() === b.toLowerCase())
}

function formatBatchSummary(batch?: string, batchResult?: unknown) {
  if (batch === 'check') return '正在检查已启用的 CLI…'
  if (batch === 'install') return '正在更新可用项…'
  if (!batchResult) return ''
  if (typeof batchResult === 'string') return batchResult
  const result = batchResult as BatchResult
  const counts: [number | undefined, string][] = result.operation === 'check'
    ? [[result.checked, '项已检查']]
    : [[result.installed, '项已更新']]
  counts.push([result.started, '项服务器更新已启动'], [result.waiting, '项等待 Agent 空闲'], [result.skipped, '项已跳过'], [result.failed, '项失败'])
  return counts.filter(([count]) => count).map(([count, label]) => `${count} ${label}`).join('，') ||
    (result.operation === 'check' ? '没有符合条件的 CLI 可检查。' : '没有符合条件的 CLI 可更新。')
}

export function SettingsPage({ snapshot, section, chooseSection }: {
  snapshot: WorkspaceSnapshot
  section: SettingsSection; chooseSection: (value: SettingsSection) => void
}) {
  const hasUpdateBadge = Boolean(
    (snapshot.cliUpdates?.reminders !== false && (snapshot.cliUpdates?.count ?? 0) > 0) ||
    (!desk?.isMobileWeb && snapshot.sourceAppUpdate?.status === 'available'),
  )
  return <>
    <ManagementList title="设置"
      items={panels.map(panel => ({ ...panel, badge: panel.id === 'cli' && hasUpdateBadge }))}
      selected={section}
      choose={id => { const panel = panels.find(item => item.id === id); if (panel) chooseSection(panel.id) }} />
    <main className="management-main">
      {section === 'general' && <GeneralSettings value={snapshot.settings} />}
      {section === 'notifications' && <NotificationSettings snapshot={snapshot} />}
      {section === 'cli' && <UpdateCenter snapshot={snapshot} />}
      {section === 'phone' && (desk?.isMobileWeb ? <div className="management-editor"><h2>手机连接</h2><p>已连接到工作台。可在电脑端管理配对和访问权限。</p></div> : <PhoneSettings initial={snapshot.phoneBridge} />)}
      {section === 'about' && <About version={snapshot.appVersion} />}
    </main>
  </>
}

function GeneralSettings({ value }: { value: WorkspaceSnapshot['settings'] }) {
  const action = useManagementAction()
  const [keepAwake, setKeepAwake] = useState(Boolean(value.keepAwake))
  const [maxJobs, setMaxJobs] = useState(String(value.maxJobs))
  const [workspaceOverview, setWorkspaceOverview] = useState<WorkspaceOverview>(value.workspaceOverview ?? 'metadata')
  const [inviteAllowed, setInviteAllowed] = useState(value.aiInvites?.allowed === true ? 'true' : 'false')
  const [inviteLimit, setInviteLimit] = useState(String(value.aiInvites?.limit ?? 2))

  useEffect(() => {
    setKeepAwake(Boolean(value.keepAwake))
    setMaxJobs(String(value.maxJobs))
    setWorkspaceOverview(value.workspaceOverview ?? 'metadata')
    setInviteAllowed(value.aiInvites?.allowed === true ? 'true' : 'false')
    setInviteLimit(String(value.aiInvites?.limit ?? 2))
  }, [value.keepAwake, value.maxJobs, value.workspaceOverview, value.aiInvites?.allowed, value.aiInvites?.limit])

  return <div className="management-editor">
    <header><h2>通用设置</h2></header><Feedback {...action} />
    <Section title="界面版本">
      <p>当前使用新版。聊天和设置与旧版共用。</p>
      <Button onClick={() => void action.run(switchToLegacy, '无法切换界面，请先结束任务并关闭终端。')}>切换到旧版界面</Button>
    </Section>
    <Section title="外观">
      <div className="theme-options" role="group" aria-label="界面主题">
        {themePreferences.map(([id, label]) => <Button key={id} variant="outline" aria-pressed={value.theme === id} disabled={action.busy}
          title={themeDescriptions[id]}
          onClick={() => void action.run(async () => { await desk!['theme-set'](id) }, '无法保存主题。')}>
          <span className="theme-colors" aria-hidden="true">{palette[id].map((color) => <i key={color} style={{ backgroundColor: color }} />)}</span>
          <strong>{label}</strong>
          <small className="tool-empty">{themeDescriptions[id]}</small>
        </Button>)}
      </div>
    </Section>
    <form onSubmit={(event) => {
      event.preventDefault()
      void action.run(async () => {
        await desk!.settings({
          keepAwake,
          maxJobs: Number(maxJobs),
          workspaceOverview,
          aiInvites: { allowed: inviteAllowed === 'true', limit: Number(inviteLimit) },
        })
        action.setNotice('运行与协作设置已保存。')
      }, '无法保存设置，请检查讨论上限。')
    }}>
      <fieldset disabled={action.busy}>
        <Section title="运行与唤醒">
          <label className="management-check"><input name="keepAwake" type="checkbox" checked={keepAwake}
            onChange={(event) => setKeepAwake(event.target.checked)} />保持电脑唤醒（前台和后台）</label>
          <p className="tool-empty">防止显示器自动休眠，仍可手动锁屏。</p>
          <label>同时运行的讨论上限<input name="maxJobs" type="number" min={1} max={8} required value={maxJobs}
            onChange={(event) => setMaxJobs(event.target.value)} /></label>
        </Section>
        <Section title="AI 项目总览">
          <label>允许 AI 按需查看<select name="workspaceOverview" value={workspaceOverview}
            aria-describedby="workspace-overview-hint" onChange={event => setWorkspaceOverview(event.target.value as WorkspaceOverview)}>
            <option value="off">关闭</option>
            <option value="metadata">项目和会话清单</option>
            <option value="summary">清单、已有摘要与目标待办</option>
          </select></label>
          <p className="tool-empty" id="workspace-overview-hint">清单包含可见项目的会话名称、成员、进度和最近活动时间。允许查看摘要后，其他项目的 AI 也能看到已有的讨论总结、主持人摘要和目标待办。总览不开放聊天记录。</p>
          <p className="tool-empty">关闭总览后，AI 只能在本项目内准备转交。要单独隐藏项目，请前往「项目设置 → 协作」。</p>
        </Section>
        <Section title="AI 邀请">
          <div className="management-fields">
            <label>允许 AI 邀请其他成员<select name="inviteAllowed" value={inviteAllowed} onChange={(event) => setInviteAllowed(event.target.value)}>
              <option value="false">禁止</option><option value="true">允许</option>
            </select></label>
            <label>每条用户消息的邀请上限<select name="inviteLimit" value={inviteLimit} onChange={(event) => setInviteLimit(event.target.value)}>
              {inviteLimits.map((limit) => <option key={limit} value={limit}>{limit} 次</option>)}
            </select></label>
          </div>
          <p className="tool-empty" aria-live="polite">当前生效 · {inviteAllowed === 'true' ? '允许' : '禁止'}（本层设置） · 每条消息最多 {inviteLimit} 次（本层设置）</p>
          <p className="tool-empty">自动运行的群聊成员共享次数。每次邀请增加一条协作回复。</p>
        </Section>
        <Button type="submit" disabled={action.busy}>保存运行设置</Button>
      </fieldset>
    </form>
  </div>
}

function NotificationSettings({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const action = useManagementAction()
  const reminder = snapshot.phoneBridge?.expiryPreferences || { enabled: true, days: 7 }
  const savedReply = snapshot.settings.replySound === true
  const savedBadges = snapshot.cliUpdates?.reminders !== false
  const [reply, setReply] = useState(savedReply)
  const [enabled, setEnabled] = useState(reminder.enabled)
  const [days, setDays] = useState(String(reminder.days))
  const [badges, setBadges] = useState(savedBadges)

  useEffect(() => {
    setReply(savedReply)
    setEnabled(reminder.enabled)
    setDays(String(reminder.days))
    setBadges(savedBadges)
  }, [savedReply, reminder.enabled, reminder.days, savedBadges])

  if (desk?.isMobileWeb) return <div className="management-editor"><h2>通知设置</h2><p>请在电脑端管理工作台通知。</p></div>
  return <form className="management-editor" onSubmit={event => {
    event.preventDefault()
    const next = { enabled, days: enabled ? Number(days) : reminder.days }
    void action.run(async () => {
      if (next.enabled !== reminder.enabled || next.days !== reminder.days) await desk!['phone-expiry-preferences'](next)
      if (reply !== savedReply) await desk!['reply-sound-preference'](reply)
      if (badges !== savedBadges) await desk!['cli-update-preference']('reminders', badges)
      action.setNotice('通知设置已保存。')
    }, '无法保存通知设置。')
  }}>
    <header><h2>通知设置</h2><Button type="submit" disabled={action.busy}>保存设置</Button></header>
    <Feedback {...action} />
    <fieldset disabled={action.busy}>
      <Section title="回复提示音">
        <label className="management-check"><input type="checkbox" name="reply" checked={reply}
          onChange={event => setReply(event.target.checked)} />回复完成时播放提示音</label>
        <p>默认关闭。群聊有多位角色回复时，讨论结束后只响一次。</p>
      </Section>
      <Section title="连接密钥到期">
        <label className="management-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />在电脑和手机端显示到期提醒</label>
        <label className="check-detail"><span>提前提醒天数</span><input name="days" type="number" required min={1} value={days} onChange={event => setDays(event.target.value)} disabled={!enabled} /></label>
      </Section>
      <Section title="更新消息">
        <label className="management-check"><input type="checkbox" name="badges" checked={badges}
          onChange={event => setBadges(event.target.checked)} />显示可用更新红点和提示</label>
      </Section>
    </fieldset>
  </form>
}

function packagedUpdateMessage(update: AppUpdate) {
  if (update.error) return update.error
  const v = update.version
  switch (update.status) {
    case 'checking': return '正在检查应用更新…'
    case 'available': return update.direct ? `发现新版 v${v}，可在应用内下载并安装。` : `发现新版 v${v}，可手动下载 ZIP。`
    case 'current': return '目前没有可用的应用更新。'
    case 'no-release': return 'GitHub 上暂无正式发布版本。'
    case 'no-package': return '最新发布暂无适用的 Windows 下载包。'
    case 'downloading': return '正在下载并校验更新包，请保持应用开启…'
    case 'ready': return `新版${v ? ' v' + v : ''} 已准备好。安装时会保存数据、退出并重新启动。`
    case 'installing': return '正在保存并退出，安装完成后将自动重新启动…'
    case 'installed': return v ? `已更新到 v${v}。` : '已更新。'
    case 'rolled-back': return v ? `v${v} 未能安装，已恢复原版本。可以重新检查更新。` : '更新未安装成功，已恢复原版本。'
    default: return ''
  }
}

function UpdateCenter({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const action = useManagementAction()
  const [update, setUpdateState] = useState<AppUpdate>(() => cachedPackagedUpdate)
  const [claudePending, setClaudePending] = useState(false)

  function setUpdate(next: AppUpdate | ((current: AppUpdate) => AppUpdate)) {
    setUpdateState((current) => {
      const resolved = typeof next === 'function' ? next(current) : next
      cachedPackagedUpdate = resolved
      return resolved
    })
  }

  useEffect(() => {
    if (snapshot.appPackaged && !desk?.isMobileWeb && !cachedPackagedUpdate.status && !cachedPackagedUpdate.error) {
      let active = true
      void desk?.['app-update-status']().then(({ result, version }) => {
        if (active && result) setUpdate(current => current.status || current.error ? current : { status: result, version })
      }).catch(() => {})
      return () => { active = false }
    }
  }, [snapshot.appPackaged])

  const packagedBusy = ['checking', 'downloading', 'installing'].includes(update.status || '')
  const cli = snapshot.cliUpdates
  const localRows = (cli?.rows ?? []) as FullCliRow[]
  const managedPaths = new Map(localRows.map(row => [row.engine, row.managed]))
  const localAvailable = localRows.filter(row => !row.disabled && row.available && row.usingManaged)
  const localInstallable = localAvailable.filter(row => !row.pending && (row.backgroundDownload || !row.blockers?.length))
  const batchSummary = formatBatchSummary(cli?.batch, cli?.batchResult)
  const claude = snapshot.claudeUpdate as FullClaudeUpdate | undefined

  function runClaudeAction(verb: 'check' | 'update' | 'rollback', managedLocationId: string, scanLocation = false) {
    setClaudePending(true)
    void action.run(async () => {
      try {
        if (verb === 'check') {
          await Promise.all([desk!['claude-cli']('check'), scanLocation && desk!['cli-location-scan'](managedLocationId)])
        } else {
          await desk!['claude-cli'](verb)
        }
      } finally {
        setClaudePending(false)
      }
    }, 'Claude Code 更新操作失败，请检查服务器连接和 Docker 状态。')
  }

  return <div className="management-editor">
    <header><h2>更新中心</h2></header><Feedback {...action} />
    <Section title="应用更新">
      {snapshot.sourceAppUpdate && !desk?.isMobileWeb ? <>
        <p>当前版本 v{snapshot.appVersion} · Mac {snapshot.sourceAppUpdate.build === 'git' ? 'Git 安装版' : '源码 ZIP 版'}</p>
        <p className="tool-empty">{snapshot.sourceAppUpdate.build === 'git'
          ? <>启动时自动检查正式版。也可退出应用后，在项目目录运行 <code>git pull --ff-only</code>，再重新启动。</>
          : '首次更新会先原地接入官方 Git 仓库，再更新并重启。不会搬动聊天和配置。'}</p>
        <p role="status" data-source-app-update>{snapshot.sourceAppUpdate.error ||
          (snapshot.sourceAppUpdate.status === 'available' ? '发现新版 v' + snapshot.sourceAppUpdate.version :
            snapshot.sourceAppUpdate.status === 'checking' ? '正在检查应用更新…' :
              snapshot.sourceAppUpdate.status === 'current' ? '目前没有可用的应用更新。' :
                snapshot.sourceAppUpdate.status === 'no-release' ? 'GitHub 上暂无正式发布版本。' : '等待启动检查。')}</p>
        <div className="management-actions">
          <Button disabled={action.busy || snapshot.sourceAppUpdate.status === 'checking'} onClick={() => void action.run(async () => {
            await desk!['app-update-check']()
          }, '无法检查应用更新。')}>检查应用更新</Button>
          {snapshot.sourceAppUpdate.status === 'available' && <Button disabled={action.busy}
            onClick={() => void action.run(async () => { await desk!['app-update-install']() }, '无法安装应用更新。')}>更新并重启</Button>}
        </div>
      </> : snapshot.appPackaged && !desk?.isMobileWeb ? <>
        <p>当前版本 v{snapshot.appVersion}</p>
        <p role="status">{packagedUpdateMessage(update)}</p>
        <div className="management-actions">
          <Button disabled={action.busy || packagedBusy} onClick={() => void action.run(async () => {
            setUpdate({ status: 'checking' })
            try { setUpdate(await desk!['app-update-check']()) }
            catch (reason) { setUpdate({ status: 'idle', error: actionError(reason, '无法检查应用更新。') }); throw reason }
          }, '无法检查应用更新。')}>检查应用更新</Button>
          {update.status === 'available' && <Button disabled={action.busy || packagedBusy} onClick={() => void action.run(async () => {
            if (update.direct) {
              setUpdate({ ...update, status: 'downloading', error: '' })
              try { await desk!['app-update-prepare'](); setUpdate({ ...update, status: 'ready', error: '' }) }
              catch (reason) { setUpdate({ ...update, status: 'available', error: actionError(reason, '无法下载或验证应用更新。') }); throw reason }
            } else {
              await desk!['app-update-download']()
            }
          }, '无法下载或验证应用更新。')}>{update.direct ? '下载更新' : '在浏览器中下载新版'}</Button>}
          {update.status === 'ready' && <Button disabled={action.busy || packagedBusy} onClick={() => void action.run(async () => {
            setUpdate({ ...update, status: 'installing', error: '' })
            try {
              if (!await desk!['app-update-install']()) setUpdate({ ...update, status: 'ready', error: '' })
            } catch (reason) { setUpdate({ ...update, status: 'ready', error: actionError(reason, '无法安装应用更新。') }); throw reason }
          }, '无法安装应用更新。')}>更新并重启</Button>}
        </div>
      </> : <p>{desk?.isMobileWeb ? '请在电脑端检查和安装应用更新。' : '源码版请同步源码后重新启动。'}</p>}
    </Section>
    {cli && <Section title="CLI 更新选项">
      <label className="management-check"><Switch checked={cli.autoCheck !== false} disabled={action.busy} aria-label="启动时自动检查更新"
        onCheckedChange={(autoCheck) => void action.run(async () => { await desk!['cli-update-preference']('autoCheck', autoCheck) }, '无法保存自动检查设置。')} />启动时自动检查</label>
      <label className="management-check"><Switch checked={cli.reminders !== false} disabled={action.busy} aria-label="显示更新提醒"
        onCheckedChange={(reminders) => void action.run(async () => { await desk!['cli-update-preference']('reminders', reminders) }, '无法保存提醒设置。')} />显示更新提醒</label>
    </Section>}
    {snapshot.locations.map(location => {
      const local = location.id === 'local'
      const managed = Boolean(claude?.locationId && claude.locationId === location.id)
      const supported = local || (location.type === 'ssh' && location.os === 'linux')
      const scan = snapshot.cliLocationScan?.[location.id]
      const filteredScanRows = local && scan?.rows
        ? scan.rows.filter(row => row.unconfigured || !row.file || !sameFilePath(row.file, managedPaths.get(row.engine)))
        : scan?.rows
      const claudeBusy = claudePending || Boolean(claude?.busy) || (claude?.state === 'running' && claude?.reason !== 'connection_lost')
      const claudeMessage = !claude || claude.enabled === false
        ? '尚未配置托管服务器。'
        : claudePending
          ? '正在连接服务器…'
          : claude.reason === 'connection_lost'
            ? claudeReasons.connection_lost
            : claude.state === 'running'
              ? (claudePhases[claude.phase || ''] || '正在更新…')
              : (claudeReasons[claude.reason || ''] || (claude.available ? '有新版本可用。' : claude.latest ? '当前没有可用更新。' : '点击检查更新读取服务器版本。'))
      const renderClaude = () => claude && <div className={"management-row" + (claude.disabled ? " cli-agent-disabled" : "")}>
          <div>
            <strong>Claude Code（Relay 托管容器）</strong>
            {claude.disabled && <p>角色均已禁用 · 不参与批量检查</p>}
            <p>当前版本 {claude.installed || '待检查'} · 最新正式版 {claude.latest || '待检查'}</p>
            <p className="tool-empty" role="status">{claudeMessage}</p>
            <small className="tool-empty">更新只影响新任务，保留上一版可回退。</small>
          </div>
          <div className="management-actions">
            <Button disabled={action.busy || claude.enabled === false || claudeBusy || claude.state === 'running' || (Boolean(claude.latest) && !claude.available && !claude.preparedVersion)}
              onClick={() => runClaudeAction('update', location.id)}>一键更新</Button>
            <Button variant="outline" disabled={action.busy || claude.enabled === false || claudeBusy} onClick={() => runClaudeAction('check', location.id)}>检查 Claude Code</Button>
            <Button variant="outline" disabled={action.busy || claude.enabled === false || claudeBusy || claude.state === 'running' || !claude.canRollback}
              onClick={() => runClaudeAction('rollback', location.id)}>回退上一版</Button>
          </div>
        </div>
      const renderLocal = (row: FullCliRow) => {
        const blockers = row.blockers || []
        const canInstallOrUpdate = row.managed ? row.available : Boolean(row.latest)
        const name = engineNames[row.engine] ?? row.engine
        const rowStatus = row.pending === 'checking' ? '正在检查…'
          : row.pending === 'downloading' ? '正在后台下载，可继续使用。'
          : row.pending === 'waiting' || row.status === 'waiting' ? (blockers.length
            ? '已下载，等待以下角色空闲后自动安装：' + blockers.join('、') + '。'
            : '已下载，等待工作台允许安装，将自动重试。')
          : row.pending === 'installing' ? '正在安装…'
            : blockers.length ? '占用中 · ' + blockers.join('、')
              : cliStatusText[row.status || ''] || (row.available ? '有新版本可用。'
                : row.latest && !row.managed ? '可以安装托管版本。'
                  : row.installed && row.latest ? (row.installed === row.latest ? '已是最新版。' : '当前版本无需更新。') : '')
        const sourceSummary = (row.disabled ? '角色均已禁用 · 不参与批量检查' : row.roleCount ? `${row.usingManaged} / ${row.roleCount} 个启用角色使用托管版本` : '暂无启用角色') +
          (row.external ? ` · ${row.external} 个角色关联外部路径` : '')
        const verb = row.managed ? '更新' : '安装'
        return <div className={"management-row" + (row.disabled ? " cli-agent-disabled" : "")} key={row.engine}>
          <div>
            <strong>{engineNames[row.engine] ?? row.engine}</strong>
            <p title={row.managed || undefined}>托管版本 {row.installed || (row.managed ? '待检查' : '未安装')} · 最新版 {row.latest || '待检查'}</p>
            <small className="tool-empty">{sourceSummary}</small>
            {rowStatus && <p className="tool-empty" role="status">{rowStatus}</p>}
          </div>
          <div className="management-actions">
            {(row.canAutoInstall || row.autoInstall) && <label className="management-check cli-agent-auto">
              <Switch checked={Boolean(row.autoInstall)} disabled={action.busy || (!row.canAutoInstall && !row.autoInstall)}
                aria-label={name + ' 自动更新'}
                onCheckedChange={enabled => void action.run(async () => { await desk!['cli-update-preference']('autoInstall', enabled, row.engine) }, '无法保存自动更新设置。')} />
              自动更新
            </label>}
            <Button variant="outline" size="sm" aria-label={'检查 ' + name + ' 更新'} disabled={action.busy || Boolean(row.pending)}
              onClick={() => void action.run(async () => { await desk!['cli-update-check'](row.engine) }, '无法检查此 Agent。')}>检查</Button>
            <Button variant="outline" size="sm" aria-label={verb + ' ' + name}
              disabled={action.busy || Boolean(cli?.batch) || Boolean(row.pending) || (!row.backgroundDownload && Boolean(blockers.length)) || !canInstallOrUpdate}
            onClick={() => {
              if (confirm(row.managed ? '更新此 CLI？' : '安装此托管 CLI？')) {
                void action.run(async () => { await desk!['cli-update-install'](row.engine) }, '无法更新 CLI。')
              }
            }}>{verb}</Button>
          </div>
        </div>
      }
      const renderScan = (row: NonNullable<typeof filteredScanRows>[number], index: number) => <div className={"management-row" + (row.disabled ? " cli-agent-disabled" : "")} key={row.engine + ':' + index}>
          <div>
            <strong>{engineNames[row.engine] ?? row.engine}</strong>
            <p>{[
              row.disabled && '角色均已禁用 · 不参与批量检查',
              row.unconfigured ? '已安装，未配置为角色' : row.roles.join('、'),
              row.installed ? '当前版本 ' + row.installed : row.file ? '未识别版本' : '未找到程序',
              row.latest && '官方最新公开版 ' + row.latest + (row.available ? '（有较新版本）' : ''),
              !row.supported && '当前未适配在此位置运行',
            ].filter(Boolean).join(' · ')}</p>
            {row.file && <small className="tool-empty">{row.file}</small>}
          </div>
          <Button variant="outline" size="sm" aria-label={'检查 ' + (engineNames[row.engine] ?? row.engine) + ' 更新'}
            disabled={!supported || action.busy || scan?.status === 'checking' || Boolean(scan?.checkingEngine)}
            onClick={() => void action.run(async () => { await desk!['cli-location-scan'](location.id, row.engine) }, '无法检查此 Agent。')}>检查</Button>
        </div>
      return <Section key={location.id} title={location.name}>
        <div className="management-actions">
          <Button disabled={!supported || action.busy || scan?.status === 'checking' || (local && Boolean(cli?.batch)) || (managed && !claude?.disabled && claudeBusy)}
            onClick={() => {
              if (managed && !claude?.disabled) { runClaudeAction('check', location.id, true); return }
              void action.run(async () => {
                if (local) await desk!['cli-update-check']('local')
                else await desk!['cli-location-scan'](location.id)
              }, '无法检查此位置。')
            }}>检查更新</Button>
          {local && localAvailable.length > 0 && <Button disabled={action.busy || Boolean(cli?.batch) || !localInstallable.length} onClick={() => {
            if (confirm('更新由工作台管理的本机可用 CLI？')) void action.run(async () => { await desk!['cli-update-install']('local') }, '无法更新 CLI。')
          }}>更新全部可用 CLI</Button>}
        </div>
        {local && <p className="tool-empty">开启后，工作台运行期间自动检查并安装该 Agent 的更新，不打断正在运行的任务。</p>}
        {local && batchSummary && <p className="tool-empty" role="status">{batchSummary}</p>}
        {managed && !claude?.disabled && renderClaude()}
        {local && localRows.filter(row => !row.disabled).map(renderLocal)}
        {managed && <p className="tool-empty">以下为 SSH 宿主机上的 CLI，不含 Relay 托管容器。</p>}
        {scan?.status === 'failed' && <p role="status">无法扫描此位置，请到「位置」测试连接后重试。</p>}
        {(scan?.status === 'checking' || scan?.checkingEngine) && <p role="status">正在检查版本并查找已安装的 Agent…</p>}
        {!supported && <p>此位置不支持 CLI 扫描。</p>}
        {filteredScanRows?.filter(row => !row.disabled).map(renderScan)}
        {local && localRows.filter(row => row.disabled).map(renderLocal)}
        {managed && claude?.disabled && renderClaude()}
        {filteredScanRows?.filter(row => row.disabled).map(renderScan)}
        {scan?.status === 'complete' && !filteredScanRows?.some(row => row.unconfigured) && <p className="tool-empty">未发现其他已安装的 Agent。</p>}
      </Section>
    })}
  </div>
}

function resolveGuideDomain(rawUrl: string) {
  const raw = rawUrl.trim()
  const fallbackOrigin = 'https://mcp.example.com'
  if (!raw) return { host: 'mcp.example.com', origin: fallbackOrigin }
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (parsed.hostname) return { host: parsed.hostname, origin: parsed.origin }
  } catch {}
  return { host: 'mcp.example.com', origin: fallbackOrigin }
}

function formatShortTime(ts?: number) {
  if (!ts) return '未知'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function PhoneGuideDialog({ publicUrl, close, onCopy }: { publicUrl: string; close: () => void; onCopy: (text: string, label: string) => void }) {
  const { host, origin } = resolveGuideDomain(publicUrl)
  const gatewayLoopback = '127.0.0.1:18080'
  const gatewayLoopbackUrl = `http://${gatewayLoopback}`
  const nodeQuickCmd = [
    'mkdir -p ~/mcp-gateway',
    '# 将本仓库的 server/mcp-oauth-gateway/gateway.cjs 上传到 ~/mcp-gateway/gateway.cjs',
    `ISSUER="${origin}" \\`,
    'LISTEN_HOST="127.0.0.1" \\',
    'LISTEN_PORT="18080" \\',
    'PHONE_BRIDGE_ENABLED="1" \\',
    'STATE_FILE="$HOME/mcp-gateway/oauth-state.json" \\',
    'TUNNEL_ENV_FILE="$HOME/.windows-mcp/tunnel.env" \\',
    'node ~/mcp-gateway/gateway.cjs',
  ].join('\n')
  const systemdUnit = [
    '[Unit]',
    'Description=AI Team Remote Gateway',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'User=<你的SSH用户名>',
    'WorkingDirectory=/home/<你的SSH用户名>/mcp-gateway',
    `Environment=ISSUER=${origin}`,
    'Environment=LISTEN_HOST=127.0.0.1',
    'Environment=LISTEN_PORT=18080',
    'Environment=PHONE_BRIDGE_ENABLED=1',
    'Environment=STATE_FILE=/home/<你的SSH用户名>/mcp-gateway/oauth-state.json',
    'Environment=TUNNEL_ENV_FILE=/home/<你的SSH用户名>/.windows-mcp/tunnel.env',
    'ExecStart=/usr/bin/node /home/<你的SSH用户名>/mcp-gateway/gateway.cjs',
    'Restart=always',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n')
  const caddyConfig = `${host} {\n    reverse_proxy ${gatewayLoopback}\n}`
  const nginxConfig = [
    'server {',
    '    listen 443 ssl http2;',
    `    server_name ${host};`,
    '    ssl_certificate     /path/to/fullchain.pem;',
    '    ssl_certificate_key /path/to/privkey.pem;',
    '',
    '    location / {',
    `        proxy_pass ${gatewayLoopbackUrl};`,
    '        proxy_http_version 1.1;',
    '        proxy_set_header Upgrade $http_upgrade;',
    '        proxy_set_header Connection "upgrade";',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_read_timeout 3600s;',
    '    }',
    '}',
  ].join('\n')

  const codeBlock = (title: string, code: string) => <div className="code-block">
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
      <small className="tool-empty">{title}</small>
      <Button type="button" size="sm" variant="ghost" onClick={() => onCopy(code, title)}>复制</Button>
    </div>
    <pre><code>{code}</code></pre>
  </div>

  return <dialog className="workspace-dialog" aria-label="公网远程访问自建指引" style={{ width: 'min(760px, 94vw)' }}
    ref={node => { if (node && !node.open) node.showModal() }} onClose={close}>
    <h2>公网远程访问自建指引</h2>
    <div style={{ display: 'grid', gap: 12 }}>
      <Section title="整体原理">
        <p className="tool-empty">本机 AI 小队通过 SSH 反向隧道将本地手机桥接端口同步到服务器上的 <code>~/.windows-mcp/tunnel.env</code>；服务器运行 <code>gateway.cjs</code>（仅监听 <code>{gatewayLoopback}</code>），再由 HTTPS 反向代理把 <code>/app/</code> 与 WebSocket 暴露给手机浏览器访问。</p>
      </Section>
      <Section title="准备工作">
        <ul>
          <li>一台可连外网的 Linux 服务器（支持 SSH 登录，安装 Node.js 20+）。</li>
          <li>一个域名或子域名（示例：<code>{host}</code>），DNS 解析指向该服务器。</li>
          <li>免服务器替代方案：使用 Tailscale / ZeroTier 等异地组网工具，直接通过局域网地址访问。</li>
        </ul>
      </Section>
      <Section title="步骤 1：在服务器启动网关（Node.js）">
        <p className="tool-empty">建议使用与 AI 小队「位置」中相同的 SSH 用户运行网关，可直接读取 <code>~/.windows-mcp/tunnel.env</code>。</p>
        {codeBlock('快速启动测试（命令行）', nodeQuickCmd)}
        <details><summary>常驻后台示例（systemd 服务配置）</summary>
          {codeBlock('/etc/systemd/system/ai-team-gateway.service', systemdUnit)}
        </details>
      </Section>
      <Section title="步骤 2：配置 HTTPS 与 WebSocket 反向代理">
        {codeBlock('Caddyfile 示例', caddyConfig)}
        <details><summary>Nginx 替代配置示例</summary>
          {codeBlock('Nginx site 配置示例', nginxConfig)}
        </details>
      </Section>
      <Section title="步骤 3：在 AI 小队中开启通道并登录">
        <ol>
          <li>在「位置」中添加 Linux SSH 服务器，勾选同步服务器隧道配置并启动隧道。</li>
          <li>回到「手机连接」，开启局域网连接服务，填入域名 <code>{origin}</code> 后点击「保存并启用公网访问」。</li>
          <li>生成连接密钥后打开 <code>{origin}/app/workbench/</code> 粘贴登录，或直接生成公网二维码扫码登录。</li>
        </ol>
      </Section>
      <Section title="步骤 4：自检与常见排查">
        <p className="tool-empty">在浏览器访问 <code>{origin}/healthz</code>，返回 JSON 同时包含 <code>"ok": true</code> 与 <code>"phoneBridgeConfigured": true</code> 即表示链路已打通。</p>
      </Section>
    </div>
    <footer><Button type="button" onClick={close}>我知道了</Button></footer>
  </dialog>
}

function PhoneSettings({ initial }: { initial?: PhoneState | null }) {
  const [response, setResponse] = useState<{ baseline: typeof initial; value: PhoneState }>()
  const value = response?.baseline === initial ? response?.value || initial : initial
  const action = useManagementAction()
  const [issuedKey, setIssuedKey] = useState<{ id: string; key: string; expiresAt?: number }>()
  const [guideOpen, setGuideOpen] = useState(false)
  const [renewDevice, setRenewDevice] = useState<PhoneState['devices'][number]>()
  const [renewDays, setRenewDays] = useState('30')
  const [address, setAddress] = useState(() => value?.displayAddress || value?.addresses?.[0]?.address || '127.0.0.1')
  const [port, setPort] = useState(() => String(value?.preferredPort || value?.port || 18765))
  const [publicBaseUrl, setPublicBaseUrl] = useState(() => value?.publicBaseUrl || '')
  const [remoteLocationId, setRemoteLocationId] = useState(() => value?.remoteLocationId || '')

  useEffect(() => {
    if (!value) return
    setAddress(value.displayAddress || value.addresses?.[0]?.address || '127.0.0.1')
    setPort(String(value.preferredPort || value.port || 18765))
  }, [value?.displayAddress, value?.preferredPort, value?.port])

  useEffect(() => {
    if (!value) return
    setPublicBaseUrl(value.publicBaseUrl || '')
    setRemoteLocationId(value.remoteLocationId || '')
  }, [value?.publicBaseUrl, value?.remoteLocationId])

  const rawPairing = value?.pairing as FullPairing | null | undefined
  const pairing = rawPairing && !(rawPairing.mode === 'public' && !value?.remoteEnabled) ? rawPairing : null
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])

  const perform = (request: () => Promise<PhoneState>, message?: string) => void action.run(async () => {
    setResponse({ baseline: initial, value: await request() })
    if (message) action.setNotice(message)
  }, '手机连接操作未完成，请检查网络、端口或隧道状态。')

  function copyText(text: string, label: string) {
    void action.run(async () => {
      await desk!.copy(text)
      action.setNotice(`已复制${label}。`)
    }, `无法复制${label}。`)
  }

  async function enableRemoteAccess() {
    const trimmedUrl = publicBaseUrl.trim()
    if (!trimmedUrl) throw new Error('请先填写公网网关 HTTPS 域名，例如 https://mcp.example.com。')
    if (!value?.running) {
      await desk!['phone-start']({ displayAddress: address, port: Number(port) })
    }
    const next = await desk!['phone-settings']({
      publicBaseUrl: trimmedUrl,
      remoteLocationId,
      remoteEnabled: true,
    })
    setResponse({ baseline: initial, value: next })
    return trimmedUrl
  }

  const remoteStatusText = !value?.remoteEnabled
    ? '未开启'
    : !value.running
      ? '已配置，请先开启上方「局域网连接」'
      : value.remoteTunnel?.ready
        ? `公网隧道已打通（${value.remoteTunnel.activeLocationName || '已连接'}）`
        : '等待反向隧道连接（请先在「位置」启动已同步配置的隧道）'

  return <div className="management-editor">
    <header><h2>手机连接</h2><Button variant="outline" disabled={action.busy} onClick={() => perform(() => desk!['phone-status']())}>刷新状态</Button></header>
    <Feedback {...action} />
    {value && <>
      <form onSubmit={(event) => {
        event.preventDefault()
        perform(() => desk!['phone-start']({ displayAddress: address, port: Number(port) }), '连接服务已启动。')
      }}>
        <Section title="局域网连接">
          <p>{value.running ? `运行中 · 端口 ${value.port}` : '连接服务未启动'}{value.connectedCount ? ` · 当前在线 ${value.connectedCount} 台` : ''}</p>
          <p className="tool-empty">手机和电脑在同一 Wi-Fi 时直接使用局域网地址；公网隧道也依赖此本机服务。</p>
          <div className="management-fields">
            <label>网卡地址<select name="address" value={address} onChange={(event) => setAddress(event.target.value)}>
              {value.addresses.length ? <>
                {!value.addresses.some((item) => item.address === address) && <option value={address}>{address}</option>}
                {value.addresses.map((item) => <option key={item.address} value={item.address}>{item.address}（{item.name}）</option>)}
              </> : <option value="127.0.0.1">未检测到局域网 IPv4（127.0.0.1）</option>}
            </select></label>
            <label>端口<input name="port" type="number" min={1024} max={65535} required value={port}
              onChange={(event) => setPort(event.target.value)} /></label>
          </div>
          {value.lanUrl && <div className="management-actions">
            <code>{value.lanUrl}</code>
            <Button type="button" size="sm" variant="outline" disabled={action.busy}
              onClick={() => copyText(value.lanUrl, '局域网地址')}>复制局域网地址</Button>
          </div>}
          <div className="management-actions">
            <Button type="submit" disabled={action.busy}>{value.running ? '应用网卡与端口' : '开启连接服务'}</Button>
            <Button type="button" variant="outline" disabled={action.busy} onClick={() => perform(async () => {
              const targetPort = Number(port)
              if (!value.running || targetPort !== value.port) {
                await desk!['phone-start']({ displayAddress: address, port: targetPort })
              }
              return desk!['phone-pair']({ mode: 'lan', address })
            })}>{pairing?.mode === 'lan' ? '刷新局域网配对码' : '生成局域网配对码'}</Button>
            {value.running && <Button type="button" variant="ghost" disabled={action.busy}
              onClick={() => perform(() => desk!['phone-stop'](), '连接服务已停止。')}>停止服务</Button>}
          </div>
        </Section>
      </form>
      {value.remoteTunnelSupported && <form onSubmit={(event) => {
        event.preventDefault()
        void action.run(async () => {
          await enableRemoteAccess()
          action.setNotice('公网访问已保存并启用。')
        }, '无法启用公网访问，请检查公网域名与本机连接服务。')
      }}>
        <Section title="公网远程访问（自建网关，可选）">
          <div className="management-actions" style={{ justifyContent: 'space-between' }}>
            <p role="status">公网状态 · {remoteStatusText}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setGuideOpen(true)}>公网自建指引</Button>
          </div>
          <p className="tool-empty">外出使用手机流量或其他 Wi-Fi 时，可通过自建的 HTTPS 网关连回本机；同 Wi-Fi 直接使用上方局域网地址即可。</p>
          <div className="management-fields">
            <label>网关 HTTPS 地址<input name="url" type="url" value={publicBaseUrl}
              placeholder="https://mcp.example.com" onChange={(event) => setPublicBaseUrl(event.target.value)} /></label>
            <label>隧道位置<select name="location" value={remoteLocationId} onChange={(event) => setRemoteLocationId(event.target.value)}>
              <option value="">自动选择已连接隧道</option>
              {value.remoteTunnel.candidates.map((item) => <option key={item.id} value={item.id}>
                {item.name}（{item.state === 'ready' ? '已连接' : '未连接'}）
              </option>)}
            </select></label>
          </div>
          {value.remoteEnabled && value.publicUrl && <div className="management-actions">
            <code>{value.publicUrl}</code>
            <Button type="button" size="sm" variant="outline" disabled={action.busy}
              onClick={() => copyText(value.publicUrl!, '公网地址')}>复制公网地址</Button>
          </div>}
          <div className="management-actions">
            <Button type="submit" disabled={action.busy}>{value.remoteEnabled ? '保存公网配置' : '保存并启用公网访问'}</Button>
            {value.remoteEnabled && <Button type="button" variant="ghost" disabled={action.busy}
              onClick={() => perform(() => desk!['phone-settings']({ remoteEnabled: false }), '公网访问已关闭。')}>关闭公网访问</Button>}
            <Button type="button" variant="outline" disabled={action.busy} onClick={() => void action.run(async () => {
              const baseUrl = await enableRemoteAccess()
              const next = await desk!['phone-pair']({ mode: 'public', baseUrl })
              setResponse({ baseline: initial, value: next })
            }, '无法生成公网配对码，请检查公网域名与连接服务。')}>{pairing?.mode === 'public' ? '刷新公网配对码' : '生成公网配对码'}</Button>
          </div>
        </Section>
      </form>}
      {pairing && <Section title={pairing.mode === 'public' ? '公网手机配对' : '局域网手机配对'}>
        {pairing.expiresAt > now ? <div className="phone-pairing"><img src={pairing.qr} alt="手机配对二维码" />
          <div>
            <p>请在手机上扫描，{Math.ceil((pairing.expiresAt - now) / 1000)} 秒后过期。配对成功后自动失效。</p>
            <div className="management-actions">
              <Button variant="outline" disabled={action.busy} onClick={() => copyText(pairing.url, '配对链接')}>复制配对链接</Button>
              {pairing.token && <Button variant="ghost" disabled={action.busy} onClick={() => copyText(pairing.token!, '配对码')}>仅复制配对码</Button>}
            </div>
          </div>
        </div> : <p>配对码已过期，请重新生成。</p>}
      </Section>}
      <form onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        void action.run(async () => {
          const key = await desk!['phone-key-create']({ name: String(data.get('name')).trim(), days: Number(data.get('days')) })
          setIssuedKey(key)
          form.reset()
        }, '无法生成连接密钥，请检查设备名称、有效期和已授权设备数量。')
      }}>
        <Section title="连接密钥">
          <div className="management-fields">
            <label>设备名称<input name="name" required maxLength={60} placeholder="例如：我的手机 / 远程浏览器" /></label>
            <label>有效天数<input name="days" type="number" required min={1} defaultValue={value.defaultDeviceDays} /></label>
          </div>
          <Button type="submit" disabled={action.busy}>生成连接密钥</Button>
          {issuedKey && <>
            <p>请复制密钥到手机。离开此设置后将无法再次查看密钥。</p>
            <label>新连接密钥<input value={issuedKey.key} readOnly autoComplete="off" /></label>
            <div className="management-actions">
              <Button type="button" variant="outline" onClick={() => copyText(issuedKey.key, '密钥')}>复制密钥</Button>
              {value.remoteEnabled && value.publicUrl && <Button type="button" variant="ghost" onClick={() => copyText(value.publicUrl!, '公网地址')}>复制公网地址</Button>}
              {value.lanUrl && <Button type="button" variant="ghost" onClick={() => copyText(value.lanUrl, '局域网地址')}>复制局域网地址</Button>}
              <Button type="button" variant="ghost" onClick={() => setIssuedKey(undefined)}>隐藏密钥</Button>
            </div>
          </>}
        </Section>
      </form>
      <Section title={`已连接设备（${value.devices.length}）`}>
        <div className="management-actions" style={{ justifyContent: 'space-between' }}>
          <label className="management-check"><Switch checked={value.allowSensitiveRemote} disabled={action.busy}
            aria-label="允许手机端执行重启 / 退出等敏感操作" onCheckedChange={(checked) => {
              if (!checked || confirm('允许已配对的手机执行重启 / 退出等敏感操作？')) perform(() => desk!['phone-settings']({ allowSensitiveRemote: checked }))
            }} />允许手机端执行重启 / 退出等敏感操作</label>
          {!!value.devices.length && <Button type="button" variant="destructive" size="sm" disabled={action.busy} onClick={() => {
            if (confirm('确认撤销所有手机连接授权？现有连接会立即断开。')) {
              setIssuedKey(undefined)
              perform(() => desk!['phone-revoke']('all'), '已撤销全部设备授权。')
            }
          }}>全部撤销</Button>}
        </div>
        <p className="tool-empty">默认关闭，避免在手机上误触导致电脑端 AI 小队退出。撤销授权后会立即断开对应连接。</p>
        {!value.devices.length && <p>暂无已配对设备。</p>}
        {value.devices.map((device) => {
          const isExpired = Boolean(device.expired || device.expiresAt <= now)
          const activityText = device.lastSeenAt
            ? `最近活跃 ${formatShortTime(device.lastSeenAt)}${device.lastIp ? ' · IP ' + device.lastIp : ''}`
            : '尚未连接'
          return <div className="management-row" key={device.id}>
            <div>
              <p>{device.name} · {device.online ? '在线' : '离线'}{isExpired ? ' · 已过期' : device.expiring ? ' · 即将到期' : ''}</p>
              <small className="tool-empty">{activityText}</small><br />
              <small className="tool-empty">{isExpired ? '已于 ' : '有效至 '}{new Date(device.expiresAt).toLocaleString('zh-CN')}{isExpired ? ' 过期' : ''}</small>
            </div>
            <div className="management-actions">
              <Button variant="outline" size="sm" disabled={action.busy} onClick={() => {
                setRenewDevice(device)
                setRenewDays(String(value.defaultDeviceDays))
              }}>续期</Button>
              <Button variant="outline" size="sm" disabled={action.busy} onClick={() => {
                if (confirm('撤销此设备的访问权限？')) {
                  if (issuedKey?.id === device.id) setIssuedKey(undefined)
                  perform(() => desk!['phone-revoke'](device.id), '设备访问权限已撤销。')
                }
              }}>撤销访问</Button>
            </div>
          </div>
        })}
      </Section>
    </>}
    {guideOpen && <PhoneGuideDialog publicUrl={publicBaseUrl || value?.publicBaseUrl || ''} close={() => setGuideOpen(false)} onCopy={copyText} />}
    {renewDevice && <dialog className="workspace-dialog" aria-label="续期连接授权"
      ref={node => { if (node && !node.open) node.showModal() }} onClose={() => setRenewDevice(undefined)}>
      <form className="chat-settings-form" onSubmit={(event) => {
        event.preventDefault()
        const target = renewDevice
        const days = Number(renewDays)
        setRenewDevice(undefined)
        perform(() => desk!['phone-key-renew'](target.id, days), '设备授权已续期。')
      }}>
        <h2>续期连接授权</h2>
        <p>{renewDevice.name} · 原到期时间 {new Date(renewDevice.expiresAt).toLocaleString('zh-CN')}</p>
        <label className="dialog-field">延长天数<input type="number" min={1} step={1} required value={renewDays}
          onChange={(event) => setRenewDays(event.target.value)} /></label>
        <p className="tool-empty">未到期的授权从原到期时间延长；已经到期的授权从现在重新计时，密钥值保持不变。</p>
        <footer>
          <Button type="button" variant="ghost" onClick={() => setRenewDevice(undefined)}>取消</Button>
          <Button type="submit" disabled={action.busy}>确认续期</Button>
        </footer>
      </form>
    </dialog>}
  </div>
}
