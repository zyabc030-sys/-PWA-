import {
  getBookNotes,
  renderNotesList,
  updateNoteCount
} from './annotations.js';
import {
  REGEX_PRESETS,
  buildPositionAnchorTarget,
  compileCustomRegex
} from './chapterParser.js';
import {
  FULL_SEARCH_DEBOUNCE_MS,
  REGEX_DEBOUNCE_MS,
  TOC_ITEM_HEIGHT,
  TOC_OVERSCAN,
  TOC_VIRTUAL_THRESHOLD,
  WORKER_IMPORT_TIMEOUT_MS,
  WORKER_REGEX_TIMEOUT_MS,
  WORKER_SEARCH_TIMEOUT_MS,
  els,
  ensureParserWorker,
  ensureSearchWorker,
  getBookSourceForWorker,
  getCurrentProgressRatio,
  runParserWorkerTask,
  runSearchWorkerTask,
  showToast,
  state
} from './state.js';
import {
  clearBookAiCache,
  saveBook,
  saveBookMeta,
  saveSettings
} from './storage.js';

let hooks = {
  onGoToChapter: () => {},
  onRenderChapter: () => {},
  onOpenPanel: () => {},
  onSetHudVisible: () => {},
  onInvalidatePrevChapterCache: () => {},
  onClearJumpUndo: () => {}
};

let regexDebounceTimer = null;

// ===========================
// 书签管理
// ===========================
function getBookmarks() {
  return Array.isArray(state.currentBook?.bookmarks) ? state.currentBook.bookmarks : [];
}

function findNearbyBookmark() {
  const ratio = getCurrentProgressRatio();
  const bookmarks = getBookmarks();
  return bookmarks.find(
    (bm) => bm.chapterIndex === state.currentChapterIndex && Math.abs((bm.ratio || 0) - ratio) <= 0.04
  );
}

export function updateBookmarkIndicator() {
  const count = getBookmarks().length;
  els.bookmarkCount.textContent = String(count);
  updateNoteCount();
  const hasNearby = Boolean(findNearbyBookmark());
  els.btnToggleBookmark.classList.toggle('active', hasNearby);
  els.statusBookmarkDot.hidden = !hasNearby;
}

function extractCurrentExcerpt() {
  const viewportRect = els.readerViewport.getBoundingClientRect();
  const isNodeVisible = (node) => {
    const rect = node.getBoundingClientRect();
    if (state.settings.pageMode !== 'scroll') {
      return rect.right > viewportRect.left + 8 && rect.left < viewportRect.right - 8;
    }
    return rect.bottom > viewportRect.top + 10;
  };

  // 优先提取正文自然段作为位置锚点，避免合成标题影响重分章定位
  const paragraphs = els.readerArticle.querySelectorAll('.chapter-paragraph');
  for (const node of paragraphs) {
    if (isNodeVisible(node)) {
      const text = node.textContent.trim();
      if (text) return text.slice(0, 60);
    }
  }

  const headings = els.readerArticle.querySelectorAll('.chapter-heading');
  for (const node of headings) {
    if (isNodeVisible(node)) {
      const text = node.textContent.trim();
      if (text) return text.slice(0, 60);
    }
  }

  const ch = state.currentBook?.chapters[state.currentChapterIndex];
  return ch ? ch.content.trim().slice(0, 60) : '';
}

async function toggleCurrentBookmark() {
  const book = state.currentBook;
  if (!book) return;
  if (!Array.isArray(book.bookmarks)) book.bookmarks = [];

  const existing = findNearbyBookmark();
  if (existing) {
    book.bookmarks = book.bookmarks.filter((bm) => bm.id !== existing.id);
    showToast('已移除此处书签');
  } else {
    const ch = book.chapters[state.currentChapterIndex];
    book.bookmarks.unshift({
      id: `bm-${Date.now()}`,
      chapterIndex: state.currentChapterIndex,
      chapterTitle: ch?.title || `第 ${state.currentChapterIndex + 1} 章`,
      ratio: Number(getCurrentProgressRatio().toFixed(4)),
      excerpt: extractCurrentExcerpt(),
      createdAt: Date.now()
    });
    showToast('已添加书签');
  }

  updateBookmarkIndicator();
  await saveBookMeta(book).catch(() => {});
  if (state.activePanel === 'toc' && state.tocTab === 'bookmarks') {
    renderBookmarks();
  }
}

