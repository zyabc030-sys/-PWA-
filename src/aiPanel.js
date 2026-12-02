import {
  AI_PRESETS,
  buildCharacterGraphMessages,
  buildCharacterQaMessages,
  buildSummaryMessages,
  clearAiApiKey,
  filterCharacterGraphByChapter,
  formatCharacterEvent,
  isApiKeyOptional,
  maskApiKey,
  mergeCharacterGraphs,
  requestJsonCompletion,
  sanitizeErrorMessage,
  saveAiConfig,
  sliceSpoilerSafeChapters,
  streamChatCompletion,
  testAiConnection
} from './aiClient.js';
import { els, showToast, state } from './state.js';
import {
  getAiSummary,
  getCharacterGraph,
  saveAiSummary,
  saveCharacterGraph
} from './storage.js';

let hooks = {
  onOpenPanel: () => {}
};

function getSafeSummaryRange() {
  const maxIdx = state.currentChapterIndex - 1;
  if (maxIdx < 0) return { start: 0, end: -1 };
  const start = Math.max(0, state.currentChapterIndex - 5);
  return { start, end: maxIdx };
}

function setAiGenerating(busy) {
  els.btnGenSummary.disabled = busy;
  els.btnSyncCharacters.disabled = busy;
  els.btnAskAiChar.disabled = busy;
  els.btnStopAi.hidden = !busy;
}

function switchAiTab(tabName) {
  state.aiTab = tabName;
  els.aiTabs.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.aitab === tabName);
  });
  els.aiTabSummary.hidden = tabName !== 'summary';
  els.aiTabCharacters.hidden = tabName !== 'characters';
  els.aiTabConfig.hidden = tabName !== 'config';
}

export async function syncAiPanel() {
  const book = state.currentBook;
  const maxReadIdx = state.currentChapterIndex - 1;
  els.aiSpoilerBadge.textContent = maxReadIdx >= 0
    ? `防剧透：仅看第 1~${maxReadIdx + 1} 章`
    : '防剧透：第 1 章暂无前文';

  if (book) {
    const { start, end } = getSafeSummaryRange();
    if (end < start) {
      els.aiSummaryRangeLabel.textContent = '分析范围：当前在第 1 章，暂无前置章节';
      els.aiSummaryCacheTag.hidden = true;
      els.btnGenSummary.textContent = '生成前情提要';
      els.aiSummaryOutput.innerHTML = '<div class="empty-state">请先阅读到第 2 章及以后，再来生成前情提要（防剧透规则会严格排除未读章节）。</div>';
    } else {
      els.aiSummaryRangeLabel.textContent = `分析范围：第 ${start + 1} ~ ${end + 1} 章（共 ${end - start + 1} 章）`;
      const cacheKey = `${book.id}_summary_${start}_${end}`;
      const cached = await getAiSummary(cacheKey);
      if (cached?.content) {
        els.aiSummaryCacheTag.hidden = false;
        els.aiSummaryOutput.textContent = cached.content;
        els.btnGenSummary.textContent = '重新生成前情提要';
      } else {
        els.aiSummaryCacheTag.hidden = true;
        els.btnGenSummary.textContent = '生成前情提要';
        els.aiSummaryOutput.innerHTML = '<div class="empty-state">点击下方按钮，流式总结以上章节的核心剧情、冲突与伏笔。</div>';
      }
    }

    const graph = await getCharacterGraph(book.id);
    state.aiGraph = graph || { bookId: book.id, lastAnalyzedChapter: -1, characters: {} };
    renderCharacterGraphStatus();
    renderCharacterGraph(els.aiCharSearchInput.value.trim());
  }

  switchAiTab(state.aiTab);
}

