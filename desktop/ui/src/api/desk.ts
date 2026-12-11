import type { CliRow, Location, ManagementDesk, PhoneState, RoleSettings, Skill, SkillSource, TunnelStatus } from './management'

import type { WorkflowDefinition, WorkflowDesk, WorkflowPriority, WorkflowProposal, WorkflowRun } from './workflow'

export const themePreferences = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['eyecare', '护眼绿'],
  ['warm-paper', '暖纸米'],
  ['mist-blue', '雾霭蓝'],
  ['dark', '深色'],
  ['forest-night', '静谧暗绿'],
  ['warm-night', '柔暖夜色'],
] as const

export type ThemePreference = typeof themePreferences[number][0]

export interface InvitePolicy { allowed?: boolean; limit?: number }
export interface Project {
  id: string; name: string; roleIds: string[]; directories: { path: string; locationId: string }[]
  roleDuties?: Record<string, string>; allowGuestMentions?: boolean; aiInvites?: InvitePolicy
}
export interface Role { id: string; name: string; enabled?: boolean; engine?: string; avatarUrl?: string; model?: string; effort?: string }
export interface Attachment { id: string; name?: string; path: string; thumbnail?: string }
export interface ChatRoleSettings {
  model: string; effort: string; codexSpeed?: string; promptCacheTtl?: string
  nativeCompactTokens?: number | ''; persona?: string; examples?: string; roleDuty?: string | null
}
export interface Chat {
  id: string; projectId: string; name: string; roleIds: string[]; updatedAt: number; defaultReplyRoleIds?: string[]
  draft?: string; draftAttachments?: Attachment[]; lastMessage?: { text?: string }; unread?: boolean
  workflow?: WorkflowRun; workflowDefinitions?: WorkflowDefinition[]; workflowRuns?: WorkflowRun[]; disbandedAt?: number; maxRounds?: number; autoStop?: boolean; queuePaused?: boolean; relayReplies?: boolean; historyVersion?: number
  inputQueue?: { id: string; state?: string; value: { text?: string } }[]
  contextMeters?: Record<string, { percent: number; fill: number; limit: number; basis: string }>
  roleSettings?: Record<string, Partial<ChatRoleSettings>>
  rolePersonas?: Record<string, { persona?: string; examples?: string }>
  roleDuties?: Record<string, string>
  nativeSessions?: Record<string, { id?: string; status?: string; disableRequestCompression?: boolean }>
  geminiWebChats?: Record<string, string>
  moderatorRoleId?: string; moderatorCompression?: boolean; aiInvites?: InvitePolicy
}
export interface CacheUsage {
  inputTokens?: number; cachedInputTokens?: number; outputTokens?: number
  estimatedExpiresAt?: number; expiryBound?: 'minimum' | 'maximum'; expiryScope?: 'write' | 'request'
}
export interface MessageCache { cacheUsage?: CacheUsage; cacheRequests?: CacheUsage[] }
export interface HandoffProposal {
  targetChatId: string; targetName: string; projectName: string; recipientIds: string[]; recipientNames: string[]
}
export interface Message extends MessageCache {
  id: string; kind: 'assistant' | 'user' | 'system' | 'skill'; text?: string; at: number; status?: string
  roleId?: string; roleName?: string; model?: string; note?: string; activityCount?: number
  workflowProposal?: WorkflowProposal; taskOutputOnly?: boolean; attachments?: Attachment[]; imagePaths?: string[]
  locationId?: string; thinking?: string; geminiWeb?: boolean;
  workflowRunId?: string; workflowResult?: boolean; workflowTitle?: string; nativeTerminalId?: string
  workflowPath?: { title: string; round?: number }[]
  moderatorTask?: string; moderatorFallback?: boolean
  moderatorResult?: { kind?: string; decision?: string; roleName?: string; roleId?: string; summary?: string; reason?: string; messageCount?: number }
  moderatorDiagnostic?: { triggerBytes?: number; thresholdBytes?: number; sourceMessages?: number; retainedMessages?: number }
  command?: string; skillName?: string; callerRoleId?: string; request?: string; files?: Attachment[]; handoff?: HandoffProposal
  nativeSession?: { mode?: string; id?: string }
}
export interface MessageEvent { chatId: string; message?: Message; atEnd?: boolean }
export interface ImportSession {
  engine: string; sessionId: string; filePath: string; title: string; updatedAt: number; alreadyImported?: boolean
}
export interface ImportProject {
  key: string; cwd: string; name: string; existingMatches?: Project[]; sessions: ImportSession[]
}
export interface TerminalInfo {
  id: string; projectId: string; chatId?: string; roleId?: string; number?: number; cwd?: string; kind?: string
  state: 'opening' | 'ready' | 'ended'; output?: string; sequence?: number
}
export type TerminalEvent = { type: 'state'; info: TerminalInfo } |
  { type: 'data'; id: string; sequence: number; data: string } | { type: 'closed'; id: string }
