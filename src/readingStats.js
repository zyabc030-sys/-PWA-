/**
 * 阅读统计与预计读完时间模块 (P5-3)
 * - 仅在页面可见、无遮挡面板且近期有阅读交互时累计有效阅读时长
 * - 基于真实翻页/滚动推进增量估算今日阅读字数，避免拖动进度条或跳章造成虚高
 * - 根据阅读速度（默认 450 字/分钟，随真实阅读平滑自适应）估算本章剩余阅读时间
 */

import { getCurrentProgressRatio, state } from './state.js';

const STATS_STORAGE_KEY = 'mojuan_reader_stats_v1';
const DEFAULT_WPM = 450;
const MIN_WPM = 200;
const MAX_WPM = 900;
const IDLE_TIMEOUT_MS = 60 * 1000;
const MAX_DAILY_DAYS = 90;

let statsData = loadStatsFromStorage();
let lastActivityAt = 0;
let dirtySeconds = 0;
let tickTimer = null;
let lastTrackedPos = null; // { bookId, chapterIndex, page, totalPages, ratio, mode }
let statsHooks = {
  onStatsUpdated: () => {}
};

export function getTodayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function createEmptyStats() {
  return {
    version: 1,
    daily: {},
    totalSeconds: 0,
    totalWords: 0,
    wordsPerMinute: DEFAULT_WPM,
    speedSampleSeconds: 0,
    speedSampleWords: 0
  };
}

function pruneDailyMap(daily) {
  const keys = Object.keys(daily || {}).sort();
  if (keys.length <= MAX_DAILY_DAYS) return daily;
  const trimmed = {};
  for (const k of keys.slice(-MAX_DAILY_DAYS)) {
    trimmed[k] = daily[k];
  }
  return trimmed;
}

function loadStatsFromStorage() {
  try {
    const raw = localStorage.getItem(STATS_STORAGE_KEY);
    if (!raw) return createEmptyStats();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createEmptyStats();
    const daily = {};
    if (parsed.daily && typeof parsed.daily === 'object') {
      for (const [k, v] of Object.entries(parsed.daily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') continue;
        daily[k] = {
          seconds: Math.max(0, Math.floor(Number(v.seconds) || 0)),
          words: Math.max(0, Math.floor(Number(v.words) || 0))
        };
      }
    }
    const wpm = Number(parsed.wordsPerMinute);
    return {
      version: 1,
      daily: pruneDailyMap(daily),
      totalSeconds: Math.max(0, Math.floor(Number(parsed.totalSeconds) || 0)),
      totalWords: Math.max(0, Math.floor(Number(parsed.totalWords) || 0)),
      wordsPerMinute: Number.isFinite(wpm) ? Math.max(MIN_WPM, Math.min(MAX_WPM, Math.round(wpm))) : DEFAULT_WPM,
      speedSampleSeconds: Math.max(0, Math.floor(Number(parsed.speedSampleSeconds) || 0)),
      speedSampleWords: Math.max(0, Math.floor(Number(parsed.speedSampleWords) || 0))
    };
  } catch {
    return createEmptyStats();
  }
}

function persistStats() {
  try {
    statsData.daily = pruneDailyMap(statsData.daily);
    localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(statsData));
  } catch {
    // 忽略隐私模式或配额限制
  }
}

function ensureTodayEntry() {
  const key = getTodayKey();
  if (!statsData.daily[key]) {
    statsData.daily[key] = { seconds: 0, words: 0 };
  }
  return statsData.daily[key];
}

function updateAdaptiveSpeed(addedWords) {
  if (addedWords <= 0) return;
  statsData.speedSampleWords += addedWords;
  // 当累计有效样本达到 2 分钟且至少 300 字时，平滑更新个人均速
  if (statsData.speedSampleSeconds >= 120 && statsData.speedSampleWords >= 300) {
    const observedWpm = (statsData.speedSampleWords / statsData.speedSampleSeconds) * 60;
    const clamped = Math.max(MIN_WPM, Math.min(MAX_WPM, observedWpm));
    statsData.wordsPerMinute = Math.round(statsData.wordsPerMinute * 0.7 + clamped * 0.3);
    // 保留一部分样本作为滚动窗口，避免单次大波动
    statsData.speedSampleSeconds = Math.floor(statsData.speedSampleSeconds * 0.5);
    statsData.speedSampleWords = Math.floor(statsData.speedSampleWords * 0.5);
  }
}

export function getEffectiveWpm() {
  const wpm = Number(statsData.wordsPerMinute);
  if (!Number.isFinite(wpm) || wpm <= 0) return DEFAULT_WPM;
  return Math.max(MIN_WPM, Math.min(MAX_WPM, Math.round(wpm)));
}

