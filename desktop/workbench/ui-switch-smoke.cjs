const assert = require('node:assert/strict');
const path = require('node:path');
const { verifyChoiceRows, verifyChatCreation } = require('./dialogs-smoke.cjs');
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
  assert(await page(drawer + '.querySelector("header .tools-wide-toggle")?.getAttribute("aria-label") === "展开"'));
  const expandIcon = await page(drawer + '.querySelector(".tools-wide-toggle svg")?.innerHTML');
  assert.ok(expandIcon);
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, 'document.querySelector(".tools-wrapper[data-wide=true]") !== null');
  assert(await page(drawer + '.querySelector(".tools-wide-toggle")?.getAttribute("aria-label") === "还原"'));
  assert.notEqual(await page(drawer + '.querySelector(".tools-wide-toggle svg")?.innerHTML'), expandIcon);
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, drawer + '.querySelector(".tools-wide-toggle")?.getAttribute("aria-label") === "展开"');
  await page(toggle + '.click()');
  await untilPage(page, '!' + drawer);
  assert.equal(await page(toggle + '.querySelector("svg.lucide-chevrons-left") !== null'), true);
  await page(toggle + '.click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "任务输出"');
  await page(toggle + '.click()');
  await untilPage(page, '!' + drawer);
}

async function verifyWorkflowEntry(page, mobile = false) {
  const entry = mobile ? 'document.querySelector(".mobile-tools-slot button")' : 'document.querySelector(".tools-buttons button[aria-label=工作流]")';
  const drawer = 'document.querySelector(".tools-drawer")';
  await untilPage(page, entry + '?.getBoundingClientRect().width > 0');
  assert.equal(await page('!!document.querySelector(".titlebar button[aria-label=工作流与目标]")'), false);
  await page(entry + '.click()');
  if (mobile) await page('[...document.querySelectorAll(".mobile-tools button")].find(b => b.textContent === "工作流").click()');
  else await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "工作流"');
  assert.equal(await page('!!document.querySelector("dialog[open]")'), false);
  await untilPage(page, drawer + '?.querySelector(".workflow-cache-usage")?.textContent === "本次运行 · 1 步有缓存统计 · 输入 300 · 缓存命中 60%"');
  await page('[...'+ drawer + '.querySelectorAll("button")].find(button => button.textContent === "目标模式（实验）").click()');
  await untilPage(page, drawer + '?.querySelector("textarea[name=criteria]") !== null && ' + drawer + '?.textContent.includes("目标模式为实验功能")');
  if (!mobile) {
    await page(drawer + '.querySelector(".tools-wide-toggle").click()');
    await untilPage(page, 'document.querySelector(".tools-wrapper[data-wide=true]") !== null');
  }
  assert(await page(drawer + '.getBoundingClientRect().right <= innerWidth'));
  if (!mobile) await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await page(entry + '.click()');
  await untilPage(page, '!' + drawer);
}

async function verifyWorkflowDestination(page,store,emit,mode) {
  const legacy = mode === 'legacy';
  const {roles} = require('./fixtures.cjs').seed(store,path.resolve(__dirname,'../..'));
  const [group,direct,other,closed] = store.state.chats;
  closed.disbandedAt = Date.now();
  direct.workflowDefinitions = [{id:'existing',type:'teams',title:'Previous plan',
    teams:{implement:[roles[0].id],review:[roles[1].id]}}];
  direct.workflowRuns = [{id:'previous-run',type:'teams',definitionId:'existing',title:'Previous plan',status:'complete',attempts:[]}];
  store.save();
  emit();
  const element = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = async selector => {
    await untilPage(page,element(selector)+'?.offsetWidth > 0 && !'+element(selector)+'.disabled');
    await page(element(selector)+'.click()');
  };
  const title = element(legacy ? '#chat-title' : '.title-chat h1');
  const picker = legacy ? '#group-workflow-destination' : 'dialog[open] select[name=destination]';
  const submit = legacy ? '#dialog-submit' : 'dialog[open] button[type=submit]';
  const create = legacy ? '#chat-new[title=新建工作流]' : '.projects header button[aria-label=新建工作流]';
  const workflow = legacy ? '[data-filter=workflow]' : '.filters button:last-child';
  const board = legacy ? '#group-workflow-board .graph-canvas' : '.workflow-panel .graph-canvas';
  const selection = legacy ? '#group-workflow-select' : '.workflow-panel > label select';
  const check = async chat => {
    await untilPage(page,title+'?.textContent === '+JSON.stringify(chat.name)+' && '+element(board)+'?.offsetWidth > 0');
    assert.equal(await page(element(selection)+'.value'),'');
    assert.equal(await page('!!document.querySelector("dialog[open]")'),false);
    assert.equal(chat.workflowRuns?.some(run => run.status === 'running') || false,false);
    await click(legacy ? '#tools-close' : '.tools-buttons button[aria-expanded=true]');
  };
  await untilPage(page,title+'?.textContent === '+JSON.stringify(group.name));
  await click(workflow);
  await click(create);
  await untilPage(page,'!!'+element(picker));
  assert.deepEqual(await page('Array.from('+element(picker)+'.options,o=>o.value)'),[group.id,direct.id,other.id]);
  await click(legacy ? '#dialog-cancel' : '.workspace-dialog-close');
  await untilPage(page,'!document.querySelector("dialog[open]")');
  assert.equal(store.state.chats.length,4);
  await click(create);
  await untilPage(page,'!!'+element(picker));
  await fieldValue(page,picker,direct.id);
  await click(submit);
  await check(direct);
  assert.equal(direct.workflowDefinitions[0].title,'Previous plan');
  assert.equal(direct.workflowDefinitions.length,1);
  if (!legacy) {
    await click('.tools-buttons button[aria-label=工作流]');
    await untilPage(page,'document.querySelector(".workflow-panel > label select")?.value === "previous-run"');
    await click('.tools-buttons button[aria-expanded=true]');
  }
  store.state.chats=[group,closed];
  store.save();
  emit();
  await untilPage(page,title+'?.textContent === '+JSON.stringify(group.name));
  await click(workflow);
  await click(create);
  await check(group);
  store.state.chats=[];
  store.save();
  emit();
  await untilPage(page,element(legacy ? '#empty-create' : '.chat-empty button')+'?.offsetWidth > 0');
  await click(workflow);
  await click(legacy ? '#empty-create' : '.chat-empty button');
  await click(legacy ? '#chat-role-picker .role-option input' : '.chat-role-choices [role=checkbox]');
  await click(submit);
  await untilPage(page,element(board)+'?.offsetWidth > 0');
  assert.equal(store.state.chats.length,1);
  await check(store.state.chats[0]);
  console.log('Workflow creation with multiple, one and no destinations passed ('+mode+').');
}

async function verifyWorkflowLifecycle(page, store, emit, agents, sourceChat) {
  const chat = store.createChat({ projectId: sourceChat.projectId, name: '工作流回归测试', roleIds: sourceChat.roleIds });
  const runAgent = agents.run;
  const calls = [];
  agents.run = async (chatId, role, _project, signal, _summary, context) => {
    assert.equal(chatId, chat.id, 'Only the isolated workflow should invoke the fixture agent');
    const run = chat.workflowRuns.find(item => item.id === context.workflowContextRunId);
    const call = { id: run.id, title: run.title, instruction: run.nodes[0].instruction };
    calls.push(call);
    const message = store.message(chat.id, { kind: 'assistant', roleId: role.id, roleName: role.name,
      workflowRunId: run.id, workflowTitle: run.title, workflowPath: context.workflowPath,
      workflowAttemptId: context.workflowAttemptId, status: 'running', text: '' });
    if (calls.length === 1 || calls.length === 3) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      Object.assign(message, { status: 'cancelled', text: 'Paused fixture', stopConfirmed: true });
    } else {
      Object.assign(message, { status: 'complete', text: 'Verified fixture result for ' + run.title + '\nWORKFLOW: EXIT 1' });
    }
    agents.emit({ chatId, message });
    return message;
  };
  const panel = 'document.querySelector(".workflow-panel")';
  const hasText = text => panel + '?.textContent.includes(' + JSON.stringify(text) + ')';
  const button = label => '[...' + panel + '.querySelectorAll("button")].find(b => b.textContent.trim() === ' + JSON.stringify(label) + ')';
  const click = async label => {
    try { await untilPage(page, button(label) + '?.disabled === false'); }
    catch (error) {
      const buttons = await page('Array.from(' + panel + '?.querySelectorAll("button") || [], b => [b.textContent.trim(), b.disabled])');
      throw new Error('Workflow button not available: ' + label + '; choices: ' + JSON.stringify(buttons), { cause: error });
    }
    await page(button(label) + '.click()');
  };
  const chooseRun = async id => fieldValue(page, '.workflow-panel > label > select', id);
  const titleInput = '.workflow-panel .workflow-section input[maxlength="100"]';
  const restoreConfirm = 'if (window.fixtureWorkflowConfirm) { window.confirm = window.fixtureWorkflowConfirm; delete window.fixtureWorkflowConfirm; }';
  const oldTitle = 'Workflow lifecycle fixture';
  const newTitle = 'Workflow lifecycle fixture revised';
  try {
    emit();
    const chatButton = '[...document.querySelectorAll(".chat-list button")].find(b => b.querySelector("strong")?.textContent === "工作流回归测试")';
    await untilPage(page, 'Boolean(' + chatButton + ')');
    await page(chatButton + '.click()');
    await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "工作流回归测试"');
    await page('document.querySelector(".tools-buttons button[aria-label=工作流]").click()');
    await untilPage(page, hasText('已保存流程'));
    await fieldValue(page, titleInput, oldTitle);
    await fieldValue(page, '.workflow-panel select[name=role]', chat.roleIds[0]);
    await fieldValue(page, '.workflow-panel textarea[name=instruction]', 'Check a local fixture and report the result.');
    await click('保存流程');
    await untilPage(page, hasText('启动已保存流程'));
    assert.equal(chat.workflowDefinitions[0].title, oldTitle);

    await click('启动或预约');
    await untilPage(page, hasText(oldTitle + ' · 运行中'));
    await click('暂停');
    await untilPage(page, hasText(oldTitle + ' · 已暂停'));
    const initialId = chat.workflowRuns[0].id;
    await fieldValue(page, '.workflow-panel .workflow-section textarea', 'Continue with test-only guidance.');
    await click('继续运行');
    await untilPage(page, hasText(oldTitle + ' · 已完成'));
    assert.deepEqual(calls.slice(0, 2).map(item => item.id), [initialId, initialId]);
    assert(chat.messages.some(row => row.workflowRunId === initialId && row.text === 'Continue with test-only guidance.'));
    await click('读取运行记录');
    await untilPage(page, hasText('Verified fixture result for ' + oldTitle));

    await click('流程配置');
    await click('启动或预约');
    await untilPage(page, hasText(oldTitle + ' · 运行中'));
    await click('暂停');
    await untilPage(page, hasText(oldTitle + ' · 已暂停'));
    const pausedId = chat.workflowRuns[1].id;
    await click('流程配置');
    await untilPage(page, '!!document.querySelector(".workflow-panel .graph-canvas")');
    await fieldValue(page, titleInput, newTitle);
    const instruction = '.workflow-panel textarea[data-field=instruction]';
    await untilPage(page, '!!document.querySelector(' + JSON.stringify(instruction) + ')');
    await verifyChoiceRows(page, '.workflow-panel .graph-checkbox input[data-field=localOnly]', 1);
    await fieldValue(page, instruction, 'Run the revised local check and attach evidence.');
    await page('window.fixtureWorkflowConfirm = window.confirm; window.confirm = message => { window.fixtureWarning = message; return false; }; void 0;');
    await click('保存流程');
    await untilPage(page, 'window.fixtureWarning?.includes("旧运行将无法继续")');
    assert.equal(chat.workflowDefinitions[0].title, oldTitle);
    assert.equal(chat.workflowRuns[1].status, 'paused');

    await page('window.confirm = () => true; void 0;');
    await click('保存流程');
    await untilPage(page, 'document.querySelector(".workflow-panel > label > select option:checked")?.textContent === ' + JSON.stringify(newTitle));
    assert.equal(chat.workflowRuns[1].id, pausedId);
    assert(chat.workflowRuns[1].supersededAt);
    await click('运行记录');
    await chooseRun(pausedId);
    await untilPage(page, hasText('原运行记录已保留'));
    assert.equal(await page('Boolean(' + button('继续运行') + ')'), false);
    await click('流程配置');
    await click('启动或预约');
    await untilPage(page, hasText(newTitle + ' · 已完成'));
    assert.equal(chat.workflowRuns.length, 3);
    assert.notEqual(calls.at(-1).id, pausedId);
    assert.equal(calls.at(-1).title, newTitle);
    assert.equal(calls.at(-1).instruction, 'Run the revised local check and attach evidence.');
    assert.equal(store.persisted().chats.find(item => item.id === chat.id).workflowRuns[2].status, 'complete');
    await click('打开运行对话');
    await untilPage(page, 'document.querySelector(".run-timeline")?.textContent.includes(' + JSON.stringify('Verified fixture result for ' + newTitle) + ')');
    const originalChat = '[...document.querySelectorAll(".chat-list button")].find(b => b.querySelector("strong")?.textContent === ' + JSON.stringify(sourceChat.name) + ')';
    await page(originalChat + '.click()');
    await untilPage(page, 'Boolean(document.querySelector(".composer-expand"))');
    console.log('V2 workflow lifecycle passed: save, start, pause, resume, supersede, rerun and records.');
  } finally {
    agents.run = runAgent;
    await page(restoreConfirm).catch(() => {});
  }
}

async function verifyProjectSettings(page, mobile) {
  const picker = mobile ? '.drawer-project-picker' : '.title-project-picker';
  const entry = 'document.querySelector(' + JSON.stringify(picker + ' button[aria-label=项目设置]') + ')';
  const dialog = 'document.querySelector("dialog[aria-label=项目设置]")';
  const modal = 'document.querySelector("dialog[aria-label=项目设置][open]")';
  const modalButton = (label, selector = 'button') =>
    '[...' + modal + '.querySelectorAll(' + JSON.stringify(selector) + ')].find(button => button.textContent.trim() === ' + JSON.stringify(label) + ')';
  if (mobile) {
    await page('document.querySelector(".mobile-sidebar-toggle").click()');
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
    await page('document.querySelector(".mobile-sidebar-toggle").click()');
  }
}

