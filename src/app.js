import { initAiPanel, syncAiPanel } from './aiPanel.js';
import { closeParagraphMenu, initAnnotations, updateNoteCount } from './annotations.js';
import { initBackup } from './backup.js';
import { initBookshelf, activateLoadedBook, openBookById, renderBookshelf, renderBookshelfStats } from './bookshelf.js';
import { parseNovelText } from './chapterParser.js';
import {
  initPaginator,
  invalidatePrevChapterCache,
  jumpToPage,
  jumpToRatio,
  recalcPagination,
  renderChapter,
  updateStatusBar
} from './paginator.js';
import { initReadingStats } from './readingStats.js';
import { SAMPLE_BOOK_ID, SAMPLE_BOOK_TEXT, SAMPLE_BOOK_TITLE } from './sampleNovel.js';
import {
  FONT_STACKS,
  JUMP_UNDO_DURATION_MS,
  THEME_META_COLORS,
  els,
  getCurrentProgressRatio,
  isPaginatedMode,
  persistReadingProgress,
  showToast,
  state
} from './state.js';
import { DEFAULT_SETTINGS, getBookMeta, saveBook, saveSettings } from './storage.js';
import {
  initTocDrawer,
  resetFullSearchState,
  switchTocTab,
  syncRegexPanel,
  updateBookmarkIndicator
} from './tocDrawer.js';

function applySettings({ skipRelayout = false } = {}) {
  const prevRatio = !skipRelayout ? getCurrentProgressRatio() : 0;
  const {
    theme,
    fontSize,
    lineHeight,
    paragraphGap,
    pagePaddingX,
    fontFamily,
    pageMode,
    previewMode,
    phoneWidth
  } = state.settings;
  const normalizedPageMode = pageMode === 'scroll' ? 'scroll' : (pageMode === 'slide' ? 'slide' : 'page');
  const isPaginated = isPaginatedMode(normalizedPageMode);
  const safeParagraphGap = Number(paragraphGap) || 0.85;
  const safePaddingX = Number(pagePaddingX) || 22;

  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', THEME_META_COLORS[theme] || '#F4ECD8');

  els.readerApp.classList.toggle('mode-paginated', isPaginated);
  els.readerApp.style.setProperty('--reader-pad-x', `${safePaddingX}px`);
  els.readerApp.style.setProperty('--reader-p-gap', `${safeParagraphGap}em`);
  els.readerApp.style.setProperty('--reader-font-size', `${fontSize}px`);
  els.readerApp.style.setProperty('--reader-line-height', String(lineHeight));
  els.readerApp.style.setProperty('--reader-font-family', FONT_STACKS[fontFamily] || FONT_STACKS.serif);
  els.readerArticle.style.setProperty('--reader-font-size', `${fontSize}px`);
  els.readerArticle.style.setProperty('--reader-line-height', String(lineHeight));
  els.readerArticle.style.setProperty('--reader-font-family', FONT_STACKS[fontFamily] || FONT_STACKS.serif);

  // 同步设置面板控件状态
  els.fontSizeSlider.value = String(fontSize);
  els.fontSizeValue.textContent = `${fontSize}px`;
  els.lineHeightSlider.value = String(lineHeight);
  els.lineHeightValue.textContent = Number(lineHeight).toFixed(2);
  els.paragraphGapSlider.value = String(safeParagraphGap);
  els.paragraphGapValue.textContent = `${safeParagraphGap.toFixed(2)}em`;
  els.pagePaddingSlider.value = String(safePaddingX);
  els.pagePaddingValue.textContent = `${safePaddingX}px`;

  els.themeSwatches.querySelectorAll('.theme-chip').forEach((chip) => {
    const active = chip.dataset.theme === theme;
    chip.classList.toggle('active', active);
    if (active) els.themeNameLabel.textContent = chip.dataset.label || '';
  });

  els.fontFamilyRow.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.font === fontFamily);
  });

  els.pageModeRow.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.pagemode === normalizedPageMode);
  });

  const volumeKeyEnabled = Boolean(state.settings.volumeKeyTurnPage);
  els.volumeKeyRow?.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.volumekey === 'on') === volumeKeyEnabled);
  });

  // 同步桌面端预览模式
  document.body.classList.toggle('mode-phone', previewMode !== 'full');
  document.body.classList.toggle('mode-full', previewMode === 'full');
  document.documentElement.style.setProperty('--phone-width', `${phoneWidth || 390}px`);

  document.querySelectorAll('.desktop-toolbar [data-width]').forEach((btn) => {
    btn.classList.toggle('active', previewMode !== 'full' && Number(btn.dataset.width) === phoneWidth);
  });
  els.btnToggleFull.classList.toggle('active', previewMode === 'full');

  saveSettings(state.settings);

  if (!skipRelayout) {
    invalidatePrevChapterCache();
  }

  if (!skipRelayout && state.currentBook) {
    if (isPaginated) {
      els.readerViewport.scrollTop = 0;
      requestAnimationFrame(() => recalcPagination(prevRatio));
    } else {
      els.readerArticle.style.transform = '';
      state.currentPage = 0;
      state.totalPages = 1;
      requestAnimationFrame(() => {
        const maxScroll = Math.max(0, els.readerViewport.scrollHeight - els.readerViewport.clientHeight);
        els.readerViewport.scrollTop = Math.round(prevRatio * maxScroll);
        updateStatusBar();
        persistReadingProgress();
      });
    }
  }
}

