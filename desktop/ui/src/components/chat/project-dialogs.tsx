import { useRef, useState } from 'react'
import { actionError, desk, type Chat, type ImportProject, type Project, type Role, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

export function NewChat({ project, roles, onCreated, close, chat, initialRoleId }: {
  project: Project; roles: Role[]; onCreated: (id: string) => void; close: () => void; chat?: Chat; initialRoleId?: string
}) {
  const [selected, setSelected] = useState<string[]>(chat?.roleIds ?? (initialRoleId ? [initialRoleId] : []))
  const [defaults, setDefaults] = useState<string[]>(chat?.defaultReplyRoleIds ?? [])
  const [name, setName] = useState(chat?.name ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  return <form onSubmit={async (event) => {
    event.preventDefault()
    if (!desk || !selected.length || pending) return
    setPending(true)
    try {
      const settings = { name, roleIds: selected, defaultReplyRoleIds: defaults.filter((id) => selected.includes(id)) }
      if (chat) await desk['chat-save']({ id: chat.id, ...settings })
      else { const created = await desk['chat-add']({ projectId: project.id, ...settings }); onCreated(created.id) }
      close()
    } catch (reason) { setError(actionError(reason, chat ? '无法保存对话设置。' : '无法创建对话。')) }
    finally { setPending(false) }
  }}>
    <h2>{chat ? '对话设置' : '新建对话'}</h2>
    <label className="dialog-field">对话名称<input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} /></label>
    <fieldset><legend>参与角色</legend>{roles.filter((role) => role.enabled !== false || chat?.roleIds.includes(role.id)).map((role) => <label key={role.id} className="check-row">
      <Checkbox checked={selected.includes(role.id)} onCheckedChange={(checked) => setSelected((before) =>
        checked ? [...before, role.id] : before.filter((id) => id !== role.id))} />{role.name}
    </label>)}
      {!roles.some((role) => role.enabled !== false) && <p>请先添加或启用角色。</p>}
    </fieldset>
    {selected.length > 1 && <fieldset className="default-replies">
      <legend>默认发言角色</legend>
      <p className="tool-empty">未指定默认角色时，所有已启用的参与角色依次发言。</p>
      {roles.filter((role) => selected.includes(role.id)).map((role) => <label key={role.id} className="check-row">
        <Checkbox checked={defaults.includes(role.id)} onCheckedChange={(checked) => setDefaults((current) =>
          checked ? [...current, role.id] : current.filter((id) => id !== role.id))} />{role.name}
      </label>)}
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    <footer><Button type="button" variant="ghost" onClick={close}>取消</Button>
      <Button type="submit" disabled={!selected.length || pending}>{chat ? '保存设置' : '创建对话'}</Button></footer>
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
