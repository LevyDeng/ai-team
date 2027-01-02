const assert = require('node:assert/strict');

async function run({evaluate,until,fixture,mode,window,agents}) {
  const dialog = 'document.querySelector("dialog.mem-center[open]")';
  const button = label => '[...' + dialog + '.querySelectorAll("button")].find(b=>b.textContent===' + JSON.stringify(label) + ')';
  const press = async label => {
    await until(dialog + ' && !' + dialog + '.querySelector(".mem-body").inert && !!' + button(label));
    await evaluate(button(label)+'.click()');
  };
  const select = async (label,value) => {
    const s = dialog + '.querySelector("select[aria-label=' + label + ']")';
    await until('!!' + s + ' && !' + dialog + '.querySelector(".mem-body").inert');
    await evaluate(s + '.value=' + JSON.stringify(value) + ';' + s + '.dispatchEvent(new Event("change"))');
  };
  const done = text => until(dialog + '?.innerText.includes(' + JSON.stringify(text) + ') && !' + dialog + '.querySelector(".mem-body").inert');
  const {chat,project,roles} = fixture;
  const context = JSON.stringify({chatId:chat.id,projectId:project.id,roleId:roles[0].id});
  const view = () => evaluate('desk.memory({...'+context+',action:"view"})');
  const errors = [];
  window.webContents.on('console-message', event => {if(event.level==='error') errors.push(event.message);});
  try {
    const entry = mode==='legacy'?'#memory-center-open':'button[aria-label=记忆中心]';
    await until('!!document.querySelector("'+entry+'")?.offsetWidth');
    if (mode==='legacy') {
      const size=window.getContentSize();
      try {
        window.setContentSize(size[0],610);
        await until('window.innerHeight<=620');
        assert.equal(await evaluate(`document.querySelectorAll('#memory-center-open').length===1 &&
          !!document.querySelector('.rail [data-page="locations"] + #memory-center-open + [data-page="settings"]') &&
          document.querySelector('#memory-center-open img').naturalWidth>0 &&
          document.querySelector('#phone-connect-open').getBoundingClientRect().bottom<=innerHeight &&
          !!document.querySelector('#sidebar-bottom #usage-center-open')`),true);
      } finally { window.setContentSize(...size); }
    } else {
      const size=window.getContentSize();
      try {
        window.setContentSize(size[0],650);
        await until('window.innerHeight<=660');
        assert.equal(await evaluate(`document.querySelectorAll('button[aria-label="记忆中心"]').length===1 &&
          !!document.querySelector('.rail button[title="位置"] + .rail-memory + button[title="设置"]') &&
          !document.querySelector('.titlebar button[aria-label="记忆中心"]') &&
          document.querySelector('.rail .rail-phone').getBoundingClientRect().bottom<=innerHeight`),true);
      } finally { window.setContentSize(...size); }
      await evaluate('document.querySelector(".rail button[title=角色]").click()');
      await until('!!document.querySelector(".role-tree")');
      await evaluate('document.querySelector(".rail .rail-memory").click()');
      await done('本会话角色');
      assert.equal(await evaluate(dialog+'.querySelector(".mem-tabs button[aria-pressed=true]")?.textContent'),'生效范围');
      assert.equal(await evaluate(dialog+'.querySelector("select[aria-label=选择角色]")?.value'),roles[0].id);
      await press('关闭');
      await until('!document.querySelector("dialog.mem-center")');
      await evaluate('document.querySelector(".rail button[title=项目]").click()');
      await until('!document.querySelector(".project-workspace").hidden');
    }
    await evaluate('document.querySelector("'+entry+'").click()');
    await done('总开关已关闭');
    await done('记忆整理可能消耗大量账号额度');
    assert.equal((await view()).config.dailyLimit,0);
    await evaluate(dialog+'.querySelector(".mem-master input").click()');
    await done('记忆设置已保存');
    assert.equal((await view()).config.enabled,true);
    await press('历史整理');
    await done('本次整理角色');
    const boxes = '[...'+dialog+'.querySelectorAll(".mem-list input[type=checkbox]")]';
    const checked = () => evaluate(boxes+'.filter(b=>b.checked).length');
    const ready = () => evaluate('!'+button('整理所选会话')+'.disabled');
    const total = await evaluate(boxes+'.length');
    assert.ok(total>1);
    assert.equal((await view()).config.modelRoleId,'');
    await evaluate(boxes+'[0].click()');
    assert.equal(await checked(),1);
    assert.equal(await ready(),false);
    await press('全选');
    assert.equal(await checked(),total);
    await select('本次整理角色',roles[0].id);
    assert.equal(await ready(),true);
    await done('预估输入约');
    await done('若全部复核');
    assert.equal((await view()).config.modelRoleId,'');
    await press('取消全选');
    assert.equal(await checked(),0);
    assert.equal(await ready(),false);
    await press('全选');
    const original = agents.run;
    let release;
    const response = new Promise(resolve=>{release=resolve;});
    let verify;
    const verification = new Promise(resolve=>{verify=resolve;});
    agents.run = async (id,role,project,signal,summary,{moderatorTask:task}) => {
      assert.equal(id,null);
      assert.equal(task.kind,'memory');
      const nonce=task.prompt.match(/"nonce":"([^"]+)"/)[1];
      const input=JSON.parse(task.prompt.split('\n\nData: ').at(-1));
      const quote='Always include offline documentation';
      if (task.phase==='verify') {
        await verification;
        return {status:'complete',text:JSON.stringify({nonce,checks:[{index:0,accept:true,basis:'standing_rule',quote}]}),
          cacheUsage:{inputTokens:200,outputTokens:50,cachedInputTokens:110}};
      }
      await response;
      const source=input.sources.findIndex(row=>row.text===quote);
      return {status:'complete',text:JSON.stringify({nonce,items:[
        {kind:'preference',action:'add',subject:'Documentation',source,quote,text:quote}]}),
        cacheUsage:{inputTokens:1000,outputTokens:120,cachedInputTokens:550}};
    };
    try {
      await evaluate('window.confirm=text=>text.includes("预估输入约"); true');
      await press('整理所选会话');
      await done('已入队，等待调度');
      assert.equal(await evaluate(dialog+'.innerText.includes("等待模型返回用量")'),false);
      await done('每批完成后更新进度');
      release();
      await until(button('刷新')+' && !'+dialog+'.querySelector(".mem-body").inert');
      await press('刷新');
      await done('正在复核');
      assert.equal((await view()).items.length,0);
      verify();
      await press('刷新');
      await done('已完成');
      await done('实际用量 1,370 Token');
      await done('独立复核 1 次');
      await done('缓存命中率 55.0%');
      await done('新增 1');
      assert.equal((await view()).status.used,0);
      await press('记忆库');
      await press('重新提炼');
      await select('本次整理角色',roles[0].id);
      await done('预估输入约');
      await press('返回记忆库');
    } finally {
      release();
      verify();
      await evaluate('delete window.confirm');
      agents.run = original;
    }
    await press('生效范围');
    await select('选择会话',chat.id);
    await select('选择角色',roles[0].id);
    await select('项目','off');
    await done('来自项目');
    await select('本会话角色','collect');
    await done('来自本会话角色');
    await press('历史整理');
    await done('当前生效范围不允许整理');
    await press('全选');
    assert.equal(await checked(),1);
    assert.equal(await evaluate(boxes+'.some(b=>b.disabled && b.checked)'),false);
    await press('生效范围');
    await select('本会话角色','read');
    await done('仅使用　·　来自本会话角色');
    await press('自动整理');
    await done('记忆整理可能消耗大量账号额度');
    await select('整理角色',roles[0].id);
    await evaluate('window.confirm=()=>false; true');
    await press('保存设置');
    await until('!'+dialog+'.querySelector(".mem-body").inert');
    assert.equal((await view()).config.modelRoleId,'');
    await select('整理角色',roles[0].id);
    await evaluate(dialog + '.querySelector(".mem-body .mem-toggle input").click()');
    await evaluate('window.confirm=text=>text.includes("大量账号额度") && text.includes("每日调用上限"); true');
    await press('保存设置');
    await done('记忆设置已保存');
    await evaluate('delete window.confirm');
    assert.equal((await view()).config.collectWhileOff,true);
    await evaluate(dialog+'.querySelector(".mem-master input").click()');
    await done('允许整理的范围仍会在后台处理');
    await press('记忆库');
    await done('Always include offline documentation');
    assert.equal(await evaluate(dialog+'.innerText.includes("待确认")'),false);
    await press('重新提炼');
    await done('仅回查本项目自动记忆');
    await select('本次整理角色',roles[0].id);
    await done('没有符合条件的新消息');
    assert.equal(await evaluate(button('开始重新提炼')+'.disabled'),true);
    await press('返回记忆库');
    await press('新建记忆');
    await evaluate(dialog + '.querySelector("textarea").value="Initial fixture"');
    await press('保存记忆');
    await done('Initial fixture');
    await press('编辑');
    await evaluate(dialog + '.querySelector("textarea").value="Edited fixture"');
    await press('保存记忆');
    await done('Edited fixture');
    await press('置顶');
    await done('取消置顶');
    await press('停用');
    await done('已停用');
    await press('启用');
    await done('取消置顶');
    assert.ok((await view()).items.some(e=>e.text==='Edited fixture'));
    await press('历史整理');
    await done('整理所选会话');
    assert.equal(await evaluate(button('全选')+'.disabled'),true);
    assert.equal(await ready(),false);
    await press('关闭');
    await until('!document.querySelector("dialog.mem-center")');
    const remember = '[...document.querySelectorAll("button")].find(b => b.textContent === "记住")';
    await until('!!' + remember);
    await evaluate(remember+'.click()');
    await done('记住这条消息');
    await press('保存记忆');
    await done('原文');
    await press('原文');
    await done('记忆来源');
    await press('返回');
    await press('生效范围');
    await done('无记忆会话');
    await evaluate(dialog+'.querySelector(".mem-body .mem-toggle input").click()');
    await done('来自无记忆会话');
    assert.ok((await view()).config.privateChats.includes(chat.id));
    const dimensions=await evaluate('(()=>{const d='+dialog+';return [d.clientWidth,d.scrollWidth,d.getBoundingClientRect().bottom,innerHeight]})()');
    assert.equal(dimensions[0],dimensions[1]);
    assert.ok(dimensions[2]<=dimensions[3]);
    if (process.env.AI_TEAM_MEMORY_CAPTURE==='1') {
      window.setContentSize(1200,900);
      window.webContents.invalidate();
      await require('node:timers/promises').setTimeout(400);
      const file = require('node:path').resolve(__dirname,'../../.tmp/memory-scope-'+mode+'.png');
      require('node:fs').writeFileSync(file,(await window.webContents.capturePage()).toPNG());
    }
    await press('关闭');
    const privateChat = await evaluate('desk["chat-add"]('+JSON.stringify({
      projectId:project.id,name:'No memory',roleIds:[roles[0].id],withoutMemory:true
    })+')');
    assert.ok((await view()).config.privateChats.includes(privateChat.id));
    const fork = await evaluate('desk["chat-branch"]('+JSON.stringify(privateChat.id)+',"Private fork",[])');
    assert.ok((await view()).config.privateChats.includes(fork.id));
    console.log('Memory smoke passed:',mode);
  } catch (error) {
    console.error('Memory smoke failed:',mode,errors,await evaluate(dialog+'?.innerText'));
    throw error;
  }
}
module.exports = {run};
