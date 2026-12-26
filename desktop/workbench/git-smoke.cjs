const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {setTimeout:wait} = require('node:timers/promises');

async function untilPage(page,expression) {
  for (let i=0;i<200;i++) {
    if (await page(expression)) return;
    await wait(75);
  }
  throw new Error('Git UI timeout: ' + expression + '\n' + await page('document.body.innerText.slice(-1000)'));
}

async function phoneTest(bridge,shot) {
  const {BrowserWindow} = require('electron');
  const status = await bridge.start({port:0,bindHost:'127.0.0.1',persist:false});
  const base = 'http://127.0.0.1:' + status.port;
  const pair = await bridge.createPairing({mode:'lan',baseUrl:base});
  const phone = new BrowserWindow({show:false,width:390,height:844,useContentSize:true,webPreferences:{
    sandbox:true,contextIsolation:true,backgroundThrottling:false,partition:'git-mobile-test',
  }});
  const page = expression => phone.webContents.executeJavaScript(expression);
  try {
    await phone.loadURL(base + '/workbench/?ui=v2');
    await untilPage(page,'!!document.querySelector("#mobile-pair-input")');
    await page("document.querySelector('#mobile-pair-input').value=" + JSON.stringify(pair.pairing.token) +
      ";document.querySelector('#mobile-pair-form').requestSubmit()");
    await untilPage(page,'!!document.querySelector(".mobile-tools-slot button:enabled") && document.querySelector("#mobile-auth-screen").hidden && !!document.querySelector(".reading-column .message")');
    await page('document.querySelector(".mobile-tools-slot button").click()');
    const menu = '[...document.querySelectorAll(".mobile-tools button")].find(b => b.textContent.trim() === "Git")';
    await untilPage(page,'!!' + menu);
    await page(menu + '.click()');
    await untilPage(page,'!!document.querySelector(".git-pages")');
    await page('document.querySelectorAll(".git-pages button")[3].click()');
    await untilPage(page,'!!document.querySelector(".git-tree")');
    await shot('phone',phone);
    assert(await page('innerWidth === 390 && document.documentElement.scrollWidth <= 390 && document.querySelector(".git-panel").scrollWidth <= 390'));
    await page('document.querySelectorAll(".git-pages button")[1].click()');
    await untilPage(page,'!!document.querySelector(".git-log button")');
    await page('document.querySelector(".git-log button").click()');
    await untilPage(page,'!!document.querySelector(".git-diff")');
    await shot('phone-diff',phone);
  } catch (error) {
    console.error('Phone Git UI error:',error);
    await shot('phone-failure',phone);
    throw error;
  } finally { phone.destroy();await bridge.stop(); }
}

async function verifyPauseDuringSnapshot({page,chat,roles,calls}) {
  const invoke = (method,...args) => page('window.desk["workflow-group-' + method + '"](...' + JSON.stringify([chat.id,...args]) + ')');
  const definition = await invoke('save',null,{type:'teams',title:'Pause during snapshot',criteria:'No launch after pause',
    teams:{implement:[roles[0].id],review:[roles[1].id]},limit:1});
  const {TaskChanges} = require('./git-task.cjs');
  const original = TaskChanges.prototype.begin;
  let enter,release;
  const entered = new Promise(resolve=>{enter=resolve;});
  const gate = new Promise(resolve=>{release=resolve;});
  const before = calls.length;
  TaskChanges.prototype.begin = async () => {enter();await gate;return [];};
  try {
    const run = await invoke('start',definition.id);
    await Promise.race([entered,wait(8000).then(()=>{throw new Error('Snapshot timeout');})]);
    await invoke('stop',run);
    release();
    await untilPage(page,'window.desk.snapshot().then(s=>!s.running[' + JSON.stringify(chat.id) + '])');
    assert.equal(chat.workflowRuns.at(-1).status,'paused');
    assert.equal(calls.length,before);
  } finally {
    release();
    TaskChanges.prototype.begin = original;
  }
}

