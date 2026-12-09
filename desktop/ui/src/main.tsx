import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, Folder, MessageCircle, Palette } from 'lucide-react'
import { desk, themePreferences, type ThemePreference } from '@/api/desk'
import { Button } from '@/components/ui/button'
import { connectWorkspace, useWorkspace } from '@/stores/workspace'
import brandIcon from '../../workbench/icons/app-icon-v2.svg'
import './styles/index.css'

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
function subscribeColorScheme(notify: () => void) {
  colorScheme.addEventListener('change', notify)
  return () => colorScheme.removeEventListener('change', notify)
}

function App() {
  const snapshot = useWorkspace((state) => state.snapshot)
  const connection = useWorkspace((state) => state.connection)
  const fullScreen = useWorkspace((state) => state.fullScreen)
  const darkSystem = useSyncExternalStore(subscribeColorScheme, () => colorScheme.matches)
  const preference = snapshot?.settings.theme ?? 'system'
  const theme = preference === 'system' ? (darkSystem ? 'dark' : 'light') : preference
  const [pendingTheme, setPendingTheme] = useState<ThemePreference>()
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState('')

  useEffect(connectWorkspace, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  async function changeTheme(value: ThemePreference) {
    if (!desk) return
    setError('')
    setPendingTheme(value)
    try {
      await desk['theme-set'](value)
    } catch {
      setError('无法保存主题，请重试。')
    } finally {
      setPendingTheme(undefined)
    }
  }

  async function switchToLegacy() {
    if (!desk) return
    setError('')
    setSwitching(true)
    try {
      await desk['ui-legacy']()
    } catch {
      setError('无法切换到旧版工作台，请重试。')
    } finally {
      setSwitching(false)
    }
  }

  return (
    <div className="workspace" data-platform={desk?.platform} data-full-screen={fullScreen}>
      <header className="titlebar">
        <div className="brand"><img src={brandIcon} alt="" />AI 小队</div>
        <div className="title-actions">
          <label className="theme-picker">
            <Palette aria-hidden="true" size={16} />
            <span className="sr-only">界面主题</span>
            <select value={pendingTheme ?? preference} disabled={!snapshot || pendingTheme !== undefined}
              onChange={(event) => void changeTheme(event.target.value as ThemePreference)}>
              {themePreferences.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <Button variant="ghost" size="sm" disabled={!desk || switching} onClick={() => void switchToLegacy()}>
            <ArrowLeft data-icon="inline-start" aria-hidden="true" />返回旧版
          </Button>
        </div>
      </header>
      <aside className="rail" aria-label="工作区"><Folder size={20} aria-hidden="true" /></aside>
      <aside className="projects">
        <h2>项目</h2>
        {connection === 'connecting' && <p role="status">正在读取项目…</p>}
        {connection === 'unavailable' && <p role="status">未连接到工作台</p>}
        {snapshot?.projects.length === 0 && <p>暂无项目</p>}
        <ul>{snapshot?.projects.map((project) => <li key={project.id}><Folder size={15} aria-hidden="true" /><span>{project.name}</span></li>)}</ul>
        {snapshot && <footer>版本 {snapshot.appVersion}</footer>}
      </aside>
      <main>
        <div className="reading-column">
          <MessageCircle size={24} aria-hidden="true" />
          <h1>对话</h1>
          <p>当前预览支持项目读取和主题切换。发消息和管理项目请使用旧版。</p>
          {error && <p role="alert">{error}</p>}
        </div>
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