async function verifyModelSync(page, store, model) {
  const role = store.state.roles[0];
  const button = 'document.querySelector("#role-form button[value=sync-model]")';
  await untilPage(page, button + '?.getClientRects().length > 0 && !' + button + '.disabled');
  await fieldValue(page, '#role-form #r-model', model);
  const click = accepted => page(`(() => {
    const original = window.confirm;
    let warning;
    window.confirm = text => { warning = text; return ${accepted}; };
    try { ${button}.click(); } finally { window.confirm = original; }
    return warning;
  })()`);
  const warning = await click(false);
  assert.ok(warning.includes(model) && warning.includes(role.name));
  assert.match(warning, /2 个对话/);
  assert.equal(await page('window.desk.snapshot().then(snapshot => snapshot.roles[0].model)'), role.model);
  assert.equal(await click(true), warning);
  await untilPage(page, 'window.desk.snapshot().then(snapshot => snapshot.roles[0].model === ' + JSON.stringify(model) + ')');
  const overrides = store.persisted().chats.map(chat => chat.roleSettings[role.id]?.model).filter(Boolean);
  assert.deepEqual(overrides, [model, model]);
}

async function verifyRolePersona(page, save) {
  const picker = 'document.querySelector(".rail button[title=角色]")';
  const section = 'document.querySelector("#role-form .role-persona")';
  await page(picker + '.click()');
  await untilPage(page, section + '?.open === false');
  assert(await page('(document.querySelector(".management-list").offsetWidth > 0) === !window.desk.isMobileWeb'));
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
  assert(await page('!window.desk.isMobileWeb || !document.querySelector(".mobile-sidebar-toggle[aria-expanded=true]")'));
}

async function fieldValue(page, selector, value) {
  await page('(() => { const input = document.querySelector(' + JSON.stringify(selector) + '); ' +
    'const proto = Object.getPrototypeOf(input); Object.getOwnPropertyDescriptor(proto, "value").set.call(input, ' +
    JSON.stringify(value) + '); input.dispatchEvent(new Event("input", {bubbles:true})); input.dispatchEvent(new Event("change", {bubbles:true})); })()')
}

async function verifyProjectParity(page, appRoot, store) {
  const picker = '.title-project-picker .project-picker select'
  const original = await page('document.querySelector(' + JSON.stringify(picker) + ').value')
  await page('document.querySelector(".title-project-picker button[aria-label=新建项目]").click()')
  await untilPage(page, '!!document.querySelector("dialog[aria-label=新建项目][open]")')
  await fieldValue(page, 'dialog[open] .project-settings-pane label input', '手动新建项目 · 验证')
  await fieldValue(page, 'dialog[open] input[aria-label=项目目录路径]', appRoot)
  await page('document.querySelector("dialog[open] .project-settings footer button[type=submit]").click()')
  await untilPage(page, '!document.querySelector("dialog[aria-label=新建项目]")')
  await untilPage(page, 'document.querySelector(".title-project-picker select")?.selectedOptions[0]?.textContent === "手动新建项目 · 验证"')
  await page('document.querySelector("button[aria-label=新建对话]").click()')
  await untilPage(page, '!!document.querySelector(".chat-role-choices [role=checkbox]")')
  await page('document.querySelector(".chat-role-choices [role=checkbox]").click()')
  await untilPage(page, 'document.querySelector(".chat-settings-form button[type=submit]")?.disabled === false')
  await verifyChatCreation(page, store, '.chat-settings-form button[type=submit]')
  await fieldValue(page, '.project-order-controls select', 'name')
  await untilPage(page, 'window.desk.snapshot().then(state => state.settings.projectOrder === "name")')
  await page('document.querySelector(".project-order-controls button").click()')
  await untilPage(page, 'window.desk.snapshot().then(state => state.settings.projectOrderDirections?.name === "desc")')
  await fieldValue(page, picker, original)
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "项目讨论组"')

  await fieldValue(page, '.chat-filter input', '一起讨论这个项目的下一步')
  await untilPage(page, 'document.querySelector(".chat-list")?.textContent.includes("项目讨论组")')
  await fieldValue(page, '.chat-filter input', '')

  await page('document.querySelector(".titlebar button[aria-label=搜索消息]").click()')
  await untilPage(page, '!!document.querySelector(".message-search-panel")')
  await page('[...document.querySelectorAll(".message-search-actions button")].find(button => button.textContent.includes("其他会话和项目")).click()')
  await fieldValue(page, '.message-search-input input', 'Cross-project archived result')
  await untilPage(page, 'document.querySelector(".message-search-results")?.textContent.includes("Cross-project archived result")')
  await page('document.querySelector(".message-search-results button").click()')
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "跨项目检索对话"')
  await untilPage(page, 'document.querySelector(".message-search-match")?.textContent.includes("Cross-project archived result")')
  return original
}

async function verifySendParity(page, store, chatId) {
  const selector = '.composer textarea'
  const chat = store.state.chats.find(item => item.id === chatId)
  await untilPage(page, 'document.querySelector(".composer textarea")?.value === "Keep this draft"')
  await page('document.querySelector(".composer .queue summary").click()')
  const row = 'document.querySelector("article[data-queue-id=parity-fixture-queue]")'
  await untilPage(page, row + '?.textContent.includes("Restore this pending message")')
  await page('[...' + row + '.querySelectorAll("button")].find(button => button.textContent === "编辑").click()')
  await untilPage(page, 'document.querySelector(".composer [role=alert]") != null')
  assert.equal(chat.draft, 'Keep this draft')
  assert.equal(chat.inputQueue.length, 1)
  await fieldValue(page, selector, '')
  await page('[...' + row + '.querySelectorAll("button")].find(button => button.textContent === "编辑").click()')
  await untilPage(page, 'document.querySelector(".composer textarea")?.value === "Restore this pending message"')
  assert.equal(chat.inputQueue.length, 0)
  await page('document.querySelector("button[aria-label=设置定时发送]").click()')
  await untilPage(page, '!!document.querySelector("dialog.message-schedule-dialog[open]")')
  const future = new Date(Date.now() + 3*86400000)
  const day = [future.getFullYear(), future.getMonth()+1, future.getDate()].map(n => String(n).padStart(2, '0')).join('-')
  await fieldValue(page, '[data-schedule-date]', day)
  await fieldValue(page, '[data-schedule-time]', '14:00')
  await page('document.querySelector("dialog.message-schedule-dialog button[type=submit]").click()')
  await untilPage(page, 'document.querySelector(".composer-send")?.textContent.includes("定时发送")')
  await page('document.querySelector(".composer form.composer-card").requestSubmit()')
  await untilPage(page, 'document.querySelector("article[data-schedule-id]")?.textContent.includes("Restore this pending message")')
  assert.equal(chat.scheduledTasks.length, 1)
  assert.equal(chat.scheduledTasks[0].value.text, 'Restore this pending message')
  assert.equal(chat.draft, '')
}

async function verifyChatSettingsParity(page, store, chatId) {
  const chat = store.state.chats.find(item => item.id === chatId)
  const [first, second, third] = chat.roleIds
  await page('document.querySelector(".titlebar button[aria-label=对话设置]").click()')
  await untilPage(page, '!!document.querySelector(".chat-speaking-order li")')
  const nameOf = id => store.state.roles.find(role => role.id === id).name
  const move = '.chat-speaking-order button[aria-label=' + JSON.stringify('上移 ' + nameOf(third)) + ']'
  await page('document.querySelector(' + JSON.stringify(move) + ').click()')
  const order = await page('[...document.querySelectorAll(".chat-speaking-order li > span")].map(item => item.textContent.trim())')
  assert.deepEqual(order, [first, third, second].map((id, index) => (index + 1) + ". " + nameOf(id)))
  await fieldValue(page, 'select[aria-label=群聊主持人]', second)
  await page('[...document.querySelectorAll("dialog[open] label")].find(label => label.textContent.includes("长历史自动压缩")).querySelector("[role=checkbox]").click()')
  await page('document.querySelector("dialog[open] form footer button[type=submit]").click()')
  await untilPage(page, '!document.querySelector("dialog[aria-label=对话设置]")')
  assert.deepEqual(chat.roleIds, [first, third, second])
  assert.equal(chat.moderatorRoleId, second)
  assert.equal(chat.moderatorCompression, false)
}

async function verifyChatActions(page, store, original, target) {
  const settings = 'document.querySelector(".titlebar button[aria-label=对话设置]")'
  const dialog = 'document.querySelector("dialog[aria-label=对话设置]")'
  const clickAction = label => page('[...' + dialog + '.querySelectorAll("button")].find(button => button.textContent === ' + JSON.stringify(label) + ').click()')
  await page(settings + '.click()')
  await untilPage(page, dialog + '?.open === true')
  await clickAction('新建会话分支')
  await untilPage(page, dialog + '?.querySelector("h2")?.textContent === "新建会话分支"')
  await fieldValue(page, 'dialog[open] .chat-settings-form input', '审查用分支 · 验证')
  await clickAction('创建分支')
  await untilPage(page, '!' + dialog)
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "审查用分支 · 验证"')
  assert(store.state.chats.some(chat => chat.name === '审查用分支 · 验证'))
  await page('[...document.querySelectorAll(".chat-list button")].find(button => button.querySelector("strong")?.textContent === "项目讨论组").click()')
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "项目讨论组"')
  const messageCount = target.messages.length
  await page(settings + '.click()')
  await untilPage(page, dialog + '?.open === true')
  await clickAction('转交任务')
  await untilPage(page, dialog + '?.querySelector("h2")?.textContent === "转交到其他会话"')
  await fieldValue(page, 'dialog[open] .chat-settings-form select', target.id)
  await fieldValue(page, 'dialog[open] .chat-settings-form textarea', 'Handoff stays a draft')
  await clickAction('带入草稿')
  await untilPage(page, '!' + dialog)
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "跨项目检索对话"')
  await untilPage(page, 'document.querySelector(".composer textarea")?.value.includes("Handoff stays a draft")')
  assert.equal(target.messages.length, messageCount)
  assert.match(target.draft, /Handoff stays a draft/)
  await fieldValue(page, '.title-project-picker select', original.projectId)
  await untilPage(page, 'document.querySelector(".title-project-picker select")?.value === ' + JSON.stringify(original.projectId))
  await page('[...document.querySelectorAll(".chat-list button")].find(button => button.querySelector("strong")?.textContent === "项目讨论组").click()')
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "项目讨论组"')
}

async function verifyConversationRole(page, store, chatId, roleId) {
  await page('[...document.querySelectorAll(".chat-role-trigger")][0].click()')
  const modal = 'document.querySelector("dialog[aria-label=本对话角色设置][open]")'
  await untilPage(page, modal + '?.querySelector("h2")?.textContent.includes("本对话设置")')
  await untilPage(page, modal + '?.querySelector("#r-model")?.value === "v2-sync-model"')
  assert(await page(modal + '.querySelector(".role-persona").open === false'))
  await fieldValue(page, '.chat-role-settings select[aria-label=压缩设置快捷值]', '150')
  await page(modal + '.querySelector("footer button[type=submit]").click()')
  await untilPage(page, '!document.querySelector("dialog[aria-label=本对话角色设置]")')
  assert.equal(store.state.chats.find(item => item.id === chatId).roleSettings[roleId].nativeCompactTokens, 150000)
  assert.equal(store.state.roles.find(item => item.id === roleId).nativeCompactTokens, 200000)
  await page('[...document.querySelectorAll(".chat-role-trigger")][0].click()')
  await untilPage(page, modal + '?.querySelector("h2")?.textContent.includes("本对话设置")')
  await page('[...' + modal + '.querySelectorAll("button")].find(button => button.textContent === "查看任务输出").click()')
  await untilPage(page, 'document.querySelector(".tools-drawer h2")?.textContent === "任务输出"')
  assert.equal(await page('document.querySelector(".tools-drawer select[aria-label=任务角色]").value'), roleId)
  const cachedId = store.state.chats.find(item => item.id === chatId).messages.find(row => row.text === 'Cache parity fixture').id
  await untilPage(page, '[...document.querySelectorAll(".tools-drawer select[aria-label=选择任务] option")].some(item => item.value === ' + JSON.stringify(cachedId) + ')')
  await fieldValue(page, '.tools-drawer select[aria-label=选择任务]', cachedId)
  await untilPage(page, 'document.querySelector(".tools-drawer .message-cache-usage summary")?.textContent === "2 次请求 · 缓存命中 60%"')
  await page('document.querySelector(".tools-buttons button[aria-label=收起工具面板]").click()')
}


