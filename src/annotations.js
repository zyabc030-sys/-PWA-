import {
  els,
  getCurrentProgressRatio,
  isPaginatedMode,
  showToast,
  state
} from './state.js';
import { saveBookMeta } from './storage.js';

export const HIGHLIGHT_COLORS = [
  { id: 'amber', label: '琥珀黄' },
  { id: 'green', label: '青竹绿' },
  { id: 'blue', label: '晴空蓝' },
  { id: 'rose', label: '绯樱粉' }
];

let hooks = {
  onGoToChapter: () => {},
  onOpenPanel: () => {},
  onSetHudVisible: () => {},
  onInvalidatePrevChapterCache: () => {},
  onRecalcPagination: () => {}
};

let activeMenuTarget = null; // { paraEl, chapterIndex, paragraphIndex, text }
let editingContext = null;   // { noteId, chapterIndex, chapterTitle, paragraphIndex, ratio, quote, color }

export function getBookNotes(book = state.currentBook) {
  return Array.isArray(book?.notes) ? book.notes : [];
}

export function getChapterNotesMap(book, chapterIndex) {
  const map = new Map();
  const notes = getBookNotes(book);
  for (const item of notes) {
    if (item.chapterIndex === chapterIndex && typeof item.paragraphIndex === 'number') {
      map.set(item.paragraphIndex, item);
    }
  }
  return map;
}

export function findNoteForParagraph(chapterIndex, paragraphIndex, book = state.currentBook) {
  return getBookNotes(book).find(
    (item) => item.chapterIndex === chapterIndex && item.paragraphIndex === paragraphIndex
  ) || null;
}

export function updateNoteCount() {
  if (els.noteCount) {
    els.noteCount.textContent = String(getBookNotes().length);
  }
}

export function isParagraphMenuOpen() {
  return Boolean(activeMenuTarget);
}

/**
 * 为单个段落元素同步高亮样式与批注角标
 */
export function applyParagraphHighlightStyle(paraEl, noteItem) {
  if (!paraEl) return;
  const oldBadge = paraEl.querySelector('.para-note-badge');
  if (oldBadge) oldBadge.remove();

  if (!noteItem) {
    paraEl.classList.remove('is-highlighted', 'has-note');
    delete paraEl.dataset.highlightColor;
    return;
  }

  paraEl.classList.add('is-highlighted');
  paraEl.dataset.highlightColor = noteItem.color || 'amber';

  if (noteItem.note && noteItem.note.trim()) {
    paraEl.classList.add('has-note');
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'para-note-badge';
    badge.title = '查看或编辑批注';
    badge.setAttribute('aria-label', '查看或编辑批注');
    badge.textContent = '📝';
    badge.dataset.noteId = noteItem.id;
    paraEl.appendChild(badge);
  } else {
    paraEl.classList.remove('has-note');
  }
}

/**
 * 同步当前已渲染章节的全部段落高亮与批注角标
 */
export function syncCurrentChapterHighlights({ recalc = false } = {}) {
  const book = state.currentBook;
  if (!book || !els.readerArticle) return;
  const map = getChapterNotesMap(book, state.currentChapterIndex);
  const paragraphs = els.readerArticle.querySelectorAll('.chapter-paragraph');
  for (const p of paragraphs) {
    const pIdx = Number(p.dataset.paraIndex);
    applyParagraphHighlightStyle(p, Number.isNaN(pIdx) ? null : map.get(pIdx) || null);
  }
  hooks.onInvalidatePrevChapterCache();
  if (recalc && isPaginatedMode()) {
    const ratio = getCurrentProgressRatio();
    requestAnimationFrame(() => hooks.onRecalcPagination(ratio));
  }
}

function extractParagraphPlainText(paraEl) {
  if (!paraEl) return '';
  const clone = paraEl.cloneNode(true);
  clone.querySelectorAll('.para-note-badge').forEach((node) => node.remove());
  return clone.textContent.trim();
}

