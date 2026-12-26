const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../workbench/store.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-team-role-folders-'));
  const store = new Store(directory, directory);
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

function add(store, name, parentId = '') {
  store.updateRoleFolders({ action: 'create', parentId, name });
  return store.state.roleFolders.at(-1).id;
}

test('nested folders and moves survive restart without changing projects or conversations', t => {
  const store = fixture(t);
  const [role, other] = store.state.roles;
  const project = store.state.projects[0];
  const chat = store.createChat({ projectId: project.id, roleIds: [role.id, other.id] });
  store.saveChatRole(chat.id, role.id, { model: 'chat-model', effort: '' });
  const original = structuredClone({ project, chat });
  const root = add(store, 'Engineering');
  const child = add(store, 'Tools', root);
  const leaf = add(store, 'Tests', child);
  store.updateRoleFolders({ action: 'move-role', id: role.id, parentId: leaf });
  store.updateRoleFolders({ action: 'update', id: root, name: 'Platform', parentId: '' });
  store.saveRole({ ...role, name: 'Renamed' });
  const clone = store.cloneRole(role.id);
  assert.equal(clone.folderId, leaf);
  const fresh = store.saveRole({ ...role, id: undefined, name: 'New', folderId: child });
  assert.equal(fresh.folderId, child);
  assert.deepEqual({ project, chat }, original);
  const reopened = new Store(store.directory, store.directory);
  try {
    assert.deepEqual(reopened.summary().roleFolders, store.state.roleFolders);
    assert.equal(reopened.get('roles', role.id).folderId, leaf);
    assert.equal(reopened.get('roles', other.id).folderId, undefined);
    assert.equal(reopened.get('chats', chat.id).roleSettings[role.id].model, 'chat-model');
    reopened.updateRoleFolders({ action: 'move-role', id: role.id, parentId: '' });
    assert.equal(reopened.get('roles', role.id).folderId, undefined);
  } finally { reopened.close(); }
});

test('reject invalid paths, sibling collisions and cycles, including descendants', t => {
  const store = fixture(t);
  const a = add(store, 'A');
  const b = add(store, 'B', a);
  const c = add(store, 'C', b);
  const d = add(store, 'C');
  const before = store.snapshot();
  for (const name of [' ', 'A/B', 'A\\B', '..', ' a ', 'X'.repeat(81)]) assert.throws(() => add(store, name));
  for (const parentId of [a, b, c, 'missing']) {
    assert.throws(() => store.updateRoleFolders({ action: 'move-folder', id: a, parentId }));
  }
  assert.throws(() => store.updateRoleFolders({ action: 'move-folder', id: d, parentId: b }));
  assert.throws(() => store.updateRoleFolders({ action: 'move-role', id: store.state.roles[0].id, parentId: 'missing' }));
  assert.throws(() => store.updateRoleFolders({ action: 'move-role', id: 'missing', parentId: b }));
  assert.deepEqual(store.snapshot(), before);
});

function deletion(store, id, options) {
  const preview = store.updateRoleFolders({ action: 'preview-delete', id }, options);
  return { action: 'delete', id, preview };
}

test('delete a whole subtree and its references but preserve siblings and disbanded history', t => {
  const store = fixture(t);
  const [first, second, keep] = store.state.roles;
  const root = add(store, 'Engineering');
  const child = add(store, 'Tools', root);
  const leaf = add(store, 'Tests', child);
  const sibling = add(store, 'Tests', root);
  const move = (role, parentId) => store.updateRoleFolders({ action: 'move-role', id: role.id, parentId });
  move(first, child);
  move(second, leaf);
  move(keep, sibling);
  const project = store.state.projects[0];
  project.roleDuties = { [first.id]: 'Build', [keep.id]: 'Review' };
  store.saveProject({ name: 'Other', directories: project.directories, roleIds: [second.id, keep.id] });
  const chat = store.createChat({ projectId: project.id, roleIds: [first.id, second.id] });
  chat.disbandedAt = Date.now();
  const history = structuredClone(chat);
  store.state.workflowPriorities = [
    { id: 'discard', candidates: [{ roleId: second.id }] },
    { id: 'keep', candidates: [{ roleId: first.id }, { roleId: keep.id }] },
  ];
  const command = deletion(store, child);
  assert.deepEqual(command.preview.folders.map(item => item.id), [child, leaf]);
  assert.deepEqual(command.preview.roles, [first, second].map(({ id, name }) => ({ id, name })));
  store.updateRoleFolders(command);
  assert.deepEqual(store.state.roleFolders.map(item => item.id), [root, sibling]);
  assert.deepEqual(store.state.roles.map(role => role.id), [keep.id]);
  assert.equal(store.get('roles', keep.id).folderId, sibling);
  for (const item of store.state.projects) assert.deepEqual(item.roleIds, [keep.id]);
  assert.deepEqual(store.get('projects', project.id).roleDuties, { [keep.id]: 'Review' });
  assert.deepEqual(store.state.workflowPriorities, [{ id: 'keep', candidates: [{ roleId: keep.id }] }]);
  assert.deepEqual(store.get('chats', chat.id), history);
  const reopened = new Store(store.directory, store.directory);
  try {
    assert.deepEqual(reopened.state.roles.map(item => item.id), [keep.id]);
    assert.deepEqual(reopened.state.roleFolders.map(item => item.id), [root, sibling]);
    assert.deepEqual(reopened.get('chats', chat.id).roleIds, history.roleIds);
  } finally { reopened.close(); }
});

