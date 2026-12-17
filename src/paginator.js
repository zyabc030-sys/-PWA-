import {
  applyParagraphHighlightStyle,
  closeParagraphMenu,
  getChapterNotesMap,
  isParagraphMenuOpen,
  openParagraphMenu
} from './annotations.js';
import {
  getChapterRemainingEta,
  markReadingActivity,
  syncReadingPosition
} from './readingStats.js';
import {
  FLIP_DURATION_MS,
  LONG_PRESS_DURATION_MS,
  els,
  getCurrentProgressRatio,
  isPaginatedMode,
  persistReadingProgress,
  showToast,
  state
} from './state.js';

let hooks = {
  onGoToChapter: () => {},
  onUpdateBookmarkIndicator: () => {},
  onSyncHudProgress: () => {},
  onOpenPanel: () => {},
  onSetHudVisible: () => {}
};

let activeFlip = null;
let prevChapterCache = null;
let nextChapterCache = null;
let warmupTimer = null;
let warmupIdleId = null;

export function invalidatePrevChapterCache() {
  prevChapterCache = null;
  nextChapterCache = null;
  if (warmupTimer) {
    clearTimeout(warmupTimer);
    warmupTimer = null;
  }
  if (warmupIdleId && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(warmupIdleId);
    warmupIdleId = null;
  }
  if (els.pageOffscreenStage) {
    els.pageOffscreenStage.innerHTML = '';
  }
}

function getPaginationLayoutKey(chapterIndex) {
  const book = state.currentBook;
  if (!book) return '';
  const vw = els.readerViewport.clientWidth;
  const vh = els.readerViewport.clientHeight;
  const s = state.settings;
  return `${book.id}:${book._contentVersion || 0}:${chapterIndex}:${vw}x${vh}:${s.fontSize}:${s.lineHeight}:${s.paragraphGap}:${s.pagePaddingX}:${s.fontFamily}`;
}

function buildChapterContentFragment(book, safeIndex) {
  const chapter = book.chapters[safeIndex];
  const paragraphs = (chapter?.content || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const frag = document.createDocumentFragment();
  const h1 = document.createElement('h1');
  h1.className = 'chapter-heading';
  h1.textContent = chapter?.title || `第 ${safeIndex + 1} 章`;
  frag.appendChild(h1);

  const notesMap = getChapterNotesMap(book, safeIndex);
  for (let i = 0; i < paragraphs.length; i += 1) {
    const p = document.createElement('p');
    p.className = 'chapter-paragraph';
    p.dataset.paraIndex = String(i);
    p.textContent = paragraphs[i];
    const noteItem = notesMap.get(i);
    if (noteItem) {
      applyParagraphHighlightStyle(p, noteItem);
    }
    frag.appendChild(p);
  }

  const endActions = document.createElement('div');
  endActions.className = 'chapter-end-actions';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'btn';
  prevBtn.textContent = '上一章';
  prevBtn.disabled = safeIndex <= 0;
  prevBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    hooks.onGoToChapter(safeIndex - 1);
  });

  const nextBtn = document.createElement('button');
  nextBtn.className = 'btn btn-primary';
  nextBtn.textContent = safeIndex >= book.chapters.length - 1 ? '已读完本章' : '下一章';
  nextBtn.disabled = safeIndex >= book.chapters.length - 1;
  nextBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    hooks.onGoToChapter(safeIndex + 1);
  });

  endActions.appendChild(prevBtn);
  endActions.appendChild(nextBtn);
  frag.appendChild(endActions);
  return frag;
}

/**
 * 使用离屏容器计算相邻章节（上一章末页或下一章首页）的排版快照，
 * 避免跨章拖拽翻页中途拆建主 readerArticle 导致移动端 TouchEvent 目标节点脱离 DOM 断流
 */
function buildOffscreenChapterSnapshot(targetChapterIndex, align = 'last') {
  const book = state.currentBook;
  if (!book || targetChapterIndex < 0 || targetChapterIndex >= book.chapters.length) return null;

  const viewportWidth = els.readerViewport.clientWidth;
  if (viewportWidth <= 0) return null;

  const key = getPaginationLayoutKey(targetChapterIndex);
  const padX = Number(state.settings.pagePaddingX) || 22;
  const pageGap = padX * 2;
  const colWidth = Math.max(200, viewportWidth - padX * 2);
  const pageStep = colWidth + pageGap;

  els.readerApp.style.setProperty('--page-col-width', `${colWidth}px`);
  els.readerApp.style.setProperty('--page-col-gap', `${pageGap}px`);

  const offscreenArticle = document.createElement('article');
  offscreenArticle.className = 'reader-article';
  offscreenArticle.style.setProperty('--page-col-width', `${colWidth}px`);
  offscreenArticle.style.setProperty('--page-col-gap', `${pageGap}px`);
  offscreenArticle.appendChild(buildChapterContentFragment(book, targetChapterIndex));

  els.pageOffscreenStage.innerHTML = '';
  els.pageOffscreenStage.appendChild(offscreenArticle);

  const scrollWidth = offscreenArticle.scrollWidth;
  const totalPages = Math.max(1, Math.round((scrollWidth + pageGap) / pageStep));
  const lastPage = totalPages - 1;
  const targetPage = align === 'first' ? 0 : lastPage;
  offscreenArticle.style.transform = `translate3d(${-(targetPage * pageStep)}px, 0, 0)`;

  els.pageOffscreenStage.innerHTML = '';

  return {
    key,
    chapterIndex: targetChapterIndex,
    totalPages,
    lastPage,
    targetPage,
    pageStep,
    colWidth,
    pageGap,
    articleNode: offscreenArticle
  };
}

function ensurePrevChapterSnapshot(targetChapterIndex) {
  const book = state.currentBook;
  if (!book || targetChapterIndex < 0 || targetChapterIndex >= book.chapters.length) return null;
  const key = getPaginationLayoutKey(targetChapterIndex);
  if (prevChapterCache && prevChapterCache.key === key) {
    return prevChapterCache;
  }
  const snap = buildOffscreenChapterSnapshot(targetChapterIndex, 'last');
  if (snap) prevChapterCache = snap;
  return snap;
}

