import {
  getSettings,
  saveSettings,
  getLessonProgress,
  saveLessonProgress,
  buildLessonMarkdownLog
} from './storage.js';
import {
  callGemini,
  gradeSingleDrill,
  gradeAllDrills,
  buildFreeTalkSystemPrompt,
  generateWrapupNotes,
  getCorrectionRuleText,
  GeminiLiveSession
} from './gemini.js';
import {
  escapeHtml,
  renderSimpleMarkdown,
  showToast,
  copyToClipboard,
  speakText,
  stopSpeaking,
  mountSettingsModal,
  openSettingsModal
} from './ui-helpers.js';

let lesson = null;
let lessonIndex = [];
let progress = null;
let currentSpeed = 1.0;
let repeat3x = false;
let blindMode = false;
let isPlayingAll = false;
let grammarExpanded = true;

// STT state
let recognition = null;
let recordingTarget = null; // 'drill-1' | 'chat'
let sttManualStop = false;
let sttStopCurrent = null;

// Timer state
let timerSeconds = 3600;
let timerInterval = null;
let timerRunning = false;

// Free-talking state
let liveSession = null;
let liveTimerInterval = null;
let liveElapsed = 0;
let liveCurrentUserEl = null;
let liveCurrentAiEl = null;
let liveTranscriptLog = []; // { role: 'user'|'model', text }
let chatInteractionId = null;

async function init() {
  mountSettingsModal(onSettingsUpdated);
  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);

  const settings = getSettings();
  currentSpeed = settings.ttsSpeed || 1.0;
  onSettingsUpdated(settings);

  const params = new URLSearchParams(window.location.search);
  let lessonId = params.get('id');

  try {
    const idxRes = await fetch('data/lessons/index.json');
    const idxData = await idxRes.json();
    lessonIndex = idxData.lessons || [];

    if (!lessonId && lessonIndex.length) {
      lessonId = lessonIndex[0].id;
    }
    const meta = lessonIndex.find((l) => l.id === lessonId) || lessonIndex[0];
    if (!meta) throw new Error('등록된 학습 페이지가 없습니다.');

    const lessonRes = await fetch(meta.file);
    lesson = await lessonRes.json();
    progress = getLessonProgress(lesson.id);

    renderHeader();
    applySpeedUI(currentSpeed);
    applyAccentUI(settings.ttsAccent || 'en-US');
    applyStudyMode(settings.studyMode || 'full', false);
    renderExpressions();
    renderGrammar();
    renderDrills();
    renderFreeTalk();
    renderWrapupNotes();
    renderPager();
    bindGlobalControls();
  } catch (err) {
    console.error(err);
    showNotice(
      '학습 데이터를 불러오지 못했습니다. GitHub Pages URL 또는 로컬 서버(npx serve . / python -m http.server)로 열어 주세요.'
    );
  }
}

function onSettingsUpdated(settings) {
  const dot = document.getElementById('ai-dot');
  if (dot) {
    dot.className = settings.apiKey
      ? 'w-2 h-2 rounded-full bg-emerald-500'
      : 'w-2 h-2 rounded-full bg-slate-400';
  }
  applyAccentUI(settings.ttsAccent || 'en-US');
}

function showNotice(msg) {
  const box = document.getElementById('browser-notice');
  document.getElementById('browser-notice-text').textContent = msg;
  box.classList.remove('hidden');
}

/* ========================================================================
 * Header, Study Mode (60m / 30m), Timer & Speed Controls
 * ======================================================================== */
function renderHeader() {
  document.title = `${lesson.week}주차 ${lesson.day}일 차 | ${lesson.grammarTitle}`;
  document.getElementById('lesson-title').innerHTML = `${lesson.week}주차 ${lesson.day}일 차 <span class="text-indigo-600">|</span> ${escapeHtml(lesson.grammarTitle)}`;
  document.getElementById('lesson-topic').textContent = `일상 주제: ${lesson.topic}`;

  const corrBadge = document.getElementById('correction-badge');
  if (lesson.week <= 4) {
    corrBadge.textContent = '1~4주 · 밸런스형 교정';
    corrBadge.className =
      'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100';
  } else {
    corrBadge.textContent = '5~12주 · 점진적 강화 교정';
    corrBadge.className =
      'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-100';
  }

  document.getElementById('lesson-summary-box').innerHTML = `
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <p>${escapeHtml(lesson.summary)}</p>
      <span class="shrink-0 text-xs font-bold text-slate-400">${escapeHtml(lesson.date || '')}</span>
    </div>
  `;
}

function applySpeedUI(speed) {
  currentSpeed = speed;
  document.querySelectorAll('.speed-btn').forEach((btn) => {
    const active = Number(btn.dataset.speed) === speed;
    btn.className = active
      ? 'speed-btn px-2 py-1 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
      : 'speed-btn px-2 py-1 text-xs font-bold rounded-lg text-slate-600 hover:text-slate-900 transition';
  });
}

function applyAccentUI(accent) {
  document.querySelectorAll('.accent-btn').forEach((btn) => {
    const active = btn.dataset.accent === accent;
    btn.className = active
      ? 'accent-btn px-2 py-1 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
      : 'accent-btn px-2 py-1 text-xs font-bold rounded-lg text-slate-600 hover:text-slate-900 transition';
  });
}

function applyStudyMode(mode, persist = true) {
  if (persist) saveSettings({ studyMode: mode });
  const isShort = mode === 'short';

  document.getElementById('mode-full').className = !isShort
    ? 'px-2.5 py-1 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
    : 'px-2.5 py-1 text-xs font-bold rounded-lg text-slate-600 hover:text-slate-900 transition';
  document.getElementById('mode-short').className = isShort
    ? 'px-2.5 py-1 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
    : 'px-2.5 py-1 text-xs font-bold rounded-lg text-slate-600 hover:text-slate-900 transition';

  document.getElementById('short-mode-banner').classList.toggle('hidden', !isShort);
  document.getElementById('step-2-card').classList.toggle('short-mode-muted', isShort);
  document.getElementById('step-4-wrapper').classList.toggle('short-mode-muted', isShort);

  if (isShort && grammarExpanded) {
    setGrammarExpanded(false);
  } else if (!isShort && !grammarExpanded) {
    setGrammarExpanded(true);
  }

  if (!timerRunning) {
    timerSeconds = isShort ? 1800 : 3600;
    renderTimerDisplay();
  }
}

function renderTimerDisplay() {
  const m = String(Math.floor(timerSeconds / 60)).padStart(2, '0');
  const s = String(timerSeconds % 60).padStart(2, '0');
  document.getElementById('timer-display').textContent = `${m}:${s}`;
}

