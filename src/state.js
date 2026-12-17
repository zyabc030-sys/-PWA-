import { loadAiConfig } from './aiClient.js';
import { reconstructRawText } from './chapterParser.js';
import { SAMPLE_BOOK_ID, SAMPLE_BOOK_TEXT } from './sampleNovel.js';
import { loadSettings, saveBookMeta } from './storage.js';

export const FONT_STACKS = {
  serif: '"Songti SC", "Noto Serif SC", "STSong", "SimSun", Georgia, serif',
  sans: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  kaiti: '"Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif',
  system: 'system-ui, -apple-system, sans-serif'
};

export const THEME_META_COLORS = {
  parchment: '#F4ECD8',
  warm: '#FBF0D9',
  green: '#CCE8CF',
  light: '#FAFAFA',
  dark: '#000000'
};

export const FLIP_DURATION_MS = 340;
export const JUMP_UNDO_DURATION_MS = 5000;
export const LONG_PRESS_DURATION_MS = 450;
export const TOC_VIRTUAL_THRESHOLD = 200;
export const TOC_ITEM_HEIGHT = 40;
export const TOC_OVERSCAN = 12;
export const REGEX_DEBOUNCE_MS = 250;
export const FULL_SEARCH_DEBOUNCE_MS = 240;
export const WORKER_REGEX_TIMEOUT_MS = 1500;
export const WORKER_IMPORT_TIMEOUT_MS = 25000;
export const WORKER_SEARCH_TIMEOUT_MS = 6000;

export const state = {
  settings: loadSettings(),
  books: [],
  currentBook: null,
  currentChapterIndex: 0,
  currentPage: 0,
  totalPages: 1,
  pageStep: 390,
  hudVisible: false,
  activePanel: null, // null | 'settings' | 'toc' | 'bookshelf' | 'regex' | 'ai' | 'noteEditor'
  tocTab: 'toc',     // 'toc' | 'bookmarks' | 'notes' | 'search'
  tocReversed: false,
  aiTab: 'summary',  // 'summary' | 'characters' | 'config'
  aiConfig: loadAiConfig(),
  aiAbortController: null,
  aiGraph: null,
  regexTimedOutKey: null
};

