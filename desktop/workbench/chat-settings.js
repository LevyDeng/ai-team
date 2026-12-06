((root) => {
  const text = value => typeof value === 'string' ? value.trim() : '';
  const modelDefault = 'model-default';
  const usesExternalConversation = engine => ['gemini-web','slack-chat'].includes(engine);
  const supportsEffort = engine => !usesExternalConversation(engine) && !['cursor','zcode'].includes(engine);
  const effortNeedsCatalog = (engine, provider) => ['kimi', 'custom-acp', 'opencode'].includes(engine)
    || ['gemini', 'moonshot'].includes(provider);
  const probesModelEffort = engine => ['antigravity', 'codebuddy', 'workbuddy', 'kimi', 'custom-acp'].includes(engine);
  const workflowSessionModes = Object.freeze(['chat', 'run', 'step']);
  function workflowSessionMode(workflow, embedded) {
    const mode = workflow?.roleSessionMode || (workflow?.reuseRoleSessions === true || (embedded && workflow?.groupDelivery==='summary')
      ? 'run' : embedded ? 'chat' : 'step');
    return mode === 'chat' && !embedded ? 'step' : mode;
  }
  const supportsCodexSpeed = role => role.engine === 'codex' && ['native', 'openai'].includes(role.provider || 'native');
  function effectiveRole(chat, role) {
    const settings = chat?.roleSettings?.[role.id] || {};
    const persona = chat?.rolePersonas?.[role.id];
    const chosen = text(settings.effort) || text(role.effort);
    return {
      ...role,
      persona: persona?.persona ?? role.persona,
      examples: persona?.examples ?? role.examples,
      model: text(settings.model) || text(role.model),
      effort: supportsEffort(role.engine) && chosen !== modelDefault ? chosen : '',
      ...(supportsCodexSpeed(role) && {codexSpeed: settings.codexSpeed || role.codexSpeed || ''}),
    };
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
  const api = { effectiveRole, modelOffering, modelDefault, usesExternalConversation, supportsEffort, effortNeedsCatalog, probesModelEffort, parseCursorModel, formatCursorModel, supportsCodexSpeed, workflowSessionModes, workflowSessionMode };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.deskChatSettings = api;
})(typeof globalThis === 'object' ? globalThis : this);
