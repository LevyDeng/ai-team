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

async function verifyPreviewStage(page,root,cli) {
  const file = path.join(root,'index.ts');
  const original = fs.readFileSync(file,'utf8');
  const click = async selector => {
    const button = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await untilPage(page,button + '?.disabled === false');
    await page(button + '.click()');
  };
  const view = value => untilPage(page,'document.querySelector(".git-diff")?.textContent.includes(' + JSON.stringify(value) + ')');
  const rejected = async selector => {
    await click(selector);
    await untilPage(page,'document.querySelector(".git-notice[role=alert]")?.textContent.includes("未暂存")');
    assert.equal(cli('diff','--cached'),'');
  };
  await click('.git-file');
  await view('enabled');
  fs.writeFileSync(file,'export const later = true\n');
  await rejected('.git-detail button[title=暂存]');
  await click('.git-summary button[title="刷新 Git 状态"]');
  await view('later');
  assert.equal(await page('document.querySelector(".git-diff").textContent.includes("enabled")'),false);
  await click('.git-detail button');
  fs.writeFileSync(file,original);
  await rejected('.git-files button[title=暂存]');
  await click('.git-file');
  await view('enabled');
  await click('.git-detail button');
  await untilPage(page,'!!document.querySelector(".git-file")');
  const other = path.join(root,'other.ts');
  fs.writeFileSync(other,'export const other = 2\n');
  await click('.git-summary button[title="刷新 Git 状态"]');
  await untilPage(page,'!!document.querySelector(\'.git-files button[aria-label="暂存 other.ts"]\')');
  const all = '[...document.querySelectorAll(".git-panel button")].find(b=>b.textContent==="查看全部差异")';
  await page(all+'.click()');
  await view('enabled');
  await view('other = 2');
  await click('.git-detail button');
  fs.writeFileSync(file,'export const afterReview = true\n');
  await rejected('.git-files button[title=暂存]');
  await click('.git-files button[aria-label="暂存 other.ts"]');
  await untilPage(page,'!!document.querySelector(\'.git-files button[aria-label="取消暂存 other.ts"]\')');
  assert.equal(cli('diff','--cached','--name-only'),'other.ts');
  await click('.git-files button[aria-label="取消暂存 other.ts"]');
  await untilPage(page,'!!document.querySelector(\'.git-files button[aria-label="暂存 other.ts"]\')');
  fs.writeFileSync(file,original);
  fs.writeFileSync(other,'export const other = 1\n');
  await click('.git-summary button[title="刷新 Git 状态"]');
  await untilPage(page,'!document.querySelector(\'.git-files button[aria-label="暂存 other.ts"]\')');
  assert.equal(cli('diff','--cached'),'');
}

