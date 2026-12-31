import { TaskReview } from '../tools/task-review'
import { previewLink } from '../tools/file-target'
import { ImageViewer } from './image-viewer'
import type { MessageJump } from './message-search'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import stripAnsi from 'strip-ansi'
import { Activity, ArrowDown, Check, ChevronDown, ChevronRight, CircleAlert, Copy, Image, LoaderCircle, Sparkles, Terminal, Undo2, X } from 'lucide-react'
import { actionError, desk, type ToolActivity, type Attachment, type Chat, type Message, type MessageInteraction, type Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { CacheUsageDetails } from './cache-usage'

type RuntimeMessage = Message & {
  permission?: string
  stopConfirmed?: boolean
  protocolTimeout?: { method?: string; timeoutMs?: number }
  workflowAttemptId?: string
  truncated?: boolean
  contextTransfer?: Message['contextTransfer'] & { messageCount?: number }
  nativeSession?: Message['nativeSession'] & { reason?: string }
  recovery?: Message['recovery'] & { state?: string; maxRetries?: number; transport?: string }
  cliShutdown?: Message['cliShutdown'] & { graceMs?: number; exitCode?: number; exitSignal?: string }
}

type RuntimeAttachment = Attachment & {
  kind?: string
  sizeBytes?: number
  width?: number
  height?: number
}

const uiErrorMessages = new Map<string, string>([
  ['App closed before completion. The partial response is preserved.', '应用在任务完成前退出，已收到的回复仍保留。'],
  ['ai-team is closing.', 'AI 小队正在退出。'],
  ['The local executor stopped reporting. Check the partial output before retrying.', '本机后台执行器已停止报告状态。请先检查已有输出，再决定是否重试。'],
  ['The remote agent did not confirm that it stopped. Check the remote job before resuming.', '远端任务尚未确认停止。请检查远端任务后再继续。'],
  ['The CLI disconnected without a completion event. The partial reply is preserved.', 'CLI 已断开，未收到完成信号。已收到的回复仍保留。'],
  ['CLI submission was not confirmed. Restore this message to retry.', '连接结束前尚未确认 CLI 收到消息。文字和附件已保留，可点击“恢复输入”重试。'],
])

function localizeNoteText(raw: string): string {
  const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  const upstream = /\b(Gemini|DeepSeek|Kimi \/ Moonshot|OpenAI) returned HTTP (\d{3})\./.exec(message)
  if (upstream) {
    const [, provider, status] = upstream
    const advice: Record<string, string> = {
      '400': '请检查模型和请求设置。',
      '401': '请检查 API Key。',
      '403': '请检查 API Key 和模型权限。',
      '404': '请检查模型和 API 地址。',
      '429': '请检查该 API 项目的额度、速率限制和计费状态。',
    }
    return `${provider} 返回 HTTP ${status}。${advice[status] || '请检查服务状态后重试。'}`
  }
  if (message.includes('Gemini stream ended before a finish reason')) return 'Gemini 的回复流在收到结束信号前断开。可查看已有输出，确认后重试。'
  if (message.includes('Upstream sent malformed stream data.')) return '模型服务返回了无法解析的流式数据。请检查服务状态后重试。'
  if (message.includes('Upstream returned ambiguous tool call fragments.')) return '模型服务返回的工具参数无法归属到具体调用，本批工具调用未发出。'
  if (message.includes('Upstream returned invalid tool arguments.')) return '模型服务返回了无效的工具参数。该调用未发出，可查看任务输出后重试。'
  return uiErrorMessages.get(message) || message
}

function emptyAssistantFallback(message: RuntimeMessage): string {
  if (message.errorCode === 'WORKBUDDY_DESKTOP_AUTH_UNAVAILABLE') return '尚未接通 WorkBuddy 桌面账号，本次未收到回复。'
  if (message.errorCode === 'CODEX_MODEL_REQUIRED') return '请先选择本对话使用的模型。'
  if (message.errorCode === 'CODEX_DESKTOP_LOGIN_REQUIRED') return '请先在桌面版 Codex 中登录，再重新发送。'
  if (message.errorCode === 'CODEX_LOGIN_REQUIRED') return '需要登录此角色后才能开始任务。'
  if (message.status === 'running') return '正在生成…'
  if (message.status === 'failed' || message.status === 'cancelled' || message.status === 'interrupted') return '没有收到回复内容。'
  return ''
}

function resolveMessageNote(message: RuntimeMessage): string {
  let note = ''
  if (message.errorCode === 'WORKBUDDY_DESKTOP_AUTH_UNAVAILABLE') {
    note = '桌面版已登录不代表独立子进程能获得加密凭据。当前桌面账号兼容接入仍未完成；不会自动改用 API Key 或另一种计费方式。原提问已保留，无需重复输入。'
  } else if (message.errorCode === 'CODEX_MODEL_REQUIRED') {
    note = '对话模型留空时会跟随角色默认。两处均未设置，请点击“选择本对话模型”；复用登录不会自动采用桌面版的默认模型，原提问已保留。'
  } else if (message.errorCode?.startsWith('CODEX_DESKTOP_LOGIN_')) {
    note = '此角色复用桌面版 Codex 的登录。请在桌面版完成登录后重试；无需在这里重复授权，原提问已保留。'
  } else if (message.errorCode === 'CODEX_LOGIN_REQUIRED') {
    note = '此角色尚未登录 Codex。点击“登录此角色”完成授权后，再发送消息。也可在角色设置中选择复用桌面版登录；原提问已保留在聊天记录中。'
  } else if (message.errorCode === 'CODEX_LOGIN_CHECK_FAILED') {
    note = '无法确认此角色的 Codex 登录状态。请点击“登录此角色”重新授权；原提问已保留在聊天记录中。'
  } else if (message.note) {
    note = localizeNoteText(message.note)
  }

  if (message.warningCode === 'CLAUDE_PERMISSION_DENIED' ||
      message.note === 'Some tools require approval. Use the project terminal or classic interface to approve them.') {
    note = message.permission === 'danger-full-access'
      ? '本次已使用 Claude 完全权限，仍有工具被拒绝。请检查 Claude 管理策略、工具自身限制或 MCP 服务授权；容器和 Linux 用户权限不会自动提升。'
      : '本次有工具需要审批。可在角色 → 连接配置 → Agent 运行权限中选择完全权限，保存后重新发送任务。已结束的请求无法在另一个终端补批；原提问和回复已保留。'
  }
  if (message.errorCode === 'REMOTE_CHANNEL_CLOSED') {
    note = message.workflowRunId && message.status === 'failed'
      ? '远程 SSH 通道中断，未收到退出状态。已保留收到的回复，工作流会尝试后续候选角色。'
      : '远程 SSH 通道中断，未收到退出状态；这条错误不能用于判断账号被停用。请重新连接后继续，已收到的回复和发送记录保留，任务没有自动重试。'
  }
  if (message.status === 'cancelled' && message.stopConfirmed === false) {
    note = '任务尚未确认停止。请检查任务输出和进程后再继续。'
  }
  if (message.errorCode === 'REMOTE_AGENT_KILLED') {
    note = '远程进程被强制终止，可能涉及资源限制或外部结束操作，需要结合服务器记录判断。已收到的回复保留，任务没有自动重试。' +
      (message.note ? '\n' + localizeNoteText(message.note) : '')
  }
  if (message.errorCode === 'VENDOR_PROTOCOL_TIMEOUT') {
    const phase = message.protocolTimeout?.method === 'initialize'
      ? '协议握手'
      : message.protocolTimeout?.method === 'session/new'
        ? '创建会话／初始化 MCP'
        : '会话配置'
    const seconds = message.protocolTimeout?.timeoutMs
      ? '（' + Math.ceil(message.protocolTimeout.timeoutMs / 1000) + ' 秒）'
      : ''
    note = '原生 CLI 在' + phase + '阶段等待超时' + seconds + '，尚未提交聊天任务。原提问已保留，程序不会自动重试。请检查官方 CLI 登录、角色代理和 MCP 启动情况后再试。'
  }
  if (message.contextTransfer?.mode === 'paged') {
    const count = message.contextTransfer.messageCount ?? message.contextTransfer.totalMessages
    const suffix = count ? '（' + count + ' 条消息）' : ''
    note = [note, '历史较长：本次提问完整传入，完整历史通过只读工具按需分段读取' + suffix + '。'].filter(Boolean).join('\n')
  } else if (message.contextTransfer?.mode === 'moderated') {
    note = [note, '早期历史使用主持人摘要；最新提问和近期消息保持完整，原文可通过只读历史工具查看。'].filter(Boolean).join('\n')
  } else if (message.contextTransfer?.summary) {
    note = [note, '已附带上下文摘要。'].filter(Boolean).join('\n')
  }
  if (message.nativeSession?.reason === 'session_missing') {
    note = [note, '原生会话已不存在；本次在提交任务前从应用保存的历史重新衔接，没有重跑上一轮任务。'].filter(Boolean).join('\n')
  }
  if (message.errorCode === 'NATIVE_SESSION_MISSING' || message.errorCode === 'NATIVE_SESSION_MISMATCH') {
    note = '原生会话已失效或 ID 不匹配。可重建原生会话后手动发送，聊天记录会保留。'
  }
  if (message.errorCode === 'CODEX_BAD_REQUEST') {
    note = 'Codex 模型请求返回 Bad Request，不能仅凭这条信息确定根因。已成功执行的命令和部分回复仍然保留；模型列表刷新超时不等于这些命令执行失败。' +
      (message.recovery ? '已达到自动续接上限或无法继续恢复，请核对当前进度后再决定是否继续。' : '本次不满足安全续接条件，请先核对当前进度再继续。')
  }
  if (message.errorCode === 'CODEX_CAPACITY') {
    note = 'Codex 明确报告模型容量或路由暂不可用。可稍后重试，或手动选择其他模型；已有结果保留，程序不会自动换模型。'
  }
  if (message.warningCode === 'CODEX_SHUTDOWN_WARNING') {
    const shutdown = message.cliShutdown
    if (shutdown?.reason === 'cleanup_timeout' && shutdown.graceMs) {
      note = '回复已完成。CLI 在 ' + Math.ceil(shutdown.graceMs / 1000) + ' 秒收尾等待内未退出，已回收该进程；这不表示回答失败，任务没有重新执行。'
    } else if (shutdown?.reason === 'nonzero_exit') {
      note = '回复已完成；随后 CLI 以非零退出码 ' + shutdown.exitCode + ' 结束。回答已保留，任务没有重新执行。'
    } else if (shutdown?.reason === 'signal_exit') {
      note = '回复已完成；随后 CLI 收到 ' + shutdown.exitSignal + ' 信号而结束。回答已保留，任务没有重新执行。'
    } else if (shutdown) {
      note = '回复已完成；CLI 已结束，但退出状态不足以判断原因。回答已保留，任务没有重新执行。'
    } else {
      note = '回复已完成，CLI 已回收，任务没有重新执行。旧记录未区分超时回收与异常退出，不能仅凭此提示判断 CLI 崩溃。'
    }
  }
  if (message.errorCode === 'CLI_SHUTDOWN_STALLED') {
    note = '模型已发出结束事件，但 CLI 进程未能正常关闭。已有回复保留，程序没有自动重跑任务，请检查本次进程状态。'
  }
  if (message.timedOut) {
    note = '本次步骤已超时停止。' + (message.stopConfirmed === false ? ' 尚未确认相关进程已停止。' : '')
  }
  return note
}

function formatCopyText(message: Message): string {
  const files = Array.isArray(message.attachments) ? (message.attachments as RuntimeAttachment[]) : []
  if (!files.length) return message.text || ''
  const references = files.map((file) => ({
    name: file.name,
    path: file.path,
    ...(file.kind ? { kind: file.kind } : {}),
    ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes } : {}),
    ...(file.width ? { width: file.width, height: file.height } : {}),
  }))
  return [
    message.text || '',
    'Local file references (paths only; not uploaded). Use available filesystem or location tools to read these files:',
    JSON.stringify(references),
  ].filter(Boolean).join('\n\n')
}