function renderBookmarks() {
  const bookmarks = getBookmarks();
  els.bookmarkCount.textContent = String(bookmarks.length);

  if (bookmarks.length === 0) {
    els.bookmarkList.innerHTML = '<div class="empty-state">暂无书签<br/>点击阅读菜单右上角 🔖 即可添加书签</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const bm of bookmarks) {
    const item = document.createElement('div');
    item.className = 'bookmark-item';
    const pct = Math.round((bm.ratio || 0) * 100);
    const timeStr = new Date(bm.createdAt || Date.now()).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    item.innerHTML = `
      <div class="bookmark-item-top">
        <span class="bookmark-item-chapter"></span>
        <button class="book-delete-btn" title="删除书签">✕</button>
      </div>
      <div class="bookmark-item-excerpt"></div>
      <div class="bookmark-item-meta">
        <span>章内进度 ${pct}%</span>
        <span>${timeStr}</span>
      </div>
    `;
    item.querySelector('.bookmark-item-chapter').textContent = bm.chapterTitle;
    item.querySelector('.bookmark-item-excerpt').textContent = bm.excerpt || '（无摘要）';

    item.addEventListener('click', () => {
      hooks.onGoToChapter(bm.chapterIndex, { ratio: bm.ratio || 0, recordJump: true });
    });

    item.querySelector('.book-delete-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      state.currentBook.bookmarks = state.currentBook.bookmarks.filter((x) => x.id !== bm.id);
      await saveBookMeta(state.currentBook).catch(() => {});
      updateBookmarkIndicator();
      renderBookmarks();
      showToast('书签已删除');
    });

    frag.appendChild(item);
  }

  els.bookmarkList.innerHTML = '';
  els.bookmarkList.appendChild(frag);
}

// ===========================
// 千章目录虚拟滚动与搜索防抖
// ===========================
const tocVirtual = {
  enabled: false,
  indices: [],
  spacerEl: null,
  windowEl: null,
  lastStart: -1,
  lastEnd: -1,
  rafId: 0
};

function createTocItemButton(idx, title, wordCount, isActive) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `toc-item${isActive ? ' active' : ''}`;
  btn.dataset.chapterIndex = String(idx);

  const titleSpan = document.createElement('span');
  titleSpan.className = 'toc-item-title';
  titleSpan.textContent = title;

  const wordsSpan = document.createElement('span');
  wordsSpan.className = 'toc-item-words';
  wordsSpan.textContent = `${wordCount}字`;

  btn.appendChild(titleSpan);
  btn.appendChild(wordsSpan);
  return btn;
}

function renderVirtualTocWindow(force = false) {
  if (!tocVirtual.enabled || !tocVirtual.windowEl || !state.currentBook) return;
  const totalFiltered = tocVirtual.indices.length;
  const viewportH = els.tocList.clientHeight || els.readerApp.clientHeight || 600;
  const scrollTop = Math.max(0, els.tocList.scrollTop);
  const firstVisible = Math.floor(scrollTop / TOC_ITEM_HEIGHT);
  const visibleCount = Math.ceil(viewportH / TOC_ITEM_HEIGHT);
  const start = Math.max(0, firstVisible - TOC_OVERSCAN);
  const end = Math.min(totalFiltered, firstVisible + visibleCount + TOC_OVERSCAN);

  if (!force && start === tocVirtual.lastStart && end === tocVirtual.lastEnd) return;
  tocVirtual.lastStart = start;
  tocVirtual.lastEnd = end;

  tocVirtual.windowEl.style.transform = `translate3d(0, ${start * TOC_ITEM_HEIGHT}px, 0)`;
  const frag = document.createDocumentFragment();
  const chapters = state.currentBook.chapters;
  for (let pos = start; pos < end; pos += 1) {
    const idx = tocVirtual.indices[pos];
    const ch = chapters[idx];
    if (!ch) continue;
    frag.appendChild(
      createTocItemButton(idx, ch.title, ch.wordCount, idx === state.currentChapterIndex)
    );
  }
  tocVirtual.windowEl.replaceChildren(frag);
}

// ===========================
// 全文关键词搜索（Web Worker）
// ===========================
let fullSearchDebounceTimer = null;
let lastFullSearchKey = '';
let lastFullSearchResult = null;

