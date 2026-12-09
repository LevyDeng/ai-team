import { useEffect, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { desk, type WorkspaceSnapshot } from '@/api/desk'
import type { Skill, SkillSource } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'

const newSkill = { id: '', name: '', command: '', kind: 'prompt', enabled: true }

export function SkillsPage({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const [selected, setSelected] = useState<string>()
  const skill = selected === '' || selected === 'sources' ? undefined : snapshot.skills.find((item) => item.id === selected) || snapshot.skills[0]
  return <>
    <ManagementList title="技能" selected={selected === 'sources' ? selected : skill?.id} choose={setSelected}
      items={[{ id: 'sources', label: '技能来源' }, ...snapshot.skills.map((item) => ({
        id: item.id, label: item.name, detail: '/' + item.command + (item.enabled === false ? ' · 已禁用' : ''),
      }))]}><Button variant="ghost" size="icon-sm" aria-label="新建技能" title="新建技能" onClick={() => setSelected('')}><Plus /></Button></ManagementList>
    <main className="management-main">
      {selected === 'sources' ? <SkillSources sources={snapshot.skillSources || []} locations={snapshot.locations} />
        : <SkillEditor key={skill?.id || 'new'} skill={skill} choose={setSelected} />}
    </main>
  </>
}

function SkillEditor({ skill, choose }: { skill?: Skill; choose: (id?: string) => void }) {
  const [draft, setDraft] = useState<Skill | undefined>(skill ? undefined : newSkill)
  const [kind, setKind] = useState(skill?.kind || 'prompt')
  const [provider, setProvider] = useState('openai')
  const [loadFailed, setLoadFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const action = useManagementAction()
  const id = skill?.id
  useEffect(() => {
    if (!id) return
    let active = true
    void desk!['skill-get'](id).then((result) => {
      if (active) { setDraft(result); setKind(result.kind || 'prompt'); setProvider(result.provider || 'openai') }
    }).catch(() => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [id, retry])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '')
    await action.run(async () => {
      const result = await desk!['skill-save']({
        id, name: field('name'), command: field('command'), description: field('description'), instructions: field('instructions'),
        kind, enabled: skill?.enabled !== false, provider: kind === 'image' ? provider : draft?.provider,
        baseUrl: kind === 'image' ? field('baseUrl') : draft?.baseUrl,
        model: kind === 'image' ? field('model') : draft?.model,
        proxyMode: kind === 'image' ? field('proxyMode') : draft?.proxyMode,
        apiKey: field('apiKey'), clearKey: data.has('clearKey'),
      })
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
      const clear = form.querySelector<HTMLInputElement>('[name=clearKey]')
      if (clear) clear.checked = false
      setDraft(result)
      choose(result.id)
      action.setNotice('技能已保存。')
    }, '无法保存技能，请检查名称、唯一命令和指令内容。')
  }

  const enabled = skill && <label className="management-check"><Switch checked={skill.enabled !== false} disabled={action.busy}
    aria-label="启用技能" onCheckedChange={(checked) => void action.run(async () => {
      await desk!['skill-enabled'](skill.id, checked)
      action.setNotice(checked ? '技能已启用。' : '技能已禁用。')
    }, '无法更改技能状态。')} />启用技能</label>

  if (!draft) return <div className="management-editor">
    <h2>{skill?.name}</h2>{loadFailed ? <><p role="alert">无法读取技能，请检查技能来源。</p>
      <Button variant="outline" onClick={() => { setLoadFailed(false); setRetry((value) => value + 1) }}>重试</Button></>
      : <p role="status">正在读取技能…</p>}
    {enabled}<Feedback {...action} />
  </div>

  if (draft.source) return <div className="management-editor"><header><h2>{draft.name}</h2>{enabled}</header>
    <Feedback {...action} />
    <Section title="来源"><p>{draft.sourceLabel} · /{draft.command}</p><p>{draft.folder}</p></Section>
    <Section title="技能指令"><pre className="management-output">{draft.instructions}</pre></Section>
  </div>

  return <form className="management-editor" onSubmit={save}>
    <header><h2>{id ? '编辑技能' : '新建技能'}</h2><Button type="submit" disabled={action.busy}>保存技能</Button></header>
    <Feedback {...action} />
    <fieldset disabled={action.busy}>
      <Section title="技能内容">
        <div className="management-fields">
          <label>名称<input name="name" required maxLength={60} pattern="[^\s/@]+" defaultValue={draft.name} /></label>
          <label>斜杠命令<input name="command" required defaultValue={draft.command} placeholder="例如 summarize" /></label>
          <label>类型<select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="prompt">指令技能</option><option value="image">图像生成</option>
          </select></label>
          <label>简介<input name="description" maxLength={300} defaultValue={draft.description} /></label>
        </div>
        <label>指令<textarea name="instructions" rows={10} required maxLength={30000} defaultValue={draft.instructions} /></label>
        {enabled}
      </Section>
      {kind === 'image' && <Section title="图像服务">
        <div className="management-fields">
          <label>服务来源<select value={provider} onChange={(event) => setProvider(event.target.value)}>
            <option value="openai">OpenAI API</option><option value="gemini">Gemini API</option>
          </select></label>
          <label>代理<select name="proxyMode" defaultValue={draft.proxyMode || 'inherit'}>
            <option value="inherit">跟随本机</option><option value="direct">直连</option><option value="proxy">使用位置代理</option>
          </select></label>
        </div>
        <div className="management-fields" key={provider}>
          <label>API 地址<input name="baseUrl" defaultValue={draft.provider === provider ? draft.baseUrl : ''} placeholder="留空使用官方地址" /></label>
          <label>模型<input name="model" defaultValue={draft.provider === provider ? draft.model : ''} /></label>
          <label>API 密钥<input name="apiKey" type="password" autoComplete="new-password" placeholder="留空保留已保存值" /></label>
          {draft.hasKey && <label className="management-check"><input name="clearKey" type="checkbox" />清除已保存的密钥</label>}
        </div>
      </Section>}
      {id && <Button type="button" variant="destructive" onClick={() => {
        if (confirm('删除这个技能？')) void action.run(async () => { await desk!['skill-delete'](id); choose(undefined) }, '无法删除技能，请先结束正在运行的任务。')
      }}>删除技能</Button>}
    </fieldset>
  </form>
}

function SkillSources({ sources, locations }: { sources: SkillSource[]; locations: WorkspaceSnapshot['locations'] }) {
  const action = useManagementAction()
  const available = locations.filter((location) => location.type === 'local' || location.os === 'linux')
  return <form className="management-editor" onSubmit={(event) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void action.run(async () => {
      if (sources.some(({ id }) => !data.get(id + '-location'))) throw new Error('请为每个技能来源选择有效位置。')
      const results = await desk!['skill-sources-save'](Object.fromEntries(sources.map(({ id }) => [id, {
        enabled: data.has(id + '-enabled'), locationId: String(data.get(id + '-location') || ''),
        prefix: String(data.get(id + '-prefix') || ''), directory: String(data.get(id + '-directory') || ''),
      }])))
      const errors = results.filter((result) => result.error)
      if (errors.length) throw new Error('部分来源读取失败，请检查连接和目录：' + errors.map((result) => result.label).join('、'))
      action.setNotice('技能来源已刷新。')
    }, '无法保存技能来源。')
  }}>
    <header><h2>技能来源</h2><Button type="submit" disabled={action.busy || !sources.length}>应用并刷新</Button></header>
    <Feedback {...action} />
    <fieldset disabled={action.busy}>
      {sources.map((source) => <Section key={source.id} title={source.label}>
        <label className="management-check"><input name={source.id + '-enabled'} type="checkbox" defaultChecked={source.enabled} />启用来源</label>
        <div className="management-fields">
          <label>技能所在位置<select name={source.id + '-location'} defaultValue={source.locationId}>
            {!available.some((location) => location.id === source.locationId) && <option value="">请选择位置</option>}
            {available.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
          </select></label>
          <label>命令前缀<input name={source.id + '-prefix'} defaultValue={source.prefix} placeholder={source.defaultPrefix} maxLength={16} /></label>
        </div>
        <label>技能目录<input name={source.id + '-directory'} defaultValue={source.directory} placeholder="留空使用默认目录" maxLength={2048} /></label>
        {source.enabled && <p>已发现 {source.count} 个技能</p>}
        {source.error && <p role="alert">读取失败，请检查连接和目录。</p>}
      </Section>)}
    </fieldset>
  </form>
}
