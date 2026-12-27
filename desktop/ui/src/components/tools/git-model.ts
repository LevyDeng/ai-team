import type { Chat, Project, Role } from '@/api/desk'
import type { DiffScope, GitFile, GitPatch, GitRefs, GitResult, GitStatus, GitTarget, GitTree, GitTrees, GitWrite } from '@/api/git'

export type DiffRequest = {
  title: string; scope: DiffScope | 'task'; path?: string; commit?: string; stash?: string
  ref?: string; refHead?: string; tipRef?: string; tipHead?: string; messageId?: string; review?: boolean
  sourceRoot?: string; sourceHead?: string; root?: string; targetHead?: string
}
export type Detail = DiffRequest & { patch: GitPatch; token: string }
export type OpenTree = (tree: GitTree, mode: 'files' | 'terminal' | 'setup') => Promise<void>
export type GitModel = {
  target: GitTarget; project: Project; chat?: Chat; roles: Role[]; state: GitStatus; refs?: GitRefs; trees?: GitTrees
  busy: boolean; readOnly: boolean; revision: number
  write: (action: GitWrite, values?: Record<string, unknown>, success?: string) => Promise<GitResult | undefined>
  show: (request: DiffRequest) => void
  generate: (roleId: string) => Promise<string | undefined>
  review: (detail?: Detail) => void; canReview: boolean
  openTree: OpenTree
  openChat: (id: string, projectId: string) => void
  report: (text: string, error?: boolean) => void
}

export const statusLabels: Record<string,string> = {
  A:'新增', M:'修改', D:'删除', R:'重命名', C:'复制', T:'类型变化', U:'冲突', '?':'未跟踪',
}
export function changeCode(file: GitFile, staged = false) {
  return file.conflict ? 'U' : file.untracked ? '?' : (staged || file.y === '.' ? file.x : file.y)
}
export function changeText(file: GitFile, staged = false) {
  return statusLabels[changeCode(file,staged)] || '变更'
}
export function changeFiles(state: GitStatus) {
  const files = state.files
  return [
    { title:'冲突', scope:'working', items:files.filter(file => file.conflict) },
    { title:'已暂存', scope:'staged', items:files.filter(file => !file.untracked && !file.conflict && file.x !== '.') },
    { title:'未暂存', scope:'working', items:files.filter(file => !file.untracked && !file.conflict && file.y !== '.') },
    { title:'未跟踪', scope:'untracked', items:files.filter(file => file.untracked) },
  ] as const
}
