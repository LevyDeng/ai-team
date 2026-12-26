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
  const name = await page('window.desk.snapshot().then(s => s.roles.find(r => r.id === ' + JSON.stringify(first) + ').name)');
  const clone = () => page('window.desk["role-clone"](' + JSON.stringify(first) + ').then(({id,name}) => ({id,name}))');
  const mobile = await page('!!window.desk.isMobileWeb');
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
  if (!mobile) {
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
  const nested = await clone();
  await wait('!!' + el('.role-tree [data-role-entry="' + nested.id + '"]'));
  await edit(0);
  await click(dialog + ' [data-delete]');
  await wait(el(dialog + ' [role=alert]') + '?.hidden === false');
  const message = await page(el(dialog + ' [role=alert]') + '.textContent');
  assert(message.includes(name) && message.includes('项目讨论组'), message);
  assert(await page(el(dialog + ' [data-confirm-delete]') + '.hidden'));
  await click(dialog + ' [data-cancel]');
  await count(2);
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
  const direct = await clone();
  await click(active + ' .tree-action');
  await fieldValue(page, dialog + ' select', '');
  await submit();
  await wait(el(active) + '?.style.paddingInlineStart === "0px"');
  const copied = '.role-tree [data-role-entry="' + nested.id + '"]';
  const nickname = el(legacy ? '#r-name' : '#role-form input[name=name]');
  if (!mobile) {
    await click(copied + ' button');
    await wait(nickname + '.value === ' + JSON.stringify(nested.name));
  }
  await edit(0);
  const confirm = dialog + ' [data-confirm-delete]';
  await click(dialog + ' [data-delete]');
  await wait(el(confirm) + '?.offsetWidth > 0');
  const preview = await page(el(dialog + ' .folder-removal') + '.textContent');
  assert(preview.includes('1 个子文件夹') && preview.includes('2 个角色') && preview.includes(nested.name) && preview.includes(direct.name));
  await click(dialog + ' [data-cancel]');
  await count(2);
  assert(await page('!!' + el(copied)));
  await click(dialog + ' [data-delete]');
  await wait(el(confirm) + '?.offsetWidth > 0');
  await click(confirm);
  await wait('!' + el(dialog));
  await count(0);
  await wait(nickname + '.value === ' + JSON.stringify(name));
  assert(await page('!!' + el(active) + ' && !' + el(copied) + ' && !' + el('.role-tree [data-role-entry="' + direct.id + '"]')));
}

module.exports = { verify };