function ensureNextChapterSnapshot(targetChapterIndex) {
  const book = state.currentBook;
  if (!book || targetChapterIndex < 0 || targetChapterIndex >= book.chapters.length) return null;
  const key = getPaginationLayoutKey(targetChapterIndex);
  if (nextChapterCache && nextChapterCache.key === key) {
    return nextChapterCache;
  }
  const snap = buildOffscreenChapterSnapshot(targetChapterIndex, 'first');
  if (snap) nextChapterCache = snap;
  return snap;
}

function scheduleAdjacentChapterWarmup() {
  if (!isPaginatedMode() || !state.currentBook) return;
  const book = state.currentBook;
  const prevIdx = state.currentChapterIndex - 1;
  const nextIdx = state.currentChapterIndex + 1;

  const wantPrev = prevIdx >= 0 && state.currentPage <= 2 &&
    (!prevChapterCache || prevChapterCache.key !== getPaginationLayoutKey(prevIdx));
  const wantNext = nextIdx < book.chapters.length && state.currentPage >= state.totalPages - 3 &&
    (!nextChapterCache || nextChapterCache.key !== getPaginationLayoutKey(nextIdx));

  if (!wantPrev && !wantNext) return;

  if (warmupTimer) clearTimeout(warmupTimer);
  if (warmupIdleId && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(warmupIdleId);
    warmupIdleId = null;
  }

  const originChapter = state.currentChapterIndex;
  const runWarmup = () => {
    warmupTimer = null;
    warmupIdleId = null;
    if (
      !isPaginatedMode() ||
      !state.currentBook ||
      state.currentChapterIndex !== originChapter ||
      activeFlip
    ) {
      return;
    }
    if (wantNext) ensureNextChapterSnapshot(nextIdx);
    if (wantPrev) ensurePrevChapterSnapshot(prevIdx);
  };

  if (typeof requestIdleCallback === 'function') {
    warmupIdleId = requestIdleCallback(runWarmup, { timeout: 280 });
  } else {
    warmupTimer = setTimeout(runWarmup, 80);
  }
}

export function updateStatusBar() {
  const book = state.currentBook;
  if (!book) return;
  const chapter = book.chapters[state.currentChapterIndex];
  if (!chapter) return;

  els.statusChapterName.textContent = chapter.title;
  if (isPaginatedMode()) {
    els.statusProgress.textContent = `${state.currentPage + 1}/${state.totalPages} 页 · ${state.currentChapterIndex + 1}/${book.chapters.length} 章`;
  } else {
    const maxScroll = els.readerViewport.scrollHeight - els.readerViewport.clientHeight;
    const pct = maxScroll <= 2 ? 100 : Math.round(getCurrentProgressRatio() * 100);
    els.statusProgress.textContent = `${pct}% · 第 ${state.currentChapterIndex + 1}/${book.chapters.length} 章`;
  }
  if (els.statusEta) {
    const eta = getChapterRemainingEta(book, state.currentChapterIndex, {
      pageMode: state.settings.pageMode,
      currentPage: state.currentPage,
      totalPages: state.totalPages,
      ratio: getCurrentProgressRatio()
    });
    els.statusEta.textContent = eta.labelShort ? `· ${eta.labelShort}` : '';
    els.statusEta.title = eta.labelLong || '';
  }
  hooks.onUpdateBookmarkIndicator();
  hooks.onSyncHudProgress();
}

export function jumpToPage(targetPage, { skipPersist = false } = {}) {
  if (!isPaginatedMode() || !state.currentBook) return;
  finishActiveFlip();
  const safePage = Math.max(0, Math.min(Math.round(targetPage), Math.max(0, state.totalPages - 1)));
  state.currentPage = safePage;
  applyPageTransform(0);
  updateStatusBar();
  syncReadingPosition({ isJump: true });
  if (!skipPersist) persistReadingProgress();
  scheduleAdjacentChapterWarmup();
}

let flashParaTimer = null;
function flashParagraph(paraEl) {
  if (!paraEl) return;
  clearTimeout(flashParaTimer);
  els.readerArticle.querySelectorAll('.para-jump-flash').forEach((n) => n.classList.remove('para-jump-flash'));
  paraEl.classList.add('para-jump-flash');
  flashParaTimer = setTimeout(() => {
    paraEl.classList.remove('para-jump-flash');
  }, 1600);
}

export function jumpToParagraph(paragraphIndex, { skipPersist = false, flash = true } = {}) {
  if (!state.currentBook || typeof paragraphIndex !== 'number') return false;
  const p = els.readerArticle.querySelector(`.chapter-paragraph[data-para-index="${paragraphIndex}"]`);
  if (!p) return false;

  if (isPaginatedMode()) {
    finishActiveFlip();
    const articleRect = els.readerArticle.getBoundingClientRect();
    const pRect = p.getBoundingClientRect();
    const relLeft = pRect.left - articleRect.left;
    const step = Math.max(1, state.pageStep);
    const targetPage = Math.max(0, Math.min(state.totalPages - 1, Math.floor((relLeft + 8) / step)));
    state.currentPage = targetPage;
    applyPageTransform(0);
    updateStatusBar();
    if (!skipPersist) persistReadingProgress();
    scheduleAdjacentChapterWarmup();
  } else {
    const viewportRect = els.readerViewport.getBoundingClientRect();
    const pRect = p.getBoundingClientRect();
    const targetTop = els.readerViewport.scrollTop + (pRect.top - viewportRect.top) - Math.round(viewportRect.height * 0.22);
    els.readerViewport.scrollTop = Math.max(0, targetTop);
    updateStatusBar();
    if (!skipPersist) persistReadingProgress();
  }

  if (flash) flashParagraph(p);
  syncReadingPosition({ isJump: true });
  return true;
}

export function jumpToRatio(targetRatio, { skipPersist = false } = {}) {
  if (!state.currentBook) return;
  const clamped = Math.max(0, Math.min(1, Number(targetRatio) || 0));
  if (isPaginatedMode()) {
    const page = Math.round(clamped * Math.max(0, state.totalPages - 1));
    jumpToPage(page, { skipPersist });
    return;
  }
  const maxScroll = Math.max(0, els.readerViewport.scrollHeight - els.readerViewport.clientHeight);
  els.readerViewport.scrollTop = Math.round(clamped * maxScroll);
  updateStatusBar();
  syncReadingPosition({ isJump: true });
  if (!skipPersist) persistReadingProgress();
}

