import type { MessageJump } from './message-search'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Activity, Check, CircleAlert, Copy, Image, LoaderCircle } from 'lucide-react'
import { actionError, desk, type Chat, type Message, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { CacheUsageDetails } from './cache-usage'

function mergeMessages(current: Message[], updates: Message[]) {
  const merged = new Map(current.map((message) => [message.id, message]))
  for (const message of updates) merged.set(message.id, message)
  return [...merged.values()]
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const code = useRef<HTMLPreElement>(null)
  const [feedback, setFeedback] = useState('')
  return <div className="code-block">
    <div><Button size="sm" variant="ghost" onClick={async () => {
      try { await desk?.copy(code.current?.textContent ?? ''); setFeedback('已复制') }
      catch { setFeedback('复制失败') }
    }}><Copy aria-hidden="true" />{feedback || '复制代码'}</Button></div>
    <pre ref={code}>{children}</pre>
  </div>
}

const markdownPlugins = [remarkGfm]
function MessageDetails({ message, chatId }: { message: Message; chatId: string }) {
  const [open, setOpen] = useState(false)
  const [activity, setActivity] = useState<{ status: string; title: string }[]>()
  const [terminal, setTerminal] = useState<string>()
  const [error, setError] = useState('')
  const count = message.activityCount || 0
  const running = message.status === 'running'
  const failed = message.status === 'failed' || message.status === 'interrupted'
  useEffect(() => {
    if (!open || !desk) return
    let active = true
    void desk['message-details'](chatId, message.id, 'activities').then((items) => {
      if (active) { setActivity(items); setError('') }
    }).catch(() => { if (active) setError('无法读取工具活动。') })
    return () => { active = false }
  }, [open, chatId, message.id, count, running])
  return <details className="activity" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{running ? <LoaderCircle className="working" /> : failed ? <CircleAlert /> : <Check />}
      {running ? '执行中' : failed ? '已结束' : '已完成'} · {count} 项工具调用</summary>
    {open && <div className="activity-content">
      {error && <p role="alert">{error}</p>}
      <div className="activity-heading"><ul>{activity?.map((item, index) => <li key={index}><span>{({ running: '运行中', complete: '完成', failed: '失败', interrupted: '已中断' })[item.status] || '工具活动'}</span>{item.title}</li>)}</ul>
      <Button variant="ghost" size="sm" onClick={async () => {
        if (terminal !== undefined) { setTerminal(undefined); return }
        try { setTerminal(await desk?.['message-details'](chatId, message.id, 'terminal') || '暂无输出') }
        catch { setError('无法读取任务输出。') }
      }}>{terminal === undefined ? '查看任务输出' : '收起任务输出'}</Button></div>
      {terminal !== undefined && <pre>{terminal}</pre>}
    </div>}
  </details>
}

function MessageImages({ chatId, messageId }: { chatId: string; messageId: string }) {
  type ReplyImage = { path: string; name: string; thumbnail?: string; sourcePath?: string }
  const [images, setImages] = useState<ReplyImage[]>()
  const [preview, setPreview] = useState<ReplyImage>()
  const [original, setOriginal] = useState<string>()
  const [feedback, setFeedback] = useState('')
  const [imageBusy, setImageBusy] = useState(false)
  const [error, setError] = useState(false)
  return <div className="message-images">
    {!images && <Button size="sm" variant="secondary" onClick={async () => {
      try { setImages(await desk?.['message-images'](chatId, messageId) ?? []); setError(false) }
      catch { setError(true) }
    }}><Image aria-hidden="true" />查看图片</Button>}
    {error && <p role="alert">无法加载图片。</p>}
    {images?.length === 0 && <p>没有可预览的图片。</p>}
    {images?.map((file) => file.thumbnail ? <button key={file.path} type="button" onClick={() => { setOriginal(undefined); setFeedback(''); setPreview(file) }}>
      <img src={file.thumbnail} alt={file.name} loading="lazy" />
    </button> : <p key={file.path}>{file.name} · 无法预览</p>)}
    {preview && <dialog className="image-dialog" aria-label="图片预览" ref={(node) => { if (node && !node.open) node.showModal() }} onClose={() => setPreview(undefined)}>
      <div className="tool-controls">
        <Button size="sm" variant="secondary" disabled={imageBusy || !!original} onClick={async () => {
          setImageBusy(true); setFeedback('')
          try {
            const result = await desk!['message-image-original'](chatId, messageId, preview.sourcePath || preview.path)
            if (result.dataUrl) setOriginal(result.dataUrl)
            else setFeedback('无法读取原图，已保留缩略图。')
          } catch { setFeedback('无法读取原图，已保留缩略图。') }
          finally { setImageBusy(false) }
        }}>查看原图</Button>
        {!desk?.isMobileWeb && <Button size="sm" variant="secondary" disabled={imageBusy} onClick={async () => {
          setImageBusy(true); setFeedback('')
          try { await desk!['message-image-copy'](chatId, messageId, preview.sourcePath || preview.path); setFeedback('已复制图片') }
          catch { setFeedback('无法复制原图。') }
          finally { setImageBusy(false) }
        }}>复制图片</Button>}
        <Button size="sm" variant="secondary" onClick={() => setPreview(undefined)}>关闭预览</Button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      <img src={original || preview.thumbnail} alt={preview.name} />
    </dialog>}
  </div>
}

function GeminiTurn({ chatId, messageId }: { chatId: string; messageId: string }) {
  const [open, setOpen] = useState(false)
  const [reply, setReply] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal() }, [open])
  const perform = async (operation: () => Promise<void>, fallback: string) => {
    if (busy) return
    setBusy(true); setError('')
    try { await operation() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { setBusy(false) }
  }
  return <section className="activity gemini-web-turn">
    <p>打开网页后粘贴提示词并发送，再复制网页回复回来。</p>
    <div className="tool-controls">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void perform(() =>
        desk!['gemini-web-open-turn'](chatId, messageId), '无法复制提示词并打开 Gemini。')}>复制提示词并打开 Gemini</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => {
        setReply(''); setOpen(true)
        void perform(async () => {
          const text = await desk!['gemini-web-clipboard-reply'](chatId, messageId)
          setReply(current => current || text)
        }, '无法读取剪贴板，可手动粘贴回复。')
      }}>从剪贴板录入</Button>
    </div>
    {!open && error && <p role="alert">{error}</p>}
    {open && <dialog ref={dialog} className="workspace-dialog" aria-label="录入 Gemini 回复" onClose={() => setOpen(false)}>
      <form className="chat-settings-form" onSubmit={event => {
        event.preventDefault()
        void perform(async () => { await desk!['gemini-web-reply'](chatId, messageId, reply); setOpen(false) }, '无法录入回复。')
      }}>
        <h2>录入 Gemini 回复</h2>
        {error && <p role="alert">{error}</p>}
        <label>网页回复<textarea required rows={9} maxLength={150000} value={reply} onChange={event => setReply(event.target.value)} /></label>
        <footer><Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>取消</Button>
          <Button type="submit" disabled={busy || !reply.trim()}>录入回复</Button></footer>
      </form>
    </dialog>}
  </section>
}

