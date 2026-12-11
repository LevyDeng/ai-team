import { useEffect, useRef, useState, type FormEvent } from 'react'
import { desk, type WorkspaceSnapshot } from '@/api/desk'
import type { WorkflowPriority } from '@/api/workflow'
import { Button } from '@/components/ui/button'
import { Feedback, useManagementAction } from './shared'
// @ts-expect-error Shared with the legacy renderer; this is the CommonJS export.
import ratings from '../../../../workbench/workflow-ratings.js'
import '../../../../workbench/workflow-ui.js'

declare global {
  interface Window {
    deskWorkflowRatings: { catalog(rules: WorkflowPriority[]): unknown }
    deskWorkflowUI: {
      priorityView(host: HTMLElement, options: {
        rules: () => WorkflowPriority[]; roles: () => WorkspaceSnapshot['roles']
        edit: (rule?: WorkflowPriority) => void
        icon: (name: string) => string; roleAvatar: (role: WorkspaceSnapshot['roles'][number]) => string
      }): () => void
      editPriority(host: HTMLElement, rule: WorkflowPriority | undefined,
        roles: WorkspaceSnapshot['roles'], catalog: unknown, remove: () => Promise<void>): () => WorkflowPriority
    }
  }
}
window.deskWorkflowRatings = ratings

const htmlEscape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] || char))
const priorityIcons: Record<string, string> = {
  plus: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin-inline-end:4px"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  search: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin-inline-end:4px"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  edit: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-2px;margin-inline-end:4px"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
}
function renderRoleAvatar(role: WorkspaceSnapshot['roles'][number]) {
  const src = role.avatarUrl?.startsWith('data:image/') ? role.avatarUrl : ''
  const inner = src ? `<img src="${htmlEscape(src)}" alt="" />` : htmlEscape((role.name || 'AI').slice(0, 2))
  return `<span class="avatar" aria-hidden="true" style="width:20px;height:20px;font-size:10px">${inner}</span>`
}

export function RolePriorities({ snapshot, close }: { snapshot: WorkspaceSnapshot; close: () => void }) {
  const [editing, setEditing] = useState<{ rule?: WorkflowPriority }>()
  const current = useRef(snapshot)
  current.current = snapshot
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLFieldSetElement>(null)
  const refresh = useRef<() => void>(undefined)
  const read = useRef<() => WorkflowPriority>(undefined)
  const action = useManagementAction()

  useEffect(() => {
    if (!host.current) return
    refresh.current = window.deskWorkflowUI.priorityView(host.current, {
      rules: () => current.current.workflowPriorities || [], roles: () => current.current.roles,
      edit: rule => setEditing({ rule }), icon: (name) => priorityIcons[name] || '', roleAvatar: renderRoleAvatar,
    })
    return () => { refresh.current = undefined }
  }, [])
  useEffect(() => refresh.current?.(), [snapshot.roles, snapshot.workflowPriorities])

  function save(value: WorkflowPriority | null) {
    return action.run(async () => {
      await desk!['workflow-priority-save'](editing?.rule?.id, value)
      setEditing(undefined)
    }, '无法保存角色优先级规则。')
  }
  useEffect(() => {
    if (!editor.current || !editing) return
    const candidates = current.current.roles.filter(role => !['slack-chat', 'gemini-web'].includes(role.engine || ''))
      .sort((a, b) => Number(a.enabled === false) - Number(b.enabled === false))
    read.current = window.deskWorkflowUI.editPriority(editor.current, editing.rule, candidates,
      ratings.catalog(current.current.workflowPriorities || []), async () => {
        if (confirm('删除这条优先级规则？')) await save(null)
      })
    return () => { read.current = undefined }
  }, [editing])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!read.current) return
    const value = read.current()
    void save(value)
  }

  return <div className="management-editor role-priorities-v2">
    <Button variant="ghost" onClick={close}>返回角色设置</Button>
    <Feedback {...action} />
    <div ref={host} hidden={!!editing} />
    {editing && <form onSubmit={submit}>
      <h2>{editing.rule ? '编辑优先级规则' : '新增优先级规则'}</h2>
      <fieldset disabled={action.busy} ref={editor} />
      <div className="management-actions">
        <Button type="button" variant="outline" disabled={action.busy} onClick={() => setEditing(undefined)}>返回规则列表</Button>
        <Button type="submit" disabled={action.busy}>保存规则</Button>
      </div>
    </form>}
  </div>
}