async function verifyEmptyCodexSession(page, store, emit, chat) {
  const roleId = chat.roleIds[0], id = 'empty-rollout-fixture';
  const previous = chat.nativeSessions;
  chat.nativeSessions = { ...previous, [roleId]: { id, status: 'uncertain', engine: 'codex' } };
  const failed = store.message(chat.id, { kind: 'assistant', status: 'failed', roleId, roleName: 'Codex fixture',
    errorCode: 'NATIVE_SESSION_EMPTY', note: 'Synthetic rollout is empty', nativeSession: { id, mode: 'resumed' } });
  const draft = chat.draft;
  const selector = JSON.stringify('#msg-' + failed.id + ',[data-message-id="' + failed.id + '"]');
  const message = 'document.querySelector(' + selector + ')';
  const button = '[...(' + message + '?.querySelectorAll("button") || [])].find(b => b.textContent === "重新建立原生会话" && !b.hidden)';
  emit();
  try {
    await untilPage(page, message + '?.textContent.includes("Codex 会话文件为空")');
    await untilPage(page, 'Boolean(' + button + ')');
    assert(await page(`(() => {
      const reset = ${button};
      const style = getComputedStyle(reset);
      const [r, g, b] = style.backgroundColor.match(/[0-9]+/g).map(Number);
      return g > r && g > b && style.color === 'rgb(255, 255, 255)' &&
        reset.getBoundingClientRect().height >= 28 && !reset.disabled;
    })()`), 'Session recovery should be a visible green action with white text');
    await page('window.fixtureSessionConfirm = window.confirm; window.confirm = () => false; void 0;');
    await page('(' + button + ').click()');
    assert.equal(chat.nativeSessions[roleId].id, id);
    await page('window.confirm = () => true; void 0;');
    await page('(' + button + ').click()');
    await untilPage(page, 'window.desk.snapshot().then(s => !s.chats.find(c => c.id === ' + JSON.stringify(chat.id) + ').nativeSessions?.[' + JSON.stringify(roleId) + '])');
    await untilPage(page, '!' + button);
    assert.equal(chat.draft, draft);
    assert(chat.messages.some(item => item.id === failed.id));
  } finally {
    await page('if (window.fixtureSessionConfirm) { window.confirm = window.fixtureSessionConfirm; delete window.fixtureSessionConfirm; }');
    chat.nativeSessions = previous;
    store.save();
    emit();
  }
}
async function verifyPersistentMode(page, store, emit, chat) {
  const role = store.get('roles', chat.roleIds[0]);
  const second = store.get('roles', chat.roleIds[1]);
  const initial = {provider:role.provider, baseUrl:role.baseUrl};
  const settings = chat.roleSettings[role.id];
  const previous = {draft:chat.draft, inputQueue:chat.inputQueue, queuePaused:chat.queuePaused,
    defaultReplyRoleIds:chat.defaultReplyRoleIds};
  const toggle = 'document.querySelector(".persistent-toggle:not([hidden])")';
  const field = '.composer textarea';
  try {
    chat.inputQueue = [{ id:'hold', state:'pending', value:{text:'Hold queue',files:[],roleIds:chat.roleIds} }];
    chat.queuePaused = true;
    chat.defaultReplyRoleIds = [...chat.roleIds];
    chat.roleSettings[role.id] = {...settings,model:'gpt-6.3-astra',effort:'high'};
    Object.assign(role,{provider:'openai',baseUrl:'https://api.openai.com/v1'});
    emit();
    await untilPage(page, toggle + '?.getAttribute("aria-pressed") === "false"');
    await page(toggle + '.click()');
    await untilPage(page, toggle + '?.getAttribute("aria-pressed") === "true"');
    assert(await page('(() => { const r = ' + toggle + '.getBoundingClientRect(); return r.width >= 28 && r.left >= 0 && r.right <= innerWidth; })()'));
    const invalid = {chatId:chat.id,text:'Invalid selection',roleIds:[second.id,role.id],persistentRoleId:role.id};
    assert(await page('window.desk.send(' + JSON.stringify(invalid) + ').then(() => false, () => true)'));
    await fieldValue(page, field, '@' + second.name + ' Test');
    await untilPage(page, '!' + toggle);
    await fieldValue(page, field, 'Persistent fixture');
    await untilPage(page, toggle + '?.getAttribute("aria-pressed") === "false"');
    await page(toggle + '.click()');
    await page('document.querySelector(".composer-send, #send").click()');
    await untilPage(page, toggle + '?.getAttribute("aria-pressed") === "false" && !document.querySelector(".composer textarea").value');
    assert.equal(chat.inputQueue[1]?.value.persistentRoleId, role.id);
    assert.equal(chat.inputQueue[1]?.value.roleSettings[role.id].effort, 'high');
    await untilPage(page, 'document.querySelector(".composer .queue, #input-queue")?.textContent.includes("持续模式")');
  } finally {
    Object.assign(role,initial);
    Object.assign(chat,previous);
    chat.roleSettings[role.id] = settings;
    store.save();
    emit();
    await fieldValue(page, field, previous.draft);
  }
}

async function verifyCacheExpiry(page, store, emit, chat, legacy) {
  const id = chat.roleIds.find(id => store.get('roles', id).engine === 'claude');
  const direct = store.state.chats.find(c => c.projectId === chat.projectId && c.roleIds.length === 1 && c.roleIds[0] === id);
  const select = c => page(legacy
    ? 'document.querySelector(' + JSON.stringify('[data-chat="' + c.id + '"]') + ').click()'
    : '[...document.querySelectorAll(".chat-list button")].find(b => b.querySelector("strong")?.textContent === ' + JSON.stringify(c.name) + ').click()');
  const ring = 'document.querySelector(".cache-expiry-ring:not([hidden])")';
  const before = direct.nativeSessions;
  try {
    await select(direct);
    await untilPage(page, '!!document.querySelector(".composer-model input:not([hidden])")');
    assert.equal(await page(ring), null);
    const cacheWindow = { model: '', estimatedTtlMinutes: 30, estimatedExpiresAt: Date.now() + 900000 };
    direct.nativeSessions = { [id]: { cacheWindow } };
    emit();
    await untilPage(page, ring + '?.dataset.tier === "3"');
    assert.equal(await page(ring + '.textContent'), '30分');
    assert.equal(await page(ring + '.title.startsWith(' + JSON.stringify(direct.name) + ')'), true);
    assert(await page('(() => { const el = ' + ring + '; const r = el.getBoundingClientRect(); const input = el.nextElementSibling.getBoundingClientRect();' +
      'if (!r.width || r.left < 0 || r.right > innerWidth || !getComputedStyle(el,"::before").backgroundImage.includes("conic-gradient")) return false;' +
      'if (window.desk.isMobileWeb) return !input.width && !document.querySelector("#quick-effort, .quick-effort")?.offsetWidth;' +
      'return r.right <= input.left && Math.abs(r.top - input.top) < 5 && input.right <= innerWidth; })()'));
    cacheWindow.model = 'other-model';
    emit();
    await untilPage(page, '!' + ring);
    cacheWindow.model = '';
    cacheWindow.estimatedExpiresAt = Date.now() + 1000;
    emit();
    await untilPage(page, ring + '?.dataset.tier === "1"');
    await untilPage(page, '!' + ring);
    if (await page('window.desk.isMobileWeb')) {
      const role = store.get('roles', id);
      const original = role.model;
      const groupModel = chat.roleSettings[id].model;
      for (const value of ['phone-model-fixture', '']) {
        const trigger = 'document.querySelector(".mobile-chat-model")';
        assert(await page(`(() => {
          const button = ${trigger};
          const box = button.getBoundingClientRect();
          return box.width > 0 && box.bottom < 80 && box.right <= innerWidth &&
            button.contains(document.elementFromPoint(box.left + 5, box.top + 5));
        })()`));
        await page(trigger + '.click()');
        await untilPage(page, '!!document.querySelector("dialog[open] .model-picker input")');
        await fieldValue(page, 'dialog[open] .model-picker input', value);
        await page('document.querySelector("dialog[open] button[type=submit]").click()');
        await untilPage(page, '!document.querySelector("dialog[open]") && ' + trigger + '.textContent === ' +
          JSON.stringify(value || original || '选择模型'));
        assert.equal(direct.roleSettings[id].model, value);
        assert.equal(role.model, original);
        assert.equal(chat.roleSettings[id].model, groupModel);
      }
    }
  } finally {
    direct.nativeSessions = before;
    emit();
    await select(chat);
    await untilPage(page, 'document.querySelector(".composer textarea")?.value === "Shared draft fixture"');
  }
}

async function verifyMessageCache(page) {
  const selector = '[...document.querySelectorAll("article")].find(row => row.textContent.includes("Cache parity fixture"))';
  await untilPage(page, selector + '?.querySelector(".message-cache-usage summary")?.textContent === "2 次请求 · 缓存命中 60%"');
  await page(selector + '.querySelector(".message-cache-usage summary").click()');
  const rows = await page('[...' + selector + '.querySelectorAll(".message-cache-usage li")].map(row => row.textContent)');
  assert.match(rows[0], /缓存命中 90%.*命中 180 \/ 输入 200.*输出 12.*新写入部分预计过期（不早于）/);
  assert.equal(rows[1], '缓存命中 0% · 命中 0 / 输入 100 · 输出 0');
  assert.equal(await page('[...document.querySelectorAll("article")].find(row => row.textContent.includes("No cache parity fixture"))?.querySelector(".message-cache-usage") === null'), true);
  assert.equal(await page(selector + '.querySelector(".native-session-label").textContent.trim()'), '沿用原生会话');
  assert.equal(await page(selector + '.querySelector(".message-reasoning").open'), false);
}

async function verifyUserMessageActions(page, selector) {
  const footer = 'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector("footer")';
  const expected = await page('window.desk.isMobileWeb') ? ['恢复输入', '复制全文'] : ['恢复输入', '记住', '复制全文'];
  await untilPage(page, footer + '?.querySelectorAll("button").length === ' + expected.length);
  const labels = await page('Array.from(' + footer + '.querySelectorAll("button"), button => button.textContent.trim())');
  assert.deepEqual(labels, expected);
  await page(footer + '.querySelector("button").focus({preventScroll:true})');
  await untilPage(page, '[...' + footer + '.querySelectorAll("button")].every(button => getComputedStyle(button).opacity === "1")');
  const { bounds, right, left } = await page('(() => { const f = ' + footer + '; const scroll = f.closest(".chat-scroll").getBoundingClientRect(); ' +
    'return {left:scroll.left,right:scroll.right,bounds:[...f.querySelectorAll("button,time")].map(item => item.getBoundingClientRect().toJSON())}; })()');
  for (const item of bounds) assert(item.left >= left && item.right <= right + 1, 'Message action should fit inside chat');
  for (let i = 0; i < bounds.length; i++) for (let j = i + 1; j < bounds.length; j++) {
    const a = bounds[i], b = bounds[j];
    assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, 'Message actions and timestamp must not overlap');
  }
}

async function verifyRemainingParity(page, store, chat, target) {
  await untilPage(page, 'document.querySelector(".moderator-message > summary")?.textContent.includes("已压缩 4 条")');
  await page('document.querySelector(".moderator-message > summary").click()');
  await page('document.querySelector(".moderator-message details summary").click()');
  assert(await page('document.querySelector(".moderator-message details[open] pre")?.textContent === "Archived moderator summary"'));
  await page('[...document.querySelectorAll(".skill-result button")].find(button => button.textContent === "确认转交").click()');
  await untilPage(page, 'document.querySelector("dialog[aria-label=确认技能转交] select")?.value === ' + JSON.stringify(target.id));
  assert(await page('document.querySelector("dialog[aria-label=确认技能转交] textarea")?.value === "Review a skill handoff"'));
  await page('document.querySelector("dialog[aria-label=确认技能转交] button[aria-label=关闭弹窗]").click()');
  await untilPage(page, '!document.querySelector("dialog[aria-label=确认技能转交]")');

  const message = chat.messages.find(row => row.text === 'Measured fixture');
  const row = 'document.querySelector(' + JSON.stringify('[data-message-id="' + message.id + '"]') + ')';
  await page('[...' + row + '.querySelectorAll("button")].find(button => button.textContent === "任务输出").click()');
  await untilPage(page, 'document.querySelector(".tools-drawer select[aria-label=选择任务]")?.value === ' + JSON.stringify(message.id));
  await page('document.querySelector(".tools-buttons button[aria-label=收起工具面板]").click()');

  await page('document.querySelector(".tools-buttons button[aria-label=工作流]").click()');
  await untilPage(page, '[...document.querySelectorAll(".workflow-panel button")].some(button => button.textContent === "打开运行对话")');
  await page('[...document.querySelectorAll(".workflow-panel button")].find(button => button.textContent === "打开运行对话").click()');
  await untilPage(page, 'document.querySelector(".run-timeline")?.textContent.includes("Cache parity fixture")');
  await page('[...document.querySelectorAll(".run-conversation button")].find(button => button.textContent === "任务与上文").click()');
  await untilPage(page, 'document.querySelector(".run-background")?.textContent.includes("Original frozen context")');
  await page('[...document.querySelectorAll(".run-timeline button")].find(button => button.textContent === "查看步骤详情").click()');
  await untilPage(page, 'document.querySelector("dialog[aria-label=步骤详情]")?.open');
  await page('document.querySelector("dialog[aria-label=步骤详情] button").click()');
  await page('document.querySelector(".run-conversation-header button").click()');
  await page('[...document.querySelectorAll(".workflow-panel button")].find(button => button.textContent === "流程配置").click()');
  await untilPage(page, '!!document.querySelector(".workflow-panel textarea[name=instruction]")');
  await fieldValue(page, '.workflow-section input[maxlength="100"]', 'Template parity fixture');
  await fieldValue(page, '.workflow-section select[name=role]', chat.roleIds[0]);
  await fieldValue(page, '.workflow-section textarea[name=instruction]', 'Template instruction');
  await page('[...document.querySelectorAll(".workflow-panel button")].find(button => button.textContent === "另存为模板").click()');
  await untilPage(page, 'document.querySelector(".workflow-panel")?.textContent.includes("已保存模板")');
  const template = store.state.workflowTemplates.find(item => item.title === 'Template parity fixture');
  assert(template);
  const templateSelect = 'select:has(option[value=' + JSON.stringify(template.id) + '])';
  await fieldValue(page, templateSelect, template.id);
  await page('[...document.querySelectorAll(".workflow-panel button")].find(button => button.textContent === "载入模板").click()');
  await untilPage(page, 'document.querySelector(".graph-canvas")?.getClientRects().length > 0');
  assert(!chat.workflowDefinitions?.some(item => item.id === template.id));
  await page('document.querySelector(".tools-buttons button[aria-label=收起工具面板]").click()');

  const restore = chat.messages.find(row => row.text === 'Restore original fixture');
  const draftInput = '.composer textarea';
  await fieldValue(page, draftInput, '');
  await untilPage(page, 'document.querySelector(".composer textarea")?.value === ""');
  const restoreSelector = '[data-message-id="' + restore.id + '"]';
  await verifyUserMessageActions(page, restoreSelector);
  const restoreRow = 'document.querySelector(' + JSON.stringify(restoreSelector) + ')';
  await page('[...' + restoreRow + '.querySelectorAll("button")].find(button => button.textContent === "恢复输入").click()');
  await untilPage(page, 'document.querySelector(".composer textarea")?.value === "Restore original fixture"');
  await fieldValue(page, draftInput, 'Shared draft fixture');
  await page('window.saveDraftNow()');
}

