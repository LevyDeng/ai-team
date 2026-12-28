import { useEffect, useRef, useState, type FormEvent } from 'react'
import { desk, type Chat, type ChatRoleSettings, type Project } from '@/api/desk'
import type { ModelOffering, RoleSettings } from '@/api/management'
import { Feedback, useManagementAction } from '@/components/manage/shared'
import { createModelPicker, roleRules } from '@/components/manage/role-controls'
import { Button } from '@/components/ui/button'
// @ts-expect-error Shared UMD module used by the legacy editor and the store.
import collaboration from '../../../../workbench/collaboration.js'

const dutyExamples = [
  ['网页操作', '负责网页操作，复现问题并截图。遇到登录时请用户接手。'],
  ['代码审查', '审查代码改动，列出可能的回归、复现条件和需要补充的验证。'],
  ['资料整理', '收集并核对资料，整理结论和出处。'],
]
const defaultEfforts = ['low', 'medium', 'high', 'xhigh']
const labels: Record<string, string> = { none: '关闭推理', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', 'extra-high': '很高', max: '最高', ultra: '超高',
  '5m': '5 分钟', '1h': '1 小时', default: '使用平台默认', extended: '延长保鲜', 'model-default': '跟随模型默认' }
const contextBasisLabels: Record<string, string> = {
  threshold: 'CLI 压缩阈值',
  configured_window: '设定的 Claude 压缩窗口（参考）',
  reported_window: 'Agent 上报的上下文窗口',
}

