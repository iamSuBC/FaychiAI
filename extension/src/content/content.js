// FaychiAI 内容脚本：DOM 捕获 → 匹配 → 屏蔽渲染
(function () {
  const F = globalThis.Faychi;
  if (!F || !F.Storage) return;
  const Storage = F.Storage;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'CODE', 'PRE', 'SVG', 'CANVAS', 'TITLE', 'HEAD', 'IFRAME'
  ]);
  const INLINE_TAGS = new Set([
    'SPAN', 'A', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'SMALL', 'MARK', 'LABEL',
    'ABBR', 'CITE', 'Q', 'TIME', 'FONT', 'SUB', 'SUP', 'BDI', 'BDO'
  ]);
  const MAX_SCAN_NODES = 12000;
  const MAX_AI_BATCH = 24;
  const MAX_AI_CANDIDATES = 500;

  let settings = null;
  let keywordRules = [];
  let regexRules = [];
  let aiRules = [];
  let aiGen = 0; // 设置变更代数，用于丢弃过期的 AI 结果
  let scanning = false;
  let observer = null;
  let moQueue = [];
  let moTimer = null;
  let statTimer = null;
  let flushingAI = false;

  const maskedEls = new Set();
  const aiCache = new Map();    // 文本全文 -> strength|null（仅本页 L1 缓存）
  const aiInflight = new Map(); // 文本全文 -> { els, gen }，排队或在途的请求（并发去重）
  const aiQueue = [];           // 待送检微批队列
  let aiFlushTimer = null;
  const pendingEls = new Set(); // AI 送检期间被预遮罩的元素

  boot();

  async function boot() {
    settings = await Storage.getSettings();
    compile();
    injectStyles();
    listen();
    refresh();
  }

  function isActive() {
    return settings.enabled && hasRules() && F.inScope(settings.scope, location.hostname);
  }

  function refresh() {
    resetAll();
    if (isActive()) {
      scheduleFullScan();
      startObserver();
    } else {
      stopObserver();
    }
  }

  function hasRules() {
    return keywordRules.length + regexRules.length + aiRules.length > 0;
  }

  function compile() {
    keywordRules = [];
    regexRules = [];
    aiRules = [];
    (settings.rules || []).forEach(function (r) {
      if (!r || r.enabled === false || !r.pattern) return;
      const strength = r.strength || settings.defaultStrength;
      if (r.type === 'regex') {
        try {
          regexRules.push({ re: new RegExp(r.pattern, 'i'), strength: strength });
        } catch (e) { /* 无效正则忽略 */ }
      } else if (r.type === 'ai' || r.type === 'spoiler') {
        const terms = [r.pattern].concat(r.aliases || []).map(function (t) {
          return String(t).toLowerCase();
        }).filter(Boolean);
        aiRules.push({
          pattern: r.pattern,
          aliases: r.aliases || [], terms: terms, strength: strength
        });
      } else {
        keywordRules.push({ kw: String(r.pattern).toLowerCase(), strength: strength });
      }
    });
  }

  function listen() {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes[F.KEYS.SETTINGS]) return;
      settings = Storage.mergeDefaults(changes[F.KEYS.SETTINGS].newValue);
      aiGen++;               // 规则已变，过期的 AI 结果直接丢弃
      aiQueue.length = 0;
      compile();
      refresh();
    });
  }

  // ---------- 扫描 ----------

  function scheduleFullScan() {
    const run = function () { scan(document.body); };
    if (window.requestIdleCallback) {
      window.requestIdleCallback(run, { timeout: 1500 });
    } else {
      setTimeout(run, 300);
    }
  }

  function scan(root) {
    if (!root || scanning) return;
    scanning = true;
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      const aiCandidates = [];
      const queued = new Set();
      let node;
      let count = 0;

      while ((node = walker.nextNode())) {
        if (++count > MAX_SCAN_NODES) break;
        const text = node.nodeValue;
        if (!text || text.trim().length < 2) continue;

        const parent = node.parentElement;
        if (!parent) continue;
        if (SKIP_TAGS.has(parent.tagName)) continue;
        if (parent.closest('[data-faychi-owned]')) continue;

        const target = pickTarget(parent);
        if (!target || target.hasAttribute('data-faychi-owned')) continue;

        const hit = matchText(text);
        if (hit) {
          applyMask(target, hit.strength);
          continue;
        }

        if (aiRules.length && aiCandidates.length < MAX_AI_CANDIDATES && !queued.has(target)) {
          const block = normalizeSpace(target.textContent);
          if (block.length >= 2) {
            const lower = block.toLowerCase();
            const hasTerm = aiRules.some(function (r) {
              return r.terms.some(function (term) { return lower.indexOf(term) !== -1; });
            });
            if (hasTerm) {
              queued.add(target);
              aiCandidates.push({ target: target, text: block.slice(0, 600) });
            }
          }
        }
      }

      if (aiCandidates.length) enqueueAI(aiCandidates);
    } finally {
      scanning = false;
    }
  }

  function pickTarget(start) {
    let el = start;
    let depth = 0;
    while (el && INLINE_TAGS.has(el.tagName) && depth < 4) {
      const p = el.parentElement;
      if (!p || p.tagName === 'BODY' || p.tagName === 'HTML') break;
      el = p;
      depth++;
    }
    if (!el) return null;
    const tag = el.tagName;
    if (tag === 'BODY' || tag === 'HTML' || SKIP_TAGS.has(tag)) return null;
    return el;
  }

  function matchText(text) {
    const lower = text.toLowerCase();
    for (let i = 0; i < keywordRules.length; i++) {
      if (lower.indexOf(keywordRules[i].kw) !== -1) {
        return { strength: keywordRules[i].strength, reason: 'keyword' };
      }
    }
    for (let j = 0; j < regexRules.length; j++) {
      if (regexRules[j].re.test(text)) {
        return { strength: regexRules[j].strength, reason: 'regex' };
      }
    }
    return null;
  }

  // ---------- AI 语义识别 ----------

  function rulesPayload() {
    return aiRules.map(function (r) {
      return { pattern: r.pattern, aliases: r.aliases, strength: r.strength };
    });
  }

  // 候选入队：L1 命中直接应用；在途请求挂靠去重；其余进微批队列 + 预遮罩
  function enqueueAI(candidates) {
    if (!settings.ai || !settings.ai.enabled || !settings.ai.apiKey) return;
    if (!aiRules.length) return;

    const decided = [];

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (aiCache.has(c.text)) {
        decided.push({ el: c.target, strength: aiCache.get(c.text) });
        continue;
      }
      let entry = aiInflight.get(c.text);
      if (entry) {
        // 相同文本已排队或在途：挂靠到现有请求，避免重复送检
        entry.els.push(c.target);
        preMask(c.target);
        continue;
      }
      aiInflight.set(c.text, { els: [c.target], gen: aiGen });
      preMask(c.target);
      aiQueue.push({ text: c.text });
    }

    decided.forEach(function (d) {
      if (d.strength) applyMask(d.el, d.strength);
    });

    if (aiQueue.length) scheduleFlush();
  }

  function scheduleFlush() {
    if (aiFlushTimer) return;
    aiFlushTimer = setTimeout(function () {
      aiFlushTimer = null;
      flushQueue();
    }, 200);
  }

  // 微批调度：按 MAX_AI_BATCH 分批送检；成功才写缓存；失败/过期不碰缓存
  async function flushQueue() {
    if (flushingAI) return;
    flushingAI = true;
    try {
      while (aiQueue.length) {
        const gen = aiGen;
        const batch = aiQueue.splice(0, MAX_AI_BATCH);
        const texts = batch.map(function (b) { return b.text; });

        let resp = null;
        try {
          resp = await sendMessage({
            type: 'ai-classify',
            texts: texts,
            rules: rulesPayload(),
            ai: settings.ai
          });
        } catch (e) { /* 网络/扩展错误按失败处理 */ }

        // 设置已变更：丢弃结果，DOM 已由 resetAll 清理，无需处理
        if (gen !== aiGen) {
          texts.forEach(function (t) { aiInflight.delete(t); });
          continue;
        }

        if (!resp || resp.error || resp.skipped) {
          // 失败：不写缓存（避免错误结果被记住），揭开预遮罩，待 DOM 变化后重试
          texts.forEach(function (t) {
            const entry = aiInflight.get(t);
            aiInflight.delete(t);
            if (entry) entry.els.forEach(unpreMask);
          });
          continue;
        }

        const hitMap = new Map();
        const order = { light: 0, medium: 1, heavy: 2 };
        (resp.matched || []).forEach(function (m) {
          if (!m || !Number.isInteger(m.idx)) return;
          const s = m.strength || settings.defaultStrength;
          const cur = hitMap.get(m.idx);
          if (!cur || order[s] > order[cur]) hitMap.set(m.idx, s);
        });

        texts.forEach(function (t, idx) {
          const strength = hitMap.get(idx) || null;
          aiCache.set(t, strength); // 成功才缓存（含“未命中”，避免重复送检）
          const entry = aiInflight.get(t);
          aiInflight.delete(t);
          (entry ? entry.els : []).forEach(function (el) {
            if (!el || !el.isConnected) { pendingEls.delete(el); return; }
            if (strength) applyMask(el, strength); // applyMask 内部会先揭开预遮罩
            else unpreMask(el);
          });
        });
      }
    } finally {
      flushingAI = false;
      if (aiQueue.length) scheduleFlush();
    }
  }

  // 预遮罩：AI 送检期间先盖临时遮罩，避免剧透先渲染后被遮
  function preMask(el) {
    if (!settings.ai || !settings.ai.premask) return;
    if (!el || pendingEls.has(el) || maskedEls.has(el)) return;
    if (el.hasAttribute('data-faychi-owned') || el.hasAttribute('data-faychi-premask')) return;
    pendingEls.add(el);
    el.setAttribute('data-faychi-premask', '1');
    if (!el.__faychiOrig) {
      el.__faychiOrig = { display: el.style.display, filter: el.style.filter, position: el.style.position };
    }
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    const ov = document.createElement('div');
    ov.className = 'faychi-mask-overlay';
    ov.setAttribute('data-faychi-owned', 'overlay');
    ov.textContent = 'FaychiAI 检查中…';
    el.appendChild(ov);
    el.__faychiPremaskOv = ov;
  }

  function unpreMask(el) {
    if (!el || !pendingEls.has(el)) return;
    pendingEls.delete(el);
    el.removeAttribute('data-faychi-premask');
    if (el.__faychiPremaskOv) {
      el.__faychiPremaskOv.remove();
      el.__faychiPremaskOv = null;
    }
    if (el.__faychiOrig && !maskedEls.has(el)) {
      el.style.position = el.__faychiOrig.position;
    }
  }

  // ---------- 渲染 ----------

  function injectStyles() {
    if (document.getElementById('faychi-style')) return;
    const style = document.createElement('style');
    style.id = 'faychi-style';
    style.setAttribute('data-faychi-owned', 'style');
    style.textContent = [
      '.faychi-mask-overlay{position:absolute;inset:0;display:flex;align-items:center;',
      'justify-content:center;background:rgba(15,32,55,.82);color:#cbd5e1;font-size:12px;',
      'line-height:1.4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",',
      '"PingFang SC","Microsoft YaHei",sans-serif;border-radius:4px;cursor:pointer;',
      'z-index:2147483000;text-align:center;padding:4px;box-sizing:border-box;',
      'backdrop-filter:blur(1px);}',
      '.faychi-mask-overlay:hover{background:rgba(15,32,55,.92);color:#e2e8f0;}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }

  function applyMask(el, strength) {
    if (!el) return;
    unpreMask(el); // 若处于预遮罩状态，先移除临时遮罩
    if (maskedEls.has(el) || el.hasAttribute('data-faychi-owned')) return;
    maskedEls.add(el);
    el.setAttribute('data-faychi-owned', strength);
    if (!el.__faychiOrig) {
      el.__faychiOrig = { display: el.style.display, filter: el.style.filter, position: el.style.position };
    }

    if (strength === 'heavy') {
      el.style.display = 'none';
    } else if (strength === 'medium') {
      el.style.filter = 'blur(7px)';
      el.style.cursor = 'pointer';
      el.title = 'FaychiAI 已屏蔽 · 点击查看';
      el.addEventListener('click', function once(ev) {
        ev.stopPropagation();
        el.style.filter = (el.__faychiOrig && el.__faychiOrig.filter) || '';
        el.style.cursor = '';
        el.removeAttribute('title');
        el.removeAttribute('data-faychi-owned');
        el.removeEventListener('click', once, true);
      }, true);
    } else {
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      const ov = document.createElement('div');
      ov.className = 'faychi-mask-overlay';
      ov.setAttribute('data-faychi-owned', 'overlay');
      ov.textContent = 'FaychiAI 已屏蔽 · 点击查看';
      el.appendChild(ov);
      ov.addEventListener('click', function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
        ov.remove();
        el.removeAttribute('data-faychi-owned');
        if (el.__faychiOrig) el.style.position = el.__faychiOrig.position;
      });
    }

    flushStats();
  }

  function resetAll() {
    Array.from(pendingEls).forEach(unpreMask);
    pendingEls.clear();
    maskedEls.forEach(function (el) {
      if (!el || !el.isConnected) return;
      if (el.__faychiOrig) {
        el.style.display = el.__faychiOrig.display;
        el.style.filter = el.__faychiOrig.filter;
        el.style.position = el.__faychiOrig.position;
      }
      el.style.cursor = '';
      el.removeAttribute('title');
      el.removeAttribute('data-faychi-owned');
      const overlays = el.querySelectorAll(':scope > .faychi-mask-overlay');
      overlays.forEach(function (o) { o.remove(); });
    });
    maskedEls.clear();
    aiCache.clear();
  }

  function flushStats() {
    window.__faychiStatBuf = (window.__faychiStatBuf || 0) + 1;
    if (statTimer) return;
    statTimer = setTimeout(function () {
      const n = window.__faychiStatBuf || 0;
      window.__faychiStatBuf = 0;
      statTimer = null;
      if (n > 0) sendMessage({ type: 'stat', n: n });
    }, 1500);
  }

  // ---------- 动态内容监听 ----------

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver(function (muts) {
      for (let i = 0; i < muts.length; i++) {
        const added = muts[i].addedNodes;
        if (!added) continue;
        for (let j = 0; j < added.length; j++) {
          const n = added[j];
          if (n.nodeType === 1) moQueue.push(n);
          else if (n.nodeType === 3 && n.parentElement) moQueue.push(n.parentElement);
        }
      }
      if (moQueue.length && !moTimer) {
        moTimer = setTimeout(processQueue, 400);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    moQueue = [];
    if (moTimer) {
      clearTimeout(moTimer);
      moTimer = null;
    }
  }

  function processQueue() {
    moTimer = null;
    const batch = moQueue;
    moQueue = [];
    for (let i = 0; i < batch.length; i++) {
      if (batch[i] && batch[i].isConnected) scan(batch[i]);
    }
  }

  // ---------- 工具 ----------

  function normalizeSpace(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function sendMessage(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (resp) {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(resp);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }
})();
