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
    let state,view = 0,selectedDiff;
    const previews = new Map();
    function updateStatus(next) {
      state = next;
      info.textContent = (state.branch || '分离头指针') + ' · ' + state.files.length + ' 个变更' +
        (state.upstream ? ' · 领先 ' + state.ahead + ' · 落后 ' + state.behind : '');
    }
    async function refreshChanges() {
      if (!state) return refresh();
      const at = view;
      const latest = await get('status');
      if (!current() || view !== at) return;
      updateStatus(latest);
      // Reload in place so refreshing the list keeps previews of other files.
      if (selectedDiff) return diff(selectedDiff,changes);
      changes();
    }
    const write = async (action,values,question) => {
      if (!current() || chat?.disbandedAt || question && !confirm(question)) return;
      const result = await get(action,{token:state?.token,confirm:true,...values});
      if (result?.blocked) throw new Error('合并已停止，请先处理冲突文件。\n' + result.conflicts.join('\n'));
      if (!current()) return;
      if (action === 'stage' || action === 'unstage' || action === 'commit') {
        if (values.path) previews.delete(values.path);
        await refreshChanges();
      } else await refresh();
    };
    const diff = async (params,back) => {
      const at = ++view;
      const value = await get('diff',params).catch(reason => {
        if (current() && view === at && params === selectedDiff) changes();
        throw reason;
      });
      if (!current() || view !== at) return;
      if (params.path && ['working','untracked'].includes(params.scope)) previews.set(params.path,value.digest);
      selectedDiff = params.path ? params : undefined;
      panel.replaceChildren(button('返回',back),el('pre',value.text || '没有可展示的差异。'));
      if (value.truncated) panel.append(el('p','差异过长，请在终端查看完整内容。','hint'));
    };
    function changes() {
      view++;
      selectedDiff = undefined;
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
          if (!chat?.disbandedAt) row.append(button(label,()=>write(staged ? 'unstage' : 'stage',{path:file.path,digest:previews.get(file.path)},
            file.conflict ? '确认冲突已解决，暂存此文件？' : '')));
          panel.append(row);
        }
        if (files.length > 300) panel.append(el('p','仅展示前 300 个文件。','hint'));
      }
    }
    async function history() {
      selectedDiff = undefined;
      const at = ++view;
      const {commits} = await get('log');
      if (!current() || at !== view) return;
      panel.replaceChildren(el('strong',commits.length ? '最近提交' : '暂无提交'));
      for (const commit of commits) panel.append(button(commit.id.slice(0,8) + ' · ' + commit.subject,
        ()=>diff({scope:'commit',commit:commit.id},history)));
    }
    async function trees() {
      selectedDiff = undefined;
      const at = ++view;
      const {entries,history=[],mixed,switchBlocked} = await get('trees');
      if (!current() || at !== view) return;
      const key = 'ai-team.git.worktree-view';
      let list = false;
      try { list = localStorage.getItem(key) === 'list'; } catch {}
      panel.replaceChildren();
      const change = next => {
        try { localStorage.setItem(key,next); } catch {}
        return trees();
      };
      const modes = el('div','','tool-actions');
      const outline = button('树状图',()=>change('tree')), flat = button('列表',()=>change('list'));
      outline.setAttribute('aria-pressed',String(!list));
      flat.setAttribute('aria-pressed',String(list));
      modes.append(outline,flat);
      panel.append(modes);
      if (switchBlocked && !chat?.disbandedAt) panel.append(el('p',switchBlocked,'hint'));
      if (!chat?.disbandedAt) {
        const input = el('input','');
        input.placeholder = '新工作树分支名';input.setAttribute('aria-label',input.placeholder);
        panel.append(input,button(chat ? '创建并绑定工作树' : '创建工作树',()=>write('worktree-add',{name:input.value.trim(),bind:!!chat},
          '从当前提交创建工作树「' + input.value.trim() + '」？' + (chat ? '下次发言将建立新的原生会话。' : ''))));
      }
      const roots = new Map(entries.map(item=>[item.root,item]));
      if (chat && history.length) {
        const visits = el('details','','git-basic-visits');
        visits.open = true;
        visits.append(el('summary','历史工作树 · ' + history.length));
        for (const visit of history) {
          const target = roots.get(visit.currentRoot);
          const label = visit.branch || '分离头指针 · ' + visit.head.slice(0,8);
          const entry = el('p',label + ' · ' + new Date(visit.at).toLocaleString('zh-CN'));
          if (target && visit.status === 'available') {
            entry.append(button('切回',()=>write('bind',{root:target.root,historyId:visit.id,targetToken:target.token},
              '切回「' + (target.branch || target.head.slice(0,8)) + '」？\n' + target.root +
              '\n将使用当前检出的版本，未提交的修改留在原工作树。下次发言将建立新的原生会话。'),!!switchBlocked));
          } else entry.append(' · ' + (visit.status === 'removed' ? '已移除' : visit.status === 'replaced' ? '目录已复用' : '无法核实'));
          visits.append(entry);
        }
        panel.append(visits);
      }
      if (mixed) panel.append(el('p','同一仓库的目录指向不同工作树，请统一选择一个工作树。','hint'));
      function row(item) {
        const box = el(list ? 'section' : 'details','','git-basic-tree');
        const label = item.branch || '分离头指针 · ' + item.head.slice(0,8);
        const origin = item.origin, parent = roots.get(origin?.parentRoot);
        const inferred = origin?.kind === 'inferred';
        if (!list) box.open = item.current;
        box.append(el(list ? 'strong' : 'summary',label + (item.current ? ' · 当前' : '') + (item.main ? ' · 主工作树' : '') +
          (inferred ? ' · 推测' : '') + (item.dirty ? ' · ' + item.dirty + ' 个文件修改' : '')),el('p',item.root,'hint'));
        if (origin?.baseHead) box.append(el('p',(inferred ? '推测来源 ' : origin.existing ? '检出已有分支 ' :
          origin.kind === 'history' ? '历史来源 ' : '创建自 ') + (origin.baseBranch || origin.branch || '分离头指针') +
          ' · ' + origin.baseHead.slice(0,8) + (origin.createdAt ? ' · 创建于 ' + new Date(origin.createdAt).toLocaleString('zh-CN') : ''),'hint'));
        if (origin?.kind === 'history') box.append(el('p','原父工作树已移除或不可用 ' + origin.sourceRoot,'hint'));
        if (origin?.changed) box.append(el('p','创建后已切换分支。','hint'));
        if (item.bare || item.prunable || item.unavailable) box.append(el('p','工作树不可用。','hint'));
        else {
          box.append(el('p',item.dirty ? item.dirty + ' 个文件修改' : '工作区干净','hint'));
          for (const c of item.chats) box.append(button(c.name + ' · ' + (c.running ? '运行中' : '当前使用'),
            ()=>options.openChat(c.id,c.projectId),c.id===chat?.id));
          for (const c of item.previousChats || []) box.append(button(c.name + ' · 曾经使用',
            ()=>options.openChat(c.id,c.projectId),c.id===chat?.id));
          if (item.head && !chat?.disbandedAt) {
            const create = el('details',''), name = el('input','');
            name.placeholder = '新分支名';name.setAttribute('aria-label',name.placeholder);
            create.append(el('summary','从此节点创建工作树'),name,button('创建工作树',()=>write('worktree-add',
              {name:name.value.trim(),sourceRoot:item.root,sourceToken:item.token},'从「' + label + '」创建工作树「' + name.value.trim() + '」？')));
            box.append(create);
          }
          const live = parent?.head && !origin.changed;
          if (origin?.baseHead && item.head) box.append(button(live ? '与父节点对比' : '与起始提交对比',
            ()=>diff({scope:'worktree',sourceRoot:item.root,sourceHead:item.head,root:live ? parent.root : undefined,
              targetHead:live ? parent.head : origin.baseHead},trees)));
          if (live && origin.kind === 'recorded' && !origin.merged && !chat?.disbandedAt && item.branch && parent.branch &&
              item.head !== parent.head && item.head !== origin.baseHead) box.append(button('合并到父节点',()=>write('integrate-parent',
            {root:parent.root,targetToken:parent.token,sourceRoot:item.root,sourceToken:item.token,baseHead:origin.baseHead},
            '将「' + label + '」合并到父分支「' + parent.branch + '」？\n父工作树：' + parent.root),Boolean(item.dirty || parent.dirty)));
          if (chat && !chat.disbandedAt && (!item.current || mixed)) box.append(button(mixed ? '统一使用此工作树' : item.configured ? '恢复默认目录' : '绑定此对话',
            ()=>write('bind',{root:item.root,targetToken:item.token},'切换到「' + label + '」？同一仓库的目录会同步切换，下次发言将建立新的原生会话。'),!!switchBlocked));
          if (!item.main && !chat?.disbandedAt) {
            box.append(button(item.locked ? '解锁' : '锁定',()=>write(item.locked ? 'worktree-unlock' : 'worktree-lock',
              {root:item.root},'确认更改「' + label + '」的锁定状态？')));
            box.append(button('移除',()=>write('worktree-remove',{root:item.root,targetToken:item.token},
              '删除工作树目录「' + item.root + '」？已提交的分支将保留。'),
              Boolean(item.dirty || item.locked || item.chats.length || item.terminals || item.projects.length || !item.branch)));
          }
        }
        if (list) return box;
        const group = el('div','','git-basic-node');
        if (inferred) group.classList.add('inferred');
        const children = entries.filter(child => child.origin?.parentRoot === item.root);
        if (children.length) {
          const branches = el('div','','git-basic-children');
          const toggle = button('折叠',()=>{
            branches.hidden = !branches.hidden;
            toggle.textContent = branches.hidden ? '展开' : '折叠';
            toggle.setAttribute('aria-expanded',String(!branches.hidden));
          });
          toggle.setAttribute('aria-expanded','true');
          toggle.setAttribute('aria-label','展开或折叠「' + label + '」的子工作树');
          branches.append(...children.map(row));
          group.append(toggle,box,branches);
        } else group.append(box);
        return group;
      }
      if (list) panel.append(...entries.map(row));
      else {
        panel.append(...entries.filter(item=>item.main).map(row));
        for (const [kind,title] of [['history','历史来源'],['branch','起始分支'],['unknown','来源未知']]) {
          const items = entries.filter(item=>!item.main && (item.origin?.kind || 'unknown') === kind);
          if (items.length) panel.append(el('strong',title),...items.map(row));
        }
      }
    }
    host.replaceChildren(info,tabs,notice,panel);
    tabs.append(button('刷新',refreshChanges));
    if (chat?.gitWorktrees?.some(item => item.locationId === config.locationId && item.projectPath === config.path) && !chat.disbandedAt) {
      tabs.append(button('解除绑定',()=>write('bind',{},'恢复项目默认目录？工作树文件将保留，下次发言将建立新的原生会话。')));
    }
    try {
      const latest = await get('status');
      if (!current()) return;
      updateStatus(latest);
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
