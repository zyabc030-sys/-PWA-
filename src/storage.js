/**
 * 本地持久化存储模块
 * - 阅读偏好（主题、字号、行高、字体）存于 localStorage
 * - 书架元数据（book_meta）与章节正文（book_contents）分表存于 IndexedDB（消除双倍体积与全量加载）
 */

const SETTINGS_KEY = 'mojuan_reader_settings_v1';
const DB_NAME = 'mojuan_reader_db';
const DB_VERSION = 3;
const LEGACY_STORE_BOOKS = 'books';
const STORE_BOOK_META = 'book_meta';
const STORE_BOOK_CONTENTS = 'book_contents';
const STORE_SUMMARIES = 'ai_summaries';
const STORE_GRAPHS = 'character_graphs';

export const DEFAULT_SETTINGS = {
  theme: 'parchment', // 默认羊皮纸背景
  fontSize: 18,       // 默认 18px
  lineHeight: 1.85,
  paragraphGap: 0.85, // 段间距 (em)
  pagePaddingX: 22,   // 左右页边距 (px)
  fontFamily: 'serif',
  pageMode: 'page',   // page (仿真翻页) | slide (左右滑动) | scroll (上下滚动)
  volumeKeyTurnPage: false, // 音量键翻页（需 APK 原生壳或支持硬件键的设备）
  customChapterRegex: '',
  customRegexMode: 'append', // append | only
  currentBookId: 'sample-book-1',
  previewMode: 'phone', // phone | full
  phoneWidth: 390
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 忽略隐私模式等存储限制
  }
}

function normalizeChapters(chapters) {
  if (!Array.isArray(chapters)) return [];
  return chapters.map((ch, idx) => {
    const content = typeof ch?.content === 'string' ? ch.content : '';
    const item = {
      id: typeof ch?.id === 'number' ? ch.id : idx,
      title: ch?.title || `第 ${idx + 1} 章`,
      content,
      wordCount: typeof ch?.wordCount === 'number' ? ch.wordCount : content.replace(/\s+/g, '').length
    };
    if (ch?.syntheticTitle) {
      item.syntheticTitle = true;
    }
    return item;
  });
}

function fnv1aHashHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function computeTocFingerprint(toc, chapterCount = 0) {
  if (!Array.isArray(toc) || toc.length === 0) return '';
  const totalWords = toc.reduce((sum, item) => sum + (Number(item?.wordCount) || 0), 0);
  const first = toc[0]?.title || '';
  const mid = toc[Math.floor(toc.length / 2)]?.title || '';
  const last = toc[toc.length - 1]?.title || '';
  return `toc_${fnv1aHashHex(`${chapterCount || toc.length}|${totalWords}|${first}|${mid}|${last}`)}`;
}

export function computeBookFingerprint(chapters) {
  if (!Array.isArray(chapters) || chapters.length === 0) return '';
  const totalWords = chapters.reduce((sum, ch) => sum + (Number(ch?.wordCount) || 0), 0);
  const sampleText = (ch, fromEnd = false) => {
    const clean = String(ch?.content || '').replace(/\s+/g, '');
    return fromEnd ? clean.slice(-100) : clean.slice(0, 120);
  };
  const first = chapters[0];
  const mid = chapters[Math.floor(chapters.length / 2)];
  const last = chapters[chapters.length - 1];
  const payload = [
    chapters.length,
    totalWords,
    first?.title || '',
    sampleText(first, false),
    mid?.title || '',
    sampleText(mid, false),
    last?.title || '',
    sampleText(last, true)
  ].join('|');
  return `txt_${fnv1aHashHex(payload)}`;
}

function buildTocFromChapters(chapters) {
  return chapters.map((ch, idx) => ({
    id: typeof ch.id === 'number' ? ch.id : idx,
    title: ch.title,
    wordCount: ch.wordCount || 0
  }));
}

