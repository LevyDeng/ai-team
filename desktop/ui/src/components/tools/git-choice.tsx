import { useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { actionError, desk, type Chat, type Project } from '@/api/desk'
import { bindingFor, branchName, git, short, type GitChoice, type GitRefs, type GitTree, type GitTrees } from '@/api/git'

export function NewTreeFields({ choice, change, refs, trees, source }: {
  choice: GitChoice; change: (value: GitChoice) => void; refs?: GitRefs; trees?: GitTrees; source?: GitTree
}) {
  const available = refs?.branches.filter(branch => !choice.existing ||
    !branch.remote && !trees?.entries.some(item => item.branch === branch.name)) || []
  return <div className="git-fields">
    {source ? <p className="git-hint">来源工作树 <bdi>{source.branch || '分离头指针'} · {short(source.head)}</bdi><br />{source.root}</p> : <>
      <label className="dialog-field">分支方式
        <select value={choice.existing ? 'existing' : 'new'} onChange={event =>
          change({ ...choice, existing:event.target.value === 'existing', ref:undefined, refHead:undefined })}>
          <option value="new">创建新分支</option><option value="existing">检出空闲的本地分支</option>
        </select>
      </label>
      <label className="dialog-field">{choice.existing ? '检出分支' : '起始版本'}
        <select value={choice.ref || ''} required={choice.existing} onChange={event => {
          const branch = available.find(item => item.ref === event.target.value)
          change({ ...choice, ref:branch?.ref, refHead:branch?.head })
        }}>
          <option value="">{choice.existing ? (available.length ? '请选择分支' : '暂无空闲分支') : '当前提交（HEAD）'}</option>
          {available.map(branch => <option key={branch.ref} value={branch.ref}>{branch.name}{branch.remote ? ' · 远程' : ''}</option>)}
        </select>
      </label>
    </>}
    {!choice.existing && <label className="dialog-field">新分支名
      <input value={choice.name || ''} required maxLength={220} placeholder="例如 feat/chat-search" autoCapitalize="off"
        spellCheck={false} onChange={event => change({...choice,name:event.target.value})} />
    </label>}
    <label className="dialog-field">目录名（可选）
      <input value={choice.folder || ''} maxLength={150} autoCapitalize="off" placeholder="默认使用分支名，斜杠换为短横线"
        onChange={event => change({...choice,folder:event.target.value})} />
    </label>
    {trees && <p className="git-hint">根目录 <bdi>{trees.parent}</bdi></p>}
    {trees && trees.groupSize > 1 && <p className="git-hint">此位置有 {trees.groupSize} 个目录属于同一仓库。绑定工作树后，这些目录将一起切换。</p>}
    <p className="git-hint">新工作树从提交创建，不带入未提交的改动，也不会复制本地配置。</p>
  </div>
}

function Choice({ project, source, directory, choice, change }: {
  project: Project; source?: Chat; directory: number; choice?: GitChoice; change: (value?: GitChoice) => void
}) {
  const config = project.directories[directory]
  const [refs,setRefs] = useState<GitRefs>()
  const [trees,setTrees] = useState<GitTrees>()
  const [error,setError] = useState('')
  const mode = choice?.mode || (source ? 'inherit' : 'default')
  const bound = bindingFor(source,config)
  useEffect(() => {
    if (mode !== 'bind' && mode !== 'new') return
    let active = true
    const target = {projectId:project.id, chatId:source?.id, directory}
    setError('')
    void Promise.all([git(target,'refs'),git(target,'trees',{configured:mode === 'bind'})])
      .then(([refs,trees]) => { if (active) { setRefs(refs); setTrees(trees) } })
      .catch(reason => { if (active) setError(actionError(reason,'无法读取工作树，请检查项目目录。')) })
    return () => { active = false }
  }, [directory,project.id,source?.id,mode])
  return <div className="git-fields">
    <label className="dialog-field">工作树 · <bdi>{config.path}</bdi>
      <select aria-label={'工作树方式 · ' + config.path} value={mode} onChange={event => {
        const mode = event.target.value
        setError('')
        if (mode === 'inherit' || !source && mode === 'default') change()
        else change({directory,mode:mode as GitChoice['mode']})
      }}>
        {source && <option value="inherit">继承原对话工作目录</option>}
        <option value="default">使用项目默认目录</option>
        <option value="new">创建独立工作树</option>
        <option value="bind">绑定已有工作树</option>
      </select>
    </label>
    {mode === 'inherit' && bound && <p className="git-hint">{bound.path}</p>}
    {mode === 'bind' && <label className="dialog-field">已有工作树
      <select required value={choice?.root || ''} onChange={event => change({directory,mode:'bind',root:event.target.value})}>
        <option value="">请选择工作树</option>
        {trees?.entries.filter(tree => !tree.bare && !tree.prunable && !tree.unavailable).map(tree =>
          <option value={tree.root} key={tree.root}>{branchName(tree.branch,tree.head)} · {tree.root}</option>)}
      </select>
    </label>}
    {mode === 'bind' && trees && trees.groupSize > 1 && <p className="git-hint">同一仓库的 {trees.groupSize} 个目录将同步切换，只需设置一次。</p>}
    {choice?.mode === 'new' && <NewTreeFields choice={choice} change={change} refs={refs} trees={trees} />}
    {error && <p role="alert">{error}</p>}
  </div>
}

export function WorktreeChooser({project,source,choices,onChange}:{
  project?: Project; source?: Chat; choices: GitChoice[]; onChange: (values: GitChoice[]) => void
}) {
  if (!desk?.git || !project?.directories.length) return null
  return <details className="git-chooser">
    <summary><GitBranch size={15} aria-hidden="true" />工作树
      <small>{choices.length ? '已设置 ' + choices.length + ' 个目录' : source ? '继承原对话' : '共用项目目录'}</small>
    </summary>
    {project.directories.map((config,directory) => <Choice key={directory + config.path} project={project} directory={directory}
      source={source} choice={choices.find(item => item.directory === directory)} change={choice => {
        const rest = choices.filter(item => item.directory !== directory)
        onChange(choice ? [...rest,choice] : rest)
      }} />)}
  </details>
}
