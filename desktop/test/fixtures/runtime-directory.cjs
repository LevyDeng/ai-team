const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function createRuntimeDirectory(prefix) {
  // Codex can exceed the Windows path limit in a nested checkout or an AppData build.
  const runtime = process.platform === 'win32' ? fs.realpathSync(os.homedir()) : path.resolve(__dirname, '../../../.runtime');
  fs.mkdirSync(runtime, { recursive: true });
  return fs.mkdtempSync(path.join(runtime, process.platform === 'win32' ? 'aiqa-' : prefix));
}

module.exports = { createRuntimeDirectory };