let jumpUndoSnapshot = null;
let jumpUndoTimer = null;
let isDraggingProgressSlider = false;
let sliderDragOrigin = null;

function captureReadingPosition() {
  if (!state.currentBook) return null;
  return {
    bookId: state.currentBook.id,
    chapterIndex: state.currentChapterIndex,
    page: state.currentPage,
    ratio: getCurrentProgressRatio(),
    scrollTop: els.readerViewport.scrollTop
  };
}

function clearJumpUndo() {
  clearTimeout(jumpUndoTimer);
  jumpUndoTimer = null;
  jumpUndoSnapshot = null;
  els.btnUndoJump.classList.remove('show');
  els.btnUndoJump.setAttribute('aria-hidden', 'true');
}

function showJumpUndo(origin) {
  if (!origin || !state.currentBook || origin.bookId !== state.currentBook.id) return;
  jumpUndoSnapshot = origin;
  els.btnUndoJump.classList.add('show');
  els.btnUndoJump.setAttribute('aria-hidden', 'false');
  clearTimeout(jumpUndoTimer);
  jumpUndoTimer = setTimeout(() => {
    clearJumpUndo();
  }, JUMP_UNDO_DURATION_MS);
}

function restoreJumpUndo() {
  const target = jumpUndoSnapshot;
  clearJumpUndo();
  if (!target || !state.currentBook || target.bookId !== state.currentBook.id) return;

  if (target.chapterIndex === state.currentChapterIndex) {
    if (isPaginatedMode()) {
      jumpToPage(target.page);
    } else {
      jumpToRatio(target.ratio);
    }
  } else if (isPaginatedMode()) {
    renderChapter(target.chapterIndex, { page: target.page });
  } else {
    renderChapter(target.chapterIndex, { ratio: target.ratio });
  }
  showToast('已返回原位置');
}

function syncHudProgressSlider() {
  if (!state.currentBook || isDraggingProgressSlider) return;

  if (isPaginatedMode()) {
    const total = Math.max(1, state.totalPages);
    els.hudProgressLabel.textContent = '本章页码';
    if (total <= 1) {
      els.chapterProgressSlider.min = '0';
      els.chapterProgressSlider.max = '1';
      els.chapterProgressSlider.step = '1';
      els.chapterProgressSlider.value = '1';
      els.chapterProgressSlider.disabled = true;
      els.hudProgressValue.textContent = '1 / 1 页';
    } else {
      els.chapterProgressSlider.disabled = false;
      els.chapterProgressSlider.min = '0';
      els.chapterProgressSlider.max = String(total - 1);
      els.chapterProgressSlider.step = '1';
      els.chapterProgressSlider.value = String(state.currentPage);
      els.hudProgressValue.textContent = `${state.currentPage + 1} / ${total} 页`;
    }
    return;
  }

  const maxScroll = els.readerViewport.scrollHeight - els.readerViewport.clientHeight;
  els.hudProgressLabel.textContent = '章内进度';
  els.chapterProgressSlider.min = '0';
  els.chapterProgressSlider.max = '1000';
  els.chapterProgressSlider.step = '1';
  if (maxScroll <= 2) {
    els.chapterProgressSlider.value = '1000';
    els.chapterProgressSlider.disabled = true;
    els.hudProgressValue.textContent = '100%';
  } else {
    const ratio = getCurrentProgressRatio();
    els.chapterProgressSlider.disabled = false;
    els.chapterProgressSlider.value = String(Math.round(ratio * 1000));
    els.hudProgressValue.textContent = `${Math.round(ratio * 100)}%`;
  }
}

