/**
 * 本地直连 OpenAI 兼容 AI 客户端与防剧透上下文构造器
 * 安全约束：
 * 1. API Key 仅保存在本机 localStorage，绝不上传至任何第三方或云端服务器。
 * 2. 所有章节切片强制经过 sliceSpoilerSafeChapters，严禁包含 currentChapterIndex 及之后未读章节。
 */

const AI_CONFIG_KEY = 'mojuan_reader_ai_config_v1';

export const AI_PRESETS = [
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    models: [
      { id: 'deepseek-chat', label: 'deepseek-chat（推荐 · 均衡快）' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner（深度推理）' }
    ],
    note: '中文网文理解强、性价比高；推荐 deepseek-chat，适合前情提要与 JSON 人物抽取。'
  },
  {
    id: 'gemini',
    name: 'Google Gemini (兼容接口)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [
      { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash（推荐 · 长文本快）' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro（高精度）' }
    ],
    note: '超长上下文窗口，一次分析多章压力小；国内环境通常需配合代理或兼容中转地址。'
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: [
      { id: 'Qwen/Qwen2.5-72B-Instruct', label: 'Qwen2.5-72B（中文强）' },
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek-V3' },
      { id: 'Qwen/Qwen2.5-7B-Instruct', label: 'Qwen2.5-7B（轻量极速）' }
    ],
    note: '国内直连稳定、支持多种开源大模型，浏览器端 CORS 兼容性好。'
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    models: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini（推荐 · 省钱快）' },
      { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
      { id: 'gpt-4o', label: 'gpt-4o' }
    ],
    note: '结构化 JSON 人物抽取稳定性高；建议优先选 gpt-4o-mini 控制 Token 消耗。'
  },
  {
    id: 'custom',
    name: '自定义 / 中转 / 本地 Ollama',
    baseUrl: '',
    models: [],
    note: '支持任意 OpenAI /v1/chat/completions 兼容服务（如 OneAPI、中转站或本地 Ollama：http://localhost:11434/v1）。'
  }
];

export const DEFAULT_AI_CONFIG = {
  presetId: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat'
};

export function loadAiConfig() {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_AI_CONFIG };
    return { ...DEFAULT_AI_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export function saveAiConfig(config) {
  try {
    localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({
      presetId: config.presetId || 'custom',
      baseUrl: (config.baseUrl || '').trim(),
      apiKey: (config.apiKey || '').trim(),
      model: (config.model || '').trim()
    }));
  } catch {
    // 忽略隐私模式限制
  }
}

export function clearAiApiKey() {
  const cfg = loadAiConfig();
  cfg.apiKey = '';
  saveAiConfig(cfg);
  return cfg;
}

export function isApiKeyOptional(config) {
  if (!config) return false;
  if (config.presetId === 'custom') return true;
  const rawUrl = (config.baseUrl || '').trim();
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    return (
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1' ||
      u.hostname === '[::1]' ||
      u.hostname === '::1'
    );
  } catch {
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+|\/|$)/i.test(rawUrl);
  }
}

export function maskApiKey(key, config = null) {
  const clean = (key || '').trim();
  if (!clean) {
    return isApiKeyOptional(config) ? '未设置（当前接口可免填）' : '未设置';
  }
  if (clean.length <= 8) return `${clean.slice(0, 2)}****`;
  return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
}

export function sanitizeErrorMessage(message, apiKey = '') {
  let msg = String(message || '请求失败');
  const cleanKey = (apiKey || '').trim();
  if (cleanKey && msg.includes(cleanKey)) {
    msg = msg.split(cleanKey).join('***');
  }
  return msg;
}

export function normalizeChatEndpoint(baseUrl) {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先填写 API Base URL');
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('Base URL 必须以 https:// 或 http:// 开头');
  }
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function buildRequestHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json'
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function validateAiConfig(config) {
  const endpoint = normalizeChatEndpoint(config?.baseUrl);
  const apiKey = (config?.apiKey || '').trim();
  const model = (config?.model || '').trim();
  if (!apiKey && !isApiKeyOptional(config)) {
    throw new Error('请先输入 API Key（仅保存在本机浏览器）');
  }
  if (!model) {
    throw new Error('请先选择或填写模型名称');
  }
  return { endpoint, apiKey, model };
}

