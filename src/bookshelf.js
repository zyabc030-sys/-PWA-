import { decodeTextBuffer, parseNovelText } from './chapterParser.js';
import { getChapterRemainingEta, getReadingStatsSummary } from './readingStats.js';
import { SAMPLE_BOOK_ID } from './sampleNovel.js';
import {
  WORKER_IMPORT_TIMEOUT_MS,
  WORKER_REGEX_TIMEOUT_MS,
  els,
  runParserWorkerTask,
  showToast,
  state
} from './state.js';
import {
  deleteBook,
  getAllBooks,
  getBook,
  saveBook,
  saveSettings
} from './storage.js';

const BOOT_GUARD_KEY = 'mojuan_reader_opening_book_v1';
const MAX_RECOMMENDED_TXT_BYTES = 35 * 1024 * 1024;
let isImporting = false;

let hooks = {
  onRenderChapter: () => {},
  onOpenPanel: () => {},
  onSetHudVisible: () => {},
  onInvalidatePrevChapterCache: () => {},
  onClearJumpUndo: () => {},
  onBookActivated: () => {}
};

export function renderBookshelfStats() {
  if (!els.statsTodayDuration) return;
  const summary = getReadingStatsSummary();
  els.statsTodayDuration.textContent = summary.todayDurationText;
  els.statsTodayWords.textContent = summary.todayWordsText;
  els.statsTotalDuration.textContent = summary.totalDurationText;
  if (els.statsSpeedHint) {
    els.statsSpeedHint.textContent = `预计均速 ${summary.wpm} 字/分 · 累计已读 ${summary.totalWordsText}`;
  }
}

// ===========================
// 书架渲染（仅读 book_meta 元数据）与按需正文加载
// ===========================
export async function renderBookshelf() {
  renderBookshelfStats();
  try {
    state.books = await getAllBooks();
  } catch (err) {
    console.error('读取书架列表失败:', err);
    showToast(err?.message || '读取书架失败，请重试');
    return;
  }
  const frag = document.createDocumentFragment();

  for (const book of state.books) {
    const card = document.createElement('div');
    const isCurrent = state.currentBook && book.id === state.currentBook.id;
    card.className = `book-card${isCurrent ? ' active' : ''}`;

    const chapterIdx = book.lastChapterIndex || 0;
    const currentIdx = chapterIdx + 1;
    const total = book.chapterCount ?? book.toc?.length ?? book.chapters?.length ?? 0;
    const eta = getChapterRemainingEta(
      isCurrent ? state.currentBook : book,
      chapterIdx,
      isCurrent
        ? {
            pageMode: state.settings.pageMode,
            currentPage: state.currentPage,
            totalPages: state.totalPages,
            ratio: book.lastProgressRatio
          }
        : { ratio: book.lastProgressRatio }
    );
    const metaSuffix = eta.labelLong || (book.autoDetected ? '自动识别章节' : '智能分段');

    card.innerHTML = `
      <div class="book-card-top">
        <div>
          <div class="book-card-title"></div>
          <div class="book-card-meta">第 ${currentIdx} / ${total} 章 · ${metaSuffix}</div>
        </div>
        ${book.id !== SAMPLE_BOOK_ID ? '<button class="book-delete-btn" title="删除">✕</button>' : ''}
      </div>
    `;
    card.querySelector('.book-card-title').textContent = book.title;

    card.addEventListener('click', async () => {
      try {
        const ok = await openBookById(book.id);
        if (!ok) {
          showToast('书籍内容缺失或已损坏，建议删除后重新导入');
          return;
        }
        hooks.onOpenPanel(null);
        hooks.onSetHudVisible(false);
      } catch (err) {
        console.error('打开书籍失败:', err);
        showToast(err?.message || '打开书籍失败，请重试');
      }
    });

    const delBtn = card.querySelector('.book-delete-btn');
    if (delBtn) {
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteBook(book.id);
        if (state.currentBook?.id === book.id) {
          await openBookById(SAMPLE_BOOK_ID);
        }
        renderBookshelf();
        showToast('已从书架移除');
      });
    }

    frag.appendChild(card);
  }

  els.bookshelfList.innerHTML = '';
  els.bookshelfList.appendChild(frag);
}

export function activateLoadedBook(book) {
  if (!book) return false;
  if (!Array.isArray(book.bookmarks)) book.bookmarks = [];
  if (!Array.isArray(book.notes)) book.notes = [];
  if (!book._contentVersion) book._contentVersion = 1;
  hooks.onInvalidatePrevChapterCache();
  hooks.onClearJumpUndo();
  hooks.onBookActivated();
  state.currentBook = book;
  state.settings.currentBookId = book.id;
  saveSettings(state.settings);

  const opts = typeof book.lastProgressRatio === 'number'
    ? { ratio: book.lastProgressRatio, isJump: true }
    : { scrollTop: book.lastScrollTop || 0, isJump: true };
  hooks.onRenderChapter(book.lastChapterIndex || 0, opts);
  return true;
}

export async function openBookById(id) {
  const book = await getBook(id);
  if (!book) return false;
  return activateLoadedBook(book);
}