async function verifyNativePaths({page,chat,role,folder,agents,interactiveAgents,store}) {
  const {prepareLocal} = agents, {spawn} = interactiveAgents;
  let context, cwd, prepared;
  try {
    agents.prepareLocal = async (target,home,project) => {
      prepared = project.directories[0].path;
      context = fs.readFileSync(path.join(home,'context.txt'),'utf8');
      return {executable:'git-test-agent',env:{CLAUDE_CONFIG_DIR:home},extra:[]};
    };
    interactiveAgents.spawn = (executable,args,options) => {
      cwd = options.cwd;
      let end;
      return {onExit(callback) {end = callback;},kill() {end();},onData() {},write() {},resize() {}};
    };
    const id = await page('window.desk["agent-terminal-open"](' + JSON.stringify(chat.id) + ',' + JSON.stringify(role.id) + ')');
    assert.equal(cwd,folder);
    assert.equal(prepared,folder);
    assert.ok(context.includes('Working directory for this role: ' + folder));
    assert.ok(chat.nativeSessions?.[role.id]);
    await page('window.desk["agent-terminal-close"](' + JSON.stringify(id) + ')');
  } finally {
    agents.prepareLocal = prepareLocal;
    interactiveAgents.spawn = spawn;
  }

  const executor = require('./local-executor.cjs');
  const original = {...executor};
  let request;
  try {
    process.argv.push('--local-executor-only');
    executor.start = async (_data,_task,input) => {
      request = input;
      fs.writeFileSync(path.join(input.project.directories[0].path,'worker.txt'),'isolated');
    };
    executor.follow = async (_data,task,_signal,receive) => {
      const message = {id:'worker-reply-' + task.id,roleId:role.id,roleName:role.name,kind:'assistant',status:'complete',
        text:'Background result',at:Date.now()};
      receive({messages:[message]});
      return {result:message};
    };
    executor.clear = () => {};
    await page('window.desk.send(' + JSON.stringify({chatId:chat.id,roleIds:[role.id],text:'Check worker path',rounds:1,attachmentIds:[]}) + ')');
    await untilPage(page,'window.desk.snapshot().then(s=>!s.running[' + JSON.stringify(chat.id) +
      '] && s.chats.find(c=>c.id===' + JSON.stringify(chat.id) + ')?.lastMessage?.text.includes("Background result"))');
    assert.equal(request.project.directories[0].path,folder);
    assert.equal(store.get('chats',chat.id).messages.at(-1).gitChanges[0].untracked,1);
  } finally { Object.assign(executor,original);process.argv.pop(); }
}