function bindGlobalControls() {
  document.querySelectorAll('.speed-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sp = Number(btn.dataset.speed);
      applySpeedUI(sp);
      saveSettings({ ttsSpeed: sp });
    });
  });

  document.querySelectorAll('.accent-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = btn.dataset.accent;
      applyAccentUI(acc);
      saveSettings({ ttsAccent: acc });
      const label = acc === 'en-GB' ? '🇬🇧 영국 영어(UK)' : acc === 'mix' ? '🔀 미국·영국 번갈아 듣기' : '🇺🇸 미국 영어(US)';
      showToast(`예문 억양 변경: ${label}`);
    });
  });

  document.getElementById('mode-full').addEventListener('click', () => applyStudyMode('full'));
  document.getElementById('mode-short').addEventListener('click', () => applyStudyMode('short'));

  document.getElementById('timer-toggle-btn').addEventListener('click', (e) => {
    if (timerRunning) {
      clearInterval(timerInterval);
      timerRunning = false;
      e.currentTarget.textContent = '▶';
    } else {
      timerRunning = true;
      e.currentTarget.textContent = '❚❚';
      timerInterval = setInterval(() => {
        if (timerSeconds > 0) {
          timerSeconds--;
          renderTimerDisplay();
        } else {
          clearInterval(timerInterval);
          timerRunning = false;
          document.getElementById('timer-toggle-btn').textContent = '▶';
          showToast('⏰ 목표 학습 시간이 완료되었습니다! 수고하셨어요!');
        }
      }, 1000);
    }
  });

  document.getElementById('timer-reset-btn').addEventListener('click', () => {
    clearInterval(timerInterval);
    timerRunning = false;
    document.getElementById('timer-toggle-btn').textContent = '▶';
    timerSeconds = getSettings().studyMode === 'short' ? 1800 : 3600;
    renderTimerDisplay();
  });

  // Step 1 controls
  document.getElementById('repeat3x-btn').addEventListener('click', (e) => {
    repeat3x = !repeat3x;
    e.currentTarget.textContent = `🔁 3회 반복: ${repeat3x ? 'ON' : 'OFF'}`;
    e.currentTarget.className = repeat3x
      ? 'px-3 py-2 rounded-xl text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-300 transition'
      : 'px-3 py-2 rounded-xl text-xs font-bold bg-white hover:bg-indigo-50 text-slate-700 border border-slate-200 transition';
  });

  document.getElementById('blind-mode-btn').addEventListener('click', (e) => {
    blindMode = !blindMode;
    e.currentTarget.textContent = `🙈 암기 가리기: ${blindMode ? 'ON' : 'OFF'}`;
    e.currentTarget.className = blindMode
      ? 'px-3 py-2 rounded-xl text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300 transition'
      : 'px-3 py-2 rounded-xl text-xs font-bold bg-white hover:bg-indigo-50 text-slate-700 border border-slate-200 transition';
    renderExpressions();
  });

  document.getElementById('play-all-btn').addEventListener('click', togglePlayAll);

  // Step 2 accordion
  document.getElementById('grammar-toggle-btn').addEventListener('click', () => {
    setGrammarExpanded(!grammarExpanded);
  });

  // Step 3 bottom buttons
  document.getElementById('copy-all-btn').addEventListener('click', copyAllAnswersPrompt);
  document.getElementById('ai-grade-all-btn').addEventListener('click', handleAiGradeAll);
  document.getElementById('clear-batch-feedback-btn').addEventListener('click', () => {
    document.getElementById('batch-feedback-box').classList.add('hidden');
  });

  // Wrap-up controls
  bindWrapupControls();
}

/* ========================================================================
 * STEP 1: Expressions + Shadowing TTS
 * ======================================================================== */
function speakWithOptionalRepeat(text, btnEl) {
  if (isPlayingAll) stopPlayAll();
  const times = repeat3x ? 3 : 1;
  let count = 0;

  function next() {
    if (count >= times) return;
    count++;
    speakText(text, {
      speed: currentSpeed,
      btnEl,
      onEnd: () => {
        if (count < times) setTimeout(next, 550);
      }
    });
  }
  next();
}

function stopPlayAll() {
  isPlayingAll = false;
  stopSpeaking();
  const btn = document.getElementById('play-all-btn');
  btn.classList.remove('bg-rose-600', 'hover:bg-rose-700');
  btn.classList.add('bg-indigo-600', 'hover:bg-indigo-700');
  document.getElementById('play-all-label').textContent = '▶ 전체 연속 재생';
}

function togglePlayAll() {
  if (isPlayingAll) {
    stopPlayAll();
    return;
  }
  isPlayingAll = true;
  const btn = document.getElementById('play-all-btn');
  btn.classList.remove('bg-indigo-600', 'hover:bg-indigo-700');
  btn.classList.add('bg-rose-600', 'hover:bg-rose-700');
  document.getElementById('play-all-label').textContent = '■ 연속 재생 정지';

  const queue = [];
  const reps = repeat3x ? 3 : 1;
  lesson.expressions.forEach((item) => {
    for (let r = 0; r < reps; r++) {
      queue.push({ text: item.speakExpr || item.expression, btnId: `expr-play-${item.id}` });
    }
    for (let r = 0; r < reps; r++) {
      queue.push({ text: item.example, btnId: `ex-play-${item.id}` });
    }
  });

  let idx = 0;
  function playNext() {
    if (!isPlayingAll || idx >= queue.length) {
      stopPlayAll();
      return;
    }
    const cur = queue[idx++];
    const targetBtn = document.getElementById(cur.btnId);
    speakText(cur.text, {
      speed: currentSpeed,
      btnEl: targetBtn,
      onEnd: () => {
        if (isPlayingAll) setTimeout(playNext, 450);
      }
    });
  }
  playNext();
}

