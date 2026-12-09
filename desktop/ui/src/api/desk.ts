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

interface Project {
  id: string
  name: string
}

export interface WorkspaceSnapshot {
  projects: Project[]
  chats: { id: string; projectId: string; title: string }[]
  settings: { theme: ThemePreference }
  appVersion: string
}

interface Desk {
  platform: 'darwin' | 'win32' | 'linux'
  snapshot(): Promise<WorkspaceSnapshot>
  'theme-set'(theme: ThemePreference): Promise<void>
  'ui-legacy'(): Promise<void>
  on(name: 'state', callback: (snapshot: WorkspaceSnapshot) => void): () => void
  on(name: 'ui-full-screen', callback: (fullScreen: boolean) => void): () => void
  on(name: 'terminal' | 'message' | 'agent-terminal' | 'quota' | 'voice-dictation', callback: (event: unknown) => void): () => void
}

declare global {
  interface Window {
    desk?: Desk
  }
}

export const desk = window.desk
