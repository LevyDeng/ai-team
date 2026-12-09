const assert = require('node:assert/strict');
const { once } = require('node:events');

async function run(window, { uiV2, wantsV2, themes, store, emit }) {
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
  assert.equal(await evaluate(`(async () => {
    for (let i = 0; i < 60; i++) {
      if (document.querySelector('h1')?.textContent === '对话' &&
          !document.querySelector('select')?.disabled) return true;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return false;
  })()`), true, 'UI rendered and subscribed to the workspace');
  const projectCount = store.state.projects.length;
  store.state.projects.push({ id: 'ui-v2-fixture', name: '界面验收项目' });
  emit();
  assert.equal(await evaluate(`(async () => {
    for (let i = 0; i < 60; i++) {
      const projects = [...document.querySelectorAll('.projects li')];
      if (projects.length === ${projectCount + 1} &&
          projects.at(-1).textContent === '界面验收项目') return true;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return false;
  })()`), true, 'Zustand receives updates from the main process');
  store.state.projects.pop();
  for (const { id } of themes.themes) {
    const result = await evaluate(`(async () => {
      const select = document.querySelector('select');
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
  if (process.platform === 'darwin') {
    assert.deepEqual(window.getWindowButtonPosition(), { x: 14, y: 14 });
    const { nativeImage } = require('electron');
    const icon = nativeImage.createFromPath(require('node:path').join(__dirname, 'icons', 'app-icon-v2.png'));
    assert.deepEqual(icon.getSize(), { width: 1024, height: 1024 });
  }
  if (process.env.AI_TEAM_UI_SMOKE_CAPTURE) {
    const capture = await window.capturePage();
    require('node:fs').writeFileSync(process.env.AI_TEAM_UI_SMOKE_CAPTURE, capture.toPNG());
  }
  console.log('UI v2 loaded, snapshot and state push succeeded, all eight theme choices passed');
}

module.exports = { run };
