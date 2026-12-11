import { useEffect, useId, useRef, useState } from 'react'
import { AtSign, Camera, Clock, ChevronDown, File, Maximize2, Mic, Minimize2, Paperclip, Send, Sparkles, Square, X } from 'lucide-react'
import { actionError, desk, type Attachment, type Chat, type Project, type Role, type WorkspaceSnapshot } from '@/api/desk'
import { DropdownMenu } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type { SendShortcut } from '@/lib/send-shortcut'
import { formatSchedule, ScheduledMessages, SchedulePicker, type ScheduledTask } from './message-schedule'
import '../../../../workbench/mentions.js'
import './composer-parity.css'

type ChatDesk = NonNullable<typeof desk>
type SendValue = Parameters<ChatDesk['send']>[0]
type QueueEntry = {
  id: string; state?: string; value: {
    text?: string; roleIds?: string[]; files?: Attachment[]; roleSettings?: Record<string, { model?: string }>
  }
}
type ComposerChat = Omit<Chat, 'inputQueue'> & { scheduledTasks?: ScheduledTask[]; queueReason?: string; queueError?: string; inputQueue?: QueueEntry[] }
type ComposerApi = ChatDesk & {
  'queue-move'(chatId: string, id: string, direction: number): Promise<void>
  'queue-restore'(chatId: string, id: string): Promise<{ text: string; attachments: Attachment[] }>
  'schedule-message'(value: Omit<SendValue, 'resolveMentions'> & { roleIds: string[] }, at: number): Promise<{ accepted?: boolean }>
  'schedule-edit'(chatId: string, id: string, at: number | null): Promise<void>
  'force-stop'(chatId: string, target: string): Promise<void>
}
type MentionRole = Role & { guest?: boolean; mentionAllowed?: boolean }
const mentions = (window as Window & typeof globalThis & { deskMentions: {
  choices(roles: MentionRole[]): Array<MentionRole & { label: string }>
  projectGuestIds(chat: Chat, project?: Project): string[]
  resolve(text: string, roles: MentionRole[], defaults?: string[]): {
    roleIds: string[]; explicit: boolean; content: string; blockedGuestIds?: string[]; disabledRoleIds?: string[]
  }
} }).deskMentions
const composerApi = desk as ComposerApi | undefined
const drafts = new Map<string, string>()
export const readComposerDraft = (chat: Chat) => drafts.get(chat.id) ?? chat.draft ?? ''
const draftWrites = new Map<string, Promise<unknown>>()
const unsavedDrafts = new Set<string>()
const draftOwners = new Map<string, symbol>()
const draftSchedules = new Map<string, number>()
const queueReasons: Record<string, string> = {
  restart: '工作台已重开，确认后继续发送。', manual: '已手动暂停队列。', failed: '当前任务失败，后续消息已保留。',
  needs_user: '当前任务需要你的信息或决定。', unconfirmed: '讨论结束状态未确认，请检查回复后继续。',
  moderator_failed: '主持人调用失败，请检查后继续。', moderator_budget: '主持人已达到调用上限，请检查后继续。',
  paused: '当前任务已结束，待发消息已保留。', blocked: '消息暂未发送，请处理问题后继续。',
  interrupt_timeout: '尚未确认任务已停止，队列已暂停。请检查任务输出后继续。',
  stop_unconfirmed: '任务尚未确认停止。请检查任务输出和进程后再继续队列。',
  terminal_ended: '交互终端已结束，请检查后继续。',
}
function persistDraft(chatId: string, value: string) {
  const pending = draftWrites.get(chatId)
  const write = () => desk?.draft(chatId, value)
  const next = pending ? pending.then(write, write) : Promise.resolve(write())
  draftWrites.set(chatId, next)
  const cleanup = () => { if (draftWrites.get(chatId) === next) draftWrites.delete(chatId) }
  void next.then(cleanup, cleanup)
  return next
}
const efforts = [['', '跟随角色'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高']]

export function Composer({ chat, snapshot, shortcut, changeShortcut, restoreRequest }: {
  chat: ComposerChat; snapshot: WorkspaceSnapshot; shortcut: SendShortcut; changeShortcut: (mode: SendShortcut) => void
  restoreRequest?: { messageId: string; sequence: number }
}) {
  const modifiedSend = shortcut === 'ctrl-enter'
  const modifier = desk?.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  const shortcutLabel = modifiedSend ? modifier + ' + Enter 发送，Enter 换行' : 'Enter 发送，Shift + Enter 换行'
  const shortcutHint = modifiedSend ? '点击切换为：Enter 发送，Shift + Enter 换行' : '点击切换为：Enter 换行，' + modifier + ' + Enter 发送'
  const [text, setText] = useState(() => drafts.get(chat.id) ?? chat.draft ?? '')
  const [rounds, setRounds] = useState(chat.maxRounds ?? 1)
  const [autoStop, setAutoStop] = useState(chat.autoStop ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mention, setMention] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [strategyExpanded, setStrategyExpanded] = useState(false)
  const [scheduledAt, setScheduledAt] = useState(() => draftSchedules.get(chat.id))
  const [schedulePicker, setSchedulePicker] = useState<{ task?: ScheduledTask }>()
  const strategyId = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const request = useRef(false)
  const dirty = useRef(unsavedDrafts.has(chat.id))
  const draftRevision = useRef(0)
  const markDraftClean = (value: string) => {
    if (drafts.get(chat.id) !== value) return
    dirty.current = false
    unsavedDrafts.delete(chat.id)
  }
  const running = snapshot.running[chat.id]
  const inputBusy = snapshot.inputBusy[chat.id]
  const forceStop = snapshot.forceStops[chat.id] as ({ id: string; unconfirmed?: boolean; stopping?: boolean; terminal?: boolean }) | undefined
  const workflowBusy = chat.workflowRuns?.some(run => ['queued', 'running'].includes(run.status) ||
    (run.type === 'goal' && ['paused', 'needs_check', 'unavailable'].includes(run.status)))
  const project = snapshot.projects.find(item => item.id === chat.projectId)
  const guestIds = mentions.projectGuestIds(chat, project)
  const mentionRoles = [...chat.roleIds, ...guestIds].flatMap(id => snapshot.roles.flatMap(role => role.id === id ? [{
    ...role, guest: guestIds.includes(id), mentionAllowed: !guestIds.includes(id) || project?.allowGuestMentions !== false,
  }] : []))
  const roster = chat.roleIds.flatMap((id) => snapshot.roles.filter((role) => role.id === id))
  const files = chat.draftAttachments ?? []
  const single = roster.length === 1 ? roster[0] : undefined
  const roleSettings = single && chat.roleSettings?.[single.id]
  const [model, setModel] = useState(roleSettings?.model || '')
  const [effort, setEffort] = useState(roleSettings?.effort || '')

  // The participant dialog can save overrides while the composer remains mounted.
  // Do not send an obsolete quick choice back over a newly saved setting.
  useEffect(() => {
    setModel(roleSettings?.model || '')
    setEffort(roleSettings?.effort || '')
  }, [single?.id, roleSettings?.model, roleSettings?.effort])

  useEffect(() => {
    const owner = Symbol()
    draftOwners.set(chat.id, owner)
    const clearCacheWhenInactive = () => {
      if (!draftOwners.has(chat.id) && !unsavedDrafts.has(chat.id)) drafts.delete(chat.id)
    }
    const revision = draftRevision.current
    // Saving a draft does not emit a workspace snapshot. On revisiting a chat,
    // fetch its actual draft so cross-device or handoff edits are not masked.
    if (desk && !dirty.current) void desk.snapshot().then(snapshot => {
      if (draftOwners.get(chat.id) !== owner || dirty.current || draftRevision.current !== revision) return
      const current = snapshot.chats.find(item => item.id === chat.id)
      if (!current) return
      const value = current.draft ?? ''
      drafts.set(chat.id, value)
      setText(value)
    }).catch(() => {})
    return () => {
      if (draftOwners.get(chat.id) !== owner) return
      draftOwners.delete(chat.id)
      if (timer.current !== null) clearTimeout(timer.current)
      if (dirty.current) {
        const value = drafts.get(chat.id) ?? ''
        void persistDraft(chat.id, value).then(() => {
          if (!draftOwners.has(chat.id)) markDraftClean(value)
          clearCacheWhenInactive()
        }).catch(() => {})
      } else clearCacheWhenInactive()
    }
  }, [chat.id])

  useEffect(() => {
    const target = window as Window & { saveDraftNow?: () => Promise<unknown> }
    const saveDraft = async () => {
      if (!dirty.current) return draftWrites.get(chat.id)
      if (timer.current !== null) clearTimeout(timer.current)
      const value = drafts.get(chat.id) ?? ''
      await persistDraft(chat.id, value)
      markDraftClean(value)
    }
    target.saveDraftNow = saveDraft
    return () => { if (target.saveDraftNow === saveDraft) delete target.saveDraftNow }
  }, [chat.id])

  function edit(value: string) {
    setText(value)
    draftRevision.current++
    dirty.current = true
    unsavedDrafts.add(chat.id)
    drafts.set(chat.id, value)
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void persistDraft(chat.id, value).then(() => {
        markDraftClean(value)
      }).catch(() => setError('草稿保存失败，文字仍保留在输入框。'))
    }, 300)
  }

  async function act(action: () => Promise<unknown>, fallback: string) {
    if (request.current) return
    request.current = true
    setBusy(true)
    setError('')
    try { await action() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { request.current = false; setBusy(false) }
  }

  const handledRestore = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!desk || !restoreRequest || handledRestore.current === restoreRequest.sequence || chat.disbandedAt) return
    handledRestore.current = restoreRequest.sequence
    if (request.current) { setError('请等待当前操作完成，再恢复输入。'); return }
    if ((text.trim() || files.length) && !confirm('恢复这条消息会替换输入框当前的文字和附件。继续吗？')) return
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      await draftWrites.get(chat.id)
      const revision = draftRevision.current
      const result = await desk!['attachment-restore'](chat.id, restoreRequest.messageId)
      if (draftRevision.current !== revision) return
      draftRevision.current++
      drafts.set(chat.id, result.text)
      markDraftClean(result.text)
      setText(result.text)
      setMention('')
      requestAnimationFrame(() => input.current?.focus())
    }, '无法恢复这条消息的文字和附件。')
  }, [restoreRequest?.sequence])

  function chooseTime(value?: number) {
    if (value === undefined) draftSchedules.delete(chat.id)
    else draftSchedules.set(chat.id, value)
    setScheduledAt(value)
  }

  function editQueue(entry: QueueEntry) {
    if (text.trim() || files.length) {
      setError('请先清空当前草稿和附件，再编辑待发消息。')
      return
    }
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      // Flush the empty draft before the backend checks for an existing draft.
      await persistDraft(chat.id, text)
      markDraftClean(text)
      const restored = await composerApi!['queue-restore'](chat.id, entry.id)
      draftRevision.current++
      drafts.set(chat.id, restored.text)
      markDraftClean(restored.text)
      setText(restored.text)
      setMention('')
      requestAnimationFrame(() => input.current?.focus())
    }, '无法还原待发消息，请先清空当前草稿和附件。')
  }

  function submit(mode: 'queue' | 'interrupt') {
    if (!desk || (!text.trim() && !files.length)) return
    const api = desk
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      const at = mode === 'queue' ? scheduledAt : undefined
      let roleIds: string[] = []
      if (at) {
        const target = mentions.resolve(text, mentionRoles, chat.defaultReplyRoleIds)
        if (target.blockedGuestIds?.length || target.disabledRoleIds?.length) throw new Error('有点名角色已禁用或无法在此对话发言。')
        if (target.explicit && !target.content && !files.length) throw new Error('请在点名后输入消息，或添加附件。')
        if (!target.roleIds.length) throw new Error('此对话没有已启用的角色，请先启用或邀请一位角色。')
        roleIds = target.roleIds
      }
      await persistDraft(chat.id, text)
      markDraftClean(text)
      if (single && (model !== (roleSettings?.model || '') || effort !== (roleSettings?.effort || ''))) {
        await api['chat-role-settings'](chat.id, single.id, { model, effort })
      }
      const value = { chatId: chat.id, text, attachmentIds: files.map((file) => file.id), rounds, autoStop, mode }
      const result = at
        ? await composerApi!['schedule-message']({ ...value, roleIds }, at)
        : await api.send({ ...value, resolveMentions: true })
      if (result.accepted) {
        draftRevision.current++
        drafts.set(chat.id, '')
        markDraftClean('')
        setText('')
        chooseTime()
        setMention('')
        setExpanded(false)
      }
    }, '消息未发送，请检查角色、附件与项目目录。')
  }

  function updateText(value: string, caret: number) {
    edit(value)
    setMentionIndex(0)
    setMention(value.slice(0, caret).match(/(?:^|\s)(@[^@\n]{0,40})$/)?.[1] ?? '')
  }

  function insertMention(label: string) {
    const at = input.current?.selectionStart ?? text.length
    const from = Math.max(0, at - mention.length)
    const insert = (from && !/\s$/.test(text.slice(0, from)) ? ' ' : '') + '@' + label + ' '
    edit(text.slice(0, from) + insert + text.slice(at))
    setMention('')
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(from + insert.length, from + insert.length)
    })
  }

  const choices = mentions.choices(mentionRoles)
    .filter(entry => entry.id === 'all' ? roster.filter(role => role.enabled !== false).length > 1 :
      entry.enabled !== false && entry.mentionAllowed !== false)
    .map(entry => entry.label)
  const matchingMentions = mention ? choices.filter((label) => label.toLowerCase().includes(mention.slice(1).trim().toLowerCase())) : []
  const freeze = busy || !desk
  if (chat.disbandedAt) return <p className="read-only">此群聊已解散，聊天记录只读。</p>
  const pendingInputs = chat.inputQueue || []
  const queuePending = Boolean(inputBusy || running || pendingInputs.length)
  const showForceStop = forceStop && <Button type="button" size="sm" variant="ghost" disabled={freeze || forceStop.stopping}
    onClick={() => {
      const prompt = forceStop.terminal ? '强制结束当前交互终端？' : '强制结束当前任务？'
      if (confirm(prompt + '运行中的操作会立即中断，已收到的回复和待发消息会保留。')) {
        void act(() => composerApi!['force-stop'](chat.id, forceStop.id), '无法强制结束当前任务。')
      }
    }}>强制结束</Button>
  const schedules = <>
    <ScheduledMessages tasks={chat.scheduledTasks || []} disabled={freeze} edit={task => {
      setError(''); setSchedulePicker({ task })
    }} cancel={task => {
      if (!confirm(task.kind === 'message' ? '取消定时发送并移除这条待发消息？' : '取消这个工作流的定时启动？')) return
      void act(() => composerApi!['schedule-edit'](chat.id, task.id, null), '无法取消定时任务。')
    }} />
    {schedulePicker && <SchedulePicker task={schedulePicker.task} value={schedulePicker.task?.at ?? scheduledAt}
      busy={busy} error={error} close={() => {
        setError(''); setSchedulePicker(undefined)
        requestAnimationFrame(() => input.current?.focus())
      }} save={at => {
        if (!schedulePicker.task) {
          chooseTime(at); setSchedulePicker(undefined)
          requestAnimationFrame(() => input.current?.focus())
        } else {
          const taskId = schedulePicker.task.id
          void act(async () => {
            await composerApi!['schedule-edit'](chat.id, taskId, at)
            setSchedulePicker(undefined)
          }, '无法修改定时任务。')
        }
      }} />}
  </>
  if (chat.workflow) return <section className="composer" aria-label="消息输入区">
    {schedules}
    {showForceStop && <div className="run-status">{showForceStop}</div>}
    <p className="read-only">请在右侧工作流面板运行此工作流。</p>
    {error && !schedulePicker && <p role="alert" className="message-note">{error}</p>}
  </section>

  return <section className="composer" aria-label="消息输入区">
    {schedules}
    {(running || inputBusy || forceStop) && <div className="run-status"><span className="run-dot" />
      <span role="status">{running ? `${roster.find((role) => role.id === running.roleId)?.name || '角色'} ${running.stopping ? '正在停止' : '正在发言'} · ${running.round}/${running.rounds} 轮` : forceStop?.unconfirmed ? '后台任务尚未确认结束，可重试强制结束。' : '任务处理中'}</span>
      {(running || (inputBusy && !forceStop?.unconfirmed)) && <Button type="button" size="sm" variant="ghost" disabled={freeze || running?.stopping}
        onClick={() => void act(() => desk!.pause(chat.id), '无法停止当前任务。')}><Square aria-hidden="true" />停止</Button>}
      {showForceStop}
    </div>}
    {!!pendingInputs.length && <details className="queue composer-queue">
      <summary>待发送 {pendingInputs.length} 条{chat.queuePaused ? ' · 已暂停' : ''}</summary>
      <div className="queue-items">
        <p className="queue-status">{chat.queuePaused ? (queueReasons[chat.queueReason || ''] || '队列已暂停，请检查后继续。') :
          '当前任务完整结束后，按顺序发送；失败或需要确认时自动暂停。'}{chat.queueError && /[㐀-鿿]/.test(chat.queueError) ? ' ' + chat.queueError : ''}</p>
        <Button type="button" size="sm" variant="secondary" disabled={freeze} onClick={() => void act(async () => {
          const force = snapshot.forceStops[chat.id]
          if (chat.queuePaused) {
            if (force?.unconfirmed && !confirm('请确认上一个后台任务已经结束，再继续队列。')) return
            await desk!['queue-resume'](chat.id, force?.unconfirmed ? force.id : undefined)
          } else await desk!['queue-pause'](chat.id)
        }, '无法更新发送队列。')}>{chat.queuePaused ? '继续队列' : '暂停队列'}</Button>
        {pendingInputs.map((entry, index) => {
          const locked = freeze || entry.state === 'dispatching'
          const roles = (entry.value.roleIds || []).map(id => snapshot.roles.find(role => role.id === id))
          const blocked = roles.some(role => role?.enabled === false || !role)
          return <article data-queue-id={entry.id} className="queue-row" key={entry.id}>
            <div className="queue-row-info">
              {roles.length > 0 && <small title={(entry.value.roleIds || []).map((id, i) =>
                (roles[i]?.name || id) + ' · ' + (entry.value.roleSettings?.[id]?.model || '默认模型')).join('\n')}>
                {index + 1}. {roles.map(role => role?.name || '已移除角色').join(' → ')}
                {entry.state === 'dispatching' ? ' · 正在提交…' : blocked ? ' · 含不可用角色' : ''}
              </small>}
              <p>{entry.value.text || '仅附件消息'}</p>
              {!!entry.value.files?.length && <small>附件：{entry.value.files.map(file => file.name || file.path).join('、')}</small>}
            </div>
            <Button type="button" size="sm" variant="ghost" aria-label="上移" disabled={locked || index === 0}
              onClick={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, -1), '无法上移待发消息。')}>↑</Button>
            <Button type="button" size="sm" variant="ghost" aria-label="下移" disabled={locked || index === pendingInputs.length - 1}
              onClick={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, 1), '无法下移待发消息。')}>↓</Button>
            <Button type="button" size="sm" variant="ghost" disabled={locked || blocked || workflowBusy}
              onClick={() => void act(() => desk!['queue-now'](chat.id, entry.id), '无法插队。')}>插队</Button>
            <Button type="button" size="sm" variant="ghost" title="移回空输入框后修改" disabled={locked} onClick={() => editQueue(entry)}>编辑</Button>
            <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => {
              if (confirm('移除这条待发消息？')) void act(() => desk!['queue-remove'](chat.id, entry.id), '无法移除待发消息。')
            }}>移除</Button>
          </article>
        })}
      </div>
    </details>}
    {roster.length > 1 && <div className="composer-strategy" data-expanded={strategyExpanded}>
      <Button className="composer-strategy-toggle" type="button" variant="secondary" size="sm"
        aria-controls={strategyId} aria-expanded={strategyExpanded} aria-label="群聊策略"
        onClick={() => setStrategyExpanded(!strategyExpanded)}>
        <span>{chat.relayReplies === false ? '独立作答' : '接力讨论'} · 最多 {rounds} 轮</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      <div className="composer-group" id={strategyId}>
        <select aria-label="群聊上下文传递" value={chat.relayReplies === false ? 'independent' : 'relay'} disabled={freeze}
          onChange={(event) => { const relay = event.target.value === 'relay'; void act(() => desk!['chat-flow'](chat.id, relay), '无法更新群聊模式。') }}>
          <option value="relay">接力讨论</option><option value="independent">独立作答</option>
        </select>
        <select aria-label="首位发言角色" value={chat.roleIds[0]} disabled={freeze}
          onChange={(event) => { const id = event.target.value; void act(() => desk!['chat-order'](chat.id, [id, ...chat.roleIds.filter((other) => other !== id)]), '无法调整发言顺序。') }}>
          {roster.map((role) => <option key={role.id} value={role.id}>首位 · {role.name}</option>)}
        </select>
        <label className="round-limit">最多 <input type="number" aria-label="讨论轮数上限" min={1} max={50} value={rounds}
          onChange={(event) => setRounds(event.currentTarget.valueAsNumber || 1)} /> 轮</label>
        <label><Switch checked={autoStop} onCheckedChange={setAutoStop} aria-label="允许提前结束" /> AI 判断提前结束</label>
      </div>
    </div>}
    <form className="composer-card" onSubmit={(event) => { event.preventDefault(); submit('queue') }}>
      <div className="input-area">
        {matchingMentions.length > 0 && <div id="v2-mentions" className="mention-menu" aria-label="发言角色" role="listbox">
          {matchingMentions.map((label, index) => <Button type="button" key={label} size="sm" variant={mentionIndex === index ? 'secondary' : 'ghost'} id={'mention-option-' + index} role="option" aria-selected={mentionIndex === index} onClick={() => insertMention(label)}>@{label}</Button>)}
        </div>}
        <textarea ref={input} aria-label="消息输入框" rows={expanded ? 7 : 3} maxLength={150000}
          placeholder="发送消息，输入 @ 点名角色" value={text} readOnly={busy}
          aria-autocomplete="list" aria-controls={matchingMentions.length ? 'v2-mentions' : undefined}
          aria-activedescendant={matchingMentions.length ? 'mention-option-' + mentionIndex : undefined}
          onChange={(event) => updateText(event.target.value, event.target.selectionStart)}
          onPaste={(event) => {
            if ([...event.clipboardData.items].some((item) => item.type.startsWith('image/'))) {
              event.preventDefault()
              void act(() => desk!.image(chat.id), desk?.isMobileWeb ? '无法上传图片。' : '无法粘贴剪贴板图片。')
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setMention('')
            if (matchingMentions.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault()
              const direction = event.key === 'ArrowUp' ? -1 : 1
              setMentionIndex((current) => (current + direction + matchingMentions.length) % matchingMentions.length)
              return
            }
            if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return
            const modified = event.ctrlKey || event.metaKey
            if (matchingMentions.length) {
              if (modified) return
              event.preventDefault()
              insertMention(matchingMentions[mentionIndex] || matchingMentions[0])
            } else if (modified === (shortcut === 'ctrl-enter')) {
              event.preventDefault()
              submit('queue')
            }
          }} />
        <Button type="button" className="composer-expand" size="icon-sm" variant="ghost" aria-expanded={expanded}
          aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'}
          onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 /> : <Maximize2 />}</Button>
      </div>
      {!!files.length && <ul className="draft-attachments">{files.map((file) => <DraftAttachment key={file.id}
        chatId={chat.id} file={file} disabled={freeze} remove={() => void act(() => desk!['attachment-remove'](chat.id, file.id), '无法移除附件。')} />)}</ul>}
      {!!scheduledAt && <div className="schedule-selection">
        <span>定时发送 · {formatSchedule(scheduledAt)}</span>
        <Button type="button" size="sm" variant="ghost" disabled={freeze} onClick={() => { setError(''); setSchedulePicker({}) }}>改时间</Button>
        <Button type="button" size="sm" variant="ghost" disabled={freeze} onClick={() => chooseTime()}>取消定时</Button>
      </div>}
      <div className="composer-toolbar">
        <Button type="button" size="icon-sm" variant="ghost" aria-label="添加附件" disabled={freeze} onClick={() => void act(async () => {
          const selected = await desk!.pick('files')
          if (selected.length) await desk!['attachment-stage'](chat.id, selected)
        }, '无法添加附件。')}><Paperclip /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={desk?.isMobileWeb ? "选择图片" : "粘贴图片"} disabled={freeze} onClick={() => void act(() => desk!.image(chat.id), desk?.isMobileWeb ? '无法上传图片。' : '无法粘贴剪贴板图片。')}><Camera /></Button>
        {!desk?.isMobileWeb && desk?.platform !== 'linux' && <Button type="button" size="icon-sm" variant="ghost" aria-label="开始语音听写" disabled={freeze} onClick={() => {
          input.current?.focus()
          void act(async () => { if (!(await desk!['voice-dictation']('start')).ok) throw new Error('无法开始听写。') }, '无法开始听写。')
        }}><Mic /></Button>}
        <Button type="button" size="icon-sm" variant="ghost" aria-label="选择发言角色" onClick={() => {
          const from = input.current?.selectionStart ?? text.length
          const to = input.current?.selectionEnd ?? from
          const insertion = from && !/\s$/.test(text.slice(0, from)) ? ' @' : '@'
          edit(text.slice(0, from) + insertion + text.slice(to))
          setMentionIndex(0)
          setMention('@')
          requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(from + insertion.length, from + insertion.length) })
        }}><AtSign /></Button>
        {!!snapshot.skills?.some((skill) => skill.enabled !== false) && <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost" className="composer-skills">
            <Sparkles />技能<ChevronDown />
          </Button></DropdownMenu.Trigger>
          <DropdownMenu.Portal><DropdownMenu.Content className="tool-popover" side="top" align="start" sideOffset={6}
            onCloseAutoFocus={(event) => { event.preventDefault(); input.current?.focus() }}>
            {snapshot.skills.filter((skill) => skill.enabled !== false).map((skill) =>
              <DropdownMenu.Item key={skill.id} onSelect={() => edit('/' + skill.command + ' ' + text)}>{skill.name}</DropdownMenu.Item>)}
          </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>}
        <Button type="button" size="sm" variant="ghost" className="composer-shortcut-toggle"
          title={shortcutHint} aria-label={shortcutLabel + '（' + shortcutHint + '）'} aria-pressed={modifiedSend}
          onPointerDown={event => event.preventDefault()} onClick={() => changeShortcut(modifiedSend ? 'enter' : 'ctrl-enter')}>
          {shortcutLabel}
        </Button>
        {single && <><input aria-label="对话模型" value={model} maxLength={200} onChange={(event) => setModel(event.target.value)} placeholder={single.model || '跟随角色模型'} />
          <select aria-label="推理强度" value={effort} onChange={(event) => setEffort(event.target.value)}>
            {effort && !efforts.some(([key]) => key === effort) && <option value={effort}>{effort}</option>}
            {efforts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></>}
        <div className="send-actions">
          <Button type="button" size="icon-sm" variant="ghost" aria-label="设置定时发送" title="设置定时发送" disabled={freeze}
            onClick={() => { setError(''); setSchedulePicker({}) }}><Clock aria-hidden="true" /></Button>
          {inputBusy && !workflowBusy && !scheduledAt && <Button type="button" variant="secondary" size="sm" disabled={freeze || (!text.trim() && !files.length)} onClick={() => submit('interrupt')}>立即插队</Button>}
          <Button type="submit" className="composer-send" disabled={freeze || (!text.trim() && !files.length)}><Send aria-hidden="true" />
            {scheduledAt ? '定时发送' : queuePending ? '加入队列' : '发送'}</Button>
        </div>
      </div>
    </form>
    {error && !schedulePicker && <p role="alert" className="message-note">{error}</p>}
  </section>
}


function DraftAttachment({ chatId, file, disabled, remove }: {
  chatId: string; file: Attachment; disabled: boolean; remove: () => void
}) {
  const [preview, setPreview] = useState(file.thumbnail)
  useEffect(() => {
    if (file.thumbnail || !/\.(?:png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name || file.path)) return
    let active = true
    void desk?.['attachment-thumbnail'](chatId, file.id).then((value) => {
      if (active) setPreview(value || undefined)
    }).catch(() => {})
    return () => { active = false }
  }, [chatId, file.id, file.name, file.path, file.thumbnail])

  return <li title={file.name || file.path}>
    {preview ? <img src={preview} alt="" /> : <span className="attachment-icon"><File size={15} /></span>}
    <span className="attachment-name">{file.name || file.path}</span>
    <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label="移除附件" onClick={remove}><X /></Button>
  </li>
}