function renderExpressions() {
  const container = document.getElementById('expressions-container');
  const masteredSet = new Set(progress.masteredExprs || []);
  const blurCls = blindMode ? 'blind-blur' : '';

  container.innerHTML = lesson.expressions
    .map((item) => {
      const mastered = masteredSet.has(item.id);
      return `
        <article class="bg-white rounded-2xl border ${
          item.isFiller ? 'border-amber-200 bg-amber-50/20' : mastered ? 'border-emerald-300 bg-emerald-50/10' : 'border-slate-200'
        } p-4 sm:p-5 shadow-sm hover:shadow-md transition-shadow">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="flex items-start sm:items-center flex-wrap gap-2">
              <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                item.isFiller ? 'bg-amber-100 text-amber-800' : 'bg-indigo-50 text-indigo-700'
              }">
                ${escapeHtml(item.badge)}
              </span>
              <h3 class="text-lg font-extrabold text-slate-900 tracking-tight ${blurCls}" onclick="this.classList.toggle('revealed')">
                ${escapeHtml(item.expression)}
              </h3>
            </div>
            <div class="flex items-center gap-2 self-start sm:self-center shrink-0">
              <label class="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 cursor-pointer select-none px-2 py-1 rounded-lg hover:bg-slate-100">
                <input type="checkbox" class="expr-master-cb rounded text-emerald-600" data-id="${item.id}" ${mastered ? 'checked' : ''} />
                익힘
              </label>
              <button id="expr-play-${item.id}" type="button" data-speak="${escapeHtml(item.speakExpr || item.expression)}"
                class="expr-speak-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 border border-slate-200 transition">
                ▶ 듣기
              </button>
            </div>
          </div>

          <p class="text-sm text-slate-600 mt-2 font-medium">${escapeHtml(item.meaning)}</p>

          <div class="mt-3.5 rounded-xl bg-slate-50 border border-slate-100 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <p class="text-sm sm:text-base font-semibold text-slate-800 ${blurCls}" onclick="this.classList.toggle('revealed')">
                "${escapeHtml(item.example)}"
              </p>
              <p class="text-xs sm:text-sm text-slate-500 mt-0.5">${escapeHtml(item.exampleKo)}</p>
            </div>
            <button id="ex-play-${item.id}" type="button" data-speak="${escapeHtml(item.example)}"
              class="expr-speak-btn self-start sm:self-center shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-white text-indigo-700 hover:bg-indigo-600 hover:text-white border border-indigo-200 transition">
              ▶ 예문 듣기
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('.expr-speak-btn').forEach((btn) => {
    btn.addEventListener('click', () => speakWithOptionalRepeat(btn.dataset.speak, btn));
  });

  container.querySelectorAll('.expr-master-cb').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = Number(cb.dataset.id);
      progress = saveLessonProgress(lesson.id, (cur) => {
        const set = new Set(cur.masteredExprs || []);
        if (cb.checked) set.add(id);
        else set.delete(id);
        return { ...cur, masteredExprs: [...set] };
      });
      renderExpressions();
    });
  });
}

/* ========================================================================
 * STEP 2: Grammar 3-Minute Summary
 * ======================================================================== */
function setGrammarExpanded(expanded) {
  grammarExpanded = expanded;
  const content = document.getElementById('grammar-content');
  const chevron = document.getElementById('grammar-chevron');
  const btn = document.getElementById('grammar-toggle-btn');
  btn.setAttribute('aria-expanded', String(expanded));
  if (expanded) {
    content.style.maxHeight = '2000px';
    content.style.opacity = '1';
    chevron.style.transform = 'rotate(0deg)';
  } else {
    content.style.maxHeight = '0px';
    content.style.opacity = '0';
    chevron.style.transform = 'rotate(-90deg)';
  }
}

function renderGrammar() {
  const g = lesson.grammar;
  const body = document.getElementById('grammar-body');
  const badgeColorMap = {
    sky: 'bg-sky-50 text-sky-700 border-sky-100',
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    rose: 'bg-rose-50 text-rose-700 border-rose-100',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-100',
    amber: 'bg-amber-50 text-amber-800 border-amber-100'
  };

  body.innerHTML = `
    <div class="grid sm:grid-cols-2 gap-3.5">
      ${(g.comparisons || [])
        .map(
          (c) => `
          <div class="rounded-xl ${
            c.highlight ? 'bg-indigo-50/70 border-indigo-200/80' : 'bg-slate-50 border-slate-200/80'
          } border p-4">
            <div class="flex items-center justify-between gap-2 mb-2">
              <span class="text-xs font-bold px-2 py-0.5 rounded-md ${
                c.highlight ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'
              }">${escapeHtml(c.tag)}</span>
              <button type="button" data-speak="${escapeHtml(c.speakText || c.phrase)}"
                class="grammar-speak-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-white border ${
                  c.highlight ? 'border-indigo-200 text-indigo-700 hover:bg-indigo-600 hover:text-white' : 'border-slate-200 text-slate-700 hover:border-indigo-300'
                } transition">▶ 듣기</button>
            </div>
            <p class="text-base font-extrabold ${c.highlight ? 'text-indigo-950' : 'text-slate-900'}">${escapeHtml(c.phrase)}</p>
            <p class="text-sm ${c.highlight ? 'text-indigo-900/85' : 'text-slate-600'} mt-1.5 leading-relaxed">${c.explanation}</p>
          </div>
        `
        )
        .join('')}
    </div>

    <div class="space-y-2.5">
      <h3 class="text-sm font-bold text-slate-800">핵심 공식</h3>
      ${(g.formulas || [])
        .map(
          (f) => `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-slate-200 p-3.5 bg-white">
            <div>
              <span class="inline-block text-[11px] font-bold px-2 py-0.5 rounded border mr-2 ${
                badgeColorMap[f.color] || badgeColorMap.indigo
              }">${escapeHtml(f.type)}</span>
              <span class="text-sm sm:text-base font-bold text-slate-900">${escapeHtml(f.formula)}</span>
              <p class="text-xs sm:text-sm text-slate-500 mt-1">${escapeHtml(f.meaning)} · <span class="text-slate-700 font-medium">"${escapeHtml(f.example)}"</span></p>
            </div>
            <button type="button" data-speak="${escapeHtml(f.example)}"
              class="grammar-speak-btn self-start sm:self-center shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition">
              ▶ 예문 듣기
            </button>
          </div>
        `
        )
        .join('')}
    </div>

    ${
      g.proTip
        ? `<div class="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-950 leading-relaxed">💡 ${g.proTip}</div>`
        : ''
    }
  `;

  body.querySelectorAll('.grammar-speak-btn').forEach((btn) => {
    btn.addEventListener('click', () => speakText(btn.dataset.speak, { speed: currentSpeed, btnEl: btn }));
  });
}

/* ========================================================================
 * STEP 3: 10-Sentence Speaking Drills + STT + Gemini Instant Grading
 * ======================================================================== */
function updateDrillProgressBar() {
  const count = (progress.completedDrills || []).length;
  const total = lesson.drills.length;
  const pct = total ? Math.round((count / total) * 100) : 0;
  document.getElementById('progress-bar').style.width = `${pct}%`;
  document.getElementById('progress-text').textContent = `${count} / ${total}`;
}

function renderDrills() {
  const container = document.getElementById('drills-container');
  const completedSet = new Set(progress.completedDrills || []);

  container.innerHTML = lesson.drills
    .map((drill) => {
      const done = completedSet.has(drill.id);
      const savedAnswer = progress.drillAnswers?.[drill.id] || '';
      const savedFeedback = progress.drillFeedback?.[drill.id] || '';

      return `
        <article id="drill-card-${drill.id}" class="rounded-2xl border ${
          done ? 'border-indigo-300 bg-indigo-50/20' : 'border-slate-200 bg-white'
        } p-5 shadow-sm transition-all">
          <div class="flex items-start justify-between gap-3">
            <div class="space-y-1">
              <span class="text-xs font-extrabold text-indigo-600">문장 ${drill.id} / ${lesson.drills.length}</span>
              <h3 class="text-base sm:text-lg font-bold text-slate-900 leading-snug">"${escapeHtml(drill.prompt)}"</h3>
            </div>
            <label class="shrink-0 inline-flex items-center gap-1.5 cursor-pointer select-none px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-600">
              <input type="checkbox" class="drill-check w-4 h-4 rounded text-indigo-600 cursor-pointer" data-id="${drill.id}" ${done ? 'checked' : ''} />
              완료
            </label>
          </div>

          <div class="mt-3.5">
            <textarea id="answer-${drill.id}" data-id="${drill.id}" rows="2"
              placeholder="마이크 버튼을 눌러 영어로 말하거나, 여기에 직접 적어보세요..."
              class="drill-textarea w-full rounded-xl border border-slate-300 bg-slate-50/50 focus:bg-white px-4 py-3 text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 transition resize-y">${escapeHtml(savedAnswer)}</textarea>
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-2">
            <button id="mic-btn-drill-${drill.id}" type="button" data-id="${drill.id}"
              class="drill-mic-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold shadow-sm transition">
              <span id="mic-icon-drill-${drill.id}">🎤</span>
              <span id="mic-label-drill-${drill.id}">${savedAnswer.trim() ? '다시 말하기' : '말하기'}</span>
            </button>

            <button type="button" data-id="${drill.id}"
              class="drill-ai-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-bold shadow-sm transition">
              🤖 AI 즉시 교정
            </button>

            <button type="button" data-toggle="hint-box-${drill.id}"
              class="toggle-box-btn inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs sm:text-sm font-bold transition">
              💡 힌트
            </button>

            <button type="button" data-toggle="model-box-${drill.id}"
              class="toggle-box-btn inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs sm:text-sm font-bold transition">
              ✅ 모범 답안
            </button>
          </div>

          <div id="hint-box-${drill.id}" class="hidden mt-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
            <span class="font-bold">힌트:</span> ${escapeHtml(drill.hint)}
          </div>

          <div id="model-box-${drill.id}" class="hidden mt-3 rounded-xl bg-emerald-50 border border-emerald-200 p-4">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <span class="text-xs font-bold text-emerald-700 block mb-0.5">모범 답안</span>
                <p class="text-sm sm:text-base font-bold text-emerald-950">${escapeHtml(drill.modelAnswer)}</p>
                ${drill.altAnswer ? `<p class="text-xs sm:text-sm text-emerald-800/80 mt-1">다른 표현: ${escapeHtml(drill.altAnswer)}</p>` : ''}
              </div>
              <button type="button" data-speak="${escapeHtml(drill.modelAnswer)}"
                class="drill-speak-btn self-start sm:self-center shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-600 text-emerald-800 hover:text-white border border-emerald-300 text-xs font-bold transition">
                ▶ 듣기
              </button>
            </div>
          </div>

          <div id="ai-feedback-${drill.id}" class="${savedFeedback ? '' : 'hidden'} mt-3 rounded-xl bg-violet-50/70 border border-violet-200 p-4 text-sm text-slate-800 leading-relaxed ai-prose">
            ${savedFeedback ? renderDrillFeedbackHTML(savedFeedback) : ''}
          </div>
        </article>
      `;
    })
    .join('');

  // Restore saved batch feedback if exists
  if (progress.batchFeedback) {
    document.getElementById('batch-feedback-content').innerHTML = renderSimpleMarkdown(progress.batchFeedback);
    document.getElementById('batch-feedback-box').classList.remove('hidden');
  }

  // Bind events
  container.querySelectorAll('.drill-textarea').forEach((ta) => {
    ta.addEventListener('input', () => {
      const id = Number(ta.dataset.id);
      const labelEl = document.getElementById(`mic-label-drill-${id}`);
      if (labelEl && recordingTarget !== `drill-${id}`) {
        labelEl.textContent = ta.value.trim() ? '다시 말하기' : '말하기';
      }
      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        drillAnswers: { ...(cur.drillAnswers || {}), [id]: ta.value }
      }));
    });
  });

  container.querySelectorAll('.drill-check').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = Number(cb.dataset.id);
      const card = document.getElementById(`drill-card-${id}`);
      progress = saveLessonProgress(lesson.id, (cur) => {
        const set = new Set(cur.completedDrills || []);
        if (cb.checked) set.add(id);
        else set.delete(id);
        return { ...cur, completedDrills: [...set] };
      });
      card.classList.toggle('border-indigo-300', cb.checked);
      card.classList.toggle('bg-indigo-50/20', cb.checked);
      card.classList.toggle('border-slate-200', !cb.checked);
      card.classList.toggle('bg-white', !cb.checked);
      updateDrillProgressBar();
    });
  });

  container.querySelectorAll('.toggle-box-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.toggle)?.classList.toggle('hidden');
    });
  });

  container.querySelectorAll('.drill-speak-btn').forEach((btn) => {
    btn.addEventListener('click', () => speakText(btn.dataset.speak, { speed: currentSpeed, btnEl: btn }));
  });

  container.querySelectorAll('.drill-mic-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      toggleSpeechRecognition(
        `drill-${id}`,
        document.getElementById(`answer-${id}`),
        btn,
        document.getElementById(`mic-label-drill-${id}`),
        document.getElementById(`mic-icon-drill-${id}`),
        () => {
          progress = saveLessonProgress(lesson.id, (cur) => ({
            ...cur,
            drillAnswers: { ...(cur.drillAnswers || {}), [id]: document.getElementById(`answer-${id}`).value }
          }));
        }
      );
    });
  });

  bindFeedbackAudioButtons(container);

  container.querySelectorAll('.drill-ai-btn').forEach((btn) => {
    btn.addEventListener('click', () => handleAiGradeSingle(Number(btn.dataset.id), btn));
  });

  updateDrillProgressBar();
}

function extractEnglishSentenceFromLine(line) {
  if (!line) return '';
  // Prefer quoted English text first
  const quoted = line.match(/["""']([A-Za-z][^"""']{3,})["""']/);
  if (quoted && quoted[1]) return quoted[1].trim();

  // Otherwise take text after colon and strip markdown & Korean parenthetical translations
  const afterColon = line.replace(/^.*?:\s*/, '').replace(/[*_`]/g, '').trim();
  const stripped = afterColon.replace(/\([^)]*[가-힣][^)]*\)/g, '').trim();
  return /[A-Za-z]{3,}/.test(stripped) ? stripped : '';
}

