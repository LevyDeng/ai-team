import { DropdownMenu, HoverCard } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Archive, ChevronRight, Folder, FolderOpen, FolderPlus, ListFilter, Pin, Plus, Search, Settings } from 'lucide-react'
import { actionError, desk, type Chat, type Project, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { useWorkspace } from '@/stores/workspace'
import './project-navigation.css'

const orders = [['recent', '最近使用'], ['name', '项目名称'], ['created', '创建时间'], ['manual', '手动排序']] as const
type Order = typeof orders[number][0]
type Direction = 'asc' | 'desc'
type Preferences = { projectOrder: Order; projectOrderDirections?: Partial<Record<Order, Direction>> }
type ProjectDates = Project & { lastUsedAt?: number; createdAt?: number }
const projectApi = desk as (typeof desk & {
  'project-order'(order: Order, direction?: Direction): Promise<Preferences>
  'project-search'(projectId: string | null, query: string): Promise<string[]>
})
const collator = new Intl.Collator('zh-CN', { numeric: true })
const noMatches: ReadonlySet<string> = new Set()

export function rememberProjectSelection(id: string, at?: number) {
  if (typeof at !== 'number') return
  useWorkspace.setState(({ snapshot }) => !snapshot ? {} : {
    snapshot: {
      ...snapshot,
      settings: { ...snapshot.settings, lastProjectId: id },
      projects: snapshot.projects.map(project => project.id === id ? { ...project, lastUsedAt: at } : project),
    },
  })
}

export function useProjectOrder(snapshot: WorkspaceSnapshot | null) {
  const settings = snapshot?.settings as (WorkspaceSnapshot['settings'] & Partial<Preferences>) | undefined
  const order = orders.find(([key]) => key === settings?.projectOrder)?.[0] || 'recent'
  const direction = settings?.projectOrderDirections?.[order] || (order === 'name' ? 'asc' : 'desc')
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const rows = (snapshot?.projects || []) as ProjectDates[]
  const latest = new Map<string, number>()
  if (order === 'recent') for (const chat of snapshot?.chats || []) {
    latest.set(chat.projectId, Math.max(latest.get(chat.projectId) || 0, chat.updatedAt || 0))
  }
  const used = (project: ProjectDates) => project.lastUsedAt || latest.get(project.id) || project.createdAt || 0
  const multiplier = direction === 'asc' ? 1 : -1
  const projects = order === 'manual' ? rows : [...rows].sort((left, right) => {
    if (order === 'name') return multiplier * collator.compare(left.name, right.name)
    if (order === 'created') {
      if (!left.createdAt || !right.createdAt) return Number(Boolean(right.createdAt)) - Number(Boolean(left.createdAt))
      return multiplier * (left.createdAt - right.createdAt)
    }
    return multiplier * (used(left) - used(right))
  })
  async function change(next: Order, nextDirection?: Direction) {
    if (!projectApi || saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const preferences = await projectApi['project-order'](next, nextDirection)
      useWorkspace.setState(({ snapshot: current }) => !current ? {} : {
        snapshot: { ...current, settings: { ...current.settings, ...preferences } },
      })
    } catch (reason) {
      setError(actionError(reason, '无法保存项目排序。'))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  return { projects, order, direction, busy, error, change }
}

export function ProjectOrderControls({ order, direction, busy, error, change }: ReturnType<typeof useProjectOrder>) {
  const label = direction === 'asc' ? '当前升序，点击切换为降序' : '当前降序，点击切换为升序'
  return <div className="project-order-controls">
    <label>项目排序<select className="project-ghost" value={order} disabled={busy} onChange={event => void change(event.target.value as Order)}>
      {orders.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {order !== 'manual' && <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label}
      disabled={busy} onClick={() => void change(order, direction === 'asc' ? 'desc' : 'asc')}>
      {direction === 'asc' ? <ArrowUp /> : <ArrowDown />}
    </Button>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function useProjectSearch(query: string) {
  const needle = query.trim().slice(0, 300)
  const [result, setResult] = useState<{ needle: string; ids: ReadonlySet<string>; error?: string }>()
  useEffect(() => {
    if (!projectApi || !needle) return
    let active = true
    const timer = setTimeout(() => {
      void projectApi['project-search'](null, needle).then(ids => {
        if (active) setResult({ needle, ids: new Set(ids) })
      }, () => {
        if (active) setResult({ needle, ids: noMatches, error: '无法搜索项目消息，请重试。' })
      })
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [needle])
  const current = result?.needle === needle ? result : undefined
  return { ids: current?.ids || noMatches, pending: Boolean(projectApi && needle && !current), error: current?.error }
}

const filters = [['all', '全部'], ['direct', '单聊'], ['group', '群聊'], ['workflow', '工作流']] as const

export function ProjectTree({ snapshot, order, current, selected, open, create, settings, add, importProjects }: {
  snapshot: WorkspaceSnapshot; order: ReturnType<typeof useProjectOrder>; current?: string; selected?: string
  open: (chat: Chat) => void; create: (id: string) => void; settings: (id: string) => void
  add: () => void; importProjects: () => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<typeof filters[number][0]>('all')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [collapsedMatches, setCollapsedMatches] = useState<string[]>([])
  useEffect(() => setCollapsedMatches([]), [query, filter])
  const [error, setError] = useState('')
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('tree.pins') || '[]')
      return Array.isArray(saved) ? saved : []
    } catch { return [] }
  })
  const search = useProjectSearch(query)
  const needle = query.trim().toLowerCase()
  const searching = !!needle || filter !== 'all'
  const tree = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (current) setExpanded(previous => ({ ...previous, [current]: true }))
    setQuery('')
    setFilter('all')
    const frame = requestAnimationFrame(() => tree.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [current, selected])

  function pin(id: string) {
    const next = pins.includes(id) ? pins.filter(item => item !== id) : [...pins, id]
    setPins(next)
    localStorage.setItem('tree.pins', JSON.stringify(next))
  }
  async function archive(chat: Chat) {
    if (!desk || !confirm('将「' + chat.name + '」移出列表并存入本机归档？')) return
    setError('')
    try { await desk['chat-delete'](chat.id) }
    catch (reason) { setError(actionError(reason, '无法归档对话。')) }
  }
  const groups = new Map<string, Chat[]>()
  const names = new Map(snapshot.roles.map(role => [role.id, role.name]))
  for (const chat of snapshot.chats) {
    const items = groups.get(chat.projectId) || []
    items.push(chat)
    groups.set(chat.projectId, items)
  }
  const rows = order.projects.map((project, index) => {
    const all = groups.get(project.id) || []
    const projectMatch = project.name.toLowerCase().includes(needle)
    const chats = all.filter(chat => {
      if (filter === 'workflow' && !chat.workflow && !chat.workflowDefinitions?.length && !chat.workflowRuns?.length) return false
      if ((filter === 'direct' || filter === 'group') && (chat.workflow || (chat.roleIds.length > 1) !== (filter === 'group'))) return false
      return projectMatch || search.ids.has(chat.id) ||
        [chat.name, chat.lastMessage?.text, ...chat.roleIds.map(id => names.get(id))].some(value => value?.toLowerCase().includes(needle))
    }).sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) || b.updatedAt - a.updatedAt)
    if (!chats.length && (filter !== 'all' || !projectMatch)) return null
    const active = all.filter(chat => snapshot.running[chat.id])
    const unread = all.some(chat => chat.unread && !snapshot.running[chat.id] && !['queued', 'running'].includes(chat.workflow?.status || ''))
    const visible = searching ? !collapsedMatches.includes(project.id)
      : expanded[project.id] ?? (project.id === current || index < 3 || !!active.length)
    return <section key={project.id} data-project={project.id} data-current={project.id === current}>
      <div className="tree-project">
        <button type="button" className="tree-name" aria-expanded={visible} title={project.name}
          onClick={() => {
            if (searching) setCollapsedMatches(previous => visible ? [...previous, project.id] : previous.filter(id => id !== project.id))
            else setExpanded(previous => ({ ...previous, [project.id]: !visible }))
          }}>
          <ChevronRight className="tree-arrow" /><Folder /><span>{project.name}</span>
          {unread && <i className="unread-dot" aria-label={'新回复：' + project.name} />}
          {!!active.length && <small title="运行中">{active.length}</small>}
        </button>
        <button type="button" aria-label="项目设置" title={project.name + ' · 项目设置'} onClick={() => settings(project.id)}><Settings /></button>
        <button type="button" aria-label="新建对话" title={project.name + ' · 新建对话'} onClick={() => create(project.id)}><Plus /></button>
      </div>
      {visible && <div className="tree-chats">
        {!chats.length && <button className="tree-empty" type="button" onClick={() => create(project.id)}>新建首个对话</button>}
        {chats.map(chat => {
          const pinned = pins.includes(chat.id)
          const running = !!snapshot.running[chat.id]
          const label = pinned ? '取消置顶' : '置顶'
          return <div className="tree-chat" key={chat.id} data-chat={chat.id} data-selected={chat.id === selected}>
            <HoverCard.Root openDelay={500} closeDelay={100}>
              <HoverCard.Trigger asChild>
                <button type="button" className="tree-link" aria-current={chat.id === selected ? 'true' : undefined}
                  onClick={() => { setQuery(''); setFilter('all'); setExpanded(previous => ({ ...previous, [project.id]: true })); open(chat) }}>
                  {running ? <i className="run-dot" aria-label="运行中" /> : chat.unread && <i className="unread-dot" aria-label="未读" />}
                  <strong>{chat.name}</strong>
                  {needle && search.ids.has(chat.id) && !chat.name.toLowerCase().includes(needle) && <small>消息匹配</small>}
                </button>
              </HoverCard.Trigger>
              <HoverCard.Portal><HoverCard.Content className="tree-preview" side="right" sideOffset={10}>
                <b>{chat.name}</b><p>{chat.lastMessage?.text || '暂无消息'}</p>
                <small>{project.name} · {chat.disbandedAt ? '已解散 · 只读' : chat.roleIds.map(id => names.get(id)).filter(Boolean).join('、')}</small>
              </HoverCard.Content></HoverCard.Portal>
            </HoverCard.Root>
            <button type="button" title={label} aria-label={label + '「' + chat.name + '」'} aria-pressed={pinned} onClick={() => pin(chat.id)}><Pin /></button>
            <button type="button" title="移出并归档" aria-label={'归档「' + chat.name + '」'} disabled={running} onClick={() => void archive(chat)}><Archive /></button>
          </div>
        })}
      </div>}
    </section>
  })
  return <>
    <header className="tree-header"><h2>项目</h2>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button aria-label="筛选会话类型" title="筛选会话类型" data-active={filter !== 'all'}><ListFilter /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="tool-popover" align="start" sideOffset={5}>
          {filters.map(([id, name]) => <DropdownMenu.Item key={id} onSelect={() => setFilter(id)}>{name}{filter === id && ' ✓'}</DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root>
      <button title="导入项目" aria-label="导入项目" onClick={importProjects}><FolderOpen /></button>
      <button title="新建项目" aria-label="新建项目" onClick={add}><FolderPlus /></button>
    </header>
    <label className="chat-filter"><Search size={14} aria-hidden="true" />
      <input type="search" aria-label="搜索所有项目" maxLength={300} placeholder="搜索项目、会话、角色或消息" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <ProjectOrderControls {...order} />
    {search.pending && <p role="status">正在搜索所有项目…</p>}
    {(search.error || error) && <p role="alert">{search.error || error}</p>}
    <div className="project-tree chat-list" ref={tree}>
      {!rows.some(Boolean) && !search.pending && <p className="empty-list">{searching ? '没有匹配的项目或会话' : '暂无项目'}</p>}
      {rows}
    </div>
  </>
}
