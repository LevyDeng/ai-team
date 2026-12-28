import { useRef, useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { desk, type WorkspaceSnapshot } from '@/api/desk'
import type { Location, LocationDraft, TunnelStatus } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'

export function LocationsPage({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const [{ selected, version: editorVersion }, setSelection] = useState<{ selected?: string; version: number }>({ version: 0 })
  function choose(id?: string) {
    setSelection(({ version }) => ({ selected: id, version: version + 1 }))
  }
  function acceptSaved(id: string) {
    setSelection((current) => current.version === editorVersion ? { ...current, selected: id } : current)
  }
  const location = selected === '' ? undefined : snapshot.locations.find((item) => item.id === selected) || snapshot.locations[0]
  const connectionStatus = (snapshot as WorkspaceSnapshot & { connectionStatus?: Record<string, string> }).connectionStatus
  return <>
    <ManagementList title="位置" searchable selected={location?.id} choose={choose} items={snapshot.locations.map((item) => {
      const tunnel = snapshot.mcpTunnels?.tunnels?.[item.id]
      const conn = connectionStatus?.[item.id]
      const hostLabel = item.username && item.host ? `${item.username}@${item.host}` : item.host || 'SSH'
      const stateSuffix = tunnel?.state === 'ready' ? ` · MCP 隧道 :${tunnel.remotePort}`
        : tunnel?.state === 'connecting' ? ' · 隧道连接中'
          : tunnel?.state === 'error' ? ' · 隧道失败'
            : conn === 'ready' ? ' · SSH 已连接' : ''
      return {
        id: item.id,
        label: item.name,
        detail: item.type === 'local' ? '本机 · 内置' : hostLabel + stateSuffix,
      }
    })}><Button variant="ghost" size="icon-sm" aria-label="添加 SSH 位置" title="添加 SSH 位置"
      onClick={() => choose('')}><Plus /></Button></ManagementList>
    <LocationEditor key={editorVersion} location={location}
      localMcp={snapshot.mcpTunnels?.localMcp}
      tunnel={location ? snapshot.mcpTunnels?.tunnels[location.id] : undefined} select={choose} saved={acceptSaved} />
  </>
}

type LocalMcpStatus = NonNullable<WorkspaceSnapshot['mcpTunnels']>['localMcp'] & { localPort?: number }

function LocationEditor({ location, localMcp, tunnel, select, saved }: {
  location?: Location; localMcp?: LocalMcpStatus; tunnel?: TunnelStatus; select: (id?: string) => void; saved: (id: string) => void
}) {
  const action = useManagementAction()
  const [os, setOs] = useState(location?.os || 'linux')
  const [control, setControl] = useState(location?.control || 'ssh')
  const [proxyMode, setProxyMode] = useState(location?.proxy?.mode || 'system')
  const [output, setOutput] = useState('')
  const [sshDraft, setSshDraft] = useState<LocationDraft>()
  const formRef = useRef<HTMLFormElement>(null)
  const local = location?.type === 'local'
  const managed = location?.managed
  const tunnelSupported = desk?.platform === 'win32' && os === 'linux' && !local

  function readLocation(form: HTMLFormElement): LocationDraft {
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) || '').trim()
    const proxy = { mode: proxyMode, url: field('proxyUrl') }
    return {
      id: location?.id, name: field('name'), host: managed ? location.host : field('host'),
      port: managed ? location.port : Number(field('port')), username: managed ? location.username : field('username'),
      keyPath: managed ? location.keyPath : field('keyPath'), passphrase: String(data.get('passphrase') || ''),
      os, control, mcpUrl: field('mcpUrl'), mcpToken: String(data.get('mcpToken') || ''),
      proxy, mcpTunnel: tunnelSupported ? {
        remotePort: managed ? location.mcpTunnel?.remotePort || 18111 : Number(field('remotePort')),
        enabled: managed || data.has('tunnelEnabled'), autoStart: data.has('autoStart'),
        syncRemoteEnv: managed || data.has('syncRemoteEnv'),
      } : undefined,
    }
  }

  function setupSsh(draft: LocationDraft, password?: string) {
    if (desk?.isMobileWeb) return
    void action.run(async () => {
      const result = await desk!['location-setup-ssh-key'](draft, password)
      if ('needsPassword' in result) { setSshDraft(draft); return }
      setSshDraft(undefined)
      const form = formRef.current
      const key = form?.querySelector<HTMLInputElement>('[name=keyPath]')
      if (key) key.value = result.location.keyPath || ''
      for (const field of form?.querySelectorAll<HTMLInputElement>('input[type=password]') || []) field.value = ''
      saved(result.location.id)
      action.setNotice('SSH 免密登录已配置并通过验证。')
    }, '配置 SSH 免密登录失败。')
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const draft = readLocation(form)
    const command = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
    setOutput('')
    void action.run(async () => {
      const result = local ? await desk!['location-proxy-save'](location.id, draft.proxy!) : await desk!['location-save'](draft)
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
      saved(result.id)
      if (command === 'test') setOutput(await desk!['location-test'](result.id))
      if (command === 'tunnel') await desk!['location-mcp-start'](result.id)
      action.setNotice(command === 'test' ? '位置已保存，连接正常。' : command === 'tunnel' ? 'MCP 隧道已启动。' : '位置已保存。')
    }, command === 'test' ? '连接测试失败，请检查 SSH 地址、用户与密钥。' :
      command === 'tunnel' ? '无法启动 MCP 隧道，请检查 SSH 连接和本机 Windows-MCP。' : '无法保存位置，请检查连接与代理设置。')
  }

  const tunnelAction = (command: 'location-mcp-stop' | 'location-mcp-revoke-directories' | 'location-mcp-revoke-commands', message: string) =>
    void action.run(async () => {
      await desk![command](location!.id)
      action.setNotice(message)
    }, '操作失败，请检查隧道状态。')
  const localPort = localMcp?.localPort ?? localMcp?.port ?? 8111
  const localMcpLabel = localMcp?.state === 'ready' ? `就绪（127.0.0.1:${localPort}）`
    : localMcp?.state === 'starting' ? '启动中…' : '未启动'
  const status = tunnel?.state === 'ready' ? `已打通（服务器 127.0.0.1:${tunnel.remotePort}）` :
    tunnel?.state === 'connecting' ? '正在连接…' : tunnel?.state === 'error' ? '连接失败' : '未连接'
  const syncLabel = tunnel?.syncedRemoteEnv && tunnel?.remoteEnvPath ? ` · 已同步 ${tunnel.remoteEnvPath}` : ''

  return <main className="management-main"><form ref={formRef} className="management-editor" onSubmit={submit}>
    <header><h2>{local ? '本机位置' : location ? '编辑 SSH 位置' : '添加 SSH 位置'}</h2>
      <Button type="submit" disabled={action.busy}>保存位置</Button></header>
    <Feedback {...action} />
    <fieldset disabled={action.busy}>
      {!local && <Section title="SSH 连接">
        <div className="management-fields">
          <label>名称<input name="name" required maxLength={60} defaultValue={location?.name} /></label>
          <label>操作系统<select value={os} disabled={managed} onChange={(event) => setOs(event.target.value)}>
            <option value="linux">Linux</option><option value="windows">Windows</option>
          </select></label>
          <label>主机地址<input name="host" required disabled={managed} defaultValue={location?.host} /></label>
          <label>端口<input name="port" type="number" min={1} max={65535} required disabled={managed} defaultValue={location?.port || 22} /></label>
          <label>SSH 用户<input name="username" required disabled={managed} defaultValue={location?.username} /></label>
          <label>私钥路径<input name="keyPath" disabled={managed} defaultValue={location?.keyPath} placeholder="留空使用 SSH Agent" /></label>
          <label>私钥口令<input name="passphrase" type="password" autoComplete="new-password" placeholder="留空保留已保存值" /></label>
        </div>
        {<>
          <label>操控方式<select value={control} onChange={(event) => setControl(event.target.value)}>
            <option value="ssh">SSH 命令与文件</option><option value="windows-mcp">外部 Windows-MCP 端点</option>
          </select></label>
          {control === 'windows-mcp' && <div className="management-fields">
            <label>Windows-MCP 地址<input name="mcpUrl" type="url" required defaultValue={location?.mcpUrl} /></label>
            <label>MCP 访问令牌<input name="mcpToken" type="password" autoComplete="new-password" placeholder="留空保留已保存值" /></label>
          </div>}
        </>}
      </Section>}
      <Section title="模型服务代理">
        <label>默认代理<select value={proxyMode} onChange={(event) => setProxyMode(event.target.value)}>
          <option value="system">{local ? '跟随系统代理' : '继承服务器代理环境变量'}</option>
          <option value="direct">直连</option><option value="custom">自定义 HTTP / HTTPS 代理</option>
        </select></label>
        {proxyMode === 'custom' && <label>代理地址<input name="proxyUrl" type="url" required defaultValue={location?.proxy?.url} placeholder="http://127.0.0.1:7890" /></label>}
        <p className="tool-empty">{local ? '127.0.0.1 指当前电脑。' : '127.0.0.1 指服务器自身。'}支持 HTTP / HTTPS，无账号密码认证。</p>
      </Section>
      {tunnelSupported && <Section title="MCP 反向隧道">
        <p role="status">本机 Windows-MCP：{localMcpLabel} · 反向隧道：{status}{syncLabel}</p>
        {localMcp?.error && <p role="alert">本机 Windows-MCP 异常：{localMcp.error}</p>}
        {tunnel?.error && <p role="alert">隧道连接失败，请检查以下诊断。{tunnel.error}</p>}
        <label>服务器反向隧道端口<input name="remotePort" type="number" min={1024} max={65535} required disabled={managed} defaultValue={location?.mcpTunnel?.remotePort || 18111} /></label>
        <label className="management-check"><input name="tunnelEnabled" type="checkbox" disabled={managed} defaultChecked={managed || location?.mcpTunnel?.enabled} />允许此位置的角色自动使用隧道</label>
        <label className="management-check"><input name="autoStart" type="checkbox" defaultChecked={location?.mcpTunnel?.autoStart} />启动工作台时自动连接</label>
        <label className="management-check"><input name="syncRemoteEnv" type="checkbox" disabled={managed} defaultChecked={location?.mcpTunnel?.syncRemoteEnv !== false} />同步服务器隧道配置</label>
        <div className="management-actions">
          <Button type="submit" value="tunnel" variant="outline" disabled={tunnel?.state === 'connecting'}>{tunnel?.state === 'ready' ? '保存并重新连接' : '保存并启动隧道'}</Button>
          {tunnel?.state === 'ready' && <Button type="button" variant="outline" onClick={() => tunnelAction('location-mcp-stop', '隧道已停止。')}>停止隧道</Button>}
        </div>
        <h4>目录与命令授权</h4>
        <p>远程角色发起申请后，可在系统确认窗口审核。收回权限后，角色需要重新申请。</p>
        {tunnel?.directoryRequests?.map((grant) => <p key={grant.directory}>{grant.directory} · {grant.status === 'pending' ? '等待确认' : grant.access === 'read-write' ? '读写' : '只读'}</p>)}
        {tunnel?.commandRequests?.map((grant) => <p key={grant.directory}>{grant.directory} · {grant.status === 'pending' ? '等待确认' : `已批准 ${grant.count} 条命令`}</p>)}
        <div className="management-actions">
          {!!tunnel?.directoryRequests?.length && <Button type="button" variant="outline" onClick={() => {
            if (confirm('收回此位置的全部目录授权？')) tunnelAction('location-mcp-revoke-directories', '目录授权已收回。')
          }}>收回目录权限</Button>}
          {!!tunnel?.commandRequests?.length && <Button type="button" variant="outline" onClick={() => {
            if (confirm('收回此位置的全部命令授权？')) tunnelAction('location-mcp-revoke-commands', '命令授权已收回。')
          }}>收回命令权限</Button>}
        </div>
      </Section>}
      <div className="management-actions">
        <Button type="submit" value="test" variant="outline">保存并测试连接</Button>
        {!local && !managed && os === 'linux' && !desk?.isMobileWeb && <Button type="button" variant="outline" onClick={() => {
          const form = formRef.current
          if (form?.reportValidity()) setupSsh(readLocation(form))
        }}>配置免密登录</Button>}
        {location && !local && !managed && <Button type="button" variant="destructive" onClick={() => {
          if (confirm('删除此 SSH 位置？')) void action.run(async () => {
            await desk!['location-delete'](location.id); select(undefined)
          }, '无法删除位置，请先移除角色和项目对它的引用。')
        }}>删除位置</Button>}
      </div>
      {output && <pre className="management-output">{output}</pre>}
    </fieldset>
  </form>
  {sshDraft && <dialog className="workspace-dialog" aria-label="输入 SSH 登录密码"
    ref={node => { if (node && !node.open) node.showModal() }} onClose={() => setSshDraft(undefined)}>
    <div className="workspace-dialog-controls">
      <Button type="button" size="icon-sm" variant="ghost" className="workspace-dialog-close"
        aria-label="关闭弹窗" title="关闭" onClick={() => setSshDraft(undefined)}><X aria-hidden="true" /></Button>
    </div>
    <form className="chat-settings-form" onSubmit={event => {
      event.preventDefault()
      const field = event.currentTarget.elements.namedItem('password') as HTMLInputElement
      const password = field.value
      field.value = ''
      const draft = sshDraft
      setSshDraft(undefined)
      if (password) setupSsh(draft, password)
    }}>
      <h2>输入 SSH 登录密码</h2>
      <p>{sshDraft.username}@{sshDraft.host}:{sshDraft.port}</p>
      <p>仅用此密码登录一次，将公钥添加到这个账号。不会保存登录密码。</p>
      <label>服务器登录密码<input name="password" type="password" maxLength={4096} required autoComplete="off" /></label>
      <footer><Button type="button" variant="ghost" onClick={() => setSshDraft(undefined)}>取消</Button>
        <Button type="submit">配置免密登录</Button></footer>
    </form>
  </dialog>}
  </main>
}