async function phoneTest(bridge,shot) {
  const {BrowserWindow} = require('electron');
  const status = await bridge.start({port:0,bindHost:'127.0.0.1',persist:false});
  const base = 'http://127.0.0.1:' + status.port;
  const pair = await bridge.createPairing({mode:'lan',baseUrl:base});
  const phone = new BrowserWindow({show:false,frame:false,width:390,height:844,useContentSize:true,webPreferences:{
    sandbox:true,contextIsolation:true,backgroundThrottling:false,partition:'git-mobile-test',
  }});
  const page = expression => phone.webContents.executeJavaScript(expression);
  function viewport(width,height) {
    // A physical window can round to a different CSS width on scaled Windows displays.
    phone.setContentSize(width,height);
    // Keep the phone bridge's viewport mode. Switching a loaded page to mobile resets it to 980px.
    phone.webContents.enableDeviceEmulation({screenPosition:'desktop',screenSize:{width,height},
      viewSize:{width,height},viewPosition:{x:0,y:0},deviceScaleFactor:1,scale:1});
  }
  try {
    await phone.loadURL(base + '/workbench/?ui=v2');
    viewport(390,844);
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
    await untilPage(page,'document.querySelectorAll(".git-tree-node").length >= 6');
    await untilPage(page,'document.querySelector(".git-visit-row strong")?.textContent==="feat/isolated"');
    await page('window.confirm=()=>true;document.querySelector(".git-visit-row button").click()');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="feat/isolated" && document.querySelector(".git-visit-row strong")?.textContent==="main"');
    await page('document.querySelector(".git-visit-row button").click()');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="main"');
    await shot('phone-visits',phone);
    await page('document.querySelector(".git-visit-heading button").click()');
    await untilPage(page,'!document.querySelector(".git-visit-list")');
    const plan = '[...document.querySelectorAll(".git-node-select")].find(button => button.textContent.includes("plan/a"))';
    assert(await page(plan + '.closest(".git-children").parentElement.querySelector(".git-node-title").textContent.includes("feat/isolated")'));
    await page(plan + '.click()');
    await untilPage(page,'document.querySelector(".git-tree .git-origin")?.textContent.includes("feat/isolated")');
    await phone.webContents.capturePage();
    await untilPage(page,'getComputedStyle(document.querySelector(".tools-drawer")).opacity === "1"');
    assert(await page('(() => { const button=' + plan + ';const r=button.getBoundingClientRect();' +
      'return button.contains(document.elementFromPoint(r.x+20,r.y+12)) })()'));
    await shot('phone',phone);
    const layout = await page('({width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,panel:document.querySelector(".git-panel").scrollWidth})');
    assert(layout.width===390 && layout.documentWidth<=390 && layout.panel<=390,JSON.stringify(layout));
    assert(await page('[".git-tree-node",".git-tree-controls",".git-forest",".git-scroll"].every(sel => {const el = document.querySelector(sel);return el.scrollWidth <= el.clientWidth + 1})'));
    await page('document.querySelector(".git-locate").click()');
    await untilPage(page,'!!document.querySelector(".git-node-select[aria-current=true][aria-pressed=true]")');
    viewport(320,680);
    await untilPage(page,'innerWidth === 320');
    await page('document.querySelector(".git-visit-heading button").click()');
    await untilPage(page,'!!document.querySelector(".git-visit-row button")');
    await shot('phone-small',phone);
    assert(await page('document.documentElement.scrollWidth <= 320 && document.querySelector(".git-scroll").scrollWidth <= document.querySelector(".git-scroll").clientWidth + 1'));
    viewport(390,844);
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
    agents.prepareLocal = async (target,home,project,_scope,_history,_session,_usage,{worktrees}) => {
      prepared = project.directories[0].path;
      assert.equal((await worktrees.call('worktree_current')).path,folder);
      assert.ok((await worktrees.call('worktree_history')).items.some(tree=>tree.branch==='main'));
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
    assert.ok(context.includes('worktree_current') && context.includes('worktree_history'));
    assert.ok(chat.nativeSessions?.[role.id]);
    await page('document.querySelectorAll(".git-pages button")[3].click();document.querySelector(".git-summary button").click()');
    await untilPage(page,'document.querySelector(".git-visits .git-warning")?.textContent.includes("交互连接")');
    assert(await page('!!document.querySelector(".git-visit-row button:disabled") && !document.querySelector(".git-visit-row button:enabled")'));
    await page('window.desk["agent-terminal-close"](' + JSON.stringify(id) + ')');
    await page('document.querySelector(".git-summary button").click()');
    await untilPage(page,'!!document.querySelector(".git-visit-row button:enabled")');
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
    fs.writeFileSync(path.join(root,'other.ts'),'export const other = 1\n');
    cli('add','index.ts','other.ts');cli('commit','-m','feat: initial example');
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
      await verifyPreviewStage(page,root,cli);
      await page('document.querySelectorAll("#git-tools .git-pages button")[3].click()');
      await until('!!document.querySelector("#git-tools .git-tree")');
      await until('!!document.querySelector("#git-tools .git-node-select[aria-current=true]")');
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
      await page('document.querySelector("#tools-close").click();document.querySelector("#tool-git").click()');
      await untilPage(page,'!!document.querySelector("#git-tools .git-pages")');
      await page('document.querySelectorAll("#git-tools .git-pages button")[3].click()');
      await untilPage(page,'document.querySelectorAll("#git-tools .git-tree-node").length===2');
      assert(await page('document.querySelector(".git-node-title").getBoundingClientRect().bottom <= document.querySelector(".git-node-meta").getBoundingClientRect().top'));
      await shot('legacy-tree');
      const linked = store.state.chats.find(item=>item.name==='Git bound chat');
      await page('window.confirm=()=>true;document.querySelector(".git-node-select").click()');
      await untilPage(page,'document.querySelector(".git-tree h3")?.textContent==="main"');
      await page('[...document.querySelectorAll(".git-tree button")].find(button=>button.textContent.trim()==="恢复默认").click()');
      await untilPage(page,'document.querySelector(".git-visit-row strong")?.textContent==="legacy/branch"');
      await untilPage(page,'document.querySelector(".system-message.git-switch-notice")?.textContent.includes("legacy/branch")');
      await page('document.querySelector(".git-visit-row button").click()');
      await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="legacy/branch"');
      assert.equal(linked.messages.filter(m=>m.worktreeSwitch).length,2);
      await shot('legacy-visits');
      const basicTarget = JSON.stringify({...target,chatId:linked.id});
      const basicRoot = linked.gitWorktrees[0].root;
      const basicFile = path.join(basicRoot,'index.ts');
      const saved = fs.readFileSync(basicFile);
      fs.writeFileSync(basicFile,'// first revision\n');
      await page('window.deskGit.render(document.getElementById("git-tools"),window.desk,' + basicTarget +
        ',{id:' + JSON.stringify(linked.id) + '},' + JSON.stringify(project.directories[0]) + ',{enabled:false})');
      await page('document.querySelector("#git-tools .git-file button").click()');
      await untilPage(page,'document.querySelector("#git-tools pre")?.textContent.includes("first revision")');
      fs.writeFileSync(basicFile,'// second revision\n');
      await page('[...document.querySelectorAll("#git-tools .tool-actions button")].find(b=>b.textContent==="刷新").click()');
      await untilPage(page,'document.querySelector("#git-tools pre")?.textContent.includes("second revision")');
      await page('document.querySelector("#git-tools .git-body button").click()');
      fs.writeFileSync(basicFile,'// third revision\n');
      const newlyAdded = path.join(basicRoot,'after-review.ts');
      fs.writeFileSync(newlyAdded,'// another edit\n');
      await page('[...document.querySelectorAll("#git-tools .tool-actions button")].find(b=>b.textContent==="刷新").click()');
      await untilPage(page,'document.querySelector("#git-tools .git-body")?.textContent.includes("after-review.ts")');
      const fileAction = name => '[...document.querySelectorAll("#git-tools .git-file")].find(row=>row.firstChild.textContent===' +
        JSON.stringify(name) + ')?.lastChild';
      const blocked = async expected => {
        await page(fileAction('index.ts')+'.click()');
        await untilPage(page,'document.querySelector("#git-tools .git-notice")?.textContent.includes("未暂存") || '+
          fileAction('index.ts')+'?.textContent === "取消暂存"');
        assert.equal(runGit(basicRoot,'diff','--cached','--name-only'),expected);
        assert.match(await page('document.querySelector("#git-tools .git-notice").textContent'),/未暂存/);
      };
      await blocked('');
      await page(fileAction('after-review.ts')+'.click()');
      await untilPage(page,fileAction('after-review.ts')+'?.textContent === "取消暂存"');
      await blocked('after-review.ts');
      await page(fileAction('after-review.ts')+'.click()');
      await untilPage(page,fileAction('after-review.ts')+'?.textContent === "暂存"');
      fs.unlinkSync(newlyAdded);
      fs.writeFileSync(basicFile,saved);
      await page('document.querySelectorAll("#git-tools .tool-actions button")[2].click()');
      await untilPage(page,'document.querySelector("#git-tools .git-basic-children")?.textContent.includes("legacy/branch")');
      assert(await page('document.querySelector(".git-basic-visits")?.textContent.includes("切回")'));
      await shot('basic-tree');
      await page('document.querySelector("#git-tools .git-basic-node > button").click()');
      await untilPage(page,'document.querySelector("#git-tools .git-basic-children").hidden');
      await page('document.querySelectorAll("#git-tools .git-body .tool-actions button")[1].click()');
      await untilPage(page,'document.querySelectorAll("#git-tools section.git-basic-tree").length === 2');
      assert.deepEqual(errors,[]);
      console.log('Shared Git panel and new chat picker passed in the original renderer.');
      return;
    }
    await until('!!document.querySelector(".tools-buttons button[title=Git]")');
    await page('window.confirm=()=>true;document.querySelector(".tools-buttons button[title=Git]").click()');
    await untilPage(page,'document.querySelector(".git-panel")?.textContent.includes("index.ts")');
    await verifyPreviewStage(page,root,cli);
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
    await untilPage(page,'document.querySelectorAll(".git-tree-node").length===2');
    await untilPage(page,'document.querySelector(".git-switch-notice")?.textContent.includes("feat/isolated")');
    assert(await page('document.querySelector(".git-visit-row strong").textContent==="main"'));
    await click('切回','.git-visit-row button');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="main"');
    await page('document.querySelector(".git-children .git-node-select").click()');
    await untilPage(page,'document.querySelector(".git-previous-chats")?.textContent.includes("本对话")');
    await page('document.querySelector(".git-previous-chats summary").click()');
    await shot('visits');
    await click('切回','.git-visit-row button');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="feat/isolated"');
    assert.equal(chat.messages.filter(item=>item.worktreeSwitch).length,3);
    assert(await page('document.querySelector(".git-children [data-edge=recorded] .git-node-title").textContent.includes("feat/isolated")'));
    await click('列表');
    await untilPage(page,'document.querySelectorAll(".git-tree").length===2 && !document.querySelector(".git-forest")');
    await click('变更');
    await click('工作树');
    await untilPage(page,'document.querySelectorAll(".git-tree").length===2 && !document.querySelector(".git-forest")');
    await click('树状图');
    await page('document.querySelector(".git-node-toggle").click()');
    await untilPage(page,'document.querySelectorAll(".git-tree-node").length===1');
    await click('定位当前');
    await untilPage(page,'!!document.querySelector(".git-node-select[aria-current=true][aria-pressed=true]")');
    await click('从此节点创建工作树');
    await untilPage(page,'!!document.querySelector(".git-fields input[required]")');
    assert.equal(await page('document.querySelector(".git-check input").checked'),false);
    await page('(() => { const input=document.querySelector(".git-fields input[required]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"fix/nested");input.dispatchEvent(new Event("input",{bubbles:true})) })()');
    await click('创建工作树');
    await untilPage(page,'document.querySelector(".git-tree h3")?.textContent==="fix/nested"');
    assert(await page('!!document.querySelector(".git-children .git-children [data-edge=recorded] .git-node-select[aria-pressed=true]")'));
    assert.equal(store.get('chats',chat.id).gitWorktrees[0].root,folder);
    const nested = (await call('trees')).entries.find(tree=>tree.branch==='fix/nested');
    assert.equal(nested.origin.parentRoot,folder);
    fs.writeFileSync(path.join(nested.root,'nested.txt'),'nested example\n');
    runGit(nested.root,'add','nested.txt');
    runGit(nested.root,'commit','-m','fix: new example');
    cli('worktree','add','--no-track','-b','external/tree',path.join(base,'external'),'main');
    cli('worktree','add','--detach',path.join(base,'detached'),'HEAD');
    await page('document.querySelector(".git-summary button").click()');
    await untilPage(page,'document.querySelectorAll(".git-tree-node").length===5 && !!document.querySelector(".git-children [data-edge=inferred]")');
    assert(await page('document.querySelector(".git-tree-group").textContent.includes("来源未知")'));
    await page('document.querySelector("[data-edge=inferred] .git-node-select").click()');
    await untilPage(page,'document.querySelector(".git-origin")?.textContent.includes("推测来源")');
    assert.equal(await page('document.querySelector(".git-origin").textContent.includes("合并到父节点")'),false);
    await page('document.querySelector(".git-children .git-children [data-edge=recorded] .git-node-select").click()');
    await untilPage(page,'document.querySelector(".git-tree h3")?.textContent==="fix/nested"');
    await page('document.querySelector(".git-node-select[aria-pressed=true]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))');
    assert(await page('document.activeElement.matches(".git-node-select[aria-current=true]")'));
    assert(await page('document.querySelector(".git-origin").textContent.includes("有待合并提交")'));
    await shot('trees');
    await page('document.querySelector(".tools-drawer button[aria-label=展开]").click()');
    await untilPage(page,'document.querySelector(".git-panel").clientWidth>675');
    await shot('trees-wide');
    assert(await page('document.querySelector(".git-tree").getBoundingClientRect().left > document.querySelector(".git-forest").getBoundingClientRect().right'));
    const panelArea = await page('(() => { const p=document.querySelector(".git-panel").getBoundingClientRect();' +
      'const bottom=document.querySelector(".git-tree-workspace").getBoundingClientRect().bottom;' +
      'return {x:Math.floor(p.x)-8,y:Math.floor(p.y)-6,width:Math.ceil(p.width)+16,height:Math.ceil(bottom-p.y)+18} })()');
    fs.writeFileSync(path.join(output,'git-tree-view.png'),(await window.webContents.capturePage(panelArea)).toPNG());
    const oldTheme = await page('document.documentElement.dataset.theme');
    await page('document.documentElement.dataset.theme="light"');
    await shot('trees-light');
    await page('document.documentElement.dataset.theme=' + JSON.stringify(oldTheme));
    await page('document.querySelector(".tools-drawer button[aria-label=还原]").click()');
    await click('与父节点对比');
    await untilPage(page,'document.querySelector(".git-diff")?.textContent.includes("nested example")');
    await click('返回');
    await untilPage(page,'document.querySelector(".git-tree h3")?.textContent==="fix/nested"');
    await click('合并到父节点');
    await untilPage(page,'document.querySelector(".git-origin")?.textContent.includes("已合入父分支")');
    await click('与起始提交对比');
    await untilPage(page,'document.querySelector(".git-diff")?.textContent.includes("nested example")');
    await click('返回');
    await page('document.querySelector(".git-source-commit").click()');
    await untilPage(page,'document.querySelector(".git-commit-body")?.textContent.includes("feat: enable example")');
    await click('返回');
    assert.equal(fs.readFileSync(path.join(folder,'nested.txt'),'utf8'),'nested example\n');
    assert.equal(fs.existsSync(path.join(root,'nested.txt')),false);
    await click('绑定此对话','.git-tree button');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="fix/nested"');
    await click('切回','.git-visit-row button');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="feat/isolated"');
    assert.equal(await page('document.querySelectorAll(".git-visit-row").length'),2);
    const temporary = await call('worktree-add',{name:'experiment/discard',confirm:true,bind:true});
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="experiment/discard"');
    await click('切回','.git-visit-row button');
    await untilPage(page,'document.querySelector(".git-visit-heading strong")?.textContent==="feat/isolated"');
    const retired = (await call('trees')).entries.find(item=>item.root===temporary.binding.root);
    assert.equal(retired.chats.length,0);
    assert.equal(retired.previousChats[0].id,chat.id);
    await call('worktree-remove',{confirm:true,root:retired.root,targetToken:retired.token});
    await page('document.querySelector(".git-summary button").click()');
    await untilPage(page,'document.querySelector(".git-visit-row")?.textContent.includes("已移除")');
    assert.equal(await page('!!document.querySelector(".git-visit-row").querySelector("button")'),false);
    await page('document.querySelector(".tools-drawer button[aria-label=展开]").click()');
    await untilPage(page,'document.querySelector(".git-panel").clientWidth>675');
    await shot('history-wide');
    const historyArea = await page('(() => {const r=document.querySelector(".git-panel").getBoundingClientRect();' +
      'return {x:Math.floor(r.x)-6,y:Math.floor(r.y)-4,width:Math.ceil(r.width)+12,height:Math.floor(r.height)} })()');
    fs.writeFileSync(path.join(output,'git-visit-panel.png'),(await window.webContents.capturePage(historyArea)).toPNG());
    await page('document.querySelector(".tools-drawer button[aria-label=还原]").click()');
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
    const workflowTree = (await call('trees')).entries.find(item=>item.root===flowPath);
    assert.deepEqual(workflowTree.chats,[]);
    assert.equal(workflowTree.origin.parentRoot,root);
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