function estimateParagraphRatio(chapterIndex, paragraphIndex) {
  const book = state.currentBook;
  const chapter = book?.chapters?.[chapterIndex];
  if (!chapter) return getCurrentProgressRatio();
  const paragraphs = String(chapter.content || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length <= 1) return 0;
  const totalChars = Math.max(1, paragraphs.reduce((sum, s) => sum + s.length, 0));
  let beforeChars = 0;
  const clamped = Math.max(0, Math.min(paragraphIndex, paragraphs.length - 1));
  for (let i = 0; i < clamped; i += 1) {
    beforeChars += paragraphs[i].length;
  }
  return Number(Math.max(0, Math.min(1, beforeChars / totalChars)).toFixed(4));
}

async function copyTextToClipboard(text) {
  if (!text) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退到 execCommand
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function positionParagraphMenu(paraEl, anchorPoint = null) {
  const menu = els.paraMenu;
  const appRect = els.readerApp.getBoundingClientRect();
  const paraRect = paraEl.getBoundingClientRect();

  // 先临时展示以测量实际宽高
  menu.classList.add('open');
  menu.setAttribute('aria-hidden', 'false');
  const menuW = menu.offsetWidth || 240;
  const menuH = menu.offsetHeight || 82;

  const anchorX = anchorPoint && typeof anchorPoint.clientX === 'number'
    ? anchorPoint.clientX - appRect.left
    : (paraRect.left + paraRect.right) / 2 - appRect.left;

  const minLeft = 10;
  const maxLeft = Math.max(minLeft, appRect.width - menuW - 10);
  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(anchorX - menuW / 2)));

  // 优先显示在段落（或按压点）上方；空间不足时改放下方
  const topBound = 46;
  const bottomBound = appRect.height - 16;
  const refTop = anchorPoint && typeof anchorPoint.clientY === 'number'
    ? Math.min(paraRect.top, anchorPoint.clientY) - appRect.top
    : paraRect.top - appRect.top;
  const refBottom = anchorPoint && typeof anchorPoint.clientY === 'number'
    ? Math.max(paraRect.bottom, anchorPoint.clientY) - appRect.top
    : paraRect.bottom - appRect.top;

  let top = Math.round(refTop - menuH - 12);
  let placement = 'above';
  if (top < topBound) {
    top = Math.round(refBottom + 12);
    placement = 'below';
    if (top + menuH > bottomBound) {
      top = Math.max(topBound, Math.round((appRect.height - menuH) / 2));
      placement = 'center';
    }
  }

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.dataset.placement = placement;
}

export function closeParagraphMenu() {
  if (activeMenuTarget?.paraEl) {
    activeMenuTarget.paraEl.classList.remove('is-selected-para');
  }
  activeMenuTarget = null;
  if (els.paraMenu) {
    els.paraMenu.classList.remove('open');
    els.paraMenu.setAttribute('aria-hidden', 'true');
  }
}

export function openParagraphMenu(paraEl, anchorPoint = null) {
  if (!paraEl || !state.currentBook) return;
  const paragraphIndex = Number(paraEl.dataset.paraIndex);
  if (Number.isNaN(paragraphIndex)) return;

  const text = extractParagraphPlainText(paraEl);
  if (!text) return;

  // 若 HUD 或其他面板开着，先收起
  if (state.hudVisible) hooks.onSetHudVisible(false);
  if (state.activePanel) hooks.onOpenPanel(null);

  closeParagraphMenu();
  paraEl.classList.add('is-selected-para');

  const chapterIndex = state.currentChapterIndex;
  activeMenuTarget = { paraEl, chapterIndex, paragraphIndex, text };

  const existing = findNoteForParagraph(chapterIndex, paragraphIndex);
  els.btnParaHighlight.textContent = existing ? '取消划线' : '高亮划线';
  els.btnParaHighlight.classList.toggle('active', Boolean(existing));
  els.btnParaNote.textContent = existing?.note ? '编辑批注' : '写批注';

  const activeColor = existing?.color || 'amber';
  els.paraColorRow.querySelectorAll('.para-color-dot').forEach((dot) => {
    dot.classList.toggle('active', Boolean(existing) && dot.dataset.color === activeColor);
  });

  positionParagraphMenu(paraEl, anchorPoint);
}

