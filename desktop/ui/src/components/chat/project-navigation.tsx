import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { actionError, desk, type Project, type WorkspaceSnapshot } from '@/api/desk'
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
  'project-search'(projectId: string, query: string): Promise<string[]>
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

export function useProjectSearch(projectId: string | undefined, query: string) {
  const needle = query.trim().slice(0, 300)
  const [result, setResult] = useState<{ projectId: string; needle: string; ids: ReadonlySet<string>; error?: string }>()
  useEffect(() => {
    if (!projectApi || !projectId || !needle) return
    let active = true
    const timer = setTimeout(() => {
      void projectApi['project-search'](projectId, needle).then(ids => {
        if (active) setResult({ projectId, needle, ids: new Set(ids) })
      }, () => {
        if (active) setResult({ projectId, needle, ids: noMatches, error: '无法搜索项目消息，请重试。' })
      })
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, needle])
  const current = result?.projectId === projectId && result?.needle === needle ? result : undefined
  return { ids: current?.ids || noMatches, pending: Boolean(projectApi && projectId && needle && !current), error: current?.error }
}