function extractFeedbackAudioSentences(mdText) {
  const lines = String(mdText || '').split(/\r?\n/);
  let corrected = '';
  let upgraded = '';

  for (const raw of lines) {
    const line = raw.trim();
    if (!corrected && /자연스러운\s*교정문|교정문/.test(line)) {
      corrected = extractEnglishSentenceFromLine(line);
    } else if (!upgraded && /IH급\s*업그레이드|업그레이드/.test(line)) {
      upgraded = extractEnglishSentenceFromLine(line);
    }
  }
  return { corrected, upgraded };
}

function renderDrillFeedbackHTML(mdText) {
  const bodyHtml = renderSimpleMarkdown(mdText);
  const { corrected, upgraded } = extractFeedbackAudioSentences(mdText);
  if (!corrected && !upgraded) return bodyHtml;

  const buttons = [];
  if (corrected) {
    buttons.push(`
      <button type="button" data-speak="${escapeHtml(corrected)}"
        class="fb-speak-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-violet-600 text-violet-800 hover:text-white border border-violet-200 text-xs font-bold transition">
        🔊 교정문 듣기
      </button>
    `);
  }
  if (upgraded && upgraded !== corrected) {
    buttons.push(`
      <button type="button" data-speak="${escapeHtml(upgraded)}"
        class="fb-speak-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-600 text-indigo-800 hover:text-white border border-indigo-200 text-xs font-bold transition">
        🔊 IH 문장 듣기
      </button>
    `);
  }

  return `
    ${bodyHtml}
    <div class="mt-3 pt-3 border-t border-violet-200/80 flex flex-wrap items-center gap-2">
      <span class="text-[11px] font-bold text-violet-700 mr-1">원어민 발음으로 따라 말하기:</span>
      ${buttons.join('')}
    </div>
  `;
}

function bindFeedbackAudioButtons(rootEl) {
  rootEl.querySelectorAll('.fb-speak-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      speakWithOptionalRepeat(btn.dataset.speak, btn);
    });
  });
}

