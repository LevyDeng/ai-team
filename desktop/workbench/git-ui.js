(() => {
  let sequence = 0, module, unmount;
  function shared(enabled) {
    if (!enabled) return;
    module ??= import('./ui-dist/assets/git-workbench.js').then(() => window.aiTeamGit).catch(() => null);
    return module;
  }
  function close() {
    sequence++;
    unmount?.();
    unmount = undefined;
  }
  async function render(host, api, target, chat, config, options) {
    close();
    const request = sequence;
    const current = () => request === sequence && !host.hidden;
    const bridge = await shared(options.enabled);
    if (!current()) return;
    host.classList.toggle('shared-git',Boolean(bridge));
    if (bridge) {
      host.replaceChildren();
      unmount = bridge.panel(host,{...options,chat,directory:target.directory});
      return;
    }
    const get = (action, values = {}) => api.git({...target, ...values, action});
    const refresh = () => render(host,api,target,chat,config,options);
    const el = (tag,text,style) => {
      const node = document.createElement(tag);
      node.textContent = text;
      if (style) node.className = style;
      return node;
    };
    const info = el('p','正在读取 Git 状态…','hint');
    const notice = el('p','','git-notice');
    const panel = el('div','','git-body');
    const tabs = el('div','','tool-actions');
    const error = reason => {
      if (!current()) return;
      const message = String(reason.message || reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
      notice.textContent = /[\u3400-\u9fff]/.test(message) ? message : 'Git 操作失败，请检查仓库和连接。';
    };
    const button = (label,action,disabled = false) => {
      const node = el('button',label,'quiet');
      node.type = 'button';
      node.disabled = disabled;
      node.onclick = async () => {
        notice.textContent = '';
        node.disabled = true;
        try { await action(); } catch (reason) { error(reason); }
        finally { node.disabled = disabled; }
      };
      return node;
    };
    let state,view = 0;
    const write = async (action,values,question) => {
      if (!current() || chat?.disbandedAt || question && !confirm(question)) return;
      await get(action,{token:state?.token,confirm:true,...values});
      if (current()) await refresh();
    };
    const diff = async (params,back) => {
      const at = ++view;
      const value = await get('diff',params);
      if (!current() || view !== at) return;
      panel.replaceChildren(button('返回',back),el('pre',value.text || '没有可展示的差异。'));
      if (value.truncated) panel.append(el('p','差异过长，请在终端查看完整内容。','hint'));
    };
    function changes() {
      view++;
      panel.replaceChildren();
      const groups = [
        ['冲突','working',f => f.conflict],
        ['已暂存','staged',f => !f.untracked && !f.conflict && f.x !== '.'],
        ['未暂存','working',f => !f.untracked && !f.conflict && f.y !== '.'],
        ['未跟踪','untracked',f => f.untracked],
      ];
      if (state.files.some(groups[1][2]) && !chat?.disbandedAt) {
        const input = el('textarea','');
        input.placeholder = '提交说明';input.maxLength = 8000;input.rows = 3;
        input.setAttribute('aria-label','提交说明');
        panel.append(input,button('提交已暂存修改',()=>write('commit',{message:input.value})));
      }
      if (!state.files.length) panel.append(el('p','工作区干净，暂无变更。','hint'));
      for (const [title,scope,filter] of groups) {
        const files = state.files.filter(filter);
        if (!files.length) continue;
        panel.append(el('strong',title + ' · ' + files.length));
        for (const file of files.slice(0,300)) {
          const row = el('div','','git-file');
          const staged = scope === 'staged';
          const label = file.conflict ? '标记解决' : staged ? '取消暂存' : '暂存';
          row.append(button(file.path,()=>diff({scope,path:file.path},changes)));
          if (!chat?.disbandedAt) row.append(button(label,()=>write(staged ? 'unstage' : 'stage',{path:file.path},
            file.conflict ? '确认冲突已解决，暂存此文件？' : '')));
          panel.append(row);
        }
        if (files.length > 300) panel.append(el('p','仅展示前 300 个文件。','hint'));
      }
    }
    async function history() {
      const at = ++view;
      const {commits} = await get('log');
      if (!current() || at !== view) return;
      panel.replaceChildren(el('strong',commits.length ? '最近提交' : '暂无提交'));
      for (const commit of commits) panel.append(button(commit.id.slice(0,8) + ' · ' + commit.subject,
        ()=>diff({scope:'commit',commit:commit.id},history)));
    }
    async function trees() {
      const at = ++view;
      const {entries} = await get('trees');
      if (!current() || at !== view) return;
      panel.replaceChildren();
      if (!chat?.disbandedAt) {
        const input = el('input','');
        input.placeholder = '新工作树分支名';input.setAttribute('aria-label',input.placeholder);
        panel.append(input,button(chat ? '创建并绑定工作树' : '创建工作树',()=>write('worktree-add',{name:input.value.trim(),bind:!!chat},
          '从当前提交创建工作树「' + input.value.trim() + '」？' + (chat ? '下次发言将建立新的原生会话。' : ''))));
      }
      for (const item of entries) {
        const box = el('section','');
        const label = item.branch || '分离头指针';
        box.append(el('strong',label + (item.current ? ' · 当前' : '') + (item.main ? ' · 主工作树' : '')),el('p',item.root,'hint'));
        if (item.bare || item.prunable || item.unavailable) box.append(el('p','工作树不可用。','hint'));
        else {
          box.append(el('p',item.dirty ? item.dirty + ' 个文件修改' : '工作区干净','hint'));
          for (const c of item.chats) box.append(el('p',c.name + ' · ' + (c.running ? '运行中' : '空闲'),'hint'));
          if (chat && !chat.disbandedAt && !item.current) box.append(button(item.configured ? '恢复默认目录' : '绑定此对话',
            ()=>write('bind',{root:item.root},'切换到「' + label + '」？下次发言将建立新的原生会话。')));
          if (!item.main && !chat?.disbandedAt) {
            box.append(button(item.locked ? '解锁' : '锁定',()=>write(item.locked ? 'worktree-unlock' : 'worktree-lock',
              {root:item.root},'确认更改「' + label + '」的锁定状态？')));
            box.append(button('移除',()=>write('worktree-remove',{root:item.root,targetToken:item.token},
              '删除工作树目录「' + item.root + '」？已提交的分支将保留。'),
              Boolean(item.dirty || item.locked || item.chats.length || item.terminals || item.projects.length || !item.branch)));
          }
        }
        panel.append(box);
      }
    }
    host.replaceChildren(info,tabs,notice,panel);
    tabs.append(button('刷新',refresh));
    if (chat?.gitWorktrees?.some(item => item.locationId === config.locationId && item.projectPath === config.path) && !chat.disbandedAt) {
      tabs.append(button('解除绑定',()=>write('bind',{},'恢复项目默认目录？工作树文件将保留，下次发言将建立新的原生会话。')));
    }
    try {
      state = await get('status');
      if (!current()) return;
      info.textContent = (state.branch || '分离头指针') + ' · ' + state.files.length + ' 个变更' +
        (state.upstream ? ' · 领先 ' + state.ahead + ' · 落后 ' + state.behind : '');
      tabs.prepend(button('变更',changes),button('历史',history),button('工作树',trees));
      changes();
    } catch (reason) { info.textContent = '无法读取 Git 状态。';error(reason); }
  }
  function picker(after, project, source, enabled) {
    if (!enabled || !after) return () => [];
    let values = [];
    const host = document.createElement('div');
    host.className = 'shared-git';
    after.after(host);
    void shared(enabled).then(bridge => {
      if (!bridge || !host.isConnected) return;
      const dispose = bridge.picker(host,{project,source,update:next => {values=next;}});
      const watcher = new MutationObserver(() => {
        if (host.isConnected) return;
        watcher.disconnect();
        dispose();
      });
      watcher.observe(document.getElementById('dialog-body'),{childList:true,subtree:true});
    });
    return () => values;
  }
  const badge = document.createElement('div');
  badge.className = 'shared-git git-heading';
  const banner = document.createElement('div');
  banner.className = 'shared-git';
  let chatSequence = 0;
  async function updateChat(project,chat,snapshot,open) {
    const at = ++chatSequence;
    if (!snapshot?.interfaceMode?.v2Available) return;
    const bridge = await shared(true);
    if (!bridge || at !== chatSequence) return;
    if (!badge.isConnected) document.getElementById('chat-subtitle').after(badge);
    if (!banner.isConnected) document.getElementById('composer').before(banner);
    bridge.chat(badge,project && {project,chat,snapshot,banner,open});
  }
  window.deskGit = {render,close,picker,updateChat};
})();