async function verifyMobileRoleSettings(page, store, source, phone, emit) {
  const group = store.state.chats.find(c => c.projectId === source.projectId && c.roleIds.length > 1 && !c.messages.length);
  const select = async c => {
    await page('[...document.querySelectorAll(".chat-list button")].find(b => b.querySelector("strong")?.textContent === ' + JSON.stringify(c.name) + ').click()');
    await untilPage(page, 'document.querySelector(".title-chat h1").textContent === ' + JSON.stringify(c.name));
  };
  const id = group.roleIds[1];
  const role = store.get('roles', id);
  const original = role.model;
  const input = '.chat-settings-form .dialog-field input';
  const editor = 'document.querySelector("dialog[open][aria-label=本对话角色设置]")';
  const direct = store.state.chats.find(c => c.projectId === source.projectId && c.roleIds.length === 1 && c.roleIds[0] === id);
  await select(direct);
  const engine = role.engine;
  try {
    for (const [external, marker] of [['zcode', 'ZCode'], ['gemini-web', '私有对话链接'], ['slack-chat', 'Slack 私信']]) {
      role.engine = external;
      emit();
      await untilPage(page, 'window.desk.snapshot().then(s => s.roles.find(r => r.id === ' + JSON.stringify(id) + ').engine === ' + JSON.stringify(external) + ')');
      await untilPage(page, 'document.querySelector(".mobile-chat-model")?.textContent === "角色设置"');
      await page('document.querySelector(".mobile-chat-model").click()');
      await untilPage(page, editor + '?.querySelector("h2").textContent.startsWith(' + JSON.stringify(role.name) + ')');
      await untilPage(page, editor + '?.textContent.includes(' + JSON.stringify(marker) + ')');
      assert(await page('!document.querySelector(".chat-role-settings .model-picker")'));
      await page(editor + '.querySelector(".workspace-dialog-close").click()');
      await untilPage(page, '!' + editor);
    }
  } finally {
    role.engine = engine;
    emit();
  }
  await untilPage(page, 'document.querySelector(".mobile-chat-model").textContent !== "角色设置"');
  await select(group);
  for (const trigger of ['.mobile-chat-model', '.titlebar button[aria-label=对话设置]']) {
    const portrait = trigger === '.mobile-chat-model';
    phone.setContentSize(...(portrait ? [320, 700] : [844, 390]));
    await untilPage(page, 'innerWidth === ' + (portrait ? 320 : 844));
    await page('document.querySelector("' + trigger + '").click()');
    await untilPage(page, '!!document.querySelector(".chat-role-shortcuts")');
    assert(await page('document.querySelector("dialog[open]").scrollWidth <= document.querySelector("dialog[open]").clientWidth'));
    assert.deepEqual(await page('Array.from(document.querySelectorAll(".chat-role-shortcuts button"), b => b.textContent)'), group.roleIds.map(i => store.get('roles', i).name));
    await fieldValue(page, input, 'Unsaved group name');
    await page('document.querySelectorAll(".chat-role-shortcuts button")[1].click()');
    await untilPage(page, editor + '?.querySelector("h2").textContent.startsWith(' + JSON.stringify(role.name) + ')');
    assert(await page(editor + '.scrollWidth <= ' + editor + '.clientWidth'));
    const model = portrait ? 'mobile-group-model' : '';
    await untilPage(page, '!!document.querySelector(".chat-role-settings .model-picker input")');
    await fieldValue(page, '.chat-role-settings .model-picker input', model);
    await page('document.querySelector(".chat-role-settings button[type=submit]").click()');
    await untilPage(page, '!' + editor);
    assert.equal(group.roleSettings[id].model, model);
    assert.equal(role.model, original);
    assert.equal(await page('document.querySelector("' + input + '").value'), 'Unsaved group name');
    await page('document.querySelector("dialog[open] .workspace-dialog-close").click()');
    await untilPage(page, '!document.querySelector("dialog[open]")');
  }
  phone.setContentSize(390, 844);
  await untilPage(page, 'innerWidth === 390');
  await select(source);
}

