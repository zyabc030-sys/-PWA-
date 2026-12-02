/**
 * 全文关键词搜索 Web Worker
 * - 缓存当前书籍章节数组，在后台线程扫描全书关键词
 * - 返回章节标题、章内命中次数、段落索引、近似进度比例与前后文高亮摘要
 */

let cachedBook = {
  bookKey: null,
  chapters: []
};

const MAX_RESULTS_DEFAULT = 120;
const MAX_PER_CHAPTER_DEFAULT = 3;
const BEFORE_CHARS = 22;
const AFTER_CHARS = 38;

function splitChapterParagraphs(content) {
  return String(content || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function buildSnippet(paragraph, matchIndex, queryLen) {
  const start = Math.max(0, matchIndex - BEFORE_CHARS);
  const end = Math.min(paragraph.length, matchIndex + queryLen + AFTER_CHARS);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < paragraph.length ? '…' : '';
  return {
    before: prefix + paragraph.slice(start, matchIndex),
    match: paragraph.slice(matchIndex, matchIndex + queryLen),
    after: paragraph.slice(matchIndex + queryLen, end) + suffix
  };
}

function searchChapters(chapters, rawQuery, maxResults, maxPerChapter) {
  const query = String(rawQuery || '').trim();
  if (!query) {
    return {
      query: '',
      totalMatches: 0,
      matchedChapters: 0,
      results: [],
      truncated: false
    };
  }

  const lowerQuery = query.toLowerCase();
  const qLen = lowerQuery.length;
  const results = [];
  let totalMatches = 0;
  let matchedChapters = 0;

  for (let chIdx = 0; chIdx < chapters.length; chIdx += 1) {
    const ch = chapters[chIdx];
    const content = typeof ch?.content === 'string' ? ch.content : '';
    if (!content) continue;

    // 快速过滤：先整章小写探测，未命中直接跳过，避免无谓分段
    if (!content.toLowerCase().includes(lowerQuery)) continue;

    const paragraphs = splitChapterParagraphs(content);
    let chapterTotal = 0;
    const chapterHits = [];
    let runningChars = 0;
    const totalChars = Math.max(1, paragraphs.reduce((acc, p) => acc + p.length, 0));

    for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
      const para = paragraphs[pIdx];
      const lowerPara = para.toLowerCase();
      let pos = 0;
      let hitInPara = false;

      while (pos < lowerPara.length) {
        const found = lowerPara.indexOf(lowerQuery, pos);
        if (found === -1) break;
        chapterTotal += 1;

        if (!hitInPara && chapterHits.length < maxPerChapter && results.length + chapterHits.length < maxResults) {
          hitInPara = true;
          const charOffset = runningChars + found;
          const ratio = Math.max(0, Math.min(1, charOffset / totalChars));
          const snippet = buildSnippet(para, found, qLen);
          chapterHits.push({
            chapterIndex: chIdx,
            chapterTitle: ch.title || `第 ${chIdx + 1} 章`,
            paragraphIndex: pIdx,
            ratio: Number(ratio.toFixed(4)),
            before: snippet.before,
            match: snippet.match,
            after: snippet.after
          });
        }

        pos = found + qLen;
      }

      runningChars += para.length;
    }

    if (chapterTotal > 0) {
      matchedChapters += 1;
      totalMatches += chapterTotal;
      for (const hit of chapterHits) {
        hit.chapterMatchCount = chapterTotal;
        results.push(hit);
      }
    }
  }

  return {
    query,
    totalMatches,
    matchedChapters,
    results,
    truncated: totalMatches > results.length
  };
}

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  const { requestId, type } = msg;

  try {
    if (type === 'search') {
      const { bookKey, chapters, query, maxResults, maxPerChapter } = msg;
      if (Array.isArray(chapters)) {
        cachedBook = {
          bookKey: bookKey || null,
          chapters
        };
      } else if (!bookKey || cachedBook.bookKey !== bookKey) {
        self.postMessage({ requestId, ok: false, needChapters: true });
        return;
      }

      const result = searchChapters(
        cachedBook.chapters,
        query,
        typeof maxResults === 'number' ? maxResults : MAX_RESULTS_DEFAULT,
        typeof maxPerChapter === 'number' ? maxPerChapter : MAX_PER_CHAPTER_DEFAULT
      );
      self.postMessage({ requestId, ok: true, result });
      return;
    }

    if (type === 'clearCache') {
      cachedBook = { bookKey: null, chapters: [] };
      self.postMessage({ requestId, ok: true });
      return;
    }

    self.postMessage({ requestId, ok: false, error: `未知搜索任务类型: ${type}` });
  } catch (err) {
    self.postMessage({
      requestId,
      ok: false,
      error: err?.message || '全文搜索异常'
    });
  }
});
