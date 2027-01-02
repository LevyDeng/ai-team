// Shared by the classic renderer, the React shell and the authenticated phone view.
(() => {
  const api = input => window.desk.resources(input);
  const el = (tag,cls,text) => {
    const node=document.createElement(tag);
    if (cls) node.className='rs-'+cls;
    if (text!=null) node.textContent=text;
    return node;
  };
  const wrap = (cls,...children) => {
    const node=el('div',cls);
    node.append(...children.filter(Boolean));
    return node;
  };
  const hint = text => el('p','hint',text);
  const button = (text,action,id,cls='button') => {
    const b=el('button',cls,text);
    b.type='button';
    b.dataset.key=id;
    b.onclick=action;
    return b;
  };
  const names={cpu:'CPU',gpu:'GPU',vram:'显存',memory:'内存',disk:'磁盘',desktop:'桌面控制',
    mouse:'鼠标',keyboard:'键盘',screen:'屏幕',camera:'摄像头',microphone:'麦克风',audio:'音频输出',
    build:'编译',benchmark:'性能测试',recording:'录制',render:'渲染',inference:'本地推理',game:'游戏验证',
    port:'端口',editor:'编辑器',custom:'自选资源',terminal:'项目终端',workflow:'工作流',interactive:'交互终端',
    agent:'角色任务',external:'外部服务',graphics:'3D',compute:'计算',encode:'编码',decode:'解码',copy:'复制'};
  const percent=n=>Number.isFinite(n)?Math.round(n)+'%':'—';
  const measured=n=>Number.isFinite(n)?n.toFixed(1)+'%':'—';
  const size=n=>Number.isFinite(n)?n>=1024?(n/1024).toFixed(1)+' GiB':Math.round(n)+' MiB':'—';
  const capacity=(used,total)=>Number.isFinite(used) && total>=1024 ?
    (used/1024).toFixed(1)+' / '+(total/1024).toFixed(1)+' GiB' : size(used)+' / '+size(total);
  const busiest=sample=>sample.gpus.filter(d=>d.usage!=null).sort((a,b)=>b.usage-a.usage || b.usedMiB-a.usedMiB)[0];
  const speed=n=>Number.isFinite(n)?n.toFixed(1)+' MiB/s':'—';
  const time=(n,date=false)=>new Date(n).toLocaleString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',
    ...(date && {month:'numeric',day:'numeric'}),hour12:false});
  const duration=n=>{
    const seconds=Math.max(0,Math.floor(n/1000));
    if (seconds<60) return seconds+' 秒';
    return Math.floor(seconds/60)+' 分 '+seconds%60+' 秒';
  };
  const who=t=>[t.projectName,t.chatName,t.roleName].filter(Boolean).join(' · ')||'未关联的任务';
  const waitingHint='资源充足时自动放行';
  const section=(title,...children)=>wrap('section',el('h3','heading',title),...children);
  const notice=(label,detail,grade)=>{
    const box=wrap('notice',el('strong',null,label),detail && hint(detail));
    box.dataset.grade=grade;
    return box;
  };
  const metric=(name,value,detail)=>wrap('metric',el('span','label',name),el('strong','value',value),detail && hint(detail));
  const tabs=[['overview','总览'],['tasks','运行任务'],['queue','预约队列'],['reports','测试记录'],['machines','机器共享']];
  const errorText=error=>{
    const msg=String(error?.message || '').replace(/^.*?Error:\s*(?:Error:\s*)?/,'');
    return /^[\u4e00-\u9fff]/.test(msg)?msg:'暂时无法读取资源状态，请稍后再试。';
  };
  const graphKeys=['cpu','gpu','memory','vram','disk'];
  const svgNode=(tag,props)=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [k,v] of Object.entries(props)) node.setAttribute(k,v);
    return node;
  };

  function graph(ui) {
    const picker=wrap('tools');
    for (const min of [1,5,15]) {
      const select=button(min+' 分钟',()=>{ui.minutes=min;ui.draw();},'min-'+min);
      select.setAttribute('aria-pressed',String(min===ui.minutes));
      picker.append(select);
    }
    const panel=wrap('section',wrap('row',el('h3','heading','负载变化'),picker));
    const end=ui.data.sample?.at || Date.now();
    const start=Math.min(end-1000,Math.max(end-ui.minutes*60000,ui.data.history[0]?.at || 0));
    const rows=ui.data.history.filter(p=>p.at>=start && p.at<=end);
    const legend=wrap('legend');
    for (const key of graphKeys) {
      const b=button(names[key],()=>{
        if (ui.hidden.has(key)) ui.hidden.delete(key); else ui.hidden.add(key);
        if (ui.hidden.size===graphKeys.length) ui.hidden.clear();
        ui.draw();
      },'series-'+key,'series');
      b.style.setProperty('--series','var(--rs-'+key+')');
      b.setAttribute('aria-pressed',String(!ui.hidden.has(key)));
      legend.append(b);
    }
    panel.append(legend);
    if (rows.length<2) {
      panel.append(hint('正在积累采样数据，连续采样后会显示趋势。'));
      return panel;
    }
    const chart=wrap('plot');
    const svg=svgNode('svg',{viewBox:'0 0 700 130',preserveAspectRatio:'none','aria-hidden':'true'});
    const x=t=>(t-start)*700/(end-start);
    for (const key of graphKeys) {
      if (ui.hidden.has(key)) continue;
      let d='',previous=0;
      for (const sample of rows) {
        if (!Number.isFinite(sample[key])) {previous=0;continue;}
        d+=(sample.at-previous>10000?'M':'L')+x(sample.at).toFixed(2)+' '+(130-1.3*sample[key]).toFixed(2);
        previous=sample.at;
      }
      if (d) svg.append(svgNode('path',{d,fill:'none',stroke:'var(--rs-'+key+')','stroke-width':2,'vector-effect':'non-scaling-stroke'}));
    }
    const marker=el('div','marker'), details=el('output','cursor');
    const slider=el('input','slider');
    slider.type='range';
    slider.min=0;
    slider.max=rows.length-1;
    slider.value=ui.cursor??slider.max;
    slider.setAttribute('aria-label','查看指定时刻的负载');
    slider.dataset.key='inspect';
    function inspect(sample) {
      marker.style.left=(x(sample.at)/7)+'%';
      details.textContent=time(sample.at)+'　'+graphKeys.filter(k=>!ui.hidden.has(k)).map(k=>names[k]+' '+percent(sample[k])).join('　');
      slider.setAttribute('aria-valuetext',details.textContent);
    }
    slider.oninput=()=>{ui.cursor=Number(slider.value);inspect(rows[ui.cursor]);};
    slider.onpointermove=e=>{
      if (e.pointerType!=='mouse') return;
      const r=chart.getBoundingClientRect();
      const value=(e.clientX-r.left)*700/r.width;
      inspect(rows.reduce((a,b)=>Math.abs(x(a.at)-value)<Math.abs(x(b.at)-value)?a:b));
    };
    slider.onpointerleave=()=>inspect(rows[slider.value]);
    slider.ondblclick=()=>{ui.cursor=null;slider.value=slider.max;inspect(rows.at(-1));};
    slider.onblur=()=>{ui.cursor=null;};
    inspect(rows[slider.value]);
    chart.append(svg,marker,slider);
    panel.append(wrap('chart',wrap('scale',el('span',null,'100%'),el('span',null,'50%'),el('span',null,'0%')),chart),
      wrap('axis',el('span',null,time(start)),el('span',null,time(end))),details);
    return panel;
  }

  function gauges(sample) {
    const used=sample.totalMiB!=null && sample.availableMiB!=null ? sample.totalMiB-sample.availableMiB:null;
    const card=busiest(sample);
    return wrap('metrics',metric('CPU',percent(sample.cpu),'整机使用率'),
      metric(card?'GPU '+card.index:'GPU',percent(sample.gpu),card?'显存 '+capacity(card.usedMiB,card.totalMiB):'未取得引擎数据'),
      metric('内存',percent(sample.memory),capacity(used,sample.totalMiB)),
      metric('磁盘',percent(sample.disk),'读 '+speed(sample.readMiB)+'\n写 '+speed(sample.writeMiB)));
  }

  function overview(ui) {
    const {sample:s,active,waiting,limited,assessment}=ui.data;
    if (!s) return wrap('empty',hint('还没有采样数据。远程位置需要先连接并采样。'));
    const result=wrap('stack',notice(assessment.title,assessment.detail,assessment.grade));
    if (limited) result.append(hint('当前只有基础 CPU 和内存采样。无法核实进程归属、显卡或磁盘状态。'));
    result.append(gauges(s));
    if (active.length || waiting.length) result.append(button('查看预约队列　'+active.length+' 项使用中 · '+waiting.length+' 项等待中',
      ()=>ui.navigate('queue'),'see-queue','jump'));
    result.append(graph(ui));
    const gpus=section('显卡与显存');
    if (!s.gpus.length) gpus.append(hint('当前系统未提供 GPU 计数器。缺失指标以「—」显示。'));
    for (const g of s.gpus) {
      const stats=['graphics','compute','encode','decode','copy'].filter(k=>g[k]!=null).map(k=>names[k]+' '+percent(g[k]));
      gpus.append(wrap('device',wrap('row',el('strong',null,'GPU '+g.index+(g.name?' · '+g.name:'')),
        el('b',null,percent(g.usage))),wrap('tags',el('span',null,'显存 '+size(g.usedMiB)+' / '+size(g.totalMiB)),
          ...stats.map(s=>el('span',null,s)))));
    }
    result.append(gpus);
    return result;
  }

  function tasks(ui) {
    const data=ui.data;
    const body=section('正在运行的任务');
    if (!data.tasks.length) body.append(hint('当前机器没有登记中的任务。外部应用仍可能产生负载。'));
    for (const task of data.tasks) {
      const u=task.usage;
      const label=[names[task.kind],names[task.task],task.status==='waiting'?'等待资源':null].filter(Boolean).join(' · ');
      body.append(wrap('item',wrap('row',el('strong',null,who(task)),el('span','label',label)),
        u?wrap('tags',...['CPU '+measured(u.cpu),'GPU '+measured(u.gpu),'内存 '+size(u.memoryMiB),'显存 '+size(u.vramMiB),
          '读写 '+speed(u.ioMiB),u.processes+' 个进程'].map(v=>el('span',null,v))):hint(task.kind==='external'?
          '外部服务未提供独立的进程统计。':'等待采样，或暂时无法确认进程归属。')));
    }
    return wrap('stack',body,section('其他负载',wrap('metrics',metric('CPU',percent(data.otherCpu)),metric('GPU',percent(data.otherGpu))),
      hint('包括其他应用、未登记的进程，以及暂时无法确认归属的负载。进程内存可能含共享页。')));
  }

  function requestRow(ui,item,waiting) {
    const parts=item.resources.map(key=>names[key]);
    if (item.editor) parts.push(item.editor+(item.instance?' · '+item.instance:''));
    if (item.port) parts.push('端口 '+item.port);
    if (item.gpu!=null) parts.push('GPU '+item.gpu);
    if (item.vramMiB) parts.push('显存 '+size(item.vramMiB));
    if (item.memoryMiB) parts.push('内存 '+size(item.memoryMiB));
    const state=waiting?(item.priority?'优先 · ':'')+'已等待 '+duration(Date.now()-item.created):
      '剩余 '+duration(item.expires-Date.now());
    const row=wrap('item',wrap('row',el('strong',null,who(item)),el('span','label',state)),
      el('p',null,[item.locationName,names[item.type],item.reason].filter(Boolean).join(' · ')),
      hint((item.mode==='exclusive'?'独占':'共享')+' · '+parts.join('、')));
    if (waiting) {
      const actions=wrap('tools');
      for (const [action,label,explanation] of [
        ['priority',item.priority?'恢复顺序':'优先安排','只调整等待顺序，已开始的任务会继续运行。'],
        ['start','立即执行','将跳过负载检查和排队顺序，可能干扰其他任务。独占冲突及已占用端口仍会拦截。'],
        ['cancel','取消等待','将撤销这次预约，任务会收到取消结果。不会停止任何进程。'],
      ]) actions.append(button(label,()=>ui.confirm(label,who(item)+'。'+explanation,{action,id:item.id}),item.id+action));
      row.append(el('p','warning',item.reasons.join('、')||'等待资源分配'));
      if (item.blockers?.length) row.append(hint('正在等待　'+item.blockers.map(who).join('、')));
      row.append(actions);
    } else if (item.override) row.append(hint('已手动跳过负载检查'));
    return row;
  }
  function queue(ui) {
    const {active,waiting}=ui.data;
    const pending=wrap('section',wrap('row',el('h3','heading','等待中 · '+waiting.length),waiting.length>0 && hint(waitingHint)));
    if (waiting.length) pending.append(...waiting.map(q=>requestRow(ui,q,true)));
    else pending.append(hint('没有正在等待的预约。'));
    return wrap('stack',pending,
      section('使用中 · '+active.length,...(active.length?active.map(q=>requestRow(ui,q,false)):[hint('当前没有生效的预约。')])),
      hint('预约仅协调排队任务，不会暂停或关闭其他程序。'));
  }

  function reports(ui) {
    const items=ui.data.reports;
    if (!items.length) return wrap('empty',el('strong',null,'暂无性能测试记录'),
      hint('角色预约性能测试后会自动记录环境。可以让角色先预热，再开始正式测量并提交帧率数据。'));
    const panel=wrap('stack');
    for (const item of items) {
      const peaks=item.peaks;
      const metrics=item.metrics;
      const card=wrap('section',wrap('row',el('h3','heading',item.reason||'性能测试'),
        el('span','label',time(item.start,true)+' · '+(item.live?'测量中':duration(item.end-item.start)))),
        hint(who(item)+' · '+(item.scope==='process'?'指定进程树':'任务进程树')+' · '+item.usable+' / '+item.count+' 次有效采样'),
        notice(item.label,item.advice,item.grade));
      if (metrics && Object.keys(metrics).length) card.append(wrap('tags',el('span',null,'角色提供'),
        metrics.fps!=null && el('strong',null,'平均帧率 '+metrics.fps+' FPS'),
        metrics.low1Fps!=null && el('strong',null,'1% 低帧 '+metrics.low1Fps+' FPS'),
        metrics.frameTimeMs!=null && el('strong',null,'帧时间 '+metrics.frameTimeMs+' ms')));
      card.append(wrap('metrics',metric('其他 CPU 峰值',measured(peaks.otherCpu)),metric('其他 GPU 峰值',measured(peaks.otherGpu)),
        metric('自身 CPU 峰值',measured(peaks.ownCpu)),metric('自身 GPU 峰值',measured(peaks.ownGpu))),
        hint('整机峰值　内存 '+percent(peaks.memory)+' · 显存 '+percent(peaks.vram)+' · 磁盘 '+percent(peaks.disk)));
      if (item.reasons.length) card.append(hint(item.reasons.join('、')));
      for (const source of item.sources) card.append(hint('同时运行　'+who(source)+' · CPU '+percent(source.cpu)+' · GPU '+percent(source.gpu)));
      panel.append(card);
    }
    return panel;
  }

  function machines(ui) {
    const {machines,linked}=ui.data;
    const rows=section('运行位置');
    for (const m of machines) {
      const current=m.id===ui.locationId;
      const name=el('strong',null,m.name+(current?' · 当前查看':m.same?' · 同一台机器':m.shared?' · 共用队列':''));
      const row=wrap('item',wrap('row',name,
        el('span','label',m.ready?'CPU '+percent(m.cpu)+' · GPU '+percent(m.gpu):'尚未采样')));
      if (!current) {
        const actions=wrap('tools',button('查看',()=>ui.switchTo(m.id),'view-'+m.id));
        if (!m.shared && m.ready && machines.some(n=>n.id===ui.locationId && n.ready)) {
          actions.append(button('共用队列',()=>ui.confirm('共用队列','当前机器将与「'+m.name+'」共用所有资源的预约队列。两边的监测数据仍各自保留。',{action:'link',targetId:m.id}),'link-'+m.id));
        }
        row.append(actions);
      } else if (linked) row.append(button('解除共享',()=>ui.confirm('解除共享','解除后将独立安排这台机器的预约。',{action:'unlink'}),'unlink'));
      rows.append(row);
    }
    return wrap('stack',notice('什么时候需要共享队列','同一台机器的多个 SSH 位置会自动合并。若虚拟机或容器和宿主机共用硬件，请先分别采样，再手动共用队列。','info'),
      rows,hint('正在使用或等待资源时不能变更共享关系。解除共享请从发起共享的位置操作。'));
  }
  const pages={overview,tasks,queue,reports,machines};

  function open(locationId='local',tab='overview') {
    if (document.querySelector('.rs-center[open]') || !window.desk?.resources) return;
    const dialog=el('dialog','center');
    dialog.setAttribute('aria-label','资源中心');
    const title=el('h2','title','资源中心');
    const select=el('select','location');
    select.setAttribute('aria-label','运行位置');
    const status=el('span','updated');
    const body=wrap('body');
    const error=el('p','error');
    error.setAttribute('role','alert');
    const nav=wrap('tabs');
    const close=button('×',()=>dialog.close(),'close','close');
    close.setAttribute('aria-label','关闭资源中心');
    const refresh=button('刷新',()=>load('watch'),'refresh');
    const ui={locationId,tab,minutes:5,hidden:new Set(),draw,navigate,switchTo,confirm:ask};
    let generation=0,loading=false,paused=false,optionKey;
    const tools=wrap('header',title,select,refresh,close);
    dialog.append(tools,nav,error,body,wrap('foot',status,el('span',null,'缺失数据以「—」显示')));
    for (const [id,label] of tabs) nav.append(button(label,()=>navigate(id),id,'tab'));
    function navigate(id) {
      ui.tab=id;
      ui.cursor=null;
      body.scrollTop=0;
      error.textContent='';
      draw();
      if (ui.data && !loading) void load();
    }
    function switchTo(id) {
      ui.locationId=id;
      ui.data=null;
      select.value=id;
      generation++;
      navigate('overview');
      void load();
    }
    select.onchange=()=>switchTo(select.value);
    function draw() {
      for (const [i,[key,label]] of tabs.entries()) {
        const total=key==='queue'?ui.data?.waiting.length:key==='tasks'?ui.data?.tasks.length:0;
        nav.children[i].textContent=total?label+' '+total:label;
        nav.children[i].setAttribute('aria-pressed',String(key===ui.tab));
      }
      const data=ui.data;
      if (!data) {
        body.replaceChildren(hint('正在读取资源状态…'));
        status.textContent='';
        return;
      }
      const options=JSON.stringify(data.machines.map(m=>[m.id,m.name]));
      if (options!==optionKey) {
        select.replaceChildren(...data.machines.map(m=>new Option(m.name,m.id)));
        select.value=ui.locationId;
        optionKey=options;
      }
      const current=data.machines.find(m=>m.id===ui.locationId);
      const {sample}=data;
      status.textContent=sample?(sample.stale?'上次采样 ':'更新于 ')+time(sample.at):current?.local?'正在初始化采样':'尚未连接采样';
      refresh.textContent=loading?'采样中…':!current?.local && !current?.ready?'连接并采样':'刷新';
      const scroll=body.scrollTop;
      const focused=body.contains(document.activeElement) && document.activeElement.dataset.key;
      const content=pages[ui.tab](ui);
      if (data.error || sample?.stale) content.prepend(notice('实时数据暂不可用',data.error || '当前为上次采样，请刷新后再判断负载。','caution'));
      body.replaceChildren(content);
      if (focused) [...body.querySelectorAll('[data-key]')].find(b=>b.dataset.key===focused)?.focus({preventScroll:true});
      body.scrollTop=scroll;
    }
    async function load(action='overview') {
      if (!dialog.open || paused) return;
      const version=++generation;
      if (action==='watch') {
        loading=true;
        refresh.disabled=true;
        refresh.textContent='采样中…';
        error.textContent='';
      }
      try {
        const data=await api({action,locationId:ui.locationId});
        if (version!==generation || !dialog.open) return;
        ui.data=data;
        loading=false;
        draw();
      } catch (reason) {
        if (version!==generation || !dialog.open) return;
        error.textContent=errorText(reason);
        if (!ui.data) body.replaceChildren(hint('无法加载该位置。可切换到本机或重新采样。'));
        refresh.textContent='重试';
      } finally {
        if (version===generation) {loading=false;refresh.disabled=false;}
      }
    }
    function ask(label,text,request) {
      if (paused) return;
      paused=true;
      const panel=el('dialog','confirm');
      panel.setAttribute('aria-label',label);
      function finish() {
        if (!panel.isConnected) return;
        panel.close();
        panel.remove();
        paused=false;
        void load();
      }
      const back=button('返回',finish,'back');
      const go=button('确认'+label,async()=>{
        go.disabled=true;
        try {
          await api({...request,locationId:ui.locationId,confirm:true});
          error.textContent='';
        } catch (reason) { error.textContent=errorText(reason); }
        finally { finish(); }
      },'confirm','confirm-action');
      panel.append(el('h3','heading',label),hint(text),wrap('tools',back,go));
      panel.onclose=finish;
      dialog.append(panel);
      panel.showModal();
    }
    select.value=locationId;
    document.body.append(dialog);
    dialog.showModal();
    draw();
    void load();
    const timer=setInterval(()=>{
      if (!loading && !document.hidden && !body.matches(':active') && !body.querySelector(':active') && !body.querySelector('.rs-slider:focus')) void load();
    },2500);
    dialog.onclose=()=>{generation++;clearInterval(timer);dialog.remove();};
  }

  function mount(trigger,getChat,ready=()=>true) {
    if (!trigger || !window.desk?.resources) return;
    const text=el('span','now','资源');
    const count=el('span','count');
    count.hidden=true;
    trigger.append(text,count);
    trigger.hidden=false;
    trigger.onclick=async event=>{
      if (event.target===count) {
        try {
          const data=await api({action:'badge',chatId:getChat()});
          if (gone) return;
          if (data.waiting && data.firstWaiting) return open(data.firstWaiting,'queue');
        } catch { /* The overview has its own connection error state. */ }
      }
      if (!gone) open();
    };
    let gone=false,pending=false;
    async function update() {
      if (gone || pending || !ready() || document.hidden) return;
      const chatId=getChat();
      pending=true;
      try {
        const {sample:s,waiting,delay}=await api({action:'badge',chatId});
        if (gone || chatId!==getChat()) return;
        const card=s && busiest(s);
        text.textContent=s && !s.stale?'CPU '+percent(s.cpu)+'　GPU '+percent(s.gpu)+
          (card?.usedMiB!=null?'　显存 '+capacity(card.usedMiB,card.totalMiB):''):'资源';
        count.textContent=String(waiting);
        count.hidden=!waiting;
        trigger.title='资源中心 · 本机 '+text.textContent+(waiting?' · '+waiting+' 项等待中':'');
        trigger.dataset.busy=String(!!waiting || !!s && !s.stale && (s.cpu>=85 || s.gpu>=85));
        const banner=document.querySelector('#resource-delay');
        if (banner) {
          banner.hidden=!delay;
          if (delay) {
            banner.textContent=waitingHint;
            banner.setAttribute('aria-haspopup','dialog');
            banner.title=[delay.roleName || '当前任务',names[delay.type] || '任务',delay.reason,'查看预约队列'].filter(Boolean).join(' · ');
            banner.onclick=()=>open(delay.locationId,'queue');
          }
        }
      } catch {
        text.textContent='资源';
        trigger.title='资源中心 · 暂无实时数据';
        count.hidden=true;
      } finally {pending=false;}
    }
    void update();
    const timer=setInterval(update,3000);
    const clear=()=>{
      gone=true;
      clearInterval(timer);
      window.removeEventListener('pagehide',clear);
      trigger.onclick=null;
      text.remove();
      count.remove();
    };
    clear.refresh=()=>{void update();};
    window.addEventListener('pagehide',clear,{once:true});
    return clear;
  }
  window.deskResources={open,mount};
})();
