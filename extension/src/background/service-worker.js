// FaychiAI 后台 Service Worker：AI 语义分类网关 + 屏蔽统计
importScripts('/src/shared/constants.js', '/src/shared/storage.js');

const F = globalThis.Faychi;
const Storage = F.Storage;

const AI_CACHE_PREFIX = 'faychi_ai_cache:';
const AI_CACHE_TTL = 30 * 24 * 60 * 60 * 1000; // IndexedDB 持久缓存 30 天
const AI_LOGS_MAX = 50;                   // 判定日志保留条数
const FEEDBACK_MAX = 200;                 // 反馈流水保留条数
const FB_MAP_MAX = 500;                   // 豁免/强屏表容量（FIFO 淘汰）
const STRENGTH_ORDER = { light: 0, medium: 1, heavy: 2 };

let statBuf = 0;
let statTimer = null;

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return;

  if (msg.type === 'ai-classify') {
    classify(msg)
      .then(sendResponse)
      .catch(function (err) {
        sendResponse({ matched: [], error: String((err && err.message) || err) });
      });
    return true; // 异步响应
  }

  if (msg.type === 'stat') {
    statBuf += msg.n || 0;
    if (!statTimer) statTimer = setTimeout(flushStats, 2000);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'test-ai') {
    testAI(msg.ai)
      .then(sendResponse)
      .catch(function (err) {
        sendResponse({ ok: false, error: String((err && err.message) || err) });
      });
    return true;
  }

  if (msg.type === 'feedback') {
    handleFeedback(msg)
      .then(function (r) { sendResponse(r || { ok: true }); })
      .catch(function () { sendResponse({ ok: false }); });
    return true;
  }
});

// ---------- 右键菜单：屏蔽选中文本 ----------

const MENU_BLOCK_SELECTION = 'faychi-block-selection';

async function buildMenu() {
  let title = 'Block selected text';
  try {
    const s = await Storage.getSettings();
    await F.loadLang(s.language);
    title = F.t('menu.blockSelection');
  } catch (e) { /* ignore */ }
  try {
    chrome.contextMenus.removeAll(function () {
      chrome.contextMenus.create({
        id: MENU_BLOCK_SELECTION,
        title: title,
        contexts: ['selection']
      });
    });
  } catch (e) { /* ignore */ }
}

chrome.runtime.onInstalled.addListener(buildMenu);
chrome.runtime.onStartup.addListener(buildMenu);

chrome.contextMenus.onClicked.addListener(function (info) {
  if (info.menuItemId !== MENU_BLOCK_SELECTION) return;
  const text = String(info.selectionText || '').replace(/\s+/g, ' ').trim();
  if (!text) return;
  // 选中的文本 → 关键词规则（全局生效，之后可在设置页编辑）
  Storage.addRule({ type: 'keyword', pattern: text.slice(0, 80), strength: null })
    .catch(function () { /* ignore */ });
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local' || !changes[F.KEYS.SETTINGS]) return;
  const v = changes[F.KEYS.SETTINGS];
  const prev = v.oldValue && v.oldValue.language;
  const next = v.newValue && v.newValue.language;
  if (prev !== next) buildMenu(); // 界面语言变化后重建菜单标题
});

async function flushStats() {
  statTimer = null;
  const n = statBuf;
  statBuf = 0;
  if (!n) return;
  try {
    await Storage.addBlocked(n);
  } catch (e) { /* ignore */ }
}

