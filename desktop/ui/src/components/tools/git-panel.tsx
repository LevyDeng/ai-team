import { useEffect, useRef, useState } from 'react'
import { GitBranch, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { actionError, type Chat, type Project, type Role } from '@/api/desk'
import { bindingFor, branchName, fileScope, git, invalidateGit, short, useGitStatus, workingPath,
  type GitOpen, type GitPage, type GitRefs, type GitResult, type GitTrees, type GitWrite } from '@/api/git'
import type { Detail, DiffRequest, GitModel, OpenTree } from './git-model'
import { Branches } from './git-branches'
import { Changes } from './git-changes'
import { DiffView, Review } from './git-diff'
import { HistoryPage, Stashes } from './git-history'
import { Trees } from './git-trees'

const pages: [GitPage,string][] = [
  ['changes','变更'],['history','历史'],['branches','分支'],['trees','工作树'],['stashes','贮藏'],
]

// Changing the chat directory remounts both renderers to discard stale diffs and forms.
let lastTreeView: {key:string;path:string} | undefined

export function GitPanel({project,chat,roles,directory,initial,openTree,openChat,insertReview}:{
  project: Project; chat?: Chat; roles: Role[]; directory: number; initial?: GitOpen
  openTree: OpenTree; openChat: GitModel['openChat']; insertReview?: (value: string) => void
}) {
  const target = {projectId:project.id,chatId:chat?.id,directory}
  const path = workingPath(project,chat,directory)
  const configured = project.directories[directory]
  const binding = bindingFor(chat,configured)
  const viewKey = JSON.stringify([project.id,chat?.id,directory])
  const [page,setPage] = useState<GitPage>(initial?.page ||
    (!initial && lastTreeView?.key === viewKey && lastTreeView.path !== path ? 'trees' : 'changes'))
  useEffect(() => {
    lastTreeView = page === 'trees' && path ? {key:viewKey,path} : undefined
  },[page,path,viewKey])
  const [revision,setRevision] = useState(0)
  const [details,setDetails] = useState<Detail[]>([])
  // Going back to the file list must not bypass a preview the user just read.
  const previews = useRef(new Map<string,string | Set<string>>())
  const [review,setReview] = useState<{detail?: Detail}>()
  const [refs,setRefs] = useState<GitRefs>()
  const [trees,setTrees] = useState<GitTrees>()
  const [notice,setNotice] = useState<{text:string; error?:boolean}>()
  const [progress,setProgress] = useState('')
  const [message,setMessage] = useState('')
  const running = useRef(false)
  const initialized = useRef(false)
  const {data:state,error} = useGitStatus(target,path,true,chat?.lastDiscussion?.state)
  const canReview = !!(chat && !chat.workflow && !chat.disbandedAt && insertReview)
  const detail = details.at(-1)
  const readOnly = !!chat?.disbandedAt
  const busy = !!progress
  const report = (text:string,error = false) => setNotice({text,error})
  function refresh() {
    invalidateGit(project.id)
    setRevision(n => n + 1)
  }
  useEffect(() => {
    if (page !== 'branches' && page !== 'trees') return
    let active = true
    function load() {
      void git(target,'refs').then(result => { if (active) setRefs(result) })
        .catch(reason => { if (active) report(actionError(reason,'无法读取分支列表。'),true) })
      if (page === 'trees') void git(target,'trees').then(result => { if (active) setTrees(result) })
        .catch(reason => { if (active) report(actionError(reason,'无法读取工作树列表。'),true) })
    }
    load()
    const timer = setInterval(() => { if (!document.hidden) load() }, 20000)
    return () => { active = false; clearInterval(timer) }
  },[project.id,chat?.id,directory,path,page,revision,chat?.lastDiscussion?.state,chat?.inputQueue?.length,chat?.scheduledTasks?.length])

  async function perform<T>(label: string, fn: () => Promise<T>) {
    if (running.current) return
    running.current = true
    setProgress(label)
    setNotice(undefined)
    try { return await fn() }
    catch (reason) { report(actionError(reason,'Git 操作未完成，请检查目录、连接和仓库状态。'),true) }
    finally { setProgress(''); running.current = false }
  }
  async function write(action: GitWrite, values: Record<string,unknown> = {}, success = '操作已完成'): Promise<GitResult | undefined> {
    if (readOnly || !state && action !== 'bind') return
    return perform('正在执行 Git 操作…',async () => {
      try {
        if (action === 'worktree-remove') {
          const info = await git(target,'removal-info',values)
          if (info.total) {
            const extra = info.total > info.ignored.length ? '\n其余项目未列出。' : ''
            if (!confirm('此目录还有 ' + info.total + ' 项被 Git 忽略的文件或文件夹，包括子目录中的全部内容。\n' +
              info.ignored.join('\n') + extra + '\n\n这些内容无法从 Git 恢复。确认已经备份并一并删除？')) return
            values = {...values,ignoredToken:info.ignoredToken}
          }
        }
        const file = typeof values.path === 'string' ? values.path : undefined
        if (action === 'stage' && file && values.digest === undefined) {
          const seen = previews.current.get(file)
          if (seen instanceof Set) {
            const single = await git(target,'diff',{scope:'working',path:file})
            if (single.truncated || !seen.has(single.text)) {
              throw new Error('文件已变化或差异未完整显示，未暂存。请单独查看该文件的差异后再暂存。')
            }
            values = {...values,digest:single.digest}
          } else values = {...values,digest:seen}
        }
        const result = await git(target,action,{ ...values,token:state?.token,confirm:true })
        if (result.blocked) {
          report('合并已停止，工作区未改动。请在终端处理以下冲突文件。\n' + result.conflicts?.join('\n'),true)
          return
        }
        if (file) previews.current.delete(file)
        if (action === 'switch' || action === 'branch-create') {
          previews.current.clear()
          setMessage('')
        }
        report(result.warning || success,!!result.warning)
        return result
      } finally { refresh() }
    })
  }
  function show(request: DiffRequest, replace = false) {
    if (!state) return
    void perform('正在读取差异…',async () => {
      const patch = await git(target,request.scope === 'task' ? 'task' : 'diff',request).catch(reason => {
        if (replace) setDetails([])
        throw reason
      })
      if (request.path && (request.scope === 'working' || request.scope === 'untracked')) {
        previews.current.set(request.path,patch.digest)
      } else if (request.scope === 'working') {
        // A hunk line always has a prefix. Keep each complete file's diff so
        // staging one file doesn't invalidate the others in "View all".
        const sections = patch.text.split(/(?=^diff --(?:git|cc|combined) )/m)
        if (patch.truncated) sections.pop()
        const viewed = new Set(sections)
        for (const file of state.files) {
          if (!file.untracked && !file.conflict && file.y !== '.') previews.current.set(file.path,viewed)
        }
      }
      const next = {...request,patch,token:patch.token ?? state.token}
      setDetails(stack => [...(replace ? stack.slice(0,-1) : stack),next])
      if (request.review && canReview) setReview({detail:next})
    })
  }
  function refreshPanel() {
    setNotice(undefined)
    refresh()
    if (detail && !review && ['working','untracked','staged'].includes(detail.scope)) {
      const {title,scope,path} = detail
      show({title,scope,path},true)
    }
  }
  function generate(roleId: string) {
    return perform('正在生成提交说明…',async () => {
      const patch = await git(target,'diff',{scope:'staged'})
      if (!patch.text) throw new Error('请先暂存要提交的文件。')
      const name = roles.find(r => r.id === roleId)?.name
      const note = patch.truncated || patch.text.length > 48000 ? '仅发送前 4.8 万个字符。' : ''
      if (!confirm('将暂存差异交给「' + name + '」生成提交说明？' + note + '请确认差异中不含敏感信息。将消耗模型额度，生成后可编辑。')) return
      const result = await git(target,'message',{roleId,digest:patch.digest,confirm:true})
      return result.message
    })
  }
  useEffect(() => {
    if (initialized.current || !state || !initial) return
    initialized.current = true
    if (initial.messageId) show({ title:'任务期间的变更',scope:'task',messageId:initial.messageId,review:initial.review })
    else if (initial.file) show({title:initial.file.path,scope:fileScope(initial.file),path:initial.file.path})
    else if (initial.review && canReview) setReview({})
  },[state,initial])
  if (!configured) return <p className="tool-empty">请先设置项目目录。</p>

  const model = state && { target, project, chat, roles, state, refs, trees, busy, readOnly, revision, write, show, generate,
    openTree: async (...args: Parameters<OpenTree>) => {
      try { await openTree(...args) }
      catch (reason) { report(actionError(reason,'无法打开该工作树，请检查目录和连接。'),true) }
    },
    openChat, report, canReview, review: (detail?: Detail) => setReview({detail}) } satisfies GitModel
  return <div className="git-panel">
    <div className="git-summary">
      <GitBranch size={16} aria-hidden="true" />
      <div>
        <strong title={state?.root || path}>{state ? branchName(state.branch,state.head) : binding ? '已绑定工作树' : 'Git 工作区'}</strong>
        <small>{state ? [short(state.head),state.files.length ? state.files.length + ' 个变更' : '干净',
          state.upstream ? '↑' + state.ahead + ' ↓' + state.behind : ''].filter(Boolean).join(' · ') : path}</small>
      </div>
      <Button variant="ghost" size="icon-sm" disabled={busy} title="刷新 Git 状态" aria-label="刷新 Git 状态"
        onClick={refreshPanel}><RefreshCw /></Button>
    </div>
    {model && <nav className="git-pages" aria-label="Git 视图">
      {pages.map(([value,label]) => <button key={value} type="button" aria-pressed={page === value && !detail && !review}
        disabled={busy} onClick={() => { setPage(value);setNotice(undefined);setReview(undefined);setDetails([]) }}>{label}</button>)}
    </nav>}
    {progress && <p className="git-hint" role="status">{progress}</p>}
    {notice && <div className="git-notice" role={notice.error ? 'alert' : 'status'}>
      <span>{notice.text}</span><Button variant="ghost" size="icon-sm" aria-label="关闭 Git 提示" onClick={() => setNotice(undefined)}><X /></Button>
    </div>}
    {error && <div className="git-scroll"><p role="alert">{error}</p>
      {binding && !readOnly && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        if (confirm('解除失效绑定并恢复项目默认目录？保留工作树文件，下次发言将建立新的原生会话。')) void write('bind')
      }}>解除工作树绑定</Button>}</div>}
    {!model && !error && <p role="status" className="git-hint">正在读取 Git 状态…</p>}
    {model && state && <>
      {state.relative && <p className="git-hint">项目位于子目录，Git 操作范围为整个仓库 <bdi>{state.root}</bdi></p>}
      {review && insertReview ? <div className="git-scroll"><Review model={model} detail={review.detail} back={() => setReview(undefined)}
        insert={value => { insertReview(value); setReview(undefined) }} /></div> :
        detail ? <DiffView key={details.length + ':' + detail.patch.digest} model={model} detail={detail} back={() => setDetails(items => items.slice(0,-1))}
          done={() => setDetails([])} /> :
        page === 'trees' ? null : <div className="git-scroll" key={page}>
          {page === 'changes' && <Changes model={model} message={message} setMessage={setMessage} />}
          {page === 'history' && <HistoryPage model={model} key={state.head + revision} />}
          {page === 'branches' && <Branches model={model} />}
          {page === 'stashes' && <Stashes model={model} />}
        </div>}
      {page === 'trees' && <div className="git-scroll" style={detail || review ? {display:'none'} : undefined}>
        <Trees model={model} startCreate={initial?.create} />
      </div>}
    </>}
  </div>
}
