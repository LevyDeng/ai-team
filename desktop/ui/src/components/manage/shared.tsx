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

export interface ManagementListItem {
  id: string
  label: string
  detail?: string
  portrait?: ReactNode
  badge?: boolean
  searchText?: string
}

export function ManagementList({ title, items, selected, choose, searchable, children }: {
  title: string; items: ManagementListItem[]
  selected?: string; choose: (id: string) => void; searchable?: boolean; children?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const showSearch = searchable ?? false
  const needle = showSearch ? query.trim().toLocaleLowerCase() : ''
  const visible = needle ? items.filter((item) =>
    [item.label, item.detail, item.searchText].filter(Boolean).join(' ').toLocaleLowerCase().includes(needle)) : items
  return <aside className="management-list" id="management-sidebar" aria-label={title} tabIndex={-1}>
    <header><h2>{title}</h2>{children}</header>
    {showSearch && <div className="management-list-search">
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder={'搜索' + title + '…'} aria-label={'搜索' + title} />
    </div>}
    <ul>{visible.map(({ id, label, detail, portrait, badge }) => <li key={id}>
      <Button variant="ghost" aria-current={selected === id ? 'true' : undefined}
        aria-label={badge ? label + '，有可用更新' : undefined} onClick={() => choose(id)}>
        {portrait}<span><strong>{label}{badge && <i className="management-list-badge" aria-hidden="true" />}</strong>{detail && <small>{detail}</small>}</span>
      </Button>
    </li>)}</ul>
    {!visible.length && <p>{needle ? '没有匹配项' : '暂无记录'}</p>}
  </aside>
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="management-section"><h3>{title}</h3>{children}</section>
}
