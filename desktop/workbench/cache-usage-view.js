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

  function expiryProgress(entry, now = Date.now()) {
    const minutes = entry?.estimatedTtlMinutes;
    if (!known(minutes) || !minutes) return;
    const remaining = entry.estimatedExpiresAt - now;
    const fraction = remaining / (minutes * 60_000);
    const expiry = expiryText(entry);
    if (!expiry || !(fraction > 0 && fraction <= 1)) return;
    const seconds = Math.ceil(remaining / 1000);
    const hours = Math.floor(seconds / 3600);
    const rest = (hours ? hours + '小时' : '') +
      (seconds >= 60 ? Math.floor(seconds / 60) % 60 + '分' : '') + seconds % 60 + '秒';
    const label = minutes % 60 ? minutes + '分' : minutes / 60 + '时';
    return {
      fraction, label, tier: Math.ceil(fraction * 5),
      description: '预计总时长 ' + label + ' · 约剩 ' + rest + ' · ' + expiry,
    };
  }

  function watchExpiry(node, entry, model, name) {
    let timer;
    function refresh() {
      const progress = entry && entry.model === model && expiryProgress(entry);
      node.hidden = !progress;
      if (!progress) return;
      node.textContent = progress.label;
      node.dataset.tier = progress.tier;
      node.style.setProperty('--remaining', progress.fraction * 100 + '%');
      node.title = name + ' · ' + progress.description;
      node.setAttribute('aria-label', name + '的预计缓存剩余时间');
      node.setAttribute('aria-valuenow', Math.round(progress.fraction * 100));
      node.setAttribute('aria-valuetext', progress.description);
      timer = setTimeout(refresh, Math.min(1000, entry.estimatedExpiresAt - Date.now()));
    }
    refresh();
    return () => clearTimeout(timer);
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

  const view = { message, workflow, expiryProgress, watchExpiry };
  if (typeof window !== 'undefined') window.relayCacheUsage = view;
  if (typeof module !== 'undefined' && module.exports) module.exports = view;
})();
