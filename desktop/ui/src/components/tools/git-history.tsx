import { useEffect, useState } from 'react'
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { actionError } from '@/api/desk'
import { git, short, type GitCommit, type GitStash } from '@/api/git'
import type { GitModel } from './git-model'

const time = (at: number) => new Date(at).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})

// Follow parent IDs across topological log rows. Each lane ends at its next unvisited ancestor.
function graph(commits: GitCommit[]) {
  let lanes: string[] = []
  return commits.map(commit => {
    const before = lanes.slice()
    if (!lanes.includes(commit.id)) lanes.push(commit.id)
    const here = lanes.indexOf(commit.id)
    const after = lanes.filter(id => id !== commit.id)
    const fresh = commit.parents.filter(id => !after.includes(id))
    after.splice(here,0,...fresh)
    const edges = before.flatMap((id,i) => id === commit.id ? [[i,here,0]] : [[i,after.indexOf(id),1]])
    for (const id of commit.parents) edges.push([here,after.indexOf(id),2])
    lanes = after
    return {here, edges}
  })
}

export function CommitRows({commits,model}:{commits: GitCommit[]; model: GitModel}) {
  const rows = graph(commits)
  const column = (i: number) => 7 + Math.min(i,5) * 9
  const width = column(Math.max(0,...rows.map(row => row.here))) + 8
  return <ol className="git-log">{commits.map((commit,i) =>
    <li key={commit.id}>
      <svg width={width} aria-hidden="true" viewBox={'0 0 ' + width + ' 60'} preserveAspectRatio="none">
        {rows[i].edges.map(([start,end,segment],k) =>
          <path key={k} d={'M' + column(start) + ' ' + (segment === 2 ? 30 : 0) + ' L' + column(end) + ' ' + (segment === 0 ? 30 : 60)} />)}
        <circle cx={column(rows[i].here)} cy={30} r={3.5} />
      </svg>
      <button type="button" title={commit.subject + '\n' + commit.id + '\n' + commit.labels} onClick={() =>
        model.show({title:short(commit.id) + ' · ' + commit.subject,scope:'commit',commit:commit.id})}>
        <strong>{commit.subject || '无提交说明'}</strong>
        <small><code>{short(commit.id)}</code> {commit.author} · {time(commit.at)}</small>
        {commit.labels && <small className="git-refs">{commit.labels}</small>}
      </button>
    </li>)}</ol>
}

export function HistoryPage({model}:{model: GitModel}) {
  const [skip,setSkip] = useState(0)
  const [commits,setCommits] = useState<GitCommit[]>([])
  const [more,setMore] = useState(false)
  const [loading,setLoading] = useState(true)
  const [error,setError] = useState('')
  const { target } = model
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void git(target,'log',{skip}).then(result => {
      if (!active) return
      setCommits(previous => skip ? [...previous,...result.commits] : result.commits)
      setMore(result.more)
    }).catch(reason => { if (active) setError(actionError(reason,'无法读取提交历史。')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  },[target.projectId,target.chatId,target.directory,skip])
  return <section className="git-section">
    <h3>提交历史 <small>{commits.length}</small></h3>
    <CommitRows commits={commits} model={model} />
    {loading ? <p className="git-hint" role="status">正在读取提交…</p> : error ? <p role="alert">{error}</p> :
      more ? <Button size="sm" variant="outline" onClick={() => setSkip(commits.length)}>加载更早提交</Button> :
      <p className="git-hint">{commits.length ? '已显示全部提交。' : '此分支还没有提交。'}</p>}
  </section>
}

export function Stashes({model}:{model: GitModel}) {
  const [items,setItems] = useState<GitStash[]>()
  const [message,setMessage] = useState('')
  const [error,setError] = useState('')
  const {target,state,write,revision} = model
  useEffect(() => {
    let active = true
    setError('')
    void git(target,'stashes').then(rows => { if (active) setItems(rows) })
      .catch(reason => { if (active) setError(actionError(reason,'无法读取贮藏记录。')) })
    return () => { active = false }
  }, [target.projectId,target.directory,target.chatId,revision])
  return <>
    <section className="git-section"><h3>保存当前修改</h3>
      <input aria-label="贮藏说明" placeholder="贮藏说明（可选）" maxLength={500} value={message} onChange={e => setMessage(e.target.value)} />
      <Button size="sm" disabled={model.busy || model.readOnly || !state.files.length} onClick={async () => {
        if (confirm('将已暂存、未暂存和未跟踪文件保存到贮藏，并从当前工作区移除这些修改？') &&
            await write('stash-save',{message},'已贮藏工作区修改')) setMessage('')
      }}><Archive />贮藏全部修改</Button>
    </section>
    <section className="git-section"><h3>贮藏记录 <small>{items?.length}</small></h3>
      <p className="git-hint">同一仓库的所有工作树共用贮藏。恢复后会保留原记录。</p>
      {error ? <p role="alert">{error}</p> : !items ? <p role="status">正在读取…</p> :
        !items.length && <p className="git-hint">暂无贮藏记录。</p>}
      {items?.map(item => <div key={item.id} className="git-entry">
        <button className="git-link" type="button" onClick={() => model.show({scope:'stash',title:item.subject,stash:item.id})}>{item.subject}</button>
        <small>{item.name} · {time(item.at)}</small>
        <div className="git-actions">
          <Button size="sm" variant="outline" disabled={model.busy || model.readOnly} onClick={() => {
            if (confirm('将「' + item.subject + '」恢复到当前工作区和暂存区？')) void write('stash-apply',{stash:item.id},'已恢复修改，贮藏记录仍保留')
          }}><ArchiveRestore />恢复</Button>
          <Button size="sm" variant="ghost" className="git-danger" disabled={model.busy || model.readOnly} onClick={() => {
            if (confirm('永久删除「' + item.subject + '」？请先确认这些修改已妥善保存。')) void write('stash-drop',{stash:item.id},'已删除贮藏记录')
          }}><Trash2 />删除</Button>
        </div>
      </div>)}
    </section>
  </>
}
