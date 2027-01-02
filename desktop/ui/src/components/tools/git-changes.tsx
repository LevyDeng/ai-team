import { useState } from 'react'
import { Check, CircleCheck, Minus, Plus, RotateCcw, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { DiffScope, GitFile } from '@/api/git'
import type { RoleSettings } from '@/api/management'
import { changeCode, changeFiles, changeText, type Detail, type GitModel } from './git-model'

export function GitFileAction({model,file,scope,detail,done}:{
  model: GitModel; file: GitFile; scope: DiffScope; detail?: Detail; done?: () => void
}) {
  const staged = scope === 'staged'
  const verb = file.conflict ? '标记为已解决' : staged ? '取消暂存' : '暂存'
  const action = staged ? 'unstage' : 'stage'
  return <Button type="button" size={detail ? 'sm' : 'icon-sm'} variant={detail ? 'secondary' : 'ghost'}
    disabled={model.busy || model.readOnly} title={verb} aria-label={verb + ' ' + file.path} onClick={async () => {
      if (file.conflict && !confirm('请确认「' + file.path + '」中的冲突已处理完毕。将暂存文件并标记为已解决。')) return
      const digest = !staged && detail ? detail.patch.digest : undefined
      if (await model.write(action,{path:file.path,digest},file.path + ' 已' + verb)) done?.()
    }}>{file.conflict ? <Check /> : staged ? <Minus /> : <Plus />}{detail && verb}</Button>
}

function FileGroup({ model, title, items, scope }: {model: GitModel; title: string; items: GitFile[]; scope: DiffScope}) {
  const [limit,setLimit] = useState(100)
  if (!items.length) return null
  const staged = scope === 'staged'
  return <section className="git-section">
    <div className="git-row"><h3>{title} <small>{items.length}</small></h3>
      {(staged || scope === 'working' && !items[0].conflict) &&
        <Button type="button" size="sm" variant="ghost" onClick={() => model.show({ title:title + '的差异',scope })}>查看全部差异</Button>}
    </div>
    <ul className="git-files">{items.slice(0,limit).map(file =>
      <li key={file.path}><button className="git-file" type="button" title={(file.original ? file.original + ' → ' : '') + file.path}
        aria-label={'查看' + title + '差异 ' + file.path}
        onClick={() => model.show({ title:title + ' · ' + file.path,scope,path:file.path })}>
        <span className="git-code" data-code={changeCode(file,staged)} title={changeText(file,staged)}>{changeCode(file,staged)}</span>
        <span className="git-file-name" dir="auto">{file.original && <del>{file.original} → </del>}{file.path}</span>
      </button>
      <GitFileAction model={model} file={file} scope={scope} />
    </li>)}</ul>
    {items.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(n => n + 200)}>显示更多文件</Button>}
  </section>
}

export function Changes({model,message,setMessage}: {model: GitModel; message: string; setMessage: (value:string) => void}) {
  const {state,chat,project,target} = model
  const [query,setQuery] = useState('')
  const [roleId,setRoleId] = useState('')
  const members = (model.roles as RoleSettings[]).filter(role => project.roleIds.includes(role.id) && role.enabled !== false &&
    role.locationId === project.directories[target.directory].locationId && !['gemini-web','slack-chat'].includes(role.engine || ''))
  const chosen = members.find(r => r.id === roleId) || members.find(r => chat?.roleIds.includes(r.id)) || members[0]
  const groups = changeFiles(state)
  const hasStaged = groups[1].items.length > 0
  const valid = hasStaged && !groups[0].items.length && !!message.trim()
  const matches = groups.map(group => ({ ...group,items:group.items.filter(file => file.path.toLowerCase().includes(query.trim().toLowerCase())) }))
  return <>
    <section className="git-section git-commit">
      <div className="git-row"><h3>提交更改</h3>
        {model.canReview && <Button type="button" size="sm" variant="ghost" disabled={model.busy || !state.files.length}
          onClick={() => model.review()}>邀请审查</Button>}
      </div>
      <textarea aria-label="提交说明" value={message} maxLength={8000} rows={3} disabled={model.busy || model.readOnly}
        onChange={event => setMessage(event.target.value)} placeholder={hasStaged ? '描述本次提交的改动' : '在下方暂存文件，然后填写提交说明'} />
      <div className="git-actions">
        {!!members.length && <>
          <select className="git-role" aria-label="生成提交说明的角色" disabled={model.busy || model.readOnly}
            value={chosen.id} onChange={event => setRoleId(event.target.value)}>
            {members.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
          <Button size="sm" variant="outline" type="button" disabled={!hasStaged || model.busy || model.readOnly}
            title="使用选中角色生成提交说明" onClick={async () => {
              if (message.trim() && !confirm('生成后将替换当前提交说明，是否继续？')) return
              const suggestion = await model.generate(chosen.id)
              if (suggestion) setMessage(suggestion)
            }}><Sparkles />生成</Button>
        </>}
        <Button type="button" className="git-submit" size="sm" disabled={!valid || model.busy || model.readOnly} onClick={async () => {
          if (await model.write('commit',{message},'已提交到 ' + (state.branch || '当前版本'))) setMessage('')
        }}><Check />提交{hasStaged && ' (' + groups[1].items.length + ')'}</Button>
      </div>
      {!!groups[0].items.length && <p className="git-warning">请先处理全部冲突，再暂存并提交。</p>}
    </section>
    {!state.files.length ? <div className="git-empty"><CircleCheck size={22} /><strong>工作区干净</strong><span>没有待提交的更改</span></div> : <>
      <input type="search" placeholder="筛选变更文件" aria-label="筛选变更文件" value={query} onChange={e => setQuery(e.target.value)} />
      {!matches.some(group => group.items.length) && <p className="git-hint">没有匹配的文件。</p>}
      {matches.map(group => <FileGroup key={group.title} {...group} model={model} />)}
    </>}
  </>
}

export function Discard({model,detail,file,done}:{model: GitModel; detail: Detail; file: GitFile; done: () => void}) {
  if (detail.scope !== 'working' || file.conflict || file.submodule || detail.patch.truncated || !detail.patch.text) return null
  return <Button size="sm" variant="ghost" type="button" className="git-danger" disabled={model.busy || model.readOnly} onClick={async () => {
    if (!confirm('丢弃「' + file.path + '」的未暂存修改？将还原到暂存区版本，无法撤销。')) return
    if (await model.write('discard',{path:file.path,digest:detail.patch.digest},'已还原未暂存修改')) done()
  }}><RotateCcw />丢弃未暂存修改</Button>
}
