import { useState, type Ref } from 'react'
import { Activity, ArrowLeft, ChartNoAxesColumnIncreasing, CircleHelp, Coffee, Ellipsis, LogOut, Palette, RotateCw } from 'lucide-react'
import { Popover } from 'radix-ui'
import { actionError, desk, themePreferences, type ThemePreference, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

const actionGroups = [[
  { id: 'workbench-support', label: '帮助与反馈', Icon: CircleHelp },
], [
  { id: 'workbench-restart', label: '重启工作台', Icon: RotateCw },
  { id: 'workbench-quit', label: '退出工作台', Icon: LogOut },
]] as const

export async function switchToLegacy() {
  if (desk?.isMobileWeb) {
    const url = new URL(location.href)
    url.searchParams.set('ui', 'legacy')
    location.assign(url)
    return
  }
  // Persist the currently visible draft before the desktop may relaunch.
  await (window as Window & { saveDraftNow?: () => Promise<unknown> }).saveDraftNow?.()
  await desk?.['ui-switch']('legacy')
}

export function WorkbenchMenu({ settings, triggerRef, openUsage }: {
  settings?: WorkspaceSnapshot['settings']; triggerRef: Ref<HTMLButtonElement>; openUsage: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function run(operation: () => Promise<void>, fallback: string, close = false) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await operation()
      if (close) setOpen(false)
    } catch (reason) {
      setError(actionError(reason, fallback))
    } finally {
      setPending(false)
    }
  }

  function renderAction({ id, label, Icon }: typeof actionGroups[number][number]) {
    return <Button key={id} variant="ghost" size="sm" disabled={!desk || pending}
      onClick={() => void run(() => desk![id](), '无法执行“' + label + '”，请重试。', true)}>
      <Icon data-icon="inline-start" aria-hidden="true" />{label}
    </Button>
  }

  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <Button ref={triggerRef} className="app-menu-trigger" variant="ghost" size="icon-sm" aria-label="工作台设置" title="工作台设置">
        <Ellipsis aria-hidden="true" />
      </Button>
    </Popover.Trigger>
    <Popover.Content className="app-menu-panel" aria-label="工作台设置" align="end" sideOffset={8} collisionPadding={12}
      onCloseAutoFocus={(event) => {
        if (document.querySelector('.workspace-dialog[open]')) event.preventDefault()
      }}>
      <div className="app-menu-preferences">
        <label className="app-menu-theme">
          <span><Palette aria-hidden="true" />界面主题</span>
          <select value={settings?.theme ?? 'system'} disabled={!settings || pending} onChange={(event) => {
            const value = event.currentTarget.value as ThemePreference
            void run(() => desk!['theme-set'](value), '无法保存主题，请重试。')
          }}>
            {themePreferences.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="app-menu-awake">
          <span><Coffee aria-hidden="true" />保持唤醒</span>
          <Switch checked={settings?.keepAwake === true} aria-label="保持唤醒" disabled={!settings || pending}
            onCheckedChange={(checked) => {
              if (settings) void run(() => desk!.settings({ keepAwake: checked, maxJobs: settings.maxJobs }), '无法更改唤醒设置。')
            }} />
        </label>
      </div>
      <div className="app-menu-group">
        <Button variant="ghost" size="sm" disabled={!settings} onClick={() => { setOpen(false); openUsage() }}>
          <ChartNoAxesColumnIncreasing data-icon="inline-start" aria-hidden="true" />帐号用量
        </Button>
        <Button variant="ghost" size="sm" disabled={!desk || pending} onClick={() => { setOpen(false); window.deskResources.open() }}>
          <Activity data-icon="inline-start" aria-hidden="true" />资源中心
        </Button>
        {actionGroups[0].map(renderAction)}
        <Button variant="ghost" size="sm" disabled={!desk || pending} onClick={() =>
          void run(() => switchToLegacy(), '无法切换到旧版，请先结束任务并关闭终端。', true)}>
          <ArrowLeft data-icon="inline-start" aria-hidden="true" />切换到旧版界面
        </Button>
      </div>
      <div className="app-menu-group">{actionGroups[1].map(renderAction)}</div>
      {error && <p className="app-menu-error" role="alert">{error}</p>}
    </Popover.Content>
  </Popover.Root>
}
