// FaychiAI 全局常量（在 content script / popup / options / service worker 中共用）
// 统一挂在 globalThis.Faychi 命名空间下，避免 ES Module 在不同运行环境的兼容问题。
(function () {
  const F = (globalThis.Faychi = globalThis.Faychi || {});

  F.KEYS = {
    SETTINGS: 'faychi_settings',
    STATS: 'faychi_stats',
    AI_LOGS: 'faychi_ai_logs',
    FEEDBACK: 'faychi_feedback', // 反馈流水 [{hash,action,text,strength,time}]
    EXEMPT: 'faychi_exempt',     // 误屏蔽豁免表 { [hash]: {t,text} }
    FORCE: 'faychi_force'        // 该屏蔽强制表 { [hash]: {t,text,strength} }
  };

  // 屏蔽强度
  F.STRENGTHS = {
    light: '轻度（遮罩）',
    medium: '中度（模糊）',
    heavy: '重度（移除）'
  };

  // 规则类型（值为 i18n key，渲染时经 F.t 取文案）
  F.RULE_TYPES = {
    keyword: 'ruleType.keyword',
    regex: 'ruleType.regex',
    ai: 'ruleType.ai'
  };

  // 站点范围模式
  F.SCOPE_MODES = {
    all: '所有网站',
    include: '仅选中的网站',
    exclude: '除选中的网站外'
  };

  // 常用平台预设（勾选后即把 domains 加入站点范围）
  F.PLATFORMS = [
    { id: 'youtube', name: 'YouTube', domains: ['youtube.com'] },
    { id: 'twitter', name: 'X / Twitter', domains: ['x.com', 'twitter.com'] },
    { id: 'bilibili', name: '哔哩哔哩', domains: ['bilibili.com'] },
    { id: 'zhihu', name: '知乎', domains: ['zhihu.com'] },
    { id: 'weibo', name: '微博', domains: ['weibo.com'] },
    { id: 'reddit', name: 'Reddit', domains: ['reddit.com'] },
    { id: 'douban', name: '豆瓣', domains: ['douban.com'] },
    { id: 'douyin', name: '抖音', domains: ['douyin.com'] },
    { id: 'xiaohongshu', name: '小红书', domains: ['xiaohongshu.com'] },
    { id: 'facebook', name: 'Facebook', domains: ['facebook.com'] },
    { id: 'instagram', name: 'Instagram', domains: ['instagram.com'] },
    { id: 'tiktok', name: 'TikTok', domains: ['tiktok.com'] }
  ];

  // 场景包：一键添加的成套规则（name/pattern 均为 i18n key，渲染时经 F.t 取本地化文案）
  F.RULE_PRESETS = [
    {
      id: 'spoiler',
      name: 'preset.spoilerName',
      rules: [{ type: 'ai', patternKey: 'preset.spoilerPattern', strength: 'heavy' }]
    },
    {
      id: 'anxiety',
      name: 'preset.anxietyName',
      rules: [{ type: 'ai', patternKey: 'preset.anxietyPattern', strength: 'medium' }]
    },
    {
      id: 'flame',
      name: 'preset.flameName',
      rules: [{ type: 'ai', patternKey: 'preset.flamePattern', strength: 'medium' }]
    }
  ];

  F.DEFAULT_SETTINGS = {
    enabled: true,
    defaultStrength: 'medium',
    language: 'auto', // auto = 跟随浏览器；zh_CN / en = 手动指定
    rules: [],
    scope: {
      mode: 'all',
      sites: []
    },
    ai: {
      enabled: false,
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      premask: false,
      minConfidence: 0.6 // 低于该置信度的命中不遮罩
    }
  };

  // 规范化域名：去掉协议、路径、前导 www. / *.
  F.normalizeDomain = function (input) {
    let d = String(input || '').trim().toLowerCase();
    if (!d) return '';
    d = d.replace(/^https?:\/\//, '').split('/')[0].split('?')[0];
    d = d.replace(/^\*\./, '').replace(/^www\./, '');
    return d;
  };

  // 判断 hostname 是否匹配某域名（含子域）
  F.matchSite = function (hostname, domain) {
    const h = String(hostname || '').toLowerCase();
    const d = F.normalizeDomain(domain);
    if (!d) return false;
    return h === d || h.endsWith('.' + d);
  };

  // 判断当前站点是否在生效范围内
  F.inScope = function (scope, hostname) {
    const s = scope || {};
    const mode = s.mode || 'all';
    if (mode === 'all') return true;
    const sites = Array.isArray(s.sites) ? s.sites : [];
    const matched = sites.some(function (d) { return F.matchSite(hostname, d); });
    if (mode === 'include') return matched;
    if (mode === 'exclude') return !matched;
    return true;
  };

  F.uuid = function () {
    return 'r_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  };

  // 稳定短哈希（反馈豁免/强屏、AI 缓存 key 共用；附长度降低碰撞）
  F.hashStr = function (s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    }
    return (h >>> 0).toString(36) + '_' + s.length.toString(36);
  };

  // ---------- 国际化 ----------

  // i18n key 仅允许 [a-zA-Z0-9_]；这里把调用侧的「点分」写法统一转为下划线
  F.i18nKey = function (key) { return String(key).replace(/\./g, '_'); };

  // 手动语言覆盖表（null = 使用 chrome.i18n 跟随浏览器）
  F._locale = null;

  // 读取并启用指定语言文案；lang 为 'auto' 时清除覆盖
  F.loadLang = async function (lang) {
    if (!lang || lang === 'auto') { F._locale = null; return; }
    try {
      if (!(globalThis.chrome && chrome.runtime && chrome.runtime.getURL)) { F._locale = null; return; }
      const url = chrome.runtime.getURL('_locales/' + lang + '/messages.json');
      const res = await fetch(url);
      const data = await res.json();
      const map = {};
      Object.keys(data).forEach(function (k) {
        const entry = data[k];
        if (entry && typeof entry.message === 'string') map[k] = entry.message;
      });
      F._locale = map;
    } catch (e) { F._locale = null; }
  };

  // 替换 $1/$2 占位符（chrome.i18n 之外的手动文案需要自行替换）
  function applySubs(msg, subs) {
    const arr = Array.isArray(subs) ? subs : [subs];
    return String(msg).replace(/\$(\d+)/g, function (_, n) {
      const i = Number(n) - 1;
      return arr[i] !== undefined ? String(arr[i]) : '';
    });
  }

  // 解析文案：优先手动语言覆盖，其次 chrome.i18n，最后回退 key
  // 说明：chrome.i18n 不会替换裸露的 $1（需 placeholders 定义），故统一取原文后自行替换
  F.t = function (key, subs) {
    const k = F.i18nKey(key);
    let msg = null;
    if (F._locale && F._locale[k] !== undefined) {
      msg = F._locale[k];
    } else {
      try {
        if (globalThis.chrome && chrome.i18n && chrome.i18n.getMessage) {
          msg = chrome.i18n.getMessage(k) || null;
        }
      } catch (e) { /* ignore */ }
    }
    if (!msg) return key;
    return subs !== undefined ? applySubs(msg, subs) : msg;
  };

  // 将文档内 [data-i18n] / [data-i18n-ph] / [data-i18n-title] 元素填充为本地化文案
  // 未命中翻译时保留元素原有文案，避免显示 key
  F.applyI18n = function (root) {
    const scope = root || document;
    const get = function (key) {
      const k = F.i18nKey(key);
      if (F._locale && F._locale[k] !== undefined) return F._locale[k];
      try {
        if (globalThis.chrome && chrome.i18n && chrome.i18n.getMessage) {
          return chrome.i18n.getMessage(k) || null;
        }
      } catch (e) { /* ignore */ }
      return null;
    };
    scope.querySelectorAll('[data-i18n]').forEach(function (el) {
      const m = get(el.getAttribute('data-i18n'));
      if (m) el.textContent = m;
    });
    scope.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
      const m = get(el.getAttribute('data-i18n-ph'));
      if (m) el.setAttribute('placeholder', m);
    });
    scope.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      const m = get(el.getAttribute('data-i18n-title'));
      if (m) el.setAttribute('title', m);
    });
  };
})();