export function getChapterWordCount(book, chapterIndex) {
  if (!book || chapterIndex < 0) return 0;
  const ch = book.chapters?.[chapterIndex];
  if (ch) {
    if (typeof ch.wordCount === 'number' && ch.wordCount >= 0) return ch.wordCount;
    if (typeof ch.content === 'string') return ch.content.replace(/\s+/g, '').length;
  }
  const tocItem = book.toc?.[chapterIndex];
  if (tocItem && typeof tocItem.wordCount === 'number' && tocItem.wordCount >= 0) {
    return tocItem.wordCount;
  }
  return 0;
}

export function getChapterRemainingEta(book, chapterIndex, opts = {}) {
  const wordCount = getChapterWordCount(book, chapterIndex);
  if (wordCount <= 0) {
    return { remainingWords: 0, minutes: 0, labelShort: '', labelLong: '' };
  }

  let remainingRatio = 1;
  if (opts.pageMode !== 'scroll' && typeof opts.totalPages === 'number' && opts.totalPages >= 1) {
    const safePage = Math.max(0, Math.min(opts.currentPage || 0, opts.totalPages - 1));
    remainingRatio = Math.max(0, (opts.totalPages - safePage) / opts.totalPages);
  } else {
    const ratio = Math.max(0, Math.min(1, Number(opts.ratio ?? book?.lastProgressRatio ?? 0) || 0));
    remainingRatio = ratio >= 0.99 ? 0 : Math.max(0.02, 1 - ratio);
  }

  const remainingWords = Math.round(wordCount * remainingRatio);
  const wpm = getEffectiveWpm();
  const minutes = remainingWords / wpm;

  if (remainingWords <= 0 || minutes < 0.08) {
    return {
      remainingWords: 0,
      minutes: 0,
      labelShort: '将读完',
      labelLong: '本章即将读完'
    };
  }
  if (minutes < 1) {
    return {
      remainingWords,
      minutes,
      labelShort: '约<1分',
      labelLong: '本章约剩 <1 分钟'
    };
  }
  const rounded = Math.ceil(minutes);
  return {
    remainingWords,
    minutes: rounded,
    labelShort: `约${rounded}分`,
    labelLong: `本章约剩 ${rounded} 分钟`
  };
}

export function markReadingActivity() {
  if (document.visibilityState !== 'visible' || !state.currentBook) return;
  lastActivityAt = Date.now();
}

export function syncReadingPosition({ isJump = false } = {}) {
  const book = state.currentBook;
  if (!book) {
    lastTrackedPos = null;
    return;
  }

  const mode = state.settings.pageMode === 'scroll' ? 'scroll' : 'page';
  const curPos = {
    bookId: book.id,
    chapterIndex: state.currentChapterIndex,
    page: state.currentPage,
    totalPages: Math.max(1, state.totalPages),
    ratio: getCurrentProgressRatio(),
    mode
  };

  if (isJump || !lastTrackedPos || lastTrackedPos.bookId !== curPos.bookId) {
    lastTrackedPos = curPos;
    return;
  }

  let addedWords = 0;

  if (curPos.chapterIndex === lastTrackedPos.chapterIndex) {
    const wordCount = getChapterWordCount(book, curPos.chapterIndex);
    if (wordCount > 0) {
      if (mode === 'page' && lastTrackedPos.mode === 'page') {
        const pageDelta = curPos.page - lastTrackedPos.page;
        // 仅在自然向后翻页（1~2 页内）时计入字数
        if (pageDelta > 0 && pageDelta <= 2) {
          const pages = Math.max(1, curPos.totalPages);
          addedWords = Math.round((wordCount / pages) * pageDelta);
        }
      } else {
        const ratioDelta = curPos.ratio - lastTrackedPos.ratio;
        if (ratioDelta > 0.005 && ratioDelta <= 0.45) {
          addedWords = Math.round(wordCount * ratioDelta);
        }
      }
    }
  } else if (curPos.chapterIndex === lastTrackedPos.chapterIndex + 1) {
    // 从上一章末尾自然翻入下一章时，补计上一章最后未结算的一页/尾段字数
    const prevWordCount = getChapterWordCount(book, lastTrackedPos.chapterIndex);
    if (prevWordCount > 0) {
      if (lastTrackedPos.mode === 'page') {
        const prevTotal = Math.max(1, lastTrackedPos.totalPages);
        if (lastTrackedPos.page >= prevTotal - 2) {
          const remainingPages = Math.max(1, prevTotal - lastTrackedPos.page);
          addedWords = Math.round((prevWordCount / prevTotal) * remainingPages);
        }
      } else if (lastTrackedPos.ratio >= 0.55) {
        addedWords = Math.round(prevWordCount * Math.max(0, 1 - lastTrackedPos.ratio));
      }
    }
  }

  lastTrackedPos = curPos;

  if (addedWords > 0) {
    markReadingActivity();
    const today = ensureTodayEntry();
    today.words += addedWords;
    statsData.totalWords += addedWords;
    updateAdaptiveSpeed(addedWords);
    persistStats();
    statsHooks.onStatsUpdated();
  }
}