async function classify(msg) {
  const started = Date.now();
  const ai = msg.ai || {};
  if (!ai.enabled || !ai.apiKey) return { matched: [], skipped: 'ai-not-configured' };

  const rules = (msg.rules || []).filter(function (r) { return r && r.pattern; });
  const texts = msg.texts || [];
  if (!rules.length || !texts.length) return { matched: [] };

  const ruleLines = rules.map(function (r, i) {
    const aliasStr = (r.aliases && r.aliases.length) ? '（相关词：' + r.aliases.join('、') + '，用于确认所指对象）' : '';
    return (i + 1) + '. ' + r.pattern + aliasStr;
  });

  // 规则签名 + 置信度阈值参与缓存 key：任一变更后旧缓存自动失效
  const minConf = (typeof ai.minConfidence === 'number') ? ai.minConfidence : 0;
  const rulesKey = F.hashStr(JSON.stringify(rules) + '|' + minConf);

  pruneCache(); // 每个 SW 生命周期清一次过期缓存（异步，不阻塞）

  // L2 持久缓存查询（IndexedDB，浏览器重启后仍有效）
  const cacheKeys = texts.map(function (t) { return AI_CACHE_PREFIX + F.hashStr(t) + ':' + rulesKey; });
  let cached = {};
  try {
    cached = (await idbGetMany(cacheKeys)) || {};
  } catch (e) { /* IndexedDB 不可用时退化为直连 */ }

  const hits = new Map();       // idx -> strength|null
  const misses = [];            // 需送检的 idx
  const cacheHitIdx = new Set();
  texts.forEach(function (t, i) {
    const entry = cached[cacheKeys[i]];
    if (entry && typeof entry === 'object' && (Date.now() - entry.t) < AI_CACHE_TTL) {
      hits.set(i, entry.s || null);
      cacheHitIdx.add(i);
    } else {
      misses.push(i);
    }
  });

  if (misses.length) {
    const missTexts = misses.map(function (i) { return texts[i]; });
    const results = await classifySlice(missTexts, ruleLines, ai); // 截断/解析异常自动拆半
    const now = Date.now();
    const toCache = {};
    misses.forEach(function (i, k) {
      const item = results[k];
      const ruleNos = (item && item.rules) || [];
      let best = null;
      // 置信度低于阈值时不遮罩（模型未返回置信度时按命中处理，保持兼容）
      const conf = item && item.confidence;
      const confident = (conf === null || conf === undefined || conf >= minConf);
      if (confident) {
        ruleNos.forEach(function (no) {
          const r = rules[no - 1];
          if (!r || !r.strength) return;
          if (!best || STRENGTH_ORDER[r.strength] > STRENGTH_ORDER[best]) best = r.strength;
        });
      }
      hits.set(i, best);
      toCache[cacheKeys[i]] = { s: best, t: now };
    });
    try { await idbSetMany(toCache); } catch (e) { /* ignore */ }
  }

  // 判定日志（最近 50 条，供 options 页排查误判；含 hash 供「该屏蔽」反馈）
  const logs = texts.map(function (t, i) {
    const fromCache = cacheHitIdx.has(i);
    const s = hits.get(i);
    return {
      text: String(t).slice(0, 80),
      hash: F.hashStr(t),
      hit: !!s,
      strength: s || '',
      src: fromCache ? 'cache' : 'ai',
      ms: fromCache ? 0 : Date.now() - started,
      time: Date.now()
    };
  });
  appendAILogs(logs);

  const matched = [];
  hits.forEach(function (strength, idx) {
    matched.push({ idx: idx, strength: strength });
  });

  return { matched: matched };
}

// 单批送检；输出截断或解析失败时拆半重试，把损失缩小到子集
async function classifySlice(slice, ruleLines, ai) {
  if (!slice.length) return [];
  const r = await askAI(slice, ruleLines, ai);
  if (r.parseFailed && slice.length === 1) throw new Error('AI 返回格式无法解析');
  if (!r.truncated && !r.parseFailed) return r.results;
  if (slice.length === 1) return r.results; // 截断但勉强解析成功：尽力返回
  const mid = Math.ceil(slice.length / 2);
  const a = await classifySlice(slice.slice(0, mid), ruleLines, ai);
  const b = await classifySlice(slice.slice(mid), ruleLines, ai);
  return a.concat(b);
}

