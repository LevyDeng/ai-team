import type { CacheUsage, Message } from './desk'

export interface WorkflowPriority {
  id?: string; domain: string; duty: string
  candidates: { roleId: string; tier: number; weight: number }[]
}

export interface WorkflowDefinition extends Record<string, unknown> {
  id: string
  title: string
}

export interface WorkflowProposal {
  operation: 'create' | 'update'
  definitionId?: string
  revision?: string
  draft: Record<string, unknown>
}

export interface WorkflowCriterion {
  id: string; text: string; state: string; implicit?: boolean; reason?: string
  evidence?: { messageId?: string; summary?: string; artifactPath?: string }[]
}
export interface WorkflowRun {
  id: string
  title?: string
  definitionId?: string
  type?: string
  status: string
  goal?: string
  reason?: string
  phase?: string
  round?: number
  criteria?: WorkflowCriterion[]
  moderatorRoleId?: string
  finishPolicy?: 'requirements' | 'polish'
  maxRounds?: number
  independentVerify?: boolean
  stopUnconfirmed?: boolean
  supersededAt?: number
  publishedAt?: number
  acceptedAt?: number
  lastTask?: string
  lastChange?: string
  pendingEdit?: boolean
  blocker?: { question?: string }
  roleSessionMode?: string
  handoffNote?: string
  cacheUsage?: CacheUsage & { steps: number }
  frames?: { nodeId: string; [key: string]: unknown }[]
  nodes?: { id: string; title: string; visits?: number; limit?: number }[]
  nodeIndex?: number
  reworkCount?: number
  reworkLimit?: number
  attempts?: { id?: string; roleId?: string; roleName?: string; nodeId?: string; status?: string; via?: string; priority?: string; selectionReason?: string }[]
  groupDelivery?: 'summary' | 'expanded'
}

export interface GoalInput {
  goal: string
  criteria: string[]
  leaderId: string
  finishPolicy: 'requirements' | 'polish'
  maxRounds: number
  independentVerify: boolean
  roleSessionMode?: string
  handoffNote?: string
  parentRunId?: string
}

export interface WorkflowTimeline {
  records: (Message & { truncated?: boolean })[]; older: string | null
  title?: string; status?: string; goal?: string; reason?: string; handoffNote?: string; criteria?: string
  hasStartup?: boolean; sources?: { id: string; name?: string }[]
}
export interface WorkflowDesk {
  'workflow-template-save'(definition: Record<string, unknown>): Promise<WorkflowDefinition>
  'workflow-priority-save'(id: string | undefined, rule: WorkflowPriority | null): Promise<WorkflowPriority[]>
  'workflow-group-save'(chatId: string, id: string | undefined, definition: Record<string, unknown>,
    revision: string | null, creationId: string | null, confirmedRunIds: string[]): Promise<WorkflowDefinition>
  'workflow-group-start'(chatId: string, id: string, goal: string, note: string): Promise<string>
  'workflow-group-goal-start'(chatId: string, input: GoalInput & { requestId: string }): Promise<string>
  'workflow-group-goal-edit'(chatId: string, id: string, input: GoalInput): Promise<unknown>
  'workflow-group-goal-accept'(chatId: string, id: string): Promise<unknown>
  'workflow-group-stop'(chatId: string, id: string, mode: 'immediate' | 'after-node'): Promise<void>
  'workflow-group-resume'(chatId: string, id: string, guidance: string, resolution?: 'retry' | 'findings'): Promise<void>
  'workflow-group-finish'(chatId: string, id: string): Promise<void>
  'workflow-group-confirm-stop'(chatId: string, id: string): Promise<void>
  'workflow-group-records'(chatId: string, id: string, options: { timeline: true; before?: string }): Promise<WorkflowTimeline>
  'workflow-group-records'(chatId: string, id: string, options: { messageId: string }): Promise<{ message: Message; terminal: string; activities?: { status: string; title: string }[]; inputs: Record<string, unknown>[] }>
  'workflow-group-records'(chatId: string, id: string, options: { backgroundId: string; offset?: number }): Promise<{
    records: { id: string; kind: string; roleName?: string; preview: string }[]; title?: string; nextOffset: number | null }>
  'workflow-group-records'(chatId: string, id: string, options: { backgroundId: string; messageId: string }): Promise<{ message: Message }>
  'workflow-group-session-reset'(chatId: string, runId: string, messageId: string, expectedSessionId: string): Promise<unknown>
  'workflow-plan'(input: { projectId: string; goal: string; plannerId: string; requestId: string; mode?: 'goal-brief' | 'structured'; chatId?: string; parentRunId?: string }): Promise<{ draft?: Record<string, unknown>; criteria?: string[]; title?: string; handoffNote?: string }>
  'workflow-plan-cancel'(projectId: string, requestId: string): Promise<void>
  'workflow-resume'(chatId: string, mode: 'retry' | 'review', guidance: string): Promise<void>
  'workflow-stop-after-node'(chatId: string): Promise<void>
  'schedule-workflow'(chatId: string, id: string, goal: string, at: number, note: string): Promise<unknown>
}
