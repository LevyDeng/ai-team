function formatMissingProjectDirectories(project, roles, locationName) {
  const rolesByLocation = new Map();
  for (const role of roles) {
    const names = rolesByLocation.get(role.locationId) ?? [];
    names.push(role.name);
    rolesByLocation.set(role.locationId, names);
  }

  const labels = [...rolesByLocation].map(([locationId, names]) => ({location:locationName(locationId), names}));
  return [
    `「${project.name}」缺少工作目录。`,
    ...labels.map(({location, names}) => `「${location}」尚未设置工作目录，影响角色 ${names.map(name => `「${name}」`).join('、')}。`),
    '请在「项目设置 → 添加目录」为这些位置添加工作目录。',
  ].join('\n');
}

const fileReferenceInstruction = 'When citing files or folders, use a clickable Markdown link with the verified full path as its target and a short label. Wrap targets that contain spaces in angle brackets. If only a relative path is known, give the complete path from the relevant configured project root. Do not cite a bare filename when its directory is known. For a remote path, identify the remote location beside the link. Never invent a path or convert a remote path to a local drive path.';

function describeProjectDirectories(project, locationId) {
  const current = project.directories.find(directory => directory.locationId === locationId);
  const directories = project.directories.map(directory => directory.locationId + ': ' + directory.path);
  return [
    'All configured project directories:\n' + directories.join('\n'),
    current ? 'Working directory for this role: ' + current.path : '',
  ].filter(Boolean).join('\n');
}

function bindingFor(chat, directory) {
  return chat?.gitWorktrees?.find(entry => entry.locationId === directory.locationId && entry.projectPath === directory.path);
}

// Keep the configured project immutable. A location can have more than one project directory.
function projectForChat(project, chat) {
  const bindings = chat?.gitWorktrees;
  if (!bindings?.length && !project.directories?.some(dir => dir.worktreeRoot || dir.worktreeSetup)) return project;
  if (bindings?.length && (chat.projectId !== project.id || bindings.some(binding =>
    !project.directories.some(dir => bindingFor(chat, dir) === binding)))) {
    throw new Error('工作树与项目目录不匹配，请先在 Git 面板解除绑定。');
  }
  return { ...project, directories:project.directories.map(directory => {
    const binding = bindingFor(chat, directory);
    const {worktreeRoot,worktreeSetup,...settings} = directory;
    if (!binding) return settings;
    const gitWorktree = {root:binding.root,source:binding.projectPath};
    return {...settings, path:binding.path, ...(directory.locationId !== 'local' && {gitWorktree})};
  }) };
}

function gitDirectorySettings(directory, location, previous) {
  const path = require('node:path');
  const root = (directory.worktreeRoot ?? previous?.worktreeRoot ?? '');
  const setup = (directory.worktreeSetup ?? previous?.worktreeSetup ?? '');
  if (typeof root !== 'string' || root.length > 2000 || /[\0\r\n]/.test(root) ||
      root.trim() && !(location.type === 'local' ? path.isAbsolute(root.trim()) : /^(?:\/|~\/)/.test(root.trim()))) {
    throw new Error('请为工作树根目录填写绝对路径，或留空使用仓库同级目录。');
  }
  if (typeof setup !== 'string' || setup.length > 1000 || /[\x00-\x1f\x7f]/.test(setup)) {
    throw new Error('初始化命令应为单行，最多 1000 个字符。');
  }
  return { ...(root.trim() && {worktreeRoot:root.trim()}), ...(setup.trim() && {worktreeSetup:setup.trim()}) };
}

module.exports = { formatMissingProjectDirectories, describeProjectDirectories, fileReferenceInstruction, bindingFor, projectForChat, gitDirectorySettings };