function renderCharacterGraphStatus() {
  const graph = state.aiGraph;
  const maxAllowed = state.currentChapterIndex - 1;
  if (!graph || graph.lastAnalyzedChapter < 0) {
    els.aiGraphSyncStatus.textContent = '尚未建立本地人物图谱';
    els.aiGraphSyncHint.textContent = maxAllowed >= 0
      ? `可同步第 1 ~ ${maxAllowed + 1} 章出场人物`
      : '阅读到第 2 章后可同步';
    if (els.aiSpoilerNotice) els.aiSpoilerNotice.hidden = true;
    return;
  }

  const filtered = filterCharacterGraphByChapter(graph, state.currentChapterIndex);
  const visibleCount = Object.keys(filtered.characters).length;

  if (filtered.hasHiddenSpoilers) {
    els.aiGraphSyncStatus.textContent = `已分析至第 ${graph.lastAnalyzedChapter + 1} 章 · 当前可见 ${visibleCount} 位人物`;
    els.aiGraphSyncHint.textContent = '已按当前阅读章节自动隔离后续剧透';
    if (els.aiSpoilerNotice) {
      els.aiSpoilerNotice.hidden = false;
      els.aiSpoilerNotice.textContent = state.currentChapterIndex <= 0
        ? '🛡️ 当前在第 1 章，已自动隐藏已分析的后续剧透档案'
        : `🛡️ 已自动隐藏第 ${state.currentChapterIndex} 章之后的剧透档案`;
    }
    return;
  }

  if (els.aiSpoilerNotice) els.aiSpoilerNotice.hidden = true;
  els.aiGraphSyncStatus.textContent = `已分析至第 ${graph.lastAnalyzedChapter + 1} 章 · 共 ${visibleCount} 位人物`;
  const pendingCount = maxAllowed - graph.lastAnalyzedChapter;
  if (pendingCount >= 5) {
    els.aiGraphSyncHint.textContent = `新增 ${pendingCount} 章未分析，建议点击同步`;
  } else if (pendingCount > 0) {
    els.aiGraphSyncHint.textContent = `还有 ${pendingCount} 章可增量同步`;
  } else {
    els.aiGraphSyncHint.textContent = '已与当前阅读进度同步（防剧透）';
  }
}

function renderCharacterGraph(keyword = '') {
  const filteredGraph = filterCharacterGraphByChapter(state.aiGraph, state.currentChapterIndex);
  const characters = filteredGraph.characters;
  const entries = Object.entries(characters);
  const q = keyword.toLowerCase();

  const filtered = entries.filter(([name, info]) => {
    if (!q) return true;
    if (name.toLowerCase().includes(q)) return true;
    if (Array.isArray(info?.aliases)) {
      return info.aliases.some((a) => String(a).toLowerCase().includes(q));
    }
    return false;
  });

  if (filtered.length === 0) {
    if (entries.length === 0) {
      els.aiCharList.innerHTML = filteredGraph.hasHiddenSpoilers
        ? '<div class="empty-state">当前阅读进度前暂无已出场人物，后续章节档案已自动隐藏以防剧透。</div>'
        : '<div class="empty-state">暂无本地人物档案。点击右上角“同步人物”即可增量抽取并永久缓存在本地。</div>';
    } else {
      els.aiCharList.innerHTML = '<div class="empty-state">未找到匹配的人物或别名。</div>';
    }
    return;
  }

  const frag = document.createDocumentFragment();
  for (const [name, info] of filtered) {
    const card = document.createElement('div');
    card.className = 'ai-char-card';

    const head = document.createElement('div');
    head.className = 'ai-char-head';
    const nameEl = document.createElement('span');
    nameEl.className = 'ai-char-name';
    nameEl.textContent = name;
    head.appendChild(nameEl);

    const metaWrap = document.createElement('div');
    metaWrap.className = 'ai-char-meta';

    if (Array.isArray(info.aliases) && info.aliases.length > 0) {
      const aliasEl = document.createElement('span');
      aliasEl.className = 'ai-char-aliases';
      aliasEl.textContent = `别名：${info.aliases.join(' / ')}`;
      metaWrap.appendChild(aliasEl);
    }

    if (Number.isInteger(info.firstSeenChapter) && info.firstSeenChapter >= 0) {
      const chTag = document.createElement('span');
      chTag.className = 'ai-char-chapter-tag';
      chTag.textContent = `第${info.firstSeenChapter + 1}章登场`;
      metaWrap.appendChild(chTag);
    }

    if (metaWrap.childNodes.length > 0) {
      head.appendChild(metaWrap);
    }
    card.appendChild(head);

    if (info.role) {
      const roleEl = document.createElement('div');
      roleEl.className = 'ai-char-role';
      roleEl.textContent = `定位：${info.role}`;
      card.appendChild(roleEl);
    }
    if (info.relations) {
      const relEl = document.createElement('div');
      relEl.className = 'ai-char-rel';
      relEl.textContent = `关系：${info.relations}`;
      card.appendChild(relEl);
    }
    if (Array.isArray(info.events) && info.events.length > 0) {
      const ul = document.createElement('ul');
      ul.className = 'ai-char-events';
      for (const ev of info.events) {
        const displayText = formatCharacterEvent(ev);
        if (!displayText) continue;
        const li = document.createElement('li');
        li.textContent = displayText;
        ul.appendChild(li);
      }
      if (ul.childNodes.length > 0) {
        card.appendChild(ul);
      }
    }

    frag.appendChild(card);
  }

  els.aiCharList.innerHTML = '';
  els.aiCharList.appendChild(frag);
}

