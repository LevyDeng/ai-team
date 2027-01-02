import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { actionError, desk, type Chat, type Message, type Role } from '@/api/desk'
import type { GoalInput, WorkflowCriterion, WorkflowDefinition, WorkflowRun } from '@/api/workflow'
import { Button } from '@/components/ui/button'
import { MessageRow } from './history'
import { WorkflowCacheSummary } from './cache-usage'
import { Feedback, useManagementAction } from '@/components/manage/shared'

import type { ReadGraph } from './workflow-graph'
import { roleRules } from '@/components/manage/role-controls'
const WorkflowGraph = lazy(() => import('./workflow-graph'))

const workflowStepTimedOut = 'The workflow step timed out. Inspect the workspace and task output before retrying.'
const workflowStepTimeoutText = '旧版工作台在此步骤运行满 30 分钟后中断了任务。请检查工作区和任务输出后再重试。'

const workflowMessages = new Map<string, string>([
  ['Choose 0 to 20 rework attempts.', '整个工作流最多可返工 0 到 20 次。'],
  ['Choose an earlier step for rework.', '返工目标必须是当前步骤之前的步骤。'],
  ['Rework is still required at the shared limit.', '已达到返工上限，仍有问题待修复。请查看本步骤的检查结果。'],
  ['Enter a goal and acceptance criteria (up to 16,000 characters each).', '请填写任务目标和验收标准，每项最多 16,000 字符。'],
  ['Choose distinct candidates in priority order for each stage.', '请分别为执行和验收阶段选择角色并排好顺序。同一阶段不能重复选择同一个角色。'],
  ['Choose 1 to 20 rounds.', '最多轮数须为 1 到 20 之间的整数。'],
  ['The moderator could not select a candidate. Check the moderator output before continuing.', '主持人未能选出候选角色。请查看主持人任务输出或调整选人方式后继续。'],
  ['The moderator returned an invalid workflow candidate.', '主持人返回的角色不在当前阶段的候选范围内，或返回格式有误。'],
  ['The workflow moderator timed out. Check its output before continuing.', '主持人选人超过 90 秒。请查看主持人任务输出后再继续。'],
  [workflowStepTimedOut, workflowStepTimeoutText],
  ['The workflow has invalid stages, candidates, or round limits. Review its settings before continuing.', '工作流的阶段、候选角色或轮数设置无效。请检查后再继续。'],
  ['The workflow must have 1 to 12 ordered steps with a title, instruction, domain, and duty.', '工作流须有 1 到 12 个顺序执行的步骤。每步需要名称、任务、领域和职责。请调整目标后重新生成或检查预览。'],
  ['Choose at least one distinct project role for each ordered step.', '请为每个指定名单的步骤选择至少一个可用的项目角色。同一步骤不能重复选人。'],
  ['Enter a workflow goal of up to 16,000 characters.', '请填写工作流目标，最多 16,000 字符。'],
  ['Choose a planner invited to this project.', '请选择已加入项目且能在工作目录运行的角色。'],
  ['Wait for an available workspace task slot to generate a workflow.', '当前没有空闲任务位置，请等正在运行的任务结束后再生成。'],
  ['Workflow generation timed out. Try again with a shorter goal.', '生成工作流超时，请缩短目标描述后重试。'],
  ['Workflow generation failed. Check the planner connection, login, and quota.', '生成工作流失败。请检查生成角色的连接、登录和额度。'],
  ['The moderator did not return valid coordination JSON.', 'AI 返回的方案格式无效，请重新生成。'],
  ['Moderator response exceeds the metadata limit.', 'AI 返回的方案太长，请缩小任务范围后重新生成。'],
  ['Invite a role with a configured project directory before running this workflow.', '请先邀请角色，并为其运行位置配置项目目录。'],
  ['The number of steps cannot change after the workflow starts.', '工作流启动后只能编辑未完成步骤的设置。'],
  ['No rated role could be selected. Add ratings, select a moderator, or specify roles for this step.', '请添加角色优先级规则、选主持人，或为这一步指定名单。'],
  ['No selected roles are available for this workflow step.', '当前步骤的候选角色均不可用。'],
  ['This workflow step needs your decision.', '当前步骤需要你作出决定。'],
  ['The workflow step returned no recognized completion signal.', '当前步骤未返回可识别的完成结果，请查看任务输出。'],
  ['All workflow steps completed.', '工作流的所有步骤已完成。'],
  ['The workflow reached its execution limit.', '工作流已达执行次数上限，请检查运行记录。'],
  ['Workflow cannot resume from this state.', '工作流当前无法继续。'],
  ['Enter up to 16,000 characters of additional guidance.', '补充说明最多可输入 16,000 字符。'],
  ['Teams can be changed while the workflow is stopped.', '请在工作流停止后修改角色。'],
  ['All candidates unavailable for implement.', '执行阶段的候选角色均不可用。'],
  ['All candidates unavailable for review.', '验收阶段的候选角色均不可用。'],
  ['Step outcome is unconfirmed. Inspect the transcript before continuing.', '当前步骤结果未确认。请查看运行记录后再继续。'],
  ['Acceptance criteria passed.', '已通过验收。'],
  ['Review still requires changes at the round limit.', '已达轮数上限，验收仍要求修改。'],
  ['Reviewer needs your decision.', '验收角色需要你作出决定。'],
  ['Reviewer returned no recognized verdict.', '未识别到验收角色的结论。'],
  ['Interrupted with no confirmed result. Inspect the workspace before retrying.', '运行已中断，结果尚未确认。请检查工作区后再重试。'],
  ['Role unavailable for unattended execution.', '该角色无法自动参与工作流。'],
  ['quota_or_rate_limit', '额度不足或达到速率限制'],
  ['quota unavailable', '额度不足'],
  ['capacity', '服务繁忙'],
  ['authentication', '身份验证失败'],
  ['agent setup unavailable', '角色运行环境不可用'],
  ['connection unavailable', '连接不可用'],
  ['shutdown unconfirmed', '上一角色的进程停止尚未确认'],
  ['agent process interrupted', '角色进程意外中断'],
])