async function run({window,mode,store,emit,agents,interactiveAgents,phoneBridge,evaluate:page,until}) {
  const output = path.resolve(__dirname,'../../.tmp/git-feature');
  fs.mkdirSync(output,{recursive:true});
  const base = fs.mkdtempSync(path.join(output,'smoke-'));
  const root = path.join(base,'Branch Project');
  const shot = async (name,win = window) => {
    await wait(280);
    await win.webContents.capturePage();
    await wait(110);
    fs.writeFileSync(path.join(output,'git-' + name + '.png'),(await win.webContents.capturePage()).toPNG());
  };
  const errors = [];
  window.webContents.on('console-message',event=>{if(event.level==='error') errors.push(event.message);});
  const runGit = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
  try {
    fs.mkdirSync(root);
    const cli = (...args) => runGit(root,...args);
    cli('init','-b','main');
    cli('config','user.name','Fixture');cli('config','user.email','test@example.invalid');
    cli('config','commit.gpgSign','false');cli('config','core.hooksPath',path.join(base,'empty-hooks'));
    fs.writeFileSync(path.join(root,'index.ts'),'export const version = 1\n');
    cli('add','index.ts');cli('commit','-m','feat: initial example');
    fs.writeFileSync(path.join(root,'index.ts'),'export const version = 2\nexport const enabled = true\n');
    fs.writeFileSync(path.join(root,'例子 文档.md'),'# Example\n');
    const {chat,project,roles} = require('./fixtures.cjs').seed(store,root);
    store.state.settings.maxJobs = 4;
    store.save();emit();
    const target = {chatId:chat.id,projectId:project.id,directory:0};
    const call = (action,values = {}) => page('window.desk.git(' + JSON.stringify({...target,action,...values}) + ')');
    const calls = [];
    agents.run = async (id,role,workspace,signal,summary,context) => {
      if (context.moderatorTask?.kind === 'git-message') {
        assert.equal(id,null);
        assert.match(context.moderatorTask.prompt,/export const enabled/);
        return {status:'complete',text:'feat: enable example'};
      }
      const folder = workspace.directories[0].path;
      assert.notEqual(folder,root);
      calls.push({id,folder});
      fs.writeFileSync(path.join(folder,'index.ts'),'export const actor = ' + JSON.stringify(role.name) + '\n// ``` @所有人 ``` @游戏顾问 \n');
      await wait(250);
      return store.message(id,{kind:'assistant',roleId:role.id,roleName:role.name,status:'complete',
        text:context.workflowAttemptId ? 'Work completed.\nVERDICT: PASS' : 'Work completed.'});
    };
    window.setContentSize(1410,900);
    if (mode === 'legacy') {
      await until('document.querySelectorAll("[data-chat]").length > 0');
      await page('document.querySelector("#tool-git").click()');
      await until('document.querySelector("#git-tools")?.textContent.includes("index.ts")');
      await until('document.querySelector("#git-tools .git-pages")?.textContent.includes("贮藏")');
      await page('document.querySelectorAll("#git-tools .git-pages button")[3].click()');
      await until('!!document.querySelector("#git-tools .git-tree")');
      await shot('legacy');
      await page('openChat(null,' + JSON.stringify(roles[0].id) + ')');
      await until('!!document.querySelector("#dialog .git-chooser")');
      await page('document.querySelector("#dialog .git-chooser").open=true;document.querySelector("#c-name").value="Git bound chat";' +
        'const mode=document.querySelector("#dialog .git-chooser select");mode.value="new";mode.dispatchEvent(new Event("change",{bubbles:true}))');
      await until('!!document.querySelector("#dialog .git-fields input[required]")');
      await page('(() => {const field=document.querySelector("#dialog .git-fields input[required]");' +
        'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"legacy/branch");' +
        'field.dispatchEvent(new Event("input",{bubbles:true}))})()');
      await page('document.querySelector("#dialog-form").requestSubmit()');
      await untilPage(page,'document.querySelector("#chat-title").textContent==="Git bound chat"');
      assert.equal(store.state.chats.find(item=>item.name==='Git bound chat').gitWorktrees[0].root,root + '-worktrees' + path.sep + 'legacy-branch');
      await untilPage(page,'document.querySelector(".git-summary")?.textContent.includes("legacy/branch")');
      await page('document.querySelector("#tools-close").click();document.querySelector("#tool-files").click()');
      await untilPage(page,'document.querySelector("#file-path")?.textContent.includes("legacy-branch")');
      assert.equal(await page('document.querySelector("#file-list").textContent.includes("例子 文档.md")'),false);
      assert.deepEqual(errors,[]);
      console.log('Shared Git panel and new chat picker passed in the original renderer.');
      return;
    }
    await until('!!document.querySelector(".tools-buttons button[title=Git]")');
    await page('window.confirm=()=>true;document.querySelector(".tools-buttons button[title=Git]").click()');
    await untilPage(page,'document.querySelector(".git-panel")?.textContent.includes("index.ts")');
    const within = (selector,label) => '[...document.querySelectorAll(' + JSON.stringify(selector) +
      ')].find(b => b.innerText.trim() === ' + JSON.stringify(label) + ')';
    const click = async (label,selector = '.git-panel button') => {
      const button = within(selector,label);
      await untilPage(page,'!!' + button + ' && !' + button + '.disabled');
      await page(button + '.click()');
    };
    await shot('changes');
    await page('document.querySelector(".git-file").click()');
    await untilPage(page,'document.querySelector(".git-diff")?.textContent.includes("enabled")');
    await shot('diff');
    await click('暂存');
    await untilPage(page,'document.querySelector(".git-panel")?.textContent.includes("已暂存") && !!document.querySelector(".git-commit")');
    await click('生成');
    await untilPage(page,'document.querySelector(".git-commit textarea")?.value === "feat: enable example"');
    await page('document.querySelector(".git-commit .git-submit").click()');
    await untilPage(page,'document.querySelector(".git-notice")?.textContent.includes("已提交到")');
    assert.equal(cli('log','-1','--format=%s'),'feat: enable example');
    await click('历史');
    await untilPage(page,'document.querySelectorAll(".git-log li").length === 2');
    await shot('history');
    await click('分支');
    await untilPage(page,'!!document.querySelector("[aria-label=新建本地分支名]")');
    await shot('branches');
    await click('工作树');
    await click('新建工作树');
    await untilPage(page,'!!document.querySelector(".git-fields input[required]")');
    await page('(() => { const input=document.querySelector(".git-fields input[required]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"feat/isolated");input.dispatchEvent(new Event("input",{bubbles:true})) })()');
    await click('创建工作树');
    await untilPage(page,'document.querySelector(".git-summary")?.textContent.includes("feat/isolated")');
    const folder = chat.gitWorktrees[0].path;
    const other = store.state.chats.find(item=>item.id!==chat.id);
    const readFile = id => page('window.desk.files(' + JSON.stringify(project.id) + ',0,["index.ts"],"read",' + JSON.stringify(id) + ')');
    assert.equal((await readFile(chat.id)).path,path.join(folder,'index.ts'));
    assert.equal((await readFile(other.id)).path,path.join(root,'index.ts'));
    await click('工作树');
    await untilPage(page,'document.querySelectorAll(".git-tree").length===2');
    await shot('trees');
    const info = await page('(async()=>{const id=await window.desk["terminal-open"](' + JSON.stringify(project.id) + ',0,' +
      JSON.stringify(chat.id) + ');const item=(await window.desk.terminals()).find(row=>row.id===id);await window.desk["terminal-close"](id);return item;})()');
    assert.equal(info.cwd,folder);
    assert.equal(info.state,'ready');
    await page('window.desk.send(' + JSON.stringify({chatId:chat.id,roleIds:[roles[0].id],text:'Run a task',rounds:1,attachmentIds:[]}) + ')');
    await untilPage(page,'!!document.querySelector(".git-card")');
    assert.equal(calls[0].folder,folder);
    assert.equal(chat.messages.at(-1).gitChanges[0].files,1);
    await click('查看变更','.git-card button');
    await untilPage(page,'document.querySelector(".git-diff")?.textContent.includes("actor")');
    await click('邀请审查');
    await untilPage(page,'!!document.querySelector(".git-panel .git-check input")');
    await page('document.querySelector(".git-panel .git-check input").click()');
    await click('带入草稿');
    await untilPage(page,'document.querySelector(".composer-card textarea")?.value.includes("审查")');
    const draft = await page('document.querySelector(".composer-card textarea").value');
    assert.match(draft,/@所有人/);
    assert.deepEqual(require('./mentions.js').resolve(draft,roles).roleIds,[roles[2].id]);
    await shot('review');
    await page('document.querySelector(".tools-buttons button[title=项目文件]").click()');
    await untilPage(page,'!!document.querySelector(".git-file-diff")');
    await page('document.querySelector(".git-file-diff").click()');
    await untilPage(page,'document.querySelector(".git-diff")?.textContent.includes("actor")');
    const current = await call('status');
    const plans = ['a','b'].map((name,i) => ({name:'plan/' + name,roleId:roles[i].id,note:'Approach ' + name}));
    const result = await call('parallel',{plans,goal:'Implement example',start:true,confirm:true,token:current.token});
    assert.equal(result.chatIds.length,2);
    await untilPage(page,'window.desk.snapshot().then(s=>!Object.keys(s.running).length && !s.chats.some(c=>c.inputQueue?.length))');
    assert.equal(calls.length,3);
    assert.equal(new Set(calls.map(c=>c.folder)).size,3);
    assert.match(fs.readFileSync(path.join(root,'index.ts'),'utf8'),/enabled/);
    for (const id of result.chatIds) assert.equal(store.get('chats',id).messages.at(-1).gitChanges[0].files,1);
    const inherited = await page('window.desk["chat-branch"](' + JSON.stringify(chat.id) + ',"Inherited")');
    assert.equal(store.get('chats',inherited.id).gitWorktrees[0].path,folder);
    await verifyPauseDuringSnapshot({page,chat:store.get('chats',inherited.id),roles,calls});
    const shared = await page('window.desk["chat-branch"](' + JSON.stringify(chat.id) + ',"Shared",[{directory:0,mode:"default"}])');
    assert.equal(store.get('chats',shared.id).gitWorktrees?.length || 0,0);
    const workflow = await page('window.desk["workflow-create"](' + JSON.stringify({
      projectId:project.id,goal:'Isolated fixture workflow',criteria:'Run in a linked checkout',
      teams:{implement:[roles[0].id],review:[roles[1].id]},limit:1,gitChoices:[{directory:0,mode:'new',name:'feat/workflow'}],
    }) + ')');
    const flowChat = store.get('chats',workflow.id);
    const flowPath = flowChat.gitWorktrees[0].path;
    await untilPage(page,'window.desk.snapshot().then(s=>s.chats.find(c=>c.id===' + JSON.stringify(workflow.id) +
      ')?.workflow?.status==="complete"&&!s.running[' + JSON.stringify(workflow.id) + '])');
    assert.deepEqual(calls.filter(call=>call.id===workflow.id).map(call=>call.folder),[flowPath,flowPath]);
    assert.equal(flowChat.messages.at(-1).gitChanges[0].files,1);
    await page('window.desk["chat-delete"](' + JSON.stringify(workflow.id) + ')');
    assert.ok(fs.existsSync(path.join(flowPath,'index.ts')));
    assert.deepEqual((await call('trees')).entries.find(item=>item.root===flowPath).chats,[]);
    await verifyNativePaths({page,chat,role:roles[1],folder,agents,interactiveAgents,store});
    await call('bind',{confirm:true});
    await untilPage(page,'document.querySelector(".git-summary")?.textContent.includes("main")');
    assert.equal(await page('!!document.querySelector(".git-detail, .git-notice[role=alert]")'),false);
    assert.equal(chat.nativeSessions,undefined);
    assert.equal((await readFile(chat.id)).path,path.join(root,'index.ts'));
    assert.equal(fs.readFileSync(path.join(folder,'worker.txt'),'utf8'),'isolated');
    assert.equal(fs.existsSync(path.join(root,'worker.txt')),false);
    await phoneTest(phoneBridge,shot);
    assert.deepEqual(errors,[]);
    console.log('Git UI, desktop and phone IPC, terminal, task tracking and parallel worktree checks passed.');
  } catch (error) {
    console.error('Git smoke diagnostics:',error, errors, await page('document.body.innerText.slice(-450)').catch(()=>null));
    await shot('failure');
    throw error;
  } finally {
    if (process.platform === 'win32') {
      const objects = path.join(root,'.git','objects');
      if (fs.existsSync(objects)) for (const item of fs.readdirSync(objects,{recursive:true,withFileTypes:true})) {
        if (item.isFile()) fs.chmodSync(path.join(item.parentPath,item.name),0o600);
      }
    }
    await fs.promises.rm(base,{recursive:true,force:true,maxRetries:4,retryDelay:80});
  }
}

module.exports = {run};
