import { lazy, Suspense, useRef, useState, type FormEvent } from 'react'
import { desk, type Chat, type Message, type Role } from '@/api/desk'
import type { GoalInput, WorkflowDefinition, WorkflowRun } from '@/api/workflow'
import { Button } from '@/components/ui/button'
import { MessageRow } from './history'
import { WorkflowCacheSummary } from './cache-usage'
import { Feedback, useManagementAction } from '@/components/manage/shared'

import type { ReadGraph } from './workflow-graph'
import { roleRules } from '@/components/manage/role-controls'
const WorkflowGraph = lazy(() => import('./workflow-graph'))

const statuses: Record<string, string> = {
  queued: '已排队', running: '运行中', paused: '已暂停', needs_check: '待确认', unavailable: '角色不可用',
  complete: '已完成', unresolved: '待解决', round_limit: '已达轮次上限', scheduled: '已预约',
}
const active = (run: WorkflowRun) => ['queued', 'running'].includes(run.status)
const resumable = (run: WorkflowRun) => ['paused', 'needs_check', 'unavailable'].includes(run.status)
const valueOf = (data: FormData, key: string) => String(data.get(key) || '').trim()

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const id = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-')
}

export function WorkflowPanel({ chat, roles, chats, proposalMessage, templates, openRun }: {
  chat: Chat; roles: Role[]; chats: Chat[]; proposalMessage?: Message
  templates: WorkflowDefinition[]; openRun: (id: string) => void
}) {
  const proposal = proposalMessage?.workflowProposal
  const definitions = chat.workflowDefinitions || []
  const runs = chat.workflowRuns || []
  const roster = roles.filter((role) => role.enabled !== false && chat.roleIds.includes(role.id))
  const [tab, setTab] = useState<'runs' | 'saved' | 'goal'>(proposal ? 'saved' : runs.length || chat.workflow ? 'runs' : 'saved')
  const [selection, setSelection] = useState(proposal?.definitionId || (proposal ? '' : definitions[0]?.id || ''))
  const [review, setReview] = useState(Boolean(proposal))
  const [runId, setRunId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [loaded, setLoaded] = useState<{ value: WorkflowDefinition; version: number }>()
  const template = templates.find(item => item.id === templateId)
  const definition = definitions.find((item) => item.id === selection)
  const run = runs.find((item) => item.id === runId) || runs.find(active) || runs.at(-1)
  const working = runs.some(active)

  return <div className="workflow-panel">
    {!chat.workflow && <div className="workflow-tabs" role="group" aria-label="工作流视图">
      <Button variant={tab === 'saved' ? 'secondary' : 'ghost'} aria-pressed={tab === 'saved'} onClick={() => setTab('saved')}>流程配置</Button>
      <Button variant={tab === 'goal' ? 'secondary' : 'ghost'} aria-pressed={tab === 'goal'} onClick={() => setTab('goal')}>目标模式（实验）</Button>
      <Button variant={tab === 'runs' ? 'secondary' : 'ghost'} aria-pressed={tab === 'runs'} onClick={() => setTab('runs')}>运行记录</Button>
    </div>}
    {chat.workflow ? <RunPanel key={chat.id} chat={chat} run={chat.workflow} roles={roster} standalone /> : <>
      {tab === 'saved' && <>
        {review ? <div className="workflow-actions"><strong>审阅工作流草稿</strong>
          <Button variant="ghost" size="sm" onClick={() => setReview(false)}>关闭草稿</Button></div> :
          <label>已保存流程<select value={selection} onChange={(event) => { setSelection(event.target.value); setLoaded(undefined) }}>
            <option value="">新建流程</option>{definitions.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>}
        {!review && <div className="workflow-actions">
          <label>工作流模板<select value={templateId} onChange={event => setTemplateId(event.target.value)}>
            <option value="">选择模板</option>{templates.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>
          <Button type="button" size="sm" variant="outline" disabled={!template} onClick={() => {
            if (!template) return
            setSelection('')
            setLoaded(current => ({ value: template, version: (current?.version || 0) + 1 }))
          }}>载入模板</Button>
        </div>}
        <DefinitionForm key={review ? proposalMessage?.id : selection + ':' + (loaded?.version || 0)} chat={chat}
          roles={roles.filter(role => role.enabled !== false)} chats={chats} definition={definition} template={loaded?.value}
          proposalMessage={review ? proposalMessage : undefined} onSave={(id) => { setLoaded(undefined); setSelection(id); setReview(false) }} working={working}
          onRun={(id) => { setRunId(id); setTab('runs') }} />
      </>}
      {tab === 'goal' && <>
        <p>目标模式为实验功能。填写目标和验收标准，由角色自行规划、执行并检查结果。</p>
        <GoalForm chat={chat} roles={roster} disabled={working}
          onSaved={(id) => { if (id) setRunId(id); setTab('runs') }} />
      </>}
      {tab === 'runs' && (run ? <>
        <label>选择运行<select value={run.id} onChange={(event) => setRunId(event.target.value)}>
          {[...runs].reverse().map((item) => <option key={item.id} value={item.id}>{item.title || '工作流'} · {statuses[item.status] || '状态已更新'}</option>)}
        </select></label>
        <RunPanel key={run.id} chat={chat} run={run} roles={roles} chats={chats} openRun={openRun} />
      </> : <p>暂无运行记录。</p>)}
    </>}
  </div>
}

function DefinitionForm({ chat, roles, chats, definition, template, proposalMessage, working, onSave, onRun }: {
  chat: Chat; roles: Role[]; chats: Chat[]; definition?: WorkflowDefinition; proposalMessage?: Message; working: boolean; template?: WorkflowDefinition
  onSave: (id: string) => void; onRun: (id: string) => void
}) {
  const action = useManagementAction()
  const proposal = proposalMessage?.workflowProposal
  const existing = proposal?.draft || definition || (template ? Object.fromEntries(Object.entries(template).filter(([key]) => key !== 'id')) : undefined)
  const [advanced, setAdvanced] = useState(Boolean(existing))
  const graph = (existing?.type !== 'teams' && existing?.type !== 'generated')
  const graphReader = useRef<ReadGraph | null>(null)
  const [title, setTitle] = useState(String(existing?.title || ''))
  const [config, setConfig] = useState(() => existing ? JSON.stringify(existing, null, 2) : '')
  const [sessionMode, setSessionMode] = useState<string>(() => !definition && !existing?.roleSessionMode && !existing?.reuseRoleSessions
    ? 'run' : roleRules.workflowSessionMode(existing, true))
  const [moderator, setModerator] = useState(String(existing?.moderatorRoleId || ''))
  const blocked = Boolean(definition && chat.workflowRuns?.some(run => run.definitionId === definition.id && active(run)))
  const previouslySaved = proposal?.operation === 'create' && chat.workflowDefinitions?.find(item => item.id === proposalMessage?.id)

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const asTemplate = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'template'
    void action.run(async () => {
      if (previouslySaved && !asTemplate) { onSave(previouslySaved.id); return }
      const oldRuns = (chat.workflowRuns || []).filter(run => definition && run.definitionId === definition.id && resumable(run))
      if (!asTemplate && oldRuns.some(run => run.stopUnconfirmed)) throw new Error('请先确认旧版工作流进程已停止，再保存新版。')
      if (!asTemplate && oldRuns.length && !confirm('保存新版后，此流程的旧运行将无法继续。是否保存？')) return
      let draft: Record<string, unknown>
      if (advanced && graph) {
        if (!graphReader.current) throw new Error('请等待工作流画布加载完成。')
        draft = { ...existing, ...graphReader.current() }
      } else if (advanced) {
        try {
          const value: unknown = JSON.parse(config)
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
          draft = value as Record<string, unknown>
        } catch { throw new Error('请检查工作流配置的 JSON 格式。') }
      } else {
        draft = { entry: 'n1', nodes: [{ id: 'n1', title, roleId: valueOf(data, 'role'), instruction: valueOf(data, 'instruction'),
          limit: 1, exits: [{ label: '任务完成', to: 'complete' }, { label: '无法完成', to: 'unresolved' }] }] }
      }
      const value = { ...draft, title, ...(graph && { roleSessionMode: sessionMode, moderatorRoleId: moderator }) }
      if (asTemplate) {
        const saved = await desk!['workflow-template-save'](value)
        action.setNotice('已保存模板「' + saved.title + '」。')
        return
      }
      const saved = await desk!['workflow-group-save'](chat.id, definition?.id, value, proposal?.revision ?? null,
        proposal?.operation === 'create' ? proposalMessage!.id : null, oldRuns.map(run => run.id))
      onSave(saved.id)
      action.setNotice('工作流已保存。')
    }, '无法保存工作流，请检查配置和节点设置。')
  }

  return <>
    <Feedback {...action} />
    <form onSubmit={save} className="workflow-section">
      <label>流程名称<input required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      {advanced ? graph ? <Suspense fallback={<p role="status">正在加载工作流画布…</p>}>
        <WorkflowGraph draft={existing || { structured: true }} roles={roles} chats={chats} reader={graphReader} />
      </Suspense> : <label>流程配置（JSON）<textarea rows={10} required value={config} spellCheck={false} onChange={(event) => setConfig(event.target.value)} /></label>
        : <>
          <label>执行角色<select name="role" required><option value="">选择执行角色</option>{roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
          <label>任务与判断标准<textarea name="instruction" required maxLength={4000} rows={3} /></label>
          <Button type="button" variant="ghost" onClick={() => setAdvanced(true)}>编辑多节点画布</Button>
        </>}
      {graph && <><label>同角色上下文模式<select value={sessionMode} onChange={event => setSessionMode(event.target.value)} disabled={blocked}>
        <option value="chat">沿用群聊会话</option><option value="run">仅在本次运行内复用会话</option><option value="step">每步隔离</option>
      </select></label>
      {sessionMode === 'chat' && <p>沿用群聊会话时，参与角色可以保留原生会话中见过的执行过程。</p>}
      {advanced && <label>未匹配优先级时的选人主持人<select value={moderator} onChange={event => setModerator(event.target.value)} disabled={blocked}>
        <option value="">不指定主持人</option>
        {moderator && !roles.some(role => role.id === moderator) && <option value={moderator}>原主持人当前不可用</option>}
        {roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
      </select></label>}</>}
      {blocked && <p>此流程正在运行，停止后可保存修改。</p>}
      <div className="workflow-actions">
        <Button type="submit" disabled={action.busy || blocked}>{previouslySaved ? '打开已保存流程' : '保存流程'}</Button>
        {graph && !proposal && <Button type="submit" value="template" variant="outline" disabled={action.busy || blocked}>另存为模板</Button>}
        {definition && !proposal && definition.groupDelivery !== 'summary' && <Button type="button" variant="outline" disabled={action.busy || blocked} onClick={() => {
          const oldRuns = (chat.workflowRuns || []).filter(run => run.definitionId === definition.id && resumable(run))
          void action.run(async () => {
            if (oldRuns.some(run => run.stopUnconfirmed)) throw new Error('请先确认旧版工作流进程已停止。')
            if (oldRuns.length && !confirm('保存新版后，此流程的旧运行将无法继续。是否保存？')) return
            const saved = await desk!['workflow-group-save'](chat.id, definition.id,
              { ...definition, roleSessionMode: 'run', groupDelivery: 'summary' }, null, null, oldRuns.map(run => run.id))
            onSave(saved.id); action.setNotice('已启用独立运行。')
          }, '无法设置独立运行。')
        }}>使用独立运行</Button>}
      </div>
    </form>
    {definition && !proposal && <form className="workflow-section" onSubmit={(event) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const at = valueOf(data, 'at')
      void action.run(async () => {
        if (at) {
          await desk!['schedule-workflow'](chat.id, definition.id, valueOf(data, 'goal'), new Date(at).getTime(), valueOf(data, 'note'))
          action.setNotice('已预约运行。')
        } else {
          onRun(await desk!['workflow-group-start'](chat.id, definition.id, valueOf(data, 'goal'), valueOf(data, 'note')))
        }
      }, '无法启动工作流，请检查参与角色和当前运行。')
    }}>
      <h3>启动已保存流程</h3>
      <label>本次目标<textarea name="goal" rows={2} maxLength={16000} /></label>
      <label>交接说明<textarea name="note" rows={2} /></label>
      <label>预约时间（留空立即启动）<input name="at" type="datetime-local" /></label>
      <Button type="submit" disabled={action.busy || working}>启动或预约</Button>
    </form>}
  </>
}

function GoalForm({ chat, roles, run, disabled, onSaved }: {
  chat: Chat; roles: Role[]; run?: WorkflowRun; disabled?: boolean; onSaved: (id?: string) => void
}) {
  const action = useManagementAction()
  const [id] = useState(requestId)
  return <form className="workflow-section" onSubmit={(event) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const input: GoalInput = {
      goal: valueOf(data, 'goal'), leaderId: valueOf(data, 'leader'),
      criteria: valueOf(data, 'criteria').split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      finishPolicy: valueOf(data, 'finish') === 'polish' ? 'polish' : 'requirements',
      maxRounds: Number(data.get('rounds')), independentVerify: data.has('verify'),
    }
    void action.run(async () => {
      if (run) { await desk!['workflow-group-goal-edit'](chat.id, run.id, input); onSaved(run.id) }
      else onSaved(await desk!['workflow-group-goal-start'](chat.id, { ...input, requestId: id }))
    }, '无法保存目标，请检查验收条件和负责人。')
  }}>
    <Feedback {...action} />
    <label>任务目标<textarea name="goal" required rows={3} maxLength={16000} defaultValue={run?.goal} /></label>
    <label>验收条件（每行一条）<textarea name="criteria" rows={3} defaultValue={run?.criteria?.filter(item => !item.implicit).map(item => item.text).join('\n')} /></label>
    <label>负责人<select name="leader" required defaultValue={run?.moderatorRoleId || ''}>
      <option value="">选择负责人</option>{roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
    </select></label>
    <label>提交方式<select name="finish" defaultValue={run?.finishPolicy || 'requirements'}>
      <option value="requirements">满足验收条件后提交</option><option value="polish">满足条件后继续打磨</option>
    </select></label>
    <label>轮次上限<input name="rounds" type="number" min={1} max={99} required defaultValue={run?.maxRounds || 8} /></label>
    <label className="workflow-check"><input type="checkbox" name="verify" defaultChecked={run?.independentVerify} />要求其他角色独立复验</label>
    <Button type="submit" disabled={action.busy || disabled || !roles.length}>{run ? '保存目标修改' : '启动目标模式'}</Button>
    {disabled && <p>此对话已有工作流运行，请先暂停或结束。</p>}
  </form>
}

function RunPanel({ chat, run, roles, chats = [], openRun, standalone }: {
  chat: Chat; run: WorkflowRun; roles: Role[]; chats?: Chat[]; openRun?: (id: string) => void; standalone?: boolean
}) {
  const progressReader = useRef<ReadGraph | null>(null)
  const [showProgress, setShowProgress] = useState(false)
  const fallbackNode = run.nodes?.[run.nodeIndex ?? -1]
  const progress = run.frames?.length ? run.frames : fallbackNode ? [{ nodeId: fallbackNode.id }] : []
  const [editing, setEditing] = useState(false)
  const [guidance, setGuidance] = useState('')
  const [records, setRecords] = useState<Message[]>()
  const [older, setOlder] = useState<string | null>(null)
  const action = useManagementAction()
  const operation = (request: () => Promise<unknown>, message: string) => void action.run(async () => {
    await request(); action.setNotice(message)
  }, '工作流操作未完成，请检查最新运行状态。')
  const read = async (before?: string) => {
    const result = await desk!['workflow-group-records'](chat.id, run.id, { timeline: true, before })
    setRecords(current => before ? [...result.records, ...(current || [])] : result.records)
    setOlder(result.older)
  }
  const running = active(run)
  return <section className="workflow-section">
    <h3>{run.title || '工作流'} · {statuses[run.status] || '状态已更新'}{run.round ? ' · 第 ' + run.round + ' 轮' : ''}</h3>
    {run.goal && <p>{run.goal}</p>}
    {run.reason && <p>{run.reason}</p>}
    <WorkflowCacheSummary usage={run.cacheUsage} />
    {run.nodes?.length ? <details onToggle={event => setShowProgress(event.currentTarget.open)}>
      <summary>节点进度{fallbackNode ? ' · ' + fallbackNode.title : ''}</summary>
      {showProgress && run.type === 'graph' && <Suspense fallback={<p>正在加载节点进度…</p>}>
        <WorkflowGraph draft={run as unknown as Record<string, unknown>} roles={roles} chats={chats} reader={progressReader} readOnly progress={progress} />
      </Suspense>}
      {showProgress && run.type !== 'graph' && <ol>{run.nodes.map((node, index) =>
        <li key={node.id} aria-current={index === run.nodeIndex ? 'step' : undefined}>{node.title}</li>)}</ol>}
    </details> : null}
    {!!run.criteria?.some(item => !item.implicit) && <ul className="workflow-records">{run.criteria.filter(item => !item.implicit).map(item =>
      <li key={item.id}>{item.text}</li>)}</ul>}
    <Feedback {...action} />
    {resumable(run) && !run.stopUnconfirmed && !run.supersededAt && <label>继续前补充说明<textarea value={guidance} onChange={event => setGuidance(event.target.value)} rows={2} maxLength={16000} /></label>}
    <div className="workflow-actions">
      {running && <Button variant="secondary" disabled={action.busy} onClick={() => operation(() => standalone ?
        desk!.pause(chat.id) : desk!['workflow-group-stop'](chat.id, run.id, 'immediate'), '已请求暂停。')}>暂停</Button>}
      {run.status === 'running' && <Button variant="outline" disabled={action.busy} onClick={() => operation(() => standalone ?
        desk!['workflow-stop-after-node'](chat.id) : desk!['workflow-group-stop'](chat.id, run.id, 'after-node'), '当前步骤结束后暂停。')}>步骤结束后暂停</Button>}
      {resumable(run) && !run.stopUnconfirmed && !run.supersededAt && <>
        <Button disabled={action.busy} onClick={() => operation(() => standalone ?
          desk!['workflow-resume'](chat.id, 'retry', guidance) :
          desk!['workflow-group-resume'](chat.id, run.id, guidance, 'retry'), '已提交继续请求。')}>继续运行</Button>
        {!standalone && <>
          {run.type === 'goal' && run.status === 'needs_check' && <Button variant="outline" disabled={action.busy || !guidance.trim()} onClick={() =>
            operation(() => desk!['workflow-group-resume'](chat.id, run.id, guidance, 'findings'), '已提交检查结果。')}>提交检查结果</Button>}
          <Button variant="outline" disabled={action.busy} onClick={() => {
            if (confirm('结束本次运行并交接当前结果？')) operation(() => desk!['workflow-group-finish'](chat.id, run.id), '运行已结束。')
          }}>结束并交接</Button>
        </>}
      </>}
      {!standalone && run.stopUnconfirmed && <Button variant="outline" disabled={action.busy} onClick={() => {
        if (confirm('请确认实际执行进程已经停止。')) operation(() => desk!['workflow-group-confirm-stop'](chat.id, run.id), '已确认停止。')
      }}>确认进程已停止</Button>}
      {run.type === 'goal' && !run.publishedAt && run.phase !== 'handoff' &&
        <Button variant="ghost" onClick={() => setEditing(!editing)}>{editing ? '收起目标编辑' : '编辑目标'}</Button>}
      {run.type === 'goal' && run.publishedAt && !run.acceptedAt && <Button disabled={action.busy} onClick={() =>
        operation(() => desk!['workflow-group-goal-accept'](chat.id, run.id), '交付已验收。')}>验收交付</Button>}
      {!standalone && <Button variant="ghost" disabled={action.busy} onClick={() => operation(() => read(), '运行记录已更新。')}>读取运行记录</Button>}
      {openRun && <Button variant="outline" onClick={() => openRun(run.id)}>打开运行对话</Button>}
    </div>
    {editing && !run.publishedAt && <GoalForm chat={chat} roles={roles} run={run} onSaved={() => setEditing(false)} />}
    {records && <div className="workflow-records">
      {older && <Button variant="ghost" disabled={action.busy} onClick={() => operation(() => read(older), '已加载更早记录。')}>加载更早记录</Button>}
      {records.length === 0 && <p>暂无记录。</p>}
      {records.map(message => <MessageRow key={message.id} chatId={chat.id} projectId={chat.projectId}
        message={message} role={roles.find(role => role.id === message.roleId)} />)}
    </div>}
  </section>
}