function isSafeLink(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed) return false
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return false
  if (/^https?:\/\//i.test(trimmed)) return true
  if (/^file:/i.test(trimmed)) return true
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true
  return !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)
}

function isWebLink(href: string): boolean {
  return /^https?:\/\//i.test(href.trim())
}

function safeUrlTransform(url: string): string {
  return isSafeLink(url) ? url : ''
}

function stripWorkflowDirective(message: RuntimeMessage): string {
  const text = message.text || ''
  if (!text) return ''
  if (message.kind === 'assistant' && !message.truncated && message.status === 'complete' &&
      (message.workflowRunId || message.workflowAttemptId || message.workflowTitle)) {
    const cleaned = text.replace(/\r?\n[ \t]*WORKFLOW: (?:EXIT \d+|BLOCKED|NEEDS_USER)\s*$/, '').trimEnd()
    return cleaned || text
  }
  return text
}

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
function previewToolTitle(raw: string) {
  const match = /^(?:\/bin\/(?:z|ba)?sh|zsh|bash)\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/.exec(raw.trim())
  return match ? { shell: true, text: match[2] } : { shell: false, text: raw }
}

function useActivities(chatId: string, message: Message, open: boolean, revision?: string) {
  const [items, setItems] = useState<ToolActivity[]>([])
  const [error, setError] = useState('')
  const running = message.status === 'running'
  const latest = useRef(revision)
  useLayoutEffect(() => { latest.current = revision }, [revision])
  useEffect(() => {
    if (!open || !desk) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    let loaded: string | undefined
    const refresh = async () => {
      const version = latest.current
      if (version === undefined || loaded !== version) {
        try {
          const result = await desk!['message-details'](chatId, message.id, 'activities')
          if (!active) return
          loaded = version
          setItems(result)
          setError('')
        } catch {
          if (!active) return
          setError('无法读取工具输出，请重新展开。')
        }
      }
      if (running) timer = setTimeout(refresh, 200)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [open, chatId, message.id, running])
  return { items, error }
}

function ToolOutput({ text, truncated, running, onLog }: {
  text: string; truncated?: boolean; running: boolean; onLog?: () => void
}) {
  const [wrap, setWrap] = useState(true)
  const [feedback, setFeedback] = useState('')
  const body = useRef<HTMLPreElement>(null)
  const follow = useRef(running)
  useLayoutEffect(() => {
    const el = body.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [text, wrap])
  return <div className="tool-call-output">
    <div className="tool-output-bar">
      <strong>输出</strong>
      <Button size="xs" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>自动换行</Button>
      <Button size="xs" variant="ghost" onClick={async () => {
        try { await desk!.copy(text); setFeedback('已复制') }
        catch { setFeedback('复制失败') }
      }}>{feedback || '复制输出'}</Button>
      {onLog && <Button size="xs" variant="ghost" onClick={onLog}>任务输出</Button>}
    </div>
    <pre ref={body} data-wrap={wrap} onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
    }}>{text}</pre>
    {truncated && <small>仅显示末尾内容，可在「任务输出」查看整轮日志。</small>}
  </div>
}

function ToolCall({ title, status, output, outputLines, outputTruncated, exitCode, onLog, onExpand }: ToolActivity & {
  onLog?: () => void; onExpand?: (open: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const text = expanded && output ? stripAnsi(output) : ''
  const lines = outputLines ?? (output ? output.split('\n').length - Number(output.endsWith('\n')) : 0)
  const hint = exitCode ? `退出码 ${exitCode}` : status === 'failed' ? '失败' : lines ? `${lines} 行` : ''
  const [feedback, setFeedback] = useState('')
  const statusLabel = ({ running: '运行中', complete: '已完成', failed: '失败', interrupted: '已中断' })[status] || '工具活动'
  const preview = previewToolTitle(title)
  return <div className="tool-call" data-status={status} data-expanded={expanded}>
    <button type="button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); onExpand?.(!expanded) }}>
      <span className="tool-status-icon" data-status={status} aria-label={statusLabel} title={statusLabel}>
        {status === 'running'
          ? <LoaderCircle size={12} className="working" aria-hidden="true" />
          : status === 'failed'
            ? <CircleAlert size={12} aria-hidden="true" />
            : status === 'complete'
              ? <Check size={12} aria-hidden="true" />
              : <Terminal size={12} aria-hidden="true" />}
      </span>
      <code className={preview.shell && !expanded ? 'tool-shell-preview' : undefined}>{expanded ? title : preview.text}</code>
      <span className="tool-output-hint">{hint}</span>
      <ChevronDown size={13} className="tool-chevron" aria-hidden="true" />
    </button>
    {expanded && <div className="tool-call-actions">
      <Button size="xs" variant="ghost" onClick={async () => {
        try { await desk!.copy(title); setFeedback('已复制') }
        catch { setFeedback('复制失败') }
      }}><Copy aria-hidden="true" />{feedback || '复制命令'}</Button>
    </div>}
    {text && <ToolOutput text={text} truncated={outputTruncated} running={status === 'running'} onLog={onLog} />}
  </div>
}

function MessageDetails({ message, chatId, onLog }: { message: Message; chatId: string; onLog?: () => void }) {
  const [open, setOpen] = useState(false)
  const { items: activity, error: loadError } = useActivities(chatId, message, open)
  const [terminal, setTerminal] = useState<string>()
  const [error, setError] = useState('')
  const count = message.activityCount || 0
  const running = message.status === 'running'
  const failed = message.status === 'failed' || message.status === 'interrupted'
  return <details className="activity" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{running ? <LoaderCircle className="working" /> : failed ? <CircleAlert /> : <Check />}
      {running ? '执行中' : failed ? '已结束' : '已完成'} · {count} 项工具调用</summary>
    {open && <div className="activity-content">
      {(loadError || error) && <p role="alert">{loadError || error}</p>}
      <div className="activity-heading">
      <Button variant="ghost" size="sm" onClick={async () => {
        if (terminal !== undefined) { setTerminal(undefined); return }
        try {
          const raw = await desk?.['message-details'](chatId, message.id, 'terminal') || ''
          setTerminal(stripAnsi(raw) || '暂无输出')
        }
        catch { setError('无法读取任务输出。') }
      }}>{terminal === undefined ? '查看任务输出' : '收起任务输出'}</Button></div>
      {terminal !== undefined && <pre>{terminal}</pre>}
      {activity?.map((item, index) => <ToolCall key={item.id ?? index} {...item} onLog={onLog} />)}
    </div>}
  </details>
}

function Thinking({ text, running }: { text: string; running: boolean }) {
  const parts = text.trim().split(/\r?\n[ \t]*\r?\n+/).filter(Boolean)
  const body = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (running && follow.current && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [running, text])
  return <details className="activity message-reasoning" data-running={running} open={running}>
    <summary>
      {running ? <LoaderCircle size={13} className="working" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
      <span>思考摘要</span>
      <span className="step-meta">{parts.length} 段</span>
      <ChevronRight size={13} className="step-chevron" aria-hidden="true" />
    </summary>
    <div className="thinking-body" ref={body} onScroll={({ currentTarget: node }) => {
      follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 24
    }}>
      {parts.map((part, index) => {
        const title = /^\*\*([^\n]+?)\*\*/.exec(part)
        return <p key={index}>{title ? <><strong>{title[1]}</strong>{part.slice(title[0].length).trimStart()}</> : part}</p>
      })}
    </div>
  </details>
}

function normalizeImageRef(raw: string): string {
  const trimmed = raw.trim().replace(/^<|>$/g, '').replace(/^file:\/\//i, '')
  try { return decodeURIComponent(trimmed).replace(/\\/g, '/').toLowerCase() }
  catch { return trimmed.replace(/\\/g, '/').toLowerCase() }
}

function imageRefBase(raw: string): string {
  const normalized = normalizeImageRef(raw)
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function extractMarkdownImageCaptions(text?: string): Map<string, string> {
  const captions = new Map<string, string>()
  if (!text) return captions
  const pattern = /!\[([^\]\r\n]+)\]\(([^)\r\n]+)\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    const alt = match[1].trim()
    const rawTarget = match[2].trim().replace(/\s+["'][^"']*["']\s*$/, '')
    if (!alt || !rawTarget) continue
    const full = normalizeImageRef(rawTarget)
    const base = imageRefBase(rawTarget)
    if (full && !captions.has(full)) captions.set(full, alt)
    if (base && !captions.has(base)) captions.set(base, alt)
  }
  return captions
}

function matchImageCaption(file: { path: string; name: string; sourcePath?: string }, captions?: Map<string, string>): string | undefined {
  if (!captions?.size) return undefined
  return captions.get(normalizeImageRef(file.sourcePath || ''))
    || captions.get(normalizeImageRef(file.path))
    || captions.get(imageRefBase(file.sourcePath || file.path))
    || captions.get(imageRefBase(file.name))
}

function isOpaqueImageFilename(name: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i.test(name.trim())
}

function MessageImages({ chatId, messageId, projectId, status, kind, captions, openRequest, onQuotePath }: {
  chatId: string; messageId: string; projectId: string; status?: string; kind?: Message['kind']
  captions?: Map<string, string>
  openRequest?: { src: string; alt: string; seq: number }
  onQuotePath?: (path: string, messageId?: string) => void
}) {
  type ReplyImage = { path: string; name: string; thumbnail?: string; sourcePath?: string }
  const hostRef = useRef<HTMLDivElement>(null)
  const [images, setImages] = useState<ReplyImage[]>()
  const [loading, setLoading] = useState(false)
  const [preview, setPreview] = useState<ReplyImage>()
  const [original, setOriginal] = useState<string>()
  const [feedback, setFeedback] = useState('')
  const [imageBusy, setImageBusy] = useState(false)
  const [error, setError] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const handledRequest = useRef(0)

  useEffect(() => {
    if (!openRequest || openRequest.seq === handledRequest.current || !images?.length) return
    const targetFull = normalizeImageRef(openRequest.src)
    const targetBase = imageRefBase(openRequest.src)
    const hit = images.find(file => {
      const candidates = [file.sourcePath, file.path, file.name].filter(Boolean) as string[]
      return candidates.some(item => normalizeImageRef(item) === targetFull || imageRefBase(item) === targetBase)
    })
    handledRequest.current = openRequest.seq
    if (hit) {
      setOriginal(undefined)
      setFeedback('')
      setPreview(hit)
    }
  }, [openRequest, images])

  useEffect(() => {
    if (!desk || status === 'running') return
    let active = true
    let requested = false
    const load = () => {
      if (requested || !active) return
      requested = true
      setLoading(true)
      setError(false)
      void desk!['message-images'](chatId, messageId).then((list) => {
        if (active) { setImages(list ?? []); setError(false) }
      }).catch(() => {
        if (active) setError(true)
      }).finally(() => {
        if (active) setLoading(false)
      })
    }
    const node = hostRef.current
    if (typeof IntersectionObserver === 'function' && node) {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect()
          load()
        }
      }, { rootMargin: '400px' })
      observer.observe(node)
      return () => { active = false; observer.disconnect() }
    }
    load()
    return () => { active = false }
  }, [chatId, messageId, status, reloadTick])

  useEffect(() => {
    if (!preview || !desk) return
    let active = true
    setOriginal(undefined)
    setImageBusy(true)
    setFeedback('正在加载原图…')
    void desk['message-image-original'](chatId, messageId, preview.sourcePath || preview.path).then((result) => {
      if (!active) return
      if (result.dataUrl) {
        setOriginal(result.dataUrl)
        setFeedback('')
      } else {
        const reasons: Record<string, string> = {
          path: '原图路径已不可用。',
          size: '原图超过应用内预览限制。',
          format: '应用无法解码原图。',
        }
        setFeedback((reasons[result.unavailable || ''] || '无法读取原图。') + (preview.thumbnail ? '当前显示缩略图。' : ''))
      }
    }).catch(() => {
      if (active) setFeedback('无法读取原图，请检查文件是否仍可访问。')
    }).finally(() => {
      if (active) setImageBusy(false)
    })
    return () => { active = false }
  }, [chatId, messageId, preview])

  if (status === 'running') return null
  if (images && images.length === 0 && !error) return null

  return <div ref={hostRef} className="message-images">
    {error && <div className="tool-controls">
      <p role="alert">无法加载图片。</p>
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => setReloadTick((value) => value + 1)}>
        <Image aria-hidden="true" />重试加载图片
      </Button>
    </div>}
    {images?.map(file => {
      const caption = matchImageCaption(file, captions)
      const label = caption || (kind === 'user' && isOpaqueImageFilename(file.name) ? '' : file.name)
      const accessibleName = caption || file.name || file.path
      return <button key={file.path} type="button" className={'image-thumb' + (label ? ' has-caption' : '')} title={accessibleName}
        onClick={() => { setOriginal(undefined); setFeedback(''); setPreview(file) }}>
        {file.thumbnail
          ? <span className="image-thumb-media"><img src={file.thumbnail} alt={accessibleName} loading="lazy" /></span>
          : <span className="image-thumb-fallback"><Image size={16} aria-hidden="true" /><span>{accessibleName}</span></span>}
        {file.thumbnail && label && <span className="image-thumb-caption">{label}</span>}
      </button>
    })}
    {preview && <ImageViewer name={matchImageCaption(preview, captions) || preview.name} src={original || preview.thumbnail} close={() => setPreview(undefined)}
      step={images && images.length > 1 ? delta => {
        setOriginal(undefined)
        setPreview(images[(images.indexOf(preview) + delta + images.length) % images.length])
      } : undefined}>
      <div className="tool-controls">
        <Button size="sm" variant="secondary" onClick={async () => {
          try { await desk?.open(preview.sourcePath || preview.path, projectId, { chatId, messageId }) }
          catch { setFeedback('系统无法打开原图，请检查路径和文件关联。') }
        }}>系统打开</Button>
        {!desk?.isMobileWeb && <Button size="sm" variant="secondary" disabled={imageBusy} onClick={async () => {
          setImageBusy(true); setFeedback('')
          try { await desk!['message-image-copy'](chatId, messageId, preview.sourcePath || preview.path); setFeedback('已复制图片') }
          catch { setFeedback('无法复制原图。') }
          finally { setImageBusy(false) }
        }}>复制图片</Button>}
        <Button size="sm" variant="secondary" onClick={async () => {
          try { await desk?.copy(preview.path); setFeedback('已复制路径') }
          catch { setFeedback('无法复制路径。') }
        }}>复制路径</Button>
        {onQuotePath && <Button size="sm" variant="secondary" onClick={() => {
          onQuotePath(preview.sourcePath || preview.path, messageId)
          setPreview(undefined)
        }}>引用图片</Button>}
      </div>
      {feedback && <p role="status">{feedback}</p>}
    </ImageViewer>}
  </div>
}

