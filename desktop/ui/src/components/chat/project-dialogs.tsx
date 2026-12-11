import { useRef, useState } from 'react'
import { actionError, desk, type Chat, type ImportProject, type Project, type Role, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ChatAction, handoffTargets, SpeakingOrder, type ChatDestination } from './chat-actions'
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


export function NewChat({ project, roles, onCreated, close, chat, initialRoleId, snapshot, onOpenChat, onRemoved, getDraft }: {
  project: Project; roles: Role[]; onCreated: (id: string) => void; close: () => void; chat?: Chat; initialRoleId?: string
  snapshot?: WorkspaceSnapshot; onOpenChat?: (result: ChatDestination) => void | Promise<void>
  onRemoved?: (id: string) => void; getDraft?: () => string
}) {
  const [selected, setSelected] = useState<string[]>(chat?.roleIds ?? (initialRoleId ? [initialRoleId] : []))
  const [defaults, setDefaults] = useState<string[]>(chat?.defaultReplyRoleIds ?? [])
  const [name, setName] = useState(chat?.name ?? '')
  const [moderator, setModerator] = useState(chat?.moderatorRoleId ?? '')
  const [compression, setCompression] = useState(chat?.moderatorCompression !== false)
  const [allowed, setAllowed] = useState(String(chat?.aiInvites?.allowed ?? ''))
  const [limit, setLimit] = useState(String(chat?.aiInvites?.limit ?? ''))
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [action, setAction] = useState<'branch' | 'handoff'>()
  const roleName = (id: string) => roles.find(role => role.id === id)?.name || id
  const enabled = (id: string) => roles.some(role => role.id === id && role.enabled !== false)
  const eligible = selected.filter(id => !['gemini-web', 'slack-chat'].includes(roles.find(role => role.id === id)?.engine || ''))
  const options = roles.filter(role => role.enabled !== false || chat?.roleIds.includes(role.id))
    .sort((a, b) => Number(project.roleIds.includes(b.id)) - Number(project.roleIds.includes(a.id)))
  const rows = options.filter(role => {
    const profile = snapshot?.roles.find(p => p.id === role.id)
    return [role.name, profile?.description, role.model, role.engine, profile?.provider,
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
    if (pending || !desk) return
    setPending(true); setError('')
    try { await run() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { setPending(false) }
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
        moderatorCompression: compression, aiInvites,
      }
      if (chat) await desk!['chat-save']({ id: chat.id, ...value })
      else onCreated((await desk!['chat-add']({ projectId: project.id, ...value })).id)
      close()
    }, chat ? '无法保存对话设置。' : '无法创建对话。')
  }}>
    <h2>{chat?.disbandedAt ? '群聊已解散' : chat ? '对话设置' : '新建对话'}</h2>
    {chat && <div className="chat-settings-actions">
      <Button type="button" size="sm" variant="outline" disabled={pending || !firstSpeaker} onClick={() => setAction('branch')}>新建会话分支</Button>
      <Button type="button" size="sm" variant="outline" disabled={pending || !targets.length} onClick={() => setAction('handoff')}>转交任务</Button>
    </div>}
    {chat?.disbandedAt ? <p>聊天记录仍可查看。</p> : <fieldset disabled={pending}>
      {chat && <p className="tool-empty">保存后下次运行生效；交互连接需重新建立。</p>}
      <label className="dialog-field">对话名称<input value={name} placeholder="可留空，使用角色名或项目讨论组"
        onChange={event => setName(event.currentTarget.value)} maxLength={100} /></label>
      <section className="chat-settings-section"><h3>选择参与角色</h3><p className="tool-empty">选一位单聊，选多位群聊。</p>
        <div className="chat-selected-roles"><span aria-live="polite">已选 {selected.length} 位 · 共 {options.length} 个角色</span>
          <Button type="button" variant="ghost" size="sm" disabled={!selected.length} onClick={() => choose([])}>清空</Button>
          {selected.map(id => <Button key={id} type="button" size="sm" variant="outline" aria-label={'移除' + roleName(id)}
            onClick={() => choose(selected.filter(value => value !== id))}>{roleName(id)} ×</Button>)}
        </div>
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
      {!chat?.disbandedAt && <Button type="submit" disabled={!selected.length || pending}>{chat ? '保存设置' : '创建对话'}</Button>}</footer>
  </form>
}