export function localizeWorkflowReason(reason?: string) {
  if (!reason) return ''
  return workflowMessages.get(reason) || reason
}

const statuses: Record<string, string> = {
  queued: '已排队', running: '运行中', paused: '已暂停', needs_check: '待确认', unavailable: '角色不可用',
  complete: '已完成', unresolved: '待解决', round_limit: '已达轮次上限', scheduled: '已预约',
}
const criterionStates: Record<string, string> = { met: '已达标', open: '待达标', unknown: '待验证' }
const evidenceKinds: Record<string, string> = { verification: '验证结果', editorial: '编辑判断', reported: '角色报告' }

const active = (run: WorkflowRun) => ['queued', 'running'].includes(run.status)
const resumable = (run: WorkflowRun) => ['paused', 'needs_check', 'unavailable'].includes(run.status)
const valueOf = (data: FormData, key: string) => String(data.get(key) || '').trim()

type ExtendedEvidence = NonNullable<WorkflowCriterion['evidence']>[number] & {
  kind?: string; excerpt?: string; check?: string; conditions?: string; observed?: string; locationId?: string
}
type ExtendedRun = Omit<WorkflowRun, 'lastTask'> & {
  stage?: string
  visits?: Record<string, number>
  lastTask?: string | { instruction?: string; check?: string }
}

function requestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const id = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-')
}

