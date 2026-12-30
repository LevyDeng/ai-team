import { Counts } from './task-review'
import { openReview, type ReviewTarget } from './file-target'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, GitBranch, GitCommitHorizontal, RefreshCw } from 'lucide-react'
import { desk, actionError } from '@/api/desk'
import { Button } from '@/components/ui/button'

type Change = { path:string; status:string; conflict:boolean;added?:number;deleted?:number;binary?:boolean }
type Revision = { id:string; author:string; subject:string }
type Status = { version:string;commitVersion:string; branch:string; head:string; detached:boolean; upstream?:string; destination:string;
  ahead:number; behind:number; files:Change[]; history:Revision[] }

function Diff({ text }: { text:string }) {
  let before=0, after=0, inHunk=false
  return <div className="review-scroll source-view patch" data-wrap="true">
    {text.split('\n').map((row,i) => {
      const hunk = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/)
      if (row.startsWith('diff --git')) inHunk=false
      if (hunk) { before=+hunk[1]; after=+hunk[2]; inHunk=true }
      const kind = inHunk && /^[+ -]/.test(row) ? row[0] : ''
      return <div key={i} data-kind={kind}>
        <span>{kind && kind!=='+' ? before++ : ''}</span><span>{kind && kind!=='-' ? after++ : ''}</span>
        <code>{row}</code>
      </div>
    })}
  </div>
}

