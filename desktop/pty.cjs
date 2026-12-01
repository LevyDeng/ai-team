const fs = require('node:fs');
const path = require('node:path');

let macHelperPrepared = false;

function spawn(...args) {
  if (process.platform === 'darwin' && !macHelperPrepared) {
    const root = path.dirname(require.resolve('node-pty/package.json'));
    // node-pty 1.1.0 ships the macOS spawn helpers without executable bits.
    for (const relative of ['build/Release', 'build/Debug', 'prebuilds/darwin-' + process.arch]) {
      const helper = path.join(root, relative, 'spawn-helper');
      const stat = fs.statSync(helper, { throwIfNoEntry: false });
      if (stat?.isFile() && (stat.mode & 0o111) === 0) fs.chmodSync(helper, stat.mode | 0o111);
    }
    macHelperPrepared = true;
  }
  return require('node-pty').spawn(...args);
}

module.exports = { spawn };