/**
 * 防剧透核心切片函数：
 * 所有发送给 AI 的章节文本必须经过此函数，强制限制 end <= currentChapterIndex - 1
 */
export function sliceSpoilerSafeChapters(book, startIndex, endIndex, currentChapterIndex, maxChars = 18000) {
  if (!book || !Array.isArray(book.chapters)) {
    return { start: 0, end: -1, chapters: [], text: '', truncated: false };
  }
  const maxAllowedIndex = Math.min(book.chapters.length - 1, currentChapterIndex - 1);
  const safeStart = Math.max(0, startIndex);
  const safeEnd = Math.min(endIndex, maxAllowedIndex);

  if (safeEnd < safeStart) {
    return { start: safeStart, end: -1, chapters: [], text: '', truncated: false };
  }

  const picked = [];
  let totalChars = 0;
  let truncated = false;

  // 优先保留靠近当前阅读进度的最新章节内容
  for (let i = safeEnd; i >= safeStart; i -= 1) {
    const ch = book.chapters[i];
    if (!ch) continue;
    const block = `【第 ${i + 1} 章：${ch.title}】\n${(ch.content || '').trim()}`;
    if (totalChars + block.length > maxChars) {
      const remain = maxChars - totalChars;
      if (remain > 400 && picked.length === 0) {
        picked.unshift(block.slice(0, remain) + '\n...(单章过长已截断)');
        truncated = true;
      } else {
        truncated = true;
      }
      break;
    }
    picked.unshift(block);
    totalChars += block.length;
  }

  return {
    start: safeStart,
    end: safeEnd,
    chapters: book.chapters.slice(safeStart, safeEnd + 1),
    text: picked.join('\n\n'),
    truncated
  };
}

async function parseErrorResponse(res, apiKey) {
  let detail = `HTTP ${res.status}`;
  try {
    const text = await res.text();
    const json = JSON.parse(text);
    const msg = json?.error?.message || json?.message || text;
    if (msg) detail = `${detail}: ${String(msg).slice(0, 180)}`;
  } catch {
    // 忽略非 JSON 错误体
  }
  return new Error(sanitizeErrorMessage(detail, apiKey));
}

export async function testAiConnection(config, signal) {
  const { endpoint, apiKey, model } = validateAiConfig(config);
  const t0 = performance.now();
  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: buildRequestHeaders(apiKey),
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '请只回复OK' }],
        max_tokens: 8,
        temperature: 0
      }),
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('网络请求失败：请检查 Base URL、网络连接或接口是否允许浏览器跨域 (CORS)');
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, apiKey);
  }
  const data = await res.json();
  const reply = data?.choices?.[0]?.message?.content || 'OK';
  const latencyMs = Math.round(performance.now() - t0);
  return { latencyMs, reply: String(reply).trim().slice(0, 30) };
}

export async function streamChatCompletion(config, messages, { onDelta, signal, temperature = 0.4 } = {}) {
  const { endpoint, apiKey, model } = validateAiConfig(config);
  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: buildRequestHeaders(apiKey),
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        temperature
      }),
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('网络请求失败：请检查 Base URL、网络连接或 CORS 配置');
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, apiKey);
  }

  if (!res.body) {
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    if (onDelta && content) onDelta(content, content);
    return content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return fullText;
      try {
        const parsed = JSON.parse(payload);
        const delta = parsed?.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          fullText += delta;
          if (onDelta) onDelta(delta, fullText);
        }
      } catch {
        // 忽略不完整的 SSE 行
      }
    }
  }

  return fullText;
}

function extractJsonObject(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(cleaned.slice(first, last + 1));
    }
    throw new Error('模型未返回有效 JSON 格式');
  }
}

