import { useEffect, useId, useRef, useState } from 'react'
import { AtSign, Camera, ChevronDown, File, Maximize2, Mic, Minimize2, Paperclip, Send, Sparkles, Square, X } from 'lucide-react'
import { actionError, desk, type Attachment, type Chat, type WorkspaceSnapshot } from '@/api/desk'
import { DropdownMenu } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import type { SendShortcut } from '@/lib/send-shortcut'

const drafts = new Map<string, string>()
const efforts = [['', '跟随角色'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高']]

export function Composer({ chat, snapshot, shortcut }: { chat: Chat; snapshot: WorkspaceSnapshot; shortcut: SendShortcut }) {
  const [text, setText] = useState(() => drafts.get(chat.id) ?? chat.draft ?? '')
  const [rounds, setRounds] = useState(chat.maxRounds ?? 1)
  const [autoStop, setAutoStop] = useState(chat.autoStop ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mention, setMention] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [strategyExpanded, setStrategyExpanded] = useState(false)
  const strategyId = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const request = useRef(false)
  const dirty = useRef(false)
  const running = snapshot.running[chat.id]
  const inputBusy = snapshot.inputBusy[chat.id]
  const roster = chat.roleIds.flatMap((id) => snapshot.roles.filter((role) => role.id === id))
  const files = chat.draftAttachments ?? []
  const single = roster.length === 1 ? roster[0] : undefined
  const roleSettings = single && chat.roleSettings?.[single.id]
  const [model, setModel] = useState(roleSettings?.model || '')
  const [effort, setEffort] = useState(roleSettings?.effort || '')

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
    if (dirty.current) void desk?.draft(chat.id, drafts.get(chat.id) ?? '').catch(() => {})
  }, [chat.id])

  useEffect(() => {
    const target = window as Window & { saveDraftNow?: () => Promise<unknown> }
    const saveDraft = async () => {
      if (!dirty.current) return
      if (timer.current !== null) clearTimeout(timer.current)
      const value = drafts.get(chat.id) ?? ''
      await desk?.draft(chat.id, value)
      if (drafts.get(chat.id) === value) dirty.current = false
    }
    target.saveDraftNow = saveDraft
    return () => { if (target.saveDraftNow === saveDraft) delete target.saveDraftNow }
  }, [chat.id])

  function edit(value: string) {
    setText(value)
    dirty.current = true
    drafts.set(chat.id, value)
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void desk?.draft(chat.id, value).then(() => {
        if (drafts.get(chat.id) === value) dirty.current = false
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

  function submit(mode: 'queue' | 'interrupt') {
    if (!desk || (!text.trim() && !files.length)) return
    const api = desk
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      await api.draft(chat.id, text)
      if (single && (model !== (roleSettings?.model || '') || effort !== (roleSettings?.effort || ''))) {
        await api['chat-role-settings'](chat.id, single.id, { model, effort })
      }
      const result = await api.send({ chatId: chat.id, text, attachmentIds: files.map((file) => file.id),
        rounds, autoStop, mode, resolveMentions: true })
      if (result.accepted) {
        drafts.delete(chat.id)
        dirty.current = false
        setText('')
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

  const mentionLabels = new Set(['所有角色', '所有人'])
  const choices = roster.flatMap((role) => {
    let label = role.name
    let suffix = 2
    while (mentionLabels.has(label)) label = role.name + '（' + suffix++ + '）'
    mentionLabels.add(label)
    return role.enabled === false ? [] : [label]
  })
  if (roster.length > 1) choices.unshift('所有角色')
  const matchingMentions = mention ? choices.filter((label) => label.toLowerCase().includes(mention.slice(1).trim().toLowerCase())) : []
  const freeze = busy || !desk
  if (chat.workflow || chat.disbandedAt) return <p className="read-only">{chat.workflow ? '请在旧版工作台运行此工作流。' : '此群聊已解散，聊天记录只读。'}</p>

  return <section className="composer" aria-label="消息输入区">
    {(running || inputBusy) && <div className="run-status"><span className="run-dot" />
      <span role="status">{running ? `${roster.find((role) => role.id === running.roleId)?.name || '角色'} ${running.stopping ? '正在停止' : '正在发言'} · ${running.round}/${running.rounds} 轮` : '任务处理中'}</span>
      <Button size="sm" variant="ghost" disabled={freeze || running?.stopping} onClick={() => void act(() => desk!.pause(chat.id), '无法停止当前任务。')}><Square aria-hidden="true" />停止</Button>
    </div>}
    {!!chat.inputQueue?.length && <details className="queue">
      <summary>待发送 {chat.inputQueue.length} 条{chat.queuePaused ? ' · 已暂停' : ''}</summary>
      <div className="queue-items">
        <Button size="sm" variant="secondary" disabled={freeze} onClick={() => void act(async () => {
          const force = snapshot.forceStops[chat.id]
          if (chat.queuePaused) {
            if (force?.unconfirmed && !confirm('请确认上一个后台任务已经结束，再继续队列。')) return
            await desk!['queue-resume'](chat.id, force?.unconfirmed ? force.id : undefined)
          } else await desk!['queue-pause'](chat.id)
        }, '无法更新发送队列。')}>{chat.queuePaused ? '继续队列' : '暂停队列'}</Button>
        {chat.inputQueue.map((entry) => <div className="queue-row" key={entry.id}>
          <span>{entry.value.text || '仅附件消息'}</span>
          <Button size="sm" variant="ghost" disabled={freeze || entry.state === 'dispatching'} onClick={() => void act(() => desk!['queue-now'](chat.id, entry.id), '无法插队。')}>插队</Button>
          <Button size="sm" variant="ghost" disabled={freeze || entry.state === 'dispatching'} onClick={() => {
            if (confirm('移除这条待发消息？')) void act(() => desk!['queue-remove'](chat.id, entry.id), '无法移除待发消息。')
          }}>移除</Button>
        </div>)}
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
        {single && <><input aria-label="对话模型" value={model} maxLength={200} onChange={(event) => setModel(event.target.value)} placeholder={single.model || '跟随角色模型'} />
          <select aria-label="推理强度" value={effort} onChange={(event) => setEffort(event.target.value)}>
            {effort && !efforts.some(([key]) => key === effort) && <option value={effort}>{effort}</option>}
            {efforts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></>}
        <div className="send-actions">
          {inputBusy && <Button type="button" variant="secondary" size="sm" disabled={freeze || (!text.trim() && !files.length)} onClick={() => submit('interrupt')}>立即插队</Button>}
          <Button type="submit" className="composer-send" disabled={freeze || (!text.trim() && !files.length)}><Send aria-hidden="true" />{inputBusy ? '加入队列' : '发送'}</Button>
        </div>
      </div>
    </form>
    {error && <p role="alert" className="message-note">{error}</p>}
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
