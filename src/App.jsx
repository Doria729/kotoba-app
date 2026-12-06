import { useEffect, useMemo, useRef, useState } from 'react';

const DEFAULT_CFG = {
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  model: 'nvidia/nemotron-3-super-120b-a12b:free',
  key: '',
};

const GREETING = {
  id: 'greeting',
  role: 'assistant',
  content: '日本語で話しましょう。気軽に何でも話しかけてください。',
};

const VOCAB_COUNT = 5;

const DICTIONARY_SYSTEM =
  '你是一个严格的日语字典API。只返回以下JSON，不要任何其他文字：' +
  '{"reading":"ひらがな読み","meaning":"简体中文释义（简洁）","example":"自然な例文（日语）","example_zh":"例句的简体中文翻译","level":"N5/N4/N3/N2/N1/その他","pos":"品詞"}';

const STORY_SYSTEM =
  '你是日语老师。请用给定单词写一篇很短的日语小故事（约5到8句），自然用上尽量多的这些词，每个被用到的目标词用【】括起来。' +
  '再给出对应的简体中文翻译，翻译里同样用【】标出对应词。只返回JSON，不要任何其他文字：' +
  '{"story_ja":"日语故事","story_zh":"中文翻译"}';

const EMPTY_EDIT = {
  word: '',
  reading: '',
  meaning: '',
  example: '',
  example_zh: '',
  pos: '',
  level: '',
};

const WORDS_STORAGE_ERROR = '本地存储不可用或空间已满，单词变更未能保存，请先导出备份。';
const CFG_STORAGE_ERROR = '本地存储不可用或空间已满，设置未能保存。';

function getInitialWords() {
  try {
    return JSON.parse(localStorage.getItem('kotoba_words') || '[]');
  } catch {
    return [];
  }
}

function getInitialCfg() {
  try {
    const saved = JSON.parse(localStorage.getItem('kotoba_cfg') || 'null');
    return saved
      ? {
          endpoint: saved.endpoint || DEFAULT_CFG.endpoint,
          model: saved.model || DEFAULT_CFG.model,
          key: saved.key || '',
        }
      : DEFAULT_CFG;
  } catch {
    return DEFAULT_CFG;
  }
}

function getHintDismissed() {
  try {
    return localStorage.getItem('kotoba_hint_dismissed') === '1';
  } catch {
    return false;
  }
}

function normalizeWord(value) {
  return String(value || '').trim();
}

function sanitizeTextField(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
}