function toggleSpeechRecognition(targetKey, textarea, micBtn, labelEl = null, iconEl = null, onUpdate = () => {}) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    showNotice('이 브라우저는 마이크 음성 인식(STT)을 지원하지 않습니다. Chrome/Edge 브라우저를 쓰거나 직접 타이핑해 주세요.');
    showToast('음성 인식을 지원하지 않는 브라우저입니다.', true);
    return;
  }

  // Clicking the active mic button stops recording cleanly
  if (recordingTarget === targetKey && sttStopCurrent) {
    sttStopCurrent();
    return;
  }

  // If another mic is currently recording, stop it first
  if (sttStopCurrent) {
    sttStopCurrent();
  }

  const previousText = textarea.value;
  let accumulatedFinal = '';
  let sessionFinal = '';
  let hasSpoken = false;
  let fatalError = false;

  sttManualStop = false;
  recordingTarget = targetKey;

  // Start fresh from scratch when user presses Speak / Speak Again
  textarea.value = '';
  micBtn.classList.add('is-recording');
  if (iconEl) iconEl.textContent = '⏹';
  if (labelEl) labelEl.textContent = '말하기 완료';

  const finishUI = () => {
    micBtn.classList.remove('is-recording');
    if (iconEl) iconEl.textContent = '🎤';
    if (!hasSpoken && !textarea.value.trim() && previousText.trim()) {
      textarea.value = previousText;
    } else if (hasSpoken) {
      onUpdate();
    }
    if (labelEl) {
      labelEl.textContent = textarea.value.trim() ? '다시 말하기' : '말하기';
    }
    if (recordingTarget === targetKey) {
      recordingTarget = null;
      recognition = null;
      sttStopCurrent = null;
    }
  };

  sttStopCurrent = () => {
    sttManualStop = true;
    if (recognition) {
      try {
        recognition.stop();
      } catch {}
    } else {
      finishUI();
    }
  };

  const startSession = () => {
    try {
      const rec = new SpeechRec();
      rec.lang = 'en-US';
      rec.interimResults = true;
      rec.continuous = true;
      recognition = rec;
      sessionFinal = '';

      rec.onresult = (event) => {
        let fin = '';
        let interim = '';
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) fin += piece;
          else interim += piece;
        }
        sessionFinal = fin.trim();
        const combined = [accumulatedFinal, sessionFinal, interim.trim()]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

        if (combined) {
          hasSpoken = true;
          textarea.value = combined;
          onUpdate();
        }
      };

      rec.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          fatalError = true;
          showToast('마이크 권한이 차단되어 있습니다. 브라우저 주소창 왼쪽 권한 설정을 허용해 주세요.', true);
        } else if (event.error === 'audio-capture') {
          fatalError = true;
          showToast('사용 가능한 마이크를 찾을 수 없습니다.', true);
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          fatalError = true;
          showToast('음성 인식 중 오류가 발생했습니다. 다시 시도해 주세요.', true);
        }
      };

      rec.onend = () => {
        if (sessionFinal) {
          accumulatedFinal = [accumulatedFinal, sessionFinal].filter(Boolean).join(' ').trim();
          sessionFinal = '';
        }
        // Keep listening continuously until the user explicitly clicks Stop
        if (!sttManualStop && !fatalError && recordingTarget === targetKey) {
          setTimeout(() => {
            if (!sttManualStop && recordingTarget === targetKey) {
              startSession();
            }
          }, 120);
          return;
        }
        finishUI();
      };

      rec.start();
    } catch {
      fatalError = true;
      showToast('마이크를 시작할 수 없습니다. 직접 타이핑해 주세요.', true);
      finishUI();
    }
  };

  startSession();
}

