import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import stripAnsi from 'strip-ansi'
import { actionError, desk, type Chat, type Message, type Role } from '@/api/desk'
import type { WorkflowRun, WorkflowTimeline } from '@/api/workflow'
import { Button } from '@/components/ui/button'
import { MessageRow } from './history'
import { localizeWorkflowReason } from './workflows'

const waiting = new Set(['paused', 'needs_check', 'unavailable'])
const active = new Set(['queued', 'running'])
const activityStatuses: Record<string, string> = {
  running: '运行中', complete: '完成', failed: '失败', interrupted: '已中断',
}
const sessionResetCodes = new Set(['NATIVE_SESSION_MISSING', 'NATIVE_SESSION_MISMATCH'])

type StepDetail = {
  message: Message
  terminal: string
  activities?: { status: string; title: string }[]
  inputs: Record<string, unknown>[]
}

export function RunConversation({ chat, run, roles, onTaskOutput, close }: {
  chat: Chat; run: WorkflowRun; roles: Role[]; onTaskOutput: (message: Message) => void; close: () => void
}) {
  const [timeline, setTimeline] = useState<WorkflowTimeline>()
  const [olderRows, setOlderRows] = useState<WorkflowTimeline['records']>([])
  const [older, setOlder] = useState<string | null>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [guidance, setGuidance] = useState('')
  const [showBackground, setShowBackground] = useState(false)
  const [detail, setDetail] = useState<StepDetail>()
  const [sessionReset, setSessionReset] = useState(false)
  const [detailNotice, setDetailNotice] = useState('')
  const [detailError, setDetailError] = useState('')
  const view = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const refresh = useRef(0)
  useEffect(() => {
    if (!desk) return
    const api = desk
    let open = true, pending = false
    async function load() {
      if (pending) return
      pending = true
      const request = ++refresh.current
      try {
        const result = await api['workflow-group-records'](chat.id, run.id, { timeline: true })
        if (open && request === refresh.current) { setTimeline(result); setError('') }
      } catch (reason) {
        if (open) setError(actionError(reason, '无法加载运行记录。'))
      } finally { pending = false }
    }
    void load()
    const timer = active.has(run.status) ? setInterval(load, 1500) : undefined
    return () => { open = false; clearInterval(timer) }
  }, [chat.id, run.id, run.status, chat.historyVersion])

  useEffect(() => {
    const node = view.current
    if (node && follow.current) node.scrollTop = node.scrollHeight
  }, [timeline])

  async function perform(operation: () => Promise<unknown>, fallback: string) {
    if (loading) return
    setLoading(true); setError('')
    try { await operation() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { setLoading(false) }
  }

  const records = [...new Map([...olderRows, ...(timeline?.records || [])].map(row => [row.id, row])).values()]
  const before = older === undefined ? timeline?.older : older
  const canResume = waiting.has(run.status) && !run.stopUnconfirmed && !run.supersededAt
  const reasonText = localizeWorkflowReason(timeline?.reason || run.reason)
  const canResetSession = Boolean(
    canResume && detail?.message.nativeSession?.id &&
    sessionResetCodes.has(detail.message.errorCode || '')
  )

  return <section className="run-conversation">
    <header className="run-conversation-header">
      <Button size="sm" variant="ghost" onClick={close}>返回群聊</Button>
      <h2>{run.title || '工作流'} · 运行对话</h2>
      <Button size="sm" variant="outline" aria-expanded={showBackground} onClick={() => setShowBackground(!showBackground)}>任务与上文</Button>
    </header>
    {showBackground && timeline && <section className="run-background">
      {timeline.goal && <p>任务目标：{timeline.goal}</p>}
      {timeline.criteria && <p>验收条件：{timeline.criteria}</p>}
      {timeline.handoffNote && <p>交接说明：{timeline.handoffNote}</p>}
      <BackgroundHistory chatId={chat.id} runId={run.id} timeline={timeline} />
    </section>}
    {detail && <dialog className="workspace-dialog" aria-label="步骤详情"
      ref={node => { if (node && !node.open) node.showModal() }} onClose={() => { setDetail(undefined); setSessionReset(false); setDetailNotice(''); setDetailError('') }}>
      <div className="workspace-dialog-controls">
        <Button type="button" size="icon-sm" variant="ghost" className="workspace-dialog-close"
          aria-label="关闭弹窗" title="关闭" onClick={() => setDetail(undefined)}><X aria-hidden="true" /></Button>
      </div>
      <section className="run-step-detail">
        <h2>步骤详情</h2>
        {detail.message.nativeSession?.id && <p className="tool-empty">原生会话 · {detail.message.nativeSession.id}</p>}
        <pre>{detail.message.text}</pre>
        {detail.message.note && <p role="status">{localizeWorkflowReason(detail.message.note)}</p>}
        {!!detail.inputs.length && <details>
          <summary>查看步骤输入（{detail.inputs.length}）</summary>
          <pre>{JSON.stringify(detail.inputs, null, 2)}</pre>
        </details>}
        {!!detail.activities?.length && <details>
          <summary>工具活动（{detail.activities.length}）</summary>
          <ul>{detail.activities.map((item, index) => <li key={index}>
            <span>{activityStatuses[item.status] || item.status || '工具活动'}</span> · {item.title}
          </li>)}</ul>
        </details>}
        {detail.terminal && <details><summary>查看完整任务输出</summary><pre>{stripAnsi(detail.terminal)}</pre></details>}
        {canResetSession && <div className="workflow-actions">
          <Button type="button" size="sm" variant="outline" disabled={loading || sessionReset} onClick={async () => {
            if (!desk || !detail.message.nativeSession?.id) return
            setDetailError(''); setDetailNotice('')
            try {
              await desk['workflow-group-session-reset'](chat.id, run.id, detail.message.id, detail.message.nativeSession.id)
              setSessionReset(true)
              setDetailNotice('继续运行时会建立新会话。')
            } catch (reason) {
              setDetailError(actionError(reason, '无法重置本次运行的会话。'))
            }
          }}>{sessionReset ? '已重置本次运行会话' : '重新建立本次运行的会话'}</Button>
        </div>}
        {detailNotice && <p role="status">{detailNotice}</p>}
        {detailError && <p role="alert">{detailError}</p>}
      </section>
    </dialog>}
    {error && <p role="alert">{error}</p>}
    <div className="run-timeline" ref={view} role="log" aria-live="off" aria-label="运行记录" onScroll={event => {
      const node = event.currentTarget
      follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 40
    }}>
      {before && <Button size="sm" variant="ghost" disabled={loading} onClick={() => void perform(async () => {
        const node = view.current
        const position = node && { height: node.scrollHeight, top: node.scrollTop }
        follow.current = false
        const page = await desk!['workflow-group-records'](chat.id, run.id, { timeline: true, before })
        setOlderRows(previous => [...page.records, ...previous]); setOlder(page.older)
        requestAnimationFrame(() => { if (node && position) node.scrollTop = position.top + node.scrollHeight - position.height })
      }, '无法加载更早的运行记录。')}>加载更早记录</Button>}
      {!records.length && <p>{timeline ? '暂无运行记录。' : '正在加载运行记录…'}</p>}
      {records.map(message => <div key={message.id} className="run-timeline-item">
        <MessageRow chatId={chat.id} projectId={chat.projectId} message={message}
          role={roles.find(role => role.id === message.roleId)} onTaskOutput={onTaskOutput} />
        {(message.kind === 'assistant' || message.truncated) && <Button size="sm" variant="ghost" disabled={loading}
          onClick={() => void perform(async () => {
            setSessionReset(false); setDetailNotice(''); setDetailError('')
            setDetail(await desk!['workflow-group-records'](chat.id, run.id, { messageId: message.id }))
          }, '无法读取步骤详情。')}>查看步骤详情</Button>}
      </div>)}
    </div>
    {canResume && <form className="run-guidance" onSubmit={event => {
      event.preventDefault()
      void perform(() => desk!['workflow-group-resume'](chat.id, run.id, guidance, 'retry'), '无法继续运行。')
    }}>
      <p>{reasonText || '可以补充说明后继续本次运行。'}</p>
      <textarea aria-label="本次运行的补充说明" placeholder="补充给本次运行（可选）" rows={2} maxLength={16000}
        value={guidance} onChange={event => setGuidance(event.target.value)} />
      <div className="workflow-actions">
        <Button type="submit" disabled={loading}>继续运行</Button>
        {run.type === 'goal' && run.phase === 'inspect' && <Button type="button" variant="outline"
          disabled={loading || !guidance.trim()}
          onClick={() => void perform(() => desk!['workflow-group-resume'](chat.id, run.id, guidance, 'findings'), '无法提交检查结果。')}>
          提交检查结果
        </Button>}
      </div>
    </form>}
    {run.stopUnconfirmed && <p>需在右侧工作流面板确认执行进程已停止，再继续运行。</p>}
  </section>
}

function BackgroundHistory({ chatId, runId, timeline }: { chatId: string; runId: string; timeline: WorkflowTimeline }) {
  const [source, setSource] = useState(timeline.hasStartup ? 'startup' : timeline.sources?.[0]?.id || '')
  const [rows, setRows] = useState<{ id: string; kind: string; roleName?: string; preview: string }[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [expanded, setExpanded] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const current = useRef(source)
  current.current = source
  useEffect(() => {
    if (!source || !desk) return
    let live = true
    setRows([]); setExpanded({}); setNext(null); setBusy(true); setError('')
    void desk['workflow-group-records'](chatId, runId, { backgroundId: source }).then(page => {
      if (!live) return
      setRows(page.records); setNext(page.nextOffset)
    }).catch(reason => { if (live) setError(actionError(reason, '无法读取运行上文。')) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [chatId, runId, source])
  if (!source) return <p>暂无背景记录。</p>
  return <>
    <label>运行背景<select value={source} onChange={event => setSource(event.target.value)}>
      {timeline.hasStartup && <option value="startup">启动时的群聊背景</option>}
      {timeline.sources?.map(row => <option key={row.id} value={row.id}>{row.name || '工作流来源'}</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">正在读取运行上文…</p>}
    <ol>{rows.map(row => <li key={row.id}>{row.roleName && <strong>{row.roleName} · </strong>}
      <span>{expanded[row.id] ?? row.preview}</span>
      {expanded[row.id] === undefined && <Button type="button" size="sm" variant="ghost" onClick={() => {
        void desk!['workflow-group-records'](chatId, runId, { backgroundId: source, messageId: row.id }).then(result => {
          if (current.current === source) setExpanded(previous => ({ ...previous, [row.id]: result.message.text || '' }))
        }).catch(() => { if (current.current === source) setError('无法读取完整背景消息。') })
      }}>展开全文</Button>}
    </li>)}</ol>
    {next !== null && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
      setBusy(true)
      void desk!['workflow-group-records'](chatId, runId, { backgroundId: source, offset: next }).then(page => {
        if (current.current === source) { setRows(previous => [...previous, ...page.records]); setNext(page.nextOffset) }
      }).catch(() => { if (current.current === source) setError('无法加载更多背景。') })
        .finally(() => { if (current.current === source) setBusy(false) })
    }}>加载更多背景</Button>}
  </>
}