export function ImportProjects({ locations, onImported, close }: {
  locations: WorkspaceSnapshot['locations']; onImported: (id: string) => void; close: () => void
}) {
  const [locationId, setLocationId] = useState('local')
  const [codexHome, setCodexHome] = useState('')
  const [claudeDir, setClaudeDir] = useState('')
  const [projects, setProjects] = useState<ImportProject[]>()
  const [engines, setEngines] = useState(['codex', 'claude'])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [merge, setMerge] = useState(true)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef(false)
  const key = (project: ImportProject, engine: string, id: string) => JSON.stringify([project.key, engine, id])
  async function scan() {
    if (!desk || request.current || !engines.length) return
    request.current = true
    setPending(true)
    setError('')
    try {
      const result = await desk['project-import-scan']({ locationId, engines, codexHome, claudeDir })
      setProjects(result.projects)
      setSelected(new Set())
    } catch (reason) { setError(actionError(reason, '扫描失败，请检查位置连接与 CLI 会话目录。')) }
    finally { setPending(false); request.current = false }
  }
  async function importSelected() {
    if (!desk || request.current || !projects?.length) return
    const chosen = projects.map((project) => ({
      cwd: project.cwd, name: project.name, mergeProjectId: merge ? project.existingMatches?.[0]?.id || '' : '',
      sessions: project.sessions.filter((session) => selected.has(key(project, session.engine, session.sessionId))),
    })).filter((project) => project.sessions.length)
    if (!chosen.length) return
    request.current = true
    setPending(true)
    setError('')
    try {
      const result = await desk['project-import-run']({ locationId, codexHome, claudeDir, projects: chosen })
      if (result.projectIds?.[0]) onImported(result.projectIds[0])
      close()
    } catch (reason) { setError(actionError(reason, '无法导入所选会话。')) }
    finally { setPending(false); request.current = false }
  }
  return <>
    <h2>导入项目</h2>
    <label className="dialog-field">项目位置<select value={locationId} disabled={pending} onChange={(event) => {
      setLocationId(event.currentTarget.value); setProjects(undefined); setSelected(new Set())
    }}>
      {locations.filter((location) => location.type === 'local' || (location.type === 'ssh' && location.os === 'linux'))
        .map((location) => <option key={location.id} value={location.id}>{location.type === 'local' ? '本机' : location.name}</option>)}
    </select></label>
    <div className="dialog-options">{[['codex', 'Codex'], ['claude', 'Claude']].map(([id, name]) => <label key={id} className="check-row">
      <Checkbox disabled={pending} checked={engines.includes(id)} onCheckedChange={(value) => {
        setEngines((current) => value ? [...current, id] : current.filter((item) => item !== id))
        setProjects(undefined); setSelected(new Set())
      }} />{name}
    </label>)}<Button variant="secondary" disabled={pending || !engines.length} onClick={() => void scan()}>{pending && !projects ? '正在扫描…' : '扫描会话'}</Button></div>
    <details><summary>自定义会话目录</summary>
      <label className="dialog-field">Codex 目录<input disabled={pending} value={codexHome} onChange={(event) => {
        setCodexHome(event.currentTarget.value); setProjects(undefined); setSelected(new Set())
      }} placeholder="留空使用默认目录" /></label>
      <label className="dialog-field">Claude 目录<input disabled={pending} value={claudeDir} onChange={(event) => {
        setClaudeDir(event.currentTarget.value); setProjects(undefined); setSelected(new Set())
      }} placeholder="留空使用默认目录" /></label>
    </details>
    {projects && <div className="import-results">
      {!projects.length && <p>没有找到可导入的项目。</p>}
      {projects.map((project) => <details key={project.key}><summary>{project.name} · {project.sessions.length} 条会话</summary>
        <p className="import-path">{project.cwd}</p>
        {project.sessions.map((session) => {
          const id = key(project, session.engine, session.sessionId)
          return <label key={id} className="check-row"><Checkbox checked={selected.has(id)} disabled={pending || session.alreadyImported} onCheckedChange={(value) => {
            setSelected((before) => { const next = new Set(before); if (value) next.add(id); else next.delete(id); return next })
          }} />{session.title || '未命名会话'}{session.alreadyImported ? '（已导入）' : ''}</label>
        })}
      </details>)}
    </div>}
    {projects && <label className="check-row"><Checkbox checked={merge} onCheckedChange={(value) => setMerge(value === true)} />优先合并到同目录项目</label>}
    {error && <p role="alert">{error}</p>}
    <footer><Button variant="ghost" onClick={close}>关闭</Button>
      <Button disabled={pending || !selected.size} onClick={() => void importSelected()}>导入所选会话</Button></footer>
  </>
}
