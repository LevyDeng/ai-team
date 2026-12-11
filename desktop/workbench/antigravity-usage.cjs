const { execFile } = require('node:child_process');
const { stripVTControlCharacters } = require('node:util');
const vendors = require('./vendor-agents.cjs');
const remote = require('./remote-antigravity.cjs');

const source = 'antigravity-cli';
const timeout = 15000;
const result = (state, reason, windows = []) => ({ state, reason, windows, source, ...(state === 'ready' && { updatedAt: Date.now() }) });
const text = value => typeof value === 'string' ? value.trim().replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100) : '';
const usageVersion = value => {
  const match = stripVTControlCharacters(String(value)).trim().match(/(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(?=$|\s)/i);
  return !!match && (+match[1] > 1 || +match[1] === 1 && (+match[2] > 5 || +match[2] === 5 && +match[3] >= 28));
};
const authProblem = value => /\bnot (?:signed|logged) in\b|sign[- ]in required|login required|not authenticated|unauthenticated|authentication required|\b401\b/i.test(value);
function fail(value) {
  if (authProblem(value)) return result('not_signed_in', 'auth_required');
  if (/unknown (?:flag|option|command)|unrecognized (?:flag|option)/i.test(value)) return result('unsupported', 'agy_cli_version');
  if (/\b(?:timed out|timeout)\b/i.test(value)) return result('error', 'query_timeout');
  return result('error', 'query_failed');
}
function parseUsage(stdout) {
  let payload;
  const body = stripVTControlCharacters(String(stdout)).trim();
  try { payload = JSON.parse(body); }
  catch {
    // Some CLI builds emit startup banners before the JSON envelope.
    const start = body.indexOf('{'), end = body.lastIndexOf('}');
    if (start < 0 || end <= start) return fail(body);
    try { payload = JSON.parse(body.slice(start, end + 1)); } catch { return fail(body); }
  }
  if (String(payload?.status).toUpperCase() !== 'SUCCESS') {
    return fail([payload?.status, payload?.error?.message, payload?.error, payload?.response].filter(v => typeof v === 'string').join(' '));
  }
  const groups = payload.command?.data?.groups;
  const windows = [];
  if (Array.isArray(groups)) for (const [groupIndex, group] of groups.slice(0, 10).entries()) {
    const groupName = text(group?.name);
    if (!groupName || !Array.isArray(group.buckets)) continue;
    for (const [bucketIndex, bucket] of group.buckets.slice(0, 20).entries()) {
      const label = text(bucket?.name);
      if (!label) continue;
      const windowName = text(bucket.window).toLowerCase();
      const weekly = windowName === 'weekly' || !windowName && /weekly\b/i.test(label);
      const fiveHour = windowName === '5h' || !windowName && /five.hour|5.hour/i.test(label);
      const fraction = bucket.remaining_fraction;
      const validFraction = typeof fraction === 'number' && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1;
      const remainingCount = !validFraction && Number.isSafeInteger(bucket.remaining_amount) && bucket.remaining_amount >= 0
        ? bucket.remaining_amount : undefined;
      const time = bucket.reset_time;
      const resetsAt = typeof time === 'string' && /^\d{4}-\d\d-\d\dT/i.test(time) && Number.isFinite(Date.parse(time)) ? Date.parse(time) / 1000 : null;
      windows.push({
        id: 'agy:' + groupIndex + ':' + (text(bucket.id) || bucketIndex),
        label: groupName + ' · ' + (weekly ? '每周' : fiveHour ? '5 小时' : label),
        usedPercent: validFraction ? 100 * (1 - fraction) : null,
        ...(remainingCount !== undefined && { remainingCount }), resetsAt,
      });
    }
  }
  return windows.length ? result('ready', '', windows) : result('unsupported', 'usage_unavailable');
}
function runLocal(executable, args, env, cwd, children, run) {
  const launch = vendors.launch(executable, args, env);
  return new Promise((resolve, reject) => {
    const child = run(launch.command, launch.args, {
      env: launch.env, cwd, timeout, windowsHide: true, maxBuffer: 512 * 1024, encoding: 'utf8',
    }, (error, out, err) => {
      children.delete(child);
      if (error) reject(new Error(error.killed ? 'query timeout' : String(err || out || error.message)));
      else resolve(out);
    });
    children.add(child);
    child.stdin?.end();
  });
}
async function queryAntigravity(role, location, { agents, locations, network, cwd, children, run = execFile, find = vendors.find, findRemote = remote.runtime, closed = () => false }) {
  try {
    let invoke;
    if (location.type === 'local') {
      const executable = find(role);
      if (!executable) return result('unsupported', 'agy_cli_missing');
      const env = await network.environmentFor(role, agents.environment(role));
      invoke = args => runLocal(executable, args, env, cwd, children, run);
    } else if (vendors.supportsRemote('antigravity', location)) {
      const { executable } = await findRemote(locations, location, role.executable);
      if (!executable) return result('unsupported', 'agy_cli_missing');
      const policy = network.policy(role);
      invoke = args => locations.exec(location.id, remote.usageCommand(executable, args, policy), timeout);
    } else return result('unsupported', 'usage_unsupported');
    if (closed()) return result('error', 'query_failed');
    if (!usageVersion(await invoke(['--version']))) return result('unsupported', 'agy_cli_version');
    if (closed()) return result('error', 'query_failed');
    return parseUsage(await invoke(['usage', '--json']));
  } catch (error) {
    return fail(String(error?.message || ''));
  }
}
module.exports = { parseUsage, queryAntigravity, usageVersion };