function getSearchBookKey(book) {
  if (!book) return '';
  return `${book.id}:${book._contentVersion || 0}:${book.chapters?.length || 0}`;
}

export function resetFullSearchState() {
  clearTimeout(fullSearchDebounceTimer);
  lastFullSearchKey = '';
  lastFullSearchResult = null;
  if (els.fullSearchInput) {
    els.fullSearchInput.value = '';
  }
  if (els.btnClearFullSearch) {
    els.btnClearFullSearch.hidden = true;
  }
  if (els.fullSearchList) {
    els.fullSearchList.innerHTML =
      '<div class="empty-state">输入关键词即可在后台扫描全书<br/>支持匹配章节、高亮摘要并直达对应位置</div>';
  }
}

function renderFullSearchResults(result) {
  if (!els.fullSearchList) return;
  if (!result || !result.query) {
    els.tocSummary.textContent = '输入关键词扫描全书章节';
    els.fullSearchList.innerHTML =
      '<div class="empty-state">输入关键词即可在后台扫描全书<br/>支持匹配章节、高亮摘要并直达对应位置</div>';
    return;
  }

  if (!result.results || result.results.length === 0) {
    els.tocSummary.textContent = `未找到包含「${result.query}」的内容`;
    els.fullSearchList.innerHTML =
      '<div class="empty-state">全书未命中该关键词<br/>请尝试更换或缩短关键词</div>';
    return;
  }

  els.tocSummary.textContent = result.truncated
    ? `共命中 ${result.totalMatches} 处（${result.matchedChapters} 章，展示前 ${result.results.length} 条）`
    : `共命中 ${result.totalMatches} 处（分布于 ${result.matchedChapters} 章）`;

  const frag = document.createDocumentFragment();
  for (const hit of result.results) {
    const card = document.createElement('div');
    card.className = 'search-result-item';

    const top = document.createElement('div');
    top.className = 'search-result-top';

    const titleEl = document.createElement('span');
    titleEl.className = 'search-result-chapter';
    titleEl.textContent = hit.chapterTitle;

    const badge = document.createElement('span');
    badge.className = 'search-match-badge';
    badge.textContent = `本章 ${hit.chapterMatchCount} 处`;

    top.appendChild(titleEl);
    top.appendChild(badge);

    const snippetEl = document.createElement('div');
    snippetEl.className = 'search-result-snippet';
    snippetEl.appendChild(document.createTextNode(hit.before || ''));
    const mark = document.createElement('mark');
    mark.className = 'search-highlight';
    mark.textContent = hit.match || result.query;
    snippetEl.appendChild(mark);
    snippetEl.appendChild(document.createTextNode(hit.after || ''));

    card.appendChild(top);
    card.appendChild(snippetEl);

    card.addEventListener('click', () => {
      hooks.onGoToChapter(hit.chapterIndex, {
        paragraphIndex: hit.paragraphIndex,
        ratio: hit.ratio || 0,
        recordJump: true
      });
    });

    frag.appendChild(card);
  }

  els.fullSearchList.replaceChildren(frag);
}

async function runFullTextSearch(rawQuery) {
  const query = String(rawQuery || '').trim();
  const book = state.currentBook;
  if (els.btnClearFullSearch) {
    els.btnClearFullSearch.hidden = !query;
  }

  if (!book || !query) {
    lastFullSearchResult = null;
    renderFullSearchResults(null);
    return;
  }

  const bookKey = getSearchBookKey(book);
  const cacheKey = `${bookKey}::${query}`;
  if (lastFullSearchKey === cacheKey && lastFullSearchResult) {
    renderFullSearchResults(lastFullSearchResult);
    return;
  }

  els.tocSummary.textContent = '正在后台扫描全书...';
  els.fullSearchList.innerHTML = '<div class="empty-state">正在扫描全书章节，请稍候...</div>';

  const sendSearch = async (forceChapters = false) => {
    const worker = ensureSearchWorker();
    const includeChapters = forceChapters || worker._cachedBookKey !== bookKey;
    const payload = {
      type: 'search',
      bookKey,
      query
    };
    if (includeChapters) {
      payload.chapters = book.chapters.map((ch) => ({
        title: ch.title,
        content: ch.content
      }));
      worker._cachedBookKey = bookKey;
    }
    return runSearchWorkerTask(payload, {
      timeoutMs: WORKER_SEARCH_TIMEOUT_MS,
      onNeedChapters: () => sendSearch(true)
    });
  };

  try {
    const result = await sendSearch(false);
    if ((els.fullSearchInput?.value || '').trim() !== query) return;
    lastFullSearchKey = cacheKey;
    lastFullSearchResult = result;
    if (state.tocTab === 'search') {
      renderFullSearchResults(result);
    }
  } catch (err) {
    if (err?.code === 'SUPERSEDED') return;
    if ((els.fullSearchInput?.value || '').trim() !== query) return;
    els.tocSummary.textContent = '搜索失败';
    els.fullSearchList.innerHTML = `<div class="empty-state">${err?.message || '全文搜索异常，请重试'}</div>`;
  }
}

