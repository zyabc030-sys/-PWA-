/**
 * 自动章节识别与 TXT 编码解析模块
 * 支持 UTF-8 / GBK 自动识别，以及中英文常见小说章节格式识别
 */

const CHAPTER_PATTERNS = [
  // 中文标准章节：第一章 / 第12回 / 第零三节 / 第一卷 ...
  /^[\s\u3000]*第[\s\u3000]*[〇零一二三四五六七八九十百千万两廿卅壹贰叁肆伍陆柒捌玖拾佰仟0-9０-９]+[\s\u3000]*[章回节節卷集部篇话話幕][\s\u3000]*(?:[:：·—\-、.．,，]?[^。！？!?\n]{0,45})$/,
  // 中文特殊章节：序言、楔子、引子、番外、尾声、后记等
  /^\s*(?:序言|序章|序幕|楔子|引子|前言|前记|后记|尾声|大结局|终章|番外[^\n]{0,25})(?:[\s:：·—\-].{0,40})?$/,
  // 英文标准章节：Chapter 1 / CHAPTER IV / Part 2 / Prologue
  /^\s*(?:Chapter|CHAPTER|Part|PART|Book|BOOK)\s+(?:\d+|[IVXLCDM]+)(?:[\s:：.\-—].{0,60})?$/,
  /^\s*(?:Prologue|PROLOGUE|Epilogue|EPILOGUE|Preface|Introduction)\s*(?:[:：.\-—].{0,50})?$/
];

const FALLBACK_CHUNK_SIZE = 4000;
const MAX_SINGLE_CHAPTER_CHARS = 12000;
const OVERSIZED_CHAPTER_CHUNK_SIZE = 6000;

export const REGEX_PRESETS = [
  { label: '数字序号 (1. 标题)', pattern: '^\\s*\\d+[\\.、]\\s*.{1,40}$' },
  { label: '【方括号】标题', pattern: '^\\s*【[^】]{1,30}】.*$' },
  { label: '卷/幕分段', pattern: '^\\s*第[零一二三四五六七八九十百0-9]+[卷幕部].*$' },
  { label: 'Markdown 标题', pattern: '^\\s*#{1,3}\\s+.{1,50}$' }
];

/**
 * 安全编译用户输入的自定义章节正则表达式
 * 支持纯表达式或 /pattern/flags 写法
 * @param {string} patternStr
 * @returns {{ regex: RegExp | null, error: string | null }}
 */
export function compileCustomRegex(patternStr) {
  const raw = (patternStr || '').trim();
  if (!raw) return { regex: null, error: null };

  try {
    const slashMatch = raw.match(/^\/(.+)\/([gimsuy]*)$/);
    if (slashMatch) {
      const flags = slashMatch[2].replace(/[gy]/g, '');
      return { regex: new RegExp(slashMatch[1], flags), error: null };
    }
    return { regex: new RegExp(raw), error: null };
  } catch (err) {
    return { regex: null, error: err.message || '正则表达式语法错误' };
  }
}

const ENCODING_SAMPLE_BYTES = 65536;
const COMMON_ZH_CHARS = new Set(
  '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严首底液官德随病苏失尔死讲配女黄推显谈罪神艺呢席含企望密批营项章回卷笑走听风月山云水火男父哥姐弟妹师徒仙魔神鬼剑刀拳掌皇宫殿城村镇林海夜星光暗血泪爱恨仇，。！？；：“”‘’（）《》【】、…—'
);

function analyzeDecodedSample(text) {
  let fffd = 0;
  let validNonAscii = 0;
  let cjk = 0;
  let commonZh = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) continue;
    if (code === 0xfffd) {
      fffd += 1;
      continue;
    }
    validNonAscii += 1;
    if (code >= 0x4e00 && code <= 0x9fa5) {
      cjk += 1;
    }
    if (COMMON_ZH_CHARS.has(text[i])) {
      commonZh += 1;
    }
  }

  return { fffd, validNonAscii, cjk, commonZh };
}

