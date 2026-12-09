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

export interface Project { id: string; name: string; roleIds: string[] }
export interface Role { id: string; name: string; enabled?: boolean; avatarUrl?: string; model?: string; effort?: string }
export interface Attachment { id: string; name?: string; path: string }
export interface Chat {
  id: string; projectId: string; name: string; roleIds: string[]; updatedAt: number
  draft?: string; draftAttachments?: Attachment[]; lastMessage?: { text?: string }; unread?: boolean
  workflow?: object; disbandedAt?: number; maxRounds?: number; autoStop?: boolean; queuePaused?: boolean; relayReplies?: boolean; historyVersion?: number
  inputQueue?: { id: string; state?: string; value: { text?: string } }[]
  roleSettings?: Record<string, { model?: string; effort?: string }>
}
export interface Message {
  id: string; kind: 'assistant' | 'user' | 'system' | 'skill'; text?: string; at: number; status?: string
  roleId?: string; roleName?: string; model?: string; note?: string; activityCount?: number
  taskOutputOnly?: boolean; attachments?: Attachment[]; imagePaths?: string[]
}
export interface MessageEvent { chatId: string; message?: Message; atEnd?: boolean }
export interface ImportSession {
  engine: string; sessionId: string; filePath: string; title: string; updatedAt: number; alreadyImported?: boolean
}
export interface ImportProject {
  key: string; cwd: string; name: string; existingMatches?: Project[]; sessions: ImportSession[]
}
export interface WorkspaceSnapshot {
  projects: Project[]
  chats: Chat[]
  roles: Role[]
  locations: { id: string; name: string; type: string; os?: string }[]
  skills: { id: string; name: string; command: string; enabled?: boolean }[]
  running: Record<string, { roleId: string; round: number; rounds: number; stopping?: boolean }>
  inputBusy: Record<string, boolean>
  forceStops: Record<string, { id: string; unconfirmed?: boolean }>
  settings: { theme: ThemePreference; lastProjectId?: string }
  appVersion: string
}
interface Desk {
  platform: 'darwin' | 'win32' | 'linux'
  snapshot(): Promise<WorkspaceSnapshot>
  'theme-set'(theme: ThemePreference): Promise<void>
  'ui-legacy'(): Promise<void>
  'project-select'(id: string): Promise<number>
  'project-import-scan'(input: { locationId: string; engines: string[]; codexHome: string; claudeDir: string }): Promise<{ projects: ImportProject[] }>
  'project-import-run'(input: { locationId: string; codexHome: string; claudeDir: string; projects: { cwd: string; name: string; mergeProjectId: string; sessions: ImportSession[] }[] }): Promise<{ projectIds?: string[] }>
  'chat-add'(input: { projectId: string; name: string; roleIds: string[] }): Promise<Chat>
  'chat-messages'(id: string, cursor?: { before: string }): Promise<{ messages: Message[]; older: boolean }>
  'message-details'(chatId: string, id: string, field: 'activities'): Promise<{ status: string; title: string }[]>
  'message-details'(chatId: string, id: string, field: 'terminal'): Promise<string>
  'message-images'(chatId: string, id: string): Promise<{ path: string; name: string; thumbnail?: string }[]>
  'chat-flow'(chatId: string, relay: boolean): Promise<Chat>
  'chat-order'(chatId: string, ids: string[]): Promise<Chat>
  'chat-role-settings'(chatId: string, roleId: string, input: { model: string; effort: string }): Promise<Chat>
  'voice-dictation'(action: 'start'): Promise<{ ok: boolean }>
  'queue-resume'(chatId: string, confirmed?: string): Promise<unknown>
  'queue-pause'(chatId: string): Promise<unknown>
  'queue-now'(chatId: string, id: string): Promise<unknown>
  'queue-remove'(chatId: string, id: string): Promise<unknown>
  'attachment-stage'(chatId: string, paths: string[]): Promise<Attachment[]>
  'attachment-remove'(chatId: string, fileId: string): Promise<Attachment[]>
  draft(chatId: string, text: string): Promise<unknown>
  read(chatId: string): Promise<unknown>
  pause(chatId: string): Promise<unknown>
  pick(kind: 'files'): Promise<string[]>
  image(chatId: string): Promise<Attachment[]>
  open(value: string, projectId: string, context: { chatId: string; messageId: string }): Promise<unknown>
  copy(text: string): Promise<void>
  send(input: { chatId: string; text: string; attachmentIds: string[]; rounds: number; autoStop: boolean;
    mode: 'queue' | 'interrupt'; resolveMentions: true }): Promise<{ accepted?: boolean }>
  on(name: 'state', callback: (snapshot: WorkspaceSnapshot) => void): () => void
  on(name: 'ui-full-screen', callback: (fullScreen: boolean) => void): () => void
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