async function askAI(slice, ruleLines, ai) {
  const r = await chatRaw(ai, [
    { role: 'system', content: '你是 FaychiAI 的内容过滤引擎。判断文本是否“实质涉及”指定目标，禁止联想和扩大范围。' },
    {
      role: 'user',
      content:
        '对每条文本，判断它是否实质涉及下列目标之一。\n\n' +
        '【命中标准】文本必须实质讨论、描述或揭示目标相关的内容才算命中，例如：剧情、情节、人物命运、观点表达、实质讨论、同义/暗喻/指代。\n' +
        '【不命中（matched 必须为空）】\n' +
        '  · 仅出现目标名称、标题、角色名，没有任何实质内容；\n' +
        '  · 评分、出版/上映信息、作者、出版社、价格、页数等元数据；\n' +
        '  · 求推荐、纯主观评价（如“很好看/太烂了/神作”）而无实质内容；\n' +
        '  · 与目标无关，只是碰巧出现相同字词（用相关词判断是否同一对象）。\n\n' +
        '目标（序号从 1 开始）：\n' + ruleLines.join('\n') + '\n\n' +
        '待判定文本：\n' + slice.map(function (t, i) { return '[' + i + '] ' + t; }).join('\n') + '\n\n' +
        '对每条文本，把命中的目标序号放入 matched 数组（未命中为空数组），并给出置信度 confidence（0~1 的小数）。\n' +
        '严格只输出如下 JSON，不要任何解释或代码块标记：\n' +
        '{"results":[{"idx":0,"matched":[1],"confidence":0.93},{"idx":1,"matched":[],"confidence":0.05}]}'
    }
  ]);
  let parsed = null;
  try { parsed = JSON.parse(extractJson(r.content)); } catch (e) { /* 保留 null */ }
  return {
    results: parsed ? normalizeResults(parsed, slice.length) : [],
    truncated: !!r.truncated,
    parseFailed: parsed === null
  };
}

// ---------- IndexedDB 持久缓存（AI 判定结果，跨页面/跨会话保留） ----------

const IDB_NAME = 'faychi_cache';
const IDB_STORE = 'ai';
let idbPromise = null;

function idbOpen() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise(function (resolve, reject) {
    let req;
    try { req = indexedDB.open(IDB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = function () {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'k' });
      }
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
  return idbPromise;
}

async function idbGetMany(keys) {
  const db = await idbOpen();
  return await new Promise(function (resolve, reject) {
    const out = {};
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    keys.forEach(function (k) {
      const r = store.get(k);
      r.onsuccess = function () {
        const v = r.result;
        if (v && v.k === k) out[k] = { s: v.s, t: v.t };
      };
    });
    tx.oncomplete = function () { resolve(out); };
    tx.onerror = function () { reject(tx.error); };
  });
}

async function idbSetMany(map) {
  const db = await idbOpen();
  return await new Promise(function (resolve, reject) {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    Object.keys(map).forEach(function (k) {
      store.put({ k: k, s: map[k].s, t: map[k].t });
    });
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error); };
  });
}

// 清理过期缓存（每个 SW 生命周期触发一次）
let pruned = false;
async function pruneCache() {
  if (pruned) return;
  pruned = true;
  try {
    const db = await idbOpen();
    const cutoff = Date.now() - AI_CACHE_TTL;
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const r = tx.objectStore(IDB_STORE).openCursor();
    r.onsuccess = function () {
      const cur = r.result;
      if (!cur) return;
      if (!cur.value || !cur.value.t || cur.value.t < cutoff) cur.delete();
      cur.continue();
    };
  } catch (e) { /* ignore */ }
}

// ---------- 用户反馈闭环 ----------

// action: 'false-positive'（误屏蔽→豁免表） | 'should-block'（该屏蔽→强制表）
async function handleFeedback(msg) {
  const hash = String(msg.hash || '');
  if (!hash) return { ok: false };
  const action = msg.action;
  const now = Date.now();
  const strength = msg.strength || 'medium';

  const obj = await chrome.storage.local.get([F.KEYS.EXEMPT, F.KEYS.FORCE, F.KEYS.FEEDBACK]);
  const exempt = (obj && obj[F.KEYS.EXEMPT]) || {};
  const force = (obj && obj[F.KEYS.FORCE]) || {};

  if (action === 'false-positive') {
    exempt[hash] = { t: now, text: String(msg.text || '').slice(0, 80) };
    delete force[hash]; // 与强制表互斥
  } else if (action === 'should-block') {
    force[hash] = { t: now, text: String(msg.text || '').slice(0, 80), strength: strength };
    delete exempt[hash];
  } else {
    return { ok: false };
  }

  trimMap(exempt);
  trimMap(force);

  const flow = Array.isArray(obj[F.KEYS.FEEDBACK]) ? obj[F.KEYS.FEEDBACK] : [];
  const entry = {
    hash: hash, action: action,
    text: String(msg.text || '').slice(0, 80),
    strength: strength, time: now
  };

  await chrome.storage.local.set({
    [F.KEYS.EXEMPT]: exempt,
    [F.KEYS.FORCE]: force,
    [F.KEYS.FEEDBACK]: [entry].concat(flow).slice(0, FEEDBACK_MAX)
  });
  return { ok: true };
}