function buildBookMetaRecord(book, chaptersInput = null, updatedAt = Date.now()) {
  const chapters = chaptersInput || (Array.isArray(book.chapters) ? book.chapters : null);
  const hasCachedToc = Array.isArray(book.toc) && (!chapters || book.toc.length === chapters.length);
  const toc = hasCachedToc
    ? book.toc
    : chapters
      ? buildTocFromChapters(chapters)
      : [];
  const chapterCount = chapters
    ? chapters.length
    : typeof book.chapterCount === 'number'
      ? book.chapterCount
      : toc.length;
  const totalWordCount = toc.length > 0
    ? toc.reduce((sum, item) => sum + (Number(item?.wordCount) || 0), 0)
    : Number(book.totalWordCount) || 0;
  const fingerprint = chapters
    ? computeBookFingerprint(chapters)
    : (book.fingerprint || '');
  const tocFingerprint = computeTocFingerprint(toc, chapterCount) || book.tocFingerprint || '';

  return {
    id: book.id,
    title: book.title || '未命名小说',
    autoDetected: book.autoDetected !== false,
    chapterCount,
    totalWordCount,
    fingerprint,
    tocFingerprint,
    toc,
    bookmarks: Array.isArray(book.bookmarks) ? book.bookmarks : [],
    notes: Array.isArray(book.notes) ? book.notes : [],
    lastChapterIndex: book.lastChapterIndex || 0,
    lastScrollTop: book.lastScrollTop || 0,
    lastProgressRatio: typeof book.lastProgressRatio === 'number' ? book.lastProgressRatio : 0,
    updatedAt
  };
}

let dbPromise = null;
const IDB_OPEN_TIMEOUT_MS = 8000;
const IDB_TX_TIMEOUT_MS = 15000;

function formatIdbError(err, fallbackMsg = '本地数据库操作失败') {
  if (!err) return new Error(fallbackMsg);
  if (err.name === 'QuotaExceededError' || /quota/i.test(err.message || '')) {
    const quotaErr = new Error('手机浏览器存储空间不足，请先在书架删除部分旧书后重试');
    quotaErr.code = 'QUOTA_EXCEEDED';
    return quotaErr;
  }
  return err instanceof Error ? err : new Error(err.message || fallbackMsg);
}

function attachTxLifecycle(tx, resolve, reject, { onCompleteResult = undefined, timeoutMs = IDB_TX_TIMEOUT_MS } = {}) {
  let settled = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          tx.abort();
        } catch {
          // 忽略已结束的事务
        }
        const timeoutErr = new Error('本地数据库响应超时，请稍后重试');
        timeoutErr.code = 'IDB_TIMEOUT';
        reject(timeoutErr);
      }, timeoutMs)
    : null;

  const done = (fn, val) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    fn(val);
  };

  tx.oncomplete = () => done(resolve, typeof onCompleteResult === 'function' ? onCompleteResult() : onCompleteResult);
  tx.onerror = () => done(reject, formatIdbError(tx.error));
  tx.onabort = () => done(reject, formatIdbError(tx.error, '本地数据库写入被中断（可能存储空间不足）'));

  return { done };
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null;
      reject(new Error('当前浏览器不支持 IndexedDB 本地存储'));
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      dbPromise = null;
      const err = new Error('打开本地数据库超时');
      err.code = 'IDB_OPEN_TIMEOUT';
      reject(err);
    }, IDB_OPEN_TIMEOUT_MS);

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };

    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      dbPromise = null;
      finish(reject, formatIdbError(err, '无法打开本地数据库'));
      return;
    }

    req.onblocked = () => {
      // 旧标签页或挂起事务占用数据库锁时，避免无限静默等待
      dbPromise = null;
      const blockedErr = new Error('本地数据库被其他页面占用，请关闭重复打开的标签页后重试');
      blockedErr.code = 'IDB_BLOCKED';
      finish(reject, blockedErr);
    };

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const tx = e.target.transaction;

      const metaStore = db.objectStoreNames.contains(STORE_BOOK_META)
        ? tx.objectStore(STORE_BOOK_META)
        : db.createObjectStore(STORE_BOOK_META, { keyPath: 'id' });

      const contentStore = db.objectStoreNames.contains(STORE_BOOK_CONTENTS)
        ? tx.objectStore(STORE_BOOK_CONTENTS)
        : db.createObjectStore(STORE_BOOK_CONTENTS, { keyPath: 'bookId' });

      if (!db.objectStoreNames.contains(STORE_SUMMARIES)) {
        const summaryStore = db.createObjectStore(STORE_SUMMARIES, { keyPath: 'id' });
        summaryStore.createIndex('bookId', 'bookId', { unique: false });
      } else {
        const summaryStore = tx.objectStore(STORE_SUMMARIES);
        if (!summaryStore.indexNames.contains('bookId')) {
          summaryStore.createIndex('bookId', 'bookId', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains(STORE_GRAPHS)) {
        db.createObjectStore(STORE_GRAPHS, { keyPath: 'bookId' });
      }

      // 平滑迁移旧版 books 单表数据到 book_meta + book_contents，并清理冗余 rawText 与旧表空间
      if (db.objectStoreNames.contains(LEGACY_STORE_BOOKS)) {
        const legacyStore = tx.objectStore(LEGACY_STORE_BOOKS);
        const cursorReq = legacyStore.openCursor();
        cursorReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            const oldBook = cursor.value;
            if (oldBook && oldBook.id) {
              const chapters = normalizeChapters(oldBook.chapters);
              const ts = oldBook.updatedAt || Date.now();
              const meta = buildBookMetaRecord(oldBook, chapters, ts);
              metaStore.put(meta);
              contentStore.put({
                bookId: oldBook.id,
                chapters,
                updatedAt: ts
              });
            }
            cursor.continue();
          } else {
            try {
              db.deleteObjectStore(LEGACY_STORE_BOOKS);
            } catch {
              legacyStore.clear();
            }
          }
        };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        try {
          db.close();
        } catch {
          // 忽略关闭异常
        }
        return;
      }
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      finish(resolve, db);
    };
    req.onerror = () => {
      dbPromise = null;
      finish(reject, formatIdbError(req.error, '打开本地数据库失败'));
    };
  });
  return dbPromise;
}

