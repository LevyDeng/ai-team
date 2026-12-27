(() => {
  const { modes, labels, key, resolve } = window.deskMemoryPolicy;
  const rpc = input => window.desk.memory(input);
  const scopes = { team:'项目全队', role:'指定角色', preference:'我的偏好' };
  const kinds = { summary:'旧版摘要',fact:'旧版事实',inference:'旧版推测',constraint:'长期约束',decision:'决策',preference:'偏好',lesson:'经验',manual:'手动' };
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const row = (...children) => {
    const node = el('div', null, 'mem-row');
    node.append(...children.filter(Boolean));
    return node;
  };
  const hint = text => el('p',text,'mem-hint');
  const field = (name, widget) => {
    const label = el('label',null,'mem-field');
    label.append(el('span',name),widget);
    return label;
  };
  const input = (value='', placeholder='', type='text') => {
    const node = el('input');
    node.type = type;
    node.placeholder = placeholder;
    node.value = value;
    return node;
  };
  const select = (choices, value, name) => {
    const node = el('select');
    for (const [id,title] of choices) node.add(new Option(title,id));
    if (value != null) node.value = value;
    node.setAttribute('aria-label',name);
    return node;
  };
  const toggle = (name, checked, onChange) => {
    const label = el('label',null,'mem-toggle');
    const control = el('input');
    control.type = 'checkbox';
    control.checked = !!checked;
    if (onChange) control.onchange = () => onChange(control.checked);
    label.append(control,el('span',name));
    return label;
  };
  const pairs = values => values.map(item => [item.id,item.name]);

  function open({ projectId, chatId, roleId, messageId, tab='library' } = {}) {
    if (!window.desk?.memory || document.querySelector('dialog.mem-center')) return;
    const dialog = el('dialog',null,'mem-center');
    dialog.setAttribute('aria-label','记忆中心');
    const head = el('div',null,'mem-head');
    const tabs = el('div',null,'mem-tabs');
    const body = el('div',null,'mem-body');
    const notification = el('div',null,'mem-notice');
    notification.setAttribute('role','status');
    const status = el('div',null,'mem-status');
    let data, config, chat, role, message, busy = false, filter='active', search='', consolidate=false;
    const error = value => {
      notification.classList.add('mem-error');
      notification.textContent = value?.message?.replace(/^Error invoking remote method .*?: Error: /, '') || '操作未完成，请刷新后再试。';
    };
    async function run(action) {
      if (busy || !dialog.isConnected) return;
      busy = true;
      body.inert = tabs.inert = true;
      notification.textContent = '';
      notification.classList.remove('mem-error');
      try { await action(); } catch (err) { error(err); }
      finally { busy = false; body.inert = tabs.inert = false; }
    }
    const button = (name, action, cls = '') => {
      const node = el('button',name,cls);
      node.type = 'button';
      node.onclick = () => run(action);
      return node;
    };
    const close = button('关闭',() => dialog.close());
    close.onclick = () => dialog.close();
    close.setAttribute('aria-label','关闭记忆中心');
    const refresh = button('刷新',() => load());
    const ctx = () => ({ projectId,chatId,roleId,engine:role?.engine });
    const enabled = () => config.enabled || config.collectWhileOff;
    const number = n => n.toLocaleString('zh-CN');
    const costWarning = '记忆整理可能消耗大量账号额度。整理角色会分批阅读允许处理的原文，有候选时再独立复核一次。即使最终没有写入记忆，也会产生用量。';
    const estimateText = plan => !plan.reviewCalls
      ? number(plan.messages)+' 条消息，预计调用 '+number(plan.calls)+' 次，预估输入约 '+number(plan.inputTokens)+' Token'
      : number(plan.messages)+' 条消息，预计调用 '+number(plan.calls)+'–'+number(plan.calls+plan.reviewCalls)+' 次。提取预估输入约 '+
        number(plan.inputTokens)+' Token，若全部复核，另约 '+number(plan.reviewInputTokens)+' Token，候选正文另计';
    function stageUsage(label,usage) {
      const cache=usage.cacheInputTokens ? ' · 缓存命中率 '+(100*usage.cachedInputTokens/usage.cacheInputTokens).toFixed(1)+'%' : '';
      return label+' '+number(usage.replies)+' 次 · '+(usage.recorded
        ? (usage.recorded<usage.replies || usage.partial?'已上报 ':'')+number(usage.inputTokens+usage.outputTokens)+' Token'+cache
        : '用量未上报');
    }
    function renderReports(list, result) {
      list.replaceChildren();
      if (!result.reports?.length) list.append(hint('本项目暂无整理记录。提交历史整理后可在这里查看进度和用量。'));
      for (const report of result.reports || []) {
        const {usage,remaining,completed,failed} = report;
        const item = el('article',null,'mem-item');
        const roleName = data.roles.find(r=>r.id===report.roleId)?.name || '已移除角色';
        const state = report.day ? '自动整理' : remaining ? report.paused ? '已暂停' : result.activeRun === report.id ? '整理中' : '排队中' :
          failed ? '存在失败' : completed === report.messages ? '已完成' : '已结束';
        item.append(el('strong',[report.day ? report.day : report.consolidate ? '重新提炼' : '历史整理',roleName,state].join(' · ')));
        if (!report.day) {
          const progress = el('progress');
          progress.max = report.messages;
          progress.value = report.messages-remaining;
          progress.setAttribute('aria-label','历史消息处理进度');
          const skipped = report.messages-completed-failed-remaining;
          if (report.waiting) item.append(hint(report.waiting+'。'));
          if (report.reviews && !report.batch) item.append(hint('已有候选等待独立复核，尚未写入。继续时会核对原文和权限。'));
          if (report.batch) {
            const seconds = Math.max(0,Math.floor((Date.now()-report.batch.startedAt)/1000));
            item.append(hint((report.batch.phase==='verify'?'正在复核':'正在提取')+'「'+(report.batch.name || '当前会话')+'」 · 本批 '+report.batch.size+' 条 · 已用 '+seconds+' 秒。每批完成后更新进度。'));
          }
          item.append(progress,hint((report.migrated ? '接续原队列 · ' : '')+estimateText(report)),
            el('p','已整理 '+number(completed)+' 条　剩余 '+number(remaining)+' 条'+
              (failed ? '　失败 '+number(failed)+' 条' : '')+(skipped ? '　跳过 '+number(skipped)+' 条' : '')));
          if (remaining && report.paused) {
            const extra = report.limit && usage.replies >= report.limit;
            item.append(row(hint(report.paused),button(extra ? '再允许 '+report.increment+' 次' : '继续整理',async () => {
              await rpc({action:'resume',projectId,runId:report.id});
              await load('已恢复历史整理');
            })));
          }
        }
        if (report.day) item.append(el('p','已整理 '+number(completed)+' 条消息'+(failed?'　失败 '+number(failed)+' 条':'')));
        if (report.extraction) item.append(hint(stageUsage('提取',report.extraction)));
        if (report.verification) item.append(hint(stageUsage('独立复核',report.verification)));
        if (report.rejected) item.append(hint('复核未通过 '+number(report.rejected)+' 条，未写入。'));
        if (report.changes) {
          const {added,updated,merged,archived}=report.changes;
          item.append(el('p',added+updated+merged+archived
            ? '长期记忆　新增 '+added+' · 更新 '+updated+' · 合并 '+merged+' · 归档 '+archived
            : '没有需要写入或更新的长期记忆。'));
        }
        if (report.shared) item.append(hint('已复用 '+report.shared+' 次群聊压缩，不重复计算调用用量。'));
        if (usage.replies) {
          const partial = usage.recorded < usage.replies || usage.partial;
          const cache = usage.cacheInputTokens ? (100*usage.cachedInputTokens/usage.cacheInputTokens).toFixed(1)+'%'+
            '（'+number(usage.cachedInputTokens)+' / '+number(usage.cacheInputTokens)+'）' : '未上报';
          item.append(el('p',usage.recorded ? (partial ? '已上报用量 ' : '实际用量 ')+number(usage.inputTokens+usage.outputTokens)+
            ' Token　输入 '+number(usage.inputTokens)+'　输出 '+number(usage.outputTokens) : '实际用量未上报'),
            el('p','缓存命中率 '+cache));
          if (partial || usage.cacheInputTokens < usage.inputTokens) item.append(hint('统计仅包含模型已上报的数据。'));
        }
        item.append(hint('独立调用已返回 '+number(usage.replies)+' 次 · '+(usage.replies || report.shared?'最近更新':'加入队列')+'于 '+new Date(report.updatedAt).toLocaleString('zh-CN')));
        list.append(item);
      }
    }
    function showStatus(result) {
      data.status = result;
      status.textContent = '今日自动整理 ' + result.used + (config.dailyLimit ? ' / ' + config.dailyLimit+' 次' : ' 次（不限）') + '　' +
        (result.running ? result.phase==='verify'?'复核中 · ':'提取中 · ' : '') + (result.pending ? '队列中 ' + result.pending + ' 条消息' : '暂无排队任务') +
        (result.reviews ? ' · '+result.reviews+' 批待完成复核' : '') +
        (config.dailyLimit && result.used >= config.dailyLimit ? '　自动整理已达上限，历史整理不受影响。' : '') +
        (result.notice ? '　' + result.notice : '');
      const list = body.querySelector('.mem-reports');
      if (list) renderReports(list,result);
    }
    async function load(note='') {
      data = await rpc({action:'view',projectId,chatId});
      config = data.config;
      projectId = data.projectId;
      chat = data.chats.find(c => c.id === chatId) || data.chats[0];
      chatId = chat?.id;
      role = data.roles.find(r => r.id === roleId) || data.roles.find(r => r.id === chat?.roleIds[0]) || data.roles[0];
      roleId = role?.id;
      if (messageId) message = await rpc({action:'message',projectId,chatId,messageId});
      showStatus(data.status);
      render();
      notification.textContent = note;
    }
    async function settings(scope, values) {
      if (scope==='global' && values.modelRoleId && (values.enabled || values.collectWhileOff) &&
          (!enabled() || config.modelRoleId!==values.modelRoleId || !config.collectWhileOff && values.collectWhileOff ||
            config.dailyLimit && !values.dailyLimit)) {
        const budget=values.dailyLimit ? '每天最多调用 '+values.dailyLimit+' 次。' : '当前未设置每日调用上限。';
        if (!confirm(costWarning+'\n\n'+budget+(values.collectWhileOff?'总开关关闭后仍会自动整理。':'')+'\n启用这项设置？')) {
          render();
          return;
        }
      }
      await rpc({action:'settings', ...ctx(), version:config.version, scope, ...values});
      await load('记忆设置已保存');
    }
    function render() {
      head.replaceChildren(el('h2','记忆中心'));
      const master = toggle('总开关',config.enabled,checked => run(async () => {
        try { await settings('global',{...config,enabled:checked}); }
        catch (err) { master.firstChild.checked = config.enabled; throw err; }
      }));
      master.classList.add('mem-master');
      head.append(master,refresh,close);
      const pages = [['library','记忆库'],['scope','生效范围'],['auto','自动整理'],['history','历史整理'],['reports','整理进度']];
      if (message) pages.push(['message','记住消息'], ...(message.refs.length || message.warning ? [['used','本轮带入']] : []));
      tabs.replaceChildren();
      for (const [id,title] of pages) {
        const item = button(title,() => {tab=id; consolidate=false; return load();});
        item.setAttribute('aria-pressed',String(id === tab));
        tabs.append(item);
      }
      body.replaceChildren();
      body.scrollTop = 0;
      if (['auto','history','library'].includes(tab)) body.append(el('p',costWarning,'mem-callout'));
      if (!config.enabled) body.append(el('p',config.collectWhileOff ?
        '总开关已关闭。回复不带入记忆，允许整理的范围仍会在后台处理新消息并消耗额度。' :
        '总开关已关闭。已有记忆会保留，回复不带入记忆，后台不收集也不补采。','mem-callout'));
      if (enabled() && !config.modelRoleId && !['auto','history','reports'].includes(tab)) body.append(hint('尚未选择后台整理角色，可在「自动整理」中设置。'));
      if (['library','scope','history','reports'].includes(tab) && !message && data.projects.length) {
        const projects = select(pairs(data.projects),projectId,'选择项目');
        projects.onchange = () => run(() => {projectId=projects.value; chatId=roleId=undefined; return load();});
        body.append(field('当前项目',projects));
      }
      if (tab === 'auto') return automatic();
      if (!projectId) { body.append(hint('创建项目后可以设置项目范围和保存记忆。')); return; }
      if (tab === 'scope') return scopePage();
      if (tab === 'history') return historyPage(consolidate);
      if (tab === 'reports') {
        const list = el('div',null,'mem-reports');
        body.append(hint('显示本项目进行中的历史任务和最近 5 条记录。自动整理按天和角色汇总。提取和复核分别计次，未通过复核的候选不会生效。'),list);
        return renderReports(list,data.status);
      }
      if (tab === 'message') return edit();
      if (tab === 'used') {
        body.append(hint(message.reused ? '以下记忆沿用自同一原生会话，本轮未重复追加。' : '以下记忆已随请求发送，模型是否采纳由实际回复决定。'));
        if (message.warning) body.append(hint(message.warning));
        for (const ref of message.refs) {
          const entry = data.items.find(e => e.id === ref.id);
          if (!entry || entry.status === 'invalid' || entry.version !== ref.version) body.append(hint(entry ? '此记忆已修改或失效。' : '此记忆已删除。'));
          else body.append(card(entry));
        }
        return;
      }
      libraryPage();
    }
    function scopePage() {
      const chats = select(pairs(data.chats),chatId,'选择会话');
      chats.disabled = !!message;
      chats.onchange = () => run(() => {chatId=chats.value;roleId=undefined;return load();});
      const roles = select(data.roles.map(r => [r.id,r.name + (chat?.roleIds.includes(r.id) ? '' : '（不在本会话）')]),roleId,'选择角色');
      roles.onchange = () => run(() => {roleId=roles.value;return load();});
      body.append(row(chat && field('会话',chats),field('角色',roles)));
      if (chat) body.append(toggle('无记忆会话',config.privateChats.includes(chatId),
        checked => run(() => settings('private',{private:checked}))),
        hint('开启后，本会话所有角色均不读取、不整理、不从消息保存记忆。普通聊天记录和长对话压缩仍按原设置处理。'));
      const effective = resolve(config,ctx());
      body.append(el('div',(role?.name || '当前范围') + '　·　' + modes[effective.mode] + '　·　来自' + labels[effective.source],'mem-callout'));
      const group = el('div',null,'mem-list');
      const choices = Object.entries(modes);
      for (const scope of ['chatRole','chat','project','role','global']) {
        if (scope === 'chat' && !chat || scope === 'chatRole' && !chat?.roleIds.includes(roleId) || scope === 'role' && !role) continue;
        const name = labels[scope];
        const parent = scope === 'global';
        const mode = parent ? config.mode : config.overrides[key(scope,ctx())] || '';
        const control = select(parent ? choices : [['','继承'], ...choices],mode,name);
        control.onchange = () => run(async () => {
          try { await settings(scope,{...(parent ? config : {}),mode:control.value}); }
          catch (err) { control.value = mode; throw err; }
        });
        group.append(field(name,control));
      }
      body.append(group,hint('设置即时生效，从上往下取第一个非「继承」的设置。角色默认跨项目生效。仅整理会把新消息交给整理模型，但当前回复不读取记忆。'),
        hint('总开关和无记忆会话优先。Slack 私信和 Gemini 网页不会自动带入记忆。'));
    }
    function automatic() {
      const off = toggle('总开关关闭后仍自动整理',config.collectWhileOff);
      const preferences = toggle('跨项目使用「我的偏好」',config.preferences);
      const models = data.roles.filter(r => r.enabled !== false && ['codex','claude'].includes(r.engine));
      const roleInput = select([['','不调用整理模型'], ...models.map(r => [r.id,[r.name,r.model || '默认模型',r.location].join(' · ')])],config.modelRoleId,'整理角色');
      const budget = input(config.dailyLimit,'','number');
      budget.min = '0'; budget.max = '500';
      const endpoint = input(config.endpoint,'http://127.0.0.1:11434/v1/embeddings');
      const model = input(config.embeddingModel,'与接口匹配的向量模型');
      const apiKey = input('',data.hasKey ? '已保存，留空保留原密钥' : '本地服务可以留空','password');
      apiKey.autocomplete='new-password';
      const remove = toggle('移除此接口已保存的密钥',false);
      body.append(off,hint('默认关闭。勾选后仍遵守各层整理设置，可能消耗额度。不会补采暂停期间的对话。'),
        preferences,hint('只跨项目使用你手动指定的偏好。自动提取的内容始终留在来源项目。'),
        el('h3','后台提炼'),row(field('整理角色',roleInput),field('自动整理每日上限（0 为不限）',budget)),
        hint('使用所选角色的模型、账号和运行位置。约 1 分钟后、累计 8 条消息或工作流结束后自动提取，与群聊压缩分开。提取和复核分别计次，达到上限后等待恢复，不会跳过复核。'),
        el('h3','语义检索（可选）'),hint('默认只在本机按关键词匹配。填写兼容 OpenAI 的完整向量接口后，当前问题和可用记忆将发送给该服务。可使用本机服务。'),
        field('向量接口',endpoint),row(field('向量模型',model),field('接口密钥',apiKey)));
      if (data.hasKey) body.append(remove);
      body.append(row(button('保存设置',() => settings('global',{...config,collectWhileOff:off.firstChild.checked,
        preferences:preferences.firstChild.checked,modelRoleId:roleInput.value,dailyLimit:Number(budget.value),
        endpoint:endpoint.value,embeddingModel:model.value,apiKey:apiKey.value,removeKey:remove.firstChild.checked}),'mem-primary')));
    }
    function historyPage(consolidate=false) {
      if (!data.chats.length) { body.append(hint('这个项目还没有会话。')); return; }
      const models = data.roles.filter(r => r.canSummarize);
      const initial = models.some(r => r.id === config.modelRoleId) ? config.modelRoleId : '';
      const organizer = select([['','请选择整理角色'], ...models.map(r =>
        [r.id,[r.name,r.model || '默认模型',r.location].join(' · ')])],initial,'本次整理角色');
      organizer.disabled = !models.length;
      const limit = input('','不限','number');
      limit.min = '0';
      body.append(row(field('本次整理角色',organizer),field('本次调用上限（可选）',limit)),hint(models.length
        ? '手动整理不计入每日自动整理上限，仍消耗所选账号额度。包含暂停期间的普通消息。'
        : '没有可用的整理角色。请启用 Codex 或 Claude 角色，并在项目中配置对应位置的目录。'));
      if (consolidate) body.append(el('p','仅回查本项目自动记忆对应的原文，可精简已有条目、归档缺乏长期价值的内容。跳过旧摘要、手动记忆、置顶内容及受限来源。归档后可恢复。','mem-callout'));
      else body.append(hint('整理角色会结合相邻消息和可读取的项目规则判断长期价值。转发派单、待评审的引文、单个功能的默认设置和任务进度不应成为长期记忆。'));
      const list = el('div',null,'mem-list');
      const selected = new Set();
      const choices = new Map();
      for (const c of data.chats) {
        const option = toggle(c.name + (c.historyBlock ? '（'+c.historyBlock+'）' : ''),false,checked => {
          if (checked) selected.add(c.id); else selected.delete(c.id);
          update();
        });
        option.firstChild.disabled = !!c.historyBlock;
        if (!c.historyBlock) choices.set(c.id,option.firstChild);
        list.append(option);
      }
      const all = button('全选',() => {
        const checked = selected.size !== choices.size;
        selected.clear();
        for (const [id,box] of choices) {
          box.checked = checked;
          if (checked) selected.add(id);
        }
        update();
      });
      all.disabled = !choices.size;
      const countLabel = hint('');
      countLabel.setAttribute('role','status');
      const preview = hint('');
      preview.setAttribute('role','status');
      let timer, revision = 0;
      const request = () => ({action:'history',projectId,ids:[...selected],historyRoleId:organizer.value,consolidate});
      const start = button(consolidate?'开始重新提炼':'整理所选会话',async () => {
        if ((!selected.size && !consolidate) || !organizer.value) return;
        clearTimeout(timer);
        revision++;
        const input = request();
        input.limit = Number(limit.value);
        if (!limit.validity.valid || !Number.isSafeInteger(input.limit)) throw new Error('本次调用上限请填正整数，留空或填 0 表示不限。');
        const plan = await rpc({...input,preview:true});
        if (!plan.messages) throw new Error('没有可整理的新消息。已排队的任务可在「整理进度」查看。');
        const budget = input.limit ? '本次最多调用 '+input.limit+' 次，到达上限后暂停。' : '本次不限次数。';
        if (!dialog.open || !confirm('交给「'+organizer.selectedOptions[0].text+'」整理？\n\n'+costWarning+'\n'+estimateText(plan)+'。\n预估不含模型输出和客户端附加内容。'+budget)) return;
        const count = await rpc({...input,fingerprint:plan.fingerprint});
        tab = 'reports';
        await load('已加入 ' + count + ' 条消息。只有通过独立复核的长期记忆才会保存。');
      },'mem-primary');
      function update() {
        all.textContent = choices.size && selected.size === choices.size ? '取消全选' : '全选';
        countLabel.textContent = '已选 '+selected.size+' / '+choices.size+' 个可选会话' +
          (selected.size && !organizer.value ? ' · 请选择本次整理角色' : '');
        start.disabled = (!selected.size && !consolidate) || !organizer.value;
        clearTimeout(timer);
        const current = ++revision;
        preview.hidden = start.disabled;
        if (start.disabled) return;
        preview.textContent = '正在预估输入用量…';
        timer = setTimeout(async () => {
          if (!preview.isConnected) return;
          try {
            const plan = await rpc({...request(),preview:true});
            if (current !== revision) return;
            preview.textContent = plan.messages ? estimateText(plan)+'（不含输出和客户端附加内容）' :
              '没有符合条件的新消息，请检查生效范围和队列。';
            start.disabled = !plan.messages;
          } catch { if (current === revision) preview.textContent = '无法预估用量，请刷新后重新选择。'; }
        },250);
      }
      organizer.onchange = update;
      update();
      if (consolidate) {
        body.append(preview,row(start,button('返回记忆库',()=>{tab='library';render();})));
        return;
      }
      const actions = row(all,countLabel,start);
      actions.classList.add('mem-history-actions');
      if (!choices.size) body.append(hint(enabled() ? '暂无可选会话，请检查「生效范围」和角色启用状态。' : '请开启总开关后再选择会话。'));
      body.append(actions,preview,list);
    }
    function libraryPage() {
      const filters = select([['active','当前记忆'],['all','全部记忆'],['inactive','已停用与归档'],['invalid','已失效'],
        ...Object.entries(scopes),['lesson','工作经验']],filter,'筛选记忆');
      const query = input(search,'搜索记忆或标签','search');
      query.setAttribute('aria-label','搜索记忆');
      const add = button('新建记忆',() => edit(), 'mem-primary');
      const list = el('div',null,'mem-results');
      function draw() {
        filter=filters.value;search=query.value;
        const items = data.items.filter(e => (filter==='all' || e.status===filter || e.status==='active' &&
          (filter==='lesson' ? e.kind==='lesson' : e.scope===filter)) &&
          [e.text,...e.tags].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
        list.replaceChildren();
        const sorted = items.sort((a,b)=>Number(b.pinned)-Number(a.pinned) || b.updatedAt-a.updatedAt);
        if (!sorted.length) list.append(hint(!data.items.length ? '还没有记忆。你可以从一条消息保存，或选择整理角色自动提取。' :
          filter==='active' && !search ? '暂无生效的记忆。可在「已停用与归档」中查看旧条目。' : '没有匹配的记忆。'));
        let offset = 0;
        const more = button('加载更多',page);
        function page() {
          more.remove();
          for (const entry of sorted.slice(offset,offset+40)) list.append(card(entry));
          offset+=40;
          if (offset<sorted.length) list.append(more);
        }
        page();
      }
      query.oninput=draw;filters.onchange=draw;
      const refine=button('重新提炼',()=>{
        tab='history';
        consolidate=true;
        render();
      });
      refine.disabled = !data.items.some(e=>e.author==='auto' && !e.pinned && e.kind!=='summary' &&
        (e.status==='active' || e.archived==='legacy'));
      body.append(row(query,filters,refine,add),hint('只保留跨会话有用的偏好、约束、决策和经验。自动记忆直接生效，可随时修正。手动保存或置顶后受保护。'),list);
      draw();
    }
    function card(entry) {
      const item = el('article',null,'mem-item');
      const state = {legacy:'旧版归档',reviewed:'重新提炼后归档',expired:'长期未使用',capacity:'低频归档',superseded:'已被替代',revoked:'已撤销'}[entry.archived] ||
        {active:'已保存',inactive:'已停用',invalid:'已失效'}[entry.status];
      const meta = [entry.pinned && '置顶',state,scopes[entry.scope],data.roles.find(r=>r.id===entry.roleId)?.name,
        entry.kind !== 'manual' && kinds[entry.kind], ...entry.tags.map(t => '#'+t)].filter(Boolean);
      item.append(el('div',meta.join('　·　'),'mem-kind'),el('p',entry.text,'mem-text'));
      const actions = row();
      if (entry.status !== 'invalid') {
        actions.append(hint((entry.author === 'auto' ? '自动整理' : '我') + ' · ' + new Date(entry.updatedAt).toLocaleString('zh-CN')));
        if (entry.sources.length) actions.append(button('原文',async () => {
          const sources = await rpc({action:'sources',projectId,id:entry.id,version:entry.version});
          body.replaceChildren(row(button('返回',render),el('h3','记忆来源')));
          for (const s of sources) body.append(hint([s.name,s.speaker,new Date(s.at).toLocaleString('zh-CN')].join(' · ')),el('p',s.text,'mem-text'));
          body.scrollTop = 0;
        }));
        actions.append(button('编辑',() => edit(entry)));
        if (entry.status==='active') actions.append(button(entry.pinned?'取消置顶':'置顶',()=>save(entry,{pinned:!entry.pinned})));
        actions.append(button(entry.status==='active'?'停用':entry.archived?'恢复':'启用',()=>save(entry,{status:entry.status==='active'?'inactive':'active'})));
      }
      actions.append(button('删除',async () => {
        if (!confirm('删除这条记忆并阻止从原来源再次自动提取？原始聊天、已发送的请求、回复和既有备份会保留。')) return;
        await rpc({action:'delete',id:entry.id,version:entry.version,requestId:crypto.randomUUID(),projectId});
        await load('记忆已删除');
      },'mem-remove'));
      item.append(actions);
      return item;
    }
    async function save(entry, changes, requestId=crypto.randomUUID()) {
      const value = {...entry,...changes};
      await rpc({action:'save',projectId,chatId,id:entry?.id,version:entry?.version,requestId,
        messageId:entry || tab!=='message' ? undefined : messageId, text:value.text,tags:value.tags,scope:value.scope,
        roleId:value.scope==='role'?value.roleId:undefined,pinned:value.pinned,status:value.status});
      if (tab === 'message') tab='library';
      filter=value.status==='inactive'?'inactive':'active';
      await load('记忆已保存');
    }
    function edit(entry) {
      const text = el('textarea');
      text.rows=4;
      text.value = entry?.text || (tab==='message' ? [...message.text].slice(0,240).join('') : '');
      text.placeholder='希望 AI 以后记住什么？';
      const tags=input(entry?.tags.join('、'),'最多 4 个，用顿号或逗号分隔');
      const scope=select(Object.entries(scopes),entry?.scope||'team','接收范围');
      const member=select(pairs(data.roles.filter(r=>r.member&&!['slack-chat','gemini-web'].includes(r.engine))),entry?.roleId,'接收角色');
      const pinned=toggle('置顶，优先带入',entry?.pinned);
      const detail=hint('');
      const recipient=field('接收角色',member);
      function update() {
        recipient.hidden=scope.value!=='role';
        detail.textContent = {role:'仅选中角色的请求会带入。公开回复可能被其他角色看到，请勿保存秘密。',
          preference:'跨项目个人偏好。开启「跨项目使用」后可供其他项目使用。',
          team:'本项目开启读取的 AI 角色均可使用。'}[scope.value];
      }
      const counter = hint('');
      let requestId = crypto.randomUUID();
      const count = () => { counter.textContent = [...text.value.trim()].length + ' / 240 字'; };
      text.oninput=count;scope.onchange=update;count();update();
      const submit=button('保存记忆',()=>save(entry,{
        text:text.value,scope:scope.value,roleId:member.value,tags:tags.value.split(/[,，、]/).map(t=>t.trim()).filter(Boolean),
        pinned:pinned.firstChild.checked,status:entry?.status==='inactive'?'inactive':'active'
      },requestId),'mem-primary');
      for (const node of [text,tags,scope,member,pinned]) node.addEventListener('input',()=>{requestId=crypto.randomUUID();});
      body.replaceChildren(el('h3',entry?'编辑记忆':tab==='message'?'记住这条消息':'新建记忆'),field('正文',text),counter);
      if (!entry && tab==='message' && [...message.text].length>240) body.append(hint('原文较长，已选取前 240 字，请核对并修改。'));
      body.append(field('标签',tags),row(field('接收范围',scope),recipient),detail,pinned,
        row(submit,button('取消',()=>{if(tab==='message')tab='library';render();})));
      text.focus();
    }
    dialog.append(head,tabs,body,notification,status);
    document.body.append(dialog);
    dialog.showModal();
    const timer = setInterval(async () => {
      if (!config || busy) return;
      const target = projectId;
      try {
        const result = await rpc({action:'status',projectId:target});
        if (!busy && target === projectId) showStatus(result);
      } catch { status.textContent='无法读取整理状态，请刷新。'; }
    },5000);
    dialog.onclose = () => {clearInterval(timer);dialog.remove();};
    head.append(el('h2','记忆中心'),close);
    void run(() => load());
  }
  window.deskMemory = {open};
})();
