(() => {
  const tokens = new Intl.NumberFormat('zh-CN');
  const date = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const known = value => Number.isSafeInteger(value) && value >= 0;
  const hasInput = usage => known(usage?.inputTokens) && usage.inputTokens > 0;
  const percent = usage => hasInput(usage) && known(usage?.cachedInputTokens)
    ? Math.round(100 * usage.cachedInputTokens / usage.inputTokens) + '%' : '未提供';

  function expiryText(entry) {
    const at = entry?.estimatedExpiresAt;
    if (!Number.isFinite(at) || at <= 0 || Number.isNaN(new Date(at).getTime())) return '';
    const bound = { minimum: '不早于', maximum: '最晚至' }[entry.expiryBound] || '';
    return (entry.expiryScope === 'write' ? '新写入部分' : '') + '预计过期' + (bound ? '（' + bound + '）' : '') + ' ' + date.format(at);
  }

  function message({ cacheUsage: usage, cacheRequests: requests }) {
    const count = Array.isArray(requests) ? requests.length : 0;
    if (!hasInput(usage) && !count) return undefined;
    const label = count === 1 ? '缓存命中 ' + percent(requests[0])
      : (count ? count + ' 次请求' : '本轮汇总') + ' · 缓存命中 ' + percent(usage);
    return {
      summary: [label, count === 1 && expiryText(requests[0])].filter(Boolean).join(' · '),
      rows: (count ? requests : [usage]).map(entry => [
        '缓存命中 ' + percent(entry),
        hasInput(entry) && '命中 ' + (known(entry.cachedInputTokens) ? tokens.format(entry.cachedInputTokens) : '未提供') + ' / 输入 ' + tokens.format(entry.inputTokens),
        '输出 ' + (known(entry?.outputTokens) ? tokens.format(entry.outputTokens) : '未提供'),
        expiryText(entry),
      ].filter(Boolean).join(' · ')),
    };
  }

  function workflow(usage) {
    if (!hasInput(usage)) return '';
    return '本次运行 · ' + usage.steps + ' 步有缓存统计 · 输入 ' + tokens.format(usage.inputTokens) +
      ' · 缓存命中 ' + percent(usage);
  }

  const view = { message, workflow };
  if (typeof window !== 'undefined') window.relayCacheUsage = view;
  if (typeof module !== 'undefined' && module.exports) module.exports = view;
})();
