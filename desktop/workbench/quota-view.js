(() => {
  const windowNames={weekly:'每周额度','5h':'5 小时额度'};
  function groupName(name){return name.replace(/\bmodels?\b/gi,'模型').replace(/\band\b/gi,'与').replace(/\s+/g,' ').trim();}
  function bucketName(bucket){return windowNames[bucket.window]||bucket.name;}
  function resetText(value){
    if(!value)return '暂无重置时间';
    const ms=Date.parse(value)-Date.now();if(!Number.isFinite(ms))return '暂无重置时间';
    if(ms<=0)return '即将重置';
    const minutes=Math.ceil(ms/60000),days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
    return (days?days+' 天 '+hours+' 小时':hours?hours+' 小时 '+minutes%60+' 分钟':minutes+' 分钟')+'后重置';
  }
  function level(remaining){return remaining<0.2?'low':remaining<0.5?'medium':'high';}
  function percent(remaining){return Math.round(remaining*1000)/10;}
  function create(container,{api,error,back}){
    let disposed=false,busy=false,active;
    container.innerHTML='<header class="native-quota-toolbar"><button type="button" class="quota-back">返回额度列表</button><strong>Antigravity 额度</strong><button type="button" class="quota-refresh">刷新额度</button></header><p class="quota-status hint" role="status"></p><div class="quota-groups"></div>';
    const status=container.querySelector('.quota-status'),groups=container.querySelector('.quota-groups'),refresh=container.querySelector('.quota-refresh'),title=container.querySelector('strong');
    function render(report){
      groups.replaceChildren();
      for(const group of report.groups){
        const card=document.createElement('section');card.className='quota-group';
        const head=document.createElement('h3');head.textContent=groupName(group.name);card.append(head);
        for(const bucket of group.buckets){
          const row=document.createElement('div');row.className='quota-bucket';row.dataset.level=level(bucket.remaining);
          const label=document.createElement('div');label.className='quota-bucket-head';
          const name=document.createElement('span');name.textContent=bucketName(bucket);
          const value=document.createElement('strong');value.textContent='剩余 '+percent(bucket.remaining).toLocaleString('zh-CN',{maximumFractionDigits:1})+'%';
          label.append(name,value);
          const bar=document.createElement('div');bar.className='quota-bar';bar.setAttribute('role','progressbar');bar.setAttribute('aria-label',groupName(group.name)+' '+bucketName(bucket)+' 剩余额度');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax','100');bar.setAttribute('aria-valuenow',String(percent(bucket.remaining)));
          const fill=document.createElement('i');fill.style.width=percent(bucket.remaining)+'%';bar.append(fill);
          const reset=document.createElement('small');reset.textContent=resetText(bucket.resetTime);if(bucket.resetTime)reset.title=new Date(bucket.resetTime).toLocaleString('zh-CN');
          row.append(label,bar,reset);card.append(row);
        }
        groups.append(card);
      }
      status.textContent='额度由 agy usage --json 读取，更新于 '+new Date(report.fetchedAt).toLocaleTimeString('zh-CN')+'。同组模型共享每周与 5 小时额度。';
    }
    async function load(){
      if(!active||busy||disposed)return;busy=true;refresh.disabled=true;status.textContent='正在读取额度…';
      try{const report=await api['quota-query'](active.roleId);if(!disposed)render(report);}
      catch(problem){if(!disposed){status.textContent=(problem?.message||'额度读取失败。')+' 可刷新重试，或到角色设置确认登录状态。';error(problem);}}
      finally{busy=false;if(!disposed)refresh.disabled=false;}
    }
    container.querySelector('.quota-back').onclick=()=>{active=undefined;back();};
    refresh.onclick=load;
    return {
      open(value){if(disposed)return;active=value;title.textContent=(value.title||'Antigravity')+' · Antigravity 额度';if(value.report)render(value.report);else load();},
      destroy(){disposed=true;active=undefined;},
    };
  }
  window.createQuotaView=create;
})();
