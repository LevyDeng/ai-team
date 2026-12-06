const fs = require('node:fs');
const path = require('node:path');

function createRuntimeDirectory(prefix) {
  const runtime = path.resolve(__dirname, '../../../.runtime');
  fs.mkdirSync(runtime, { recursive: true });
  return fs.mkdtempSync(path.join(runtime, prefix));
}

module.exports = { createRuntimeDirectory };
