import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { desk, type WorkspaceSnapshot } from '@/api/desk'
import type { LoginResult, Portrait, RoleSettings } from '@/api/management'
import { Avatar } from '@/components/chat/history'
import { Button } from '@/components/ui/button'
import { switchToLegacy } from '@/components/workbench-menu'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'

const engines = [
  ['codex', 'Codex CLI'], ['claude', 'Claude Code CLI'], ['antigravity', 'Antigravity'],
  ['kimi', 'Kimi Code'], ['cursor', 'Cursor Agent'], ['codebuddy', 'WorkBuddy'], ['dsh', 'DeepSeek Harness（dsh）'],
  ['zcode', 'ZCode'], ['custom-acp', '自定义 ACP'], ['opencode', 'OpenCode'],
  ['gemini-web', 'Gemini 网页版'],
]
const providers = [['native', '原生账号'], ['openai', 'OpenAI API'], ['gemini', 'Gemini API'], ['deepseek', 'DeepSeek API'], ['moonshot', 'Kimi / Moonshot API']]
const engineLabel = (id?: string) => engines.find(([value]) => value === id)?.[1] || id

export function RolesPage({ snapshot, openLogin }: { snapshot: WorkspaceSnapshot; openLogin: (result: LoginResult) => void }) {
  const [{ selected, version: editorVersion }, setSelection] = useState<{ selected?: string; version: number }>({ version: 0 })
  function choose(id?: string) {
    setSelection(({ version }) => ({ selected: id, version: version + 1 }))
  }
  function acceptSaved(id: string) {
    setSelection((current) => current.version === editorVersion ? { ...current, selected: id } : current)
  }
  const role = selected === '' ? undefined : snapshot.roles.find((item) => item.id === selected) || snapshot.roles[0]
  return <>
    <ManagementList title="角色" selected={role?.id} choose={choose} items={snapshot.roles.map((item) => ({
      id: item.id, label: item.name, detail: item.enabled === false ? '已禁用' : engineLabel(item.engine), portrait: <Avatar role={item} />,
    }))}><Button variant="ghost" size="icon-sm" aria-label="新建角色" title="新建角色" onClick={() => choose('')}><Plus /></Button></ManagementList>
    <RoleEditor key={editorVersion} role={role} locations={snapshot.locations} select={choose} saved={acceptSaved} openLogin={openLogin} />
  </>
}

