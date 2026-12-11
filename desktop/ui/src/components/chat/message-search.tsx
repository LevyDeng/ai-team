import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { desk, type Chat, type Message, type WorkspaceSnapshot } from '@/api/desk'
import { Button } from '@/components/ui/button'
import './message-search.css'

export interface SearchLocation { id: string; chatId: string; projectId: string }
export interface MessageJump extends SearchLocation { sequence: number }
interface Match { id: string; chatId?: string; projectId?: string; kind: Message['kind']; roleName?: string; excerpt: string }
interface Results { total: number; matches: Match[] }
type SearchMethod = 'chat-search' | 'other-chats-search'
const pageSize = 30
const searchApi = desk as (typeof desk & Record<SearchMethod, (chatId: string, query: string, offset: number) => Promise<Results>>)

export function MessageSearch({ chat, snapshot, onJump, close }: {
  chat: Chat; snapshot: WorkspaceSnapshot
  onJump: (location: SearchLocation) => void; close: () => void
}) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<SearchMethod>('chat-search')
  const [offset, setOffset] = useState(0)
  const [result, setResult] = useState<{ key: string; data?: Results; error?: boolean }>()
  const [retry, setRetry] = useState(0)
  const [jumpError, setJumpError] = useState('')
  const needle = query.trim()
  const key = JSON.stringify([chat.id, scope, needle, offset, retry])
  const current = result?.key === key ? result : undefined
  const pending = Boolean(needle && !current)
  const data = current?.data

  useEffect(() => {
    if (!searchApi || !needle) return
    let active = true
    const timer = setTimeout(() => {
      void searchApi[scope](chat.id, needle, offset).then(data => {
        if (active) setResult({ key, data })
      }, () => { if (active) setResult({ key, error: true }) })
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [chat.id, scope, needle, offset, key])

  function openMatch(match: Match) {
    const chatId = match.chatId || chat.id
    const projectId = match.projectId || chat.projectId
    if (!snapshot.chats.some(candidate => candidate.id === chatId && candidate.projectId === projectId)) {
      setJumpError('找不到该对话，可能已被删除。')
      return
    }
    onJump({ id: match.id, chatId, projectId })
  }

  return <section className="message-search-panel">
    <h2>搜索消息</h2>
    <label className="message-search-input"><Search aria-hidden="true" size={16} />
      <input type="search" aria-label="搜索消息内容" placeholder="输入关键词" maxLength={300} autoFocus value={query}
        onChange={event => { setQuery(event.target.value); setOffset(0); setJumpError('') }} />
    </label>
    <div className="message-search-actions" role="group" aria-label="搜索范围">
      <Button size="sm" variant={scope === 'chat-search' ? 'secondary' : 'ghost'} aria-pressed={scope === 'chat-search'}
        onClick={() => { setScope('chat-search'); setOffset(0); setJumpError('') }}>当前对话</Button>
      <Button size="sm" variant={scope === 'other-chats-search' ? 'secondary' : 'ghost'} aria-pressed={scope === 'other-chats-search'}
        onClick={() => { setScope('other-chats-search'); setOffset(0); setJumpError('') }}>其他会话和项目</Button>
    </div>
    {pending && <p role="status">正在搜索…</p>}
    {current?.error && <p role="alert">搜索失败。 <Button size="sm" variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button></p>}
    {jumpError && <p role="alert">{jumpError}</p>}
    {data && !data.total && <p role="status">{scope === 'chat-search' ? '当前对话没有匹配的消息。' : '其他会话和项目没有匹配的消息。'}</p>}
    {data && data.total > 0 && <>
      {!!data.matches.length && <p role="status">第 {offset + 1}–{offset + data.matches.length} 条，共 {data.total} 条匹配</p>}
      <ul className="message-search-results">
        {data.matches.map(match => {
          const source = match.chatId ? snapshot.chats.find(candidate => candidate.id === match.chatId) : undefined
          const project = source && snapshot.projects.find(candidate => candidate.id === source.projectId)
          const author = match.roleName || ({ user: '我', assistant: '角色', system: '系统', skill: '技能' })[match.kind] || '消息'
          return <li key={(match.chatId || chat.id) + ':' + match.id}><button type="button" onClick={() => openMatch(match)}>
            {source && <small>{project?.name || '项目'} / {source.name}</small>}
            <strong>{author}</strong><span>{match.excerpt}</span>
          </button></li>
        })}
      </ul>
    </>}
    <footer>
      {offset > 0 && <Button size="sm" variant="outline" disabled={pending} onClick={() => setOffset(Math.max(0, offset - pageSize))}>上一页</Button>}
      {data && offset + data.matches.length < data.total && <Button size="sm" variant="outline" disabled={pending}
        onClick={() => setOffset(offset + pageSize)}>下一页</Button>}
      <Button variant="ghost" onClick={close}>关闭</Button>
    </footer>
  </section>
}