export function switchTocTab(tabName) {
  const validTabs = ['toc', 'bookmarks', 'notes', 'search'];
  state.tocTab = validTabs.includes(tabName) ? tabName : 'toc';
  els.tocTabs.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tocTab);
  });

  const isToc = state.tocTab === 'toc';
  const isBookmarks = state.tocTab === 'bookmarks';
  const isNotes = state.tocTab === 'notes';
  const isSearch = state.tocTab === 'search';

  els.tocSearchWrap.style.display = isToc ? 'flex' : 'none';
  if (els.fullSearchWrap) els.fullSearchWrap.style.display = isSearch ? 'flex' : 'none';
  els.tocList.hidden = !isToc;
  els.bookmarkList.hidden = !isBookmarks;
  if (els.noteList) els.noteList.hidden = !isNotes;
  if (els.fullSearchList) els.fullSearchList.hidden = !isSearch;

  if (isToc) {
    renderToc(els.tocSearchInput.value.trim(), { centerActive: true });
  } else if (isBookmarks) {
    els.tocSummary.textContent = `当前书籍共 ${getBookmarks().length} 个书签`;
    renderBookmarks();
  } else if (isNotes) {
    els.tocSummary.textContent = `当前书籍共 ${getBookNotes().length} 条划线与笔记`;
    renderNotesList();
  } else if (isSearch) {
    const currentQuery = (els.fullSearchInput?.value || '').trim();
    if (currentQuery) {
      runFullTextSearch(currentQuery);
    } else {
      renderFullSearchResults(null);
    }
  }
}

function renderToc(filterText = els.tocSearchInput.value.trim(), { centerActive = true } = {}) {
  const book = state.currentBook;
  if (!book) return;

  const total = book.chapters.length;
  els.tocSummary.textContent = book.autoDetected
    ? `已识别 ${total} 个章节`
    : `未检测到标准章节名，已智能分为 ${total} 节`;

  els.btnToggleTocOrder.textContent = state.tocReversed ? '正序' : '倒序';
  els.btnToggleTocOrder.classList.toggle('active', state.tocReversed);

  const keyword = filterText.trim().toLowerCase();
  const matchedIndices = [];

  for (let i = 0; i < total; i += 1) {
    const idx = state.tocReversed ? total - 1 - i : i;
    const ch = book.chapters[idx];
    if (keyword && !ch.title.toLowerCase().includes(keyword)) continue;
    matchedIndices.push(idx);
  }

  if (matchedIndices.length === 0) {
    tocVirtual.enabled = false;
    tocVirtual.indices = [];
    els.tocList.innerHTML = '<div class="empty-state">未找到匹配的章节</div>';
    return;
  }

  // 超过 200 章时启用定高虚拟滚动列表（仅渲染可视区上下缓冲约 40 个 DOM 节点）
  if (matchedIndices.length > TOC_VIRTUAL_THRESHOLD) {
    tocVirtual.enabled = true;
    tocVirtual.indices = matchedIndices;
    tocVirtual.lastStart = -1;
    tocVirtual.lastEnd = -1;

    const spacer = document.createElement('div');
    spacer.className = 'toc-virtual-spacer';
    spacer.style.height = `${matchedIndices.length * TOC_ITEM_HEIGHT}px`;

    const win = document.createElement('div');
    win.className = 'toc-virtual-window';
    spacer.appendChild(win);

    tocVirtual.spacerEl = spacer;
    tocVirtual.windowEl = win;
    els.tocList.replaceChildren(spacer);

    if (centerActive) {
      let activePos = -1;
      if (!keyword) {
        activePos = state.tocReversed
          ? total - 1 - state.currentChapterIndex
          : state.currentChapterIndex;
      } else {
        activePos = matchedIndices.indexOf(state.currentChapterIndex);
      }

      if (activePos >= 0) {
        const listH = els.tocList.clientHeight || els.readerApp.clientHeight || 560;
        const targetTop = activePos * TOC_ITEM_HEIGHT - (listH - TOC_ITEM_HEIGHT) / 2;
        els.tocList.scrollTop = Math.max(0, Math.round(targetTop));
      } else {
        els.tocList.scrollTop = 0;
      }
    } else {
      els.tocList.scrollTop = 0;
    }

    renderVirtualTocWindow(true);
    return;
  }

  tocVirtual.enabled = false;
  tocVirtual.indices = [];
  tocVirtual.spacerEl = null;
  tocVirtual.windowEl = null;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < matchedIndices.length; i += 1) {
    const idx = matchedIndices[i];
    const ch = book.chapters[idx];
    frag.appendChild(
      createTocItemButton(idx, ch.title, ch.wordCount, idx === state.currentChapterIndex)
    );
  }

  els.tocList.replaceChildren(frag);

  if (centerActive) {
    const activeItem = els.tocList.querySelector('.toc-item.active');
    if (activeItem) {
      activeItem.scrollIntoView({ block: 'center' });
    } else {
      els.tocList.scrollTop = 0;
    }
  } else {
    els.tocList.scrollTop = 0;
  }
}

