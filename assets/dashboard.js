import {
  getSettings,
  getAllProgress,
  exportAllDataAsJSON,
  importProgressFromJSON,
  buildLessonMarkdownLog,
  recordSrsResult,
  getDueSrsItems,
  getAllSrsItems,
  getSentenceBank,
  addSentenceToBank,
  removeSentenceFromBank
} from './storage.js';
import {
  escapeHtml,
  showToast,
  copyToClipboard,
  speakText,
  stopSpeaking,
  mountSettingsModal,
  openSettingsModal
} from './ui-helpers.js';

let curriculum = null;
let lessonIndex = [];
let loadedLessons = new Map();
let quizItems = [];
let quizState = { index: 0, score: 0, revealed: false, finished: false };
let isBankRadioPlaying = false;

async function init() {
  mountSettingsModal(updateAiStatusPill);
  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);
  updateAiStatusPill(getSettings());
  bindTabs();

  try {
    const [currRes, idxRes] = await Promise.all([
      fetch('data/curriculum.json'),
      fetch('data/lessons/index.json')
    ]);
    curriculum = await currRes.json();
    const idxData = await idxRes.json();
    lessonIndex = idxData.lessons || [];

    // Preload all lesson JSON files for review quiz & cumulative logs
    await Promise.all(
      lessonIndex.map(async (meta) => {
        try {
          const r = await fetch(meta.file);
          const data = await r.json();
          loadedLessons.set(meta.id, data);
        } catch (err) {
          console.error('Failed to load lesson:', meta.file, err);
        }
      })
    );

    renderTopics();
    renderStatsAndContinue();
    renderRoadmap();
    populateQuizWeeks();
    renderBank();
    renderLogs();
    bindQuizControls();
    bindBankControls();
    bindLogControls();
  } catch (err) {
    console.error(err);
    document.getElementById('roadmap-container').innerHTML = `
      <div class="rounded-2xl bg-amber-50 border border-amber-200 p-5 text-sm text-amber-900">
        <strong>데이터를 불러오지 못했습니다.</strong> 로컬에서 직접 <code>index.html</code>을 열면 브라우저 보안(CORS)으로 JSON 로드가 차단될 수 있습니다.
        GitHub Pages URL 또는 로컬 서버(<code>npx serve .</code> / <code>python -m http.server</code>)로 접속해 주세요.
      </div>
    `;
  }
}

function updateAiStatusPill(settings) {
  const pill = document.getElementById('ai-status-pill');
  if (settings.apiKey) {
    pill.className =
      'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
    pill.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span>Gemini 연결됨 (${escapeHtml(settings.model)})`;
  } else {
    pill.className =
      'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200';
    pill.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400"></span>AI 키 미설정 (복사 모드)`;
  }
}

function bindTabs() {
  const tabs = document.querySelectorAll('.dash-tab');
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      tabs.forEach((b) => {
        const active = b.dataset.tab === target;
        b.className = active
          ? 'dash-tab shrink-0 px-4 py-2.5 rounded-xl text-sm font-bold bg-indigo-600 text-white shadow-sm transition'
          : 'dash-tab shrink-0 px-4 py-2.5 rounded-xl text-sm font-bold bg-white text-slate-600 hover:text-indigo-700 border border-slate-200 transition';
      });
      ['roadmap', 'quiz', 'bank', 'logs'].forEach((id) => {
        document.getElementById(`tab-${id}`).classList.toggle('hidden', id !== target);
      });
      if (target === 'bank') renderBank();
      if (target === 'logs') renderLogs();
    });
  });
}

function renderTopics() {
  const el = document.getElementById('topics-chips');
  el.innerHTML = (curriculum.everydayTopics || [])
    .map(
      (t) =>
        `<span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">${escapeHtml(t)}</span>`
    )
    .join('');
}

