import { useState } from 'react'
import { GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bindingFor, branchName, type GitChange, type GitOpen, type GitStatus } from '@/api/git'
import type { Chat, Message, Project, WorkspaceSnapshot } from '@/api/desk'

export function GitBadge({status,project,chat,directory,open}:{ status?: GitStatus; project: Project; chat?: Chat; directory:number; open:(request:GitOpen)=>void }) {
  const binding = bindingFor(chat,project.directories[directory])
  if (!status && !binding) return null
  const label = status ? branchName(status.branch,status.head) : '已绑定工作树'
  return <button type="button" className="git-badge" title={(binding ? '独立工作树 · ' : '') + (status?.root || binding?.root) +
    (status ? '\n' + label + ' · ' + status.files.length + ' 个变更' : '')} onClick={() => open({directory})}>
    <GitBranch size={14} aria-hidden="true" /><span>{label}</span>
    {!!status?.files.length && <small aria-label={status.files.length + ' 个变更'}>{status.files.length}</small>}
  </button>
}

export function BusyWorkspace({project,chat,snapshot,open}:{project:Project;chat:Chat;snapshot:WorkspaceSnapshot;open:(request:GitOpen)=>void}) {
  const [dismissed,setDismissed] = useState('')
  if (chat.disbandedAt || chat.workflow) return null
  const matches = project.directories.flatMap((config,directory) => {
    const current = bindingFor(chat,config)?.path || config.path
    return snapshot.chats.filter(other => other.id !== chat.id && other.projectId === project.id && !other.disbandedAt &&
      (snapshot.running[other.id] || snapshot.inputBusy[other.id]) && (bindingFor(other,config)?.path || config.path) === current)
      .map(other => ({other,directory}))
  })
  const key = matches.map(({other,directory}) => [other.id,directory,other.updatedAt].join(':')).join(',')
  if (!matches.length || key === dismissed) return null
  const {other,directory} = matches[0]
  return <div className="git-busy" role="status">
    <span>「{other.name}」正在共用此工作目录。</span>
    <Button size="sm" variant="ghost" onClick={() => setDismissed(key)}>继续共用</Button>
    <Button size="sm" variant="ghost" onClick={() => open({directory,page:'trees'})}>切换工作树</Button>
    <Button size="sm" variant="outline" onClick={() => open({directory,page:'trees',create:true})}>新建工作树</Button>
  </div>
}

export type OpenChange = (change:GitChange,messageId:string,action:'view' | 'review' | 'merge')=>void
export function GitCards({message,open,canReview}:{message:Message;open:OpenChange;canReview:boolean}) {
  return <>{message.gitChanges?.map(change => <div key={change.locationId + change.projectPath} className="git-card">
    <div className="git-row">
      <strong>任务期间的变更</strong>
      <span title={change.root}><GitBranch size={13} />{branchName(change.branch,change.head)}</span>
    </div>
    <div className="git-meta">
      <span>{change.files} 个已跟踪文件</span>
      <span className="git-clean">+{change.added}</span><span className="git-danger">−{change.removed}</span>
      {!!change.untracked && <span>另有 {change.untracked} 个未跟踪</span>}
      <span>{change.count} 次提交</span><span>{change.dirty ? '有未提交修改' : '工作区干净'}</span>
    </div>
    {!!change.initialDirty && <small>统计包含相对起始提交的全部修改，开始时已有 {change.initialDirty} 个文件变更。</small>}
    <div className="git-actions">
      <Button size="sm" variant="outline" onClick={() => open(change,message.id,'view')}>查看变更</Button>
      {canReview && <Button size="sm" variant="ghost" onClick={() => open(change,message.id,'review')}>邀请审查</Button>}
      {canReview && !!change.count && <Button size="sm" variant="ghost" onClick={() => open(change,message.id,'merge')}>合并与管理</Button>}
    </div>
  </div>)}</>
}
