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

export default function WorkflowGraph({ draft, roles, chats, reader, readOnly, progress }: {
  draft: Record<string, unknown>; roles: Role[]; chats: Chat[]; reader: RefObject<ReadGraph | null>; readOnly?: boolean; progress?: ProgressFrame[]
}) {
  const host = useRef<HTMLDivElement>(null)
  const [initial] = useState({ draft, roles, chats })
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    let current = true
    void loadGraph().then(() => {
      if (!current || !host.current) return
      reader.current = window.deskGraphWorkflow!.mount(host.current, initial.roles, initial.draft, { chats: initial.chats, readOnly })
      setStatus('ready')
    }).catch(() => { if (current) setStatus('failed') })
    return () => { current = false; reader.current = null }
  }, [initial, reader, readOnly])
  useEffect(() => { if (status === 'ready') reader.current?.setProgress(progress || []) }, [reader, status, progress])

  return <>
    {status === 'loading' && <p role="status">正在加载工作流画布…</p>}
    {status === 'failed' && <p role="alert">无法加载工作流画布，请关闭面板后重试。</p>}
    <div className="graph-editor-host" ref={host} hidden={status !== 'ready'}>
      <div className="graph-workspace">
        <div className="graph-toolbar">
          <Button type="button" variant="outline" size="sm" className="graph-add">添加节点</Button>
          <Button type="button" variant="ghost" size="sm" className="graph-zoom-in" aria-label="放大画布">＋</Button>
          <Button type="button" variant="ghost" size="sm" className="graph-zoom-out" aria-label="缩小画布">−</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => reader.current?.fit()}>适应画布</Button>
        </div>
        <div className="graph-canvas" tabIndex={0} aria-label="工作流节点画布" />
      </div>
      <div className="graph-inspector" />
    </div>
  </>
}
