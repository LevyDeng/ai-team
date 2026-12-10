import { useEffect, useState } from 'react'
import { desk, themePreferences, type ThemePreference, type WorkspaceSnapshot } from '@/api/desk'
import type { SendShortcut } from '@/lib/send-shortcut'
import type { PhoneState } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'

const panels = [{ id: 'general', label: '通用设置' }, { id: 'cli', label: 'CLI 更新' },
  { id: 'phone', label: '手机连接' }, { id: 'about', label: '关于与快捷键' }]
const palette: Record<ThemePreference, string[]> = {
  system: ['#fff', '#1a1e25', '#117342'], light: ['#e9edf0', '#fff', '#117342'],
  eyecare: ['#d3e1d4', '#e7f0e6', '#18683e'], 'warm-paper': ['#e0d6c4', '#f3ede1', '#276642'],
  'mist-blue': ['#d7e2ea', '#ecf1f5', '#1b637b'], dark: ['#12151a', '#1a1e25', '#18964c'],
  'forest-night': ['#101713', '#1b2520', '#59bb83'], 'warm-night': ['#151211', '#241e1b', '#65ba89'],
}

export function SettingsPage({ snapshot, shortcut, changeShortcut }: { snapshot: WorkspaceSnapshot; shortcut: SendShortcut; changeShortcut: (value: SendShortcut) => void }) {
  const [section, setSection] = useState('general')
  return <>
    <ManagementList title="设置" items={panels} selected={section} choose={setSection} />
    <main className="management-main">
      {section === 'general' && <GeneralSettings value={snapshot.settings} />}
      {section === 'cli' && <CliSettings value={snapshot.cliUpdates} />}
      {section === 'phone' && (desk?.isMobileWeb ? <div className="management-editor"><h2>手机连接</h2><p>已连接到工作台。可在电脑端管理配对和访问权限。</p></div> : <PhoneSettings initial={snapshot.phoneBridge} />)}
      {section === 'about' && <About version={snapshot.appVersion} shortcut={shortcut} changeShortcut={changeShortcut} />}
    </main>
  </>
}

function GeneralSettings({ value }: { value: WorkspaceSnapshot['settings'] }) {
  const action = useManagementAction()
  return <div className="management-editor">
    <header><h2>通用设置</h2></header><Feedback {...action} />
    <Section title="外观">
      <div className="theme-options" role="group" aria-label="界面主题">
        {themePreferences.map(([id, label]) => <Button key={id} variant="outline" aria-pressed={value.theme === id} disabled={action.busy}
          onClick={() => void action.run(async () => { await desk!['theme-set'](id) }, '无法保存主题。')}>
          <span className="theme-colors" aria-hidden="true">{palette[id].map((color) => <i key={color} style={{ backgroundColor: color }} />)}</span>{label}
        </Button>)}
      </div>
    </Section>
    <form key={JSON.stringify([value.keepAwake, value.maxJobs])} onSubmit={(event) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void action.run(async () => {
        await desk!.settings({ keepAwake: data.has('keepAwake'), maxJobs: Number(data.get('maxJobs')) })
        action.setNotice('运行设置已保存。')
      }, '无法保存运行设置，请检查讨论上限。')
    }}>
      <Section title="运行与唤醒">
        <label className="management-check"><input name="keepAwake" type="checkbox" defaultChecked={value.keepAwake} />保持电脑唤醒</label>
        <label>同时运行的讨论上限<input name="maxJobs" type="number" min={1} max={8} required defaultValue={value.maxJobs} /></label>
        <Button type="submit" disabled={action.busy}>保存运行设置</Button>
      </Section>
    </form>
  </div>
}

