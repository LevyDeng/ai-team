import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, FolderPlus, FolderInput } from 'lucide-react'
import type { Role, RoleFolder, WorkspaceSnapshot } from '@/api/desk'
import type { RoleSettings } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/chat/history'
import '../../../../workbench/role-tree.js'
import '../../../../workbench/role-tree.css'

interface Entry extends RoleFolder { path: string }
type Row = { depth: number } & ({ role: RoleSettings } | { folder: RoleFolder; open: boolean; count: number })
interface Tree {
  list: Entry[]
  path: (id?: string) => string
  matches: (role: Role, filter: string) => boolean
  reveal: (id?: string) => void
  rows: (roles: RoleSettings[], query: string, describe: (role: RoleSettings) => string | undefined) => Row[]
}

declare global {
  interface Window {
    deskRoleTree: {
      index: (folders?: RoleFolder[]) => Tree
      toggle: (id: string) => void
      edit: (tree: Tree, item?: { folder?: RoleFolder; role?: Role }) => void
      bindDrag: (host: HTMLElement, tree: () => Tree, report: (error: string) => void) => () => void
    }
  }
}

const browser = window.deskRoleTree

export function useRoleFilter(folders?: RoleFolder[]) {
  const [selected, setSelected] = useState('')
  const tree = browser.index(folders)
  const filter = selected === 'root' || tree.path(selected) ? selected : ''
  return {
    control: tree.list.length > 0 && <select className="role-folder-filter" aria-label="按文件夹筛选角色"
      value={filter} onChange={event => setSelected(event.target.value)}>
      <option value="">全部角色文件夹</option><option value="root">仅根目录</option>
      {tree.list.map(item => <option key={item.id} value={item.id}>{item.path}</option>)}
    </select>,
    matches: (role: Role) => tree.matches(role, filter),
    path: tree.path,
  }
}

export function RoleList({ snapshot, selected, choose, describe, children }: {
  snapshot: WorkspaceSnapshot; selected?: string; choose: (id: string) => void
  describe: (item: RoleSettings) => string | undefined; children: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [, refresh] = useReducer(value => value + 1, 0)
  const host = useRef<HTMLUListElement>(null)
  const tree = browser.index(snapshot.roleFolders)
  const current = useRef(tree)
  current.current = tree
  useEffect(() => browser.bindDrag(host.current!, () => current.current, setError), [])
  const rows = tree.rows(snapshot.roles, query, describe)
  return <aside className="management-list role-browser" id="management-sidebar" aria-label="角色" tabIndex={-1}>
    <header><h2>角色</h2>{children}
      <Button className="role-tree-control" variant="ghost" size="icon-sm" title="新建角色文件夹" aria-label="新建角色文件夹"
        onClick={() => { setQuery(''); browser.edit(tree) }}><FolderPlus /></Button>
    </header>
    <div className="management-list-search">
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder="搜索角色或文件夹…" aria-label="搜索角色" />
    </div>
    {error && <button className="management-error role-tree-control" onClick={() => setError('')}>{error} ×</button>}
    <ul ref={host} className="role-tree">
      {!!tree.list.length && <li className="role-tree-root" data-folder-target="">移动到根目录</li>}
      {rows.map(row => {
        const style = { paddingInlineStart: Math.min(row.depth, 5) * 12 }
        if ('folder' in row) {
          const { folder, open } = row
          return <li key={folder.id} className="role-tree-row" style={style} draggable data-role-entry={folder.id} data-folder-target={folder.id}>
            <Button variant="ghost" className="role-tree-control folder-toggle" aria-expanded={open} title={tree.path(folder.id)}
              onClick={() => { browser.toggle(folder.id); setQuery(''); refresh() }}>
              {open ? <ChevronDown /> : <ChevronRight />}{open ? <FolderOpen /> : <Folder />}
              <strong>{folder.name}</strong><small>{row.count}</small>
            </Button>
            <Button size="icon-sm" variant="ghost" className="role-tree-control tree-action" aria-label={'管理文件夹 ' + folder.name}
              title="管理文件夹" onClick={() => browser.edit(tree, { folder })}><Ellipsis /></Button>
          </li>
        }
        const { role } = row
        return <li key={role.id} className="role-tree-row" style={style} draggable={!!tree.list.length} data-role-entry={role.id}>
          <Button variant="ghost" aria-current={role.id === selected ? 'true' : undefined} onClick={() => choose(role.id)}>
            <Avatar role={role} /><span><strong>{role.name}</strong><small>{describe(role)}</small></span>
          </Button>
          {!!tree.list.length && <Button size="icon-sm" variant="ghost" className="role-tree-control tree-action"
            title="移动角色" aria-label={'移动角色 ' + role.name} onClick={() => browser.edit(tree, { role })}><FolderInput /></Button>}
        </li>
      })}
    </ul>
    {!rows.length && <p>{query.trim() ? '没有匹配项' : '暂无角色'}</p>}
  </aside>
}