function applyPageTransform(dragOffsetPx = 0) {
  const x = -(state.currentPage * state.pageStep) + dragOffsetPx;
  els.readerArticle.style.transform = `translate3d(${x}px, 0, 0)`;
}

function finishActiveFlip() {
  if (!activeFlip) return;
  clearTimeout(activeFlip.timer);
  if (activeFlip.onFinish) activeFlip.onFinish();
  els.pageFlipLayer.innerHTML = '';
  activeFlip = null;
}

function createFlipSheetFromArticleNode(
  sourceArticle,
  pageOverride = null,
  stepOverride = null,
  { isSlide = false, isUnder = false } = {}
) {
  const sheet = document.createElement('div');
  sheet.className = isSlide
    ? 'page-flip-sheet is-slide'
    : (isUnder ? 'page-flip-sheet is-under' : 'page-flip-sheet');
  const clone = sourceArticle.cloneNode(true);
  clone.removeAttribute('id');
  if (typeof pageOverride === 'number') {
    const step = stepOverride || state.pageStep;
    clone.style.transform = `translate3d(${-(pageOverride * step)}px, 0, 0)`;
  }
  sheet.appendChild(clone);
  return sheet;
}

function hasPageInDirection(delta) {
  const book = state.currentBook;
  if (!book) return false;
  if (delta > 0) {
    return state.currentPage < state.totalPages - 1 || state.currentChapterIndex < book.chapters.length - 1;
  }
  return state.currentPage > 0 || state.currentChapterIndex > 0;
}

/**
 * 准备一次翻页过渡（支持仿真覆盖掀页与左右平移滑动，可由点击或手指拖拽触发）
 * 拖拽全程只操作 pageFlipLayer 中的克隆层与离屏快照，绝不拆建主 readerArticle，
 * 从而保证移动端 TouchEvent 的初始 target 节点始终留在 DOM 树内不断流。
 */
function beginCoverFlip(direction) {
  closeParagraphMenu();
  finishActiveFlip();
  const book = state.currentBook;
  if (!book) return null;

  const style = state.settings.pageMode === 'slide' ? 'slide' : 'cover';
  const originChapter = state.currentChapterIndex;
  const originPage = state.currentPage;
  const width = Math.max(1, els.readerViewport.clientWidth);

  if (direction === 'next') {
    if (!hasPageInDirection(1)) return null;

    const currentSheet = createFlipSheetFromArticleNode(els.readerArticle, null, null, {
      isSlide: style === 'slide'
    });

    let targetChapter = originChapter;
    let targetPage = originPage + 1;
    let nextSheet = null;
    let originLastPageClone = null;

    if (originPage < state.totalPages - 1) {
      nextSheet = createFlipSheetFromArticleNode(els.readerArticle, targetPage, state.pageStep, {
        isSlide: style === 'slide',
        isUnder: style !== 'slide'
      });
    } else {
      targetChapter = originChapter + 1;
      const snap = ensureNextChapterSnapshot(targetChapter);
      if (!snap) return null;
      targetPage = 0;
      originLastPageClone = currentSheet.firstElementChild?.cloneNode(true) || null;
      nextSheet = createFlipSheetFromArticleNode(snap.articleNode, null, null, {
        isSlide: style === 'slide',
        isUnder: style !== 'slide'
      });
    }

    let motionEl = currentSheet;
    els.pageFlipLayer.innerHTML = '';
    if (style === 'slide') {
      const track = document.createElement('div');
      track.className = 'page-slide-track';
      currentSheet.style.transform = 'translate3d(0, 0, 0)';
      nextSheet.style.transform = 'translate3d(100%, 0, 0)';
      track.appendChild(currentSheet);
      track.appendChild(nextSheet);
      track.style.transform = 'translate3d(0px, 0, 0)';
      els.pageFlipLayer.appendChild(track);
      motionEl = track;
    } else {
      nextSheet.style.transform = 'translate3d(0px, 0, 0)';
      currentSheet.style.transform = 'translate3d(0px, 0, 0)';
      els.pageFlipLayer.appendChild(nextSheet);
      els.pageFlipLayer.appendChild(currentSheet);
    }

    const flip = {
      style,
      direction: 'next',
      sheet: motionEl,
      originChapter,
      originPage,
      targetChapter,
      targetPage,
      originLastPageClone,
      timer: null,
      onFinish: null
    };
    activeFlip = flip;
    return flip;
  }

  // direction === 'prev'
  if (!hasPageInDirection(-1)) return null;

  let targetChapter = originChapter;
  let targetPage = originPage - 1;
  let prevSheet = null;

  if (originPage > 0) {
    prevSheet = createFlipSheetFromArticleNode(els.readerArticle, targetPage, state.pageStep, {
      isSlide: style === 'slide'
    });
  } else {
    targetChapter = originChapter - 1;
    const snap = ensurePrevChapterSnapshot(targetChapter);
    if (!snap) return null;
    targetPage = snap.lastPage;
    prevSheet = createFlipSheetFromArticleNode(snap.articleNode, null, null, {
      isSlide: style === 'slide'
    });
  }

  const currentSheet = createFlipSheetFromArticleNode(els.readerArticle, null, null, {
    isSlide: style === 'slide',
    isUnder: style !== 'slide'
  });

  let motionEl = prevSheet;
  els.pageFlipLayer.innerHTML = '';
  if (style === 'slide') {
    const track = document.createElement('div');
    track.className = 'page-slide-track';
    prevSheet.style.transform = 'translate3d(-100%, 0, 0)';
    currentSheet.style.transform = 'translate3d(0, 0, 0)';
    track.appendChild(prevSheet);
    track.appendChild(currentSheet);
    track.style.transform = 'translate3d(0px, 0, 0)';
    els.pageFlipLayer.appendChild(track);
    motionEl = track;
  } else {
    currentSheet.style.transform = 'translate3d(0px, 0, 0)';
    prevSheet.style.transform = `translate3d(${-width * 1.08}px, 0, 0)`;
    els.pageFlipLayer.appendChild(currentSheet);
    els.pageFlipLayer.appendChild(prevSheet);
  }

  const flip = {
    style,
    direction: 'prev',
    sheet: motionEl,
    originChapter,
    originPage,
    targetChapter,
    targetPage,
    originLastPageClone: null,
    timer: null,
    onFinish: null
  };
  activeFlip = flip;
  return flip;
}

