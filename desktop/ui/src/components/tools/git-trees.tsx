import { useEffect, useRef, useState } from 'react'
import { Folder, GitCompare, GitFork, GitMerge, List, ListTree, Lock, Plus, Terminal, Unlock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { bindingFor, branchName, refParams, short, type GitChoice, type GitTree } from '@/api/git'
import type { RoleSettings } from '@/api/management'
import { NewTreeFields } from './git-choice'
import type { GitModel } from './git-model'
import { TreeMap } from './git-tree-map'
import { LastVisit, switchTree, WorktreeVisits } from './git-visits'

function CreateTree({model,source,close}:{model: GitModel; source?: GitTree; close: (root?: string) => void}) {
  const [choice,setChoice] = useState<GitChoice>({directory:model.target.directory,mode:'new'})
  const [bind,setBind] = useState(!!model.chat && !source)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current?.scrollIntoView({block:'nearest'})
    form.current?.querySelector<HTMLInputElement>('input[required]')?.focus({preventScroll:true})
  },[source])
  return <form ref={form} className="git-section" onSubmit={async event => {
    event.preventDefault()
    const name = choice.existing ? choice.ref?.replace('refs/heads/','') : choice.name
    const from = source ? '从「' + (source.branch || '分离头指针') + ' · ' + short(source.head) + '」' : ''
    if (!confirm(from + '创建工作树「' + name + '」' + (bind ? '并绑定当前对话？下次发言将建立新的原生会话。' : '？'))) return
    const base = source ? {sourceRoot:source.root,sourceToken:source.token} : {}
    const result = await model.write('worktree-add',{...choice,bind,...base},bind ? '已创建并绑定工作树' : '已创建独立工作树')
    if (result) close(result.binding?.root)
  }}>
    <h3>{source ? '从此节点创建工作树' : '创建工作树'}</h3>
    <NewTreeFields choice={choice} change={setChoice} refs={model.refs} trees={model.trees} source={source} />
    {model.chat && <label className="git-check"><input type="checkbox" checked={bind} onChange={e => setBind(e.target.checked)} />绑定当前对话</label>}
    {bind && model.trees?.switchBlocked && <p className="git-warning">{model.trees.switchBlocked}取消勾选可单独创建。</p>}
    <div className="git-actions">
      <Button type="submit" size="sm" disabled={model.readOnly || model.busy || !model.trees || bind && !!model.trees.switchBlocked}>创建工作树</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => close()}>取消</Button>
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

