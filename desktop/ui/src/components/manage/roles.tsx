import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { desk, type WorkspaceSnapshot } from '@/api/desk'
import type { LoginResult, ModelOffering, Portrait, RoleCatalogDraft, RoleSettings } from '@/api/management'
import { Avatar } from '@/components/chat/history'
import { Button } from '@/components/ui/button'
import { switchToLegacy } from '@/components/workbench-menu'
import { createModelPicker, roleRules } from './role-controls'
import { RolePriorities } from './role-priorities'
import { Feedback, Section, useManagementAction } from './shared'
import { RoleList } from './role-tree'

const engines = [
  ['codex', 'Codex CLI'], ['claude', 'Claude Code CLI'], ['antigravity', 'Antigravity'],
  ['kimi', 'Kimi Code'], ['cursor', 'Cursor Agent'], ['codebuddy', 'WorkBuddy'], ['dsh', 'DeepSeek Harness（dsh）'],
  ['zcode', 'ZCode'], ['custom-acp', '自定义 ACP'], ['opencode', 'OpenCode'],
  ['gemini-web', 'Gemini 网页版'],
]
const providers = [['native', '原生账号'], ['openai', 'OpenAI API'], ['gemini', 'Gemini API'], ['deepseek', 'DeepSeek API'], ['moonshot', 'Kimi / Moonshot API']]
const effortLabels: Record<string, string> = { none: '关闭推理', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', 'extra-high': '很高', max: '最高', ultra: '超高' }
const cacheLabels: Record<string, string> = { '5m': '5 分钟', '1h': '1 小时', default: '使用平台默认', extended: '延长保鲜' }
const acpPresets = [
  { id: 'hermes', label: 'Hermes Agent', command: 'hermes', args: ['acp'] },
  { id: 'pi', label: 'Pi（pi-acp）', command: 'pi-acp', args: [] },
  { id: 'dsh', label: 'DeepSeek Harness（dsh）', command: 'dsh', args: ['--profile', 'acp'] },
  { id: 'mcode', label: 'MiniMax Code', command: 'mcode', args: ['acp'] },
]
const officialEngines = ['antigravity', 'workbuddy', 'kimi', 'cursor', 'codebuddy', 'zcode', 'dsh', 'custom-acp']
const dutyExamples = [
  ['网页操作', '负责网页操作，复现问题并截图。遇到登录时请用户接手。'],
  ['代码审查', '审查代码改动，列出可能的回归、复现条件和需要补充的验证。'],
  ['资料整理', '收集并核对资料，整理结论和出处。'],
]
const engineLabel = (id?: string) => engines.find(([value]) => value === id)?.[1] || id

export function RolesPage({ snapshot, openLogin, openUsage, startTrial, onSelectRole }: {
  snapshot: WorkspaceSnapshot; openLogin: (result: LoginResult) => void; openUsage?: (roleName: string) => void;
  startTrial?: (roleId: string) => Promise<void>; onSelectRole?: (roleId?: string) => void
}) {
  const [priorities, setPriorities] = useState(false)
  const [{ selected, version: editorVersion }, setSelection] = useState<{ selected?: string; version: number }>({ version: 0 })
  function choose(id?: string) {
    setPriorities(false)
    setSelection(({ version }) => ({ selected: id, version: version + 1 }))
  }
  function acceptSaved(id: string) {
    setSelection((current) => current.version === editorVersion ? { ...current, selected: id } : current)
  }
  const role = selected === '' ? undefined : snapshot.roles.find((item) => item.id === selected) || snapshot.roles[0]
  useEffect(() => { onSelectRole?.(role?.id) }, [role?.id, onSelectRole])
  // Reset the form when deletion selects a fallback, but keep it mounted when a new role gets its ID.
  const editorKey = selected === '' || selected === role?.id ? editorVersion : editorVersion + ':' + (role?.id || '')
  return <>
    <RoleList snapshot={snapshot} selected={priorities ? undefined : role?.id} choose={choose}
      describe={item => item.enabled === false ? '已禁用' : engineLabel(item.engine)}>
      <Button variant="ghost" size="sm" onClick={() => setPriorities(true)}>角色优先级</Button>
      <Button variant="ghost" size="icon-sm" aria-label="新建角色" title="新建角色" onClick={() => choose('')}><Plus /></Button>
    </RoleList>
    {priorities ? <RolePriorities snapshot={snapshot} close={() => setPriorities(false)} /> :
      <RoleEditor key={editorKey} role={role} folders={snapshot.roleFolders} chats={snapshot.chats} locations={snapshot.locations} select={choose} saved={acceptSaved} openLogin={openLogin} openUsage={openUsage} startTrial={startTrial} />}
  </>
}

function RoleEditor({ role, folders, chats, locations, select, saved: selectSaved, openLogin, openUsage, startTrial }: {
  chats: WorkspaceSnapshot['chats']
  folders: WorkspaceSnapshot['roleFolders']
  role?: RoleSettings; locations: WorkspaceSnapshot['locations']; select: (id?: string) => void; saved: (id: string) => void; openLogin: (result: LoginResult) => void; openUsage?: (roleName: string) => void;
  startTrial?: (roleId: string) => Promise<void>
}) {
  const tree = window.deskRoleTree.index(folders)
  const [name, setName] = useState(role?.name ?? '')
  const [examples, setExamples] = useState(role?.examples ?? '')
  const [duty, setDuty] = useState(role?.defaultDuty ?? '')
  const dutyInput = useRef<HTMLTextAreaElement>(null)
  const [engine, setEngine] = useState(role?.engine || 'codex')
  const [provider, setProvider] = useState(role?.provider || 'native')
  const [locationId, setLocation] = useState(role?.locationId || 'local')
  const [portrait, setPortrait] = useState<Portrait>()
  const [portraits, setPortraits] = useState<Portrait[]>()
  const [executable, setExecutable] = useState(role?.executable || '')
  const [model, setModel] = useState(role?.model || '')
  const [baseUrl, setBaseUrl] = useState(role?.baseUrl || '')
  const [apiKey, setApiKey] = useState('')
  const [clearApiKey, setClearApiKey] = useState(false)
  const [proxyMode, setProxyMode] = useState(role?.proxyMode || 'inherit')
  const [codexLoginSource, setCodexLoginSource] = useState(role?.codexLoginSource || 'isolated')
  const [catalog, setCatalog] = useState<ModelOffering[]>([])
  const [effort, setEffort] = useState(role?.effort || '')
  const [compact, setCompact] = useState(role?.nativeCompactTokens ? String(role.nativeCompactTokens / 1000) : '')
  const [preset, setPreset] = useState(acpPresets.find(item => item.command === role?.executable)?.id || '')
  const [acpArgs, setAcpArgs] = useState(JSON.stringify(role?.acpArgs || []))
  const [acpEnv, setAcpEnv] = useState(JSON.stringify(role?.acpEnv || {}, null, 2))
  const [runtimeStatus, setRuntimeStatus] = useState('')
  const [fingerprintStatus, setFingerprintStatus] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const modelHost = useRef<HTMLDivElement>(null)
  const effortInput = useRef<HTMLSelectElement>(null)
  const picker = useRef<ReturnType<typeof createModelPicker> | null>(null)
  const action = useManagementAction()
  const codexDesktop = engine === 'codex' && provider === 'native' && locationId === 'local'
  const virtual = engine === 'gemini-web' || engine === 'slack-chat'
  const remote = provider === 'native' && ['codex', 'claude', 'opencode', 'antigravity'].includes(engine)
  const showModel = !virtual && engine !== 'zcode'
  const [permission, setPermission] = useState(role?.engine === 'claude' && role.permission === 'acceptEdits' ? 'workspace-write' : role?.permission || 'workspace-write')
  const agentManagedPermission = officialEngines.includes(engine)
  const permissions = [
    ['workspace-write', engine === 'claude' ? '标准权限（自动接受编辑）' : engine === 'zcode' ? '编辑模式（按 ZCode 规则）' :
      agentManagedPermission ? '标准权限（按官方 Agent 规则）' : '允许修改工作目录'],
    ['read-only', engine === 'claude' ? '计划模式（按 Claude 规则）' : engine === 'zcode' ? '计划模式（按 ZCode 规则）' : '只读'],
    ['danger-full-access', engine === 'claude' ? '完全权限（跳过工具审批）' : engine === 'zcode' ? '完全权限（跳过常规工具确认）' :
      agentManagedPermission ? '完全权限（自动同意工具审批）' : '完全权限（无沙箱、不弹审批）'],
  ]
  const profile = { engine, provider, model, baseUrl }
  const range = roleRules.nativeCompactionRange(profile)
  const cacheOptions = roleRules.cacheTtlValues(profile)
  const cacheFamily = roleRules.openAiCacheFamily(profile)
  const supportsSpeed = roleRules.supportsCodexSpeed(profile)
  const selectedOffering = roleRules.modelOffering(catalog, model)
  const effortOptions = [...new Set([...(selectedOffering?.efforts || (roleRules.effortNeedsCatalog(engine, provider)
    ? [] : ['low', 'medium', 'high', 'xhigh'])), ...(effort ? [effort] : [])])]
  const fingerprintLocation = locations.find(location => location.id === (role?.locationId || 'local'))
  const nativeFingerprint = (role?.provider || 'native') === 'native'
  const canFingerprint = Boolean(role && (nativeFingerprint ? roleRules.supportsNativeFingerprint(role.engine || '', fingerprintLocation)
    : role.engine === 'codex' && fingerprintLocation?.type === 'local'))
  const preview = { id: role?.id || '', name: name || '新角色', avatarUrl: portrait?.src || role?.avatarUrl }

  function connectionDraft(form: HTMLFormElement): RoleCatalogDraft {
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '')
    const connection: RoleCatalogDraft = {
      id: role?.id, engine, provider, locationId, executable,
      apiKey, clearApiKey: Boolean(role?.hasKey && clearApiKey), baseUrl: field('baseUrl'),
      proxyMode, codexLoginSource: codexDesktop ? codexLoginSource : 'isolated',
    }
    if (engine === 'custom-acp') {
      try { connection.acpArgs = JSON.parse(field('acpArgs')); connection.acpEnv = JSON.parse(field('acpEnv')) }
      catch { throw new Error('请检查 ACP 启动参数和环境变量的 JSON 格式。') }
    }
    return connection
  }
  const getConnection = useRef(connectionDraft)
  getConnection.current = connectionDraft
  useEffect(() => {
    const host = modelHost.current
    if (!host || !showModel) return
    const instance = createModelPicker(host, {
      value: engine === role?.engine ? role.model || '' : '', loadOnOpen: true,
      load: (force, current) => desk!.models(getConnection.current(formRef.current!), { force, model: current }),
      reloadOnModelChange: () => roleRules.probesModelEffort(engine),
      cursor: engine === 'cursor' && effortInput.current ? { active: () => true, effort: effortInput.current } : undefined,
      onCatalog: setCatalog,
    })
    picker.current = instance
    const input = host.querySelector('input')
    input?.addEventListener('input', syncModel)
    input?.addEventListener('change', syncModel)
    function syncModel() { setModel(input?.value.trim() || '') }
    syncModel()
    return () => {
      instance.destroy()
      picker.current = null
      input?.removeEventListener('input', syncModel)
      input?.removeEventListener('change', syncModel)
      host.replaceChildren()
    }
  }, [engine, showModel, role?.id])
  useEffect(() => { picker.current?.reset() }, [provider, locationId, executable, baseUrl, acpArgs, acpEnv])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '')
    const submitAction = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
    const login = submitAction === 'login'
    const syncModel = submitAction === 'sync-model'
    const selectedModel = picker.current?.value() || ''
    if (syncModel) {
      if (!role || !showModel) return
      if (!confirm(roleRules.modelSyncPrompt(chats, { id: role.id, name, model: selectedModel, engine }))) return
    }
    await action.run(async () => {
      if (login && engine === 'gemini-web') { await desk!['gemini-web-open'](); return }
      const connection = connectionDraft(form)
      const saved = await desk!['role-save']({
        ...connection, name, examples, ...(!role && { folderId: field('folderId') }),
        avatar: role?.avatar, avatarId: portrait?.id || role?.avatarId || '',
        description: field('description'), persona: field('persona'), defaultDuty: field('defaultDuty'),
        model: selectedModel, effort: roleRules.supportsEffort(engine) ? field('effort') : '', permission: field('permission'),
        slackChannel: field('slackChannel'), slackToken: field('slackToken'),
        promptCacheTtl: field('promptCacheTtl'), codexSpeed: field('codexSpeed'),
        ...(range && { nativeCompactTokens: compact ? Math.round(Number(compact) * 1000) : 0 }),
        codexDesktopTools: codexDesktop && codexLoginSource === 'desktop' ? data.has('codexDesktopTools') : role?.codexDesktopTools,
        allowLocationTools: !virtual && engine !== 'zcode' ? data.has('allowLocationTools') : role?.allowLocationTools,
      }, { syncModel })
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
      setApiKey('')
      setClearApiKey(false)
      tree.reveal(saved.folderId)
      if (!role) selectSaved(saved.id)
      if (syncModel) { action.setNotice('角色已保存，模型已同步到所有项目。'); return }
      if (submitAction === 'trial' && startTrial) { await startTrial(saved.id); return }
      if (!login) { action.setNotice('角色已保存，下次发言时生效。'); return }
      const result = await desk!['role-login'](saved.id)
      if (result?.terminalId) openLogin(result)
      else if (result?.desktopOpened) action.setNotice('请在官方桌面版完成账号登录。')
      else if (result?.vpsConfigured) {
        void picker.current?.update?.(true)
        action.setNotice('账号已通过验证。')
      } else if (result?.slackConnected || result?.loginSource === 'desktop') action.setNotice('账号已通过验证。')
      else action.setNotice('请在登录窗口中完成账号验证。')
    }, login ? '无法完成登录，请检查角色配置、CLI 安装和网络。' : '无法保存角色，请检查昵称、运行位置与连接配置。')
  }

  return <main className="management-main">
    <form id="role-form" ref={formRef} className="management-editor" onSubmit={submit}>
      <header><h2>{role ? '编辑角色' : '新建角色'}</h2><div className="management-actions">
        {role?.enabled !== false && role && openUsage && <Button type="button" variant="outline" onClick={() => openUsage(role.name)}>查看额度</Button>}
        <Button type="submit" disabled={action.busy}>保存角色</Button>
      </div></header>
      <Feedback {...action} />
      <fieldset disabled={action.busy}>
        <Section title="角色资料">
          <div className="management-actions"><Avatar role={preview} />
            <Button type="button" variant="outline" onClick={() => {
              if (portraits) setPortraits(undefined)
              else void action.run(async () => {
                const result = await desk!['avatar-list']()
                setPortraits([...result.presets, ...result.uploads])
              }, '无法读取头像。')
            }}>{portraits ? '收起头像' : '选择头像'}</Button>
            <Button type="button" variant="ghost" onClick={() => void action.run(async () => {
              const result = await desk!['avatar-upload']()
              if (result) setPortrait(result)
            }, '头像上传失败，请选择支持的图片。')}>上传头像</Button>
          </div>
          {portraits && <div className="portrait-options" role="group" aria-label="预设与已上传头像">
            {portraits.map((value) => <Button type="button" key={value.id} variant="outline" size="icon"
              title={value.name || '已上传头像'} aria-label={value.name || '已上传头像'} aria-pressed={(portrait?.id || role?.avatarId) === value.id}
              onClick={() => setPortrait(value)}><Avatar role={{ id: value.id, name: value.name || '头像', avatarUrl: value.src }} /></Button>)}
          </div>}
          <div className="management-fields">
            <label>昵称<input name="name" placeholder="给角色起个名字" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label>
            {!!tree.list.length && !role && <label>角色文件夹<select name="folderId" defaultValue="">
              <option value="">根目录</option>
              {tree.list.map(item => <option key={item.id} value={item.id}>{item.path}</option>)}
            </select></label>}
          </div>
        </Section>
        <Section title="连接与权限">
          <div className="management-fields">
            <label>智能体<select value={engine} onChange={(event) => {
              const next = event.target.value
              setEngine(next)
              if (next !== 'codex') setProvider('native')
              if (!['codex', 'claude', 'opencode', 'antigravity'].includes(next)) setLocation('local')
              setExecutable(next === role?.engine ? role.executable || '' : '')
              setEffort(next === role?.engine ? role.effort || '' : '')
              setPermission(next === role?.engine && role.permission && role.permission !== 'acceptEdits' ? role.permission : 'workspace-write')
              if (next !== 'codex') setBaseUrl('')
              setPreset(next === role?.engine ? acpPresets.find(item => item.command === role.executable)?.id || '' : '')
              setRuntimeStatus(''); setFingerprintStatus('')
              setCompact(next === role?.engine && role.nativeCompactTokens ? String(role.nativeCompactTokens / 1000) : '')
            }}>{!engines.some(([id]) => id === engine) && <option value={engine}>{engine === 'workbuddy' ? 'WorkBuddy（兼容配置）' : engine === 'slack-chat' ? 'Slack 私信（兼容配置）' : engine}</option>}{engines.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            {!virtual && !['zcode', 'custom-acp', 'dsh'].includes(engine) && <label>服务来源<select value={provider} disabled={engine !== 'codex'} onChange={(event) => {
              setProvider(event.target.value)
              setBaseUrl(event.target.value === role?.provider ? role.baseUrl || '' : '')
              if (event.target.value !== 'native') setLocation('local')
            }}>{providers.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
            {!virtual && engine !== 'zcode' && <label>运行位置<select value={locationId} onChange={(event) => setLocation(event.target.value)}>
              {locations.filter((location) => location.id === locationId || location.type === 'local' || (remote && location.os === 'linux'))
                .map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select></label>}
            {engine !== 'gemini-web' && <label>网络代理<select name="proxyMode" value={proxyMode} onChange={(event) => {
              setProxyMode(event.target.value)
              picker.current?.reset()
            }}>
              <option value="inherit">跟随所在位置</option><option value="direct">直连</option><option value="proxy">使用位置代理</option>
            </select></label>}
          </div>
          {!virtual && <div className="management-fields" key={engine}>
            {showModel && <div><div>角色默认模型</div><div ref={modelHost} />
              {role ? <>
                <small className="tool-empty">普通保存会保留各对话单独指定的模型。</small>
                <div className="management-actions mt-2">
                  <Button type="submit" size="sm" variant="outline" value="sync-model">保存并同步模型到所有项目</Button>
                </div>
              </> : <small className="tool-empty">对话未指定模型时使用此值。</small>}</div>}
            {(roleRules.supportsEffort(engine) || engine === 'cursor') && <label>推理强度
              {engine === 'cursor' ? <select ref={effortInput} name="effort" /> :
                <select name="effort" value={effort} onChange={event => setEffort(event.target.value)}>
                  <option value="">{selectedOffering?.defaultEffort ? '默认 · ' + (effortLabels[selectedOffering.defaultEffort] || selectedOffering.defaultEffort) : '默认'}</option>
                  {effortOptions.map(value => {
                    const unsupported = Boolean(selectedOffering?.efforts && !selectedOffering.efforts.includes(value))
                    const text = effortLabels[value] || value
                    return <option key={value} value={value}>{unsupported ? text + '（此模型不支持）' : text}</option>
                  })}
                </select>}
            </label>}
            <label>运行权限<select name="permission" value={permission}
              disabled={engine !== 'codex' && engine !== 'claude' && !agentManagedPermission}
              onChange={event => setPermission(event.target.value)}>
              {permissions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select><small className="tool-empty">{engine === 'claude' && permission === 'read-only' ? 'Claude 计划模式，并非系统级只读沙箱。' :
              engine === 'codex' && permission === 'danger-full-access' ? '允许访问项目外文件、运行命令和联网；仍受系统权限和容器挂载限制。' :
                engine === 'codex' ? '使用 Codex 沙箱；额外权限请求不会自动批准。' : '实际权限由所选 Agent 管理。'}</small></label>
            <label>可执行文件或启动命令<div className="role-executable">
              <input value={executable} required={engine === 'custom-acp'}
                placeholder={engine === 'custom-acp' ? 'PATH 中的命令，或可执行文件、Node.js 脚本的完整路径'
                  : locationId !== 'local' ? '留空自动检测，或填写 VPS 上的 / 或 ~/ 路径' : '留空自动检测原生可执行文件'}
                onChange={(event) => setExecutable(event.target.value)} />
              {!desk?.isMobileWeb && locationId === 'local' && <Button type="button" variant="outline" onClick={() => void action.run(async () => {
                const [selected] = await desk!.pick('file')
                if (selected) setExecutable(selected)
              }, '无法打开可执行文件选择器。')}>选择</Button>}
            </div></label>
          </div>}
          {engine === 'custom-acp' && <>
            <label>启动预设<select value={preset} onChange={event => {
              const next = acpPresets.find(item => item.id === event.target.value)
              setPreset(event.target.value)
              if (next) { setExecutable(next.command); setAcpArgs(JSON.stringify(next.args)); const input = modelHost.current?.querySelector('input'); if (input) input.value = ''; setModel('') }
            }}><option value="">自定义命令</option>{acpPresets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
              <small className="tool-empty">选择预设可填入命令和参数，账号和模型服务在 Agent 自身的界面配置。</small>
            </label>
            <label>启动参数（JSON 数组）<textarea name="acpArgs" value={acpArgs} spellCheck={false} onChange={event => setAcpArgs(event.target.value)} />
              <small className="tool-empty">例如 ["acp"]，每个参数占一个元素。</small></label>
            <label>环境变量（JSON 对象）<textarea name="acpEnv" value={acpEnv} spellCheck={false} onChange={event => setAcpEnv(event.target.value)} />
              <small className="tool-empty">密钥请用 {'\${API_KEY}'} 的形式引用本机环境变量。</small></label>
          </>}
          {provider !== 'native' && <div className="management-fields" key={provider}>
            <label>API 地址<input name="baseUrl" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} placeholder="支持 HTTP / HTTPS；留空使用官方地址" /></label>
            <label>API 密钥<input name="apiKey" type="password" autoComplete="new-password" value={apiKey} onChange={event => {
              const next = event.target.value
              setApiKey(next)
              if (next) setClearApiKey(false)
              picker.current?.reset()
            }} placeholder={role?.hasKey ? '已加密保存；接口不变时留空保留' : '自定义接口无需鉴权时可留空'} /></label>
            {role?.hasKey && <label className="management-check"><input name="clearApiKey" type="checkbox" checked={clearApiKey} onChange={event => {
              const checked = event.target.checked
              setClearApiKey(checked)
              if (checked) setApiKey('')
              picker.current?.reset()
            }} />移除已保存的 API 密钥</label>}
            <p className="tool-empty">切换服务来源或地址时，不会沿用旧密钥。</p>
          </div>}
          {engine === 'slack-chat' && <div className="management-fields">
            <label>Slack 私信链接或会话 ID<input name="slackChannel" defaultValue={role?.slackChannel} placeholder="D…" maxLength={256} spellCheck={false} required /></label>
            <label>Slack 用户令牌<input name="slackToken" type="password" autoComplete="new-password" placeholder={role?.hasSlackKey ? '已加密保存，留空沿用' : 'xoxp-…'} /></label>
          </div>}
          {codexDesktop && <>
            <label>Codex 登录来源<select name="codexLoginSource" value={codexLoginSource} onChange={event => {
              setCodexLoginSource(event.target.value)
              picker.current?.reset()
            }}>
              <option value="isolated">角色独立登录</option><option value="desktop">复用桌面版 Codex 登录</option>
            </select><small className="tool-empty">{codexLoginSource === 'desktop' ? '共用桌面版账号；切换或退出登录会影响共用角色。' : '此角色单独登录账号。'}</small></label>
            {codexLoginSource === 'desktop' && <label className="management-check"><input name="codexDesktopTools" type="checkbox" defaultChecked={role?.codexDesktopTools !== false} />继承桌面版 MCP 和插件</label>}
          </>}
          {!virtual && engine !== 'zcode' && <label className="management-check"><input name="allowLocationTools" type="checkbox" defaultChecked={role?.allowLocationTools !== false} />允许使用项目位置工具</label>}
          {supportsSpeed && <label>Codex 快速模式<select name="codexSpeed" defaultValue={role?.codexSpeed || ''}>
            <option value="">跟随 Codex 配置</option><option value="default">标准速度</option><option value="fast">快速模式</option>
          </select><small className="tool-empty">需当前模型和账号支持，快速模式可能消耗更多额度。</small></label>}
          {cacheOptions.length > 0 && <label>缓存保鲜时长<select name="promptCacheTtl" key={cacheOptions.join(',')}
            defaultValue={cacheOptions.includes(role?.promptCacheTtl || '') ? role?.promptCacheTtl : ''}>
            <option value="">跟随平台</option>{cacheOptions.map(value => <option key={value} value={value} disabled={value === 'extended' && !cacheFamily}>{cacheLabels[value]}</option>)}
          </select><small className="tool-empty">{engine === 'claude' ? '1 小时缓存的写入费高于 5 分钟。' :
            cacheFamily === 'ttl' ? '默认至少 30 分钟，延长至至少 12 小时，写入费更高。' :
              cacheFamily === 'retention' ? '延长保鲜允许保留最长 24 小时，实际时长由平台决定。' : '当前模型的保鲜时长由平台管理。'}</small></label>}
          {range && <label>{engine === 'opencode' ? 'CLI 原生压缩预留（k）' : engine === 'claude' ? 'CLI 原生压缩窗口（k）' : 'CLI 原生压缩阈值（k）'}
            <div className="role-executable">
              <input name="nativeCompactTokens" type="number" inputMode="decimal" min={0} max={range[1] / 1000} step={0.001}
                value={compact} onChange={event => setCompact(event.target.value)} placeholder="例如 150" />
              <select aria-label="压缩设置快捷值" value="" onChange={event => { if (event.target.value) setCompact(event.target.value) }}>
                <option value="">快捷选值</option>{Array.from({ length: 9 }, (_, index) => 100 + index * 50).map(value => <option key={value} value={value}>{value}k</option>)}
              </select>
            </div><small className="tool-empty">留空或填 0 使用 CLI 默认。可填 {range[0] / 1000}k 至 {range[1] / 1000}k（1k = 1,000 tokens）；在原会话压缩，不更换会话。</small>
          </label>}
          {!desk?.isMobileWeb && officialEngines.includes(engine) && <div className="management-actions">
            {locationId === 'local' && ['antigravity', 'kimi', 'codebuddy'].includes(engine) &&
              <Button type="button" size="sm" variant="outline" onClick={() => void action.run(async () => {
                const installed = await desk!['agent-install'](engine)
                if (!executable && installed.executable) setExecutable(installed.executable)
                picker.current?.reset()
                setRuntimeStatus('官方 CLI 已安装' + (installed.version ? ' · ' + installed.version : '') + '，请登录账号。')
              }, '无法安装官方 CLI，请检查网络和本机目录权限。')}>安装 / 更新官方 CLI</Button>}
            <Button type="button" size="sm" variant="outline" onClick={() => void action.run(async () => {
              const info = await desk!['agent-info'](connectionDraft(formRef.current!))
              setRuntimeStatus(info.executable
                ? [info.version, info.executable].filter(Boolean).join(' · ')
                : '未检测到官方 CLI。' + (info.error ? ' ' + info.error : ''))
            }, '检测失败，请检查 CLI 安装或运行位置。')}>检测引擎</Button>
            {engine !== 'custom-acp' || preset ? <Button type="button" size="sm" variant="ghost"
              onClick={() => void action.run(() => desk!['agent-guide'](engine, preset), '无法打开官方说明。')}>官方安装 / 登录说明</Button> : null}
            {runtimeStatus && <small role="status">{runtimeStatus}</small>}
          </div>}
          {!desk?.isMobileWeb && <div><h3>模型指纹（实验）</h3>
            <p className="tool-empty">{!role ? '保存角色后可以检测。' : !canFingerprint ? '此连接暂不支持隔离检测。' :
              !role.model ? '请先保存明确的模型 ID，不能使用 CLI 默认模型。' :
              '使用已保存的连接、模型和推理强度。最多发出 3 次独立测试，可能消耗额度；不会读取聊天历史。'}</p>
            <Button type="button" size="sm" variant="outline" disabled={!canFingerprint || !role?.model} onClick={() => void action.run(async () => {
              setFingerprintStatus('正在检测…')
              try {
                const result = await desk!['model-fingerprint'](role!.id)
                const nearest = result.verdict === 'match' ? '样本接近 ' + result.closest :
                  result.verdict === 'family' ? '样本接近家族：' + result.family : '样本没有明确匹配'
                setFingerprintStatus((result.referenceAvailable === false ? '参考库未收录配置模型，无法验证；' : '') +
                  nearest + '。配置模型：' + result.requestedModel + '；有效样本 ' + result.valid + '/' + result.total + '；参考库 ' + result.bankSize + ' 个模型。' + (result.failure || ''))
              } catch (error) { setFingerprintStatus(''); throw error }
            }, '无法完成模型指纹检测。')}>开始检测</Button>
            {fingerprintStatus && <p role="status">{fingerprintStatus}</p>}
          </div>}
          <details><summary>兼容设置</summary>
            <Button type="button" variant="outline" onClick={() => void action.run(switchToLegacy, '无法切换到旧版。')}>打开旧版角色设置</Button>
          </details>
          {provider === 'native' && engine !== 'custom-acp' && engine !== 'dsh' && <Button type="submit" value="login" variant="outline" disabled={role?.enabled === false}>
            {engine === 'slack-chat' ? '检查 Slack 授权' : engine === 'gemini-web' ? '在浏览器打开 Gemini' :
              engine === 'antigravity' && locationId !== 'local' ? '配置并登录 VPS' :
                codexDesktop && codexLoginSource === 'desktop' ? '检查桌面版登录' :
                  engine === 'zcode' ? '登录智谱账号' : '保存并登录原生账号'}
          </Button>}
        </Section>
        <details className="management-section role-persona">
          <summary>人设与发言风格 <small>可选设置</small></summary>
          <div className="role-persona-content">
            <label>默认职责<textarea ref={dutyInput} name="defaultDuty" rows={3} maxLength={240} value={duty}
              placeholder="例如，负责网页操作，复现问题并截图。" onChange={event => setDuty(event.target.value)} /></label>
            <div className="role-duty-footer">
              {!duty.trim() && <div className="management-actions">{dutyExamples.map(([label, sample]) =>
                <Button key={label} type="button" size="sm" variant="ghost" onClick={() => {
                  setDuty(sample); dutyInput.current?.focus()
                }}>{label}</Button>)}</div>}
              <small className="tool-empty">{duty.length} / 240</small>
            </div>
            {engine === 'slack-chat' && <small className="tool-empty">Slack 私信角色只接收用户输入的正文。</small>}
            <label>角色设定<small className="tool-empty">描述角色背景、职责和性格</small>
              <textarea name="persona" rows={4} maxLength={30000} defaultValue={role?.persona} placeholder="你希望 TA 是谁？擅长什么？有哪些做事原则？" /></label>
            <label>发言风格示例<small className="tool-empty">填写示例对话供角色模仿</small>
              <textarea name="examples" rows={3} maxLength={30000} value={examples} onChange={(event) => setExamples(event.target.value)}
                placeholder={'我：这个方案靠谱吗？\n角色：我先检查边界条件，再把需要验证的地方单独列出来。'} /></label>
            <label>列表简介<input name="description" defaultValue={role?.description} maxLength={200} placeholder="简短描述这个角色" /></label>
            <div className="role-example"><Avatar role={preview} /><div><strong>{preview.name}</strong><p>{examples || '填写发言风格示例后可在这里预览。'}</p></div></div>
            {startTrial && <div className="management-actions">
              <Button type="submit" value="trial" variant="outline" disabled={role?.enabled === false}>开始单聊试用</Button>
              <small className="tool-empty">试用会创建对话并消耗模型额度。</small>
            </div>}
          </div>
        </details>
        {role && <div className="management-actions">
          <Button type="button" variant="secondary" onClick={() => void action.run(async () => {
            const next = await desk!['role-enabled'](role.id, role.enabled === false)
            action.setNotice(next.enabled ? '角色已启用。' : '角色已禁用。')
          }, '无法更改角色状态，请检查仍在运行的任务。')}>{role.enabled === false ? '启用角色' : '禁用角色'}</Button>
          <Button type="button" variant="secondary" onClick={() => void action.run(async () => select((await desk!['role-clone'](role.id)).id), '无法克隆角色。')}>克隆角色</Button>
          <Button type="button" variant="destructive" onClick={() => {
            if (confirm('删除这个角色？聊天记录会保留。')) void action.run(async () => {
              await desk!['role-delete'](role.id); select(undefined)
            }, '无法删除该角色，请先结束任务并从对话中移除角色。')
          }}>删除角色</Button>
        </div>}
      </fieldset>
    </form>
  </main>
}
