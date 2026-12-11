const fs = require('node:fs');
const path = require('node:path');
const { atomic } = require('./store.cjs');

const valid = value => value === 'legacy' || value === 'v2';
const prefFile = directory => path.join(directory, 'interface.json');
function select({ directory, argv = [], smoke = false, available = false }) {
  if (!available || smoke) return 'legacy';
  const flag = argv.findLast(arg => arg.startsWith('--ui='))?.slice(5);
  if (valid(flag)) return flag;
  try {
    const pref = JSON.parse(fs.readFileSync(prefFile(directory), 'utf8'));
    if (valid(pref.mode)) return pref.mode;
  } catch {}
  return 'legacy';
}
function save(directory, mode) {
  if (!valid(mode)) throw new Error('无效的界面版本。');
  atomic(prefFile(directory), { mode });
}
function relaunchArgs(argv) { return argv.slice(1).filter(arg => !arg.startsWith('--ui=')); }
module.exports = { select, valid, save, relaunchArgs };
