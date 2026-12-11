import { useEffect, useState } from 'react'
import { desk, themePreferences, type AppUpdate, type ThemePreference, type WorkspaceSnapshot } from '@/api/desk'
import type { PhoneState } from '@/api/management'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { switchToLegacy } from '@/components/workbench-menu'
import { Feedback, ManagementList, Section, useManagementAction } from './shared'
import { About } from './about'

const panels = [{ id: 'general', label: '通用设置' }, { id: 'notifications', label: '通知设置' }, { id: 'cli', label: '更新中心' },
  { id: 'phone', label: '手机连接' }, { id: 'about', label: '关于' }] as const
export type SettingsSection = (typeof panels)[number]['id']
const palette: Record<ThemePreference, string[]> = {
  system: ['#fff', '#1a1e25', '#117342'], light: ['#e9edf0', '#fff', '#117342'],
  eyecare: ['#d3e1d4', '#e7f0e6', '#18683e'], 'warm-paper': ['#e0d6c4', '#f3ede1', '#276642'],
  'mist-blue': ['#d7e2ea', '#ecf1f5', '#1b637b'], dark: ['#12151a', '#1a1e25', '#18964c'],
  'forest-night': ['#101713', '#1b2520', '#59bb83'], 'warm-night': ['#151211', '#241e1b', '#65ba89'],
}

export function SettingsPage({ snapshot, section, chooseSection }: {
  snapshot: WorkspaceSnapshot
  section: SettingsSection; chooseSection: (value: SettingsSection) => void
}) {
  return <>
    <ManagementList title="设置" items={[...panels]} selected={section}
      choose={id => { const panel = panels.find(item => item.id === id); if (panel) chooseSection(panel.id) }} />
    <main className="management-main">
      {section === 'general' && <GeneralSettings value={snapshot.settings} />}
      {section === 'notifications' && <NotificationSettings snapshot={snapshot} />}
      {section === 'cli' && <UpdateCenter snapshot={snapshot} />}
      {section === 'phone' && (desk?.isMobileWeb ? <div className="management-editor"><h2>手机连接</h2><p>已连接到工作台。可在电脑端管理配对和访问权限。</p></div> : <PhoneSettings initial={snapshot.phoneBridge} />)}
      {section === 'about' && <About version={snapshot.appVersion} />}
    </main>
  </>
}

function GeneralSettings({ value }: { value: WorkspaceSnapshot['settings'] }) {
  const action = useManagementAction()
  return <div className="management-editor">
    <header><h2>通用设置</h2></header><Feedback {...action} />
    <Section title="界面版本">
      <p>当前使用新版。聊天和设置与旧版共用。</p>
      <Button onClick={() => void action.run(switchToLegacy, '无法切换界面，请先结束任务并关闭终端。')}>切换到旧版界面</Button>
    </Section>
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

function NotificationSettings({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const action = useManagementAction()
  const reminder = snapshot.phoneBridge?.expiryPreferences || { enabled: true, days: 7 }
  const [enabled, setEnabled] = useState(reminder.enabled)
  if (desk?.isMobileWeb) return <div className="management-editor"><h2>通知设置</h2><p>请在电脑端管理工作台通知。</p></div>
  return <form className="management-editor" onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const next = { enabled, days: enabled ? Number(data.get('days')) : reminder.days }
    const reply = data.has('reply')
    const badges = data.has('badges')
    void action.run(async () => {
      if (next.enabled !== reminder.enabled || next.days !== reminder.days) await desk!['phone-expiry-preferences'](next)
      if (reply !== (snapshot.settings.replySound === true)) await desk!['reply-sound-preference'](reply)
      if (badges !== (snapshot.cliUpdates?.reminders !== false)) await desk!['cli-update-preference']('reminders', badges)
      action.setNotice('通知设置已保存。')
    }, '无法保存通知设置。')
  }}>
    <header><h2>通知设置</h2><Button type="submit" disabled={action.busy}>保存设置</Button></header>
    <Feedback {...action} />
    <fieldset disabled={action.busy}>
      <Section title="回复提示音">
        <label className="management-check"><input type="checkbox" name="reply" defaultChecked={snapshot.settings.replySound === true} />回复完成时播放提示音</label>
        <p>默认关闭。群聊有多位角色回复时，讨论结束后只响一次。</p>
      </Section>
      <Section title="连接密钥到期">
        <label className="management-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />在电脑和手机端显示到期提醒</label>
        <label>提前提醒天数<input name="days" type="number" required min={1} defaultValue={reminder.days} disabled={!enabled} /></label>
      </Section>
      <Section title="更新消息">
        <label className="management-check"><input type="checkbox" name="badges" defaultChecked={snapshot.cliUpdates?.reminders !== false} />显示可用更新红点和提示</label>
      </Section>
    </fieldset>
  </form>
}