function setHudVisible(visible) {
  state.hudVisible = visible;
  els.readerApp.classList.toggle('hud-visible', visible);
  if (visible) syncHudProgressSlider();
}

function openPanel(panelName) {
  if (panelName) closeParagraphMenu();
  state.activePanel = panelName;
  els.sheetBackdrop.classList.toggle('open', Boolean(panelName));
  els.settingsSheet.classList.toggle('open', panelName === 'settings');
  els.regexSheet.classList.toggle('open', panelName === 'regex');
  els.tocDrawer.classList.toggle('open', panelName === 'toc');
  els.bookshelfDrawer.classList.toggle('open', panelName === 'bookshelf');
  els.aiSheet.classList.toggle('open', panelName === 'ai');
  els.noteEditorSheet.classList.toggle('open', panelName === 'noteEditor');

  if (!panelName && state.aiAbortController) {
    state.aiAbortController.abort();
    state.aiAbortController = null;
  }

  if (panelName === 'toc') {
    switchTocTab(state.tocTab);
  } else if (panelName === 'bookshelf') {
    renderBookshelf();
  } else if (panelName === 'regex') {
    syncRegexPanel();
  } else if (panelName === 'ai') {
    syncAiPanel();
  }
}

function goToChapter(index, opts = { page: 0, scrollTop: 0 }) {
  const book = state.currentBook;
  const origin = opts?.recordJump && book ? captureReadingPosition() : null;
  let moved = false;

  if (origin && book) {
    const safeTarget = Math.max(0, Math.min(index, book.chapters.length - 1));
    if (safeTarget !== origin.chapterIndex) {
      moved = true;
    } else if (typeof opts.paragraphIndex === 'number') {
      moved = true;
    } else if (typeof opts.ratio === 'number') {
      moved = Math.abs(opts.ratio - origin.ratio) >= 0.02;
    } else if (typeof opts.page === 'number') {
      moved = opts.page !== origin.page;
    } else {
      moved = origin.page > 0 || origin.ratio >= 0.02;
    }
  }

  renderChapter(index, { ...opts, isJump: opts?.isJump ?? Boolean(opts?.recordJump) });
  setHudVisible(false);
  openPanel(null);

  if (moved && origin) {
    showJumpUndo(origin);
  }
}