function ensureAiConfigured() {
  const hasKeyOrOptional = Boolean(state.aiConfig.apiKey) || isApiKeyOptional(state.aiConfig);
  if (!hasKeyOrOptional || !state.aiConfig.baseUrl || !state.aiConfig.model) {
    showToast(
      !state.aiConfig.baseUrl || !state.aiConfig.model
        ? '请先在“接口设置”填写接口地址与模型名称'
        : '请先在“接口设置”填写模型与 API Key'
    );
    switchAiTab('config');
    return false;
  }
  return true;
}

async function generateSummary() {
  const book = state.currentBook;
  if (!book || !ensureAiConfigured()) return;

  const { start, end } = getSafeSummaryRange();
  if (end < start) {
    showToast('第 1 章暂无前置章节可总结');
    return;
  }

  const slice = sliceSpoilerSafeChapters(book, start, end, state.currentChapterIndex, 18000);
  if (!slice.text) {
    showToast('暂无可分析的章节文本');
    return;
  }

  state.aiAbortController?.abort();
  const controller = new AbortController();
  state.aiAbortController = controller;

  setAiGenerating(true);
  els.aiSummaryCacheTag.hidden = true;
  els.aiSummaryOutput.textContent = '正在连接模型生成前情提要...\n';

  try {
    const messages = buildSummaryMessages(book.title, slice.text, slice.start, slice.end);
    const fullText = await streamChatCompletion(state.aiConfig, messages, {
      signal: controller.signal,
      onDelta: (_delta, text) => {
        els.aiSummaryOutput.textContent = text;
        els.aiSummaryOutput.scrollTop = els.aiSummaryOutput.scrollHeight;
      }
    });

    if (fullText.trim()) {
      await saveAiSummary({
        id: `${book.id}_summary_${slice.start}_${slice.end}`,
        bookId: book.id,
        start: slice.start,
        end: slice.end,
        content: fullText.trim()
      });
      els.aiSummaryCacheTag.hidden = false;
      els.btnGenSummary.textContent = '重新生成前情提要';
      showToast('前情提要已缓存到本地');
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      showToast('已停止生成');
    } else {
      const msg = sanitizeErrorMessage(err?.message, state.aiConfig.apiKey);
      els.aiSummaryOutput.textContent = `生成失败：${msg}`;
    }
  } finally {
    if (state.aiAbortController === controller) {
      state.aiAbortController = null;
    }
    setAiGenerating(false);
  }
}

async function syncCharacterGraph() {
  const book = state.currentBook;
  if (!book || !ensureAiConfigured()) return;

  const maxAllowed = state.currentChapterIndex - 1;
  if (maxAllowed < 0) {
    showToast('请先阅读到第 2 章后再同步人物');
    return;
  }

  const graph = state.aiGraph || { bookId: book.id, lastAnalyzedChapter: -1, characters: {} };
  if (graph.lastAnalyzedChapter >= maxAllowed) {
    showToast('当前进度内的人物已全部同步');
    return;
  }

  state.aiAbortController?.abort();
  const controller = new AbortController();
  state.aiAbortController = controller;
  setAiGenerating(true);

  try {
    let cursor = graph.lastAnalyzedChapter + 1;
    const batchSize = 5;

    while (cursor <= maxAllowed) {
      const batchEnd = Math.min(maxAllowed, cursor + batchSize - 1);
      els.aiGraphSyncHint.textContent = `正在增量分析第 ${cursor + 1} ~ ${batchEnd + 1} 章...`;

      const slice = sliceSpoilerSafeChapters(book, cursor, batchEnd, state.currentChapterIndex, 16000);
      if (!slice.text) break;

      const messages = buildCharacterGraphMessages(
        book.title,
        graph.characters,
        slice.text,
        slice.start,
        slice.end
      );
      const json = await requestJsonCompletion(state.aiConfig, messages, { signal: controller.signal });
      const incoming = json?.characters && typeof json.characters === 'object' ? json.characters : json;
      graph.characters = mergeCharacterGraphs(graph.characters, incoming, slice.start, slice.end);
      graph.lastAnalyzedChapter = slice.end;
      await saveCharacterGraph(graph);

      state.aiGraph = graph;
      renderCharacterGraphStatus();
      renderCharacterGraph(els.aiCharSearchInput.value.trim());
      cursor = slice.end + 1;
    }

    showToast('人物图谱增量同步完成');
  } catch (err) {
    if (err?.name === 'AbortError') {
      showToast('已停止同步');
    } else {
      const msg = sanitizeErrorMessage(err?.message, state.aiConfig.apiKey);
      els.aiGraphSyncHint.textContent = `同步失败：${msg}`;
      showToast('人物同步失败，请检查接口配置');
    }
  } finally {
    if (state.aiAbortController === controller) {
      state.aiAbortController = null;
    }
    setAiGenerating(false);
    renderCharacterGraphStatus();
  }
}