function renderStatsAndContinue() {
  const allProgress = getAllProgress();
  let completedDays = 0;
  let totalMasteredExprs = 0;
  let totalCompletedDrills = 0;
  let totalNotes = 0;

  let nextLesson = lessonIndex[0] || null;
  for (const meta of lessonIndex) {
    const p = allProgress[meta.id];
    if (p?.completed) {
      completedDays++;
    } else if (!nextLesson || allProgress[nextLesson.id]?.completed) {
      nextLesson = meta;
    }
    if (p) {
      totalMasteredExprs += (p.masteredExprs || []).length;
      totalCompletedDrills += (p.completedDrills || []).length;
      if (p.notes && (p.notes.mistake1 || p.notes.mistake2 || p.notes.ihSentence)) {
        totalNotes++;
      }
    }
  }

  document.getElementById('stat-completed-days').textContent = `${completedDays} / ${lessonIndex.length}`;
  document.getElementById('stat-expressions').textContent = `${totalMasteredExprs}개`;
  document.getElementById('stat-drills').textContent = `${totalCompletedDrills}문장`;
  document.getElementById('stat-notes').textContent = `${totalNotes}건`;

  const cta = document.getElementById('continue-lesson-btn');
  if (nextLesson) {
    cta.href = `lesson.html?id=${encodeURIComponent(nextLesson.id)}`;
    cta.textContent = `▶ ${nextLesson.week}주차 ${nextLesson.day}일차 학습하기`;
  }
}

function renderRoadmap() {
  const container = document.getElementById('roadmap-container');
  const allProgress = getAllProgress();

  const phaseColors = {
    indigo: {
      badge: 'bg-indigo-100 text-indigo-800',
      border: 'border-indigo-200',
      accent: 'text-indigo-600'
    },
    emerald: {
      badge: 'bg-emerald-100 text-emerald-800',
      border: 'border-emerald-200',
      accent: 'text-emerald-600'
    },
    amber: {
      badge: 'bg-amber-100 text-amber-800',
      border: 'border-amber-200',
      accent: 'text-amber-700'
    }
  };

  container.innerHTML = curriculum.phases
    .map((phase) => {
      const style = phaseColors[phase.color] || phaseColors.indigo;
      const weeks = curriculum.weeks.filter((w) => w.phase === phase.id);
      const corrInfo = curriculum.correctionStyles[phase.correctionStyle];

      return `
        <div class="space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
            <div class="flex items-center gap-2.5 flex-wrap">
              <span class="px-2.5 py-1 rounded-full text-xs font-extrabold ${style.badge}">
                ${escapeHtml(phase.name)} · ${escapeHtml(phase.weekRange)}
              </span>
              <h3 class="text-lg font-extrabold text-slate-900">${escapeHtml(phase.title)}</h3>
            </div>
            <span class="text-xs font-semibold text-slate-500">교정: ${escapeHtml(corrInfo.shortLabel)}</span>
          </div>

          <div class="grid md:grid-cols-2 gap-3.5">
            ${weeks
              .map((w) => {
                const weekLessons = lessonIndex.filter((l) => l.week === w.week);
                const doneCount = weekLessons.filter((l) => allProgress[l.id]?.completed).length;

                return `
                  <article class="bg-white rounded-2xl border ${weekLessons.length ? style.border : 'border-slate-200'} p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4">
                    <div>
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-extrabold ${style.accent}">${w.week}주차</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          weekLessons.length
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-slate-100 text-slate-500'
                        }">
                          ${weekLessons.length ? `${doneCount}/${weekLessons.length} 완료` : '오픈 예정'}
                        </span>
                      </div>
                      <h4 class="text-base font-bold text-slate-900 mt-1">${escapeHtml(w.grammar)}</h4>
                      <p class="text-xs text-slate-500 mt-1 leading-relaxed">${escapeHtml(w.vocabTheme)}</p>
                    </div>

                    <div class="space-y-2">
                      ${
                        weekLessons.length
                          ? weekLessons
                              .map((l) => {
                                const p = allProgress[l.id];
                                const isDone = Boolean(p?.completed);
                                const drillDone = (p?.completedDrills || []).length;
                                return `
                                  <a href="lesson.html?id=${encodeURIComponent(l.id)}"
                                    class="flex items-center justify-between gap-3 p-3 rounded-xl border ${
                                      isDone
                                        ? 'border-emerald-200 bg-emerald-50/50 hover:bg-emerald-50'
                                        : 'border-slate-200 bg-slate-50/70 hover:bg-indigo-50/60 hover:border-indigo-300'
                                    } transition group">
                                    <div class="min-w-0">
                                      <div class="flex items-center gap-2">
                                        <span class="text-xs font-extrabold ${isDone ? 'text-emerald-700' : 'text-indigo-700'}">
                                          ${isDone ? '✅' : '📘'} ${l.day}일 차
                                        </span>
                                        <span class="text-[11px] text-slate-400">${escapeHtml(l.date)}</span>
                                      </div>
                                      <p class="text-xs font-semibold text-slate-700 truncate mt-0.5">${escapeHtml(l.topic)}</p>
                                    </div>
                                    <div class="shrink-0 flex items-center gap-2">
                                      <span class="text-[11px] font-semibold text-slate-500 tabular-nums">${drillDone}/${l.drillCount}</span>
                                      <span class="text-indigo-600 font-bold text-xs group-hover:translate-x-0.5 transition-transform">열기 →</span>
                                    </div>
                                  </a>
                                `;
                              })
                              .join('')
                          : `<div class="p-3 rounded-xl border border-dashed border-slate-200 text-xs text-slate-400 text-center">
                               아직 생성된 일차 페이지가 없습니다
                             </div>`
                      }
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    })
    .join('');
}

