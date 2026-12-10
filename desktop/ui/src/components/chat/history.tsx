import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Activity, Check, CircleAlert, Copy, Image, LoaderCircle } from 'lucide-react'
import { actionError, desk, type Chat, type Message, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'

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
  const [images, setImages] = useState<{ path: string; name: string; thumbnail?: string }[]>()
  const [preview, setPreview] = useState<{ name: string; thumbnail?: string }>()
  const [error, setError] = useState(false)
  return <div className="message-images">
    {!images && <Button size="sm" variant="secondary" onClick={async () => {
      try { setImages(await desk?.['message-images'](chatId, messageId) ?? []); setError(false) }
      catch { setError(true) }
    }}><Image aria-hidden="true" />查看图片</Button>}
    {error && <p role="alert">无法加载图片。</p>}
    {images?.length === 0 && <p>没有可预览的图片。</p>}
    {images?.map((file) => file.thumbnail ? <button key={file.path} type="button" onClick={() => setPreview(file)}>
      <img src={file.thumbnail} alt={file.name} loading="lazy" />
    </button> : <p key={file.path}>{file.name} · 无法预览</p>)}
    {preview && <dialog className="image-dialog" ref={(node) => { if (node && !node.open) node.showModal() }} onClose={() => setPreview(undefined)}>
      <Button variant="secondary" onClick={() => setPreview(undefined)}>关闭预览</Button>
      <img src={preview.thumbnail} alt={preview.name} />
    </dialog>}
  </div>
}

export function Avatar({ role, fallback }: { role?: Role; fallback?: string }) {
  return <span className="avatar" aria-hidden="true">{role?.avatarUrl?.startsWith('data:image/')
    ? <img src={role.avatarUrl} alt="" /> : (role?.name || fallback || 'AI').slice(0, 2)}</span>
}

export function MessageRow({ chatId, projectId, message, role, onWorkflowProposal }: { chatId: string; projectId: string; message: Message; role?: Role; onWorkflowProposal?: (message: Message) => void }) {
  const [copyStatus, setCopyStatus] = useState('')
  const [linkError, setLinkError] = useState('')
  const assistant = message.kind === 'assistant'
  return <article className={`message message-${message.kind}`} data-message-id={message.id}>
    {assistant && <Avatar role={role} fallback={message.roleName} />}
    <div className="message-body">
      {assistant && <header><strong>{message.roleName || role?.name || 'AI 小队'}</strong>{message.model && <small>{message.model}</small>}</header>}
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
      {(assistant || message.kind === 'skill') && (!!message.imagePaths?.length || /!\[|\.(?:png|jpe?g|gif|webp)\b/i.test(message.text || '')) && <MessageImages chatId={chatId} messageId={message.id} />}
      {!!message.activityCount && <MessageDetails chatId={chatId} message={message} />}
      {message.workflowProposal && onWorkflowProposal && <Button size="sm" variant="secondary" onClick={() => onWorkflowProposal(message)}>
        {message.workflowProposal.operation === 'create' ? '查看工作流创建稿' : '查看工作流修改稿'}
      </Button>}
      {linkError && <p role="alert">{linkError}</p>}
      {message.note && <p className="message-note">{message.note}</p>}
      <footer><time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        {message.text && <Button variant="ghost" size="sm" onClick={async () => {
          try { await desk?.copy(message.text!); setCopyStatus('已复制') }
          catch { setCopyStatus('复制失败') }
        }}><Copy aria-hidden="true" />{copyStatus || '复制全文'}</Button>}
      </footer>
    </div>
  </article>
}

export function History({ chat, roles, onWorkflowProposal }: { chat: Chat; roles: Role[]; onWorkflowProposal?: (message: Message) => void }) {
  const [messages, setMessages] = useState<Message[]>([])
  const [older, setOlder] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const prependHeight = useRef<number | null>(null)
  const [reload, setReload] = useState(0)
  const loadedOlder = useRef(false)

  useEffect(() => {
    if (!desk) return
    let active = true
    let pending: Map<string, Message> | undefined = new Map()
    const unsubscribe = desk.on('message', ({ chatId, message, atEnd }) => {
      if (chatId !== chat.id || !message || message.taskOutputOnly) return
      if (pending) pending.set(message.id, message)
      else setMessages((current) => atEnd || current.some((item) => item.id === message.id)
        ? mergeMessages(current, [message]) : current)
    })
    void desk['chat-messages'](chat.id).then((page) => {
      if (!active || !pending) return
      const updates = [...pending.values()];
      setMessages((current) => {
        const head = page.messages[0];
        const prefix = head && page.older ? current.filter((message) => message.at < head.at) : [];
        return mergeMessages([...prefix, ...page.messages], updates);
      });
      if (!loadedOlder.current) setOlder(page.older)
      pending = undefined
    }).catch(() => { if (active) setError('无法加载对话消息。') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; unsubscribe() }
  }, [chat.id, chat.historyVersion, reload])

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    if (prependHeight.current !== null) {
      node.scrollTop += node.scrollHeight - prependHeight.current
      prependHeight.current = null
    } else if (follow.current) node.scrollTop = node.scrollHeight
  }, [messages])
  useEffect(() => {
    if (!loading && !error && chat.unread && follow.current) void desk?.read(chat.id).catch(() => {})
  }, [chat.id, chat.unread, error, loading])

  async function loadOlder() {
    if (!desk || !messages[0] || loading) return
    setLoading(true)
    try {
      const page = await desk['chat-messages'](chat.id, { before: messages[0].id })
      prependHeight.current = scroller.current?.scrollHeight ?? null
      setMessages((current) => mergeMessages(page.messages, current))
      loadedOlder.current = true
      setOlder(page.older)
    } catch { setError('无法加载更早消息。') }
    finally { setLoading(false) }
  }

  return <div ref={scroller} className="chat-scroll" onScroll={(event) => {
    const node = event.currentTarget
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60
    if (follow.current && chat.unread && !loading && !error) void desk?.read(chat.id).catch(() => {})
  }}><div className="reading-column">
    {older && <Button className="history-more" variant="secondary" disabled={loading} onClick={() => void loadOlder()}>加载更早消息</Button>}
    {error && <p role="alert">{error} <Button size="sm" variant="ghost" onClick={() => { setError(''); setLoading(true); setReload((value) => value + 1) }}>重试</Button></p>}
    {loading && !messages.length && <p role="status">正在加载消息…</p>}
    {!loading && !error && !messages.length && <div className="chat-empty"><Activity /><h2>开始对话</h2><p>从下方发出第一条消息。</p></div>}
    {messages.map((message) => <MessageRow key={message.id} chatId={chat.id} projectId={chat.projectId} message={message} onWorkflowProposal={chat.disbandedAt ? undefined : onWorkflowProposal} role={roles.find((role) => role.id === message.roleId)} />)}
  </div></div>
}
