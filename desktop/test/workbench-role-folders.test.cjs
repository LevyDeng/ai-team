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

test('deleting a folder promotes children and roles safely and rolls back failed writes', t => {
  const store = fixture(t);
  const { id } = store.state.roles[0];
  const a = add(store, 'A');
  const b = add(store, 'B', a);
  const c = add(store, 'C', b);
  const d = add(store, 'C', a);
  store.updateRoleFolders({ action: 'move-role', id, parentId: b });
  const remove = () => store.updateRoleFolders({ action: 'delete', id: b });
  assert.throws(remove);
  store.updateRoleFolders({ action: 'move-folder', id: d, parentId: '' });
  const before = store.snapshot();
  const save = store.save;
  store.save = () => { throw new Error('Disk full'); };
  assert.throws(remove, /Disk full/);
  store.save = save;
  assert.deepEqual(store.snapshot(), before);
  remove();
  assert.equal(store.get('roles', id).folderId, a);
  assert.equal(store.state.roleFolders.find(folder => folder.id === c).parentId, a);
  assert.throws(() => store.updateRoleFolders({ action: 'delete', id: a }));
  store.updateRoleFolders({ action: 'delete', id: d });
  store.updateRoleFolders({ action: 'delete', id: a });
  assert.equal(store.get('roles', id).folderId, undefined);
  assert.equal(store.state.roles.length, before.roles.length);
});