export function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  if (safe === 0) return '0 分钟';
  if (safe < 60) return '不足 1 分钟';
  const totalMins = Math.floor(safe / 60);
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

export function formatWordCount(words) {
  const safe = Math.max(0, Math.floor(Number(words) || 0));
  if (safe < 10000) return `${safe.toLocaleString('zh-CN')} 字`;
  return `${(safe / 10000).toFixed(1)} 万字`;
}

export function getReadingStatsSummary() {
  const todayKey = getTodayKey();
  const today = statsData.daily[todayKey] || { seconds: 0, words: 0 };
  const wpm = getEffectiveWpm();
  return {
    todayKey,
    todaySeconds: today.seconds,
    todayWords: today.words,
    totalSeconds: statsData.totalSeconds,
    totalWords: statsData.totalWords,
    wpm,
    todayDurationText: formatDuration(today.seconds),
    todayWordsText: formatWordCount(today.words),
    totalDurationText: formatDuration(statsData.totalSeconds),
    totalWordsText: formatWordCount(statsData.totalWords)
  };
}

export function exportReadingStats() {
  return {
    version: 1,
    daily: { ...statsData.daily },
    totalSeconds: statsData.totalSeconds,
    totalWords: statsData.totalWords,
    wordsPerMinute: getEffectiveWpm()
  };
}

export function importReadingStats(incoming) {
  if (!incoming || typeof incoming !== 'object') return false;
  let changed = false;

  if (incoming.daily && typeof incoming.daily === 'object') {
    for (const [dateKey, item] of Object.entries(incoming.daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !item || typeof item !== 'object') continue;
      const inSec = Math.max(0, Math.floor(Number(item.seconds) || 0));
      const inWords = Math.max(0, Math.floor(Number(item.words) || 0));
      const cur = statsData.daily[dateKey] || { seconds: 0, words: 0 };
      const nextSec = Math.max(cur.seconds, inSec);
      const nextWords = Math.max(cur.words, inWords);
      if (nextSec !== cur.seconds || nextWords !== cur.words || !statsData.daily[dateKey]) {
        statsData.daily[dateKey] = { seconds: nextSec, words: nextWords };
        changed = true;
      }
    }
  }

  const dailySumSeconds = Object.values(statsData.daily).reduce((s, d) => s + (d.seconds || 0), 0);
  const dailySumWords = Object.values(statsData.daily).reduce((s, d) => s + (d.words || 0), 0);

  const inTotalSec = Math.max(0, Math.floor(Number(incoming.totalSeconds) || 0));
  const inTotalWords = Math.max(0, Math.floor(Number(incoming.totalWords) || 0));

  statsData.totalSeconds = Math.max(statsData.totalSeconds, inTotalSec, dailySumSeconds);
  statsData.totalWords = Math.max(statsData.totalWords, inTotalWords, dailySumWords);

  const inWpm = Number(incoming.wordsPerMinute);
  if (Number.isFinite(inWpm) && inWpm >= MIN_WPM && inWpm <= MAX_WPM && statsData.speedSampleSeconds < 120) {
    statsData.wordsPerMinute = Math.round(inWpm);
  }

  persistStats();
  statsHooks.onStatsUpdated();
  return changed || inTotalSec > 0 || inTotalWords > 0;
}

export function initReadingStats(nextHooks = {}) {
  statsHooks = { ...statsHooks, ...nextHooks };

  if (tickTimer) clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    if (
      document.visibilityState !== 'visible' ||
      !state.currentBook ||
      state.activePanel ||
      Date.now() - lastActivityAt > IDLE_TIMEOUT_MS
    ) {
      return;
    }

    const today = ensureTodayEntry();
    today.seconds += 1;
    statsData.totalSeconds += 1;
    statsData.speedSampleSeconds += 1;
    dirtySeconds += 1;

    if (dirtySeconds >= 10) {
      dirtySeconds = 0;
      persistStats();
    }
  }, 1000);

  const flush = () => {
    if (dirtySeconds > 0) {
      dirtySeconds = 0;
      persistStats();
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      flush();
    }
  });
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
}