export default function GitPane({projectId,directory,target,root}:{target?:ReviewTarget;root:{path:string;locationId:string};projectId:string;directory:number}) {
  const [state,setState]=useState<Status>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [selected,setSelected]=useState<string[]>([])
  const [message,setMessage]=useState('')
  const [diff,setDiff]=useState<{title:string;text:string;path?:string}>()
  const dialog=useRef<HTMLDialogElement>(null)
  const [pushMode,setPushMode]=useState(false)
  function confirmWrite(push:boolean) {
    setPushMode(push)
    dialog.current?.showModal()
  }
  const seq=useRef(0)
  const git = (action:string, args:Record<string,unknown>={}) => desk!['project-git'](projectId,directory,{action,version:state?.version,...args})
  async function run(action:()=>Promise<void>) {
    const id=++seq.current
    setBusy(true);setError('');setNotice('')
    try { await action() }
    catch (e) { if (seq.current===id) setError(actionError(e,'操作失败，请刷新后重试。')) }
    finally { if (seq.current===id) setBusy(false) }
  }
  async function refresh(initial=false) {
    const id=seq.current
    const next=await git('status') as Status
    if (seq.current!==id) return
    setState(next);setSelected([]);setDiff(undefined)
    if (initial && target?.path) {
      const {path,head,base}=target
      if (!head && !next.files.some(f=>f.path===path)) { setNotice('该文件当前没有工作区变更。'); return }
      const text=await git(head?'range':'diff',{version:next.version,path,commit:head,base}) as string
      if (seq.current===id) setDiff({title:(head?head.slice(0,8):'当前工作区')+' · '+path,path:head?undefined:path,text:text||'没有可显示的文本差异。'})
    }
  }
  useEffect(()=>{ void run(()=>refresh(true)); return ()=>{ seq.current++ } },[projectId,directory])
  function inspect(entry:Change|Revision) {
    void run(async()=>{
      const current='path' in entry
      const text=await git(current?'diff':'history',current?{path:entry.path}:{commit:entry.id}) as string
      setDiff({path:current && !entry.status.includes('D') ? entry.path : undefined,title:current?entry.path:entry.subject,text:text||'没有可显示的文本差异。'})
    })
  }
  function write(push:boolean) {
    if (!state) return
    dialog.current?.close()
    void run(async()=>{
      await git(push?'push':'commit',push?{head:state.head,destination:state.destination}:{selected,message,commitVersion:state.commitVersion})
      setNotice(push?'已推送至 '+state.destination:'已提交至 '+state.branch)
      if (!push) setMessage('')
      setState(undefined)
      await refresh()
    })
  }
  const paths=state?.files.filter(f=>!f.path.endsWith('/')).map(f=>f.path)||[]
  const blocked=busy || state?.detached || state?.files.some(f=>f.conflict)
  return <>
    {state && <dialog ref={dialog} className="git-confirm" aria-label={pushMode?'确认推送':'确认提交'}>
      <h3>{pushMode?'确认推送':'确认提交'} · {state.branch}</h3>
      {pushMode ? <><strong>目标分支 · {state.destination}</strong>
        <p>推送全部 {state.ahead} 个领先提交，截止 {state.head.slice(0,10)}。不包含未提交文件。</p></> :
        <><p>提交说明</p><strong>{message}</strong><p>将提交以下 {selected.length} 个文件的完整内容，包含未暂存修改。</p>
          <ul>{selected.map(path=><li key={path}>{path}</li>)}</ul></>}
      <footer><Button variant="ghost" onClick={()=>dialog.current?.close()}>取消</Button>
        <Button disabled={busy} onClick={()=>write(pushMode)}>{pushMode?'确认推送':'确认提交'}</Button></footer>
    </dialog>}
    <div className="tool-controls review-actions">
      {diff?.path && <Button size="sm" variant="ghost" onClick={()=>openReview({projectId,root:root.path,locationId:root.locationId,path:diff.path,preview:true})}>查看原文件</Button>}
      {diff && <Button size="sm" variant="ghost" onClick={()=>setDiff(undefined)}><ArrowLeft/>返回</Button>}
      <strong><GitBranch size={14}/> {state?.branch || 'Git 变更'}</strong>
      <Button size="icon-sm" variant="ghost" aria-label="刷新仓库" disabled={busy} onClick={()=>void run(refresh)}><RefreshCw/></Button>
    </div>
    {busy && <small role="status">正在处理…</small>}
    {notice && <small role="status">{notice}</small>}
    {error && <p className="review-error" role="alert">{error}</p>}
    {diff ? <><strong className="tool-path">{diff.title}</strong><Diff text={diff.text}/></> : state && <div className="review-scroll git-pane">
      <div className="git-target">
        <span>{state.destination || state.upstream || '未设置跟踪分支'}<small>领先 {state.ahead} · 落后 {state.behind}</small></span>
        <Button size="sm" variant="outline" disabled={!!blocked || !state.destination || !state.ahead || !!state.behind} onClick={()=>confirmWrite(true)}><ArrowUp/>推送</Button>
      </div>
      {state.detached && <small>请先在终端切换到本地分支后再提交。</small>}
      {state.files.some(f=>f.conflict) && <small>请先解决合并冲突。</small>}
      {state.behind>0 && <small>请先在终端同步远端变更。</small>}
      <div className="git-select"><h3>工作区 · {state.files.length}</h3>
        {!!paths.length && <><Button size="sm" variant="ghost" disabled={!!blocked} onClick={()=>setSelected(selected.length===paths.length?[]:paths)}>{selected.length===paths.length?'取消全选':'全选'}</Button>
        <Button size="sm" variant="ghost" disabled={!!blocked} onClick={()=>setSelected(paths.filter(p=>!selected.includes(p)))}>反选</Button></>}
      </div>
      {selected.length>200 && <small>一次最多提交 200 个文件，请分批选择。</small>}
      {!state.files.length && <p className="tool-empty">工作区干净</p>}
      {state.files.map(f=><div className="git-row" key={f.path}>
        <label><input type="checkbox" aria-label={'选择 '+f.path} checked={selected.includes(f.path)}
          disabled={!!blocked || f.path.endsWith('/')} onChange={e=>setSelected(e.target.checked?[...selected,f.path]:selected.filter(p=>p!==f.path))}/></label>
        <button disabled={busy} onClick={()=>inspect(f)}><span className="git-code">{f.status}</span><span>{f.path}</span><Counts file={f}/></button>
      </div>)}
      {!!state.files.length && <>
        <small>状态两列分别为暂存区和工作区。?? 表示未跟踪，增删行数按文件净变化统计，— 表示未统计。</small>
        <textarea aria-label="提交说明" value={message} disabled={busy} maxLength={2000} placeholder="填写提交说明" onChange={e=>setMessage(e.target.value)}/>
        <Button size="sm" disabled={!!blocked || !selected.length || selected.length>200 || !message.trim()} onClick={()=>confirmWrite(false)}><GitCommitHorizontal/>提交至 {state.branch} · {selected.length} 个文件</Button>
      </>}
      <h3>最近提交</h3>
      {!state.history.length && <small>暂无提交</small>}
      {state.history.map(r=><button key={r.id} disabled={busy} className="git-revision" onClick={()=>inspect(r)}>
        {r.subject}<small>{r.id.slice(0,8)} · {r.author}</small>
      </button>)}
    </div>}
  </>
}
