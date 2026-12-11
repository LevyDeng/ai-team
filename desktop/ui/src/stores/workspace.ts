import { create } from 'zustand'
import { desk, type WorkspaceSnapshot } from '@/api/desk'

interface WorkspaceState {
  snapshot: WorkspaceSnapshot | null
  connection: 'connecting' | 'ready' | 'unavailable'
  fullScreen: boolean
}

export const useWorkspace = create<WorkspaceState>(() => ({
  snapshot: null,
  connection: 'connecting',
  fullScreen: false,
}))

export function connectWorkspace() {
  if (!desk) {
    useWorkspace.setState({ connection: 'unavailable' })
    return
  }

  let active = true
  let receivedUpdate = false
  const receive = (snapshot: WorkspaceSnapshot) => {
    useWorkspace.setState({ snapshot, connection: 'ready' })
  }
  const unsubscribe = desk.on('state', (snapshot) => {
    receivedUpdate = true
    receive(snapshot)
  })
  const unsubscribeFullScreen = desk.on('ui-full-screen', (fullScreen) => {
    useWorkspace.setState({ fullScreen })
  })
  void desk.snapshot().then((snapshot) => {
    if (active && !receivedUpdate) receive(snapshot)
  }).catch(() => {
    if (active && !receivedUpdate) useWorkspace.setState({ connection: 'unavailable' })
  })

  return () => {
    active = false
    unsubscribe()
    unsubscribeFullScreen()
  }
}