export function ChatRoleEditor({ chat, project, role, close, openOutput }: {
  chat: Chat; project: Project; role: RoleSettings; close: () => void; openOutput: () => void
}) {
  const selected = chat.roleSettings?.[role.id] || {}
  const parentDuty = collaboration.duty(role, project) as { value: string; source: 'project' | 'global' }
  const inherited = chat.roleDuties?.[role.id]
  const [customDuty, setCustomDuty] = useState(typeof inherited === 'string')
  const [duty, setDuty] = useState(inherited ?? parentDuty.value)
  const [persona, setPersona] = useState(chat.rolePersonas?.[role.id]?.persona ?? role.persona ?? '')
  const [examples, setExamples] = useState(chat.rolePersonas?.[role.id]?.examples ?? role.examples ?? '')
  const [modelText, setModelText] = useState(selected.model || '')
  const [effort, setEffort] = useState(selected.effort || '')
  const [compact, setCompact] = useState(selected.nativeCompactTokens ? String(selected.nativeCompactTokens / 1000) : '')
  const [link, setLink] = useState(chat.geminiWebChats?.[role.id] || '')
  const [offers, setOffers] = useState<ModelOffering[]>([])
  const [clearedId, setClearedId] = useState<string>()
  const action = useManagementAction()
  const modelHost = useRef<HTMLDivElement>(null)
  const effortSelect = useRef<HTMLSelectElement>(null)
  const dutyInput = useRef<HTMLTextAreaElement>(null)
  const modelPicker = useRef<ReturnType<typeof createModelPicker> | null>(null)
  const binding = chat.nativeSessions?.[role.id]
  const meter = chat.contextMeters?.[role.id]
  const lastTokens = binding?.lastContextTokens
  const tokenText = typeof lastTokens === 'number' && Number.isSafeInteger(lastTokens) && lastTokens >= 0
    ? (lastTokens >= 1000000 ? (Math.round(lastTokens / 100000) / 10) + 'M' : lastTokens >= 1000 ? Math.round(lastTokens / 1000) + 'k' : String(lastTokens))
    : ''
  const slack = role.engine === 'slack-chat'
  const gemini = role.engine === 'gemini-web'
  const cursor = role.engine === 'cursor'
  const zcode = role.engine === 'zcode'
  const generic = !slack && !gemini
  const modelAvailable = generic && !zcode
  const effective = { ...role, model: modelText || role.model }
  const defaultModel = cursor ? roleRules.parseCursorModel(role.model).id : role.model
  const range = generic ? roleRules.nativeCompactionRange(role) : null
  const speed = generic && roleRules.supportsCodexSpeed(role)
  const cacheValues = generic ? roleRules.cacheTtlValues(effective) : []
  const cacheFamily = roleRules.openAiCacheFamily(effective)
  const offering = roleRules.modelOffering(offers, effective.model || '')
  const options = [...new Set([...(offering?.efforts || (roleRules.effortNeedsCatalog(role.engine || '', role.provider || 'native') ? [] : defaultEfforts)),
    ...(offering?.efforts?.length ? ['model-default'] : []), ...(effort ? [effort] : [])])]

  useEffect(() => {
    const host = modelHost.current
    if (!host || !modelAvailable) return
    const picker = createModelPicker(host, {
      value: selected.model || '', loadOnOpen: true, onCatalog: setOffers,
      load: (force, model) => desk!.models(role, { force, model: model || role.model }),
      cursor: cursor && effortSelect.current ? { active: () => true, effort: effortSelect.current, inherit: () => role.model } : undefined,
      reloadOnModelChange: () => roleRules.probesModelEffort(role.engine || ''),
    })
    modelPicker.current = picker
    const input = host.querySelector('input')
    function sync() { setModelText(input?.value.trim() || '') }
    if (input) {
      input.placeholder = '留空跟随角色：' + (defaultModel || '未设置模型')
      input.addEventListener('input', sync)
      input.addEventListener('change', sync)
    }
    return () => { picker.destroy(); modelPicker.current = null; host.replaceChildren() }
  }, [chat.id, role.id])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void action.run(async () => {
      if (range && compact && Number(compact) !== 0 && (Number(compact) * 1000 < range[0] || Number(compact) * 1000 > range[1])) {
        throw new Error('请输入此 CLI 支持范围内的压缩设置，留空或填 0 跟随角色默认。')
      }
      const value: ChatRoleSettings = {
        model: modelAvailable ? modelPicker.current?.value().trim() || '' : selected.model || '',
        effort: modelAvailable && !cursor ? effort : '',
        roleDuty: customDuty ? duty : null,
        ...(!slack && { persona, examples }),
        ...(range && { nativeCompactTokens: compact ? Math.round(Number(compact) * 1000) : '' }),
        ...(speed && { codexSpeed: String(data.get('codexSpeed') || '') }),
        ...(cacheValues.length > 0 && { promptCacheTtl: String(data.get('promptCacheTtl') || '') }),
      }
      if (gemini && link !== (chat.geminiWebChats?.[role.id] || '')) await desk!['gemini-web-link'](chat.id, role.id, link)
      await desk!['chat-role-settings'](chat.id, role.id, value)
      close()
    }, '无法保存本对话的角色设置。')
  }
  return <form className="chat-role-settings" onSubmit={submit}>
    <h2>{role.name} · 本对话设置</h2>
    <Feedback {...action} />
    <div className="role-settings-scroll">
      <fieldset className="management-section" disabled={action.busy}>
        {gemini && <>
          <label>私有对话链接<input type="url" value={link} onChange={event => setLink(event.target.value)} placeholder="https://gemini.google.com/app/…" /></label>
          <p className="tool-empty">从地址栏复制链接。留空时打开 Gemini 首页。</p>
          <Button type="button" variant="outline" onClick={() => void action.run(() => desk!['gemini-web-open'](chat.id, role.id), '无法打开 Gemini。')}>打开 Gemini</Button>
        </>}
        {modelAvailable && <>
          <h3>模型设置</h3>
          <div>对话模型<div ref={modelHost} /></div>
        </>}
        <div className="role-settings-options">
          {modelAvailable && (cursor || roleRules.supportsEffort(role.engine || '')) && <label>推理强度
            {cursor ? <select ref={effortSelect} /> :
              <select value={effort} onChange={event => setEffort(event.target.value)}>
                <option value="">跟随角色</option>{options.map(value => {
                  const unsupported = Boolean(offering?.efforts && value !== 'model-default' && !offering.efforts.includes(value))
                  const text = labels[value] || value
                  return <option key={value} value={value}>{unsupported ? text + '（此模型不支持）' : text}</option>
                })}
              </select>}
          </label>}
          {speed && <label>Codex 快速模式<select name="codexSpeed" defaultValue={selected.codexSpeed || ''}>
            <option value="">跟随角色（{role.codexSpeed === 'fast' ? '快速模式' : role.codexSpeed === 'default' ? '标准速度' : 'Codex 配置'}）</option>
            <option value="default">标准速度</option><option value="fast">快速模式</option>
          </select><small className="tool-empty">需当前模型和账号支持，快速模式可能消耗更多额度。</small></label>}
        </div>
        {modelAvailable && <p className="tool-empty">角色默认：{defaultModel || '未设置模型'}{!cursor && ' · ' + (labels[role.effort || ''] || role.effort || '未指定强度')}。保存后下次发言生效。</p>}
        {zcode && <p className="tool-empty">使用 ZCode 中选定的模型和推理设置。</p>}
        {cacheValues.length > 0 && <label>缓存保鲜时长<select name="promptCacheTtl" defaultValue={selected.promptCacheTtl || ''}>
          <option value="">跟随角色（{labels[role.promptCacheTtl || ''] || '平台默认'}）</option>
          {cacheValues.map(value => <option key={value} disabled={value === 'extended' && !cacheFamily} value={value}>{labels[value]}</option>)}
        </select></label>}
        {range && <label>{role.engine === 'opencode' ? 'CLI 原生压缩预留（k）' : role.engine === 'claude' ? 'CLI 原生压缩窗口（k）' : 'CLI 原生压缩阈值（k）'}
          <div className="role-executable">
            <input type="number" inputMode="decimal" min={0} max={range[1] / 1000} step={0.001} placeholder="例如 150"
              value={compact} onChange={event => setCompact(event.target.value)} />
            <select aria-label="压缩设置快捷值" value="" onChange={event => { if (event.target.value) setCompact(event.target.value) }}>
              <option value="">快捷选值</option>{Array.from({ length: 9 }, (_, index) => 100 + index * 50).map(value => <option key={value} value={value}>{value}k</option>)}
            </select>
          </div><small className="tool-empty">留空或填 0 跟随角色（{role.nativeCompactTokens ? role.nativeCompactTokens / 1000 + 'k' : 'CLI 默认'}）。范围 {range[0] / 1000}k 至 {range[1] / 1000}k，在原会话压缩。</small>
        </label>}
        <section>
          <div className="role-settings-heading">
            <h3>本会话分工</h3>
            <div className="duty-switch" role="group" aria-label="分工来源">
              <button type="button" aria-pressed={!customDuty} onClick={() => setCustomDuty(false)}>
                继承自{parentDuty.source === 'project' ? '项目' : '全局'}
              </button>
              <button type="button" aria-pressed={customDuty} onClick={() => {
                setCustomDuty(true)
                requestAnimationFrame(() => dutyInput.current?.focus())
              }}>本会话自定义</button>
            </div>
          </div>
          {customDuty ? <>
            <label>分工<textarea ref={dutyInput} rows={3} maxLength={collaboration.dutyLimit} value={duty}
              placeholder="例如，负责网页操作，复现问题并截图。" onChange={event => setDuty(event.target.value)} /></label>
            <div className="role-duty-footer">
              {!duty.trim() && <div className="management-actions">{dutyExamples.map(([label, sample]) =>
                <Button key={label} type="button" size="sm" variant="ghost" onClick={() => { setDuty(sample); dutyInput.current?.focus() }}>{label}</Button>)}</div>}
              <small className="tool-empty">{duty.length} / {collaboration.dutyLimit}</small>
            </div>
          </> : <p className="tool-empty">{parentDuty.value || '尚未设置分工'}</p>}
          {slack && <p className="tool-empty">Slack 私信角色只接收用户输入的正文。</p>}
        </section>
        {!slack && <details className="role-persona">
          <summary>本对话人设与发言风格</summary>
          <div className="role-persona-content">
            <p className="tool-empty">这是角色加入时复制的设定，保存后仅对此对话生效。</p>
            <label>角色设定<textarea rows={4} maxLength={30000} value={persona} onChange={event => setPersona(event.target.value)} /></label>
            <label>发言风格示例<textarea rows={4} maxLength={30000} value={examples} onChange={event => setExamples(event.target.value)} /></label>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setPersona(role.persona || ''); setExamples(role.examples || '') }}>从系统设定重新复制</Button>
          </div>
        </details>}
        {generic && <>
          <section>
            <div className="role-settings-heading">
              <h3>原生会话</h3>
              <Button type="button" size="sm" variant="ghost" onClick={openOutput}>查看任务输出</Button>
            </div>
            <p className="tool-empty">{!binding?.id || binding.id === clearedId ? '尚未建立原生会话' :
              '会话 ID：' + binding.id + (binding.status === 'uncertain' ? ' · 上一轮状态未确认' : '') +
                (binding.disableRequestCompression ? ' · 已为此会话关闭请求压缩（兼容恢复）' : '')}</p>
            {meter && binding?.id && binding.id !== clearedId && <p className="tool-empty">
              {[tokenText ? '当前上下文：约 ' + tokenText : '当前上下文',
                `${contextBasisLabels[meter.basis] || '上下文基准'}：${meter.percent}%（基准 ${meter.limit.toLocaleString('zh-CN')} tokens）`].join(' · ')}
            </p>}
            <p className="tool-empty">重建不是原生压缩。聊天记录保留，旧会话里的工具输出不会自动带入。</p>
            <Button type="button" size="sm" variant="outline" className="session-reset" disabled={!binding?.id || binding.id === clearedId}
              onClick={() => void action.run(async () => {
                await desk!['chat-session-reset'](chat.id, role.id, binding?.id)
                setClearedId(binding?.id); action.setNotice('下次发送将建立新的原生会话，聊天记录已保留。')
              }, '无法重建原生会话，请先暂停讨论并结束交互终端。')}>重新建立原生会话</Button>
          </section>
        </>}
      </fieldset>
    </div>
    <footer><Button type="button" variant="ghost" onClick={close}>取消</Button><Button type="submit" disabled={action.busy}>保存本对话设置</Button></footer>
  </form>
}
