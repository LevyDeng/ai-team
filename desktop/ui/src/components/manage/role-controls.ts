import { attachModelMenu } from './model-menu'
// @ts-expect-error The shared UMD module is untyped; RoleControls describes the consumed API.
import chatSettings from '../../../../workbench/chat-settings.js'
import '../../../../workbench/model-picker.js'
import type { Chat, Role } from '@/api/desk'
import type { Location, ModelOffering, RoleSettings } from '@/api/management'

export type RoleConnection = Pick<RoleSettings, 'engine' | 'provider' | 'model' | 'baseUrl'>

interface RoleControls {
  deskChatSettings: {
    modelSyncPrompt(chats: Chat[], role: Role): string
    workflowSessionMode(workflow: Record<string, unknown> | undefined, embedded: boolean): 'chat' | 'run' | 'step'
    parseCursorModel(value?: string): { id: string; parameters: Map<string, string> }
    nativeCompactionRange(role: RoleConnection): [number, number] | null
    supportsCodexSpeed(role: RoleConnection): boolean
    supportsPersistent(role: RoleConnection & { locationId?: string }): boolean
    cacheTtlValues(role: RoleConnection): string[]
    openAiCacheFamily(role: RoleConnection): string
    supportsNativeFingerprint(engine: string, location?: Location): boolean
    probesModelEffort(engine: string): boolean
    supportsEffort(engine: string): boolean
    effortNeedsCatalog(engine: string, provider: string): boolean
    modelOffering(models: ModelOffering[], model: string): ModelOffering | undefined
  }
  createModelPicker(host: HTMLElement, options: {
    menuFactory?: typeof attachModelMenu
    scope?: 'chat' | 'role'
    value: string
    load: (force: boolean, model: string) => Promise<{ models: ModelOffering[]; cached?: boolean; updatedAt: number; warning?: string }>
    loadOnOpen?: boolean
    reloadOnModelChange?: () => boolean
    cursor?: { active: () => boolean; effort: HTMLSelectElement; inherit?: () => string | undefined }
    onCatalog?: (catalog: ModelOffering[]) => void
  }): { update(force?: boolean): Promise<void>; value(): string; reset(): void; destroy(): void }
}

const shared = window as Window & typeof globalThis & RoleControls
export const roleRules: RoleControls['deskChatSettings'] = chatSettings
shared.deskChatSettings = roleRules
export function createModelPicker(host: HTMLElement, options: Parameters<RoleControls['createModelPicker']>[1]) {
  const picker = shared.createModelPicker(host, { ...options, menuFactory: (input, choose, open) => attachModelMenu(input, choose, open, options.scope) })
  const refresh = host.querySelector<HTMLButtonElement>('.model-picker-refresh')
  if (refresh) refresh.title = '刷新模型列表'
  return picker
}