/**
 * 获取书架全部书籍元数据（仅读 book_meta，不加载正文）
 */
export async function getAllBooks() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOK_META, 'readonly');
    const store = tx.objectStore(STORE_BOOK_META);
    const req = store.getAll();
    let result = [];
    req.onsuccess = () => {
      result = req.result || [];
      result.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    };
    attachTxLifecycle(tx, resolve, reject, { onCompleteResult: () => result });
  });
}

/**
 * 仅读取单本书籍元数据（不加载章节正文）
 */
export async function getBookMeta(id) {
  if (!id) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOK_META, 'readonly');
    const req = tx.objectStore(STORE_BOOK_META).get(id);
    let result = null;
    req.onsuccess = () => {
      result = req.result || null;
    };
    attachTxLifecycle(tx, resolve, reject, { onCompleteResult: () => result });
  });
}

/**
 * 按需读取单本书完整数据（合并 book_meta 与 book_contents）
 */
export async function getBook(id) {
  if (!id) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOK_META, STORE_BOOK_CONTENTS], 'readonly');
    const metaReq = tx.objectStore(STORE_BOOK_META).get(id);
    const contentReq = tx.objectStore(STORE_BOOK_CONTENTS).get(id);
    let meta = null;
    let contents = null;

    metaReq.onsuccess = () => {
      meta = metaReq.result || null;
    };
    contentReq.onsuccess = () => {
      contents = contentReq.result || null;
    };

    attachTxLifecycle(tx, resolve, reject, {
      onCompleteResult: () => {
        if (!meta) return null;
        const chapters = Array.isArray(contents?.chapters) ? contents.chapters : [];
        return {
          ...meta,
          chapterCount: chapters.length || meta.chapterCount || 0,
          chapters
        };
      }
    });
  });
}

/**
 * 保存完整书籍（同时写入 book_meta 与 book_contents，不冗余存储 rawText）
 */
export async function saveBook(book, { preNormalized = false } = {}) {
  if (!book || !book.id) return;
  const db = await openDB();
  const now = Date.now();
  const chapters = preNormalized && Array.isArray(book.chapters)
    ? book.chapters
    : normalizeChapters(book.chapters);
  const toc = buildTocFromChapters(chapters);
  const meta = buildBookMetaRecord({ ...book, toc, chapterCount: chapters.length }, chapters, now);

  // 同步清理内存对象上的冗余 rawText，并挂载轻量 toc 缓存供后续进度更新复用
  if ('rawText' in book) {
    delete book.rawText;
  }
  book.chapters = chapters;
  book.toc = toc;
  book.chapterCount = chapters.length;
  book.totalWordCount = meta.totalWordCount;
  book.fingerprint = meta.fingerprint;
  book.tocFingerprint = meta.tocFingerprint;
  book.updatedAt = now;

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_BOOK_META, STORE_BOOK_CONTENTS], 'readwrite');
    tx.objectStore(STORE_BOOK_META).put(meta);
    tx.objectStore(STORE_BOOK_CONTENTS).put({
      bookId: book.id,
      chapters,
      updatedAt: now
    });
    attachTxLifecycle(tx, resolve, reject, { timeoutMs: 30000 });
  });
}