async function upsertParagraphHighlight(color = 'amber', { toggleOffIfExists = false } = {}) {
  const book = state.currentBook;
  if (!book || !activeMenuTarget) return;
  if (!Array.isArray(book.notes)) book.notes = [];

  const { paraEl, chapterIndex, paragraphIndex, text } = activeMenuTarget;
  const existing = findNoteForParagraph(chapterIndex, paragraphIndex, book);
  const now = Date.now();

  if (existing && toggleOffIfExists) {
    book.notes = book.notes.filter((n) => n.id !== existing.id);
    applyParagraphHighlightStyle(paraEl, null);
    hooks.onInvalidatePrevChapterCache();
    updateNoteCount();
    await saveBookMeta(book).catch(() => {});
    if (state.activePanel === 'toc' && state.tocTab === 'notes') renderNotesList();
    showToast(existing.note ? '已移除划线与批注' : '已取消高亮划线');
    closeParagraphMenu();
    return;
  }

  let updatedItem = existing;
  if (existing) {
    existing.color = color;
    existing.updatedAt = now;
  } else {
    const ch = book.chapters[chapterIndex];
    updatedItem = {
      id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
      chapterIndex,
      chapterTitle: ch?.title || `第 ${chapterIndex + 1} 章`,
      paragraphIndex,
      ratio: estimateParagraphRatio(chapterIndex, paragraphIndex),
      quote: text,
      note: '',
      color,
      createdAt: now,
      updatedAt: now
    };
    book.notes.unshift(updatedItem);
  }

  applyParagraphHighlightStyle(paraEl, updatedItem);
  hooks.onInvalidatePrevChapterCache();
  updateNoteCount();
  await saveBookMeta(book).catch(() => {});
  if (state.activePanel === 'toc' && state.tocTab === 'notes') renderNotesList();
  showToast(existing ? '已切换划线颜色' : '已添加高亮划线');
  closeParagraphMenu();
}

export function openNoteEditor(context) {
  const book = state.currentBook;
  if (!book || !context) return;

  closeParagraphMenu();

  const existing = context.noteId
    ? getBookNotes(book).find((n) => n.id === context.noteId)
    : findNoteForParagraph(context.chapterIndex, context.paragraphIndex, book);

  const chapterIndex = existing ? existing.chapterIndex : context.chapterIndex;
  const ch = book.chapters[chapterIndex];
  const paragraphIndex = existing ? existing.paragraphIndex : context.paragraphIndex;
  const quote = existing?.quote || context.quote || '';
  const color = existing?.color || context.color || 'amber';

  editingContext = {
    noteId: existing?.id || null,
    chapterIndex,
    chapterTitle: existing?.chapterTitle || ch?.title || `第 ${chapterIndex + 1} 章`,
    paragraphIndex,
    ratio: typeof existing?.ratio === 'number'
      ? existing.ratio
      : estimateParagraphRatio(chapterIndex, paragraphIndex),
    quote,
    color
  };

  els.noteEditorQuote.textContent = quote;
  els.noteEditorInput.value = existing?.note || '';
  els.btnDeleteNoteEditor.hidden = !existing;
  els.noteEditorColors.querySelectorAll('.para-color-dot').forEach((dot) => {
    dot.classList.toggle('active', dot.dataset.color === color);
  });

  hooks.onOpenPanel('noteEditor');
  requestAnimationFrame(() => {
    els.noteEditorInput.focus();
  });
}

