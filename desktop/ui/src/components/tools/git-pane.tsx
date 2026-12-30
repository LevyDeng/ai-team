import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, GitBranch, GitCommitHorizontal, RefreshCw } from 'lucide-react'
import { desk, actionError } from '@/api/desk'
import { Button } from '@/components/ui/button'

type Change = { path:string; status:string; conflict:boolean }
type Revision = { id:string; author:string; subject:string }
type Status = { version:string; branch:string; head:string; detached:boolean; upstream?:string; destination:string;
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

export default function GitPane({projectId,directory}:{projectId:string;directory:number}) {
  const [state,setState]=useState<Status>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [selected,setSelected]=useState<string[]>([])
  const [message,setMessage]=useState('')
  const [diff,setDiff]=useState<{title:string;text:string}>()
  const seq=useRef(0)
  const git = (action:string, args:Record<string,unknown>={}) => desk!['project-git'](projectId,directory,{action,version:state?.version,...args})
  async function run(action:()=>Promise<void>) {
    const id=++seq.current
    setBusy(true);setError('');setNotice('')
    try { await action() }
    catch (e) { if (seq.current===id) setError(actionError(e,'操作失败，请刷新后重试。')) }
    finally { if (seq.current===id) setBusy(false) }
  }
  async function refresh() {
    const id=seq.current
    const next=await git('status') as Status
    if (seq.current!==id) return
    setState(next);setSelected([]);setDiff(undefined)
  }
  useEffect(()=>{ void run(refresh); return ()=>{ seq.current++ } },[projectId,directory])
  function inspect(entry:Change|Revision) {
    void run(async()=>{
      const current='path' in entry
      const text=await git(current?'diff':'history',current?{path:entry.path}:{commit:entry.id}) as string
      setDiff({title:current?entry.path:entry.subject,text:text||'没有可显示的文本差异。'})
    })
  }
  function write(push:boolean) {
    if (!state) return
    const prompt=push
      ? '确认推送 '+state.branch+' → '+state.destination+'？\n推送全部 '+state.ahead+' 个领先提交，截止 '+state.head.slice(0,10)+'。不包含未提交文件。'
      : '提交到 '+state.branch+'？将提交以下文件的完整工作区内容（包含未暂存修改）。\n\n'+selected.join('\n')+'\n\n'+message
    if (!window.confirm(prompt)) return
    void run(async()=>{
      await git(push?'push':'commit',push?{head:state.head,destination:state.destination}:{selected,message})
      setNotice(push?'已推送至 '+state.destination:'已提交至 '+state.branch)
      if (!push) setMessage('')
      setState(undefined)
      await refresh()
    })
  }
  const blocked=busy || state?.detached || state?.files.some(f=>f.conflict)
  return <>
    <div className="tool-controls review-actions">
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
        <Button size="sm" variant="outline" disabled={!!blocked || !state.destination || !state.ahead || !!state.behind} onClick={()=>write(true)}><ArrowUp/>推送</Button>
      </div>
      {state.detached && <small>请先在终端切换到本地分支后再提交。</small>}
      {state.files.some(f=>f.conflict) && <small>请先解决合并冲突。</small>}
      {state.behind>0 && <small>请先在终端同步远端变更。</small>}
      <h3>工作区 · {state.files.length}</h3>
      {!state.files.length && <p className="tool-empty">工作区干净</p>}
      {state.files.map(f=><div className="git-row" key={f.path}>
        <label><input type="checkbox" aria-label={'选择 '+f.path} checked={selected.includes(f.path)}
          disabled={!!blocked || f.path.endsWith('/')} onChange={e=>setSelected(e.target.checked?[...selected,f.path]:selected.filter(p=>p!==f.path))}/></label>
        <button disabled={busy} onClick={()=>inspect(f)}><span className="git-code">{f.status}</span><span>{f.path}</span></button>
      </div>)}
      {!!state.files.length && <>
        <small>左列为暂存区，右列为工作区。?? 表示未跟踪。</small>
        <textarea aria-label="提交说明" value={message} disabled={busy} maxLength={2000} placeholder="填写提交说明" onChange={e=>setMessage(e.target.value)}/>
        <Button size="sm" disabled={!!blocked || !selected.length || !message.trim()} onClick={()=>write(false)}><GitCommitHorizontal/>提交至 {state.branch} · {selected.length} 个文件</Button>
      </>}
      <h3>最近提交</h3>
      {!state.history.length && <small>暂无提交</small>}
      {state.history.map(r=><button key={r.id} disabled={busy} className="git-revision" onClick={()=>inspect(r)}>
        {r.subject}<small>{r.id.slice(0,8)} · {r.author}</small>
      </button>)}
    </div>}
  </>
}
