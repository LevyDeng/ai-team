// Shared by the two workbench renderers. Root roles have no folderId.
(() => {
  const collapsed = new Set();
  const compare = new Intl.Collator('zh-CN', { numeric: true });

  function index(folders = []) {
    const children = new Map();
    for (const folder of folders) {
      if (!children.has(folder.parentId)) children.set(folder.parentId, []);
      children.get(folder.parentId).push(folder);
    }
    const entries = new Map();
    function visit(parentId, ancestors) {
      const items = children.get(parentId) || [];
      for (const folder of items.sort((a, b) => compare.compare(a.name, b.name))) {
        if (entries.has(folder.id)) continue;
        const path = [...ancestors.map(parent => parent.name), folder.name].join(' / ');
        entries.set(folder.id, { ...folder, path, ancestors });
        visit(folder.id, [...ancestors, folder]);
      }
    }
    visit('', []);
    const list = [...entries.values()];
    const path = id => entries.get(id)?.path || '';
    const matches = (role, id) => !id || (id === 'root' ? !entries.has(role.folderId) :
      role.folderId === id || entries.get(role.folderId)?.ancestors.some(parent => parent.id === id) === true);
    function reveal(id) {
      collapsed.delete(id);
      for (const parent of entries.get(id)?.ancestors || []) collapsed.delete(parent.id);
    }
    function rows(roles, query, describe) {
      const needle = query.trim().toLowerCase();
      const groups = new Map();
      const counts = new Map();
      const hits = new Set();
      for (const role of roles) {
        const parent = entries.get(role.folderId);
        if (needle && ![role.name, role.description, role.model, describe(role), parent?.path].join(' ').toLowerCase().includes(needle)) continue;
        const id = parent?.id || '';
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(role);
        if (parent) for (const item of [...parent.ancestors, parent]) counts.set(item.id, (counts.get(item.id) || 0) + 1);
      }
      if (needle) for (const folder of list) {
        if (!folder.path.toLowerCase().includes(needle)) continue;
        hits.add(folder.id);
        for (const parent of folder.ancestors) hits.add(parent.id);
      }
      const output = [];
      function append(parentId, depth) {
        for (const folder of children.get(parentId) || []) {
          if (needle && !counts.has(folder.id) && !hits.has(folder.id)) continue;
          const open = !!needle || !collapsed.has(folder.id);
          output.push({ folder, depth, open, count: counts.get(folder.id) || 0 });
          if (open) append(folder.id, depth + 1);
        }
        for (const role of groups.get(parentId) || []) output.push({ role, depth });
      }
      append('', 0);
      return output;
    }
    return { list, path, matches, reveal, rows };
  }

  function toggle(id) {
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
  }

  function errorText(error) {
    const detail = String(error?.message || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    return /[\u3400-\u9fff]/.test(detail) ? detail : '无法保存角色文件夹，请重试。';
  }

  function edit(tree, { role, folder, parentId = '' } = {}) {
    const dialog = document.createElement('dialog');
    dialog.className = 'role-folder-dialog';
    dialog.setAttribute('aria-labelledby', 'role-folder-heading');
    dialog.innerHTML = '<form><h2 id="role-folder-heading"></h2><label>文件夹名称<input name="name" required maxlength="80" placeholder="输入文件夹名称"></label>' +
      '<label><span></span><select name="parent"></select></label><p role="alert" hidden></p>' +
      '<div class="folder-actions"><button type="button" data-child>新建子文件夹</button><button type="button" data-delete>删除文件夹</button></div>' +
      '<section class="folder-removal" hidden><p></p><ul></ul><p>删除后无法撤销。</p></section>' +
      '<footer><button type="button" data-cancel>取消</button><button type="submit" class="primary"></button>' +
      '<button type="button" data-confirm-delete hidden>确认删除</button></footer></form>';
    const form = dialog.querySelector('form');
    const field = form.elements.namedItem('name');
    const select = form.elements.namedItem('parent');
    const alert = form.querySelector('[role=alert]');
    const submit = form.querySelector('[type=submit]');
    const heading = form.querySelector('h2');
    heading.textContent = role ? '移动角色 · ' + role.name : folder ? '编辑文件夹' : '新建角色文件夹';
    field.value = folder?.name || '';
    field.disabled = field.parentElement.hidden = !!role;
    select.previousElementSibling.textContent = role ? '移动到' : '上级文件夹';
    select.add(new Option('根目录', ''));
    for (const item of tree.list) {
      if (folder && (item.id === folder.id || item.ancestors.some(parent => parent.id === folder.id))) continue;
      select.add(new Option(item.path, item.id));
    }
    select.value = role?.folderId || folder?.parentId || parentId;
    submit.textContent = role ? '移动' : folder ? '保存' : '创建';
    const actions = form.querySelector('.folder-actions');
    actions.hidden = !folder;
    const cancel = form.querySelector('[data-cancel]');
    const confirmDelete = form.querySelector('[data-confirm-delete]');
    const removal = form.querySelector('.folder-removal');
    let preview;
    function showRemoval(plan) {
      preview = plan;
      actions.hidden = field.parentElement.hidden = select.parentElement.hidden = submit.hidden = !!plan;
      removal.hidden = confirmDelete.hidden = !plan;
      heading.textContent = plan ? '删除「' + plan.folders[0].name + '」？' : '编辑文件夹';
      if (!plan) return;
      const items = [];
      if (plan.folders.length > 1) items.push((plan.folders.length - 1) + ' 个子文件夹');
      if (plan.roles.length) items.push(plan.roles.length + ' 个角色');
      removal.querySelector('p').textContent = items.length ? '将同时删除其中的 ' + items.join('和') + '。' : '此文件夹为空。';
      removal.querySelector('ul').replaceChildren(...plan.roles.map(role => {
        const item = document.createElement('li');
        item.textContent = role.name;
        return item;
      }));
    }
    cancel.onclick = () => {
      if (preview) showRemoval(null);
      else dialog.close();
    };
    form.querySelector('[data-child]').onclick = () => {
      dialog.close();
      edit(tree, { parentId: folder.id });
    };
    let submitting = false;
    async function save(command) {
      if (submitting) return;
      submitting = true;
      alert.hidden = true;
      for (const button of form.querySelectorAll('button')) button.disabled = true;
      try {
        if (command.parentId) tree.reveal(command.parentId);
        const result = await window.desk['role-folder'](command);
        if (command.action === 'preview-delete') showRemoval(result);
        else dialog.close();
      } catch (error) {
        if (preview) showRemoval(null);
        alert.textContent = errorText(error);
        alert.hidden = false;
        alert.scrollIntoView({ block: 'nearest' });
      } finally {
        submitting = false;
        for (const button of form.querySelectorAll('button')) button.disabled = false;
        if (preview && dialog.open) cancel.focus();
      }
    }
    form.querySelector('[data-delete]').onclick = () => save({ action: 'preview-delete', id: folder.id });
    confirmDelete.onclick = () => save({ action: 'delete', id: folder.id, preview });
    form.onsubmit = event => {
      event.preventDefault();
      if (preview) return;
      save(role ? { action: 'move-role', id: role.id, parentId: select.value } :
        { action: folder ? 'update' : 'create', id: folder?.id, name: field.value, parentId: select.value });
    };
    dialog.oncancel = event => { if (submitting) event.preventDefault(); };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    if (role) select.focus();
    else field.select();
  }

  // Only accept drags started within this roster. OS file drops belong to the composer.
  function bindDrag(host, getTree, report) {
    let source, target;
    function highlight(next) {
      if (target === next) return;
      target?.classList.remove('role-drop-target');
      target = next;
      target?.classList.add('role-drop-target');
    }
    function reset() { highlight(null); source = null; host.classList.remove('moving-role'); }
    const events = {
      dragstart(event) {
        const row = event.target.closest('[data-role-entry]');
        if (!row) return;
        source = { id: row.dataset.roleEntry, action: row.hasAttribute('data-folder-target') ? 'move-folder' : 'move-role' };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-ai-team-role-entry', source.id);
        host.classList.add('moving-role');
      },
      dragover(event) {
        if (!source) return;
        const row = event.target.closest('[data-folder-target]');
        highlight(row);
        if (!row) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      },
      dragleave(event) { if (!target?.contains(event.relatedTarget)) highlight(null); },
      dragend: reset,
      async drop(event) {
        if (!source) return;
        const row = event.target.closest('[data-folder-target]');
        const command = source;
        reset();
        if (!row) return;
        event.preventDefault();
        command.parentId = row.dataset.folderTarget;
        getTree().reveal(command.parentId);
        try { await window.desk['role-folder'](command); }
        catch (error) { report(errorText(error)); }
      },
    };
    for (const [name, handler] of Object.entries(events)) host.addEventListener(name, handler);
    return () => { for (const [name, handler] of Object.entries(events)) host.removeEventListener(name, handler); };
  }

  window.deskRoleTree = { index, toggle, edit, bindDrag };
})();
