import { useCallback, useEffect, useState } from 'react'
import { actionError, desk, type Chat, type Project } from './desk'

export type GitTarget = { projectId: string; chatId?: string; directory: number }
export type GitDirectory = { path: string; locationId: string; worktreeRoot?: string; worktreeSetup?: string }
export type GitBinding = {
  locationId: string; projectPath: string; root: string; path: string; baseBranch?: string; baseHead?: string
}
export type GitChoice = {
  directory: number; mode: 'default' | 'bind' | 'new'; name?: string; folder?: string; root?: string
  existing?: boolean; ref?: string; refHead?: string
}
export type GitFile = { path: string; original?: string; x: string; y: string; untracked?: boolean; conflict?: boolean; submodule?: boolean }
export type GitChat = { id: string; name: string; projectId: string; running: boolean; role?: string }
export type GitVisit = {
  id: string; root: string; branch: string; head: string; at: number
  status: 'available' | 'removed' | 'replaced' | 'unavailable'
  currentRoot?: string; currentBranch?: string; currentHead?: string
}
export type GitStatus = {
  head: string; branch: string; upstream: string; ahead: number; behind: number; files: GitFile[]
  root: string; configuredRoot: string; folder: string; relative: string; chats: GitChat[]; token: string
}
export type GitOrigin = {
  kind: 'recorded' | 'inferred' | 'history' | 'branch' | 'unknown'
  branch?: string; baseBranch?: string; baseHead?: string; createdAt?: number; existing?: boolean; remote?: boolean
  parentRoot?: string; sourceRoot?: string; changed?: boolean; merged?: boolean; pending?: boolean
}
export type GitTree = {
  path: string
  root: string; main: boolean; branch: string; head: string; current: boolean; configured: boolean
  locked?: string | boolean; prunable?: string | boolean; bare?: boolean; unavailable?: boolean
  chats: GitChat[]; previousChats?: { id:string; name:string; projectId:string; at:number }[]
  projects: string[]; dirty?: number; terminals: number; token: string; origin?: GitOrigin
}
export type GitTrees = {
  entries: GitTree[]; current: string; configuredRoot: string; parent: string
  history: GitVisit[]; mixed: boolean; groupSize: number; switchBlocked?: string
}
export type GitBranch = {
  name: string; ref: string; head: string; remote: boolean; upstream: string; remoteName: string; remoteRef: string
}
export type GitRefs = { branches: GitBranch[]; remotes: string[] }
export type GitCommit = { id: string; parents: string[]; at: number; author: string; subject: string; labels: string }
export type GitStash = { id: string; at: number; name: string; subject: string }
export type GitChange = {
  projectPath: string; locationId: string; root: string; branch: string; base: string; head: string; startBranch: string
  added: number; removed: number; files: number; count: number; untracked: number; dirty: number; initialDirty: number
}
export type DiffScope = 'working' | 'untracked' | 'staged' | 'commit' | 'compare' | 'stash' | 'worktree'
export type GitPatch = {
  text: string; truncated: boolean; digest: string; token?: string; message?: string
  added?: number; removed?: number; files?: { path: string; original?: string; added: number; removed: number; binary?: boolean }[]; count?: number
  commits?: GitCommit[]; more?: boolean; summary?: GitChange; committedOnly?: boolean
}
export type GitPage = 'changes' | 'history' | 'branches' | 'trees' | 'stashes'
export type GitOpen = {
  directory: number; page?: GitPage; messageId?: string; review?: boolean; file?: GitFile; create?: boolean
}
export type GitRequest = GitOpen & { chatId?: string; sequence: number }
export type GitWrite = 'parallel' | 'stage' | 'unstage' | 'discard' | 'commit' | 'switch' | 'branch-create' | 'branch-delete' |
  'merge' | 'fetch' | 'push' | 'pull' | 'stash-save' | 'stash-apply' | 'stash-drop' | 'worktree-add' |
  'worktree-remove' | 'worktree-lock' | 'worktree-unlock' | 'bind' | 'integrate' | 'integrate-parent'
