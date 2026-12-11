const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

const gitAsync = promisify(execFile);
const officialOrigin = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)LevyDeng\/ai-team(?:\.git)?\/?$/i;
const sha = /^[0-9a-f]{40,64}$/;

class SourceUpdate {
  constructor(root, origin = officialOrigin) {
    this.root = root;
    this.origin = origin;
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
    // Never apply an update against a Git index or worktree inherited from the shell.
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) delete env[key];
    this.options = { cwd: root, env, encoding: 'utf8', timeout: 10000, windowsHide: true };
  }

  git(...args) {
    return execFileSync('git', args, { ...this.options, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }

  verifyCheckout(expectedHead) {
    if (!fs.existsSync(path.join(this.root, '.git'))) throw new Error('源码 ZIP 不支持应用内更新，请先改用 Git 克隆安装。');
    try { this.git('--version'); }
    catch { throw new Error('未能运行 Git，请确认 Git 已安装。'); }
    let head, root, branch, upstream, origin;
    try {
      root = this.git('rev-parse', '--show-toplevel');
      branch = this.git('symbolic-ref', '--quiet', '--short', 'HEAD');
      upstream = this.git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
      origin = this.git('remote', 'get-url', 'origin');
      head = this.git('rev-parse', '--verify', 'HEAD');
    } catch { throw new Error('仅支持跟踪官方 origin/main 的 main 分支。请使用官方仓库的 Git 克隆版。'); }
    if (fs.realpathSync(root) !== fs.realpathSync(this.root) || branch !== 'main' || upstream !== 'origin/main' ||
        !this.origin.test(origin) || !sha.test(head)) {
      throw new Error('仅支持跟踪官方 origin/main 的 main 分支。请使用官方仓库的 Git 克隆版。');
    }
    if (expectedHead && head !== expectedHead) throw new Error('检查后本地提交已变化，请重新检查更新。');
    if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'].some(name =>
      fs.existsSync(path.resolve(this.root, this.git('rev-parse', '--git-path', name)))) ||
      this.git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')) {
      throw new Error('Git 工作副本有未提交修改或正在合并。请先处理本地改动再更新；应用没有覆盖任何文件。');
    }
    return head;
  }

  async prepare({ tag, version }) {
    if (!/^v?\d+\.\d+\.\d+$/.test(tag) || tag.replace(/^v/, '') !== version) throw new Error('发布标签无效，无法更新。');
    const head = this.verifyCheckout();
    const ref = 'refs/ai-team/update/' + randomUUID();
    try {
      try {
        await gitAsync('git', ['-c', 'protocol.ext.allow=never', 'fetch', '--no-tags', '--no-recurse-submodules',
          '--no-write-fetch-head', 'origin', 'refs/tags/' + tag + ':' + ref], { ...this.options, timeout: 90000 });
      } catch (error) {
        console.warn('Git release fetch failed:', error.code, error.stderr);
        throw new Error('无法从官方仓库获取发布标签，请检查 Git 网络连接后重试。');
      }
      const target = this.git('rev-parse', '--verify', ref + '^{commit}');
      let targetVersion;
      try { targetVersion = JSON.parse(this.git('show', target + ':desktop/package.json')).version; }
      catch { /* Invalid release tree. */ }
      if (!sha.test(target) || targetVersion !== version) throw new Error('发布标签和应用版本不一致，已停止更新。');
      this.verifyCheckout(head);
      try { this.git('merge-base', '--is-ancestor', head, target); }
      catch { throw new Error('当前提交无法直接快进到正式版本。请手动处理本地分支；应用没有覆盖任何文件。'); }
      return { head, target };
    } finally {
      try { this.git('update-ref', '-d', ref); } catch (error) { console.warn('Failed to remove temporary update ref:', error.message); }
    }
  }

  apply({ head, target }) {
    this.verifyCheckout(head);
    try {
      // Strict fast-forward: do not do a three-way merge, run local hooks, or overwrite ignored files.
      this.git('-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', target);
    } catch (error) {
      console.warn('Git release fast-forward failed:', error.code, error.stderr);
      throw new Error('无法快进更新。请检查本地改动、被忽略的同名文件或目录权限，再重试。');
    }
  }
}

module.exports = { SourceUpdate };
