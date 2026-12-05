const standard = ['low', 'medium', 'high'];
const minimal = ['minimal', ...standard];

// Some OpenAI-compatible model listings omit their documented thinking controls.
const geminiEfforts = {
  'gemini-4-carbon': [standard, 'medium'],
  'gemini-4-argon': [standard, 'medium'],
  'gemini-4-neon': [[...standard, 'xhigh'], 'high'],
  'gemini-4-hydrogen': [[...standard, 'xhigh'], 'high'],
  'gemini-3.8-flash': [standard, 'medium'],
  'gemini-3.6-flash': [minimal, 'medium'],
  'gemini-3.5-flash-lite': [minimal, 'minimal'],
  'gemini-3.1-flash-lite': [minimal, 'minimal'],
  'gemini-3.1-pro-preview': [standard, 'high'],
  'gemini-3-flash-preview': [minimal, 'high'],
  'gemini-3-pro-preview': [['low', 'high'], 'high'],
  'gemini-2.5-pro': [standard, ''],
  'gemini-2.5-flash': [['none', ...standard], ''],
  'gemini-2.5-flash-lite': [['none', ...standard], 'none'],
};

function documentedEfforts(provider, model) {
  if (provider === 'gemini') {
    const entry = geminiEfforts[model.replace(/^models\//, '')];
    if (Array.isArray(entry)) return { efforts: entry[0], defaultEffort: entry[1] };
  }
  if (provider === 'moonshot') {
    if (/^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(model)) return { efforts: ['low', 'high', 'max'], defaultEffort: 'max' };
    if (model === 'kimi-k2.6') return { efforts: ['none'], defaultEffort: '' };
  }
  return {};
}

function chatEffort(provider, model, effort) {
  const capability = documentedEfforts(provider, model);
  if (!effort || !capability.efforts?.includes(effort)) return {};
  return provider === 'moonshot' && model === 'kimi-k2.6'
    ? { thinking: { type: 'disabled' } } : { reasoning_effort: effort };
}

module.exports = { documentedEfforts, chatEffort };
