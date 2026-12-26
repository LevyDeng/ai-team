/// <reference types="vite/client" />
interface Window {
  deskMemory: { open(options: { projectId?: string; chatId?: string; messageId?: string; roleId?: string; tab?: string }): void }
}
