import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, GitBranch, GitCommitHorizontal, Lock, LocateFixed } from 'lucide-react'
import { branchName, short, type GitTree } from '@/api/git'

function forest(entries: GitTree[]) {
  const children = new Map<string,GitTree[]>()
  const groups = new Map<string,GitTree[]>()
  const roots = new Map(entries.map(tree => [tree.root,tree]))
  const main: GitTree[] = []
  for (const tree of entries) {
    if (tree.main) { main.push(tree); continue }
    const origin = tree.origin
    const parent = origin?.parentRoot
    if (parent && roots.has(parent)) {
      if (!children.has(parent)) children.set(parent,[])
      children.get(parent)!.push(tree)
    } else {
      const base = origin?.baseBranch || short(origin?.baseHead)
      const label = origin?.kind === 'history' ? '历史来源 · ' + base :
        origin?.kind === 'branch' ? (origin.remote ? '远程分支 · ' : '起始分支 · ') + base : '来源未知'
      if (!groups.has(label)) groups.set(label,[])
      groups.get(label)!.push(tree)
    }
  }
  return {main,children,roots,groups}
}

function NodeSummary({tree}:{tree: GitTree}) {
  const running = tree.chats.find(chat => chat.running)
  const name = tree.branch || (tree.head ? (tree.root.split(/[\\/]/).pop() + ' · ' + short(tree.head)) : '尚无提交')
  const info = tree.prunable ? '路径失效' : tree.unavailable ? '无法读取' : tree.bare ? '裸仓库' : tree.dirty ?
    tree.dirty + ' 个文件修改' : tree.origin?.merged ? '已合入父分支' : tree.origin?.pending ? '有待合并提交' : '干净'
  const role = running && (running.role ? running.role + ' 运行中' : '对话运行中')
  return <>
    <span className="git-node-title">
      <strong><bdi>{name}</bdi></strong>
      {tree.locked && <Lock size={12} aria-label="已锁定" />}
      {tree.origin?.kind === 'inferred' && <small className="git-estimate">推测</small>}
      {tree.main && <small>主工作树</small>}
      {tree.current && <span className="git-tag">当前</span>}
    </span>
    <span className="git-node-meta">
      <span className={tree.dirty || tree.unavailable || tree.prunable || tree.origin?.pending ? 'git-warning' : tree.origin?.merged ? 'git-clean' : ''}>{info}</span>
      {role ? <span className="git-warning"> · {role}</span> : !!tree.chats.length && ' · ' + tree.chats.length + ' 个对话在用'}
      {!!tree.previousChats?.length && ' · ' + tree.previousChats.length + ' 个曾用'}
      {!tree.branch && tree.head && ' · 分离头指针'}
      {tree.origin?.changed && ' · 已切换版本'}
    </span>
  </>
}

