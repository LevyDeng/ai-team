import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { actionError, desk, type WorkspaceSnapshot } from '@/api/desk'
import type { Skill, SkillSource } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'

const newSkill: Skill = { id: '', name: '', command: '', kind: 'prompt', enabled: true }
const defaultBaseUrls: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

export function SkillsPage({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const [selected, setSelected] = useState<string>()
  const skill = selected === '' || selected === 'sources' ? undefined : snapshot.skills.find((item) => item.id === selected) || snapshot.skills[0]
  return <>
    <ManagementList title="技能" searchable selected={selected === 'sources' ? selected : skill?.id} choose={setSelected}
      items={[{ id: 'sources', label: '技能来源', detail: '管理外部技能目录' }, ...snapshot.skills.map((item) => {
        const status = item.enabled === false ? '已禁用' : item.ready === false ? '待配置' : ''
        const origin = item.source ? [item.sourceLabel, item.locationName].filter(Boolean).join(' · ') : ''
        return {
          id: item.id,
          label: item.name,
          detail: ['/' + item.command, status, origin].filter(Boolean).join(' · '),
          searchText: [item.description, item.sourceLabel, item.locationName].filter(Boolean).join(' '),
        }
      })]}><Button variant="ghost" size="icon-sm" aria-label="新建技能" title="新建技能" onClick={() => setSelected('')}><Plus /></Button></ManagementList>
    <main className="management-main">
      {selected === 'sources' ? <SkillSources sources={snapshot.skillSources || []} skills={snapshot.skills} locations={snapshot.locations} />
        : <SkillEditor key={skill?.id || 'new'} skill={skill} choose={setSelected} />}
    </main>
  </>
}

function SkillEditor({ skill, choose }: { skill?: Skill; choose: (id?: string) => void }) {
  const [draft, setDraft] = useState<Skill | undefined>(skill ? undefined : newSkill)
  const [kind, setKind] = useState(skill?.kind || 'prompt')
  const [provider, setProvider] = useState(skill?.provider || 'openai')
  const [proxyMode, setProxyMode] = useState(skill?.proxyMode || 'inherit')
  const [baseUrl, setBaseUrl] = useState(skill?.baseUrl || '')
  const [model, setModel] = useState(skill?.model || '')
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [newEnabled, setNewEnabled] = useState(true)
  const [modelOptions, setModelOptions] = useState<{ id: string; label?: string }[]>([])
  const [modelStatus, setModelStatus] = useState('可手动刷新模型列表')
  const [modelStatusTitle, setModelStatusTitle] = useState('')
  const [modelBusy, setModelBusy] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const modelVersion = useRef(0)
  const action = useManagementAction()
  const id = skill?.id

  useEffect(() => {
    if (!id) return
    let active = true
    void desk!['skill-get'](id).then((result) => {
      if (!active) return
      setDraft(result)
      setKind(result.kind || 'prompt')
      setProvider(result.provider || 'openai')
      setProxyMode(result.proxyMode || 'inherit')
      setBaseUrl(result.baseUrl || '')
      setModel(result.model || '')
      setApiKey('')
      setClearKey(false)
    }).catch(() => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [id, retry])

  const fetchModels = useCallback(async (force = false, overrides?: {
    provider?: string; baseUrl?: string; proxyMode?: string; apiKey?: string; clearKey?: boolean
  }) => {
    if (!desk || kind !== 'image') return
    const version = ++modelVersion.current
    setModelBusy(true)
    setModelStatus('正在读取模型列表…')
    setModelStatusTitle('')
    try {
      const result = await desk['skill-models']({
        id,
        provider: overrides?.provider ?? provider,
        baseUrl: overrides?.baseUrl ?? baseUrl,
        proxyMode: overrides?.proxyMode ?? proxyMode,
        apiKey: overrides?.apiKey ?? apiKey,
        clearKey: overrides?.clearKey ?? clearKey,
      }, { force })
      if (version !== modelVersion.current) return
      const extra = result as typeof result & { model?: string; updatedAt?: number }
      const autoModel = result.autoModel || extra.model || ''
      setModelOptions(result.models || [])
      const prefix = result.warning ? '刷新失败，保留缓存' : result.cached ? '本地缓存' : '已更新'
      setModelStatus(`${prefix} · ${(result.models || []).length} 个模型${autoModel ? ' · 自动选择：' + autoModel : ''}`)
      setModelStatusTitle(result.warning || (extra.updatedAt ? new Date(extra.updatedAt).toLocaleString('zh-CN') : ''))
    } catch (reason) {
      if (version !== modelVersion.current) return
      setModelStatus('列表暂不可用，请检查连接和 API 密钥后手动刷新')
      setModelStatusTitle(actionError(reason, '无法获取模型列表。'))
    } finally {
      if (version === modelVersion.current) setModelBusy(false)
    }
  }, [id, kind, provider, baseUrl, proxyMode, apiKey, clearKey])

  const isEnabled = id ? skill?.enabled !== false : newEnabled
  useEffect(() => {
    if (!draft || kind !== 'image') {
      modelVersion.current++
      setModelOptions([])
      setModelBusy(false)
      setModelStatus('可手动刷新模型列表')
      setModelStatusTitle('')
      return
    }
    if (isEnabled && ((draft.hasKey && !clearKey) || apiKey.trim())) {
      void fetchModels(false)
    }
  }, [draft?.id, draft?.hasKey, kind, provider, proxyMode, isEnabled])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '')
    await action.run(async () => {
      const result = await desk!['skill-save']({
        id, name: field('name'), command: field('command'), description: field('description'), instructions: field('instructions'),
        kind, enabled: isEnabled, provider: kind === 'image' ? provider : draft?.provider,
        baseUrl: kind === 'image' ? baseUrl : draft?.baseUrl,
        model: kind === 'image' ? model : draft?.model,
        proxyMode: kind === 'image' ? proxyMode : draft?.proxyMode,
        apiKey, clearKey,
      })
      setApiKey('')
      setClearKey(false)
      setDraft(result)
      choose(result.id)
      action.setNotice('技能已保存。')
    }, '无法保存技能，请检查名称、唯一命令和指令内容。')
  }

  const enabledSwitch = <label className="management-check"><Switch checked={isEnabled} disabled={action.busy}
    aria-label="启用技能" onCheckedChange={(checked) => {
      if (!skill) { setNewEnabled(checked); return }
      void action.run(async () => {
        await desk!['skill-enabled'](skill.id, checked)
        action.setNotice(checked ? '技能已启用。' : '技能已禁用。')
      }, '无法更改技能状态。')
    }} />启用技能</label>

  if (!draft) return <div className="management-editor">
    <h2>{skill?.name}</h2>{loadFailed ? <><p role="alert">无法读取技能，请检查技能来源。</p>
      <Button variant="outline" onClick={() => { setLoadFailed(false); setRetry((value) => value + 1) }}>重试</Button></>
      : <p role="status">正在读取技能…</p>}
    {skill && enabledSwitch}<Feedback {...action} />
  </div>

  if (draft.source) {
    const invocationText = draft.userInvocable === false
      ? '仅允许智能体调用'
      : draft.modelInvocable === false
        ? '仅支持斜杠命令'
        : '支持斜杠命令和智能体调用'
    return <div className="management-editor"><header><h2>{draft.name}</h2>{enabledSwitch}</header>
      <Feedback {...action} />
      <Section title="来源">
        <p>{[draft.sourceLabel, draft.locationName, '/' + draft.command].filter(Boolean).join(' · ')}</p>
        {draft.description && <p>{draft.description}</p>}
        <p className="tool-empty">{invocationText} · 来源应用的启用状态由它自己管理，原技能文件会保留。</p>
        {draft.folder && <p className="tool-empty">{draft.folder}</p>}
      </Section>
      <Section title="技能指令"><pre className="management-output">{draft.instructions}</pre></Section>
    </div>
  }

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
        {enabledSwitch}
      </Section>
      {kind === 'image' && <Section title="图像服务">
        <div className="management-fields">
          <label>服务来源<select value={provider} onChange={(event) => {
            const next = event.target.value
            setProvider(next)
            setBaseUrl(draft.provider === next ? (draft.baseUrl || '') : (defaultBaseUrls[next] || ''))
            setModel(draft.provider === next ? (draft.model || '') : '')
            setModelOptions([])
          }}>
            <option value="openai">OpenAI API</option><option value="gemini">Gemini API</option>
          </select></label>
          <label>代理<select name="proxyMode" value={proxyMode} onChange={(event) => {
            setProxyMode(event.target.value)
            setModelOptions([])
          }}>
            <option value="inherit">跟随本机</option><option value="direct">直连</option><option value="proxy">使用位置代理</option>
          </select></label>
        </div>
        <div className="management-fields">
          <label>API 地址<input name="baseUrl" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)}
            onBlur={() => { if (isEnabled && ((draft.hasKey && !clearKey) || apiKey.trim())) void fetchModels(false) }}
            placeholder={defaultBaseUrls[provider] || '留空使用官方地址'} /></label>
          <label>模型<input name="model" list="skill-image-models" value={model} onChange={(event) => setModel(event.target.value)}
            placeholder="留空自动选择较新的可用生图模型" /></label>
          <datalist id="skill-image-models">{modelOptions.map((item) => <option key={item.id} value={item.id} label={item.label || item.id} />)}</datalist>
          <label>API 密钥<input name="apiKey" type="password" autoComplete="new-password" value={apiKey}
            onChange={(event) => { const next = event.target.value; setApiKey(next); if (next) setClearKey(false) }}
            onBlur={() => { if (apiKey.trim()) void fetchModels(false) }}
            placeholder={draft.hasKey ? '已加密保存；留空保留原密钥' : '填写后由系统加密保存'} /></label>
          {draft.hasKey && <label className="management-check"><input name="clearKey" type="checkbox" checked={clearKey}
            onChange={(event) => { const checked = event.target.checked; setClearKey(checked); if (checked) setApiKey('') }} />清除已保存的密钥</label>}
        </div>
        <div className="management-actions">
          <Button type="button" size="sm" variant="outline" disabled={action.busy || modelBusy} onClick={() => void fetchModels(true)}>
            {modelBusy ? '正在刷新…' : '刷新模型'}
          </Button>
          <small className="tool-empty" role="status" title={modelStatusTitle || undefined}>{modelStatus}</small>
        </div>
      </Section>}
      {id && <Button type="button" variant="destructive" onClick={() => {
        if (confirm('删除这个技能？')) void action.run(async () => { await desk!['skill-delete'](id); choose(undefined) }, '无法删除技能，请先结束正在运行的任务。')
      }}>删除技能</Button>}
    </fieldset>
  </form>
}

function SkillSources({ sources, skills, locations }: { sources: SkillSource[]; skills: Skill[]; locations: WorkspaceSnapshot['locations'] }) {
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
      {sources.map((source) => {
        const discovered = source.skills?.length
          ? source.skills
          : skills.filter((item) => item.source === source.id).map((item) => ({ name: item.name, command: item.command }))
        return <Section key={source.id} title={source.label}>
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
          {!!discovered.length && <details>
            <summary>查看已发现的技能（{discovered.length}）</summary>
            <ul>{discovered.map((item) => <li key={item.command + ':' + item.name}>{item.name} · /{item.command}</li>)}</ul>
          </details>}
          {source.error && <p role="alert" title={source.error}>读取失败，请检查连接和目录。</p>}
        </Section>
      })}
    </fieldset>
  </form>
}