function adoptCachedChapter(targetChapter, targetPage, cacheCandidate) {
  const book = state.currentBook;
  if (!book) return;
  const expectedKey = getPaginationLayoutKey(targetChapter);
  if (cacheCandidate && cacheCandidate.key === expectedKey) {
    const snap = cacheCandidate;
    state.currentChapterIndex = targetChapter;
    state.totalPages = snap.totalPages;
    state.pageStep = snap.pageStep;
    state.currentPage = Math.max(0, Math.min(targetPage, snap.totalPages - 1));

    els.hudBookTitle.textContent = book.title;
    els.btnPrevChapter.disabled = targetChapter <= 0;
    els.btnNextChapter.disabled = targetChapter >= book.chapters.length - 1;
    els.readerArticle.style.setProperty('--page-col-width', `${snap.colWidth}px`);
    els.readerArticle.style.setProperty('--page-col-gap', `${snap.pageGap}px`);

    els.readerArticle.replaceChildren(buildChapterContentFragment(book, targetChapter));
    applyPageTransform(0);
    updateStatusBar();
    persistReadingProgress();
    syncReadingPosition({ isJump: false });
    scheduleAdjacentChapterWarmup();
    return;
  }

  renderChapter(targetChapter, { page: targetPage, sync: true, isJump: false });
}

function commitFlipTarget(flip) {
  const { direction, originChapter, originPage, targetChapter, targetPage, originLastPageClone } = flip;

  if (direction === 'next' && targetChapter !== originChapter && originLastPageClone) {
    const padX = Number(state.settings.pagePaddingX) || 22;
    const pageGap = padX * 2;
    const colWidth = Math.max(200, els.readerViewport.clientWidth - padX * 2);
    prevChapterCache = {
      key: getPaginationLayoutKey(originChapter),
      chapterIndex: originChapter,
      totalPages: state.totalPages,
      lastPage: originPage,
      targetPage: originPage,
      pageStep: state.pageStep,
      colWidth,
      pageGap,
      articleNode: originLastPageClone
    };
  }

  markReadingActivity();

  if (targetChapter !== originChapter) {
    const cacheCandidate = direction === 'next' ? nextChapterCache : prevChapterCache;
    adoptCachedChapter(targetChapter, targetPage, cacheCandidate);
  } else {
    state.currentPage = targetPage;
    applyPageTransform(0);
    updateStatusBar();
    persistReadingProgress();
    syncReadingPosition({ isJump: false });
    scheduleAdjacentChapterWarmup();
  }
}

function settleCoverFlip(flip, commit) {
  if (!flip) return;
  const { style, sheet, direction } = flip;
  const width = Math.max(1, els.readerViewport.clientWidth);
  const isSlide = style === 'slide';

  sheet.classList.remove('is-dragging');
  // 强制回流使过渡动画从当前拖拽位置顺滑启动
  void sheet.offsetWidth;

  if (direction === 'next') {
    sheet.style.transform = commit
      ? `translate3d(${isSlide ? -width : -width * 1.08}px, 0, 0)`
      : 'translate3d(0px, 0, 0)';
  } else {
    sheet.style.transform = commit
      ? (isSlide ? `translate3d(${width}px, 0, 0)` : 'translate3d(0px, 0, 0)')
      : (isSlide ? 'translate3d(0px, 0, 0)' : `translate3d(${-width * 1.08}px, 0, 0)`);
  }

  // 松手或点击提交时，pageFlipLayer 已全屏不透明覆盖视口，此时立即在底层同步目标章节/页码，
  // 即使动画中途用户再次快速连滑，新一次 touchstart 命中的也已是最新章节节点
  if (commit) {
    commitFlipTarget(flip);
  }
  flip.onFinish = null;

  flip.timer = setTimeout(() => {
    if (activeFlip === flip) {
      finishActiveFlip();
    }
  }, FLIP_DURATION_MS);
}

export function recalcPagination(targetRatio = null, targetPage = null, skipPersist = false) {
  if (!isPaginatedMode() || !state.currentBook) return;

  const viewportWidth = els.readerViewport.clientWidth;
  if (viewportWidth <= 0) {
    updateStatusBar();
    return;
  }

  const padX = Number(state.settings.pagePaddingX) || 22;
  const pageGap = padX * 2;
  const colWidth = Math.max(200, viewportWidth - padX * 2);
  state.pageStep = colWidth + pageGap;

  els.readerApp.style.setProperty('--page-col-width', `${colWidth}px`);
  els.readerApp.style.setProperty('--page-col-gap', `${pageGap}px`);
  els.readerArticle.style.setProperty('--page-col-width', `${colWidth}px`);
  els.readerArticle.style.setProperty('--page-col-gap', `${pageGap}px`);

  const scrollWidth = els.readerArticle.scrollWidth;
  const totalPages = Math.max(1, Math.round((scrollWidth + pageGap) / state.pageStep));
  state.totalPages = totalPages;

  if (targetPage === -1) {
    state.currentPage = totalPages - 1;
  } else if (typeof targetPage === 'number') {
    state.currentPage = Math.max(0, Math.min(targetPage, totalPages - 1));
  } else if (typeof targetRatio === 'number') {
    state.currentPage = Math.max(0, Math.min(Math.round(targetRatio * (totalPages - 1)), totalPages - 1));
  } else {
    state.currentPage = Math.max(0, Math.min(state.currentPage, totalPages - 1));
  }

  applyPageTransform(0);
  updateStatusBar();
  if (!skipPersist) persistReadingProgress();
  scheduleAdjacentChapterWarmup();
}

export function turnPage(delta) {
  if (delta > 0) {
    if (!hasPageInDirection(1)) {
      showToast('已是全书最后一页');
      return;
    }
    const flip = beginCoverFlip('next');
    settleCoverFlip(flip, true);
  } else if (delta < 0) {
    if (!hasPageInDirection(-1)) {
      showToast('已是全书第一页');
      return;
    }
    const flip = beginCoverFlip('prev');
    settleCoverFlip(flip, true);
  }
}