export async function requestJsonCompletion(config, messages, { signal, temperature = 0.2 } = {}) {
  const { endpoint, apiKey, model } = validateAiConfig(config);

  const send = async (useJsonFormat) => {
    const body = {
      model,
      messages,
      temperature
    };
    if (useJsonFormat) {
      body.response_format = { type: 'json_object' };
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildRequestHeaders(apiKey),
      body: JSON.stringify(body),
      signal
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, apiKey);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    return extractJsonObject(content);
  };

  try {
    return await send(true);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // 部分中转或模型不支持 response_format，降级为普通请求再解析 JSON
    return await send(false);
  }
}

export function buildSummaryMessages(bookTitle, rangeText, startIdx, endIdx) {
  return [
    {
      role: 'system',
      content:
        '你是专业小说伴读助手。请严格根据用户提供的章节正文总结前情提要。严禁编造或剧透未提供的后续剧情。使用清晰简洁的中文分点输出：1) 核心剧情进展 2) 关键人物与冲突 3) 已埋下的伏笔/悬念。'
    },
    {
      role: 'user',
      content: `小说《${bookTitle}》第 ${startIdx + 1} 章至第 ${endIdx + 1} 章正文如下：\n\n${rangeText}`
    }
  ];
}

function parseChapterNumberFromText(text) {
  const match = String(text || '').match(/第\s*(\d+)\s*章/);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num >= 1 ? num - 1 : null;
}

function stripLeadingChapterPrefix(text) {
  return String(text || '')
    .trim()
    .replace(/^第\s*\d+\s*章[\s:：、·\-—]*/, '')
    .trim();
}

function normalizeEventKey(text) {
  const stripped = stripLeadingChapterPrefix(text);
  return (stripped || String(text || '').trim()).replace(/\s+/g, '');
}

export function formatCharacterEvent(ev) {
  if (!ev) return '';
  if (typeof ev === 'string') return ev.trim();
  const text = String(ev.text || '').trim();
  if (!text) return '';
  if (Number.isInteger(ev.chapter) && ev.chapter >= 0) {
    if (/^第\s*\d+\s*章/.test(text)) return text;
    return `第${ev.chapter + 1}章 ${text}`;
  }
  return text;
}

function parseIncomingChapterIndex(rawChapter, batchStartIdx, batchEndIdx, fallbackIdx) {
  const num = typeof rawChapter === 'number'
    ? rawChapter
    : typeof rawChapter === 'string' && /^\s*\d+\s*$/.test(rawChapter)
      ? Number.parseInt(rawChapter, 10)
      : NaN;
  if (Number.isFinite(num) && num >= 1) {
    const idx = Math.floor(num) - 1;
    if (Number.isInteger(batchStartIdx) && Number.isInteger(batchEndIdx)) {
      return Math.max(batchStartIdx, Math.min(batchEndIdx, idx));
    }
    return Math.max(0, idx);
  }
  return fallbackIdx;
}

function normalizeStoredEvent(ev, fallbackChapter) {
  if (!ev) return null;
  if (typeof ev === 'string') {
    const text = ev.trim();
    if (!text) return null;
    const parsed = parseChapterNumberFromText(text);
    return {
      chapter: parsed !== null ? parsed : fallbackChapter,
      text
    };
  }
  if (typeof ev === 'object') {
    const text = String(ev.text || '').trim();
    if (!text) return null;
    const ch = Number.isInteger(ev.chapter) && ev.chapter >= 0
      ? ev.chapter
      : (parseChapterNumberFromText(text) ?? fallbackChapter);
    return { chapter: ch, text };
  }
  return null;
}

