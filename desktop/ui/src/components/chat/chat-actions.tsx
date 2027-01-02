import { useState } from 'react'
import { actionError, desk, type Chat, type Project, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import './chat-actions.css'
import type { GitChoice } from '@/api/git'
import { WorktreeChooser } from '@/components/tools/git-choice'

export type ChatDestination = { id: string; projectId: string }

export function SpeakingOrder({ ids, roles, onChange }: { ids: string[]; roles: Role[]; onChange: (ids: string[]) => void }) {
  return <ol className="chat-speaking-order">{ids.map((id, index) => {
    const role = roles.find(item => item.id === id)
    const name = role?.name || id
    return <li key={id}><span>{index + 1}. {name}{role?.enabled === false && '（已禁用）'}</span>
      {([-1, 1] as const).map(delta => {
        const text = delta < 0 ? '上移' : '下移'
        return <Button key={delta} type="button" size="sm" variant="outline" aria-label={text + ' ' + name}
          disabled={index + delta < 0 || index + delta >= ids.length} onClick={() => {
            const order = [...ids]
            order[index] = ids[index + delta]
            order[index + delta] = id
            onChange(order)
          }}>{text}</Button>
      })}
    </li>
  })}</ol>
}

export function handoffTargets(source: Chat, chats: Chat[], roles: Role[]) {
  const enabled = new Set(roles.filter(role => role.enabled !== false).map(role => role.id))
  return chats.filter(chat => chat.id !== source.id && !chat.disbandedAt && chat.roleIds.some(id => enabled.has(id)))
    .sort((left, right) => Number(right.projectId === source.projectId) - Number(left.projectId === source.projectId) ||
      right.updatedAt - left.updatedAt)
}

export function ChatAction({ action, source, targets, projects, roles, initialText, preferredTarget, preferredRecipients, back, open }: {
  action: 'branch' | 'handoff'; source: Chat; targets: Chat[]; projects: Project[]; roles: Role[]; initialText: string; preferredTarget?: string; preferredRecipients?: string[]
  back: () => void; open: (result: ChatDestination) => void | Promise<void>
}) {
  const eligible = (chat?: Chat) => chat?.roleIds.filter(id => roles.some(role => role.id === id && role.enabled !== false)) || []
  const defaultRecipients = (chat?: Chat) => {
    const recipients = eligible(chat)
    return recipients.length === 1 ? recipients : []
  }
  const initial = targets.find(chat => chat.id === preferredTarget) || targets[0]
  const [targetId, setTargetId] = useState(initial?.id || '')
  const [selected, setSelected] = useState(() => initial?.id === preferredTarget && preferredRecipients?.length
    ? preferredRecipients.filter(id => eligible(initial).includes(id)) : defaultRecipients(initial))
  const [prompt, setPrompt] = useState(initialText)
  const [name, setName] = useState(source.name.slice(0, 94) + ' · 分支')
  const [gitChoices, setGitChoices] = useState<GitChoice[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const target = targets.find(chat => chat.id === targetId)
  const recipients = eligible(target)
  const current = selected.filter(id => recipients.includes(id))
  const branch = action === 'branch'
  const valid = branch ? Boolean(name.trim()) : Boolean(target && current.length && prompt.trim())
  return <form className="chat-settings-form" onSubmit={async event => {
    event.preventDefault()
    if (!desk || pending || !valid) return
    setPending(true); setError('')
    try {
      const result = branch ? await desk['chat-branch'](source.id, name, gitChoices) :
        await desk['chat-handoff'](source.id, targetId, current, prompt)
      await open(result)
    } catch (reason) { setError(actionError(reason, branch ? '无法创建会话分支。' : '无法转交任务。')) }
    finally { setPending(false) }
  }}>
    <h2>{branch ? '新建会话分支' : '转交到其他会话'}</h2>
    <fieldset disabled={pending}>{branch ? <>
      <label className="dialog-field">分支名称<input maxLength={100} required value={name}
        onChange={event => setName(event.currentTarget.value)} /></label>
      <p className="tool-empty">带入可用的压缩摘要和最近消息。没有摘要时，只带入最近消息片段。无记忆会话的分支默认也不使用记忆。</p>
      <WorktreeChooser project={projects.find(p => p.id === source.projectId)} source={source} choices={gitChoices} onChange={setGitChoices} />
    </> : <>
      <label className="dialog-field">目标会话<select value={target?.id || ''} required onChange={event => {
        const id = event.currentTarget.value
        setTargetId(id); setSelected(defaultRecipients(targets.find(chat => chat.id === id))); setError('')
      }}>
        {!target && <option value="">选择可用的目标会话</option>}
        {targets.map(chat => <option key={chat.id} value={chat.id}>{projects.find(p => p.id === chat.projectId)?.name || ''} / {chat.name}</option>)}
      </select></label>
      <fieldset><legend>接收角色</legend>{recipients.map(id => <label key={id} className="check-row">
        <Checkbox checked={current.includes(id)} onCheckedChange={checked => setSelected(previous =>
          checked === true ? [...previous, id] : previous.filter(value => value !== id))} />
        {roles.find(role => role.id === id)?.name || id}
      </label>)}</fieldset>
      {current.length > 1 && <section className="chat-settings-section"><h3>本次转交的发言顺序</h3>
        <SpeakingOrder ids={current} roles={roles} onChange={setSelected} />
      </section>}
      <label className="dialog-field">任务说明<textarea rows={7} maxLength={140000} required value={prompt}
        onChange={event => setPrompt(event.currentTarget.value)} /></label>
      <p className="tool-empty">保存到目标会话的输入框，确认后再发送。</p>
    </>}</fieldset>
    {error && <p role="alert">{error}</p>}
    <footer><Button type="button" variant="ghost" onClick={back} disabled={pending}>{preferredTarget ? '取消转交' : '返回对话设置'}</Button>
      <Button type="submit" disabled={pending || !valid}>{branch ? '创建分支' : '带入草稿'}</Button></footer>
  </form>
}