async function askAiAboutCharacters() {
  const book = state.currentBook;
  const question = els.aiQaInput.value.trim();
  if (!book || !question || !ensureAiConfigured()) return;

  const maxAllowed = state.currentChapterIndex - 1;
  if (maxAllowed < 0) {
    showToast('第 1 章暂无已读前置上下文');
    return;
  }

  state.aiAbortController?.abort();
  const controller = new AbortController();
  state.aiAbortController = controller;
  setAiGenerating(true);
  els.aiQaAnswer.hidden = false;
  els.aiQaAnswer.textContent = '思考中...';

  try {
    const recentSlice = sliceSpoilerSafeChapters(
      book,
      Math.max(0, state.currentChapterIndex - 3),
      maxAllowed,
      state.currentChapterIndex,
      8000
    );
    const filteredGraph = filterCharacterGraphByChapter(state.aiGraph, state.currentChapterIndex);
    const messages = buildCharacterQaMessages(
      book.title,
      filteredGraph.characters,
      recentSlice.text,
      question,
      maxAllowed + 1
    );
    await streamChatCompletion(state.aiConfig, messages, {
      signal: controller.signal,
      onDelta: (_delta, text) => {
        els.aiQaAnswer.textContent = text;
        els.aiQaAnswer.scrollTop = els.aiQaAnswer.scrollHeight;
      }
    });
    els.aiQaInput.value = '';
  } catch (err) {
    if (err?.name !== 'AbortError') {
      els.aiQaAnswer.textContent = `追问失败：${sanitizeErrorMessage(err?.message, state.aiConfig.apiKey)}`;
    }
  } finally {
    if (state.aiAbortController === controller) {
      state.aiAbortController = null;
    }
    setAiGenerating(false);
  }
}

function populateModelSelect(presetId, currentModel) {
  const preset = AI_PRESETS.find((p) => p.id === presetId) || AI_PRESETS[AI_PRESETS.length - 1];
  els.aiPresetNote.textContent = preset.note;
  els.aiModelSelect.innerHTML = '';

  for (const m of preset.models) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    els.aiModelSelect.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = '手动输入其他模型...';
  els.aiModelSelect.appendChild(customOpt);

  const matched = preset.models.some((m) => m.id === currentModel);
  els.aiModelSelect.value = matched ? currentModel : '__custom__';
}

function initAiConfigForm() {
  els.aiPresetSelect.innerHTML = '';
  for (const preset of AI_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    els.aiPresetSelect.appendChild(opt);
  }

  const cfg = state.aiConfig;
  els.aiPresetSelect.value = AI_PRESETS.some((p) => p.id === cfg.presetId) ? cfg.presetId : 'custom';
  els.aiBaseUrlInput.value = cfg.baseUrl || '';
  els.aiModelInput.value = cfg.model || '';
  els.aiApiKeyInput.value = cfg.apiKey || '';
  els.aiKeyMaskedStatus.textContent = maskApiKey(cfg.apiKey, cfg);
  populateModelSelect(els.aiPresetSelect.value, cfg.model);
}

function collectAiFormToState() {
  state.aiConfig = {
    presetId: els.aiPresetSelect.value,
    baseUrl: els.aiBaseUrlInput.value.trim(),
    model: els.aiModelInput.value.trim(),
    apiKey: els.aiApiKeyInput.value.trim()
  };
  saveAiConfig(state.aiConfig);
  els.aiKeyMaskedStatus.textContent = maskApiKey(state.aiConfig.apiKey, state.aiConfig);
}

