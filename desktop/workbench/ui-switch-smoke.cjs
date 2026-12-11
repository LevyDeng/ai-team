const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

async function untilPage(evaluate, expression) {
  for (let i = 0; i < 200; i++) {
    try { if (await evaluate(expression)) return; } catch {}
    await wait(50);
  }
  throw new Error('UI did not reach: ' + expression);
}

async function verifyTools(page) {
  const toggle = 'document.querySelector(".tools-buttons button[aria-expanded]")';
  const drawer = 'document.querySelector(".tools-drawer")';
  await untilPage(page, toggle + '?.getAttribute("aria-expanded") === "false"');
  assert.equal(await page(toggle + '.querySelector("svg.lucide-chevrons-left") !== null'), true);
  await page('document.querySelector(".tools-buttons button[title=任务输出]").click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "任务输出"');
  assert.equal(await page(toggle + '.querySelector("svg.lucide-chevrons-right") !== null'), true);
  assert(await page(drawer + '.querySelector("header .tools-wide-toggle")?.textContent === "展开"'));
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, 'document.querySelector(".tools-wrapper[data-wide=true]") !== null');
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, drawer + '.querySelector(".tools-wide-toggle")?.textContent === "展开"');
  await page(toggle + '.click()');
  await untilPage(page, '!' + drawer);
  assert.equal(await page(toggle + '.querySelector("svg.lucide-chevrons-left") !== null'), true);
  await page(toggle + '.click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "任务输出"');
  await page(toggle + '.click()');
  await untilPage(page, '!' + drawer);
}

async function verifyWorkflowEntry(page) {
  const entry = 'document.querySelector(".tools-buttons button[aria-label=工作流]")';
  const drawer = 'document.querySelector(".tools-drawer")';
  await untilPage(page, entry + '?.getBoundingClientRect().width > 0');
  assert.equal(await page('!!document.querySelector(".titlebar button[aria-label=工作流与目标]")'), false);
  await page(entry + '.click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "工作流"');
  assert.equal(await page('!!document.querySelector("dialog[open]")'), false);
  await page('[...'+ drawer + '.querySelectorAll("button")].find(button => button.textContent === "目标模式（实验）").click()');
  await untilPage(page, drawer + '?.querySelector("textarea[name=criteria]") !== null && ' + drawer + '?.textContent.includes("目标模式为实验功能")');
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, 'document.querySelector(".tools-wrapper[data-wide=true]") !== null');
  assert(await page(drawer + '.getBoundingClientRect().right <= innerWidth'));
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await page(entry + '.click()');
  await untilPage(page, '!' + drawer);
}

async function verifyProjectSettings(page, mobile) {
  const picker = mobile ? '.drawer-project-picker' : '.title-project-picker';
  const entry = 'document.querySelector(' + JSON.stringify(picker + ' button[aria-label=项目设置]') + ')';
  const dialog = 'document.querySelector("dialog[aria-label=项目设置]")';
  const modal = 'document.querySelector("dialog[aria-label=项目设置][open]")';
  const modalButton = (label, selector = 'button') =>
    '[...' + modal + '.querySelectorAll(' + JSON.stringify(selector) + ')].find(button => button.textContent.trim() === ' + JSON.stringify(label) + ')';
  if (mobile) {
    await page('document.querySelector(".mobile-chat-toggle").click()');
    await untilPage(page, 'document.querySelector(".projects[data-mobile-open=true]") !== null');
  }
  await untilPage(page, entry + '?.getBoundingClientRect().width > 0');
  await page(entry + '.click()');
  await untilPage(page, modal + '?.querySelector("h2")?.textContent === "项目设置"');
  assert.equal(await page('Boolean(' + modalButton('浏览…') + ')'), !mobile);
  for (const tab of ['角色', '协作', '常规']) {
    await page(modalButton(tab, '[role=tab]') + '.click()');
    await untilPage(page, modalButton(tab, '[role=tab]') + '?.getAttribute("aria-selected") === "true"');
  }
  const original = '幻想乡 ARPG';
  const revised = '幻想乡 ARPG · 设置验证';
  async function saveName(next) {
    await page('(() => { const input = [...' + modal + '.querySelectorAll("input")].find(input => input.value === ' +
      JSON.stringify(next === revised ? original : revised) + '); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ' +
      JSON.stringify(next) + '); input.dispatchEvent(new Event("input", { bubbles: true })); })()');
    await page(modalButton('保存项目设置') + '.click()');
    await untilPage(page, '!' + dialog);
    await untilPage(page, entry + '?.closest(".project-picker")?.querySelector("select")?.selectedOptions[0]?.textContent === ' + JSON.stringify(next));
  }
  if (!mobile) {
    await saveName(revised);
    await page(entry + '.click()');
    await untilPage(page, modal + '?.querySelector("h2")?.textContent === "项目设置"');
    await saveName(original);
  } else {
    await page(modal + '.querySelector("[aria-label=关闭弹窗]").click()');
    await untilPage(page, '!' + dialog);
    await page('document.querySelector(".mobile-chat-toggle").click()');
  }
}

