import { useState } from 'react'
import { Folder, GitCompare, GitMerge, Lock, Plus, Terminal, Unlock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bindingFor, branchName, refParams, short, type GitChoice, type GitTree } from '@/api/git'
import type { RoleSettings } from '@/api/management'
import { NewTreeFields } from './git-choice'
import type { GitModel } from './git-model'

function CreateTree({model,close}:{model: GitModel; close: () => void}) {
  const [choice,setChoice] = useState<GitChoice>({directory:model.target.directory,mode:'new'})
  const [bind,setBind] = useState(!!model.chat)
  return <form className="git-section" onSubmit={async event => {
    event.preventDefault()
    const name = choice.existing ? choice.ref?.replace('refs/heads/','') : choice.name
    if (!confirm('创建工作树「' + name + '」' + (bind ? '并绑定当前对话？下次发言将建立新的原生会话。' : '？'))) return
    if (await model.write('worktree-add',{...choice,bind},bind ? '已创建并绑定工作树' : '已创建独立工作树')) close()
  }}>
    <h3>创建工作树</h3>
    <NewTreeFields choice={choice} change={setChoice} refs={model.refs} trees={model.trees} />
    {model.chat && <label className="git-check"><input type="checkbox" checked={bind} onChange={e => setBind(e.target.checked)} />绑定当前对话</label>}
    <div className="git-actions">
      <Button type="submit" size="sm" disabled={model.readOnly || model.busy || !model.trees}>创建工作树</Button>
      <Button type="button" size="sm" variant="ghost" onClick={close}>取消</Button>
    </div>
  </form>
}