export const els = {
  readerApp: document.getElementById('readerApp'),
  readerViewport: document.getElementById('readerViewport'),
  readerArticle: document.getElementById('readerArticle'),
  pageOffscreenStage: document.getElementById('pageOffscreenStage'),
  pageFlipLayer: document.getElementById('pageFlipLayer'),
  statusChapterName: document.getElementById('statusChapterName'),
  statusBookmarkDot: document.getElementById('statusBookmarkDot'),
  statusProgress: document.getElementById('statusProgress'),
  statusEta: document.getElementById('statusEta'),
  hudBookTitle: document.getElementById('hudBookTitle'),
  hudProgressLabel: document.getElementById('hudProgressLabel'),
  chapterProgressSlider: document.getElementById('chapterProgressSlider'),
  hudProgressValue: document.getElementById('hudProgressValue'),
  btnUndoJump: document.getElementById('btnUndoJump'),
  btnToggleBookmark: document.getElementById('btnToggleBookmark'),
  btnPrevChapter: document.getElementById('btnPrevChapter'),
  btnNextChapter: document.getElementById('btnNextChapter'),
  btnOpenToc: document.getElementById('btnOpenToc'),
  btnCloseToc: document.getElementById('btnCloseToc'),
  btnOpenSettings: document.getElementById('btnOpenSettings'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  btnOpenBookshelf: document.getElementById('btnOpenBookshelf'),
  btnCloseBookshelf: document.getElementById('btnCloseBookshelf'),
  btnImportTxt: document.getElementById('btnImportTxt'),
  btnDesktopImport: document.getElementById('btnDesktopImport'),
  btnDrawerImport: document.getElementById('btnDrawerImport'),
  txtFileInput: document.getElementById('txtFileInput'),
  backupFileInput: document.getElementById('backupFileInput'),
  btnExportBackupSettings: document.getElementById('btnExportBackupSettings'),
  btnImportBackupSettings: document.getElementById('btnImportBackupSettings'),
  btnExportBackupShelf: document.getElementById('btnExportBackupShelf'),
  btnImportBackupShelf: document.getElementById('btnImportBackupShelf'),
  statsTodayDuration: document.getElementById('statsTodayDuration'),
  statsTodayWords: document.getElementById('statsTodayWords'),
  statsTotalDuration: document.getElementById('statsTotalDuration'),
  statsSpeedHint: document.getElementById('statsSpeedHint'),
  sheetBackdrop: document.getElementById('sheetBackdrop'),
  settingsSheet: document.getElementById('settingsSheet'),
  regexSheet: document.getElementById('regexSheet'),
  regexInput: document.getElementById('regexInput'),
  regexStatus: document.getElementById('regexStatus'),
  regexPresets: document.getElementById('regexPresets'),
  regexModeRow: document.getElementById('regexModeRow'),
  btnOpenRegexFromSettings: document.getElementById('btnOpenRegexFromSettings'),
  btnOpenRegexFromToc: document.getElementById('btnOpenRegexFromToc'),
  btnCloseRegex: document.getElementById('btnCloseRegex'),
  btnResetRegex: document.getElementById('btnResetRegex'),
  btnApplyRegex: document.getElementById('btnApplyRegex'),
  tocDrawer: document.getElementById('tocDrawer'),
  bookshelfDrawer: document.getElementById('bookshelfDrawer'),
  tocTabs: document.getElementById('tocTabs'),
  tocSummary: document.getElementById('tocSummary'),
  tocSearchWrap: document.getElementById('tocSearchWrap'),
  tocSearchInput: document.getElementById('tocSearchInput'),
  btnToggleTocOrder: document.getElementById('btnToggleTocOrder'),
  btnTocTop: document.getElementById('btnTocTop'),
  btnTocBottom: document.getElementById('btnTocBottom'),
  tocList: document.getElementById('tocList'),
  bookmarkList: document.getElementById('bookmarkList'),
  bookmarkCount: document.getElementById('bookmarkCount'),
  noteList: document.getElementById('noteList'),
  noteCount: document.getElementById('noteCount'),
  fullSearchWrap: document.getElementById('fullSearchWrap'),
  fullSearchInput: document.getElementById('fullSearchInput'),
  btnClearFullSearch: document.getElementById('btnClearFullSearch'),
  fullSearchList: document.getElementById('fullSearchList'),
  paraMenu: document.getElementById('paraMenu'),
  btnParaCopy: document.getElementById('btnParaCopy'),
  btnParaHighlight: document.getElementById('btnParaHighlight'),
  btnParaNote: document.getElementById('btnParaNote'),
  paraColorRow: document.getElementById('paraColorRow'),
  noteEditorSheet: document.getElementById('noteEditorSheet'),
  btnCloseNoteEditor: document.getElementById('btnCloseNoteEditor'),
  noteEditorQuote: document.getElementById('noteEditorQuote'),
  noteEditorColors: document.getElementById('noteEditorColors'),
  noteEditorInput: document.getElementById('noteEditorInput'),
  btnDeleteNoteEditor: document.getElementById('btnDeleteNoteEditor'),
  btnCancelNoteEditor: document.getElementById('btnCancelNoteEditor'),
  btnSaveNoteEditor: document.getElementById('btnSaveNoteEditor'),
  bookshelfList: document.getElementById('bookshelfList'),
  themeSwatches: document.getElementById('themeSwatches'),
  themeNameLabel: document.getElementById('themeNameLabel'),
  fontSizeSlider: document.getElementById('fontSizeSlider'),
  fontSizeValue: document.getElementById('fontSizeValue'),
  btnFontMinus: document.getElementById('btnFontMinus'),
  btnFontPlus: document.getElementById('btnFontPlus'),
  lineHeightSlider: document.getElementById('lineHeightSlider'),
  lineHeightValue: document.getElementById('lineHeightValue'),
  paragraphGapSlider: document.getElementById('paragraphGapSlider'),
  paragraphGapValue: document.getElementById('paragraphGapValue'),
  pagePaddingSlider: document.getElementById('pagePaddingSlider'),
  pagePaddingValue: document.getElementById('pagePaddingValue'),
  fontFamilyRow: document.getElementById('fontFamilyRow'),
  pageModeRow: document.getElementById('pageModeRow'),
  volumeKeyRow: document.getElementById('volumeKeyRow'),
  btnToggleFull: document.getElementById('btnToggleFull'),
  btnOpenAi: document.getElementById('btnOpenAi'),
  btnCloseAi: document.getElementById('btnCloseAi'),
  aiSheet: document.getElementById('aiSheet'),
  aiSpoilerBadge: document.getElementById('aiSpoilerBadge'),
  aiTabs: document.getElementById('aiTabs'),
  aiTabSummary: document.getElementById('aiTabSummary'),
  aiTabCharacters: document.getElementById('aiTabCharacters'),
  aiTabConfig: document.getElementById('aiTabConfig'),
  aiSummaryRangeLabel: document.getElementById('aiSummaryRangeLabel'),
  aiSummaryCacheTag: document.getElementById('aiSummaryCacheTag'),
  aiSummaryOutput: document.getElementById('aiSummaryOutput'),
  btnGenSummary: document.getElementById('btnGenSummary'),
  btnStopAi: document.getElementById('btnStopAi'),
  aiGraphSyncStatus: document.getElementById('aiGraphSyncStatus'),
  aiGraphSyncHint: document.getElementById('aiGraphSyncHint'),
  aiSpoilerNotice: document.getElementById('aiSpoilerNotice'),
  btnSyncCharacters: document.getElementById('btnSyncCharacters'),
  aiCharSearchInput: document.getElementById('aiCharSearchInput'),
  aiCharList: document.getElementById('aiCharList'),
  aiQaAnswer: document.getElementById('aiQaAnswer'),
  aiQaInput: document.getElementById('aiQaInput'),
  btnAskAiChar: document.getElementById('btnAskAiChar'),
  aiKeyMaskedStatus: document.getElementById('aiKeyMaskedStatus'),
  aiPresetSelect: document.getElementById('aiPresetSelect'),
  aiPresetNote: document.getElementById('aiPresetNote'),
  aiModelSelect: document.getElementById('aiModelSelect'),
  aiModelInput: document.getElementById('aiModelInput'),
  aiBaseUrlInput: document.getElementById('aiBaseUrlInput'),
  aiApiKeyInput: document.getElementById('aiApiKeyInput'),
  btnToggleKeyVisible: document.getElementById('btnToggleKeyVisible'),
  btnClearAiKey: document.getElementById('btnClearAiKey'),
  aiTestStatus: document.getElementById('aiTestStatus'),
  btnTestAi: document.getElementById('btnTestAi'),
  btnSaveAiConfig: document.getElementById('btnSaveAiConfig'),
  toast: document.getElementById('toast')
};

let toastTimer = null;
export function showToast(msg, duration = 2200) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  if (duration > 0) {
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), duration);
  }
}