async function verifyRolePersona(page, save) {
  const picker = 'document.querySelector(".rail button[title=角色]")';
  const section = 'document.querySelector("#role-form .role-persona")';
  await page(picker + '.click()');
  await untilPage(page, section + '?.open === false');
  assert(await page('Boolean(' + section + '.previousElementSibling?.textContent.includes("连接与权限"))'));
  for (const field of ['defaultDuty', 'persona', 'examples', 'description']) {
    assert(await page(section + '.querySelector("[name=' + field + ']")?.getClientRects().length === 0'));
  }
  await page(section + '.querySelector("summary").click()');
  await untilPage(page, section + '?.open === true');
  assert(await page(section + '.querySelector("[name=defaultDuty]").getClientRects().length > 0'));
  assert.match(await page(section + '.querySelector("[name=examples]").placeholder'), /方案靠谱吗/);
  assert.match(await page(section + '.querySelector("[name=persona]").placeholder'), /你希望 TA 是谁/);
  assert.match(await page(section + '.querySelector("[name=description]").placeholder'), /简短描述/);
  assert.match(await page(section + '.querySelector("[name=defaultDuty]").placeholder'), /复现问题/);
  if (save) {
    await page('document.querySelector("#role-form .model-picker-toggle").click()');
    await untilPage(page, '!!document.querySelector("#role-form [data-model-id=fixture-model]")');
    await page('document.querySelector("#role-form .model-picker-toggle").click()');
    assert(await page('!!document.querySelector("#role-form input[name=nativeCompactTokens]")'));
    const roleId = await page('window.desk.snapshot().then(snapshot => snapshot.roles[0].id)');
    const original = await page(section + '.querySelector("[name=defaultDuty]").value');
    const fixture = 'Role duty smoke fixture';
    const setDuty = value => page('(() => { const input = ' + section + '.querySelector("[name=defaultDuty]"); ' +
      'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ' + JSON.stringify(value) +
      '); input.dispatchEvent(new Event("input", {bubbles:true})); })()');
    const saved = value => untilPage(page, 'window.desk.snapshot().then(snapshot => (snapshot.roles.find(role => role.id === ' +
      JSON.stringify(roleId) + ')?.defaultDuty || "") === ' + JSON.stringify(value) + ')');
    await setDuty(fixture);
    await page(section + '.querySelector("summary").click()');
    await page('document.querySelector("#role-form").requestSubmit()');
    await saved(fixture);
    await untilPage(page, 'document.querySelector("#role-form header button[type=submit]")?.disabled === false');
    assert(await page(section + '.open === false'));
    await setDuty(original);
    await page('document.querySelector("#role-form").requestSubmit()');
    await saved(original);
  } else {
    await page(section + '.querySelector("summary").click()');
    await untilPage(page, section + '?.open === false');
  }
  await page('document.querySelector(".rail button[title=项目]").click()');
  await untilPage(page, '!document.querySelector(".project-workspace").hidden');
  if (await page('document.querySelector(".mobile-chat-toggle")?.getClientRects().length > 0')) {
    await page('document.querySelector(".mobile-chat-toggle[aria-expanded=true]")?.click()');
  }
}

async function verifyPhone(bridge) {
  const { BrowserWindow } = require('electron');
  const status = await bridge.start({ port: 0, bindHost: '127.0.0.1', persist: false });
  const base = 'http://127.0.0.1:' + status.port;
  const pair = await bridge.createPairing({ mode: 'lan', baseUrl: base });
  const phone = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, partition: 'ai-team-ui-mode-test',
  } });
  const page = expression => phone.webContents.executeJavaScript(expression);
  try {
    await phone.loadURL(base + '/workbench/?ui=v2');
    await untilPage(page, 'document.documentElement.dataset.mobileWorkbench === "v2" && !!document.querySelector("#mobile-pair-input")');
    await page("document.querySelector('#mobile-pair-input').value = " + JSON.stringify(pair.pairing.token) +
      ";document.querySelector('#mobile-pair-form').requestSubmit()");
    await untilPage(page, 'document.querySelector("#mobile-auth-screen")?.hidden && document.querySelector(".reading-column")?.textContent.includes("一起讨论这个项目")');
    assert.equal(await page('innerWidth === 390 && document.documentElement.scrollWidth <= 390'), true);
    await verifyTools(page);
    await verifyWorkflowEntry(page);
    await verifyProjectSettings(page, true);
    await verifyRolePersona(page, false);
    await page('document.querySelector(".app-menu-trigger").click()');
    await untilPage(page, '[...document.querySelectorAll("button")].some(b => b.textContent.includes("切换到旧版界面"))');
    await page('[...document.querySelectorAll("button")].find(b => b.textContent.includes("切换到旧版界面")).click()');
    await untilPage(page, 'new URL(location.href).searchParams.get("ui") === "legacy" && Boolean(document.querySelector("[data-page=settings]"))');
    await untilPage(page, 'Array.from(document.querySelectorAll("[data-chat]")).some(b => b.textContent.includes("项目讨论组"))');
    assert.equal(await page('!!document.querySelector("#mobile-pair-input") && !document.querySelector("#mobile-auth-screen").hidden'), false);
  } finally {
    phone.destroy();
    await bridge.stop({ persist: false });
  }
}