function trimMap(map) {
  const keys = Object.keys(map);
  if (keys.length <= FB_MAP_MAX) return;
  keys.sort(function (a, b) { return (map[a].t || 0) - (map[b].t || 0); });
  keys.slice(0, keys.length - FB_MAP_MAX).forEach(function (k) { delete map[k]; });
}

async function appendAILogs(entries) {
  if (!entries || !entries.length) return;
  try {
    const obj = await chrome.storage.local.get(F.KEYS.AI_LOGS);
    const logs = Array.isArray(obj && obj[F.KEYS.AI_LOGS]) ? obj[F.KEYS.AI_LOGS] : [];
    const next = entries.concat(logs).slice(0, AI_LOGS_MAX);
    await chrome.storage.local.set({ [F.KEYS.AI_LOGS]: next });
  } catch (e) { /* ignore */ }
}

// 从模型输出中提取 JSON（兼容代码围栏、前后多余文字）
function extractJson(s) {
  let t = String(s || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const start = t.search(/[[{]/);
  if (start > 0) t = t.slice(start);
  const end = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (end !== -1) t = t.slice(0, end + 1);
  return t;
}

function toIdxArray(v) {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) {
    return v.map(function (x) {
      if (x && typeof x === 'object') x = x.rule !== undefined ? x.rule : x.ruleNo;
      return Number(x);
    }).filter(function (n) { return Number.isInteger(n); });
  }
  if (typeof v === 'object') {
    const n = Number(v.rule !== undefined ? v.rule : v.ruleNo);
    return Number.isInteger(n) ? [n] : [];
  }
  const n = Number(v);
  return Number.isInteger(n) ? [n] : [];
}

// 归一化为 [{idx, rules:[规则序号]}]，兼容新旧多种返回格式
function normalizeResults(parsed, len) {
  const out = [];
  const pick = function (obj) {
    const idx = Number(obj.idx !== undefined ? obj.idx : obj.index);
    const rules = toIdxArray(obj.matched !== undefined ? obj.matched : obj.rules);
    let conf = Number(obj.confidence);
    if (!isFinite(conf)) conf = null;
    if (Number.isInteger(idx) && idx >= 0 && idx < len) out.push({ idx: idx, rules: rules, confidence: conf });
  };

  let list = null;
  if (Array.isArray(parsed)) list = parsed;
  else if (parsed && Array.isArray(parsed.results)) list = parsed.results;
  else if (parsed && Array.isArray(parsed.matched)) list = parsed.matched;
  if (!list) return out;

  list.forEach(function (item) {
    if (item && typeof item === 'object') pick(item);
    else {
      const idx = Number(item);
      if (Number.isInteger(idx) && idx >= 0 && idx < len) out.push({ idx: idx, rules: [] });
    }
  });
  return out;
}

async function testAI(ai) {
  if (!ai || !ai.apiKey) return { ok: false, error: '未填写 API Key' };
  const content = await chat(ai, [
    { role: 'user', content: '回复 JSON：{"ok":true}' }
  ]);
  return { ok: true, content: String(content).slice(0, 80) };
}

// 底层请求：429/5xx/网络错误自动重试一次；返回 { content, truncated }
async function chatRaw(ai, messages) {
  const endpoint = String(ai.baseUrl || '').replace(/\/+$/, '') + '/chat/completions';
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise(function (r) { setTimeout(r, 800); });
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 20000);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + ai.apiKey
        },
        body: JSON.stringify({
          model: ai.model || 'deepseek-chat',
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: messages
        }),
        signal: ctrl.signal
      });
      if (!resp.ok) {
        const body = await resp.text();
        const err = new Error('HTTP ' + resp.status + ' ' + body.slice(0, 200));
        if (resp.status === 429 || resp.status >= 500) { lastErr = err; continue; }
        throw err; // 4xx 配置类错误不重试
      }
      const data = await resp.json();
      const choice = data && data.choices && data.choices[0];
      return {
        content: (choice && choice.message && choice.message.content) || '',
        truncated: !!(choice && choice.finish_reason === 'length')
      };
    } catch (e) {
      lastErr = e; // 网络错误/超时：下一轮重试
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('请求失败');
}

async function chat(ai, messages) {
  const r = await chatRaw(ai, messages);
  return r.content;
}