export function isPaginatedMode(mode = state.settings.pageMode) {
  return mode !== 'scroll';
}

export function getCurrentProgressRatio() {
  if (isPaginatedMode()) {
    return state.totalPages > 1 ? state.currentPage / (state.totalPages - 1) : 0;
  }
  const maxScroll = Math.max(1, els.readerViewport.scrollHeight - els.readerViewport.clientHeight);
  return Math.max(0, Math.min(1, els.readerViewport.scrollTop / maxScroll));
}

let progressTimer = null;
export function persistReadingProgress() {
  if (!state.currentBook) return;
  state.currentBook.lastChapterIndex = state.currentChapterIndex;
  state.currentBook.lastScrollTop = els.readerViewport.scrollTop;
  state.currentBook.lastProgressRatio = getCurrentProgressRatio();
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => {
    saveBookMeta(state.currentBook).catch(() => {});
  }, 300);
}

// ===========================
// Web Worker 异步分章调度桥接（供书架导入与正则预览/重分章共享）
// ===========================
let parserWorker = null;
let workerReqSeq = 0;
let activeWorkerTask = null;

export function terminateParserWorker(reasonError = null) {
  if (activeWorkerTask) {
    clearTimeout(activeWorkerTask.timer);
    const { reject } = activeWorkerTask;
    activeWorkerTask = null;
    if (reasonError) reject(reasonError);
  }
  if (parserWorker) {
    parserWorker.terminate();
    parserWorker = null;
  }
}

export function ensureParserWorker() {
  if (parserWorker) return parserWorker;
  let w;
  try {
    w = new Worker(new URL('./parserWorker.js', import.meta.url), { type: 'module' });
  } catch (err) {
    const unsupportedErr = new Error(err?.message || '当前浏览器不支持模块 Worker');
    unsupportedErr.code = 'WORKER_UNSUPPORTED';
    throw unsupportedErr;
  }
  w._cachedTextKey = null;
  w.addEventListener('message', (e) => {
    const data = e.data || {};
    if (!activeWorkerTask || data.requestId !== activeWorkerTask.requestId) return;
    const task = activeWorkerTask;
    clearTimeout(task.timer);
    activeWorkerTask = null;
    if (data.ok) {
      task.resolve(data.result);
    } else if (data.needText && task.onNeedText) {
      task.onNeedText().then(task.resolve, task.reject);
    } else {
      task.reject(new Error(data.error || '分章解析失败'));
    }
  });
  w.addEventListener('error', (err) => {
    const errorObj = new Error(err?.message || '分章线程运行错误');
    errorObj.code = 'WORKER_ERROR';
    terminateParserWorker(errorObj);
  });
  parserWorker = w;
  return w;
}