async function handleAiGradeSingle(drillId, btn) {
  const settings = getSettings();
  if (!settings.apiKey) {
    showToast('먼저 상단 ⚙️ AI 설정에서 Gemini API 키를 입력해 주세요.', true);
    openSettingsModal();
    return;
  }

  const textarea = document.getElementById(`answer-${drillId}`);
  const userAnswer = textarea.value.trim();
  if (!userAnswer) {
    showToast('먼저 영어로 말하거나 답변을 입력해 주세요.', true);
    textarea.focus();
    return;
  }

  const drill = lesson.drills.find((d) => d.id === drillId);
  const fbBox = document.getElementById(`ai-feedback-${drillId}`);
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 교정 중...';
  fbBox.classList.remove('hidden');
  fbBox.innerHTML = `<p class="text-xs font-semibold text-violet-700 animate-pulse">Gemini 코치가 문장을 분석하고 IH급 업그레이드를 준비 중입니다...</p>`;

  try {
    const res = await gradeSingleDrill({
      apiKey: settings.apiKey,
      model: settings.model,
      lesson,
      drill,
      userAnswer
    });
    fbBox.innerHTML = renderDrillFeedbackHTML(res.text);
    bindFeedbackAudioButtons(fbBox);
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      drillFeedback: { ...(cur.drillFeedback || {}), [drillId]: res.text }
    }));
  } catch (err) {
    fbBox.innerHTML = `<p class="text-xs font-bold text-rose-700">✕ ${escapeHtml(err.message)}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
}

async function handleAiGradeAll() {
  const settings = getSettings();
  if (!settings.apiKey) {
    showToast('먼저 상단 ⚙️ AI 설정에서 Gemini API 키를 입력해 주세요.', true);
    openSettingsModal();
    return;
  }

  const answers = {};
  let answeredCount = 0;
  lesson.drills.forEach((d) => {
    const val = document.getElementById(`answer-${d.id}`)?.value.trim() || '';
    answers[d.id] = val;
    if (val) answeredCount++;
  });

  if (answeredCount === 0) {
    showToast('최소 1개 이상의 문장을 먼저 작성해 주세요.', true);
    return;
  }

  const btn = document.getElementById('ai-grade-all-btn');
  const box = document.getElementById('batch-feedback-box');
  const content = document.getElementById('batch-feedback-content');
  btn.disabled = true;
  btn.textContent = '⏳ 전체 문장 AI 교정 분석 중...';
  box.classList.remove('hidden');
  content.innerHTML = `<p class="text-sm text-indigo-700 font-semibold animate-pulse">작성하신 ${answeredCount}개 문장을 ${lesson.week <= 4 ? '밸런스형' : '점진적 강화형'} 기준으로 분석 중입니다...</p>`;

  try {
    const res = await gradeAllDrills({
      apiKey: settings.apiKey,
      model: settings.model,
      lesson,
      answers
    });
    content.innerHTML = renderSimpleMarkdown(res.text);
    progress = saveLessonProgress(lesson.id, (cur) => ({ ...cur, batchFeedback: res.text }));
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    content.innerHTML = `<p class="text-sm font-bold text-rose-700">✕ ${escapeHtml(err.message)}</p>`;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>🤖 작성 문장 전체 AI 일괄 교정</span>';
  }
}

function copyAllAnswersPrompt() {
  const lines = [
    `[${lesson.week}주차 ${lesson.day}일 차: ${lesson.grammarTitle} (${lesson.topic}) | 교정 요청]`,
    getCorrectionRuleText(lesson.week),
    `오늘의 표현 5개: ${lesson.expressions.map((e) => e.expression).join(', ')}`,
    ''
  ];
  lesson.drills.forEach((d) => {
    const val = document.getElementById(`answer-${d.id}`)?.value.trim() || '';
    lines.push(`${d.id}. ${d.prompt}`);
    lines.push(`내 답변: ${val || '(미작성)'}`);
    lines.push('');
  });
  lines.push('각 문장 교정 + IH급 업그레이드 문장, 그리고 마지막에 단골 실수 Top 2와 베스트 IH 문장 1개를 정리해 주세요.');
  copyToClipboard(lines.join('\n').trim(), '교정용 프롬프트 복사 완료! 채팅창에 붙여넣어 주세요.');
}

/* ========================================================================
 * STEP 4: Real-Time Free Talking (Live / Turn-based Chat / App Prompt Copy)
 * ======================================================================== */
function renderFreeTalk() {
  document.getElementById('freetalk-scenario').textContent = lesson.freeTalk.scenario;
  document.getElementById('freetalk-goal').textContent = `🎯 미션: ${lesson.freeTalk.goal}`;

  // Follow-up questions
  const qList = document.getElementById('followup-questions-list');
  qList.innerHTML = (lesson.freeTalk.followUpQuestions || [])
    .map(
      (q, i) => `
      <li class="flex items-start justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2">
        <span><strong class="text-indigo-600">Q${i + 1}.</strong> ${escapeHtml(q)}</span>
        <button type="button" data-speak="${escapeHtml(q)}"
          class="ft-q-speak shrink-0 px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 text-[11px] font-bold">
          ▶ 듣기
        </button>
      </li>
    `
    )
    .join('');

  qList.querySelectorAll('.ft-q-speak').forEach((btn) => {
    btn.addEventListener('click', () => speakText(btn.dataset.speak, { speed: currentSpeed, btnEl: btn }));
  });

  renderMissionChecklist();

  // Prompt preview for Mode C
  const appPrompt = buildFreeTalkSystemPrompt(lesson) +
    `\n\nPlease start right now with a friendly greeting and this opening question:\n"${lesson.freeTalk.starterQuestion}"`;
  document.getElementById('freetalk-prompt-preview').textContent = appPrompt;

  // Bind Step 4 Tabs
  const ftTabs = document.querySelectorAll('.ft-tab');
  ftTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.ftTab;
      ftTabs.forEach((b) => {
        const active = b.dataset.ftTab === target;
        b.className = active
          ? 'ft-tab shrink-0 px-4 py-2.5 rounded-t-xl text-xs sm:text-sm font-extrabold bg-white text-indigo-700 border border-b-0 border-slate-200'
          : 'ft-tab shrink-0 px-4 py-2.5 rounded-t-xl text-xs sm:text-sm font-bold text-slate-500 hover:text-slate-800';
      });
      ['live', 'chat', 'copy'].forEach((id) => {
        document.getElementById(`ft-panel-${id}`).classList.toggle('hidden', id !== target);
      });
    });
  });

  // Bind Mode C copy
  document.getElementById('copy-freetalk-prompt-btn').addEventListener('click', () => {
    copyToClipboard(appPrompt, 'Gemini Live 앱용 프롬프트가 복사되었습니다!');
  });

  // Bind Mode A (Gemini 4 Live)
  bindGeminiLiveControls();

  // Bind Mode B (Turn-based Chat)
  renderChatHistory();
  bindTurnChatControls();
}

function renderMissionChecklist() {
  const usedSet = new Set(progress.freeTalkUsedExprs || []);
  const container = document.getElementById('freetalk-checklist');
  container.innerHTML = lesson.expressions
    .map((e) => {
      const used = usedSet.has(e.id);
      return `
        <button type="button" data-id="${e.id}"
          class="mission-chip inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
            used
              ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
              : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300'
          }">
          <span>${used ? '✅' : '⬜'}</span>
          <span>${escapeHtml(e.expression)}</span>
        </button>
      `;
    })
    .join('');

  document.getElementById('mission-progress').textContent = `${usedSet.size} / ${lesson.expressions.length} 사용`;

  container.querySelectorAll('.mission-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      progress = saveLessonProgress(lesson.id, (cur) => {
        const set = new Set(cur.freeTalkUsedExprs || []);
        if (set.has(id)) set.delete(id);
        else set.add(id);
        return { ...cur, freeTalkUsedExprs: [...set] };
      });
      renderMissionChecklist();
    });
  });
}

function detectTargetExpressionsInSpeech(text) {
  if (!text) return;
  const lower = text.toLowerCase();
  const newlyMatched = [];
  const usedSet = new Set(progress.freeTalkUsedExprs || []);

  for (const expr of lesson.expressions) {
    if (usedSet.has(expr.id)) continue;
    const candidates = (expr.keywords && expr.keywords.length ? expr.keywords : [expr.expression])
      .map((k) => k.toLowerCase().replace(/[~.,?!]/g, '').trim())
      .filter(Boolean);
    if (candidates.some((kw) => lower.includes(kw))) {
      usedSet.add(expr.id);
      newlyMatched.push(expr.expression);
    }
  }

  if (newlyMatched.length) {
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      freeTalkUsedExprs: [...usedSet]
    }));
    renderMissionChecklist();
    showToast(`🎯 표현 사용 감지: ${newlyMatched.join(', ')}!`);
  }
}

/* ---------- Mode A: Gemini 4 Live Real-Time Voice ---------- */
function bindGeminiLiveControls() {
  const connectBtn = document.getElementById('live-connect-btn');
  const muteBtn = document.getElementById('live-mute-btn');
  const nudgeBtn = document.getElementById('live-nudge-btn');
  const statusBadge = document.getElementById('live-status-badge');
  const statusDesc = document.getElementById('live-status-desc');
  const indicator = document.getElementById('live-indicator');
  const micBar = document.getElementById('live-mic-bar');
  const transcriptBox = document.getElementById('live-transcript-box');

  let muted = false;

  const updateLiveUI = (state) => {
    if (state === 'connecting') {
      statusBadge.textContent = '연결 중...';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500 text-slate-950';
      statusDesc.textContent = 'Gemini 4 Live 실시간 음성 세션에 연결하고 마이크 권한을 확인 중입니다...';
      connectBtn.disabled = true;
    } else if (state === 'connected' || state === 'listening') {
      statusBadge.textContent = muted ? '음소거 중 🔇' : '듣는 중 🎤';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400 text-slate-950';
      statusDesc.textContent = '지금 바로 영어로 편하게 말씀해 주세요! AI가 말하는 도중에 끼어들어도 자연스럽게 멈추고 듣습니다.';
      indicator.innerHTML = `<div class="flex items-center gap-1 text-emerald-400"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
      connectBtn.disabled = false;
      connectBtn.textContent = '■ 대화 종료';
      connectBtn.className = 'px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-extrabold shadow-md transition';
      muteBtn.classList.remove('hidden');
      muteBtn.disabled = false;
      nudgeBtn.disabled = false;
    } else if (state === 'speaking') {
      statusBadge.textContent = 'AI 코치 말하는 중 🔊';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-400 text-slate-950';
      indicator.innerHTML = `<div class="flex items-center gap-1 text-indigo-300"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
    } else {
      // disconnected
      statusBadge.textContent = '대기 중';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-700 text-slate-200';
      statusDesc.textContent = '시작 버튼을 누르면 웹페이지 안에서 바로 원어민 코치와 실시간 음성 대화를 시작합니다. (이어폰 권장)';
      indicator.textContent = '🎙️';
      connectBtn.disabled = false;
      connectBtn.textContent = '▶ 실시간 대화 시작';
      connectBtn.className = 'px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold shadow-md transition';
      muteBtn.classList.add('hidden');
      muteBtn.disabled = true;
      nudgeBtn.disabled = true;
      micBar.style.width = '0%';
      clearInterval(liveTimerInterval);
      liveTimerInterval = null;
      muted = false;
      muteBtn.textContent = '🔇 음소거';
    }
  };

  const appendLiveBubble = (role, chunk) => {
    if (transcriptBox.querySelector('p.text-center')) {
      transcriptBox.innerHTML = '';
    }
    const isUser = role === 'user';
    if (isUser) {
      liveCurrentAiEl = null;
      if (!liveCurrentUserEl) {
        const wrap = document.createElement('div');
        wrap.className = 'flex justify-end';
        wrap.innerHTML = `<div class="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 text-white px-3.5 py-2 text-xs sm:text-sm leading-relaxed"></div>`;
        transcriptBox.appendChild(wrap);
        liveCurrentUserEl = wrap.firstElementChild;
        liveTranscriptLog.push({ role: 'user', text: '' });
      }
      liveCurrentUserEl.textContent += chunk;
      liveTranscriptLog[liveTranscriptLog.length - 1].text = liveCurrentUserEl.textContent;
      detectTargetExpressionsInSpeech(liveCurrentUserEl.textContent);
    } else {
      liveCurrentUserEl = null;
      if (!liveCurrentAiEl) {
        const wrap = document.createElement('div');
        wrap.className = 'flex justify-start';
        wrap.innerHTML = `<div class="max-w-[85%] rounded-2xl rounded-bl-sm bg-white border border-slate-200 text-slate-800 px-3.5 py-2 text-xs sm:text-sm leading-relaxed"></div>`;
        transcriptBox.appendChild(wrap);
        liveCurrentAiEl = wrap.firstElementChild;
        liveTranscriptLog.push({ role: 'model', text: '' });
      }
      liveCurrentAiEl.textContent += chunk;
      liveTranscriptLog[liveTranscriptLog.length - 1].text = liveCurrentAiEl.textContent;
    }
    transcriptBox.scrollTop = transcriptBox.scrollHeight;
  };

  connectBtn.addEventListener('click', async () => {
    if (liveSession) {
      liveSession.disconnect();
      liveSession = null;
      // Save live transcript into freeTalkHistory for wrap-up auto-summary
      if (liveTranscriptLog.length) {
        progress = saveLessonProgress(lesson.id, (cur) => ({
          ...cur,
          freeTalkHistory: [...(cur.freeTalkHistory || []), ...liveTranscriptLog].slice(-40)
        }));
      }
      showToast('실시간 음성 대화가 종료되었습니다. 마무리 노트에서 AI 자동 요약을 눌러보세요!');
      return;
    }

    const settings = getSettings();
    if (!settings.apiKey) {
      showToast('실시간 Gemini Live를 사용하려면 ⚙️ AI 설정에서 API 키를 입력해 주세요.', true);
      openSettingsModal();
      return;
    }

    liveTranscriptLog = [];
    liveCurrentUserEl = null;
    liveCurrentAiEl = null;
    liveElapsed = 0;
    document.getElementById('live-timer').textContent = '00:00';

    liveSession = new GeminiLiveSession({
      apiKey: settings.apiKey,
      voiceName: settings.liveVoice || 'Puck',
      systemInstruction: buildFreeTalkSystemPrompt(lesson),
      onStateChange: (state) => {
        updateLiveUI(state);
        if (state === 'connected' && !liveTimerInterval) {
          liveTimerInterval = setInterval(() => {
            liveElapsed++;
            const m = String(Math.floor(liveElapsed / 60)).padStart(2, '0');
            const s = String(liveElapsed % 60).padStart(2, '0');
            document.getElementById('live-timer').textContent = `${m}:${s}`;
          }, 1000);
        }
        if (state === 'disconnected') {
          liveSession = null;
        }
      },
      onInputTranscript: (txt) => appendLiveBubble('user', txt),
      onOutputTranscript: (txt) => appendLiveBubble('model', txt),
      onTurnComplete: () => {
        liveCurrentUserEl = null;
        liveCurrentAiEl = null;
      },
      onMicLevel: (lvl) => {
        micBar.style.width = `${Math.round(lvl * 100)}%`;
      },
      onError: (msg) => {
        showToast(msg, true);
      }
    });

    try {
      await liveSession.connect(
        `Start our Step 4 speaking session now! Greet me warmly and ask this opening question: "${lesson.freeTalk.starterQuestion}"`
      );
    } catch (err) {
      liveSession = null;
      updateLiveUI('disconnected');
      showToast(err.message || '마이크 권한 또는 연결에 실패했습니다.', true);
    }
  });

  muteBtn.addEventListener('click', () => {
    if (!liveSession) return;
    muted = !muted;
    liveSession.setMuted(muted);
    muteBtn.textContent = muted ? '🎤 음소거 해제' : '🔇 음소거';
    statusBadge.textContent = muted ? '음소거 중 🔇' : '듣는 중 🎤';
  });

  let nudgeIndex = 0;
  nudgeBtn.addEventListener('click', () => {
    if (!liveSession) return;
    const qs = lesson.freeTalk.followUpQuestions || [];
    const nextQ = qs[nudgeIndex % qs.length] || 'Ask me another everyday follow-up question!';
    nudgeIndex++;
    liveSession.sendText(`Please naturally transition and ask me this follow-up question: "${nextQ}"`);
    showToast('코치에게 다음 꼬리물기 질문을 요청했습니다.');
  });

  window.addEventListener('beforeunload', () => {
    if (liveSession) liveSession.disconnect();
  });
}

/* ---------- Mode B: Turn-based Web Chat/Voice ---------- */
function renderChatHistory() {
  const box = document.getElementById('chat-messages');
  const history = progress.freeTalkHistory || [];
  if (!history.length) {
    box.innerHTML = `
      <div class="text-center py-10 space-y-2">
        <p class="text-xs font-bold text-slate-500">아직 대화가 시작되지 않았습니다.</p>
        <p class="text-xs text-slate-400">위 [👋 코치 첫 질문 받기]를 누르거나 아래에서 바로 영어로 말을 걸어보세요!</p>
      </div>
    `;
    return;
  }

  box.innerHTML = history
    .map((m) => {
      const isUser = m.role === 'user';
      return `
        <div class="flex ${isUser ? 'justify-end' : 'justify-start'}">
          <div class="max-w-[85%] rounded-2xl ${
            isUser
              ? 'rounded-br-sm bg-indigo-600 text-white'
              : 'rounded-bl-sm bg-white border border-slate-200 text-slate-800'
          } px-4 py-2.5 text-sm leading-relaxed space-y-1.5">
            <div>${isUser ? escapeHtml(m.text) : renderSimpleMarkdown(m.text)}</div>
            ${
              !isUser
                ? `<button type="button" data-speak="${escapeHtml(m.text)}"
                     class="chat-tts-btn text-[11px] font-bold text-indigo-600 hover:underline">▶ 다시 듣기</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  box.querySelectorAll('.chat-tts-btn').forEach((btn) => {
    btn.addEventListener('click', () => speakText(btn.dataset.speak, { speed: currentSpeed, btnEl: btn }));
  });
  box.scrollTop = box.scrollHeight;
}

function bindTurnChatControls() {
  const input = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send-btn');
  const micBtn = document.getElementById('chat-mic-btn');
  const startBtn = document.getElementById('chat-start-btn');
  const resetBtn = document.getElementById('chat-reset-btn');

  micBtn.addEventListener('click', () => {
    toggleSpeechRecognition('chat', input, micBtn, null, micBtn);
  });

  startBtn.addEventListener('click', () => {
    const starter = lesson.freeTalk.starterQuestion;
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      freeTalkHistory: [...(cur.freeTalkHistory || []), { role: 'model', text: starter }]
    }));
    renderChatHistory();
    if (document.getElementById('chat-auto-tts').checked) {
      speakText(starter, { speed: currentSpeed });
    }
  });

  resetBtn.addEventListener('click', () => {
    chatInteractionId = null;
    progress = saveLessonProgress(lesson.id, (cur) => ({ ...cur, freeTalkHistory: [] }));
    renderChatHistory();
    showToast('프리토킹 대화 기록이 초기화되었습니다.');
  });

  const sendMessage = async () => {
    if (recordingTarget === 'chat' && sttStopCurrent) {
      sttStopCurrent();
    }
    const text = input.value.trim();
    if (!text) return;

    const settings = getSettings();
    if (!settings.apiKey) {
      showToast('웹 내 AI 대화를 쓰려면 ⚙️ AI 설정에서 Gemini API 키를 입력해 주세요.', true);
      openSettingsModal();
      return;
    }

    input.value = '';
    detectTargetExpressionsInSpeech(text);
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      freeTalkHistory: [...(cur.freeTalkHistory || []), { role: 'user', text }]
    }));
    renderChatHistory();

    sendBtn.disabled = true;
    sendBtn.textContent = '...';
    try {
      const recentContext = (progress.freeTalkHistory || [])
        .slice(-10)
        .map((m) => `${m.role === 'user' ? 'Learner' : 'Coach'}: ${m.text}`)
        .join('\n');

      const res = await callGemini({
        apiKey: settings.apiKey,
        model: settings.model,
        systemInstruction: buildFreeTalkSystemPrompt(lesson),
        input: chatInteractionId ? text : `Conversation so far:\n${recentContext}\n\nReply naturally to the learner's latest turn.`,
        previousInteractionId: chatInteractionId,
        store: true,
        temperature: 0.75
      });
      if (res.id) chatInteractionId = res.id;

      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        freeTalkHistory: [...(cur.freeTalkHistory || []), { role: 'model', text: res.text }]
      }));
      renderChatHistory();

      if (document.getElementById('chat-auto-tts').checked && res.text) {
        speakText(res.text.replace(/[*_`#]/g, ''), { speed: currentSpeed });
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = '전송';
    }
  };

  sendBtn.addEventListener('click', sendMessage);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
}

/* ========================================================================
 * WRAP-UP NOTES & LESSON COMPLETION
 * ======================================================================== */
function renderWrapupNotes() {
  document.getElementById('note-mistake-1').value = progress.notes?.mistake1 || '';
  document.getElementById('note-mistake-2').value = progress.notes?.mistake2 || '';
  document.getElementById('note-ih-sentence').value = progress.notes?.ihSentence || '';
  document.getElementById('note-reflection').value = progress.notes?.reflection || '';
  updateCompleteBtnUI();
}

function updateCompleteBtnUI() {
  const btn = document.getElementById('toggle-complete-lesson-btn');
  if (progress.completed) {
    btn.textContent = '✅ 학습 완료됨 (클릭해 해제)';
    btn.className = 'px-5 py-3 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300 text-sm font-extrabold transition';
  } else {
    btn.textContent = '✅ 오늘 세션 학습 완료로 저장';
    btn.className = 'px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold shadow-sm transition';
  }
}

function bindWrapupControls() {
  const fields = [
    ['note-mistake-1', 'mistake1'],
    ['note-mistake-2', 'mistake2'],
    ['note-ih-sentence', 'ihSentence'],
    ['note-reflection', 'reflection']
  ];
  fields.forEach(([elId, key]) => {
    document.getElementById(elId).addEventListener('input', (e) => {
      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        notes: { ...(cur.notes || {}), [key]: e.target.value }
      }));
    });
  });

  document.getElementById('toggle-complete-lesson-btn').addEventListener('click', () => {
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      completed: !cur.completed,
      completedAt: !cur.completed ? new Date().toISOString() : null
    }));
    updateCompleteBtnUI();
    showToast(progress.completed ? '🎉 오늘 세션 학습 완료! 대시보드 진도에 반영되었습니다.' : '완료 표시가 해제되었습니다.');
  });

  document.getElementById('copy-md-log-btn').addEventListener('click', () => {
    const md = buildLessonMarkdownLog(lesson, progress);
    copyToClipboard(md, '오늘 학습 로그(Markdown)가 복사되었습니다!');
  });

  document.getElementById('ai-autofill-notes-btn').addEventListener('click', async (e) => {
    const settings = getSettings();
    if (!settings.apiKey) {
      showToast('자동 요약 기능을 쓰려면 ⚙️ AI 설정에서 Gemini API 키를 입력해 주세요.', true);
      openSettingsModal();
      return;
    }

    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ 오늘 학습 내용 분석 중...';

    try {
      const mergedHistory = [...(progress.freeTalkHistory || []), ...liveTranscriptLog];
      const summary = await generateWrapupNotes({
        apiKey: settings.apiKey,
        model: settings.model,
        lesson,
        drillAnswers: progress.drillAnswers || {},
        freeTalkHistory: mergedHistory
      });
      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        notes: {
          mistake1: summary.mistake1 || '',
          mistake2: summary.mistake2 || '',
          ihSentence: summary.ihSentence || '',
          reflection: summary.reflection || ''
        }
      }));
      renderWrapupNotes();
      showToast('✨ 오늘의 마무리 노트가 자동 정리되었습니다!');
    } catch (err) {
      showToast(err.message || '노트 자동 요약에 실패했습니다.', true);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ AI로 오늘 노트 자동 요약';
    }
  });
}

function renderPager() {
  const pager = document.getElementById('lesson-pager');
  const idx = lessonIndex.findIndex((l) => l.id === lesson.id);
  const prev = idx > 0 ? lessonIndex[idx - 1] : null;
  const next = idx >= 0 && idx < lessonIndex.length - 1 ? lessonIndex[idx + 1] : null;

  pager.innerHTML = `
    <div>
      ${
        prev
          ? `<a href="lesson.html?id=${encodeURIComponent(prev.id)}" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 text-xs sm:text-sm font-bold text-slate-700 transition">← ${prev.week}주차 ${prev.day}일차</a>`
          : `<a href="index.html" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 text-xs sm:text-sm font-bold text-slate-700 transition">← 대시보드로</a>`
      }
    </div>
    <div>
      ${
        next
          ? `<a href="lesson.html?id=${encodeURIComponent(next.id)}" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-xs sm:text-sm font-bold text-white shadow-sm transition">${next.week}주차 ${next.day}일차 →</a>`
          : `<a href="index.html" class="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-indigo-600 text-xs sm:text-sm font-bold text-white shadow-sm transition">12주 대시보드 보기 →</a>`
      }
    </div>
  `;
}

window.addEventListener('DOMContentLoaded', init);