/**
 * 自动检测 ArrayBuffer 的文本编码
 * 抽样前 64KB 非 ASCII 区域，综合对比 UTF-8 与 GB18030 的替换符 \uFFFD 占比及常见中文字符命中率择优解码
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
export function decodeTextBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';

  // 检测 UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }

  // 检测 UTF-16LE / UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  let firstNonAscii = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] >= 0x80) {
      firstNonAscii = i;
      break;
    }
  }
  if (firstNonAscii === -1) {
    return new TextDecoder('utf-8').decode(bytes);
  }

  const sampleEnd = Math.min(bytes.length, firstNonAscii + ENCODING_SAMPLE_BYTES);
  const isTruncated = sampleEnd < bytes.length;
  const sampleBytes = bytes.subarray(firstNonAscii, sampleEnd);

  const utf8Decoder = new TextDecoder('utf-8');
  const rawUtf8Sample = utf8Decoder.decode(sampleBytes);
  const utf8Sample = isTruncated ? rawUtf8Sample.slice(0, -2) : rawUtf8Sample;
  const utf8Stats = analyzeDecodedSample(utf8Sample);

  let gbDecoder = null;
  let gbStats = null;
  try {
    gbDecoder = new TextDecoder('gb18030');
    const rawGbSample = gbDecoder.decode(sampleBytes);
    const gbSample = isTruncated ? rawGbSample.slice(0, -2) : rawGbSample;
    gbStats = analyzeDecodedSample(gbSample);
  } catch {
    return utf8Decoder.decode(bytes);
  }

  if (utf8Stats.fffd === 0 && !(utf8Stats.cjk === 0 && gbStats.commonZh >= 2)) {
    return utf8Decoder.decode(bytes);
  }

  const utf8NonAscii = utf8Stats.validNonAscii + utf8Stats.fffd;
  const utf8BadRatio = utf8NonAscii > 0 ? utf8Stats.fffd / utf8NonAscii : 0;

  const utf8Score =
    utf8Stats.commonZh * 3 +
    utf8Stats.cjk * 0.5 +
    utf8Stats.validNonAscii * 0.2 -
    utf8Stats.fffd * 3 +
    (utf8BadRatio < 0.35 ? 2 : 0);

  const gbScore =
    gbStats.commonZh * 3 +
    gbStats.cjk * 0.5 +
    gbStats.validNonAscii * 0.2 -
    gbStats.fffd * 3;

  return utf8Score >= gbScore ? utf8Decoder.decode(bytes) : gbDecoder.decode(bytes);
}

/**
 * 判断单行是否为章节标题
 * @param {string} line
 * @param {RegExp | null} [customRegex=null]
 * @param {boolean} [onlyCustom=false]
 * @returns {boolean}
 */
export function isChapterTitle(line, customRegex = null, onlyCustom = false) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (customRegex) {
    if (customRegex.test(trimmed)) return true;
    if (onlyCustom) return false;
  } else if (onlyCustom) {
    return false;
  }
  return trimmed.length <= 65 && CHAPTER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * 解析小说纯文本并自动拆分章节
 * @param {string} rawText
 * @param {string} [bookTitle='未命名小说']
 * @param {{ customRegexStr?: string, customRegexMode?: 'append' | 'only' }} [options]
 * @returns {{ title: string, chapters: Array<{ id: number, title: string, content: string, wordCount: number, syntheticTitle?: boolean }>, autoDetected: boolean }}
 */