// ===========================
// 自定义章节正则面板
// ===========================
function renderRegexPresets() {
  const frag = document.createDocumentFragment();
  for (const preset of REGEX_PRESETS) {
    const btn = document.createElement('button');
    btn.className = 'preset-chip';
    btn.type = 'button';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      els.regexInput.value = preset.pattern;
      scheduleRegexValidation({ immediate: true });
    });
    frag.appendChild(btn);
  }
  els.regexPresets.innerHTML = '';
  els.regexPresets.appendChild(frag);
}

function validateRegexSyntaxSync(raw) {
  if (!raw) {
    return { valid: true, empty: true, error: null };
  }
  const { regex, error } = compileCustomRegex(raw);
  if (error || !regex) {
    return { valid: false, empty: false, error: error || '无效的正则表达式' };
  }
  return { valid: true, empty: false, error: null };
}

async function runAsyncRegexPreview(raw, mode) {
  if (!state.currentBook) {
    els.regexStatus.className = 'regex-status ok';
    els.regexStatus.textContent = '语法有效';
    return;
  }

  const { textKey, getRawText } = getBookSourceForWorker(state.currentBook);
  const sendPreview = async (forceText = false) => {
    const worker = ensureParserWorker();
    const includeText = forceText || worker._cachedTextKey !== textKey;
    const payload = {
      type: 'preview',
      textKey,
      options: { customRegexStr: raw, customRegexMode: mode }
    };
    if (includeText) {
      payload.rawText = getRawText();
      worker._cachedTextKey = textKey;
    }
    return runParserWorkerTask(payload, {
      timeoutMs: WORKER_REGEX_TIMEOUT_MS,
      onNeedText: () => sendPreview(true)
    });
  };

  try {
    const preview = await sendPreview(false);
    // 若等待期间输入已变化则丢弃旧结果
    if (els.regexInput.value.trim() !== raw || (state.settings.customRegexMode || 'append') !== mode) {
      return;
    }
    if (preview.error) {
      els.regexStatus.className = 'regex-status err';
      els.regexStatus.textContent = `语法错误：${preview.error}`;
      return;
    }
    state.regexTimedOutKey = null;
    els.regexStatus.className = 'regex-status ok';
    els.regexStatus.textContent = preview.autoDetected
      ? `语法有效 · 预计识别 ${preview.chapterCount} 个章节`
      : `未命中章节标题 · 将按字数分为 ${preview.chapterCount} 节`;
  } catch (err) {
    if (err?.code === 'SUPERSEDED') return;
    if (els.regexInput.value.trim() !== raw) return;
    if (err?.code === 'WORKER_TIMEOUT') {
      state.regexTimedOutKey = `${raw}::${mode}`;
      els.regexStatus.className = 'regex-status err';
      els.regexStatus.textContent = '正则回溯过慢，请简化表达式';
    } else {
      els.regexStatus.className = 'regex-status err';
      els.regexStatus.textContent = `预览失败：${err?.message || '未知错误'}`;
    }
  }
}

