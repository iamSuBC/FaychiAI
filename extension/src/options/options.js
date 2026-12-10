// FaychiAI 设置页逻辑
(function () {
  const F = globalThis.Faychi;
  const Storage = F.Storage;

  const $ = function (id) { return document.getElementById(id); };

  const elEnabled = $('enabled');
  const elStrength = $('defaultStrength');
  const elLanguage = $('language');
  const elNewType = $('newType');
  const elNewPattern = $('newPattern');
  const elNewStrength = $('newStrength');
  const elNewAliases = $('newAliases');
  const elAliasesField = $('aliasesField');
  const elAdd = $('addBtn');
  const elRows = $('ruleRows');
  const elEmpty = $('empty');

  const elScopeMode = $('scopeMode');
  const elScopeSites = $('scopeSites');
  const elPlatformChips = $('platformChips');
  const elNewSite = $('newSite');
  const elAddSite = $('addSiteBtn');
  const elSiteList = $('siteList');

  const elAiEnabled = $('aiEnabled');
  const elAiPremask = $('aiPremask');
  const elAiBaseUrl = $('aiBaseUrl');
  const elAiApiKey = $('aiApiKey');
  const elAiModel = $('aiModel');
  const elAiMinConfidence = $('aiMinConfidence');
  const elTestBtn = $('testBtn');
  const elTestResult = $('testResult');

  const elBlocked = $('blockedCount');
  const elAiLogs = $('aiLogs');
  const elClearLogs = $('clearLogsBtn');

  const elPresetChips = $('presetChips');
  const elExemptList = $('exemptList');
  const elForceList = $('forceList');

  let settings = null;

  init();

  async function init() {
    settings = await Storage.getSettings();
    await F.loadLang(settings.language);
    F.applyI18n();
    render();
    refreshStats();
    refreshAILogs();
    refreshFeedback();

    elEnabled.addEventListener('change', function () {
      Storage.updateSettings({ enabled: elEnabled.checked });
    });
    elStrength.addEventListener('change', function () {
      Storage.updateSettings({ defaultStrength: elStrength.value });
    });
    elLanguage.addEventListener('change', function () {
      Storage.updateSettings({ language: elLanguage.value }).then(function () {
        location.reload(); // 语言变更后整页重载以应用新文案
      });
    });

    elScopeMode.addEventListener('change', function () {
      updateScope({ mode: elScopeMode.value });
    });
    elAddSite.addEventListener('click', addSite);
    elNewSite.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') addSite();
    });

    elAdd.addEventListener('click', addRule);
    elNewPattern.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') addRule();
    });

    function syncAliasesField() {
      elAliasesField.style.display = elNewType.value === 'ai' ? 'flex' : 'none';
    }
    elNewType.addEventListener('change', syncAliasesField);
    syncAliasesField();

    // AI 配置（失焦即保存）
    [elAiEnabled, elAiPremask, elAiBaseUrl, elAiApiKey, elAiModel, elAiMinConfidence].forEach(function (el) {
      const evt = el === elAiEnabled || el === elAiPremask ? 'change' : 'blur';
      el.addEventListener(evt, saveAI);
    });

    elTestBtn.addEventListener('click', testAI);
    elClearLogs.addEventListener('click', clearAILogs);

    $('exportBtn').addEventListener('click', exportConfig);
    $('importBtn').addEventListener('click', function () { $('importFile').click(); });
    $('importFile').addEventListener('change', importConfig);
    $('resetStatsBtn').addEventListener('click', function () {
      Storage.resetStats();
    });

    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes[F.KEYS.SETTINGS]) {
        settings = Storage.mergeDefaults(changes[F.KEYS.SETTINGS].newValue);
        render();
      }
      if (changes[F.KEYS.STATS]) {
        refreshStats();
      }
      if (changes[F.KEYS.AI_LOGS]) {
        refreshAILogs();
      }
      if (changes[F.KEYS.EXEMPT] || changes[F.KEYS.FORCE]) {
        refreshFeedback();
      }
    });
  }

  async function refreshStats() {
    const stats = await Storage.getStats();
    elBlocked.textContent = stats.blocked || 0;
  }

  function render() {
    elEnabled.checked = !!settings.enabled;
    elStrength.value = settings.defaultStrength;
    elLanguage.value = settings.language || 'auto';

    elAiEnabled.checked = !!settings.ai.enabled;
    elAiPremask.checked = !!settings.ai.premask;
    elAiBaseUrl.value = settings.ai.baseUrl || '';
    elAiApiKey.value = settings.ai.apiKey || '';
    elAiModel.value = settings.ai.model || '';
    elAiMinConfidence.value = (typeof settings.ai.minConfidence === 'number') ? settings.ai.minConfidence : 0.6;

    renderScope();
    renderRules();
    renderPresets();
  }

  function currentScope() {
    const sc = settings.scope || { mode: 'all', sites: [] };
    return { mode: sc.mode || 'all', sites: Array.isArray(sc.sites) ? sc.sites.slice() : [] };
  }

  function updateScope(patch) {
    Storage.updateSettings({ scope: Object.assign(currentScope(), patch) });
  }

  function togglePlatform(p) {
    const scope = currentScope();
    const allOn = p.domains.every(function (d) { return scope.sites.indexOf(d) !== -1; });
    if (allOn) {
      scope.sites = scope.sites.filter(function (d) { return p.domains.indexOf(d) === -1; });
    } else {
      p.domains.forEach(function (d) { if (scope.sites.indexOf(d) === -1) scope.sites.push(d); });
    }
    Storage.updateSettings({ scope: scope });
  }

  function addSite() {
    const d = F.normalizeDomain(elNewSite.value);
    if (!d) return;
    const scope = currentScope();
    if (scope.sites.indexOf(d) === -1) scope.sites.push(d);
    elNewSite.value = '';
    Storage.updateSettings({ scope: scope });
  }

  function removeSite(d) {
    const scope = currentScope();
    scope.sites = scope.sites.filter(function (x) { return x !== d; });
    Storage.updateSettings({ scope: scope });
  }

  function renderScope() {
    const scope = currentScope();
    elScopeMode.value = scope.mode;
    elScopeSites.style.display = scope.mode === 'all' ? 'none' : 'block';

    elPlatformChips.innerHTML = '';
    F.PLATFORMS.forEach(function (p) {
      const on = p.domains.every(function (d) { return scope.sites.indexOf(d) !== -1; });
      const chip = document.createElement('span');
      chip.className = 'chip' + (on ? ' active' : '');
      chip.textContent = p.name;
      chip.addEventListener('click', function () { togglePlatform(p); });
      elPlatformChips.appendChild(chip);
    });

    elSiteList.innerHTML = '';
    if (!scope.sites.length) {
      const none = document.createElement('span');
      none.className = 'chips-empty';
      none.textContent = F.t('options.noSites');
      elSiteList.appendChild(none);
      return;
    }
    scope.sites.forEach(function (d) {
      const chip = document.createElement('span');
      chip.className = 'chip active';
      const txt = document.createElement('span');
      txt.textContent = d;
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = F.t('common.remove');
      x.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeSite(d);
      });
      chip.appendChild(txt);
      chip.appendChild(x);
      elSiteList.appendChild(chip);
    });
  }

  function renderRules() {
    const rules = settings.rules || [];
    elEmpty.style.display = rules.length ? 'none' : 'block';
    elRows.innerHTML = '';

    rules.forEach(function (rule) {
      const tr = document.createElement('tr');

      // 启用
      const tdOn = document.createElement('td');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = rule.enabled !== false;
      cb.addEventListener('change', function () {
        Storage.updateRule(rule.id, { enabled: cb.checked });
      });
      tdOn.appendChild(cb);

      // 类型
      const tdType = document.createElement('td');
      const typeSel = document.createElement('select');
      Object.keys(F.RULE_TYPES).forEach(function (k) {
        const o = document.createElement('option');
        o.value = k;
        o.textContent = F.t(F.RULE_TYPES[k]);
        typeSel.appendChild(o);
      });
      typeSel.value = rule.type;
      typeSel.addEventListener('change', function () {
        Storage.updateRule(rule.id, { type: typeSel.value });
      });
      tdType.appendChild(typeSel);

      // 内容（可编辑）
      const tdPattern = document.createElement('td');
      const pInput = document.createElement('input');
      pInput.type = 'text';
      pInput.value = rule.pattern;
      pInput.style.width = '100%';
      pInput.addEventListener('blur', function () {
        const v = pInput.value.trim();
        if (v && v !== rule.pattern) Storage.updateRule(rule.id, { pattern: v });
      });
      tdPattern.appendChild(pInput);
      if (rule.aliases && rule.aliases.length) {
        const ali = document.createElement('div');
        ali.style.cssText = 'font-size:11.5px;color:#94a3b8;margin-top:3px;';
        ali.textContent = F.t('options.aliasesInline', [rule.aliases.join('、')]);
        tdPattern.appendChild(ali);
      }

      // 强度
      const tdStrength = document.createElement('td');
      const sSel = document.createElement('select');
      [['', 'common.defaultStrength'], ['light', 'strengthShort.light'],
        ['medium', 'strengthShort.medium'], ['heavy', 'strengthShort.heavy']].forEach(function (pair) {
        const o = document.createElement('option');
        o.value = pair[0];
        o.textContent = F.t(pair[1]);
        sSel.appendChild(o);
      });
      sSel.value = rule.strength || '';
      sSel.addEventListener('change', function () {
        Storage.updateRule(rule.id, { strength: sSel.value || null });
      });
      tdStrength.appendChild(sSel);

      // 删除
      const tdDel = document.createElement('td');
      const del = document.createElement('button');
      del.className = 'del-btn';
      del.textContent = '×';
      del.title = F.t('common.delete');
      del.addEventListener('click', function () {
        Storage.removeRule(rule.id);
      });
      tdDel.appendChild(del);

      tr.appendChild(tdOn);
      tr.appendChild(tdType);
      tr.appendChild(tdPattern);
      tr.appendChild(tdStrength);
      tr.appendChild(tdDel);
      elRows.appendChild(tr);
    });
  }

  function renderPresets() {
    elPresetChips.innerHTML = '';
    const rules = settings.rules || [];
    F.RULE_PRESETS.forEach(function (p) {
      const patterns = p.rules.map(function (r) { return F.t(r.patternKey); });
      const added = patterns.every(function (pat) {
        return rules.some(function (r) { return r.pattern === pat; });
      });
      const chip = document.createElement('span');
      chip.className = 'chip' + (added ? ' active' : '');
      chip.textContent = F.t(p.name);
      chip.title = F.t(p.name);
      if (added) {
        chip.style.opacity = '0.55';
        chip.style.cursor = 'default';
      } else {
        chip.addEventListener('click', function () { addPreset(p); });
      }
      elPresetChips.appendChild(chip);
    });
  }

  async function addPreset(p) {
    for (let i = 0; i < p.rules.length; i++) {
      const r = p.rules[i];
      await Storage.addRule({
        type: r.type,
        pattern: F.t(r.patternKey),
        strength: r.strength || null
      });
    }
  }

  async function refreshFeedback() {
    try {
      const obj = await chrome.storage.local.get([F.KEYS.EXEMPT, F.KEYS.FORCE]);
      renderFeedbackList(elExemptList, (obj && obj[F.KEYS.EXEMPT]) || {}, 'exempt');
      renderFeedbackList(elForceList, (obj && obj[F.KEYS.FORCE]) || {}, 'force');
    } catch (e) { /* ignore */ }
  }

  function renderFeedbackList(container, map, kind) {
    container.innerHTML = '';
    const keys = Object.keys(map);
    if (!keys.length) {
      const none = document.createElement('span');
      none.className = 'chips-empty';
      none.textContent = F.t('options.feedbackEmpty');
      container.appendChild(none);
      return;
    }
    keys.sort(function (a, b) { return (map[b].t || 0) - (map[a].t || 0); });
    keys.forEach(function (hash) {
      const entry = map[hash] || {};
      const chip = document.createElement('span');
      chip.className = 'chip active';
      const txt = document.createElement('span');
      txt.textContent = entry.text || hash;
      txt.title = entry.text || hash;
      txt.style.cssText = 'max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = F.t('common.remove');
      x.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeFeedback(kind, hash);
      });
      chip.appendChild(txt);
      chip.appendChild(x);
      container.appendChild(chip);
    });
  }

  async function removeFeedback(kind, hash) {
    const key = kind === 'exempt' ? F.KEYS.EXEMPT : F.KEYS.FORCE;
    const obj = await chrome.storage.local.get(key);
    const map = (obj && obj[key]) || {};
    delete map[hash];
    await chrome.storage.local.set({ [key]: map });
  }

  async function addRule() {
    const pattern = elNewPattern.value.trim();
    if (!pattern) return;
    const rule = {
      type: elNewType.value,
      pattern: pattern,
      strength: elNewStrength.value || null
    };
    if (elNewType.value === 'ai') {
      const aliases = elNewAliases.value.trim();
      if (aliases) rule.aliases = aliases.split(/[,，、\s]+/).filter(Boolean);
    }
    await Storage.addRule(rule);
    elNewPattern.value = '';
    elNewAliases.value = '';
  }

  function saveAI() {
    let minConf = parseFloat(elAiMinConfidence.value);
    if (!isFinite(minConf)) minConf = 0.6;
    minConf = Math.max(0, Math.min(1, minConf));
    Storage.updateSettings({
      ai: {
        enabled: elAiEnabled.checked,
        premask: elAiPremask.checked,
        baseUrl: elAiBaseUrl.value.trim(),
        apiKey: elAiApiKey.value.trim(),
        model: elAiModel.value.trim() || 'deepseek-chat',
        minConfidence: minConf
      }
    });
  }

  async function refreshAILogs() {
    try {
      const obj = await chrome.storage.local.get(F.KEYS.AI_LOGS);
      renderAILogs((obj && obj[F.KEYS.AI_LOGS]) || []);
    } catch (e) {
      renderAILogs([]);
    }
  }

  function renderAILogs(logs) {
    elAiLogs.innerHTML = '';
    if (!logs.length) {
      const none = document.createElement('div');
      none.className = 'ai-logs-empty';
      none.textContent = F.t('options.logsEmpty');
      elAiLogs.appendChild(none);
      return;
    }
    logs.forEach(function (log) {
      const item = document.createElement('div');
      item.className = 'log-item' + (log.hit ? ' hit' : '');

      const top = document.createElement('div');
      top.className = 'log-top';
      const badge = document.createElement('span');
      badge.className = 'log-badge' + (log.hit ? ' on' : '');
      const strengthName = log.strength ? F.t('strengthShort.' + log.strength) : '';
      badge.textContent = log.hit
        ? F.t('options.logHit') + (strengthName ? ' · ' + strengthName : '')
        : F.t('options.logMiss');
      const meta = document.createElement('span');
      meta.className = 'log-meta';
      const time = new Date(log.time || Date.now());
      const hh = String(time.getHours()).padStart(2, '0');
      const mm = String(time.getMinutes()).padStart(2, '0');
      meta.textContent = (log.src === 'cache' ? F.t('options.logCache') : F.t('options.logAI')) +
        (log.ms ? ' · ' + log.ms + 'ms' : '') + ' · ' + hh + ':' + mm;
      top.appendChild(badge);
      top.appendChild(meta);

      const text = document.createElement('div');
      text.className = 'log-text';
      text.textContent = log.text || '';
      text.title = log.text || '';

      item.appendChild(top);
      item.appendChild(text);

      // 未命中但用户认为该屏蔽：提供「该屏蔽」反馈入口
      if (!log.hit && log.hash) {
        const act = document.createElement('div');
        act.className = 'log-actions';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'log-block-btn';
        btn.textContent = F.t('options.logBlock');
        btn.title = F.t('options.logBlockTitle');
        btn.addEventListener('click', function () {
          btn.disabled = true;
          btn.textContent = F.t('options.logSubmitted');
          chrome.runtime.sendMessage({
            type: 'feedback',
            action: 'should-block',
            hash: log.hash,
            text: log.text,
            strength: settings.defaultStrength || 'medium'
          });
        });
        act.appendChild(btn);
        item.appendChild(act);
      }

      elAiLogs.appendChild(item);
    });
  }

  function clearAILogs() {
    chrome.storage.local.remove(F.KEYS.AI_LOGS);
  }

  function testAI() {
    saveAI();
    elTestResult.className = 'test-result';
    elTestResult.textContent = F.t('options.testing');
    const ai = {
      enabled: true,
      baseUrl: elAiBaseUrl.value.trim(),
      apiKey: elAiApiKey.value.trim(),
      model: elAiModel.value.trim() || 'deepseek-chat'
    };
    chrome.runtime.sendMessage({ type: 'test-ai', ai: ai }, function (resp) {
      if (chrome.runtime.lastError) {
        elTestResult.className = 'test-result err';
        elTestResult.textContent = F.t('options.testFail', [chrome.runtime.lastError.message]);
        return;
      }
      if (resp && resp.ok) {
        elTestResult.className = 'test-result ok';
        elTestResult.textContent = F.t('options.testOk');
      } else {
        elTestResult.className = 'test-result err';
        elTestResult.textContent = F.t('options.testFail', [(resp && resp.error) || 'unknown']);
      }
    });
  }

  function exportConfig() {
    const data = {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: settings
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'faychi-config.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function importConfig(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const parsed = JSON.parse(reader.result);
        const incoming = parsed.settings || parsed;
        const merged = Storage.mergeDefaults(incoming);
        Storage.setSettings(merged);
      } catch (err) {
        alert(F.t('options.importFail'));
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }
})();