function Parallel({model,close}:{model: GitModel; close: () => void}) {
  const {target,project,state} = model
  const roles = (model.roles as RoleSettings[]).filter(role => project.roleIds.includes(role.id) && role.enabled !== false &&
    !['slack-chat','gemini-web'].includes(role.engine || '') && role.locationId === project.directories[target.directory].locationId)
  const [goal,setGoal] = useState('')
  const [start,setStart] = useState(false)
  const [plans,setPlans] = useState(() => ['a','b'].map((letter,i) => ({
    name:'plan/' + letter + '-' + short(state.head),roleId:roles[i]?.id || roles[0]?.id || '',note:'',
  })))
  function edit(index: number, update: Partial<typeof plans[number]>) {
    setPlans(items => items.map((item,i) => i === index ? {...item,...update} : item))
  }
  return <form className="git-section" onSubmit={async event => {
    event.preventDefault()
    const details = plans.map(plan => plan.name + ' · ' + roles.find(role => role.id === plan.roleId)?.name).join('\n')
    if (!confirm('从 ' + short(state.head) + ' 创建两个独立工作树和单聊' + (start ? '并发送任务？将消耗模型额度。' : '并存为草稿？') + '\n' + details)) return
    if (await model.write('parallel',{plans,start,goal}, start ? '两套方案已提交，可在工作树列表跟进' : '已创建两套方案和任务草稿')) close()
  }}>
    <h3>并行方案</h3>
    <p className="git-hint">从同一次提交 {short(state.head)} 分别创建独立工作树和单聊。只隔离所选目录，不复制未提交改动或原对话记录。</p>
    {!roles.length && <p className="git-warning">请先在项目中添加此位置的可用角色。</p>}
    <label className="dialog-field">共同任务<textarea required rows={4} maxLength={80000} value={goal}
      onChange={e => setGoal(e.target.value)} placeholder="说明需求和验收条件" /></label>
    {plans.map((plan,i) => <div className="git-fields" key={i}>
      <strong>方案 {i ? 'B' : 'A'}</strong>
      <select aria-label={'方案 ' + (i + 1) + ' 执行角色'} value={plan.roleId} onChange={e => edit(i,{roleId:e.target.value})}>
        {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
      </select>
      <input aria-label={'方案 ' + (i + 1) + ' 分支名'} required maxLength={100} value={plan.name} autoCapitalize="off" onChange={e => edit(i,{name:e.target.value})} />
      <textarea rows={2} aria-label={'方案 ' + (i + 1) + ' 补充说明'} maxLength={4000} placeholder="补充实现思路（可选）"
        value={plan.note} onChange={e => edit(i,{note:e.target.value})} />
    </div>)}
    <label className="git-check"><input type="checkbox" checked={start} onChange={e => setStart(e.target.checked)} />创建后同时发送任务</label>
    <div className="git-actions">
      <Button type="submit" size="sm" disabled={model.busy || model.readOnly || !roles.length}>{start ? '创建并发送' : '创建并保存草稿'}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={close}>取消</Button>
    </div>
  </form>
}

function TreeRow({tree,model}:{tree: GitTree; model: GitModel}) {
  const {state,chat,project,target,write,openTree,refs} = model
  const config = project.directories[target.directory]
  const binding = bindingFor(chat,config)
  const disabled = model.busy || model.readOnly
  const targetBranch = refs?.branches.find(item => !item.remote && item.name === tree.branch)
  const occupied = !!(tree.chats.length || tree.terminals || tree.projects.length)
  const root = tree.root
  const active = tree.chats.some(item => item.running)
  const name = branchName(tree.branch,tree.head)
  const canMerge = !tree.current && tree.branch && state.branch && tree.head !== state.head
  return <section className="git-section git-tree" data-current={tree.current || undefined}>
    <div className="git-row">
      <h3>{name}</h3>
      {tree.current && <span className="git-tag">当前</span>}
    </div>
    <p className="git-hint"><bdi>{tree.root}</bdi></p>
    <div className="git-meta">
      {tree.main && <span>主工作树</span>}{tree.configured && <span>项目默认</span>}
      {tree.locked && <span title={typeof tree.locked === 'string' ? tree.locked : undefined}>已锁定</span>}
      {tree.prunable ? <span>路径失效</span> : tree.bare ? <span>裸仓库</span> : tree.unavailable ? <span>无法读取</span> :
        <span className={tree.dirty ? 'git-warning' : 'git-clean'}>{tree.dirty ? tree.dirty + ' 个文件修改' : '干净'}</span>}
      {!!tree.terminals && <span>{tree.terminals} 个活动终端</span>}
      {tree.head && <code>{short(tree.head)}</code>}
    </div>
    {!!tree.chats.length && <details open={active || tree.chats.length <= 3}>
      <summary>关联对话 · {tree.chats.length}{active && ' · 正在运行'}</summary>
      {tree.chats.map(item => <button type="button" className="git-chat" key={item.id} disabled={item.id === chat?.id}
        onClick={() => model.openChat(item.id,item.projectId)}>
        <span>{item.name}</span><small className={item.running ? 'git-warning' : ''}>
          {item.running ? (item.role || '') + ' 运行中' : item.id === chat?.id ? '当前对话' : '空闲'}</small>
      </button>)}
    </details>}
    {!tree.prunable && !tree.bare && !tree.unavailable && <>
      <div className="git-actions">
        {!tree.current && chat && <Button size="sm" variant="outline" disabled={disabled} onClick={() => {
          if (confirm('将本对话切换到「' + name + '」？原工作树会保留，下次发言将建立新的原生会话。')) {
            void write('bind',{root},'已切换工作树')
          }
        }}>{tree.configured ? '恢复默认' : '绑定此对话'}</Button>}
        {tree.current && binding && <Button variant="outline" size="sm" disabled={disabled} onClick={() => {
          if (confirm('解除当前绑定，恢复项目默认目录？工作树和分支会保留，下次发言将建立新的原生会话。')) {
            void write('bind',{},'已解除工作树绑定')
          }
        }}>解除绑定</Button>}
        <Button variant="ghost" size="sm" onClick={() => void openTree(tree,'files')}><Folder />文件</Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void openTree(tree,'terminal')}><Terminal />终端</Button>
        {config.worktreeSetup && !tree.main && <Button size="sm" variant="ghost" disabled={disabled || active}
          onClick={() => void openTree(tree,'setup')}>初始化</Button>}
      </div>
      {canMerge && <div className="git-actions">
        {targetBranch && <Button size="sm" variant="ghost" onClick={() =>
          model.show({title:tree.branch + ' → ' + state.branch,scope:'compare',...refParams(targetBranch)})}>
          <GitCompare />对比当前分支</Button>}
        <Button size="sm" variant="outline" disabled={disabled || active} onClick={() => {
          if (confirm('将当前分支「' + state.branch + '」合并到「' + tree.branch + '」？\n目标工作树：' + root + '\n将先检查冲突，保留源工作树。')) {
            void write('integrate',{root,targetToken:tree.token},'已合并到 ' + tree.branch)
          }
        }}><GitMerge />合并到此处</Button>
      </div>}
      {!tree.main && <div className="git-actions">
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => {
          if (confirm((tree.locked ? '解除锁定' : '锁定') + '「' + name + '」？锁定可防止工作树被移除。')) {
            void write(tree.locked ? 'worktree-unlock' : 'worktree-lock',{root},tree.locked ? '已解锁工作树' : '已锁定工作树')
          }
        }}>{tree.locked ? <Unlock /> : <Lock />}{tree.locked ? '解锁' : '锁定'}</Button>
        <Button size="sm" variant="ghost" className="git-danger"
          disabled={disabled || !!tree.locked || occupied || !!tree.dirty || !tree.branch} onClick={() => {
            if (confirm('移除工作树「' + name + '」？目录会被删除，已提交的分支会保留。\n' + root)) {
              void write('worktree-remove',{root,targetToken:tree.token},'工作树已移除，分支已保留')
            }
          }}>移除工作树</Button>
      </div>}
      {!tree.main && (occupied || tree.locked || !!tree.dirty || !tree.branch) &&
        <p className="git-hint">{tree.locked ? '移除前请先解锁。' : tree.projects.length ? '项目工作目录不能移除。' :
          occupied ? '移除前请解除对话绑定并关闭活动终端。' : tree.dirty ? '移除前请先提交或贮藏。' : '移除前请先建分支保存提交。'}</p>}
    </>}
  </section>
}

export function Trees({model,startCreate}:{model: GitModel; startCreate?: boolean}) {
  const [form,setForm] = useState<'create' | 'parallel' | undefined>(startCreate ? 'create' : undefined)
  const items = model.trees?.entries.slice().sort((a,b) => Number(b.current) - Number(a.current))
  const first = model.project.directories.findIndex(dir => dir.locationId === model.project.directories[model.target.directory].locationId)
  return <>
    {form === 'create' ? <CreateTree model={model} close={() => setForm(undefined)} /> :
      form === 'parallel' ? <Parallel model={model} close={() => setForm(undefined)} /> : <div className="git-actions">
        <Button size="sm" disabled={model.busy || model.readOnly} onClick={() => setForm('create')}><Plus />新建工作树</Button>
        {first === model.target.directory && <Button size="sm" variant="outline" disabled={model.busy || model.readOnly || !model.state.head}
          onClick={() => setForm('parallel')}>并行方案</Button>}
      </div>}
    {!items && <p className="git-hint">正在检查工作树和关联对话…</p>}
    {items?.map(tree => <TreeRow key={tree.root} tree={tree} model={model} />)}
  </>
}
