import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Activity, ChevronRight, ChevronsLeft, ChevronsRight, Copy, ExternalLink, File, Folder, FolderOpen, FolderUp, Maximize2, Minimize2, RefreshCw, TerminalSquare, Workflow } from 'lucide-react'
import { actionError, desk, type Chat, type FileResult, type Message, type Project, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { useSessions, type TerminalChannel } from './terminal'
import type { MessageCache, TerminalInfo } from '@/api/desk'
import { CacheUsageDetails } from '@/components/chat/cache-usage'
import stripAnsi from 'strip-ansi'
import { GitBranch } from 'lucide-react'
import { fileScope, useGitStatus, workingPath, type GitFile, type GitOpen, type GitRequest } from '@/api/git'
import { changeCode, changeText, type OpenTree } from './git-model'

const TerminalView = lazy(() => import('./terminal-view'))
const GitPanel = lazy(() => import('./git-panel').then(module => ({default:module.GitPanel})))

function SessionView({ session, channel }: { session: TerminalInfo; channel: TerminalChannel }) {
  return <Suspense fallback={<p role="status">正在加载终端…</p>}>
    <TerminalView session={session} channel={channel} />
  </Suspense>
}

const modes = [
  { id: 'terminal', label: '项目终端', Icon: TerminalSquare },
  { id: 'activity', label: '任务输出', Icon: Activity },
  { id: 'files', label: '项目文件', Icon: Folder },
  { id: 'git', label: 'Git', Icon: GitBranch },
  { id: 'workflow', label: '工作流', Icon: Workflow },
] as const
type Mode = typeof modes[number]['id']

type StoredTools = { mode?: Mode; expanded?: boolean; width?: number; wide?: boolean }
const toolsStorageKey = (projectId: string) => 'ai-team.ui-v2.tools:' + projectId
// Phone overlays should start closed on a fresh page.
const mobileTools = new Map<string, StoredTools>()
const minDrawerWidth = 300
const maxDrawerWidth = 640
const defaultDrawerWidth = 380

function clampWidth(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(maxDrawerWidth, Math.max(minDrawerWidth, Math.round(value)))
    : defaultDrawerWidth
}

function readStoredTools(projectId?: string): StoredTools {
  if (!projectId) return {}
  if (desk?.isMobileWeb) return mobileTools.get(projectId) ?? {}
  try { return JSON.parse(localStorage.getItem(toolsStorageKey(projectId)) || '{}') ?? {} }
  catch { return {} }
}

function saveStoredTools(projectId: string | undefined, patch: StoredTools) {
  if (!projectId) return
  const next = { ...readStoredTools(projectId), ...patch }
  if (desk?.isMobileWeb) mobileTools.set(projectId, next)
  else try { localStorage.setItem(toolsStorageKey(projectId), JSON.stringify(next)) } catch {}
}

type RunMessage = Message & { goalTask?: string; workflowAttemptId?: string }

const runStatuses: Record<string, string> = {
  running: '运行中', complete: '已完成', failed: '失败', cancelled: '已暂停', interrupted: '已中断',
}
const goalTaskLabels: Record<string, string> = {
  brief: '生成验收条件', plan: '安排目标任务', evaluate: '检查本轮结果',
}
const moderatorTaskLabels: Record<string, string> = {
  compact: '历史压缩', route: '讨论判断', review: '讨论判断', select: '主持选人',
}

function runOptionLabel(chat: Chat, run: RunMessage) {
  const stage = (run.goalTask && goalTaskLabels[run.goalTask]) ||
    (run.moderatorTask ? (moderatorTaskLabels[run.moderatorTask] || '主持任务') : '') ||
    (run.workflowAttemptId && chat.workflowRuns?.some((item) => item.id === run.workflowRunId && item.type === 'goal') ? '执行目标任务' : '')
  const status = run.errorCode === 'WORKFLOW_STEP_TIMEOUT'
    ? '超时中断'
    : (runStatuses[run.status || ''] || '任务')
  return [new Date(run.at).toLocaleTimeString('zh-CN'), stage, status].filter(Boolean).join(' · ')
}

function ProjectTerminals({ project, directory, initialTerminalId, chat, treeRoot, treePath }: {
  project: Project; directory: number; initialTerminalId?: string; chat?: Chat; treeRoot?: string; treePath?: string
}) {
  const { sessions, error } = useSessions('terminal')
  const [selected, setSelected] = useState(initialTerminalId || '')
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState(false)
  const path = workingPath(project,chat,directory)
  const list = sessions.filter(item => item.projectId === project.id && (
    (item.locationId === project.directories[directory]?.locationId && item.workspacePath === (treePath || path)) ||
    (!treeRoot && !chat?.gitWorktrees?.length && (!item.workspacePath || item.id === initialTerminalId))))
  const current = list.find((item) => item.id === selected) || list[0]
  async function open() {
    if (!desk || pending) return
    setPending(true); setProblem('')
    try { setSelected(await desk['terminal-open'](project.id, directory, chat?.id, treeRoot)) }
    catch (reason) { setProblem(actionError(reason, '无法打开项目终端。')) }
    finally { setPending(false) }
  }
  async function close() {
    if (!desk || !current || (current.state !== 'ended' && !confirm('关闭终端会结束其中的进程，是否继续？'))) return
    try { await desk['terminal-close'](current.id) }
    catch (reason) { setProblem(actionError(reason, '无法关闭终端。')) }
  }
  return <>
    <div className="tool-controls">
      <Button size="sm" disabled={pending || !project.directories?.length} onClick={() => void open()}>新建终端</Button>
      {current && <Button size="sm" variant="ghost" onClick={() => void close()}>关闭终端</Button>}
    </div>
    {!!list.length && <div className="tool-tabs" role="group" aria-label="终端标签">
      {list.map((item) => <button type="button" key={item.id} aria-pressed={item.id === current?.id}
        title={item.cwd} onClick={() => setSelected(item.id)}>{item.kind === 'local' ? '本机' : 'Linux'} {item.number}{item.state === 'ended' ? ' · 已结束' : ''}</button>)}
    </div>}
    {(error || problem) && <p role="alert">{problem || error}</p>}
    {current ? <SessionView key={current.id} session={current} channel="terminal" />
      : <p className="tool-empty">选择项目目录后可新建终端。</p>}
  </>
}

function AgentTerminals({ chat, role, roles, runningRoleId, onViewLogs }: {
  chat: Chat; role?: Role; roles: Role[]; runningRoleId?: string; onViewLogs?: () => void
}) {
  const { sessions, error } = useSessions('agent-terminal')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState('')
  const matches = sessions.filter((session) => session.chatId === chat.id && session.roleId === role?.id)
  const current = [...matches].reverse().find((session) => session.state !== 'ended') || matches.at(-1)
  const connected = Boolean(current && current.state !== 'ended')
  const supported = (role?.engine === 'codex' || role?.engine === 'claude') && role.enabled !== false && !chat.disbandedAt
  const blockedByRunning = !connected && Boolean(runningRoleId)
  const runningName = roles.find((item) => item.id === runningRoleId)?.name || '其他角色'

  async function change() {
    if (!role || !desk || pending || (connected && !confirm('结束交互终端会停止正在运行的任务，是否继续？'))) return
    setPending(true); setProblem('')
    try {
      if (connected && current) await desk['agent-terminal-close'](current.id)
      else if (supported && !blockedByRunning) await desk['agent-terminal-open'](chat.id, role.id)
    } catch (reason) { setProblem(actionError(reason, connected ? '无法结束交互终端。' : '无法建立交互连接，请检查角色登录和项目目录。')) }
    finally { setPending(false) }
  }

  return <>
    <div className="tool-controls">
      <Button size="sm" variant={connected ? 'secondary' : 'default'}
        disabled={pending || (!connected && (!supported || blockedByRunning))} onClick={() => void change()}>
        {connected ? '结束连接' : pending || current?.state === 'opening' ? '正在连接…' : '建立连接'}
      </Button>
      {blockedByRunning && onViewLogs && <Button size="sm" variant="ghost" onClick={onViewLogs}>查看任务日志</Button>}
    </div>
    {blockedByRunning && <p className="tool-empty" role="status">
      本对话正在由 {runningName} 执行任务，暂不能另开交互终端。请等待结束，或在聊天区暂停任务后连接。
    </p>}
    {(error || problem) && <p role="alert">{problem || error}</p>}
    {current ? <SessionView key={current.id} session={current} channel="agent-terminal" />
      : <p className="tool-empty">{blockedByRunning ? '任务结束后可建立交互连接。' : supported ? '连接后可在终端操作角色。' : '请选择已启用的 Codex 或 Claude 角色。'}</p>}
  </>
}

function Logs({ chat, roleId, runs, runsError, initialMessageId }: {
  chat: Chat; roleId: string; runs: RunMessage[]; runsError: string; initialMessageId?: string
}) {
  const [selected, setSelected] = useState(initialMessageId || '')
  const [output, setOutput] = useState<{ id: string; text: string; usage: MessageCache }>()
  const [error, setError] = useState('')
  const [copyError, setCopyError] = useState('')
  const matches = runs.filter((run) => run.roleId === roleId)
  const current = matches.find((item) => item.id === selected) || matches.at(-1)
  const runId = current?.id
  const text = output?.id === runId ? output?.text || '' : ''

  useEffect(() => {
    if (!desk || !runId) return
    const api = desk
    let active = true
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    function refresh() {
      const request = ++generation
      void api['message-details'](chat.id, runId!, 'task-log').then((value) => {
        if (active && request === generation) { setOutput({ id: runId!, text: stripAnsi(value.terminal), usage: value }); setError('') }
      }).catch(() => { if (active && request === generation) setError('无法读取任务输出。') })
    }
    const unsubscribe = api.on('message', (event) => {
      if (event.chatId !== chat.id || event.message?.id !== runId || timer) return
      timer = setTimeout(() => { timer = undefined; refresh() }, 150)
    })
    refresh()
    return () => { active = false; unsubscribe(); clearTimeout(timer) }
  }, [chat.id, runId, chat.historyVersion])

  return <>
    <div className="tool-controls">
      <select aria-label="选择任务" value={matches.some((item) => item.id === selected) ? selected : ''} onChange={(event) => { setSelected(event.target.value); setCopyError('') }}>
        <option value="">跟随最新任务</option>
        {[...matches].reverse().map((run) => <option key={run.id} value={run.id}>{runOptionLabel(chat, run)}</option>)}
      </select>
      <Button size="sm" variant="ghost" disabled={!runId || !text} onClick={() => {
        void desk?.copy(text).then(() => setCopyError('')).catch(() => setCopyError('无法复制输出。'))
      }}>复制输出</Button>
    </div>
    {(runsError || error || copyError) && <p role="alert">{runsError || error || copyError}</p>}
    {output && output.id === runId && <CacheUsageDetails usage={output.usage} />}
    {runId ? <pre className="tool-output">{text || '正在等待任务输出…'}</pre> : <p className="tool-empty">该角色暂无任务输出。</p>}
  </>
}

function ActivityPane({ chat, roles, initialRoleId, initialMessageId, runningRoleId }: {
  chat: Chat; roles: Role[]; initialRoleId?: string; initialMessageId?: string; runningRoleId?: string
}) {
  const [interactive, setInteractive] = useState(false)
  const [selected, setSelected] = useState(initialRoleId || '')
  const [runs, setRuns] = useState<RunMessage[]>([])
  const [runsError, setRunsError] = useState('')

  useEffect(() => {
    if (!desk) return
    const api = desk
    let active = true
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    function refresh() {
      const request = ++generation
      void api['chat-runs'](chat.id).then((result) => {
        if (active && request === generation) { setRuns(result as RunMessage[]); setRunsError('') }
      }).catch(() => { if (active && request === generation) setRunsError('无法读取任务列表。') })
    }
    const unsubscribe = api.on('message', (event) => {
      if (event.chatId !== chat.id) return
      const message = event.message
      if (message && !message.roleId && message.kind !== 'assistant' && !message.taskOutputOnly) return
      if (timer) return
      timer = setTimeout(() => { timer = undefined; refresh() }, 150)
    })
    refresh()
    return () => { active = false; unsubscribe(); clearTimeout(timer) }
  }, [chat.id, chat.historyVersion])

  const roleMap = new Map<string, string>()
  for (const id of chat.roleIds) {
    roleMap.set(id, roles.find((item) => item.id === id)?.name || '已移除角色')
  }
  for (const run of runs) {
    if (run.roleId && !roleMap.has(run.roleId)) {
      roleMap.set(run.roleId, roles.find((item) => item.id === run.roleId)?.name || run.roleName || '已移除角色')
    }
  }
  if (runningRoleId && !roleMap.has(runningRoleId)) {
    roleMap.set(runningRoleId, roles.find((item) => item.id === runningRoleId)?.name || '运行中角色')
  }
  if (initialRoleId && !roleMap.has(initialRoleId)) {
    roleMap.set(initialRoleId, roles.find((item) => item.id === initialRoleId)?.name || '已移除角色')
  }
  const roleOptions = [...roleMap.entries()]
  const activeRoleId = (selected && roleMap.has(selected))
    ? selected
    : (!selected && runningRoleId && roleMap.has(runningRoleId))
      ? runningRoleId
      : (roleOptions[0]?.[0] || '')
  const role = roles.find((item) => item.id === activeRoleId)

  return <>
    <div className="tool-controls">
      <select aria-label="任务角色" value={activeRoleId} onChange={(event) => setSelected(event.target.value)}>
        {roleOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="输出模式" value={interactive ? 'interactive' : 'log'} onChange={(event) => setInteractive(event.target.value === 'interactive')}>
        <option value="log">任务日志</option><option value="interactive">交互终端</option>
      </select>
    </div>
    {interactive
      ? <AgentTerminals key={activeRoleId} chat={chat} role={role} roles={roles} runningRoleId={runningRoleId}
          onViewLogs={() => { if (runningRoleId) setSelected(runningRoleId); setInteractive(false) }} />
      : <Logs key={activeRoleId} chat={chat} roleId={activeRoleId} runs={runs} runsError={runsError}
          initialMessageId={activeRoleId === initialRoleId ? initialMessageId : undefined} />}
  </>
}

function FilesPane({ project, directory, chat, treeRoot, showDiff }: {
  project: Project; directory: number; chat?: Chat; treeRoot?: string; showDiff: (file:GitFile)=>void
}) {
  const [parts, setParts] = useState<string[]>([])
  const [operation, setOperation] = useState<'list' | 'read'>('list')
  const [result, setResult] = useState<FileResult>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [filter,setFilter] = useState('')
  const local = !desk?.isMobileWeb && project.directories?.[directory]?.locationId === 'local'
  const {data:gitState} = useGitStatus({projectId:project.id,chatId:chat?.id,directory},workingPath(project,chat,directory),!treeRoot,String(refresh))
  const tracked = new Map(gitState?.files.map(file => [file.path,file]))
  const fileAt = (names:string[]) => tracked.get([gitState?.relative,...names].filter(Boolean).join('/'))
  const current = fileAt(parts)
  function diffButton(file?:GitFile) {
    if (!file) return null
    const label = changeText(file,fileScope(file) === 'staged') + ' · 查看差异'
    return <button type="button" className="git-file-diff" title={label} aria-label={label + ' ' + file.path}
      data-code={changeCode(file)} onClick={() => showDiff(file)}>{operation === 'read' ? label : changeCode(file)}</button>
  }

  useEffect(() => {
    if (!desk || !project.directories?.length) return
    let active = true
    void desk.files(project.id, directory, parts, operation, chat?.id, treeRoot).then((value) => {
      if (active) setResult(value)
    }).catch((reason) => {
      if (active) setError(actionError(reason, '无法读取此目录或文件。'))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [project.id, project.directories?.length, directory, parts, operation, refresh,chat?.id,treeRoot])

  function load(next: string[], mode: 'list' | 'read' = 'list') {
    if (next.join('/') !== parts.join('/')) setFilter('')
    setLoading(true); setResult(undefined); setError(''); setParts(next); setOperation(mode); setRefresh((value) => value + 1)
  }
  if (!project.directories?.length) return <p className="tool-empty">请先为项目配置目录。</p>

  return <>
    <div className="tool-controls">
      <Button variant="ghost" size="sm" disabled={!parts.length} onClick={() => load(parts.slice(0, -1))}><FolderUp data-icon="inline-start" aria-hidden="true" />上一级</Button>
      <Button variant="ghost" size="sm" onClick={() => load(parts, operation)}><RefreshCw data-icon="inline-start" aria-hidden="true" />刷新</Button>
      {result && local && operation === 'read' && <Button variant="ghost" size="sm" onClick={async () => {
        try { await desk!.open(result.path, project.id,{chatId:chat?.id}) }
        catch (reason) { setError(actionError(reason, '无法使用系统默认方式打开文件。')) }
      }}><ExternalLink data-icon="inline-start" aria-hidden="true" />系统打开</Button>}
      {result && <Button variant="ghost" size="sm" onClick={async () => {
        try {
          if (local) await desk!['file-explorer'](project.id, directory, parts, chat?.id, treeRoot)
          else await desk!.copy(result.path)
        } catch (reason) { setError(actionError(reason, '无法处理文件路径。')) }
      }}>{local ? <FolderOpen data-icon="inline-start" aria-hidden="true" /> : <Copy data-icon="inline-start" aria-hidden="true" />}
        {local ? '在系统中显示' : '复制路径'}</Button>}
    </div>
    {result && <div className="tool-path" title={result.path}>{result.path}</div>}
    {operation === 'read' && diffButton(current)}
    {operation === 'list' && <input type="search" aria-label="筛选当前目录" placeholder="筛选当前目录" value={filter} onChange={e => setFilter(e.target.value)} />}
    {loading && <p role="status">正在读取…</p>}
    {error && <p role="alert">{error}</p>}
    {result?.truncated && <p className="tool-empty">仅显示部分内容。</p>}
    {operation === 'read' && result && <pre className="tool-output">{result.binary ? '此文件为二进制格式。' : result.text}</pre>}
    {operation === 'list' && result?.entries && <ul className="project-files">
      {result.entries.filter(entry => entry.name.toLowerCase().includes(filter.trim().toLowerCase()))
        .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)).map((entry) =>
        <li key={entry.name} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button type="button" style={{ flex: 1, minWidth: 0 }} onClick={() => load([...parts, entry.name], entry.directory ? 'list' : 'read')}>
            {entry.directory ? <Folder size={14} /> : <File size={14} />}<span>{entry.name}</span><ChevronRight size={12} />
          </button>
          {diffButton(fileAt([...parts,entry.name]))}
          {local && <button type="button" style={{ width: 'auto', flex: 'none', padding: '5px' }}
            title="在系统中显示" aria-label={'在系统中显示 ' + entry.name}
            onClick={(event) => {
              event.stopPropagation()
              void desk!['file-explorer'](project.id, directory, [...parts, entry.name], chat?.id, treeRoot)
                .catch((reason) => setError(actionError(reason, '无法在系统中显示此项目。')))
            }}><FolderOpen size={14} aria-hidden="true" /></button>}
        </li>)}
    </ul>}
  </>
}

export function ToolsDrawer({ project, chat, roles, locations, runningRoleId, loginTerminalId, toolsSlot, workflow, workflowRequest, activityRequest,
  gitRequest, openChat, insertReview }: {
  gitRequest?: GitRequest; openChat: (id:string,projectId:string)=>void; insertReview?: (text:string)=>void
  project?: Project; chat?: Chat; roles: Role[]; locations?: { id: string; name: string }[]; runningRoleId?: string
  loginTerminalId?: string; workflow?: ReactNode; workflowRequest?: number
  toolsSlot: HTMLDivElement | null
  activityRequest?: { roleId: string; messageId?: string; sequence: number }
}) {
  const [initial] = useState(() => readStoredTools(project?.id))
  const [last, setLast] = useState<Mode>(() => loginTerminalId ? 'terminal' : modes.some(item => item.id === initial.mode) ? initial.mode! : 'terminal')
  const [panel, setPanel] = useState<'closed' | 'choose' | 'tool'>(() =>
    loginTerminalId || initial.expanded === true ? 'tool' : 'closed')
  const [wide, setWide] = useState(() => !loginTerminalId && initial.wide === true)
  const [width, setWidth] = useState(() => clampWidth(initial.width))
  const lastAvailable = last === 'workflow' && !workflow ? 'terminal' : last
  const available = modes.filter(({ id }) => (id !== 'workflow' || workflow) && (id !== 'git' || desk?.git))
  const choosing = !!toolsSlot && panel === 'choose'
  const mode = panel === 'tool' ? lastAvailable : undefined
  const isWide = !!mode && wide
  const handledWorkflowRequest = useRef<number | undefined>(undefined)
  const drawer = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (panel !== 'choose') return
    if (!toolsSlot) {
      setPanel('closed')
      return
    }
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !drawer.current?.contains(event.target) && !toolsSlot.contains(event.target)) {
        setPanel('closed')
      }
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [panel, toolsSlot])

  useEffect(() => {
    if (workflowRequest !== undefined && workflowRequest !== handledWorkflowRequest.current) {
      handledWorkflowRequest.current = workflowRequest
      setMode('workflow')
    }
  }, [workflowRequest])

  function setMode(next?: Mode) {
    setTree(undefined)
    setGitFocus(undefined)
    setPanel(next ? 'tool' : 'closed')
    if (next) setLast(next)
    saveStoredTools(project?.id, { mode: next || last, expanded: !!next })
  }

  function setWideAndSave(next: boolean) {
    setWide(next)
    saveStoredTools(project?.id, { wide: next })
  }

  const handledActivity = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!activityRequest || handledActivity.current === activityRequest.sequence) return
    handledActivity.current = activityRequest.sequence
    setMode('activity')
  }, [activityRequest?.sequence])

  const [directory, setDirectory] = useState(0)
  const [gitFocus,setGitFocus] = useState<(GitOpen & {path?:string;chatId?:string})>()
  const [tree,setTree] = useState<{root:string;treePath:string;terminalId?:string;chatId?:string;path?:string}>()
  const handledGit = useRef<number | undefined>(undefined)
  function showGit(request: GitOpen) {
    setMode('git')
    setDirectory(request.directory)
    setGitFocus({...request,chatId:chat?.id,path:project && workingPath(project,chat,request.directory)})
  }
  useEffect(() => {
    if (gitRequest && handledGit.current !== gitRequest.sequence) {
      handledGit.current = gitRequest.sequence
      showGit(gitRequest)
    }
  }, [gitRequest?.sequence])
  const drag = useRef<{ x: number; width: number; latest: number; moved: boolean } | null>(null)
  const selection = Math.min(directory, Math.max(0, (project?.directories?.length || 0) - 1))
  const selectedPath = project && workingPath(project,chat,selection)
  const focus = gitFocus && gitFocus.path === selectedPath && gitFocus.chatId === chat?.id ? gitFocus : undefined
  const activeTree = tree && tree.chatId === chat?.id && tree.path === selectedPath ? tree : undefined
  useEffect(() => {
    setTree(previous => previous?.chatId === chat?.id && previous?.path === selectedPath ? previous : undefined)
    setGitFocus(previous => previous?.chatId === chat?.id && previous?.path === selectedPath ? previous : undefined)
  }, [chat?.id,selectedPath])
  const scopeKey = JSON.stringify([project?.id,chat?.id,selection,selectedPath,activeTree?.root])
  const openTree: OpenTree = async (item,next) => {
    if (!project || !desk) return
    let terminalId: string | undefined
    const command = project.directories[selection].worktreeSetup
    if (next === 'setup' && (!command || !confirm('将在新终端中执行以下初始化命令，请先确认目录和内容。\n' + item.path + '\n\n' + command))) return
    if (next !== 'files') {
      terminalId = await desk['terminal-open'](project.id,selection,chat?.id,item.root)
      if (next === 'setup' && command) {
        const session = (await desk.terminals()).find(t => t.id === terminalId)
        if (session?.state !== 'ready') throw new Error('新终端未就绪，初始化命令未发送。')
        await desk['terminal-input'](terminalId,command + '\r')
      }
    }
    setMode(next === 'files' ? 'files' : 'terminal')
    setTree({root:item.root,treePath:item.path,terminalId,chatId:chat?.id,path:selectedPath})
  }
  const resize = (target: number, persist = false) => {
    const next = clampWidth(target)
    setWidth(next)
    if (persist) saveStoredTools(project?.id, { width: next })
    return next
  }

  const open = !!mode || choosing
  const toggleLabel = open ? '收起工具面板' : '展开工具面板'
  const toggleButton = <Button ref={toggle} size="icon-sm" variant="ghost" disabled={!project} aria-expanded={open}
    aria-label={toggleLabel} title={toggleLabel} onClick={() => {
      if (toolsSlot && !open) setPanel('choose')
      else setMode(open ? undefined : lastAvailable)
    }}>{open ? <ChevronsRight aria-hidden="true" /> : <ChevronsLeft aria-hidden="true" />}</Button>

  return <div className="tools-wrapper" data-wide={isWide && !!project} onKeyDown={(event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (isWide) {
      event.preventDefault()
      setWideAndSave(false)
    } else if (choosing) {
      event.preventDefault()
      setPanel('closed')
      toggle.current?.focus()
    }
  }}>
    {open && project && <aside ref={drawer} className="tools-drawer" aria-label="项目工具" data-choosing={choosing || undefined}
      style={isWide || choosing ? undefined : { width }}>
      {!isWide && !toolsSlot && <div className="drawer-resize" role="separator" aria-label="调整工具抽屉宽度" aria-orientation="vertical"
        aria-valuemin={minDrawerWidth} aria-valuemax={maxDrawerWidth} aria-valuenow={width} tabIndex={0}
        onKeyDown={(event) => {
          const targets: Record<string, number> = {
            ArrowLeft: width + 20, ArrowRight: width - 20, Home: minDrawerWidth, End: maxDrawerWidth,
          }
          const target = targets[event.key]
          if (target === undefined) return
          event.preventDefault()
          resize(target, true)
        }}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, width, latest: width, moved: false }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (!drag.current) return
          drag.current.moved = true
          drag.current.latest = resize(drag.current.width + drag.current.x - event.clientX)
        }}
        onLostPointerCapture={() => {
          if (drag.current?.moved) saveStoredTools(project.id, { width: drag.current.latest })
          drag.current = null
        }} />}
      <header>
        {toolsSlot ? <nav className="mobile-tools" aria-label="选择项目工具">
          {available.map(({ id, label, Icon }, index) => <Button key={id} variant="ghost" size="sm"
            autoFocus={choosing && index === 0} aria-pressed={mode === id} onClick={() => setMode(id)}>
            {choosing && <Icon aria-hidden="true" />}{label}{choosing && <ChevronRight aria-hidden="true" />}
          </Button>)}
        </nav> : <h2>{modes.find((item) => item.id === mode)?.label}</h2>}
        {mode && <Button className="tools-wide-toggle" type="button" variant="ghost" size="icon-sm" aria-pressed={isWide}
          aria-label={isWide ? '还原' : '展开'} title={isWide ? '还原' : '展开'}
          onClick={() => setWideAndSave(!wide)}>{isWide ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</Button>}
      </header>
      {(mode === 'files' || mode === 'terminal' || mode === 'git') && <select aria-label="工具项目目录" value={selection}
        disabled={!project.directories?.length} onChange={(event) => { setTree(undefined);setGitFocus(undefined);setDirectory(Number(event.target.value)) }}>
        {!project.directories?.length && <option value={0}>没有项目目录</option>}
        {project.directories?.map((item, index) => {
          const locationName = locations?.find((location) => location.id === item.locationId)?.name
          const path = activeTree && index === selection ? activeTree.treePath : workingPath(project,chat,index)
          return <option key={index} value={index}>{locationName ? `${locationName} · ${path}` : path}</option>
        })}
      </select>}
      {activeTree && <div className="git-row"><small>仅查看工作树，对话目录未改变</small>
        <Button size="sm" variant="ghost" onClick={() => showGit({directory:selection,page:'trees'})}>返回工作树</Button></div>}
      {mode === 'terminal' && <ProjectTerminals key={scopeKey} project={project} directory={selection} chat={chat} treeRoot={activeTree?.root} treePath={activeTree?.treePath}
        initialTerminalId={activeTree?.terminalId || loginTerminalId} />}
      {mode === 'files' && <FilesPane key={scopeKey} project={project} directory={selection} chat={chat} treeRoot={activeTree?.root}
        showDiff={file => showGit({directory:selection,file})} />}
      {mode === 'git' && <Suspense fallback={<p role="status">正在加载 Git 面板…</p>}>
        <GitPanel key={scopeKey + JSON.stringify(focus)} project={project} chat={chat} roles={roles} directory={selection} initial={focus}
          openTree={openTree} openChat={(id,projectId) => { if (toolsSlot) setMode();openChat(id,projectId) }}
          insertReview={insertReview && (text => { if (toolsSlot || wide) setMode();insertReview(text) })} />
      </Suspense>}
      {mode === 'activity' && (chat ? <ActivityPane key={chat.id + ':' + (activityRequest?.sequence || 0)} chat={chat} roles={roles}
        runningRoleId={runningRoleId} initialRoleId={activityRequest?.roleId} initialMessageId={activityRequest?.messageId} /> : <p className="tool-empty">请选择要查看的对话。</p>)}
      {mode === 'workflow' && <div className="workflow-drawer-body">{workflow}</div>}
    </aside>}
    {toolsSlot ? createPortal(toggleButton, toolsSlot) : <nav className="tools-buttons" aria-label="项目工具快捷入口">
      {toggleButton}
      {available.map(({ id, label, Icon }) => <Button key={id} size="icon-sm" variant="ghost" disabled={!project}
        aria-label={label} title={label} aria-pressed={mode === id} onClick={() => setMode(mode === id ? undefined : id)}><Icon /></Button>)}
    </nav>}
  </div>
}