function sanitizeNumberField(value, fallback, min = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

function exampleTranslation(word) {
  return word.example_zh || word.example_en || '';
}

function formatInterval(days) {
  if (days <= 1) return '1日後';
  if (days < 7) return `${days}日後`;
  if (days < 30) return `${Math.round(days / 7)}週後`;
  if (days < 365) return `${Math.round(days / 30)}ヶ月後`;
  return `${Math.round(days / 365)}年後`;
}

function calcPreviewIntervals(word) {
  const results = {};
  [1, 2, 3, 4].forEach((q) => {
    let { easeFactor: ef, interval: iv, reviews } = word;
    if (q === 1) {
      results[q] = '10分後';
    } else if (q === 2) {
      iv = reviews <= 1 ? 1 : Math.max(1, Math.round(iv * 1.2));
      results[q] = formatInterval(iv);
    } else if (q === 3) {
      if (reviews === 0) iv = 1;
      else if (reviews === 1) iv = 4;
      else iv = Math.round(iv * ef);
      results[q] = formatInterval(iv);
    } else {
      if (reviews === 0) iv = 4;
      else if (reviews === 1) iv = 7;
      else iv = Math.round(iv * ef * 1.3);
      results[q] = formatInterval(iv);
    }
  });
  return results;
}

function renderHighlightedText(text) {
  const parts = String(text || '').split(/(【.+?】)/g);
  return parts.map((part, index) => {
    const matched = part.match(/^【(.+)】$/);
    if (!matched) return <span key={`${part}-${index}`}>{part}</span>;
    return (
      <span key={`${matched[1]}-${index}`} className="vocab-highlight">
        {matched[1]}
      </span>
    );
  });
}

function parseJsonObject(text) {
  let jsonText = String(text || '').trim();
  const matched = jsonText.match(/\{[\s\S]*\}/);
  if (matched) jsonText = matched[0];
  return JSON.parse(jsonText);
}

function pickPracticeWords(dueWords, words, count = VOCAB_COUNT) {
  if (dueWords.length) return dueWords.slice(0, count);
  return words.slice(0, count);
}

function defaultSrsFields() {
  return {
    addedAt: Date.now(),
    nextReview: Date.now(),
    interval: 0,
    easeFactor: 2.5,
    reviews: 0,
    lapses: 0,
  };
}

export default function App() {
  const [words, setWords] = useState(getInitialWords);
  const [chatHistory, setChatHistory] = useState([]);
  const [chatMessages, setChatMessages] = useState([GREETING]);
  const [currentTab, setCurrentTab] = useState('vocab');
  const [session, setSession] = useState(null);
  const [reviewResult, setReviewResult] = useState(null);
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [cfg, setCfg] = useState(getInitialCfg);
  const [reviewCount, setReviewCount] = useState(20);
  const [wordInput, setWordInput] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [isChatting, setIsChatting] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(EMPTY_EDIT);
  const [showHint, setShowHint] = useState(() => !getHintDismissed());
  const [story, setStory] = useState(null);
  const [isWritingStory, setIsWritingStory] = useState(false);
  const [addDraft, setAddDraft] = useState(EMPTY_EDIT);
  const [aiPreview, setAiPreview] = useState(false);
  const [manualAdd, setManualAdd] = useState(false);
  const [storageError, setStorageError] = useState('');

  const chatMessagesRef = useRef(null);
  const importInputRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem('kotoba_words', JSON.stringify(words));
      setStorageError((current) => (current === WORDS_STORAGE_ERROR ? '' : current));
    } catch (error) {
      console.error('Failed to save kotoba_words:', error);
      setStorageError(WORDS_STORAGE_ERROR);
    }
  }, [words]);

  useEffect(() => {
    try {
      localStorage.setItem('kotoba_cfg', JSON.stringify(cfg));
      setStorageError((current) => (current === CFG_STORAGE_ERROR ? '' : current));
    } catch (error) {
      console.error('Failed to save kotoba_cfg:', error);
      setStorageError(CFG_STORAGE_ERROR);
    }
  }, [cfg]);

  useEffect(() => {
    if (!chatMessagesRef.current) return;
    chatMessagesRef.current.scrollTop = chatMessagesRef.current.scrollHeight;
  }, [chatMessages]);

  const dueWords = useMemo(
    () => words.filter((word) => Number(word.nextReview) <= Date.now()),
    [words]
  );

  const practiceWords = useMemo(
    () => pickPracticeWords(dueWords, words, VOCAB_COUNT),
    [dueWords, words]
  );

  const vocabHint = useMemo(() => {
    if (!practiceWords.length) return '単語帳が空です。先に単語を追加してください。';
    const names = practiceWords.map((word) => word.word).join('、');
    if (dueWords.length) {
      return `復習待ち ${dueWords.length} 語を優先して使います（最大${VOCAB_COUNT}語）：${names}`;
    }
    return `最近追加した単語を使います（最大${VOCAB_COUNT}語）：${names}`;
  }, [practiceWords, dueWords.length]);

  const currentReviewWord = useMemo(() => {
    if (!session || session.finished) return null;
    const item = session.queue[session.idx];
    if (!item) return null;
    return words.find((word) => word.id === item.id) || null;
  }, [session, words]);

  const hasApiKey = Boolean(cfg.key && cfg.key.trim());
  const formStarted = Boolean(
    addDraft.word || addDraft.reading || addDraft.meaning || addDraft.example || addDraft.example_zh
  );
  const showAddForm = !hasApiKey || aiPreview || manualAdd || formStarted;

  function openSettings() {
    setIsConfigOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function resetAddForm() {
    setAddDraft(EMPTY_EDIT);
    setAiPreview(false);
    setManualAdd(false);
    setWordInput('');
  }

  function dismissHint() {
    setShowHint(false);
    try {
      localStorage.setItem('kotoba_hint_dismissed', '1');
    } catch {
      // ignore quota or private-mode failures
    }
  }

  async function callLLM(messages, system) {
    const isOpenRouter = cfg.endpoint.includes('openrouter.ai');
    const headers = { 'Content-Type': 'application/json' };
    let body;

    if (isOpenRouter) {
      headers.Authorization = `Bearer ${cfg.key}`;
      headers['HTTP-Referer'] = 'https://kotoba-app-bice.vercel.app';
      headers['X-Title'] = 'kotoba';
      body = {
        model: cfg.model,
        messages: [{ role: 'system', content: system }, ...messages],
        max_tokens: 800,
      };
    } else {
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      if (cfg.key) headers['x-api-key'] = cfg.key;
      body = { model: cfg.model, max_tokens: 800, system, messages };
    }

    const response = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      let message = 'LLM 请求失败';
      try {
        const error = await response.json();
        message = error.error?.message || message;
      } catch {
        // keep fallback message
      }
      throw new Error(message);
    }

    const data = await response.json();
    return isOpenRouter
      ? data.choices?.[0]?.message?.content || ''
      : data.content?.[0]?.text || '';
  }

  function wordAlreadyExists(word) {
    return words.some((item) => normalizeWord(item.word) === normalizeWord(word));
  }

  function commitAddDraft() {
    const word = normalizeWord(addDraft.word);
    const reading = normalizeWord(addDraft.reading);
    const meaning = normalizeWord(addDraft.meaning);
    if (!word) {
      window.alert('请填写单词。');
      return;
    }
    if (!reading) {
      window.alert('请填写读音（ひらがな）。');
      return;
    }
    if (!meaning) {
      window.alert('请填写中文释义。');
      return;
    }
    if (wordAlreadyExists(word)) {
      window.alert(`「${word}」已经在单词帐里了。`);
      return;
    }

    setWords((current) => [
      {
        id: Date.now(),
        word,
        reading,
        meaning,
        example: addDraft.example.trim(),
        example_zh: addDraft.example_zh.trim(),
        level: addDraft.level.trim() || '?',
        pos: addDraft.pos.trim() || '?',
        ...defaultSrsFields(),
      },
      ...current,
    ]);
    resetAddForm();
  }

  async function handleAddWord() {
    const word = normalizeWord(wordInput);
    if (!word || isAdding) return;

    if (wordAlreadyExists(word)) {
      window.alert(`「${word}」已经在单词帐里了。`);
      return;
    }

    if (!hasApiKey) {
      setAddDraft((current) => ({ ...current, word }));
      setManualAdd(true);
      return;
    }

    setIsAdding(true);
    try {
      const text = await callLLM([{ role: 'user', content: word }], DICTIONARY_SYSTEM);
      const info = parseJsonObject(text);
      setAddDraft({
        word,
        reading: info.reading || '',
        meaning: info.meaning || '',
        example: info.example || '',
        example_zh: info.example_zh || info.example_en || '',
        pos: info.pos || '',
        level: info.level || '',
      });
      setAiPreview(true);
      setWordInput('');
    } catch (error) {
      window.alert(`自动补全失败：${error.message}。你可以改用手动添加。`);
      setAddDraft((current) => ({ ...current, word }));
      setManualAdd(true);
    } finally {
      setIsAdding(false);
    }
  }

  function startEdit(word) {
    setEditingId(word.id);
    setEditDraft({
      word: word.word || '',
      reading: word.reading || '',
      meaning: word.meaning || '',
      example: word.example || '',
      example_zh: exampleTranslation(word),
      pos: word.pos || '',
      level: word.level || '',
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditDraft(EMPTY_EDIT);
  }

  function saveEdit() {
    const nextWord = normalizeWord(editDraft.word);
    if (!nextWord) {
      window.alert('单词不能为空。');
      return;
    }

    const duplicate = words.some(
      (item) => item.id !== editingId && normalizeWord(item.word) === nextWord
    );
    if (duplicate) {
      window.alert(`「${nextWord}」已经在单词帐里了。`);
      return;
    }

    setWords((current) =>
      current.map((item) =>
        item.id === editingId
          ? {
              ...item,
              word: nextWord,
              reading: editDraft.reading.trim(),
              meaning: editDraft.meaning.trim(),
              example: editDraft.example.trim(),
              example_zh: editDraft.example_zh.trim(),
              pos: editDraft.pos.trim(),
              level: editDraft.level.trim(),
            }
          : item
      )
    );
    cancelEdit();
  }

  function deleteWord(word) {
    if (!window.confirm(`确定删除「${word.word}」吗？`)) return;
    setWords((current) => current.filter((item) => item.id !== word.id));
    setSession((current) => {
      if (!current) return null;
      let removedBeforeIdx = 0;
      let removedAtIdx = false;
      const nextQueue = [];
      current.queue.forEach((item, index) => {
        if (item.id === word.id) {
          if (index < current.idx) removedBeforeIdx += 1;
          if (index === current.idx) removedAtIdx = true;
        } else {
          nextQueue.push(item);
        }
      });
      const nextIdx = current.idx - removedBeforeIdx;
      if (!nextQueue.length || nextIdx >= nextQueue.length) return null;
      return {
        ...current,
        queue: nextQueue,
        idx: nextIdx,
        revealed: removedAtIdx ? false : current.revealed,
      };
    });
    if (editingId === word.id) cancelEdit();
  }

  function exportWords() {
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(words, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kotoba-words-${stamp}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function importWords(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const list = Array.isArray(parsed) ? parsed : parsed?.words;
        if (!Array.isArray(list)) {
          throw new Error('文件格式不对，需要单词数组，或 { "words": [...] }');
        }

        const now = Date.now();
        const existing = new Set(words.map((item) => normalizeWord(item.word)));
        const usedIds = new Set(words.map((item) => item.id));
        let nextGeneratedId = now;
        const additions = [];
        let validCount = 0;

        for (const item of list) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const word = typeof item.word === 'string' ? normalizeWord(item.word) : '';
          if (!word) continue;

          validCount += 1;
          if (existing.has(word)) continue;

          let id =
            (typeof item.id === 'number' && Number.isFinite(item.id)) ||
            (typeof item.id === 'string' && item.id.trim())
              ? item.id
              : nextGeneratedId++;
          while (usedIds.has(id)) {
            id = nextGeneratedId++;
          }

          usedIds.add(id);
          existing.add(word);
          additions.push({
            id,
            word,
            reading: sanitizeTextField(item.reading, '?'),
            meaning: sanitizeTextField(item.meaning, '?'),
            example: sanitizeTextField(item.example, ''),
            example_zh: sanitizeTextField(item.example_zh) || sanitizeTextField(item.example_en),
            level: sanitizeTextField(item.level, '?'),
            pos: sanitizeTextField(item.pos, '?'),
            addedAt: sanitizeNumberField(item.addedAt, now, 1),
            nextReview: sanitizeNumberField(item.nextReview, now, 1),
            interval: sanitizeNumberField(item.interval, 0, 0),
            easeFactor: sanitizeNumberField(item.easeFactor, 2.5, 1.3),
            reviews: sanitizeNumberField(item.reviews, 0, 0),
            lapses: sanitizeNumberField(item.lapses, 0, 0),
          });
        }

        if (additions.length) {
          setWords((current) => [...additions, ...current]);
        }
        window.alert(`导入完成：新增 ${additions.length} 个，跳过重复 ${validCount - additions.length} 个。`);
      } catch (error) {
        window.alert(`导入失败：${error.message}`);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function switchTab(tab) {
    setCurrentTab(tab);
    if (tab === 'review') {
      setReviewResult(null);
    }
  }

  function startReview(mode) {
    let pool;
    if (mode === 'due') {
      pool = dueWords;
    } else if (mode === 'weak') {
      pool = [...words].filter((word) => word.lapses > 0).sort((a, b) => b.lapses - a.lapses);
    } else {
      pool = [...words].sort((a, b) => a.nextReview - b.nextReview);
    }

    const queue = pool.slice(0, reviewCount).map((word) => ({ id: word.id, again: false }));
    if (!queue.length) return;

    setReviewResult(null);
    setSession({
      queue,
      idx: 0,
      mode,
      totalShown: 1,
      doneCount: 0,
      againCount: 0,
      revealed: false,
      finished: false,
    });
  }

  function revealCard() {
    setSession((current) => (current ? { ...current, revealed: true } : current));
  }

  function finishSession(summary) {
    setSession(null);
    setReviewResult(summary);
  }

  function exitReview() {
    setSession(null);
    setReviewResult(null);
  }

  function gradeCard(grade) {
    if (!session || !currentReviewWord) return;

    const item = session.queue[session.idx];
    const nextQueue = [...session.queue];
    let nextDoneCount = session.doneCount;
    let nextAgainCount = session.againCount;

    setWords((currentWords) =>
      currentWords.map((word) => {
        if (word.id !== item.id) return word;

        const updated = { ...word };
        if (grade === 1) {
          updated.lapses = (updated.lapses || 0) + 1;
          updated.interval = 0;
          updated.nextReview = Date.now() + 10 * 60 * 1000;
          if (!item.again) nextQueue.push({ id: item.id, again: true });
          nextAgainCount += 1;
        } else {
          let { easeFactor: ef, interval: iv, reviews } = updated;
          if (grade === 2) {
            ef = Math.max(1.3, ef - 0.15);
            iv = reviews <= 1 ? 1 : Math.max(1, Math.round(iv * 1.2));
          } else if (grade === 3) {
            if (reviews === 0) iv = 1;
            else if (reviews === 1) iv = 4;
            else iv = Math.round(iv * ef);
          } else {
            ef = Math.min(3.0, ef + 0.15);
            if (reviews === 0) iv = 4;
            else if (reviews === 1) iv = 7;
            else iv = Math.round(iv * ef * 1.3);
          }

          updated.easeFactor = ef;
          updated.interval = iv;
          updated.nextReview = Date.now() + iv * 86400000;
          updated.reviews = (updated.reviews || 0) + 1;
          nextDoneCount += 1;
        }
        return updated;
      })
    );

    const nextIdx = session.idx + 1;
    if (nextIdx >= nextQueue.length) {
      finishSession({
        total: nextQueue.length,
        doneCount: nextDoneCount,
        againCount: nextAgainCount,
      });
      return;
    }

    setSession({
      ...session,
      queue: nextQueue,
      idx: nextIdx,
      doneCount: nextDoneCount,
      againCount: nextAgainCount,
      totalShown: session.totalShown + 1,
      revealed: false,
    });
  }

  async function sendChat() {
    const text = chatInput.trim();
    if (!text || isChatting) return;
    if (!hasApiKey) return;

    const userMessage = { id: `${Date.now()}-u`, role: 'user', content: text };
    setChatInput('');
    setIsChatting(true);
    setChatMessages((current) => [...current, userMessage, { id: `${Date.now()}-l`, role: 'loading', content: '…' }]);
    setChatHistory((current) => [...current, { role: 'user', content: text }]);

    const vocab = practiceWords.map((word) => `${word.word}（${word.meaning}）`).join('、');
    const system =
      'あなたは日本語会話練習の先生です。自然で温かみのある日本語で返答してください。' +
      `できれば以下の単語を一つ自然に使い【】で囲んでください：${vocab || 'なし'}。返答は3〜4文以内で。`;

    try {
      const nextHistory = [...chatHistory, { role: 'user', content: text }];
      const reply = await callLLM(nextHistory, system);
      setChatMessages((current) => [
        ...current.filter((message) => message.role !== 'loading'),
        { id: `${Date.now()}-a`, role: 'assistant', content: reply },
      ]);
      setChatHistory((current) => [...current, { role: 'assistant', content: reply }]);
    } catch (error) {
      setChatMessages((current) => [
        ...current.filter((message) => message.role !== 'loading'),
        { id: `${Date.now()}-e`, role: 'assistant', content: `エラー: ${error.message}` },
      ]);
    } finally {
      setIsChatting(false);
    }
  }

  async function generateStory() {
    if (isWritingStory) return;
    if (!practiceWords.length) {
      window.alert('请先添加一些单词，再生成故事。');
      return;
    }
    if (!hasApiKey) return;

    setIsWritingStory(true);
    const vocab = practiceWords.map((word) => `${word.word}（${word.meaning}）`).join('、');

    try {
      const text = await callLLM(
        [{ role: 'user', content: `请用这些单词写故事：${vocab}` }],
        STORY_SYSTEM
      );
      const info = parseJsonObject(text);
      setStory({
        story_ja: info.story_ja || '',
        story_zh: info.story_zh || '',
        words: practiceWords.map((word) => word.word),
      });
    } catch (error) {
      window.alert(`生成故事失败：${error.message}`);
    } finally {
      setIsWritingStory(false);
    }
  }

  const intervals = currentReviewWord ? calcPreviewIntervals(currentReviewWord) : null;
  const reviewProgress = session ? `${session.idx + 1} / ${session.queue.length}` : '';
  const reviewProgressWidth = session
    ? `${((session.idx + 1) / session.queue.length) * 100}%`
    : '0%';
  const dueDescription = dueWords.length
    ? `${dueWords.length} 語が復習待ち`
    : '今日はすべて完了です';

  return (
    <div id="app">
      <div className="top-bar">
        <div className="app-title">
          ことば帳
          <span>kotoba</span>
        </div>
        <button className="settings-btn" onClick={() => setIsConfigOpen((open) => !open)}>
          ⚙ config
        </button>
      </div>

      {showHint && (
        <div className="onboarding-hint">
          <div>
            不填 API key 也能手动添加单词、编辑和复习。如果要用对话练习或编故事，再点右上角 config 填写 key。
          </div>
          <button className="btn-exit" onClick={dismissHint}>
            知道了
          </button>
        </div>
      )}

      {storageError && (
        <div className="onboarding-hint" role="alert" style={{ borderColor: 'var(--red)', color: 'var(--red)' }}>
          <div>{storageError}</div>
          <button className="btn-exit" onClick={() => setStorageError('')}>
            知道了
          </button>
        </div>
      )}

      <div className={`config-panel ${isConfigOpen ? 'open' : ''}`}>
        <div className="config-row">
          <span className="config-label">endpoint</span>
          <input
            value={cfg.endpoint}
            onChange={(event) => setCfg((current) => ({ ...current, endpoint: event.target.value }))}
          />
        </div>
        <div className="config-row">
          <span className="config-label">model</span>
          <input
            value={cfg.model}
            onChange={(event) => setCfg((current) => ({ ...current, model: event.target.value }))}
          />
        </div>
        <div className="config-row">
          <span className="config-label">api key</span>
          <input
            type="password"
            placeholder="sk-or-..."
            value={cfg.key}
            onChange={(event) => setCfg((current) => ({ ...current, key: event.target.value }))}
          />
        </div>
        <div style={{ fontSize: '11px', color: 'var(--red)', marginTop: '8px', fontFamily: 'var(--mono)' }}>
          ※ 默认 Nvidia Nemotron 免费模型，可到 openrouter.ai 申请 key
          <br />
          ※ 换 Claude：endpoint 改为 https://api.anthropic.com/v1/messages，model 改为
          claude-haiku-4-5-20251001
          <br />
          ※ 这里输入的 key 只保存在当前浏览器本地，不会写进 Git 仓库
        </div>
      </div>

      <div className="nav">
        <button className={`nav-btn ${currentTab === 'vocab' ? 'active' : ''}`} onClick={() => switchTab('vocab')}>
          単語帳
        </button>
        <button className={`nav-btn ${currentTab === 'review' ? 'active' : ''}`} onClick={() => switchTab('review')}>
          復習
        </button>
        <button className={`nav-btn ${currentTab === 'chat' ? 'active' : ''}`} onClick={() => switchTab('chat')}>
          会話
        </button>
        <button className={`nav-btn ${currentTab === 'story' ? 'active' : ''}`} onClick={() => switchTab('story')}>
          物語
        </button>
      </div>

      {currentTab === 'vocab' && (
        <div>
          {!showAddForm && (
            <div className="add-word-row">
              <input
                value={wordInput}
                placeholder="単語を入力… (e.g. 確認、儚い)"
                onChange={(event) => setWordInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleAddWord();
                }}
              />
              <button className="btn-primary" disabled={isAdding} onClick={handleAddWord}>
                追加
              </button>
              <button
                className="settings-btn"
                onClick={() => {
                  setAddDraft((current) => ({ ...current, word: normalizeWord(wordInput) || current.word }));
                  setManualAdd(true);
                }}
              >
                手动添加
              </button>
            </div>
          )}
          {showAddForm && (
            <div className="add-form">
              <div className="add-note">
                {hasApiKey && aiPreview
                  ? 'AI 已补全，请确认或修改后再保存。'
                  : hasApiKey
                    ? '手动填写读音和中文释义，再保存。'
                    : '未填写 API key，请手动添加。填了 key 后可由 AI 自动补全。'}
              </div>
              <div className="edit-grid">
                <label>
                  単語
                  <input
                    value={addDraft.word}
                    placeholder="確認"
                    onChange={(event) => setAddDraft((current) => ({ ...current, word: event.target.value }))}
                  />
                </label>
                <label>
                  読み（必填）
                  <input
                    value={addDraft.reading}
                    placeholder="かくにん"
                    onChange={(event) => setAddDraft((current) => ({ ...current, reading: event.target.value }))}
                  />
                </label>
                <label className="edit-wide">
                  中文释义（必填）
                  <input
                    value={addDraft.meaning}
                    placeholder="确认；核实"
                    onChange={(event) => setAddDraft((current) => ({ ...current, meaning: event.target.value }))}
                  />
                </label>
                <label className="edit-wide">
                  例句（可选）
                  <input
                    value={addDraft.example}
                    onChange={(event) => setAddDraft((current) => ({ ...current, example: event.target.value }))}
                  />
                </label>
                <label className="edit-wide">
                  例句中文（可选）
                  <input
                    value={addDraft.example_zh}
                    onChange={(event) => setAddDraft((current) => ({ ...current, example_zh: event.target.value }))}
                  />
                </label>
                <label>
                  品詞（可选）
                  <input
                    value={addDraft.pos}
                    onChange={(event) => setAddDraft((current) => ({ ...current, pos: event.target.value }))}
                  />
                </label>
                <label>
                  レベル（可选）
                  <input
                    value={addDraft.level}
                    onChange={(event) => setAddDraft((current) => ({ ...current, level: event.target.value }))}
                  />
                </label>
                <div className="word-actions">
                  <button className="btn-primary" onClick={commitAddDraft}>
                    保存
                  </button>
                  {hasApiKey && (
                    <button className="settings-btn" onClick={resetAddForm}>
                      取消
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          <div className="backup-row">
            <button className="settings-btn" onClick={exportWords} disabled={!words.length}>
              导出备份
            </button>
            <button className="settings-btn" onClick={() => importInputRef.current?.click()}>
              导入备份
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={importWords}
            />
          </div>
          {isAdding && <div className="loading-line">— LLM で情報を生成中…</div>}
          <div id="wordList">
            {!words.length ? (
              <div className="empty-state">
                まだ単語がありません
                <br />
                上のフォームから追加してください
              </div>
            ) : (
              words.map((word) => {
                const due = Number(word.nextReview) <= Date.now();
                const daysLeft = due ? 0 : Math.ceil((word.nextReview - Date.now()) / 86400000);
                const label = word.interval === 0 ? '新規' : due ? '復習待ち' : `${daysLeft}日後`;
                const translation = exampleTranslation(word);
                const isEditing = editingId === word.id;
                return (
                  <div key={word.id} className="word-card">
                    <span className={`word-due ${due || word.interval === 0 ? '' : 'ok'}`}>{label}</span>
                    {isEditing ? (
                      <div className="edit-grid">
                        <label>
                          単語
                          <input
                            value={editDraft.word}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, word: event.target.value }))
                            }
                          />
                        </label>
                        <label>
                          読み
                          <input
                            value={editDraft.reading}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, reading: event.target.value }))
                            }
                          />
                        </label>
                        <label className="edit-wide">
                          中文释义
                          <input
                            value={editDraft.meaning}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, meaning: event.target.value }))
                            }
                          />
                        </label>
                        <label className="edit-wide">
                          例句
                          <input
                            value={editDraft.example}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, example: event.target.value }))
                            }
                          />
                        </label>
                        <label className="edit-wide">
                          例句中文
                          <input
                            value={editDraft.example_zh}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, example_zh: event.target.value }))
                            }
                          />
                        </label>
                        <label>
                          品詞
                          <input
                            value={editDraft.pos}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, pos: event.target.value }))
                            }
                          />
                        </label>
                        <label>
                          レベル
                          <input
                            value={editDraft.level}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, level: event.target.value }))
                            }
                          />
                        </label>
                        <div className="word-actions">
                          <button className="btn-primary" onClick={saveEdit}>
                            保存
                          </button>
                          <button className="settings-btn" onClick={cancelEdit}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="word-main">
                          <span className="word-jp">{word.word}</span>
                          <span className="word-reading">{word.reading}</span>
                        </div>
                        <div className="word-meaning">{word.meaning}</div>
                        {word.example && (
                          <div className="word-example">
                            {word.example}
                            {translation && (
                              <>
                                <br />
                                <span style={{ opacity: 0.7 }}>{translation}</span>
                              </>
                            )}
                          </div>
                        )}
                        <div style={{ marginTop: '8px' }}>
                          <span className="tag">{word.pos}</span>
                          <span className="tag">{word.level}</span>
                          <span className="tag">×{word.reviews}</span>
                          {!!word.lapses && (
                            <span className="tag" style={{ color: 'var(--red)' }}>
                              ✗{word.lapses}
                            </span>
                          )}
                        </div>
                        <div className="word-actions">
                          <button className="text-btn" onClick={() => startEdit(word)}>
                            编辑
                          </button>
                          <button className="text-btn danger" onClick={() => deleteWord(word)}>
                            删除
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {currentTab === 'review' && (
        <div>
          {(!session || !currentReviewWord) && !reviewResult && (
            <div className="review-home">
              <div className="review-stat-row">
                <div className="stat-card">
                  <div className="stat-num red">{dueWords.length}</div>
                  <div className="stat-label">今日の復習</div>
                </div>
                <div className="stat-card">
                  <div className="stat-num green">{words.length}</div>
                  <div className="stat-label">総単語数</div>
                </div>
              </div>

              <div style={{ margin: '12px 0 8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '12px', fontFamily: 'var(--mono)', color: 'var(--ink3)' }}>1回の枚数</span>
                <input
                  type="range"
                  min="5"
                  max="50"
                  step="5"
                  value={reviewCount}
                  style={{ flex: 1, accentColor: 'var(--ink)' }}
                  onChange={(event) => setReviewCount(Number(event.target.value))}
                />
                <span className="review-count-val">{reviewCount}</span>
              </div>

              <div className="review-options">
                <button
                  className={`review-option-btn ${dueWords.length === 0 ? 'disabled' : ''}`}
                  onClick={() => startReview('due')}
                >
                  <div className="opt-left">
                    <span className="opt-title">期限の単語を復習</span>
                    <span className="opt-desc">{dueDescription}</span>
                  </div>
                  <span className="opt-arrow">→</span>
                </button>
                <button
                  className={`review-option-btn ${words.length === 0 ? 'disabled' : ''}`}
                  onClick={() => startReview('all')}
                >
                  <div className="opt-left">
                    <span className="opt-title">全単語を復習</span>
                    <span className="opt-desc">期限に関わらず練習する</span>
                  </div>
                  <span className="opt-arrow">→</span>
                </button>
                <button
                  className={`review-option-btn ${words.every((word) => !word.lapses) ? 'disabled' : ''}`}
                  onClick={() => startReview('weak')}
                >
                  <div className="opt-left">
                    <span className="opt-title">苦手な単語を重点復習</span>
                    <span className="opt-desc">正解率の低い単語を優先</span>
                  </div>
                  <span className="opt-arrow">→</span>
                </button>
              </div>
            </div>
          )}

          {session && currentReviewWord && (
            <div className="review-session active">
              <div className="review-top">
                <span className="review-prog-text">{reviewProgress}</span>
                <button className="btn-exit" onClick={exitReview}>
                  ← 終了
                </button>
              </div>
              <div className="prog-bar-wrap">
                <div className="prog-bar" style={{ width: reviewProgressWidth }} />
              </div>
              <div className="review-card">
                <div className="review-jp">{currentReviewWord.word}</div>
                <div className="review-reading" style={{ display: session.revealed ? 'block' : 'none' }}>
                  {currentReviewWord.reading}
                </div>
                <div className="review-meaning" style={{ display: session.revealed ? 'block' : 'none' }}>
                  {currentReviewWord.meaning}
                </div>
                {currentReviewWord.example && (
                  <div className="review-example" style={{ display: session.revealed ? 'block' : 'none' }}>
                    {currentReviewWord.example}
                    {exampleTranslation(currentReviewWord) && (
                      <>
                        <br />
                        <span style={{ opacity: 0.7 }}>{exampleTranslation(currentReviewWord)}</span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="review-actions">
                {!session.revealed ? (
                  <button className="btn-reveal" onClick={revealCard}>
                    答えを見る
                  </button>
                ) : (
                  <div className="grade-btns">
                    <button className="btn-grade again" onClick={() => gradeCard(1)}>
                      <span>もう一度</span>
                      <span className="grade-next">{intervals[1]}</span>
                    </button>
                    <button className="btn-grade hard" onClick={() => gradeCard(2)}>
                      <span>難しい</span>
                      <span className="grade-next">{intervals[2]}</span>
                    </button>
                    <button className="btn-grade good" onClick={() => gradeCard(3)}>
                      <span>覚えた</span>
                      <span className="grade-next">{intervals[3]}</span>
                    </button>
                    <button className="btn-grade easy" onClick={() => gradeCard(4)}>
                      <span>簡単</span>
                      <span className="grade-next">{intervals[4]}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {reviewResult && (
            <div className="review-session active">
              <div className="review-top">
                <span className="review-prog-text">
                  {reviewResult.total} / {reviewResult.total}
                </span>
                <button className="btn-exit" onClick={exitReview}>
                  ← 終了
                </button>
              </div>
              <div className="prog-bar-wrap">
                <div className="prog-bar" style={{ width: '100%' }} />
              </div>
              <div className="review-card">
                <div className="review-finish">
                  <div className="finish-big">お疲れ様でした</div>
                  <div className="finish-sub">
                    復習完了：{reviewResult.doneCount} 語
                    <br />
                    もう一度：{reviewResult.againCount} 語
                    <br />
                    <span style={{ opacity: 0.6 }}>次の復習まで頑張れ！</span>
                  </div>
                </div>
              </div>
              <div className="review-actions">
                <button className="btn-primary" onClick={exitReview}>
                  戻る
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {currentTab === 'chat' && (
        <div>
          {!hasApiKey ? (
            <div className="key-needed">
              <div>对话练习需要 API key。添加单词和复习可以照常使用；填好 key 后就能在这里和 AI 老师练习。</div>
              <button type="button" className="settings-btn" onClick={openSettings}>
                去填写
              </button>
            </div>
          ) : (
            <>
              <div className="vocab-hint">{vocabHint}</div>
              <div className="chat-area">
                <div className="chat-messages" ref={chatMessagesRef}>
                  {chatMessages.map((message) => (
                    <div key={message.id} className={`msg ${message.role === 'user' ? 'user' : 'ai'}`}>
                      {message.role === 'assistant' ? renderHighlightedText(message.content) : message.content}
                    </div>
                  ))}
                </div>
                <div className="chat-input-row">
                  <input
                    value={chatInput}
                    placeholder="メッセージを入力…"
                    onChange={(event) => setChatInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') sendChat();
                    }}
                  />
                  <button onClick={sendChat}>送信</button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {currentTab === 'story' && (
        <div>
          {!hasApiKey ? (
            <div className="key-needed">
              <div>编故事需要 API key。添加单词和复习可以照常使用；填好 key 后就能用今日单词生成短故事。</div>
              <button type="button" className="settings-btn" onClick={openSettings}>
                去填写
              </button>
            </div>
          ) : (
            <>
              <div className="vocab-hint">{vocabHint}</div>
              <div className="story-actions">
                <button className="btn-primary" disabled={isWritingStory} onClick={generateStory}>
                  {story ? '再生成一篇' : '用这些词写短故事'}
                </button>
              </div>
              {isWritingStory && <div className="loading-line">— 物語を書いています…</div>}
              {story && (
                <div className="story-card">
                  <div className="story-label">日本語</div>
                  <div className="story-ja">{renderHighlightedText(story.story_ja)}</div>
                  <div className="story-label">中文</div>
                  <div className="story-zh">{renderHighlightedText(story.story_zh)}</div>
                </div>
              )}
              {!story && !isWritingStory && (
                <div className="empty-state">
                  今日の単語で短い物語を作ります
                  <br />
                  上のボタンを押してください
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
