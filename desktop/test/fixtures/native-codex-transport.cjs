// Keep native login fixtures local even if a newer Codex disregards a provider override.
function routeNativeCodexFixture(prepared, gateway) {
  const endpoint = new URL(gateway.url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') throw new Error('Native fixture must use loopback.');
  const block = 'http://127.0.0.1:1';
  Object.assign(prepared.env, {
    HTTP_PROXY: block, HTTPS_PROXY: block, ALL_PROXY: block,
    http_proxy: block, https_proxy: block, all_proxy: block,
    NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
  });
  prepared.extra.push('-c', 'model_providers.relay_native_http.base_url='+JSON.stringify(gateway.url));
}
module.exports = { routeNativeCodexFixture };
