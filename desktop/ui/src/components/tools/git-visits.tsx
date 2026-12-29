import { useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch, History, RotateCcw } from 'lucide-react'
import { branchName, short, type GitTree, type GitVisit } from '@/api/git'
import { Button } from '@/components/ui/button'
import type { GitModel } from './git-model'

export function LastVisit({at}:{at: number}) {
  const date = new Date(at)
  const minutes = Math.max(0,Math.floor((Date.now()-at)/60000))
  const label = minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟前' :
    minutes < 1440 ? Math.floor(minutes/60) + ' 小时前' : minutes < 10080 ? Math.floor(minutes/1440) + ' 天前' :
      date.toLocaleDateString('zh-CN')
  return <time dateTime={date.toISOString()} title={'上次离开于 ' + date.toLocaleString('zh-CN')}>{label}</time>
}

export function switchTree(model: GitModel, tree: GitTree, visit?: GitVisit) {
  const name = branchName(tree.branch,tree.head)
  const count = model.trees?.groupSize || 1
  const changed = visit && (visit.branch !== tree.branch || visit.head !== tree.head)
  const message = [
    (visit ? '将本对话切回「' : '将本对话切换到「') + name + '」？',
    tree.root,
    changed && '上次离开时为 ' + branchName(visit.branch,visit.head) + '（' + short(visit.head) + '），将使用现在检出的版本。',
    count > 1 && '此位置同一仓库的 ' + count + ' 个项目目录将同步切换。',
    '未提交的修改会留在原工作树。下次发言将建立新的原生会话。',
  ].filter(Boolean).join('\n')
  if (confirm(message)) void model.write('bind',{root:tree.root,historyId:visit?.id,targetToken:tree.token},'已切换到 ' + name)
}

function VisitRow({model,visit}:{model: GitModel; visit: GitVisit}) {
  const target = model.trees?.entries.find(tree => tree.root === visit.currentRoot)
  const changed = target && (target.branch !== visit.branch || target.head !== visit.head)
  const moved = target && target.root !== visit.root
  const name = branchName(visit.branch,visit.head)
  const status = visit.status === 'removed' ? '已移除' : visit.status === 'replaced' ? '目录已复用' : '无法核实'
  return <li className="git-visit-row">
    <div>
      <strong title={name}><bdi>{name}</bdi></strong>
      <small><LastVisit at={visit.at} /> · {short(visit.head)}
        {changed && ' · 现为 ' + branchName(target.branch,target.head) + '（' + short(target.head) + '）'}</small>
      <bdi className="git-visit-path" title={visit.root}>{moved ? '已移至 ' + target.root : visit.root}</bdi>
    </div>
    {target && visit.status === 'available' ?
      <Button size="sm" variant="outline" disabled={model.readOnly || model.busy || !!model.trees?.switchBlocked}
        aria-label={'切回「' + name + '」'} title={'切回 ' + target.root}
        onClick={() => switchTree(model,target,visit)}><RotateCcw />切回</Button> :
      <small>{status}</small>}
  </li>
}

export function WorktreeVisits({model}:{model: GitModel}) {
  const [open,setOpen] = useState(true)
  const {trees,chat} = model
  if (!chat || !trees) return null
  const current = trees.entries.find(tree=>tree.current)
  const history = trees.history || []
  const currentName = current && branchName(current.branch,current.head)
  return <section className="git-visits" aria-label="本对话的工作树">
    {trees.switchBlocked && !model.readOnly && <p className="git-warning">{trees.switchBlocked}</p>}
    {trees.mixed && current && <div className="git-actions">
      <p className="git-warning">同一仓库的目录指向不同工作树。请选定一个工作树后再运行任务。</p>
      <Button size="sm" variant="outline" disabled={model.readOnly || model.busy || !!trees.switchBlocked}
        onClick={() => switchTree(model,current)}>统一使用此工作树</Button>
    </div>}
    <div className="git-visit-heading">
      <GitBranch aria-hidden="true" /><span>{trees.mixed ? '所选目录' : '当前工作树'}</span>
      <strong title={current?.root}><bdi>{currentName}</bdi></strong>
      <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open && !!history.length}
        disabled={!history.length} title={history.length ? '展开或收起本对话的历史工作树' : '本对话还没有切换过工作树'}>
        <History aria-hidden="true" />历史工作树 · {history.length}
        {!!history.length && (open ? <ChevronDown /> : <ChevronRight />)}
      </button>
    </div>
    {open && !!history.length && <ul className="git-visit-list">
      {history.map(visit => <VisitRow key={visit.id} model={model} visit={visit} />)}
    </ul>}
  </section>
}
