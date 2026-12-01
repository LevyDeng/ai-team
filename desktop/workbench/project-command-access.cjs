const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { validateDirectory, directoryStillExists, permittedName, inspect, sameFile } = require('./directory-access.cjs');

const runtimes = new Map([
  ['node', { image: 'node:22-bookworm-slim', programs: ['node', 'npm'] }],
  ['python', { image: 'python:3.12-slim', programs: ['python', 'python3'] }],
]);
const projectCommandTools = new Set(['RequestProjectCommands', 'CheckProjectCommands', 'RunProjectCommand', 'GetProjectCommandResult']);
const ignoredDirectory = /^(?:\.tmp|\.cache|\.docker|\.venv|\.pytest_cache|\.tox|__pycache__|node_modules)$/i;
const snapshotLimit = 128 * 1024 * 1024;
const outputLimit = 32 * 1024;
const approvalTimeout = 120_000;
const commandTimeout = 90_000;
const maxGrants = 32;
const maxResults = 32;
const proxyVariables = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'NO_PROXY', 'ALL_PROXY'];

function approvedCommands(runtime, commands, reason) {
  if (!runtime || !Array.isArray(commands) || !commands.length || commands.length > 6 ||
      typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
    throw new Error('请选择 Node.js 或 Python，填写申请原因，并提交 1 到 6 条项目命令。');
  }
  const normalized = commands.map(item => {
    const { program, args } = item || {};
    if (!runtime.programs.includes(program) || !Array.isArray(args) || args.length > 32 ||
        args.some(arg => typeof arg !== 'string' || arg.length > 500 || /[\p{Cc}\p{Cf}]/u.test(arg))) {
      throw new Error('命令必须使用所选运行环境的程序，每个参数需单独填写。');
    }
    return { program, args: [...args] };
  });
  if (JSON.stringify(normalized).length > 1200) throw new Error('命令参数太长，请拆成多次申请。');
  return normalized;
}

