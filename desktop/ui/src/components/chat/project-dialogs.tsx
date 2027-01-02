import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Settings2 } from 'lucide-react'
import { actionError, desk, type Chat, type ImportProject, type Project, type Role, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useRoleFilter } from '@/components/manage/role-tree'
import { ChatAction, handoffTargets, SpeakingOrder, type ChatDestination } from './chat-actions'
import type { GitChoice } from '@/api/git'
import { WorktreeChooser } from '@/components/tools/git-choice'
import '../../../../workbench/mentions.js'

type MentionRole = Role & { guest: boolean; mentionAllowed: boolean }
const mentions = (window as Window & typeof globalThis & { deskMentions: {
  projectGuestIds(chat: Chat, project: Project): string[]
  resolve(text: string, roles: MentionRole[], defaults?: string[]): { content: string }
} }).deskMentions

function handoffText(text: string, chat: Chat, project: Project, roles: Role[]) {
  const guests = mentions.projectGuestIds(chat, project)
  const roster = [...chat.roleIds, ...guests].flatMap(id => roles.filter(role => role.id === id).map(role => ({
    ...role, guest: guests.includes(id), mentionAllowed: !guests.includes(id) || project.allowGuestMentions !== false,
  })))
  return mentions.resolve(text, roster, chat.defaultReplyRoleIds).content
}