function GeminiTurn({ chatId, messageId, onBindChat }: { chatId: string; messageId: string; onBindChat?: () => void }) {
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
      {onBindChat && <Button variant="ghost" size="sm" disabled={busy} onClick={onBindChat}>绑定对话</Button>}
    </div>
    {!open && error && <p role="alert">{error}</p>}
    {open && <dialog ref={dialog} className="workspace-dialog" aria-label="录入 Gemini 回复" onClose={() => setOpen(false)}>
      <div className="workspace-dialog-controls">
        <Button type="button" size="icon-sm" variant="ghost" className="workspace-dialog-close"
          aria-label="关闭弹窗" title="关闭" onClick={() => setOpen(false)}><X aria-hidden="true" /></Button>
      </div>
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
  onQuotePath?: (path: string, messageId?: string) => void
  onOpenRoleSettings?: (roleId: string) => void
  onLoginRole?: (roleId: string) => void
}

const moderatorDecisions: Record<string, string> = { complete: '讨论已完成', continue: '继续讨论', needs_user: '需要你的信息或决定' }
const messageStates: Record<string, string> = { running: '执行中', complete: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' }
const recoveryLabels: Record<string, string> = {
  waiting: '等待自动续接',
  resuming: '正在恢复同一个会话',
  recovered: '自动续接成功',
  stopped: '自动续接已停止',
  cancelled: '自动续接已取消',
}
const loginErrorCodes = new Set([
  'CODEX_LOGIN_REQUIRED',
  'CODEX_LOGIN_CHECK_FAILED',
  'CODEX_DESKTOP_LOGIN_REQUIRED',
  'CODEX_DESKTOP_LOGIN_CHECK_FAILED',
  'VENDOR_LOGIN_REQUIRED',
])

function SpecialMessage({ chatId, projectId, message, role, highlight, onTaskOutput, onHandoff, onQuotePath }: MessageActions &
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
      <p>{message.note ? localizeNoteText(message.note) : (result?.kind === 'compact' ? '原始记录保留，最新提问和近期消息未压缩。' : result?.reason)}</p>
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
      {message.note && <p>{localizeNoteText(message.note)}</p>}
      {!!message.files?.length && <><MessageImages chatId={chatId} messageId={message.id} projectId={projectId} status={message.status} onQuotePath={onQuotePath} /><ul>
        {message.files.map(file => <li key={file.id || file.path}>{file.name || file.path}
          {onQuotePath && <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => onQuotePath(file.path, message.id)}>引用</Button>}
          <Button size="sm" variant="ghost" disabled={busy}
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

export function MessageRow({
  chatId, projectId, message: rawMessage, role, onWorkflowProposal, onWorkflowRun,
  onTaskOutput, onRestore, onHandoff, onQuotePath, onOpenRoleSettings, onLoginRole, highlight, disbanded,
}: MessageActions & {
  chatId: string; projectId: string; message: Message; role?: Role; highlight?: boolean; disbanded?: boolean
}) {
  const message = rawMessage as RuntimeMessage
  const [copyStatus, setCopyStatus] = useState('')
  const [linkError, setLinkError] = useState('')
  const [actionStatus, setActionStatus] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [imageOpenRequest, setImageOpenRequest] = useState<{ src: string; alt: string; seq: number }>()
  const assistant = message.kind === 'assistant'
  if (message.kind === 'skill' || message.moderatorTask) {
    return <SpecialMessage chatId={chatId} projectId={projectId}
      message={message} role={role} highlight={highlight} onTaskOutput={onTaskOutput} onHandoff={onHandoff} onQuotePath={onQuotePath} />
  }
  const workflowPathLabel = (message.workflowPath || []).map(step => step.title + (step.round ? ' · 第 ' + step.round + ' 轮' : '')).join(' / ')
  if (message.workflowInstruction) {
    return <article className={`message message-workflow-instruction${highlight ? ' message-search-match' : ''}`} data-message-id={message.id}>
      <details className="activity">
        <summary>节点指令{workflowPathLabel ? ' · ' + workflowPathLabel : ''}</summary>
        <div className="markdown">
          <Markdown skipHtml urlTransform={safeUrlTransform} remarkPlugins={markdownPlugins} components={{
            pre: CodeBlock,
            img: ({ alt }) => alt ? <span>{alt}</span> : null,
          }}>{message.text || ''}</Markdown>
        </div>
      </details>
    </article>
  }

  const isImage = (file: Attachment) => message.kind === 'user' && /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.path)
  const otherFiles = message.attachments?.filter(file => !isImage(file))
  const branchContext = message.branchContext
  const roleName = message.roleName || role?.name || 'AI 小队'
  const canOpenRole = Boolean(assistant && !branchContext && message.roleId && !disbanded && onOpenRoleSettings)
  const resolvedNote = resolveMessageNote(message)
  const displayText = stripWorkflowDirective(message) || (branchContext?.summary && !message.text ? branchContext.summary : '')
  const fallbackText = assistant ? emptyAssistantFallback(message) : ''
  const canCopyFull = Boolean(message.text || message.attachments?.length)
  const showLoginAction = Boolean(assistant && !disbanded && message.roleId && loginErrorCodes.has(message.errorCode || ''))
  const showModelAction = Boolean(assistant && !disbanded && message.roleId && message.errorCode === 'CODEX_MODEL_REQUIRED' && onOpenRoleSettings)
  const showSessionResetAction = Boolean(assistant && !disbanded && message.roleId &&
    (message.errorCode === 'NATIVE_SESSION_MISSING' || message.errorCode === 'NATIVE_SESSION_MISMATCH'))
  const hasRecoveryActions = showLoginAction || showModelAction || showSessionResetAction
  const recovery = message.recovery
  const recoveryState = recovery?.state || recovery?.status || ''

  async function handleLogin() {
    if (!message.roleId || actionBusy) return
    if (onLoginRole) { onLoginRole(message.roleId); return }
    if (!desk) return
    setActionBusy(true); setActionStatus('')
    try {
      const result = await desk['role-login'](message.roleId)
      if (result?.slackConnected) setActionStatus('Slack 私信授权已通过，可以重新发送消息。')
      else if (result?.loginSource === 'desktop') setActionStatus('已确认桌面版 Codex 登录，可直接发送消息。')
      else if (result?.desktopOpened) setActionStatus('请在官方桌面版完成账号登录，再回到这里发送消息。')
      else if (result?.vpsConfigured) setActionStatus('远端角色已通过登录验证，可以重新发送消息。')
      else setActionStatus('已打开登录流程，请完成后重试。')
    } catch (reason) {
      setActionStatus(actionError(reason, '无法启动角色登录。'))
    } finally {
      setActionBusy(false)
    }
  }

  async function handleSessionReset() {
    if (!message.roleId || actionBusy) return
    if (onOpenRoleSettings) { onOpenRoleSettings(message.roleId); return }
    if (!desk) return
    if (!confirm(`为「${roleName}」重新建立本对话的原生会话？聊天记录会保留，下次手动发送时使用新会话。`)) return
    setActionBusy(true); setActionStatus('')
    try {
      await desk['chat-session-reset'](chatId, message.roleId, message.nativeSession?.id)
      setActionStatus('下次发送将建立新的原生会话，聊天记录已保留。')
    } catch (reason) {
      setActionStatus(actionError(reason, '无法重建原生会话，请先暂停讨论并结束交互终端。'))
    } finally {
      setActionBusy(false)
    }
  }

  const imageCaptions = assistant ? extractMarkdownImageCaptions(message.text) : undefined
  const hasMessageImages = Boolean(message.attachments?.some(isImage) || assistant && (!!message.imagePaths?.length || /!\[|\.(?:png|jpe?g|gif|webp)\b/i.test(message.text || '')))
  const timeline = assistant && !message.truncated && !!message.blocks?.length && displayText === (message.text || '')
  const markdown = (text: string) => <div className="markdown">
        <Markdown skipHtml urlTransform={safeUrlTransform} remarkPlugins={markdownPlugins} components={{
          pre: CodeBlock,
          img: ({ alt, src }) => {
            const label = (alt || '').trim()
            if (!label) return null
            if (hasMessageImages && src) {
              return <button type="button" className="markdown-image-ref" title={'点击预览图片：' + label}
                onClick={() => setImageOpenRequest(prev => ({ src, alt: label, seq: (prev?.seq || 0) + 1 }))}>
                <Image size={13} aria-hidden="true" />
                <span>{label}</span>
              </button>
            }
            return <span className="markdown-image-ref"><Image size={13} aria-hidden="true" /><span>{label}</span></span>
          },
          a: ({ href, children }) => href && isSafeLink(href)
            ? <span className="markdown-link-group">
                <button className="markdown-link" type="button" title={href} onClick={async () => {
                  if (!isWebLink(href) && previewLink(projectId,href,message.locationId)) { setLinkError(''); return }
                  try { await desk?.open(href, projectId, { chatId, messageId: message.id }); setLinkError('') }
                  catch { setLinkError('无法打开链接。') }
                }}>{children}</button>
                {!isWebLink(href) && onQuotePath && <button type="button" className="path-quote-btn"
                  title={'引用此文件：' + href} aria-label={'引用此文件：' + href}
                  onClick={() => onQuotePath(href, message.id)}>引用</button>}
              </span>
            : <span>{children}</span>,
        }}>{text}</Markdown>
      </div>
  return <article className={`message message-${message.kind}${highlight ? ' message-search-match' : ''}`} data-message-id={message.id}>
    {assistant && !branchContext && (canOpenRole ? (
      <button type="button" className="message-avatar-btn" aria-label={roleName + ' · 本对话设置'}
        title={roleName + ' · 本对话设置'} onClick={() => onOpenRoleSettings!(message.roleId!)}>
        <Avatar role={role} fallback={message.roleName} />
      </button>
    ) : <Avatar role={role} fallback={message.roleName} />)}
    <div className="message-body">
      {branchContext ? <header>
        <strong>分支上下文</strong>
        {branchContext.sourceChatName && <small>来自 {branchContext.sourceChatName}</small>}
      </header> : assistant && <header>
        <strong>{roleName}</strong>
        {message.model && <small>{message.model}</small>}
      </header>}
      {message.workflowTitle && !message.workflowResult && <small>{[message.workflowTitle,
        ...(message.workflowPath || []).map(step => step.title + (step.round ? ' · 第 ' + step.round + ' 轮' : ''))].join(' / ')}</small>}
      {assistant && message.geminiWeb && message.status === 'running' && <GeminiTurn chatId={chatId} messageId={message.id}
        onBindChat={canOpenRole && role?.engine === 'gemini-web' ? () => onOpenRoleSettings!(message.roleId!) : undefined} />}
      {assistant ? (timeline ? <Timeline chatId={chatId} onLog={onTaskOutput && (() => onTaskOutput(message))} message={message} markdown={markdown} /> : <>
        {!!message.interactions?.length && <MessageInteractions interactions={message.interactions} />}
        {markdown(displayText || fallbackText)}
      </>) : (message.text ? <p className="plain-message">{message.text}</p> : null)}
      {!!otherFiles?.length && <ul className="message-attachments">{otherFiles.map((file) => {
        const label = file.name || file.path
        return <li key={file.id || file.path} title={file.path}>
          <button type="button" className="attachment-open" title={'打开 ' + label} onClick={async () => {
            if (previewLink(projectId,file.path,message.locationId)) { setLinkError(''); return }
            try { await desk?.open(file.path, projectId, { chatId, messageId: message.id }); setLinkError('') }
            catch { setLinkError('无法打开附件：' + label) }
          }}>{label}</button>
          <Button type="button" size="icon-sm" variant="ghost" title="复制路径" aria-label={'复制 ' + label + ' 的路径'} onClick={async () => {
            try { await desk?.copy(file.path); setActionStatus('已复制路径') }
            catch { setLinkError('无法复制路径。') }
          }}><Copy aria-hidden="true" /></Button>
        </li>
      })}</ul>}
      {message.gitChanges?.map((group,i)=><TaskReview key={i} group={group} projectId={projectId} locationId={message.locationId}/>)}
      {hasMessageImages && <MessageImages
        chatId={chatId} messageId={message.id} projectId={projectId} status={message.status} kind={message.kind}
        captions={imageCaptions} openRequest={imageOpenRequest} onQuotePath={onQuotePath} />}
      {!timeline && message.thinking && <Thinking text={message.thinking} running={message.status === 'running'} />}
      {!timeline && !!message.activityCount && <MessageDetails onLog={onTaskOutput && (() => onTaskOutput(message))} chatId={chatId} message={message} />}
      {message.workflowProposal && onWorkflowProposal && <Button size="sm" variant="secondary" onClick={() => onWorkflowProposal(message)}>
        {message.workflowProposal.operation === 'create' ? '查看工作流创建稿' : '查看工作流修改稿'}
      </Button>}
      {linkError && <p role="alert">{linkError}</p>}
      {resolvedNote && <p className="message-note">{resolvedNote}</p>}
      {recovery && <p className="message-recovery">
        {(recoveryLabels[recoveryState] || '自动续接') +
          (recovery.attempt !== undefined ? ' · ' + recovery.attempt + '/' + (recovery.maxRetries ?? recovery.maxAttempts ?? '?') + ' 次' : '') +
          (recovery.transport === 'uncompressed' ? ' · 已关闭本次请求压缩' : '') +
          '；保留已有操作记录，不重新提交原始任务。'}
      </p>}
      {hasRecoveryActions && <div className="message-recovery-actions">
        {showLoginAction && <Button type="button" size="sm" variant="outline" disabled={actionBusy} onClick={() => void handleLogin()}>
          {message.errorCode?.startsWith('CODEX_DESKTOP_') ? '检查桌面版登录' : '登录此角色'}
        </Button>}
        {showModelAction && <Button type="button" size="sm" variant="outline" disabled={actionBusy}
          onClick={() => onOpenRoleSettings!(message.roleId!)}>选择本对话模型</Button>}
        {showSessionResetAction && <Button type="button" size="sm" variant="outline" disabled={actionBusy}
          onClick={() => void handleSessionReset()}>重新建立原生会话</Button>}
      </div>}
      {actionStatus && <p role="status">{actionStatus}</p>}
      {assistant && (message.persistent || message.nativeSession || message.cacheUsage || message.cacheRequests?.length) ? <div className="message-diagnostics">
        {message.persistent && <small>∞ 持续模式</small>}
        {message.nativeSession && <small className="native-session-label" title={message.nativeSession.id || '等待 CLI 返回会话 ID'}>
          {({ resumed: '沿用原生会话', compatibility: '历史衔接（CLI 不支持恢复）' } as Record<string, string>)[message.nativeSession.mode || ''] || '新原生会话'}
        </small>}
        <CacheUsageDetails usage={message} />
      </div> : null}
      <footer><time dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
        {assistant && message.contextCompacted && <small title="本轮对话中，模型已将较早的上下文整理为摘要。">上下文已压缩</small>}
        {assistant && !branchContext && !message.workflowResult && onTaskOutput && <Button variant="ghost" size="sm" onClick={() => onTaskOutput(message)}><Terminal />任务输出</Button>}
        {message.kind === 'user' && onRestore && <Button variant="ghost" size="sm" onClick={() => onRestore(message)}><Undo2 />恢复输入</Button>}
        {message.workflowResult && message.workflowRunId && onWorkflowRun && <Button variant="ghost" size="sm"
          onClick={() => onWorkflowRun(message.workflowRunId!)}>查看运行记录</Button>}
        {canCopyFull && <Button variant="ghost" size="sm" onClick={async () => {
          try { await desk?.copy(formatCopyText(message)); setCopyStatus('已复制') }
          catch { setCopyStatus('复制失败') }
        }}><Copy aria-hidden="true" />{copyStatus || '复制全文'}</Button>}
      </footer>
    </div>
  </article>
}

const historyApi = desk as (typeof desk & {
  'chat-messages'(id: string, cursor?: { before?: string; after?: string; around?: string }): Promise<{ messages: Message[]; older: boolean; newer?: boolean }>
})

export function History({ chat, roles, jump, showWorkflowInstructions, ...actions }: MessageActions & {
  chat: Chat; roles: Role[]; jump?: MessageJump; showWorkflowInstructions?: boolean
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [older, setOlder] = useState(false)
  const [newer, setNewer] = useState(false)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const touchStartY = useRef<number | null>(null)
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
        setError('找不到这条消息，可能已被删除。')
      }
      setMessages((current) => {
        const head = page.messages[0]
        const prefix = !target && head && page.older ? current.filter((message) => message.at < head.at) : []
        const visibleUpdates = pageHasNewer ? updates.filter(update => page.messages.some(message => message.id === update.id)) : updates
        return mergeMessages([...prefix, ...page.messages], visibleUpdates)
      })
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

  useLayoutEffect(() => {
    const node = scroller.current
    if (!node) return
    const observer = new ResizeObserver(() => {
      if (follow.current && !hasNewer.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const markRead = () => {
      if (!loading && !error && !newer && chat.unread && follow.current && document.visibilityState !== 'hidden') {
        void desk?.read(chat.id).catch(() => {})
      }
    }
    markRead()
    window.addEventListener('focus', markRead)
    document.addEventListener('visibilitychange', markRead)
    return () => {
      window.removeEventListener('focus', markRead)
      document.removeEventListener('visibilitychange', markRead)
    }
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
      setMessages((current) => side === 'before' ? mergeMessages(page.messages, current) : mergeMessages(current, page.messages))
    } catch {
      if (epoch === pageEpoch.current) setError('无法加载更多消息。')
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

  const visibleMessages = showWorkflowInstructions ? messages : messages.filter((message) => !message.workflowInstruction)

  const scrollToLatest = () => {
    if (newer || target) {
      goLatest()
      return
    }
    const node = scroller.current
    if (!node) return
    follow.current = true
    setShowScrollBottom(false)
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }

  return <div className="chat-scroll-wrap"><div ref={scroller} className="chat-scroll"
    onTouchStart={(event) => {
      if (!desk?.isMobileWeb || event.touches.length !== 1) return
      touchStartY.current = event.touches[0].clientY
    }}
    onTouchMove={(event) => {
      if (!desk?.isMobileWeb || touchStartY.current === null || event.touches.length !== 1) return
      if (Math.abs(event.touches[0].clientY - touchStartY.current) > 12) {
        touchStartY.current = null
        const active = document.activeElement
        if (active instanceof HTMLTextAreaElement) active.blur()
      }
    }}
    onTouchEnd={() => { touchStartY.current = null }}
    onScroll={(event) => {
      const node = event.currentTarget
      const gap = node.scrollHeight - node.scrollTop - node.clientHeight
      follow.current = gap < 60
      setShowScrollBottom(gap > 140 || newer)
      if (follow.current && !newer && chat.unread && !loading && !error && document.visibilityState !== 'hidden') {
        void desk?.read(chat.id).catch(() => {})
      }
    }}><div className="reading-column">
    {older && <Button className="history-more" variant="secondary" disabled={loading} onClick={() => void loadMore('before')}>加载更早消息</Button>}
    {error && <p role="alert">{error} <Button size="sm" variant="ghost" onClick={() => { setError(''); setLoading(true); setReload((value) => value + 1) }}>重试</Button></p>}
    {loading && !visibleMessages.length && <p role="status">正在加载消息…</p>}
    {!loading && !error && !visibleMessages.length && <div className="chat-empty"><Activity /><h2>开始对话</h2><p>从下方发出第一条消息。</p></div>}
    {visibleMessages.map((message) => <MessageRow key={message.id} highlight={message.id === highlight} chatId={chat.id} projectId={chat.projectId} message={message}
      disbanded={Boolean(chat.disbandedAt)} {...actions}
      onWorkflowProposal={chat.disbandedAt ? undefined : actions.onWorkflowProposal}
      onRestore={chat.disbandedAt ? undefined : actions.onRestore}
      onHandoff={chat.disbandedAt ? undefined : actions.onHandoff}
      onQuotePath={chat.disbandedAt || chat.workflow ? undefined : actions.onQuotePath}
      onOpenRoleSettings={chat.disbandedAt ? undefined : actions.onOpenRoleSettings}
      onLoginRole={chat.disbandedAt ? undefined : actions.onLoginRole}
      role={roles.find((role) => role.id === (message.callerRoleId || message.roleId))} />)}
    {newer && <Button className="history-more" variant="secondary" disabled={loading} onClick={() => void loadMore('after')}>
      加载更新消息</Button>}
    {target && <Button className="history-more" variant="ghost" disabled={loading} onClick={goLatest}>回到最新</Button>}
  </div></div>
  {(showScrollBottom || newer) && <button type="button" className="scroll-bottom-btn" aria-label="回到底部" title="回到底部" onClick={scrollToLatest}>
    <ArrowDown size={16} />
    {(chat.unread || newer) && <span className="scroll-bottom-dot" aria-hidden="true" />}
  </button>}
  </div>
}

function Timeline({ message, markdown, chatId, onLog }: { chatId: string; onLog?: () => void; message: Message; markdown: (text: string) => ReactNode }) {
  const blocks = message.blocks!
  const running = message.status === 'running'
  const last = blocks.at(-1)
  const final = message.status === 'complete' && last?.kind === 'text' ? last : undefined
  const steps = final ? blocks.slice(0, -1) : blocks
  const thoughts = steps.filter(b => b.kind === 'thinking').length
  const tools = steps.filter(b => b.kind === 'tool').length
  const failures = steps.filter(b => b.kind === 'tool' && b.status === 'failed').length
  const [expanded, setExpanded] = useState(false)
  const [opened, setOpened] = useState<string[]>([])
  const [visible, setVisible] = useState(!final)
  const revision = steps.flatMap(b => b.kind === 'tool' && b.id && opened.includes(b.id)
    ? [b.id, b.outputVersion, b.status] : []).join(':')
  const { items, error } = useActivities(chatId, message, visible && opened.length > 0, revision)
  const summaryParts = [
    thoughts > 0 ? `${thoughts} 段思考` : '',
    tools > 0 ? `${tools} 项工具` : '',
  ].filter(Boolean).join(' · ')

  return <div className="message-timeline">
    {steps.length > 0 && <details className="activity execution-steps" data-running={running} open={!final || expanded}
      onToggle={e => { setVisible(e.currentTarget.open); if (final) setExpanded(e.currentTarget.open) }}>
      <summary>
        <span className="step-lead-icon" data-status={running ? 'running' : failures > 0 ? 'failed' : 'complete'} aria-hidden="true">
          {running
            ? <LoaderCircle size={13} className="working" />
            : failures > 0
              ? <CircleAlert size={13} />
              : <Check size={12} />}
        </span>
        <span className="step-title">{running ? '正在执行' : '执行过程'}</span>
        {summaryParts && <span className="step-meta">{summaryParts}</span>}
        {failures > 0 && <span className="step-fail-badge">{failures} 项失败</span>}
        <ChevronRight size={13} className="step-chevron" aria-hidden="true" />
      </summary>
      <div className="activity-content">
        {error && <p role="alert">{error}</p>}
        {steps.map((block, index) => {
          if (block.kind === 'tool') {
            const id = block.id
            const detail = id && opened.includes(id) ? items.find(item => item.id === id) : undefined
            return <ToolCall key={id ?? index} {...block} output={detail?.output} outputTruncated={detail?.outputTruncated}
              onLog={onLog} onExpand={id ? open => setOpened(ids => open ? [...ids, id] : ids.filter(key => key !== id)) : undefined} />
          }
          const text = message[block.kind]?.slice(block.start, block.end) || ''
          return block.kind === 'thinking'
            ? <div key={index} className="timeline-item timeline-thinking"><Thinking text={text} running={running && block === last} /></div>
            : <div key={index} className="timeline-item step-note">{markdown(text)}</div>
        })}
      </div>
    </details>}
    {!!message.interactions?.length && <MessageInteractions interactions={message.interactions} />}
    {final && <div className="timeline-final">{markdown(message.text!.slice(final.start, final.end))}</div>}
  </div>
}

function MessageInteractions({ interactions }: { interactions: MessageInteraction[] }) {
  return <div className="message-interactions">
    {interactions.map((entry, entryIndex) => {
      const answered = entry.status === 'answered'
      return <section key={entryIndex} className="message-interaction" data-status={entry.status} aria-label={entry.title}>
        <header className="message-interaction-head">
          <span className="message-interaction-icon" data-status={entry.status} aria-hidden="true">
            {answered ? <Check size={11} /> : <X size={11} />}
          </span>
          <strong>{entry.title}</strong>
          <span className="message-interaction-status" data-status={entry.status}>
            {answered ? '已回答' : '已跳过'}
          </span>
        </header>
        <div className="message-interaction-items">
          {entry.items.map((item, itemIndex) => (
            <div key={itemIndex} className="message-interaction-item">
              <div className="message-interaction-q">
                {item.header && <span className="message-interaction-tag">{item.header}</span>}
                <p>{item.question}</p>
              </div>
              <div className="message-interaction-a">
                {item.answers.length > 0 ? (
                  item.secret
                    ? <span className="message-interaction-answer is-secret">••••••（已隐藏）</span>
                    : item.answers.map((answer, answerIndex) => (
                      <span key={answerIndex} className="message-interaction-answer">{answer}</span>
                    ))
                ) : (
                  <span className="message-interaction-empty">{answered ? '未填写' : '未回答'}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    })}
  </div>
}