export function TreeMap({entries,selected,select}:{
  entries: GitTree[]; selected: GitTree; select: (root: string) => void
}) {
  const {main,children,roots,groups} = useMemo(() => forest(entries),[entries])
  const [collapsed,setCollapsed] = useState(() => new Set<string>())
  const viewport = useRef<HTMLElement>(null)
  const current = entries.find(tree => tree.current)
  const selectedRoot = selected.root

  function toggle(tree: GitTree) {
    const next = new Set(collapsed)
    if (!next.delete(tree.root)) {
      next.add(tree.root)
      let parent = selected.origin?.parentRoot
      while (parent && parent !== tree.root) parent = roots.get(parent)?.origin?.parentRoot
      if (parent) select(tree.root)
    }
    setCollapsed(next)
  }

  function reveal(tree: GitTree) {
    const next = new Set(collapsed)
    let parent = tree.origin?.parentRoot
    while (parent) {
      next.delete(parent)
      parent = roots.get(parent)?.origin?.parentRoot
    }
    setCollapsed(next)
    select(tree.root)
  }

  useEffect(() => {
    const box = viewport.current
    if (!box) return
    const active = box.querySelector<HTMLElement>('.git-node-select[aria-pressed=true]')
    if (!active) {
      // A newly created child may be inside a subtree that was collapsed before creation.
      if (collapsed.size) reveal(selected)
      return
    }
    const rect = active.getBoundingClientRect(), area = box.getBoundingClientRect()
    if (rect.top < area.top) box.scrollTop += rect.top - area.top - 4
    else if (rect.bottom > area.bottom) box.scrollTop += rect.bottom - area.bottom + 4
  },[selectedRoot,selected.origin?.parentRoot,collapsed])

  function navigate(event: KeyboardEvent<HTMLButtonElement>,tree: GitTree) {
    const choices = [...(viewport.current?.querySelectorAll<HTMLButtonElement>('.git-node-select') || [])]
    const index = choices.indexOf(event.currentTarget)
    let next: HTMLButtonElement | undefined
    if (event.key === 'ArrowUp') next = choices[index-1]
    else if (event.key === 'ArrowDown') next = choices[index+1]
    else if (event.key === 'Home') next = choices[0]
    else if (event.key === 'End') next = choices.at(-1)
    else if (event.key === 'ArrowRight' && children.has(tree.root)) {
      if (collapsed.has(tree.root)) toggle(tree)
      else next = choices[index+1]
    } else if (event.key === 'ArrowLeft') {
      if (children.has(tree.root) && !collapsed.has(tree.root)) toggle(tree)
      else next = choices.find(button => button.dataset.root === tree.origin?.parentRoot)
    } else return
    event.preventDefault()
    next?.focus()
  }

  function nodes(trees: GitTree[],depth = 0): React.ReactNode {
    return <ul className={depth ? 'git-children' : 'git-roots'}>
      {trees.map(tree => {
        const name = branchName(tree.branch,tree.head)
        const items = children.get(tree.root)
        const open = !collapsed.has(tree.root)
        const label = (open ? '折叠' : '展开') + '「' + name + '」的子工作树'
        const inferred = tree.origin?.kind === 'inferred'
        return <li key={tree.root} data-edge={tree.origin?.kind} data-depth={depth}>
          <div className="git-tree-node" data-selected={tree.root === selectedRoot || undefined}>
            {items ? <button type="button" className="git-node-toggle" aria-expanded={open} title={label}
              aria-label={label} onClick={() => toggle(tree)}>{open ? <ChevronDown /> : <ChevronRight />}</button> :
              <span className="git-node-leaf" aria-hidden="true">{tree.branch ? <GitBranch /> : <GitCommitHorizontal />}</span>}
            <button type="button" className="git-node-select" data-root={tree.root} aria-current={tree.current || undefined}
              aria-pressed={tree.root === selectedRoot} onClick={() => select(tree.root)} onKeyDown={event => navigate(event,tree)}
              title={name + '\n' + tree.root + (inferred ? '\n根据分支和提交历史推测来源' : '')}>
              <NodeSummary tree={tree} />
            </button>
          </div>
          {items && open && nodes(items,depth+1)}
        </li>
      })}
    </ul>
  }

  return <div className="git-tree-map">
    <div className="git-row git-map-heading">
      <strong>工作树 · {entries.length}</strong>
      {current && <button type="button" className="git-locate" onClick={() => reveal(current)}>
        <LocateFixed aria-hidden="true" />定位当前</button>}
    </div>
    <nav ref={viewport} aria-label="工作树来源" className="git-forest">
      {nodes(main)}
      {[...groups].map(([label,items]) => <div key={label} className="git-tree-group">
        <h3>{label}</h3>{nodes(items)}
      </div>)}
    </nav>
    {entries.some(tree => tree.origin?.kind === 'inferred') &&
      <p className="git-hint">虚线表示按提交历史推测的来源，仅供对比。</p>}
  </div>
}