export function parseNovelText(rawText, bookTitle = '未命名小说', options = {}) {
  const { customRegexStr = '', customRegexMode = 'append' } = options;
  const { regex: customRegex } = compileCustomRegex(customRegexStr);
  const onlyCustom = customRegexMode === 'only' && Boolean(customRegex);

  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const chapters = [];
  let currentTitle = null;
  let currentLines = [];

  const flushChapter = () => {
    const content = currentLines.join('\n').trim();
    if (!currentTitle && !content) return;
    const isSynthetic = !currentTitle;
    const title = currentTitle || '序言 / 简介';
    const item = {
      id: chapters.length,
      title,
      content,
      wordCount: content.replace(/\s+/g, '').length
    };
    if (isSynthetic) item.syntheticTitle = true;
    chapters.push(item);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (isChapterTitle(trimmed, customRegex, onlyCustom)) {
      if (currentTitle !== null || currentLines.some((l) => l.trim().length > 0)) {
        flushChapter();
      }
      currentTitle = trimmed;
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  flushChapter();

  // 如果未识别出任何章节（或只有极长的一章且没标题），按字数智能分段
  if (chapters.length === 0 || (chapters.length === 1 && !currentTitle)) {
    const cleanText = normalized.trim();
    if (!cleanText) {
      return {
        title: bookTitle,
        chapters: [{ id: 0, title: '空白文档', content: '未检测到文本内容。', wordCount: 0, syntheticTitle: true }],
        autoDetected: false
      };
    }

    const fallbackChapters = splitByLength(cleanText, FALLBACK_CHUNK_SIZE);
    return {
      title: bookTitle,
      chapters: fallbackChapters,
      autoDetected: false
    };
  }

  return {
    title: bookTitle,
    chapters: splitOversizedChapters(chapters),
    autoDetected: true
  };
}

/**
 * 防止误匹配或极长无标题段落导致单章数十万字，在手机端渲染/CSS 多栏分页时卡死主线程
 */
function splitOversizedChapters(chapters) {
  let hasOversized = false;
  for (let i = 0; i < chapters.length; i += 1) {
    if ((chapters[i]?.content?.length || 0) > MAX_SINGLE_CHAPTER_CHARS) {
      hasOversized = true;
      break;
    }
  }
  if (!hasOversized) return chapters;

  const result = [];
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (!ch || (ch.content?.length || 0) <= MAX_SINGLE_CHAPTER_CHARS) {
      result.push({ ...ch, id: result.length });
      continue;
    }
    const parts = splitByLength(ch.content, OVERSIZED_CHAPTER_CHUNK_SIZE);
    const totalParts = parts.length;
    for (let j = 0; j < totalParts; j += 1) {
      const part = parts[j];
      result.push({
        id: result.length,
        title: totalParts > 1 ? `${ch.title}（${j + 1}/${totalParts}）` : ch.title,
        content: part.content,
        wordCount: part.wordCount,
        syntheticTitle: j > 0 ? true : Boolean(ch.syntheticTitle)
      });
    }
  }
  return result;
}

/**
 * 轻量统计分章数量（供自定义正则实时预览使用，免去拷贝数 MB 章节正文）
 * @param {string[]} lines
 * @param {number} fallbackChunkCount
 * @param {boolean} isEmptyText
 * @param {{ customRegexStr?: string, customRegexMode?: 'append' | 'only' }} [options]
 */
export function previewLinesChapters(lines, fallbackChunkCount, isEmptyText, options = {}) {
  const { customRegexStr = '', customRegexMode = 'append' } = options;
  const { regex: customRegex, error } = compileCustomRegex(customRegexStr);
  if (error) {
    return { error, chapterCount: 0, autoDetected: false };
  }
  const onlyCustom = customRegexMode === 'only' && Boolean(customRegex);

  let chapterCount = 0;
  let currentTitle = null;
  let hasNonEmptyLine = false;

  const flushCount = () => {
    if (!currentTitle && !hasNonEmptyLine) return;
    chapterCount += 1;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (isChapterTitle(trimmed, customRegex, onlyCustom)) {
      if (currentTitle !== null || hasNonEmptyLine) {
        flushCount();
      }
      currentTitle = trimmed;
      hasNonEmptyLine = false;
    } else if (!hasNonEmptyLine && trimmed.length > 0) {
      hasNonEmptyLine = true;
    }
  }
  flushCount();

  if (chapterCount === 0 || (chapterCount === 1 && !currentTitle)) {
    if (isEmptyText) {
      return { error: null, chapterCount: 1, autoDetected: false };
    }
    return { error: null, chapterCount: fallbackChunkCount, autoDetected: false };
  }

  return { error: null, chapterCount, autoDetected: true };
}

export function countFallbackChunks(cleanText, chunkSize = FALLBACK_CHUNK_SIZE) {
  if (!cleanText) return 1;
  const paragraphs = cleanText.split(/\n+/);
  let count = 0;
  let len = 0;

  for (let i = 0; i < paragraphs.length; i += 1) {
    const trimmed = paragraphs[i].trim();
    if (!trimmed) continue;
    len += trimmed.length;
    if (len >= chunkSize) {
      count += 1;
      len = 0;
    }
  }
  if (len > 0) count += 1;
  return Math.max(1, count);
}

export function previewNovelChapters(rawText, options = {}) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cleanText = normalized.trim();
  const lines = normalized.split('\n');
  const fallbackCount = cleanText ? countFallbackChunks(cleanText, FALLBACK_CHUNK_SIZE) : 1;
  return previewLinesChapters(lines, fallbackCount, !cleanText, options);
}