async function run(window, { mode, store, emit, phoneBridge, agents, accountUsage, modelCatalogs }) {
  const evaluate = expression => window.webContents.executeJavaScript(expression);
  const until = expression => untilPage(evaluate, expression);
  const stage = process.env.AI_TEAM_UI_TEST_STAGE || '1';
  assert.equal(mode, stage === '2' ? 'v2' : 'legacy');
  if (stage === '1') {
    const { chat, roles } = require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    roles[0].nativeCompactTokens = 200000;
    chat.nativeSessions = { [roles[0].id]: { id: 'context-fixture', engine: 'codex', lastContextTokens: 80000 } };
    store.saveDraft(chat, 'Shared draft fixture');
    store.message(chat.id, { kind: 'assistant', roleId: roles[0].id, roleName: roles[0].name, text: 'Measured fixture', status:'complete',
      cacheUsage: { inputTokens: 111, cachedInputTokens: 0, outputTokens: 22 } });
    store.save();
    emit();
  }
  const chat = store.state.chats.find(item => item.name === '项目讨论组');
  assert.ok(chat);
  await until('!!window.desk');
  const snapshot = await evaluate('window.desk.snapshot()');
  assert.equal(snapshot.interfaceMode.mode, mode);
  assert.equal(snapshot.interfaceMode.v2Available, true);
  assert.equal(snapshot.chats.find(row => row.id === chat.id).draft, 'Shared draft fixture');
  if (stage === '1') {
    await until('Boolean(document.querySelector("[data-page=settings]"))');
    await evaluate('document.querySelector("[data-page=settings]").click()');
    await until('Boolean(document.querySelector("[data-settings-section=general]"))');
    await evaluate('document.querySelector("[data-settings-section=general]").click()');
    await until('Boolean(document.querySelector("#s-ui-v2"))');
    await evaluate('document.querySelector("#s-ui-v2").click()');
    assert.equal(require('./ui-mode.cjs').select({ directory: store.directory, available: true }), 'v2');
  } else if (stage === '2') {
    await until('document.querySelector(".reading-column")?.textContent.includes("一起讨论这个项目")');
    await until('document.querySelector(".composer textarea")?.value === "Shared draft fixture"');
    await until('document.querySelector(".context-ring")?.title.includes("40%")');
    await verifyTools(evaluate);
    await verifyWorkflowEntry(evaluate);
    await verifyProjectSettings(evaluate, false);
    modelCatalogs.request = async () => ({ models: [{ id: 'fixture-model', label: 'Fixture Model', efforts: ['low', 'high'] }], updatedAt: Date.now() });
    await verifyRolePersona(evaluate, true);
    await verifyPhone(phoneBridge);
    const { dialog } = require('electron');
    const showMessageBox = dialog.showMessageBox;
    const switchDialogs = [];
    const readMode = () => require('./ui-mode.cjs').select({ directory: store.directory, available: true });
    const terminalId = await evaluate('window.desk["terminal-open"](' + JSON.stringify(chat.projectId) + ', 0)');
    try {
      dialog.showMessageBox = async (...args) => {
        switchDialogs.push(args.at(-1));
        return { response: 0 };
      };
      assert.equal(await evaluate('window.desk["ui-switch"]("legacy")'), false);
      assert.equal(readMode(), 'v2');
      assert.deepEqual(switchDialogs[0]?.buttons, ['取消', '关闭终端并重启']);
      assert.match(switchDialogs[0].detail, /项目终端 · 幻想乡 ARPG/);
      assert.equal(await evaluate('window.desk["workbench-restart"]()'), false);
      assert.deepEqual(switchDialogs[0], switchDialogs[1]);
      assert.equal(await evaluate('window.desk.terminals().then(list => list.some(item => item.id === ' +
        JSON.stringify(terminalId) + ' && item.state !== "ended"))'), true);

      const originalWorkflow = chat.workflow;
      try {
        chat.workflow = { status: 'running' };
        assert.equal(await evaluate('window.desk["ui-switch"]("legacy")'), false);
        assert.deepEqual(switchDialogs[2]?.buttons, ['确定']);
        assert.match(switchDialogs[2].detail, /工作流 · 项目讨论组/);
        assert.equal(readMode(), 'v2');
      } finally { chat.workflow = originalWorkflow; }
    } finally {
      dialog.showMessageBox = showMessageBox;
      await evaluate('window.desk["terminal-close"](' + JSON.stringify(terminalId) + ')');
    }
    await until('window.desk.terminals().then(list => list.every(item => item.state === "ended"))');
    const dispatched = [];
    agents.run = async (chatId, role) => {
      dispatched.push(role.id);
      const message = store.message(chatId, { kind: 'assistant', roleId: role.id, roleName: role.name, text:'Fixture reply', status:'complete' });
      agents.emit({ chatId, message });
      return message;
    };
    // Send through the installed renderer/IPC, with no model or provider processes.
    await evaluate('document.querySelector(".composer-expand").click()');
    await evaluate('document.querySelector(".composer form").requestSubmit()');
    await until('document.querySelector(".composer-expand")?.getAttribute("aria-expanded") === "false"');
    await until('document.querySelector(".reading-column")?.textContent.includes("Fixture reply")');
    assert.ok(dispatched.length);
    assert.equal(chat.draft, '');
    // Restore the synthetic draft so the round trip proves persisted state across all three launches.
    store.saveDraft(chat, 'Shared draft fixture');
    await evaluate('document.querySelector(".app-menu-trigger").click()');
    await until('[...document.querySelectorAll("button")].some(b => b.textContent.includes("切换到旧版界面"))');
    await evaluate('[...document.querySelectorAll("button")].find(b => b.textContent.includes("切换到旧版界面")).click()');
    for (let i = 0; i < 50 && require('./ui-mode.cjs').select({ directory: store.directory, available: true }) !== 'legacy'; i++) await wait(25);
    assert.equal(require('./ui-mode.cjs').select({ directory: store.directory, available: true }), 'legacy');
    store.saveRole({ name:'AGY fixture', engine:'antigravity', provider:'native', locationId:'local' });
    accountUsage.agyUsage = async()=>require('./antigravity-usage.cjs').parseUsage(JSON.stringify({
      status:'SUCCESS', command:{data:{groups:[{name:'Quota Fixture', buckets:[
        {name:'Unknown',window:'weekly'}, {name:'Exhausted',window:'5h',remaining_fraction:0},
        {name:'Low quota',remaining_fraction:0.05}, {name:'Full quota',remaining_fraction:1},
        {name:'Expired',remaining_fraction:0.5,reset_time:new Date(Date.now()-1000).toISOString()}
      ]}]}}
    }));
    emit();
    await until('!document.querySelector(".app-menu-panel")');
    await evaluate('document.querySelector(".app-menu-trigger").click()');
    await until('[...document.querySelectorAll("button")].some(b => b.textContent.includes("帐号用量"))');
    await evaluate('[...document.querySelectorAll("button")].find(b => b.textContent.includes("帐号用量")).click()');
    await until('[...document.querySelectorAll(".usage-result")].some(b => b.textContent.includes("AGY fixture"))');
    await evaluate('[...document.querySelectorAll(".usage-result")].find(b=>b.textContent.includes("AGY fixture")).querySelector("button").click()');
    await until('document.querySelector(".usage-results").textContent.includes("剩余 0%")');
    assert(await evaluate('document.querySelector(".usage-results").textContent.includes("未知")'));
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".usage-result progress")].map(bar => bar.value).sort((a,b) => a-b)'),[0, 5, 100]);
    assert(await evaluate('[...document.querySelectorAll(".usage-result progress")].every(bar => bar.getAttribute("aria-label")?.includes("剩余可用额度"))'));
    assert(await evaluate('document.querySelector(".usage-results").textContent.includes("待更新")'));
    assert(await evaluate('[...document.querySelectorAll(".usage-result button")].some(b=>b.textContent.includes("原生面板"))'));
    await evaluate('document.getElementById("v2-usage-tab-stats").click()');
    await until('document.querySelector(".role-usage-total")?.textContent.includes("133")');
    assert(await evaluate('document.querySelector(".role-usage-total")?.textContent.includes("输入 111")'));
    assert(await evaluate('document.querySelector(".role-usage-total")?.textContent.includes("输出 22")'));
    await evaluate('document.querySelector("dialog[open] button[aria-label=关闭弹窗]").click()');
    await until('!document.querySelector("dialog[aria-label=帐号用量]")');
  }
  store.close();
  console.log('Workbench UI switch smoke: stage ' + stage + ' passed (' + mode + ')');
}
module.exports = { run };