function bindAiEvents() {
  els.btnOpenAi.addEventListener('click', () => hooks.onOpenPanel('ai'));
  els.btnCloseAi.addEventListener('click', () => hooks.onOpenPanel(null));

  els.aiTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.drawer-tab');
    if (!tab) return;
    switchAiTab(tab.dataset.aitab);
  });

  els.btnGenSummary.addEventListener('click', generateSummary);
  els.btnStopAi.addEventListener('click', () => {
    state.aiAbortController?.abort();
  });

  els.btnSyncCharacters.addEventListener('click', syncCharacterGraph);
  els.aiCharSearchInput.addEventListener('input', (e) => {
    renderCharacterGraph(e.target.value.trim());
  });
  els.btnAskAiChar.addEventListener('click', askAiAboutCharacters);
  els.aiQaInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      askAiAboutCharacters();
    }
  });

  els.aiPresetSelect.addEventListener('change', () => {
    const preset = AI_PRESETS.find((p) => p.id === els.aiPresetSelect.value);
    if (!preset) return;
    if (preset.baseUrl) {
      els.aiBaseUrlInput.value = preset.baseUrl;
    }
    const defaultModel = preset.models[0]?.id || '';
    if (defaultModel) {
      els.aiModelInput.value = defaultModel;
    }
    populateModelSelect(preset.id, els.aiModelInput.value);
    els.aiKeyMaskedStatus.textContent = maskApiKey(els.aiApiKeyInput.value, {
      presetId: preset.id,
      baseUrl: els.aiBaseUrlInput.value
    });
    els.aiTestStatus.className = 'ai-test-status';
    els.aiTestStatus.textContent = '';
  });

  els.aiBaseUrlInput.addEventListener('input', () => {
    els.aiKeyMaskedStatus.textContent = maskApiKey(els.aiApiKeyInput.value, {
      presetId: els.aiPresetSelect.value,
      baseUrl: els.aiBaseUrlInput.value
    });
  });

  els.aiModelSelect.addEventListener('change', () => {
    if (els.aiModelSelect.value !== '__custom__') {
      els.aiModelInput.value = els.aiModelSelect.value;
    } else {
      els.aiModelInput.focus();
    }
  });

  els.aiModelInput.addEventListener('input', () => {
    populateModelSelect(els.aiPresetSelect.value, els.aiModelInput.value.trim());
  });

  els.btnToggleKeyVisible.addEventListener('click', () => {
    const show = els.aiApiKeyInput.type === 'password';
    els.aiApiKeyInput.type = show ? 'text' : 'password';
    els.btnToggleKeyVisible.textContent = show ? '隐藏' : '显示';
  });

  els.btnClearAiKey.addEventListener('click', () => {
    state.aiConfig = clearAiApiKey();
    els.aiApiKeyInput.value = '';
    els.aiApiKeyInput.type = 'password';
    els.btnToggleKeyVisible.textContent = '显示';
    els.aiKeyMaskedStatus.textContent = maskApiKey('', state.aiConfig);
    els.aiTestStatus.className = 'ai-test-status';
    els.aiTestStatus.textContent = '已从本机清除 API Key';
    showToast('已清除本机 API Key');
  });

  els.btnSaveAiConfig.addEventListener('click', () => {
    collectAiFormToState();
    showToast('AI 配置已保存到本机');
  });

  els.btnTestAi.addEventListener('click', async () => {
    collectAiFormToState();
    els.btnTestAi.disabled = true;
    els.aiTestStatus.className = 'ai-test-status';
    els.aiTestStatus.textContent = '正在测试连接...';
    try {
      const res = await testAiConnection(state.aiConfig);
      els.aiTestStatus.className = 'ai-test-status ok';
      els.aiTestStatus.textContent = `连接成功（${res.latencyMs}ms），模型响应：${res.reply}`;
    } catch (err) {
      els.aiTestStatus.className = 'ai-test-status error';
      els.aiTestStatus.textContent = `连接失败：${sanitizeErrorMessage(err?.message, state.aiConfig.apiKey)}`;
    } finally {
      els.btnTestAi.disabled = false;
    }
  });
}

export function initAiPanel(nextHooks = {}) {
  hooks = { ...hooks, ...nextHooks };
  initAiConfigForm();
  bindAiEvents();
}