function bindTopLevelEvents() {
  els.sheetBackdrop.addEventListener('click', () => openPanel(null));
  els.btnOpenSettings.addEventListener('click', () => openPanel('settings'));
  els.btnCloseSettings.addEventListener('click', () => openPanel(null));
  els.btnOpenToc.addEventListener('click', () => openPanel('toc'));
  els.btnCloseToc.addEventListener('click', () => openPanel(null));
  els.btnOpenBookshelf.addEventListener('click', () => openPanel('bookshelf'));
  els.btnCloseBookshelf.addEventListener('click', () => openPanel(null));

  els.btnPrevChapter.addEventListener('click', () => goToChapter(state.currentChapterIndex - 1));
  els.btnNextChapter.addEventListener('click', () => goToChapter(state.currentChapterIndex + 1));

  // 章内进度滑块拖动与跳转撤回
  const beginSliderTrack = () => {
    if (!sliderDragOrigin && state.currentBook) {
      sliderDragOrigin = captureReadingPosition();
    }
  };
  els.chapterProgressSlider.addEventListener('pointerdown', beginSliderTrack);
  els.chapterProgressSlider.addEventListener('keydown', beginSliderTrack);

  els.chapterProgressSlider.addEventListener('input', (e) => {
    if (!state.currentBook) return;
    beginSliderTrack();
    isDraggingProgressSlider = true;
    const rawVal = Number(e.target.value);
    if (isPaginatedMode()) {
      jumpToPage(rawVal, { skipPersist: true });
      els.hudProgressValue.textContent = `${state.currentPage + 1} / ${state.totalPages} 页`;
    } else {
      const ratio = Math.max(0, Math.min(1, rawVal / 1000));
      jumpToRatio(ratio, { skipPersist: true });
      els.hudProgressValue.textContent = `${Math.round(ratio * 100)}%`;
    }
  });

  els.chapterProgressSlider.addEventListener('change', () => {
    isDraggingProgressSlider = false;
    persistReadingProgress();
    if (sliderDragOrigin && state.currentBook) {
      const moved = isPaginatedMode()
        ? state.currentPage !== sliderDragOrigin.page
        : Math.abs(getCurrentProgressRatio() - sliderDragOrigin.ratio) >= 0.02;
      if (moved) showJumpUndo(sliderDragOrigin);
    }
    sliderDragOrigin = null;
    syncHudProgressSlider();
  });

  const resetUntouchedSliderOrigin = () => {
    if (!isDraggingProgressSlider) {
      sliderDragOrigin = null;
    }
  };
  els.chapterProgressSlider.addEventListener('pointerup', resetUntouchedSliderOrigin);
  els.chapterProgressSlider.addEventListener('blur', resetUntouchedSliderOrigin);

  els.btnUndoJump.addEventListener('click', (e) => {
    e.stopPropagation();
    restoreJumpUndo();
  });

  // 翻页模式切换
  els.pageModeRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill-btn');
    if (!btn) return;
    state.settings.pageMode = btn.dataset.pagemode;
    applySettings();
    const labels = {
      page: '已切换为仿真翻页（支持左右滑动与点击）',
      slide: '已切换为左右滑动（支持左右滑动与点击）',
      scroll: '已切换为上下滚动'
    };
    showToast(labels[state.settings.pageMode] || '已切换翻页方式');
  });

  // 音量键翻页开关（兼容电纸书键盘事件及未来 APK 原生壳桥接）
  els.volumeKeyRow?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill-btn');
    if (!btn) return;
    const nextEnabled = btn.dataset.volumekey === 'on';
    if (Boolean(state.settings.volumeKeyTurnPage) === nextEnabled) return;
    state.settings.volumeKeyTurnPage = nextEnabled;
    applySettings({ skipRelayout: true });
    showToast(
      nextEnabled
        ? '已开启音量键翻页（普通手机浏览器需套 APK 壳生效）'
        : '已关闭音量键翻页'
    );
  });

  // 主题切换
  els.themeSwatches.addEventListener('click', (e) => {
    const chip = e.target.closest('.theme-chip');
    if (!chip) return;
    state.settings.theme = chip.dataset.theme;
    applySettings();
  });

  // 字号调节
  const updateFontSize = (size) => {
    state.settings.fontSize = Math.max(14, Math.min(30, size));
    applySettings();
  };
  els.fontSizeSlider.addEventListener('input', (e) => updateFontSize(Number(e.target.value)));
  els.btnFontMinus.addEventListener('click', () => updateFontSize(state.settings.fontSize - 1));
  els.btnFontPlus.addEventListener('click', () => updateFontSize(state.settings.fontSize + 1));

  // 行高、段间距与左右页边距调节
  els.lineHeightSlider.addEventListener('input', (e) => {
    state.settings.lineHeight = Number(e.target.value);
    applySettings();
  });
  els.paragraphGapSlider.addEventListener('input', (e) => {
    state.settings.paragraphGap = Number(e.target.value);
    applySettings();
  });
  els.pagePaddingSlider.addEventListener('input', (e) => {
    state.settings.pagePaddingX = Number(e.target.value);
    applySettings();
  });

  // 字体切换
  els.fontFamilyRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill-btn');
    if (!btn) return;
    state.settings.fontFamily = btn.dataset.font;
    applySettings();
  });

  // 桌面端预览宽度切换
  document.querySelectorAll('.desktop-toolbar [data-width]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.previewMode = 'phone';
      state.settings.phoneWidth = Number(btn.dataset.width);
      applySettings();
    });
  });

  els.btnToggleFull.addEventListener('click', () => {
    state.settings.previewMode = state.settings.previewMode === 'full' ? 'phone' : 'full';
    applySettings();
  });
}

const BOOT_GUARD_KEY = 'mojuan_reader_opening_book_v1';

function readBootGuard() {
  try {
    return localStorage.getItem(BOOT_GUARD_KEY) || '';
  } catch {
    return '';
  }
}