/**
 * 将超长单段（例如无换行 TXT）按句末标点或定长切片，避免单个 <p> 过大卡死渲染
 */
function sliceLongParagraph(paragraph, maxLen) {
  if (paragraph.length <= maxLen) return [paragraph];
  const pieces = [];
  let cursor = 0;
  while (cursor < paragraph.length) {
    let end = Math.min(paragraph.length, cursor + maxLen);
    if (end < paragraph.length) {
      const searchStart = Math.max(cursor + Math.floor(maxLen * 0.6), cursor + 1);
      let breakPos = -1;
      for (let i = end; i >= searchStart; i -= 1) {
        const ch = paragraph[i];
        if (ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === '!' || ch === '?' || ch === '”') {
          breakPos = i + 1;
          break;
        }
      }
      if (breakPos > cursor) {
        end = breakPos;
      }
    }
    const piece = paragraph.slice(cursor, end).trim();
    if (piece) pieces.push(piece);
    cursor = end;
  }
  return pieces;
}

/**
 * 当文本无明显章节标记时，按段落边界分段
 * @param {string} text
 * @param {number} chunkSize
 */
function splitByLength(text, chunkSize) {
  const paragraphs = text.split(/\n+/);
  const result = [];
  let buffer = [];
  let len = 0;
  const maxParaLen = Math.max(1200, Math.floor(chunkSize * 1.2));

  const flush = () => {
    if (buffer.length === 0) return;
    const content = buffer.join('\n\n');
    result.push({
      id: result.length,
      title: `第 ${result.length + 1} 节`,
      content,
      wordCount: content.replace(/\s+/g, '').length,
      syntheticTitle: true
    });
    buffer = [];
    len = 0;
  };

  for (const p of paragraphs) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    const pieces = trimmed.length > maxParaLen ? sliceLongParagraph(trimmed, maxParaLen) : [trimmed];
    for (const piece of pieces) {
      buffer.push(piece);
      len += piece.length;
      if (len >= chunkSize) {
        flush();
      }
    }
  }

  flush();
  return result;
}

/**
 * 从现有章节按序无损拼接还原全文（消除冗余存储 rawText 后的重分章输入）
 * @param {{ rawText?: string, autoDetected?: boolean, chapters?: Array<{ title: string, content: string, wordCount?: number, syntheticTitle?: boolean }> }} book
 * @returns {string}
 */
export function reconstructRawText(book) {
  if (!book) return '';
  if (typeof book.rawText === 'string' && book.rawText.length > 0) {
    return book.rawText;
  }
  if (!Array.isArray(book.chapters) || book.chapters.length === 0) return '';

  const parts = [];
  for (let i = 0; i < book.chapters.length; i += 1) {
    const ch = book.chapters[i];
    if (!ch) continue;
    if (ch.title === '空白文档' && (ch.wordCount === 0 || ch.content === '未检测到文本内容。')) {
      continue;
    }
    const isSynthetic =
      Boolean(ch.syntheticTitle) ||
      (book.autoDetected === false && /^第\s*\d+\s*节$/.test(ch.title || '')) ||
      (i === 0 && ch.title === '序言 / 简介');

    if (isSynthetic) {
      if (ch.content) parts.push(ch.content);
    } else if (ch.content) {
      parts.push(`${ch.title}\n${ch.content}`);
    } else if (ch.title) {
      parts.push(ch.title);
    }
  }
  return parts.join('\n\n');
}

const SYNTHETIC_TITLE_RE = /^(?:序言\s*\/\s*简介|空白文档|第\s*\d+\s*节)$/;

export function toCompactText(str) {
  return String(str || '').replace(/\s+/g, '');
}

/**
 * 提取单个位置（当前阅读位置或单条书签）的轻量锚点特征，避免复制整书章节
 */
