import { createPortal } from 'react-dom'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, X } from 'lucide-react'

export function ImageViewer({ name, src, close, step, children }: {
  name: string; src?: string; close: () => void; step?: (delta: number) => void; children?: ReactNode
}) {
  const [fitRatio, setFitRatio] = useState(1)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  const img = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const node = img.current
    if (!node) return
    const observer = new ResizeObserver(() => {
      if (node.naturalWidth) setFitRatio(node.clientWidth / node.naturalWidth)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [src])
  function zoom(factor: number) {
    setScale(value => Math.min(32, Math.max(0.2, value * factor)))
  }
  function reset(actual = false) {
    const node = img.current
    setScale(actual && node?.clientWidth ? node.naturalWidth / node.clientWidth : 1)
    setOffset({ x: 0, y: 0 })
  }
  return createPortal(<dialog className="chat-lightbox" aria-label="图片预览" ref={node => { if (node && !node.open) node.showModal() }}
    onClose={close} onKeyDown={event => {
      if (event.key === 'ArrowLeft') step?.(-1)
      if (event.key === 'ArrowRight') step?.(1)
    }}>
    <header><strong title={name}>{name}</strong><button type="button" aria-label="关闭预览" onClick={close}><X /></button></header>
    <div className="image-stage" onClick={event => { if (event.target === event.currentTarget) close() }}
      onWheel={event => zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15)}>
      {src && <img ref={img} src={src} alt={name} draggable={false} onLoad={() => reset()}
        style={{ transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + scale + ')' }}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX - offset.x, y: event.clientY - offset.y }
        }} onPointerMove={event => {
          if (drag.current) setOffset({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y })
        }} onLostPointerCapture={() => { drag.current = null }} />}
      {step && <>
        <button type="button" aria-label="上一张" onClick={() => step(-1)}><ChevronLeft /></button>
        <button type="button" aria-label="下一张" onClick={() => step(1)}><ChevronRight /></button>
      </>}
    </div>
    <footer>
      <div className="image-zoom">
        <button type="button" aria-label="缩小" onClick={() => zoom(0.8)}><Minus /></button>
        <button type="button" title="适应窗口" onClick={() => reset()}>{Math.round(scale * fitRatio * 100)}%</button>
        <button type="button" aria-label="放大" onClick={() => zoom(1.25)}><Plus /></button>
        <button type="button" title="原始尺寸" onClick={() => reset(true)}>1:1</button>
      </div>
      {children}
    </footer>
  </dialog>, document.body)
}
