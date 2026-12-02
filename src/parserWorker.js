/**
 * 小说分章与自定义正则预览 Web Worker
 * - 将 10MB+ 大文本编码识别、分章解析、正则实时预览及进度/书签锚点迁移移出主线程
 * - 配合主线程 1500ms 超时熔断（worker.terminate()）防御灾难性正则回溯（ReDoS）
 */

import {
  buildLazyNewChaptersMeta,
  countFallbackChunks,
  decodeTextBuffer,
  parseNovelText,
  previewLinesChapters,
  resolveTargetInNewChapters
} from './chapterParser.js';

let cachedSource = {
  textKey: null,
  rawText: '',
  lines: [],
  fallbackChunkCount: 1,
  isEmptyText: true
};

function updateSourceCache(textKey, rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cleanText = normalized.trim();
  const lines = normalized.split('\n');
  cachedSource = {
    textKey,
    rawText: normalized,
    lines,
    fallbackChunkCount: cleanText ? countFallbackChunks(cleanText) : 1,
    isEmptyText: !cleanText
  };
}

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  const { requestId, type } = msg;

  try {
    if (type === 'preview') {
      const { textKey, rawText, options } = msg;
      if (typeof rawText === 'string') {
        updateSourceCache(textKey || null, rawText);
      } else if (!textKey || cachedSource.textKey !== textKey) {
        self.postMessage({ requestId, ok: false, needText: true });
        return;
      }

      const preview = previewLinesChapters(
        cachedSource.lines,
        cachedSource.fallbackChunkCount,
        cachedSource.isEmptyText,
        options
      );
      self.postMessage({ requestId, ok: true, result: preview });
      return;
    }

    if (type === 'importBuffer') {
      const { buffer, bookTitle, options } = msg;
      const text = decodeTextBuffer(buffer);
      const parsed = parseNovelText(text, bookTitle, options);
      self.postMessage({ requestId, ok: true, result: parsed });
      return;
    }

    if (type === 'parseText') {
      const { textKey, rawText, bookTitle, options, migration } = msg;
      let sourceText = rawText;
      if (typeof sourceText === 'string') {
        if (textKey) updateSourceCache(textKey, sourceText);
      } else if (textKey && cachedSource.textKey === textKey) {
        sourceText = cachedSource.rawText;
      } else {
        self.postMessage({ requestId, ok: false, needText: true });
        return;
      }

      const parsed = parseNovelText(sourceText, bookTitle, options);
      let migratedProgress = null;
      let migratedBookmarks = null;
      let migratedNotes = null;

      if (migration) {
        const newMetaInfo = buildLazyNewChaptersMeta(parsed.chapters);
        if (migration.readingTarget) {
          migratedProgress = resolveTargetInNewChapters(newMetaInfo, migration.readingTarget);
        }
        if (Array.isArray(migration.bookmarkTargets)) {
          migratedBookmarks = migration.bookmarkTargets.map(({ bookmark, target }) => {
            const pos = resolveTargetInNewChapters(newMetaInfo, target);
            return {
              ...bookmark,
              chapterIndex: pos.chapterIndex,
              chapterTitle: parsed.chapters[pos.chapterIndex]?.title || `第 ${pos.chapterIndex + 1} 章`,
              ratio: pos.ratio
            };
          });
        }
        if (Array.isArray(migration.noteTargets)) {
          migratedNotes = migration.noteTargets.map(({ note, target }) => {
            const pos = resolveTargetInNewChapters(newMetaInfo, target);
            const targetChapter = parsed.chapters[pos.chapterIndex];
            let newParaIndex = typeof note.paragraphIndex === 'number' ? note.paragraphIndex : 0;
            if (targetChapter && note.quote) {
              const paras = String(targetChapter.content || '')
                .split(/\n+/)
                .map((p) => p.trim())
                .filter(Boolean);
              const snippet = note.quote.slice(0, 32);
              const exactIdx = paras.findIndex((p) => p === note.quote || (snippet && p.includes(snippet)));
              if (exactIdx >= 0) {
                newParaIndex = exactIdx;
              } else {
                newParaIndex = Math.max(0, Math.min(paras.length - 1, Math.round(pos.ratio * Math.max(0, paras.length - 1))));
              }
            }
            return {
              ...note,
              chapterIndex: pos.chapterIndex,
              chapterTitle: targetChapter?.title || `第 ${pos.chapterIndex + 1} 章`,
              paragraphIndex: newParaIndex,
              ratio: pos.ratio
            };
          });
        }
      }

      self.postMessage({
        requestId,
        ok: true,
        result: {
          ...parsed,
          migratedProgress,
          migratedBookmarks,
          migratedNotes
        }
      });
      return;
    }

    self.postMessage({ requestId, ok: false, error: `未知任务类型: ${type}` });
  } catch (err) {
    self.postMessage({
      requestId,
      ok: false,
      error: err?.message || '分章解析异常'
    });
  }
});
