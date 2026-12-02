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
let prevWarmupTimer = null;
let prevWarmupIdleId = null;

export function invalidatePrevChapterCache() {
  prevChapterCache = null;
  if (prevWarmupTimer) {
    clearTimeout(prevWarmupTimer);
    prevWarmupTimer = null;
  }
  if (prevWarmupIdleId && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(prevWarmupIdleId);
    prevWarmupIdleId = null;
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
 * 使用离屏容器计算并缓存相邻上一章最后一页的排版快照，避免跨章向后翻页在同一帧反复拆建重排主文章节点
 */
function ensurePrevChapterSnapshot(targetChapterIndex) {
  const book = state.currentBook;
  if (!book || targetChapterIndex < 0 || targetChapterIndex >= book.chapters.length) return null;

  const viewportWidth = els.readerViewport.clientWidth;
  if (viewportWidth <= 0) return null;

  const key = getPaginationLayoutKey(targetChapterIndex);
  if (prevChapterCache && prevChapterCache.key === key) {
    return prevChapterCache;
  }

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
  offscreenArticle.style.transform = `translate3d(${-(lastPage * pageStep)}px, 0, 0)`;

  els.pageOffscreenStage.innerHTML = '';

  prevChapterCache = {
    key,
    chapterIndex: targetChapterIndex,
    totalPages,
    lastPage,
    pageStep,
    colWidth,
    pageGap,
    articleNode: offscreenArticle
  };
  return prevChapterCache;
}

function schedulePrevChapterWarmup() {
  if (!isPaginatedMode() || !state.currentBook) return;
  const prevIdx = state.currentChapterIndex - 1;
  if (prevIdx < 0 || state.currentPage > 2) return;

  const expectedKey = getPaginationLayoutKey(prevIdx);
  if (prevChapterCache && prevChapterCache.key === expectedKey) return;

  if (prevWarmupTimer) clearTimeout(prevWarmupTimer);
  if (prevWarmupIdleId && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(prevWarmupIdleId);
    prevWarmupIdleId = null;
  }

  const runWarmup = () => {
    prevWarmupTimer = null;
    prevWarmupIdleId = null;
    if (
      !isPaginatedMode() ||
      !state.currentBook ||
      state.currentChapterIndex - 1 !== prevIdx ||
      activeFlip
    ) {
      return;
    }
    ensurePrevChapterSnapshot(prevIdx);
  };

  if (typeof requestIdleCallback === 'function') {
    prevWarmupIdleId = requestIdleCallback(runWarmup, { timeout: 280 });
  } else {
    prevWarmupTimer = setTimeout(runWarmup, 80);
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
  schedulePrevChapterWarmup();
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
    schedulePrevChapterWarmup();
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

function createFlipSheetFromArticleNode(sourceArticle, pageOverride = null, stepOverride = null, { isSlide = false } = {}) {
  const sheet = document.createElement('div');
  sheet.className = isSlide ? 'page-flip-sheet is-slide' : 'page-flip-sheet';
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
 * - direction === 'next': 覆盖层展示当前页，底层立刻切到下一页
 * - direction === 'prev': 覆盖层展示上一页（跨章时取离屏缓存快照，不拆建主视图），底层保持当前页
 */
function beginCoverFlip(direction) {
  closeParagraphMenu();
  finishActiveFlip();
  const book = state.currentBook;
  if (!book) return null;

  const style = state.settings.pageMode === 'slide' ? 'slide' : 'cover';
  const originChapter = state.currentChapterIndex;
  const originPage = state.currentPage;

  if (direction === 'next') {
    if (!hasPageInDirection(1)) return null;

    const currentSheet = createFlipSheetFromArticleNode(els.readerArticle, null, null, { isSlide: style === 'slide' });

    // 底层同步切到下一页（章内或跨章）
    if (originPage < state.totalPages - 1) {
      state.currentPage = originPage + 1;
      applyPageTransform(0);
      updateStatusBar();
      persistReadingProgress();
    } else {
      // 顺手将当前章末页快照存入离屏缓存，若用户随即往回翻页可零开销命中
      const cachedClone = currentSheet.firstElementChild?.cloneNode(true);
      if (cachedClone) {
        const padX = Number(state.settings.pagePaddingX) || 22;
        const pageGap = padX * 2;
        const colWidth = Math.max(200, els.readerViewport.clientWidth - padX * 2);
        prevChapterCache = {
          key: getPaginationLayoutKey(originChapter),
          chapterIndex: originChapter,
          totalPages: state.totalPages,
          lastPage: originPage,
          pageStep: state.pageStep,
          colWidth,
          pageGap,
          articleNode: cachedClone
        };
      }
      renderChapter(originChapter + 1, { page: 0, sync: true, skipStats: true });
    }

    let motionEl = currentSheet;
    els.pageFlipLayer.innerHTML = '';
    if (style === 'slide') {
      const track = document.createElement('div');
      track.className = 'page-slide-track';
      currentSheet.style.transform = 'translate3d(0, 0, 0)';
      const nextSheet = createFlipSheetFromArticleNode(els.readerArticle, null, null, { isSlide: true });
      nextSheet.style.transform = 'translate3d(100%, 0, 0)';
      track.appendChild(currentSheet);
      track.appendChild(nextSheet);
      track.style.transform = 'translate3d(0px, 0, 0)';
      els.pageFlipLayer.appendChild(track);
      motionEl = track;
    } else {
      currentSheet.style.transform = 'translate3d(0px, 0, 0)';
      els.pageFlipLayer.appendChild(currentSheet);
    }

    const flip = {
      style,
      direction: 'next',
      sheet: motionEl,
      originChapter,
      originPage,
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
    // 章内向后翻页：直接基于当前文章节点克隆并偏移到上一页，免去修改底层状态再回滚
    prevSheet = createFlipSheetFromArticleNode(els.readerArticle, targetPage, state.pageStep, { isSlide: style === 'slide' });
  } else {
    // 跨章向后翻页：直接使用离屏缓存的上一章末页排版快照，主 readerArticle 零拆建零重排
    targetChapter = originChapter - 1;
    const snap = ensurePrevChapterSnapshot(targetChapter);
    if (!snap) return null;
    targetPage = snap.lastPage;
    prevSheet = createFlipSheetFromArticleNode(snap.articleNode, null, null, { isSlide: style === 'slide' });
  }

  const width = Math.max(1, els.readerViewport.clientWidth);
  let motionEl = prevSheet;
  els.pageFlipLayer.innerHTML = '';
  if (style === 'slide') {
    const track = document.createElement('div');
    track.className = 'page-slide-track';
    prevSheet.style.transform = 'translate3d(-100%, 0, 0)';
    const currentSheet = createFlipSheetFromArticleNode(els.readerArticle, null, null, { isSlide: true });
    currentSheet.style.transform = 'translate3d(0, 0, 0)';
    track.appendChild(prevSheet);
    track.appendChild(currentSheet);
    track.style.transform = 'translate3d(0px, 0, 0)';
    els.pageFlipLayer.appendChild(track);
    motionEl = track;
  } else {
    prevSheet.style.transform = `translate3d(${-width * 1.08}px, 0, 0)`;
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
    timer: null,
    onFinish: null
  };
  activeFlip = flip;
  return flip;
}

function adoptCachedPrevChapter(targetChapter, fallbackTargetPage) {
  const book = state.currentBook;
  if (!book) return;
  const expectedKey = getPaginationLayoutKey(targetChapter);
  if (prevChapterCache && prevChapterCache.key === expectedKey) {
    const snap = prevChapterCache;
    state.currentChapterIndex = targetChapter;
    state.totalPages = snap.totalPages;
    state.pageStep = snap.pageStep;
    state.currentPage = Math.max(0, Math.min(snap.lastPage, snap.totalPages - 1));

    els.hudBookTitle.textContent = book.title;
    els.btnPrevChapter.disabled = targetChapter <= 0;
    els.btnNextChapter.disabled = targetChapter >= book.chapters.length - 1;
    els.readerArticle.style.setProperty('--page-col-width', `${snap.colWidth}px`);
    els.readerArticle.style.setProperty('--page-col-gap', `${snap.pageGap}px`);

    // 直接复用快照节点替换正文并重绑首尾按钮事件（翻页模式下按钮本身隐藏，切回滚动模式时可用）
    els.readerArticle.replaceChildren(buildChapterContentFragment(book, targetChapter));
    applyPageTransform(0);
    updateStatusBar();
    persistReadingProgress();
    syncReadingPosition({ isJump: false });
    schedulePrevChapterWarmup();
    return;
  }

  renderChapter(targetChapter, { page: fallbackTargetPage, sync: true, isJump: false });
}

function settleCoverFlip(flip, commit) {
  if (!flip) return;
  const { style, sheet, direction, originChapter, originPage, targetChapter, targetPage } = flip;
  const width = Math.max(1, els.readerViewport.clientWidth);
  const isSlide = style === 'slide';

  sheet.classList.remove('is-dragging');
  // 强制回流使过渡动画从当前拖拽位置顺滑启动
  void sheet.offsetWidth;

  if (direction === 'next') {
    if (commit) {
      sheet.style.transform = `translate3d(${isSlide ? -width : -width * 1.08}px, 0, 0)`;
      markReadingActivity();
      syncReadingPosition({ isJump: false });
      flip.onFinish = null;
    } else {
      sheet.style.transform = 'translate3d(0px, 0, 0)';
      flip.onFinish = () => {
        if (state.currentChapterIndex !== originChapter) {
          renderChapter(originChapter, { page: originPage, sync: true, skipStats: true });
        } else {
          state.currentPage = originPage;
          applyPageTransform(0);
          updateStatusBar();
          persistReadingProgress();
        }
      };
    }
  } else {
    if (commit) {
      sheet.style.transform = isSlide ? `translate3d(${width}px, 0, 0)` : 'translate3d(0px, 0, 0)';
      markReadingActivity();
      flip.onFinish = () => {
        if (targetChapter !== originChapter) {
          adoptCachedPrevChapter(targetChapter, targetPage);
        } else {
          state.currentPage = targetPage;
          applyPageTransform(0);
          updateStatusBar();
          persistReadingProgress();
          syncReadingPosition({ isJump: false });
          schedulePrevChapterWarmup();
        }
      };
    } else {
      sheet.style.transform = isSlide ? 'translate3d(0px, 0, 0)' : `translate3d(${-width * 1.08}px, 0, 0)`;
      flip.onFinish = null;
    }
  }

  flip.timer = setTimeout(() => {
    if (activeFlip === flip) {
      finishActiveFlip();
    }
  }, FLIP_DURATION_MS);
}

export function recalcPagination(targetRatio = null, targetPage = null, skipPersist = false) {
  if (!isPaginatedMode() || !state.currentBook) return;

  const viewportWidth = els.readerViewport.clientWidth;
  if (viewportWidth <= 0) return;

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
  schedulePrevChapterWarmup();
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
  let startX = 0;
  let startY = 0;
  let deltaX = 0;
  let isHorizontalDrag = false;
  let startTime = 0;
  let dragFlip = null;
  let dragDir = null;
  let lastDragEnd = 0;
  let lastLongPressEnd = 0;
  let hadSelectionOnDown = false;
  let menuWasOpenOnDown = false;
  let paraPress = null; // { pointerId, paraEl, startX, startY, timer }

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
    isHorizontalDrag = false;
    deltaX = 0;
    dragDir = null;
    dragFlip = null;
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

  // 一旦用户通过划词产生了文本选区，立即让出翻页手势与段落长按追踪
  document.addEventListener('selectionchange', () => {
    if (hasActiveTextSelection()) {
      clearParaPress();
      if (pointerId !== null && !isHorizontalDrag) {
        resetDrag();
      }
    }
  });

  const beginGesture = (id, clientX, clientY, target, { isTouch = false } = {}) => {
    markReadingActivity();
    hadSelectionOnDown = hasActiveTextSelection();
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
        if (isHorizontalDrag || state.activePanel || hasActiveTextSelection()) return;
        resetDrag();
        window.getSelection()?.removeAllRanges();
        lastLongPressEnd = Date.now();
        openParagraphMenu(targetPara, { clientX, clientY });
      }, LONG_PRESS_DURATION_MS);
      paraPress = { pointerId: id, paraEl: targetPara, startX: clientX, startY: clientY, timer };
    }

    if (!isPaginatedMode()) return;

    // 若已有文本选区，允许用户拖拽选区手柄或点击取消选区，不触发翻页拖拽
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
    startX = clientX;
    startY = clientY;
    deltaX = 0;
    isHorizontalDrag = false;
    dragDir = null;
    dragFlip = null;
    startTime = Date.now();
  };

  const finishGesture = (id = null) => {
    if (id === null || paraPress?.pointerId === id) {
      clearParaPress();
    }
    if (pointerId === null) return;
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
      if (finalDx > 36) showToast('已是全书第一页');
      if (finalDx < -36) showToast('已是全书最后一页');
      return;
    }

    const threshold = Math.min(85, els.readerViewport.clientWidth * 0.16);
    const isQuickSwipe = Math.abs(finalDx) > 28 && elapsed < 260;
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
      if (hasActiveTextSelection()) {
        resetDrag();
        return;
      }
      if (Math.abs(dx) >= 8 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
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
      } else if (Math.abs(dy) > 36 && Math.abs(dy) > Math.abs(dx) * 1.6) {
        resetDrag();
      }
      return;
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
        settleCoverFlip(dragFlip, false);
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
      const clamped = Math.min(0, dx);
      dragFlip.sheet.style.transform = `translate3d(${clamped}px, 0, 0)`;
    } else {
      const clamped = Math.max(0, Math.min(width, dx));
      dragFlip.sheet.style.transform = `translate3d(${-width + clamped}px, 0, 0)`;
    }
  };

  // 移动端原生 Touch 事件处理（避免部分手机浏览器/PWA 对 PointerEvent 拦截或提前 cancel）
  els.readerViewport.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('button')) return;
    const t = e.touches[0];
    beginGesture(`touch:${t.identifier}`, t.clientX, t.clientY, e.target, { isTouch: true });
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    if (pointerId === null && !paraPress) return;
    const activeId = typeof pointerId === 'string' && pointerId.startsWith('touch:')
      ? Number(pointerId.slice(6))
      : (typeof paraPress?.pointerId === 'string' && paraPress.pointerId.startsWith('touch:')
        ? Number(paraPress.pointerId.slice(6))
        : null);
    if (activeId === null) return;
    const touch = Array.from(e.touches).find((t) => t.identifier === activeId);
    if (!touch) return;
    moveGesture(`touch:${touch.identifier}`, touch.clientX, touch.clientY, { isTouch: true, touchEvent: e });
  }, { passive: false });

  window.addEventListener('touchend', (e) => {
    for (const t of Array.from(e.changedTouches)) {
      finishGesture(`touch:${t.identifier}`);
    }
    if (e.touches.length === 0 && typeof pointerId === 'string' && pointerId.startsWith('touch:')) {
      finishGesture(pointerId);
    }
  }, { passive: true });

  window.addEventListener('touchcancel', (e) => {
    for (const t of Array.from(e.changedTouches)) {
      finishGesture(`touch:${t.identifier}`);
    }
  }, { passive: true });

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
    finishGesture(e.pointerId);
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
    if (e.target.closest('button')) return;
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
      const ratioX = (e.clientX - rect.left) / Math.max(1, rect.width);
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
