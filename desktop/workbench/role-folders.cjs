// Folders organize the roster only. Never rebuild role profiles or chat membership on a move.
function checkParent(folders, parentId) {
  if (parentId !== '' && !folders.some(folder => folder.id === parentId)) {
    throw new Error('目标文件夹已不存在，请重新选择。');
  }
}

function checkName(folders, name, parentId, exceptId) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || value.length > 80 || /^[.]{1,2}$|[\\/\x00-\x1f]/u.test(value)) {
    throw new Error('请输入 1 至 80 个字符的文件夹名称，不能含路径分隔符或控制字符。');
  }
  if (folders.some(item => item.id !== exceptId && item.parentId === parentId &&
    item.name.toLowerCase() === value.toLowerCase())) {
    throw new Error('该位置已有同名文件夹，请换一个名称。');
  }
  return value;
}

function place(role, folderId) {
  const next = { ...role };
  if (folderId) next.folderId = folderId;
  else delete next.folderId;
  return next;
}

function change({ roleFolders: folders = [], roles }, command, createId) {
  const { action, id, parentId } = command || {};
  if (action === 'move-role') {
    checkParent(folders, parentId);
    if (!roles.some(role => role.id === id)) throw new Error('该角色已不存在，请重新选择。');
    return { roleFolders: folders, roles: roles.map(role => role.id === id ? place(role, parentId) : role) };
  }
  if (action === 'create') {
    checkParent(folders, parentId);
    const folder = { id: createId(), parentId, name: checkName(folders, command.name, parentId) };
    return { roleFolders: [...folders, folder], roles };
  }
  const current = folders.find(item => item.id === id);
  if (!current) throw new Error('该文件夹已不存在，请重新选择。');
  if (action === 'delete') {
    // Promote one level, preserving the entire subtree and all roles.
    const remaining = folders.filter(item => item.id !== id);
    const roleFolders = remaining.map(item => {
      if (item.parentId !== id) return item;
      checkName(remaining, item.name, current.parentId, item.id);
      return { ...item, parentId: current.parentId };
    });
    return { roleFolders, roles: roles.map(role => role.folderId === id ? place(role, current.parentId) : role) };
  }
  if (action !== 'update' && action !== 'move-folder') throw new Error('不支持的文件夹操作。');
  checkParent(folders, parentId);
  const parents = new Map(folders.map(item => [item.id, item.parentId]));
  const seen = new Set([id]);
  for (let parent = parentId; parent; parent = parents.get(parent)) {
    if (seen.has(parent)) throw new Error('不能把文件夹移到自身或其子文件夹内。');
    seen.add(parent);
  }
  const name = checkName(folders, action === 'update' ? command.name : current.name, parentId, id);
  return { roleFolders: folders.map(item => item.id === id ? { id, name, parentId } : item), roles };
}

module.exports = { change, checkParent };
