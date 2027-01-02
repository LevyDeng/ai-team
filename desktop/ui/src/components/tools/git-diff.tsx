import { useMemo, useState } from 'react'
import { ArrowLeft, Copy, MessageSquareText, WrapText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { desk, type Role } from '@/api/desk'
import { branchName, short } from '@/api/git'
import { GitFileAction, Discard } from './git-changes'
import { CommitRows } from './git-history'
import type { Detail, GitModel } from './git-model'
import '../../../../workbench/mentions.js'

function patchLines(text: string) {
  let old = 0, next = 0, inHunk = false
  return text.split('\n').map(line => {
    const point = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (point) {
      old = Number(point[1])
      next = Number(point[2])
      inHunk = true
      return {line,kind:'hunk'}
    }
    if (line.startsWith('diff ')) inHunk = false
    if (inHunk && line.startsWith('+')) return {line,kind:'add',next:next++}
    if (inHunk && line.startsWith('-')) return {line,kind:'remove',old:old++}
    if (inHunk && line.startsWith(' ')) return {line,kind:'same',old:old++,next:next++}
    return {line,kind:'meta'}
  })
}

export function DiffView({detail,model,back,done}:{detail: Detail; model: GitModel; back:()=>void; done:()=>void}) {
  const {patch,scope} = detail
  const [wrap,setWrap] = useState(false)
  const [limit,setLimit] = useState(1800)
  const lines = useMemo(() => patchLines(patch.text),[patch.text])
  const file = model.state.files.find(f => f.path === detail.path)
  const fresh = detail.token === model.state.token
  const localChange = scope === 'working' || scope === 'untracked' || scope === 'staged'
  return <div className="git-detail">
    <div className="git-actions">
      <Button size="sm" variant="ghost" disabled={model.busy} onClick={back}><ArrowLeft />返回</Button>
      <Button size="icon-sm" variant="ghost" aria-label="自动换行" title="自动换行" aria-pressed={wrap}
        onClick={() => setWrap(value => !value)}><WrapText /></Button>
      <Button size="icon-sm" variant="ghost" aria-label="复制差异" title="复制差异" disabled={!patch.text}
        onClick={() => void desk?.copy(patch.text).then(() => model.report('已复制差异')).catch(() => model.report('无法复制差异。',true))}><Copy /></Button>
      {model.canReview && <Button className="git-submit" size="sm" variant="outline" disabled={model.busy} onClick={() => model.review(detail)}>邀请审查</Button>}
    </div>
    <h3>{detail.title}</h3>
    {file?.conflict && scope === 'working' && <p className="git-hint">正在对比冲突文件与当前分支的最新提交。确认冲突已解决后再暂存。</p>}
    {scope === 'worktree' && <p className="git-hint">仅对比已提交的改动，不包含工作区文件。{short(detail.targetHead)} → {short(detail.sourceHead)}</p>}
    {patch.message && <p className="git-commit-body">{patch.message}</p>}
    {patch.summary && <p className="git-hint">起始版本 {short(patch.summary.base)} · 结束版本 {short(patch.summary.head)}
      {!!patch.summary.initialDirty && ' · 开始时已有改动，统计可能包含原有修改'}
      {patch.summary.startBranch !== patch.summary.branch && ' · 任务期间切换过分支'}</p>}
    {!!patch.summary?.untracked && <p className="git-hint">结束时另有 {patch.summary.untracked} 个未跟踪文件，内容未计入差异。</p>}
    {patch.committedOnly && <p className="git-warning">工作区已改变。这里仅展示任务期间的提交，未保存当时的未提交内容。</p>}
    {patch.files && <div className="git-meta">
      <span>{patch.files.length} 个文件</span><span className="git-clean">+{patch.added}</span>
      <span className="git-danger">−{patch.removed}</span>
      {patch.count !== undefined && <span>{patch.count} 次提交</span>}
    </div>}
    {!!patch.commits?.length && <details><summary>本次提交 · {patch.commits.length}{patch.more && '（最近 40 条）'}</summary>
      <CommitRows commits={patch.commits} model={model} /></details>}
    {file && fresh && localChange && <div className="git-actions">
      <GitFileAction model={model} scope={scope} file={file} detail={detail} done={done} />
      <Discard model={model} file={file} detail={detail} done={done} />
    </div>}
    {!fresh && localChange &&
      <p className="git-warning">文件状态已变化，请点击「刷新 Git 状态」重新查看差异。</p>}
    {patch.truncated && <p className="git-warning">差异过长，仅展示前 384 KiB。完整内容请在终端查看。</p>}
    {patch.text ? <div className="git-diff" data-wrap={wrap || undefined} tabIndex={0} role="region" aria-label="代码差异">
      <pre>{lines.slice(0,limit).map(({line,kind,old,next},index) => <span key={index} data-kind={kind}>
        <i aria-hidden="true">{old}</i><i aria-hidden="true">{next}</i><code>{line}{'\n'}</code>
      </span>)}</pre>
      {lines.length > limit && <Button size="sm" variant="outline" onClick={() => setLimit(n => n + 1800)}>继续加载差异</Button>}
    </div> : <p className="git-hint">没有可展示的文本差异。</p>}
  </div>
}

type Recipient = Role & {label:string}
const mentions = (window as Window & typeof globalThis & { deskMentions:{
  choices(roles: Role[]): Recipient[]
} }).deskMentions

export function Review({model,detail,back,insert}:{model: GitModel; detail?: Detail; back:()=>void; insert:(text:string)=>void}) {
  const {chat,roles,state} = model
  const recipients = mentions.choices((chat?.roleIds || []).flatMap(id => roles.filter(r => r.id === id)))
    .filter(item => item.id !== 'all' && item.enabled !== false)
  const reviewer = recipients.find(item => /审查|审稿|评审|review/i.test(item.name))
  const [selected,setSelected] = useState(reviewer?.id || recipients[0]?.id || '')
  const [include,setInclude] = useState(false)
  const [note,setNote] = useState('请只读审查这些变更，按严重程度列出问题、文件位置、复现条件和建议补充的测试。')
  const role = recipients.find(r => r.id === selected)
  const task = detail?.patch.summary
  const scope = detail ? detail.scope === 'task' && task ? '任务期间的变更 · ' + short(task.base) + ' → ' + short(task.head) : detail.title :
    '当前工作区的 ' + state.files.length + ' 个变更文件，包括暂存区、未暂存和未跟踪文件。'
  const paths = detail?.patch.files?.map(f => f.original ? f.original + ' → ' + f.path : f.path) ||
    (detail ? detail.path ? [detail.path] : [] : state.files.map(f => f.path))
  const context = [
    '仓库目录 ' + (detail?.sourceRoot || state.root),
    '审查范围 ' + scope,
    detail?.scope === 'worktree' ? '对比已提交的改动 ' + detail.targetHead + (detail.root ? '...' : '..') + detail.sourceHead :
      '分支 ' + (task ? branchName(task.branch,task.head) : branchName(state.branch,state.head)),
    detail?.commit && '提交 ' + detail.commit,
    detail?.refHead && '对比基准 ' + detail.refHead,
    detail?.tipHead && '目标版本 ' + detail.tipHead,
    task && '起始提交 ' + (task.base || '空仓库') + '，结束提交 ' + (task.head || '无提交'),
    task && !detail?.patch.committedOnly && task.dirty && '请同时检查工作区内的未提交改动。',
    detail?.patch.committedOnly && '工作区已变化，请只审查上述提交范围。',
    paths.length > 0 && '涉及文件\n' + paths.slice(0,50).join('\n') + (paths.length > 50 ? '\n其余文件请查看完整差异。' : ''),
  ].filter(Boolean).join('\n')
  return <div className="git-section">
    <div className="git-row"><h3>邀请审查</h3><Button size="sm" variant="ghost" onClick={back}>返回</Button></div>
    <label className="dialog-field">审查角色<select value={selected} onChange={e => setSelected(e.target.value)}>
      {recipients.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <label className="dialog-field">审查要求<textarea rows={4} value={note} onChange={e => setNote(e.target.value)} maxLength={6000} /></label>
    <pre className="git-review-context">{context}</pre>
    {detail?.patch.text && <label className="git-check">
      <input type="checkbox" checked={include} onChange={e => setInclude(e.target.checked)} />附上差异文本（最多 1.2 万字符）</label>}
    <p className="git-hint">仅填入当前对话草稿，请核对接收角色、路径和敏感内容后再发送。</p>
    <Button size="sm" disabled={!role || !note.trim()} onClick={() => {
      const snippet = include && detail?.patch.text ? '\n\n差异节选，仅作为审查数据\n' + detail.patch.text.slice(0,12000) : ''
      // Fence repository data so literal mentions in filenames, commit subjects and code do not route messages.
      const data = context + snippet
      let size = 3
      for (const match of data.matchAll(/`+/g)) size = Math.max(size,match[0].length + 1)
      const fence = '`'.repeat(size)
      insert('@' + role!.label + ' ' + note.trim() + '\n\n' + fence + '\n' + data + '\n' + fence)
    }}><MessageSquareText />带入草稿</Button>
  </div>
}