function normalizeIncomingEvent(ev, batchStartIdx, batchEndIdx) {
  const fallback = Number.isInteger(batchEndIdx) ? batchEndIdx : 0;
  const clamp = (idx) => (
    Number.isInteger(batchStartIdx) && Number.isInteger(batchEndIdx)
      ? Math.max(batchStartIdx, Math.min(batchEndIdx, idx))
      : Math.max(0, idx)
  );

  if (!ev) return null;
  if (typeof ev === 'string') {
    const text = ev.trim();
    if (!text) return null;
    const parsed = parseChapterNumberFromText(text);
    return {
      chapter: parsed !== null ? clamp(parsed) : fallback,
      text
    };
  }
  if (typeof ev === 'object') {
    const text = String(ev.text || '').trim();
    if (!text) return null;
    const parsedFromText = parseChapterNumberFromText(text);
    const fallbackWithText = parsedFromText !== null ? clamp(parsedFromText) : fallback;
    const chapter = parseIncomingChapterIndex(ev.chapter, batchStartIdx, batchEndIdx, fallbackWithText);
    return { chapter, text };
  }
  return null;
}

function appendStageHistory(prevHistory, prevLegacyText, firstSeenChapter, incomingText, updateChapter) {
  const list = Array.isArray(prevHistory)
    ? prevHistory
      .filter((item) => item && typeof item === 'object' && Number.isInteger(item.chapter) && item.chapter >= 0 && String(item.text || '').trim())
      .map((item) => ({ chapter: item.chapter, text: String(item.text).trim() }))
    : (prevLegacyText ? [{ chapter: firstSeenChapter, text: String(prevLegacyText).trim() }] : []);

  list.sort((a, b) => a.chapter - b.chapter);

  const nextText = String(incomingText || '').trim();
  if (nextText) {
    const last = list[list.length - 1];
    if (!last) {
      list.push({ chapter: updateChapter, text: nextText });
    } else if (last.text !== nextText) {
      if (last.chapter === updateChapter) {
        last.text = nextText;
      } else {
        list.push({ chapter: updateChapter, text: nextText });
        list.sort((a, b) => a.chapter - b.chapter);
      }
    }
  }

  return list.slice(-8);
}

/**
 * 增量抽取 Prompt 瘦身：
 * 仅传入与本批次文本发生名字/别名命中的已有角色详情，其余已出场角色仅传纯名字列表用于消歧。
 */
export function selectRelevantCharactersForPrompt(existingCharacters = {}, rangeText = '') {
  const matchedDetails = {};
  const otherNames = [];
  const text = String(rangeText || '');

  for (const [rawName, info] of Object.entries(existingCharacters || {})) {
    const name = String(rawName || '').trim();
    if (!name || !info || typeof info !== 'object') continue;
    const aliases = Array.isArray(info.aliases)
      ? info.aliases.map((a) => String(a).trim()).filter(Boolean)
      : [];

    const nameHit = text.includes(name);
    const aliasHit = !nameHit && aliases.some((a) => a.length >= 2 && text.includes(a));

    if (nameHit || aliasHit) {
      const recentEvents = (Array.isArray(info.events) ? info.events : [])
        .slice(-5)
        .map((ev) => formatCharacterEvent(ev))
        .filter(Boolean);
      matchedDetails[name] = {
        aliases,
        role: String(info.role || '').trim(),
        relations: String(info.relations || '').trim(),
        events: recentEvents
      };
    } else {
      otherNames.push(name);
    }
  }

  return { matchedDetails, otherNames };
}