export function NewChat({ project, roles, onCreated, close, chat, initialRoleId, snapshot, onOpenChat, onOpenRoleSettings, onRemoved, getDraft, forWorkflow }: {
  project: Project; roles: Role[]; onCreated: (id: string) => void; close: () => void; chat?: Chat; initialRoleId?: string
  snapshot?: WorkspaceSnapshot; onOpenChat?: (result: ChatDestination) => void | Promise<void>
  onOpenRoleSettings?: (roleId: string) => void
  onRemoved?: (id: string) => void; getDraft?: () => string; forWorkflow?: boolean
}) {
  const [selected, setSelected] = useState<string[]>(chat?.roleIds ?? (initialRoleId ? [initialRoleId] : []))
  const [defaults, setDefaults] = useState<string[]>(chat?.defaultReplyRoleIds ?? [])
  const [name, setName] = useState(chat?.name ?? '')
  const [withoutMemory, setWithoutMemory] = useState(false)
  const [gitChoices, setGitChoices] = useState<GitChoice[]>([])
  const [moderator, setModerator] = useState(chat?.moderatorRoleId ?? '')
  const [compression, setCompression] = useState(chat?.moderatorCompression !== false)
  const [allowed, setAllowed] = useState(String(chat?.aiInvites?.allowed ?? ''))
  const [limit, setLimit] = useState(String(chat?.aiInvites?.limit ?? ''))
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  const [action, setAction] = useState<'branch' | 'handoff'>()
  const roleName = (id: string) => roles.find(role => role.id === id)?.name || id
  const enabled = (id: string) => roles.some(role => role.id === id && role.enabled !== false)
  const eligible = selected.filter(id => !['gemini-web', 'slack-chat'].includes(roles.find(role => role.id === id)?.engine || ''))
  const options = roles.filter(role => role.enabled !== false || chat?.roleIds.includes(role.id))
    .sort((a, b) => Number(project.roleIds.includes(b.id)) - Number(project.roleIds.includes(a.id)))
  const folders = useRoleFilter(snapshot?.roleFolders)
  const rows = options.filter(role => {
    if (!folders.matches(role)) return false
    const profile = snapshot?.roles.find(p => p.id === role.id)
    return [role.name, folders.path(role.folderId), profile?.description, role.model, role.engine, profile?.provider,
      snapshot?.locations.find(location => location.id === profile?.locationId)?.name]
      .join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  })
  const targets = chat ? handoffTargets(chat, snapshot?.chats || [], roles) : []
  const firstSpeaker = chat?.roleIds.find(enabled)
  const aiInvites = { ...(allowed && { allowed: allowed === 'true' }), ...(limit && { limit: Number(limit) }) }
  const effectiveAllowed = aiInvites.allowed ?? project.aiInvites?.allowed ?? snapshot?.settings.aiInvites?.allowed ?? false
  const effectiveLimit = aiInvites.limit ?? project.aiInvites?.limit ?? snapshot?.settings.aiInvites?.limit ?? 2
  const allowedSource = allowed ? '本层设置' : project.aiInvites?.allowed !== undefined ? '继承自项目' : '继承自全局'
  const limitSource = limit ? '本层设置' : project.aiInvites?.limit !== undefined ? '继承自项目' : '继承自全局'
  const draft = () => getDraft?.() ?? chat?.draft ?? ''

  function choose(next: string[]) {
    setSelected(next)
    setDefaults(value => value.filter(id => next.includes(id)))
    setModerator(value => next.includes(value) ? value : '')
  }
  async function perform(run: () => Promise<void>, fallback: string) {
    if (submitting.current || !desk) return
    submitting.current = true
    setPending(true); setError('')
    try { await run() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { submitting.current = false; setPending(false) }
  }

  if (chat && action) return <ChatAction key={action} action={action} source={chat} targets={targets} roles={roles}
    projects={snapshot?.projects || [project]} initialText={chat.disbandedAt ? '' : handoffText(draft(), chat, project, roles)}
    back={() => setAction(undefined)} open={async result => {
      if (onOpenChat) await onOpenChat(result)
      else onCreated(result.id)
      close()
    }} />

  return <form className="chat-settings-form" onSubmit={event => {
    event.preventDefault()
    if (!selected.length || chat?.disbandedAt) return
    void perform(async () => {
      const value = {
        name, roleIds: selected, defaultReplyRoleIds: selected.filter(id => defaults.includes(id)),
        moderatorRoleId: selected.length > 1 && eligible.includes(moderator) ? moderator : '',
        moderatorCompression: compression, aiInvites, ...(!chat && withoutMemory ? { withoutMemory } : {}),
      }
      if (chat) await desk!['chat-save']({ id: chat.id, ...value })
      else onCreated((await desk!['chat-add']({ projectId: project.id, ...value, ...(gitChoices.length && {gitChoices}) })).id)
      close()
    }, chat ? '无法保存对话设置。' : '无法创建对话。')
  }}>
    <h2>{chat?.disbandedAt ? '群聊已解散' : chat ? '对话设置' : forWorkflow ? '为工作流新建对话' : '新建对话'}</h2>
    {forWorkflow && <p className="tool-empty">请先选择参与角色。创建对话后会自动打开工作流画板。</p>}
    {desk?.memory && !desk.isMobileWeb && !chat?.disbandedAt && (chat ?
      <Button type="button" size="sm" variant="outline" onClick={() => window.deskMemory.open({
        projectId:project.id, chatId:chat.id, tab:'scope' })}>会话与角色记忆设置</Button> :
      <label><input type="checkbox" checked={withoutMemory} onChange={event => setWithoutMemory(event.target.checked)} /> 无记忆会话（不读取、不整理）</label>)}
    {chat && !chat.disbandedAt && onOpenRoleSettings && <section className="chat-settings-section">
      <h3>本对话角色设置</h3>
      <div className="chat-settings-actions chat-role-shortcuts">
        {chat.roleIds.map(id => {
          const role = roles.find(item => item.id === id)
          return role && <Button key={id} type="button" size="sm" variant="outline" disabled={pending}
            aria-haspopup="dialog" aria-label={role.name + ' · 本对话设置'} onClick={() => onOpenRoleSettings(id)}>
            <Settings2 aria-hidden="true" /><span>{role.name}</span>
          </Button>
        })}
      </div>
    </section>}
    {chat && <div className="chat-settings-actions">
      <Button type="button" size="sm" variant="outline" disabled={pending || !firstSpeaker} onClick={() => setAction('branch')}>新建会话分支</Button>
      <Button type="button" size="sm" variant="outline" disabled={pending || !targets.length} onClick={() => setAction('handoff')}>转交任务</Button>
    </div>}
    {chat?.disbandedAt ? <p>聊天记录仍可查看。</p> : <fieldset disabled={pending}>
      {chat && <p className="tool-empty">保存后下次运行生效；交互连接需重新建立。</p>}
      <label className="dialog-field">对话名称<input value={name} placeholder="可留空，使用角色名或项目讨论组"
        onChange={event => setName(event.currentTarget.value)} maxLength={100} /></label>
      {!chat && <WorktreeChooser project={project} choices={gitChoices} onChange={setGitChoices} />}
      {!!chat?.gitWorktrees?.length && <section className="chat-settings-section"><h3>当前工作树</h3>
        {chat.gitWorktrees.map(item => <bdi className="git-hint" key={item.locationId + item.projectPath}>{item.path}</bdi>)}
        <p className="tool-empty">可在 Git 面板中切换或解除绑定。</p>
      </section>}
      <section className="chat-settings-section"><h3>选择参与角色</h3><p className="tool-empty">选一位单聊，选多位群聊。</p>
        <div className="chat-selected-roles"><span aria-live="polite">已选 {selected.length} 位 · 共 {options.length} 个角色</span>
          <Button type="button" variant="ghost" size="sm" disabled={!selected.length} onClick={() => choose([])}>清空</Button>
          {selected.map(id => <Button key={id} type="button" size="sm" variant="outline" aria-label={'移除' + roleName(id)}
            onClick={() => choose(selected.filter(value => value !== id))}>{roleName(id)} ×</Button>)}
        </div>
        {folders.control}
        <input type="search" aria-label="搜索可选角色" placeholder="搜索角色名称、简介或模型" value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
        <div className="chat-role-choices" role="group" aria-label="可选角色">{rows.map(role => <label key={role.id} className="check-row">
          <Checkbox checked={selected.includes(role.id)} onCheckedChange={checked => choose(
            checked === true ? [...selected, role.id] : selected.filter(id => id !== role.id)
          )} />{role.name}<small>{role.enabled === false ? '已禁用' : project.roleIds.includes(role.id) ? '项目成员' : '可添加'}</small>
        </label>)}</div>
        {!rows.length && <p className="tool-empty">{options.length ? '没有找到匹配的角色，换个关键词试试。' : '请先添加或启用角色。'}</p>}
      </section>
      {selected.length > 1 && <>
        <section className="chat-settings-section"><h3>默认回复角色</h3><p className="tool-empty">未 @ 时由勾选的角色回复；不勾选则全员回复。</p>
          <div role="group" aria-label="默认回复角色">{selected.map(id => <label key={id} className="check-row">
            <Checkbox checked={defaults.includes(id)} onCheckedChange={checked => setDefaults(current =>
              checked === true ? [...current, id] : current.filter(value => value !== id))} />{roleName(id)}
          </label>)}</div>
        </section>
        <section className="chat-settings-section"><h3>发言顺序</h3><p className="tool-empty">从上到下发言；手动 @ 的顺序优先。</p>
          <SpeakingOrder ids={selected} roles={roles} onChange={setSelected} />
        </section>
        {!!eligible.length && <section className="chat-settings-section"><h3>群聊主持人</h3>
          <label className="dialog-field">主持角色<select value={moderator} aria-label="群聊主持人" onChange={event => setModerator(event.currentTarget.value)}>
            <option value="">不指定（各角色共同判断）</option>
            {eligible.map(id => <option key={id} value={id}>{roleName(id)}{enabled(id) ? '' : '（已禁用）'}</option>)}
          </select></label>
          <label className="check-row"><Checkbox checked={compression} disabled={!moderator}
            onCheckedChange={checked => setCompression(checked === true)} />长历史自动压缩，保留原始记录</label>
          <p className="tool-empty">负责接力群聊的长历史压缩和结束判断，使用本对话中的模型设置。</p>
          <p className="tool-empty">每次任务最多压缩 2 次；压缩和结束判断均消耗模型额度。</p>
        </section>}
        {!chat?.workflow && <section className="chat-settings-section"><h3>AI 邀请</h3>
          <label className="dialog-field">允许 AI 邀请其他成员<select value={allowed} onChange={event => setAllowed(event.currentTarget.value)}>
            <option value="">继承上一级</option><option value="false">禁止</option><option value="true">允许</option>
          </select></label>
          <label className="dialog-field">每条用户消息的邀请上限<select value={limit} onChange={event => setLimit(event.currentTarget.value)}>
            <option value="">继承上一级</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} 次</option>)}
          </select></label>
          <p className="tool-empty" aria-live="polite">当前生效 · {effectiveAllowed ? '允许' : '禁止'}（{allowedSource}） · 每条消息最多 {effectiveLimit} 次（{limitSource}）</p>
          <p className="tool-empty">自动运行的群聊成员共享次数。每次邀请增加一条协作回复。</p>
        </section>}
      </>}
      {chat && chat.roleIds.length > 1 && <section className="chat-settings-section"><h3>讨论工具</h3>
        <p className="tool-empty">总结共识、分歧和下一步，消耗模型额度。</p>
        <Button type="button" variant="outline" disabled={!firstSpeaker || !!snapshot?.inputBusy?.[chat.id] || !!snapshot?.running?.[chat.id] ||
          !!chat.inputQueue?.length} onClick={() => void perform(async () => {
            if (!firstSpeaker) return
            await desk!.draft(chat.id, draft())
            await desk!.send({ chatId: chat.id, text: '请总结当前讨论中的共识、分歧、待确认问题和下一步行动。',
              attachmentIds: [], roleIds: [firstSpeaker], rounds: 1, autoStop: chat.autoStop !== false, summary: true, mode: 'queue' })
            close()
          }, '无法总结讨论。')}>总结讨论</Button>
      </section>}
    </fieldset>}
    {chat && <section className="chat-settings-section"><h3>危险操作</h3>
      {!!chat.gitWorktrees?.length && <p className="tool-empty">删除或解散对话会保留工作树和分支。确认不再使用后，可在 Git 面板中移除。</p>}
      {!chat.disbandedAt && chat.roleIds.length > 1 && <>
        <p className="tool-empty">群聊将变为只读，历史记录仍可查看。</p>
        <div><Button type="button" variant="destructive" disabled={pending} onClick={() => {
          if (!confirm('解散「' + chat.name + '」？聊天记录会保留为只读历史。')) return
          void perform(async () => {
            await desk!.draft(chat.id, draft())
            await desk!['chat-disband'](chat.id)
            close()
          }, '无法解散群聊。')
        }}>解散群聊</Button></div>
      </>}
      <p className="tool-empty">对话将移出列表，聊天记录会存入本机归档。</p>
      <div><Button type="button" variant="destructive" disabled={pending} onClick={() => {
        if (!confirm((chat.disbandedAt ? '移出' : '删除') + '此对话？聊天记录会存入本机归档。')) return
        void perform(async () => {
          await desk!['chat-delete'](chat.id)
          onRemoved?.(chat.id)
          close()
        }, '无法归档对话。')
      }}>{chat.disbandedAt ? '移出列表并存入归档' : '删除对话并归档'}</Button></div>
    </section>}
    {error && <p role="alert">{error}</p>}
    <footer><Button type="button" variant="ghost" onClick={close}>{chat?.disbandedAt ? '关闭' : '取消'}</Button>
      {!chat?.disbandedAt && <Button type="submit" disabled={!selected.length || pending} aria-busy={!chat && pending}>
        {chat ? '保存设置' : pending ? <><LoaderCircle className="working" aria-hidden="true" />创建中…</> : forWorkflow ? '创建并打开画板' : '创建对话'}
      </Button>}</footer>
  </form>
}

