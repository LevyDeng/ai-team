(() => {
  const stateLabels={ready:'已同步',pending:'尚未查询',unsupported:'暂不支持自动查询',not_signed_in:'登录或密钥需要检查',error:'查询失败'};
  const names={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity',kimi:'Kimi Code',cursor:'Cursor Agent',codebuddy:'WorkBuddy',workbuddy:'WorkBuddy（兼容测试）',opencode:'OpenCode',dsh:'DeepSeek Harness（DSH）','custom-acp':'自定义 ACP',openai:'OpenAI API',gemini:'Gemini API','gemini-web':'Gemini 网页版',deepseek:'DeepSeek API',moonshot:'Moonshot API'};
  const time=value=>value&&Number.isFinite(value)?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
  function summary(entry){
    if(!entry)return '额度未查询';
    if(entry.loading)return '正在查询额度…';
    if(entry.state==='error')return entry.updatedAt?'额度查询失败 · 保留上次同步的数据':'额度查询失败';
    if(entry.state==='not_signed_in')return stateLabels[entry.state];
    const balance=entry.balances?.[0];if(balance)return 'API 余额 '+balance.remaining+' '+balance.currency;
    const window=entry.windows?.[0];if(window)return window.resetsAt&&window.resetsAt*1000<=Date.now()?'额度待更新':
      window.usedPercent===null?(window.remainingCount===undefined?'额度未知':'剩余 '+window.remainingCount.toLocaleString('zh-CN')):'剩余 '+(100-window.usedPercent).toLocaleString('zh-CN',{maximumFractionDigits:1})+'%';
    return stateLabels[entry.state]||'额度未知';
  }
  function createQuota(container,{refresh,guide,error,api,roleIds=[],focusRole}){
    let snapshot,busy=false,disposed=false,request=0,opening=false,nativeView;const currentRoles=new Set(roleIds);
    container.innerHTML='<div class="usage-center-controls"><label>显示<select class="usage-filter"><option value="all">全部启用的角色</option><option value="current">当前对话的启用角色</option></select></label><input class="usage-search" placeholder="搜索角色或 Agent" aria-label="搜索额度条目"><button type="button" class="usage-refresh-all">刷新显示项</button></div><p class="hint">按登录配置汇总，同一账号的额度共享。绿色是剩余可用额度，灰色是已用额度。</p><div class="usage-cards"></div>';
    const filter=container.querySelector('.usage-filter'),search=container.querySelector('.usage-search'),list=container.querySelector('.usage-cards'),button=container.querySelector('.usage-refresh-all');
    const overview=document.createElement('div');overview.className='usage-overview';overview.append(...container.childNodes);container.append(overview);
    const nativeHost=document.createElement('section');nativeHost.className='native-quota-host';nativeHost.hidden=true;container.append(nativeHost);
    const back=()=>{nativeHost.hidden=true;overview.hidden=false;container.closest('dialog')?.classList.remove('native-quota-open');};
    async function showGuide(roleId){if(opening||disposed)return;opening=true;const version=++request;try{const result=await guide(roleId);if(result?.kind!=='quota')return;if(disposed||version!==request){api['quota-stop'](result.id).catch(()=>{});return;}nativeView?.destroy();nativeView=window.createQuotaView(nativeHost,{api,error,back});overview.hidden=true;nativeHost.hidden=false;container.closest('dialog')?.classList.add('native-quota-open');nativeView.open(result);}catch(problem){if(!disposed)error(problem);}finally{opening=false;}}
    filter.value='all';
    search.value=focusRole||'';
    filter.onchange=()=>render(snapshot);search.oninput=()=>render(snapshot);
    search.onkeydown=event=>{if(event.key==='Enter')event.preventDefault();};
    const entries=()=>{const q=search.value.trim().toLowerCase();return(snapshot?.accountUsage||[]).filter(entry=>{
      const roles=snapshot.roles.filter(role=>entry.roleIds.includes(role.id));return(filter.value!=='current'||roles.some(r=>currentRoles.has(r.id)))&&(!q||[names[entry.engine],names[entry.provider],...roles.map(r=>r.name)].join(' ').toLowerCase().includes(q));
    });};
    const run=async ids=>{if(busy)return;busy=true;render(snapshot);try{for(const id of ids){const next=await refresh(id);if(next)render(next);}}catch(e){error(e);}finally{busy=false;render(snapshot);}};
    button.onclick=()=>run(entries().filter(e=>e.refreshable).map(e=>e.roleIds[0]));
    function node(tag,text,className){const element=document.createElement(tag);element.textContent=text;if(className)element.className=className;return element;}
    function render(value){
      snapshot=value;if(!value)return;list.replaceChildren();const shown=entries();button.disabled=busy||!shown.some(e=>e.refreshable);
      for(const entry of shown){
        const card=node('article','','usage-card'),roles=value.roles.filter(role=>entry.roleIds.includes(role.id)),location=value.locations.find(l=>l.id===entry.locationId);card.dataset.state=entry.state;
        const header=node('div','','usage-card-header');header.append(node('h3',names[entry.provider==='native'?entry.engine:entry.provider]||entry.engine));
        const actions=node('div','','usage-card-actions');
        if(entry.refreshable){const reload=node('button',entry.loading?'查询中…':'刷新');reload.type='button';reload.disabled=busy||entry.loading;reload.title='刷新间隔：本机 1 分钟，VPS 5 分钟';reload.onclick=()=>run([entry.roleIds[0]]);actions.append(reload);}
        if(entry.guide){const open=node('button',entry.nativeConsole?'原生面板':'官方查看');open.type='button';if(entry.nativeConsole)open.dataset.nativeQuota='';open.onclick=()=>showGuide(entry.roleIds[0]);actions.append(open);}
        header.append(actions);card.append(header,node('p',roles.map(r=>r.name).join('、'),'usage-role-names'),node('p',(location?.name||'')+' · '+(entry.provider==='native'?'订阅 / 原生账号':'API 计费')+(roles.length>1?' · 共用登录配置':''),'hint'));
        card.append(node('p',entry.state==='ready'&&!entry.loading&&(entry.windows.length||entry.balances.length)?entry.cached?'上次同步的数据':'已同步':summary(entry),'usage-status'));
        for(const w of entry.windows||[]){
          const expired=w.resetsAt&&w.resetsAt*1000<=Date.now(),row=node('div','','account-usage-window'),heading=node('div','','account-usage-heading');
          const duration=w.windowMinutes===300?'5 小时':w.windowMinutes===10080?'7 天':w.windowMinutes?w.windowMinutes+' 分钟':'';
          const label=(w.label==='5h'||w.label==='7d')?duration:w.label.replace(' · Primary',' · 主要窗口').replace(' · Secondary',' · 次要窗口')+(duration?'（'+duration+'）':'');
          const remainingPercent=w.usedPercent===null?null:100-w.usedPercent;
          const remaining=remainingPercent===null?(w.remainingCount===undefined?'未知':'剩余 '+w.remainingCount.toLocaleString('zh-CN')):'剩余 '+remainingPercent.toLocaleString('zh-CN',{maximumFractionDigits:1})+'%';
          heading.append(node('span',label),node('strong',expired?'待更新':remaining));
          row.append(heading);
          if(!expired&&remainingPercent!==null){
            const progress=document.createElement('progress');progress.max=100;progress.value=remainingPercent;progress.setAttribute('aria-label',label+' 剩余可用额度');progress.title=remaining;
            row.append(progress);
          }
          row.append(node('small',expired?'已到重置时间，请刷新':w.resetsAt?time(w.resetsAt*1000)+' 重置':'未提供重置时间'));card.append(row);
        }
        for(const b of entry.balances||[])card.append(node('p','可用余额：'+b.remaining+' '+b.currency,'usage-balance'));
        let note='';
        if(entry.state==='error')note=entry.cached?'请核对上次同步时间，数据可能不是最新的。':'未能读取额度，请检查安装、登录和角色代理设置后重试。';
        else if(entry.state==='not_signed_in')note='请使用角色登录入口，或检查已保存的 API Key。';
        else if(entry.reason==='custom_endpoint')note='自定义 API 地址的计费规则无法确定，请到服务商后台查看。';
        else if(entry.reason==='agy_cli_version')note='更新到 Antigravity CLI 1.5.28 或更新版本后可直接查看。'+(entry.nativeConsole?'也可打开原生面板。':'');
        else if(entry.reason==='agy_cli_missing')note='未找到这个角色使用的 Antigravity CLI，请检查运行位置和启动路径。';
        else if(entry.state==='unsupported')note=entry.engine==='antigravity'&&entry.provider==='native'?(entry.nativeConsole?'可点击“原生面板”查看。':'请在对应服务器的官方 CLI 查看。'):entry.provider!=='native'?'暂不支持查询，请到服务商控制台查看。':entry.locationId!=='local'&&!entry.managed?'请在对应服务器的官方 Agent 中查看额度。':'暂不支持自动查询，请使用官方入口。';
        else if(!entry.windows.length&&!entry.balances.length)note='点击刷新查询额度。';
        if(entry.engine==='gemini-web')note='额度以 Gemini 网页上的提示为准。';
        if(note)card.append(node('p',note,'hint'));
        if(entry.source==='claude-cli-control'&&entry.windows.some(w=>/fable/i.test(w.label)))card.append(node('p','模型专项额度与账号总额度分别展示，不相加。','hint'));
        if(entry.updatedAt)card.append(node('small','上次同步 · '+time(entry.updatedAt)+' · 本机时间','hint'));
        list.append(card);
      }
      if(!shown.length)list.append(node('p','没有符合条件的启用角色。','hint'));
    }
    function stopNative() {
      request++;
      nativeView?.destroy();
      nativeView=undefined;
      back();
    }
    return {render,stopNative,destroy(){disposed=true;stopNative();}};
  }

  const number = new Intl.NumberFormat('zh-CN');
  const percent = new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1});
  const totalTokens = usage => usage.inputTokens + usage.outputTokens;
  function roleLabel(role) {
    return (role.name || '未命名角色') + (role.removed ? '（已删除）' : role.disabled ? '（已禁用）' : '');
  }
  function usageTable(title, firstHeading) {
    const wrapper = document.createElement('div');
    wrapper.className = 'role-usage-table-wrap';
    const table = document.createElement('table');
    table.className = 'role-usage-table';
    table.createCaption().textContent = title;
    const header = table.createTHead().insertRow();
    for (const label of [firstHeading,'输入','输出','合计','缓存命中','有记录 / 条目']) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      header.append(cell);
    }
    wrapper.append(table);
    return {wrapper,body:table.createTBody()};
  }
  function appendUsageRow(body, label, values, detail=false) {
    const row = body.insertRow();
    if (detail) row.className='role-usage-detail';
    const heading = document.createElement('th');
    heading.scope = 'row';
    if (typeof label === 'string') heading.textContent=label;
    else heading.append(label);
    row.append(heading);
    for (const value of values) {
      const cell = row.insertCell();
      if (typeof value === 'string') cell.textContent=value;
      else cell.append(value);
    }
  }
  function cacheRate(usage) {
    if (!usage.cacheInputTokens) return '—';
    const rate = document.createElement('span');
    const partial = usage.cacheInputTokens < usage.inputTokens || usage.recorded < usage.replies || usage.partial > 0;
    rate.textContent = percent.format(usage.cachedInputTokens/usage.cacheInputTokens)+(partial?'（部分）':'');
    rate.title = '命中 '+number.format(usage.cachedInputTokens)+' / 有缓存记录的输入 '+number.format(usage.cacheInputTokens)+' token';
    return rate;
  }
  function createStats(panel, api, { showBreakdown = false } = {}) {
    panel.innerHTML = `
      <div class="usage-center-controls">
        <label>时间范围<select class="role-usage-range">
          <option value="today">今天</option><option value="week" selected>最近 7 天</option>
          <option value="month">最近 30 天</option><option value="custom">自选日期</option>
        </select></label>
        <label>角色<select class="role-usage-role"><option value="">全部角色</option></select></label>
        <button type="button" class="role-usage-reload">刷新统计</button>
      </div>
      <div class="role-usage-dates" hidden>
        <label>开始时间<input type="datetime-local" class="role-usage-from"></label>
        <label>结束时间<input type="datetime-local" class="role-usage-to"></label>
      </div>
      <p class="hint">按发言开始时的电脑本机时间统计。缓存命中率按有缓存记录的输入 token 加权计算。</p>
      <p class="hint role-usage-status" role="status"></p>
      <div class="role-usage-view" role="group" aria-label="统计视角">
        <button type="button" data-usage-view="role" aria-pressed="true">按角色</button>
        <button type="button" data-usage-view="date" aria-pressed="false">按日期</button>
      </div>
      <div class="role-usage-report"></div>`;
    const get = selector => panel.querySelector(selector);
    const range=get('.role-usage-range'), role=get('.role-usage-role');
    const dates=get('.role-usage-dates'), from=get('.role-usage-from'), to=get('.role-usage-to');
    const reload=get('.role-usage-reload'), status=get('.role-usage-status'), report=get('.role-usage-report');
    const views=[...panel.querySelectorAll('[data-usage-view]')];
    let generation=0, timer, currentData, view='role', expanded;
    const format = (usage, value) => usage.recorded ? number.format(value) : '—';
    const dataRow = usage => [
      format(usage,usage.inputTokens),format(usage,usage.outputTokens),
      format(usage,totalTokens(usage)),cacheRate(usage),usage.recorded+' / '+usage.replies,
    ];
    function render(data) {
      const selected=role.value, oldLabel=role.selectedOptions[0]?.textContent;
      role.replaceChildren(new Option('全部角色',''),...data.roles.map(profile=>new Option(roleLabel(profile),profile.id)));
      if (selected && !data.roles.some(profile=>profile.id===selected)) role.add(new Option(oldLabel || '所选角色',selected));
      role.value=selected;
      if (range.value !== 'custom') { from.value=data.from+'T00:00'; to.value=data.to+'T23:59'; }
      const start=data.from.replace('T',' '), end=data.to.replace('T',' ');
      status.textContent=start===end?start:start+' 至 '+end;
      if (!data.total.replies) {
        status.textContent+=' · 没有符合条件的回复或任务。';
      }
      currentData=data;
      renderReport();
    }
    function renderReport(focusKey = document.activeElement?.dataset.usageKey) {
      report.replaceChildren();
      const data=currentData;
      if (!data?.total.replies) return;
      const summary = document.createElement('p');
      summary.className = 'role-usage-total';
      summary.textContent = data.total.recorded
        ? '共 '+number.format(totalTokens(data.total))+' token · '+data.total.recorded+' / '+data.total.replies+' 条有用量记录'
          +(data.total.partial?' · '+data.total.partial+' 条仅有部分用量':'')
        : '这段时间的回复或任务暂无用量记录。';
      if (showBreakdown && data.total.recorded) summary.append(' · 输入 '+number.format(data.total.inputTokens)+' · 输出 '+number.format(data.total.outputTokens));
      if (data.total.cacheInputTokens) summary.append(' · 缓存命中 ',cacheRate(data.total));
      const byRole=view==='role', periods=[...data.periods].reverse();
      const {wrapper,body}=usageTable(byRole?'角色用量 · token':'每日用量 · token',byRole?'角色 / 日期':'日期 / 角色');
      const labels=new Map(data.roles.map(profile=>[profile.id,roleLabel(profile)]));
      let target;
      for (const group of (byRole?data.byRole:periods)) {
        const key=byRole?group.id:group.date;
        const label=byRole?roleLabel(group):group.date;
        const open=key===expanded;
        const toggle=document.createElement('button');
        toggle.type='button';
        toggle.className='role-usage-row-toggle quiet';
        toggle.textContent=label;
        toggle.dataset.usageKey=key;
        toggle.setAttribute('aria-expanded',String(open));
        toggle.title=byRole?'查看此角色的每日用量':'查看当天的角色用量排行';
        toggle.onclick=()=>{expanded=open?undefined:key;renderReport(key);};
        appendUsageRow(body,toggle,dataRow(group));
        if (key===focusKey) target=toggle;
        if (!open) continue;
        if (byRole) {
          for (const day of periods) {
            const usage=day.roles.find(item=>item.id===key);
            if (usage) appendUsageRow(body,day.date,dataRow(usage),true);
          }
        } else {
          group.roles.forEach((usage,index)=>{
            const rank=usage.recorded?(index+1)+'. ':'';
            appendUsageRow(body,rank+labels.get(usage.id),dataRow(usage),true);
          });
        }
      }
      report.append(summary,wrapper);
      target?.focus({preventScroll:true});
    }
    async function load(preserveReport = false) {
      clearTimeout(timer);
      const version=++generation;
      dates.hidden=range.value!=='custom';
      if (preserveReport !== true) { currentData=undefined;report.replaceChildren(); }
      if (!dates.hidden && (!from.value || !to.value || from.value>to.value)) {
        status.textContent='请选择有效的起止时间。';
        return;
      }
      if (preserveReport !== true) status.textContent='正在读取用量记录…';
      try {
        const data=await api['role-usage-stats']({range:range.value,roleId:role.value,from:from.value,to:to.value});
        if (version===generation) render(data);
      } catch {
        if (version===generation) status.textContent='暂时无法读取用量记录，请刷新重试。';
      }
    }
    for (const input of [range,role,from,to]) input.onchange=load;
    reload.onclick=load;
    for (const button of views) button.onclick=()=>{
      if (view===button.dataset.usageView) return;
      view=button.dataset.usageView;
      expanded=undefined;
      for (const choice of views) choice.setAttribute('aria-pressed',String(choice===button));
      renderReport();
    };
    return {
      load,
      update() { clearTimeout(timer); timer=setTimeout(()=>load(true),250); },
      cancel() { generation++; clearTimeout(timer); },
    };
  }
  function create(container, options) {
    const storageKey='ai-team.usage-tab';
    container.innerHTML = `
      <div class="project-settings-tabs usage-tabs" role="tablist" aria-label="用量">
        <button type="button" id="usage-tab-quota" role="tab" aria-controls="usage-panel-quota">账户额度</button>
        <button type="button" id="usage-tab-stats" role="tab" aria-controls="usage-panel-stats">用量统计</button>
      </div>
      <section id="usage-panel-quota" role="tabpanel" aria-labelledby="usage-tab-quota"></section>
      <section id="usage-panel-stats" role="tabpanel" aria-labelledby="usage-tab-stats"></section>`;
    const tabs=[...container.querySelectorAll('[role=tab]')];
    const [quotaTab,statsTab]=tabs;
    const panels=[...container.querySelectorAll('[role=tabpanel]')];
    const quota=createQuota(panels[0],options);
    const stats=createStats(panels[1],options.api);
    let current, snapshot;
    function select(tab, remember=false) {
      if (remember) {
        try { localStorage.setItem(storageKey,tab.id); } catch {}
      }
      if (tab===current) return;
      tabs.forEach((button,i)=>{
        button.setAttribute('aria-selected',String(button===tab));
        button.tabIndex=button===tab?0:-1;
        panels[i].hidden=button!==tab;
      });
      current=tab;
      if (tab===statsTab) { quota.stopNative(); void stats.load(); }
      else { stats.cancel(); quota.render(snapshot); }
    }
    tabs.forEach((tab,index)=>{
      tab.onclick=()=>select(tab,true);
      tab.onkeydown=event=>{
        const next={ArrowLeft:1-index,ArrowRight:1-index,Home:0,End:1}[event.key];
        if (next===undefined) return;
        event.preventDefault();
        select(tabs[next],true);
        tabs[next].focus();
      };
    });
    let savedTab;
    try { savedTab=localStorage.getItem(storageKey); } catch {}
    select(options.focusRole?quotaTab:tabs.find(tab=>tab.id===savedTab)||quotaTab);
    return {
      render(value){snapshot=value;if(current===quotaTab)quota.render(value);},
      update(){if(current===statsTab)stats.update();},
      destroy(){stats.cancel();quota.destroy();},
    };
  }
  window.deskUsage={create,createStats,summary};
})();