export function Avatar({ role, fallback }: { role?: Role; fallback?: string }) {
  return <span className="avatar" aria-hidden="true">{role?.avatarUrl?.startsWith('data:image/')
    ? <img src={role.avatarUrl} alt="" /> : (role?.name || fallback || 'AI').slice(0, 2)}</span>
}

interface MessageActions {
  onWorkflowProposal?: (message: Message) => void
  onWorkflowRun?: (id: string) => void
  onTaskOutput?: (message: Message) => void
  onRestore?: (message: Message) => void
  onHandoff?: (message: Message) => void
}

const moderatorDecisions: Record<string, string> = { complete: '讨论已完成', continue: '继续讨论', needs_user: '需要你的信息或决定' }
const messageStates: Record<string, string> = { running: '执行中', complete: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' }

function SpecialMessage({ chatId, projectId, message, role, highlight, onTaskOutput, onHandoff }: MessageActions &
  { chatId: string; projectId: string; message: Message; role?: Role; highlight?: boolean }) {
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  async function act(operation: () => Promise<unknown>, fallback: string, success = '') {
    if (!desk || busy) return
    setBusy(true); setFeedback('')
    try { await operation(); setFeedback(success) }
    catch (error) { setFeedback(actionError(error, fallback)) }
    finally { setBusy(false) }
  }
  const moderator = message.moderatorTask
  const result = message.moderatorResult
  const diagnostic = message.moderatorDiagnostic
  const stage = moderator === 'compact' ? '压缩历史' : moderator === 'workflow-route' ? '选择工作流角色' : '判断讨论'
  const outcome = message.status === 'running' ? stage + '中…' : message.status === 'complete'
    ? result?.kind === 'compact' ? '已压缩 ' + result.messageCount + ' 条早期消息'
      : result?.kind === 'workflow-route' ? '已选择 ' + (result.roleName || result.roleId || '角色')
      : moderatorDecisions[result?.decision || ''] || stage + '：正在核对结果'
    : message.status === 'cancelled' ? stage + '已暂停' : message.moderatorFallback ? '压缩历史未完成，已回退原文' : stage + '未完成'
  return <article data-message-id={message.id} className={'message special-message' + (highlight ? ' message-search-match' : '')}>
    {moderator ? <details className="activity moderator-message">
      <summary>主持人 · {message.roleName} · {outcome}</summary>
      {message.moderatorFallback && <p>本次未采用新摘要，已保留原始历史并继续角色回复。</p>}
      <p>{message.note || (result?.kind === 'compact' ? '原始记录保留，最新提问和近期消息未压缩。' : result?.reason)}</p>
      {moderator === 'compact' && diagnostic?.triggerBytes && diagnostic.thresholdBytes ? <p>
        历史 {(diagnostic.triggerBytes / 1024).toFixed(1)} KiB，达到 {(diagnostic.thresholdBytes / 1024).toFixed(0)} KiB 压缩阈值；
        处理 {diagnostic.sourceMessages} 条早期消息，最近 {diagnostic.retainedMessages} 条保持原样。</p> : null}
      {result?.summary && <details><summary>查看上下文摘要</summary><pre>{result.summary}</pre>
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => void act(() => desk!.copy(result.summary!), '无法复制摘要。', '已复制摘要')}>复制摘要</Button>
      </details>}
      <CacheUsageDetails usage={message} />
      {onTaskOutput && <Button size="sm" variant="ghost" onClick={() => onTaskOutput(message)}>查看主持人任务输出</Button>}
    </details> : <section className="activity skill-result">
      <header><strong>/{message.command} · {message.skillName}</strong> · {message.handoff ? '待确认' : messageStates[message.status || ''] || '技能结果'}</header>
      <small>{role ? '由 ' + role.name + ' 调用' : '手动调用'}{message.model && ' · ' + message.model}</small>
      {message.handoff && <p>{message.handoff.projectName} / {message.handoff.targetName} · {message.handoff.recipientNames.join('、')}</p>}
      <details><summary>{message.handoff ? '查看转交内容' : '查看请求'}</summary><pre>{message.request}</pre></details>
      {message.note && <p>{message.note}</p>}
      {!!message.files?.length && <><MessageImages chatId={chatId} messageId={message.id} /><ul>
        {message.files.map(file => <li key={file.id || file.path}>{file.name || file.path} <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => void act(() => desk!.open(file.path, projectId, { chatId, messageId: message.id }), '无法打开原文件。')}>打开原图</Button>
          <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => void act(() => desk!.copy(file.path), '无法复制路径。', '已复制路径')}>复制路径</Button></li>)}</ul></>}
      <div className="tool-controls">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => desk!.copy([
          '/' + message.command, message.request, message.status, message.model, message.note, ...(message.files || []).map(file => file.path),
        ].filter(Boolean).join('\n')), '无法复制结果。', '已复制结果')}>复制结果</Button>
        {message.handoff && onHandoff && <Button size="sm" variant="outline" onClick={() => onHandoff(message)}>确认转交</Button>}
        {message.status === 'running' && <Button size="sm" variant="outline" disabled={busy}
          onClick={() => void act(() => desk!['skill-cancel'](chatId, message.id), '无法取消技能。')}>取消技能</Button>}
      </div>
    </section>}
    {feedback && <p role="status">{feedback}</p>}
  </article>
}