function scheduleRegexValidation({ immediate = false } = {}) {
  clearTimeout(regexDebounceTimer);
  const raw = els.regexInput.value.trim();
  const mode = state.settings.customRegexMode || 'append';

  if (!raw) {
    state.regexTimedOutKey = null;
    els.regexStatus.className = 'regex-status';
    els.regexStatus.textContent = '未填写自定义规则，将使用内置中英文章节规则';
    return true;
  }

  const syntax = validateRegexSyntaxSync(raw);
  if (!syntax.valid) {
    state.regexTimedOutKey = null;
    els.regexStatus.className = 'regex-status err';
    els.regexStatus.textContent = `语法错误：${syntax.error}`;
    return false;
  }

  if (!state.currentBook) {
    els.regexStatus.className = 'regex-status ok';
    els.regexStatus.textContent = '语法有效';
    return true;
  }

  els.regexStatus.className = 'regex-status';
  els.regexStatus.textContent = '正在后台检测匹配章节...';

  if (immediate) {
    runAsyncRegexPreview(raw, mode);
  } else {
    regexDebounceTimer = setTimeout(() => {
      runAsyncRegexPreview(raw, mode);
    }, REGEX_DEBOUNCE_MS);
  }
  return true;
}

export function syncRegexPanel() {
  els.regexInput.value = state.settings.customChapterRegex || '';
  els.regexModeRow.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.regexmode === (state.settings.customRegexMode || 'append'));
  });
  scheduleRegexValidation({ immediate: true });
}

function buildBookMigrationPayload(book, oldChapterIndex, oldRatio, currentExcerpt) {
  const oldChapters = Array.isArray(book.chapters) ? book.chapters : [];
  const prefixWords = new Array(oldChapters.length);
  let totalWords = 0;
  for (let i = 0; i < oldChapters.length; i += 1) {
    prefixWords[i] = totalWords;
    const ch = oldChapters[i];
    const w = typeof ch?.wordCount === 'number'
      ? ch.wordCount
      : String(ch?.content || '').replace(/\s+/g, '').length;
    totalWords += w;
  }

  const readingTarget = buildPositionAnchorTarget(
    oldChapters,
    prefixWords,
    totalWords,
    oldChapterIndex,
    oldRatio,
    currentExcerpt
  );

  const existingBookmarks = Array.isArray(book.bookmarks) ? book.bookmarks : [];
  const bookmarkTargets = existingBookmarks.map((bm) => ({
    bookmark: bm,
    target: buildPositionAnchorTarget(
      oldChapters,
      prefixWords,
      totalWords,
      bm.chapterIndex,
      bm.ratio || 0,
      bm.excerpt || ''
    )
  }));

  const existingNotes = Array.isArray(book.notes) ? book.notes : [];
  const noteTargets = existingNotes.map((note) => ({
    note,
    target: buildPositionAnchorTarget(
      oldChapters,
      prefixWords,
      totalWords,
      note.chapterIndex,
      note.ratio || 0,
      (note.quote || '').slice(0, 60)
    )
  }));

  return { readingTarget, bookmarkTargets, noteTargets };
}

