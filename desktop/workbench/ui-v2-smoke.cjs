const assert = require('node:assert/strict');
const { once } = require('node:events');

async function run(window, { uiV2, wantsV2, themes, store, emit, agents, data }) {
  assert.equal(uiV2, wantsV2, 'Build desktop/ui before running the UI v2 smoke test');
  const contents = window.webContents;
  if (contents.isLoadingMainFrame()) await once(contents, 'did-finish-load');
  const evaluate = source => contents.executeJavaScript(source);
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
  await until(() => evaluate('document.querySelectorAll(".chat-list li").length === 4 && document.querySelectorAll(".message").length === 4'), 'Project, chat and message list load');
  await evaluate('document.querySelector(".app-menu summary").click()');
  for (const { id } of themes.themes) {
    const result = await evaluate(`(async () => {
      const select = document.querySelector('.app-menu select');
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
  await evaluate('document.querySelector(".app-menu summary").click()');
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
  if (process.platform === 'darwin') {
    assert.deepEqual(window.getWindowButtonPosition(), { x: 14, y: 14 });
    const { nativeImage } = require('electron');
    const icon = nativeImage.createFromPath(require('node:path').join(__dirname, 'icons', 'app-icon-v2.png'));
    assert.deepEqual(icon.getSize(), { width: 1024, height: 1024 });
  }
  if (process.env.AI_TEAM_UI_SMOKE_CAPTURE) {
    window.showInactive();
    await evaluate('document.querySelector(".chat-scroll").scrollTo(0, document.querySelector(".chat-scroll").scrollHeight)');
    await wait(400);
    const capture = await window.capturePage();
    require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_CAPTURE, capture.toPNG());
  }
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
  console.log('UI v2 smoke passed: themes, chat filters and creation, mentions, streaming, queue, Markdown, tool output, attachment staging, stop, and importing an isolated Codex session');
}

module.exports = { run };