const updateStatuses: Record<string, string> = {
  checking: '正在检查…', installing: '正在更新…', failed: '操作失败', checked: '已检查', installed: '已更新',
  started: '更新已启动', skipped: '已跳过', current: '已是最新版本',
}
function CliSettings({ value }: { value?: WorkspaceSnapshot['cliUpdates'] }) {
  const action = useManagementAction()
  const busy = action.busy || Boolean(value?.batch)
  function update(operation: 'cli-update-check' | 'cli-update-install', engine?: string) {
    if (operation === 'cli-update-install' && !confirm('更新正在由工作台管理的 CLI？')) return
    void action.run(async () => {
      const result = await desk![operation](engine)
      if (result === 'failed' || (typeof result === 'object' && result && 'status' in result && result.status === 'failed')) {
        throw new Error('CLI 操作失败，请检查网络及安装目录权限。')
      }
      action.setNotice('操作已结束，请查看各 CLI 的状态。')
    }, 'CLI 操作失败，请检查网络及安装目录权限。')
  }
  return <div className="management-editor">
    <header><h2>CLI 更新</h2></header><Feedback {...action} />
    {value ? <>
      <Section title="更新选项">
        <label className="management-check"><Switch checked={value.autoCheck !== false} aria-label="启动时自动检查更新" disabled={busy}
          onCheckedChange={(checked) => void action.run(async () => {
            await desk!['cli-update-preference']('autoCheck', checked)
          }, '无法保存自动检查设置。')} />启动时自动检查更新</label>
        <label className="management-check"><Switch checked={value.reminders !== false} aria-label="显示更新提醒" disabled={busy}
          onCheckedChange={(checked) => void action.run(async () => {
            await desk!['cli-update-preference']('reminders', checked)
          }, '无法保存更新提醒设置。')} />显示更新提醒</label>
        <div className="management-actions">
          <Button variant="outline" disabled={busy || !value.canCheckAll} onClick={() => update('cli-update-check')}>检查全部更新</Button>
          <Button disabled={busy || !value.count} onClick={() => update('cli-update-install')}>更新全部可用 CLI</Button>
        </div>
      </Section>
      <Section title="已发现的 CLI">
        {!value.rows.length && <p>暂无可检查的 CLI。</p>}
        {value.rows.map((row) => <div className="management-row" key={row.engine}>
          <div><strong>{row.engine}</strong><p>{row.installed || '暂无版本信息'}{row.latest ? ' → ' + row.latest : ''} · {
            updateStatuses[row.pending || row.status || ''] || (row.available ? '有可用更新' : row.usingManaged ? '由工作台管理' : '使用外部安装')
          }</p></div>
          <div className="management-actions">
            <Button variant="ghost" size="sm" disabled={busy || !!row.pending || !row.usingManaged} onClick={() => update('cli-update-check', row.engine)}>检查</Button>
            {row.available && row.usingManaged && <Button size="sm" disabled={busy || !!row.pending} onClick={() => update('cli-update-install', row.engine)}>更新</Button>}
          </div>
        </div>)}
      </Section>
    </> : <p>暂无 CLI 更新状态。</p>}
  </div>
}