export function renderChapter(chapterIndex, opts = {}) {
  const book = state.currentBook;
  if (!book || !book.chapters.length) return;

  closeParagraphMenu();
  if (!opts.sync) finishActiveFlip();

  const safeIndex = Math.max(0, Math.min(chapterIndex, book.chapters.length - 1));
  state.currentChapterIndex = safeIndex;

  els.hudBookTitle.textContent = book.title;
  els.statusChapterName.textContent = book.chapters[safeIndex]?.title || `第 ${safeIndex + 1} 章`;
  els.btnPrevChapter.disabled = safeIndex <= 0;
  els.btnNextChapter.disabled = safeIndex >= book.chapters.length - 1;

  const frag = buildChapterContentFragment(book, safeIndex);
  els.readerArticle.innerHTML = '';
  els.readerArticle.appendChild(frag);
  els.readerArticle.style.transform = '';

  const hasParaTarget = typeof opts.paragraphIndex === 'number' && !Number.isNaN(opts.paragraphIndex);

  if (isPaginatedMode()) {
    els.readerViewport.scrollTop = 0;
    els.readerViewport.scrollLeft = 0;
    state.currentPage = 0;
    const ratioArg = typeof opts.ratio === 'number' ? opts.ratio : null;
    const pageArg = typeof opts.page === 'number' ? opts.page : (ratioArg !== null ? null : 0);
    const finalizePaginated = () => {
      recalcPagination(ratioArg, pageArg, Boolean(opts.skipPersist) || hasParaTarget);
      if (hasParaTarget) {
        const located = jumpToParagraph(opts.paragraphIndex, {
          skipPersist: Boolean(opts.skipPersist),
          flash: opts.flash !== false
        });
        if (!located && !opts.skipPersist) {
          persistReadingProgress();
        }
      } else if (!opts.skipStats) {
        syncReadingPosition({ isJump: Boolean(opts.isJump) });
      }
    };
    if (opts.sync) {
      finalizePaginated();
    } else {
      requestAnimationFrame(finalizePaginated);
    }
  } else {
    if (hasParaTarget) {
      requestAnimationFrame(() => {
        const located = jumpToParagraph(opts.paragraphIndex, {
          skipPersist: Boolean(opts.skipPersist),
          flash: opts.flash !== false
        });
        if (!located) {
          if (typeof opts.ratio === 'number') {
            const maxScroll = Math.max(0, els.readerViewport.scrollHeight - els.readerViewport.clientHeight);
            els.readerViewport.scrollTop = Math.round(opts.ratio * maxScroll);
          } else {
            els.readerViewport.scrollTop = opts.scrollTop || 0;
          }
          updateStatusBar();
          if (!opts.skipPersist) persistReadingProgress();
        }
      });
    } else if (typeof opts.ratio === 'number') {
      requestAnimationFrame(() => {
        const maxScroll = Math.max(0, els.readerViewport.scrollHeight - els.readerViewport.clientHeight);
        els.readerViewport.scrollTop = Math.round(opts.ratio * maxScroll);
        updateStatusBar();
        if (!opts.skipStats) syncReadingPosition({ isJump: Boolean(opts.isJump) });
        if (!opts.skipPersist) persistReadingProgress();
      });
    } else {
      els.readerViewport.scrollTop = opts.scrollTop || 0;
      updateStatusBar();
      requestAnimationFrame(() => {
        updateStatusBar();
        if (!opts.skipStats) syncReadingPosition({ isJump: Boolean(opts.isJump) });
        if (!opts.skipPersist) persistReadingProgress();
      });
    }
  }
}

