const { MemoryLibrary, digest, visible } = require('./memory-library.cjs');
const { Organizer } = require('./memory-organizer.cjs');

function create(options) {
  const {store, agents, busy, vault} = options;
  const library = new MemoryLibrary(options);
  const organizer = new Organizer(library, agents, busy);
  agents.memory = library;
  function cleanup() {
    try {
      library.cleanup();
      organizer.invalidate(library.config());
    } catch { organizer.notice = '来源清理未完成，已停止使用不可见的来源。'; }
  }
  function view(input) {
    const {projects, roles, chats} = store.state;
    const projectId = input.projectId || chats.find(c => c.id === input.chatId)?.projectId || projects[0]?.id;
    const config = library.config();
    const project = projects.find(p => p.id === projectId);
    const items = project ? library.list(projectId) : [];
    return {
      config, projectId, items, hasKey: !!config.endpoint && vault.has('memory:' + digest(config.endpoint)),
      projects: projects.map(({id,name}) => ({id,name})),
      roles: roles.map(role => {
        const {id,name,engine,enabled,model,locationId} = role;
        return {id,name,engine,enabled,model,member:project?.roleIds.includes(id),
          canSummarize:organizer.canSummarize(role,project),
          location:store.state.locations.find(l => l.id === locationId)?.name};
      }),
      chats: chats.filter(c => c.projectId === projectId && !c.disbandedAt)
        .map(c => ({id:c.id,name:c.name,roleIds:c.roleIds,historyBlock:organizer.historyBlock(c,config)})),
      status: organizer.status(projectId)
    };
  }
  function rpc(input) {
    try {
      if (input.action === 'view') return view(input);
      if (input.action === 'status') return organizer.status(input.projectId);
      if (input.action === 'settings') return library.configure(input);
      if (input.action === 'history') return organizer.history(input.projectId,input.ids,input.historyRoleId,input);
      if (input.action === 'resume') return organizer.resume(input.projectId,input.runId);
      if (input.action === 'save' || input.action === 'delete') return library.change(input);
      if (input.action === 'message') {
        const {chat} = library.context(input);
        const message = chat?.messages.find(m => m.id === input.messageId);
        if (!visible(message,chat)) throw new Error('原文不可用，无法查看记忆。');
        return { text:message.text, refs:message.memoryRefs || [], reused:message.memoryReused, warning:message.memoryWarning };
      }
      if (input.action === 'sources') {
        const entry = library.list(input.projectId).find(e => e.id === input.id && e.version === input.version);
        if (!entry || entry.status === 'invalid') throw new Error('记忆已变化，请刷新后重试。');
        return store.database.use(db => entry.sources.map(source => {
          const m = library.source(db,source,entry.projectId);
          const chat = store.state.chats.find(c => c.id === source.chatId);
          return { name:chat.name, at:m.at, text:m.text, speaker:m.kind === 'user' ? '我' : m.roleName };
        }));
      }
      throw new Error('不支持此记忆操作。');
    } catch (error) {
      if (/^[\u4e00-\u9fff]/.test(error.message)) throw error;
      throw new Error('无法完成记忆操作，请检查本机存储或密钥设置后重试。');
    }
  }
  return { library, organizer, rpc, cleanup };
}
module.exports = {create};
