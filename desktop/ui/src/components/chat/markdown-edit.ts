import type { KeyboardEvent } from 'react'

export const formats = [
  ['b', '粗体', '**', '**'], ['i', '斜体', '*', '*'], ['e', '行内代码', '`', '`'],
  ['C', '代码块', '```\n', '\n```'], ['k', '链接', '[', '](https://)'],
] as const

export function wrapMarkdown(input: HTMLTextAreaElement, key: string) {
  const format = formats.find(item => item[0] === key)
  if (!format) return
  const { value, selectionStart: start, selectionEnd: end } = input
  const selected = value.slice(start, end)
  const [, , left, right] = format
  const link = key === 'k' && selected
  const caret = link ? end + 3 : start + left.length
  return { value: value.slice(0, start) + left + selected + right + value.slice(end),
    start: caret, end: caret + (link ? 8 : selected.length) }
}

export function markdownEdit(event: KeyboardEvent<HTMLTextAreaElement>, newline: boolean) {
  const { value, selectionStart: start, selectionEnd: end } = event.currentTarget
  if (event.altKey) return
  const modified = event.ctrlKey || event.metaKey
  if (modified) {
    const key = event.key.toLowerCase()
    return wrapMarkdown(event.currentTarget, event.shiftKey ? key.toUpperCase() : key)
  }
  if (start !== end || (!newline && event.key !== 'Tab')) return
  const line = value.slice(0, start).lastIndexOf('\n') + 1
  const match = /^(\s*)([-*+]|(\d+)\.)( +)(.*)$/.exec(value.slice(line, start))
  if (!match || (value.slice(0, line).match(/^\s*```/gm)?.length || 0) % 2) return
  const [, indent, bullet, number, space, body] = match
  let from = start
  let insert = ''
  if (event.key === 'Tab') {
    if (event.shiftKey && !indent) return
    from = line
    insert = (event.shiftKey ? indent.replace(/^( {1,2}|\t)/, '') : '  ' + indent) + bullet + space + body
  } else if (!body.trim() && !value.slice(end).split('\n', 1)[0].trim()) {
    from = line
  } else {
    insert = '\n' + indent + (number ? String(Number(number) + 1) + '.' : bullet) + ' '
  }
  return { value: value.slice(0, from) + insert + value.slice(end), start: from + insert.length, end: from + insert.length }
}