export function MessageRow({ chatId, projectId, message, role, onWorkflowProposal, onWorkflowRun, onTaskOutput, onRestore, onHandoff, highlight }: MessageActions &
  { chatId: string; projectId: string; message: Message; role?: Role; highlight?: boolean }) {
  const [copyStatus, setCopyStatus] = useState('')
  const [linkError, setLinkError] = useState('')
  const assistant = message.kind === 'assistant'
  if (message.kind === 'skill' || message.moderatorTask) return <SpecialMessage chatId={chatId} projectId={projectId}
    message={message} role={role} highlight={highlight} onTaskOutput={onTaskOutput} onHandoff={onHandoff} />
  return <article className={`message message-${message.kind}${highlight ? " message-search-match" : ""}`} data-message-id={message.id}>
    {assistant && <Avatar role={role} fallback={message.roleName} />}
    <div className="message-body">
      {assistant && <header><strong>{message.roleName || role?.name || 'AI 小队'}</strong>{message.model && <small>{message.model}</small>}</header>}
      {message.workflowTitle && !message.workflowResult && <small>{[message.workflowTitle,
        ...(message.workflowPath || []).map(step => step.title + (step.round ? ' · 第 ' + step.round + ' 轮' : ''))].join(' / ')}</small>}
      {assistant && message.geminiWeb && message.status === 'running' && <GeminiTurn chatId={chatId} messageId={message.id} />}
      {assistant ? <div className="markdown">
        <Markdown skipHtml remarkPlugins={markdownPlugins} components={{
          pre: CodeBlock,
          img: ({ alt }) => alt ? <span>{alt}</span> : null,
          a: ({ href, children }) => href && (/^https?:\/\//i.test(href) || !/^[a-z][a-z0-9+.-]*:/i.test(href))
            ? <button className="markdown-link" type="button" title={href} onClick={async () => {
              try { await desk?.open(href, projectId, { chatId, messageId: message.id }); setLinkError('') }
              catch { setLinkError('无法打开链接。') }
            }}>{children}</button> : <span>{children}</span>,
        }}>{message.text || (message.status === 'running' ? '正在生成…' : '')}</Markdown>
      </div> : <p className="plain-message">{message.text}</p>}
      {!!message.attachments?.length && <ul className="message-attachments">{message.attachments.map((file) =>
        <li key={file.id || file.path}>{file.name || file.path}</li>)}</ul>}
      {assistant && (!!message.imagePaths?.length || /!\[|\.(?:png|jpe?g|gif|webp)\b/i.test(message.text || '')) && <MessageImages chatId={chatId} messageId={message.id} />}
      {message.thinking && <details className="activity message-reasoning"><summary>思考摘要</summary><pre>{message.thinking}</pre></details>}
      {!!message.activityCount && <MessageDetails chatId={chatId} message={message} />}
      {message.workflowProposal && onWorkflowProposal && <Button size="sm" variant="secondary" onClick={() => onWorkflowProposal(message)}>
        {message.workflowProposal.operation === 'create' ? '查看工作流创建稿' : '查看工作流修改稿'}
      </Button>}
      {linkError && <p role="alert">{linkError}</p>}
      {message.note && <p className="message-note">{message.note}</p>}
      {assistant && (message.nativeSession || message.cacheUsage || message.cacheRequests?.length) ? <div className="message-diagnostics">
        {message.nativeSession && <small className="native-session-label" title={message.nativeSession.id || '等待 CLI 返回会话 ID'}>
          {({ resumed: '沿用原生会话', compatibility: '历史衔接（CLI 不支持恢复）' } as Record<string, string>)[message.nativeSession.mode || ''] || '新原生会话'}
        </small>}
        <CacheUsageDetails usage={message} />
      </div> : null}
      <footer><time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        {assistant && !message.workflowResult && onTaskOutput && <Button variant="ghost" size="sm" onClick={() => onTaskOutput(message)}>任务输出</Button>}
        {message.kind === 'user' && onRestore && <Button variant="ghost" size="sm" onClick={() => onRestore(message)}>恢复输入</Button>}
        {message.workflowResult && message.workflowRunId && onWorkflowRun && <Button variant="ghost" size="sm"
          onClick={() => onWorkflowRun(message.workflowRunId!)}>查看运行记录</Button>}
        {message.text && <Button variant="ghost" size="sm" onClick={async () => {
          try { await desk?.copy(message.text!); setCopyStatus('已复制') }
          catch { setCopyStatus('复制失败') }
        }}><Copy aria-hidden="true" />{copyStatus || '复制全文'}</Button>}
      </footer>
    </div>
  </article>
}

const historyApi = desk as (typeof desk & {
  'chat-messages'(id: string, cursor?: { before?: string; after?: string; around?: string }): Promise<{ messages: Message[]; older: boolean; newer?: boolean }>
})

export function History({ chat, roles, jump, ...actions }: MessageActions & {
  chat: Chat; roles: Role[]; jump?: MessageJump
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [older, setOlder] = useState(false)
  const [newer, setNewer] = useState(false)
  const hasNewer = useRef(false)
  const [latestAfterJump, setLatestAfterJump] = useState<number>()
  const [highlight, setHighlight] = useState<string>()
  const scrollTarget = useRef<string | undefined>(undefined)
  const pageEpoch = useRef(0)
  const target = jump && jump.sequence !== latestAfterJump ? jump : undefined
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const prependHeight = useRef<number | null>(null)
  const [reload, setReload] = useState(0)
  const loadedOlder = useRef(false)

  useEffect(() => {
    if (!historyApi) return
    let active = true
    pageEpoch.current++
    setLoading(true)
    if (target) {
      follow.current = false
      loadedOlder.current = false
      prependHeight.current = null
    } else setHighlight(undefined)
    let pending: Map<string, Message> | undefined = new Map()
    const unsubscribe = historyApi.on('message', ({ chatId, message, atEnd }) => {
      if (chatId !== chat.id || !message || message.taskOutputOnly) return
      if (pending) pending.set(message.id, message)
      else setMessages((current) => (!hasNewer.current && atEnd) || current.some((item) => item.id === message.id)
        ? mergeMessages(current, [message]) : current)
    })
    void historyApi['chat-messages'](chat.id, target ? { around: target.id } : undefined).then((page) => {
      if (!active || !pending) return
      const updates = [...pending.values()]
      const pageHasNewer = Boolean(page.newer)
      hasNewer.current = pageHasNewer
      setNewer(pageHasNewer)
      if (target && page.messages.some(message => message.id === target.id)) {
        scrollTarget.current = target.id
        setHighlight(target.id)
      } else if (target) {
        setHighlight(undefined)
        setError('\u627e\u4e0d\u5230\u8fd9\u6761\u6d88\u606f\uff0c\u53ef\u80fd\u5df2\u88ab\u5220\u9664\u3002')
      }
      setMessages((current) => {
        const head = page.messages[0];
        const prefix = !target && head && page.older ? current.filter((message) => message.at < head.at) : []
        const visibleUpdates = pageHasNewer ? updates.filter(update => page.messages.some(message => message.id === update.id)) : updates
        return mergeMessages([...prefix, ...page.messages], visibleUpdates)
      });
      if (!loadedOlder.current) setOlder(page.older)
      pending = undefined
    }).catch(() => { if (active) setError('无法加载对话消息。') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; unsubscribe() }
  }, [chat.id, chat.historyVersion, reload, target?.id, target?.sequence])

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    if (scrollTarget.current) {
      const row = node.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(scrollTarget.current) + '"]')
      if (row) row.scrollIntoView({ block: 'center' })
      scrollTarget.current = undefined
    } else if (prependHeight.current !== null) {
      node.scrollTop += node.scrollHeight - prependHeight.current
      prependHeight.current = null
    } else if (follow.current) node.scrollTop = node.scrollHeight
  }, [messages])
  useEffect(() => {
    if (!loading && !error && !newer && chat.unread && follow.current) void desk?.read(chat.id).catch(() => {})
  }, [chat.id, chat.unread, error, loading, newer])

  async function loadMore(side: 'before' | 'after') {
    const anchor = side === 'before' ? messages[0] : messages.at(-1)
    if (!historyApi || !anchor || loading) return
    const epoch = pageEpoch.current
    setLoading(true)
    try {
      const page = await historyApi['chat-messages'](chat.id, { [side]: anchor.id })
      if (epoch !== pageEpoch.current) return
      if (side === 'before') {
        prependHeight.current = scroller.current?.scrollHeight ?? null
        loadedOlder.current = true
        setOlder(page.older)
      } else {
        follow.current = false
        hasNewer.current = Boolean(page.newer)
        setNewer(hasNewer.current)
      }
      setMessages((current) => mergeMessages(page.messages, current))
    } catch {
      if (epoch === pageEpoch.current) setError('\u65e0\u6cd5\u52a0\u8f7d\u66f4\u591a\u6d88\u606f\u3002')
    } finally { if (epoch === pageEpoch.current) setLoading(false) }
  }

  function goLatest() {
    if (!target) return
    pageEpoch.current++
    follow.current = true
    loadedOlder.current = false
    hasNewer.current = false
    setOlder(false)
    setNewer(false)
    setError('')
    setMessages([])
    setLatestAfterJump(target.sequence)
  }

  return <div ref={scroller} className="chat-scroll" onScroll={(event) => {
    const node = event.currentTarget
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60
    if (follow.current && !newer && chat.unread && !loading && !error) void desk?.read(chat.id).catch(() => {})
  }}><div className="reading-column">
    {older && <Button className="history-more" variant="secondary" disabled={loading} onClick={() => void loadMore('before')}>加载更早消息</Button>}
    {error && <p role="alert">{error} <Button size="sm" variant="ghost" onClick={() => { setError(''); setLoading(true); setReload((value) => value + 1) }}>重试</Button></p>}
    {loading && !messages.length && <p role="status">正在加载消息…</p>}
    {!loading && !error && !messages.length && <div className="chat-empty"><Activity /><h2>开始对话</h2><p>从下方发出第一条消息。</p></div>}
    {messages.map((message) => <MessageRow key={message.id} highlight={message.id === highlight} chatId={chat.id} projectId={chat.projectId} message={message} {...actions} onWorkflowProposal={chat.disbandedAt ? undefined : actions.onWorkflowProposal}
      onRestore={chat.disbandedAt ? undefined : actions.onRestore} onHandoff={chat.disbandedAt ? undefined : actions.onHandoff}
      role={roles.find((role) => role.id === (message.callerRoleId || message.roleId))} />)}
    {newer && <Button className="history-more" variant="secondary" disabled={loading} onClick={() => void loadMore('after')}>
      加载更新消息</Button>}
    {target && <Button className="history-more" variant="ghost" disabled={loading} onClick={goLatest}>回到最新</Button>}
  </div></div>
}