async function saveNoteFromEditor() {
  const book = state.currentBook;
  if (!book || !editingContext) return;
  if (!Array.isArray(book.notes)) book.notes = [];

  const noteText = els.noteEditorInput.value.trim();
  const now = Date.now();
  let item = editingContext.noteId
    ? book.notes.find((n) => n.id === editingContext.noteId)
    : findNoteForParagraph(editingContext.chapterIndex, editingContext.paragraphIndex, book);

  if (item) {
    item.note = noteText;
    item.color = editingContext.color || 'amber';
    item.updatedAt = now;
  } else {
    item = {
      id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
      chapterIndex: editingContext.chapterIndex,
      chapterTitle: editingContext.chapterTitle,
      paragraphIndex: editingContext.paragraphIndex,
      ratio: editingContext.ratio,
      quote: editingContext.quote,
      note: noteText,
      color: editingContext.color || 'amber',
      createdAt: now,
      updatedAt: now
    };
    book.notes.unshift(item);
  }

  const targetChapter = editingContext.chapterIndex;
  editingContext = null;

  updateNoteCount();
  await saveBookMeta(book).catch(() => {});
  if (targetChapter === state.currentChapterIndex) {
    syncCurrentChapterHighlights({ recalc: true });
  } else {
    hooks.onInvalidatePrevChapterCache();
  }
  hooks.onOpenPanel(null);
  if (state.tocTab === 'notes') renderNotesList();
  showToast(noteText ? '批注笔记已保存' : '已保存为高亮划线');
}

async function deleteNoteFromEditor() {
  const book = state.currentBook;
  if (!book || !editingContext?.noteId) return;

  const targetChapter = editingContext.chapterIndex;
  book.notes = getBookNotes(book).filter((n) => n.id !== editingContext.noteId);
  editingContext = null;

  updateNoteCount();
  await saveBookMeta(book).catch(() => {});
  if (targetChapter === state.currentChapterIndex) {
    syncCurrentChapterHighlights({ recalc: true });
  } else {
    hooks.onInvalidatePrevChapterCache();
  }
  hooks.onOpenPanel(null);
  if (state.tocTab === 'notes') renderNotesList();
  showToast('已删除划线与笔记');
}

export function renderNotesList() {
  const notes = getBookNotes();
  updateNoteCount();

  if (!els.noteList) return;

  if (notes.length === 0) {
    els.noteList.innerHTML =
      '<div class="empty-state">暂无划线与笔记<br/>在正文中长按任意段落即可划线或写批注</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of notes) {
    const card = document.createElement('div');
    card.className = 'note-item';
    card.dataset.color = item.color || 'amber';

    const timeStr = new Date(item.updatedAt || item.createdAt || Date.now()).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    const top = document.createElement('div');
    top.className = 'note-item-top';

    const chSpan = document.createElement('span');
    chSpan.className = 'note-item-chapter';
    chSpan.textContent = item.chapterTitle || `第 ${(item.chapterIndex || 0) + 1} 章`;

    const actions = document.createElement('div');
    actions.className = 'note-item-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'note-mini-btn';
    editBtn.title = '编辑批注';
    editBtn.textContent = item.note ? '编辑' : '写批注';
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openNoteEditor({ noteId: item.id });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'book-delete-btn';
    delBtn.title = '删除笔记';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const book = state.currentBook;
      if (!book) return;
      book.notes = getBookNotes(book).filter((n) => n.id !== item.id);
      await saveBookMeta(book).catch(() => {});
      updateNoteCount();
      if (item.chapterIndex === state.currentChapterIndex) {
        syncCurrentChapterHighlights({ recalc: true });
      }
      renderNotesList();
      if (els.tocSummary && state.tocTab === 'notes') {
        els.tocSummary.textContent = `当前书籍共 ${getBookNotes(book).length} 条划线与笔记`;
      }
      showToast('已删除该条笔记');
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    top.appendChild(chSpan);
    top.appendChild(actions);

    const quoteEl = document.createElement('div');
    quoteEl.className = 'note-item-quote';
    quoteEl.textContent = item.quote || '（无摘录内容）';

    card.appendChild(top);
    card.appendChild(quoteEl);

    if (item.note && item.note.trim()) {
      const commentEl = document.createElement('div');
      commentEl.className = 'note-item-comment';
      commentEl.textContent = item.note.trim();
      card.appendChild(commentEl);
    }

    const meta = document.createElement('div');
    meta.className = 'note-item-meta';
    const typeTag = document.createElement('span');
    typeTag.textContent = item.note && item.note.trim() ? '📝 批注笔记' : '🖍 高亮划线';
    const timeEl = document.createElement('span');
    timeEl.textContent = timeStr;
    meta.appendChild(typeTag);
    meta.appendChild(timeEl);
    card.appendChild(meta);

    card.addEventListener('click', () => {
      hooks.onGoToChapter(item.chapterIndex, {
        paragraphIndex: item.paragraphIndex,
        ratio: item.ratio || 0,
        recordJump: true
      });
    });

    frag.appendChild(card);
  }

  els.noteList.replaceChildren(frag);
}

