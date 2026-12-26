import { useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, GitCompare, GitMerge, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bindingFor, refParams, short, type GitBranch, type GitWrite } from '@/api/git'
import type { GitModel } from './git-model'

function BranchOptions({branches}:{branches: GitBranch[]}) {
  return branches.map(branch => <option key={branch.ref} value={branch.ref}>{branch.name}{branch.remote ? ' · 远程' : ''}</option>)
}

export function Branches({model}:{model: GitModel}) {
  const {state,refs,project,chat,target,write,show} = model
  const [selected,setSelected] = useState('')
  const [tip,setTip] = useState('')
  const [name,setName] = useState('')
  const [base,setBase] = useState('')
  const [remote,setRemote] = useState('')
  if (!refs) return <p className="git-hint">正在读取分支…</p>
  const {branches,remotes} = refs
  const current = branches.find(b => !b.remote && b.name === state.branch)
  const original = bindingFor(chat,project.directories[target.directory])?.baseBranch
  const selectedBranch = branches.find(b => b.ref === selected) || branches.find(b => b.name === original && b !== current) ||
    branches.find(b => b.name === 'main' && b !== current) || branches.find(b => b !== current) || current
  const tipBranch = branches.find(b => b.ref === tip)
  const remoteName = remotes.includes(remote) ? remote : remotes.find(item => current?.remoteName === item) || remotes[0]
  const disabled = model.busy || model.readOnly
  function network(action: GitWrite) {
    const verb = action === 'fetch' ? '获取 ' + remoteName + ' 的分支更新' :
      action === 'pull' ? '仅以快进方式从 ' + state.upstream + ' 拉取到 ' + state.branch :
        '将本地 ' + state.branch + ' 推送到 ' + remoteName + '/' + state.branch + (state.upstream ? '' : ' 并设置为上游')
    if (confirm(verb + '？')) void write(action,{remote:remoteName},action === 'fetch' ? '已获取远程更新' : action === 'pull' ? '已完成拉取' : '已完成推送')
  }
  return <>
    <section className="git-section">
      <h3>远程同步</h3>
      {remotes.length ? <>
        <select aria-label="远程仓库" value={remoteName} onChange={e => setRemote(e.target.value)}>
          {remotes.map(value => <option key={value}>{value}</option>)}
        </select>
        <p className="git-hint">{state.upstream ? '上游 ' + state.upstream + ' · 领先 ' + state.ahead + ' · 落后 ' + state.behind :
          '尚未关联上游。首次推送将设置同名上游分支。'}</p>
        <div className="git-actions">
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => network('fetch')}><RefreshCw />获取</Button>
          <Button variant="outline" size="sm" disabled={disabled || !state.upstream || remoteName !== current?.remoteName}
            onClick={() => network('pull')}><ArrowDownToLine />拉取</Button>
          <Button variant="outline" size="sm" disabled={disabled || !current || !!current.remoteName && current.remoteName !== remoteName}
            onClick={() => network('push')}><ArrowUpFromLine />推送</Button>
        </div>
      </> : <p className="git-hint">没有配置远程仓库。</p>}
    </section>
    <section className="git-section">
      <h3>分支与对比 <small>{branches.length}</small></h3>
      {selectedBranch ? <>
        <label className="dialog-field">选择分支（对比基准）
          <select value={selectedBranch.ref} onChange={e => setSelected(e.target.value)}><BranchOptions branches={branches} /></select>
        </label>
        <p className="git-hint">{short(selectedBranch.head)}{selectedBranch === current ? ' · 当前分支' : ''}
          {selectedBranch.upstream && ' · 跟踪 ' + selectedBranch.upstream}</p>
        <div className="git-actions">
          {!selectedBranch.remote && <Button size="sm" variant="outline" disabled={disabled || current === selectedBranch} onClick={() => {
            if (confirm('将当前工作树切换到「' + selectedBranch.name + '」？所有共用此目录的对话都会切换。')) {
              void write('switch',refParams(selectedBranch),'已切换分支')
            }
          }}>切换</Button>}
          <Button size="sm" variant="outline" disabled={disabled || !current || current === selectedBranch} onClick={() => {
            if (confirm('先检查冲突，再将「' + selectedBranch.name + '」合并到当前分支「' + state.branch + '」？如有冲突将停止合并。')) {
              void write('merge',refParams(selectedBranch),'已合并到 ' + state.branch)
            }
          }}><GitMerge />合并到当前分支</Button>
          {!selectedBranch.remote && <Button variant="ghost" size="sm" className="git-danger"
            disabled={disabled || current === selectedBranch} onClick={() => {
              if (confirm('删除已合并的本地分支「' + selectedBranch.name + '」？远程分支将保留。')) {
                void write('branch-delete',refParams(selectedBranch),'已删除本地分支')
              }
            }}>删除</Button>}
        </div>
        <label className="dialog-field">查看此版本的改动
          <select value={tipBranch?.ref || ''} onChange={e => setTip(e.target.value)}>
            <option value="">当前提交（HEAD）</option><BranchOptions branches={branches} />
          </select>
        </label>
        <Button size="sm" variant="outline" disabled={model.busy || !state.head || selectedBranch.head === (tipBranch?.head || state.head)}
          onClick={() => show({ scope:'compare', title:selectedBranch.name + ' → ' + (tipBranch?.name || state.branch || short(state.head)),
            ...refParams(selectedBranch),tipRef:tipBranch?.ref,tipHead:tipBranch?.head })}><GitCompare />查看从共同祖先起的差异</Button>
      </> : <p className="git-hint">完成首次提交后可管理分支。</p>}
    </section>
    <form className="git-section" onSubmit={async event => {
      event.preventDefault()
      if (confirm('创建并切换到本地分支「' + name.trim() + '」？不会关联上游。') &&
        await write('branch-create',{name:name.trim(),...refParams(branches.find(b => b.ref === base))},'已创建并切换分支')) setName('')
    }}>
      <h3>新建本地分支</h3>
      <input required maxLength={220} aria-label="新建本地分支名" placeholder="新分支名" value={name} onChange={e => setName(e.target.value)}
        spellCheck={false} autoCapitalize="off" />
      <select aria-label="起始分支" value={base} onChange={e => setBase(e.target.value)}>
        <option value="">当前提交（HEAD）</option><BranchOptions branches={branches} />
      </select>
      <Button type="submit" size="sm" disabled={disabled || !name.trim() || !state.head}><Plus />创建并切换</Button>
    </form>
  </>
}
