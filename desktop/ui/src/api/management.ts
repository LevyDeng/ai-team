import type { Role } from './desk'

export interface Portrait { id: string; name?: string; src: string }
export interface RoleSettings extends Role {
  description?: string; persona?: string; examples?: string; defaultDuty?: string
  provider?: string; locationId?: string; permission?: string; proxyMode?: string
  executable?: string; baseUrl?: string; hasKey?: boolean; hasSlackKey?: boolean; avatarId?: string; avatar?: number
  codexLoginSource?: string; codexDesktopTools?: boolean; allowLocationTools?: boolean
  nativeCompactTokens?: number; promptCacheTtl?: string; codexSpeed?: string
  slackChannel?: string; acpArgs?: string[]; acpEnv?: Record<string, string>
}
export interface LoginResult {
  projectId?: string; terminalId?: string; vpsConfigured?: boolean; slackConnected?: boolean
  loginSource?: string; desktopOpened?: boolean
}
export interface ProxySettings { mode: string; url?: string }
export interface TunnelSettings { remotePort: number; enabled: boolean; autoStart: boolean; syncRemoteEnv: boolean }
export interface Location {
  id: string; name: string; type: string; os?: string; host?: string; port?: number; username?: string
  keyPath?: string; managed?: boolean; control?: string; mcpUrl?: string; proxy?: ProxySettings; mcpTunnel?: TunnelSettings
}
export type LocationDraft = Omit<Location, 'id' | 'type'> & { id?: string; passphrase?: string; mcpToken?: string }
export interface TunnelStatus {
  state: string; remotePort?: number; error?: string; syncedRemoteEnv?: boolean; remoteEnvPath?: string
  directoryRequests?: { directory: string; access: string; status: string }[]
  commandRequests?: { directory: string; count: number; status: string }[]
}
export interface Skill {
  id: string; name: string; command: string; enabled?: boolean; source?: string; sourceLabel?: string; locationName?: string
  folder?: string; description?: string; kind?: string; provider?: string; baseUrl?: string
  model?: string; proxyMode?: string; hasKey?: boolean; ready?: boolean; instructions?: string
  userInvocable?: boolean; modelInvocable?: boolean
}
export interface SkillSource {
  id: string; label: string; enabled: boolean; locationId: string; prefix: string
  defaultPrefix: string; directory: string; count: number; error?: string; skills?: { name: string; command: string }[]
}
export interface CliRow {
  engine: string; installed: string; latest: string; usingManaged: number; available: boolean
  pending?: string; status?: string; blockers?: string[]; roleCount?: number; external?: number; error?: string
  disabled?: boolean; autoInstall?: boolean; canAutoInstall?: boolean; backgroundDownload?: boolean
}
export interface PhoneKeyState {
  id: string; expiresAt: number; expiring: boolean; reminderDismissed: boolean
}

export interface PhoneState {
  running: boolean; port: number; preferredPort: number; displayAddress: string; lanUrl: string; publicUrl?: string; connectedCount?: number
  addresses: { address: string; name: string }[]; remoteTunnelSupported: boolean; remoteEnabled: boolean
  publicBaseUrl: string; remoteLocationId: string; allowSensitiveRemote: boolean
  remoteTunnel: { ready?: boolean; activeLocationName?: string; candidates: { id: string; name: string; state?: string }[] }
  pairing?: { qr: string; url: string; token?: string; expiresAt: number } | null
  defaultDeviceDays: number
  expiryPreferences?: { enabled: boolean; days: number }
  devices: (PhoneKeyState & { name: string; online: boolean; expired?: boolean; lastSeenAt?: number; lastIp?: string })[]
}

export interface ModelOffering {
  id: string; label?: string; efforts?: string[]; defaultEffort?: string; isDefault?: boolean; resolvedModel?: string
  parameters?: { id: string; category?: string; values: string[]; defaultValue?: string }[]
}
export interface RoleCatalogDraft {
  id?: string; engine: string; provider: string; locationId: string; executable: string
  apiKey: string; clearApiKey: boolean; baseUrl: string; proxyMode: string; codexLoginSource: string
  acpArgs?: string[]; acpEnv?: Record<string, string>
}

