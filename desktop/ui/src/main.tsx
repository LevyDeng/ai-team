import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, Ellipsis, Folder, MapPin, MessageCircle, Plus, Search, Settings, Settings2, Sparkles, Users } from 'lucide-react'
import { actionError, desk, themePreferences, type ThemePreference } from '@/api/desk'
import { readSendShortcut, sendShortcutKey, type SendShortcut } from '@/lib/send-shortcut'
import type { LoginResult } from '@/api/management'
import { LocationsPage } from '@/components/manage/locations'
import { RolesPage } from '@/components/manage/roles'
import { SettingsPage } from '@/components/manage/settings'
import { SkillsPage } from '@/components/manage/skills'
import { Button } from '@/components/ui/button'
import { Avatar, History } from '@/components/chat/history'
import { ToolsDrawer } from '@/components/tools/drawer'
import { UsageDialog } from '@/components/tools/usage'
import { Switch } from '@/components/ui/switch'
import { Composer } from '@/components/chat/composer'
import { ImportProjects, NewChat } from '@/components/chat/project-dialogs'
import { connectWorkspace, useWorkspace } from '@/stores/workspace'
import brandIcon from '../../workbench/icons/app-icon-v2.svg'
import './styles/index.css'

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
function subscribeColorScheme(notify: () => void) {
  colorScheme.addEventListener('change', notify)
  return () => colorScheme.removeEventListener('change', notify)
}

const filters = [['all', '全部'], ['direct', '单聊'], ['group', '群聊'], ['workflow', '工作流']] as const
type Filter = typeof filters[number][0]

const pages = [
  { id: 'projects', label: '项目', Icon: Folder }, { id: 'roles', label: '角色', Icon: Users },
  { id: 'skills', label: '技能', Icon: Sparkles }, { id: 'locations', label: '位置', Icon: MapPin },
  { id: 'settings', label: '设置', Icon: Settings },
] as const
type Page = typeof pages[number]['id']

