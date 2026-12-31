import { ImageViewer } from './image-viewer'
import { createPortal, flushSync } from 'react-dom'
import { SelectionTools } from './selection-tools'
import { formats, markdownEdit, wrapMarkdown } from './markdown-edit'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Bold, Check, CircleAlert, Code, CodeXml, FileCode2, Italic, Link, ListChecks, LoaderCircle, Minus, MoreHorizontal, Pause, Play, Plus, SlidersHorizontal, AtSign, Camera, Clock, ChevronDown, File, Maximize2, Mic, Minimize2, Paperclip, Send, Sparkles, Square, X } from 'lucide-react'
import { actionError, desk, type Attachment, type Chat, type PlanStep, type Project, type Role, type TerminalInfo, type WorkspaceSnapshot } from '@/api/desk'
import type { ModelOffering, Skill } from '@/api/management'
import { DropdownMenu } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useMobileLayout } from '@/components/mobile-view'
import { attachModelMenu } from '@/components/manage/model-menu'
import { roleRules } from '@/components/manage/role-controls'
import type { SendShortcut } from '@/lib/send-shortcut'
import { CacheExpiryRing } from './cache-usage'
import { formatSchedule, ScheduledMessages, SchedulePicker, type ScheduledTask } from './message-schedule'
import '../../../../workbench/mentions.js'
import './composer-parity.css'

type ChatDesk = NonNullable<typeof desk>
type SendValue = Parameters<ChatDesk['send']>[0]
type QueueEntry = {
  id: string; state?: string; value: {
    text?: string; roleIds?: string[]; files?: Attachment[]; roleSettings?: Record<string, { model?: string }>; persistentRoleId?: string
  }
}
type ComposerChat = Omit<Chat, 'inputQueue'> & { scheduledTasks?: ScheduledTask[]; queueReason?: string; queueError?: string; inputQueue?: QueueEntry[] }
type ComposerApi = ChatDesk & {
  'queue-move'(chatId: string, id: string, direction: number): Promise<void>
  'queue-restore'(chatId: string, id: string): Promise<{ text: string; attachments: Attachment[] }>
  'schedule-message'(value: Omit<SendValue, 'resolveMentions'> & { roleIds: string[] }, at: number): Promise<{ accepted?: boolean }>
  'schedule-edit'(chatId: string, id: string, at: number | null): Promise<void>
  'force-stop'(chatId: string, target: string): Promise<void>
}
type AgentTerminal = TerminalInfo & { steerReady?: boolean; taskState?: string }
type MentionRole = Role & { guest?: boolean; mentionAllowed?: boolean }
type BrowserSpeechResult = { isFinal: boolean; 0?: { transcript?: string } }
interface BrowserSpeechRecognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  maxAlternatives: number
  onstart: (() => void) | null
  onresult: ((event: { results: ArrayLike<BrowserSpeechResult> }) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}
type SpeechRecognitionCtor = new () => BrowserSpeechRecognition

const formatIcons = { b: Bold, i: Italic, e: Code, C: CodeXml, k: Link }

const mentions = (window as Window & typeof globalThis & { deskMentions: {
  choices(roles: MentionRole[]): Array<MentionRole & { label: string }>
  projectGuestIds(chat: Chat, project?: Project): string[]
  resolve(text: string, roles: MentionRole[], defaults?: string[]): {
    roleIds: string[]; explicit: boolean; content: string; blockedGuestIds?: string[]; disabledRoleIds?: string[]
  }
} }).deskMentions
const composerApi = desk as ComposerApi | undefined
const drafts = new Map<string, string>()
export const readComposerDraft = (chat: Chat) => drafts.get(chat.id) ?? chat.draft ?? ''
const draftWrites = new Map<string, Promise<unknown>>()
// Keep the send lock and its eventual error available across chat switches.
const mobileSends = new Map<string, Promise<string | undefined>>()
const unsavedDrafts = new Set<string>()
const draftOwners = new Map<string, symbol>()
const draftSchedules = new Map<string, number>()

const VOICE_AUTO_SEND_KEY = 'ai_team_voice_auto_send'
const externalConversationEngines = new Set(['gemini-web', 'slack-chat', 'zcode'])
export const supportsQuickModel = (engine?: string) => !externalConversationEngines.has(engine || '')
const defaultEfforts = ['low', 'medium', 'high', 'xhigh']
const effortLabels: Record<string, string> = {
  none: '关闭推理',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  'extra-high': '很高',
  max: '最高',
  ultra: '超高',
}

const discussionLabels: Record<string, string> = {
  complete: 'AI 判断讨论已收敛，提前结束',
  needs_user: '讨论已暂停：需要你的信息或决定',
  unconfirmed: '结束判定不完整，已停止自动追加',
  limit: '已达到轮数上限，是否继续由你决定',
  paused: '讨论已手动结束',
  failed: '角色调用失败，后续发言已停止',
  moderator_failed: '主持人协调未完成，已停止自动追加',
  moderator_budget: '主持人压缩达到本次任务上限，已暂停以控制消耗',
  answered: '已完成本次作答',
  summary: '总结已完成',
}

const queueReasons: Record<string, string> = {
  restart: '工作台已重开，确认后继续发送。', manual: '已手动暂停队列。', failed: '当前任务失败，后续消息已保留。',
  needs_user: '当前任务需要你的信息或决定。', unconfirmed: '讨论结束状态未确认，请检查回复后继续。',
  moderator_failed: '主持人调用失败，请检查后继续。', moderator_budget: '主持人已达到调用上限，请检查后继续。',
  paused: '当前任务已结束，待发消息已保留。', blocked: '消息暂未发送，请处理问题后继续。',
  interrupt_timeout: '尚未确认任务已停止，队列已暂停。请检查任务输出后继续。',
  stop_unconfirmed: '任务尚未确认停止。请检查任务输出和进程后再继续队列。',
  terminal_ended: '交互终端已结束，请检查后继续。',
}

// Preload's onFiles binds window listeners once without returning an unsubscribe handle.
// Register a single module-level bridge and delegate to the currently active composer.
let filesHookInstalled = false
let activeFileDropHandler: { onDrop: (paths: string[]) => void; onDrag: (dragging: boolean) => void } | null = null
function registerFileDropHandler(handler: { onDrop: (paths: string[]) => void; onDrag: (dragging: boolean) => void }) {
  activeFileDropHandler = handler
  if (!filesHookInstalled && desk?.onFiles && !desk.isMobileWeb) {
    filesHookInstalled = true
    desk.onFiles(
      (paths) => activeFileDropHandler?.onDrop(paths),
      (dragging) => activeFileDropHandler?.onDrag(dragging),
    )
  }
  return () => {
    if (activeFileDropHandler === handler) activeFileDropHandler = null
  }
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  const win = window as Window & { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor }
  return win.SpeechRecognition || win.webkitSpeechRecognition
}

function loadVoiceAutoSend(): boolean {
  try { return localStorage.getItem(VOICE_AUTO_SEND_KEY) === '1' }
  catch { return false }
}

function saveVoiceAutoSend(enabled: boolean) {
  try { localStorage.setItem(VOICE_AUTO_SEND_KEY, enabled ? '1' : '0') }
  catch {}
}

function mergeVoiceText(prefix: string, spoken: string): string {
  const a = String(prefix || '')
  const b = String(spoken || '').trim()
  if (!b) return a
  if (!a.trim()) return b
  const needsSpace = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)
  const endsWithSpace = /\s$/.test(a)
  return a + (endsWithSpace ? '' : needsSpace ? ' ' : '') + b
}

function isMentionBoundary(character?: string): boolean {
  return !character || /\s/u.test(character) || '([{，,:：;；。！？!?"'.includes(character)
}