function setOpeningGuard(bookId) {
  try {
    if (bookId) {
      localStorage.setItem(BOOT_GUARD_KEY, String(bookId));
    } else {
      localStorage.removeItem(BOOT_GUARD_KEY);
    }
  } catch {
    // 忽略存储限制
  }
}

export async function handleImportFile(file) {
  if (!file) return;
  if (isImporting) {
    showToast('正在导入上一本书，请稍候...');
    return;
  }

  if (file.size > MAX_RECOMMENDED_TXT_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    showToast(`文件过大（${mb}MB），手机端可能内存不足，建议先拆分后再导入`, 4000);
    return;
  }

  isImporting = true;
  const title = file.name.replace(/\.txt$/i, '').trim() || '未命名小说';
  const shortTitle = title.length > 14 ? `${title.slice(0, 14)}…` : title;

  try {
    showToast(`正在读取《${shortTitle}》...`, 0);
    const customRegexStr = (state.settings.customChapterRegex || '').trim();
    const customRegexMode = state.settings.customRegexMode || 'append';
    let parsed = null;
    let fellBackFromSlowRegex = false;

    const buffer = await file.arrayBuffer();
    showToast(`正在识别《${shortTitle}》章节...`, 0);

    try {
      parsed = await runParserWorkerTask(
        {
          type: 'importBuffer',
          buffer,
          bookTitle: title,
          options: { customRegexStr, customRegexMode }
        },
        {
          timeoutMs: customRegexStr ? WORKER_REGEX_TIMEOUT_MS : WORKER_IMPORT_TIMEOUT_MS,
          transfer: [buffer]
        }
      );
    } catch (workerErr) {
      if (workerErr?.code === 'WORKER_TIMEOUT' && customRegexStr) {
        fellBackFromSlowRegex = true;
        const retryBuffer = await file.arrayBuffer();
        parsed = await runParserWorkerTask(
          {
            type: 'importBuffer',
            buffer: retryBuffer,
            bookTitle: title,
            options: { customRegexStr: '', customRegexMode: 'append' }
          },
          {
            timeoutMs: WORKER_IMPORT_TIMEOUT_MS,
            transfer: [retryBuffer]
          }
        );
      } else if (workerErr?.code === 'WORKER_UNSUPPORTED' || workerErr?.code === 'WORKER_ERROR') {
        // 兼容不支持 Module Worker 的手机 WebView：回退主线程解析
        const fallbackBuffer = buffer.byteLength > 0 ? buffer : await file.arrayBuffer();
        const text = decodeTextBuffer(fallbackBuffer);
        parsed = parseNovelText(text, title, {
          customRegexStr: '',
          customRegexMode: 'append'
        });
      } else {
        throw workerErr;
      }
    }

    const newBook = {
      id: `book-${Date.now()}`,
      title: parsed.title,
      chapters: parsed.chapters,
      autoDetected: parsed.autoDetected,
      bookmarks: [],
      notes: [],
      lastChapterIndex: 0,
      lastScrollTop: 0,
      lastProgressRatio: 0,
      _contentVersion: 1
    };

    showToast(`正在保存《${shortTitle}》（共 ${parsed.chapters.length} 章）...`, 0);
    await saveBook(newBook, { preNormalized: true });

    // 写入崩溃哨兵：若首屏渲染该书导致手机浏览器异常卡死/闪退，下次进入自动恢复示例书
    setOpeningGuard(newBook.id);
    activateLoadedBook(newBook);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          if (localStorage.getItem(BOOT_GUARD_KEY) === newBook.id) {
            setOpeningGuard('');
          }
        } catch {
          // 忽略存储限制
        }
      });
    });

    hooks.onOpenPanel(null);
    hooks.onSetHudVisible(false);

    if (fellBackFromSlowRegex) {
      showToast(`正则回溯过慢，已按默认规则导入（共 ${parsed.chapters.length} 章）`);
    } else {
      showToast(
        parsed.autoDetected
          ? `导入成功：自动识别 ${parsed.chapters.length} 章`
          : `导入成功：智能分为 ${parsed.chapters.length} 节`
      );
    }
  } catch (err) {
    if (err?.code === 'SUPERSEDED') return;
    console.error(err);
    if (err?.code === 'QUOTA_EXCEEDED' || err?.code === 'WORKER_TIMEOUT' || err?.code === 'IDB_TIMEOUT') {
      showToast(err.message, 3600);
    } else {
      showToast('导入失败，请确认文件为 TXT 纯文本且手机存储充足', 3200);
    }
  } finally {
    isImporting = false;
  }
}

export function initBookshelf(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };

  // 导入 TXT
  const triggerImport = () => {
    if (isImporting) {
      showToast('正在导入中，请稍候...');
      return;
    }
    els.txtFileInput.click();
  };
  els.btnImportTxt.addEventListener('click', triggerImport);
  els.btnDesktopImport.addEventListener('click', triggerImport);
  els.btnDrawerImport.addEventListener('click', triggerImport);

  els.txtFileInput.addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    try {
      if (file) await handleImportFile(file);
    } finally {
      input.value = '';
    }
  });

  // 支持电脑端直接拖入 TXT 文件预览
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file && file.name.toLowerCase().endsWith('.txt')) {
      handleImportFile(file);
    }
  });
}
