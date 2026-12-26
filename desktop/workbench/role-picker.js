(() => {
  function createRolePicker(container, { roles, folders = [], selected = [], projectRoleIds = [], locationName, selectionHint = '从下方选择参与这次对话的角色', inputName, onChange }) {
    const available = new Map(roles.map(role => [role.id, role]));
    const chosen = new Set(selected.filter(id => available.has(id)));
    const members = new Set(projectRoleIds);
    container.className = 'role-picker';
    container.innerHTML = '<div class="role-picker-selection"><span class="role-picker-count" aria-live="polite"></span><button type="button" class="quiet role-picker-clear">清空</button></div><div class="role-picker-chips"></div><label class="search role-picker-search"><img src="icons/search.svg" alt=""><input type="search" placeholder="搜索角色名称、简介或模型" aria-label="搜索可选角色"></label><div class="role-picker-list" role="group" aria-label="可选角色"></div><p class="role-picker-empty" hidden>没有找到匹配的角色，换个关键词试试。</p>';
    const list = container.querySelector('.role-picker-list');
    const chips = container.querySelector('.role-picker-chips');
    const rows = [];
    const engines = { codex: 'Codex CLI', claude: 'Claude Code', opencode: 'OpenCode', kimi:'Kimi Code', cursor:'Cursor Agent', workbuddy:'WorkBuddy（兼容测试）', codebuddy:'WorkBuddy', antigravity:'Antigravity', dsh:'DeepSeek Harness（DSH）','custom-acp':'自定义 ACP' };
    function portrait(role) {
      const element = document.createElement('span');
      element.className = 'avatar a' + (Number(role.avatar) || 0);
      if (role.avatarUrl) {
        element.classList.add('custom');
        const image = document.createElement('img'); image.src = role.avatarUrl; image.alt = ''; element.append(image);
      }
      element.setAttribute('aria-hidden', 'true');
      return element;
    }
    function refresh() {
      container.querySelector('.role-picker-count').textContent = `已选 ${chosen.size} 位 · 共 ${roles.length} 个角色`;
      container.querySelector('.role-picker-clear').disabled = chosen.size === 0;
      chips.replaceChildren();
      if (!chosen.size) {
        const empty = document.createElement('span'); empty.className = 'hint'; empty.textContent = selectionHint; chips.append(empty);
      }
      for (const id of chosen) {
        const role = available.get(id); const button = document.createElement('button');
        button.type = 'button'; button.className = 'role-picker-chip'; button.setAttribute('aria-label', '移除' + role.name);
        const name = document.createElement('span'); name.textContent = role.name;
        const remove = document.createElement('img'); remove.src = 'icons/x.svg'; remove.alt = '';
        button.append(portrait(role), name, remove);
        button.onclick = () => { chosen.delete(id); refresh(); };
        chips.append(button);
      }
      for (const row of rows) { row.input.checked = chosen.has(row.role.id); row.element.classList.toggle('selected', row.input.checked); }
      onChange?.([...chosen]);
    }
    const orderedRoles = roles.toSorted((a,b) => Number(members.has(b.id)) - Number(members.has(a.id)));
    for (const role of orderedRoles) {
      const element = document.createElement('label'); element.className = 'role-option';
      const input = document.createElement('input'); input.type = 'checkbox'; input.value = role.id; input.setAttribute('aria-label', role.name);
      if (inputName) input.name = inputName;
      input.onchange = () => { input.checked ? chosen.add(role.id) : chosen.delete(role.id); refresh(); };
      const info = document.createElement('span'); info.className = 'role-option-info';
      const name = document.createElement('strong'); name.textContent = role.name;
      const description = document.createElement('span'); description.className = 'role-option-description';
      description.textContent = [engines[role.engine] || role.engine, role.provider === 'native' ? '原生账号' : role.provider, locationName?.(role.locationId), role.model || '默认模型'].filter(Boolean).join(' · ');
      description.title = description.textContent;
      info.append(name, description);
      const membership = document.createElement('span'); membership.className = 'role-option-membership'; membership.textContent = role.enabled === false ? '已禁用' : members.has(role.id) ? '项目成员' : '可添加';
      element.append(input, portrait(role), info, membership); list.append(element); rows.push({ element, input, role });
    }
    const search = container.querySelector('input[type=search]');
    const tree = window.deskRoleTree.index(folders);
    const filter = document.createElement('select');
    if (tree.list.length) {
      filter.className = 'role-folder-filter';
      filter.setAttribute('aria-label', '按文件夹筛选角色');
      filter.add(new Option('全部角色文件夹', ''));
      filter.add(new Option('仅根目录', 'root'));
      for (const item of tree.list) filter.add(new Option(item.path, item.id));
      container.querySelector('.role-picker-search').before(filter);
    }
    search.oninput = filter.onchange = () => {
      const query = search.value.trim().toLocaleLowerCase(); let visible = 0;
      for (const row of rows) {
        const match = tree.matches(row.role, filter.value) && [row.role.name, tree.path(row.role.folderId), row.role.description, row.role.model, row.role.provider, row.role.engine, locationName?.(row.role.locationId)].join('\n').toLocaleLowerCase().includes(query);
        row.element.hidden = !match; if (match) visible++;
      }
      container.querySelector('.role-picker-empty').hidden = visible !== 0;
      list.hidden = visible === 0;
    };
    container.querySelector('.role-picker-clear').onclick = () => { chosen.clear(); refresh(); };
    refresh(); return { selected: () => [...chosen] };
  }
  window.createRolePicker = createRolePicker;
})();
