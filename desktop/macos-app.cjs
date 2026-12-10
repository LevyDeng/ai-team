const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

function prepareMacApp(binary, runtime) {
  const source = path.dirname(path.dirname(path.dirname(binary)));
  const sourceInfo = path.join(source, 'Contents', 'Info.plist');
  const icon = path.join(__dirname, 'workbench', 'icons', 'app-icon-v2.icns');
  const version = fs.statSync(binary);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([binary, version.ino, version.size, version.mtimeMs, 'ai-team-brand-1']))
    .update(fs.readFileSync(sourceInfo))
    .update(fs.readFileSync(icon)).digest('hex').slice(0, 20);
  const cache = path.join(runtime, 'macos-apps', fingerprint);
  const bundleName = 'AI 小队.app';
  const bundle = path.join(cache, bundleName);
  const executable = path.relative(source, binary);
  const target = path.join(bundle, executable);
  if (fs.existsSync(target)) return target;

  fs.mkdirSync(cache, { recursive: true });
  const staging = fs.mkdtempSync(path.join(cache, '.building-'));
  const stagedBundle = path.join(staging, bundleName);
  try {
    execFileSync('/usr/bin/ditto', [source, stagedBundle]);
    const plist = path.join(stagedBundle, 'Contents', 'Info.plist');
    // Preserve the runtime bundle identity and executable used by the existing credential store and worker.
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleDisplayName', '-string', 'AI 小队', plist]);
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIconFile', '-string', 'ai-team.icns', plist]);
    fs.copyFileSync(icon, path.join(stagedBundle, 'Contents', 'Resources', 'ai-team.icns'));
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements', stagedBundle]);
    try { fs.renameSync(stagedBundle, bundle); }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !fs.existsSync(target)) throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return target;
}

module.exports = { prepareMacApp };