test('block the entire deletion for active group, direct chat or busy role, including after preview', t => {
  const store = fixture(t);
  const [free, busy, peer] = store.state.roles;
  const root = add(store, 'Engineering');
  const child = add(store, 'Testing', root);
  store.updateRoleFolders({ action: 'move-role', id: free.id, parentId: root });
  store.updateRoleFolders({ action: 'move-role', id: busy.id, parentId: child });
  const command = deletion(store, root);
  let touched = false;
  const options = { busyRole: id => id === busy.id, removeCredentials: () => { touched = true; } };
  const before = store.snapshot();
  assert.throws(() => deletion(store, root, options), error => error.message.includes(busy.name));
  assert.throws(() => store.updateRoleFolders(command, options), error => error.message.includes(busy.name));
  assert.throws(() => store.deleteRole(busy.id, options));
  assert.deepEqual(store.snapshot(), before);
  const projectId = store.state.projects[0].id;
  store.createChat({ projectId, roleIds: [busy.id, peer.id], name: 'Team discussion' });
  store.createChat({ projectId, roleIds: [busy.id], name: 'Direct thread' });
  const after = store.snapshot();
  const hasBlockers = error => [busy.name, 'Team discussion', 'Direct thread'].every(part => error.message.includes(part));
  const idle = { ...options, busyRole: () => false };
  assert.throws(() => deletion(store, root), hasBlockers);
  assert.throws(() => store.updateRoleFolders(command, idle), hasBlockers);
  assert.throws(() => store.deleteRole(busy.id), hasBlockers);
  assert.equal(touched, false);
  assert.deepEqual(store.snapshot(), after);
});

test('an obsolete client or changed folder cannot delete newly added roles', t => {
  const store = fixture(t);
  const root = add(store, 'Engineering');
  const command = deletion(store, root);
  const role = store.state.roles[0];
  store.updateRoleFolders({ action: 'move-role', id: role.id, parentId: root });
  const before = store.snapshot();
  assert.throws(() => store.updateRoleFolders({ action: 'delete', id: root }));
  assert.throws(() => store.updateRoleFolders(command));
  assert.deepEqual(store.snapshot(), before);
  store.updateRoleFolders({ action: 'move-role', id: role.id, parentId: '' });
  store.updateRoleFolders(deletion(store, root));
  assert.equal(store.state.roleFolders.length, 0);
  assert.equal(store.state.roles.length, before.roles.length);
});

test('a failed write restores the complete folder, project references and credentials', t => {
  const { Vault } = require('../workbench/locations.cjs');
  const store = fixture(t);
  const vault = new Vault(store.directory, { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value) });
  const [first, second, keep] = store.state.roles;
  const keys = ['api:' + first.id, 'slack:' + second.id, 'api:' + keep.id];
  for (const key of keys) vault.set(key, 'test-only');
  const root = add(store, 'Folder');
  for (const role of [first, second]) store.updateRoleFolders({ action: 'move-role', id: role.id, parentId: root });
  const options = { removeCredentials: ids => vault.removeMany(ids.flatMap(id => ['api:' + id, 'slack:' + id])) };
  const before = store.snapshot();
  const remove = () => store.updateRoleFolders(deletion(store, root), options);
  const save = store.save;
  store.save = () => { throw new Error('Disk full'); };
  assert.throws(remove, /Disk full/);
  store.save = save;
  assert.deepEqual(store.snapshot(), before);
  const restored = new Vault(store.directory);
  assert(keys.every(key => restored.has(key) && vault.has(key)));
  remove();
  const reloaded = new Vault(store.directory);
  assert.deepEqual(keys.map(key => reloaded.has(key)), [false, false, true]);
});
