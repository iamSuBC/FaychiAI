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
  // 替换元素：无法承载遮罩层/按钮子节点，改用滤镜模糊
  const REPLACED_TAGS = new Set([
    'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'SVG', 'IFRAME', 'PICTURE', 'OBJECT', 'EMBED'
  ]);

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
  const exemptSet = new Set();  // 误屏蔽豁免：文本 hash 集合
  const forceMap = new Map();   // 该屏蔽强制：文本 hash -> strength
  const vpMap = new Map();      // 视口懒扫：待观察元素 -> { target, text, hash }
  let vpObserver = null;        // 视口观察器（仅对进入视口的 AI 候选送检）

  boot();

  async function boot() {
    settings = await Storage.getSettings();
    await F.loadLang(settings.language);
    await loadFeedback();
    compile();
    injectStyles();
    listen();
    refresh();
  }

  // 读取用户反馈表（误屏蔽豁免 / 该屏蔽强制）
  function loadFeedback() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get([F.KEYS.EXEMPT, F.KEYS.FORCE], function (res) {
          exemptSet.clear();
          forceMap.clear();
          const ex = (res && res[F.KEYS.EXEMPT]) || {};
          const fo = (res && res[F.KEYS.FORCE]) || {};
          Object.keys(ex).forEach(function (k) { exemptSet.add(k); });
          Object.keys(fo).forEach(function (k) { forceMap.set(k, fo[k].strength || 'medium'); });
          resolve();
        });
      } catch (e) { resolve(); }
    });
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
        const aliases = r.aliases || [];
        // 填了别名/关键词 → 只送检包含它们的文本（省 token）；留空 → 全页送检（覆盖广）
        const terms = [r.pattern].concat(aliases).map(function (t) {
          return String(t).toLowerCase();
        }).filter(Boolean);
        aiRules.push({
          pattern: r.pattern,
          aliases: aliases,
          terms: aliases.length ? terms : [],
          nl: aliases.length === 0,
          strength: strength
        });
      } else {
        keywordRules.push({ kw: String(r.pattern).toLowerCase(), strength: strength });
      }
    });
  }

  function listen() {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes[F.KEYS.EXEMPT] || changes[F.KEYS.FORCE]) {
        loadFeedback().then(refresh); // 反馈表变化 → 重新加载并重扫
        return;
      }
      if (!changes[F.KEYS.SETTINGS]) return;
      const prevLang = settings.language;
      settings = Storage.mergeDefaults(changes[F.KEYS.SETTINGS].newValue);
      aiGen++;               // 规则已变，过期的 AI 结果直接丢弃
      aiQueue.length = 0;
      compile();
      if (settings.language !== prevLang) {
        F.loadLang(settings.language).then(refresh); // 语言切换后重绘遮罩文案
      } else {
        refresh();
      }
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

        // 反馈表检查：豁免直接跳过，强制直接遮罩
        let block = null;
        const fbActive = exemptSet.size > 0 || forceMap.size > 0;
        if (fbActive) {
          block = normalizeSpace(target.textContent);
          const hash = F.hashStr(block.slice(0, 600));
          if (exemptSet.has(hash)) continue;
          const fs = forceMap.get(hash);
          if (fs) { applyMask(target, fs, hash, block.slice(0, 600)); continue; }
        }

        const hit = matchText(text);
        if (hit) {
          if (block === null) block = normalizeSpace(target.textContent);
          const bt = block.slice(0, 600);
          applyMask(target, hit.strength, F.hashStr(bt), bt);
          continue;
        }

        if (aiRules.length) {
          if (block === null) block = normalizeSpace(target.textContent);
          if (block.length >= 2 && aiEligible(block)) {
            const bt = block.slice(0, 600);
            considerAI(target, bt, F.hashStr(bt));
          }
        }
      }

      scanAttrs(root);
    } finally {
      scanning = false;
    }
  }

  // 判断文本是否有 AI 送检价值：命中某规则关键词，或存在「全页扫描」规则（无别名）
  function aiEligible(text) {
    const lower = text.toLowerCase();
    return aiRules.some(function (r) {
      if (r.nl) return true; // 无别名规则 = 全页扫描
      return r.terms.some(function (term) { return lower.indexOf(term) !== -1; });
    });
  }

  // 扫描元素属性文本（alt/title/aria-label）：覆盖图片、视频封面、按钮等线索
  function scanAttrs(root) {
    if (!root || !root.querySelectorAll) return;
    let els;
    try { els = root.querySelectorAll('[alt],[title],[aria-label]'); } catch (e) { return; }

    const list = [];
    if (root.tagName && root.hasAttribute &&
      (root.hasAttribute('alt') || root.hasAttribute('title') || root.hasAttribute('aria-label'))) {
      list.push(root);
    }
    for (let i = 0; i < els.length; i++) list.push(els[i]);

    const limit = list.length > MAX_SCAN_NODES ? MAX_SCAN_NODES : list.length;
    for (let i = 0; i < limit; i++) {
      const el = list[i];
      if (!el || el.hasAttribute('data-faychi-owned')) continue;
      if (el.closest('[data-faychi-owned]')) continue;
      if (SKIP_TAGS.has(el.tagName)) continue;

      const parts = [];
      ['alt', 'title', 'aria-label'].forEach(function (a) {
        const v = el.getAttribute(a);
        if (v) parts.push(v);
      });
      const text = normalizeSpace(parts.join(' '));
      if (text.length < 2) continue;
      const bt = text.slice(0, 600);
      const hash = F.hashStr(bt);

      if (exemptSet.has(hash)) continue;
      const fs = forceMap.get(hash);
      if (fs) { applyMask(el, fs, hash, bt); continue; }

      const hit = matchText(text);
      if (hit) { applyMask(el, hit.strength, hash, bt); continue; }

      if (aiRules.length && aiEligible(text)) {
        considerAI(el, bt, hash);
      }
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

  // 视口门控入口：命中缓存直接应用；否则登记到视口观察器，进入视口后才送检
  function considerAI(el, text, hash) {
    if (!settings.ai || !settings.ai.enabled || !settings.ai.apiKey) return;
    if (!aiRules.length) return;
    if (!el || maskedEls.has(el) || pendingEls.has(el) || vpMap.has(el)) return;

    if (aiCache.has(text)) {
      const s = aiCache.get(text);
      if (s) applyMask(el, s, hash, text);
      return;
    }

    const io = ensureVpObserver();
    if (!io) { dispatchAI({ target: el, text: text, hash: hash }); return; }
    if (vpMap.size >= MAX_AI_CANDIDATES) return; // 上限保护
    vpMap.set(el, { target: el, text: text, hash: hash });
    io.observe(el);
  }

  function ensureVpObserver() {
    if (vpObserver) return vpObserver;
    if (typeof IntersectionObserver === 'undefined') return null; // 环境不支持则退化为立即送检
    vpObserver = new IntersectionObserver(handleIntersections, { rootMargin: '300px' });
    return vpObserver;
  }

  function handleIntersections(entries) {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const el = e.target;
      const cand = vpMap.get(el);
      if (!cand) continue;
      if (!e.isIntersecting) continue; // 仍不可见：继续观察
      vpObserver.unobserve(el);
      vpMap.delete(el);
      if (!el.isConnected || maskedEls.has(el) || pendingEls.has(el)) continue;
      dispatchAI(cand);
    }
  }

  // 实际送检：在途请求挂靠去重；其余进微批队列 + 预遮罩
  function dispatchAI(cand) {
    if (aiCache.has(cand.text)) {
      const s = aiCache.get(cand.text);
      if (s) applyMask(cand.target, s, cand.hash, cand.text);
      return;
    }
    const entry = aiInflight.get(cand.text);
    if (entry) {
      entry.els.push(cand.target); // 相同文本已排队或在途：挂靠，避免重复送检
      preMask(cand.target);
      return;
    }
    aiInflight.set(cand.text, { els: [cand.target], gen: aiGen });
    preMask(cand.target);
    aiQueue.push({ text: cand.text });
    scheduleFlush();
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
            if (strength) applyMask(el, strength, F.hashStr(t), t); // applyMask 内部会先揭开预遮罩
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
    ov.textContent = F.t('content.checking');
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
      '.faychi-mask-overlay{position:absolute;inset:0;display:flex;flex-direction:column;',
      'align-items:center;justify-content:center;gap:6px;background:rgba(15,32,55,.82);',
      'color:#cbd5e1;font-size:12px;line-height:1.4;font-family:-apple-system,BlinkMacSystemFont,',
      '"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;border-radius:4px;',
      'z-index:2147483000;text-align:center;padding:6px;box-sizing:border-box;}',
      '.faychi-mask-overlay.faychi-blur{background:rgba(15,32,55,.35);backdrop-filter:blur(7px);',
      '-webkit-backdrop-filter:blur(7px);}',
      '.faychi-mask-tip{cursor:pointer;}',
      '.faychi-mask-tip:hover{color:#e2e8f0;}',
      '.faychi-fp-btn{cursor:pointer;border:1px solid rgba(148,163,184,.55);',
      'background:rgba(148,163,184,.18);color:#cbd5e1;font-size:11px;line-height:1;',
      'padding:3px 9px;border-radius:4px;font-family:inherit;z-index:2147483001;}',
      '.faychi-fp-btn:hover{background:rgba(148,163,184,.34);color:#f1f5f9;}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }

  // 生成「误屏蔽」按钮：点击后立即恢复该元素并写入豁免表
  function buildFpButton(el) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'faychi-fp-btn';
    btn.setAttribute('data-faychi-owned', 'fp');
    btn.textContent = F.t('content.falsePositive');
    btn.title = F.t('content.falsePositiveTitle');
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      ev.preventDefault();
      const meta = el.__faychiMeta || {};
      revealEl(el);
      reportFeedback('false-positive', meta.hash, meta.text);
    });
    return btn;
  }

  function applyMask(el, strength, hash, text) {
    if (!el) return;
    unpreMask(el); // 若处于预遮罩状态，先移除临时遮罩
    if (maskedEls.has(el) || el.hasAttribute('data-faychi-owned')) return;
    maskedEls.add(el);
    el.setAttribute('data-faychi-owned', strength);
    el.__faychiMeta = { hash: hash || '', text: text || '' };
    if (!el.__faychiOrig) {
      el.__faychiOrig = { display: el.style.display, filter: el.style.filter, position: el.style.position };
    }

    if (strength === 'heavy') {
      el.style.display = 'none';
    } else if (REPLACED_TAGS.has(el.tagName)) {
      // 替换元素无法承载遮罩层，改用滤镜模糊
      el.style.filter = 'blur(12px)';
    } else {
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      const ov = document.createElement('div');
      ov.className = 'faychi-mask-overlay' + (strength === 'medium' ? ' faychi-blur' : '');
      ov.setAttribute('data-faychi-owned', 'overlay');
      const tip = document.createElement('span');
      tip.className = 'faychi-mask-tip';
      tip.textContent = F.t('content.blockedTip');
      tip.addEventListener('click', function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
        revealEl(el);
      });
      ov.appendChild(tip);
      ov.appendChild(buildFpButton(el));
      el.appendChild(ov);
    }

    flushStats();
  }

  // 恢复单个元素到未屏蔽状态（点击查看 / 误屏蔽 / resetAll 共用）
  function revealEl(el) {
    if (!el || !maskedEls.has(el)) return;
    maskedEls.delete(el);
    el.style.cursor = '';
    el.removeAttribute('title');
    el.removeAttribute('data-faychi-owned');
    if (el.__faychiOrig) {
      el.style.display = el.__faychiOrig.display;
      el.style.filter = el.__faychiOrig.filter;
      el.style.position = el.__faychiOrig.position;
    }
    el.querySelectorAll(':scope > .faychi-mask-overlay').forEach(function (o) { o.remove(); });
  }

  // 上报用户反馈，并立即在本地生效（无需等待 storage 变更回调）
  function reportFeedback(action, hash, text) {
    if (!hash) return;
    if (action === 'false-positive') {
      exemptSet.add(hash);
      forceMap.delete(hash);
    } else if (action === 'should-block') {
      forceMap.set(hash, settings.defaultStrength || 'medium');
      exemptSet.delete(hash);
    }
    sendMessage({
      type: 'feedback',
      action: action,
      hash: hash,
      text: text || '',
      strength: settings.defaultStrength || 'medium'
    });
  }

  function resetAll() {
    if (vpObserver) { vpObserver.disconnect(); vpObserver = null; }
    vpMap.clear();
    Array.from(pendingEls).forEach(unpreMask);
    pendingEls.clear();
    Array.from(maskedEls).forEach(function (el) {
      if (el && el.isConnected) revealEl(el);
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
    // 清理已从 DOM 移除的待观察元素，避免观察器泄漏
    if (vpMap.size) {
      vpMap.forEach(function (cand, el) {
        if (!el.isConnected) {
          if (vpObserver) vpObserver.unobserve(el);
          vpMap.delete(el);
        }
      });
    }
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