export function WorkflowPanel({ chat, roles, chats, proposalMessage, templates, openRun, finishing, onNewBoardOpened }: {
  finishing?: boolean; onNewBoardOpened?: () => void
  chat: Chat; roles: Role[]; chats: Chat[]; proposalMessage?: Message
  templates: WorkflowDefinition[]; openRun: (id: string) => void
}) {
  const proposal = proposalMessage?.workflowProposal
  const definitions = chat.workflowDefinitions || []
  const runs = chat.workflowRuns || []
  const enabledRoles = roles.filter((role) => role.enabled !== false)
  const roster = enabledRoles.filter((role) => chat.roleIds.includes(role.id))
  // Consume the sidebar shortcut once. Reopening the drawer should show saved runs as usual.
  const [newBoard] = useState(Boolean(onNewBoardOpened))
  useEffect(() => { onNewBoardOpened?.() }, [onNewBoardOpened])
  const [tab, setTab] = useState<'runs' | 'saved' | 'goal'>(proposal || newBoard ? 'saved' : runs.length || chat.workflow ? 'runs' : 'saved')
  const [selection, setSelection] = useState(proposal?.definitionId || (proposal || newBoard ? '' : definitions[0]?.id || ''))
  const [review, setReview] = useState(Boolean(proposal))
  const [runId, setRunId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [loaded, setLoaded] = useState<{ value: WorkflowDefinition; version: number }>()
  const [plannerId, setPlannerId] = useState(() => roster[0]?.id || enabledRoles[0]?.id || '')
  const [planGoal, setPlanGoal] = useState('')
  const [planRequestId, setPlanRequestId] = useState('')
  const [planNotice, setPlanNotice] = useState('')
  const [planError, setPlanError] = useState('')
  const activePlanRef = useRef('')
  const projectIdRef = useRef(chat.projectId)
  projectIdRef.current = chat.projectId

  useEffect(() => () => {
    if (activePlanRef.current) {
      void desk?.['workflow-plan-cancel'](projectIdRef.current, activePlanRef.current).catch(() => {})
      activePlanRef.current = ''
    }
  }, [])

  const template = templates.find(item => item.id === templateId)
  const definition = definitions.find((item) => item.id === selection)
  const run = runs.find((item) => item.id === runId) || runs.find(active) || runs.at(-1)
  const working = Boolean(finishing) || runs.some(active)
  const effectivePlannerId = enabledRoles.some((role) => role.id === plannerId) ? plannerId : (roster[0]?.id || enabledRoles[0]?.id || '')

  async function generateWorkflowPlan() {
    if (!desk || planRequestId) return
    const goal = planGoal.trim()
    if (!goal || !effectivePlannerId) { setPlanError('请先选择规划角色并填写目标。'); return }
    const id = requestId()
    activePlanRef.current = id
    setPlanRequestId(id)
    setPlanError('')
    setPlanNotice('正在生成工作流草稿…')
    try {
      const result = await desk['workflow-plan']({
        projectId: chat.projectId, chatId: chat.id, goal, plannerId: effectivePlannerId, requestId: id, mode: 'structured',
      })
      if (activePlanRef.current !== id) return
      const draft = result?.draft
      if (!draft) throw new Error('未能生成工作流草稿，请调整目标后重试。')
      const nextTitle = String(result.title || draft.title || '')
      setSelection('')
      setLoaded((current) => ({
        value: { ...draft, id: '', title: nextTitle } as WorkflowDefinition,
        version: (current?.version || 0) + 1,
      }))
      setPlanNotice('已生成工作流草稿，可在下方画布编辑并保存。')
    } catch (reason) {
      if (activePlanRef.current === id) {
        setPlanNotice('')
        setPlanError(localizeWorkflowReason(actionError(reason, '无法生成工作流，请检查角色连接、登录和额度。')))
      }
    } finally {
      if (activePlanRef.current === id) {
        activePlanRef.current = ''
        setPlanRequestId('')
      }
    }
  }

  function cancelWorkflowPlan() {
    const id = activePlanRef.current
    if (!id || !desk) return
    activePlanRef.current = ''
    setPlanRequestId('')
    setPlanNotice('已取消生成。')
    void desk['workflow-plan-cancel'](chat.projectId, id).catch(() => {})
  }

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
        {!review && <details className="workflow-ai-plan">
          <summary>AI 生成工作流</summary>
          <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
            <label>规划角色<select value={effectivePlannerId} disabled={Boolean(planRequestId) || !enabledRoles.length}
              onChange={(event) => setPlannerId(event.target.value)}>
              {!enabledRoles.length && <option value="">暂无可用角色</option>}
              {enabledRoles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
            </select></label>
            <label>工作流目标<textarea rows={3} maxLength={16000} placeholder="描述希望由哪些环节完成任务及验收方式"
              value={planGoal} disabled={Boolean(planRequestId)} onChange={(event) => setPlanGoal(event.target.value)} /></label>
            <div className="workflow-actions">
              <Button type="button" size="sm" variant="secondary" disabled={Boolean(planRequestId) || !effectivePlannerId || !planGoal.trim()}
                onClick={() => void generateWorkflowPlan()}>
                {planRequestId ? '正在生成…' : '生成工作流'}
              </Button>
              {planRequestId && <Button type="button" size="sm" variant="ghost" onClick={cancelWorkflowPlan}>取消生成</Button>}
            </div>
            {planNotice && <p role="status">{planNotice}</p>}
            {planError && <p role="alert">{planError}</p>}
          </div>
        </details>}
        <DefinitionForm key={review ? proposalMessage?.id : selection + ':' + (loaded?.version || 0)} chat={chat}
          roles={enabledRoles} chats={chats} definition={definition} template={loaded?.value} newBoard={newBoard}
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

function DefinitionForm({ chat, roles, chats, definition, template, proposalMessage, working, onSave, onRun, newBoard }: {
  newBoard?: boolean
  chat: Chat; roles: Role[]; chats: Chat[]; definition?: WorkflowDefinition; proposalMessage?: Message; working: boolean; template?: WorkflowDefinition
  onSave: (id: string) => void; onRun: (id: string) => void
}) {
  const action = useManagementAction()
  const proposal = proposalMessage?.workflowProposal
  const existing = proposal?.draft || definition || (template ? Object.fromEntries(Object.entries(template).filter(([key]) => key !== 'id')) : undefined)
  const [advanced, setAdvanced] = useState(Boolean(existing || newBoard))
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
      <label>交接说明<textarea name="note" rows={2} maxLength={4000} /></label>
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
  const [goal, setGoal] = useState(run?.goal || '')
  const [criteria, setCriteria] = useState(() => run?.criteria?.filter(item => !item.implicit).map(item => item.text).join('\n') || '')
  const [leader, setLeader] = useState(run?.moderatorRoleId || '')
  const [sessionMode, setSessionMode] = useState(run?.roleSessionMode || 'run')
  const [handoffNote, setHandoffNote] = useState(run?.handoffNote || '')
  const [briefRequestId, setBriefRequestId] = useState('')
  const [briefError, setBriefError] = useState('')
  const [briefNotice, setBriefNotice] = useState('')
  const activeBriefRef = useRef('')
  const projectIdRef = useRef(chat.projectId)
  projectIdRef.current = chat.projectId

  useEffect(() => () => {
    if (activeBriefRef.current) {
      void desk?.['workflow-plan-cancel'](projectIdRef.current, activeBriefRef.current).catch(() => {})
      activeBriefRef.current = ''
    }
  }, [])

  async function generateCriteria() {
    if (!desk || briefRequestId) return
    const trimmedGoal = goal.trim()
    if (!trimmedGoal || !leader) {
      setBriefError('请先填写任务目标并选择负责人。')
      return
    }
    const reqId = requestId()
    activeBriefRef.current = reqId
    setBriefRequestId(reqId)
    setBriefError('')
    setBriefNotice('正在生成验收条件…')
    try {
      const result = await desk['workflow-plan']({
        mode: 'goal-brief', chatId: chat.id, projectId: chat.projectId, requestId: reqId, plannerId: leader, goal: trimmedGoal,
      })
      if (activeBriefRef.current !== reqId) return
      const existingLines = criteria.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const generated = (result?.criteria || []).map(line => line.trim()).filter(Boolean)
      const merged = [...new Set([...existingLines, ...generated])].slice(0, 8)
      setCriteria(merged.join('\n'))
      if (!run && !handoffNote.trim() && result?.handoffNote) setHandoffNote(result.handoffNote)
      setBriefNotice(generated.length ? '已生成验收条件，可按需修改。' : '未返回新的验收条件。')
    } catch (reason) {
      if (activeBriefRef.current === reqId) {
        setBriefNotice('')
        setBriefError(localizeWorkflowReason(actionError(reason, '无法生成验收条件，请检查负责人连接或工作区设置。')))
      }
    } finally {
      if (activeBriefRef.current === reqId) {
        activeBriefRef.current = ''
        setBriefRequestId('')
      }
    }
  }

  function cancelBrief() {
    const reqId = activeBriefRef.current
    if (!reqId || !desk) return
    activeBriefRef.current = ''
    setBriefRequestId('')
    setBriefNotice('已取消生成验收条件。')
    void desk['workflow-plan-cancel'](chat.projectId, reqId).catch(() => {})
  }

  return <form className="workflow-section" onSubmit={(event) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const input: GoalInput = {
      goal: goal.trim(), leaderId: leader,
      criteria: criteria.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      finishPolicy: valueOf(data, 'finish') === 'polish' ? 'polish' : 'requirements',
      maxRounds: Number(data.get('rounds')), independentVerify: data.has('verify'),
      ...(!run ? { roleSessionMode: sessionMode, handoffNote: handoffNote.trim() } : {}),
    }
    void action.run(async () => {
      if (run) { await desk!['workflow-group-goal-edit'](chat.id, run.id, input); onSaved(run.id) }
      else onSaved(await desk!['workflow-group-goal-start'](chat.id, { ...input, requestId: id }))
    }, '无法保存目标，请检查验收条件和负责人。')
  }}>
    <Feedback {...action} />
    <label>任务目标<textarea name="goal" required rows={3} maxLength={16000} value={goal} onChange={(event) => setGoal(event.target.value)} /></label>
    {!run && <>
      <label>同角色上下文模式<select name="roleSessionMode" value={sessionMode} onChange={(event) => setSessionMode(event.target.value)}>
        <option value="run">仅在本次运行内复用会话</option>
        <option value="chat">沿用群聊会话</option>
        <option value="step">每步隔离</option>
      </select></label>
      <label>交接说明（可选）<textarea name="handoffNote" rows={2} maxLength={4000} value={handoffNote} onChange={(event) => setHandoffNote(event.target.value)} /></label>
    </>}
    <label>负责人<select name="leader" required value={leader} onChange={(event) => setLeader(event.target.value)}>
      <option value="">选择负责人</option>{roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
    </select></label>
    <label>验收条件（每行一条）<textarea name="criteria" rows={3} value={criteria} onChange={(event) => setCriteria(event.target.value)} /></label>
    <div className="workflow-actions">
      <Button type="button" size="sm" variant="outline" disabled={action.busy || Boolean(briefRequestId) || !goal.trim() || !leader}
        onClick={() => void generateCriteria()}>
        {briefRequestId ? '正在生成验收条件…' : '生成验收条件'}
      </Button>
      {briefRequestId && <Button type="button" size="sm" variant="ghost" onClick={cancelBrief}>取消生成</Button>}
    </div>
    {briefNotice && <p role="status">{briefNotice}</p>}
    {briefError && <p role="alert">{briefError}</p>}
    <label>提交方式<select name="finish" defaultValue={run?.finishPolicy || 'requirements'}>
      <option value="requirements">满足验收条件后提交</option><option value="polish">满足条件后继续打磨</option>
    </select></label>
    <label>轮次上限<input name="rounds" type="number" min={1} max={99} required defaultValue={run?.maxRounds || 8} /></label>
    <label className="workflow-check"><input type="checkbox" name="verify" defaultChecked={run?.independentVerify} />要求其他角色独立复验</label>
    <Button type="submit" disabled={action.busy || Boolean(briefRequestId) || disabled || !roles.length}>{run ? '保存目标修改' : '启动目标模式'}</Button>
    {disabled && <p>此对话已有工作流运行，请先暂停或结束。</p>}
  </form>
}

function RunPanel({ chat, run, roles, chats = [], openRun, standalone }: {
  chat: Chat; run: WorkflowRun; roles: Role[]; chats?: Chat[]; openRun?: (id: string) => void; standalone?: boolean
}) {
  const extended = run as ExtendedRun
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
  const canResume = resumable(run) && !run.stopUnconfirmed && !run.supersededAt
  const isTeamsStandalone = Boolean(standalone && run.type !== 'graph' && run.type !== 'generated' && run.type !== 'goal')
  const localizedReason = localizeWorkflowReason(run.reason)
  const nodeVisits = (node: NonNullable<WorkflowRun['nodes']>[number]) => node.visits ?? extended.visits?.[node.id]
  const fallbackVisits = fallbackNode ? nodeVisits(fallbackNode) : undefined
  const lastTask = extended.lastTask

  return <section className="workflow-section">
    <h3>{run.title || '工作流'} · {statuses[run.status] || '状态已更新'}{run.round ? ' · 第 ' + run.round + (run.maxRounds ? ' / ' + run.maxRounds : '') + ' 轮' : ''}</h3>
    {run.goal && <p>{run.goal}</p>}
    {run.reworkLimit !== undefined && <p>已返工 {run.reworkCount ?? 0} / {run.reworkLimit} 次</p>}
    {typeof lastTask === 'string' ? <p>当前任务 · {lastTask}</p>
      : lastTask && (lastTask.instruction || lastTask.check) && <p>
        {lastTask.instruction && <>当前任务 · {lastTask.instruction}</>}
        {lastTask.instruction && lastTask.check && <br />}
        {lastTask.check && <>检查方式 · {lastTask.check}</>}
      </p>}
    {run.pendingEdit && <p role="status">修改已保存，将在当前任务处理完后生效。</p>}
    {run.lastChange && <p>最近进展 · {run.lastChange}</p>}
    {run.blocker?.question && <p role="status"><strong>还需补充：</strong>{run.blocker.question}</p>}
    {run.phase === 'handoff' && resumable(run) && <p role="status">未能保存提交结果。请检查工作区存储后继续提交。</p>}
    {localizedReason && <p>{localizedReason}</p>}
    <WorkflowCacheSummary usage={run.cacheUsage} />
    {run.nodes?.length ? <details onToggle={event => setShowProgress(event.currentTarget.open)}>
      <summary>节点进度{fallbackNode ? ' · ' + fallbackNode.title + (fallbackNode.limit !== undefined ? ` · ${fallbackVisits ?? 0} / ${fallbackNode.limit} 次` : '') : ''}</summary>
      {showProgress && run.type === 'graph' && <Suspense fallback={<p>正在加载节点进度…</p>}>
        <WorkflowGraph draft={run as unknown as Record<string, unknown>} roles={roles} chats={chats} reader={progressReader} readOnly progress={progress} />
      </Suspense>}
      {showProgress && run.type !== 'graph' && <ol>{run.nodes.map((node, index) => {
        const visits = nodeVisits(node)
        return <li key={node.id} aria-current={index === run.nodeIndex ? 'step' : undefined}>
          {node.title}{node.limit !== undefined ? ` · ${visits ?? 0} / ${node.limit} 次` : visits ? ` · 已执行 ${visits} 次` : ''}
        </li>
      })}</ol>}
    </details> : null}
    {!!run.criteria?.length && <div className="workflow-records">
      <strong>{run.criteria.some(item => !item.implicit) ? '验收条件' : '目标完成情况'}</strong>
      <ol className="workflow-records">{run.criteria.map(item => {
        const evidenceList = (item.evidence || []) as ExtendedEvidence[]
        return <li key={item.id}>
          <div><strong>{criterionStates[item.state] || item.state}</strong>{item.implicit ? '' : ' · ' + item.text}</div>
          {item.reason && <p>{item.reason}</p>}
          {!!evidenceList.length && <details>
            <summary>查看证据（{evidenceList.length}）</summary>
            <div className="workflow-records">
              {evidenceList.map((ref, index) => <div key={index}>
                {(ref.kind || ref.excerpt || ref.summary) && <p>
                  {ref.kind ? (evidenceKinds[ref.kind] || ref.kind) + ' · ' : ''}{ref.excerpt || ref.summary}
                </p>}
                {(ref.check || ref.conditions || ref.observed) && <p className="tool-empty">
                  {[ref.check && '检查 · ' + ref.check, ref.conditions && '条件 · ' + ref.conditions, ref.observed && '结果 · ' + ref.observed].filter(Boolean).join('；')}
                </p>}
                {ref.artifactPath && <Button type="button" size="sm" variant="ghost" onClick={() =>
                  void action.run(async () => {
                    await desk!.open(ref.artifactPath!, chat.projectId, { chatId: chat.id, messageId: ref.messageId })
                  }, '无法打开产物路径。')
                }>{ref.artifactPath}</Button>}
              </div>)}
            </div>
          </details>}
        </li>
      })}</ol>
    </div>}
    <Feedback {...action} />
    {canResume && <label>继续前补充说明<textarea value={guidance} onChange={event => setGuidance(event.target.value)} rows={2} maxLength={16000} /></label>}
    <div className="workflow-actions">
      {running && <Button variant="secondary" disabled={action.busy} onClick={() => operation(() => standalone ?
        desk!.pause(chat.id) : desk!['workflow-group-stop'](chat.id, run.id, 'immediate'), '已请求暂停。')}>暂停</Button>}
      {run.status === 'running' && <Button variant="outline" disabled={action.busy} onClick={() => operation(() => standalone ?
        desk!['workflow-stop-after-node'](chat.id) : desk!['workflow-group-stop'](chat.id, run.id, 'after-node'), '当前步骤结束后暂停。')}>步骤结束后暂停</Button>}
      {canResume && <>
        <Button disabled={action.busy} onClick={() => operation(() => standalone ?
          desk!['workflow-resume'](chat.id, 'retry', guidance) :
          desk!['workflow-group-resume'](chat.id, run.id, guidance, 'retry'), '已提交继续请求。')}>继续运行</Button>
        {isTeamsStandalone && extended.stage !== 'review' && <Button variant="outline" disabled={action.busy} onClick={() =>
          operation(() => desk!['workflow-resume'](chat.id, 'review', guidance), '已进入验收阶段。')}>进入验收阶段</Button>}
        {!standalone && <>
          {run.type === 'goal' && run.phase === 'inspect' && <Button variant="outline" disabled={action.busy || !guidance.trim()} onClick={() =>
            operation(() => desk!['workflow-group-resume'](chat.id, run.id, guidance, 'findings'), '已提交检查结果。')}>提交检查结果</Button>}
          {run.phase !== 'handoff' && <Button variant="outline" disabled={action.busy} onClick={() => {
            if (confirm('结束本次运行并交接当前结果？')) operation(() => desk!['workflow-group-finish'](chat.id, run.id), '运行已结束。')
          }}>结束并交接</Button>}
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