/* ========================================================================
 * Weekly Random Review Quiz (15 -> 5 Expressions)
 * ======================================================================== */
function populateQuizWeeks() {
  const select = document.getElementById('quiz-week-select');
  const weeks = [...new Set(lessonIndex.map((l) => l.week))].sort((a, b) => a - b);
  weeks.forEach((w) => {
    const opt = document.createElement('option');
    opt.value = String(w);
    opt.textContent = `${w}주차 표현 복습`;
    select.appendChild(opt);
  });
}

function bindQuizControls() {
  document.getElementById('start-quiz-btn').addEventListener('click', startQuiz);
  startQuiz();
}

function startQuiz() {
  const weekVal = document.getElementById('quiz-week-select').value;
  let pool = [];

  if (weekVal === 'srs') {
    const due = getDueSrsItems(10);
    const fallbackAll = Object.values(getAllSrsItems()).sort((a, b) => (b.misses || 0) - (a.misses || 0));
    pool = (due.length ? due : fallbackAll).map((s) => ({
      ...s,
      badge: `SRS · 오답 ${s.misses || 0}회`
    }));
  } else {
    for (const [id, lesson] of loadedLessons.entries()) {
      if (weekVal !== 'all' && String(lesson.week) !== weekVal) continue;
      for (const expr of lesson.expressions || []) {
        pool.push({
          ...expr,
          lessonId: lesson.id,
          lessonLabel: `${lesson.week}주차 ${lesson.day}일차`
        });
      }
    }
    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }

  quizItems = pool.slice(0, 5);
  quizState = { index: 0, score: 0, revealed: false, finished: false };
  renderQuizStage();
}

