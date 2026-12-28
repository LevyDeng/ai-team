import type { ModelOffering } from '@/api/management'

let nextId = 0

export function attachModelMenu(input: HTMLInputElement, choose: (id: string) => void, onOpen?: () => void, scope: 'chat' | 'role' = 'chat') {
  const abort = new AbortController()
  const { signal } = abort
  const menu = document.createElement('div')
  menu.className = 'model-menu'
  menu.popover = 'manual'
  menu.innerHTML = '<div role="listbox" aria-label="可选模型"></div>'
  const list = menu.lastElementChild as HTMLElement
  list.id = 'model-list-' + ++nextId
  input.after(menu)
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-controls', list.id)
  input.setAttribute('aria-expanded', 'false')
  let models: ModelOffering[] = []
  let visible: ModelOffering[] = []
  let busy = false
  let active = 0
  let query = ''
  let current = ''
  const opened = () => menu.matches(':popover-open')
  function close() {
    if (opened()) menu.hidePopover()
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  const field = input.closest('.model-picker-input')
  const pane = input.closest('.management-main, .role-settings-scroll')
  function position() {
    if (!opened()) return
    const box = (field || input).getBoundingClientRect()
    if (field) menu.style.width = Math.min(box.width, innerWidth - 16) + 'px'
    const bounds = pane?.getBoundingClientRect()
    const above = box.top - Math.max(0, bounds?.top ?? 0) - 12
    const below = Math.min(innerHeight, bounds?.bottom ?? innerHeight) - box.bottom - 12
    const up = below < 325 && above > below
    menu.style.maxHeight = Math.max(0, Math.min(325, up ? above : below)) + 'px'
    menu.style.left = Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = (up ? box.top - menu.offsetHeight - 4 : box.bottom + 4) + 'px'
  }
  function highlight() {
    const option = list.children[active] as HTMLElement | undefined
    list.querySelector('[data-active]')?.removeAttribute('data-active')
    if (!option?.id) return input.removeAttribute('aria-activedescendant')
    option.dataset.active = ''
    input.setAttribute('aria-activedescendant', option.id)
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight
  }
  function select(id: string) {
    close()
    choose(id)
  }
  function render() {
    if (!opened()) return
    visible = models.filter(m => [m.id, m.label, m.description].join(' ').toLowerCase().includes(query))
    const recommended = models.find(m => m.isDefault)
    if (!query && scope === 'chat') visible.unshift({ id: '', label: '默认', description: '跟随角色模型' })
    else if (!query && recommended) {
      visible = [recommended, ...visible.filter(m => m !== recommended)]
    }
    active = Math.max(0, visible.findIndex(m => m.id === current))
    list.replaceChildren()
    visible.forEach((model, index) => {
      const row = document.createElement('div')
      row.id = list.id + '-' + index
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(current === model.id))
      row.dataset.modelId = model.id
      const name = document.createElement('span')
      const isDefault = scope === 'role' && model.isDefault
      name.textContent = isDefault ? '默认' : model.label || model.id
      row.append(name)
      if (isDefault || !model.id) row.dataset.default = ''
      const distinctLabel = model.label && model.label !== model.id
      const detail = !model.id ? model.description : isDefault && distinctLabel
        ? model.label + ' · ' + model.id : isDefault || distinctLabel ? model.id : ''
      if (detail) {
        const note = document.createElement('small')
        note.textContent = detail
        row.append(note)
      }
      row.title = [model.id, model.description].filter(Boolean).join('\n')
      row.onpointerdown = event => event.preventDefault()
      row.onclick = () => select(model.id)
      list.append(row)
    })
    if (!models.length || !visible.length) {
      const hint = document.createElement('small')
      hint.textContent = busy ? '正在读取模型列表…' : '没有匹配项，可直接输入模型 ID'
      list.append(hint)
    }
    menu.scrollTop = 0
    position()
    highlight()
  }
  function open() {
    if (opened()) return
    current = input.value.trim()
    query = ''
    menu.showPopover()
    input.setAttribute('aria-expanded', 'true')
    onOpen?.()
    render()
  }
  input.addEventListener('focus', open, { signal })
  input.addEventListener('click', open, { signal })
  input.addEventListener('input', () => { open(); query = input.value.trim().toLowerCase(); render() }, { signal })
  input.addEventListener('blur', close, { signal })
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      if (!opened()) return open()
      if (visible.length) active = (active + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length
      highlight()
    } else if (opened() && (event.key === 'Escape' || event.key === 'Enter')) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Enter' && visible[active]) select(visible[active].id)
      else close()
    }
  }, { signal })
  window.addEventListener('resize', position, { signal })
  document.addEventListener('scroll', event => {
    if (event.target === menu || !opened()) return
    if (event.target instanceof Element && event.target.contains(input)) {
      const frame = event.target.getBoundingClientRect()
      const box = input.getBoundingClientRect()
      if (box.bottom < frame.top || box.top > frame.bottom) return close()
    }
    position()
  }, { signal, capture: true })
  return {
    close, opened, open,
    update(items: ModelOffering[], loading = false) { models = items; busy = loading; render() },
    destroy() { abort.abort(); close(); menu.remove() },
  }
}
