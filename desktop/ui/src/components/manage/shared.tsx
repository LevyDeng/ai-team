import { useRef, useState, type ReactNode } from 'react'
import { actionError } from '@/api/desk'
import { Button } from '@/components/ui/button'

export function useManagementAction() {
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function run(operation: () => Promise<void>, fallback: string) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await operation() }
    catch (reason) { setError(actionError(reason, fallback)) }
    finally { locked.current = false; setBusy(false) }
  }
  return { busy, error, notice, run, setNotice }
}

export function Feedback({ error, notice, busy }: { error: string; notice: string; busy: boolean }) {
  return <>{busy && <p role="status">正在处理…</p>}
    {error && <p className="management-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}</>
}

export function ManagementList({ title, items, selected, choose, children }: {
  title: string; items: { id: string; label: string; detail?: string; portrait?: ReactNode }[]
  selected?: string; choose: (id: string) => void; children?: ReactNode
}) {
  return <aside className="management-list" aria-label={title}>
    <header><h2>{title}</h2>{children}</header>
    <ul>{items.map(({ id, label, detail, portrait }) => <li key={id}>
      <Button variant="ghost" aria-current={selected === id ? 'true' : undefined} onClick={() => choose(id)}>
        {portrait}<span><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
      </Button>
    </li>)}</ul>
    {!items.length && <p>暂无记录</p>}
  </aside>
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="management-section"><h3>{title}</h3>{children}</section>
}