export function buildCharacterGraphMessages(bookTitle, existingCharacters, rangeText, startIdx, endIdx) {
  const { matchedDetails, otherNames } = selectRelevantCharactersForPrompt(existingCharacters, rangeText);
  const matchedCompact = JSON.stringify(matchedDetails);
  const otherNamesText = otherNames.length > 0 ? otherNames.join('、') : '（无）';

  return [
    {
      role: 'system',
      content: [
        '你是小说人物图谱提取助手。请结合“本批次命中的已有角色详情”“其他已出场角色名录”和“新增章节正文”，增量提取或更新出场人物信息，严禁包含未提供章节的剧透。',
        '必须只输出合法 JSON 对象，格式如下：',
        '{"characters":{"人物标准名":{"firstSeenChapter":3,"aliases":["别名1"],"role":"身份/定位简述","relations":"与主角或其他角色关系","events":[{"chapter":3,"text":"关键事件简述"}]}}}',
        '规则：1) 只返回在新增章节出现或有更新的人物，未在本批次出场的人物无需返回；2) firstSeenChapter 与 events[].chapter 必须填写新增章节对应的正整数章号（如第3章填3）；3) 若人物与“其他已出场角色名录”中的已有角色为同一人，请沿用其标准名；4) events[].text 每条尽量控制在25字以内；5) 不要输出任何 Markdown 解释文字。'
      ].join('\n')
    },
    {
      role: 'user',
      content: `小说：《${bookTitle}》\n本批次命中的已有角色详情：${matchedCompact}\n其他已出场角色名录（仅用于消歧，未出场无需返回）：${otherNamesText}\n\n新增章节（第 ${startIdx + 1} ~ ${endIdx + 1} 章）：\n${rangeText}`
    }
  ];
}

export function mergeCharacterGraphs(existing = {}, incoming = {}, batchStartIdx = null, batchEndIdx = null) {
  const merged = { ...existing };
  const safeBatchEnd = Number.isInteger(batchEndIdx) && batchEndIdx >= 0 ? batchEndIdx : 0;

  for (const [rawName, info] of Object.entries(incoming || {})) {
    const name = String(rawName || '').trim();
    if (!name || !info || typeof info !== 'object') continue;
    const prev = merged[name] && typeof merged[name] === 'object' ? merged[name] : null;

    const prevFallbackChapter = Number.isInteger(prev?.firstSeenChapter) && prev.firstSeenChapter >= 0
      ? prev.firstSeenChapter
      : (Number.isInteger(batchStartIdx) && batchStartIdx > 0 ? batchStartIdx - 1 : 0);

    const prevEvents = (Array.isArray(prev?.events) ? prev.events : [])
      .map((ev) => normalizeStoredEvent(ev, prevFallbackChapter))
      .filter(Boolean);

    const incomingEvents = (Array.isArray(info.events) ? info.events : [])
      .map((ev) => normalizeIncomingEvent(ev, batchStartIdx, batchEndIdx))
      .filter(Boolean);

    const incomingMinEventChapter = incomingEvents.length > 0
      ? Math.min(...incomingEvents.map((e) => e.chapter))
      : null;
    const incomingMaxEventChapter = incomingEvents.length > 0
      ? Math.max(...incomingEvents.map((e) => e.chapter))
      : null;

    const incomingFirstSeen = parseIncomingChapterIndex(
      info.firstSeenChapter,
      batchStartIdx,
      batchEndIdx,
      incomingMinEventChapter !== null ? incomingMinEventChapter : safeBatchEnd
    );

    let firstSeenChapter;
    if (prev && Number.isInteger(prev.firstSeenChapter) && prev.firstSeenChapter >= 0) {
      firstSeenChapter = prev.firstSeenChapter;
    } else if (prev) {
      const prevMinEvent = prevEvents.length > 0
        ? Math.min(...prevEvents.map((e) => e.chapter))
        : prevFallbackChapter;
      firstSeenChapter = Math.min(prevMinEvent, incomingFirstSeen);
    } else {
      firstSeenChapter = incomingFirstSeen;
    }

    const updateChapter = !prev
      ? firstSeenChapter
      : (incomingMaxEventChapter !== null
        ? incomingMaxEventChapter
        : parseIncomingChapterIndex(info.chapter, batchStartIdx, batchEndIdx, safeBatchEnd));

    // 合并别名并记录每个别名的首次出现章节水位线
    const aliasChapters = {};
    if (prev?.aliasChapters && typeof prev.aliasChapters === 'object') {
      for (const [alias, ch] of Object.entries(prev.aliasChapters)) {
        if (Number.isInteger(ch) && ch >= 0) aliasChapters[alias] = ch;
      }
    }
    const orderedAliases = [];
    const seenAliases = new Set();
    for (const a of (Array.isArray(prev?.aliases) ? prev.aliases : [])) {
      const clean = String(a || '').trim();
      if (!clean || clean === name || seenAliases.has(clean)) continue;
      seenAliases.add(clean);
      orderedAliases.push(clean);
      if (!(clean in aliasChapters)) aliasChapters[clean] = firstSeenChapter;
    }
    for (const a of (Array.isArray(info.aliases) ? info.aliases : [])) {
      const clean = String(a || '').trim();
      if (!clean || clean === name || seenAliases.has(clean)) continue;
      seenAliases.add(clean);
      orderedAliases.push(clean);
      aliasChapters[clean] = updateChapter;
    }
    const finalAliases = orderedAliases.slice(0, 8);
    const finalAliasChapters = {};
    for (const a of finalAliases) {
      finalAliasChapters[a] = aliasChapters[a];
    }

    // 合并事件（按归一化文本去重，保留更早章节号，按章节升序排列）
    const eventMap = new Map();
    for (const ev of prevEvents) {
      const key = normalizeEventKey(ev.text);
      if (!key) continue;
      const existingEv = eventMap.get(key);
      if (!existingEv || ev.chapter < existingEv.chapter) {
        eventMap.set(key, ev);
      }
    }
    for (const ev of incomingEvents) {
      const key = normalizeEventKey(ev.text);
      if (!key) continue;
      const existingEv = eventMap.get(key);
      if (!existingEv) {
        eventMap.set(key, ev);
      }
    }
    const finalEvents = Array.from(eventMap.values())
      .sort((a, b) => a.chapter - b.chapter)
      .slice(-20);

    const roleHistory = appendStageHistory(
      prev?.roleHistory,
      prev?.role,
      firstSeenChapter,
      info.role,
      updateChapter
    );
    const relationsHistory = appendStageHistory(
      prev?.relationsHistory,
      prev?.relations,
      firstSeenChapter,
      info.relations,
      updateChapter
    );

    merged[name] = {
      firstSeenChapter,
      aliases: finalAliases,
      aliasChapters: finalAliasChapters,
      role: roleHistory.length > 0 ? roleHistory[roleHistory.length - 1].text : '',
      roleHistory,
      relations: relationsHistory.length > 0 ? relationsHistory[relationsHistory.length - 1].text : '',
      relationsHistory,
      events: finalEvents
    };
  }
  return merged;
}