export interface ManagementDesk {
  models(input: RoleCatalogDraft | RoleSettings, options: { force?: boolean; model?: string }): Promise<{
    models: ModelOffering[]; cached?: boolean; updatedAt: number; warning?: string
  }>
  'agent-info'(role: Pick<RoleCatalogDraft, 'engine' | 'locationId' | 'executable' | 'acpArgs' | 'acpEnv'>): Promise<{
    available?: boolean; executable?: string; version?: string; installed?: boolean; managed?: boolean; error?: string
  }>
  'agent-guide'(engine: string, preset?: string): Promise<void>
  'agent-install'(engine: string): Promise<{ executable?: string; version?: string }>
  'model-fingerprint'(roleId: string): Promise<{
    verdict: string; closest?: string; family?: string; referenceAvailable?: boolean; requestedModel: string
    valid: number; total: number; bankSize: number; failure?: string
  }>
  'role-save'(value: Omit<RoleSettings, 'id'> & { id?: string; apiKey?: string; slackToken?: string; clearApiKey?: boolean },
    options?: { syncModel?: boolean }): Promise<RoleSettings>
  'role-enabled'(id: string, enabled: boolean): Promise<RoleSettings>
  'role-clone'(id: string): Promise<RoleSettings>
  'role-delete'(id: string): Promise<void>
  'role-login'(id: string): Promise<LoginResult | void>
  'gemini-web-open'(chatId?: string, roleId?: string): Promise<void>
  'avatar-list'(): Promise<{ presets: Portrait[]; uploads: Portrait[] }>
  'avatar-upload'(): Promise<Portrait | null>
  'skill-get'(id: string): Promise<Skill>
  'skill-models'(value: { id?: string; provider: string; baseUrl?: string; proxyMode?: string; apiKey?: string; clearKey?: boolean }, options?: { force?: boolean }): Promise<{
    models: { id: string; label?: string }[]; cached?: boolean; warning?: string; autoModel?: string
  }>
  'skill-save'(value: Omit<Skill, 'id'> & { id?: string; apiKey?: string; clearKey?: boolean }): Promise<Skill>
  'skill-enabled'(id: string, enabled: boolean): Promise<boolean>
  'skill-delete'(id: string): Promise<void>
  'skill-sources-save'(choices: Record<string, Pick<SkillSource, 'enabled' | 'locationId' | 'prefix' | 'directory'>>): Promise<SkillSource[]>
  'location-save'(value: LocationDraft): Promise<Location>
  'location-proxy-save'(id: string, value: ProxySettings): Promise<Location>
  'location-test'(id: string): Promise<string>
  'location-setup-ssh-key'(value: LocationDraft, password?: string): Promise<{ needsPassword: true } | { location: Location }>
  'location-delete'(id: string): Promise<void>
  'location-mcp-start'(id: string): Promise<unknown>
  'location-mcp-stop'(id: string): Promise<unknown>
  'location-mcp-revoke-directories'(id: string): Promise<unknown>
  'location-mcp-revoke-commands'(id: string): Promise<unknown>
  'cli-update-check'(engine?: string): Promise<unknown>
  'cli-update-install'(engine?: string): Promise<unknown>
  'cli-update-preference'(key: 'reminders' | 'autoCheck' | 'autoInstall', value: boolean, engine?: string): Promise<unknown>
  'phone-status'(): Promise<PhoneState>
  'phone-start'(value: { displayAddress: string; port: number }): Promise<PhoneState>
  'phone-stop'(): Promise<PhoneState>
  'phone-pair'(value: { mode: 'lan' | 'public'; address?: string; baseUrl?: string }): Promise<PhoneState>
  'phone-settings'(value: Partial<Pick<PhoneState, 'remoteEnabled' | 'remoteLocationId' | 'publicBaseUrl' | 'allowSensitiveRemote'>>): Promise<PhoneState>
  'phone-key-create'(options: { name: string; days: number }): Promise<{ id: string; key: string; expiresAt: number }>
  'phone-key-renew'(id: string, days: number): Promise<PhoneState>
  'phone-expiry-preferences'(value: { enabled: boolean; days: number }): Promise<{ enabled: boolean; days: number }>
  'phone-expiry-dismiss'(reminders: Pick<PhoneKeyState, 'id' | 'expiresAt'>[]): Promise<void>
  'phone-revoke'(id: string): Promise<PhoneState>
}
