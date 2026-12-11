import { useEffect, useState } from 'react'
import { desk, type TerminalInfo } from '@/api/desk'

export type TerminalChannel = 'terminal' | 'agent-terminal'

export function sessionsRequest(channel: TerminalChannel) {
  return channel === 'terminal' ? desk!.terminals() : desk!['agent-terminals']()
}

export function useSessions(channel: TerminalChannel) {
  const [sessions, setSessions] = useState<TerminalInfo[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!desk) return
    let active = true
    let generation = 0
    function refresh() {
      const request = ++generation
      void sessionsRequest(channel).then((result) => {
        if (active && request === generation) { setSessions(result); setError('') }
      }).catch(() => { if (active && request === generation) setError('无法查询终端状态。') })
    }
    const unsubscribe = desk.on(channel, (event) => { if (event.type !== 'data') refresh() })
    refresh()
    return () => { active = false; unsubscribe() }
  }, [channel])
  return { sessions, error }
}
