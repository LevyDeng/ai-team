((root) => {
  const modes = { full: '使用并整理', read: '仅使用', collect: '仅整理', off: '关闭' };
  const labels = { chatRole: '本会话角色', chat: '会话', project: '项目', role: '角色默认', global: '全局默认', master: '总开关', private: '无记忆会话', external: '外部会话' };
  const key = (scope, { projectId, chatId, roleId }) => JSON.stringify([scope, ...({
    chatRole: [chatId, roleId], chat: [chatId], project: [projectId], role: [roleId], global: []
  })[scope]]);
  function resolve(config, context) {
    const { chatId, roleId, engine } = context;
    const isPrivate = config.privateChats?.includes(chatId);
    const external = ['slack-chat', 'gemini-web'].includes(engine);
    const source = ['chatRole', 'chat', 'project', 'role'].find(scope => config.overrides?.[key(scope, context)]) || 'global';
    const selected = config.overrides?.[key(source, context)] || config.mode || 'full';
    const read = !!(config.enabled && !isPrivate && !external && ['full', 'read'].includes(selected));
    const collect = !!((config.enabled || config.collectWhileOff) && !isPrivate && !external && ['full', 'collect'].includes(selected));
    const mode = read ? (collect ? 'full' : 'read') : (collect ? 'collect' : 'off');
    return { mode, read, collect, source: external ? 'external' : isPrivate ? 'private' : config.enabled ? source : 'master' };
  }
  const api = { modes, labels, key, resolve };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object') root.deskMemoryPolicy = api;
})(globalThis);