export interface QuotaBucket { id: string; name: string; description: string; window: string; remaining: number; resetTime: string }
export interface QuotaGroup { name: string; description: string; buckets: QuotaBucket[] }
export interface QuotaReport { roleId: string; title: string; description: string; fetchedAt: number; groups: QuotaGroup[] }
export interface QuotaSession { kind: 'quota'; id: string; roleId: string; title: string }
export interface UsageEntry {
  id: string; roleIds: string[]; refreshable: boolean; guide?: string; nativeConsole?: boolean; engine?: string; provider?: string; loading?: boolean; cached?: boolean; updatedAt?: number
  state?: string; reason?: string; locationId?: string
  windows: { label: string; usedPercent: number | null; remainingCount?: number; resetsAt?: number }[]
  balances: { remaining: number | string; currency: string }[]
}
export interface FileResult {
  path: string; entries?: { name: string; directory: boolean }[]; text?: string; binary?: boolean; truncated?: boolean
}
export interface LocatedCli { engine: string; file?: string; installed?: string; latest?: string; supported: boolean; available?: boolean; unconfigured?: boolean; roles: string[] }
export interface AppUpdate { status?: string; version?: string; direct?: boolean; error?: string }
export interface WorkspaceSnapshot {
  projects: Project[]
  accountUsage?: UsageEntry[]
  workflowPriorities?: WorkflowPriority[]
  workflowTemplates?: WorkflowDefinition[]
  chats: Chat[]
  roles: RoleSettings[]
  locations: Location[]
  skills: Skill[]
  skillSources?: SkillSource[]
  mcpTunnels?: { tunnels: Record<string, TunnelStatus> }
  cliUpdates?: { rows: CliRow[]; autoCheck?: boolean; reminders?: boolean; batch?: string; canCheckAll: boolean; count: number }
  phoneBridge?: PhoneState | null
  running: Record<string, { roleId: string; round: number; rounds: number; stopping?: boolean }>
  inputBusy: Record<string, boolean>
  forceStops: Record<string, { id: string; unconfirmed?: boolean }>
  settings: { theme: ThemePreference; lastProjectId?: string; maxJobs: number; keepAwake?: boolean; replySound?: boolean; aiInvites?: InvitePolicy; projectOrder?: string }
  interfaceMode?: { mode: 'legacy' | 'v2'; v2Available: boolean }
  appPackaged?: boolean
  sourceAppUpdate?: AppUpdate & { build: 'git' | 'zip' }
  cliLocationScan?: Record<string, { status: string; rows?: LocatedCli[] }>
  claudeUpdate?: { locationId?: string }
  appVersion: string
}
interface Desk extends ManagementDesk, WorkflowDesk {
  platform?: 'darwin' | 'win32' | 'linux'
  isMobileWeb?: boolean
  snapshot(): Promise<WorkspaceSnapshot>
  settings(input: { keepAwake: boolean; maxJobs: number }): Promise<void>
  'theme-set'(theme: ThemePreference): Promise<void>
  'ui-switch'(mode: 'legacy' | 'v2'): Promise<boolean>
  'cli-location-scan'(id: string): Promise<WorkspaceSnapshot>
  'app-update-check'(): Promise<AppUpdate>
  'app-update-release-page'(): Promise<void>
  'app-update-ready'?(): Promise<unknown>
  'app-update-download'(): Promise<unknown>
  'app-update-prepare'(): Promise<unknown>
  'app-update-install'(): Promise<boolean>
  'app-update-status'(): Promise<{ result?: string; version?: string }>
  'reply-sound-preference'(enabled: boolean): Promise<void>
  'quota-stop'(id: string): Promise<void>
  'project-select'(id: string): Promise<number>
  'project-save'(project: Project): Promise<Project>
  'project-move'(id: string, offset: -1 | 1): Promise<void>
  'project-delete'(id: string): Promise<boolean>
  'project-import-scan'(input: { locationId: string; engines: string[]; codexHome: string; claudeDir: string }): Promise<{ projects: ImportProject[] }>
  'project-import-run'(input: { locationId: string; codexHome: string; claudeDir: string; projects: { cwd: string; name: string; mergeProjectId: string; sessions: ImportSession[] }[] }): Promise<{ projectIds?: string[] }>
  'chat-save'(input: { id: string; name: string; roleIds: string[]; defaultReplyRoleIds?: string[]; moderatorRoleId?: string; moderatorCompression?: boolean; aiInvites?: InvitePolicy }): Promise<void>
  'chat-branch'(id: string, name: string): Promise<{ id: string; projectId: string }>
  'attachment-restore'(id: string, messageId: string): Promise<{ text: string; attachments: Attachment[] }>
  'skill-cancel'(chatId: string, messageId: string): Promise<unknown>
  'chat-handoff'(sourceId: string, targetId: string, ids: string[], prompt: string): Promise<{ id: string; projectId: string }>
  'chat-disband'(id: string): Promise<void>
  'chat-delete'(id: string): Promise<void>
  'chat-runs'(id: string): Promise<Message[]>
  'account-usage'(roleId: string): Promise<WorkspaceSnapshot>
  'role-usage-stats'(query: { range: string; roleId: string; from: string; to: string }): Promise<unknown>
  'usage-guide'(roleId: string): Promise<QuotaSession | void>
  'workbench-restart'(): Promise<void>
  'workbench-quit'(): Promise<void>
  'workbench-support'(): Promise<void>
  terminals(): Promise<TerminalInfo[]>
  'terminal-open'(projectId: string, directory: number): Promise<string>
  'terminal-input'(id: string, text: string): Promise<void>
  'terminal-resize'(id: string, cols: number, rows: number): Promise<void>
  'terminal-close'(id: string): Promise<void>
  'agent-terminals'(): Promise<TerminalInfo[]>
  'agent-terminal-open'(chatId: string, roleId: string): Promise<string>
  'agent-terminal-input'(id: string, text: string): Promise<void>
  'agent-terminal-resize'(id: string, cols: number, rows: number): Promise<void>
  'agent-terminal-screen'(id: string, text: string): Promise<void>
  'agent-terminal-close'(id: string): Promise<void>
  'clipboard-text'(): Promise<string>
  files(projectId: string, directory: number, parts: string[], operation: 'list' | 'read'): Promise<FileResult>
  'file-explorer'(projectId: string, directory: number, parts: string[]): Promise<void>
  'chat-add'(input: { projectId: string; name: string; roleIds: string[]; defaultReplyRoleIds?: string[]; moderatorRoleId?: string; moderatorCompression?: boolean; aiInvites?: InvitePolicy }): Promise<Chat>
  'chat-messages'(id: string, cursor?: { before: string }): Promise<{ messages: Message[]; older: boolean }>
  'message-details'(chatId: string, id: string, field: 'activities'): Promise<{ status: string; title: string }[]>
  'message-details'(chatId: string, id: string, field: 'terminal'): Promise<string>
  'message-details'(chatId: string, id: string, field: 'task-log'): Promise<MessageCache & { terminal: string }>
  'message-images'(chatId: string, id: string): Promise<{ path: string; name: string; thumbnail?: string; sourcePath?: string }[]>
  'message-image-original'(chatId: string, id: string, reference: string): Promise<{ dataUrl?: string; unavailable?: string }>
  'message-image-copy'(chatId: string, id: string, reference: string): Promise<boolean>
  'chat-flow'(chatId: string, relay: boolean): Promise<Chat>
  'chat-order'(chatId: string, ids: string[]): Promise<Chat>
  'chat-role-settings'(chatId: string, roleId: string, input: ChatRoleSettings): Promise<Chat>
  'chat-session-reset'(chatId: string, roleId: string, expectedId?: string): Promise<WorkspaceSnapshot>
  'gemini-web-link'(chatId: string, roleId: string, url: string): Promise<string>
  'gemini-web-open-turn'(chatId: string, messageId: string): Promise<void>
  'gemini-web-clipboard-reply'(chatId: string, messageId: string): Promise<string>
  'gemini-web-reply'(chatId: string, messageId: string, reply: string): Promise<void>
  'voice-dictation'(action: 'start'): Promise<{ ok: boolean }>
  'queue-resume'(chatId: string, confirmed?: string): Promise<unknown>
  'queue-pause'(chatId: string): Promise<unknown>
  'queue-now'(chatId: string, id: string): Promise<unknown>
  'queue-remove'(chatId: string, id: string): Promise<unknown>
  'attachment-thumbnail'(chatId: string, fileId: string): Promise<string | null>
  'attachment-stage'(chatId: string, paths: string[]): Promise<Attachment[]>
  'attachment-remove'(chatId: string, fileId: string): Promise<Attachment[]>
  draft(chatId: string, text: string): Promise<unknown>
  read(chatId: string): Promise<unknown>
  pause(chatId: string): Promise<unknown>
  pick(kind: 'file' | 'files' | 'folder', initialPath?: string): Promise<string[]>
  image(chatId: string): Promise<Attachment[]>
  open(value: string, projectId: string, context: { chatId: string; messageId: string }): Promise<unknown>
  copy(text: string): Promise<void>
  send(input: { chatId: string; text: string; attachmentIds: string[]; rounds: number; autoStop: boolean;
    mode: 'queue' | 'interrupt'; resolveMentions?: true; summary?: boolean; roleIds?: string[] }): Promise<{ accepted?: boolean }>
  on(name: 'state', callback: (snapshot: WorkspaceSnapshot) => void): () => void
  on(name: 'ui-full-screen', callback: (fullScreen: boolean) => void): () => void
  on(name: 'terminal' | 'agent-terminal', callback: (event: TerminalEvent) => void): () => void
  on(name: 'message', callback: (event: MessageEvent) => void): () => void
}
export function actionError(error: unknown, fallback: string) {
  const detail = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
  return /[\u3400-\u9fff]/.test(detail) ? detail : fallback
}

declare global {
  interface Window {
    desk?: Desk
  }
}

export const desk = window.desk