async function verifyMobileTools(page) {
  const toggle = 'document.querySelector(".titlebar > :last-child.mobile-tools-slot > button:only-child")';
  const drawer = 'document.querySelector(".tools-drawer")';
  const choices = 'document.querySelector(".mobile-tools")';
  await untilPage(page, toggle + '?.querySelector(".lucide-chevrons-left") && !document.querySelector(".tools-buttons, .tools-drawer")');
  assert(await page(toggle + '.offsetWidth >= 44 && ' + toggle + '.offsetHeight >= 44'));
  assert(await page('document.querySelector(".title-chat h1").clientWidth >= 70 && document.querySelector(".mobile-chat-model").clientWidth >= 50'));
  assert(await page('document.querySelector(".titlebar").scrollWidth <= document.querySelector(".titlebar").clientWidth'));
  assert(await page('document.querySelector(".chat-main").offsetWidth === document.querySelector(".workspace").clientWidth'));
  assert.equal(await page('getComputedStyle(document.querySelector(".chat-scroll")).paddingTop'), '0px');
  await page(toggle + '.click()');
  await untilPage(page, drawer + '?.dataset.choosing === "true" && !!' + toggle + '.querySelector(".lucide-chevrons-right")');
  assert.deepEqual(await page('Array.from(' + choices + '.children, b => b.textContent)'), ['项目终端', '任务输出', '项目文件', 'Git', '工作流']);
  assert(await page(drawer + '.scrollHeight <= ' + drawer + '.clientHeight && !document.querySelector(".tools-drawer .tool-controls, .tools-wide-toggle")'));
  for (const name of ['项目文件', 'Git', '工作流', '项目终端', '任务输出']) {
    await page('Array.from(' + choices + '.children).find(b => b.textContent === "' + name + '").click()');
    await untilPage(page, choices + '?.querySelector("[aria-pressed=true]")?.textContent === "' + name + '"');
    assert(await page(choices + '.scrollWidth <= ' + choices + '.clientWidth'));
    assert(await page(drawer + '.offsetHeight === document.querySelector(".chat-main").offsetHeight'));
    if (name === '工作流') assert(await page('!!document.querySelector(".workflow-drawer-body")'));
  }
  const canExpand = await page('document.querySelector(".tools-wide-toggle").offsetWidth > 0');
  if (canExpand) await page('document.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, drawer + '.offsetWidth === document.querySelector(".workspace").clientWidth');
  if (canExpand) await page('document.querySelector(".tools-wide-toggle").click()');
  await page(toggle + '.click()');
  await untilPage(page, '!' + drawer);
  await page(toggle + '.click()');
  await untilPage(page, drawer + '?.dataset.choosing === "true"');
  await page('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}))');
  await untilPage(page, '!' + drawer + ' && document.activeElement === ' + toggle);
  await page(toggle + '.click()');
  await untilPage(page, drawer + '?.dataset.choosing === "true"');
  await page('document.querySelector(".chat-main").dispatchEvent(new PointerEvent("pointerdown", {bubbles:true}))');
  await untilPage(page, '!' + drawer);
}

async function verifyPhonePresentation(phone, page) {
  const main = 'document.querySelector(".workspace")';
  const nav = 'document.querySelector(".rail")';
  const draft = await page('document.querySelector(".composer textarea").value');
  const scroll = 'document.querySelector(".chat-scroll")';
  await page(scroll + '.scrollTop = 0');
  await page('document.querySelector("button[aria-label=阅读模式]").click()');
  await untilPage(page, main + '?.dataset.reading === "true"');
  assert.equal(await page('document.querySelector(".composer").getClientRects().length'), 0);
  assert.equal(await page(nav + '.getClientRects().length'), 0);
  assert.equal(await page('document.activeElement?.textContent'), '退出阅读');
  await page('document.querySelector(".mobile-reading-bar button").click()');
  await untilPage(page, '!' + main + '?.dataset.reading');
  assert.equal(await page('document.querySelector(".composer textarea").value'), draft);
  assert.equal(await page('document.activeElement?.getAttribute("aria-label")'), '阅读模式');

  const landscapeButton = 'document.querySelector(".rail > .rail-landscape")';
  assert(await page(landscapeButton + ' === ' + nav + '.lastElementChild'));
  assert(await page('!' + main + '.querySelector(".titlebar .rail-landscape")'));
  await untilPage(page, landscapeButton + '.querySelector("img").naturalWidth === 24');
  const phoneIcon = await page(landscapeButton + '.querySelector("img").src');
  const icon = decodeURIComponent(phoneIcon.slice(phoneIcon.indexOf(',') + 1));
  const legacyIcon = require('node:fs').readFileSync(require('node:path').join(__dirname, 'icons', 'device-mobile.svg'), 'utf8');
  const svgPaths = text => [...text.matchAll(/<path d=["']([^"']+)["']/g)].map(match => match[1]);
  assert.deepEqual(svgPaths(icon), svgPaths(legacyIcon));
  assert.equal(await page('getComputedStyle(' + landscapeButton + '.querySelector("img")).transform'), 'matrix(0, 1, -1, 0, 0, 0)');
  await verifyMobileTools(page);

  // Exercise the simulated branch used when the device cannot lock rotation.
  await page('(() => { Object.defineProperty(screen.orientation, "lock", { configurable: true, value: undefined }); })()');
  await page(landscapeButton + '.click()');
  await untilPage(page, 'document.body.classList.contains("mobile-force-landscape")');
  const rotated = await page('[' + main + '.clientWidth, ' + main + '.clientHeight, document.body.clientWidth, document.body.clientHeight]');
  assert(rotated[0] > rotated[1], 'expected wide landscape layout, got ' + rotated.join('×'));
  assert.equal(await page(landscapeButton + '.getAttribute("aria-pressed")'), 'true');
  assert.equal(await page('getComputedStyle(' + landscapeButton + '.querySelector("img")).transform'), 'none');
  await verifyMobileTools(page);
  await page(landscapeButton + '.click()');
  await untilPage(page, '!document.body.classList.contains("mobile-force-landscape")');
  await untilPage(page, '!!document.querySelector(".mobile-tools-slot button")');

  // Physical viewport rotation should use the same picker without the fallback class.
  phone.setContentSize(844, 390);
  await untilPage(page, 'innerWidth === 844 && matchMedia("(orientation: landscape)").matches');
  await verifyMobileTools(page);
  phone.setContentSize(568, 320);
  await untilPage(page, 'innerWidth === 568');
  await verifyMobileTools(page);
  await page('document.querySelector(".mobile-tools-slot button").click()');
  await untilPage(page, '!!document.querySelector(".tools-drawer[data-choosing]")');

  phone.setContentSize(320, 700);
  await untilPage(page, 'innerWidth === 320 && !!document.querySelector(".tools-drawer[data-choosing]")');
  await page('document.querySelector(".mobile-tools-slot button").click()');
  await verifyMobileTools(page);
  assert(await page(main + '.scrollWidth <= 320'));
  assert(await page('document.querySelector(".composer-send").getBoundingClientRect().right <= 320'));
  await verifyUserMessageActions(page, '.reading-column .message-user:has(footer > button + button)');
  const keyboardMock = '(() => { document.querySelector(".composer textarea").focus(); ' +
    'Object.defineProperty(window.visualViewport, "height", { configurable: true, value: 430 }); ' +
    'window.visualViewport.dispatchEvent(new Event("resize")); })()';
  await page(keyboardMock);
  await untilPage(page, 'document.documentElement.hasAttribute("data-mobile-keyboard")');
  assert(await page(main + '.clientHeight <= 430'));
  assert.equal(await page(nav + '.getClientRects().length'), 0);
  assert(await page('document.querySelector(".composer-send").getBoundingClientRect().bottom <= 430'));
  await page('delete window.visualViewport.height; document.activeElement.blur(); window.visualViewport.dispatchEvent(new Event("resize"))');
  await untilPage(page, '!document.documentElement.hasAttribute("data-mobile-keyboard")');
  phone.setContentSize(390, 844);
  await untilPage(page, 'innerWidth === 390');

  await page('document.querySelector(".mobile-tools-slot button").click()');
  await page('[...document.querySelectorAll(".mobile-tools button")].find(b => b.textContent === "项目终端").click()');
  await untilPage(page, '!!document.querySelector(".tools-drawer")');
  const project = await page('window.desk.snapshot().then(value => value.projects.find(item => item.name === "幻想乡 ARPG").id)');
  const term = await page('window.desk["terminal-open"](' + JSON.stringify(project) + ', 0)');
  try {
    // Select only the disposable terminal created for this test. The initial
    // contents can contain echoed input, so wait for a second occurrence.
    await untilPage(page, 'Boolean(document.querySelector(".mobile-terminal-keys button[aria-label=回车]:enabled"))');
    const payload = 'echo MOBILE_TOUCH_KEY_FIXTURE';
    await page('window.desk["terminal-input"](' + JSON.stringify(term) + ',' + JSON.stringify(payload) + ')');
    await page('document.querySelector(".mobile-terminal-keys button[aria-label=回车]").click()');
    await untilPage(page, '(document.querySelector(".tools-drawer .xterm-rows")?.textContent.match(/MOBILE_TOUCH_KEY_FIXTURE/g) || []).length >= 2');
  } finally {
    await page('window.desk["terminal-close"](' + JSON.stringify(term) + ')');
  }
  await page('document.querySelector(".mobile-tools-slot button[aria-label=收起工具面板]").click()');
  await untilPage(page, '!document.querySelector(".tools-drawer")');
}

async function verifyProjectTools(page, sourceChat, otherChat) {
  const project = '.title-project-picker select';
  const drawer = 'document.querySelector(".tools-drawer")';
  const switchTo = async chat => {
    await fieldValue(page, project, chat.projectId);
    await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === ' + JSON.stringify(chat.name));
  };
  const wide = 'document.querySelector(".tools-wrapper").dataset.wide';
  const width = 'document.querySelector(".drawer-resize").ariaValueNow';
  const action = '[...document.querySelectorAll(".reading-column .message-assistant footer button")].find(button => button.textContent === "任务输出")';
  await untilPage(page, 'Boolean(' + action + ')');
  await page(action + '.click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "任务输出"');
  const initialWidth = await page(width);
  await page('document.querySelector(".drawer-resize").dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowLeft", bubbles:true}))');
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  await untilPage(page, 'Boolean(document.querySelector(".tools-wrapper[data-wide=true]"))');
  await switchTo(otherChat);
  assert(await page('!' + drawer));
  assert.equal(await page('getComputedStyle(document.querySelector(".chat-main")).visibility'), 'visible');
  await page('document.querySelector(".tools-buttons button[aria-label=展开工具面板]").click()');
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "项目终端"');
  assert.equal(await page(width), initialWidth);
  assert.equal(await page(wide), 'false');
  await switchTo(sourceChat);
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "任务输出"');
  assert.equal(await page(wide), 'true');
  await page(drawer + '.querySelector(".tools-wide-toggle").click()');
  assert.equal(Number(await page(width)), Number(initialWidth) + 20);
  await page('document.querySelector(".tools-buttons button[aria-label=收起工具面板]").click()');
  await switchTo(otherChat);
  await untilPage(page, drawer + '?.querySelector("h2")?.textContent === "项目终端"');
  assert.equal(await page(wide), 'false');
  await page('document.querySelector(".tools-buttons button[aria-label=收起工具面板]").click()');
  await switchTo(sourceChat);
  await untilPage(page, '!' + drawer);
}

async function verifyProjectUnread(page, store, emit, sourceChat, unreadChat, mobile = false) {
  const scope = mobile ? '.drawer-project-picker' : '.title-project-picker';
  const select = scope + ' select';
  const badge = 'document.querySelector("' + scope + ' .project-unread-dot")';
  const label = '跨项目检索验证';
  const option = id => 'Array.from(document.querySelector("' + select + '").options).find(o => o.value === ' + JSON.stringify(id) + ')';
  if (mobile) {
    await page('document.querySelector(".mobile-tools-slot button").click()');
    await page('[...document.querySelectorAll(".mobile-tools button")].find(b => b.textContent === "项目文件").click()');
    await untilPage(page, 'document.querySelector(".mobile-tools [aria-pressed=true]")?.textContent === "项目文件"');
    await page('document.querySelector(".mobile-sidebar-toggle[aria-expanded=false]").click()');
  }
  assert.equal(await page('Boolean(' + badge + ')'), false);
  unreadChat.unread = true;
  store.save();
  emit();
  await untilPage(page, badge + '?.getBoundingClientRect().width > 0');
  assert.equal(await page(badge + '.getAttribute("aria-label")'), '新回复：' + label);
  assert.equal(await page(option(unreadChat.projectId) + '.textContent'), '● ' + label);
  assert(!((await page(option(sourceChat.projectId) + '.textContent')).startsWith('● ')));
  await fieldValue(page, select, unreadChat.projectId);
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "跨项目检索对话"');
  assert(await page('!document.querySelector(".tools-drawer")'));
  // The desktop test previously jumped to a historical search result; return to the latest messages before checking read state.
  const latest = 'Array.from(document.querySelectorAll(".reading-column .history-more")).find(b => b.textContent === "回到最新")';
  if (await page('Boolean(' + latest + ')')) {
    await untilPage(page, latest + '?.disabled === false');
    await page(latest + '.click()');
  }
  await untilPage(page, 'window.desk.snapshot().then(value => !value.chats.find(c => c.id === ' + JSON.stringify(unreadChat.id) + ').unread)');
  if (mobile) {
    assert.equal(await page('document.querySelector(".projects").offsetWidth'), 0);
    await page('document.querySelector(".mobile-sidebar-toggle[aria-expanded=false]").click()');
  }
  await fieldValue(page, select, sourceChat.projectId);
  await untilPage(page, 'document.querySelector(".title-chat h1")?.textContent === "项目讨论组"');
  await untilPage(page, '!' + badge + ' && ' + option(unreadChat.projectId) + '?.textContent === ' + JSON.stringify(label));
  if (mobile) {
    assert.equal(await page('document.querySelector(".projects").offsetWidth'), 0);
    await untilPage(page, 'document.querySelector(".mobile-tools [aria-pressed=true]")?.textContent === "项目文件"');
    await page('document.querySelector(".mobile-tools-slot button").click()');
  }
}

async function verifyPhoneSidebars(phone, page) {
  const click = selector => page('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const toggle = '.mobile-sidebar-toggle';
  const rail = title => click('.rail button[title="' + title + '"]');
  const closed = 'document.querySelector(".mobile-sidebar-toggle[aria-expanded=false]") && !document.querySelector(".mobile-sidebar-scrim")';
  const panel = 'document.getElementById(document.querySelector(".mobile-sidebar-toggle").getAttribute("aria-controls"))';
  const checkClosed = async () => {
    await untilPage(page, closed);
    assert.equal(await page(panel + '.offsetWidth'), 0);
    assert(await page('!document.querySelector(".workspace [inert]")'));
  };
  const checkOpen = async () => {
    await untilPage(page, '!!document.querySelector(".mobile-sidebar-toggle[aria-expanded=true]")');
    const layout = await page(`(() => {
      const drawer = ${panel};
      const box = drawer.getBoundingClientRect();
      const rail = document.querySelector(".rail").getBoundingClientRect();
      const content = document.querySelector(".management-main") || document.querySelector(".chat-main");
      return { left: box.left, width: box.width, viewport: innerWidth, bottom: box.bottom, rail: rail.top,
        overflow: drawer.scrollWidth - drawer.clientWidth, inert: content.inert,
        contentOverflow: content.scrollWidth - content.clientWidth,
        visible: drawer.contains(document.elementFromPoint(10, box.top + 10)),
        backdrop: document.elementFromPoint(innerWidth - 8, box.top + 8).matches(".mobile-sidebar-scrim"),
        nav: !!document.elementFromPoint(8, rail.top + 8).closest(".rail") };
    })()`);
    assert(layout.left === 0 && layout.width > 200 && layout.width < layout.viewport && layout.bottom <= layout.rail &&
      !layout.overflow && !layout.contentOverflow && layout.visible && layout.inert && layout.backdrop && layout.nav,
      JSON.stringify(layout));
  };

  await checkClosed();
  await click(toggle);
  await checkOpen();
  await click('.chat-list button[aria-current=true]');
  await checkClosed();
  phone.setContentSize(320, 700);
  await untilPage(page, 'innerWidth === 320');
  for (const title of ['角色', '技能', '位置', '设置']) {
    await rail(title);
    await untilPage(page, 'document.querySelector(".management-list")?.ariaLabel === ' + JSON.stringify(title));
    await checkClosed();
    assert(await page('document.querySelector(".management-main").offsetWidth === innerWidth'));
    await click(toggle);
    await checkOpen();
    assert(await page('document.querySelector(".management-main").offsetWidth === innerWidth'));
    if (title === '角色') {
      await require('./role-folders-smoke.cjs').verify(page, untilPage, fieldValue, false);
      await fieldValue(page, '.management-list-search input', 'missing-role-fixture');
      assert.equal(await page('document.querySelectorAll(".management-list li").length'), 0);
      await checkOpen();
      await fieldValue(page, '.management-list-search input', '');
      await click('.management-list header button');
      await checkClosed();
      await untilPage(page, '!!document.querySelector("#priority-new")');
      await click(toggle);
    }
    await click('.management-list li button');
    await checkClosed();
  }
  await rail('设置');
  await checkOpen();
  await click('.management-list li:nth-child(2) button');
  await checkClosed();
  assert.equal(await page('document.querySelector(".management-main h2").textContent'), '通知设置');
  phone.setContentSize(844, 390);
  await untilPage(page, 'innerWidth === 844');
  await click(toggle);
  await checkOpen();
  await click('.mobile-sidebar-scrim');
  await checkClosed();
  await click(toggle);
  await rail('位置');
  await checkClosed();
  await click(toggle);
  await click('.management-list header button');
  await checkClosed();
  await fieldValue(page, '.management-main input[name=name]', 'Unsaved location');
  await click(toggle);
  await page('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))');
  await checkClosed();
  assert(await page('document.activeElement.matches(".mobile-sidebar-toggle")'));
  assert.equal(await page('document.querySelector(".management-main input[name=name]").value'), 'Unsaved location');
  await rail('项目');
  await checkClosed();
  await click(toggle);
  await checkOpen();
  const lastChat = 'document.querySelector(".chat-list li:last-child button")';
  await page(lastChat + '.scrollIntoView({block:"center"})');
  assert(await page(lastChat + '.getBoundingClientRect().bottom <= document.querySelector(".rail").getBoundingClientRect().top'));
  await click(toggle);
  await checkClosed();
  phone.setContentSize(390, 844);
  await untilPage(page, 'innerWidth === 390');
}

async function verifyLegacyPhoneSidebars(phone, page, chat, crossChat) {
  const click = selector => page('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const tab = name => click('.rail [data-page=' + name + ']');
  const toggle = '#main > section:not([hidden]) .mobile-sidebar-toggle';
  const check = async open => {
    await untilPage(page, '!!document.querySelector("' + toggle + '[aria-expanded=' + open + ']")');
    const layout = await page(`(() => {
      const main = document.querySelector('#main');
      const drawer = document.querySelector('#mobile-sidebar');
      const box = drawer.getBoundingClientRect();
      const rail = document.querySelector('.rail').getBoundingClientRect();
      const tabs = [...document.querySelectorAll('.rail > button:not([hidden])')];
      const hit = (x, y) => document.elementFromPoint(x, y);
      return {
        width: main.offsetWidth, viewport: innerWidth, inert: main.inert, drawer: box.width,
        aligned: box.bottom === rail.top && box.left === 0 && drawer.scrollWidth === drawer.clientWidth,
        backdrop: hit(innerWidth - 8, 20)?.id === 'mobile-backdrop',
        tabs: document.querySelector('#memory-center-open')?.hidden && tabs.length === 6 &&
          Math.abs(rail.bottom - innerHeight) < 1 && tabs.every(button => {
            const rect = button.getBoundingClientRect();
            return rect.width >= 44 && rect.height >= 44 && button.contains(hit(rect.x + 20, rect.y + 20));
          })
      };
    })()`);
    assert(layout.width === layout.viewport && layout.tabs && layout.inert === open && layout.backdrop === open &&
      (open ? layout.aligned && layout.drawer > 200 : !layout.drawer), JSON.stringify(layout));
  };
  await check(false);
  await click(toggle);
  await check(true);
  await click('[data-filter=group]');
  await check(true);
  await click('[data-filter=all]');
  await click('[data-chat].active');
  await check(false);
  assert(await page('document.querySelector("#toast").hidden'));
  await click('#tool-files');
  await untilPage(page, '!document.querySelector("#tools-panel").hidden');
  for (const target of [crossChat, chat]) {
    await tab('projects');
    await check(true);
    await fieldValue(page, '#project-select', target.projectId);
    await check(false);
    await untilPage(page, 'document.querySelector("#sidebar-list .active")?.dataset.chat === ' + JSON.stringify(target.id));
    assert.equal(await page('document.querySelector("#tools-panel").hidden'), target === crossChat);
  }
  assert(await page('!document.querySelector("#file-tools").hidden'));
  await click('#tools-close');
  phone.setContentSize(320, 700);
  await untilPage(page, 'innerWidth === 320');
  for (const [name, item] of [['roles', '[data-role]'], ['skills', '[data-skill]'],
    ['locations', '[data-location]'], ['settings', '[data-settings-section=messages]']]) {
    await tab(name);
    await check(false);
    await click(toggle);
    await check(true);
    if (name === 'roles') {
      await require('./role-folders-smoke.cjs').verify(page, untilPage, fieldValue, true);
      await fieldValue(page, '#search', 'missing-role-fixture');
      await check(true);
      await fieldValue(page, '#search', '');
      await click('#role-priorities-open');
      await check(false);
      await click(toggle);
    }
    await click('#sidebar-list ' + item);
    await check(false);
  }
  assert(await page('!!document.querySelector("#message-settings-form")'));
  await tab('settings');
  await check(true);
  await tab('locations');
  await check(false);
  await click(toggle);
  await click('#entry-new');
  await check(false);
  await fieldValue(page, '#l-name', 'Unsaved location');
  await tab('locations');
  await check(true);
  await tab('locations');
  await check(false);
  await click(toggle);
  await page('document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", cancelable:true}))');
  await check(false);
  assert(await page('document.activeElement.matches(".mobile-sidebar-toggle") && document.querySelector("#l-name").value === "Unsaved location"'));
  await tab('projects');
  await click(toggle);
  await check(true);
  await click('#mobile-sidebar-close');
  await check(false);
  assert(await page('document.querySelector("#send-options").getBoundingClientRect().right <= innerWidth'));
  phone.setContentSize(844, 390);
  await untilPage(page, 'innerWidth === 844');
  await click(toggle);
  await check(true);
  const last = 'document.querySelector("#sidebar-list [data-chat]:last-child")';
  await page(last + '.scrollIntoView({block:"center"})');
  assert(await page(last + '.getBoundingClientRect().bottom <= document.querySelector(".rail").getBoundingClientRect().top'));
  await click('#mobile-backdrop');
  await check(false);
  phone.setContentSize(916, 412);
  await untilPage(page, 'innerWidth === 916');
  await click(toggle);
  await check(true);
  await tab('projects');
  await check(false);
  await click(toggle);
  phone.setContentSize(1050, 700);
  await untilPage(page, 'innerWidth === 1050 && !document.body.classList.contains("mobile-compact")');
  assert(await page('!document.querySelector("#main").inert && !document.querySelector("#mobile-backdrop").offsetWidth && document.querySelector(".sidebar").offsetWidth > 0'));
  phone.setContentSize(390, 844);
  await untilPage(page, 'innerWidth === 390 && document.body.classList.contains("mobile-compact")');
  await check(false);
}

async function verifyPhoneSend(page, bridge, store, emit, chat, legacy = false) {
  const input = legacy ? '#input' : '.composer textarea';
  const submit = () => page(legacy ? 'document.querySelector("#send").click()' : 'document.querySelector(".composer-send").click()');
  const field = 'document.querySelector("' + input + '")';
  const previous = { inputQueue: chat.inputQueue, queuePaused: chat.queuePaused, draft: chat.draft };
  const handler = bridge.handlers.get('send');
  const send = handler.fn;
  let release;
  const response = new Promise(resolve => { release = resolve; });
  // A paused, non-empty queue exercises real phone RPC and draft consumption without starting an agent.
  chat.inputQueue = [{ id: 'hold', state: 'pending', value: { text: 'Hold queue', files: [], roleIds: chat.roleIds } }];
  chat.queuePaused = true;
  handler.fn = async value => {
    if (value.text === 'Rejected fixture') throw new Error('The input queue is full (20 messages). Remove an entry before sending.');
    assert(value.chatId === chat.id && chat.queuePaused && chat.inputQueue.length);
    const result = send(value);
    await response;
    return result;
  };
  try {
    emit();
    await fieldValue(page, input, 'Rejected fixture');
    await submit();
    await untilPage(page, legacy ? 'document.querySelector("#toast").textContent.includes("待发送队列已满")' :
      '!!document.querySelector(".composer [role=alert]")');
    assert.equal(await page(field + '.value'), 'Rejected fixture');
    await fieldValue(page, input, 'Phone send fixture');
    await submit();
    await untilPage(page, 'document.querySelector(".composer .queue, #input-queue")?.textContent.includes("Phone send fixture")');
    assert.equal(chat.draft, '');
    assert.equal(await page(field + '.value'), '', 'Accepted text remained visible while awaiting the phone response');
    const selectChat = async index => {
      if (legacy) return page('document.querySelectorAll("[data-chat]")[' + index + '].click()');
      await page('document.querySelector(".mobile-sidebar-toggle").click()');
      await page('document.querySelectorAll(".chat-list button")[' + index + '].click()');
    };
    await selectChat(1);
    await untilPage(page, '!' + field + '.readOnly');
    await selectChat(0);
    await untilPage(page, field + '.readOnly && ' + field + '.value === ""');
    await submit();
    release();
    await untilPage(page, '!' + field + '.readOnly');
    assert.equal(await page(field + '.value'), '');
    assert.equal(chat.inputQueue.length, 2);
    if (legacy) return;

    await page(`window.SpeechRecognition = class {
      start() {
        window.testRecognition = this;
        this.onstart();
        this.onresult({ results: [{ isFinal: true, 0: { transcript: 'Voice fixture' } }] });
      }
      stop() {}
    }; document.querySelector(".voice-input-btn").click()`);
    await untilPage(page, field + '.value === "Voice fixture"');
    await submit();
    await untilPage(page, '!' + field + '.readOnly && ' + field + '.value === ""');
    await fieldValue(page, input, 'Next draft');
    await page('window.testRecognition.onend?.()');
    await page('window.saveDraftNow()');
    assert.equal(await page(field + '.value'), 'Next draft');
    assert.equal(chat.draft, 'Next draft');
    assert.equal(chat.inputQueue.length, 3);
  } finally {
    release();
    handler.fn = send;
    Object.assign(chat, previous);
    store.save();
    emit();
  }
}

async function verifyMobileSwipeEscape(page, legacy) {
  const swipe = (selector, [x, y], [endX, endY]) => page('(' + ((selector, x, y, endX, endY) => {
    const node = document.querySelector(selector);
    const touch = (clientX, clientY) => new Touch({ identifier: 1, target: node, clientX, clientY });
    const send = (type, changedTouch) => node.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [changedTouch], changedTouches: [changedTouch],
    }));
    send('touchstart', touch(x, y));
    send('touchmove', touch(endX, endY));
    send('touchend', touch(endX, endY));
  }).toString() + ')(' + JSON.stringify([selector, x, y, endX, endY]).slice(1, -1) + ')');
  const before = await page('[location.href, history.length]');
  assert.equal(await page('getComputedStyle(document.documentElement).overscrollBehaviorX'), 'none');
  await page('(' + (() => {
    const modal = document.createElement('dialog');
    modal.id = 'swipe-escape-fixture';
    const input = document.createElement('input');
    input.value = 'untouched';
    modal.append(input);
    document.body.append(modal);
    modal.showModal();
    modal.addEventListener('cancel', event => event.preventDefault(), { once: true });
  }).toString() + ')()');
  const dialog = '#swipe-escape-fixture';
  const opened = 'document.querySelector("#swipe-escape-fixture").open';
  await swipe(dialog, [220, 120], [218, 250]);  // Vertical scrolling is not Escape.
  assert.equal(await page(opened), true);
  await swipe(dialog, [382, 140], [170, 140]);  // The browser owns a screen-edge swipe.
  assert.equal(await page(opened), true);
  await swipe(dialog + ' input', [220, 140], [120, 140]);
  assert.equal(await page(opened), true);
  await swipe(dialog, [220, 140], [120, 140]);
  assert.equal(await page(opened), true, 'a dialog must be able to prevent cancellation');
  await swipe(dialog, [220, 140], [120, 140]);
  await untilPage(page, '!' + opened);
  await page('document.querySelector("#swipe-escape-fixture").remove()');
  await page('(' + (() => {
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    terminal.id = 'swipe-terminal-fixture';
    const input = document.createElement('textarea');
    input.addEventListener('keydown', () => terminal.dataset.receivedKey = 'true');
    terminal.append(input);
    document.body.append(terminal);
    input.focus();
  }).toString() + ')()');
  assert(await page('document.activeElement.closest("#swipe-terminal-fixture") !== null'));
  await swipe('body', [220, 140], [120, 140]);
  assert(await page('document.getElementById("swipe-terminal-fixture").dataset.receivedKey !== "true"'));
  await page('document.getElementById("swipe-terminal-fixture").remove()');

  if (legacy) {
    await page('document.querySelector(".chat-header button[aria-label=打开菜单]").click()');
    assert(await page('document.body.classList.contains("mobile-drawer-open")'));
    await swipe('#sidebar-list', [220, 140], [120, 140]);
    await untilPage(page, '!document.body.classList.contains("mobile-drawer-open")');
  } else {
    await page('document.querySelector(".mobile-sidebar-toggle").click()');
    await untilPage(page, '!!document.querySelector(".mobile-sidebar-toggle[aria-expanded=true]")');
    await swipe('.mobile-sidebar-scrim', [295, 140], [190, 140]);
    await untilPage(page, '!!document.querySelector(".mobile-sidebar-toggle[aria-expanded=false]")');
  }
  assert.deepEqual(await page('[location.href, history.length]'), before, 'an app swipe must not navigate browser history');
}