function TreeOrigin({tree,model}:{tree: GitTree; model: GitModel}) {
  const origin = tree.origin
  if (tree.main) return null
  if (!origin) return <p className="git-hint">来源未知</p>
  const parent = model.trees?.entries.find(item => item.root === origin.parentRoot)
  const inferred = origin.kind === 'inferred'
  const compareParent = parent && !origin.changed && parent.head ? parent : undefined
  const base = compareParent?.head || origin.baseHead
  const label = origin.kind === 'history' ? '历史来源' : inferred ? '推测来源' : origin.kind === 'unknown' ?
    (origin.existing ? '检出已有分支' : '来源未知') : origin.remote ? '起始远程分支' : '创建自'
  const canMerge = origin.kind === 'recorded' && !origin.changed && parent?.branch && tree.branch &&
    parent.head !== tree.head && tree.head !== origin.baseHead && !origin.merged
  const busy = tree.chats.some(chat => chat.running) || parent?.chats.some(chat => chat.running)
  const dirty = tree.dirty || parent?.dirty
  const canCompare = tree.head && base && (!inferred || compareParent) && !tree.unavailable && !tree.prunable
  const date = origin.createdAt && new Date(origin.createdAt)
  return <div className="git-origin">
    <div className="git-meta">
      <span>{label} <bdi>{origin.baseBranch || (origin.existing ? origin.branch : origin.baseHead && '分离头指针')}</bdi></span>
      {origin.baseHead && <button type="button" className="git-link git-source-commit"
        title={'查看起始提交 ' + origin.baseHead} aria-label={'查看起始提交 ' + short(origin.baseHead)}
        disabled={model.busy} onClick={() => model.show({scope:'commit',commit:origin.baseHead,title:'起始提交 · ' + short(origin.baseHead)})}>
        <code>{short(origin.baseHead)}</code></button>}
      {origin.merged && <span className="git-clean">已合入父分支</span>}
      {origin.pending && <span className="git-warning">有待合并提交</span>}
      {date ? <time dateTime={date.toISOString()}>创建于 {date.toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short',hour12:false})}</time> :
        <span>创建时间未记录</span>}
    </div>
    {origin.kind === 'history' && <p className="git-hint">原父工作树已移除或不可用 <bdi>{origin.sourceRoot}</bdi></p>}
    {origin.changed && <p className="git-hint">创建后已切换分支或起始版本，可对比创建时的提交。</p>}
    {inferred && <p className="git-hint">未找到确切的父工作树记录，请核对分支后手动选择合并目标。</p>}
    {canCompare && <div className="git-actions">
      <Button variant="ghost" size="sm" disabled={model.busy} onClick={() => {
        const source = branchName(tree.branch,tree.head)
        const target = compareParent ? branchName(compareParent.branch,base) : short(base)
        model.show({scope:'worktree',title:target + ' → ' + source,sourceRoot:tree.root,sourceHead:tree.head,
          root:compareParent?.root,targetHead:base})
      }}><GitCompare />{compareParent ? '与父节点对比' : '与起始提交对比'}</Button>
      {compareParent && !inferred && origin.baseHead && origin.baseHead !== compareParent.head && origin.baseHead !== tree.head &&
        <Button variant="ghost" size="sm" disabled={model.busy} onClick={() => model.show({scope:'worktree',
          title:short(origin.baseHead) + ' → ' + branchName(tree.branch,tree.head),sourceRoot:tree.root,
          sourceHead:tree.head,targetHead:origin.baseHead})}><GitCompare />与起始提交对比</Button>}
      {canMerge && parent && <Button variant="outline" size="sm" disabled={!!(model.readOnly || model.busy || dirty || busy)}
        onClick={() => {
          if (confirm('将「' + tree.branch + '」合并到父分支「' + parent.branch + '」？\n源工作树：' + tree.root +
            '\n父工作树：' + parent.root + '\n将先检查冲突，保留两个工作树。')) {
            void model.write('integrate-parent',{root:parent.root,targetToken:parent.token,sourceRoot:tree.root,
              sourceToken:tree.token,baseHead:origin.baseHead},'已合并到父分支 ' + parent.branch)
          }
        }}><GitMerge />合并到父节点</Button>}
    </div>}
    {canMerge && (busy || !!dirty) && <p className="git-hint">{busy ? '请等待两个工作树中的任务结束后再合并。' :
      '请先提交或贮藏两个工作树中的修改。'}</p>}
  </div>
}

function TreeRow({tree,model,create}:{tree: GitTree; model: GitModel; create: (tree: GitTree) => void}) {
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
    <TreeOrigin tree={tree} model={model} />
    {!!tree.chats.length && <details open={active || tree.chats.length <= 3}>
      <summary>当前使用的对话 · {tree.chats.length}{active && ' · 正在运行'}</summary>
      {tree.chats.map(item => <button type="button" className="git-chat" key={item.id} disabled={item.id === chat?.id}
        onClick={() => model.openChat(item.id,item.projectId)}>
        <span>{item.name}</span><small className={item.running ? 'git-warning' : ''}>
          {item.running ? (item.role || '') + ' 运行中' : item.id === chat?.id ? '当前对话' : '空闲'}</small>
      </button>)}
    </details>}
    {!!tree.previousChats?.length && <details className="git-previous-chats">
      <summary>曾经使用的对话 · {tree.previousChats.length}</summary>
      {tree.previousChats.map(item => <button type="button" className="git-chat" key={item.id} disabled={item.id === chat?.id}
        onClick={() => model.openChat(item.id,item.projectId)}>
        <span>{item.name}{item.id === chat?.id && '（本对话）'}</span><small><LastVisit at={item.at} /></small>
      </button>)}
      <p className="git-hint">曾用记录不占用工作树。</p>
    </details>}
    {!tree.prunable && !tree.bare && !tree.unavailable && <>
      <div className="git-actions">
        <Button size="sm" variant="outline" disabled={disabled || !tree.head} onClick={() => create(tree)}>
          <GitFork />从此节点创建工作树</Button>
        {!tree.current && chat && <Button size="sm" variant="outline" disabled={disabled || !!model.trees?.switchBlocked} onClick={() => switchTree(model,tree)}>
          {tree.configured ? '恢复默认' : '绑定此对话'}</Button>}
        {tree.current && binding && <Button variant="outline" size="sm" disabled={disabled || !!model.trees?.switchBlocked} onClick={() => {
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
        }}><GitMerge />将当前分支合并到此处</Button>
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

const modeKey = 'ai-team.git.worktree-view'

export function Trees({model,startCreate}:{model: GitModel; startCreate?: boolean}) {
  const [form,setForm] = useState<'create' | 'parallel' | GitTree | undefined>(startCreate ? 'create' : undefined)
  const [mode,setMode] = useState(() => {
    try { return localStorage.getItem(modeKey) === 'list' ? 'list' : 'tree' }
    catch { return 'tree' }
  })
  const [selection,select] = useState<string>()
  const items = model.trees?.entries
  const selected = items?.find(item => item.root === selection) || items?.find(item => item.current) || items?.[0]
  const first = model.project.directories.findIndex(dir => dir.locationId === model.project.directories[model.target.directory].locationId)
  function changeMode(next: 'list' | 'tree') {
    setMode(next)
    try { localStorage.setItem(modeKey,next) } catch {}
  }
  function close(root?: string) {
    setForm(undefined)
    if (root) select(root)
  }
  return <>
    {form === 'parallel' ? <Parallel model={model} close={close} /> :
      form ? <CreateTree key={typeof form === 'string' ? form : form.root} model={model}
        source={typeof form === 'string' ? undefined : form} close={close} /> :
      <div className="git-tree-controls">
        <div className="git-actions">
          <Button size="sm" disabled={model.busy || model.readOnly} onClick={() => setForm('create')}><Plus />新建工作树</Button>
          {first === model.target.directory && <Button size="sm" variant="outline" disabled={model.busy || model.readOnly || !model.state.head}
            onClick={() => setForm('parallel')}>并行方案</Button>}
        </div>
        <div className="git-view-mode" role="group" aria-label="工作树视图">
          <button type="button" aria-pressed={mode === 'tree'} onClick={() => changeMode('tree')}><ListTree />树状图</button>
          <button type="button" aria-pressed={mode === 'list'} onClick={() => changeMode('list')}><List />列表</button>
        </div>
      </div>}
    {!items && <p className="git-hint">正在检查工作树和关联对话…</p>}
    {!form && <WorktreeVisits model={model} />}
    {items && !items.length && <p className="git-hint">当前仓库没有可用的工作树。</p>}
    {items && selected && (mode === 'list' ?
      items.slice().sort((a,b) => Number(b.current) - Number(a.current)).map(tree =>
        <TreeRow key={tree.root} tree={tree} model={model} create={setForm} />) :
      <div className="git-tree-workspace">
        <TreeMap entries={items} selected={selected} select={select} />
        <TreeRow key={selected.root} tree={selected} model={model} create={setForm} />
      </div>)}
  </>
}