type ImportRoleOption = Role & { locationId?: string; provider?: string }

function defaultImportRole(roles: ImportRoleOption[], locationId: string, engine: string) {
  const matching = roles.filter(role => role.enabled !== false && role.locationId === locationId && role.engine === engine)
  return (matching.find(role => role.provider === 'native') || matching[0])?.id || '__auto__'
}

function formatImportTime(ts?: number) {
  if (!ts) return ''
  const date = new Date(ts)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function ImportProjects({ locations, roles = [], onImported, close }: {
  locations: WorkspaceSnapshot['locations']; roles?: ImportRoleOption[]; onImported: (id: string) => void; close: () => void
}) {
  const [locationId, setLocationId] = useState('local')
  const [codexHome, setCodexHome] = useState('')
  const [claudeDir, setClaudeDir] = useState('')
  const [projects, setProjects] = useState<ImportProject[]>()
  const [engines, setEngines] = useState(['codex', 'claude'])
  const [filter, setFilter] = useState('')
  const [merge, setMerge] = useState(true)
  const [roleMap, setRoleMap] = useState<{ codex: string; claude: string }>(() => ({
    codex: defaultImportRole(roles, 'local', 'codex'),
    claude: defaultImportRole(roles, 'local', 'claude'),
  }))
  const [projectSelected, setProjectSelected] = useState<Record<string, boolean>>({})
  const [projectNames, setProjectNames] = useState<Record<string, string>>({})
  const [projectMerge, setProjectMerge] = useState<Record<string, string>>({})
  const [sessionSelected, setSessionSelected] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef(false)
  const key = (project: ImportProject, engine: string, id: string) => JSON.stringify([project.key, engine, id])
  const currentLocation = locations.find((location) => location.id === locationId)
  const isLocal = !currentLocation || currentLocation.type === 'local'
  const enabledRoles = roles.filter((role) => role.enabled !== false)

  function seedSelections(list: ImportProject[], preferMerge: boolean) {
    const nextProj: Record<string, boolean> = {}
    const nextNames: Record<string, string> = {}
    const nextMerge: Record<string, string> = {}
    const nextSess: Record<string, boolean> = {}
    for (const project of list) {
      nextProj[project.key] = project.sessions.some((session) => !session.alreadyImported)
      nextNames[project.key] = project.name
      nextMerge[project.key] = preferMerge && project.existingMatches?.length ? project.existingMatches[0].id : ''
      for (const session of project.sessions) {
        nextSess[key(project, session.engine, session.sessionId)] = !session.alreadyImported
      }
    }
    setProjectSelected(nextProj)
    setProjectNames(nextNames)
    setProjectMerge(nextMerge)
    setSessionSelected(nextSess)
  }

  async function scan(overrides?: { locationId?: string; engines?: string[]; codexHome?: string; claudeDir?: string }) {
    const targetLocation = overrides?.locationId ?? locationId
    const targetEngines = overrides?.engines ?? engines
    const targetCodexHome = overrides?.codexHome ?? codexHome
    const targetClaudeDir = overrides?.claudeDir ?? claudeDir
    if (!desk || request.current || !targetEngines.length) return
    request.current = true
    setPending(true)
    setError('')
    try {
      const result = await desk['project-import-scan']({
        locationId: targetLocation, engines: targetEngines, codexHome: targetCodexHome, claudeDir: targetClaudeDir,
      })
      setProjects(result.projects)
      seedSelections(result.projects, merge)
    } catch (reason) { setError(actionError(reason, '扫描失败，请检查位置连接与 CLI 会话目录。')) }
    finally { setPending(false); request.current = false }
  }

  useEffect(() => {
    if (locationId === 'local') void scan({ locationId: 'local' })
  }, [])

  async function importSelected() {
    if (!desk || request.current || !projects?.length) return
    const chosen = projects.filter((project) => projectSelected[project.key]).map((project) => ({
      cwd: project.cwd,
      name: (projectNames[project.key] ?? project.name).trim() || project.name,
      mergeProjectId: projectMerge[project.key] || '',
      sessions: project.sessions.filter((session) => sessionSelected[key(project, session.engine, session.sessionId)]),
    }))
    if (!chosen.length) return
    request.current = true
    setPending(true)
    setError('')
    try {
      const result = await desk['project-import-run']({ locationId, codexHome, claudeDir, roleMap, projects: chosen })
      if (result.projectIds?.[0]) onImported(result.projectIds[0])
      close()
    } catch (reason) { setError(actionError(reason, '无法导入所选会话。')) }
    finally { setPending(false); request.current = false }
  }

  const needle = filter.trim().toLocaleLowerCase()
  const visibleProjects = (projects || []).filter((project) =>
    !needle || project.name.toLocaleLowerCase().includes(needle) || project.cwd.toLocaleLowerCase().includes(needle))

  let newProjects = 0
  let mergeProjects = 0
  let chosenSessions = 0
  for (const project of projects || []) {
    if (!projectSelected[project.key]) continue
    if (projectMerge[project.key]) mergeProjects++
    else newProjects++
    for (const session of project.sessions) {
      if (sessionSelected[key(project, session.engine, session.sessionId)]) chosenSessions++
    }
  }
  const totalProjects = newProjects + mergeProjects

  function renderRoleSelect(engine: 'codex' | 'claude', label: string) {
    const matching = enabledRoles.filter((role) => role.locationId === locationId && role.engine === engine)
    const others = enabledRoles.filter((role) => !(role.locationId === locationId && role.engine === engine))
    return <label className="dialog-field">{label} 会话绑定角色<select value={roleMap[engine]} disabled={pending}
      onChange={(event) => { const next = event.currentTarget.value; setRoleMap((before) => ({ ...before, [engine]: next })) }}>
      <option value="__auto__">自动匹配或新建默认 {label} 角色</option>
      {matching.map((role) => <option key={role.id} value={role.id}>{role.name}（推荐 · 同位置）</option>)}
      {!!others.length && <optgroup label="其他角色">
        {others.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
      </optgroup>}
    </select></label>
  }

  return <>
    <h2>导入项目</h2>
    <label className="dialog-field">项目位置<select value={locationId} disabled={pending} onChange={(event) => {
      const next = event.currentTarget.value
      setLocationId(next)
      setCodexHome('')
      setClaudeDir('')
      setRoleMap({ codex: defaultImportRole(roles, next, 'codex'), claude: defaultImportRole(roles, next, 'claude') })
      setProjects(undefined)
      setProjectSelected({})
      setSessionSelected({})
    }}>
      {locations.filter((location) => location.type === 'local' || (location.type === 'ssh' && location.os === 'linux'))
        .map((location) => <option key={location.id} value={location.id}>{location.type === 'local' ? '本机' : location.name}</option>)}
    </select></label>
    <div className="dialog-options">{[['codex', 'Codex'], ['claude', 'Claude']].map(([id, name]) => <label key={id} className="check-row">
      <Checkbox disabled={pending} checked={engines.includes(id)} onCheckedChange={(value) => {
        setEngines((current) => value ? [...current, id] : current.filter((item) => item !== id))
        setProjects(undefined); setProjectSelected({}); setSessionSelected({})
      }} />{name}
    </label>)}<Button type="button" variant="secondary" disabled={pending || !engines.length} onClick={() => void scan()}>{pending && !projects ? '正在扫描…' : '扫描会话'}</Button></div>
    <details><summary>自定义会话目录</summary>
      <label className="dialog-field">Codex 目录
        <div className="role-executable">
          <input disabled={pending} value={codexHome} onChange={(event) => {
            setCodexHome(event.currentTarget.value); setProjects(undefined); setProjectSelected({}); setSessionSelected({})
          }} placeholder="留空使用默认目录" />
          {isLocal && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={async () => {
            try {
              const [chosen] = await desk!.pick('folder', codexHome)
              if (chosen) { setCodexHome(chosen); setProjects(undefined); setProjectSelected({}); setSessionSelected({}) }
            } catch (reason) { setError(actionError(reason, '无法打开目录选择器。')) }
          }}>浏览…</Button>}
        </div>
      </label>
      <label className="dialog-field">Claude 目录
        <div className="role-executable">
          <input disabled={pending} value={claudeDir} onChange={(event) => {
            setClaudeDir(event.currentTarget.value); setProjects(undefined); setProjectSelected({}); setSessionSelected({})
          }} placeholder="留空使用默认目录" />
          {isLocal && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={async () => {
            try {
              const [chosen] = await desk!.pick('folder', claudeDir)
              if (chosen) { setClaudeDir(chosen); setProjects(undefined); setProjectSelected({}); setSessionSelected({}) }
            } catch (reason) { setError(actionError(reason, '无法打开目录选择器。')) }
          }}>浏览…</Button>}
        </div>
      </label>
    </details>
    {!!enabledRoles.length && <div className="management-fields">
      {renderRoleSelect('codex', 'Codex')}
      {renderRoleSelect('claude', 'Claude')}
    </div>}
    {projects && <>
      <div className="dialog-options">
        <input type="search" aria-label="筛选可导入项目" placeholder="筛选项目名或路径…" value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)} style={{ flex: 1, minWidth: 0 }} />
        <Button type="button" size="sm" variant="ghost" disabled={pending || !visibleProjects.length} onClick={() => {
          setProjectSelected((before) => {
            const next = { ...before }
            for (const project of visibleProjects) next[project.key] = true
            return next
          })
        }}>全选</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending || !visibleProjects.length} onClick={() => {
          setProjectSelected((before) => {
            const next = { ...before }
            for (const project of visibleProjects) next[project.key] = false
            return next
          })
        }}>取消全选</Button>
      </div>
      <div className="import-results">
        {!visibleProjects.length && <p>{projects.length ? '没有匹配的项目。' : '没有找到可导入的项目。'}</p>}
        {visibleProjects.map((project) => {
          const checked = Boolean(projectSelected[project.key])
          const mergeId = projectMerge[project.key] || ''
          const selectedCount = project.sessions.filter((session) => sessionSelected[key(project, session.engine, session.sessionId)]).length
          return <div key={project.key} className="management-row" style={{ display: 'grid', gap: 6, paddingBlock: 8 }}>
            <div className="dialog-options" style={{ flexWrap: 'wrap' }}>
              <Checkbox disabled={pending} checked={checked} aria-label={'选择项目 ' + project.name} onCheckedChange={(value) => {
                setProjectSelected((before) => ({ ...before, [project.key]: value === true }))
              }} />
              {mergeId ? <strong>{project.name}</strong> : <input type="text" maxLength={100} aria-label="项目名称" disabled={pending}
                value={projectNames[project.key] ?? project.name}
                onChange={(event) => { const next = event.currentTarget.value; setProjectNames((before) => ({ ...before, [project.key]: next })) }}
                style={{ flex: 1, minWidth: 140 }} />}
              <small className="tool-empty">已选 {selectedCount} / {project.sessions.length} 条会话</small>
            </div>
            <p className="import-path">{project.cwd}</p>
            {!!project.existingMatches?.length && <label className="dialog-field">同目录已有项目
              <select disabled={pending} aria-label={'项目 ' + project.name + ' 合并方式'} value={mergeId}
                onChange={(event) => { const next = event.currentTarget.value; setProjectMerge((before) => ({ ...before, [project.key]: next })) }}>
                {project.existingMatches.map((match) => <option key={match.id} value={match.id}>合并到已有项目「{match.name}」（会话独立）</option>)}
                <option value="">不合并，创建为新项目</option>
              </select>
            </label>}
            <details><summary>查看会话（{selectedCount}/{project.sessions.length}）</summary>
              {project.sessions.map((session) => {
                const id = key(project, session.engine, session.sessionId)
                return <label key={id} className="check-row"><Checkbox checked={Boolean(sessionSelected[id])} disabled={pending} onCheckedChange={(value) => {
                  const nextChecked = value === true
                  setSessionSelected((before) => ({ ...before, [id]: nextChecked }))
                  if (nextChecked) setProjectSelected((before) => ({ ...before, [project.key]: true }))
                }} /><span>{session.engine === 'codex' ? '[Codex] ' : '[Claude] '}{session.title || '未命名会话'}
                  {session.updatedAt ? <small className="tool-empty"> · {formatImportTime(session.updatedAt)}</small> : null}
                  {session.alreadyImported ? <small className="tool-empty"> · 已导入过</small> : null}</span></label>
              })}
            </details>
          </div>
        })}
      </div>
      <label className="check-row"><Checkbox disabled={pending} checked={merge} onCheckedChange={(value) => {
        const nextMerge = value === true
        setMerge(nextMerge)
        setProjectMerge((before) => {
          const updated = { ...before }
          for (const project of projects) {
            if (project.existingMatches?.length) updated[project.key] = nextMerge ? project.existingMatches[0].id : ''
          }
          return updated
        })
      }} />优先合并到同目录项目</label>
      <p className="tool-empty">{totalProjects
        ? `已选：新建 ${newProjects} 个项目、合并 ${mergeProjects} 个项目、导入 ${chosenSessions} 条独立会话`
        : '尚未选择要导入的项目'}</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <footer><Button type="button" variant="ghost" onClick={close}>关闭</Button>
      <Button type="button" disabled={pending || !totalProjects} onClick={() => void importSelected()}>{pending && projects ? '正在导入…' : '导入所选会话'}</Button></footer>
  </>
}
