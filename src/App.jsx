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

const DICTIONARY_SYSTEM =
  '你是一个严格的日语字典API。只返回以下JSON，不要任何其他文字：' +
  '{"reading":"ひらがな読み","meaning":"日语意思（简洁）","example":"自然な例文（日语）","example_en":"英文翻译","level":"N5/N4/N3/N2/N1/その他","pos":"品詞"}';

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
  const parts = text.split(/(【.+?】)/g);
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

  const chatMessagesRef = useRef(null);

  useEffect(() => {
    localStorage.setItem('kotoba_words', JSON.stringify(words));
  }, [words]);

  useEffect(() => {
    localStorage.setItem('kotoba_cfg', JSON.stringify(cfg));
  }, [cfg]);

  useEffect(() => {
    if (!chatMessagesRef.current) return;
    chatMessagesRef.current.scrollTop = chatMessagesRef.current.scrollHeight;
  }, [chatMessages]);

  const dueWords = useMemo(
    () => words.filter((word) => Number(word.nextReview) <= Date.now()),
    [words]
  );

  const vocabHint = useMemo(() => {
    const hintWords = dueWords.length ? dueWords.slice(0, 4) : words.slice(0, 4);
    if (!hintWords.length) return '単語帳が空です。';
    const label = dueWords.length
      ? `復習待ち ${dueWords.length} 語を優先して使います：`
      : '全単語からランダムに：';
    return `${label}${hintWords.map((word) => word.word).join('、')}`;
  }, [dueWords, words]);

  const currentReviewWord = useMemo(() => {
    if (!session || session.finished) return null;
    const item = session.queue[session.idx];
    if (!item) return null;
    return words.find((word) => word.id === item.id) || null;
  }, [session, words]);

  async function callLLM(messages, system) {
    const isOpenRouter = cfg.endpoint.includes('openrouter.ai');
    const headers = { 'Content-Type': 'application/json' };
    let body;

    if (isOpenRouter) {
      headers.Authorization = `Bearer ${cfg.key}`;
      headers['HTTP-Referer'] = 'https://kotoba.app';
      headers['X-Title'] = 'kotoba';
      body = {
        model: cfg.model,
        messages: [{ role: 'system', content: system }, ...messages],
        max_tokens: 600,
      };
    } else {
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      if (cfg.key) headers['x-api-key'] = cfg.key;
      body = { model: cfg.model, max_tokens: 600, system, messages };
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
        // ignore JSON parse errors and keep fallback message
      }
      throw new Error(message);
    }

    const data = await response.json();
    return isOpenRouter
      ? data.choices?.[0]?.message?.content || ''
      : data.content?.[0]?.text || '';
  }

  async function handleAddWord() {
    const word = wordInput.trim();
    if (!word || isAdding) return;

    setWordInput('');
    setIsAdding(true);

    try {
      const text = await callLLM([{ role: 'user', content: word }], DICTIONARY_SYSTEM);
      let jsonText = text.trim();
      const matched = jsonText.match(/\{[\s\S]*?\}/);
      if (matched) jsonText = matched[0];
      const info = JSON.parse(jsonText);

      const newWord = {
        id: Date.now(),
        word,
        reading: info.reading || '?',
        meaning: info.meaning || '?',
        example: info.example || '',
        example_en: info.example_en || '',
        level: info.level || '?',
        pos: info.pos || '?',
        addedAt: Date.now(),
        nextReview: Date.now(),
        interval: 0,
        easeFactor: 2.5,
        reviews: 0,
        lapses: 0,
      };

      setWords((current) => [newWord, ...current]);
    } catch (error) {
      window.alert(`添加失败：${error.message}`);
    } finally {
      setIsAdding(false);
    }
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

    const userMessage = { id: `${Date.now()}-u`, role: 'user', content: text };
    setChatInput('');
    setIsChatting(true);
    setChatMessages((current) => [...current, userMessage, { id: `${Date.now()}-l`, role: 'loading', content: '…' }]);
    setChatHistory((current) => [...current, { role: 'user', content: text }]);

    const sourceWords = dueWords.length ? dueWords.slice(0, 5) : words.slice(0, 5);
    const vocab = sourceWords.map((word) => `${word.word}（${word.meaning}）`).join('、');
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

  const intervals = currentReviewWord ? calcPreviewIntervals(currentReviewWord) : null;
  const reviewProgress = session ? `${session.idx} / ${session.queue.length}` : '';
  const reviewProgressWidth = session ? `${(session.idx / session.queue.length) * 100}%` : '0%';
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
          ※ 默认 Nvidia Nemotron 免费模型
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
      </div>

      {currentTab === 'vocab' && (
        <div>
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
                return (
                  <div key={word.id} className="word-card">
                    <span className={`word-due ${due || word.interval === 0 ? '' : 'ok'}`}>{label}</span>
                    <div className="word-main">
                      <span className="word-jp">{word.word}</span>
                      <span className="word-reading">{word.reading}</span>
                    </div>
                    <div className="word-meaning">{word.meaning}</div>
                    {word.example && (
                      <div className="word-example">
                        {word.example}
                        <br />
                        <span style={{ opacity: 0.7 }}>{word.example_en}</span>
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
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {currentTab === 'review' && (
        <div>
          {!session && !reviewResult && (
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
                    <br />
                    <span style={{ opacity: 0.7 }}>{currentReviewWord.example_en}</span>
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
        </div>
      )}
    </div>
  );
}