export type GitResult = { ok?: boolean; blocked?: boolean; conflicts?: string[]; binding?: GitBinding; branch?: string; warning?: string; chatIds?: string[] }
type GitResponses = {
  'removal-info': { ignored:string[]; total:number; ignoredToken:string }
  status: GitStatus; refs: GitRefs; log: { commits: GitCommit[]; more: boolean }; stashes: GitStash[]; trees: GitTrees
  diff: GitPatch; task: GitPatch; message: { message: string }
} & Record<GitWrite, GitResult>

export async function git<A extends keyof GitResponses>(target: GitTarget, action: A, params: Record<string, unknown> = {}) {
  if (!desk?.git) throw new Error('请更新工作台以使用 Git 功能。')
  const result = await desk.git({ ...params, ...target, action })
  if (result && typeof result === 'object' && 'statusError' in result) throw new Error(String(result.statusError))
  return result as GitResponses[A]
}

export function bindingFor(chat: Chat | undefined, directory?: GitDirectory) {
  return chat?.gitWorktrees?.find(item => item.locationId === directory?.locationId && item.projectPath === directory.path)
}

export function workingPath(project: Project, chat: Chat | undefined, directory: number) {
  const config = project.directories[directory]
  return bindingFor(chat, config)?.path || config?.path
}

export function directoryFor(project: Project, change: GitChange) {
  return project.directories.findIndex(item => item.path === change.projectPath && item.locationId === change.locationId)
}

export function fileScope(file: GitFile): DiffScope {
  return file.untracked ? 'untracked' : file.y !== '.' || file.conflict ? 'working' : 'staged'
}

export function refParams(branch?: GitBranch) {
  return branch ? { ref: branch.ref, refHead: branch.head } : {}
}

export const short = (oid?: string) => oid?.slice(0, 8) || '尚无提交'
export const branchName = (branch?: string, head?: string) => branch || (head ? '分离头指针 · ' + short(head) : '尚无提交')

const requests = new Map<string, Promise<GitStatus>>()
const listeners = new Set<(id: string) => void>()

export function invalidateGit(projectId: string) {
  for (const key of requests.keys()) if (JSON.parse(key)[0] === projectId) requests.delete(key)
  for (const listener of listeners) listener(projectId)
}

export function useGitStatus(target: GitTarget, path: string | undefined, active = true, trigger?: string) {
  const {projectId, chatId, directory} = target
  const key = JSON.stringify([projectId,chatId,directory,path])
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(n => n + 1), [])
  const [value, setValue] = useState<{ key: string; data?: GitStatus; error?: string }>()
  useEffect(() => {
    if (!active || !path || !desk?.git) return
    let mounted = true
    let loading = false
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      clearTimeout(timer)
      if (!mounted || document.hidden || loading) return
      loading = true
      const pending = requests.get(key) ?? git({projectId,chatId,directory},'status',{passive:true})
      let delay = 12000
      requests.set(key,pending)
      try {
        const data = await pending
        if (mounted) setValue({ key, data })
      } catch (reason) {
        delay = 60000
        if (mounted) setValue({ key, error:actionError(reason,'无法读取 Git 状态，请检查目录和连接。') })
      } finally {
        loading = false
        if (requests.get(key) === pending) requests.delete(key)
        if (mounted) timer = setTimeout(load, delay)
      }
    }
    const update = (id: string) => { if (id === projectId) refresh() }
    listeners.add(update)
    document.addEventListener('visibilitychange', load)
    window.addEventListener('focus', load)
    // Coalesce quick chat switches and cancel work for a renderer that is closing.
    timer = setTimeout(load, 100)
    return () => {
      mounted = false
      clearTimeout(timer)
      listeners.delete(update)
      document.removeEventListener('visibilitychange', load)
      window.removeEventListener('focus', load)
    }
  }, [active,projectId,chatId,directory,key,path,refresh,version,trigger])
  return {data:active && key === value?.key ? value.data : undefined, error:active && key === value?.key ? value.error : '', refresh}
}