async function verifyPhoneExpiry(bridge, mode, desktop) {
  const { BrowserWindow } = require('electron');
  const { port } = await bridge.start({ port: 0, bindHost: '127.0.0.1', persist: false });
  const { id, key } = bridge.createDeviceKey({ name: 'Fixture Phone', days: 1 });
  const phone = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, partition: 'phone-expiry-smoke',
  } });
  const page = expression => phone.webContents.executeJavaScript(expression);
  const url = `http://127.0.0.1:${port}/workbench/?ui=${mode}`;
  const close = 'document.querySelector(\'[aria-label="关闭本次到期提醒"]\')';
  const shown = `Boolean(${close}?.getClientRects().length)`;
  try {
    await untilPage(desktop, shown);
    await phone.loadURL(url);
    await untilPage(page, 'Boolean(document.querySelector("#mobile-pair-input"))');
    await page(`document.querySelector('#mobile-pair-input').value = ${JSON.stringify(key)};
      document.querySelector('#mobile-pair-form').requestSubmit()`);
    await untilPage(page, shown);
    await page(`${close}.click()`);
    await untilPage(page, `!${shown}`);
    await untilPage(desktop, `!${shown}`);
    await phone.loadURL(url);
    await untilPage(page, mode === 'v2' ? 'Boolean(document.querySelector(".reading-column"))'
      : 'Boolean(document.querySelector("#sidebar-list")?.children.length)');
    assert.equal(await page(shown), false);

    bridge.renewDeviceKey(id, 1);
    await untilPage(desktop, shown);
    await untilPage(page, shown);
    await desktop(`${close}.click()`);
    await untilPage(desktop, `!${shown}`);
    await untilPage(page, `!${shown}`);
  } finally {
    phone.destroy();
    await bridge.stop({ persist: false });
  }
}

async function verifyPhone(bridge, store, emit, chat, crossChat) {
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
    await verifyMobileSwipeEscape(page, false);
    await require('./reply-video-smoke.cjs').verify(page, bridge, store, emit, chat);
    await verifyMessageCache(page);
    await verifyCacheExpiry(page, store, emit, chat, false);
    await verifyPersistentMode(page, store, emit, chat);
    await verifyQuickDefaultReplies(page, store, emit, chat);
    await verifyMobileRoleSettings(page, store, chat, phone, emit);
    await verifyPhonePresentation(phone, page);
    await verifyWorkflowEntry(page, true);
    await verifyProjectSettings(page, true);
    await verifyProjectUnread(page, store, emit, chat, crossChat, true);
    await verifyPhoneSidebars(phone, page);
    assert.equal(await page('Boolean(document.querySelector(".rail .rail-phone"))'), false);
    await verifyRolePersona(page, false);
    await verifyPhoneSend(page, bridge, store, emit, chat);
    await page('document.querySelector(".app-menu-trigger").click()');
    await untilPage(page, '[...document.querySelectorAll("button")].some(b => b.textContent.includes("切换到旧版界面"))');
    await page('[...document.querySelectorAll("button")].find(b => b.textContent.includes("切换到旧版界面")).click()');
    await untilPage(page, 'new URL(location.href).searchParams.get("ui") === "legacy" && Boolean(document.querySelector("[data-page=settings]"))');
    await untilPage(page, 'Array.from(document.querySelectorAll("[data-chat]")).some(b => b.textContent.includes("项目讨论组"))');
    assert.equal(await page('!!document.querySelector("#mobile-pair-input") && !document.querySelector("#mobile-auth-screen").hidden'), false);
    await verifyMobileSwipeEscape(page, true);
    await verifyLegacyPhoneSidebars(phone, page, chat, crossChat);
    await require('./reply-video-smoke.cjs').verify(page, bridge, store, emit, chat);
    await verifyCacheExpiry(page, store, emit, chat, true);
    await verifyQuickDefaultReplies(page, store, emit, chat);
    await verifyPersistentMode(page, store, emit, chat);
    await verifyPhoneSend(page, bridge, store, emit, chat, true);
  } finally {
    phone.destroy();
    await bridge.stop({ persist: false });
  }
}

async function verifyQuickDefaultReplies(page, store, emit, chat) {
  const selector = 'select[aria-label="默认回复角色"]';
  const node = 'document.querySelector(' + JSON.stringify(selector) + ')';
  const initial = [...(chat.defaultReplyRoleIds || [])];
  const beforeOrder = [...chat.roleIds];
  const members = chat.roleIds.slice(0, 2);
  const legacy = await page('!!document.getElementById("quick-model")');
  const previousSessions = chat.nativeSessions;
  const previousDiscussion = chat.lastDiscussion;
  assert.equal(members.length, 2);
  try {
    if (legacy) chat.lastDiscussion = { state: 'answered', rounds: 1, maxRounds: 1 };
    if (legacy) chat.nativeSessions = { ...previousSessions, [members[1]]: {
      cacheWindow: { model: '', estimatedTtlMinutes: 5, estimatedExpiresAt: Date.now() + 280000 },
    } };
    store.saveChatDefaultReplies(chat.id, members);
    emit();
    await untilPage(page, node + '?.value === "__multiple__" && ' + node + '.getBoundingClientRect().width > 0');
    if (legacy) assert(await page('document.getElementById("quick-cache").hidden'));
    const draft = await page('document.querySelector(".composer textarea").value');
    await fieldValue(page, selector, members[1]);
    await untilPage(page, 'window.desk.snapshot().then(s => s.chats.find(c => c.id === ' +
      JSON.stringify(chat.id) + ')?.defaultReplyRoleIds.join(",") === ' + JSON.stringify(members[1]) + ')');
    await untilPage(page, node + '?.value === ' + JSON.stringify(members[1]) + ' && !' + node + '.disabled');
    if (legacy) {
      await untilPage(page, 'document.querySelector("#quick-cache:not([hidden])")?.textContent === "5分"');
      assert(await page(`(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const status = box('#discussion-result'), model = box('#quick-model');
        if (window.desk.isMobileWeb) return !model.width && box('.mobile-chat-model').width > 0 &&
          box('#quick-cache').right <= box('#expand-input').left && box('#expand-input').right <= innerWidth;
        return status.width && model.width && status.right <= model.left && status.top < model.bottom &&
          model.top < status.bottom && box('#expand-input').right <= box('#composer').right;
      })()`), 'Model controls should fit the current chat layout');
      await fieldValue(page, selector, members[0]);
      await untilPage(page, 'document.getElementById("quick-cache").hidden && !' + node + '.disabled');
      if (await page('window.desk.isMobileWeb')) {
        const name = store.get('roles', members[0]).name;
        assert(await page('document.querySelector(".mobile-chat-model").ariaLabel.startsWith(' + JSON.stringify(name) + ')'));
      }
    }
    assert.equal(await page('document.querySelector(".composer textarea").value'), draft);
    assert.deepEqual(chat.roleIds, beforeOrder);
    await fieldValue(page, selector, '');
    await untilPage(page, 'window.desk.snapshot().then(s => s.chats.find(c => c.id === ' +
      JSON.stringify(chat.id) + ')?.defaultReplyRoleIds.length === 0)');
  } finally {
    if (legacy) chat.nativeSessions = previousSessions;
    if (legacy) chat.lastDiscussion = previousDiscussion;
    store.saveChatDefaultReplies(chat.id, initial);
    emit();
  }
}

async function verifyV2ParityRegressions(page, store, emit, chat) {
  // 1. file:// and Windows drive path links render as clickable buttons + quote button
  const linkMsg = store.message(chat.id, {
    kind: 'assistant', roleId: chat.roleIds[0], roleName: 'Fixture', status: 'complete',
    text: 'Check [README](file:///D:/tools/ai-team/README.md) and [Docs](D:/tools/ai-team/docs).',
  });
  emit();
  const row = 'document.querySelector(' + JSON.stringify('[data-message-id="' + linkMsg.id + '"]') + ')';
  await untilPage(page, row + '?.querySelectorAll("button.markdown-link").length === 2');
  assert(await page(row + '.querySelectorAll("button.path-quote-btn").length === 2'));

  // 2. Clicking assistant avatar opens per-chat role settings (works on mobile too)
  await page(row + '.querySelector("button.message-avatar-btn").click()');
  await untilPage(page, 'document.querySelector("dialog[aria-label=本对话角色设置][open]") !== null');
  await page('document.querySelector("dialog[open] button[aria-label=关闭弹窗]").click()');
  await untilPage(page, '!document.querySelector("dialog[aria-label=本对话角色设置]")');

  // 3. Ctrl+F opens message search dialog
  await page('document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }))');
  await untilPage(page, 'document.querySelector("dialog[aria-label=搜索消息][open]") !== null');
  await page('document.querySelector("dialog[open] button[aria-label=关闭弹窗]").click()');
  await untilPage(page, '!document.querySelector("dialog[aria-label=搜索消息]")');

  // 4. Discussion rounds persist via chat-discussion and hide in independent mode
  await fieldValue(page, '.composer-group input[aria-label=讨论轮数上限]', '3');
  await untilPage(page, 'window.desk.snapshot().then(s => s.chats.find(c => c.id === ' + JSON.stringify(chat.id) + ')?.maxRounds === 3)');
  await fieldValue(page, '.composer-group select[aria-label=群聊上下文传递]', 'independent');
  await untilPage(page, '!document.querySelector(".composer-group .round-limit")');
  await fieldValue(page, '.composer-group select[aria-label=群聊上下文传递]', 'relay');
  await untilPage(page, 'Boolean(document.querySelector(".composer-group .round-limit"))');
  await fieldValue(page, '.composer-group input[aria-label=讨论轮数上限]', '1');
  await untilPage(page, 'window.desk.snapshot().then(s => s.chats.find(c => c.id === ' + JSON.stringify(chat.id) + ')?.maxRounds === 1)');

  // 5. Global AI Invites setting in GeneralSettings & PhoneSettings without duplicate public checkbox
  await page('document.querySelector(".rail button[title=设置]").click()');
  await untilPage(page, 'Boolean(document.querySelector(".management-editor select[name=inviteAllowed]"))');
  await fieldValue(page, '.management-editor select[name=inviteAllowed]', 'true');
  await fieldValue(page, '.management-editor select[name=inviteLimit]', '4');
  await page('document.querySelector(".management-editor form button[type=submit]").click()');
  await untilPage(page, 'window.desk.snapshot().then(s => s.settings.aiInvites?.allowed === true && s.settings.aiInvites?.limit === 4)');
  await fieldValue(page, '.management-editor select[name=inviteAllowed]', 'false');
  await fieldValue(page, '.management-editor select[name=inviteLimit]', '2');
  await page('document.querySelector(".management-editor form button[type=submit]").click()');
  await untilPage(page, 'window.desk.snapshot().then(s => s.settings.aiInvites?.allowed === false)');
  await page('[...document.querySelectorAll(".management-list button")].find(b => b.textContent === "手机连接").click()');
  await untilPage(page, 'document.querySelector(".management-main h2")?.textContent === "手机连接"');
  assert.equal(await page('Boolean(document.querySelector(".management-main input[type=checkbox][name=public]"))'), false);
  await page('document.querySelector(".rail button[title=项目]").click()');
  await untilPage(page, '!document.querySelector(".project-workspace").hidden');
}

