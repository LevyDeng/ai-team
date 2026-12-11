import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, ChevronRight, ChevronsLeft, ChevronsRight, Copy, File, Folder, FolderOpen, FolderUp, Maximize2, Minimize2, RefreshCw, TerminalSquare, Workflow } from 'lucide-react'
import { actionError, desk, type Chat, type FileResult, type Message, type Project, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { useSessions, type TerminalChannel } from './terminal'
import type { MessageCache, TerminalInfo } from '@/api/desk'
import { CacheUsageDetails } from '@/components/chat/cache-usage'
import stripAnsi from 'strip-ansi'

const TerminalView = lazy(() => import('./terminal-view'))

function SessionView({ session, channel }: { session: TerminalInfo; channel: TerminalChannel }) {
  return <Suspense fallback={<p role="status">正在加载终端…</p>}>
    <TerminalView session={session} channel={channel} />
  </Suspense>
}

const modes = [
  { id: 'terminal', label: '项目终端', Icon: TerminalSquare },
  { id: 'activity', label: '任务输出', Icon: Activity },
  { id: 'files', label: '项目文件', Icon: Folder },
  { id: 'workflow', label: '工作流', Icon: Workflow },
] as const
type Mode = typeof modes[number]['id']

function ProjectTerminals({ project, directory, initialTerminalId }: { project: Project; directory: number; initialTerminalId?: string }) {
  const { sessions, error } = useSessions('terminal')
  const [selected, setSelected] = useState(initialTerminalId || '')
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState(false)
  const list = sessions.filter((item) => item.projectId === project.id)
  const current = list.find((item) => item.id === selected) || list[0]
  async function open() {
    if (!desk || pending) return
    setPending(true); setProblem('')
    try { setSelected(await desk['terminal-open'](project.id, directory)) }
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

function AgentTerminals({ chat, role }: { chat: Chat; role?: Role }) {
  const { sessions, error } = useSessions('agent-terminal')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState('')
  const current = sessions.filter((session) => session.chatId === chat.id && session.roleId === role?.id).at(-1)
  const connected = current && current.state !== 'ended'
  const supported = (role?.engine === 'codex' || role?.engine === 'claude') && role.enabled !== false && !chat.disbandedAt

  async function change() {
    if (!role || !desk || pending || (connected && !confirm('结束交互终端会停止正在运行的任务，是否继续？'))) return
    setPending(true); setProblem('')
    try {
      if (connected) await desk['agent-terminal-close'](current.id)
      else if (supported) await desk['agent-terminal-open'](chat.id, role.id)
    } catch (reason) { setProblem(actionError(reason, connected ? '无法结束交互终端。' : '无法建立交互连接，请检查角色登录和项目目录。')) }
    finally { setPending(false) }
  }

  return <>
    <div className="tool-controls"><Button size="sm" variant={connected ? 'secondary' : 'default'}
      disabled={pending || (!connected && !supported)} onClick={() => void change()}>
      {connected ? '结束连接' : '建立连接'}
    </Button></div>
    {(error || problem) && <p role="alert">{problem || error}</p>}
    {current ? <SessionView key={current.id} session={current} channel="agent-terminal" />
      : <p className="tool-empty">{supported ? '连接后可在终端操作角色。' : '请选择已启用的 Codex 或 Claude 角色。'}</p>}
  </>
}

function Logs({ chat, roleId, initialMessageId }: { chat: Chat; roleId: string; initialMessageId?: string }) {
  const [runs, setRuns] = useState<Message[]>([])
  const [selected, setSelected] = useState(initialMessageId || '')
  const [output, setOutput] = useState<{ id: string; text: string; usage: MessageCache }>()
  const [error, setError] = useState('')
  const [copyError, setCopyError] = useState('')
  const matches = runs.filter((run) => run.roleId === roleId)
  const current = matches.find((item) => item.id === selected) || matches.at(-1)
  const runId = current?.id
  const text = output?.id === runId ? output?.text || '' : ''

  useEffect(() => {
    if (!desk) return
    let active = true
    void desk['chat-runs'](chat.id).then((result) => {
      if (active) { setRuns(result); setError('') }
    }).catch(() => { if (active) setError('无法读取任务列表。') })
    return () => { active = false }
  }, [chat.id, chat.historyVersion])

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
        {[...matches].reverse().map((run) => <option key={run.id} value={run.id}>
          {new Date(run.at).toLocaleTimeString('zh-CN')} · {({ running: '运行中', complete: '已完成', failed: '失败', interrupted: '已中断' })[run.status || ''] || '任务'}
        </option>)}
      </select>
      <Button size="sm" variant="ghost" disabled={!runId || !text} onClick={() => {
        void desk?.copy(text).then(() => setCopyError('')).catch(() => setCopyError('无法复制输出。'))
      }}>复制输出</Button>
    </div>
    {(error || copyError) && <p role="alert">{error || copyError}</p>}
    {output && output.id === runId && <CacheUsageDetails usage={output.usage} />}
    {runId ? <pre className="tool-output">{text || '正在等待任务输出…'}</pre> : <p className="tool-empty">该角色暂无任务输出。</p>}
  </>
}

function ActivityPane({ chat, roles, initialRoleId, initialMessageId }: { chat: Chat; roles: Role[]; initialRoleId?: string; initialMessageId?: string }) {
  const [interactive, setInteractive] = useState(false)
  const [selected, setSelected] = useState(initialRoleId || '')
  const role = roles.find((item) => item.id === (selected || chat.roleIds[0]))
  return <>
    <div className="tool-controls">
      <select aria-label="任务角色" value={role?.id || ''} onChange={(event) => setSelected(event.target.value)}>
        {chat.roleIds.map((id) => <option key={id} value={id}>{roles.find((item) => item.id === id)?.name || '已移除角色'}</option>)}
      </select>
      <select aria-label="输出模式" value={interactive ? 'interactive' : 'log'} onChange={(event) => setInteractive(event.target.value === 'interactive')}>
        <option value="log">任务日志</option><option value="interactive">交互终端</option>
      </select>
    </div>
    {interactive ? <AgentTerminals key={role?.id} chat={chat} role={role} /> : <Logs key={role?.id} chat={chat} roleId={role?.id || ''} initialMessageId={selected === initialRoleId ? initialMessageId : undefined} />}
  </>
}

function FilesPane({ project, directory }: { project: Project; directory: number }) {
  const [parts, setParts] = useState<string[]>([])
  const [operation, setOperation] = useState<'list' | 'read'>('list')
  const [result, setResult] = useState<FileResult>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const local = !desk?.isMobileWeb && project.directories?.[directory]?.locationId === 'local'

  useEffect(() => {
    if (!desk || !project.directories?.length) return
    let active = true
    void desk.files(project.id, directory, parts, operation).then((value) => {
      if (active) setResult(value)
    }).catch((reason) => {
      if (active) setError(actionError(reason, '无法读取此目录或文件。'))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [project.id, project.directories?.length, directory, parts, operation, refresh])

  function load(next: string[], mode: 'list' | 'read' = 'list') {
    setLoading(true); setResult(undefined); setError(''); setParts(next); setOperation(mode); setRefresh((value) => value + 1)
  }
  if (!project.directories?.length) return <p className="tool-empty">请先为项目配置目录。</p>

  return <>
    <div className="tool-controls">
      <Button variant="ghost" size="sm" disabled={!parts.length} onClick={() => load(parts.slice(0, -1))}><FolderUp data-icon="inline-start" aria-hidden="true" />上一级</Button>
      <Button variant="ghost" size="sm" onClick={() => load(parts, operation)}><RefreshCw data-icon="inline-start" aria-hidden="true" />刷新</Button>
      {result && <Button variant="ghost" size="sm" onClick={async () => {
        try {
          if (local) await desk!['file-explorer'](project.id, directory, parts)
          else await desk!.copy(result.path)
        } catch (reason) { setError(actionError(reason, '无法处理文件路径。')) }
      }}>{local ? <FolderOpen data-icon="inline-start" aria-hidden="true" /> : <Copy data-icon="inline-start" aria-hidden="true" />}
        {local ? '在系统中显示' : '复制路径'}</Button>}
    </div>
    {result && <div className="tool-path" title={result.path}>{result.path}</div>}
    {loading && <p role="status">正在读取…</p>}
    {error && <p role="alert">{error}</p>}
    {result?.truncated && <p className="tool-empty">仅显示部分内容。</p>}
    {operation === 'read' && result && <pre className="tool-output">{result.binary ? '此文件为二进制格式。' : result.text}</pre>}
    {operation === 'list' && result?.entries && <ul className="project-files">
      {[...result.entries].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)).map((entry) =>
        <li key={entry.name}><button type="button" onClick={() => load([...parts, entry.name], entry.directory ? 'list' : 'read')}>
          {entry.directory ? <Folder size={14} /> : <File size={14} />}<span>{entry.name}</span><ChevronRight size={12} />
        </button></li>)}
    </ul>}
  </>
}

export function ToolsDrawer({ project, chat, roles, loginTerminalId, startCollapsed, workflow, workflowRequest, activityRequest }: {
  project?: Project; chat?: Chat; roles: Role[]; loginTerminalId?: string; startCollapsed?: boolean; workflow?: ReactNode; workflowRequest?: number; activityRequest?: { roleId: string; messageId?: string; sequence: number }
}) {
  const storageKey = 'ai-team.ui-v2.tools'
  const initial = (() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || '{}') as { mode?: Mode; expanded?: boolean } }
    catch { return {} }
  })()
  const [last, setLast] = useState<Mode>(() => loginTerminalId ? 'terminal' : modes.some(item => item.id === initial?.mode) ? initial.mode! : 'terminal')
  const [expanded, setExpanded] = useState(() => !!loginTerminalId || (!startCollapsed && initial?.expanded === true))
  const [wide, setWide] = useState(false)
  const lastAvailable = last === 'workflow' && !workflow ? 'terminal' : last
  const mode = expanded ? lastAvailable : undefined
  const isWide = !!mode && wide
  const handledWorkflowRequest = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (workflowRequest !== undefined && workflowRequest !== handledWorkflowRequest.current) {
      handledWorkflowRequest.current = workflowRequest
      setLast('workflow')
      setExpanded(true)
    }
  }, [workflowRequest])
  function setMode(next?: Mode) {
    setExpanded(!!next)
    if (next) setLast(next)
  }
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify({ mode: last, expanded })) } catch {}
  }, [last, expanded])
  const handledActivity = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!activityRequest || handledActivity.current === activityRequest.sequence) return
    handledActivity.current = activityRequest.sequence
    setLast('activity')
    setExpanded(true)
  }, [activityRequest?.sequence])
  const [directory, setDirectory] = useState(0)
  const [width, setWidth] = useState(380)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const selection = Math.min(directory, Math.max(0, (project?.directories?.length || 0) - 1))
  const resize = (target: number) => setWidth(Math.min(640, Math.max(300, target)))

  return <div className="tools-wrapper" data-wide={isWide && !!project} onKeyDown={(event) => {
    if (event.key === 'Escape' && isWide && !event.defaultPrevented) setWide(false)
  }}>
    {mode && project && <aside className="tools-drawer" aria-label="项目工具" style={isWide ? undefined : { width }}>
      {!isWide && <div className="drawer-resize" role="separator" aria-label="调整工具抽屉宽度" aria-orientation="vertical"
        aria-valuemin={300} aria-valuemax={640} aria-valuenow={width} tabIndex={0}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault(); resize(width + (event.key === 'ArrowLeft' ? 20 : -20))
        }}
        onPointerDown={(event) => { drag.current = { x: event.clientX, width }; event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={(event) => { if (drag.current) resize(drag.current.width + drag.current.x - event.clientX) }}
        onLostPointerCapture={() => { drag.current = null }} />}
      <header>
        <h2>{modes.find((item) => item.id === mode)?.label}</h2>
        <Button className="tools-wide-toggle" type="button" variant="ghost" size="icon-sm" aria-pressed={isWide}
          aria-label={isWide ? '还原' : '展开'} title={isWide ? '还原' : '展开'}
          onClick={() => setWide(current => !current)}>{isWide ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</Button>
      </header>
      {(mode === 'files' || mode === 'terminal') && <select aria-label="工具项目目录" value={selection}
        disabled={!project.directories?.length} onChange={(event) => setDirectory(Number(event.target.value))}>
        {!project.directories?.length && <option value={0}>没有项目目录</option>}
        {project.directories?.map((item, index) => <option key={index} value={index}>{item.path}</option>)}
      </select>}
      {mode === 'terminal' && <ProjectTerminals project={project} directory={selection} initialTerminalId={loginTerminalId} />}
      {mode === 'files' && <FilesPane key={JSON.stringify([project.id, selection, project.directories?.[selection]])} project={project} directory={selection} />}
      {mode === 'activity' && (chat ? <ActivityPane key={chat.id + ':' + (activityRequest?.sequence || 0)} chat={chat} roles={roles} initialRoleId={activityRequest?.roleId} initialMessageId={activityRequest?.messageId} /> : <p className="tool-empty">请选择要查看的对话。</p>)}
      {mode === 'workflow' && <div className="workflow-drawer-body">{workflow}</div>}
    </aside>}
    <nav className="tools-buttons" aria-label="项目工具快捷入口">
      <Button size="icon-sm" variant="ghost" disabled={!project} aria-expanded={expanded} aria-label={expanded ? '收起工具面板' : '展开工具面板'}
        title={expanded ? '收起工具面板' : '展开工具面板'} onClick={() => setMode(expanded ? undefined : lastAvailable)}>{expanded ? <ChevronsRight aria-hidden="true" /> : <ChevronsLeft aria-hidden="true" />}</Button>
      {modes.filter(({ id }) => id !== 'workflow' || workflow).map(({ id, label, Icon }) => <Button key={id} size="icon-sm" variant="ghost" disabled={!project}
        aria-label={label} title={label} aria-pressed={mode === id} onClick={() => setMode(mode === id ? undefined : id)}><Icon /></Button>)}
    </nav>
  </div>
}
