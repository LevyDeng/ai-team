import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, Brain } from 'lucide-react'
import '../../workbench/memory-policy.js'
import '../../workbench/memory-ui.js'
import '../../workbench/memory-ui.css'
import '../../workbench/resource-ui.js'
import { BookOpen, Folder, List, MapPin, Menu, MessageCircle, Plus, Search, Settings, Settings2, Smartphone, Sparkles, Users, X } from 'lucide-react'
import { actionError, desk, type Message } from '@/api/desk'
import { readSendShortcut, sendShortcutKey, type SendShortcut } from '@/lib/send-shortcut'
import type { LoginResult, PhoneKeyState } from '@/api/management'
import { LocationsPage } from '@/components/manage/locations'
import { RolesPage } from '@/components/manage/roles'
import { SettingsPage, type SettingsSection } from '@/components/manage/settings'
import { SkillsPage } from '@/components/manage/skills'
import { Button } from '@/components/ui/button'
import { Avatar, History } from '@/components/chat/history'
import { ChatAction, handoffTargets } from '@/components/chat/chat-actions'
import { RunConversation } from '@/components/chat/workflow-records'
import { ToolsDrawer } from '@/components/tools/drawer'
import { GitBadge, BusyWorkspace, type OpenChange } from '@/components/tools/git-chat'
import { directoryFor, useGitStatus, workingPath, type GitOpen, type GitRequest } from '@/api/git'
import { UsageDialog } from '@/components/tools/usage'
import { WorkbenchMenu } from '@/components/workbench-menu'
import { MobileLandscapeButton, useMobileLayout, useMobileReading, useMobileSidebar, useMobileViewport } from '@/components/mobile-view'
import { WorkflowPanel } from '@/components/chat/workflows'
import { ChatRoleEditor } from '@/components/chat/chat-role-settings'
import { Composer, readComposerDraft, supportsQuickModel } from '@/components/chat/composer'
import { ImportProjects, NewChat } from '@/components/chat/project-dialogs'
import { MessageSearch, type MessageJump, type SearchLocation } from '@/components/chat/message-search'
import { ProjectOrderControls, rememberProjectSelection, useProjectOrder, useProjectSearch } from '@/components/chat/project-navigation'
import { ProjectSettings } from '@/components/chat/project-settings'
import { connectWorkspace, useWorkspace } from '@/stores/workspace'
import brandIcon from '../../workbench/icons/app-mark.png'
import './styles/index.css'
import './styles/workspace-tools.css'
import './styles/mobile-v2.css'
import './styles/git.css'
import '../../workbench/resource-ui.css'
import '../../workbench/session-recovery.css'

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
function subscribeColorScheme(notify: () => void) {
  colorScheme.addEventListener('change', notify)
  return () => colorScheme.removeEventListener('change', notify)
}