function App() {
  const snapshot = useWorkspace((state) => state.snapshot)
  const connection = useWorkspace((state) => state.connection)
  const fullScreen = useWorkspace((state) => state.fullScreen)
  const darkSystem = useSyncExternalStore(subscribeColorScheme, () => colorScheme.matches)
  const preference = snapshot?.settings.theme ?? 'system'
  const theme = preference === 'system' ? (darkSystem ? 'dark' : 'light') : preference
  const [pendingTheme, setPendingTheme] = useState<ThemePreference>()
  const [switching, setSwitching] = useState(false)
  const [selectedProject, setProject] = useState('')
  const [selectedChat, setChat] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [sendShortcut, setSendShortcut] = useState(readSendShortcut)
  const [page, setPage] = useState<Page>('projects')
  const [login, setLogin] = useState<LoginResult>()
  const showingChat = page === 'projects'
  const [dialog, setDialog] = useState<'new' | 'import' | 'chat-settings' | 'usage'>()
  const [error, setError] = useState('')
  const projects = snapshot?.projects || []
  const project = projects.find((item) => item.id === (selectedProject || snapshot?.settings.lastProjectId)) || projects[0]
  const chats = (snapshot?.chats || []).filter((chat) => chat.projectId === project?.id)
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const filtered = chats.filter((chat) => (filter === 'all' ||
    (chat.workflow ? filter === 'workflow' : chat.roleIds.length > 1 ? filter === 'group' : filter === 'direct')) &&
    (chat.name + ' ' + (chat.lastMessage?.text || '')).toLowerCase().includes(query.trim().toLowerCase()))
  const chat = chats.find((item) => item.id === selectedChat) || filtered[0]
  const participants = chat?.roleIds.flatMap((id) => snapshot?.roles.find((role) => role.id === id) || []) || []

  useEffect(connectWorkspace, [])
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])

  async function chooseProject(id: string) {
    setLogin(undefined)
    setProject(id)
    setChat('')
    setQuery('')
    setFilter('all')
    try { await desk?.['project-select'](id) }
    catch (reason) { setError(actionError(reason, '无法保存当前项目选择。')) }
  }

  async function openLogin(result: LoginResult) {
    if (!result.projectId) return
    await chooseProject(result.projectId)
    setLogin(result)
    setPage('projects')
  }

  function changeSendShortcut(value: SendShortcut) {
    localStorage.setItem(sendShortcutKey, value)
    setSendShortcut(value)
  }

  async function changeTheme(value: ThemePreference) {
    if (!desk) return
    setError('')
    setPendingTheme(value)
    try { await desk['theme-set'](value) }
    catch { setError('无法保存主题，请重试。') }
    finally { setPendingTheme(undefined) }
  }

  async function switchToLegacy() {
    if (!desk) return
    setError('')
    setSwitching(true)
    try { await desk['ui-legacy']() }
    catch { setError('无法切换到旧版工作台，请重试。') }
    finally { setSwitching(false) }
  }

  async function workbenchAction(action: 'workbench-restart' | 'workbench-quit' | 'workbench-support') {
    try { await desk?.[action]() }
    catch (reason) { setError(actionError(reason, '无法执行工作台操作。')) }
  }

  const dialogLabels = { new: '新建对话', import: '导入项目', 'chat-settings': '对话设置', usage: '帐号用量' }

  return <div className="workspace" data-platform={desk?.platform} data-full-screen={fullScreen}>
    <header className="titlebar">
      <img className="title-logo" src={brandIcon} alt="AI 小队" />
      {showingChat && <div className="project-picker">
        <select aria-label="切换项目" value={project?.id || ''} disabled={!projects.length} onChange={(event) => void chooseProject(event.target.value)}>
          {!projects.length && <option value="">没有项目</option>}
          {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        <Button variant="ghost" size="icon-sm" aria-label="导入项目" title="导入项目" onClick={() => setDialog('import')} disabled={!snapshot}><Folder /></Button>
      </div>}
      <div className="title-chat"><h1>{showingChat ? chat?.name || '对话' : pages.find((item) => item.id === page)?.label}</h1>
        {showingChat && !!participants.length && <div className="participants" aria-label={participants.map((role) => role.name).join('、')}>
          {participants.slice(0, 5).map((role) => <Avatar key={role.id} role={role} />)}
        </div>}
      </div>
      {showingChat && chat && <Button variant="ghost" size="icon-sm" aria-label="对话设置" title="对话设置" disabled={!!chat.disbandedAt}
        onClick={() => setDialog('chat-settings')}><Settings2 /></Button>}
      <details className="app-menu"><summary aria-label="工作台设置" title="工作台设置"><Ellipsis size={19} /></summary>
        <div className="app-menu-panel">
          <label>界面主题<select value={pendingTheme ?? preference} disabled={!snapshot || pendingTheme !== undefined}
            onChange={(event) => void changeTheme(event.target.value as ThemePreference)}>
            {themePreferences.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <Button variant="ghost" size="sm" disabled={!snapshot} onClick={() => setDialog('usage')}>帐号用量</Button>
          {snapshot && <label className="awake-control"><Switch checked={snapshot.settings.keepAwake === true}
            aria-label="保持唤醒" onCheckedChange={(checked) => void desk?.settings({ keepAwake: checked, maxJobs: snapshot.settings.maxJobs })
              .catch((reason) => setError(actionError(reason, '无法更改唤醒设置。')))} />保持唤醒</label>}
          <Button variant="ghost" size="sm" disabled={!desk} onClick={() => void workbenchAction('workbench-restart')}>重启工作台</Button>
          <Button variant="ghost" size="sm" disabled={!desk} onClick={() => void workbenchAction('workbench-quit')}>退出工作台</Button>
          <Button variant="ghost" size="sm" disabled={!desk} onClick={() => void workbenchAction('workbench-support')}>帮助与反馈</Button>
          <Button variant="ghost" size="sm" disabled={!desk || switching} onClick={() => void switchToLegacy()}>
            <ArrowLeft aria-hidden="true" />返回旧版</Button>
        </div>
      </details>
    </header>
    <nav className="rail" aria-label="工作区">
      {pages.map(({ id, label, Icon }) => <Button key={id} variant="ghost" title={label}
        aria-current={page === id ? 'page' : undefined} onClick={() => { setPage(id); setLogin(undefined) }}>
        <Icon aria-hidden="true" /><span>{label}</span>
      </Button>)}
    </nav>
    {!showingChat && snapshot && <div className="management-workspace">
      {page === 'roles' && <RolesPage snapshot={snapshot} openLogin={(result) => void openLogin(result)} />}
      {page === 'skills' && <SkillsPage snapshot={snapshot} />}
      {page === 'locations' && <LocationsPage snapshot={snapshot} />}
      {page === 'settings' && <SettingsPage snapshot={snapshot} shortcut={sendShortcut} changeShortcut={changeSendShortcut} />}
    </div>}
    {!showingChat && !snapshot && <main className="management-workspace"><p role="status">
      {connection === 'connecting' ? '正在连接工作台…' : '未连接到工作台'}</p></main>}
    <div className="project-workspace" hidden={!showingChat}>
    <aside className="projects">
      <header><h2>会话</h2><Button variant="ghost" size="icon-sm" aria-label="新建对话" disabled={!project} onClick={() => setDialog('new')}><Plus /></Button></header>
      <label className="chat-filter"><Search size={15} aria-hidden="true" />
        <input type="search" aria-label="筛选会话" placeholder="搜索会话" value={query} onChange={(event) => { setQuery(event.target.value); setChat('') }} /></label>
      <div className="filters" role="group" aria-label="会话类型">
        {filters.map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setChat('') }}>{label}</button>)}
      </div>
      {connection === 'connecting' && <p role="status">正在读取项目…</p>}
      {connection === 'unavailable' && <p role="status">未连接到工作台</p>}
      {snapshot && !filtered.length && <p className="empty-list">{query ? '没有匹配的会话' : '暂无会话'}</p>}
      <ul className="chat-list">{filtered.map((item) => <li key={item.id}>
        <button type="button" aria-current={chat?.id === item.id ? 'true' : undefined} onClick={() => setChat(item.id)}>
          {item.roleIds.length > 1 ? <Users size={17} /> : <MessageCircle size={17} />}
          <span><strong>{item.name}{item.unread && <i className="unread-dot" aria-label="未读" />}</strong>
          <small>{item.lastMessage?.text || (item.workflow ? '工作流' : `${item.roleIds.length} 位角色`)}</small></span>
        </button></li>)}</ul>
      {snapshot && <footer>版本 {snapshot.appVersion}</footer>}
    </aside>
    <main className="chat-main">
      {error && <p className="workspace-error" role="alert">{error}</p>}
      {chat && snapshot ? <><History key={'history-' + chat.id} chat={chat} roles={snapshot.roles} />
        <Composer key={'composer-' + chat.id} chat={chat} snapshot={snapshot} shortcut={sendShortcut} /></> :
        <div className="chat-empty"><MessageCircle /><h2>开始一段对话</h2>
          {project && <Button size="sm" variant="secondary" onClick={() => setDialog('new')}>新建对话</Button>}</div>}
    </main>
    <ToolsDrawer key={(project?.id || 'tools') + (login?.terminalId || '')} project={project} chat={chat}
      roles={snapshot?.roles || []} loginTerminalId={login?.projectId === project?.id ? login?.terminalId : undefined} />
    </div>
    {dialog && <dialog className="workspace-dialog" aria-label={dialogLabels[dialog]}
      ref={(node) => { if (node && !node.open) node.showModal() }} onClose={() => setDialog(undefined)}>
      {dialog === 'import' && <ImportProjects locations={snapshot?.locations || []} close={() => setDialog(undefined)} onImported={(id) => void chooseProject(id)} />}
      {dialog === 'usage' && snapshot && <UsageDialog snapshot={snapshot} close={() => setDialog(undefined)} />}
      {(dialog === 'new' || dialog === 'chat-settings') && project && snapshot && <NewChat
        project={project} roles={snapshot.roles} chat={dialog === 'chat-settings' ? chat : undefined}
        close={() => setDialog(undefined)} onCreated={(id) => { setFilter('all'); setQuery(''); setChat(id) }} />}
    </dialog>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
