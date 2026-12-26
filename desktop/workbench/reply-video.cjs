const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { localRoot } = require('../project-paths.cjs');
const { links, normalize } = require('../path-links.js');
const { findProjectPaths } = require('./path-resolution.cjs');

const types = new Map([['.mp4', 'video/mp4'], ['.webm', 'video/webm']]);
const videoType = reference => types.get(path.extname(reference).toLowerCase());
const referenceKey = reference => createHash('sha256').update(reference).digest('hex');
const unavailable = '找不到可播放的视频。请确认文件在本机的项目目录内，并在回复中链接到该文件。';
function problem(message = unavailable, statusCode = 404) {
  return Object.assign(new Error(message), { statusCode });
}

function replyReferences(message) {
  const references = new Set();
  function add(value) {
    try {
      const reference = normalize(value);
      if (videoType(reference) && references.size < 24) references.add(reference);
    } catch {}
  }
  for (const item of links(String(message.text || '').slice(0, 65536))) {
    if (item.kind === 'local') add(item.value);
  }
  if (message.kind === 'skill') for (const file of message.files || []) add(file.path);
  return [...references];
}

function source(store, chatId, messageId) {
  const chat = store.state.chats.find(row => row.id === chatId);
  const message = chat?.messages.find(row => row.id === messageId && ['assistant', 'skill'].includes(row.kind));
  const project = message && store.state.projects.find(row => row.id === chat.projectId);
  if (!project) throw problem();
  const roots = (require('./project-directories.cjs').projectForChat(project,chat).directories || []).filter(row => row.locationId === 'local').map(row => row.path);
  return { roots, references: replyReferences(message) };
}

function contains(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function openVideo(reference, directories) {
  if (!reference || !directories.length) throw problem();
  const roots = [...new Set((await Promise.all(directories.map(root => localRoot(root).catch(() => null)))).filter(Boolean))];
  const { candidates } = await findProjectPaths(reference, roots, { search: false }).catch(() => ({ candidates: [] }));
  const file = candidates.length === 1 && candidates[0];
  const type = videoType(reference);
  if (!file || file.directory || !type || type !== videoType(file.path) || !roots.some(root => contains(root, file.path))) throw problem();
  const handle = await fs.open(file.path, 'r').catch(() => { throw problem(); });
  try {
    const info = await handle.stat();
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 12) throw problem();
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const matches = type === 'video/mp4' ? header.toString('ascii', 4, 8) === 'ftyp' :
      header.readUInt32BE(0) === 0x1a45dfa3;
    if (bytesRead !== 12 || !matches) throw problem('文件不是可播放的 MP4 或 WebM 视频。', 415);
    return { handle, size: info.size, type };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function prepareReplyVideo(store, chatId, messageId, value) {
  const { roots, references } = source(store, chatId, messageId);
  const reference = normalize(value);
  if (!references.includes(reference)) throw problem();
  const { handle } = await openVideo(reference, roots);
  await handle.close();
  return { key: referenceKey(reference), name: reference.split(/[\\/]/).at(-1) };
}

function byteRange(value, size) {
  if (!value) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const first = Number(match[1]), last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  const start = match[1] ? first : Math.max(0, size - last);
  const end = match[1] && match[2] ? Math.min(last, size - 1) : size - 1;
  if (start >= size || start > end) return null;
  return { start, end, partial: true };
}

async function serveReplyVideo(store, query, req, res, stillAllowed) {
  const key = query.get('key');
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw problem();
  const { roots, references } = source(store, query.get('chat'), query.get('message'));
  const { handle, size, type } = await openVideo(references.find(item => referenceKey(item) === key), roots);
  try {
    if (!stillAllowed()) throw problem('连接授权已过期或已被撤销。', 401);
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' };
    const range = byteRange(req.headers.range, size);
    if (!range) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    const { start, end, partial } = range;
    headers['Content-Length'] = end - start + 1;
    if (partial) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    res.writeHead(partial ? 206 : 200, headers);
    if (req.method === 'HEAD') res.end();
    else await pipeline(handle.createReadStream({ start, end, autoClose: false }), res);
  } finally { await handle.close(); }
}

module.exports = { prepareReplyVideo, serveReplyVideo, videoType };