async function verifyAgentUpdates(page, store, emit, cliUpdates, cliLocationScan) {
  const fs = require('node:fs');
  const managedCodex = path.join(store.directory, 'update-center-test-codex.exe');
  const managedKimi = path.join(store.directory, 'update-center-test-kimi.exe');
  fs.writeFileSync(managedCodex, '');
  fs.writeFileSync(managedKimi, '');
  const { roles, settings } = store.state;
  const beforeRoles = roles.slice();
  const beforeSettings = settings.cliUpdates;
  const beforeServices = { local: cliUpdates.local, fetchLocal: cliUpdates.fetchLocal, busyRoles: cliUpdates.busyRoles };
  const oldScan = cliLocationScan.scan;
  const calls = [];
  try {
    store.state.roles = [
      ...beforeRoles.filter(role => !['codex', 'kimi'].includes(role.engine) || role.locationId !== 'local'),
      { id: 'codex-update-fixture', name: 'Codex fixture', engine: 'codex', locationId: 'local', executable: managedCodex, enabled: true },
      { id: 'kimi-update-fixture', name: 'Kimi fixture', engine: 'kimi', locationId: 'local', executable: managedKimi, enabled: false },
    ];
    settings.cliUpdates = { autoCheck: false };
    cliUpdates.fetchLocal = async () => () => { throw new Error('Unexpected network'); };
    cliUpdates.local = Object.fromEntries(Object.entries({ codex: managedCodex, kimi: managedKimi }).map(([id, file]) => [
      id, { managed: () => file, installed: () => '1.0.0', latest: async () => { calls.push(id); return '1.1.0'; } },
    ]));
    cliLocationScan.scan = async () => ({ rows: [] });
    emit();
    await page('document.querySelector(".rail button[title=设置]").click()');
    await untilPage(page, '[...document.querySelectorAll(".management-list button")].some(button => button.textContent === "更新中心")');
    await page('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "更新中心").click()');
    await untilPage(page, 'document.querySelector(".cli-agent-disabled")?.textContent.includes("Kimi Code")');
    const check = JSON.stringify('button[aria-label="检查 Kimi Code 更新"]');
    assert.equal(await page('document.querySelector(' + check + ').disabled'), false);
    const auto = JSON.stringify('[aria-label="Codex CLI 自动更新"]');
    await untilPage(page, 'document.querySelector(' + auto + ')?.getAttribute("aria-checked") === "false"');
    await page('document.querySelector(' + auto + ').click()');
    await untilPage(page, 'window.desk.snapshot().then(s => s.cliUpdates.rows.find(r => r.engine === "codex").autoInstall)');
    await page('[...document.querySelectorAll(".management-main button")].find(button => button.textContent === "检查更新").click()');
    await untilPage(page, 'document.querySelector(".management-main").textContent.includes("1 项已检查")');
    assert.deepEqual(calls, ['codex']);
    await page('document.querySelector(' + check + ').click()');
    await untilPage(page, 'document.querySelector(".cli-agent-disabled").textContent.includes("1.1.0")');
    assert.deepEqual(calls, ['codex', 'kimi']);
    await page('document.querySelector(' + auto + ').click()');
    await untilPage(page, 'window.desk.snapshot().then(s => !s.cliUpdates.rows.find(r => r.engine === "codex").autoInstall)');
    cliUpdates.busyRoles = engine => engine === 'codex' ? ['测试角色'] : [];
    cliUpdates.local.codex.install = async ({ canActivate }) => {
      assert.equal(canActivate(), false);
      throw Object.assign(new Error('Fixture role is busy'), { code: 'CLI_ACTIVATION_DEFERRED' });
    };
    const update = JSON.stringify('button[aria-label="更新 Codex CLI"]');
    await page('(() => { const confirm = window.confirm; try { window.confirm = () => true; document.querySelector(' + update + ').click(); } finally { window.confirm = confirm; } })()');
    await untilPage(page, 'document.querySelector(".management-main").textContent.includes("等待以下角色空闲后自动安装：测试角色")');
    cliUpdates.local.codex.install = async () => {
      throw Object.assign(new Error('Fixture directory lock'), { code: 'CLI_REPLACEMENT_BLOCKED' });
    };
    cliUpdates.busyRoles = beforeServices.busyRoles;
    assert.equal((await cliUpdates.install('codex', { resume: true })).status, 'failed');
    await untilPage(page, 'document.querySelector(".management-main").textContent.includes("安装包已保留")');
  } finally {
    store.state.roles = beforeRoles;
    if (beforeSettings) settings.cliUpdates = beforeSettings;
    else delete settings.cliUpdates;
    store.save();
    Object.assign(cliUpdates, beforeServices);
    cliLocationScan.scan = oldScan;
    emit();
  }
}

async function verifyOverview(page, mode, store, fixture) {
  const legacy = mode === 'legacy';
  const select = legacy ? '#s-workspace-overview' : 'select[name=workspaceOverview]';
  const privacy = legacy ? '#p-overview-private' : 'input[name=overviewPrivate]';
  const element = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = async selector => {
    await untilPage(page, element(selector) + '?.offsetWidth > 0 && !' + element(selector) + '.matches(":disabled")');
    await page(element(selector) + '.click()');
  };
  const projectSettings = async () => {
    await click(legacy ? '#project-edit' : '.title-project-picker button[aria-label=项目设置]');
    await click(legacy ? '#p-tab-collaboration' : '#project-settings-tab-collaboration');
    await untilPage(page, element(privacy) + '?.offsetWidth > 0');
    assert.match(await page(element(privacy) + '.labels[0].innerText'), /设为私有项目/);
    assert.match(await page('document.getElementById(' + element(privacy) + '.getAttribute("aria-describedby")).innerText'), /手动跨项目转交/);
  };
  await untilPage(page, 'window.desk?.snapshot().then(s => s.projects[0].id === ' + JSON.stringify(fixture.project.id) + ')');
  await click(legacy ? '[data-page=settings]' : '.rail button[title=设置]');
  await untilPage(page, element(select) + '?.value === "metadata"');
  assert.deepEqual(await page('Array.from(' + element(select) + '.options, option => option.text)'),
    ['关闭', '项目和会话清单', '清单、已有摘要与目标待办']);
  for (const mode of ['off', 'summary']) {
    await fieldValue(page, select, mode);
    await click(legacy ? '#settings-form button[type=submit]' : '.management-editor form button[type=submit]');
    await untilPage(page, 'window.desk.snapshot().then(s => s.settings.workspaceOverview === ' + JSON.stringify(mode) + ')');
    assert.equal(store.persisted().settings.workspaceOverview, mode);
  }
  await click(legacy ? '[data-page=projects]' : '.rail button[title=项目]');
  await projectSettings();
  assert.equal(await page(element(privacy) + '.checked'), false);
  await click(privacy);
  await click(legacy ? '#dialog-submit' : '.project-settings button[type=submit]');
  await untilPage(page, '!document.querySelector("dialog[open]") && window.desk.snapshot().then(s => s.projects[0].overviewPrivate)');
  assert.equal(store.persisted().projects[0].overviewPrivate, true);
  await projectSettings();
  assert.equal(await page(element(privacy) + '.checked'), true);
  console.log('Workspace overview settings smoke passed (' + mode + ')');
}