async function applyCustomRegexAndReparse() {
  clearTimeout(regexDebounceTimer);
  const customRegexStr = els.regexInput.value.trim();
  const customRegexMode = state.settings.customRegexMode || 'append';
  const syntax = validateRegexSyntaxSync(customRegexStr);

  if (!syntax.valid) {
    els.regexStatus.className = 'regex-status err';
    els.regexStatus.textContent = `语法错误：${syntax.error}`;
    showToast('请先修正正则表达式语法');
    return;
  }

  if (customRegexStr && state.regexTimedOutKey === `${customRegexStr}::${customRegexMode}`) {
    els.regexStatus.className = 'regex-status err';
    els.regexStatus.textContent = '正则回溯过慢，请简化表达式';
    showToast('正则回溯过慢，请简化表达式');
    return;
  }

  const book = state.currentBook;
  if (!book) {
    state.settings.customChapterRegex = customRegexStr;
    saveSettings(state.settings);
    showToast('正则规则已保存');
    hooks.onOpenPanel(null);
    hooks.onSetHudVisible(false);
    return;
  }

  const oldChapters = Array.isArray(book.chapters) ? book.chapters : [];
  const oldChapterIndex = state.currentChapterIndex;
  const oldRatio = getCurrentProgressRatio();
  const currentExcerpt = extractCurrentExcerpt();
  const migration = buildBookMigrationPayload(book, oldChapterIndex, oldRatio, currentExcerpt);
  const { textKey, getRawText } = getBookSourceForWorker(book);

  els.btnApplyRegex.disabled = true;
  const prevBtnLabel = els.btnApplyRegex.textContent;
  els.btnApplyRegex.textContent = '正在重新分章...';

  const sendReparse = async (forceText = false) => {
    const worker = ensureParserWorker();
    const includeText = forceText || worker._cachedTextKey !== textKey;
    const payload = {
      type: 'parseText',
      textKey,
      bookTitle: book.title,
      options: { customRegexStr, customRegexMode },
      migration
    };
    if (includeText) {
      payload.rawText = getRawText();
      worker._cachedTextKey = textKey;
    }
    return runParserWorkerTask(payload, {
      timeoutMs: customRegexStr ? WORKER_REGEX_TIMEOUT_MS : WORKER_IMPORT_TIMEOUT_MS,
      onNeedText: () => sendReparse(true)
    });
  };

  try {
    const parsed = await sendReparse(false);

    state.settings.customChapterRegex = customRegexStr;
    saveSettings(state.settings);

    const migratedProgress = parsed.migratedProgress || { chapterIndex: 0, ratio: 0 };
    const migratedBookmarks = Array.isArray(parsed.migratedBookmarks) ? parsed.migratedBookmarks : [];
    const migratedNotes = Array.isArray(parsed.migratedNotes)
      ? parsed.migratedNotes
      : Array.isArray(book.notes)
        ? book.notes
        : [];

    const chaptersChanged =
      oldChapters.length !== parsed.chapters.length ||
      oldChapters.some(
        (ch, idx) =>
          ch.title !== parsed.chapters[idx]?.title ||
          ch.wordCount !== parsed.chapters[idx]?.wordCount
      );

    // 若章节结构发生变化，清理绑定旧章节下标的前情提要与人物图谱缓存，避免错位或剧透
    if (chaptersChanged) {
      if (state.aiAbortController) {
        state.aiAbortController.abort();
        state.aiAbortController = null;
      }
      await clearBookAiCache(book.id).catch(() => {});
      state.aiGraph = null;
      els.aiQaAnswer.hidden = true;
      els.aiQaAnswer.textContent = '';
    }

    book.chapters = parsed.chapters;
    book.autoDetected = parsed.autoDetected;
    book.bookmarks = migratedBookmarks;
    book.notes = migratedNotes;
    book.lastChapterIndex = migratedProgress.chapterIndex;
    book.lastProgressRatio = migratedProgress.ratio;
    book.lastScrollTop = 0;
    book._contentVersion = (book._contentVersion || 0) + 1;
    lastFullSearchKey = '';
    lastFullSearchResult = null;
    updateNoteCount();

    hooks.onInvalidatePrevChapterCache();
    hooks.onClearJumpUndo();
    await saveBook(book).catch(() => {});
    hooks.onRenderChapter(migratedProgress.chapterIndex, { ratio: migratedProgress.ratio });
    showToast(`已重新分章：共 ${parsed.chapters.length} 章（进度与书签已同步）`);
    hooks.onOpenPanel(null);
    hooks.onSetHudVisible(false);
  } catch (err) {
    if (err?.code === 'SUPERSEDED') return;
    if (err?.code === 'WORKER_TIMEOUT') {
      state.regexTimedOutKey = `${customRegexStr}::${customRegexMode}`;
      els.regexStatus.className = 'regex-status err';
      els.regexStatus.textContent = '正则回溯过慢，请简化表达式';
      showToast('正则回溯过慢，请简化表达式');
    } else {
      console.error(err);
      showToast(`重新分章失败：${err?.message || '请检查正则表达式'}`);
    }
  } finally {
    els.btnApplyRegex.disabled = false;
    els.btnApplyRegex.textContent = prevBtnLabel;
  }
}