function stripInlineCodeForMentions(text: string): string {
  return text.replace(/(`+)[\s\S]*?\1/g, (match) => ' '.repeat(match.length))
}

function findActiveMention(value: string, caret: number): { start: number; end: number; query: string } | null {
  const start = value.lastIndexOf('@', caret - 1)
  if (start < 0 || !isMentionBoundary(value[start - 1])) return null
  if (stripInlineCodeForMentions(value)[start] !== '@') return null
  const query = value.slice(start + 1, caret)
  if (query.length > 60 || /[\r\n]/.test(query)) return null
  return { start, end: caret, query }
}

function findActiveSlash(value: string, caret: number): { start: number; end: number; query: string } | null {
  const match = /^\s*\/([^\s/]*)$/.exec(value.slice(0, caret))
  if (!match) return null
  return { start: 0, end: caret, query: match[1] }
}

function decodeLocalFilePath(raw: string): string {
  const trimmed = raw.trim()
  if (!/^file:/i.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    let decoded = decodeURIComponent(parsed.pathname)
    if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1)
    return decoded
  } catch {
    return trimmed
  }
}

function looksLikeAbsoluteLocalPath(value: string, snapshot: WorkspaceSnapshot): boolean {
  const text = value.trim()
  if (!text) return false
  if (/^[A-Za-z]:[\\/]/.test(text)) return true
  const localLoc = snapshot.locations.find((item) => item.id === 'local')
  if (localLoc && localLoc.os !== 'windows' && text.startsWith('/')) return true
  return false
}

function shortFileName(filePath: string): string {
  const cleaned = filePath.trim().replace(/[\\/]+$/, '')
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] || cleaned
}

function persistDraft(chatId: string, value: string) {
  const pending = draftWrites.get(chatId)
  const write = () => desk?.draft(chatId, value)
  const next = pending ? pending.then(write, write) : Promise.resolve(write())
  draftWrites.set(chatId, next)
  const cleanup = () => { if (draftWrites.get(chatId) === next) draftWrites.delete(chatId) }
  void next.then(cleanup, cleanup)
  return next
}

export function Composer({ chat, snapshot, shortcut, changeShortcut, restoreRequest, quoteRequest }: {
  chat: ComposerChat; snapshot: WorkspaceSnapshot; shortcut: SendShortcut; changeShortcut: (mode: SendShortcut) => void
  restoreRequest?: { messageId: string; sequence: number }
  quoteRequest?: { path: string; messageId?: string; sequence: number }
}) {
  const modifiedSend = shortcut === 'ctrl-enter'
  const modifier = desk?.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  const shortcutLabel = modifiedSend ? modifier + ' + Enter 发送，Enter 换行' : 'Enter 发送，Shift + Enter 换行'
  const shortcutHint = modifiedSend ? '点击切换为：Enter 发送，Shift + Enter 换行' : '点击切换为：Enter 换行，' + modifier + ' + Enter 发送'
  const [text, setText] = useState(() => drafts.get(chat.id) ?? chat.draft ?? '')
  const [rounds, setRounds] = useState(chat.maxRounds ?? 1)
  const [autoStop, setAutoStop] = useState(chat.autoStop ?? true)
  const [working, setWorking] = useState(false)
  const [mobileSend, setMobileSend] = useState(() => mobileSends.get(chat.id))
  const sending = !!mobileSend
  const busy = working || sending
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dragging, setDragging] = useState(false)
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number; query: string } | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [slashRange, setSlashRange] = useState<{ start: number; end: number; query: string } | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [markdown, setMarkdown] = useState(() => localStorage.getItem('composer.markdown') !== 'off')
  const [queueOpen, setQueueOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [strategyExpanded, setStrategyExpanded] = useState(false)
  const [mobileStrategyOpen, setMobileStrategyOpen] = useState(false)
  const [mobileKeyboard, setMobileKeyboard] = useState(() => document.documentElement.hasAttribute('data-mobile-keyboard'))
  const mobileComposer = useMobileLayout()
  const [scheduledAt, setScheduledAt] = useState(() => draftSchedules.get(chat.id))
  const [schedulePicker, setSchedulePicker] = useState<{ task?: ScheduledTask }>()
  const [agentTerminals, setAgentTerminals] = useState<AgentTerminal[]>([])
  const [catalog, setCatalog] = useState<ModelOffering[]>([])

  // Voice dictation state (Windows native Win+H, macOS Dictation, or browser Web Speech API).
  const [voiceMode, setVoiceMode] = useState<'none' | 'windows' | 'mac' | 'web'>(() => (
    desk?.isMobileWeb ? 'web' : 'none'
  ))
  const [voiceListening, setVoiceListening] = useState(false)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState('')
  const [voiceAutoSend, setVoiceAutoSend] = useState(loadVoiceAutoSend)
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null)
  const voiceManualStopRef = useRef(false)
  const voiceStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voiceAutoSendRef = useRef(voiceAutoSend)
  voiceAutoSendRef.current = voiceAutoSend
  const voiceModeRef = useRef(voiceMode)
  voiceModeRef.current = voiceMode
  const voiceListeningRef = useRef(voiceListening)
  voiceListeningRef.current = voiceListening
  const textRef = useRef(text)
  textRef.current = text

  const strategyId = useId()
  const modelInput = useRef<HTMLInputElement>(null)
  const quickMenu = useRef<ReturnType<typeof attachModelMenu> | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const mobileDraftInput = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!mobileComposer) return
    const root = document.documentElement
    const sync = () => {
      const open = root.hasAttribute('data-mobile-keyboard')
      setMobileKeyboard(open)
      if (open) {
        setStrategyExpanded(false)
        setQueueOpen(false)
      }
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['data-mobile-keyboard'] })
    return () => observer.disconnect()
  }, [mobileComposer])

  useLayoutEffect(() => {
    const node = input.current
    if (!node) return
    if (mobileComposer && !expanded) {
      node.style.height = 'auto'
      const next = Math.min(120, Math.max(38, node.scrollHeight))
      node.style.height = next + 'px'
      node.style.setProperty('--fade-top', node.scrollTop > 1 ? '15px' : '0px')
      node.style.setProperty('--fade-bottom', node.scrollHeight - node.clientHeight - node.scrollTop > 1 ? '15px' : '0px')
    } else {
      node.style.height = ''
    }
  }, [mobileComposer, expanded, text, sending])
  const request = useRef(false)
  const dirty = useRef(unsavedDrafts.has(chat.id))
  const draftRevision = useRef(0)
  const markDraftClean = (value: string) => {
    if (drafts.get(chat.id) !== value) return
    dirty.current = false
    unsavedDrafts.delete(chat.id)
  }
  const running = snapshot.running[chat.id]
  const inputBusy = snapshot.inputBusy[chat.id]
  const forceStop = snapshot.forceStops[chat.id] as ({ id: string; unconfirmed?: boolean; stopping?: boolean; terminal?: boolean }) | undefined
  const workflowBusy = chat.workflowRuns?.some(run => ['queued', 'running'].includes(run.status) ||
    (run.type === 'goal' && ['paused', 'needs_check', 'unavailable'].includes(run.status)))
  const project = snapshot.projects.find(item => item.id === chat.projectId)
  const guestIds = mentions.projectGuestIds(chat, project)
  const mentionRoles = [...chat.roleIds, ...guestIds].flatMap(id => snapshot.roles.flatMap(role => role.id === id ? [{
    ...role, guest: guestIds.includes(id), mentionAllowed: !guestIds.includes(id) || project?.allowGuestMentions !== false,
  }] : []))
  const roster = chat.roleIds.flatMap((id) => snapshot.roles.filter((role) => role.id === id))
  const files = chat.draftAttachments ?? []
  const single = roster.length === 1 ? roster[0] : undefined
  const roleSettings = single && chat.roleSettings?.[single.id]
  const [model, setModel] = useState(roleSettings?.model || '')
  const [effort, setEffort] = useState(roleSettings?.effort || '')
  const [persistentKey, setPersistentKey] = useState('')
  const showQuickModel = Boolean(single && supportsQuickModel(single.engine))
  const showQuickEffort = Boolean(showQuickModel && single && roleRules.supportsEffort(single.engine || ''))
  const relayMode = chat.relayReplies !== false

  function showBriefNotice(message: string, durationMs = 3000) {
    setNotice(message)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    if (message && durationMs > 0) {
      noticeTimerRef.current = setTimeout(() => setNotice(''), durationMs)
    }
  }

  function showVoiceStatus(message: string, clearAfterMs = 0) {
    setVoiceStatus(message)
    if (voiceStatusTimerRef.current) clearTimeout(voiceStatusTimerRef.current)
    if (message && clearAfterMs > 0) {
      voiceStatusTimerRef.current = setTimeout(() => {
        if (!voiceListeningRef.current) setVoiceStatus('')
      }, clearAfterMs)
    }
  }

  // Sync discussion settings from snapshot updates.
  useEffect(() => {
    setRounds(chat.maxRounds ?? 1)
    setAutoStop(chat.autoStop ?? true)
  }, [chat.id, chat.maxRounds, chat.autoStop])

  // The participant dialog can save overrides while the composer remains mounted.
  // Do not send an obsolete quick choice back over a newly saved setting.
  useEffect(() => {
    setModel(roleSettings?.model || '')
    setEffort(roleSettings?.effort || '')
  }, [single?.id, roleSettings?.model, roleSettings?.effort])

  useEffect(() => {
    const field = modelInput.current
    if (!field) return
    const menu = attachModelMenu(field, id => {
      setModel(id)
      field.value = id
      field.blur()
    })
    quickMenu.current = menu
    return () => { menu.destroy(); quickMenu.current = null }
  }, [single?.id, showQuickModel])
  useEffect(() => { quickMenu.current?.update(catalog) }, [catalog, single?.id, showQuickModel])

  // Load cached/catalog models for quick model & effort controls in single-role chat.
  useEffect(() => {
    if (!desk || !single || !showQuickModel) {
      setCatalog([])
      return
    }
    let active = true
    void desk.models(single, { force: false, model: roleSettings?.model || single.model }).then((result) => {
      if (active) setCatalog(result.models || [])
    }).catch(() => {
      if (active) setCatalog([])
    })
    return () => { active = false }
  }, [single?.id, single?.engine, single?.provider, single?.model, showQuickModel])

  // Track interactive agent terminals to enable Codex steer ("插话").
  useEffect(() => {
    if (!desk || chat.disbandedAt || chat.workflow) {
      setAgentTerminals([])
      return
    }
    let active = true
    void desk['agent-terminals']().then((list) => {
      if (active) setAgentTerminals((list || []) as AgentTerminal[])
    }).catch(() => {})
    const unsubscribe = desk.on('agent-terminal', (event) => {
      if (event.type === 'state') {
        const info = event.info as AgentTerminal
        setAgentTerminals((current) => {
          const next = current.filter((item) => item.id !== info.id)
          if (info.state !== 'ended') next.push(info)
          return next
        })
      } else if (event.type === 'closed') {
        setAgentTerminals((current) => current.filter((item) => item.id !== event.id))
      }
    })
    return () => { active = false; unsubscribe() }
  }, [chat.id, chat.disbandedAt, chat.workflow])

  // Register drag-and-drop file attachment handling while this chat accepts input.
  useEffect(() => {
    if (!desk || desk.isMobileWeb || chat.disbandedAt || chat.workflow) return
    const unregister = registerFileDropHandler({
      onDrag: (over) => setDragging(over),
      onDrop: (paths) => {
        setDragging(false)
        if (!paths.length) return
        void act(() => desk!['attachment-stage'](chat.id, paths), '无法添加拖入的附件。')
      },
    })
    return () => {
      setDragging(false)
      unregister()
    }
  }, [chat.id, chat.disbandedAt, chat.workflow])

  // Detect desktop voice dictation capabilities and subscribe to Windows dictation status events.
  useEffect(() => {
    if (!desk) return
    if (desk.isMobileWeb) {
      setVoiceMode('web')
      return discardWebListening
    }
    let active = true
    const unsubscribe = desk.on('voice-dictation', (state) => {
      if (!active || voiceModeRef.current !== 'windows') return
      const open = Boolean(state?.open)
      setVoiceListening(open)
      if (!open) showVoiceStatus('')
    })
    if (typeof desk['voice-dictation'] === 'function') {
      void desk['voice-dictation']('info').then((info) => {
        if (!active) return
        if (info?.supported && info.mode === 'mac') {
          setVoiceMode('mac')
        } else if (info?.supported) {
          setVoiceMode('windows')
          if (info.open) setVoiceListening(true)
        } else if (getSpeechRecognitionCtor()) {
          setVoiceMode('web')
        } else {
          setVoiceMode('none')
        }
      }).catch(() => {
        if (active) setVoiceMode(getSpeechRecognitionCtor() ? 'web' : 'none')
      })
    } else {
      setVoiceMode(getSpeechRecognitionCtor() ? 'web' : 'none')
    }
    return () => {
      active = false
      unsubscribe()
      if (recognitionRef.current) {
        voiceManualStopRef.current = true
        try { recognitionRef.current.stop() } catch {}
        recognitionRef.current = null
      }
      if (voiceStatusTimerRef.current) clearTimeout(voiceStatusTimerRef.current)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  // Poll Windows voice typing floating bar status while listening.
  useEffect(() => {
    if (!desk || voiceMode !== 'windows' || !voiceListening) return
    const api = desk
    let active = true
    const poll = setInterval(() => {
      if (!active || voiceBusy) return
      void api['voice-dictation']('status').then((res) => {
        if (active && !res?.open && voiceListeningRef.current) {
          setVoiceListening(false)
          showVoiceStatus('')
        }
      }).catch(() => {})
    }, 2500)
    return () => { active = false; clearInterval(poll) }
  }, [voiceMode, voiceListening, voiceBusy])

  useEffect(() => {
    const owner = Symbol()
    draftOwners.set(chat.id, owner)
    const clearCacheWhenInactive = () => {
      if (!draftOwners.has(chat.id) && !unsavedDrafts.has(chat.id)) drafts.delete(chat.id)
    }
    const revision = draftRevision.current
    if (mobileSend) {
      // The user switched away and back before the phone received its acknowledgement.
      void mobileSend.then(error => {
        if (draftOwners.get(chat.id) !== owner) return
        dirty.current = unsavedDrafts.has(chat.id)
        setText(readComposerDraft(chat))
        setScheduledAt(draftSchedules.get(chat.id))
        if (error) setError(error)
        setMobileSend(undefined)
      })
    } else if (desk && !dirty.current) void desk.snapshot().then(snapshot => {
      // Saving a draft does not emit a snapshot. Fetch cross-device edits on return.
      if (draftOwners.get(chat.id) !== owner || dirty.current || draftRevision.current !== revision) return
      const current = snapshot.chats.find(item => item.id === chat.id)
      if (!current) return
      const value = current.draft ?? ''
      drafts.set(chat.id, value)
      setText(value)
    }).catch(() => {})
    return () => {
      if (draftOwners.get(chat.id) !== owner) return
      draftOwners.delete(chat.id)
      if (timer.current !== null) clearTimeout(timer.current)
      if (mobileSends.has(chat.id)) return
      if (dirty.current) {
        const value = drafts.get(chat.id) ?? ''
        void persistDraft(chat.id, value).then(() => {
          if (!draftOwners.has(chat.id)) markDraftClean(value)
          clearCacheWhenInactive()
        }).catch(() => {})
      } else clearCacheWhenInactive()
    }
  }, [chat.id])

  useEffect(() => {
    const target = window as Window & { saveDraftNow?: () => Promise<unknown> }
    const saveDraft = async () => {
      if (mobileSends.has(chat.id)) return mobileSends.get(chat.id)
      if (!dirty.current) return draftWrites.get(chat.id)
      if (timer.current !== null) clearTimeout(timer.current)
      const value = drafts.get(chat.id) ?? ''
      await persistDraft(chat.id, value)
      markDraftClean(value)
    }
    target.saveDraftNow = saveDraft
    return () => { if (target.saveDraftNow === saveDraft) delete target.saveDraftNow }
  }, [chat.id])

  function edit(value: string) {
    setText(value)
    draftRevision.current++
    dirty.current = true
    unsavedDrafts.add(chat.id)
    drafts.set(chat.id, value)
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void persistDraft(chat.id, value).then(() => {
        markDraftClean(value)
      }).catch(() => setError('草稿保存失败，文字仍保留在输入框。'))
    }, 300)
  }

  async function act(action: () => Promise<unknown>, fallback: string) {
    if (request.current || mobileSends.has(chat.id)) return
    request.current = true
    setWorking(true)
    setError('')
    try { await action() }
    catch (reason) {
      const message = actionError(reason, fallback)
      setError(message)
      return message
    }
    finally { request.current = false; setWorking(false) }
  }

  function insertQuotedPathText(targetPath: string) {
    const snippet = '`' + targetPath.trim() + '`'
    const current = textRef.current
    const start = input.current?.selectionStart ?? current.length
    const end = input.current?.selectionEnd ?? start
    const before = current.slice(0, start)
    const after = current.slice(end)
    const lead = before && !/[\s([{（【「]$/.test(before) ? ' ' : ''
    const trail = after && !/^[\s)\]}）】」，。！？、]/.test(after) ? ' ' : ' '
    const inserted = lead + snippet + trail
    const nextValue = before + inserted + after
    const caret = before.length + inserted.length
    edit(nextValue)
    requestAnimationFrame(() => {
      input.current?.focus()
      try { input.current?.setSelectionRange(caret, caret) } catch {}
    })
  }

  const handledQuote = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!desk || !quoteRequest || handledQuote.current === quoteRequest.sequence || chat.disbandedAt || chat.workflow) return
    handledQuote.current = quoteRequest.sequence
    const rawPath = quoteRequest.path.trim()
    if (!rawPath) return
    void (async () => {
      const candidate = decodeLocalFilePath(rawPath)
      const label = shortFileName(candidate)
      if (looksLikeAbsoluteLocalPath(candidate, snapshot)) {
        try {
          await desk!['attachment-stage'](chat.id, [candidate])
          input.current?.focus()
          showBriefNotice('已引用到待发送附件：' + label)
          return
        } catch (reason) {
          const detail = reason instanceof Error ? reason.message : ''
          if (/at most 8 files|16 MiB|32 MiB/i.test(detail)) {
            insertQuotedPathText(candidate)
            showBriefNotice('已超出附件限制，已将路径引用填入输入框：' + label)
            return
          }
        }
      }
      let resolvedPath = candidate
      if (chat.projectId) {
        try {
          const result = await desk!.open(rawPath, chat.projectId, {
            chatId: chat.id,
            messageId: quoteRequest.messageId,
            inspect: true,
          })
          const candidates = Array.isArray(result?.candidates) ? result.candidates : []
          const fileCandidates = candidates.filter((item) => item && !item.directory && item.path)
          if (fileCandidates.length === 1) {
            resolvedPath = fileCandidates[0].path
            try {
              await desk!['attachment-stage'](chat.id, [resolvedPath])
              input.current?.focus()
              showBriefNotice('已引用到待发送附件：' + shortFileName(resolvedPath))
              return
            } catch {}
          } else if (candidates.length === 1 && candidates[0]?.path) {
            resolvedPath = candidates[0].path
          }
        } catch {}
      }
      insertQuotedPathText(resolvedPath)
      showBriefNotice('已引用路径到输入框：' + shortFileName(resolvedPath))
    })()
  }, [quoteRequest?.sequence])

  const handledRestore = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!desk || !restoreRequest || handledRestore.current === restoreRequest.sequence || chat.disbandedAt) return
    handledRestore.current = restoreRequest.sequence
    if (request.current) { setError('请等待当前操作完成，再恢复输入。'); return }
    if ((text.trim() || files.length) && !confirm('恢复这条消息会替换输入框当前的文字和附件。继续吗？')) return
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      await draftWrites.get(chat.id)
      const revision = draftRevision.current
      const result = await desk!['attachment-restore'](chat.id, restoreRequest.messageId)
      if (draftRevision.current !== revision) return
      draftRevision.current++
      drafts.set(chat.id, result.text)
      markDraftClean(result.text)
      setText(result.text)
      setMentionRange(null)
      setSlashRange(null)
      requestAnimationFrame(() => input.current?.focus())
    }, '无法恢复这条消息的文字和附件。')
  }, [restoreRequest?.sequence])

  function chooseTime(value?: number) {
    if (value === undefined) draftSchedules.delete(chat.id)
    else draftSchedules.set(chat.id, value)
    setScheduledAt(value)
  }

  function editQueue(entry: QueueEntry) {
    if (text.trim() || files.length) {
      setError('请先清空当前草稿和附件，再编辑待发消息。')
      return
    }
    void act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      // Flush the empty draft before the backend checks for an existing draft.
      await persistDraft(chat.id, text)
      markDraftClean(text)
      const restored = await composerApi!['queue-restore'](chat.id, entry.id)
      draftRevision.current++
      drafts.set(chat.id, restored.text)
      markDraftClean(restored.text)
      setText(restored.text)
      setMentionRange(null)
      setSlashRange(null)
      requestAnimationFrame(() => input.current?.focus())
    }, '无法还原待发消息，请先清空当前草稿和附件。')
  }

  function persistDiscussion(nextRounds: number, nextAutoStop: boolean) {
    if (!desk) return
    const clamped = Math.min(50, Math.max(1, Math.round(Number.isFinite(nextRounds) ? nextRounds : 1)))
    setRounds(clamped)
    setAutoStop(nextAutoStop)
    void desk['chat-discussion'](chat.id, { maxRounds: clamped, autoStop: nextAutoStop })
      .catch((reason) => setError(actionError(reason, '无法保存群聊讨论设置。')))
  }

  async function saveQuickRoleSettings(nextModel: string, nextEffort: string) {
    if (!desk || !single || !showQuickModel) return
    const trimmedModel = nextModel.trim()
    const effectiveEffort = showQuickEffort ? nextEffort : ''
    if (trimmedModel === (roleSettings?.model || '') && effectiveEffort === (roleSettings?.effort || '')) return
    try {
      await desk['chat-role-settings'](chat.id, single.id, { model: trimmedModel, effort: effectiveEffort })
      setError('')
    } catch (reason) {
      setError(actionError(reason, '无法保存本对话模型设置。'))
    }
  }

  function stopWindowsDictationSilently() {
    if (!desk || voiceModeRef.current !== 'windows' || !voiceListeningRef.current) return
    setVoiceListening(false)
    showVoiceStatus('')
    void desk['voice-dictation']('stop').catch(() => {})
  }

  function focusInputEnd() {
    const node = input.current
    if (!node) return null
    node.focus()
    try {
      const len = node.value.length
      if (node.selectionStart === 0 && node.selectionEnd === 0 && len > 0) {
        node.setSelectionRange(len, len)
      }
    } catch {}
    return node
  }

  async function toggleWindowsDictation() {
    if (!desk || voiceBusy) return
    setVoiceBusy(true)
    try {
      if (voiceListeningRef.current) {
        showVoiceStatus('正在关闭语音输入…')
        const res = await desk['voice-dictation']('stop')
        const stillOpen = Boolean(res?.open)
        setVoiceListening(stillOpen)
        showVoiceStatus(stillOpen ? '未能自动关闭，请点击浮窗右上角 ×' : '已关闭语音输入', 2200)
        if (!stillOpen) focusInputEnd()
      } else {
        focusInputEnd()
        showVoiceStatus('正在启动 Windows 语音输入…')
        await new Promise((resolve) => setTimeout(resolve, 40))
        focusInputEnd()
        const res = await desk['voice-dictation']('start')
        if (res?.ok === false) {
          setVoiceListening(false)
          showVoiceStatus('无法触发 Win + H，请尝试手动按 Win + H 启动系统语音输入。', 4000)
          return
        }
        const open = Boolean(res?.open || res?.triggered)
        setVoiceListening(open)
        showVoiceStatus(open ? 'Windows 语音输入已开启（点麦克风或发送即关闭）' : '')
      }
    } catch (reason) {
      setVoiceListening(false)
      showVoiceStatus(actionError(reason, 'Windows 语音输入操作失败，可手动按 Win + H。'), 4000)
    } finally {
      setVoiceBusy(false)
    }
  }

  async function startMacDictation() {
    if (!desk || voiceBusy) return
    if (!focusInputEnd()) return
    setVoiceBusy(true)
    const manual = '请在「系统设置 → 键盘 → 听写」中开启听写，也可按键盘麦克风键或已设置的听写快捷键。'
    try {
      const result = await desk['voice-dictation']('start')
      if (!result?.ok) throw new Error('无法启动听写。')
      showVoiceStatus('可按 Esc 结束听写。若未启动，' + manual, 8500)
    } catch {
      showVoiceStatus('无法启动 macOS 听写。' + manual, 6000)
    } finally {
      setVoiceBusy(false)
    }
  }

  function stopWebListening() {
    voiceManualStopRef.current = true
    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch {}
    }
  }

  function discardWebListening() {
    const rec = recognitionRef.current
    if (!rec) return
    // stop() can still deliver a final transcript after a manual send.
    rec.onstart = rec.onresult = rec.onerror = rec.onend = null
    recognitionRef.current = null
    try { rec.stop() } catch {}
  }

  function startWebListening() {
    const SpeechRec = getSpeechRecognitionCtor()
    if (!SpeechRec) {
      showVoiceStatus(
        desk?.isMobileWeb
          ? '当前浏览器不支持网页语音识别，请使用系统键盘语音输入或更换 Safari / Chrome。'
          : '当前环境不支持内置语音识别，可使用系统听写或手机端浏览器语音输入。',
        4500,
      )
      return
    }
    if (desk?.isMobileWeb && !window.isSecureContext) {
      showVoiceStatus('局域网 HTTP 页面可能被浏览器限制麦克风，建议通过公网 HTTPS 地址或系统键盘语音输入。', 4500)
    }
    const baseText = textRef.current
    let finalTranscript = ''
    let interimTranscript = ''
    voiceManualStopRef.current = false

    const rec = new SpeechRec()
    rec.lang = navigator.language || 'zh-CN'
    rec.interimResults = true
    rec.continuous = !voiceAutoSendRef.current
    rec.maxAlternatives = 1

    rec.onstart = () => {
      setVoiceListening(true)
      showVoiceStatus(voiceAutoSendRef.current ? '正在聆听（说完自动发送）…' : '正在聆听（点麦克风结束）…')
    }
    rec.onresult = (event) => {
      let nextFinal = ''
      let nextInterim = ''
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i]
        const part = res[0]?.transcript || ''
        if (res.isFinal) nextFinal += part
        else nextInterim += part
      }
      finalTranscript = nextFinal
      interimTranscript = nextInterim
      const combined = mergeVoiceText(baseText, (finalTranscript + interimTranscript).trim())
      edit(combined)
    }
    rec.onerror = (event) => {
      const code = event?.error || ''
      if (code === 'aborted' || (code === 'no-speech' && voiceManualStopRef.current)) return
      const messages: Record<string, string> = {
        'not-allowed': '麦克风权限被拒绝，请在系统或浏览器设置中允许麦克风访问。',
        'service-not-allowed': '当前浏览器未启用语音识别服务，可使用系统键盘听写。',
        'audio-capture': '未检测到可用的麦克风设备。',
        'no-speech': '未检测到语音输入，请重试。',
        network: desk?.isMobileWeb
          ? '语音识别网络异常，请检查网络连接后重试。'
          : '内置语音识别服务暂不可用，请使用系统键盘听写或通过手机端访问。',
      }
      showVoiceStatus(messages[code] || `语音识别失败（${code || '未知错误'}）。`, 4500)
    }
    rec.onend = () => {
      const spoken = (finalTranscript || interimTranscript).trim()
      const merged = spoken ? mergeVoiceText(baseText, spoken) : baseText
      if (spoken) edit(merged)
      setVoiceListening(false)
      recognitionRef.current = null
      if (spoken && voiceAutoSendRef.current) {
        showVoiceStatus('已自动发送', 1800)
        submit('queue', merged)
      } else if (spoken) {
        showVoiceStatus('已填入输入框，确认后点发送', 2200)
        focusInputEnd()
      } else {
        showVoiceStatus('')
      }
    }

    recognitionRef.current = rec
    try {
      rec.start()
    } catch {
      recognitionRef.current = null
      setVoiceListening(false)
      showVoiceStatus('无法启动语音识别，请稍后重试。', 3500)
    }
  }

  function handleVoiceClick() {
    if (voiceMode === 'mac') {
      void startMacDictation()
    } else if (voiceMode === 'windows') {
      void toggleWindowsDictation()
    } else if (voiceMode === 'web') {
      if (voiceListening) stopWebListening()
      else startWebListening()
    }
  }

  function submit(mode: 'queue' | 'interrupt' | 'steer', overrideText?: string) {
    const bodyText = overrideText !== undefined ? overrideText : text
    if (!desk || request.current || mobileSends.has(chat.id) || (!bodyText.trim() && !files.length)) return
    if (mode === 'steer' && files.length) {
      setError('插话仅支持文字，请先移除附件。')
      return
    }
    stopWindowsDictationSilently()
    const api = desk
    if (api.isMobileWeb && recognitionRef.current) {
      discardWebListening()
      setVoiceListening(false)
      showVoiceStatus('')
    }
    const revision = ++draftRevision.current
    const failure = '消息未发送，请检查角色、附件与项目目录。'
    const submission = act(async () => {
      if (timer.current !== null) clearTimeout(timer.current)
      const at = mode === 'queue' ? scheduledAt : undefined
      let roleIds: string[] = []
      if (at) {
        const target = mentions.resolve(bodyText, mentionRoles, chat.defaultReplyRoleIds)
        if (target.blockedGuestIds?.length || target.disabledRoleIds?.length) throw new Error('有点名角色已禁用或无法在此对话发言。')
        if (target.explicit && !target.content && !files.length) throw new Error('请在点名后输入消息，或添加附件。')
        if (!target.roleIds.length) throw new Error('此对话没有已启用的角色，请先启用或邀请一位角色。')
        roleIds = target.roleIds
      }
      await persistDraft(chat.id, bodyText)
      markDraftClean(bodyText)
      if (single && showQuickModel) {
        const nextEffort = showQuickEffort ? effort : ''
        if (model.trim() !== (roleSettings?.model || '') || nextEffort !== (roleSettings?.effort || '')) {
          await api['chat-role-settings'](chat.id, single.id, { model: model.trim(), effort: nextEffort })
        }
      }
      const value = {
        chatId: chat.id,
        text: bodyText,
        attachmentIds: mode === 'steer' ? [] : files.map((file) => file.id),
        rounds,
        autoStop,
        mode,
        ...(persistent && mode !== 'steer' && { persistentRoleId: first?.id }),
      }
      const result = at
        ? await composerApi!['schedule-message']({ ...value, roleIds }, at)
        : await api.send({ ...value, resolveMentions: true })
      if (!result.accepted) throw new Error(failure)
      setPersistentKey('')
      chooseTime()
      if (draftRevision.current === revision && (drafts.get(chat.id) ?? bodyText) === bodyText) {
        drafts.set(chat.id, '')
        markDraftClean('')
        setText('')
        setMentionRange(null)
        setSlashRange(null)
        setExpanded(false)
      }
    }, failure)
    if (api.isMobileWeb) {
      setMentionRange(null)
      setSlashRange(null)
      setMobileSend(submission)
      mobileSends.set(chat.id, submission)
      void submission.then(() => {
        mobileSends.delete(chat.id)
        if (!draftOwners.has(chat.id) && !unsavedDrafts.has(chat.id)) drafts.delete(chat.id)
        setMobileSend(undefined)
      })
    }
  }

  function applyMarkdown(change: ReturnType<typeof markdownEdit>) {
    const node = input.current
    if (!change || !node || change.value.length > node.maxLength) return
    flushSync(() => updateText(change.value, change.start, change.end))
    node.focus()
    node.setSelectionRange(change.start, change.end)
  }

  function updateText(value: string, caret: number, selectionEnd = caret) {
    edit(value)
    setMentionIndex(0)
    setSlashIndex(0)
    if (caret !== selectionEnd) {
      setMentionRange(null)
      setSlashRange(null)
      return
    }
    const nextSlash = findActiveSlash(value, caret)
    if (nextSlash) {
      setSlashRange(nextSlash)
      setMentionRange(null)
      return
    }
    setSlashRange(null)
    setMentionRange(findActiveMention(value, caret))
  }

  function insertMention(label: string) {
    const range = mentionRange
    const at = range?.end ?? input.current?.selectionStart ?? text.length
    const from = range?.start ?? Math.max(0, at)
    const insert = '@' + label + ' '
    edit(text.slice(0, from) + insert + text.slice(at))
    setMentionRange(null)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(from + insert.length, from + insert.length)
    })
  }

  function insertSlashSkill(skill: Skill) {
    const end = slashRange?.end ?? input.current?.selectionStart ?? text.length
    const insert = '/' + skill.command + ' '
    edit(insert + text.slice(end))
    setSlashRange(null)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(insert.length, insert.length)
    })
  }

  const invocableSkills = (snapshot.skills || []).filter((skill) => skill.enabled !== false && skill.userInvocable !== false)
  const matchingSkills = slashRange
    ? invocableSkills.filter((skill) => [skill.name, skill.command, skill.description || ''].join(' ').toLowerCase().includes(slashRange.query.toLowerCase())).slice(0, 12)
    : []

  const choices = mentions.choices(mentionRoles)
    .filter(entry => entry.id === 'all' ? roster.filter(role => role.enabled !== false).length > 1 :
      entry.enabled !== false && entry.mentionAllowed !== false)
    .map(entry => entry.label)
  const matchingMentions = mentionRange
    ? choices.filter((label) => label.toLowerCase().includes(mentionRange.query.trim().toLowerCase()))
    : []

  const activeOffering = single && showQuickModel
    ? roleRules.modelOffering(catalog, model.trim() || single.model || '')
    : undefined
  const effortLevels = activeOffering?.efforts
    ?? (single && roleRules.effortNeedsCatalog(single.engine || '', single.provider || 'native') ? [] : defaultEfforts)
  const effortOptions: Array<[string, string]> = [['', '跟随角色']]
  if (activeOffering?.efforts?.length || effort === 'model-default') {
    effortOptions.push(['model-default', '模型默认' + (activeOffering?.defaultEffort ? '（' + (effortLabels[activeOffering.defaultEffort] || activeOffering.defaultEffort) + '）' : '')])
  }
  for (const level of effortLevels) {
    effortOptions.push([level, effortLabels[level] || level])
  }
  if (effort && !effortOptions.some(([key]) => key === effort)) {
    effortOptions.push([effort, effortLabels[effort] || effort])
  }

  const resolvedRecipients = mentions.resolve(text, mentionRoles, chat.defaultReplyRoleIds)
  const first = mentionRoles.find(role => role.id === resolvedRecipients.roleIds[0])
  const firstModel = (single ? model.trim() : chat.roleSettings?.[first?.id || '']?.model) || first?.model
  const canPersist = first && roleRules.supportsPersistent({ ...first, model: firstModel }) &&
    !agentTerminals.some(t => t.chatId === chat.id && t.state !== 'ended')
  const targetKey = canPersist ? JSON.stringify([chat.id, first.id, firstModel]) : ''
  const persistent = Boolean(targetKey && persistentKey === targetKey)
  const persistentHint = first?.name + ' · 持续模式，仅本次首位回复，最长 24 小时，可能消耗更多额度'
  useEffect(() => { setPersistentKey('') }, [targetKey])
  const canSteer = Boolean(
    !workflowBusy && !scheduledAt &&
    resolvedRecipients.roleIds.length === 1 &&
    agentTerminals.some((item) => item.chatId === chat.id && item.roleId === resolvedRecipients.roleIds[0] && item.state === 'ready' && item.steerReady),
  )

  const freeze = busy || !desk
  if (chat.disbandedAt) return <p className="read-only">此群聊已解散，聊天记录只读。</p>
  const pendingInputs = chat.inputQueue || []
  const queuePending = Boolean(inputBusy || running || pendingInputs.length)
  const showForceStop = forceStop && <Button type="button" size="xs" variant="ghost" disabled={freeze || forceStop.stopping}
    onClick={() => {
      const prompt = forceStop.terminal ? '强制结束当前交互终端？' : '强制结束当前任务？'
      if (confirm(prompt + '运行中的操作会立即中断，已收到的回复和待发消息会保留。')) {
        void act(() => composerApi!['force-stop'](chat.id, forceStop.id), '无法强制结束当前任务。')
      }
    }}>强制结束</Button>
  const schedules = <>
    <ScheduledMessages tasks={chat.scheduledTasks || []} disabled={freeze} edit={task => {
      setError(''); setSchedulePicker({ task })
    }} cancel={task => {
      if (!confirm(task.kind === 'message' ? '取消定时发送并移除这条待发消息？' : '取消这个工作流的定时启动？')) return
      void act(() => composerApi!['schedule-edit'](chat.id, task.id, null), '无法取消定时任务。')
    }} />
    {schedulePicker && <SchedulePicker task={schedulePicker.task} value={schedulePicker.task?.at ?? scheduledAt}
      busy={busy} error={error} close={() => {
        setError(''); setSchedulePicker(undefined)
        requestAnimationFrame(() => input.current?.focus())
      }} save={at => {
        if (!schedulePicker.task) {
          chooseTime(at); setSchedulePicker(undefined)
          requestAnimationFrame(() => input.current?.focus())
        } else {
          const taskId = schedulePicker.task.id
          void act(async () => {
            await composerApi!['schedule-edit'](chat.id, taskId, at)
            setSchedulePicker(undefined)
          }, '无法修改定时任务。')
        }
      }} />}
  </>
  if (chat.workflow) return <section className="composer" aria-label="消息输入区">
    {schedules}
    {showForceStop && <div className="run-status">{showForceStop}</div>}
    <p className="read-only">请在右侧工作流面板运行此工作流。</p>
    {error && !schedulePicker && <p role="alert" className="message-note">{error}</p>}
  </section>

  const replyOptions = roster.filter(role => role.enabled !== false)
  const configuredReplies = replyOptions.filter(role => chat.defaultReplyRoleIds?.includes(role.id))
  const defaultReply = configuredReplies.length > 1 ? '__multiple__' : configuredReplies[0]?.id || ''
  const lastDiscussion = chat.lastDiscussion
  const showDiscussionResult = Boolean(lastDiscussion && !running && roster.length > 1)
  const voiceButtonLabel = voiceMode === 'mac'
    ? '启动 macOS 系统听写'
    : voiceMode === 'windows'
      ? (voiceListening ? '关闭 Windows 语音输入' : '启动 Windows 语音输入')
      : (voiceListening ? '停止语音输入' : '开始语音听写')

  return <section className="composer" aria-label="消息输入区">
    {schedules}
    {running && !desk?.isMobileWeb && <CodexApproval key={chat.id} chatId={chat.id} />}
    <TaskStepsBar key={'steps-' + chat.id} chatId={chat.id} running={Boolean(running)} initialPlan={running?.plan} mobileKeyboard={mobileKeyboard} />
    {showDiscussionResult && lastDiscussion && <p className="discussion-result-banner" title="结束判定由 AI 给出，可能有误；你仍可发送消息继续讨论。">
      {(discussionLabels[lastDiscussion.state || ''] || '本次讨论已结束') +
        (lastDiscussion.rounds !== undefined && lastDiscussion.maxRounds !== undefined
          ? ` · 完成 ${lastDiscussion.rounds} 轮 / 上限 ${lastDiscussion.maxRounds} 轮`
          : '') +
        (lastDiscussion.reason ? ' · ' + lastDiscussion.reason : '')}
    </p>}
    {(running || inputBusy || forceStop) && <div className="run-status"><span className="run-dot" />
      <span role="status">{running ? `${roster.find((role) => role.id === running.roleId)?.name || '角色'} ${running.stopping ? '正在停止' : running.compacting ? '正在压缩上下文' : '正在发言'} · ${running.round}/${running.rounds} 轮` : forceStop?.unconfirmed ? '后台任务尚未确认结束，可重试强制结束。' : '任务处理中'}</span>
      {(running || (inputBusy && !forceStop?.unconfirmed)) && <Button type="button" size="xs" variant="ghost" disabled={freeze || running?.stopping}
        onClick={() => void act(() => desk!.pause(chat.id), '无法停止当前任务。')}><Square aria-hidden="true" fill="currentColor" strokeWidth={0} />停止</Button>}
      {showForceStop}
    </div>}
    {!!pendingInputs.length && <section className="queue composer-queue">
      <header>
        <button type="button" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}>
          <ChevronDown size={14} />待发送 <b>{pendingInputs.length}</b>{chat.queuePaused && ' · 已暂停'}
        </button>
        {!chat.queuePaused && <small>当前任务结束后依次发送</small>}
        <Button type="button" className="queue-toggle" size="xs" variant="ghost" disabled={freeze} onClick={() => void act(async () => {
          const force = snapshot.forceStops[chat.id]
          if (chat.queuePaused) {
            if (force?.unconfirmed && !confirm('请确认上一个后台任务已经结束，再继续队列。')) return
            await desk!['queue-resume'](chat.id, force?.unconfirmed ? force.id : undefined)
          } else await desk!['queue-pause'](chat.id)
        }, '无法更新发送队列。')}>
          {chat.queuePaused ? <Play aria-hidden="true" fill="currentColor" /> : <Pause aria-hidden="true" fill="currentColor" />}
          {chat.queuePaused ? '继续队列' : '暂停队列'}
        </Button>
      </header>
      {queueOpen && <div className="queue-items">
        {(chat.queuePaused || chat.queueError) && <p className="queue-status">{chat.queuePaused && (queueReasons[chat.queueReason || ''] || '队列已暂停，请检查后继续。')}
          {chat.queueError && /[㐀-鿿]/.test(chat.queueError) ? ' ' + chat.queueError : ''}</p>}
        {pendingInputs.map((entry, index) => {
          const locked = freeze || entry.state === 'dispatching'
          const roles = (entry.value.roleIds || []).map(id => snapshot.roles.find(role => role.id === id))
          const blocked = roles.some(role => role?.enabled === false || !role)
          return <article data-queue-id={entry.id} className="queue-row" key={entry.id}>
            <b>{index + 1}</b>
            <div className="queue-row-info" onClick={mobileComposer && !locked ? () => editQueue(entry) : undefined}>
              {roles.length > 0 && <small title={(entry.value.roleIds || []).map((id, i) =>
                (roles[i]?.name || id) + ' · ' + (entry.value.roleSettings?.[id]?.model || '默认模型')).join('\n')}>
                {roles.map(role => role?.name || '已移除角色').join(' → ')}
                {entry.value.persistentRoleId && ' · ∞ 持续模式'}
                {entry.state === 'dispatching' ? ' · 正在提交…' : blocked ? ' · 含不可用角色' : ''}
              </small>}
              <p title={entry.value.text}>{entry.value.text || '仅附件消息'}</p>
              {!!entry.value.files?.length && <small>附件：{entry.value.files.map(file => file.name || file.path).join('、')}</small>}
            </div>
            {mobileComposer ? <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button type="button" className="queue-more-btn" size="icon-sm" variant="ghost" aria-label="更多队列操作" disabled={locked}>
                  <MoreHorizontal size={16} />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="tool-popover mobile-action-menu" side="top" align="end" sideOffset={6}>
                  <DropdownMenu.Item disabled={locked || blocked || workflowBusy}
                    onSelect={() => void act(() => desk!['queue-now'](chat.id, entry.id), '无法插队。')}>立即插队</DropdownMenu.Item>
                  <DropdownMenu.Item disabled={locked} onSelect={() => editQueue(entry)}>编辑</DropdownMenu.Item>
                  <DropdownMenu.Item disabled={locked || index === 0}
                    onSelect={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, -1), '无法上移待发消息。')}>上移</DropdownMenu.Item>
                  <DropdownMenu.Item disabled={locked || index === pendingInputs.length - 1}
                    onSelect={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, 1), '无法下移待发消息。')}>下移</DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item className="danger-item" disabled={locked} onSelect={() => {
                    if (confirm('移除这条待发消息？')) void act(() => desk!['queue-remove'](chat.id, entry.id), '无法移除待发消息。')
                  }}>移除</DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root> : <div className="queue-actions">
              <Button type="button" size="icon-sm" variant="ghost" aria-label="上移" disabled={locked || index === 0}
                onClick={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, -1), '无法上移待发消息。')}><ArrowUp /></Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label="下移" disabled={locked || index === pendingInputs.length - 1}
                onClick={() => void act(() => composerApi!['queue-move'](chat.id, entry.id, 1), '无法下移待发消息。')}><ArrowDown /></Button>
              <Button type="button" size="sm" variant="ghost" disabled={locked || blocked || workflowBusy}
                onClick={() => void act(() => desk!['queue-now'](chat.id, entry.id), '无法插队。')}>插队</Button>
              <Button type="button" size="sm" variant="ghost" title="移回空输入框后修改" disabled={locked} onClick={() => editQueue(entry)}>编辑</Button>
              <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => {
                if (confirm('移除这条待发消息？')) void act(() => desk!['queue-remove'](chat.id, entry.id), '无法移除待发消息。')
              }}>移除</Button>
            </div>}
          </article>
        })}
      </div>}
    </section>}
    {roster.length > 1 && (mobileComposer ? (!mobileKeyboard && <div className="mobile-strategy-bar">
      <button type="button" className="mobile-strategy-pill" aria-label="群聊策略与默认回复" disabled={freeze}
        onClick={() => setMobileStrategyOpen(true)}>
        <SlidersHorizontal size={13} aria-hidden="true" />
        <span>
          {relayMode ? `接力 · 首位 ${roster[0]?.name || '默认'} · ${rounds} 轮` : '独立作答'}
          {' · '}
          {configuredReplies.length > 1 ? `回复 ${configuredReplies.length} 人` : configuredReplies[0]?.name || '全员'}
        </span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
    </div>) : <div className="composer-strategy" data-expanded={strategyExpanded}>
      <Button className="composer-strategy-toggle" type="button" variant="secondary" size="sm"
        aria-controls={strategyId} aria-expanded={strategyExpanded} aria-label="群聊策略"
        onClick={() => setStrategyExpanded(!strategyExpanded)}>
        <span>{relayMode ? `接力讨论 · 最多 ${rounds} 轮` : '独立作答'}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="composer-quick-default" value={defaultReply} aria-label="默认回复角色" title="仅对当前群聊生效，手动 @ 优先。"
            disabled={freeze || !replyOptions.length}>
            <span>默认回复：{configuredReplies.length > 1 ? configuredReplies.length + ' 个角色' : configuredReplies[0]?.name || '全员'}</span>
            <ChevronDown size={14} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="tool-popover reply-options" side="top" align="start" sideOffset={6}>
            {[{ id: '', name: '全员' }, ...replyOptions].map(({ id, name }) =>
              <DropdownMenu.Item key={id} data-reply-id={id} onSelect={() => void act(() =>
                desk!['chat-default-replies'](chat.id, id ? [id] : []), '无法设置默认回复角色。')}>
                {name}{defaultReply === id && <Check size={14} />}
              </DropdownMenu.Item>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <div className="composer-group" id={strategyId}>
        <select aria-label="群聊上下文传递" value={relayMode ? 'relay' : 'independent'} disabled={freeze}
          onChange={(event) => { const relay = event.target.value === 'relay'; void act(() => desk!['chat-flow'](chat.id, relay), '无法更新群聊模式。') }}>
          <option value="relay">接力讨论</option><option value="independent">独立作答</option>
        </select>
        <select aria-label="首位发言角色" value={chat.roleIds[0]} disabled={freeze}
          onChange={(event) => { const id = event.target.value; void act(() => desk!['chat-order'](chat.id, [id, ...chat.roleIds.filter((other) => other !== id)]), '无法调整发言顺序。') }}>
          {roster.map((role) => <option key={role.id} value={role.id}>首位 · {role.name}</option>)}
        </select>
        {relayMode && <>
          <label className="round-limit">最多 <input type="number" aria-label="讨论轮数上限" min={1} max={50} value={rounds} disabled={freeze}
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber
              if (Number.isFinite(next)) persistDiscussion(next, autoStop)
            }}
            onBlur={() => persistDiscussion(rounds, autoStop)} /> 轮</label>
          <label><Switch checked={autoStop} disabled={freeze} onCheckedChange={(checked) => persistDiscussion(rounds, checked)} aria-label="允许提前结束" /> AI 判断提前结束</label>
        </>}
      </div>
    </div>)}
    {mobileComposer && mobileStrategyOpen && roster.length > 1 && createPortal(
      <div className="mobile-sheet-backdrop" onClick={() => setMobileStrategyOpen(false)}>
        <section className="mobile-sheet" role="dialog" aria-modal="true" aria-label="群聊策略" onClick={(event) => event.stopPropagation()}>
          <header className="mobile-sheet-header">
            <h3>群聊策略</h3>
            <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭" onClick={() => setMobileStrategyOpen(false)}><X size={16} /></Button>
          </header>
          <div className="mobile-sheet-body">
            <div className="mobile-sheet-field">
              <span>讨论模式</span>
              <div className="mobile-sheet-segmented">
                <button type="button" aria-pressed={relayMode} disabled={freeze}
                  onClick={() => void act(() => desk!['chat-flow'](chat.id, true), '无法更新群聊模式。')}>接力讨论</button>
                <button type="button" aria-pressed={!relayMode} disabled={freeze}
                  onClick={() => void act(() => desk!['chat-flow'](chat.id, false), '无法更新群聊模式。')}>独立作答</button>
              </div>
            </div>
            <div className="mobile-sheet-field">
              <span>首位发言</span>
              <div className="mobile-sheet-pills">
                {roster.map((role) => <button key={role.id} type="button" aria-pressed={chat.roleIds[0] === role.id} disabled={freeze}
                  onClick={() => void act(() => desk!['chat-order'](chat.id, [role.id, ...chat.roleIds.filter((other) => other !== role.id)]), '无法调整发言顺序。')}>
                  {role.name}
                </button>)}
              </div>
            </div>
            {relayMode && <>
              <div className="mobile-sheet-row">
                <span>最多讨论轮数</span>
                <div className="mobile-stepper">
                  <Button type="button" size="icon-sm" variant="outline" aria-label="减少轮数" disabled={freeze || rounds <= 1}
                    onClick={() => persistDiscussion(Math.max(1, rounds - 1), autoStop)}><Minus size={14} /></Button>
                  <strong>{rounds} 轮</strong>
                  <Button type="button" size="icon-sm" variant="outline" aria-label="增加轮数" disabled={freeze || rounds >= 50}
                    onClick={() => persistDiscussion(Math.min(50, rounds + 1), autoStop)}><Plus size={14} /></Button>
                </div>
              </div>
              <label className="mobile-sheet-row">
                <span>AI 判断提前结束</span>
                <Switch checked={autoStop} disabled={freeze} onCheckedChange={(checked) => persistDiscussion(rounds, checked)} aria-label="允许提前结束" />
              </label>
            </>}
            <div className="mobile-sheet-field">
              <span>默认回复角色</span>
              <div className="mobile-sheet-pills">
                {[{ id: '', name: '全员' }, ...replyOptions].map(({ id, name }) => <button key={id} type="button"
                  aria-pressed={defaultReply === id} disabled={freeze}
                  onClick={() => void act(() => desk!['chat-default-replies'](chat.id, id ? [id] : []), '无法设置默认回复角色。')}>
                  {name}
                </button>)}
              </div>
            </div>
          </div>
        </section>
      </div>,
      document.body,
    )}
    <form className={'composer-card' + (dragging ? ' file-drag-over' : '')} onSubmit={(event) => { event.preventDefault(); submit('queue') }}>
      <SelectionTools input={input} value={text} enabled={markdown && !busy} inline={mobileComposer}
        format={key => input.current && applyMarkdown(wrapMarkdown(input.current, key))} />
      <div className="input-area">
        {matchingSkills.length > 0 && <div id="v2-slash-skills" className="mention-menu slash-skill-menu" aria-label="斜杠技能" role="listbox">
          {matchingSkills.map((skill, index) => <Button type="button" key={skill.id} size="sm"
            variant={slashIndex === index ? 'secondary' : 'ghost'} id={'slash-skill-option-' + index}
            role="option" aria-selected={slashIndex === index}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => insertSlashSkill(skill)}>
            <strong>/{skill.command} · {skill.name}</strong>
            {(skill.description || (!skill.ready && skill.kind === 'image')) && <small>
              {(!skill.ready && skill.kind === 'image' ? '待配置 · ' : '') + (skill.description || '')}
            </small>}
          </Button>)}
        </div>}
        {matchingMentions.length > 0 && <div id="v2-mentions" className="mention-menu" aria-label="发言角色" role="listbox">
          {matchingMentions.map((label, index) => <Button type="button" key={label} size="sm"
            variant={mentionIndex === index ? 'secondary' : 'ghost'} id={'mention-option-' + index}
            role="option" aria-selected={mentionIndex === index}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => insertMention(label)}>@{label}</Button>)}
        </div>}
        <textarea ref={input} aria-label="消息输入框" rows={mobileComposer ? 1 : 3} data-expanded={expanded} maxLength={150000}
          enterKeyHint={mobileComposer ? 'enter' : undefined}
          placeholder={sending ? '正在发送…' : '发送消息，输入 @ 点名角色'} value={sending ? '' : text} readOnly={busy}
          aria-autocomplete="list"
          aria-controls={matchingSkills.length ? 'v2-slash-skills' : matchingMentions.length ? 'v2-mentions' : undefined}
          aria-activedescendant={matchingSkills.length ? 'slash-skill-option-' + slashIndex : matchingMentions.length ? 'mention-option-' + mentionIndex : undefined}
          onChange={(event) => updateText(event.target.value, event.target.selectionStart, event.target.selectionEnd)}
          onPaste={(event) => {
            if ([...event.clipboardData.items].some((item) => item.type.startsWith('image/'))) {
              event.preventDefault()
              void act(() => desk!.image(chat.id), desk?.isMobileWeb ? '无法上传图片。' : '无法粘贴剪贴板图片。')
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              if (mentionRange || slashRange) {
                event.preventDefault()
                setMentionRange(null)
                setSlashRange(null)
              }
              return
            }
            if (matchingSkills.length) {
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault()
                const direction = event.key === 'ArrowUp' ? -1 : 1
                setSlashIndex((current) => (current + direction + matchingSkills.length) % matchingSkills.length)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                event.preventDefault()
                insertSlashSkill(matchingSkills[slashIndex] || matchingSkills[0])
                return
              }
            }
            if (matchingMentions.length) {
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault()
                const direction = event.key === 'ArrowUp' ? -1 : 1
                setMentionIndex((current) => (current + direction + matchingMentions.length) % matchingMentions.length)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                event.preventDefault()
                insertMention(matchingMentions[mentionIndex] || matchingMentions[0])
                return
              }
            }
            if (markdown && !busy) {
              const change = markdownEdit(event, event.key === 'Enter' && (mobileComposer || event.shiftKey || shortcut === 'ctrl-enter'))
              if (change) {
                event.preventDefault()
                applyMarkdown(change)
                return
              }
            }
            if (mobileComposer) return
            if (event.key !== 'Enter' || event.shiftKey || event.altKey) return
            const modified = event.ctrlKey || event.metaKey
            if (modified === (shortcut === 'ctrl-enter')) {
              event.preventDefault()
              submit('queue')
            }
          }} />
        <Button type="button" className="composer-expand" size="icon-sm" variant="ghost" aria-expanded={expanded}
          aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'}
          onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 /> : <Maximize2 />}</Button>
      </div>
      {!!files.length && <ul className="draft-attachments">{files.map((file) => <DraftAttachment key={file.id}
        chatId={chat.id} projectId={chat.projectId} file={file} disabled={freeze}
        remove={() => void act(() => desk!['attachment-remove'](chat.id, file.id), '无法移除附件。')} />)}</ul>}
      {!!scheduledAt && <div className="schedule-selection">
        <span>定时发送 · {formatSchedule(scheduledAt)}</span>
        <Button type="button" size="sm" variant="ghost" disabled={freeze} onClick={() => { setError(''); setSchedulePicker({}) }}>改时间</Button>
        <Button type="button" size="sm" variant="ghost" disabled={freeze} onClick={() => chooseTime()}>取消定时</Button>
      </div>}
      <div className={'composer-toolbar' + (mobileComposer ? ' composer-toolbar-mobile' : '')}>
        {mobileComposer ? <>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" className="mobile-more-trigger" aria-label="更多输入功能" disabled={freeze}>
                <Plus />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="tool-popover mobile-more-menu" side="top" align="start" sideOffset={8}>
                <DropdownMenu.Item disabled={freeze} onSelect={() => void act(async () => {
                  const selected = await desk!.pick('files')
                  if (selected.length) await desk!['attachment-stage'](chat.id, selected)
                }, '无法添加附件。')}><Paperclip size={15} /><span>添加附件</span></DropdownMenu.Item>
                <DropdownMenu.Item disabled={freeze} onSelect={() => void act(() => desk!.image(chat.id), '无法上传图片。')}>
                  <Camera size={15} /><span>选择图片</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={freeze} onSelect={() => { setError(''); setSchedulePicker({}) }}>
                  <Clock size={15} /><span>定时发送</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => {
                  localStorage.setItem('composer.markdown', markdown ? 'off' : 'on')
                  setMarkdown(!markdown)
                }}><FileCode2 size={15} /><span>Markdown 编辑</span><small>{markdown ? '已开启' : '已关闭'}</small></DropdownMenu.Item>
                {voiceMode === 'web' && <DropdownMenu.Item onSelect={() => {
                  const next = !voiceAutoSend
                  setVoiceAutoSend(next)
                  saveVoiceAutoSend(next)
                }}><Mic size={15} /><span>语音直发</span><small>{voiceAutoSend ? '已开启' : '已关闭'}</small></DropdownMenu.Item>}
                <DropdownMenu.Item onSelect={() => setExpanded(true)}>
                  <Maximize2 size={15} /><span>全屏编辑</span>
                </DropdownMenu.Item>
                {invocableSkills.length > 0 && <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Label className="mobile-more-label"><Sparkles size={13} />快捷技能</DropdownMenu.Label>
                  {invocableSkills.map((skill) => <DropdownMenu.Item key={skill.id} onSelect={() => edit('/' + skill.command + ' ' + text)}>
                    <span>/{skill.command} · {skill.name}</span>
                  </DropdownMenu.Item>)}
                </>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="选择发言角色" disabled={sending} onClick={() => {
            const from = input.current?.selectionStart ?? text.length
            const to = input.current?.selectionEnd ?? from
            const insertion = from && !isMentionBoundary(text[from - 1]) ? ' @' : '@'
            const nextValue = text.slice(0, from) + insertion + text.slice(to)
            const caret = from + insertion.length
            edit(nextValue)
            setSlashRange(null)
            setMentionIndex(0)
            setMentionRange({ start: caret - 1, end: caret, query: '' })
            requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(caret, caret) })
          }}><AtSign /></Button>
          {voiceMode !== 'none' && <Button type="button" size="icon-sm" variant="ghost"
            className={'voice-input-btn' + (voiceListening ? ' is-recording' : '')}
            aria-label={voiceButtonLabel} title={voiceButtonLabel}
            aria-pressed={voiceMode === 'mac' ? undefined : voiceListening}
            disabled={freeze || voiceBusy}
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleVoiceClick}><Mic /></Button>}
          <div className="send-actions">
            {canSteer && <Button type="button" variant="secondary" size="sm"
              disabled={freeze || !resolvedRecipients.content || files.length > 0}
              onClick={() => submit('steer')}>插话</Button>}
            {inputBusy && !workflowBusy && !scheduledAt && <Button type="button" variant="secondary" size="sm"
              disabled={freeze || (!text.trim() && !files.length)} onClick={() => submit('interrupt')}>插队</Button>}
            <Button type="submit" className="composer-send" disabled={freeze || (!text.trim() && !files.length)}><Send aria-hidden="true" />
              {scheduledAt ? '定时' : queuePending ? '排队' : '发送'}</Button>
          </div>
        </> : <>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="添加附件" disabled={freeze} onClick={() => void act(async () => {
            const selected = await desk!.pick('files')
            if (selected.length) await desk!['attachment-stage'](chat.id, selected)
          }, '无法添加附件。')}><Paperclip /></Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={desk?.isMobileWeb ? '选择图片' : '粘贴图片'} disabled={freeze} onClick={() => void act(() => desk!.image(chat.id), desk?.isMobileWeb ? '无法上传图片。' : '无法粘贴剪贴板图片。')}><Camera /></Button>
          {voiceMode !== 'none' && <Button type="button" size="icon-sm" variant="ghost"
            className={'voice-input-btn' + (voiceListening ? ' is-recording' : '')}
            aria-label={voiceButtonLabel} title={voiceButtonLabel}
            aria-pressed={voiceMode === 'mac' ? undefined : voiceListening}
            disabled={freeze || voiceBusy}
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleVoiceClick}><Mic /></Button>}
          {voiceMode === 'web' && <label className="voice-auto-send" title="关闭时：语音识别文字先留在输入框；开启时：识别完毕自动发送">
            <input type="checkbox" checked={voiceAutoSend} onChange={(event) => {
              const next = event.currentTarget.checked
              setVoiceAutoSend(next)
              saveVoiceAutoSend(next)
            }} />
            <span>语音直发</span>
          </label>}
          <Button type="button" size="icon-sm" variant="ghost" aria-label="选择发言角色" disabled={sending} onClick={() => {
            const from = input.current?.selectionStart ?? text.length
            const to = input.current?.selectionEnd ?? from
            const insertion = from && !isMentionBoundary(text[from - 1]) ? ' @' : '@'
            const nextValue = text.slice(0, from) + insertion + text.slice(to)
            const caret = from + insertion.length
            edit(nextValue)
            setSlashRange(null)
            setMentionIndex(0)
            setMentionRange({ start: caret - 1, end: caret, query: '' })
            requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(caret, caret) })
          }}><AtSign /></Button>
          <Button type="button" size="icon-sm" variant="ghost" className="markdown-switch" aria-pressed={markdown}
            aria-label="Markdown 编辑" title={markdown ? '关闭 Markdown 编辑（⌘/Ctrl + B 粗体、I 斜体、E 行内代码、Shift+C 代码块、K 链接）' : '开启 Markdown 编辑'}
            onClick={() => {
              localStorage.setItem('composer.markdown', markdown ? 'off' : 'on')
              setMarkdown(!markdown)
              input.current?.focus()
            }}><FileCode2 /></Button>
          {invocableSkills.length > 0 && <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button type="button" size="sm" variant="ghost" disabled={sending} className="composer-skills">
              <Sparkles />技能<ChevronDown />
            </Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="tool-popover" side="top" align="start" sideOffset={6}
              onCloseAutoFocus={(event) => { event.preventDefault(); input.current?.focus() }}>
              {invocableSkills.map((skill) =>
                <DropdownMenu.Item key={skill.id} onSelect={() => edit('/' + skill.command + ' ' + text)}>{skill.name}</DropdownMenu.Item>)}
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>}
          {(canPersist || (single && showQuickModel)) && <div className="composer-model-controls">
            {canPersist && <button type="button" className="persistent-toggle" title={persistentHint}
              aria-label={persistentHint} aria-pressed={persistent} onClick={() => {
                setPersistentKey(persistent ? '' : targetKey)
                if (!persistent) showBriefNotice(persistentHint)
              }}>∞</button>}
            {single && showQuickModel && <>
              <span className="composer-model">
                <CacheExpiryRing entry={chat.nativeSessions?.[single.id]?.cacheWindow} model={model.trim() || single.model || ''} name={single.name} />
                <input aria-label="对话模型" ref={modelInput} autoComplete="off" value={model} maxLength={200}
                  title={single.name + ' · 选择或输入模型 ID，仅在本对话中生效，留空跟随角色'}
                  onChange={(event) => setModel(event.target.value)}
                  onBlur={event => {
                    const nextModel = event.currentTarget.value.trim()
                    if (roleRules.probesModelEffort(single.engine || '') && desk) {
                      void desk.models(single, { force: false, model: nextModel || single.model }).then((result) => {
                        if (result.models) setCatalog(result.models)
                      }).catch(() => {})
                    }
                    void saveQuickRoleSettings(nextModel, effort)
                  }}
                  placeholder={single.model || '跟随角色模型'} />
              </span>
              {showQuickEffort && <select className="quick-effort" aria-label="推理强度" disabled={persistent} value={effort} onChange={(event) => {
                const nextEffort = event.target.value
                setEffort(nextEffort)
                void saveQuickRoleSettings(model, nextEffort)
              }}>
                {effortOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>}
            </>}
          </div>}
          <div className="send-actions">
            <Button type="button" size="icon-sm" variant="ghost" aria-label="设置定时发送" title="设置定时发送" disabled={freeze}
              onClick={() => { setError(''); setSchedulePicker({}) }}><Clock aria-hidden="true" /></Button>
            {canSteer && <Button type="button" variant="secondary" size="sm"
              title={files.length ? '插话仅支持文字，请先移除附件' : '在当前任务运行中插入补充说明'}
              disabled={freeze || !resolvedRecipients.content || files.length > 0}
              onClick={() => submit('steer')}>插话</Button>}
            {inputBusy && !workflowBusy && !scheduledAt && <Button type="button" variant="secondary" size="sm"
              disabled={freeze || (!text.trim() && !files.length)} onClick={() => submit('interrupt')}>立即插队</Button>}
            <Button type="submit" className="composer-send" disabled={freeze || (!text.trim() && !files.length)}><Send aria-hidden="true" />
              {scheduledAt ? '定时发送' : queuePending ? '加入队列' : '发送'}</Button>
          </div>
        </>}
      </div>
    </form>
    {mobileComposer && expanded && createPortal(
      <div className="mobile-draft-modal" role="dialog" aria-modal="true" aria-label="全屏编辑消息">
        <header className="mobile-draft-header">
          <Button type="button" size="sm" variant="ghost" onClick={() => setExpanded(false)}>收起</Button>
          <h3>编辑消息</h3>
          <Button type="button" size="sm" className="composer-send" disabled={freeze || (!text.trim() && !files.length)}
            onClick={() => { setExpanded(false); submit('queue') }}>
            <Send size={14} aria-hidden="true" />{scheduledAt ? '定时' : queuePending ? '排队' : '发送'}
          </Button>
        </header>
        {markdown && <div className="mobile-draft-format" role="group" aria-label="Markdown 格式">
          {formats.map(([key, label]) => {
            const Icon = formatIcons[key]
            return <button key={key} type="button" title={label} aria-label={label}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                const node = mobileDraftInput.current
                if (!node) return
                const next = wrapMarkdown(node, key)
                if (!next) return
                flushSync(() => edit(next.value))
                node.focus()
                node.setSelectionRange(next.start, next.end)
              }}><Icon size={16} /></button>
          })}
        </div>}
        <textarea ref={mobileDraftInput} className="mobile-draft-textarea" aria-label="全屏消息输入框" autoFocus
          enterKeyHint="enter" maxLength={150000} placeholder="输入详细内容…" value={sending ? '' : text} readOnly={busy}
          onChange={(event) => updateText(event.target.value, event.target.selectionStart, event.target.selectionEnd)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (markdown && !busy) {
              const change = markdownEdit(event, event.key === 'Enter')
              if (change) {
                event.preventDefault()
                const node = mobileDraftInput.current
                flushSync(() => edit(change.value))
                if (node) {
                  node.focus()
                  node.setSelectionRange(change.start, change.end)
                }
              }
            }
          }} />
      </div>,
      document.body,
    )}
    {(!mobileComposer || voiceStatus || notice) && <div className="composer-footer">
      {(voiceStatus || notice) && <p role="status" className="voice-status">{voiceStatus || notice}</p>}
      {!mobileComposer && <Button type="button" size="sm" variant="ghost" className="composer-shortcut-toggle"
        title={shortcutHint} aria-label={shortcutLabel + '（' + shortcutHint + '）'} aria-pressed={modifiedSend}
        onPointerDown={event => event.preventDefault()} onClick={() => changeShortcut(modifiedSend ? 'enter' : 'ctrl-enter')}>
        {shortcutLabel}
      </Button>}
    </div>}
    {error && !schedulePicker && <p role="alert" className="message-note">{error}</p>}
  </section>
}

function DraftAttachment({ chatId, projectId, file, disabled, remove }: {
  chatId: string; projectId: string; file: Attachment; disabled: boolean; remove: () => void
}) {
  const [preview, setPreview] = useState(file.thumbnail)
  const [viewing, setViewing] = useState(false)
  const [original, setOriginal] = useState<string>()
  useEffect(() => {
    if (!viewing) return
    let active = true
    void desk?.['message-image-original'](chatId, null, file.path).then(result => {
      if (active) setOriginal(result.dataUrl)
    }).catch(() => {})
    return () => { active = false; setOriginal(undefined) }
  }, [viewing, chatId, file.path])
  useEffect(() => {
    if (file.thumbnail || !/\.(?:png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name || file.path)) return
    let active = true
    void desk?.['attachment-thumbnail'](chatId, file.id).then((value) => {
      if (active) setPreview(value || undefined)
    }).catch(() => {})
    return () => { active = false }
  }, [chatId, file.id, file.name, file.path, file.thumbnail])

  const label = file.name || file.path
  return <li title={file.path || label}>
    <button type="button" className="draft-attachment-open" title={file.path || label} disabled={disabled || !desk}
      onClick={() => preview ? setViewing(true) : void desk?.open(file.path, projectId, { chatId }).catch(() => {})}>
      {preview ? <img src={preview} alt="" /> : <span className="attachment-icon"><File size={15} /></span>}
      <span className="attachment-name">{label}</span>
    </button>
    {viewing && <ImageViewer name={label} src={original || preview} close={() => setViewing(false)} />}
    <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label="移除附件" onClick={remove}><X /></Button>
  </li>
}

function CodexApproval({ chatId }: { chatId: string }) {
  const [card, setCard] = useState<Awaited<ReturnType<ChatDesk['codex-approvals']>>[number]>()
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [customText, setCustomText] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!desk?.['codex-approvals'] || busy) return
    const api = desk
    let active = true
    let timer: number
    async function refresh() {
      try {
        const [next] = await api['codex-approvals'](chatId)
        if (active) {
          setCard(old => {
            if (old?.id === next?.id) return old
            setSelected({})
            setCustomText({})
            setError('')
            return next
          })
        }
      } catch { if (active) setCard(undefined) }
      if (active) timer = window.setTimeout(refresh, 700)
    }
    void refresh()
    return () => { active = false; window.clearTimeout(timer) }
  }, [chatId, busy])
  if (!card) return null

  const nonBlocking = card.blocking === false

  async function decide(decision: boolean | { answers: Record<string, string[]> }) {
    if (!card || busy) return
    setBusy(true)
    try {
      await desk!['codex-decide'](chatId, card.id, decision)
      setCard(undefined)
      setSelected({})
      setCustomText({})
      setError('')
    } catch { setError('无法提交交互响应，请重试。') }
    finally { setBusy(false) }
  }

  if (card.kind === 'question' && card.questions?.length) {
    const questions = card.questions
    const resolvedAnswers = (q: NonNullable<typeof card.questions>[number]) => {
      const picks = (selected[q.id] || []).filter(item => item !== '__other__')
      const typed = (customText[q.id] || '').trim()
      if (!q.options?.length) return typed ? [typed] : []
      if (q.multiSelect) return [...picks, ...(typed ? [typed] : [])]
      if ((selected[q.id] || []).includes('__other__')) return typed ? [typed] : []
      if (picks.length) return [picks[0]]
      return q.isOther && typed ? [typed] : []
    }
    const requiredQuestions = questions.filter(q => !q.optional)
    const answeredCount = questions.filter(q => resolvedAnswers(q).length > 0).length
    const ready = requiredQuestions.length > 0
      ? requiredQuestions.every(q => resolvedAnswers(q).length > 0)
      : answeredCount > 0

    const submitQuestions = () => {
      const answers: Record<string, string[]> = {}
      for (const q of questions) {
        const values = resolvedAnswers(q)
        if (values.length) answers[q.id] = values
      }
      void decide({ answers })
    }

    return <section className={'codex-approval codex-question' + (nonBlocking ? ' is-non-blocking' : '')} aria-label="交互提问卡片">
      <header className="codex-card-header">
        <Sparkles size={14} aria-hidden="true" />
        <strong role="status">{card.role} · {card.title || (nonBlocking ? '快捷提问' : '需要你的选择')}</strong>
        <span className={'codex-card-badge' + (nonBlocking ? ' is-async' : '')}>
          {nonBlocking ? '后台继续运行中' : '等待回答'}{questions.length > 1 ? ` · ${answeredCount}/${questions.length}` : ''}
        </span>
      </header>
      {nonBlocking && <p className="codex-card-subnote">当前提问不阻塞任务，角色仍在继续执行；你可以随时回答或直接忽略。</p>}
      <div className="codex-question-list">
        {questions.map((q) => {
          const picks = selected[q.id] || []
          const typed = customText[q.id] || ''
          const showInput = q.isOther || !q.options?.length
          return <div key={q.id} className="codex-question-item">
            <div className="codex-question-prompt">
              {q.header && <span className="codex-question-tag">{q.header}</span>}
              {q.multiSelect && <span className="codex-question-tag">可多选</span>}
              <p>{q.question}</p>
            </div>
            {q.options && q.options.length > 0 && <div className="codex-question-options"
              role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.header || q.question}>
              {q.options.map((opt) => {
                const active = picks.includes(opt.label)
                return <button key={opt.label} type="button"
                  role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={active} disabled={busy}
                  className={'codex-option-btn' + (active ? ' is-selected' : '') + (q.multiSelect ? ' is-multi' : '')}
                  onClick={() => {
                    setSelected(prev => {
                      const current = prev[q.id] || []
                      if (q.multiSelect) {
                        const next = current.includes(opt.label)
                          ? current.filter(item => item !== opt.label)
                          : [...current, opt.label]
                        return { ...prev, [q.id]: next }
                      }
                      return { ...prev, [q.id]: [opt.label] }
                    })
                    setError('')
                  }}>
                  <span className={'codex-option-radio' + (q.multiSelect ? ' is-checkbox' : '')} aria-hidden="true">{active && <Check size={11} />}</span>
                  <span className="codex-option-copy">
                    <strong>{opt.label}</strong>
                    {opt.description && <small>{opt.description}</small>}
                  </span>
                </button>
              })}
            </div>}
            {showInput && <input className="codex-question-input" type={q.isSecret ? 'password' : 'text'}
              disabled={busy} value={typed}
              aria-label={(q.header || q.question) + (q.options?.length ? ' · 其他输入' : '')}
              placeholder={q.options?.length ? '或输入其他回答…' : '请输入回答…'}
              onFocus={() => {
                if (q.options?.length && !q.multiSelect) setSelected(prev => ({ ...prev, [q.id]: ['__other__'] }))
              }}
              onChange={(event) => {
                const value = event.target.value
                setCustomText(prev => ({ ...prev, [q.id]: value }))
                if (q.options?.length && !q.multiSelect && value.trim()) setSelected(prev => ({ ...prev, [q.id]: ['__other__'] }))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && ready) {
                  event.preventDefault()
                  submitQuestions()
                }
              }} />}
          </div>
        })}
      </div>
      {error && <p className="codex-card-error" role="alert">{error}</p>}
      <footer className="codex-card-actions">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void decide(false)}>{nonBlocking ? '忽略' : '跳过'}</Button>
        <Button type="button" size="sm" disabled={busy || !ready} onClick={submitQuestions}>{nonBlocking ? '发送回答' : '提交回答'}</Button>
      </footer>
    </section>
  }

  return <section className="codex-approval" aria-label="操作审批">
    <header className="codex-card-header">
      <strong role="status">{card.role} 请求{card.title}</strong>
      <span className="codex-card-badge">待审批</span>
    </header>
    <pre dir="ltr">{card.detail}</pre>
    {error && <p className="codex-card-error" role="alert">{error}</p>}
    <footer className="codex-card-actions">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void decide(false)}>拒绝</Button>
      <Button type="button" size="sm" disabled={busy} onClick={() => void decide(true)}>{card.title === '授予本轮权限' ? '本轮允许' : '允许一次'}</Button>
    </footer>
  </section>
}

function TaskStepsBar({ chatId, running, initialPlan, mobileKeyboard }: {
  chatId: string; running: boolean; initialPlan?: PlanStep[]; mobileKeyboard: boolean
}) {
  const [steps, setSteps] = useState<PlanStep[]>(() => initialPlan || [])
  const [open, setOpen] = useState(Boolean(running && initialPlan?.length))
  const [dismissed, setDismissed] = useState(false)
  const userToggled = useRef(false)
  const activeMessageId = useRef<string>('')

  useEffect(() => {
    if (initialPlan?.length) {
      setSteps(initialPlan)
      setDismissed(false)
      if (running && !userToggled.current) setOpen(true)
    }
  }, [initialPlan, running])

  useEffect(() => {
    if (!running) {
      setOpen(false)
      userToggled.current = false
    }
  }, [running])

  useEffect(() => {
    if (mobileKeyboard) setOpen(false)
  }, [mobileKeyboard])

  useEffect(() => {
    if (!desk) return
    return desk.on('message', (event) => {
      if (event.chatId !== chatId || !event.message) return
      const msg = event.message
      if (msg.kind === 'user') {
        setSteps([])
        setDismissed(false)
        userToggled.current = false
        activeMessageId.current = ''
        return
      }
      if (msg.kind !== 'assistant' || !msg.plan?.length) return
      const isNewMessage = activeMessageId.current !== msg.id
      activeMessageId.current = msg.id
      setSteps(msg.plan)
      setDismissed(false)
      if (msg.status === 'running') {
        if (isNewMessage) {
          userToggled.current = false
          setOpen(!mobileKeyboard)
        } else if (!userToggled.current) {
          setOpen(!mobileKeyboard)
        }
      } else {
        setOpen(false)
        userToggled.current = false
      }
    })
  }, [chatId, mobileKeyboard])

  if (!steps.length || dismissed) return null

  const doneCount = steps.filter(step => step.status === 'done' || step.status === 'skipped').length
  const failedCount = steps.filter(step => step.status === 'failed').length
  const activeStep = steps.find(step => step.status === 'in_progress')
  const percent = Math.round((doneCount / steps.length) * 100)
  const headline = activeStep
    ? activeStep.title
    : failedCount > 0
      ? `步骤执行有 ${failedCount} 项失败`
      : doneCount === steps.length
        ? '全部步骤已完成'
        : '任务步骤'

  return <section className={'task-steps-bar' + (open ? ' is-open' : '') + (running ? ' is-running' : '')} aria-label="任务步骤进度">
    <div className="task-steps-head">
      <button type="button" className="task-steps-toggle" aria-expanded={open}
        onClick={() => { userToggled.current = true; setOpen(current => !current) }}>
        <span className="task-steps-lead" data-state={running ? 'running' : failedCount ? 'failed' : doneCount === steps.length ? 'done' : 'idle'} aria-hidden="true">
          {running
            ? <LoaderCircle size={13} className="working" />
            : failedCount > 0
              ? <CircleAlert size={13} />
              : doneCount === steps.length
                ? <Check size={12} />
                : <ListChecks size={13} />}
        </span>
        <span className="task-steps-label">步骤</span>
        <span className="task-steps-summary">{headline}</span>
        <span className="task-steps-count">{doneCount}/{steps.length}</span>
        <span className="task-steps-meter" aria-hidden="true"><i style={{ width: percent + '%' }} /></span>
        <ChevronDown size={13} className="task-steps-chevron" aria-hidden="true" />
      </button>
      {!running && <button type="button" className="task-steps-dismiss" aria-label="关闭步骤栏" title="关闭步骤栏"
        onClick={() => setDismissed(true)}><X size={13} /></button>}
    </div>
    {open && <ol className="task-steps-list">
      {steps.map((step, index) => <li key={index} className="task-step-item" data-status={step.status}>
        <span className="task-step-icon" aria-hidden="true">
          {step.status === 'done'
            ? <Check size={11} />
            : step.status === 'in_progress'
              ? <LoaderCircle size={12} className="working" />
              : step.status === 'failed'
                ? <CircleAlert size={12} />
                : step.status === 'skipped'
                  ? <Minus size={11} />
                  : <span className="task-step-dot" />}
        </span>
        <span className="task-step-title">{step.title}</span>
      </li>)}
    </ol>}
  </section>
}