function bindViewportGestures() {
  let pointerId = null;
  let activeTouchId = null;
  let activeTouchTarget = null;
  let didPreventTouchMove = false;
  let maxTouchMoveDist = 0;
  let startX = 0;
  let startY = 0;
  let deltaX = 0;
  let isHorizontalDrag = false;
  let startTime = 0;
  let dragFlip = null;
  let dragDir = null;
  let lastDragEnd = 0;
  let lastLongPressEnd = 0;
  let lastSyntheticTapTime = 0;
  let hadSelectionOnDown = false;
  let menuWasOpenOnDown = false;
  let paraPress = null; // { pointerId, paraEl, startX, startY, timer }

  let lastHandledTouchMoveEvent = null;
  let lastHandledTouchEndEvent = null;
  let lastHandledTouchCancelEvent = null;

  const hasActiveTextSelection = () => {
    const sel = window.getSelection();
    return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
  };

  const clearParaPress = () => {
    if (paraPress?.timer) {
      clearTimeout(paraPress.timer);
    }
    paraPress = null;
  };

  function detachTouchTargetListeners() {
    if (!activeTouchTarget) return;
    activeTouchTarget.removeEventListener('touchmove', onTouchMove);
    activeTouchTarget.removeEventListener('touchend', onTouchEnd);
    activeTouchTarget.removeEventListener('touchcancel', onTouchCancel);
    activeTouchTarget = null;
  }

  const resetDrag = () => {
    if (pointerId !== null && typeof pointerId === 'number') {
      try {
        if (els.readerViewport.hasPointerCapture(pointerId)) {
          els.readerViewport.releasePointerCapture(pointerId);
        }
      } catch {
        // 忽略已释放的 pointerId
      }
    }
    els.readerViewport.classList.remove('is-touch-dragging');
    pointerId = null;
    activeTouchId = null;
    didPreventTouchMove = false;
    maxTouchMoveDist = 0;
    isHorizontalDrag = false;
    deltaX = 0;
    dragDir = null;
    dragFlip = null;
    if (!paraPress) {
      detachTouchTargetListeners();
    }
  };

  els.readerViewport.addEventListener('dragstart', (e) => {
    if (isPaginatedMode()) e.preventDefault();
  });

  els.readerViewport.addEventListener('contextmenu', (e) => {
    if (
      isPaginatedMode() &&
      (paraPress || isParagraphMenuOpen() || Date.now() - lastLongPressEnd < 800)
    ) {
      e.preventDefault();
    }
  });

  // 桌面端鼠标划词产生选区时让出翻页手势；触屏翻页模式下忽略意外选区抢断
  document.addEventListener('selectionchange', () => {
    if (hasActiveTextSelection()) {
      const isTouchSession = typeof pointerId === 'string' && pointerId.startsWith('touch:');
      if (isTouchSession && isPaginatedMode()) {
        window.getSelection()?.removeAllRanges();
        return;
      }
      clearParaPress();
      if (pointerId !== null && !isHorizontalDrag) {
        resetDrag();
      }
    }
  });

  const beginGesture = (id, clientX, clientY, target, { isTouch = false } = {}) => {
    markReadingActivity();
    hadSelectionOnDown = hasActiveTextSelection();

    // 移动端触屏翻页模式下若有残留选区，自动清理以免阻塞滑动翻页
    if (isTouch && isPaginatedMode() && hadSelectionOnDown) {
      window.getSelection()?.removeAllRanges();
      hadSelectionOnDown = false;
    }

    if (isParagraphMenuOpen()) {
      menuWasOpenOnDown = true;
      closeParagraphMenu();
      return;
    }
    menuWasOpenOnDown = false;
    if (state.activePanel) return;

    // 段落长按手势识别（450ms 无明显位移）：同时兼容触屏与桌面端模拟器预览
    const targetPara = !hadSelectionOnDown ? target?.closest?.('.chapter-paragraph') : null;
    clearParaPress();
    if (targetPara) {
      const timer = setTimeout(() => {
        if (!paraPress || paraPress.pointerId !== id) return;
        paraPress = null;
        if (isHorizontalDrag || state.activePanel || (!isTouch && hasActiveTextSelection())) return;
        resetDrag();
        window.getSelection()?.removeAllRanges();
        lastLongPressEnd = Date.now();
        openParagraphMenu(targetPara, { clientX, clientY });
      }, LONG_PRESS_DURATION_MS);
      paraPress = { pointerId: id, paraEl: targetPara, startX: clientX, startY: clientY, timer };
    }

    if (!isPaginatedMode()) return;

    // 桌面端若已有文本选区，允许拖拽选区手柄或点击取消选区，不触发翻页拖拽
    if (hadSelectionOnDown) {
      if (pointerId !== null) resetDrag();
      return;
    }

    // 桌面鼠标在正文区域按下时保留原生划词选择能力（单击翻页仍由 click 分栏完成）
    if (!isTouch && target?.closest?.('.chapter-paragraph, .chapter-heading')) {
      return;
    }

    // 若上次手势异常残留，先重置
    if (pointerId !== null) finishGesture(pointerId);

    pointerId = id;
    didPreventTouchMove = false;
    maxTouchMoveDist = 0;
    startX = clientX;
    startY = clientY;
    deltaX = 0;
    isHorizontalDrag = false;
    dragDir = null;
    dragFlip = null;
    startTime = Date.now();
  };

  const finishGesture = (id = null, { cancelled = false } = {}) => {
    if (id === null || paraPress?.pointerId === id) {
      clearParaPress();
    }
    if (pointerId === null) {
      if (!paraPress) detachTouchTargetListeners();
      return;
    }
    if (id !== null && id !== pointerId) return;

    const wasDrag = isHorizontalDrag;
    const finalDx = deltaX;
    const elapsed = Date.now() - startTime;
    const currentFlip = dragFlip;
    const currentDir = dragDir;
    resetDrag();

    if (!wasDrag) return;
    lastDragEnd = Date.now();

    if (!currentFlip) {
      applyPageTransform(0);
      if (!cancelled) {
        const isQuickEdgeSwipe = Math.abs(finalDx) > 16 && elapsed < 260;
        if (finalDx > 36 || (finalDx > 16 && isQuickEdgeSwipe)) showToast('已是全书第一页');
        if (finalDx < -36 || (finalDx < -16 && isQuickEdgeSwipe)) showToast('已是全书最后一页');
      }
      return;
    }

    if (cancelled) {
      settleCoverFlip(currentFlip, false);
      return;
    }

    const threshold = Math.min(85, els.readerViewport.clientWidth * 0.16);
    const isQuickSwipe = Math.abs(finalDx) > 24 && elapsed < 280;
    const shouldCommit = currentDir === 'next'
      ? finalDx < -threshold || (finalDx < -12 && isQuickSwipe)
      : finalDx > threshold || (finalDx > 12 && isQuickSwipe);

    settleCoverFlip(currentFlip, shouldCommit);
  };

  const moveGesture = (id, clientX, clientY, { isTouch = false, touchEvent = null } = {}) => {
    if (paraPress && id === paraPress.pointerId) {
      if (Math.hypot(clientX - paraPress.startX, clientY - paraPress.startY) > 10) {
        clearParaPress();
      }
    }

    if (pointerId === null || id !== pointerId) return;

    const dx = clientX - startX;
    const dy = clientY - startY;

    if (!isHorizontalDrag) {
      if (!isTouch && hasActiveTextSelection()) {
        resetDrag();
        return;
      }
      if (Math.abs(dx) >= 6 && Math.abs(dx) >= Math.abs(dy) * 0.75) {
        clearParaPress();
        isHorizontalDrag = true;
        els.readerViewport.classList.add('is-touch-dragging');
        window.getSelection()?.removeAllRanges();
        if (touchEvent?.cancelable) {
          touchEvent.preventDefault();
        }
        if (!isTouch && typeof id === 'number') {
          try {
            els.readerViewport.setPointerCapture(id);
          } catch {
            // 忽略不支持的环境
          }
        }
        // 不在此处提前 return：同一帧立即创建翻页层并同步位移，保证单帧快速轻扫（Flick）也能顺畅翻页
      } else {
        if (Math.abs(dy) > 48 && Math.abs(dy) > Math.abs(dx) * 2) {
          resetDrag();
        }
        return;
      }
    }

    if (touchEvent?.cancelable) {
      touchEvent.preventDefault();
    }

    deltaX = dx;
    // 只有明显越过中点（超过 8px）才切换方向，避免 0 点附近抖动频繁重建快照
    const wantedDir = !dragDir
      ? (dx < 0 ? 'next' : 'prev')
      : (dragDir === 'next' && dx > 8)
        ? 'prev'
        : (dragDir === 'prev' && dx < -8)
          ? 'next'
          : dragDir;

    if (dragDir !== wantedDir) {
      if (dragFlip) {
        finishActiveFlip();
      }
      dragDir = wantedDir;
      dragFlip = beginCoverFlip(wantedDir);
      if (dragFlip) {
        dragFlip.sheet.classList.add('is-dragging');
      }
    }

    const width = Math.max(1, els.readerViewport.clientWidth);
    if (!dragFlip) {
      // 到达全书首/末页时给予轻柔的阻尼提示
      applyPageTransform(dx * 0.22);
      return;
    }

    if (dragFlip.style === 'slide') {
      const clamped = dragDir === 'next'
        ? Math.max(-width, Math.min(0, dx))
        : Math.max(0, Math.min(width, dx));
      dragFlip.sheet.style.transform = `translate3d(${clamped}px, 0, 0)`;
    } else if (dragDir === 'next') {
      const clamped = Math.max(-width, Math.min(0, dx));
      dragFlip.sheet.style.transform = `translate3d(${clamped}px, 0, 0)`;
    } else {
      const clamped = Math.max(0, Math.min(width, dx));
      dragFlip.sheet.style.transform = `translate3d(${-width + clamped}px, 0, 0)`;
    }
  };

  const handleViewportTap = (clientX, target) => {
    if (target?.closest?.('button')) return;
    if (Date.now() - lastDragEnd < 120) return;
    if (Date.now() - lastLongPressEnd < 400) return;

    if (menuWasOpenOnDown) {
      menuWasOpenOnDown = false;
      return;
    }
    if (isParagraphMenuOpen()) {
      closeParagraphMenu();
      return;
    }

    if (hasActiveTextSelection()) return;
    if (hadSelectionOnDown) {
      hadSelectionOnDown = false;
      return;
    }

    if (state.activePanel) {
      hooks.onOpenPanel(null);
      return;
    }

    if (state.hudVisible) {
      hooks.onSetHudVisible(false);
      return;
    }

    if (isPaginatedMode()) {
      const rect = els.readerViewport.getBoundingClientRect();
      const ratioX = (clientX - rect.left) / Math.max(1, rect.width);
      if (ratioX < 0.3) {
        turnPage(-1);
        return;
      }
      if (ratioX > 0.7) {
        turnPage(1);
        return;
      }
    }

    hooks.onSetHudVisible(true);
  };

  function findActiveTouch(touchList) {
    if (activeTouchId === null) return null;
    for (let i = 0; i < touchList.length; i += 1) {
      if (touchList[i].identifier === activeTouchId) {
        return touchList[i];
      }
    }
    return null;
  }

  function onTouchMove(e) {
    if (e === lastHandledTouchMoveEvent) return;
    lastHandledTouchMoveEvent = e;

    if (pointerId === null && !paraPress) {
      detachTouchTargetListeners();
      return;
    }
    const touch = findActiveTouch(e.touches);
    if (!touch) return;

    // 翻页模式下视口无原生滚动，从首帧 touchmove 即调用 preventDefault，
    // 防止国内手机浏览器（夸克/UC/微信/系统浏览器等）将横向滑动劫持为网页前进/后退
    if (pointerId !== null && isPaginatedMode()) {
      maxTouchMoveDist = Math.max(
        maxTouchMoveDist,
        Math.hypot(touch.clientX - startX, touch.clientY - startY)
      );
      if (e.cancelable) {
        e.preventDefault();
        didPreventTouchMove = true;
      }
    }

    moveGesture(`touch:${touch.identifier}`, touch.clientX, touch.clientY, {
      isTouch: true,
      touchEvent: e
    });
  }

  function onTouchEnd(e) {
    if (e === lastHandledTouchEndEvent) return;
    lastHandledTouchEndEvent = e;

    for (let i = 0; i < e.changedTouches.length; i += 1) {
      const t = e.changedTouches[i];
      const touchKey = `touch:${t.identifier}`;

      if (pointerId === touchKey) {
        const endDx = t.clientX - startX;
        const endDy = t.clientY - startY;
        const totalDist = Math.max(maxTouchMoveDist, Math.hypot(endDx, endDy));
        const elapsed = Date.now() - startTime;
        const wasPrevented = didPreventTouchMove;

        // 兜底极快轻扫：若触屏采样在 touchend 才跨过阈值，补算最终触点位移再结算
        if (isHorizontalDrag || (Math.abs(endDx) >= 12 && Math.abs(endDx) >= Math.abs(endDy) * 0.75)) {
          moveGesture(touchKey, t.clientX, t.clientY, { isTouch: true });
        }

        const endedAsDrag = isHorizontalDrag;
        finishGesture(touchKey);

        // 若首帧 touchmove 调用了 preventDefault 但实际只是手指微抖轻点（< 8px），
        // 主动补偿轻点响应并去重，兼容部分拦截合成 click 的移动端 WebView
        if (
          wasPrevented &&
          !endedAsDrag &&
          totalDist < 8 &&
          elapsed < 350 &&
          Date.now() - lastLongPressEnd >= 400
        ) {
          lastSyntheticTapTime = Date.now();
          handleViewportTap(t.clientX, t.target);
        }
      } else {
        finishGesture(touchKey);
      }
    }

    if (e.touches.length === 0 && typeof pointerId === 'string' && pointerId.startsWith('touch:')) {
      finishGesture(pointerId);
    }
  }

  function onTouchCancel(e) {
    if (e === lastHandledTouchCancelEvent) return;
    lastHandledTouchCancelEvent = e;

    for (let i = 0; i < e.changedTouches.length; i += 1) {
      const t = e.changedTouches[i];
      finishGesture(`touch:${t.identifier}`, { cancelled: true });
    }
    if (typeof pointerId === 'string' && pointerId.startsWith('touch:')) {
      finishGesture(pointerId, { cancelled: true });
    }
  }

  // 移动端原生 Touch 事件处理：同时挂载在初始 target 与 window 上并按事件实例去重，确保任何情况下不断流
  els.readerViewport.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('button')) return;
    const t = e.touches[0];
    if (pointerId !== null) {
      finishGesture(pointerId, { cancelled: true });
    }
    detachTouchTargetListeners();
    beginGesture(`touch:${t.identifier}`, t.clientX, t.clientY, e.target, { isTouch: true });
    if (pointerId !== null || paraPress !== null) {
      activeTouchId = t.identifier;
      if (e.target && typeof e.target.addEventListener === 'function') {
        activeTouchTarget = e.target;
        activeTouchTarget.addEventListener('touchmove', onTouchMove, { passive: false });
        activeTouchTarget.addEventListener('touchend', onTouchEnd, { passive: true });
        activeTouchTarget.addEventListener('touchcancel', onTouchCancel, { passive: true });
      }
    }
  }, { passive: true });

  window.addEventListener('touchmove', onTouchMove, { passive: false });
  window.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('touchcancel', onTouchCancel, { passive: true });

  // 桌面端鼠标 / 手写笔 Pointer 事件处理（touch 交由上方原生 TouchEvent 处理，避免重复触发）
  els.readerViewport.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    if (e.isPrimary === false || e.button !== 0 || e.target.closest('button')) return;
    beginGesture(e.pointerId, e.clientX, e.clientY, e.target, { isTouch: false });
  });

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    if (paraPress && e.pointerId === paraPress.pointerId && e.pointerType === 'mouse' && e.buttons === 0) {
      clearParaPress();
    }
    if (pointerId === e.pointerId && e.pointerType === 'mouse' && e.buttons === 0) {
      finishGesture(e.pointerId);
      return;
    }
    moveGesture(e.pointerId, e.clientX, e.clientY, { isTouch: false });
  });

  window.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') return;
    finishGesture(e.pointerId);
  });
  window.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'touch') return;
    finishGesture(e.pointerId, { cancelled: true });
  });
  window.addEventListener('mouseup', () => {
    if (typeof pointerId === 'number') finishGesture(pointerId);
  });
  els.readerViewport.addEventListener('lostpointercapture', (e) => {
    if (e.pointerType !== 'touch') finishGesture(e.pointerId);
  });
  window.addEventListener('blur', () => finishGesture());

  // 点击交互：翻页模式下左/中/右分栏，滚动模式下直接切换 HUD
  els.readerViewport.addEventListener('click', (e) => {
    if (Date.now() - lastSyntheticTapTime < 450) return;
    handleViewportTap(e.clientX, e.target);
  });
}