async function run(window, { mode, store, emit, phoneBridge, agents, interactiveAgents, accountUsage, modelCatalogs, cliUpdates, cliLocationScan }) {
  const evaluate = expression => window.webContents.executeJavaScript(expression).catch(error => {
    throw new Error('Renderer evaluation failed: ' + expression, { cause: error });
  });
  const until = expression => untilPage(evaluate, expression);
  const stage = process.env.AI_TEAM_UI_TEST_STAGE || '1';
  if (process.argv.includes('--workflow-destination-only')) {
    return verifyWorkflowDestination(evaluate,store,emit,mode);
  }
  if (process.argv.includes('--session-recovery-only')) {
    const { chat } = require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    emit();
    await verifyEmptyCodexSession(evaluate, store, emit, chat);
    console.log('Session recovery smoke passed (' + mode + ')');
    return;
  }
  if (process.argv.includes('--phone-expiry-only')) {
    require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    emit();
    await verifyPhoneExpiry(phoneBridge, mode, evaluate);
    console.log('Phone expiry dismissal smoke passed (' + mode + ')');
    return;
  }
  if (process.argv.includes('--resources-only')) {
    return require('./resource-smoke.cjs').run({window,mode,store,emit,agents,phoneBridge,evaluate,until});
  }
  if (process.argv.includes('--git-only')) {
    modelCatalogs.request = async () => ({models:[],updatedAt:Date.now(),cached:true});
    return require('./git-smoke.cjs').run({window,mode,store,emit,agents,interactiveAgents,phoneBridge,evaluate,until});
  }
  if (process.argv.includes('--overview-only')) {
    const fixture = require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    emit();
    return verifyOverview(evaluate, mode, store, fixture);
  }
  if (process.argv.includes('--memory-only')) {
    const fixture = require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    store.message(fixture.chat.id,{kind:'user',status:'accepted',text:'Always include offline documentation'});
    emit();
    return require('./memory-smoke.cjs').run({evaluate,until,fixture,mode,window,agents});
  }
  assert.equal(mode, stage === '2' ? 'v2' : 'legacy');
  if (stage === '1') {
    const { chat, roles } = require('./fixtures.cjs').seed(store, path.resolve(__dirname, '../..'));
    roles[0].nativeCompactTokens = 200000;
    chat.nativeSessions = { [roles[0].id]: { id: 'context-fixture', engine: 'codex', lastContextTokens: 80000 } };
    store.saveDraft(chat, 'Shared draft fixture');
    store.message(chat.id, { kind: 'assistant', roleId: roles[0].id, roleName: roles[0].name, text: 'Measured fixture', status:'complete',
      cacheUsage: { inputTokens: 111, cachedInputTokens: 0, outputTokens: 22 } });
    chat.workflowRuns = [{ id: 'cache-workflow-fixture', type: 'graph', status: 'complete', attempts: [],
      title: 'Cache workflow fixture', groupDelivery: 'expanded', goal: 'Frozen goal fixture',
      baseSnapshot: { name: 'Frozen background fixture', messages: [{ id: 'run-bg', kind: 'user', text: 'Original frozen context' }] } }];
    store.message(chat.id, { kind: 'assistant', roleId: roles[0].id, roleName: roles[0].name, status: 'complete',
      workflowRunId: 'cache-workflow-fixture', workflowAttemptId: 'cache-attempt-fixture',
      text: 'Cache parity fixture', thinking: 'Synthetic reasoning summary', nativeSession: { mode: 'resumed', id: 'verified-fixture-session' },
      cacheUsage: { inputTokens: 300, cachedInputTokens: 180, outputTokens: 12 },
      cacheRequests: [
        { inputTokens: 200, cachedInputTokens: 180, outputTokens: 12, estimatedExpiresAt: Date.UTC(2027, 0, 1), expiryBound: 'minimum', expiryScope: 'write' },
        { inputTokens: 100, cachedInputTokens: 0, outputTokens: 0 },
      ],
    });
    store.message(chat.id, { kind: 'assistant', roleId: roles[1].id, roleName: roles[1].name, status: 'complete', text: 'No cache parity fixture' });
    const project = store.saveProject({ name: '跨项目检索验证', directories: [{ locationId:'local', path:path.resolve(__dirname, '../..') }],
      roleIds: [roles[0].id] });
    const searchChat = store.createChat({ projectId: project.id, name:'跨项目检索对话', roleIds:[roles[0].id] });
    chat.roleSettings[roles[0].id].model = 'group-model';
    searchChat.roleSettings[roles[0].id].model = 'direct-model';
    store.message(searchChat.id, { kind:'user', text:'Cross-project archived result', status:'accepted' });
    store.saveDraft(searchChat, 'Keep this draft');
    store.message(chat.id, { kind: 'user', status: 'accepted', text: 'Restore original fixture' });
    store.message(chat.id, { kind: 'assistant', roleId: roles[0].id, roleName: roles[0].name, moderatorTask: 'compact',
      status: 'complete', moderatorResult: { kind: 'compact', messageCount: 4, summary: 'Archived moderator summary' } });
    store.message(chat.id, { kind: 'skill', status: 'complete', skillName: 'Handoff fixture', command: 'handoff', request: 'Review a skill handoff',
      handoff: { targetChatId: searchChat.id, targetName: searchChat.name, projectName: project.name, recipientIds: [roles[0].id], recipientNames: [roles[0].name] } });
    searchChat.queuePaused = true;
    searchChat.queueReason = 'manual';
    searchChat.inputQueue = [{id:'parity-fixture-queue', at:Date.now(), state:'pending', value:{
      text:'Restore this pending message', roleIds:[roles[0].id], rounds:1, autoStop:true, files:[],
    }}];
    store.state.settings.lastProjectId = chat.projectId;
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
  if (stage === '3') {
    const selector = JSON.stringify('[data-chat="' + chat.id + '"]');
    await until('!!document.querySelector(' + selector + ')');
    await evaluate('document.querySelector(' + selector + ').click()');
  }
  await verifyMessageCache(evaluate);
  if (stage !== '3') {
    modelCatalogs.request = async () => ({ models: [], updatedAt: Date.now() });
    await verifyCacheExpiry(evaluate, store, emit, chat, mode === 'legacy');
    await verifyPersistentMode(evaluate, store, emit, chat);
    await verifyEmptyCodexSession(evaluate, store, emit, chat);
  }
  if (stage === '3') {
    await until('window.deskSendShortcut?.getMode() === "ctrl-enter"');
    assert.equal(chat.roleSettings[chat.roleIds[0]].model, 'v2-sync-model');
    assert.equal(snapshot.chats.find(row => row.id === chat.id).roleSettings[chat.roleIds[0]].nativeCompactTokens, 150000);
    assert(snapshot.projects.some(project => project.name === '手动新建项目 · 验证'));
    await until('Boolean(document.querySelector("#chat-settings"))');
    await evaluate('document.querySelector(' + JSON.stringify('[data-chat="' + chat.id + '"]') + ')?.click()');
    await evaluate('document.querySelector("#chat-settings").click()');
    await until('document.querySelector("#c-moderator-compression")?.checked === false');
    assert.equal(await evaluate('document.querySelector("#c-moderator").value'), chat.moderatorRoleId);
    assert.equal((await evaluate('Array.from(document.querySelectorAll("#chat-speaking-list .group-order-row")).length')), 3);
    await evaluate('document.querySelector("#dialog").close()');
    assert.equal(snapshot.chats.find(row => row.name === '跨项目检索对话').scheduledTasks[0].title, 'Restore this pending message');
  }
  if (stage === '1') {
    await verifyQuickDefaultReplies(evaluate, store, emit, chat);
    await until('Boolean(document.querySelector("[data-page=settings]"))');
    await evaluate('document.querySelector("[data-page=roles]").click()');
    await require('./role-folders-smoke.cjs').verify(evaluate, untilPage, fieldValue, true);
    await verifyModelSync(evaluate, store, 'legacy-sync-model');
    if (process.argv.includes('--mac-source-update-smoke')) {
      await until('window.desk.snapshot().then(value => value.sourceAppUpdate?.status === "available")');
      await until('document.querySelector("[data-page=settings]")?.getAttribute("aria-label")?.includes("有应用更新")');
    }
    await evaluate('document.querySelector("[data-page=settings]").click()');
    if (process.argv.includes('--mac-source-update-smoke')) {
      await until('Boolean(document.querySelector("[data-settings-section=updates]"))');
      await evaluate('document.querySelector("[data-settings-section=updates]").click()');
      await until('document.querySelector("#source-update-status")?.textContent.includes("v99.1.0")');
      assert(await evaluate('Boolean(document.querySelector("#source-update-check")) && !document.querySelector("#app-update-install")'));
      assert(await evaluate('document.querySelector("#source-update-install")?.hidden === false'));
      assert(await evaluate('!document.querySelector("#source-update-releases")'));
      if (snapshot.sourceAppUpdate.build === 'zip') {
        assert(await evaluate('document.querySelector("#source-update-hint")?.textContent.includes("原地接入")'));
      }
    }
    await until('Boolean(document.querySelector("[data-settings-section=general]"))');
    await evaluate('document.querySelector("[data-settings-section=general]").click()');
    await verifyChoiceRows(evaluate, '#s-awake', 1);
    await evaluate('document.querySelector("[data-settings-section=messages]").click()');
    await verifyChoiceRows(evaluate, '#message-settings-form input[type=checkbox]', 3);
    await evaluate('document.querySelector("#s-phone-expiry-enabled").closest("label").style.maxWidth = "125px"');
    await verifyChoiceRows(evaluate, '#s-phone-expiry-enabled', 1);
    await evaluate('document.querySelector("#s-phone-expiry-enabled").closest("label").click()');
    assert(await evaluate('document.querySelector("#s-phone-expiry-days").disabled'));
    await evaluate('document.querySelector("[data-settings-section=general]").click()');
    await until('Boolean(document.querySelector("#s-ui-v2"))');
    await evaluate('document.querySelector("#s-ui-v2").click()');
    assert.equal(require('./ui-mode.cjs').select({ directory: store.directory, available: true }), 'v2');
  } else if (stage === '2') {
    await until('document.querySelector(".reading-column")?.textContent.includes("一起讨论这个项目")');
    await until('document.querySelector(".composer textarea")?.value === "Shared draft fixture"');
    await until('document.querySelector(".context-ring")?.title.includes("40%")');
    if (process.argv.includes('--mac-source-update-smoke')) {
      await until('window.desk.snapshot().then(value => value.sourceAppUpdate?.status === "available")');
      await until('document.querySelector(".rail button[title=设置] .source-update-dot") !== null');
      await evaluate('document.querySelector(".rail button[title=设置]").click()');
      await until('[...document.querySelectorAll(".management-list button")].some(button => button.textContent === "更新中心")');
      await evaluate('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "更新中心").click()');
      await until('document.querySelector("[data-source-app-update]")?.textContent.includes("v99.1.0")');
      assert(await evaluate('[...document.querySelectorAll(".management-main button")].some(button => button.textContent === "检查应用更新")'));
      const texts = await evaluate('[...document.querySelectorAll(".management-main button")].map(button => button.textContent)');
      assert(texts.includes('更新并重启'));
      assert(!texts.includes('查看 Git 安装说明'));
      if (snapshot.sourceAppUpdate.build === 'zip') {
        assert(await evaluate('document.querySelector(".management-main")?.textContent.includes("原地接入")'));
      }
      assert(!texts.some(text => text.includes('下载')));
      await evaluate('[...document.querySelectorAll(".management-main button")].find(button => button.textContent === "检查应用更新").click()');
      await until('document.querySelector("[data-source-app-update]")?.textContent.includes("v99.1.0")');
      await evaluate('document.querySelector(".rail button[title=项目]").click()');
      await until('!document.querySelector(".project-workspace").hidden');
    }
    await verifyQuickDefaultReplies(evaluate, store, emit, chat);
    if (process.argv.includes('--cli-update-ui-smoke')) {
      await verifyAgentUpdates(evaluate, store, emit, cliUpdates, cliLocationScan);
      console.log('V2 CLI update center smoke checks passed.');
      return;
    }
    assert.equal(await evaluate('Boolean(document.querySelector("button[aria-label=阅读模式],button[aria-label=切换为横屏视图]"))'), false);
    await verifyTools(evaluate);
    await verifyWorkflowEntry(evaluate);
    await verifyProjectSettings(evaluate, false);
    modelCatalogs.request = async () => ({ models: [{ id: 'fixture-model', label: 'Fixture Model', efforts: ['low', 'high'] }], updatedAt: Date.now() });
    await verifyRolePersona(evaluate, true);
    await evaluate('document.querySelector(".rail button[title=角色]").click()');
    await require('./role-folders-smoke.cjs').verify(evaluate, untilPage, fieldValue, false);
    await verifyModelSync(evaluate, store, 'v2-sync-model');
    await until('[...document.querySelectorAll(".management-list button")].some(button => button.textContent === "角色优先级")');
    await evaluate('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "角色优先级").click()');
    await until('!!document.querySelector("#priority-new")');
    await evaluate('document.querySelector("#priority-new").click()');
    await until('!!document.querySelector("#priority-domain")');
    await fieldValue(evaluate, '#priority-domain', '回归测试领域');
    await fieldValue(evaluate, '#priority-duty', '回归测试职责');
    await evaluate('document.querySelector("#priority-add-candidate").click()');
    await until('!!document.querySelector(".priority-candidate")');
    await fieldValue(evaluate, '.priority-weight-input', '7');
    await evaluate('document.querySelector(".role-priorities-v2 button[type=submit]").click()');
    await until('document.querySelector(".priority-table tbody")?.textContent.includes("回归测试领域")');
    assert.equal(store.state.workflowPriorities.find(rule => rule.domain === '回归测试领域').candidates[0].weight, 7);
    await evaluate('document.querySelector(".rail .rail-phone").click()');
    await until('document.querySelector(".management-main h2")?.textContent === "手机连接"');
    assert.equal(await evaluate('document.querySelector(".rail .rail-phone").getAttribute("aria-current")'), 'page');
    assert(await evaluate('document.querySelector(".rail .rail-phone") === document.querySelector(".rail").lastElementChild'));
    await evaluate('document.querySelector(".rail button[title=设置]").click()');
    await until('document.querySelector(".management-main h2")?.textContent === "通用设置"');
    await evaluate('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "通知设置").click()');
    await until('document.querySelector(".management-main h2")?.textContent === "通知设置"');
    assert.equal(await evaluate('document.querySelector(".management-editor input[name=reply]").checked'), false);
    await verifyChoiceRows(evaluate, '.management-editor input[type=checkbox]', 3);
    await fieldValue(evaluate, '.management-editor input[name=days]', '3');
    await evaluate('document.querySelector(".management-editor button[type=submit]").click()');
    await until('window.desk.snapshot().then(state => state.phoneBridge?.expiryPreferences.days === 3)');
    await evaluate('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "手机连接").click()');
    await until('document.querySelector(".management-main h2")?.textContent === "手机连接"');
    await evaluate('[...document.querySelectorAll(".management-list button")].find(button => button.textContent === "关于").click()');
    await until('document.querySelector(".about-v2")?.textContent.includes("合规提示与免责声明")');
    assert(await evaluate('document.querySelector(".about-v2").textContent.includes("打赏完全自愿")'));
    assert(await evaluate('!document.querySelector(".about-v2").textContent.includes("对话快捷键")'));
    await until('[...document.querySelectorAll(".about-v2 img")].some(img => img.alt === "微信赞赏码" && img.naturalWidth === 720)');
    await until('[...document.querySelectorAll(".about-v2 img")].some(img => img.alt === "支付宝收钱码" && img.naturalWidth === 480)');
    await evaluate('document.querySelector(".rail button[title=项目]").click()');
    await until('!document.querySelector(".project-workspace").hidden');
    const projectId = await verifyProjectParity(evaluate, path.resolve(__dirname, '../..'), store);
    const crossChat = store.state.chats.find(item => item.name === '跨项目检索对话');
    await verifySendParity(evaluate, store, crossChat.id);
    await fieldValue(evaluate, '.title-project-picker select', projectId);
    await until('document.querySelector(".title-chat h1")?.textContent === "项目讨论组"');
    await verifyConversationRole(evaluate, store, chat.id, chat.roleIds[0]);
    await verifyChatSettingsParity(evaluate, store, chat.id);
    await verifyProjectTools(evaluate, chat, crossChat);
    await verifyProjectUnread(evaluate, store, emit, chat, crossChat);
    await verifyPhone(phoneBridge, store, emit, chat, crossChat);
    await verifyWorkflowLifecycle(evaluate, store, emit, agents, chat);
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

      const secondTerminal = await evaluate('window.desk["terminal-open"](' + JSON.stringify(chat.projectId) + ', 0)');
      try {
        const expected = await evaluate('window.desk.terminals().then(list => list.filter(item => item.state !== "ended").map(item => item.number))');
        assert.equal(new Set(expected).size, 2);
        await evaluate('window.desk["workbench-quit"]()');
        const quit = switchDialogs.at(-1);
        assert.equal(quit.title, '退出 AI 小队');
        assert.deepEqual(quit.buttons, ['取消', '结束任务并退出']);
        for (const number of expected) assert.ok(quit.detail.split('\n').includes('• 项目终端 · 幻想乡 ARPG · 本机 ' + number));
        assert.equal(await evaluate('window.desk.terminals().then(list => list.filter(item => item.state !== "ended").length)'), 2);
        if (!snapshot.sourceAppUpdate) {
          assert.equal(await evaluate('window.desk["app-update-install"]()'), false);
          const update = switchDialogs.at(-1);
          assert.equal(update.title, '安装应用更新');
          for (const number of expected) assert.ok(update.detail.split('\n').includes('• 项目终端 · 幻想乡 ARPG · 本机 ' + number));
        }
      } finally {
        await evaluate('window.desk["terminal-close"](' + JSON.stringify(secondTerminal) + ')');
      }

      const originalWorkflow = chat.workflow;
      try {
        chat.workflow = { status: 'running' };
        assert.equal(await evaluate('window.desk["ui-switch"]("legacy")'), false);
        assert.deepEqual(switchDialogs.at(-1)?.buttons, ['确定']);
        assert.match(switchDialogs.at(-1).detail, /工作流 · 项目讨论组/);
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
    const sendKey = 'document.querySelector(".composer-shortcut-toggle")';
    await until(sendKey + '?.textContent.includes("Shift + Enter 换行")');
    await evaluate(sendKey + '.click()');
    await until(sendKey + '?.getAttribute("aria-pressed") === "true"');
    assert.equal(await evaluate('localStorage.getItem("ai_team_send_shortcut")'), 'ctrl-enter');
    const keyEvent = options => evaluate('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", ' +
      JSON.stringify({ key:'Enter', bubbles:true, cancelable:true, ...options }) + '))');
    assert.equal(await keyEvent({}), true);
    assert.equal(dispatched.length, 0);
    assert.equal(await keyEvent({ ctrlKey:true }), false);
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
    assert.equal(await evaluate('document.querySelector("dialog[aria-label=帐号用量][open]")?.classList.contains("usage-dialog-wide")'), true);
    await evaluate('[...document.querySelectorAll(".usage-result")].find(b=>b.textContent.includes("AGY fixture")).querySelector("button").click()');
    await until('document.querySelector(".usage-results").textContent.includes("剩余 0%")');
    assert(await evaluate('document.querySelector(".usage-results").textContent.includes("未知")'));
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".usage-result progress")].map(bar => bar.value).sort((a,b) => a-b)'),[0, 5, 100]);
    assert(await evaluate('[...document.querySelectorAll(".usage-result progress")].every(bar => bar.getAttribute("aria-label")?.includes("剩余可用额度"))'));
    assert(await evaluate('document.querySelector(".usage-results").textContent.includes("待更新")'));
    assert(await evaluate('[...document.querySelectorAll(".usage-result button")].some(b=>b.textContent.includes("原生面板"))'));
    await evaluate('document.getElementById("v2-usage-tab-stats").click()');
    await until('document.querySelector(".role-usage-total")?.textContent.includes("共 445 token")');
    assert(await evaluate('document.querySelector(".role-usage-total")?.textContent.includes("输入 411")'));
    assert(await evaluate('document.querySelector(".role-usage-total")?.textContent.includes("输出 34")'));
    await evaluate('document.querySelector("dialog[open] button[aria-label=关闭弹窗]").click()');
    await until('!document.querySelector("dialog[aria-label=帐号用量]")');
    await verifyChatActions(evaluate, store, chat, crossChat);
    await verifyRemainingParity(evaluate, store, chat, crossChat);
    await verifyV2ParityRegressions(evaluate, store, emit, chat);
  }
  store.close();
  console.log('Workbench UI switch smoke: stage ' + stage + ' passed (' + mode + ')');
}
module.exports = { run };