function setBootGuard(bookId) {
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

function createSampleBookObject() {
  const parsed = parseNovelText(SAMPLE_BOOK_TEXT, SAMPLE_BOOK_TITLE);
  return {
    id: SAMPLE_BOOK_ID,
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
}

function scheduleClearBootGuard(expectedBookId) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (readBootGuard() === expectedBookId) {
        setBootGuard('');
      }
    });
  });
}

async function init() {
  initPaginator({
    onGoToChapter: goToChapter,
    onUpdateBookmarkIndicator: updateBookmarkIndicator,
    onSyncHudProgress: syncHudProgressSlider,
    onOpenPanel: openPanel,
    onSetHudVisible: setHudVisible
  });

  initTocDrawer({
    onGoToChapter: goToChapter,
    onRenderChapter: renderChapter,
    onOpenPanel: openPanel,
    onSetHudVisible: setHudVisible,
    onInvalidatePrevChapterCache: invalidatePrevChapterCache,
    onClearJumpUndo: clearJumpUndo
  });

  initBookshelf({
    onRenderChapter: renderChapter,
    onOpenPanel: openPanel,
    onSetHudVisible: setHudVisible,
    onInvalidatePrevChapterCache: invalidatePrevChapterCache,
    onClearJumpUndo: clearJumpUndo,
    onBookActivated: resetFullSearchState
  });

  initAnnotations({
    onGoToChapter: goToChapter,
    onOpenPanel: openPanel,
    onSetHudVisible: setHudVisible,
    onInvalidatePrevChapterCache: invalidatePrevChapterCache,
    onRecalcPagination: recalcPagination
  });

  initAiPanel({
    onOpenPanel: openPanel
  });

  initReadingStats({
    onStatsUpdated: () => {
      if (state.activePanel === 'bookshelf') {
        renderBookshelfStats();
      }
    }
  });

  initBackup({
    onApplySettings: applySettings,
    onRenderChapter: renderChapter,
    onRefreshBookshelf: () => {
      if (state.activePanel === 'bookshelf') {
        renderBookshelf();
      } else {
        renderBookshelfStats();
      }
    },
    onRefreshAnnotations: () => {
      updateBookmarkIndicator();
      updateNoteCount();
    }
  });

  applySettings({ skipRelayout: true });
  bindTopLevelEvents();

  // 注册 PWA Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  let recoveredFromCrash = false;
  let storageFallback = false;

  try {
    // 初始化内置示例小说（仅检测 book_meta，避免每次启动全量读取示例正文）
    const sampleMeta = await getBookMeta(SAMPLE_BOOK_ID);
    if (!sampleMeta) {
      await saveBook(createSampleBookObject(), { preNormalized: true });
    }

    let targetId = state.settings.currentBookId || DEFAULT_SETTINGS.currentBookId;
    const crashedBookId = readBootGuard();
    if (crashedBookId && crashedBookId === targetId && targetId !== SAMPLE_BOOK_ID) {
      // 上次打开该书时页面异常卡死或闪退，自动跳过以防陷入无限加载死循环
      recoveredFromCrash = true;
      targetId = SAMPLE_BOOK_ID;
      state.settings.currentBookId = SAMPLE_BOOK_ID;
      saveSettings(state.settings);
      setBootGuard('');
    }

    let opened = false;
    if (targetId !== SAMPLE_BOOK_ID) {
      setBootGuard(targetId);
      try {
        opened = await openBookById(targetId);
      } catch (openErr) {
        console.error('打开上次阅读书籍失败，回退示例书:', openErr);
        opened = false;
      }
      if (opened) {
        scheduleClearBootGuard(targetId);
      } else {
        setBootGuard('');
        recoveredFromCrash = true;
      }
    }

    if (!opened) {
      const sampleOpened = await openBookById(SAMPLE_BOOK_ID);
      if (!sampleOpened) {
        activateLoadedBook(createSampleBookObject());
      }
    }
  } catch (initErr) {
    console.error('本地存储初始化失败，已降级为内存示例模式:', initErr);
    setBootGuard('');
    storageFallback = true;
    activateLoadedBook(createSampleBookObject());
  }

  if (storageFallback) {
    showToast('本地存储异常，已临时加载示例书（可尝试清理浏览器缓存）');
  } else if (recoveredFromCrash) {
    showToast('上次打开书籍时发生异常，已自动恢复（可在书架删除问题书籍）');
  }
}

init();
