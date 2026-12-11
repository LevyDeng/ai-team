import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Chat, Role } from '@/api/desk'
import { Button } from '@/components/ui/button'
import runtimeUrl from '../../../../node_modules/drawflow/dist/drawflow.min.js?url'
import editorUrl from '../../../../workbench/graph-workflow-ui.js?url'
import '../../../../node_modules/drawflow/dist/drawflow.min.css'
import './workflow-graph.css'

export type ProgressFrame = { nodeId: string; [key: string]: unknown }
export type ReadGraph = (() => Record<string, unknown>) & { fit(): void; setProgress(frames: ProgressFrame[]): void }
declare global {
  interface Window {
    deskGraphWorkflow?: { mount(root: HTMLElement, roles: Role[], draft: Record<string, unknown>, options: { chats: Chat[]; readOnly?: boolean }): ReadGraph }
  }
}

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = () => resolve()
    script.onerror = () => { script.remove(); reject(new Error('工作流画布组件加载失败。')) }
    document.head.append(script)
  })
}

let loading: Promise<void> | undefined
function loadGraph() {
  if (!loading) {
    loading = loadScript(runtimeUrl).then(() => loadScript(editorUrl)).catch((error) => {
      loading = undefined
      throw error
    })
  }
  return loading
}

function cleanupGraphHost(root: HTMLElement) {
  root.querySelectorAll('.graph-breadcrumb').forEach((node) => node.remove())
  const toolbar = root.querySelector('.graph-toolbar')
  if (toolbar) {
    for (const child of [...toolbar.children]) {
      if (!child.hasAttribute('data-react-toolbar')) child.remove()
    }
  }
  const add = root.querySelector<HTMLButtonElement>('.graph-add')
  if (add) { add.hidden = false; add.disabled = false; add.onclick = null }
  const zoomIn = root.querySelector<HTMLButtonElement>('.graph-zoom-in')
  if (zoomIn) zoomIn.onclick = null
  const zoomOut = root.querySelector<HTMLButtonElement>('.graph-zoom-out')
  if (zoomOut) zoomOut.onclick = null
  root.querySelectorAll('.graph-canvas').forEach((node) => node.remove())
  const inspector = root.querySelector<HTMLElement>('.graph-inspector')
  if (inspector) inspector.innerHTML = ''
}

export default function WorkflowGraph({ draft, roles, chats, reader, readOnly, progress }: {
  draft: Record<string, unknown>; roles: Role[]; chats: Chat[]; reader: RefObject<ReadGraph | null>; readOnly?: boolean; progress?: ProgressFrame[]
}) {
  const host = useRef<HTMLDivElement>(null)
  const draftRef = useRef(draft)
  const rolesRef = useRef(roles)
  const chatsRef = useRef(chats)
  draftRef.current = draft
  rolesRef.current = roles
  chatsRef.current = chats
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')

  useEffect(() => {
    let current = true
    const root = host.current
    void loadGraph().then(() => {
      if (!current || !root) return
      cleanupGraphHost(root)
      const workspace = root.querySelector('.graph-workspace')
      if (!workspace) return
      const canvas = document.createElement('div')
      canvas.className = 'graph-canvas'
      canvas.tabIndex = 0
      canvas.setAttribute('aria-label', '工作流节点画布')
      workspace.append(canvas)
      reader.current = window.deskGraphWorkflow!.mount(root, rolesRef.current, draftRef.current, { chats: chatsRef.current, readOnly })
      setStatus('ready')
    }).catch(() => { if (current) setStatus('failed') })
    return () => {
      current = false
      reader.current = null
      if (root) cleanupGraphHost(root)
    }
  }, [reader, readOnly])

  useEffect(() => {
    if (status !== 'ready') return
    const root = host.current
    let raf = requestAnimationFrame(() => reader.current?.fit())
    let prevWidth = root?.clientWidth || 0
    const observer = root ? new ResizeObserver(() => {
      const nextWidth = root.clientWidth
      if (prevWidth === 0 && nextWidth > 0) {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => reader.current?.fit())
      }
      prevWidth = nextWidth
    }) : undefined
    if (root && observer) observer.observe(root)
    return () => {
      cancelAnimationFrame(raf)
      observer?.disconnect()
    }
  }, [reader, status])

  useEffect(() => { if (status === 'ready') reader.current?.setProgress(progress || []) }, [reader, status, progress])

  return <>
    {status === 'loading' && <p role="status">正在加载工作流画布…</p>}
    {status === 'failed' && <p role="alert">无法加载工作流画布，请关闭面板后重试。</p>}
    <div className="graph-editor-host" ref={host} hidden={status !== 'ready'}>
      <div className="graph-workspace">
        <div className="graph-toolbar">
          <Button type="button" variant="outline" size="sm" className="graph-add" data-react-toolbar="true">添加节点</Button>
          <Button type="button" variant="ghost" size="sm" className="graph-zoom-in" aria-label="放大画布" data-react-toolbar="true">＋</Button>
          <Button type="button" variant="ghost" size="sm" className="graph-zoom-out" aria-label="缩小画布" data-react-toolbar="true">−</Button>
          <Button type="button" variant="ghost" size="sm" data-react-toolbar="true" onClick={() => reader.current?.fit()}>适应画布</Button>
        </div>
      </div>
      <div className="graph-inspector" />
    </div>
  </>
}