function PhoneSettings({ initial }: { initial?: PhoneState | null }) {
  const [response, setResponse] = useState<{ baseline: typeof initial; value: PhoneState }>()
  const value = response?.baseline === initial ? response?.value || initial : initial
  const action = useManagementAction()
  const [issuedKey, setIssuedKey] = useState<{ id: string; key: string }>()
  const pairing = value?.pairing
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])
  const perform = (request: () => Promise<PhoneState>, message?: string) => void action.run(async () => {
    setResponse({ baseline: initial, value: await request() })
    if (message) action.setNotice(message)
  }, '手机连接操作未完成，请检查网络、端口或隧道状态。')

  return <div className="management-editor">
    <header><h2>手机连接</h2><Button variant="outline" disabled={action.busy} onClick={() => perform(() => desk!['phone-status']())}>刷新状态</Button></header>
    <Feedback {...action} />
    {value && <>
      <form key={JSON.stringify([value.displayAddress, value.preferredPort])} onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        perform(() => desk!['phone-start']({ displayAddress: String(data.get('address')), port: Number(data.get('port')) }), '连接服务已启动。')
      }}>
        <Section title="局域网连接">
          <p>{value.running ? '连接服务已启动' : '连接服务未启动'}{value.lanUrl ? ' · ' + value.lanUrl : ''}</p>
          <div className="management-fields">
            <label>网卡地址<select name="address" defaultValue={value.displayAddress}>
              {!value.addresses.some((item) => item.address === value.displayAddress) && <option>{value.displayAddress}</option>}
              {value.addresses.map(({ address }) => <option key={address}>{address}</option>)}
            </select></label>
            <label>端口<input name="port" type="number" min={1024} max={65535} required defaultValue={value.preferredPort} /></label>
          </div>
          <div className="management-actions">
            <Button type="submit" disabled={action.busy}>{value.running ? '应用网卡与端口' : '开启连接服务'}</Button>
            {value.running && <>
              <Button type="button" variant="outline" disabled={action.busy}
                onClick={() => perform(() => desk!['phone-pair']({ mode: 'lan', address: value.displayAddress }))}>生成局域网配对码</Button>
              <Button type="button" variant="ghost" disabled={action.busy} onClick={() => perform(() => desk!['phone-stop'](), '连接服务已停止。')}>停止服务</Button>
            </>}
          </div>
        </Section>
      </form>
      {value.remoteTunnelSupported && <form key={JSON.stringify([value.publicBaseUrl, value.remoteLocationId, value.remoteEnabled])}
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          perform(() => desk!['phone-settings']({ remoteEnabled: data.has('public'), remoteLocationId: String(data.get('location')),
            publicBaseUrl: String(data.get('url')) }), '公网设置已保存。')
        }}>
        <Section title="公网连接">
          <label className="management-check"><input type="checkbox" name="public" defaultChecked={value.remoteEnabled} />启用公网连接</label>
          <div className="management-fields">
            <label>网关 HTTPS 地址<input name="url" type="url" defaultValue={value.publicBaseUrl} /></label>
            <label>隧道位置<select name="location" defaultValue={value.remoteLocationId}>
              <option value="">自动选择</option>
              {value.remoteTunnel.candidates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          </div>
          <div className="management-actions">
            <Button type="submit" disabled={action.busy}>保存公网设置</Button>
            {value.remoteEnabled && value.running && <Button type="button" variant="outline" disabled={action.busy}
              onClick={() => perform(() => desk!['phone-pair']({ mode: 'public', baseUrl: value.publicBaseUrl }))}>生成公网配对码</Button>}
          </div>
        </Section>
      </form>}
      {pairing && <Section title="手机配对">
        {pairing.expiresAt > now ? <div className="phone-pairing"><img src={pairing.qr} alt="手机配对二维码" />
          <div><p>请在手机上扫描，{Math.ceil((pairing.expiresAt - now) / 1000)} 秒后过期。</p>
            <Button variant="outline" disabled={action.busy} onClick={() => void action.run(async () => {
              await desk!.copy(pairing.url); action.setNotice('已复制配对链接。')
            }, '无法复制配对链接。')}>复制配对链接</Button></div></div> : <p>配对码已过期，请重新生成。</p>}
      </Section>}
      <form onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        void action.run(async () => {
          const key = await desk!['phone-key-create']({ name: String(data.get('name')).trim(), days: Number(data.get('days')) })
          setIssuedKey(key)
          form.reset()
        }, '无法生成连接密钥，请检查设备名称、有效期和已授权设备数量。')
      }}>
        <Section title="连接密钥">
          <div className="management-fields">
            <label>设备名称<input name="name" required maxLength={60} /></label>
            <label>有效天数<input name="days" type="number" required min={1} defaultValue={value.defaultDeviceDays} /></label>
          </div>
          <Button type="submit" disabled={action.busy}>生成连接密钥</Button>
          {issuedKey && <>
            <p>请复制密钥到手机。离开此设置后将无法再次查看密钥。</p>
            <label>新连接密钥<input value={issuedKey.key} readOnly autoComplete="off" /></label>
            <div className="management-actions">
              <Button type="button" variant="outline" onClick={() => void action.run(async () => {
                await desk!.copy(issuedKey.key)
                action.setNotice('密钥已复制。')
              }, '无法复制密钥。')}>复制密钥</Button>
              <Button type="button" variant="ghost" onClick={() => setIssuedKey(undefined)}>隐藏密钥</Button>
            </div>
          </>}
        </Section>
      </form>
      <Section title="已连接设备">
        <label className="management-check"><Switch checked={value.allowSensitiveRemote} disabled={action.busy}
          aria-label="允许手机端执行敏感操作" onCheckedChange={(checked) => {
            if (!checked || confirm('允许已配对的手机执行敏感操作？')) perform(() => desk!['phone-settings']({ allowSensitiveRemote: checked }))
          }} />允许手机端执行敏感操作</label>
        {!value.devices.length && <p>暂无已配对设备。</p>}
        {value.devices.map((device) => <div className="management-row" key={device.id}>
          <div><p>{device.name} · {device.online ? '在线' : '离线'}</p>
            <small>{new Date(device.expiresAt).toLocaleString('zh-CN')} 到期</small></div>
          <div className="management-actions">
            <Button variant="outline" size="sm" disabled={action.busy} onClick={() => {
              if (confirm(`为此设备续期 ${value.defaultDeviceDays} 天？`)) {
                perform(() => desk!['phone-key-renew'](device.id, value.defaultDeviceDays), '设备授权已续期。')
              }
            }}>续期</Button>
            <Button variant="outline" size="sm" disabled={action.busy} onClick={() => {
              if (confirm('撤销此设备的访问权限？')) {
                if (issuedKey?.id === device.id) setIssuedKey(undefined)
                perform(() => desk!['phone-revoke'](device.id), '设备访问权限已撤销。')
              }
            }}>撤销访问</Button>
          </div>
        </div>)}
      </Section>
    </>}
  </div>
}

function About({ version, shortcut, changeShortcut }: { version: string; shortcut: SendShortcut; changeShortcut: (value: SendShortcut) => void }) {
  const action = useManagementAction()
  const modifier = desk?.platform === 'darwin' ? '⌘' : 'Ctrl'
  return <div className="management-editor">
    <header><h2>关于与快捷键</h2></header><Feedback {...action} />
    <Section title="AI 小队"><p>版本 {version}</p>
      <Button variant="outline" onClick={() => void action.run(async () => { await desk!['workbench-support']() }, '无法打开帮助页面。')}>帮助与反馈</Button>
    </Section>
    <Section title="对话快捷键">
      <label>发送快捷键<select value={shortcut} onChange={(event) => {
        const next = event.target.value as SendShortcut
        void action.run(async () => { changeShortcut(next); action.setNotice('发送快捷键已保存。') }, '无法保存发送快捷键。')
      }}><option value="enter">Enter 发送</option><option value="ctrl-enter">{modifier} + Enter 发送</option></select></label>
      <dl className="shortcuts">
      <div><dt>输入换行</dt><dd>{shortcut === 'enter' && <><kbd>Shift</kbd> + </>}<kbd>Enter</kbd></dd></div>
      <div><dt>点名角色</dt><dd><kbd>@</kbd></dd></div>

    </dl></Section>
  </div>
}