function renderQuizStage() {
  const stage = document.getElementById('quiz-stage');
  if (!quizItems.length) {
    stage.innerHTML = `<div class="rounded-xl bg-slate-50 border border-slate-200 p-6 text-center text-sm text-slate-500">출제할 표현 데이터가 없습니다.</div>`;
    return;
  }

  if (quizState.finished) {
    stage.innerHTML = `
      <div class="rounded-2xl bg-indigo-50 border border-indigo-200 p-6 text-center space-y-3">
        <p class="text-xs font-bold text-indigo-600 uppercase">Quiz Complete</p>
        <h3 class="text-2xl font-extrabold text-slate-900">${quizState.score} / ${quizItems.length} 기억 성공!</h3>
        <p class="text-sm text-slate-600">
          ${quizState.score === quizItems.length ? '완벽합니다! 오늘 프리토킹에서도 바로 써먹어 보세요.' : '헷갈린 표현은 한 번 더 소리 내어 읽고 다시 뽑아보세요.'}
        </p>
        <button id="quiz-restart-btn" type="button"
          class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-sm transition">
          🎲 다시 5문제 뽑기
        </button>
      </div>
    `;
    stage.querySelector('#quiz-restart-btn').addEventListener('click', startQuiz);
    return;
  }

  const item = quizItems[quizState.index];
  stage.innerHTML = `
    <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-5 sm:p-6 space-y-4">
      <div class="flex items-center justify-between text-xs font-bold text-slate-500">
        <span>문제 ${quizState.index + 1} / ${quizItems.length} · ${escapeHtml(item.lessonLabel)}</span>
        <span class="text-indigo-600">현재 점수: ${quizState.score}</span>
      </div>

      <div class="bg-white rounded-2xl border border-slate-200 p-5 space-y-2 text-center">
        <span class="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700">${escapeHtml(item.badge)}</span>
        <p class="text-lg sm:text-xl font-extrabold text-slate-900 mt-1">${escapeHtml(item.meaning)}</p>
        <p class="text-sm text-slate-500">예문 뜻: "${escapeHtml(item.exampleKo)}"</p>
      </div>

      ${
        quizState.revealed
          ? `
            <div class="rounded-2xl bg-emerald-50 border border-emerald-200 p-5 space-y-3">
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span class="text-xs font-bold text-emerald-700">정답 표현</span>
                  <p class="text-xl font-extrabold text-emerald-950">${escapeHtml(item.expression)}</p>
                </div>
                <button id="quiz-speak-expr" type="button"
                  class="self-start sm:self-center px-3 py-1.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-600 hover:text-white transition">
                  ▶ 발음 듣기
                </button>
              </div>
              <div class="pt-2 border-t border-emerald-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <p class="text-sm font-semibold text-emerald-900">"${escapeHtml(item.example)}"</p>
                <button id="quiz-speak-ex" type="button"
                  class="self-start sm:self-center px-3 py-1.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-600 hover:text-white transition">
                  ▶ 예문 듣기
                </button>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <button id="quiz-miss-btn" type="button"
                class="py-3 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold text-sm transition">
                😅 헷갈렸어요 (복습 필요)
              </button>
              <button id="quiz-hit-btn" type="button"
                class="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-sm transition">
                ✅ 바로 떠올렸어요!
              </button>
            </div>
          `
          : `
            <div class="text-center space-y-2">
              <p class="text-xs text-slate-500">먼저 큰 소리로 영어로 말해 본 뒤 정답을 확인하세요!</p>
              <button id="quiz-reveal-btn" type="button"
                class="w-full sm:w-auto px-8 py-3 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-bold text-sm shadow-sm transition">
                👀 정답 &amp; 예문 확인하기
              </button>
            </div>
          `
      }
    </div>
  `;

  if (!quizState.revealed) {
    stage.querySelector('#quiz-reveal-btn').addEventListener('click', () => {
      quizState.revealed = true;
      renderQuizStage();
    });
  } else {
    const speed = getSettings().ttsSpeed || 1.0;
    stage.querySelector('#quiz-speak-expr').addEventListener('click', (e) => {
      speakText(item.speakExpr || item.expression, { speed, btnEl: e.currentTarget });
    });
    stage.querySelector('#quiz-speak-ex').addEventListener('click', (e) => {
      speakText(item.example, { speed, btnEl: e.currentTarget });
    });
    stage.querySelector('#quiz-hit-btn').addEventListener('click', () => nextQuizCard(true));
    stage.querySelector('#quiz-miss-btn').addEventListener('click', () => nextQuizCard(false));
  }
}

function nextQuizCard(correct) {
  const item = quizItems[quizState.index];
  if (item) {
    const { intervalDays } = recordSrsResult(item, correct);
    if (!correct) {
      showToast(`📌 "${item.expression}" SRS 취약 복습에 등록! 다음 학습 워밍업에 다시 출제됩니다.`);
    } else if (intervalDays >= 3) {
      showToast(`✅ 기억 성공! 다음 SRS 복습은 ${intervalDays}일 뒤입니다.`);
    }
  }

  if (correct) quizState.score++;
  if (quizState.index + 1 >= quizItems.length) {
    quizState.finished = true;
  } else {
    quizState.index++;
    quizState.revealed = false;
  }
  renderQuizStage();
}

/* ========================================================================
 * My IH Sentence Bank & Radio Continuous Playback
 * ======================================================================== */
function stopBankRadio() {
  isBankRadioPlaying = false;
  stopSpeaking();
  const btn = document.getElementById('bank-play-all-btn');
  if (btn) {
    btn.textContent = '▶ 전체 라디오 연속 재생';
    btn.className = 'shrink-0 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-extrabold shadow-sm transition';
  }
}

