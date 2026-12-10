const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function providerUrl(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname)))) {
    throw new Error('Use an HTTPS API base URL, or HTTP on localhost.');
  }
  return url;
}

function localEndpoint(value) {
  try { return loopback.has(providerUrl(value).hostname); } catch { return false; }
}

function sameEndpoint(previous, next) {
  const base = role => String(role.baseUrl || '').trim().replace(/\/+$/, '');
  return Boolean(previous && previous.provider === next.provider && base(previous) === base(next));
}

function authHeaders(key) {
  return key ? { Authorization: 'Bearer ' + key } : {};
}

function saveProviderCredential(vault, previous, role, { apiKey, clearApiKey } = {}) {
  const id = 'api:' + role.id;
  const key = String(apiKey || '').trim();
  if (role.provider !== 'native' && !clearApiKey && key) vault.set(id, key);
  else if ((clearApiKey || !sameEndpoint(previous, role)) && vault.has(id)) vault.remove(id);
}

module.exports = { providerUrl, localEndpoint, sameEndpoint, authHeaders, saveProviderCredential };
