export type SendShortcut = 'enter' | 'ctrl-enter'

export const sendShortcutKey = 'ai_team_send_shortcut'

export function readSendShortcut(): SendShortcut {
  try { return localStorage.getItem(sendShortcutKey) === 'ctrl-enter' ? 'ctrl-enter' : 'enter' }
  catch { return 'enter' }
}