export function initAnnotations(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };

  // 复制段落
  els.btnParaCopy.addEventListener('click', async (e) => {
    e.stopPropagation();
    const text = activeMenuTarget?.text || '';
    const ok = await copyTextToClipboard(text);
    closeParagraphMenu();
    showToast(ok ? '已复制段落内容' : '复制失败，请手动选择复制');
  });

  // 高亮划线 / 取消划线
  els.btnParaHighlight.addEventListener('click', (e) => {
    e.stopPropagation();
    upsertParagraphHighlight('amber', { toggleOffIfExists: true });
  });

  // 颜色圆点快速划线或换色
  els.paraColorRow.addEventListener('click', (e) => {
    const dot = e.target.closest('.para-color-dot');
    if (!dot) return;
    e.stopPropagation();
    upsertParagraphHighlight(dot.dataset.color || 'amber', { toggleOffIfExists: false });
  });

  // 写批注 / 编辑批注
  els.btnParaNote.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!activeMenuTarget) return;
    openNoteEditor({
      chapterIndex: activeMenuTarget.chapterIndex,
      paragraphIndex: activeMenuTarget.paragraphIndex,
      quote: activeMenuTarget.text
    });
  });

  // 点击正文段落内的 📝 角标直接打开批注编辑
  els.readerArticle.addEventListener('click', (e) => {
    const badge = e.target.closest('.para-note-badge');
    if (!badge) return;
    e.stopPropagation();
    const noteId = badge.dataset.noteId;
    if (noteId) {
      openNoteEditor({ noteId });
    }
  });

  // 批注编辑面板事件
  els.btnCloseNoteEditor.addEventListener('click', () => {
    editingContext = null;
    hooks.onOpenPanel(null);
  });
  els.btnCancelNoteEditor.addEventListener('click', () => {
    editingContext = null;
    hooks.onOpenPanel(null);
  });
  els.btnSaveNoteEditor.addEventListener('click', () => saveNoteFromEditor());
  els.btnDeleteNoteEditor.addEventListener('click', () => deleteNoteFromEditor());
  els.noteEditorColors.addEventListener('click', (e) => {
    const dot = e.target.closest('.para-color-dot');
    if (!dot || !editingContext) return;
    editingContext.color = dot.dataset.color || 'amber';
    els.noteEditorColors.querySelectorAll('.para-color-dot').forEach((d) => {
      d.classList.toggle('active', d.dataset.color === editingContext.color);
    });
  });

  // 点击菜单外部自动关闭气泡菜单
  document.addEventListener('pointerdown', (e) => {
    if (!activeMenuTarget) return;
    if (els.paraMenu.contains(e.target)) return;
    closeParagraphMenu();
  }, true);

  // ESC 关闭气泡菜单
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeMenuTarget) {
      closeParagraphMenu();
    }
  });
}