/**
 * 统一处理音量键翻页（供浏览器键盘事件与未来 APK 原生壳 JS Bridge 共用）
 * @param {'up' | 'down' | -1 | 1} direction - 'up' / -1 上一页，'down' / 1 下一页
 * @returns {boolean} 返回 true 表示已消费该按键（原生壳应拦截系统音量调节）；返回 false 表示放行给系统
 */
export function handleVolumeKey(direction) {
  if (!state.settings.volumeKeyTurnPage) return false;
  if (!state.currentBook) return false;
  if (state.activePanel) return false;

  const activeEl = document.activeElement;
  if (activeEl && (activeEl.closest('input, textarea, select') || activeEl.isContentEditable)) {
    return false;
  }

  let delta = 0;
  if (direction === 'up' || direction === -1 || direction === 'AudioVolumeUp' || direction === 'VolumeUp') {
    delta = -1;
  } else if (direction === 'down' || direction === 1 || direction === 'AudioVolumeDown' || direction === 'VolumeDown') {
    delta = 1;
  } else {
    return false;
  }

  if (state.hudVisible) {
    hooks.onSetHudVisible(false);
  }

  if (isPaginatedMode()) {
    turnPage(delta);
    return true;
  }

  // 上下滚动模式：按约 85% 屏高平滑滚动，触底/触顶时自动跨章
  const viewport = els.readerViewport;
  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const step = Math.max(120, Math.round(viewport.clientHeight * 0.85));

  if (delta > 0) {
    if (viewport.scrollTop >= maxScroll - 4) {
      if (state.currentChapterIndex < state.currentBook.chapters.length - 1) {
        hooks.onGoToChapter(state.currentChapterIndex + 1, { scrollTop: 0 });
      } else {
        showToast('已经是最后一页了');
      }
    } else {
      viewport.scrollBy({ top: step, behavior: 'smooth' });
    }
  } else if (viewport.scrollTop <= 4) {
    if (state.currentChapterIndex > 0) {
      hooks.onGoToChapter(state.currentChapterIndex - 1, { ratio: 1 });
    } else {
      showToast('已经是第一页了');
    }
  } else {
    viewport.scrollBy({ top: -step, behavior: 'smooth' });
  }

  return true;
}

