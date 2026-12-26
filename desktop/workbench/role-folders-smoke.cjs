const assert = require('node:assert/strict');

async function verify(page, untilPage, fieldValue, legacy) {
  const wait = expression => untilPage(page, expression);
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = selector => page(el(selector) + '.click()');
  const dialog = '.role-folder-dialog[open]';
  const folders = 'document.querySelectorAll(".role-tree [data-folder-target]:not(.role-tree-root)")';
  const row = '.role-tree [data-role-entry]:not([data-folder-target])';
  const search = legacy ? '#search' : '.management-list-search input';
  const count = n => wait(folders + '.length === ' + n);
  const edit = index => page(folders + '[' + index + '].querySelector(".tree-action").click()');
  const submit = async name => {
    if (name) await fieldValue(page, dialog + ' input', name);
    await click(dialog + ' [type=submit]');
    await wait('!' + el(dialog));
  };
  await wait('!!' + el(row));
  const first = await page(el(row) + '.dataset.roleEntry');
  const active = '.role-tree [data-role-entry="' + first + '"]';
  await click(legacy ? '#new-role-folder' : '.management-list button[aria-label=新建角色文件夹]');
  await submit('Engineering');
  await count(1);
  await edit(0);
  await click(dialog + ' [data-child]');
  await submit('Tools');
  await count(2);
  await edit(1);
  assert.equal(await page(el(dialog + ' select') + '.options.length'), 2);
  await submit('Review');
  await wait(folders + '[1].textContent.includes("Review")');
  const child = await page(folders + '[1].dataset.folderTarget');
  const parent = await page(folders + '[0].dataset.folderTarget');
  await click(active + ' .tree-action');
  assert.equal(await page(el(dialog + ' select') + '.options[2].textContent'), 'Engineering / Review');
  await fieldValue(page, dialog + ' select', child);
  await submit();
  await wait(el(active) + '?.style.paddingInlineStart === "24px"');
  assert(await page(el(active) + '.getBoundingClientRect().width > 0'));
  assert(await page(el('.role-tree') + '.scrollWidth <= ' + el('.role-tree') + '.clientWidth'));
  if (!await page('!!window.desk.isMobileWeb')) {
    await click(legacy ? '[data-page=projects]' : '.rail button[title=项目]');
    for (const project of [false, true]) {
      if (project) {
        await click(legacy ? '#project-edit' : '.title-project-picker button[aria-label=项目设置]');
        await click(legacy ? '#p-tab-roles' : '#project-settings-tab-roles');
        await click(legacy ? '#p-manage-roles' : 'button[aria-controls=project-settings-role-picker]');
      } else await click(legacy ? '#chat-new' : 'button[aria-label=新建对话]');
      const filter = 'dialog[open] .role-folder-filter';
      const choices = legacy ? '.role-option:not([hidden])' : project ? '#project-settings-role-picker .check-row' : '.chat-role-choices .check-row';
      const count = 'document.querySelectorAll(' + JSON.stringify('dialog[open] ' + choices) + ').length';
      await wait(el(filter) + '?.offsetWidth > 0');
      const total = await page(count);
      assert(total > 1);
      await fieldValue(page, filter, parent);
      await wait(count + ' === 1');
      await fieldValue(page, filter, 'root');
      await wait(count + ' === ' + (total - 1));
      await click(legacy ? '#dialog-close' : '.workspace-dialog-close');
      await wait('!document.querySelector("dialog[open]")');
    }
    await click(legacy ? '[data-page=roles]' : '.rail button[title=角色]');
    await wait('!!' + el(active));
  }
  await click('.role-tree .folder-toggle');
  await wait('!' + el(active));
  await fieldValue(page, search, 'review');
  await wait('!!' + el(active));
  await fieldValue(page, search, '');
  await click('.role-tree .folder-toggle');
  await wait('!!' + el(active));
  await page(`(() => {
    const dataTransfer = new DataTransfer();
    const event = type => new DragEvent(type, {bubbles:true, cancelable:true, dataTransfer});
    const source = ${el(active)};
    const target = ${folders}[0];
    source.dispatchEvent(event('dragstart'));
    target.dispatchEvent(event('dragover'));
    target.dispatchEvent(event('drop'));
    source.dispatchEvent(event('dragend'));
  })()`);
  await wait(el(active) + '?.style.paddingInlineStart === "12px"');
  for (const remaining of [1, 0]) {
    await edit(0);
    await page('(() => { const ask = window.confirm; window.confirm = () => true; try { ' +
      el(dialog + ' [data-delete]') + '.click(); } finally { window.confirm = ask; } })()');
    await wait('!' + el(dialog));
    await count(remaining);
  }
  assert.equal(await page(el(active) + '.style.paddingInlineStart'), '0px');
}

module.exports = { verify };
