import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import phoneIcon from '../../../workbench/icons/device-mobile.svg'
import { desk } from '@/api/desk'
import { Button } from '@/components/ui/button'

declare global {
  interface Window {
    aiTeamMobileView?: {
      landscape(): boolean
      toggleLandscape(): Promise<void>
    }
  }
}

export function MobileLandscapeButton() {
  const [landscape, setLandscape] = useState(() => window.aiTeamMobileView?.landscape() === true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!desk?.isMobileWeb) return
    const sync = () => setLandscape(window.aiTeamMobileView?.landscape() === true)
    window.addEventListener('ai-team-landscape', sync)
    sync()
    return () => window.removeEventListener('ai-team-landscape', sync)
  }, [])
  if (!desk?.isMobileWeb || !window.aiTeamMobileView) return null
  const label = landscape ? '恢复竖屏视图' : '切换为横屏视图'
  return <Button type="button" className="rail-landscape" variant="ghost" title={label} aria-label={label}
    aria-pressed={landscape} disabled={busy} onClick={async () => {
      if (busy) return
      setBusy(true)
      try { await window.aiTeamMobileView?.toggleLandscape() }
      finally { setBusy(false) }
    }}><img src={phoneIcon} alt="" /></Button>
}

export function useMobileReading(viewKey: string | undefined) {
  const mobile = desk?.isMobileWeb === true
  const [readingKey, setReading] = useState<string>()
  const reading = mobile && !!viewKey && readingKey === viewKey
  const readingToggle = useRef<HTMLButtonElement>(null)
  const closeReading = useRef<HTMLButtonElement>(null)
  const position = useRef<{ node: HTMLElement; top: number; bottom: boolean } | null>(null)

  function toggleReading(next: boolean) {
    if (!mobile || !viewKey) return
    const node = document.querySelector<HTMLElement>('.chat-main :is(.chat-scroll, .run-timeline)')
    if (node) position.current = { node, top: node.scrollTop, bottom: node.scrollHeight - node.clientHeight - node.scrollTop < 5 }
    setReading(next ? viewKey : undefined)
  }
  useLayoutEffect(() => {
    const saved = position.current
    position.current = null
    if (!saved) return
    if (saved.node.isConnected) saved.node.scrollTop = saved.bottom ? saved.node.scrollHeight : saved.top
    ;(reading ? closeReading : readingToggle).current?.focus({ preventScroll: true })
  }, [reading])
  useEffect(() => {
    if (readingKey !== undefined && readingKey !== viewKey) setReading(undefined)
  }, [viewKey, readingKey])
  useEffect(() => {
    if (!reading) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) toggleReading(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [reading, viewKey])
  return { reading, readingToggle, closeReading, toggleReading }
}

// On mobile browsers the software keyboard may resize the visual viewport but
// not the layout viewport. Keep the focused editor and send button above it.
export function useMobileViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!desk?.isMobileWeb || !viewport) return
    const root = document.documentElement
    let frame = 0
    let restingHeight = viewport.height
    const update = () => {
      frame = 0
      const active = document.activeElement
      const textInput = active instanceof HTMLElement && (active.isContentEditable ||
        active.matches('textarea, input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=button])'))
      if (!textInput) restingHeight = viewport.height
      const keyboard = textInput && !document.body.classList.contains('mobile-force-landscape') &&
        viewport.scale === 1 && Math.max(window.innerHeight, restingHeight) - viewport.height > 100
      root.toggleAttribute('data-mobile-keyboard', keyboard)
      if (keyboard) root.style.setProperty('--mobile-usable-height', Math.floor(viewport.height) + 'px')
      else root.style.removeProperty('--mobile-usable-height')
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    const orientation = () => { restingHeight = window.innerHeight; schedule() }
    viewport.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', orientation)
    document.addEventListener('focusin', schedule)
    document.addEventListener('focusout', schedule)
    update()
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', orientation)
      document.removeEventListener('focusin', schedule)
      document.removeEventListener('focusout', schedule)
      root.removeAttribute('data-mobile-keyboard')
      root.style.removeProperty('--mobile-usable-height')
    }
  }, [])
}