function renderBank() {
  const listEl = document.getElementById('bank-list');
  const bank = getSentenceBank();

  if (!bank.length) {
    listEl.innerHTML = `
      <div class="rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-2">
        <p class="text-sm font-bold text-slate-700">아직 저장된 IH 문장이 없습니다.</p>
        <p class="text-xs text-slate-500">일별 학습 페이지의 AI 교정 카드나 60초 모놀로그에서 <strong>⭐ 저장</strong>을 누르거나 위 입력창에서 직접 추가해 보세요!</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = bank
    .map(
      (item, idx) => `
      <article class="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="min-w-0 space-y-1">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-100 text-amber-800">#${idx + 1}</span>
            ${item.sourceLabel ? `<span class="text-[11px] font-semibold text-slate-500">${escapeHtml(item.sourceLabel)}</span>` : ''}
          </div>
          <p class="text-sm sm:text-base font-bold text-slate-900 leading-relaxed">"${escapeHtml(item.text)}"</p>
          ${item.meaningKo ? `<p class="text-xs text-slate-500">${escapeHtml(item.meaningKo)}</p>` : ''}
        </div>
        <div class="flex items-center gap-2 self-start sm:self-center shrink-0">
          <button id="bank-play-${item.id}" type="button" data-speak="${escapeHtml(item.text)}"
            class="bank-speak-btn px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 text-xs font-bold transition">
            ▶ 듣기
          </button>
          <button type="button" data-del-id="${item.id}"
            class="bank-del-btn px-2.5 py-1.5 rounded-xl bg-white hover:bg-rose-50 text-slate-400 hover:text-rose-600 border border-slate-200 text-xs font-bold transition">
            삭제
          </button>
        </div>
      </article>
    `
    )
    .join('');

  const speed = getSettings().ttsSpeed || 1.0;
  listEl.querySelectorAll('.bank-speak-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (isBankRadioPlaying) stopBankRadio();
      speakText(btn.dataset.speak, { speed, btnEl: btn });
    });
  });

  listEl.querySelectorAll('.bank-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (isBankRadioPlaying) stopBankRadio();
      removeSentenceFromBank(btn.dataset.delId);
      renderBank();
      showToast('문장 뱅크에서 삭제되었습니다.');
    });
  });
}

function bindBankControls() {
  document.getElementById('bank-add-btn').addEventListener('click', () => {
    const enInput = document.getElementById('bank-new-en');
    const koInput = document.getElementById('bank-new-ko');
    const text = enInput.value.trim();
    if (!text) {
      showToast('저장할 영어 문장을 입력해 주세요.', true);
      enInput.focus();
      return;
    }
    const res = addSentenceToBank({
      text,
      meaningKo: koInput.value.trim(),
      sourceLabel: '직접 추가'
    });
    if (res.added) {
      enInput.value = '';
      koInput.value = '';
      renderBank();
      showToast('⭐ 내 IH 문장 뱅크에 추가되었습니다!');
    } else if (res.duplicate) {
      showToast('이미 저장된 문장입니다.');
    }
  });

  document.getElementById('bank-play-all-btn').addEventListener('click', (e) => {
    if (isBankRadioPlaying) {
      stopBankRadio();
      return;
    }
    const bank = getSentenceBank();
    if (!bank.length) {
      showToast('재생할 저장 문장이 없습니다.', true);
      return;
    }
    isBankRadioPlaying = true;
    const btn = e.currentTarget;
    btn.textContent = '■ 라디오 재생 정지';
    btn.className = 'shrink-0 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-extrabold shadow-sm transition';

    const speed = getSettings().ttsSpeed || 1.0;
    let idx = 0;
    function playNext() {
      if (!isBankRadioPlaying || idx >= bank.length) {
        stopBankRadio();
        return;
      }
      const item = bank[idx++];
      const itemBtn = document.getElementById(`bank-play-${item.id}`);
      speakText(item.text, {
        speed,
        btnEl: itemBtn,
        onEnd: () => {
          if (isBankRadioPlaying) setTimeout(playNext, 700);
        }
      });
    }
    playNext();
  });
}

/* ========================================================================
 * Cumulative Study Logs & Mistake Archive
 * ======================================================================== */
function renderLogs() {
  const container = document.getElementById('logs-container');
  const allProgress = getAllProgress();

  const entries = lessonIndex
    .map((meta) => ({
      meta,
      lesson: loadedLessons.get(meta.id),
      progress: allProgress[meta.id]
    }))
    .filter(
      ({ progress }) =>
        progress &&
        (progress.completed ||
          progress.notes?.mistake1 ||
          progress.notes?.mistake2 ||
          progress.notes?.ihSentence)
    );

  if (!entries.length) {
    container.innerHTML = `
      <div class="rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-2">
        <p class="text-sm font-bold text-slate-700">아직 기록된 학습 로그가 없습니다.</p>
        <p class="text-xs text-slate-500">일별 학습 페이지의 [마무리. 오늘의 노트 정리]를 저장하면 이곳에 자동으로 누적됩니다.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = entries
    .map(({ meta, lesson, progress }) => {
      const dateStr = (progress.completedAt || meta.date || '').slice(0, 10);
      const exprs = (lesson?.expressions || []).map((e) => e.expression);
      return `
        <article class="rounded-2xl border border-slate-200 bg-slate-50/60 p-5 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span class="text-xs font-extrabold text-indigo-600">${meta.week}주차 ${meta.day}일 차 (${escapeHtml(dateStr)})</span>
              <h3 class="text-base font-bold text-slate-900">${escapeHtml(meta.title)} · ${escapeHtml(meta.topic)}</h3>
            </div>
            <a href="lesson.html?id=${encodeURIComponent(meta.id)}"
              class="text-xs font-bold text-indigo-600 hover:underline">페이지 열기 →</a>
          </div>

          <div class="flex flex-wrap gap-1.5">
            ${exprs
              .map(
                (ex) =>
                  `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-white border border-slate-200 text-slate-700">${escapeHtml(ex)}</span>`
              )
              .join('')}
          </div>

          <div class="grid sm:grid-cols-2 gap-3 text-sm">
            <div class="rounded-xl bg-rose-50/70 border border-rose-200 p-3.5">
              <p class="text-xs font-bold text-rose-700 mb-1">단골 실수 Top 2</p>
              <ol class="list-decimal list-inside space-y-1 text-slate-800 text-xs sm:text-sm">
                <li>${escapeHtml(progress.notes?.mistake1 || '(미기록)')}</li>
                <li>${escapeHtml(progress.notes?.mistake2 || '(미기록)')}</li>
              </ol>
            </div>
            <div class="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3.5">
              <p class="text-xs font-bold text-emerald-700 mb-1">IH급 업그레이드 내 문장</p>
              <p class="text-slate-900 font-semibold text-xs sm:text-sm">${escapeHtml(progress.notes?.ihSentence || '(미기록)')}</p>
              ${
                progress.notes?.reflection
                  ? `<p class="text-xs text-emerald-800/80 mt-2 pt-2 border-t border-emerald-200/70">${escapeHtml(progress.notes.reflection)}</p>`
                  : ''
              }
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function bindLogControls() {
  document.getElementById('copy-all-md-btn').addEventListener('click', () => {
    const allProgress = getAllProgress();
    const blocks = ['# 누적 영어 스피킹 학습 로그 (IM1 → IH)', ''];
    for (const meta of lessonIndex) {
      const lesson = loadedLessons.get(meta.id);
      const progress = allProgress[meta.id];
      if (!lesson || !progress) continue;
      if (progress.completed || progress.notes?.mistake1 || progress.notes?.ihSentence) {
        blocks.push(buildLessonMarkdownLog(lesson, progress));
        blocks.push('');
      }
    }
    if (blocks.length <= 2) {
      showToast('복사할 학습 로그가 아직 없습니다.', true);
      return;
    }
    copyToClipboard(blocks.join('\n'), '전체 학습 로그(Markdown)가 복사되었습니다!');
  });

  document.getElementById('export-json-btn').addEventListener('click', () => {
    const json = exportAllDataAsJSON();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `english-speaking-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('학습 기록 JSON 백업 파일이 다운로드되었습니다.');
  });

  document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importProgressFromJSON(text);
      renderStatsAndContinue();
      renderRoadmap();
      renderLogs();
      showToast('학습 백업이 복원되었습니다!');
    } catch (err) {
      showToast(err.message || '복원에 실패했습니다.', true);
    } finally {
      e.target.value = '';
    }
  });
}

window.addEventListener('DOMContentLoaded', init);