export function buildPositionAnchorTarget(chapters, prefixWords, totalWords, chapterIndex, ratio, preferredExcerpt = '') {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return {
      oldChapterTitle: '',
      oldChapterWords: 0,
      oldHead: '',
      oldTail: '',
      expectedGlobalRatio: 0,
      clampedRatio: 0,
      anchors: []
    };
  }

  const safeIdx = Math.max(0, Math.min(chapterIndex || 0, chapters.length - 1));
  const clampedRatio = Math.max(0, Math.min(1, Number(ratio) || 0));
  const ch = chapters[safeIdx];
  const compactContent = toCompactText(ch?.content || '');
  const words = compactContent.length;
  const expectedGlobalWords = (prefixWords[safeIdx] || 0) + clampedRatio * words;
  const expectedGlobalRatio = totalWords > 0 ? expectedGlobalWords / totalWords : 0;

  const anchors = [];
  const trimmedPreferred = String(preferredExcerpt || '').trim();
  if (trimmedPreferred && !SYNTHETIC_TITLE_RE.test(trimmedPreferred)) {
    const c = toCompactText(trimmedPreferred).slice(0, 36);
    if (c.length >= 2) anchors.push(c);
  }

  if (compactContent.length > 0) {
    const approxIdx = Math.min(
      Math.max(0, Math.floor(clampedRatio * compactContent.length)),
      Math.max(0, compactContent.length - 24)
    );
    const slice = compactContent.slice(approxIdx, approxIdx + 32);
    if (slice.length >= 2 && !anchors.includes(slice)) {
      anchors.push(slice);
    }
  }

  if (clampedRatio < 0.05 && ch?.title && !SYNTHETIC_TITLE_RE.test(ch.title)) {
    const titleCompact = toCompactText(ch.title).slice(0, 36);
    if (titleCompact.length >= 2 && !anchors.includes(titleCompact)) {
      anchors.push(titleCompact);
    }
  }

  return {
    oldChapterTitle: ch?.title || '',
    oldChapterWords: words,
    oldHead: compactContent.slice(0, 24),
    oldTail: compactContent.slice(-24),
    expectedGlobalRatio,
    clampedRatio,
    anchors
  };
}

/**
 * 在新分章结果中搜索恢复目标位置（支持在 Web Worker 中批量运行）
 */