const filters = [['all', '全部'], ['direct', '单聊'], ['group', '群聊'], ['workflow', '工作流']] as const
type Filter = typeof filters[number][0]
const dialogLabels = {
  new: '新建对话', 'workflow-chat': '为工作流新建对话', 'workflow-destination': '选择工作流所在对话',
  import: '导入项目', 'new-project': '新建项目', 'project-settings': '项目设置', 'message-search': '搜索消息',
  'chat-settings': '对话设置', 'skill-handoff': '确认技能转交', usage: '帐号用量',
}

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
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const dialogElement = useRef<HTMLDialogElement>(null)
  const bindDialog = useCallback((node: HTMLDialogElement | null) => {
    dialogElement.current = node
    if (node && !node.open) node.showModal()
  }, [])
  const [selectedProject, setProject] = useState('')
  const [selectedChat, setChat] = useState('')
  const [workflowRequest, setWorkflowRequest] = useState<{ chatId: string; proposal?: Message; sequence: number; newBoard?: boolean }>()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [sendShortcut, setSendShortcut] = useState(readSendShortcut)
  const [page, setPage] = useState<Page>('projects')
  const [selectedRoleId, setSelectedRoleId] = useState<string>()
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [login, setLogin] = useState<LoginResult>()
  const [mobilePhoneKey, setMobilePhoneKey] = useState<PhoneKeyState | null>(null)
  const showingChat = page === 'projects'
  const mobileLayout = useMobileLayout()
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null)
  const pageLabel = pages.find(item => item.id === page)!.label
  const sidebarLabel = showingChat ? '会话列表' : pageLabel + '列表'
  const { id: sidebarId, open: sidebarOpen, setOpen: setSidebarOpen, trigger: sidebarTrigger } =
    useMobileSidebar(showingChat ? 'chat-sidebar' : 'management-sidebar')
  const sourceUpdateAvailable = !desk?.isMobileWeb && snapshot?.sourceAppUpdate?.status === 'available'
  const cliUpdateAvailable = !desk?.isMobileWeb && snapshot?.cliUpdates?.reminders !== false && (snapshot?.cliUpdates?.count || 0) > 0
  const settingsHasUpdate = sourceUpdateAvailable || cliUpdateAvailable
  const [dialog, setDialog] = useState<keyof typeof dialogLabels>()
  const [messageJump, setMessageJump] = useState<MessageJump>()
  const [chatRoleId, setChatRoleId] = useState('')
  const roleDialog = useRef<HTMLDialogElement>(null)
  function closeRoleDialog() {
    roleDialog.current?.close()
    setChatRoleId('')
  }
  useEffect(() => {
    if (chatRoleId) roleDialog.current?.showModal()
  }, [chatRoleId])
  const [activityRequest, setActivityRequest] = useState<{ chatId: string; roleId: string; messageId?: string; sequence: number }>()
  const [restoreRequest, setRestoreRequest] = useState<{ chatId: string; messageId: string; sequence: number }>()
  const [quoteRequest, setQuoteRequest] = useState<{ chatId: string; path: string; messageId?: string; sequence: number }>()
  const [gitRequest, setGitRequest] = useState<GitRequest>()
  const [reviewDraft, setReviewDraft] = useState<{chatId: string; text: string}>()
  const [handoffMessage, setHandoffMessage] = useState<Message>()
  const [runView, setRunView] = useState<{ chatId: string; id: string }>()
  const [trialRole, setTrialRole] = useState<string>()
  function closeWorkspaceDialog() {
    dialogElement.current?.close()
    setTrialRole(undefined)
    setDialog(undefined)
  }
  const [usageFocus, setUsageFocus] = useState<string>()
  const openUsage = (roleName?: string) => { setUsageFocus(roleName); setDialog('usage') }
  const [error, setError] = useState('')
  const projectOrder = useProjectOrder(snapshot)
  const projects = projectOrder.projects
  const project = projects.find((item) => item.id === (selectedProject || snapshot?.settings.lastProjectId)) || projects[0]
  const unreadProjectIds = new Set(snapshot?.chats.filter(item => item.unread &&
    !snapshot.running[item.id] && item.workflow?.status !== 'queued' && item.workflow?.status !== 'running')
    .map(item => item.projectId))
  const unreadProjectNames = projects.filter(item => item.id !== project?.id && unreadProjectIds.has(item.id)).map(item => item.name)
  const projectUnreadLabel = unreadProjectNames.length ? '新回复：' + unreadProjectNames.join('、') : undefined
  const chats = (snapshot?.chats || []).filter((chat) => chat.projectId === project?.id)
    .sort((left, right) => right.updatedAt - left.updatedAt)
  const messageSearch = useProjectSearch(project?.id, query)
  const needle = query.trim().toLowerCase()
  const filtered = chats.filter((chat) => (filter === 'all' ||
    (filter === 'workflow' ? chat.workflow || chat.workflowDefinitions?.length || chat.workflowRuns?.length :
      !chat.workflow && (chat.roleIds.length > 1 ? filter === 'group' : filter === 'direct'))) &&
    (!needle || messageSearch.ids.has(chat.id) ||
      [chat.name, chat.lastMessage?.text || '', ...chat.roleIds.map(id => snapshot?.roles.find(role => role.id === id)?.name || '')]
        .some(value => value.toLowerCase().includes(needle))))
  const chat = chats.find((item) => item.id === selectedChat) || filtered[0] || chats[0]
  const resourceTrigger = useRef<HTMLButtonElement>(null)
  const resourceChat = useRef<string | undefined>(undefined)
  resourceChat.current = showingChat ? chat?.id : undefined
  const resourceRefresh = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (connection !== 'ready' || !resourceTrigger.current) return
    const cleanup = window.deskResources.mount(resourceTrigger.current, () => resourceChat.current)
    resourceRefresh.current = cleanup?.refresh
    return () => {
      resourceRefresh.current = undefined
      cleanup?.()
    }
  }, [connection])
  useEffect(() => {
    if (connection === 'ready') resourceRefresh.current?.()
  }, [connection, showingChat, chat?.id])
  // Keep the current workspace stable when concurrent Git tasks reorder the conversation list.
  useEffect(() => {
    if (chat && !selectedChat) setChat(chat.id)
  }, [chat?.id,selectedChat])
  const canOpenWorkflow = Boolean(chat && !chat.disbandedAt)
  const currentWorkflowRequest = workflowRequest?.chatId === chat?.id ? workflowRequest : undefined
  const workflowDestinations = chats.filter(item => !item.workflow && !item.disbandedAt)
  const openWorkflowProposal = (proposal: Message) => {
    if (!chat || chat.disbandedAt) return
    setWorkflowRequest(previous => ({ chatId: chat.id, proposal, sequence: (previous?.sequence || 0) + 1 }))
    setSidebarOpen(false)
  }
  const workflowRoles = snapshot?.roles.flatMap(role => {
    const location = snapshot.locations.find(item => item.id === role.locationId)
    if (role.enabled === false || ['gemini-web', 'slack-chat'].includes(role.engine || '') ||
      !project?.directories.some(directory => directory.locationId === role.locationId) ||
      !location || (location.type !== 'local' && (location.os !== 'linux' || role.provider !== 'native'))) return []
    return [{ ...role, location: location.name, local: location.type === 'local' }]
  }) || []
  const workflowSources = snapshot?.chats.map(item => ({ ...item, name: item.id === chat?.id ? '本群 · ' + item.name :
    (snapshot.projects.find(candidate => candidate.id === item.projectId)?.name || '') + ' / ' + item.name })) || []
  const workflow = chat && snapshot && canOpenWorkflow ? <WorkflowPanel
    finishing={!!snapshot.running[chat.id]?.workflowRunId}
    onNewBoardOpened={currentWorkflowRequest?.newBoard ? () => setWorkflowRequest(request =>
      request === currentWorkflowRequest ? { ...request, newBoard: false } : request) : undefined}
    key={chat.id + ':' + (currentWorkflowRequest?.sequence || 0)}
    chat={chat} roles={workflowRoles} chats={workflowSources}
    proposalMessage={currentWorkflowRequest?.proposal} templates={snapshot.workflowTemplates || []}
    openRun={id => setRunView({ chatId: chat.id, id })} /> : undefined
  const currentRun = chat && runView?.chatId === chat.id && chat.workflowRuns?.find(run => run.id === runView.id)
  const mobileReading = useMobileReading(showingChat && chat ? chat.id + ':' + (currentRun ? currentRun.id : '') : undefined)
  useMobileViewport()
  function openTaskOutput(message: Message) {
    if (chat && message.roleId) {
      const roleId = message.roleId
      setActivityRequest(current => ({ chatId: chat.id, roleId, messageId: message.id, sequence: (current?.sequence || 0) + 1 }))
    }
  }
  const participants = chat?.roleIds.flatMap((id) => snapshot?.roles.find((role) => role.id === id) || []) || []
  const bound = chat?.gitWorktrees?.[0]
  const preferred = project?.directories.findIndex(d => bound ? d.locationId === bound.locationId && d.path === bound.projectPath
    : d.locationId === (participants[0]?.locationId || 'local')) ?? -1
  const gitDirectory = Math.max(0,preferred)
  const location = project?.directories[gitDirectory]?.locationId
  const gitStatus = useGitStatus({projectId:project?.id || '',chatId:chat?.id,directory:gitDirectory},
    project && workingPath(project,chat,gitDirectory),!!(project && showingChat && !mobileLayout &&
      (location === 'local' || location && snapshot?.connectionStatus?.[location] === 'ready')),chat?.lastDiscussion?.state + String(!!chat && !!snapshot?.running[chat.id]))
  function openGit(request: GitOpen) {
    setGitRequest(previous => ({...request,chatId:chat?.id,sequence:(previous?.sequence || 0) + 1}))
  }
  const openChange: OpenChange = (change,messageId,action) => {
    const directory = project ? directoryFor(project,change) : -1
    if (directory < 0) { setError('此任务的项目目录已移除，请检查项目设置。'); return }
    if (action === 'merge') openGit({directory,page:'trees'})
    else openGit({directory,messageId,review:action === 'review'})
  }
  const mobileRole = participants.length === 1 ? participants[0] : undefined
  const roleShortcut = !mobileRole ? participants.length + ' 位角色' : supportsQuickModel(mobileRole.engine)
    ? chat?.roleSettings?.[mobileRole.id]?.model || mobileRole.model || '选择模型' : '角色设置'
  const chatRole = participants.find(role => role.id === chatRoleId) || snapshot?.roles.find(role => role.id === chatRoleId)
  const currentActivityRequest = activityRequest?.chatId === chat?.id ? activityRequest : undefined

  useEffect(connectWorkspace, [])
  useEffect(() => {
    if (!desk?.isMobileWeb) return
    return desk.on('phone-key-state', value => setMobilePhoneKey(value))
  }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (dialog || document.querySelector('dialog[open]')) return
      if (desk?.isMobileWeb && sidebarOpen && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        setSidebarOpen(false)
        return
      }
      if (!showingChat || !chat) return
      if (event.key === 'Escape' && currentRun && !event.defaultPrevented) {
        event.preventDefault()
        setRunView(undefined)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setDialog('message-search')
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [showingChat, chat?.id, dialog, Boolean(currentRun), sidebarOpen])
  // The portable updater accepts a new version only after its renderer has loaded the workspace.
  useEffect(() => {
    if (connection === 'ready' && !desk?.isMobileWeb) void desk?.['app-update-ready']?.().catch(() => {})
  }, [connection])
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])

  async function chooseProject(id: string) {
    if (id !== project?.id) {
      setActivityRequest(undefined)
      setWorkflowRequest(undefined)
      setRunView(undefined)
    }
    setLogin(undefined)
    setProject(id)
    setChat('')
    setSidebarOpen(!desk?.isMobileWeb)
    setQuery('')
    setFilter('all')
    try { rememberProjectSelection(id, await desk?.['project-select'](id)) }
    catch (reason) { setError(actionError(reason, '无法保存当前项目选择。')) }
  }

  async function openChatSelection(target: { id: string; projectId: string }) {
    if (target.projectId !== project?.id) await chooseProject(target.projectId)
    setPage('projects')
    setFilter('all')
    setQuery('')
    setChat(target.id)
    setSidebarOpen(false)
  }

  function jumpToMessage(target: SearchLocation) {
    closeWorkspaceDialog()
    void openChatSelection({ id: target.chatId, projectId: target.projectId })
    setMessageJump(current => ({ ...target, sequence: (current?.sequence || 0) + 1 }))
  }

  async function openLogin(result: LoginResult) {
    if (!result.projectId) return
    await chooseProject(result.projectId)
    setLogin(result)
    setPage('projects')
  }

  async function startTrial(id: string) {
    if (!project) throw new Error('请先创建项目。')
    if (desk && !project.roleIds.includes(id)) {
      await desk['project-save']({ ...project, roleIds: [...project.roleIds, id] })
    }
    setTrialRole(id)
    setPage('projects')
    setSidebarOpen(false)
    setDialog('new')
  }

  function openNewWorkflow(chatId: string) {
    if (!project) return
    setRunView(undefined)
    void openChatSelection({ id: chatId, projectId: project.id })
    setWorkflowRequest(previous => ({ chatId, newBoard: true, sequence: (previous?.sequence || 0) + 1 }))
  }

  const createLabel = filter === 'workflow' ? '新建工作流' : '新建对话'
  function openNewChat() {
    setTrialRole(undefined)
    if (filter !== 'workflow') return setDialog('new')
    if (workflowDestinations.length === 1) return openNewWorkflow(workflowDestinations[0].id)
    setDialog(workflowDestinations.length ? 'workflow-destination' : 'workflow-chat')
  }

  function navigate(id: Page, section: SettingsSection = 'general') {
    if (desk?.isMobileWeb && page === id && sidebarTrigger.current?.offsetWidth) {
      setSidebarOpen(open => !open)
      return
    }
    if (id === 'settings') setSettingsSection(section)
    setPage(id)
    setLogin(undefined)
    setSidebarOpen(!desk?.isMobileWeb && id === 'projects')
  }

  function changeSendShortcut(value: SendShortcut) {
    localStorage.setItem(sendShortcutKey, value)
    setSendShortcut(value)
  }

  const runningByProject = new Map<string, number>()
  const totalRunning = Object.keys(snapshot?.running || {}).length
  for (const chatId of Object.keys(snapshot?.running || {})) {
    const item = snapshot?.chats.find(candidate => candidate.id === chatId)
    if (item) runningByProject.set(item.projectId, (runningByProject.get(item.projectId) || 0) + 1)
  }
  const expiringDevices = snapshot?.phoneBridge?.devices?.filter(device => device.expiring && !device.reminderDismissed) || []
  const mobileReminder = mobilePhoneKey?.expiring && !mobilePhoneKey.reminderDismissed ? mobilePhoneKey : null
  const phoneExpiryFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
  const phoneExpiryMessage = desk?.isMobileWeb && mobileReminder
    ? `连接密钥将于 ${phoneExpiryFormat.format(mobileReminder.expiresAt)} 到期，请在电脑端续期。`
    : !desk?.isMobileWeb && expiringDevices.length === 1
      ? `「${expiringDevices[0].name}」的连接授权将于 ${phoneExpiryFormat.format(expiringDevices[0].expiresAt)} 到期。`
      : !desk?.isMobileWeb && expiringDevices.length > 1
        ? `${expiringDevices.length} 个手机连接授权即将到期。`
        : ''

  async function dismissPhoneExpiry() {
    if (!desk) return
    const devices = desk.isMobileWeb ? (mobileReminder ? [mobileReminder] : []) : expiringDevices
    try { await desk['phone-expiry-dismiss'](devices.map(({ id, expiresAt }) => ({ id, expiresAt }))) }
    catch (reason) { setError(actionError(reason, '无法关闭到期提醒。')) }
  }

  const projectPicker = <div className="project-picker">
    <div className="project-select-wrap" data-unread={!!projectUnreadLabel}>
      <select aria-label="切换项目" title={projectUnreadLabel} value={project?.id || ''} disabled={!projects.length} onChange={(event) => void chooseProject(event.target.value)}>
        {!projects.length && <option value="">没有项目</option>}
        {projects.map(({ id, name }) => {
          const activeCount = runningByProject.get(id) || 0
          return <option key={id} value={id}>{id !== project?.id && unreadProjectIds.has(id) ? '● ' : ''}{name}{activeCount > 0 ? ` (${activeCount})` : ''}</option>
        })}
      </select>
      {projectUnreadLabel && <span className="project-unread-dot" role="img" aria-label={projectUnreadLabel} />}
    </div>
    <Button variant="ghost" size="icon-sm" aria-label="项目设置" title="项目设置" aria-haspopup="dialog"
      onClick={() => setDialog('project-settings')} disabled={!project}><Settings /></Button>
    <Button variant="ghost" size="icon-sm" aria-label="新建项目" title="新建项目" aria-haspopup="dialog"
      onClick={() => setDialog('new-project')} disabled={!snapshot}><Plus /></Button>
    <Button variant="ghost" size="icon-sm" aria-label="导入项目" title="导入项目" onClick={() => setDialog('import')} disabled={!snapshot}><Folder /></Button>
  </div>

  return <div className="workspace" data-platform={desk?.platform} data-full-screen={fullScreen} data-reading={mobileReading.reading || undefined}>
    <header className="titlebar">
      {(showingChat || (desk?.isMobileWeb && snapshot)) && <Button ref={sidebarTrigger} className="mobile-sidebar-toggle"
        variant="ghost" size="icon-sm" aria-label={sidebarLabel} aria-controls={sidebarId} aria-expanded={sidebarOpen}
        onClick={() => setSidebarOpen(open => !open)}>
        {desk?.isMobileWeb ? (sidebarOpen ? <X /> : <Menu />) : <List />}
      </Button>}
      <div className="title-brand"><img className="title-logo" src={brandIcon} alt="" /><span>AI 小队</span></div>
      {showingChat && <div className="title-project-picker">{projectPicker}</div>}
      <div className="title-chat"><h1>{showingChat ? chat?.name || '对话' : pageLabel}</h1>
        {showingChat && project && !mobileLayout && <GitBadge project={project} chat={chat} directory={gitDirectory}
          status={gitStatus.data} open={openGit} />}
        {mobileLayout && showingChat && !chat?.disbandedAt && !!participants.length && <button type="button" className="mobile-chat-model" aria-haspopup="dialog"
          aria-label={(mobileRole ? mobileRole.name + ' · ' : '') + roleShortcut + ' · 本对话角色设置'}
          onClick={() => mobileRole ? setChatRoleId(mobileRole.id) : setDialog('chat-settings')}>
          <span>{roleShortcut}</span>
        </button>}
        {showingChat && !!participants.length && <div className="participants" aria-label={participants.map((role) => role.name).join('、')}>
          {participants.map((role) => {
            const meter = chat?.contextMeters?.[role.id]
            return <button key={role.id} type="button" className={'chat-role-trigger' + (meter ? ' context-ring' : '')}
              title={meter ? role.name + ' · 上下文 ' + meter.percent + '%（基准 ' + meter.limit.toLocaleString('zh-CN') + ' tokens）' : role.name + ' · 本对话设置'}
              aria-label={role.name + ' · 本对话设置'} aria-haspopup="dialog" disabled={!!chat?.disbandedAt}
              onClick={() => setChatRoleId(role.id)}
              style={meter ? { background: 'conic-gradient(var(--brand) ' + meter.fill + '%, var(--border-default) 0)' } : undefined}>
              <Avatar role={role} />
            </button>
          })}
        </div>}
      </div>
      <button type="button" ref={resourceTrigger} className="rs-toggle" aria-label="资源中心" title="资源中心" aria-haspopup="dialog"><Activity /></button>
      {showingChat && chat && <Button variant="ghost" size="icon-sm" aria-label="搜索消息" title="搜索消息" aria-haspopup="dialog"
        onClick={() => setDialog('message-search')}><Search /></Button>}
      {showingChat && chat && <Button variant="ghost" size="icon-sm" aria-label="对话设置" title="对话设置"
        onClick={() => setDialog('chat-settings')}><Settings2 /></Button>}
      {desk?.isMobileWeb && showingChat && chat && <Button ref={mobileReading.readingToggle} variant="ghost" size="icon-sm"
        aria-label="阅读模式" title="阅读模式" aria-pressed={mobileReading.reading}
        onClick={() => { setSidebarOpen(false); mobileReading.toggleReading(true) }}><BookOpen aria-hidden="true" /></Button>}
      <WorkbenchMenu settings={snapshot?.settings} triggerRef={menuTrigger} openUsage={() => openUsage()} />
      {mobileLayout && showingChat && <div className="mobile-tools-slot" ref={setToolsSlot} inert={sidebarOpen} />}
    </header>
    <nav className="rail" aria-label="工作区">
      {pages.map(({ id, label, Icon }) => <Fragment key={id}>
        {id === 'settings' && desk?.memory && !desk.isMobileWeb && <Button className="rail-memory" variant="ghost"
          title="记忆中心" aria-label="记忆中心" aria-haspopup="dialog"
          onClick={() => window.deskMemory.open({
            projectId: project?.id,
            chatId: chat?.id,
            roleId: page === 'roles' ? (selectedRoleId || snapshot?.roles[0]?.id) : undefined,
            tab: page === 'roles' ? 'scope' : 'library',
          })}>
          <Brain aria-hidden="true" /><span>记忆</span>
        </Button>}
        <Button variant="ghost" title={label}
          aria-label={id === 'settings' && settingsHasUpdate ? label + (sourceUpdateAvailable ? '，有应用更新' : '，有可用更新') : undefined}
          aria-current={page === id && !(id === 'settings' && settingsSection === 'phone' && !desk?.isMobileWeb) ? 'page' : undefined}
          onClick={() => navigate(id)}>
          <Icon aria-hidden="true" /><span>{label}</span>
          {id === 'settings' && settingsHasUpdate && <i className="source-update-dot" aria-hidden="true" />}
        </Button>
      </Fragment>)}
      {desk?.isMobileWeb ? <MobileLandscapeButton /> : <Button className="rail-phone" variant="ghost" title="手机连接" aria-label="手机连接"
        aria-current={page === 'settings' && settingsSection === 'phone' ? 'page' : undefined}
        onClick={() => navigate('settings', 'phone')}>
        <Smartphone aria-hidden="true" /><span>手机</span>
      </Button>}
    </nav>
    {sidebarOpen && <button type="button" className="mobile-sidebar-scrim" aria-label={'收起' + sidebarLabel}
      onClick={() => setSidebarOpen(false)} />}
    {!showingChat && snapshot && <div className="management-workspace" data-mobile-open={sidebarOpen}
      onClick={event => {
        if (sidebarOpen && (event.target as Element).closest('.management-list button:not(.role-tree-control)')) setSidebarOpen(false)
      }}>
      {page === 'roles' && <RolesPage snapshot={snapshot} openLogin={(result) => void openLogin(result)} openUsage={openUsage} startTrial={startTrial} onSelectRole={setSelectedRoleId} />}
      {page === 'skills' && <SkillsPage snapshot={snapshot} />}
      {page === 'locations' && <LocationsPage snapshot={snapshot} />}
      {page === 'settings' && <SettingsPage snapshot={snapshot}
        section={settingsSection} chooseSection={setSettingsSection} />}
    </div>}
    {!showingChat && !snapshot && <main className="management-workspace"><p role="status">
      {connection === 'connecting' ? '正在连接工作台…' : '未连接到工作台'}</p></main>}
    <div className="project-workspace" hidden={!showingChat} data-mobile-tools={mobileLayout || undefined}>
    <aside className="projects" id="chat-sidebar" aria-label="会话列表" tabIndex={-1} data-mobile-open={showingChat && sidebarOpen}>
      <header><h2>会话</h2><Button variant="ghost" size="icon-sm" title={createLabel} aria-label={createLabel} disabled={!project} onClick={openNewChat}><Plus /></Button></header>
      <div className="drawer-project-picker">{projectPicker}</div>
      <ProjectOrderControls {...projectOrder} />
      <label className="chat-filter"><Search size={15} aria-hidden="true" />
        <input type="search" aria-label="筛选会话" placeholder="搜索会话、角色或消息" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="filters" role="group" aria-label="会话类型">
        {filters.map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
      </div>
      {connection === 'connecting' && <p role="status">正在读取项目…</p>}
      {connection === 'unavailable' && <p role="status">未连接到工作台</p>}
      {needle && messageSearch.pending && <p className="empty-list" role="status">正在搜索项目消息…</p>}
      {needle && messageSearch.error && <p className="empty-list" role="alert">{messageSearch.error}</p>}
      {snapshot && !messageSearch.pending && !filtered.length && <p className="empty-list">{query ? '没有匹配的会话' : '暂无会话'}</p>}
      <ul className="chat-list">{filtered.map((item) => {
        const activeRun = snapshot?.running[item.id]
        return <li key={item.id}>
        <button type="button" aria-current={chat?.id === item.id ? 'true' : undefined} onClick={() => { setChat(item.id); setSidebarOpen(false) }}>
          {item.roleIds.length > 1 ? <Users size={17} /> : <MessageCircle size={17} />}
          <span><strong>{item.name}{item.unread && <i className="unread-dot" aria-label="未读" />}</strong>
          <small>{activeRun ? '运行中…' : item.disbandedAt ? '已解散 · 只读' : item.lastMessage?.text || (item.workflow ? '工作流' : `${item.roleIds.length} 位角色`)}</small></span>
        </button></li>
      })}</ul>
      {totalRunning > 0 && <div className="sidebar-running-bar" role="status">{totalRunning} 个讨论运行中</div>}
      {snapshot && <footer>版本 {snapshot.appVersion}</footer>}
    </aside>
    <main className="chat-main">
      {phoneExpiryMessage && <div className="phone-expiry-banner">
        <span role="status">{phoneExpiryMessage}</span>
        <div className="phone-expiry-actions">
          {!desk?.isMobileWeb && <Button size="sm" variant="outline" onClick={() => navigate('settings', 'phone')}>管理授权</Button>}
          <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭本次到期提醒" title="关闭本次到期提醒" onClick={() => void dismissPhoneExpiry()}><X size={16} /></Button>
        </div>
      </div>}
      {mobileReading.reading && <header className="mobile-reading-bar">
        <span>{currentRun ? currentRun.title || '运行记录' : chat?.name}</span>
        <Button ref={mobileReading.closeReading} variant="ghost" size="sm" onClick={() => mobileReading.toggleReading(false)}>退出阅读</Button>
      </header>}
      {error && <p className="workspace-error" role="alert">{error}</p>}
      <button type="button" id="resource-delay" key={'resources-' + chat?.id} hidden />
      {chat && snapshot ? <>{currentRun ? <RunConversation key={chat.id + ':' + currentRun.id} chat={chat} run={currentRun}
        roles={snapshot.roles} onTaskOutput={openTaskOutput} close={() => setRunView(undefined)} /> :
        <History key={'history-' + chat.id} chat={chat} roles={snapshot.roles} onWorkflowProposal={openWorkflowProposal}
          onGitChange={openChange} allowGitReview={!chat.workflow && !chat.disbandedAt}
          onWorkflowRun={id => setRunView({ chatId: chat.id, id })} onTaskOutput={openTaskOutput}
          onRestore={message => setRestoreRequest(current => ({ chatId: chat.id, messageId: message.id, sequence: (current?.sequence || 0) + 1 }))}
          onHandoff={message => { setHandoffMessage(message); setDialog('skill-handoff') }}
          onQuotePath={(filePath, messageId) => setQuoteRequest(current => ({ chatId: chat.id, path: filePath, messageId, sequence: (current?.sequence || 0) + 1 }))}
          onOpenRoleSettings={setChatRoleId}
          onLoginRole={roleId => {
            void desk?.['role-login'](roleId).then(result => {
              if (result?.terminalId) void openLogin(result)
            }).catch(reason => setError(actionError(reason, '无法启动角色登录。')))
          }}
          jump={messageJump?.chatId === chat.id ? messageJump : undefined} />}
        {!currentRun && project && desk?.git && <BusyWorkspace key={chat.id} project={project} chat={chat} snapshot={snapshot} open={openGit} />}
        {!currentRun && <Composer key={'composer-' + chat.id} chat={chat} snapshot={snapshot} shortcut={sendShortcut}
          reviewDraft={reviewDraft?.chatId === chat.id ? reviewDraft.text : undefined} reviewInserted={() => setReviewDraft(undefined)}
          changeShortcut={changeSendShortcut} restoreRequest={restoreRequest?.chatId === chat.id ? restoreRequest : undefined}
          quoteRequest={quoteRequest?.chatId === chat.id ? quoteRequest : undefined} />}</> :
        <div className="chat-empty"><MessageCircle /><h2>{filter === 'workflow' ? '还没有工作流' : '开始一段对话'}</h2>
          {project && <Button size="sm" variant="secondary" onClick={openNewChat}>{createLabel}</Button>}</div>}
    </main>
    <ToolsDrawer key={(project?.id || 'tools') + (login?.terminalId || '')} project={project} chat={chat}
      roles={snapshot?.roles || []} locations={snapshot?.locations} runningRoleId={chat ? snapshot?.running?.[chat.id]?.roleId : undefined}
      loginTerminalId={login?.projectId === project?.id ? login?.terminalId : undefined}
      toolsSlot={toolsSlot} workflow={workflow}
      gitRequest={gitRequest?.chatId === chat?.id ? gitRequest : undefined} openChat={(id,projectId) => void openChatSelection({id,projectId})}
      insertReview={chat && !currentRun ? text => setReviewDraft({chatId:chat.id,text}) : undefined}
      workflowRequest={currentWorkflowRequest?.sequence} activityRequest={currentActivityRequest} />
    </div>
    {dialog && <dialog key={dialog} className="workspace-dialog" aria-label={dialogLabels[dialog]}
      ref={bindDialog} onClose={event => {
        if (event.currentTarget !== dialogElement.current) return
        if (dialog === 'usage') menuTrigger.current?.focus()
        setTrialRole(undefined)
        setDialog(undefined)
      }}>
      <div className="workspace-dialog-controls">
        <Button type="button" size="icon-sm" variant="ghost" className="workspace-dialog-close"
          aria-label="关闭弹窗" title="关闭" onClick={closeWorkspaceDialog}><X aria-hidden="true" /></Button>
      </div>
      {dialog === 'import' && <ImportProjects locations={snapshot?.locations || []} roles={snapshot?.roles || []} close={() => setDialog(undefined)} onImported={(id) => void chooseProject(id)} />}
      {(dialog === 'project-settings' || dialog === 'new-project') && snapshot && (project || dialog === 'new-project') && <ProjectSettings
        key={dialog === 'new-project' ? 'new-project' : project?.id} project={dialog === 'new-project' ? undefined : project}
        roles={snapshot.roles} folders={snapshot.roleFolders} locations={snapshot.locations} settings={snapshot.settings}
        close={closeWorkspaceDialog} onCreated={id => void chooseProject(id)} />}
      {dialog === 'message-search' && chat && snapshot && <MessageSearch chat={chat} snapshot={snapshot}
        onJump={jumpToMessage} close={closeWorkspaceDialog} />}
      {dialog === 'skill-handoff' && snapshot && chat && handoffMessage?.handoff && <ChatAction action="handoff" source={chat}
        targets={handoffTargets(chat, snapshot.chats, snapshot.roles)} projects={snapshot.projects} roles={snapshot.roles}
        initialText={handoffMessage.request || ''} preferredTarget={handoffMessage.handoff.targetChatId}
        preferredRecipients={handoffMessage.handoff.recipientIds} back={closeWorkspaceDialog}
        open={async result => { closeWorkspaceDialog(); await openChatSelection(result) }} />}
      {dialog === 'usage' && snapshot && <UsageDialog snapshot={snapshot} focusRole={usageFocus} chatRoleIds={chat?.roleIds} close={closeWorkspaceDialog} />}
      {dialog === 'workflow-destination' && <form onSubmit={event => {
        event.preventDefault()
        const id = new FormData(event.currentTarget).get('destination')
        if (typeof id !== 'string' || !workflowDestinations.some(item => item.id === id)) return
        closeWorkspaceDialog()
        openNewWorkflow(id)
      }}>
        <h2>{dialogLabels[dialog]}</h2>
        <label className="dialog-field">对话<select name="destination" required defaultValue={chat?.id}>
          {workflowDestinations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {!workflowDestinations.length && <p role="alert">暂无可用对话，请先新建对话。</p>}
        <footer><Button type="button" variant="ghost" onClick={closeWorkspaceDialog}>取消</Button>
          <Button type="submit" disabled={!workflowDestinations.length}>打开画板</Button></footer>
      </form>}
      {(dialog === 'new' || dialog === 'workflow-chat' || dialog === 'chat-settings') && project && snapshot && <NewChat
        project={project} roles={snapshot.roles} snapshot={snapshot} chat={dialog === 'chat-settings' ? chat : undefined}
        forWorkflow={dialog === 'workflow-chat'}
        onOpenRoleSettings={desk?.isMobileWeb ? setChatRoleId : undefined}
        initialRoleId={dialog === 'new' ? trialRole : undefined} close={closeWorkspaceDialog}
        onOpenChat={openChatSelection} onRemoved={id => { if (id === chat?.id) setChat('') }}
        getDraft={chat ? () => readComposerDraft(chat) : undefined}
        onCreated={dialog === 'workflow-chat' ? openNewWorkflow : id => void openChatSelection({ id, projectId: project.id })} />}
    </dialog>}
    {chat && project && chatRole && <dialog ref={roleDialog} className="workspace-dialog" aria-label="本对话角色设置"
      onClose={event => { if (event.currentTarget === roleDialog.current) setChatRoleId('') }}>
      <div className="workspace-dialog-controls">
        <Button type="button" size="icon-sm" variant="ghost" className="workspace-dialog-close"
          aria-label="关闭弹窗" title="关闭" onClick={closeRoleDialog}><X aria-hidden="true" /></Button>
      </div>
      <ChatRoleEditor key={chat.id + ':' + chatRole.id} chat={chat} project={project} role={chatRole}
        close={closeRoleDialog} openOutput={() => {
          closeRoleDialog()
          closeWorkspaceDialog()
          setActivityRequest(previous => ({ chatId: chat.id, roleId: chatRole.id, sequence: (previous?.sequence || 0) + 1 }))
        }} />
    </dialog>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