/**
 * 按当前阅读章节水位线动态过滤人物图谱，杜绝跳回前文重读时泄露后续剧透。
 * 严格要求：firstSeenChapter < currentChapterIndex 且 event.chapter < currentChapterIndex
 */
export function filterCharacterGraphByChapter(graph, currentChapterIndex) {
  const safeLimit = Number.isInteger(currentChapterIndex) ? currentChapterIndex : 0;
  const rawChars = graph?.characters && typeof graph.characters === 'object' ? graph.characters : {};
  const legacyFallbackChapter = Number.isInteger(graph?.lastAnalyzedChapter) && graph.lastAnalyzedChapter >= 0
    ? graph.lastAnalyzedChapter
    : 0;

  const characters = {};
  let hiddenCharacterCount = 0;
  let hiddenEventCount = 0;
  let hiddenUpdateCount = 0;

  for (const [rawName, info] of Object.entries(rawChars)) {
    const name = String(rawName || '').trim();
    if (!name || !info || typeof info !== 'object') continue;

    const allEvents = (Array.isArray(info.events) ? info.events : [])
      .map((ev) => normalizeStoredEvent(ev, legacyFallbackChapter))
      .filter(Boolean);

    let firstSeen;
    if (Number.isInteger(info.firstSeenChapter) && info.firstSeenChapter >= 0) {
      firstSeen = info.firstSeenChapter;
    } else if (allEvents.length > 0) {
      firstSeen = Math.min(...allEvents.map((e) => e.chapter));
    } else {
      firstSeen = legacyFallbackChapter;
    }

    if (firstSeen >= safeLimit) {
      hiddenCharacterCount += 1;
      continue;
    }

    const visibleEvents = allEvents.filter((ev) => ev.chapter < safeLimit);
    hiddenEventCount += allEvents.length - visibleEvents.length;

    const allAliases = Array.isArray(info.aliases) ? info.aliases : [];
    const aliasChapters = info.aliasChapters && typeof info.aliasChapters === 'object'
      ? info.aliasChapters
      : null;
    const visibleAliases = allAliases.filter((a) => {
      const ch = aliasChapters && Number.isInteger(aliasChapters[a]) ? aliasChapters[a] : firstSeen;
      return ch < safeLimit;
    });
    if (visibleAliases.length < allAliases.length) {
      hiddenUpdateCount += allAliases.length - visibleAliases.length;
    }

    let visibleRole = '';
    if (Array.isArray(info.roleHistory) && info.roleHistory.length > 0) {
      const allowedRoles = info.roleHistory.filter(
        (item) => item && Number.isInteger(item.chapter) && item.chapter < safeLimit && String(item.text || '').trim()
      );
      visibleRole = allowedRoles.length > 0 ? String(allowedRoles[allowedRoles.length - 1].text).trim() : '';
      if (allowedRoles.length < info.roleHistory.length) hiddenUpdateCount += 1;
    } else if (info.role) {
      if (legacyFallbackChapter < safeLimit) {
        visibleRole = String(info.role).trim();
      } else {
        hiddenUpdateCount += 1;
      }
    }

    let visibleRelations = '';
    if (Array.isArray(info.relationsHistory) && info.relationsHistory.length > 0) {
      const allowedRels = info.relationsHistory.filter(
        (item) => item && Number.isInteger(item.chapter) && item.chapter < safeLimit && String(item.text || '').trim()
      );
      visibleRelations = allowedRels.length > 0 ? String(allowedRels[allowedRels.length - 1].text).trim() : '';
      if (allowedRels.length < info.relationsHistory.length) hiddenUpdateCount += 1;
    } else if (info.relations) {
      if (legacyFallbackChapter < safeLimit) {
        visibleRelations = String(info.relations).trim();
      } else {
        hiddenUpdateCount += 1;
      }
    }

    characters[name] = {
      firstSeenChapter: firstSeen,
      aliases: visibleAliases,
      role: visibleRole,
      relations: visibleRelations,
      events: visibleEvents
    };
  }

  const analyzedAhead = Number.isInteger(graph?.lastAnalyzedChapter) && graph.lastAnalyzedChapter >= safeLimit;
  const hasHiddenSpoilers = analyzedAhead || hiddenCharacterCount > 0 || hiddenEventCount > 0 || hiddenUpdateCount > 0;

  return {
    characters,
    hiddenCharacterCount,
    hiddenEventCount,
    hiddenUpdateCount,
    hasHiddenSpoilers
  };
}

export function buildCharacterQaMessages(bookTitle, characters, recentText, question, maxReadChapterNum) {
  const compactChars = {};
  for (const [name, info] of Object.entries(characters || {})) {
    if (!info || typeof info !== 'object') continue;
    compactChars[name] = {
      aliases: Array.isArray(info.aliases) ? info.aliases : [],
      role: info.role || '',
      relations: info.relations || '',
      events: (Array.isArray(info.events) ? info.events : []).map((ev) => formatCharacterEvent(ev)).filter(Boolean)
    };
  }

  return [
    {
      role: 'system',
      content: `你是《${bookTitle}》的防剧透伴读助手。用户目前只读完第 ${maxReadChapterNum} 章，绝对禁止透露或暗示第 ${maxReadChapterNum} 章之后的任何未读剧情！请仅依据下方本地人物档案和已读章节文本，简洁回答用户问题。`
    },
    {
      role: 'user',
      content: `本地人物档案：\n${JSON.stringify(compactChars)}\n\n最近已读章节参考：\n${recentText || '（无）'}\n\n用户问题：${question}`
    }
  ];
}