async function snapshotProject(grant, destination, signal) {
  let bytes = 0;
  let count = 0;
  const copyDirectory = async (source, target, depth) => {
    signal.throwIfAborted();
    if (depth > 40) throw new Error('项目目录层级过深，无法创建命令快照。');
    const entries = await fs.opendir(source);
    for await (const entry of entries) {
      signal.throwIfAborted();
      if (++count > 10_000) throw new Error('项目快照超过 10,000 个目录项，请选择更小的项目目录。');
      if (!permittedName(entry.name) || (entry.isDirectory() && ignoredDirectory.test(entry.name))) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      const input = path.join(source, entry.name);
      const output = path.join(target, entry.name);
      let stat;
      try { stat = inspect(input); } catch { continue; }
      if (entry.isDirectory() && stat.isDirectory()) {
        await fs.mkdir(output);
        await copyDirectory(input, output, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      const file = await fs.open(input, 'r');
      try {
        const opened = await file.stat();
        if (!sameFile(opened, stat) || !sameFile(opened, inspect(input)) || opened.nlink !== 1) {
          throw new Error('建立快照时项目文件发生了变化，请重试。');
        }
        if (opened.size > snapshotLimit - bytes) throw new Error('项目快照超过 128 MiB，请选择更小的项目目录。');
        const data = Buffer.alloc(opened.size);
        let cursor = 0;
        while (cursor < data.length) {
          signal.throwIfAborted();
          const { bytesRead } = await file.read(data, cursor, data.length - cursor, cursor);
          if (!bytesRead) break;
          cursor += bytesRead;
        }
        const after = await file.stat();
        if (cursor !== data.length || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) {
          throw new Error('建立快照时项目文件发生了变化，请重试。');
        }
        bytes += data.length;
        await fs.writeFile(output, data, { flag: 'wx' });
      } finally {
        await file.close();
      }
    }
  };
  if (!directoryStillExists(grant)) throw new Error('项目目录已变更，请重新申请命令权限。');
  await copyDirectory(grant.directory, destination, 0);
  if (!directoryStillExists(grant)) throw new Error('项目目录已变更，请重新申请命令权限。');
}

function runDocker(docker, args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(docker, ['--context', 'desktop-linux', ...args], { windowsHide: true, signal });
    const chunks = [];
    let length = 0;
    let truncated = false;
    const append = chunk => {
      const remaining = outputLimit - length;
      if (chunk.length > remaining) truncated = true;
      if (remaining <= 0) return;
      const part = chunk.subarray(0, remaining);
      chunks.push(part);
      length += part.length;
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    let error;
    child.once('error', value => { error = value; });
    child.once('close', exitCode => {
      if (error) reject(error);
      else resolve({ exitCode, output: Buffer.concat(chunks).toString('utf8'), truncated });
    });
  });
}

async function executeProjectCommand(grant, command, signal) {
  const docker = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'resources', 'bin', 'docker.exe');
  const run = (args, abortSignal) => runDocker(docker, args, abortSignal);
  const container = 'ai-team-project-' + randomUUID();
  const tempRoot = await fs.realpath(os.tmpdir());
  const snapshot = await fs.mkdtemp(path.join(tempRoot, 'ai-team-project-'));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(commandTimeout)]);
  let createAttempted = false;
  try {
    await snapshotProject(grant, snapshot, deadline);
    deadline.throwIfAborted();
    createAttempted = true;
    const created = await run([
      'create', '--rm', '--pull=never', '--name', container, '--network=none', '--read-only',
      '--security-opt=no-new-privileges', '--cap-drop=ALL', '--pids-limit=128', '--memory=1g', '--cpus=2',
      '--log-driver=none', '--user=1000:1000', '--env', 'HOME=/tmp',
      ...proxyVariables.flatMap(name => ['--env', name + '=', '--env', name.toLowerCase() + '=']),
      '--tmpfs', '/workspace:rw,exec,nosuid,nodev,size=512m,mode=1777',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
      '--volume', snapshot + ':/input:ro', '--workdir', '/workspace',
      '--entrypoint', '/usr/bin/timeout', grant.runtime.image, '--kill-after=2s', '90s', '/bin/sh',
      '-c', 'cp -R /input/. /workspace/ && exec "$@"', 'ai-team-project', command.program, ...command.args,
    ], deadline);
    if (created.exitCode !== 0) {
      throw new Error(`无法创建命令容器。请确认 Docker Desktop 已启动，并已准备镜像 ${grant.runtime.image}。\n${created.output}`);
    }
    deadline.throwIfAborted();
    return await run(['start', '--attach', container], deadline);
  } catch (error) {
    if (signal.aborted) throw new Error('命令权限已收回。');
    if (deadline.aborted) throw new Error('项目命令超过 90 秒，已停止。');
    if (error.code === 'ENOENT') throw new Error('找不到 Docker Desktop，请安装并启动后重试。');
    throw error;
  } finally {
    if (createAttempted) await run(['rm', '--force', container], AbortSignal.timeout(8000)).catch(() => {});
    const resolved = await fs.realpath(snapshot).catch(() => '');
    if (resolved === snapshot && path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('ai-team-project-')) {
      await fs.rm(resolved, { recursive: true, force: true }).catch(() => {});
    }
  }
}

class ProjectCommandAccess {
  constructor({ approve, changed, execute = executeProjectCommand }) {
    Object.assign(this, { approve, changed, execute });
    this.grants = new Map();
    this.results = new Map();
    this.running = null;
    this.closed = false;
  }

  handles(name) {
    return projectCommandTools.has(name);
  }