export function resolveTargetInNewChapters(newMetaInfo, target) {
  const { meta: newMeta, totalWords: newTotal } = newMetaInfo;
  if (!newMeta.length || !target) return { chapterIndex: 0, ratio: 0 };

  const {
    oldChapterTitle,
    oldChapterWords,
    oldHead,
    oldTail,
    expectedGlobalRatio,
    clampedRatio,
    anchors = []
  } = target;

  const getCompact = (nch) => {
    if (nch._compactContent === undefined) {
      nch._compactContent = toCompactText(nch.rawContent);
    }
    return nch._compactContent;
  };

  // 1. 若目标新章节与原章节标题、字数及首尾片段一致且全局位置吻合，无损保留章内进度比
  let exactSameMatch = null;
  let exactBestDiff = Infinity;
  for (let i = 0; i < newMeta.length; i += 1) {
    const nch = newMeta[i];
    if (nch.title === oldChapterTitle && nch.words === oldChapterWords) {
      const nGlobalRatio = newTotal > 0 ? (nch.prefixWords + clampedRatio * nch.words) / newTotal : 0;
      const diff = Math.abs(nGlobalRatio - expectedGlobalRatio);
      if (diff < exactBestDiff) {
        const cc = getCompact(nch);
        if (cc.slice(0, 24) === oldHead && cc.slice(-24) === oldTail) {
          exactBestDiff = diff;
          exactSameMatch = nch;
        }
      }
    }
  }
  if (exactSameMatch && exactBestDiff < 0.15) {
    return {
      chapterIndex: exactSameMatch.index,
      ratio: Number(clampedRatio.toFixed(4))
    };
  }

  // 2. 按预期全局比例定位中心章节，优先向两侧邻域搜索文本锚点，未命中再扩展全书
  let centerIdx = 0;
  const expectedWords = expectedGlobalRatio * newTotal;
  for (let i = 0; i < newMeta.length; i += 1) {
    if (newMeta[i].prefixWords + newMeta[i].words >= expectedWords) {
      centerIdx = i;
      break;
    }
    centerIdx = i;
  }

  const searchOrder = [];
  const visited = new Uint8Array(newMeta.length);
  const windowRadius = Math.max(12, Math.ceil(newMeta.length * 0.06));
  for (let offset = 0; offset <= windowRadius; offset += 1) {
    const left = centerIdx - offset;
    const right = centerIdx + offset;
    if (left >= 0 && !visited[left]) {
      visited[left] = 1;
      searchOrder.push(left);
    }
    if (right < newMeta.length && !visited[right]) {
      visited[right] = 1;
      searchOrder.push(right);
    }
  }

  const searchInIndices = (indices, anchor) => {
    let bestMatch = null;
    let bestDiff = Infinity;
    for (let k = 0; k < indices.length; k += 1) {
      const nch = newMeta[indices[k]];
      if (nch.compactTitle && (nch.compactTitle.includes(anchor) || anchor.includes(nch.compactTitle))) {
        const candGlobalRatio = newTotal > 0 ? nch.prefixWords / newTotal : 0;
        const diff = Math.abs(candGlobalRatio - expectedGlobalRatio);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestMatch = { chapterIndex: nch.index, ratio: 0 };
        }
      }

      const cc = getCompact(nch);
      let searchFrom = 0;
      while (cc && searchFrom < cc.length) {
        const pos = cc.indexOf(anchor, searchFrom);
        if (pos === -1) break;
        const candGlobalRatio = newTotal > 0 ? (nch.prefixWords + pos) / newTotal : 0;
        const diff = Math.abs(candGlobalRatio - expectedGlobalRatio);
        if (diff < bestDiff) {
          bestDiff = diff;
          const rawRatio = nch.words > 0 ? pos / nch.words : 0;
          const mappedRatio = clampedRatio === 0 && pos < 6 ? 0 : Math.max(0, Math.min(1, rawRatio));
          bestMatch = {
            chapterIndex: nch.index,
            ratio: Number(mappedRatio.toFixed(4))
          };
        }
        searchFrom = pos + Math.max(1, anchor.length);
      }
    }
    return { bestMatch, bestDiff };
  };

  let remainingIndices = null;
  for (const anchor of anchors) {
    const nearRes = searchInIndices(searchOrder, anchor);
    if (nearRes.bestMatch && nearRes.bestDiff < 0.12) {
      return nearRes.bestMatch;
    }
    if (!remainingIndices) {
      remainingIndices = [];
      for (let i = 0; i < newMeta.length; i += 1) {
        if (!visited[i]) remainingIndices.push(i);
      }
    }
    const farRes = searchInIndices(remainingIndices, anchor);
    const winner =
      nearRes.bestMatch && (!farRes.bestMatch || nearRes.bestDiff <= farRes.bestDiff)
        ? nearRes.bestMatch
        : farRes.bestMatch;
    if (winner) return winner;
  }

  // 3. 兜底：按全书累计字数比例线性映射
  for (let i = 0; i < newMeta.length; i += 1) {
    const nch = newMeta[i];
    const endWords = nch.prefixWords + nch.words;
    if (expectedWords <= endWords || i === newMeta.length - 1) {
      const inChapter = nch.words > 0 ? (expectedWords - nch.prefixWords) / nch.words : 0;
      return {
        chapterIndex: nch.index,
        ratio: Number(Math.max(0, Math.min(1, inChapter)).toFixed(4))
      };
    }
  }

  return { chapterIndex: 0, ratio: 0 };
}

export function buildLazyNewChaptersMeta(chapters) {
  const meta = [];
  let prefixWords = 0;
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    const words = typeof ch.wordCount === 'number' ? ch.wordCount : toCompactText(ch.content).length;
    meta.push({
      index: i,
      title: ch.title,
      compactTitle: toCompactText(ch.title),
      rawContent: ch.content || '',
      words,
      prefixWords,
      _compactContent: undefined
    });
    prefixWords += words;
  }
  return { meta, totalWords: prefixWords };
}