function RoleEditor({ role, locations, select, saved: selectSaved, openLogin }: {
  role?: RoleSettings; locations: WorkspaceSnapshot['locations']; select: (id?: string) => void; saved: (id: string) => void; openLogin: (result: LoginResult) => void
}) {
  const [name, setName] = useState(role?.name ?? '')
  const [examples, setExamples] = useState(role?.examples ?? '')
  const [engine, setEngine] = useState(role?.engine || 'codex')
  const [provider, setProvider] = useState(role?.provider || 'native')
  const [locationId, setLocation] = useState(role?.locationId || 'local')
  const [portrait, setPortrait] = useState<Portrait>()
  const [portraits, setPortraits] = useState<Portrait[]>()
  const [executable, setExecutable] = useState(role?.executable || '')
  const action = useManagementAction()
  const codexDesktop = engine === 'codex' && provider === 'native' && locationId === 'local'
  const virtual = engine === 'gemini-web' || engine === 'slack-chat'
  const remote = provider === 'native' && ['codex', 'claude', 'opencode', 'antigravity'].includes(engine)
  const preview = { id: role?.id || '', name: name || '新角色', avatarUrl: portrait?.src || role?.avatarUrl }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '')
    const login = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'login'
    await action.run(async () => {
      let acp: Pick<RoleSettings, 'acpArgs' | 'acpEnv'> = {}
      if (engine === 'custom-acp') {
        try { acp = { acpArgs: JSON.parse(field('acpArgs')), acpEnv: JSON.parse(field('acpEnv')) } }
        catch { throw new Error('请检查 ACP 启动参数和环境变量的 JSON 格式。') }
      }
      const sameEngine = engine === role?.engine
      const saved = await desk!['role-save']({
        id: role?.id, name, examples, engine, provider, locationId, executable, ...acp,
        avatar: role?.avatar, avatarId: portrait?.id || (sameEngine ? role?.avatarId : ''),
        description: field('description'), persona: field('persona'), defaultDuty: field('defaultDuty'),
        model: field('model'), effort: field('effort'), permission: field('permission'),
        baseUrl: field('baseUrl'), apiKey: field('apiKey'), slackChannel: field('slackChannel'), slackToken: field('slackToken'),
        proxyMode: field('proxyMode'), codexLoginSource: codexDesktop ? field('codexLoginSource') : 'isolated',
        codexDesktopTools: codexDesktop ? data.has('codexDesktopTools') : role?.codexDesktopTools,
        allowLocationTools: data.has('allowLocationTools'),
      })
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
      selectSaved(saved.id)
      if (!login) { action.setNotice('角色已保存，下次发言时生效。'); return }
      if (engine === 'gemini-web') { await desk!['gemini-web-open'](); return }
      const result = await desk!['role-login'](saved.id)
      if (result?.terminalId) openLogin(result)
      else if (result?.vpsConfigured || result?.slackConnected || result?.loginSource === 'desktop') action.setNotice('账号已通过验证。')
      else action.setNotice('请在登录窗口中完成账号验证。')
    }, login ? '无法完成登录，请检查角色配置、CLI 安装和网络。' : '无法保存角色，请检查昵称、运行位置与连接配置。')
  }

  return <main className="management-main">
    <form id="role-form" className="management-editor" onSubmit={submit}>
      <p>模型指纹、CLI 压缩阈值及其他高级连接选项仍在旧版角色设置。</p>
      <Button type="button" variant="outline" onClick={() => void action.run(switchToLegacy, '无法切换到旧版。')}>前往旧版完整角色设置</Button>
      <header><h2>{role ? '编辑角色' : '新建角色'}</h2><Button type="submit" disabled={action.busy}>保存角色</Button></header>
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
            <label>昵称<input name="name" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label>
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
            }}>{!engines.some(([id]) => id === engine) && <option value={engine}>{engine === 'workbuddy' ? 'WorkBuddy（兼容配置）' : engine === 'slack-chat' ? 'Slack 私信（兼容配置）' : engine}</option>}{engines.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label>服务来源<select value={provider} disabled={engine !== 'codex'} onChange={(event) => {
              setProvider(event.target.value)
              if (event.target.value !== 'native') setLocation('local')
            }}>{providers.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label>运行位置<select value={locationId} onChange={(event) => setLocation(event.target.value)}>
              {locations.filter((location) => location.id === locationId || location.type === 'local' || (remote && location.os === 'linux'))
                .map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select></label>
            <label>网络代理<select name="proxyMode" defaultValue={role?.proxyMode || 'inherit'}>
              <option value="inherit">跟随所在位置</option><option value="direct">直连</option><option value="proxy">使用位置代理</option>
            </select></label>
          </div>
          {!virtual && <div className="management-fields" key={engine}>
            <label>默认模型<input name="model" defaultValue={engine === role?.engine ? role.model : ''} /></label>
            <label>推理强度<select name="effort" defaultValue={role?.effort || ''}>
              <option value="">默认</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option><option value="xhigh">很高</option>
            </select></label>
            <label>运行权限<select name="permission" defaultValue={engine === role?.engine ? role.permission : 'workspace-write'}>
              <option value="workspace-write">允许修改工作目录</option><option value="read-only">只读</option>
              {engine === 'claude' && <option value="acceptEdits">自动接受文件编辑</option>}
              <option value="danger-full-access">完全权限（无沙箱）</option>
            </select></label>
            <label>可执行文件或启动命令<input value={executable} required={engine === 'custom-acp'} onChange={(event) => setExecutable(event.target.value)} /></label>
          </div>}
          {engine === 'custom-acp' && <>
            <label>启动参数（JSON 数组）<textarea name="acpArgs" defaultValue={JSON.stringify(role?.acpArgs || [])} /></label>
            <label>环境变量（JSON 对象）<textarea name="acpEnv" defaultValue={JSON.stringify(role?.acpEnv || {}, null, 2)} /></label>
          </>}
          {provider !== 'native' && <div className="management-fields" key={provider}>
            <label>API 地址<input name="baseUrl" defaultValue={provider === role?.provider ? role.baseUrl : ''} placeholder="留空使用官方地址" /></label>
            <label>API 密钥<input name="apiKey" type="password" autoComplete="new-password" placeholder={role?.hasKey ? '留空保留已保存值' : undefined} /></label>
          </div>}
          {engine === 'slack-chat' && <div className="management-fields">
            <label>Slack 私信链接或会话 ID<input name="slackChannel" defaultValue={role?.slackChannel} required /></label>
            <label>Slack 用户令牌<input name="slackToken" type="password" autoComplete="new-password" placeholder="留空保留已保存值" /></label>
          </div>}
          {codexDesktop && <>
            <label>Codex 登录来源<select name="codexLoginSource" defaultValue={role?.codexLoginSource || 'isolated'}>
              <option value="isolated">角色独立登录</option><option value="desktop">复用桌面版 Codex 登录</option>
            </select></label>
            <label className="management-check"><input name="codexDesktopTools" type="checkbox" defaultChecked={role?.codexDesktopTools !== false} />继承桌面版 MCP 和插件</label>
          </>}
          {!virtual && <label className="management-check"><input name="allowLocationTools" type="checkbox" defaultChecked={role?.allowLocationTools !== false} />允许使用项目位置工具</label>}
          {provider === 'native' && engine !== 'custom-acp' && <Button type="submit" value="login" variant="outline" disabled={role?.enabled === false}>
            {engine === 'slack-chat' ? '保存并验证 Slack 授权' : '保存并登录原生账号'}
          </Button>}
        </Section>
        <details className="management-section role-persona">
          <summary>人设与发言风格 <small>可选设置</small></summary>
          <div className="role-persona-content">
            <label>默认职责<textarea name="defaultDuty" rows={2} defaultValue={role?.defaultDuty} /></label>
            <label>角色设定<textarea name="persona" rows={4} defaultValue={role?.persona} /></label>
            <label>发言风格示例<textarea name="examples" rows={3} value={examples} onChange={(event) => setExamples(event.target.value)} /></label>
            <label>列表简介<input name="description" defaultValue={role?.description} maxLength={200} /></label>
            <div className="role-example"><Avatar role={preview} /><div><strong>{preview.name}</strong><p>{examples || '填写发言风格示例后可在这里预览。'}</p></div></div>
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
