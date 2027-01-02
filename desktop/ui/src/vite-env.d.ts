/// <reference types="vite/client" />
interface Window {
  deskResources: { open(): void; mount(trigger: HTMLButtonElement, getChat: () => string | undefined): (((() => void) & { refresh?: () => void }) | undefined) }
  deskMemory: { open(options: { projectId?: string; chatId?: string; messageId?: string; roleId?: string; tab?: string }): void }
}
