# FaychiAI

> 语义级浏览器内容过滤扩展 —— 一次设置、全网站生效，用 AI 语义理解替你屏蔽剧透、焦虑、引战等干扰内容，重新掌控自己的信息流。
>
> Semantic browser content filtering — set it once, works everywhere. AI semantic understanding shields you from spoilers, anxiety-bait and flame-bait so you can take back control of your feed.

**简体中文** ｜ [English](#english)

---

## 简体中文

FaychiAI 基于 Manifest V3，支持 Chrome / Edge（及所有 Chromium 内核浏览器）。区别于传统「关键词屏蔽」，它用语义识别替代字符串匹配，能识别暗喻式剧透、同义表达、指代类内容，并支持三级屏蔽强度。

### 功能特性

- **关键词 / 正则规则**：本地即时生效，无需任何配置
- **AI 语义识别**（可选）：识别「最后主角牺牲了」这类不提名字的暗喻式剧透、贩卖焦虑话术，接入任意 OpenAI 兼容接口（DeepSeek / 通义千问 / GLM 等）
- **三级屏蔽强度**：轻度遮罩（点击展开）/ 中度模糊（点击查看）/ 重度移除
- **规则场景包**：内置「防剧透 / 防贩卖焦虑 / 防引战」一键预设
- **反馈闭环**：一键标注「误屏蔽」或「该屏蔽」，自动学习并按记录豁免 / 强制
- **右键快捷屏蔽**：选中文本右键即可加入关键词规则
- **多语言界面**：简体中文 / 繁體中文 / English / 日本語 / 한국어 / Español / Français / Deutsch / Русский（共 9 种）
- **识别补强**：扫描 `alt` / `title` / `aria-label` 等属性，置信度阈值过滤，支持 iframe
- **动态内容支持**：对无限滚动、短视频信息流等懒加载内容自动监听处理
- **性能优化**：视口懒扫（仅接近视口的内容才送 AI 判定）+ IndexedDB 持久缓存，降低 token 消耗
- **配置导入导出**：一键备份 / 恢复规则
- **本地优先**：关闭 AI 时全部在本地处理，内容不外传

### 安装（本地加载）

#### Chrome
1. 地址栏输入 `chrome://extensions` 回车
2. 打开右上角「开发者模式」
3. 点「加载已解压的扩展程序」，选择 `extension` 目录

#### Edge
1. 地址栏输入 `edge://extensions` 回车
2. 打开左下角「开发人员模式」
3. 点「加载解压缩的扩展」，选择 `extension` 目录

### 快速上手

1. 点击工具栏 FaychiAI 图标打开弹窗
2. 输入要屏蔽的词（如「剧透」），点「添加」
3. 打开任意命中该词的网页，内容会被自动遮罩

想识别暗喻、同义类内容：进入「设置」→ 开启「AI 语义识别」→ 填入 Base URL / API Key / 模型 → 点「测试连接」。
嫌配置麻烦也可先试「场景包」：设置页点一下「防剧透」即可生成对应规则。

### 目录结构

```
FaychiAI/
├── extension/                    # 浏览器扩展（Manifest V3）
│   ├── manifest.json
│   ├── icons/                    # 扩展图标
│   ├── _locales/                 # 多语言文案（9 种语言）
│   └── src/
│       ├── shared/               # 常量与存储读写
│       ├── content/              # DOM 捕获 + 屏蔽渲染
│       ├── background/           # Service Worker：AI 分类网关 + 统计 + 右键菜单
│       ├── popup/                # 弹窗：开关 / 强度 / 规则 / 语言
│       └── options/              # 设置页：规则 / 场景包 / AI 配置 / 反馈管理 / 导入导出
├── FaychiAI-开发文档.md           # 技术方案与需求
└── 使用说明.md                    # 面向用户的使用手册
```

### 文档

- [开发文档](FaychiAI-开发文档.md) —— 产品定位、功能需求、技术架构、数据模型、API 草案、里程碑
- [使用说明](使用说明.md) —— 安装、上手、设置、AI 配置、FAQ

### 技术栈

Manifest V3 · 原生 JavaScript（无构建依赖）· chrome.storage · IndexedDB · OpenAI 兼容大模型接口

### 路线图

- **Phase 1 · MVP**：AI 智能防剧透，适配 Top5 站点
- **Phase 2 · 功能拓展**：全场景自定义过滤、多模型分级、跨平台偏好同步
- **Phase 3 · 生态扩张**：本地轻量模型、B 端合作、移动端适配

### 说明

当前为 MVP 版本（v0.6.0）：AI 语义识别需自备大模型 API Key；未含账号登录、订阅付费与跨设备同步。

---

<a id="english"></a>

## English

FaychiAI is a Manifest V3 extension for Chrome / Edge (and all Chromium-based browsers). Unlike traditional keyword blocking, it uses **semantic understanding** instead of string matching — catching metaphorical spoilers, paraphrased or indirect references — with three levels of masking strength.

### Features

- **Keyword / Regex rules**: take effect instantly and locally, no setup required
- **AI semantic recognition** (optional): detects unnamed metaphorical spoilers like "the protagonist sacrifices himself in the end" and anxiety-bait phrasing; works with any OpenAI-compatible API (DeepSeek, Qwen, GLM, …)
- **Three masking levels**: light overlay (click to reveal) / medium blur (click to view) / heavy removal
- **Rule presets**: one-click packs for "Anti-spoiler / Anti-anxiety-bait / Anti-flame-bait"
- **Feedback loop**: flag content as "false positive" or "should block"; the extension learns and exempts / forces by record
- **Right-click quick block**: select any text and add it to keyword rules from the context menu
- **Multilingual UI**: Simplified Chinese / Traditional Chinese / English / Japanese / Korean / Spanish / French / German / Russian (9 languages)
- **Smarter detection**: scans `alt` / `title` / `aria-label` attributes, confidence threshold filtering, iframe support
- **Dynamic content support**: automatically handles infinite scroll and short-video feeds
- **Performance**: viewport lazy-scan (only content near the viewport is sent to AI) + IndexedDB persistent cache to cut token usage
- **Import / export config**: one-click backup and restore
- **Local-first**: with AI off, everything runs locally — no content leaves your device

### Install (load unpacked)

#### Chrome
1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `extension` directory

#### Edge
1. Go to `edge://extensions`
2. Enable **Developer mode** (bottom left)
3. Click **Load unpacked** and select the `extension` directory

### Quick start

1. Click the FaychiAI icon in the toolbar to open the popup
2. Enter a word to block (e.g. "spoiler") and click **Add**
3. Open any page containing it — matching content is masked automatically

To catch metaphors and paraphrases: open **Settings** → enable **AI semantic recognition** → fill in Base URL / API Key / Model → click **Test connection**.
Prefer a shortcut? Try **presets**: click "Anti-spoiler" on the settings page to generate the rules for you.

### Project structure

```
FaychiAI/
├── extension/                    # Browser extension (Manifest V3)
│   ├── manifest.json
│   ├── icons/                    # Extension icons
│   ├── _locales/                 # i18n messages (9 languages)
│   └── src/
│       ├── shared/               # Constants & storage
│       ├── content/              # DOM capture + masking renderer
│       ├── background/           # Service worker: AI gateway, stats, context menu
│       ├── popup/                # Popup: toggle / strength / rules / language
│       └── options/              # Options: rules / presets / AI config / feedback / import-export
├── FaychiAI-开发文档.md           # Design & requirements (Chinese)
└── 使用说明.md                    # User manual (Chinese)
```

### Documentation

- [Design doc](FaychiAI-开发文档.md) — positioning, requirements, architecture, data model, API draft, milestones *(Chinese)*
- [User manual](使用说明.md) — install, setup, AI config, FAQ *(Chinese)*

### Tech stack

Manifest V3 · Vanilla JavaScript (no build step) · chrome.storage · IndexedDB · OpenAI-compatible LLM API

### Roadmap

- **Phase 1 · MVP**: AI anti-spoiler, optimized for the top 5 sites
- **Phase 2 · Expansion**: full-scenario custom filtering, multi-model tiering, cross-platform preference sync
- **Phase 3 · Ecosystem**: local lightweight models, B2B partnerships, mobile

### Notes

This is an MVP release (v0.6.0): AI semantic recognition requires your own LLM API key; no account login, subscriptions or cross-device sync yet.