export function initTocDrawer(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };
  renderRegexPresets();

  // 书签按钮 & 目录/书签 Tab
  els.btnToggleBookmark.addEventListener('click', () => toggleCurrentBookmark());
  els.tocTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.drawer-tab');
    if (tab) switchTocTab(tab.dataset.tab);
  });

  // 自定义正则面板事件（250ms 防抖 + Worker 超时熔断）
  els.btnOpenRegexFromSettings.addEventListener('click', () => hooks.onOpenPanel('regex'));
  els.btnOpenRegexFromToc.addEventListener('click', () => hooks.onOpenPanel('regex'));
  els.btnCloseRegex.addEventListener('click', () => hooks.onOpenPanel(null));
  els.regexInput.addEventListener('input', () => scheduleRegexValidation({ immediate: false }));
  els.regexModeRow.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill-btn');
    if (!btn) return;
    state.settings.customRegexMode = btn.dataset.regexmode;
    els.regexModeRow.querySelectorAll('.pill-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.regexmode === state.settings.customRegexMode);
    });
    scheduleRegexValidation({ immediate: true });
  });
  els.btnResetRegex.addEventListener('click', () => {
    els.regexInput.value = '';
    state.settings.customRegexMode = 'append';
    syncRegexPanel();
  });
  els.btnApplyRegex.addEventListener('click', () => applyCustomRegexAndReparse());

  // 目录事件委托、虚拟滚动与 150ms 搜索防抖
  els.tocList.addEventListener('click', (e) => {
    const btn = e.target.closest('.toc-item');
    if (!btn) return;
    const idx = Number(btn.dataset.chapterIndex);
    if (!Number.isNaN(idx)) hooks.onGoToChapter(idx, { page: 0, scrollTop: 0, recordJump: true });
  });

  els.tocList.addEventListener('scroll', () => {
    if (!tocVirtual.enabled) return;
    if (!tocVirtual.rafId) {
      tocVirtual.rafId = requestAnimationFrame(() => {
        tocVirtual.rafId = 0;
        renderVirtualTocWindow();
      });
    }
  }, { passive: true });

  let tocSearchTimer = null;
  els.tocSearchInput.addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(tocSearchTimer);
    tocSearchTimer = setTimeout(() => {
      const trimmed = val.trim();
      renderToc(trimmed, { centerActive: !trimmed });
    }, 150);
  });

  els.btnToggleTocOrder.addEventListener('click', () => {
    state.tocReversed = !state.tocReversed;
    renderToc(els.tocSearchInput.value.trim(), { centerActive: true });
  });

  els.btnTocTop.addEventListener('click', () => {
    if (tocVirtual.enabled && els.tocList.scrollTop > 2400) {
      els.tocList.scrollTop = 960;
      renderVirtualTocWindow(true);
    }
    els.tocList.scrollTo({ top: 0, behavior: 'smooth' });
  });

  els.btnTocBottom.addEventListener('click', () => {
    const maxTop = Math.max(0, els.tocList.scrollHeight - els.tocList.clientHeight);
    if (tocVirtual.enabled && maxTop - els.tocList.scrollTop > 2400) {
      els.tocList.scrollTop = Math.max(0, maxTop - 960);
      renderVirtualTocWindow(true);
    }
    els.tocList.scrollTo({ top: els.tocList.scrollHeight, behavior: 'smooth' });
  });

  // 全文搜索输入防抖与清空
  if (els.fullSearchInput) {
    els.fullSearchInput.addEventListener('input', (e) => {
      const val = e.target.value;
      clearTimeout(fullSearchDebounceTimer);
      fullSearchDebounceTimer = setTimeout(() => {
        runFullTextSearch(val);
      }, FULL_SEARCH_DEBOUNCE_MS);
    });

    els.fullSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(fullSearchDebounceTimer);
        runFullTextSearch(els.fullSearchInput.value);
      }
    });
  }

  if (els.btnClearFullSearch) {
    els.btnClearFullSearch.addEventListener('click', () => {
      resetFullSearchState();
      if (state.tocTab === 'search') {
        els.tocSummary.textContent = '输入关键词扫描全书章节';
        els.fullSearchInput?.focus();
      }
    });
  }
}
