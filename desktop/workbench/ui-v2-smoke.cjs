const assert = require('node:assert/strict');
const { once } = require('node:events');

async function run(window, { uiV2, wantsV2, themes, store, emit, agents, data, interactiveAgents, quotaConsole, phoneBridge }) {
  assert.equal(uiV2, wantsV2, 'Build desktop/ui before running the UI v2 smoke test');
  const contents = window.webContents;
  if (contents.isLoadingMainFrame()) await once(contents, 'did-finish-load');
  const evaluate = source => contents.executeJavaScript(source).catch(error => {
    throw new Error('Renderer smoke expression failed: ' + source, { cause:error });
  });
  const snapshot = await evaluate('window.desk.snapshot()');
  assert.equal(snapshot.appVersion, require('../package.json').version);
  if (!uiV2) {
    assert.match(contents.getURL(), /\/workbench\/index\.html$/);
    assert.equal(await evaluate('document.getElementById("chat-view") !== null'), true);
    console.log('Legacy workbench loaded and snapshot IPC succeeded');
    return;
  }

  assert.match(contents.getURL(), /\/ui-dist\/index\.html$/);
  assert.equal(await evaluate('document.title'), 'AI 小队');
  const fixture = require('./fixtures.cjs').seed(store, require('node:path').resolve(__dirname, '../..'));
  const dispatched = [];
  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, description) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await predicate()) return;
      await wait(30);
    }
    assert.fail(description);
  };
  agents.run = async (chatId, role, _project, signal) => {
    dispatched.push(role.id);
    const message = store.message(chatId, { kind:'assistant', roleId:role.id, roleName:role.name,
      model:'fixture-model', text:'正在验证…', status:'running', locationId:'local',
      activities:[{ id:'test-tool', title:'检查项目目录', status:'running' }], terminal:'fixture output' });
    agents.emit({ chatId, message });
    await wait(700);
    message.text = '### 验证完成\n\n- 已收到输入\n\n```text\nfixture output\n```';
    message.status = signal.aborted ? 'cancelled' : 'complete';
    message.activities[0].status = signal.aborted ? 'interrupted' : 'complete';
    store.save();
    agents.emit({ chatId, message });
    return message;
  };
  emit();
  await until(() => evaluate('document.querySelector(".title-brand").textContent.trim() === "AI 小队" && document.querySelector(".title-logo")?.naturalWidth === 128'), 'Branded desktop title bar and compact icon render');
  await until(() => evaluate('document.querySelectorAll(".chat-list li").length === 4 && document.querySelectorAll(".message").length === 4'), 'Project, chat and message list load');
  const menuTrigger = '.app-menu-trigger';
  const toggleMenu = () => evaluate(`document.querySelector('${menuTrigger}').click()`);
  await toggleMenu();
  await until(() => evaluate('!!document.querySelector(".app-menu-panel")'), 'Workbench menu opens');
  for (const { id } of themes.themes) {
    const result = await evaluate(`(async () => {
      const select = document.querySelector('.app-menu-panel select');
      select.value = ${JSON.stringify(id)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 60; i++) {
        const preference = ${JSON.stringify(id)};
        const expected = preference === 'system'
          ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preference;
        if (!select.disabled && select.value === preference &&
            document.documentElement.dataset.theme === expected &&
            (await window.desk.snapshot()).settings.theme === preference) return true;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      return false;
    })()`);
    assert.equal(result, true, 'Theme selector: ' + id);
  }
  const menuBounds = await evaluate(`(() => {
    const panel = document.querySelector('.app-menu-panel');
    const trigger = document.querySelector('${menuTrigger}').getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const rows = [...panel.querySelectorAll('.app-menu-group button')];
    return bounds.right <= innerWidth - 10 && bounds.top >= trigger.bottom &&
      Math.abs(bounds.right - trigger.right) < 2 &&
      rows.every(button => button.querySelector('svg') && getComputedStyle(button).justifyContent === 'flex-start');
  })()`);
  assert.equal(menuBounds, true, 'Menu remains inset and rows align with their icons');
  const keepAwake = store.state.settings.keepAwake === true;
  await evaluate('document.querySelector(".app-menu-awake [role=switch]").click()');
  await until(() => (store.state.settings.keepAwake === true) !== keepAwake, 'Keep-awake switch saves without closing menu');
  assert.equal(await evaluate('!!document.querySelector(".app-menu-panel")'), true);
  await until(() => evaluate('!document.querySelector(".app-menu-awake [role=switch]").disabled'), 'Keep-awake switch is available again');
  await evaluate('document.querySelector(".app-menu-awake [role=switch]").click()');
  await until(() => (store.state.settings.keepAwake === true) === keepAwake, 'Keep-awake switch restored');

  if (process.env.AI_TEAM_UI_SMOKE_MENU_CAPTURE) {
    await until(() => evaluate('!document.querySelector(".app-menu-panel select").disabled'), 'Theme picker is ready for capture');
    await evaluate(`(() => {
      const select = document.querySelector('.app-menu-panel select');
      select.value = 'dark';
      select.dispatchEvent(new Event('change', { bubbles:true }));
    })()`);
    await until(() => evaluate('document.documentElement.dataset.theme === "dark"'), 'Dark theme applied for menu capture');
    await wait(180);
    const bounds = await evaluate(`(() => {
      const { left, right, bottom } = document.querySelector('.app-menu-panel').getBoundingClientRect();
      return { x:Math.floor(left - 24), y:0, width:Math.ceil(right - left + 38), height:Math.ceil(bottom + 20) };
    })()`);
    require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_MENU_CAPTURE, (await contents.capturePage(bounds)).toPNG());
  }
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))`);
  await until(() => evaluate(`!document.querySelector('.app-menu-panel') && document.activeElement.matches('${menuTrigger}')`), 'Escape closes menu and restores focus');
  await toggleMenu();
  await until(() => evaluate('!!document.querySelector(".app-menu-panel")'), 'Menu can reopen');
  await wait(80);
  await evaluate(`(() => {
    const outside = document.querySelector('.projects h2');
    outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, pointerType:'mouse' }));
    outside.click();
  })()`);
  await until(() => evaluate('!document.querySelector(".app-menu-panel")'), 'Clicking outside closes menu');

  await evaluate(`[...document.querySelectorAll('.filters button')].find(node => node.textContent === '单聊').click()`);
  await until(() => evaluate('document.querySelectorAll(".chat-list li").length === 2'), 'Direct chat filter');
  await evaluate(`[...document.querySelectorAll('.filters button')].find(node => node.textContent === '群聊').click()`);
  await until(() => evaluate('document.querySelectorAll(".chat-list li").length === 2 && !!document.querySelector(".composer textarea")'), 'Group chat filter');
  const setInput = (value) => evaluate(`(() => {
    const input = document.querySelector('.composer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles:true }));
  })()`);
  const clickSend = () => evaluate('document.querySelector(".composer button[type=submit]").click()');
  await setInput('@代码');
  await until(() => evaluate('document.querySelector(".mention-menu")?.textContent.includes("代码专家")'), 'Mention suggestions');
  await evaluate('document.querySelector(".mention-menu button").click()');
  await setInput('@代码专家 请验证这次发送');
  await clickSend();
  await until(() => evaluate('document.querySelector(".run-status")?.textContent.includes("代码专家")'), 'Run status is visible');
  await setInput('@游戏顾问 这是队列测试');
  await clickSend();
  await until(() => evaluate('document.querySelector(".queue")?.textContent.includes("待发送")'), 'Second message enters queue');
  await until(() => evaluate('document.querySelectorAll(".code-block pre").length === 2'), 'Both replies rendered with Markdown code blocks');
  const textRows = await evaluate('Array.from(document.querySelectorAll(".message-user"), node => [node.dataset.messageId, node.querySelector(".plain-message")?.textContent])');
  assert.deepEqual(textRows, fixture.chat.messages.filter(message => message.kind === 'user').map(message => [message.id, message.text]));
  assert.deepEqual(dispatched, [fixture.roles[1].id, fixture.roles[0].id]);
  await evaluate('document.querySelector(".activity summary").click()');
  await until(() => evaluate('document.querySelector(".activity-content")?.textContent.includes("检查项目目录")'), 'Tool activity details loaded');
  await evaluate(`[...document.querySelectorAll('.activity-content button')].find(node => node.textContent === '查看任务输出').click()`);
  await until(() => evaluate('document.querySelector(".activity-content pre")?.textContent.includes("fixture output")'), 'Task output loads on demand');
  assert.equal(await evaluate(`(() => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    const roundWidth = bounds('.round-limit input').width;
    return roundWidth >= 28 && roundWidth <= 32 &&
      Math.abs(bounds('.message-user time').right - bounds('.message-user .plain-message').right) < 1 &&
      bounds('.activity-heading button').left >= bounds('.activity-heading ul').right;
  })()`), true, 'Chat controls, timestamps and tool output are aligned');
  if (process.platform === 'darwin') {
    assert.deepEqual(window.getWindowButtonPosition(), { x: 14, y: 14 });
    const { nativeImage } = require('electron');
    const icon = nativeImage.createFromPath(require('node:path').join(__dirname, 'icons', 'app-icon-v2.png'));
    assert.deepEqual(icon.getSize(), { width: 1024, height: 1024 });
  }
  const click = (label, from = '') => evaluate(`document.querySelector(${JSON.stringify(from + 'button[aria-label="' + label + '"]')}).click()`);
  const textButton = (label, from = '') => evaluate(`[...document.querySelectorAll(${JSON.stringify(from + 'button')})].find(node => node.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const draftFile = require('node:path').join(__dirname, 'icons', 'app-icon-v2.png');
  await evaluate(`window.desk['attachment-stage'](${JSON.stringify(fixture.chat.id)}, [${JSON.stringify(draftFile)}])`);
  await until(() => evaluate('document.querySelector(".draft-attachments img")?.complete === true'), 'Draft image preview loads');
  assert.equal(await evaluate('document.querySelector(".composer-card .composer-group") === null'), true);
  await click('展开输入框');
  assert.equal(await evaluate('document.querySelector(".composer textarea").rows'), 7);
  await click('收起输入框');
  await evaluate(`document.querySelector('.composer-skills').dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true }))`);
  await until(() => evaluate('!!document.querySelector(".tool-popover [role=menuitem]")'), 'Skill popover opens');
  await evaluate('document.querySelector(".tool-popover [role=menuitem]").click()');
  await until(() => evaluate('document.querySelector(".composer textarea").value.startsWith("/")'), 'Skill inserts its command');
  await until(() => evaluate('!document.querySelector(".tool-popover [role=menuitem]")'), 'Skill menu closes');
  await setInput('检查输入区的新布局');
  await until(() => evaluate('document.querySelector(".composer textarea").value === "检查输入区的新布局"'), 'Composer preview draft is ready');
  if (process.env.AI_TEAM_UI_SMOKE_CAPTURE) {
    window.showInactive();
    await evaluate('document.querySelector(".chat-scroll").scrollTo(0, document.querySelector(".chat-scroll").scrollHeight)');
    await wait(300);
    require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_CAPTURE, (await window.capturePage()).toPNG());
  }
  await click('移除附件', '.draft-attachments ');
  await setInput('');
  await click('任务输出');
  await until(() => evaluate('document.querySelector(".tools-drawer .tool-output")?.textContent.includes("fixture output")'), 'Task drawer reads task output');
  const fakeSession = { id:'ui-v2-agent-fixture', chatId:fixture.chat.id, projectId:fixture.project.id,
    roleId:fixture.roles[0].id, state:'ready', output:'Agent terminal fixture', sequence:0 };
  const agentSessions = [];
  interactiveAgents.list = () => agentSessions;
  interactiveAgents.open = async (chatId, roleId) => {
    assert.equal(chatId, fakeSession.chatId); assert.equal(roleId, fakeSession.roleId);
    agentSessions.push(fakeSession);
    contents.send('desk:agent-terminal', { type:'state', info:fakeSession });
    return fakeSession.id;
  };
  await evaluate(`(() => { const mode = document.querySelector('select[aria-label="输出模式"]'); mode.value = 'interactive'; mode.dispatchEvent(new Event('change', { bubbles:true })); })()`);
  await textButton('建立连接', '.tools-drawer ');
  await until(() => evaluate('document.querySelector(".terminal-host")?.textContent.includes("Agent terminal fixture")'), 'Interactive CLI fixture reaches the xterm view');
  await click('项目文件', '.tools-buttons ');
  await until(() => evaluate('document.querySelector(".project-files")?.textContent.includes("AGENTS.md")'), 'Project files listed');
  await evaluate(`document.querySelector('.drawer-resize').dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowLeft', bubbles:true, cancelable:true }))`);
  await until(() => evaluate('document.querySelector(".drawer-resize")?.getAttribute("aria-valuenow") === "400"'), 'Tool drawer resizes from the keyboard');
  assert.equal(await evaluate(`[...document.querySelectorAll('.tools-drawer .tool-controls button')]
    .filter(button => ['上一级','刷新','在系统中显示'].includes(button.textContent.trim()))
    .filter(button => button.querySelector('svg')).length`), 3);
  await textButton('AGENTS.md', '.project-files ');
  await until(() => evaluate('document.querySelector(".tools-drawer .tool-output")?.textContent.includes("Project instructions")'), 'Text file preview rendered');
  if (process.env.AI_TEAM_UI_SMOKE_TOOLS_CAPTURE) {
    await wait(300);
    require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_TOOLS_CAPTURE, (await window.capturePage()).toPNG());
  }
  await click('项目终端', '.tools-buttons ');
  await textButton('新建终端', '.tools-drawer ');
  await until(() => evaluate('document.querySelectorAll(".tool-tabs button").length === 1 && !!document.querySelector(".terminal-host textarea")'), 'First project terminal opens');
  await textButton('新建终端', '.tools-drawer ');
  await until(() => evaluate('document.querySelectorAll(".tool-tabs button").length === 2'), 'Two terminal tabs are shown');
  const terminalSessions = await evaluate('window.desk.terminals()');
  const terminalId = terminalSessions.find((session) => session.number === 1).id;
  await textButton('本机 1', '.tool-tabs ');
  await until(async () => (await evaluate('window.desk.terminals()')).some((session) => session.id === terminalId && session.state === 'ready'), 'Terminal transport ready');
  await evaluate(`window.desk['terminal-input'](${JSON.stringify(terminalId)}, ${JSON.stringify('echo UI_V2_M2_TERMINAL\r')})`);
  await until(() => evaluate('document.querySelector(".terminal-host")?.textContent.includes("UI_V2_M2_TERMINAL")'), 'PTY data reaches the xterm view');
  for (const { id } of terminalSessions) await evaluate(`window.desk['terminal-close'](${JSON.stringify(id)})`);
  await click('收起项目工具', '.tools-drawer ');
  await click('对话设置');
  await until(() => evaluate('document.querySelector("dialog[aria-label=对话设置]")?.open'), 'Chat settings opens');
  await evaluate(`(() => {
    const input = document.querySelector('dialog input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'M2 对话设置验收');
    input.dispatchEvent(new Event('input', { bubbles:true }));
    document.querySelector('dialog button[type=submit]').click();
  })()`);
  await until(() => evaluate('document.querySelector(".title-chat h1").textContent === "M2 对话设置验收"'), 'Chat settings saved');
  const quotaRole = { ...fixture.roles[0], id:'m2-quota-fixture', name:'额度验收角色', engine:'antigravity', provider:'native', locationId:'local', executable:process.execPath };
  store.state.roles.push(quotaRole);
  store.save(); emit();
  const quotaCalls = [];
  quotaConsole.open = async () => assert.fail('UI v2 must query usage directly');
  quotaConsole.exec = (_command, args, _options, callback) => {
    quotaCalls.push(args);
    const data = { groups:[{ name:'Gemini Models', buckets:[{ id:'w', name:'Weekly Limit Remaining',
      window:'weekly', remaining_fraction:0.8 }] }] };
    setTimeout(() => callback(null, JSON.stringify({ status:'SUCCESS', command:{ data } }), ''), 80);
    return { kill() {} };
  };
  await toggleMenu();
  await textButton('帐号用量', '.app-menu-panel ');
  await until(() => evaluate('document.querySelector("dialog[aria-label=帐号用量]")?.open'), 'Usage center opens');
  await until(() => evaluate('document.querySelector(".usage-results")?.textContent.includes("额度验收角色")'), 'Usage lists the quota fixture');
  await textButton('查看原生额度', 'dialog ');
  await until(() => evaluate('document.querySelector(".quota-group")?.textContent.includes("剩余 80%")'), 'Quota report renders');
  assert.deepEqual(quotaCalls.map(args => args.slice(-2)), [['usage', '--json']]);
  await textButton('刷新额度', 'dialog ');
  await until(() => quotaCalls.length === 2, 'Quota refresh invokes usage again');
  assert.deepEqual(quotaCalls[1].slice(-2), ['usage', '--json']);
  await textButton('返回用量列表', 'dialog ');
  await textButton('关闭', 'dialog ');
  await until(() => evaluate(`!document.querySelector('.app-menu-panel') && document.activeElement.matches('${menuTrigger}')`), 'Usage closes and returns focus to menu');
  await evaluate('document.querySelector(".projects button[aria-label=新建对话]").click()');
  await until(() => evaluate('document.querySelector("dialog")?.open'), 'New chat dialog opens');
  await evaluate(`(() => {
    const input = document.querySelector('dialog input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '界面验收单聊');
    input.dispatchEvent(new Event('input', { bubbles:true }));
    document.querySelector('dialog [role=checkbox]').click();
  })()`);
  await evaluate('document.querySelector("dialog button[type=submit]").click()');
  await until(() => evaluate('document.querySelector(".title-chat h1").textContent === "界面验收单聊"'), 'New chat selected');
  const chat = store.state.chats.find(item => item.name === '界面验收单聊');
  assert.equal(chat.roleIds.length, 1);
  const file = require('node:path').join(__dirname, 'icons', 'app-icon-v2.png');
  await evaluate(`window.desk['attachment-stage'](${JSON.stringify(chat.id)}, [${JSON.stringify(file)}])`);
  await until(() => evaluate('document.querySelector(".draft-attachments li")?.textContent.includes("app-icon-v2.png")'), 'Staged attachment shown');
  await evaluate('document.querySelector(".draft-attachments button").click()');
  await until(() => evaluate('!document.querySelector(".draft-attachments")'), 'Attachment removed via composer');
  await setInput('请验证停止任务');
  await clickSend();
  await until(() => evaluate('!!document.querySelector(".run-status button")'), 'Single chat run starts');
  await evaluate('document.querySelector(".run-status button").click()');
  await until(() => chat.messages.some(message => message.status === 'cancelled'), 'Stop reaches the running task');
  const fs = require('node:fs'), path = require('node:path');
  const fixtureHome = path.join(data, 'codex-import-fixture');
  const fixtureProject = path.join(data, '导入验收项目');
  const sessions = path.join(fixtureHome, 'sessions', '2026', '11', '30');
  const sessionId = '11111111-1111-1111-1111-111111111111';
  fs.mkdirSync(sessions, { recursive:true });
  fs.mkdirSync(fixtureProject, { recursive:true });
  fs.writeFileSync(path.join(sessions, 'rollout-2026-11-30-' + sessionId + '.jsonl'), [
    { timestamp:'2026-11-30T10:00:00.000Z', type:'session_meta', payload:{ id:sessionId, cwd:fixtureProject } },
    { timestamp:'2026-11-30T10:00:02.000Z', type:'event_msg', payload:{ type:'user_message', message:'导入验收消息' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  await evaluate('document.querySelector("button[aria-label=导入项目]").click()');
  await until(() => evaluate('document.querySelector("dialog[aria-label=导入项目]")?.open'), 'Import dialog opens');
  await evaluate(`(() => {
    document.querySelectorAll('dialog [role=checkbox]')[1].click();
    document.querySelector('dialog details').open = true;
    const input = document.querySelector('dialog input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(fixtureHome)});
    input.dispatchEvent(new Event('input', { bubbles:true }));
  })()`);
  await evaluate(`[...document.querySelectorAll('dialog button')].find(node => node.textContent === '扫描会话').click()`);
  await until(() => evaluate('document.querySelector(".import-results")?.textContent.includes("导入验收项目")'), 'Codex fixture scanned through UI');
  await evaluate(`(() => {
    document.querySelector('.import-results details').open = true;
    document.querySelector('.import-results [role=checkbox]').click();
  })()`);
  await evaluate(`[...document.querySelectorAll('dialog button')].find(node => node.textContent === '导入所选会话').click()`);
  await until(() => evaluate('document.querySelector(".project-picker select")?.selectedOptions[0]?.textContent.includes("导入验收项目")'), 'Imported project is selected');
  await until(() => evaluate('document.querySelector(".chat-scroll")?.textContent.includes("导入验收消息")'), 'Imported transcript is readable');
  const imported = store.state.chats.find(item => item.messages.some(message => message.text === '导入验收消息'));
  const screenshot = path.join(data, 'delivered preview #1.png');
  fs.copyFileSync(file, screenshot);
  const delivery = store.message(imported.id, {
    kind:'assistant', roleId:imported.roleIds[0], status:'complete', locationId:'local',
    text:'![Delivered screenshot](<' + screenshot.replaceAll('\\', '/') + '>)',
  });
  agents.emit({ chatId:imported.id, message:delivery });
  const imageRow = '[data-message-id="' + delivery.id + '"] .message-images ';
  await until(() => evaluate(`!!document.querySelector(${JSON.stringify(imageRow + 'button')})`), 'Delivered image action appears');
  await textButton('查看图片', imageRow);
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(imageRow + 'img')})?.naturalWidth)`), 'Delivered absolute path produces a decoded thumbnail');
  await evaluate(`document.querySelector(${JSON.stringify(imageRow + 'button')}).click()`);
  await until(() => evaluate('document.querySelector(".image-dialog")?.open && !!document.querySelector(".image-dialog img")?.naturalWidth'), 'Delivered image opens in the v2 viewer');
  await textButton('关闭预览', '.image-dialog ');
  await until(() => evaluate('!document.querySelector(".image-dialog")'), 'Image viewer closes');
  const capture = async (name) => {
    if (!process.env.RELAY_UI_SMOKE_CAPTURE) return;
    await wait(180);
    fs.writeFileSync(path.join(data, name + '.png'), (await contents.capturePage()).toPNG());
  };
  await verifyManagement({ evaluate, until, click, textButton, store, capture });
  await verifyWorkflow({ evaluate, until, click, textButton, store, emit, fixture });
  await verifyPhone({ store, fixture, agents, until, bridge:phoneBridge });
  console.log('UI v2 smoke passed: conversations, tools, usage, management, workflows and paired phone UI');

}

async function verifyManagement({ evaluate, until, click, textButton, store, capture }) {
  const page = label => textButton(label, '.rail ');
  const setFields = values => evaluate(`(() => {
    for (const [selector, value] of Object.entries(${JSON.stringify(values)})) {
      const input = document.querySelector('.management-main ' + selector);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles:true }));
      input.dispatchEvent(new Event('change', { bubbles:true }));
    }
  })()`);
  await page('角色');
  await click('新建角色', '.management-list ');
  await textButton('选择头像', '.management-main ');
  await until(() => evaluate('!!document.querySelector(".portrait-options button")'), 'Preset avatars loaded');
  await evaluate('document.querySelector(".portrait-options button").click()');
  await setFields({ '#role-form input[required]':'M3 Role Fixture', '[name=defaultDuty]':'Review tests.' });
  await textButton('保存角色', '.management-main ');
  await until(() => store.state.roles.some(role => role.name === 'M3 Role Fixture' && role.defaultDuty === 'Review tests.' && role.avatarId), 'Role saved with duty and avatar');
  await until(() => evaluate('document.querySelector(".management-editor h2").textContent === "编辑角色"'), 'Saved role selected');
  await capture('m3-roles');
  await textButton('禁用角色', '.management-main ');
  await until(() => store.state.roles.some(role => role.name === 'M3 Role Fixture' && role.enabled === false), 'Role disabled');

  await page('技能');
  await click('新建技能', '.management-list ');
  await setFields({ '[name=name]':'M3Fixture', '[name=command]':'m3-fixture', '[name=instructions]':'Summarize the test results.' });
  await textButton('保存技能', '.management-main ');
  await until(() => store.state.skills.some(skill => skill.command === 'm3-fixture'), 'Skill saved');
  await until(() => evaluate('!!document.querySelector(".management-main [role=switch]")'), 'Skill editor loaded');
  await click('启用技能', '.management-main ');
  await until(() => store.state.skills.some(skill => skill.command === 'm3-fixture' && !skill.enabled), 'Skill disabled');
  await textButton('技能来源', '.management-list ');
  await until(() => evaluate(`!!document.querySelector('.management-main [name$="-location"]')`), 'Skill source form loaded');

  await page('位置');
  await click('添加 SSH 位置', '.management-list ');
  await setFields({ '[name=name]':'M3 SSH Fixture', '[name=host]':'127.0.0.1', '[name=username]':'fixture' });
  await textButton('保存位置', '.management-main ');
  await until(() => store.state.locations.some(location => location.name === 'M3 SSH Fixture' && location.port === 22), 'SSH location saved');
  await until(() => evaluate('document.querySelector(".management-editor h2").textContent === "编辑 SSH 位置"'), 'Saved location selected');

  await page('设置');
  assert.equal(await evaluate('document.querySelectorAll(".theme-options button").length'), 8);
  await textButton('护眼绿', '.management-main ');
  await until(() => store.state.settings.theme === 'eyecare', 'Theme swatch saves preference');
  await until(() => evaluate('document.documentElement.dataset.theme === "eyecare"'), 'Theme applied to management pages');
  await capture('m3-settings');
  await textButton('CLI 更新', '.management-list ');
  await until(() => evaluate('document.querySelector(".management-main").textContent.includes("检查全部更新")'), 'CLI update controls visible');
  await textButton('手机连接', '.management-list ');
  await textButton('刷新状态', '.management-main ');
  await until(() => evaluate('document.querySelector(".management-main").textContent.includes("局域网连接")'), 'Phone status loaded');
  await setFields({ '[name="name"]':'M4 device fixture' });
  await textButton('生成连接密钥', '.management-main ');
  await until(() => evaluate('document.querySelector(".management-main").textContent.includes("复制密钥")'), 'Desktop can issue a phone connection key');
  await textButton('隐藏密钥', '.management-main ');
  await until(() => evaluate('!document.querySelector(".management-main").textContent.includes("复制密钥")'), 'Issued key can be dismissed');
  await textButton('关于与快捷键', '.management-list ');
  await until(() => evaluate('document.querySelector(".shortcuts").textContent.includes("Shift")'), 'Shortcuts visible');
  await setFields({ 'label select':'ctrl-enter' });
  assert.equal(await evaluate('localStorage.getItem("ai_team_send_shortcut")'), 'ctrl-enter');
  await page('项目');
  await until(() => evaluate('document.querySelector(".chat-scroll")?.textContent.includes("导入验收消息")'), 'Project and conversation survive navigation');
  await evaluate(`(() => {
    const input = document.querySelector('.composer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Shortcut fixture');
    input.dispatchEvent(new Event('input', { bubbles:true }));
  })()`);
  assert.equal(await evaluate(`document.querySelector('.composer textarea').dispatchEvent(
    new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true }))`), true);
  assert.equal(await evaluate(`document.querySelector('.composer textarea').dispatchEvent(
    new KeyboardEvent('keydown', { key:'Enter', ctrlKey:true, bubbles:true, cancelable:true }))`), false);
  await until(() => store.state.chats.some(chat => chat.messages.some(message => message.text === 'Shortcut fixture')), 'Configured shortcut sends through the composer');
}

async function verifyWorkflow({ evaluate, until, click, textButton, store, emit, fixture }) {
  const chat = store.createChat({ projectId:fixture.project.id, name:'Workflow acceptance fixture', roleIds:fixture.chat.roleIds });
  const role = fixture.roles[0];
  role.executable = process.execPath;
  emit();
  await evaluate(`(() => {
    const select = document.querySelector('.project-picker select');
    select.value = ${JSON.stringify(fixture.project.id)};
    select.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  await until(() => evaluate('document.querySelector(".title-chat h1")?.textContent === "Workflow acceptance fixture"'), 'Workflow test chat selected');
  await click('工作流与目标');
  const fields = values => evaluate(`(() => {
    for (const [selector,value] of Object.entries(${JSON.stringify(values)})) {
      const input = document.querySelector('.workflow-panel ' + selector);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input,value);
      input.dispatchEvent(new Event('input', { bubbles:true }));
      input.dispatchEvent(new Event('change', { bubbles:true }));
    }
  })()`);
  await fields({ 'input[maxlength="100"]':'Regression workflow', '[name="role"]':role.id, '[name="instruction"]':'Verify a fixture.' });
  await textButton('保存流程', '.workflow-panel ');
  await until(() => chat.workflowDefinitions?.[0]?.title === 'Regression workflow', 'Workflow definition persisted');
  await until(() => evaluate('!!document.querySelector(".graph-canvas .drawflow-node")'), 'Saved workflow canvas renders');
  await textButton('启动或预约', '.workflow-panel ');
  await until(() => chat.workflowRuns?.some(run => run.definitionId === chat.workflowDefinitions[0].id), 'Saved workflow starts');
  const workflow = chat.workflowRuns[0];
  await until(() => ['complete','unresolved','needs_check','unavailable'].includes(workflow.status), 'Mock workflow finishes or pauses for review');
  await textButton('读取运行记录', '.workflow-panel ');
  await until(() => evaluate('!!document.querySelector(".workflow-records")'), 'Workflow records display');
  await textButton('目标模式', '.workflow-panel ');
  await fields({ '[name="goal"]':'Validate goal acceptance', '[name="leader"]':role.id, '[name="criteria"]':'Record evidence' });
  await textButton('启动目标模式', '.workflow-panel ');
  await until(() => chat.workflowRuns.some(run => run.type === 'goal' && run.goal === 'Validate goal acceptance'), 'Goal mode starts through the real workflow handler');
  await textButton('关闭', '.workflow-panel ');
}

async function verifyPhone({ store, fixture, agents, until, bridge }) {
  const { BrowserWindow } = require('electron');
  const status = await bridge.start({ port:0, bindHost:'127.0.0.1', persist:false });
  const base = 'http://127.0.0.1:' + status.port;
  store.selectProject(fixture.project.id);
  const chat = store.createChat({ projectId:fixture.project.id, name:'Paired phone fixture', roleIds:fixture.chat.roleIds });
  const pairing = await bridge.createPairing({ mode:'lan', baseUrl:base });
  const window = new BrowserWindow({ show:false, width:390, height:844, useContentSize:true,
    webPreferences:{ sandbox:true, contextIsolation:true, backgroundThrottling:false } });
  const page = source => window.webContents.executeJavaScript(source);
  try {
    await window.loadURL(base + '/workbench/');
    assert.equal(await page(`document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href')`), 'icons/app-icon-v2.png');
    await until(() => page('document.documentElement.dataset.mobileWorkbench === "v2" && !!document.querySelector("#mobile-pair-input")'), 'Phone shows shared v2 and pairing form');
    await page(`document.querySelector('#mobile-pair-input').value = ${JSON.stringify(pairing.pairing.token)};
      document.querySelector('#mobile-pair-form').requestSubmit()`);
    await until(() => page('document.querySelector("#mobile-auth-screen").hidden && document.querySelector(".title-chat h1")?.textContent === "Paired phone fixture"'), 'Pairing loads v2 workspace state');
    assert.equal(await page('document.documentElement.scrollWidth <= 390 && innerWidth === 390'), true);
    assert.equal(await page('document.querySelector(".title-project-picker").getClientRects().length === 0'), true);
    assert.equal(await page('document.querySelector(".title-chat h1").scrollWidth <= document.querySelector(".title-chat h1").clientWidth'), true);
    await page('document.querySelector(".mobile-chat-toggle").click()');
    await until(() => page('getComputedStyle(document.querySelector(".projects")).display === "flex"'), 'Mobile conversation drawer opens');
    await page(`document.querySelector('.drawer-project-picker button[aria-label="导入项目"]').click()`);
    await until(() => page(`!!document.querySelector('dialog[aria-label="导入项目"][open]')`), 'Mobile import opens from the drawer');
    await page(`document.querySelector('dialog[aria-label="导入项目"]').close()`);
    await until(() => page(`!document.querySelector('dialog[aria-label="导入项目"]')`), 'Mobile import closes');
    await page('document.querySelector(".chat-list button[aria-current=true]").click()');
    await until(() => page('getComputedStyle(document.querySelector(".projects")).display === "none"'), 'Selecting a chat closes the drawer');
    const height = await page('document.querySelector(".composer").getBoundingClientRect().height');
    assert.equal(await page('getComputedStyle(document.querySelector(".composer-group")).display === "none"'), true);
    await page('document.querySelector(".composer-strategy-toggle").click()');
    assert.equal(await page('document.querySelector(".composer-strategy-toggle").getAttribute("aria-expanded") === "true"'), true);
    assert((await page('document.querySelector(".composer").getBoundingClientRect().height')) > height);
    const setRounds = rounds => page(`(() => {
      const input = document.querySelector('.round-limit input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${rounds});
      input.dispatchEvent(new Event('input', { bubbles:true }));
    })()`);
    await setRounds(2);
    await page('document.querySelector(".composer-strategy-toggle").click()');
    await until(() => page('document.querySelector(".composer-strategy-toggle").textContent.includes("最多 2 轮")'), 'Collapsed strategy reflects edited rounds');
    assert.equal(await page('document.querySelector(".composer").getBoundingClientRect().height'), height);
    await page('document.querySelector(".composer-strategy-toggle").click()');
    await setRounds(1);
    await page('document.querySelector(".composer-strategy-toggle").click()');
    await page(`(() => {
      const input = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Phone v2 message fixture');
      input.dispatchEvent(new Event('input',{ bubbles:true }));
      document.querySelector('.composer form').requestSubmit();
    })()`);
    await until(() => chat.messages.some(message => message.kind === 'user' && message.text === 'Phone v2 message fixture'), 'Phone v2 submits through paired RPC');
    const reply = store.message(chat.id, { kind:'assistant', roleId:fixture.roles[0].id, status:'complete', text:'Phone streamed reply fixture' });
    agents.emit({ chatId:chat.id, message:reply });
    await until(() => page('document.querySelector(".chat-scroll")?.textContent.includes("Phone streamed reply fixture")'), 'Phone receives the live reply');
    if (process.env.AI_TEAM_UI_SMOKE_PHONE_CAPTURE) {
      await new Promise(resolve => setTimeout(resolve, 200));
      require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_PHONE_CAPTURE, (await window.webContents.capturePage()).toPNG());
    }
    await page('document.querySelector("button[aria-label=工作流与目标]").click()');
    await page('[...document.querySelectorAll(".workflow-panel button")].find(button => button.textContent === "编辑多节点画布").click()');
    await until(() => page('!!document.querySelector(".graph-canvas .drawflow-node")'), 'Mobile loads the shared canvas scripts');
    await page('[...document.querySelectorAll(".workflow-tabs button")].find(button => button.textContent === "目标模式").click()');
    await until(() => page('document.querySelector(".workflow-panel").textContent.includes("启动目标模式")'), 'Phone opens the shared workflow panel');
  } finally {
    window.destroy();
    await bridge.stop({ persist:false });
  }
}

module.exports = { run };
