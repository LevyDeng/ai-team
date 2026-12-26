import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { desk, type Project, type WorkspaceSnapshot } from '@/api/desk'
import type { Location, RoleSettings } from '@/api/management'
import { Feedback, useManagementAction } from '@/components/manage/shared'
import { useRoleFilter } from '@/components/manage/role-tree'
import { Button } from '@/components/ui/button'
import './project-settings.css'

const tabs = [['general', '常规'], ['roles', '角色'], ['collaboration', '协作']] as const
type Tab = typeof tabs[number][0]
type Directory = Project['directories'][number] & { key: number }
const projectApi = desk as (typeof desk & { 'project-save'(project: Omit<Project, 'id'> & { id?: string }): Promise<Project> })
const dutyLimit = 240
const inviteLimits = [1, 2, 3, 4, 5]
const dutyExamples = [
  ['网页操作', '负责网页操作，复现问题并截图。遇到登录时请用户接手。'],
  ['代码审查', '审查代码改动，列出可能的回归、复现条件和需要补充的验证。'],
  ['资料整理', '收集并核对资料，整理结论和出处。'],
]

export function ProjectSettings({ project, roles, folders, locations, settings, close, onCreated }: {
  folders?: WorkspaceSnapshot['roleFolders']
  project?: Project; roles: RoleSettings[]; locations: Location[]; settings?: WorkspaceSnapshot['settings']; close: () => void
  onCreated?: (id: string) => void
}) {
  const [tab, setTab] = useState<Tab>('general')
  const [name, setName] = useState(project?.name || '')
  const localId = locations.find(item => item.type === 'local')?.id || locations[0]?.id || ''
  const [directories, setDirectories] = useState<Directory[]>(() => project?.directories.map((directory, key) => ({ ...directory, key })) ??
    [{ key: 0, locationId: localId, path: '' }])
  const nextKey = useRef(directories.length)
  const [members, setMembers] = useState(() => project?.roleIds || roles.filter(role => role.enabled !== false).map(role => role.id))
  const [focused, setFocused] = useState(members[0])
  const [duties, setDuties] = useState(project?.roleDuties || {})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [allowGuestMentions, setGuestMentions] = useState(project?.allowGuestMentions !== false)
  const [overviewPrivate, setOverviewPrivate] = useState(project?.overviewPrivate === true)
  const [inviteAllowed, setInviteAllowed] = useState(String(project?.aiInvites?.allowed ?? ''))
  const [inviteLimit, setInviteLimit] = useState(String(project?.aiInvites?.limit ?? ''))
  const [validation, setValidation] = useState('')
  const action = useManagementAction()
  const member = roles.find(role => role.id === focused && members.includes(role.id))
  const overriding = Boolean(member && Object.hasOwn(duties, member.id))
  const filter = useRoleFilter(folders)
  const roleCandidates = roles.filter(role => filter.matches(role) && (role.enabled !== false || members.includes(role.id)) &&
    [role.name, filter.path(role.folderId), role.description, role.model, role.engine, role.provider]
      .filter(Boolean).join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const effectiveAllowed = inviteAllowed === '' ? (settings?.aiInvites?.allowed ?? false) : inviteAllowed === 'true'
  const effectiveLimit = inviteLimit === '' ? (settings?.aiInvites?.limit ?? 2) : Number(inviteLimit)

  function selectTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = ({ ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1 } as Record<string, number>)[event.key]
    if (next === undefined) return
    event.preventDefault()
    const id = tabs[next][0]
    setTab(id)
    document.getElementById('project-settings-tab-' + id)?.focus()
  }

  function updateDirectory(key: number, update: Partial<Directory>) {
    setDirectories(rows => rows.map(row => row.key === key ? { ...row, ...update } : row))
  }

  function toggleMember(id: string, checked: boolean) {
    const next = checked ? [...members, id] : members.filter(item => item !== id)
    setMembers(next)
    if (!next.includes(focused)) setFocused(next[0])
  }

  function updateDuty(id: string, value?: string) {
    setDuties(current => {
      if (value !== undefined) return { ...current, [id]: value }
      const next = { ...current }
      delete next[id]
      return next
    })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!desk) return
    if (!name.trim() || /[()（）]/.test(name) || !directories.length || directories.some(row => !row.path.trim())) {
      setTab('general')
      setValidation('请填写项目名称和工作目录，项目名称不能包含括号。')
      return
    }
    setValidation('')
    await action.run(async () => {
      const saved = await projectApi!['project-save']({
        id: project?.id, name: name.trim(), allowGuestMentions, overviewPrivate, roleIds: members,
        directories: directories.map(({ locationId, path, worktreeRoot, worktreeSetup }) =>
          ({ locationId, path: path.trim(), worktreeRoot, worktreeSetup })),
        roleDuties: Object.fromEntries(members.filter(id => Object.hasOwn(duties, id)).map(id => [id, duties[id]])),
        aiInvites: { ...(inviteAllowed && { allowed: inviteAllowed === 'true' }), ...(inviteLimit && { limit: Number(inviteLimit) }) },
      })
      if (!project) onCreated?.(saved.id)
      close()
    }, '无法保存项目设置。请检查目录是否使用对应位置的绝对路径。')
  }

  return <form className="project-settings" onSubmit={event => void save(event)} noValidate>
    <h2>{project ? '项目设置' : '新建项目'}</h2>
    <div role="tablist" aria-label="项目设置" className="project-settings-tabs">
      {tabs.map(([id, label], index) => <Button key={id} role="tab" id={'project-settings-tab-' + id}
        aria-controls={'project-settings-pane-' + id} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        variant={tab === id ? 'secondary' : 'ghost'} type="button" onClick={() => setTab(id)}
        onKeyDown={event => selectTab(event, index)}>{label}</Button>)}
    </div>

    <fieldset disabled={action.busy}>
      <section className="project-settings-pane" role="tabpanel" id="project-settings-pane-general"
        aria-labelledby="project-settings-tab-general" hidden={tab !== 'general'}>
        <label>项目名称<input value={name} maxLength={100} onChange={event => setName(event.target.value)} required /></label>
        <div><h3>项目工作目录</h3><p>首个目录默认打开。请为角色的运行位置配置目录。</p></div>
        {directories.map(row => <div key={row.key} className="project-settings-directory">
          <select aria-label="目录所在位置" value={row.locationId} onChange={event => updateDirectory(row.key, { locationId: event.target.value })}>
            {locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <input aria-label="项目目录路径" value={row.path} maxLength={2000} required onChange={event => updateDirectory(row.key, { path: event.target.value })} />
          {!desk?.isMobileWeb && locations.some(item => item.id === row.locationId && item.type === 'local') &&
            <Button type="button" size="sm" variant="outline" onClick={() => void action.run(async () => {
              const [chosen] = await desk!.pick('folder', row.path)
              if (chosen) updateDirectory(row.key, { path: chosen })
            }, '无法打开目录选择器。')}>浏览…</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={directories.length === 1}
            onClick={() => setDirectories(rows => rows.filter(item => item.key !== row.key))}>移除目录</Button>
        </div>)}
        <div className="project-settings-actions"><Button type="button" size="sm" variant="outline"
          disabled={!locations.length || directories.length >= 12}
          onClick={() => { const key = nextKey.current++; setDirectories(rows => [...rows, { key, locationId: locations.find(item => item.type === 'local')?.id || locations[0].id, path: '' }]) }}>添加目录</Button>
          {project && settings?.projectOrder === 'manual' && ([-1, 1] as const).map(offset => <Button key={offset} type="button" size="sm" variant="ghost"
            onClick={() => void action.run(async () => {
              await desk!['project-move'](project.id, offset)
              action.setNotice('项目顺序已更新。')
            }, '无法调整项目顺序。')}>{offset === -1 ? '上移项目' : '下移项目'}</Button>)}
        </div>
        {desk?.git && <details className="git-chooser"><summary>工作树设置<small>可选</small></summary>
          {directories.map(row => <div className="git-fields" key={row.key}>
            <bdi>{row.path || '请先填写项目工作目录'}</bdi>
            <label>工作树根目录<input value={row.worktreeRoot || ''} maxLength={2000} placeholder="留空使用仓库同级的「仓库名-worktrees」"
              onChange={event => updateDirectory(row.key, { worktreeRoot:event.target.value })} /></label>
            <label>初始化命令<input value={row.worktreeSetup || ''} maxLength={1000} placeholder="例如 npm ci"
              onChange={event => updateDirectory(row.key, { worktreeSetup:event.target.value })} /></label>
            <p>需在 Git 面板确认后才会在工作树终端执行。请勿在命令中保存密钥。</p>
          </div>)}
        </details>}
        {project && <section className="project-settings-archive"><h3>危险操作</h3>
          <p>项目和聊天将移出列表并存入本机归档。工作目录和磁盘文件会保留。{desk?.isMobileWeb && '需要在电脑上确认。'}</p>
          <Button type="button" size="sm" variant="destructive" onClick={() => void action.run(async () => {
            if (await desk!['project-delete'](project.id)) close()
          }, '无法删除并归档项目。')}>删除项目并归档</Button>
        </section>}
      </section>

      <section className="project-settings-pane" role="tabpanel" id="project-settings-pane-roles"
        aria-labelledby="project-settings-tab-roles" hidden={tab !== 'roles'}>
        <div className="project-settings-actions"><h3>项目成员</h3><Button type="button" size="sm" variant="outline"
          aria-expanded={pickerOpen} aria-controls="project-settings-role-picker" onClick={() => setPickerOpen(value => !value)}>添加或移除角色</Button></div>
        <div id="project-settings-role-picker" hidden={!pickerOpen}>
          {filter.control}
          <label>搜索角色<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
          {roleCandidates.map(role => <label key={role.id} className="check-row">
            <input type="checkbox" checked={members.includes(role.id)} onChange={event => toggleMember(role.id, event.target.checked)} />{role.name}{role.enabled === false && '（已禁用）'}
          </label>)}
          {!roleCandidates.length && <p>没有匹配的角色。</p>}
        </div>
        <div className="project-settings-members" role="group" aria-label="项目成员分工">
          {members.map(id => roles.find(role => role.id === id)).filter(role => role !== undefined).map(role =>
            <Button key={role.id} type="button" size="sm" variant={role.id === member?.id ? 'secondary' : 'ghost'}
              aria-pressed={role.id === member?.id} onClick={() => setFocused(role.id)}>{role.name}{role.enabled === false && '（已禁用）'}</Button>)}
          {!members.length && <p>还没有项目成员。</p>}
        </div>
        {member && <div className="project-settings-duty">
          <h3>{member.name}的分工</h3>
          {overriding
            ? <><label>分工<textarea rows={3} maxLength={dutyLimit} value={duties[member.id]} onChange={event => updateDuty(member.id, event.target.value)} /></label>
              <p>{duties[member.id].length} / {dutyLimit}</p>
              {!duties[member.id].trim() && <div className="project-settings-actions">{dutyExamples.map(([label, text]) =>
                <Button key={label} type="button" size="sm" variant="ghost" onClick={() => updateDuty(member.id, text)}>{label}</Button>)}</div>}
              <Button type="button" size="sm" variant="outline" onClick={() => updateDuty(member.id)}>恢复继承</Button></>
            : <><p>继承自全局：{member.defaultDuty || '尚未设置分工'}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => updateDuty(member.id, member.defaultDuty || '')}>为本项目自定义</Button></>}
          {member.engine === 'slack-chat' && <p>Slack 私信角色只接收用户输入的正文。</p>}
        </div>}
      </section>

      <section className="project-settings-pane" role="tabpanel" id="project-settings-pane-collaboration"
        aria-labelledby="project-settings-tab-collaboration" hidden={tab !== 'collaboration'}>
        <h3>AI 项目总览</h3>
        <label className="check-row"><input type="checkbox" name="overviewPrivate" checked={overviewPrivate}
          aria-describedby="project-overview-hint" onChange={event => setOverviewPrivate(event.target.checked)} />设为私有项目</label>
        <p id="project-overview-hint">其他项目的 AI 看不到本项目。本项目的 AI 也只能在项目内查看总览和准备转交。你仍可手动跨项目转交。</p>
        <h3>AI 邀请</h3>
        <label>允许 AI 邀请其他成员<select value={inviteAllowed} onChange={event => setInviteAllowed(event.target.value)}>
          <option value="">继承全局</option><option value="false">禁止</option><option value="true">允许</option>
        </select></label>
        <label>每条用户消息的邀请上限<select value={inviteLimit} onChange={event => setInviteLimit(event.target.value)}>
          <option value="">继承全局</option>{inviteLimits.map(limit => <option key={limit} value={limit}>{limit} 次</option>)}
        </select></label>
        <p aria-live="polite">当前生效：{effectiveAllowed ? '允许' : '禁止'}（{inviteAllowed ? '本项目设置' : '继承全局'}），每条消息最多 {effectiveLimit} 次（{inviteLimit ? '本项目设置' : '继承全局'}）。</p>
        <p>自动运行的群聊成员共享次数。每次邀请增加一条协作回复。</p>
        <label className="check-row"><input type="checkbox" checked={allowGuestMentions}
          onChange={event => setGuestMentions(event.target.checked)} />用户可点名未入群的项目角色</label>
        <p>被点名的角色只参与这次任务。</p>
      </section>
    </fieldset>
    <Feedback {...action} />
    {validation && <p className="management-error" role="alert">{validation}</p>}
    <footer>
      <Button type="button" variant="ghost" onClick={close}>取消</Button>
      <Button type="submit" disabled={action.busy}>{project ? '保存项目设置' : '创建项目'}</Button>
    </footer>
  </form>
}
