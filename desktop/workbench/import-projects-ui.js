// Import existing Codex CLI & Claude Code projects (with their independent sessions) into AI Team.
(() => {
  if (!window.desk) return;
  const api = window.desk;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  let latestSnapshot = null;
  let dialogEl = null;
  let scanState = {
    loading: false,
    importing: false,
    error: '',
    locationId: 'local',
    engines: { codex: true, claude: true },
    codexHome: '',
    claudeDir: '',
    filter: '',
    globalMerge: 'merge', // 'merge' | 'new'
    roleMap: { codex: '__auto__', claude: '__auto__' },
    result: null,
    projectSelected: new Map(),
    projectNameOverrides: new Map(),
    projectMergeTarget: new Map(),
    sessionSelected: new Map(),
    expandedProjects: new Set(),
  };

  function supportedLocations() {
    const list = latestSnapshot?.locations || [];
    return list.filter(l => l.type === 'local' || (l.type === 'ssh' && l.os === 'linux'));
  }

  function defaultRoleFor(locationId, engine) {
    const roles = (latestSnapshot?.roles || []).filter(r => r.enabled !== false && r.locationId === locationId && r.engine === engine);
    const native = roles.find(r => r.provider === 'native');
    return (native || roles[0])?.id || '__auto__';
  }

  function roleOptionsHtml(locationId, engine, selected) {
    const roles = (latestSnapshot?.roles || []).filter(r => r.enabled !== false);
    const matching = roles.filter(r => r.locationId === locationId && r.engine === engine);
    const others = roles.filter(r => !(r.locationId === locationId && r.engine === engine));
    const label = engine === 'codex' ? 'Codex' : 'Claude';
    return [
      `<option value="__auto__" ${selected === '__auto__' ? 'selected' : ''}>自动匹配或新建默认 ${label} 角色</option>`,
      ...matching.map(r => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.name)}（推荐 · 同位置）</option>`),
      ...(others.length ? [`<optgroup label="其他角色">${others.map(r => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</optgroup>`] : []),
    ].join('');
  }

  function sessionKey(projectKey, session) {
    return `${projectKey}::${session.engine}::${session.sessionId}`;
  }

  function seedSelectionsFromScan(result) {
    scanState.projectSelected.clear();
    scanState.projectNameOverrides.clear();
    scanState.projectMergeTarget.clear();
    scanState.sessionSelected.clear();
    scanState.expandedProjects.clear();

    for (const proj of result.projects || []) {
      const hasNewSession = proj.sessions.some(s => !s.alreadyImported);
      scanState.projectSelected.set(proj.key, hasNewSession);
      scanState.projectNameOverrides.set(proj.key, proj.name);
      const defaultMerge = scanState.globalMerge === 'merge' && proj.existingMatches?.length
        ? proj.existingMatches[0].id
        : '';
      scanState.projectMergeTarget.set(proj.key, defaultMerge);
      for (const s of proj.sessions) {
        scanState.sessionSelected.set(sessionKey(proj.key, s), !s.alreadyImported);
      }
    }
  }

  function computeSummary() {
    let newProjects = 0;
    let mergeProjects = 0;
    let sessions = 0;
    for (const proj of scanState.result?.projects || []) {
      if (!scanState.projectSelected.get(proj.key)) continue;
      if (scanState.projectMergeTarget.get(proj.key)) mergeProjects++;
      else newProjects++;
      for (const s of proj.sessions) {
        if (scanState.sessionSelected.get(sessionKey(proj.key, s))) sessions++;
      }
    }
    return { newProjects, mergeProjects, sessions, totalProjects: newProjects + mergeProjects };
  }

  function showToast(text) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toast._importTimer);
    toast._importTimer = setTimeout(() => { toast.hidden = true; }, 4500);
  }

  function ensureDialog() {
    if (dialogEl) return dialogEl;
    dialogEl = document.createElement('dialog');
    dialogEl.id = 'import-projects-dialog';
    dialogEl.setAttribute('aria-labelledby', 'import-projects-title');
    dialogEl.innerHTML = `
      <header class="dialog-header">
        <h2 id="import-projects-title">导入项目（Codex / Claude）</h2>
        <button type="button" id="import-projects-close" class="icon-button" title="关闭" aria-label="关闭">×</button>
      </header>
      <div id="import-projects-body"></div>`;
    dialogEl.querySelector('#import-projects-close').onclick = () => dialogEl.close();
    document.body.appendChild(dialogEl);
    return dialogEl;
  }

  async function runScan() {
    const engines = [];
    if (scanState.engines.codex) engines.push('codex');
    if (scanState.engines.claude) engines.push('claude');
    if (!engines.length) {
      scanState.error = '请至少勾选 Codex 或 Claude 之一。';
      renderDialog();
      return;
    }
    scanState.loading = true;
    scanState.error = '';
    renderDialog();
    try {
      const result = await api['project-import-scan']({
        locationId: scanState.locationId,
        engines,
        codexHome: scanState.codexHome,
        claudeDir: scanState.claudeDir,
      });
      scanState.result = result;
      seedSelectionsFromScan(result);
    } catch (err) {
      scanState.error = err?.message || '扫描失败，请检查位置连接与目录权限。';
      scanState.result = null;
    } finally {
      scanState.loading = false;
      renderDialog();
    }
  }

  async function runImport() {
    const result = scanState.result;
    if (!result) return;
    const selectedProjects = [];
    for (const proj of result.projects || []) {
      if (!scanState.projectSelected.get(proj.key)) continue;
      const chosenSessions = proj.sessions
        .filter(s => scanState.sessionSelected.get(sessionKey(proj.key, s)))
        .map(s => ({
          engine: s.engine,
          sessionId: s.sessionId,
          filePath: s.filePath,
          title: s.title,
          updatedAt: s.updatedAt,
        }));
      selectedProjects.push({
        cwd: proj.cwd,
        name: scanState.projectNameOverrides.get(proj.key) || proj.name,
        mergeProjectId: scanState.projectMergeTarget.get(proj.key) || '',
        sessions: chosenSessions,
      });
    }
    if (!selectedProjects.length) {
      scanState.error = '请先勾选要导入的项目。';
      renderDialog();
      return;
    }

    scanState.importing = true;
    scanState.error = '';
    renderDialog();
    try {
      const imported = await api['project-import-run']({
        locationId: result.locationId,
        codexHome: scanState.codexHome,
        claudeDir: scanState.claudeDir,
        roleMap: scanState.roleMap,
        projects: selectedProjects,
      });
      dialogEl?.close();
      const parts = [];
      if (imported.createdProjects?.length) parts.push(`新建 ${imported.createdProjects.length} 个项目`);
      if (imported.mergedProjects?.length) parts.push(`合并到 ${imported.mergedProjects.length} 个已有项目`);
      if (imported.createdChats?.length) parts.push(`导入 ${imported.createdChats.length} 条独立会话`);
      showToast('导入完成：' + (parts.join('，') || '已完成'));
      const firstProjectId = imported.projectIds?.[0];
      if (firstProjectId) {
        setTimeout(() => {
          const select = document.getElementById('project-select');
          if (select && [...select.options].some(opt => opt.value === firstProjectId)) {
            select.value = firstProjectId;
            select.dispatchEvent(new Event('change'));
          }
        }, 120);
      }
    } catch (err) {
      scanState.error = err?.message || '导入失败，请重试。';
      scanState.importing = false;
      renderDialog();
    }
  }

  function renderDialog() {
    if (!dialogEl) return;
    const body = dialogEl.querySelector('#import-projects-body');
    const locs = supportedLocations();
    const currentLoc = locs.find(l => l.id === scanState.locationId) || locs[0];
    if (currentLoc && currentLoc.id !== scanState.locationId) scanState.locationId = currentLoc.id;
    const isLocal = !currentLoc || currentLoc.type === 'local';
    const allProjects = scanState.result?.projects || [];
    const needle = scanState.filter.trim().toLowerCase();
    const visibleProjects = needle
      ? allProjects.filter(p => p.name.toLowerCase().includes(needle) || p.cwd.toLowerCase().includes(needle))
      : allProjects;
    const summary = computeSummary();
    const hasMatches = allProjects.some(p => p.existingMatches?.length);

    body.innerHTML = `
      <p id="imp-error" class="message-note" role="alert" ${scanState.error ? '' : 'hidden'}>${esc(scanState.error)}</p>

      <section class="imp-panel">
        <div class="imp-source-row">
          <label class="imp-field">
            <span>来源位置</span>
            <select id="imp-location" ${scanState.loading || scanState.importing ? 'disabled' : ''}>
              ${locs.map(l => {
                const state = latestSnapshot?.connectionStatus?.[l.id];
                const tag = l.type === 'local' ? '本机' : state === 'ready' ? 'Linux SSH · 已连接' : 'Linux SSH';
                return `<option value="${esc(l.id)}" ${l.id === scanState.locationId ? 'selected' : ''}>${esc(l.name)}（${tag}）</option>`;
              }).join('')}
            </select>
          </label>
          <div class="imp-engines">
            <label><input type="checkbox" id="imp-eng-codex" ${scanState.engines.codex ? 'checked' : ''}> Codex</label>
            <label><input type="checkbox" id="imp-eng-claude" ${scanState.engines.claude ? 'checked' : ''}> Claude</label>
          </div>
          <button type="button" id="imp-scan-btn" class="primary" ${scanState.loading || scanState.importing ? 'disabled' : ''}>
            ${scanState.loading ? '正在扫描…' : '扫描项目'}
          </button>
        </div>

        <details class="imp-advanced">
          <summary>手动指定来源数据目录（可选，留空自动使用默认目录）</summary>
          <div class="imp-dir-grid">
            <label>
              <span>Codex 数据目录（默认 ${esc(scanState.result?.codexHome || '~/.codex')}）</span>
              <div class="imp-path-row">
                <input id="imp-codex-home" type="text" value="${esc(scanState.codexHome)}" placeholder="留空使用默认 .codex 目录">
                ${isLocal ? '<button type="button" id="imp-pick-codex" class="quiet">选择</button>' : ''}
              </div>
            </label>
            <label>
              <span>Claude 数据目录（默认 ${esc(scanState.result?.claudeDir || '~/.claude')}）</span>
              <div class="imp-path-row">
                <input id="imp-claude-dir" type="text" value="${esc(scanState.claudeDir)}" placeholder="留空使用默认 .claude 目录">
                ${isLocal ? '<button type="button" id="imp-pick-claude" class="quiet">选择</button>' : ''}
              </div>
            </label>
          </div>
        </details>
      </section>

      <section class="imp-panel">
        <div class="imp-options-grid">
          <label class="imp-field">
            <span>Codex 会话绑定角色</span>
            <select id="imp-role-codex">${roleOptionsHtml(scanState.locationId, 'codex', scanState.roleMap.codex)}</select>
          </label>
          <label class="imp-field">
            <span>Claude 会话绑定角色</span>
            <select id="imp-role-claude">${roleOptionsHtml(scanState.locationId, 'claude', scanState.roleMap.claude)}</select>
          </label>
        </div>
        <div class="imp-merge-global">
          <span>相同路径项目合并选项：</span>
          <label><input type="radio" name="imp-global-merge" value="merge" ${scanState.globalMerge === 'merge' ? 'checked' : ''}> 合并到已有项目（会话各自独立，不合并）</label>
          <label><input type="radio" name="imp-global-merge" value="new" ${scanState.globalMerge === 'new' ? 'checked' : ''}> 创建为独立新项目</label>
        </div>
        <p class="hint" style="margin-top:4px;">仅当路径设置完全相同时允许合并到已有 AI 小队项目；导入的每条 Codex / Claude 会话都会保持为独立对话，不会与已有会话合并。</p>
      </section>

      <section class="imp-results">
        <div class="imp-results-bar">
          <input id="imp-filter" type="search" placeholder="筛选项目名或路径…" value="${esc(scanState.filter)}">
          <span class="hint">${scanState.loading ? '正在扫描…' : `共找到 ${allProjects.length} 个项目${hasMatches ? '（含相同路径已有项目）' : ''}`}</span>
          <button type="button" id="imp-select-all" class="quiet" ${!visibleProjects.length ? 'disabled' : ''}>全选</button>
          <button type="button" id="imp-select-none" class="quiet" ${!visibleProjects.length ? 'disabled' : ''}>取消全选</button>
        </div>

        <div class="imp-project-list">
          ${scanState.loading
            ? '<p class="hint imp-empty">正在读取该位置的 Codex / Claude 项目与会话列表…</p>'
            : !visibleProjects.length
              ? `<p class="hint imp-empty">${scanState.result ? '未找到符合条件的 Codex 或 Claude 项目。可尝试切换来源位置或手动指定数据目录。' : '请选择来源位置后点击「扫描项目」。'}</p>`
              : visibleProjects.map(proj => {
                  const checked = Boolean(scanState.projectSelected.get(proj.key));
                  const mergeId = scanState.projectMergeTarget.get(proj.key) || '';
                  const expanded = scanState.expandedProjects.has(proj.key);
                  const chosenCount = proj.sessions.filter(s => scanState.sessionSelected.get(sessionKey(proj.key, s))).length;
                  const newCount = proj.sessions.filter(s => !s.alreadyImported).length;
                  const counts = [
                    proj.codexCount ? `Codex ${proj.codexCount}` : '',
                    proj.claudeCount ? `Claude ${proj.claudeCount}` : '',
                  ].filter(Boolean).join(' · ');
                  return `
                    <div class="imp-project-card ${checked ? 'is-selected' : ''}" data-proj-key="${esc(proj.key)}">
                      <div class="imp-project-head">
                        <input type="checkbox" class="imp-proj-check" data-proj-key="${esc(proj.key)}" ${checked ? 'checked' : ''}>
                        <div class="imp-project-main">
                          <div class="imp-project-title-row">
                            ${mergeId
                              ? `<strong>${esc(proj.name)}</strong>`
                              : `<input type="text" class="imp-proj-name" data-proj-key="${esc(proj.key)}" value="${esc(scanState.projectNameOverrides.get(proj.key) ?? proj.name)}" maxlength="100" aria-label="项目名称">`}
                            <span class="imp-pill">${esc(counts)}</span>
                            ${newCount < proj.sessions.length ? `<span class="imp-pill muted">已导 ${proj.sessions.length - newCount}</span>` : ''}
                            <small class="imp-time">${esc(formatTime(proj.updatedAt))}</small>
                          </div>
                          <div class="imp-project-path">${esc(proj.cwd)}</div>
                          ${proj.existingMatches?.length ? `
                            <div class="imp-merge-row">
                              <span class="imp-match-badge">路径设置完全相同</span>
                              <select class="imp-proj-merge" data-proj-key="${esc(proj.key)}">
                                ${proj.existingMatches.map(m => `<option value="${esc(m.id)}" ${mergeId === m.id ? 'selected' : ''}>合并到已有项目「${esc(m.name)}」（会话独立）</option>`).join('')}
                                <option value="" ${!mergeId ? 'selected' : ''}>不合并，创建为新项目</option>
                              </select>
                            </div>` : ''}
                        </div>
                        <button type="button" class="quiet imp-expand-btn" data-proj-key="${esc(proj.key)}">
                          ${expanded ? '收起会话' : `会话 (${chosenCount}/${proj.sessions.length})`}
                        </button>
                      </div>
                      ${expanded ? `
                        <div class="imp-session-list">
                          ${proj.sessions.map(s => {
                            const sk = sessionKey(proj.key, s);
                            const sChecked = Boolean(scanState.sessionSelected.get(sk));
                            return `
                              <label class="imp-session-row ${s.alreadyImported ? 'is-imported' : ''}">
                                <input type="checkbox" class="imp-sess-check" data-proj-key="${esc(proj.key)}" data-sess-key="${esc(sk)}" ${sChecked ? 'checked' : ''}>
                                <span class="imp-engine-tag ${s.engine}">${s.engine === 'codex' ? 'Codex' : 'Claude'}</span>
                                <span class="imp-session-text">
                                  <strong>${esc(s.title)}</strong>
                                  <small>${s.messageCount} 条消息 · ${esc(formatTime(s.updatedAt))}${s.alreadyImported ? ' · 已导入过' : ''}</small>
                                </span>
                              </label>`;
                          }).join('')}
                        </div>` : ''}
                    </div>`;
                }).join('')}
        </div>
      </section>

      <footer class="imp-footer">
        <span class="hint">
          ${summary.totalProjects
            ? `已选：新建 ${summary.newProjects} 个项目、合并 ${summary.mergeProjects} 个项目、导入 ${summary.sessions} 条独立会话`
            : '尚未选择要导入的项目'}
        </span>
        <button type="button" id="imp-cancel-btn">取消</button>
        <button type="button" id="imp-submit-btn" class="primary" ${!summary.totalProjects || scanState.loading || scanState.importing ? 'disabled' : ''}>
          ${scanState.importing ? '正在导入…' : '确认导入'}
        </button>
      </footer>`;

    body.querySelector('#imp-location')?.addEventListener('change', e => {
      scanState.locationId = e.target.value;
      scanState.codexHome = '';
      scanState.claudeDir = '';
      scanState.roleMap.codex = defaultRoleFor(scanState.locationId, 'codex');
      scanState.roleMap.claude = defaultRoleFor(scanState.locationId, 'claude');
      scanState.result = null;
      scanState.error = '';
      renderDialog();
    });

    body.querySelector('#imp-eng-codex')?.addEventListener('change', e => { scanState.engines.codex = e.target.checked; });
    body.querySelector('#imp-eng-claude')?.addEventListener('change', e => { scanState.engines.claude = e.target.checked; });
    body.querySelector('#imp-codex-home')?.addEventListener('input', e => { scanState.codexHome = e.target.value; });
    body.querySelector('#imp-claude-dir')?.addEventListener('input', e => { scanState.claudeDir = e.target.value; });

    body.querySelector('#imp-pick-codex')?.addEventListener('click', async () => {
      const picked = await api.pick('folder', scanState.codexHome || scanState.result?.codexHome || '');
      if (picked?.[0]) { scanState.codexHome = picked[0]; renderDialog(); }
    });
    body.querySelector('#imp-pick-claude')?.addEventListener('click', async () => {
      const picked = await api.pick('folder', scanState.claudeDir || scanState.result?.claudeDir || '');
      if (picked?.[0]) { scanState.claudeDir = picked[0]; renderDialog(); }
    });

    body.querySelector('#imp-role-codex')?.addEventListener('change', e => { scanState.roleMap.codex = e.target.value; });
    body.querySelector('#imp-role-claude')?.addEventListener('change', e => { scanState.roleMap.claude = e.target.value; });

    body.querySelectorAll('input[name="imp-global-merge"]').forEach(radio => {
      radio.addEventListener('change', e => {
        scanState.globalMerge = e.target.value;
        for (const proj of scanState.result?.projects || []) {
          if (proj.existingMatches?.length) {
            scanState.projectMergeTarget.set(proj.key, scanState.globalMerge === 'merge' ? proj.existingMatches[0].id : '');
          }
        }
        renderDialog();
      });
    });

    body.querySelector('#imp-filter')?.addEventListener('input', e => {
      const pos = e.target.selectionStart;
      scanState.filter = e.target.value;
      renderDialog();
      const next = body.querySelector('#imp-filter');
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
    });

    body.querySelector('#imp-select-all')?.addEventListener('click', () => {
      for (const proj of visibleProjects) scanState.projectSelected.set(proj.key, true);
      renderDialog();
    });
    body.querySelector('#imp-select-none')?.addEventListener('click', () => {
      for (const proj of visibleProjects) scanState.projectSelected.set(proj.key, false);
      renderDialog();
    });

    body.querySelectorAll('.imp-proj-check').forEach(cb => {
      cb.addEventListener('change', e => {
        scanState.projectSelected.set(e.target.dataset.projKey, e.target.checked);
        renderDialog();
      });
    });
    body.querySelectorAll('.imp-proj-name').forEach(input => {
      input.addEventListener('input', e => {
        scanState.projectNameOverrides.set(e.target.dataset.projKey, e.target.value);
      });
    });
    body.querySelectorAll('.imp-proj-merge').forEach(sel => {
      sel.addEventListener('change', e => {
        scanState.projectMergeTarget.set(e.target.dataset.projKey, e.target.value);
        renderDialog();
      });
    });
    body.querySelectorAll('.imp-expand-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        const key = e.currentTarget.dataset.projKey;
        if (scanState.expandedProjects.has(key)) scanState.expandedProjects.delete(key);
        else scanState.expandedProjects.add(key);
        renderDialog();
      });
    });
    body.querySelectorAll('.imp-sess-check').forEach(cb => {
      cb.addEventListener('change', e => {
        const sk = e.target.dataset.sessKey;
        const pk = e.target.dataset.projKey;
        scanState.sessionSelected.set(sk, e.target.checked);
        if (e.target.checked) scanState.projectSelected.set(pk, true);
        renderDialog();
      });
    });

    body.querySelector('#imp-scan-btn')?.addEventListener('click', () => void runScan());
    body.querySelector('#imp-cancel-btn')?.addEventListener('click', () => dialogEl.close());
    body.querySelector('#imp-submit-btn')?.addEventListener('click', () => void runImport());
  }

  async function openImportDialog() {
    ensureDialog();
    try {
      latestSnapshot = await api.snapshot();
    } catch {}
    scanState.error = '';
    scanState.importing = false;
    scanState.roleMap.codex = defaultRoleFor(scanState.locationId, 'codex');
    scanState.roleMap.claude = defaultRoleFor(scanState.locationId, 'claude');
    renderDialog();
    if (!dialogEl.open) dialogEl.showModal();
    if (!scanState.result && scanState.locationId === 'local') {
      void runScan();
    }
  }

  function ensureSidebarImportButton() {
    const projectsTabActive = document.querySelector('.nav-item[data-page="projects"]')?.classList.contains('active');
    const sidebarTop = document.getElementById('sidebar-top');
    if (!projectsTabActive || !sidebarTop) return;
    if (sidebarTop.querySelector('#import-projects-open')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'import-projects-open';
    btn.title = '从本机或 Linux SSH 导入已有 Codex / Claude 项目及会话';
    btn.onclick = () => void openImportDialog();

    const titleBar = sidebarTop.querySelector('.sidebar-title');
    if (titleBar) {
      btn.className = 'quiet imp-launch-btn';
      btn.textContent = '导入项目';
      const firstAction = titleBar.querySelector('button');
      if (firstAction) titleBar.insertBefore(btn, firstAction);
      else titleBar.appendChild(btn);
      return;
    }

    const anchor = sidebarTop.querySelector('.project-order') || sidebarTop.querySelector('.project-selector');
    if (anchor) {
      btn.className = 'usage-center-launch imp-launch-btn';
      btn.textContent = '导入项目（Codex / Claude）';
      btn.style.width = '100%';
      btn.style.marginBottom = '10px';
      anchor.insertAdjacentElement('afterend', btn);
    }
  }

  function init() {
    const sidebarTop = document.getElementById('sidebar-top');
    if (sidebarTop) {
      new MutationObserver(ensureSidebarImportButton).observe(sidebarTop, { childList: true, subtree: true });
    }
    const rail = document.querySelector('.rail');
    if (rail) {
      rail.addEventListener('click', () => setTimeout(ensureSidebarImportButton, 30));
    }
    api.on('state', snap => {
      latestSnapshot = snap;
      ensureSidebarImportButton();
    });
    void api.snapshot().then(snap => {
      latestSnapshot = snap;
      ensureSidebarImportButton();
    }).catch(() => {});
    ensureSidebarImportButton();
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