/**
 * 仅更新书籍元数据（用于翻页进度、滚动位置与书签保存，免去重写数 MB 正文）
 */
export async function saveBookMeta(book) {
  if (!book || !book.id) return;
  const db = await openDB();
  const now = Date.now();
  const meta = buildBookMetaRecord(book, null, now);
  book.toc = meta.toc;
  book.chapterCount = meta.chapterCount;
  book.totalWordCount = meta.totalWordCount;
  book.fingerprint = meta.fingerprint;
  book.tocFingerprint = meta.tocFingerprint;
  book.updatedAt = now;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOK_META, 'readwrite');
    tx.objectStore(STORE_BOOK_META).put(meta);
    attachTxLifecycle(tx, resolve, reject);
  });
}

export async function deleteBook(id) {
  if (!id) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_BOOK_META, STORE_BOOK_CONTENTS, STORE_SUMMARIES, STORE_GRAPHS],
      'readwrite'
    );
    tx.objectStore(STORE_BOOK_META).delete(id);
    tx.objectStore(STORE_BOOK_CONTENTS).delete(id);
    tx.objectStore(STORE_GRAPHS).delete(id);

    const summaryStore = tx.objectStore(STORE_SUMMARIES);
    if (summaryStore.indexNames.contains('bookId')) {
      const idxReq = summaryStore.index('bookId').getAllKeys(id);
      idxReq.onsuccess = () => {
        for (const key of idxReq.result || []) {
          summaryStore.delete(key);
        }
      };
    }

    attachTxLifecycle(tx, resolve, reject);
  });
}

export async function clearBookAiCache(bookId) {
  if (!bookId) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_SUMMARIES, STORE_GRAPHS], 'readwrite');
    tx.objectStore(STORE_GRAPHS).delete(bookId);

    const summaryStore = tx.objectStore(STORE_SUMMARIES);
    if (summaryStore.indexNames.contains('bookId')) {
      const idxReq = summaryStore.index('bookId').getAllKeys(bookId);
      idxReq.onsuccess = () => {
        for (const key of idxReq.result || []) {
          summaryStore.delete(key);
        }
      };
    } else {
      const allReq = summaryStore.getAll();
      allReq.onsuccess = () => {
        for (const item of allReq.result || []) {
          if (item?.bookId === bookId || String(item?.id || '').startsWith(`${bookId}_summary_`)) {
            summaryStore.delete(item.id);
          }
        }
      };
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAiSummary(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SUMMARIES, 'readonly');
    const req = tx.objectStore(STORE_SUMMARIES).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAiSummary(summary) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SUMMARIES, 'readwrite');
    tx.objectStore(STORE_SUMMARIES).put({
      ...summary,
      updatedAt: Date.now()
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCharacterGraph(bookId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GRAPHS, 'readonly');
    const req = tx.objectStore(STORE_GRAPHS).get(bookId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCharacterGraph(graph) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GRAPHS, 'readwrite');
    tx.objectStore(STORE_GRAPHS).put({
      ...graph,
      updatedAt: Date.now()
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllAiSummaries() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SUMMARIES, 'readonly');
    const req = tx.objectStore(STORE_SUMMARIES).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllCharacterGraphs() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GRAPHS, 'readonly');
    const req = tx.objectStore(STORE_GRAPHS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAiSummariesBatch(summaries = []) {
  if (!Array.isArray(summaries) || summaries.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SUMMARIES, 'readwrite');
    const store = tx.objectStore(STORE_SUMMARIES);
    const now = Date.now();
    for (const item of summaries) {
      if (!item || !item.id) continue;
      store.put({
        ...item,
        updatedAt: item.updatedAt || now
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveCharacterGraphsBatch(graphs = []) {
  if (!Array.isArray(graphs) || graphs.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GRAPHS, 'readwrite');
    const store = tx.objectStore(STORE_GRAPHS);
    const now = Date.now();
    for (const graph of graphs) {
      if (!graph || !graph.bookId) continue;
      store.put({
        ...graph,
        updatedAt: graph.updatedAt || now
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