export function initPaginator(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };
  bindViewportGestures();

  let scrollRaf = 0;
  els.readerViewport.addEventListener('scroll', () => {
    if (state.settings.pageMode === 'scroll') {
      markReadingActivity();
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          updateStatusBar();
          syncReadingPosition({ isJump: false });
        });
      }
      persistReadingProgress();
    } else {
      // 防止翻页模式下浏览器因边缘划词自动偏移多栏容器滚动条导致列错位
      if (els.readerViewport.scrollLeft !== 0) els.readerViewport.scrollLeft = 0;
      if (els.readerViewport.scrollTop !== 0) els.readerViewport.scrollTop = 0;
    }
  }, { passive: true });

  // 视口尺寸变化时自动重新计算分页（如切换 375/390/430/铺满 或手机旋转）
  if (typeof ResizeObserver !== 'undefined') {
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      if (!state.currentBook) return;
      invalidatePrevChapterCache();
      if (!isPaginatedMode()) {
        updateStatusBar();
        return;
      }
      const ratio = getCurrentProgressRatio();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => recalcPagination(ratio), 60);
    });
    ro.observe(els.readerViewport);
  }

  // 键盘翻页支持（桌面端预览友好 + 电纸书/支持设备音量键）
  document.addEventListener('keydown', (e) => {
    if (state.activePanel || e.target.closest('input, textarea')) return;

    if (e.key === 'AudioVolumeUp' || e.key === 'VolumeUp') {
      if (handleVolumeKey('up')) {
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'AudioVolumeDown' || e.key === 'VolumeDown') {
      if (handleVolumeKey('down')) {
        e.preventDefault();
      }
      return;
    }

    if (!isPaginatedMode()) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault();
      turnPage(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      turnPage(-1);
    }
  });

  // 预留原生 APK 壳（Capacitor / Android WebView）JS Bridge 接口
  window.mojuanBridge = {
    ...(window.mojuanBridge || {}),
    handleVolumeKey,
    isVolumeKeyEnabled: () => Boolean(state.settings.volumeKeyTurnPage),
    canInterceptVolumeKey: () => Boolean(
      state.settings.volumeKeyTurnPage &&
      state.currentBook &&
      !state.activePanel
    )
  };

  window.addEventListener('mojuan:volume-key', (e) => {
    const dir = e?.detail?.direction ?? e?.detail;
    if (handleVolumeKey(dir)) {
      e.preventDefault();
    }
  });
}
