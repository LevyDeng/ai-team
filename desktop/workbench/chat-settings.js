((root) => {
  const text = value => typeof value === 'string' ? value.trim() : '';
  const modelDefault = 'model-default';
  const usesExternalConversation = engine => ['gemini-web','slack-chat'].includes(engine);
  const supportsEffort = engine => !usesExternalConversation(engine) && !['cursor','zcode'].includes(engine);
  const effortNeedsCatalog = (engine, provider) => ['kimi', 'custom-acp', 'dsh', 'opencode'].includes(engine)
    || ['gemini', 'moonshot'].includes(provider);
  const probesModelEffort = engine => ['antigravity', 'codebuddy', 'workbuddy', 'kimi', 'custom-acp', 'dsh'].includes(engine);
  const workflowSessionModes = Object.freeze(['chat', 'run', 'step']);
  function workflowSessionMode(workflow, embedded) {
    const mode = workflow?.roleSessionMode || (workflow?.reuseRoleSessions === true || (embedded && workflow?.groupDelivery==='summary')
      ? 'run' : embedded ? 'chat' : 'step');
    return mode === 'chat' && !embedded ? 'step' : mode;
  }
  function supportsNativeFingerprint(engine, location) {
    if (!location) return false;
    if (location.type === 'local') return ['codex', 'claude', 'antigravity', 'kimi', 'cursor', 'codebuddy'].includes(engine);
    return location.os === 'linux' && (['codex', 'claude'].includes(engine) ||
      engine === 'antigravity' && location.type === 'ssh' && location.control === 'ssh');
  }
  const supportsCodexSpeed = role => role.engine === 'codex' && ['native', 'openai'].includes(role.provider || 'native');
  const officialOpenAi = role => role.engine === 'codex' && role.provider === 'openai' &&
    (!role.baseUrl || /^https:\/\/api\.openai\.com\/v1\/*$/i.test(role.baseUrl.trim()));
  const nativeClaude = role => role.engine === 'claude' && (!role.provider || role.provider === 'native');
  const supportsPersistent = role => officialOpenAi(role) && role.locationId === 'local' &&
    /^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(text(role.model));
  const cacheTtlValues = role => nativeClaude(role) ? ['5m','1h'] : officialOpenAi(role) ? ['default','extended'] : [];
  const resolveCacheTtl = (role,value) => cacheTtlValues(role).includes(value) ? value : '';
  function openAiCacheFamily(role) {
    if (!officialOpenAi(role)) return '';
    const model = text(role.model).replace(/-\d{4}-\d{2}-\d{2}$/, '');
    if (/^gpt-(?:5\.[6-9]|6(?:\.\d+)?)(?:-(?:sol|astra|terra|pro))?$/.test(model)) return 'ttl';
    if (/^gpt-(?:4\.1|5(?:-codex)?|5\.[245]|5\.5-pro|5\.1(?:-codex(?:-max|-mini)?|-chat-latest)?)$/.test(model)) return 'retention';
    return '';
  }
  function nativeCompactionRange(role) {
    if(!role||(role.provider||'native')!=='native')return null;
    if(['codex','antigravity'].includes(role.engine))return [16000,2000000];
    if(role.engine==='claude')return [100000,2000000];
    if(role.engine==='opencode')return [1000,2000000];
    return null;
  }
  function validNativeCompaction(role,value) {
    const range=nativeCompactionRange(role);
    return value===0||Boolean(range&&Number.isSafeInteger(value)&&value>=range[0]&&value<=range[1]);
  }
  function nativeCompactionTokens(role) {
    return nativeCompactionRange(role)&&validNativeCompaction(role,role.nativeCompactTokens)?role.nativeCompactTokens:0;
  }
  function nativeContextProgress(role, record) {
    if (!role || !record?.id || (record.engine && record.engine !== role.engine)) return null;
    const used = record.lastContextTokens;
    if (!Number.isSafeInteger(used) || used < 0) return null;
    const configured = nativeCompactionTokens(role);
    const reportedWindow = record.contextKind === 'acp_window' && Number.isSafeInteger(record.contextWindowTokens) && record.contextWindowTokens > 0
      ? record.contextWindowTokens : 0;
    let limit, basis;
    if (configured && ['codex','antigravity'].includes(role.engine)) {
      limit = configured; basis = 'threshold';
    } else if (configured && role.engine === 'claude') {
      // This is the configured reference window, not the exact trigger (Claude can compact earlier).
      limit = configured; basis = 'configured_window';
    } else if (reportedWindow) {
      // OpenCode's reserve is not a threshold. Show the window the agent actually reports.
      limit = reportedWindow; basis = 'reported_window';
    } else return null;
    const ratio = used / limit * 100;
    const percent = ratio >= 100 ? Math.round(ratio) : Math.min(99, Math.round(ratio));
    return {limit, basis, percent, fill: Math.min(100, ratio)};
  }
  function effectiveRole(chat, role) {
    const settings = chat?.roleSettings?.[role.id] || {};
    const persona = chat?.rolePersonas?.[role.id];
    const chosen = text(settings.effort) || text(role.effort);
    return {
      ...role,
      persona: persona?.persona ?? role.persona,
      examples: persona?.examples ?? role.examples,
      model: text(settings.model) || text(role.model),
      nativeCompactTokens:nativeCompactionTokens({...role,nativeCompactTokens:settings.nativeCompactTokens}) || nativeCompactionTokens(role),
      effort: supportsEffort(role.engine) && chosen !== modelDefault ? chosen : '',
      ...(supportsCodexSpeed(role) && {codexSpeed: settings.codexSpeed || role.codexSpeed || ''}),
      ...(cacheTtlValues(role).length && {promptCacheTtl:resolveCacheTtl(role,settings.promptCacheTtl) || resolveCacheTtl(role,role.promptCacheTtl)}),
    };
  }
  function modelOverrides(chats, roleId, model) {
    // Blank selections already follow the role. Keep that choice on subsequent saves.
    return chats.filter(chat => !chat.disbandedAt)
      .map(chat => chat.roleSettings?.[roleId])
      .filter(settings => text(settings?.model) && text(settings.model) !== text(model));
  }
  function modelSyncPrompt(chats, { id, name, model, engine }) {
    const count = modelOverrides(chats, id, model).length;
    const target = text(model) ? '改用「' + text(model) + '」' : '清除指定模型，改用智能体默认模型';
    const settings = engine === 'cursor' ? 'Cursor 模型 ID 中的推理强度等参数也会同步。' : '各对话单独设置的推理强度会保留。';
    return '保存角色「' + text(name) + '」并在所有项目中' + target + '？\n\n' +
      (count ? '将覆盖 ' + count + ' 个对话中单独指定的模型。' : '') +
      '单聊、群聊、工作流、排队和定时消息都会使用新设置。' + settings + '\n\n' +
      '正在执行的任务不会中断，已打开的交互终端需重连。';
  }
  function modelOffering(models, model) {
    return model ? models.find(entry=>entry.id===model)||models.find(entry=>entry.resolvedModel===model) : models.find(entry=>entry.isDefault);
  }
  function parseCursorModel(value) {
    const input = text(value);
    const match = /^([^\s[\]]+)\[((?:[\w-]+=[\w.\-]+(?:,[\w-]+=[\w.\-]+)*)?)\]$/.exec(input);
    if (!match) return { id: input, parameters: new Map() };
    const parameters = match[2] ? match[2].split(',').map(pair => pair.split('=')) : [];
    return { id: match[1], parameters: new Map(parameters) };
  }
  function formatCursorModel(id, parameters) {
    return parameters.size ? id + '[' + [...parameters].map(([key, value]) => key + '=' + value).join(',') + ']' : id;
  }
  const api = { effectiveRole, modelOverrides, modelSyncPrompt, modelOffering, modelDefault, usesExternalConversation, supportsEffort, effortNeedsCatalog, probesModelEffort, parseCursorModel, formatCursorModel, supportsNativeFingerprint, supportsCodexSpeed, supportsPersistent, nativeCompactionRange, validNativeCompaction, nativeCompactionTokens, nativeContextProgress, cacheTtlValues, resolveCacheTtl, openAiCacheFamily, workflowSessionModes, workflowSessionMode };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.deskChatSettings = api;
})(typeof globalThis === 'object' ? globalThis : this);