  request(principal, args) {
    const { directory, stat } = validateDirectory(args.directory);
    const runtime = runtimes.get(args.runtime);
    const commands = approvedCommands(runtime, args.commands, args.reason);
    if ([...this.grants.values()].some(grant => grant.status === 'pending')) {
      throw new Error('已有一项命令申请等待本机确认。');
    }
    for (const [id, grant] of this.grants) if (grant.status === 'denied') this.grants.delete(id);
    if (this.grants.size >= maxGrants) throw new Error('请先收回不再使用的项目命令权限。');
    const commandGrantId = randomUUID();
    const controller = new AbortController();
    const grant = { principal, directory, stat, runtime, commands, controller, status: 'pending' };
    this.grants.set(commandGrantId, grant);
    const timer = setTimeout(() => controller.abort(), approvalTimeout);
    timer.unref();
    const deny = () => {
      if (grant.status === 'pending') { grant.status = 'denied'; this.changed(); }
    };
    controller.signal.addEventListener('abort', deny, { once: true });
    const reason = args.reason.replace(/[\p{Cc}\p{Cf}]/gu, ' ');
    Promise.resolve().then(() => controller.signal.aborted ? false : this.approve({
      directory, commands, image: runtime.image, reason, signal: controller.signal,
    })).then(allowed => {
      if (controller.signal.aborted || this.closed) return;
      grant.status = allowed && directoryStillExists(grant) ? 'approved' : 'denied';
      this.changed();
    }).catch(deny).finally(() => clearTimeout(timer));
    this.changed();
    return { commandGrantId, status: 'pending' };
  }

  call(principal, name, args) {
    if (this.closed) throw new Error('本机命令权限通道已关闭。');
    if (name === 'RequestProjectCommands') return this.request(principal, args);
    const grant = this.grants.get(args.commandGrantId);
    if (!grant || grant.principal !== principal) throw new Error('命令授权不存在或已收回，请重新申请。');
    if (grant.status === 'approved' && !directoryStillExists(grant)) {
      grant.status = 'denied';
      grant.controller.abort();
      this.changed();
    }
    if (name === 'CheckProjectCommands') {
      return { status: grant.status, directory: grant.directory, commands: grant.commands };
    }
    if (grant.status !== 'approved') throw new Error('命令授权尚未批准或已经失效。');
    if (name === 'GetProjectCommandResult') {
      const job = this.results.get(args.runId);
      if (job?.grant !== grant) throw new Error('没有找到这次命令执行。');
      return job.result;
    }
    const index = args.commandNumber - 1;
    if (name !== 'RunProjectCommand' || !Number.isInteger(args.commandNumber) || !grant.commands[index] ||
        Object.keys(args).some(key => key !== 'commandGrantId' && key !== 'commandNumber')) {
      throw new Error('请选择已批准的命令编号。');
    }
    if (this.running) throw new Error('已有项目命令正在运行，请稍后再试。');
    const runId = randomUUID();
    const job = { grant, result: { status: 'running' } };
    this.running = job;
    if (this.results.size >= maxResults) this.results.delete(this.results.keys().next().value);
    this.results.set(runId, job);
    job.completion = Promise.resolve().then(() => {
      grant.controller.signal.throwIfAborted();
      return this.execute(grant, grant.commands[index], grant.controller.signal);
    }).then(
      result => { job.result = { status: 'finished', ...result }; },
      error => { job.result = { status: 'failed', error: error.code ? '无法访问项目快照或启动命令容器。' : error.message }; }
    ).finally(() => { this.running = null; });
    return { runId, status: 'running' };
  }

  summary() {
    return [...this.grants.values()].filter(grant => grant.status !== 'denied').map(
      ({ directory, commands, status }) => ({ directory, count: commands.length, status })
    );
  }

  waitForRunning() {
    return this.running?.completion;
  }

  revoke() {
    const grants = [...this.grants.values()];
    this.grants.clear();
    this.results.clear();
    for (const grant of grants) grant.controller.abort();
    this.changed();
    return this.waitForRunning();
  }

  close() {
    this.closed = true;
    return this.revoke();
  }
}

module.exports = { ProjectCommandAccess };
