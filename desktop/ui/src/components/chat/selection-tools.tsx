import { useLayoutEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Bold, Code, CodeXml, Italic, Link } from 'lucide-react'
import { formats } from './markdown-edit'

const icons = { b: Bold, i: Italic, e: Code, C: CodeXml, k: Link }

// A textarea exposes character offsets but no selection rectangles.
function selectionPosition(node: HTMLTextAreaElement) {
  const { selectionStart, selectionEnd, value } = node
  if (selectionStart === selectionEnd || document.activeElement !== node) return
  const box = node.getBoundingClientRect()
  const style = getComputedStyle(node)
  const mirror = document.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', top: '0', left: '0', width: node.clientWidth + 'px',
    boxSizing: 'border-box', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', font: style.font,
    lineHeight: style.lineHeight, padding: style.padding, letterSpacing: style.letterSpacing, tabSize: style.tabSize,
  })
  const span = document.createElement('span')
  span.textContent = value.slice(selectionStart, selectionEnd)
  mirror.append(value.slice(0, selectionStart), span, value.slice(selectionEnd))
  document.body.append(mirror)
  const rect = [...span.getClientRects()].find(item => item.bottom > node.scrollTop && item.top < node.scrollTop + node.clientHeight)
  mirror.remove()
  if (!rect) return
  return {
    left: Math.max(94, Math.min(innerWidth - 94, box.left + rect.left + rect.width / 2)),
    top: Math.max(6, box.top + rect.top - node.scrollTop - 46),
  }
}

export function SelectionTools({ input, value, enabled, inline, format }: {
  input: RefObject<HTMLTextAreaElement | null>; value: string; enabled: boolean; inline?: boolean; format: (key: string) => void
}) {
  const [position, setPosition] = useState<ReturnType<typeof selectionPosition>>()
  const [hasSelection, setHasSelection] = useState(false)
  useLayoutEffect(() => {
    const node = input.current
    if (!node) return
    function update() {
      if (!node) return
      node.style.setProperty('--fade-top', node.scrollTop > 1 ? '15px' : '0px')
      node.style.setProperty('--fade-bottom', node.scrollHeight - node.clientHeight - node.scrollTop > 1 ? '15px' : '0px')
      const selected = enabled && document.activeElement === node && node.selectionStart !== node.selectionEnd
      setHasSelection(selected)
      setPosition(!inline && selected ? selectionPosition(node) : undefined)
    }
    const observer = new ResizeObserver(update)
    observer.observe(node)
    const abort = new AbortController()
    const { signal } = abort
    document.addEventListener('selectionchange', update, { signal })
    node.addEventListener('blur', update, { signal })
    node.addEventListener('focus', update, { signal })
    node.addEventListener('scroll', update, { signal })
    window.addEventListener('resize', update, { signal })
    update()
    return () => { abort.abort(); observer.disconnect() }
  }, [input, value, enabled, inline])
  if (!enabled) return null
  if (inline) {
    if (!hasSelection) return null
    return <div className="format-actions format-actions-inline" role="group" aria-label="Markdown 格式">
      {formats.map(([key, label]) => {
        const Icon = icons[key]
        return <button key={key} type="button" title={label} aria-label={label}
          onPointerDown={event => event.preventDefault()} onClick={() => format(key)}><Icon size={15} /></button>
      })}
    </div>
  }
  if (!position) return null
  return createPortal(<div className="format-actions" style={position} role="group" aria-label="Markdown 格式">
    {formats.map(([key, label]) => {
      const Icon = icons[key]
      return <button key={key} type="button" title={label} aria-label={label}
        onPointerDown={event => event.preventDefault()} onClick={() => format(key)}><Icon size={15} /></button>
    })}
  </div>, document.body)
}
