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
  state.books = await getAllBooks();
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
      await openBookById(book.id);
      hooks.onOpenPanel(null);
      hooks.onSetHudVisible(false);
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

export async function handleImportFile(file) {
  if (!file) return;
  try {
    const title = file.name.replace(/\.txt$/i, '').trim() || '未命名小说';
    const customRegexStr = (state.settings.customChapterRegex || '').trim();
    const customRegexMode = state.settings.customRegexMode || 'append';
    let parsed = null;
    let fellBackFromSlowRegex = false;

    try {
      const buffer = await file.arrayBuffer();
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

    await saveBook(newBook);
    activateLoadedBook(newBook);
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
    showToast(err?.code === 'WORKER_TIMEOUT' ? err.message : '导入失败，请确认文件为 TXT 纯文本');
  }
}

export function initBookshelf(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };

  // 导入 TXT
  const triggerImport = () => els.txtFileInput.click();
  els.btnImportTxt.addEventListener('click', triggerImport);
  els.btnDesktopImport.addEventListener('click', triggerImport);
  els.btnDrawerImport.addEventListener('click', triggerImport);

  els.txtFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportFile(file);
    e.target.value = '';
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