const engineNames: Record<string, string> = { codex:'Codex CLI', claude:'Claude Code', opencode:'OpenCode', antigravity:'Antigravity', codebuddy:'WorkBuddy', workbuddy:'WorkBuddy', kimi:'Kimi Code', cursor:'Cursor Agent', dsh:'DeepSeek Harness', mcode:'MiniMax Code', zcode:'ZCode' }

function UpdateCenter({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const action = useManagementAction()
  const [update, setUpdate] = useState<AppUpdate>({})
  useEffect(() => {
    if (snapshot.appPackaged && !desk?.isMobileWeb) {
      let active = true
      void desk?.['app-update-status']().then(({ result, version }) => {
        if (active && result) setUpdate(current => current.status ? current : { status: result, version })
      }).catch(() => {})
      return () => { active = false }
    }
  }, [snapshot.appPackaged])
  const updateState: Record<string, string> = {
    available: '发现新版', current: '目前没有可用的应用更新。', 'no-release':'暂无正式发布版本。',
    'no-package':'最新发布暂无适用的 Windows 下载包。', ready:'更新已准备好，安装会保存数据并重启。',
    installed:'已更新。', 'rolled-back':'更新未安装成功，已恢复原版本。',
  }
  const cli = snapshot.cliUpdates
  return <div className="management-editor">
    <header><h2>更新中心</h2></header><Feedback {...action} />
    <Section title="应用更新">
      {snapshot.sourceAppUpdate && !desk?.isMobileWeb ? <>
        <p>当前版本 v{snapshot.appVersion} · Mac {snapshot.sourceAppUpdate.build === 'git' ? 'Git 安装版' : '源码 ZIP 版'}</p>
        <p className="tool-empty">{snapshot.sourceAppUpdate.build === 'git'
          ? <>启动时自动检查正式版。也可退出应用后，在项目目录运行 <code>git pull --ff-only</code>，再重新启动。</>
          : '首次更新会先原地接入官方 Git 仓库，再更新并重启。不会搬动聊天和配置。'}</p>
        <p role="status" data-source-app-update>{snapshot.sourceAppUpdate.error ||
          (snapshot.sourceAppUpdate.status === 'available' ? '发现新版 v' + snapshot.sourceAppUpdate.version :
            snapshot.sourceAppUpdate.status === 'checking' ? '正在检查应用更新…' :
              snapshot.sourceAppUpdate.status === 'current' ? '目前没有可用的应用更新。' :
                snapshot.sourceAppUpdate.status === 'no-release' ? 'GitHub 上暂无正式发布版本。' : '等待启动检查。')}</p>
        <div className="management-actions">
          <Button disabled={action.busy || snapshot.sourceAppUpdate.status === 'checking'} onClick={() => void action.run(async () => {
            await desk!['app-update-check']()
          }, '无法检查应用更新。')}>检查应用更新</Button>
          {snapshot.sourceAppUpdate.status === 'available' && <Button disabled={action.busy}
              onClick={() => void action.run(async () => { await desk!['app-update-install']() }, '无法安装应用更新。')}>更新并重启</Button>}
        </div>
      </> : snapshot.appPackaged && !desk?.isMobileWeb ? <>
        <p>当前版本 v{snapshot.appVersion}</p>
        <p role="status">{update.error || updateState[update.status || '']}{update.status === 'available' && update.version ? ' v' + update.version : ''}</p>
        <div className="management-actions">
          <Button disabled={action.busy} onClick={() => void action.run(async () => setUpdate(await desk!['app-update-check']()), '无法检查应用更新。')}>检查应用更新</Button>
          {update.status === 'available' && <Button disabled={action.busy} onClick={() => void action.run(async () => {
            if (update.direct) { await desk!['app-update-prepare'](); setUpdate({ ...update, status: 'ready' }) }
            else await desk!['app-update-download']()
          }, '无法下载或验证应用更新。')}>{update.direct ? '下载更新' : '在浏览器中下载新版'}</Button>}
          {update.status === 'ready' && <Button disabled={action.busy} onClick={() => void action.run(async () => {
            await desk!['app-update-install']()
          }, '无法安装应用更新。')}>更新并重启</Button>}
        </div>
      </> : <p>{desk?.isMobileWeb ? '请在电脑端检查和安装应用更新。' : '源码版请同步源码后重新启动。'}</p>}
    </Section>
    {cli && <Section title="CLI 更新选项">
      <label className="management-check"><Switch checked={cli.autoCheck !== false} disabled={action.busy} aria-label="启动时自动检查更新"
        onCheckedChange={(autoCheck) => void action.run(async () => { await desk!['cli-update-preference']('autoCheck', autoCheck) }, '无法保存自动检查设置。')} />启动时自动检查</label>
      <label className="management-check"><Switch checked={cli.reminders !== false} disabled={action.busy} aria-label="显示更新提醒"
        onCheckedChange={(reminders) => void action.run(async () => { await desk!['cli-update-preference']('reminders', reminders) }, '无法保存提醒设置。')} />显示更新提醒</label>
    </Section>}
    {snapshot.locations.map(location => {
      const local = location.id === 'local'
      const managed = snapshot.claudeUpdate?.locationId === location.id
      const supported = local || location.type === 'ssh' && location.os === 'linux'
      const scan = snapshot.cliLocationScan?.[location.id]
      const rows = cli?.rows ?? []
      return <Section key={location.id} title={location.name}>
        <div className="management-actions">
          <Button disabled={!supported || action.busy || scan?.status === 'checking'} onClick={() => void action.run(async () => {
            const check = desk!['cli-location-scan'](location.id)
            if (local && cli?.canCheckAll) await Promise.all([check, desk!['cli-update-check']()])
            else await check
          }, '无法检查此位置。')}>检查更新</Button>
          {local && !!cli?.count && <Button disabled={action.busy} onClick={() => {
            if (confirm('更新由工作台管理的 CLI？')) void action.run(async () => { await desk!['cli-update-install']() }, '无法更新 CLI。')
          }}>更新全部可用 CLI</Button>}
        </div>
        {managed && <p>下面是 SSH 宿主机的扫描。Relay 托管容器的更新仍可在旧版更新中心操作。</p>}
        {local && rows.map(row => <div className="management-row" key={row.engine}>
          <strong>{engineNames[row.engine] ?? row.engine}</strong>
          <p>{[row.installed && '当前版本 ' + row.installed, row.latest && '最新版本 ' + row.latest].filter(Boolean).join(' · ') || '暂无版本信息'}</p>
          {row.available && !!row.usingManaged && <Button disabled={action.busy || !!row.pending} onClick={() => {
            if (confirm('更新此 CLI？')) void action.run(async () => { await desk!['cli-update-install'](row.engine) }, '无法更新 CLI。')
          }}>更新</Button>}
        </div>)}
        {scan?.status === 'failed' && <p role="status">无法扫描此位置，请到「位置」测试连接后重试。</p>}
        {scan?.status === 'checking' && <p role="status">正在检查版本并查找已安装的 Agent…</p>}
        {!supported && <p>此位置不支持 CLI 扫描。</p>}
        {scan?.rows?.map((row, index) => <div className="management-row" key={row.engine + ':' + index}>
          <strong>{engineNames[row.engine] ?? row.engine}</strong>
          <p>{[
            row.unconfigured ? '已安装，未配置为角色' : row.roles.join('、'),
            row.installed ? '当前版本 ' + row.installed : row.file ? '未识别版本' : '未找到程序',
            row.latest && '官方最新公开版 ' + row.latest,
            !row.supported && '当前未适配在此位置运行',
          ].filter(Boolean).join(' · ')}</p>
        </div>)}
        {scan?.status === 'complete' && !scan.rows?.some(row => row.unconfigured) && <p>未发现其他已安装的 Agent。</p>}
      </Section>
    })}
    <Button variant="outline" disabled={action.busy} onClick={() => void action.run(switchToLegacy, '无法切换到旧版。')}>前往旧版完整设置</Button>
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