export function runParserWorkerTask(
  payload,
  { timeoutMs = WORKER_REGEX_TIMEOUT_MS, transfer = [], onNeedText = null } = {}
) {
  // 若上一个 Worker 请求仍在阻塞（例如前一次正则正在灾难性回溯），立即终止旧线程并启动新线程
  if (activeWorkerTask) {
    const supersededErr = new Error('SUPERSEDED');
    supersededErr.code = 'SUPERSEDED';
    terminateParserWorker(supersededErr);
  }

  const worker = ensureParserWorker();
  const requestId = ++workerReqSeq;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const timeoutMsg = payload?.type === 'importBuffer'
        ? '文件过大或分章解析超时，请重试'
        : '正则回溯过慢，请简化表达式';
      const timeoutErr = new Error(timeoutMsg);
      timeoutErr.code = 'WORKER_TIMEOUT';
      terminateParserWorker(timeoutErr);
    }, timeoutMs);

    activeWorkerTask = { requestId, timer, resolve, reject, onNeedText };
    worker.postMessage({ ...payload, requestId }, transfer);
  });
}

export function getBookSourceForWorker(book) {
  if (!book) return { textKey: null, getRawText: () => '' };
  const textKey = `${book.id}:${book._contentVersion || 0}:${book.chapters?.length || 0}`;
  const getRawText = () => (book.id === SAMPLE_BOOK_ID ? SAMPLE_BOOK_TEXT : reconstructRawText(book));
  return { textKey, getRawText };
}

// ===========================
// Web Worker 全文搜索调度桥接
// ===========================
let searchWorker = null;
let searchReqSeq = 0;
let activeSearchTask = null;

export function terminateSearchWorker(reasonError = null) {
  if (activeSearchTask) {
    clearTimeout(activeSearchTask.timer);
    const { reject } = activeSearchTask;
    activeSearchTask = null;
    if (reasonError) reject(reasonError);
  }
  if (searchWorker) {
    searchWorker.terminate();
    searchWorker = null;
  }
}

export function ensureSearchWorker() {
  if (searchWorker) return searchWorker;
  const w = new Worker(new URL('./searchWorker.js', import.meta.url), { type: 'module' });
  w._cachedBookKey = null;
  w.addEventListener('message', (e) => {
    const data = e.data || {};
    if (!activeSearchTask || data.requestId !== activeSearchTask.requestId) return;
    const task = activeSearchTask;
    clearTimeout(task.timer);
    activeSearchTask = null;
    if (data.ok) {
      task.resolve(data.result);
    } else if (data.needChapters && task.onNeedChapters) {
      task.onNeedChapters().then(task.resolve, task.reject);
    } else {
      task.reject(new Error(data.error || '全文搜索失败'));
    }
  });
  w.addEventListener('error', (err) => {
    const errorObj = new Error(err?.message || '搜索线程运行错误');
    terminateSearchWorker(errorObj);
  });
  searchWorker = w;
  return w;
}

export function runSearchWorkerTask(
  payload,
  { timeoutMs = WORKER_SEARCH_TIMEOUT_MS, onNeedChapters = null } = {}
) {
  if (activeSearchTask) {
    clearTimeout(activeSearchTask.timer);
    const supersededErr = new Error('SUPERSEDED');
    supersededErr.code = 'SUPERSEDED';
    const { reject } = activeSearchTask;
    activeSearchTask = null;
    reject(supersededErr);
  }

  const worker = ensureSearchWorker();
  const requestId = ++searchReqSeq;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const timeoutErr = new Error('全文搜索超时，请缩短关键词重试');
      timeoutErr.code = 'WORKER_TIMEOUT';
      terminateSearchWorker(timeoutErr);
    }, timeoutMs);

    activeSearchTask = { requestId, timer, resolve, reject, onNeedChapters };
    worker.postMessage({ ...payload, requestId });
  });
}
