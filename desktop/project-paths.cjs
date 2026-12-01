const fs = require('node:fs/promises');
const path = require('node:path');

function isAbsoluteLocal(value, platform = process.platform) {
  return platform === 'win32' ? /^[a-z]:[\\/]/i.test(value) : value.startsWith('/');
}

async function localRoot(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\0\r\n]/.test(value)) throw new Error('Invalid local project folder.');
  const folder = value.trim();
  if (!folder) return '';
  if (!isAbsoluteLocal(folder)) {
    throw new Error(process.platform === 'win32' ? 'Choose an absolute local drive folder.' : 'Choose an absolute local folder.');
  }
  try {
    const resolved = await fs.realpath(folder);
    if (!(await fs.stat(resolved)).isDirectory()) throw new Error('Not a folder.');
    return resolved;
  } catch { throw new Error('Local project folder does not exist.'); }
}

async function resolveProjectPath(root, value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\0\r\n]/.test(value) || /^[\\/]{2}/.test(value)) throw new Error('Invalid local project path.');
  const filename = require('./path-links.js').normalize(value);
  const absolute = isAbsoluteLocal(filename);
  if (!absolute && /^[a-z]:[\\/]/i.test(filename)) throw new Error('This path belongs to a different operating system.');
  if (!absolute && /^(?:[\\/]|~[\\/])/.test(filename)) {
    throw new Error(process.platform === 'win32' ? 'This path requires a local drive letter.' : 'Use an absolute local path.');
  }
  if (!absolute && !root) throw new Error('Set a local project folder first.');
  const candidate = absolute ? path.normalize(filename) : path.resolve(await localRoot(root), filename);
  let target;
  try { target = await fs.realpath(candidate); } catch { throw new Error('This path does not exist on this computer.'); }
  return target;
}

module.exports = { localRoot, resolveProjectPath, isAbsoluteLocal };
