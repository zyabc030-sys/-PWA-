/**
 * 阅读数据一键备份与恢复模块 (P5-2)
 * - 导出轻量 JSON（含阅读设置、阅读统计、各书进度/书签/划线批注/AI 缓存摘要与人物图谱）
 * - 不包含小说原文与 AI API Key，跨设备通过文本指纹 / 目录指纹 / ID / 书名智能匹配恢复
 */

import { exportReadingStats, importReadingStats } from './readingStats.js';
import { els, showToast, state } from './state.js';
import {
  DEFAULT_SETTINGS,
  computeBookFingerprint,
  computeTocFingerprint,
  getAllAiSummaries,
  getAllBooks,
  getAllCharacterGraphs,
  saveAiSummariesBatch,
  saveBookMeta,
  saveCharacterGraphsBatch
} from './storage.js';

const BACKUP_APP_ID = 'mojuan-reader';
const BACKUP_VERSION = 1;

const PORTABLE_SETTING_KEYS = [
  'theme',
  'fontSize',
  'lineHeight',
  'paragraphGap',
  'pagePaddingX',
  'fontFamily',
  'pageMode',
  'volumeKeyTurnPage',
  'customChapterRegex',
  'customRegexMode'
];

let hooks = {
  onApplySettings: () => {},
  onRenderChapter: () => {},
  onRefreshBookshelf: () => {},
  onRefreshAnnotations: () => {}
};

function formatFileTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function normalizeTitle(title) {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function mergeBookmarks(localList = [], incomingList = [], maxChapterIdx = 0) {
  const map = new Map();
  const add = (bm) => {
    if (!bm || typeof bm !== 'object') return;
    const chapterIndex = Math.max(0, Math.min(maxChapterIdx, Number(bm.chapterIndex) || 0));
    const ratio = Math.max(0, Math.min(1, Number(bm.ratio) || 0));
    const key = `${chapterIndex}:${Math.round(ratio * 100)}`;
    const existing = map.get(key);
    const normalized = {
      id: bm.id || `bm-${chapterIndex}-${Math.round(ratio * 1000)}`,
      chapterIndex,
      chapterTitle: String(bm.chapterTitle || `第 ${chapterIndex + 1} 章`),
      ratio,
      excerpt: String(bm.excerpt || ''),
      createdAt: Number(bm.createdAt) || Date.now()
    };
    if (!existing || normalized.createdAt >= existing.createdAt) {
      map.set(key, normalized);
    }
  };
  localList.forEach(add);
  incomingList.forEach(add);
  return Array.from(map.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function mergeNotes(localList = [], incomingList = [], maxChapterIdx = 0) {
  const map = new Map();
  const add = (note) => {
    if (!note || typeof note !== 'object') return;
    const chapterIndex = Math.max(0, Math.min(maxChapterIdx, Number(note.chapterIndex) || 0));
    const paragraphIndex = Math.max(0, Math.floor(Number(note.paragraphIndex) || 0));
    const key = `${chapterIndex}:${paragraphIndex}`;
    const existing = map.get(key);
    const updatedAt = Number(note.updatedAt) || Number(note.createdAt) || Date.now();
    const normalized = {
      id: note.id || `note-${chapterIndex}-${paragraphIndex}`,
      chapterIndex,
      chapterTitle: String(note.chapterTitle || `第 ${chapterIndex + 1} 章`),
      paragraphIndex,
      quote: String(note.quote || ''),
      color: ['amber', 'green', 'blue', 'rose'].includes(note.color) ? note.color : 'amber',
      note: String(note.note || ''),
      createdAt: Number(note.createdAt) || updatedAt,
      updatedAt
    };
    if (!existing || normalized.updatedAt >= existing.updatedAt) {
      map.set(key, normalized);
    }
  };
  localList.forEach(add);
  incomingList.forEach(add);
  return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function pickLocalBookMatch(backupBook, localBooks, usedLocalIds) {
  const candidates = localBooks.filter((b) => !usedLocalIds.has(b.id));
  if (candidates.length === 0) return null;

  // 1. 正文文本指纹精确匹配
  if (backupBook.fingerprint) {
    const byFp = candidates.find((b) => b.fingerprint && b.fingerprint === backupBook.fingerprint);
    if (byFp) return byFp;
  }

  // 2. 目录结构指纹精确匹配
  if (backupBook.tocFingerprint) {
    const byTocFp = candidates.find((b) => {
      const localTocFp = b.tocFingerprint || computeTocFingerprint(b.toc, b.chapterCount);
      return localTocFp && localTocFp === backupBook.tocFingerprint;
    });
    if (byTocFp) return byTocFp;
  }

  // 3. 书籍 ID 精确匹配（同设备或内置示例书）
  if (backupBook.id) {
    const byId = candidates.find((b) => b.id === backupBook.id);
    if (byId) return byId;
  }

  // 4. 标准化书名匹配（同名时优先章节数最接近者）
  const targetTitle = normalizeTitle(backupBook.title);
  if (targetTitle) {
    const sameTitle = candidates.filter((b) => normalizeTitle(b.title) === targetTitle);
    if (sameTitle.length === 1) return sameTitle[0];
    if (sameTitle.length > 1) {
      const targetCount = Number(backupBook.chapterCount) || 0;
      sameTitle.sort(
        (a, b) =>
          Math.abs((a.chapterCount || 0) - targetCount) - Math.abs((b.chapterCount || 0) - targetCount)
      );
      return sameTitle[0];
    }
  }

  return null;
}

function remapSummaryForBook(summary, oldBookId, newBookId) {
  if (!summary || typeof summary !== 'object') return null;
  let nextId = String(summary.id || '');
  const oldPrefix = `${oldBookId}_summary_`;
  if (oldBookId && nextId.startsWith(oldPrefix)) {
    nextId = `${newBookId}_summary_${nextId.slice(oldPrefix.length)}`;
  } else if (summary.rangeKey) {
    nextId = `${newBookId}_summary_${summary.rangeKey}`;
  } else if (!nextId) {
    return null;
  } else if (!nextId.startsWith(`${newBookId}_`)) {
    nextId = `${newBookId}_summary_${nextId}`;
  }
  return {
    ...summary,
    id: nextId,
    bookId: newBookId
  };
}

export async function exportBackupData() {
  try {
    const [books, allSummaries, allGraphs] = await Promise.all([
      getAllBooks(),
      getAllAiSummaries(),
      getAllCharacterGraphs()
    ]);

    const summariesByBook = new Map();
    for (const s of allSummaries) {
      if (!s || !s.bookId) continue;
      if (!summariesByBook.has(s.bookId)) summariesByBook.set(s.bookId, []);
      summariesByBook.get(s.bookId).push(s);
    }

    const graphByBook = new Map();
    for (const g of allGraphs) {
      if (g && g.bookId) graphByBook.set(g.bookId, g);
    }

    const portableSettings = {};
    for (const key of PORTABLE_SETTING_KEYS) {
      if (key in state.settings) {
        portableSettings[key] = state.settings[key];
      }
    }

    const exportedBooks = books.map((meta) => {
      let fingerprint = meta.fingerprint || '';
      if (!fingerprint && state.currentBook?.id === meta.id && Array.isArray(state.currentBook.chapters)) {
        fingerprint = computeBookFingerprint(state.currentBook.chapters);
      }
      const tocFingerprint = meta.tocFingerprint || computeTocFingerprint(meta.toc, meta.chapterCount);
      const graph = graphByBook.get(meta.id) || null;
      return {
        id: meta.id,
        title: meta.title || '未命名小说',
        fingerprint,
        tocFingerprint,
        chapterCount: meta.chapterCount || meta.toc?.length || 0,
        totalWordCount: meta.totalWordCount || 0,
        lastChapterIndex: meta.lastChapterIndex || 0,
        lastScrollTop: meta.lastScrollTop || 0,
        lastProgressRatio: typeof meta.lastProgressRatio === 'number' ? meta.lastProgressRatio : 0,
        updatedAt: meta.updatedAt || Date.now(),
        bookmarks: Array.isArray(meta.bookmarks) ? meta.bookmarks : [],
        notes: Array.isArray(meta.notes) ? meta.notes : [],
        aiSummaries: summariesByBook.get(meta.id) || [],
        characterGraph: graph
      };
    });

    const payload = {
      app: BACKUP_APP_ID,
      type: 'backup',
      version: BACKUP_VERSION,
      exportedAt: Date.now(),
      settings: portableSettings,
      readingStats: exportReadingStats(),
      books: exportedBooks
    };

    const jsonText = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mojuan-backup-${formatFileTimestamp()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    showToast(`备份已导出（共 ${exportedBooks.length} 本书记录）`);
  } catch (err) {
    console.error(err);
    showToast('导出备份失败，请重试');
  }
}

export async function importBackupFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      showToast('备份文件不是有效的 JSON 格式');
      return;
    }

    if (!parsed || parsed.app !== BACKUP_APP_ID || typeof parsed.version !== 'number') {
      showToast('无法识别该备份文件（非墨卷阅读器备份）');
      return;
    }

    // 1. 恢复阅读设置
    let settingsRestored = false;
    if (parsed.settings && typeof parsed.settings === 'object') {
      for (const key of PORTABLE_SETTING_KEYS) {
        if (key in parsed.settings && parsed.settings[key] !== undefined) {
          state.settings[key] = parsed.settings[key];
          settingsRestored = true;
        }
      }
      // 兜底合法值范围
      state.settings.fontSize = Math.max(14, Math.min(30, Number(state.settings.fontSize) || DEFAULT_SETTINGS.fontSize));
      state.settings.lineHeight = Math.max(1.4, Math.min(2.3, Number(state.settings.lineHeight) || DEFAULT_SETTINGS.lineHeight));
      state.settings.paragraphGap = Math.max(0.4, Math.min(1.8, Number(state.settings.paragraphGap) || DEFAULT_SETTINGS.paragraphGap));
      state.settings.pagePaddingX = Math.max(12, Math.min(40, Number(state.settings.pagePaddingX) || DEFAULT_SETTINGS.pagePaddingX));
      state.settings.volumeKeyTurnPage = Boolean(state.settings.volumeKeyTurnPage);
    }

    // 2. 合并阅读统计
    if (parsed.readingStats && typeof parsed.readingStats === 'object') {
      importReadingStats(parsed.readingStats);
    }

    // 3. 匹配并恢复每本书的进度、书签、笔记与 AI 缓存
    const localBooks = await getAllBooks();
    const backupBooks = Array.isArray(parsed.books) ? parsed.books : [];
    const usedLocalIds = new Set();
    const summariesToSave = [];
    const graphsToSave = [];

    let matchedCount = 0;
    let unmatchedCount = 0;
    let currentBookUpdated = false;

    for (const bBook of backupBooks) {
      if (!bBook || typeof bBook !== 'object') continue;
      const localMeta = pickLocalBookMatch(bBook, localBooks, usedLocalIds);
      if (!localMeta) {
        unmatchedCount += 1;
        continue;
      }

      usedLocalIds.add(localMeta.id);
      matchedCount += 1;

      const maxChapterIdx = Math.max(0, (localMeta.chapterCount || localMeta.toc?.length || 1) - 1);
      const nextChapterIndex = Math.max(0, Math.min(maxChapterIdx, Number(bBook.lastChapterIndex) || 0));
      const nextRatio = Math.max(0, Math.min(1, Number(bBook.lastProgressRatio) || 0));
      const nextScrollTop = Math.max(0, Number(bBook.lastScrollTop) || 0);

      const mergedBookmarks = mergeBookmarks(localMeta.bookmarks, bBook.bookmarks, maxChapterIdx);
      const mergedNotes = mergeNotes(localMeta.notes, bBook.notes, maxChapterIdx);

      localMeta.lastChapterIndex = nextChapterIndex;
      localMeta.lastProgressRatio = nextRatio;
      localMeta.lastScrollTop = nextScrollTop;
      localMeta.bookmarks = mergedBookmarks;
      localMeta.notes = mergedNotes;

      await saveBookMeta(localMeta);

      if (Array.isArray(bBook.aiSummaries)) {
        for (const s of bBook.aiSummaries) {
          const remapped = remapSummaryForBook(s, bBook.id, localMeta.id);
          if (remapped) summariesToSave.push(remapped);
        }
      }

      if (bBook.characterGraph && typeof bBook.characterGraph === 'object') {
        graphsToSave.push({
          ...bBook.characterGraph,
          bookId: localMeta.id
        });
      }

      if (state.currentBook && state.currentBook.id === localMeta.id) {
        state.currentBook.lastChapterIndex = nextChapterIndex;
        state.currentBook.lastProgressRatio = nextRatio;
        state.currentBook.lastScrollTop = nextScrollTop;
        state.currentBook.bookmarks = mergedBookmarks;
        state.currentBook.notes = mergedNotes;
        state.aiGraph = null;
        currentBookUpdated = true;
      }
    }

    if (summariesToSave.length > 0) {
      await saveAiSummariesBatch(summariesToSave);
    }
    if (graphsToSave.length > 0) {
      await saveCharacterGraphsBatch(graphsToSave);
    }

    if (settingsRestored) {
      hooks.onApplySettings({ skipRelayout: currentBookUpdated });
    }

    if (currentBookUpdated && state.currentBook) {
      hooks.onRenderChapter(state.currentBook.lastChapterIndex, {
        ratio: state.currentBook.lastProgressRatio,
        skipPersist: true,
        isJump: true
      });
      hooks.onRefreshAnnotations();
    }

    hooks.onRefreshBookshelf();

    if (unmatchedCount > 0) {
      showToast(`已恢复 ${matchedCount} 本书数据（${unmatchedCount} 本未在本机找到，请先导入对应 TXT）`);
    } else if (matchedCount > 0) {
      showToast(`恢复成功：已同步设置、统计与 ${matchedCount} 本书数据`);
    } else {
      showToast('已恢复阅读设置与统计（未匹配到本地书籍）');
    }
  } catch (err) {
    console.error(err);
    showToast('导入备份失败，请确认文件完整无损');
  }
}

export function initBackup(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };

  const triggerImportBackup = () => els.backupFileInput?.click();

  els.btnExportBackupSettings?.addEventListener('click', exportBackupData);
  els.btnImportBackupSettings?.addEventListener('click', triggerImportBackup);
  els.btnExportBackupShelf?.addEventListener('click', exportBackupData);
  els.btnImportBackupShelf?.addEventListener('click', triggerImportBackup);

  els.backupFileInput?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) importBackupFile(file);
    e.target.value = '';
  });
}
