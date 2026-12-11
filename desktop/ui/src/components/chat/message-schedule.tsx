import { useCallback, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export interface ScheduledTask {
  id: string
  kind: 'message' | 'workflow' | 'standalone'
  at: number
  title?: string
  files?: string[]
  error?: string
}
const scheduleFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
})
const pad = (value: number) => String(value).padStart(2, '0')
const localTime = (value: Date) => pad(value.getHours()) + ':' + pad(value.getMinutes())
export const formatSchedule = (at: number) => scheduleFormat.format(at)

export function SchedulePicker({ task, value, busy, error, close, save }: {
  task?: ScheduledTask; value?: number; busy: boolean; error?: string; close: () => void; save: (at: number) => void
}) {
  const [initial] = useState(() => new Date(value && value > Date.now() ? value : Date.now() + 30 * 60000))
  const [day, setDay] = useState(() => initial.getFullYear() + '-' + pad(initial.getMonth() + 1) + '-' + pad(initial.getDate()))
  const [time, setTime] = useState(() => localTime(initial))
  const [invalid, setInvalid] = useState(false)
  const attach = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal()
  }, [])
  const title = task ? '修改定时任务' : '定时发送'
  return <dialog ref={attach} className="workspace-dialog message-schedule-dialog" aria-label={title}
    onClose={close} onCancel={event => { if (busy) event.preventDefault() }}>
    <div className="workspace-dialog-controls"><Button type="button" size="icon-sm" variant="ghost"
      className="workspace-dialog-close" aria-label="关闭弹窗" title="关闭" disabled={busy} onClick={close}><X aria-hidden="true" /></Button></div>
    <form onSubmit={event => {
      event.preventDefault()
      const at = new Date(day + 'T' + time).getTime()
      const invalid = !day || !time || !Number.isFinite(at) || at <= Date.now() || localTime(new Date(at)) !== time
      setInvalid(invalid)
      if (!invalid) save(at)
    }}>
      <h2>{title}</h2>
      <div className="message-schedule-fields">
        <label>日期<input data-schedule-date type="date" required value={day} onChange={event => { setDay(event.target.value); setInvalid(false) }} /></label>
        <label>时间<input data-schedule-time type="time" required value={time} onChange={event => { setTime(event.target.value); setInvalid(false) }} /></label>
      </div>
      <p className="tool-empty">使用本机时间。应用未运行时错过的任务，将在下次打开后执行。</p>
      {invalid && <p role="alert">请选择一个有效的未来日期和时间。</p>}
      {error && <p role="alert">{error}</p>}
      <footer><Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button>
        <Button type="submit" disabled={busy}>确认时间</Button></footer>
    </form>
  </dialog>
}

export function ScheduledMessages({ tasks, disabled, edit, cancel }: {
  tasks: ScheduledTask[]; disabled: boolean; edit: (task: ScheduledTask) => void; cancel: (task: ScheduledTask) => void
}) {
  if (!tasks.length) return null
  return <details className="queue composer-scheduled" open>
    <summary>定时任务（{tasks.length}）</summary>
    <div className="queue-items">
      {[...tasks].sort((a, b) => a.at - b.at).map(task => <article key={task.id} data-schedule-id={task.id} className="queue-row">
        <div className="queue-row-info">
          <small>{task.kind === 'message' ? '定时发送' : '定时启动'} · {formatSchedule(task.at)}{task.error ? ' · 待处理' : ''}</small>
          <p>{task.title || (task.kind === 'message' ? '仅附件消息' : '工作流')}</p>
          {!!task.files?.length && <small>附件 · {task.files.join('、')}</small>}
          {task.error && <p className="message-note">{/[\u3400-\u9fff]/.test(task.error) ? task.error : '定时任务无法启动，请核对附件、角色与项目目录后重试。'}</p>}
        </div>
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => edit(task)}>改时间</Button>
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => cancel(task)}>取消</Button>
      </article>)}
    </div>
  </details>
}
