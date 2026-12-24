import {
  getSettings,
  saveSettings,
  getLessonProgress,
  saveLessonProgress,
  buildLessonMarkdownLog,
  getDueSrsItems,
  recordSrsResult,
  addSentenceToBank,
  recordStudyActivity,
  recordMonologueSnapshot
} from './storage.js';
import { tryAutoCloudSync, initAutoCloudSync } from './cloud-sync.js';
import {
  callGemini,
  gradeSingleDrill,
  gradeAllDrills,
  gradeMonologue,
  generateLiveCoachingReport,
  buildFreeTalkSystemPrompt,
  generateWrapupNotes,
  getCorrectionRuleText,
  encodeWavBase64FromFloat32,
  transcribeAudioWithGemini,
  hasGeminiAiAccess,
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
  openSettingsModal,
  bindThemeToggle,
  bindAuthHeader,
  openAuthModal
} from './ui-helpers.js';
import { isSupabaseConfigured } from './supabase-client.js';

let lesson = null;
let lessonIndex = [];
let progress = null;
let currentSpeed = 1.0;
let repeat3x = false;
let blindMode = false;
let isPlayingAll = false;
let grammarExpanded = true;
let drillLevel = 1; // 1: Korean Guide | 2: Situation Cues | 3: Audio Q&A
let liveRoleMode = 'friend'; // 'friend' | 'opic' | 'complication'
let liveTurnMode = 'manual'; // 'manual' (no interruptions) | 'relaxed' (2.5s auto pause)
let commuteMode = false; // true = No-Speak commute mode (earphone listening + typing)
let activeStepIdx = 1; // 1..5 in Focus View
let isAllStepsView = false;

// SRS warmup state
let warmupItems = [];
let warmupIdx = 0;
let warmupRevealed = false;

// Monologue state
let monoTimerInterval = null;
let monoRemaining = 60;
let monoRecording = false;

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

let syncController = null;

async function init() {
  bindThemeToggle();
  mountSettingsModal((s) => {
    onSettingsUpdated(s);
    syncController?.refreshButton();
  });
  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);

  syncController = initAutoCloudSync({
    buttonEl: document.getElementById('header-sync-btn'),
    onDataMerged: () => {
      if (!lesson) return;
      progress = getLessonProgress(lesson.id);
      initSrsWarmup();
      renderExpressions();
      renderDrills();
      renderMissionChecklist();
      renderChatHistory();
      renderWrapupNotes();
    },
    onToast: showToast
  });

  bindAuthHeader({
    buttonEl: document.getElementById('auth-account-btn'),
    onAuthChange: (user) => {
      onSettingsUpdated(getSettings());
      syncController?.refreshButton();
      if (user) syncController?.triggerAutoPull();
    }
  });

  const settings = getSettings();
  currentSpeed = settings.ttsSpeed || 1.0;
  drillLevel = settings.drillLevel || 1;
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

    // Auto-resume from the last step the user was studying (if in-progress)
    const savedStep = Number(progress.lastStep || 0);
    if (!progress.completed && savedStep >= 2 && savedStep <= 5) {
      activeStepIdx = savedStep;
    }

    renderHeader();
    applySpeedUI(currentSpeed);
    applyAccentUI(settings.ttsAccent || 'en-US');
    applyStudyMode(settings.studyMode || 'full', false);
    applyDrillLevelUI(drillLevel);
    initSrsWarmup();
    renderExpressions();
    renderGrammar();
    renderDrills();
    renderFreeTalk();
    renderWrapupNotes();
    renderPager();
    bindGlobalControls();
    bindPopoverAndStepper();
    applyCommuteMode(Boolean(settings.commuteMode), false);
    applyStepView();
    if (!progress.completed && savedStep >= 2 && savedStep <= 5) {
      showToast(`이전 학습 위치(Step ${savedStep})부터 이어서 시작합니다!`);
    }
  } catch (err) {
    console.error(err);
    showNotice(
      '학습 데이터를 불러오지 못했습니다. GitHub Pages URL 또는 로컬 서버(npx serve . / python -m http.server)로 열어 주세요.'
    );
  }
}

function promptForAiAccess(featureName) {
  if (isSupabaseConfigured()) {
    showToast(`${featureName}을(를) 사용하려면 로그인하거나 ⚙️ 설정에서 API 키를 입력해 주세요.`, true);
    openAuthModal();
  } else {
    showToast(`${featureName}을(를) 사용하려면 상단 ⚙️ AI 설정에서 Gemini API 키를 입력해 주세요.`, true);
    openSettingsModal();
  }
}

function onSettingsUpdated(settings) {
  const dot = document.getElementById('ai-dot');
  if (dot) {
    dot.className = hasGeminiAiAccess(settings)
      ? 'w-2 h-2 rounded-full bg-emerald-500'
      : 'w-2 h-2 rounded-full bg-slate-400';
  }
  applyAccentUI(settings.ttsAccent || 'en-US');
  applySttEngineUI(settings.sttEngine || 'browser');
}

function applySttEngineUI(engine) {
  const activeEngine = engine === 'gemini' ? 'gemini' : 'browser';
  document.querySelectorAll('.stt-engine-btn').forEach((btn) => {
    const active = btn.dataset.sttEngine === activeEngine;
    btn.className = active
      ? 'stt-engine-btn px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white text-indigo-700 shadow-sm transition'
      : 'stt-engine-btn px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition';
  });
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

function syncPopoverSummary() {
  const lbl = document.getElementById('popover-summary-label');
  if (!lbl) return;
  const s = getSettings();
  const acc = s.ttsAccent === 'en-GB' ? 'UK' : s.ttsAccent === 'mix' ? 'US/UK' : 'US';
  lbl.textContent = `${acc} · ${currentSpeed}x`;
}

function applySpeedUI(speed) {
  currentSpeed = speed;
  document.querySelectorAll('.speed-btn').forEach((btn) => {
    const active = Number(btn.dataset.speed) === speed;
    btn.className = active
      ? 'speed-btn px-2 py-1.5 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
      : 'speed-btn px-2 py-1.5 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 transition';
  });
  syncPopoverSummary();
}

function applyAccentUI(accent) {
  document.querySelectorAll('.accent-btn').forEach((btn) => {
    const active = btn.dataset.accent === accent;
    btn.className = active
      ? 'accent-btn px-2 py-1.5 text-xs font-bold rounded-lg bg-white text-indigo-700 shadow-sm transition'
      : 'accent-btn px-2 py-1.5 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 transition';
  });
  syncPopoverSummary();
}

const STEP_LABELS = {
  1: 'Step 1. 오늘의 표현',
  2: 'Step 2. 문법 3분 요약',
  3: 'Step 3. 스피킹 드릴',
  4: 'Step 4. 실전 프리토킹',
  5: 'Step 5. 마무리 노트'
};

function applyStepView(scrollTop = false) {
  const isShort = getSettings().studyMode === 'short';
  const panels = document.querySelectorAll('[data-step-panel]');
  const footer = document.getElementById('focus-step-footer');
  const toggleBtn = document.getElementById('view-mode-toggle-btn');

  document.querySelectorAll('.step-nav-btn').forEach((btn) => {
    const idx = Number(btn.dataset.stepIdx);
    btn.classList.toggle('is-active', !isAllStepsView && idx === activeStepIdx);
  });

  if (toggleBtn) {
    toggleBtn.textContent = isAllStepsView ? '집중 보기' : '전체 보기';
  }

  if (isAllStepsView) {
    panels.forEach((el) => {
      if (el.id === 'srs-warmup-section' && !warmupItems.length) return;
      el.classList.remove('hidden');
    });
    footer?.classList.add('hidden');
  } else {
    panels.forEach((el) => {
      const idx = Number(el.dataset.stepPanel);
      if (el.id === 'srs-warmup-section') {
        el.classList.toggle('hidden', idx !== activeStepIdx || !warmupItems.length);
      } else {
        el.classList.toggle('hidden', idx !== activeStepIdx);
      }
    });
    footer?.classList.remove('hidden');

    const prevBtn = document.getElementById('step-prev-btn');
    const nextBtn = document.getElementById('step-next-btn');
    const prevIdx = isShort && activeStepIdx === 3 ? 1 : activeStepIdx - 1;
    const nextIdx = isShort && activeStepIdx === 1 ? 3 : isShort && activeStepIdx === 3 ? 5 : activeStepIdx + 1;

    if (prevBtn) {
      prevBtn.classList.toggle('invisible', activeStepIdx <= 1);
      prevBtn.dataset.targetStep = String(Math.max(1, prevIdx));
      prevBtn.textContent = prevIdx >= 1 ? `← ${STEP_LABELS[prevIdx]}` : '';
    }
    if (nextBtn) {
      nextBtn.classList.toggle('invisible', activeStepIdx >= 5);
      nextBtn.dataset.targetStep = String(Math.min(5, nextIdx));
      nextBtn.textContent = nextIdx <= 5 ? `${STEP_LABELS[nextIdx]} →` : '';
    }
  }

  if (scrollTop) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function selectStep4Tab(target) {
  document.querySelectorAll('.ft-tab').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.ftTab === target);
  });
  ['live', 'monologue', 'chat', 'copy'].forEach((id) => {
    document.getElementById(`ft-panel-${id}`)?.classList.toggle('hidden', id !== target);
  });
}

function applyCommuteMode(enabled, persist = true) {
  commuteMode = Boolean(enabled);
  if (persist) saveSettings({ commuteMode });

  const btn = document.getElementById('commute-mode-btn');
  if (btn) {
    btn.textContent = commuteMode ? '🎧 출퇴근 ON' : '🎧 출퇴근';
    btn.className = commuteMode
      ? 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-sky-600 text-white shadow-sm transition'
      : 'px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 transition';
  }

  document.getElementById('commute-mode-banner')?.classList.toggle('hidden', !commuteMode);
  document.getElementById('step3-stt-toggle-wrap')?.classList.toggle('hidden', commuteMode);
  document.getElementById('live-commute-notice')?.classList.toggle('hidden', !commuteMode);
  document.getElementById('mono-commute-notice')?.classList.toggle('hidden', !commuteMode);
  document.getElementById('chat-mic-btn')?.classList.toggle('hidden', commuteMode);

  document.querySelectorAll('.drill-mic-btn').forEach((m) => {
    m.classList.toggle('hidden', commuteMode);
  });
  document.querySelectorAll('.drill-textarea').forEach((ta) => {
    ta.placeholder = commuteMode
      ? '🎧 출퇴근 모드: 영어로 타이핑한 뒤 [AI 즉시 교정]을 눌러 이어폰으로 교정문을 들어보세요...'
      : drillLevel === 2
        ? '한국어로 번역하지 말고, 위 영어 키워드들로 내 실제 경험 문장을 바로 말해 보세요...'
        : '마이크 버튼을 눌러 영어로 말하거나, 여기에 직접 적어보세요...';
  });

  if (commuteMode) {
    // Stop any active mic or Live session when entering commute no-speak mode
    if (sttStopCurrent) sttStopCurrent();
    selectStep4Tab('chat');
  }
}

function persistActiveStep() {
  if (!lesson) return;
  progress = saveLessonProgress(lesson.id, (cur) => ({
    ...cur,
    lastStep: activeStepIdx
  }));
}

function bindPopoverAndStepper() {
  const popBtn = document.getElementById('controls-popover-btn');
  const popEl = document.getElementById('controls-popover');
  if (popBtn && popEl) {
    popBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      popEl.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!popEl.contains(e.target) && !popBtn.contains(e.target)) {
        popEl.classList.add('hidden');
      }
    });
  }

  document.getElementById('commute-mode-btn')?.addEventListener('click', () => {
    applyCommuteMode(!commuteMode, true);
    showToast(
      commuteMode
        ? '🎧 출퇴근 모드 ON! 말하기 없이 듣기와 타이핑으로 편하게 진도를 나가세요.'
        : '🎤 일반 말하기 모드로 돌아왔습니다! 이제 Step 4 말하기도 바로 진행할 수 있어요.'
    );
  });

  document.getElementById('commute-mode-off-btn')?.addEventListener('click', () => {
    applyCommuteMode(false, true);
    showToast('🎤 출퇴근 모드가 해제되었습니다.');
  });

  document.querySelectorAll('.jump-ft-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectStep4Tab(btn.dataset.jumpFt || 'chat');
    });
  });

  document.querySelectorAll('.step-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeStepIdx = Number(btn.dataset.stepIdx);
      persistActiveStep();
      if (isAllStepsView) {
        const targetId = activeStepIdx === 5 ? 'step-wrapup' : `step-${activeStepIdx}`;
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        applyStepView(true);
      }
    });
  });

  document.getElementById('view-mode-toggle-btn')?.addEventListener('click', () => {
    isAllStepsView = !isAllStepsView;
    applyStepView(false);
  });

  document.getElementById('step-prev-btn')?.addEventListener('click', (e) => {
    activeStepIdx = Number(e.currentTarget.dataset.targetStep) || Math.max(1, activeStepIdx - 1);
    persistActiveStep();
    applyStepView(true);
  });

  document.getElementById('step-next-btn')?.addEventListener('click', (e) => {
    activeStepIdx = Number(e.currentTarget.dataset.targetStep) || Math.min(5, activeStepIdx + 1);
    persistActiveStep();
    applyStepView(true);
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
  applyStepView(false);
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

  document.querySelectorAll('.drill-lv-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      drillLevel = Number(btn.dataset.drillLv);
      saveSettings({ drillLevel });
      applyDrillLevelUI(drillLevel);
      renderDrills();
    });
  });

  applySttEngineUI(getSettings().sttEngine || 'browser');
  document.querySelectorAll('.stt-engine-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextEngine = btn.dataset.sttEngine === 'gemini' ? 'gemini' : 'browser';
      if (nextEngine === 'gemini' && !hasGeminiAiAccess(getSettings())) {
        promptForAiAccess('AI 고정밀 음성인식');
        return;
      }
      saveSettings({ sttEngine: nextEngine });
      applySttEngineUI(nextEngine);
      showToast(
        nextEngine === 'gemini'
          ? '🎯 AI 고정밀 음성인식(gemini-transcribe-1)으로 전환되었습니다. 말하기 종료 시 정확하게 변환합니다.'
          : '⚡ 브라우저 무료 즉시 인식으로 전환되었습니다. (API 호출 0회)'
      );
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
    e.currentTarget.textContent = `3회 반복: ${repeat3x ? 'ON' : 'OFF'}`;
    e.currentTarget.className = repeat3x
      ? 'ed-icon-btn text-xs !bg-indigo-50 !text-indigo-700 !border-indigo-300'
      : 'ed-icon-btn text-xs';
  });

  document.getElementById('blind-mode-btn').addEventListener('click', (e) => {
    blindMode = !blindMode;
    e.currentTarget.textContent = `암기 가리기: ${blindMode ? 'ON' : 'OFF'}`;
    e.currentTarget.className = blindMode
      ? 'ed-icon-btn text-xs !bg-amber-50 !text-amber-800 !border-amber-300'
      : 'ed-icon-btn text-xs';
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
              <button type="button" data-srs-id="${item.id}" title="취약 표현 복습(SRS)에 등록"
                class="expr-srs-btn inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 transition">
                📌 복습
              </button>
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

  container.querySelectorAll('.expr-srs-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.srsId);
      const expr = lesson.expressions.find((e) => e.id === id);
      if (!expr) return;
      recordSrsResult(
        {
          ...expr,
          lessonId: lesson.id,
          lessonLabel: `${lesson.week}주차 ${lesson.day}일차`
        },
        false
      );
      showToast(`📌 "${expr.expression}"을(를) 취약 표현 복습(SRS)에 등록했습니다!`);
      initSrsWarmup();
    });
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
 * SRS 2-Minute Warmup Banner (Due / Tricky Expressions)
 * ======================================================================== */
function initSrsWarmup() {
  warmupItems = getDueSrsItems(3);
  warmupIdx = 0;
  warmupRevealed = false;
  const section = document.getElementById('srs-warmup-section');
  if (!warmupItems.length) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');
  renderSrsWarmupCard();
}

function renderSrsWarmupCard() {
  const section = document.getElementById('srs-warmup-section');
  const counter = document.getElementById('srs-warmup-counter');
  const card = document.getElementById('srs-warmup-card');

  if (warmupIdx >= warmupItems.length) {
    counter.textContent = '완료!';
    card.innerHTML = `
      <div class="rounded-xl bg-white border border-emerald-200 p-4 flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-bold text-emerald-800">🎉 오늘의 2분 SRS 복습 완료! 이제 Step 1을 시작해 보세요.</span>
        <button id="srs-dismiss-btn" type="button" class="text-xs font-bold text-slate-500 hover:text-slate-800">접기 ✕</button>
      </div>
    `;
    card.querySelector('#srs-dismiss-btn').addEventListener('click', () => section.classList.add('hidden'));
    return;
  }

  const item = warmupItems[warmupIdx];
  counter.textContent = `${warmupIdx + 1} / ${warmupItems.length}`;
  card.innerHTML = `
    <div class="rounded-xl bg-white border border-amber-200/80 p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] font-bold text-amber-700">${escapeHtml(item.lessonLabel || '누적 복습')} · 오답 ${item.misses || 0}회</span>
        <span class="text-[11px] text-slate-400">한국어 뜻만 보고 영어로 먼저 말해 보세요!</span>
      </div>
      <p class="text-base font-extrabold text-slate-900">${escapeHtml(item.meaning)}</p>
      ${item.exampleKo ? `<p class="text-xs text-slate-500">예문 뜻: "${escapeHtml(item.exampleKo)}"</p>` : ''}

      ${
        warmupRevealed
          ? `
            <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <p class="text-base font-extrabold text-emerald-950">${escapeHtml(item.expression)}</p>
                ${item.example ? `<p class="text-xs text-emerald-900 mt-0.5">"${escapeHtml(item.example)}"</p>` : ''}
              </div>
              <button id="srs-speak-btn" type="button"
                class="self-start sm:self-center shrink-0 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-600 hover:text-white transition">
                ▶ 듣기
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button id="srs-miss-btn" type="button"
                class="py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-extrabold transition">
                😅 아직 헷갈려요 (내일 다시)
              </button>
              <button id="srs-hit-btn" type="button"
                class="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition">
                ✅ 바로 떠올랐어요!
              </button>
            </div>
          `
          : `
            <button id="srs-reveal-btn" type="button"
              class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-extrabold transition">
              👀 정답 표현 확인하기
            </button>
          `
      }
    </div>
  `;

  if (!warmupRevealed) {
    card.querySelector('#srs-reveal-btn').addEventListener('click', () => {
      warmupRevealed = true;
      renderSrsWarmupCard();
    });
  } else {
    card.querySelector('#srs-speak-btn').addEventListener('click', (e) => {
      speakText(item.example || item.speakExpr || item.expression, { speed: currentSpeed, btnEl: e.currentTarget });
    });
    card.querySelector('#srs-miss-btn').addEventListener('click', () => {
      recordSrsResult(item, false);
      warmupIdx++;
      warmupRevealed = false;
      renderSrsWarmupCard();
    });
    card.querySelector('#srs-hit-btn').addEventListener('click', () => {
      const { intervalDays } = recordSrsResult(item, true);
      showToast(`좋아요! 다음 복습은 ${intervalDays}일 뒤로 예약되었습니다.`);
      warmupIdx++;
      warmupRevealed = false;
      renderSrsWarmupCard();
    });
  }
}

/* ========================================================================
 * STEP 3: 3-Level Anti-Translation Speaking Drills + STT + Gemini Grading
 * ======================================================================== */
function applyDrillLevelUI(lv) {
  document.querySelectorAll('.drill-lv-btn').forEach((btn) => {
    const active = Number(btn.dataset.drillLv) === lv;
    btn.className = active
      ? 'drill-lv-btn px-3 py-1.5 rounded-lg text-xs font-extrabold bg-white text-indigo-700 shadow-sm transition'
      : 'drill-lv-btn px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:text-slate-900 transition';
  });
  const desc = document.getElementById('drill-level-desc');
  if (lv === 1) {
    desc.innerHTML = '<strong>Lv.1 한국어 가이드:</strong> 한국어 문장을 보고 오늘의 문법 패턴으로 정확히 말해 보세요. (1~4주차 추천)';
  } else if (lv === 2) {
    desc.innerHTML = '<strong>Lv.2 탈(脫)번역 상황 키워드:</strong> 한국어 문장 없이 <strong>영어 키워드 칩</strong>만 보고 내 경험으로 문장을 직접 조립하세요! (5~8주차 추천)';
  } else {
    desc.innerHTML = '<strong>Lv.3 영어 오디오 즉답:</strong> 텍스트를 보지 않고 <strong>원어민 음성만 듣고</strong> 바로 영어로 따라 말하거나 내 버전으로 대답하세요! (9~12주차 실전)';
  }
}

function extractCueChips(drill) {
  if (Array.isArray(drill.cues) && drill.cues.length) return drill.cues;
  const raw = String(drill.hint || '')
    .split(/[,+/]|또는/)
    .map((s) => s.trim())
    .filter(Boolean);
  return raw.length ? raw : [lesson.grammarTitle];
}

function updateDrillProgressBar() {
  const count = (progress.completedDrills || []).length;
  const total = lesson.drills.length;
  const pct = total ? Math.round((count / total) * 100) : 0;
  const bar = document.getElementById('progress-bar');
  const txt = document.getElementById('progress-text');
  if (bar) bar.style.width = `${pct}%`;
  if (txt) txt.textContent = `${count}/${total}`;
}

function renderDrills() {
  const container = document.getElementById('drills-container');
  const completedSet = new Set(progress.completedDrills || []);

  container.innerHTML = lesson.drills
    .map((drill) => {
      const done = completedSet.has(drill.id);
      const savedAnswer = progress.drillAnswers?.[drill.id] || '';
      const savedFeedback = progress.drillFeedback?.[drill.id] || '';
      const cues = extractCueChips(drill);

      let promptBlock = '';
      if (drillLevel === 1) {
        promptBlock = `<h3 class="text-base sm:text-lg font-bold text-slate-900 leading-snug">"${escapeHtml(drill.prompt)}"</h3>`;
      } else if (drillLevel === 2) {
        promptBlock = `
          <div class="space-y-2 mt-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-indigo-100 text-indigo-800">상황: ${escapeHtml(lesson.topic)}</span>
              ${cues.map((c) => `<span class="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-slate-900 text-white">${escapeHtml(c)}</span>`).join('')}
            </div>
            <div class="flex items-center gap-2">
              <button type="button" data-toggle="peek-ko-${drill.id}"
                class="toggle-box-btn text-[11px] font-bold text-slate-500 hover:text-indigo-600 underline">
                👀 한국어 상황 살짝 보기
              </button>
              <span id="peek-ko-${drill.id}" class="hidden text-xs font-semibold text-slate-600">"${escapeHtml(drill.prompt)}"</span>
            </div>
          </div>
        `;
      } else {
        const audioCue = drill.audioQuestion || drill.modelAnswer;
        promptBlock = `
          <div class="mt-1.5 flex flex-wrap items-center gap-2">
            <button type="button" data-speak="${escapeHtml(audioCue)}"
              class="drill-speak-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs sm:text-sm font-extrabold shadow-sm transition">
              🔊 원어민 음성 듣고 즉답하기
            </button>
            <button type="button" data-toggle="peek-ko-${drill.id}"
              class="toggle-box-btn text-xs font-bold text-slate-500 hover:text-indigo-600 underline">
              👀 한국어 뜻 확인
            </button>
            <span id="peek-ko-${drill.id}" class="hidden text-xs font-semibold text-slate-600 block w-full mt-1">"${escapeHtml(drill.prompt)}"</span>
          </div>
        `;
      }

      return `
        <article id="drill-card-${drill.id}" class="rounded-2xl border ${
          done ? 'border-indigo-300 bg-indigo-50/20' : 'border-slate-200 bg-white'
        } p-5 shadow-sm transition-all">
          <div class="flex items-start justify-between gap-3">
            <div class="space-y-1 flex-1 min-w-0">
              <span class="text-xs font-extrabold text-indigo-600">문장 ${drill.id} / ${lesson.drills.length}</span>
              ${promptBlock}
            </div>
            <label class="shrink-0 inline-flex items-center gap-1.5 cursor-pointer select-none px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-600">
              <input type="checkbox" class="drill-check w-4 h-4 rounded text-indigo-600 cursor-pointer" data-id="${drill.id}" ${done ? 'checked' : ''} />
              완료
            </label>
          </div>

          <div class="mt-3.5">
            <textarea id="answer-${drill.id}" data-id="${drill.id}" rows="2"
              placeholder="${drillLevel === 2 ? '한국어로 번역하지 말고, 위 영어 키워드들로 내 실제 경험 문장을 바로 말해 보세요...' : '마이크 버튼을 눌러 영어로 말하거나, 여기에 직접 적어보세요...'}"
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
              <div class="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                <button type="button" data-speak="${escapeHtml(drill.modelAnswer)}"
                  class="drill-speak-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-600 text-emerald-800 hover:text-white border border-emerald-300 text-xs font-bold transition">
                  ▶ 듣기
                </button>
                <button type="button" data-save-bank="${escapeHtml(drill.modelAnswer)}" data-save-ko="${escapeHtml(drill.prompt)}"
                  class="save-bank-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-amber-50 text-amber-700 border border-amber-300 text-xs font-bold transition">
                  ⭐ 저장
                </button>
              </div>
            </div>
          </div>

          <div id="ai-feedback-${drill.id}" class="${savedFeedback ? '' : 'hidden'} mt-3 rounded-xl bg-violet-50/70 border border-violet-200 p-4 text-sm text-slate-800 leading-relaxed ai-prose">
            ${savedFeedback ? renderDrillFeedbackHTML(savedFeedback, drill.prompt) : ''}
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
  if (commuteMode) {
    container.querySelectorAll('.drill-mic-btn').forEach((m) => m.classList.add('hidden'));
    container.querySelectorAll('.drill-textarea').forEach((ta) => {
      ta.placeholder = '🎧 출퇴근 모드: 영어로 타이핑한 뒤 [AI 즉시 교정]을 눌러 이어폰으로 교정문을 들어보세요...';
    });
  }
}

function extractEnglishSentenceFromLine(line) {
  if (!line) return '';
  // 1. Prefer double-quoted English sentence ("..." or “...”) — NEVER split on apostrophes like I've / don't / it's
  const doubleQuoted = line.match(/["“]([^"”]{3,})["”]/);
  if (doubleQuoted && doubleQuoted[1] && /[A-Za-z]{2,}/.test(doubleQuoted[1])) {
    return doubleQuoted[1].replace(/[*_`]/g, '').trim();
  }

  // 2. Fallback: take text after first colon (or full line if no label), strip markdown & Korean parenthetical notes
  let candidate = line.includes(':') ? line.replace(/^.*?:\s*/, '') : line;
  candidate = candidate
    .replace(/^\s*[-*•]\s*/, '')
    .replace(/[*_`]/g, '')
    .replace(/\([^)]*[가-힣][^)]*\)/g, '')
    .trim();

  // Strip wrapping single quotes only if they enclose the whole sentence (preserve internal apostrophes)
  if (/^['‘].+['’]$/.test(candidate)) {
    candidate = candidate.slice(1, -1).trim();
  }

  return /[A-Za-z]{3,}/.test(candidate) ? candidate : '';
}

function extractFeedbackAudioSentences(mdText) {
  const lines = String(mdText || '').split(/\r?\n/);
  let corrected = '';
  let upgraded = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!corrected && /자연스러운\s*교정문|교정문/.test(line)) {
      corrected = extractEnglishSentenceFromLine(line);
      if (!corrected && i + 1 < lines.length) {
        corrected = extractEnglishSentenceFromLine(lines[i + 1].trim());
      }
    } else if (!upgraded && /IH급\s*업그레이드|업그레이드/.test(line)) {
      upgraded = extractEnglishSentenceFromLine(line);
      if (!upgraded && i + 1 < lines.length) {
        upgraded = extractEnglishSentenceFromLine(lines[i + 1].trim());
      }
    }
  }
  return { corrected, upgraded };
}

function renderDrillFeedbackHTML(mdText, meaningKo = '') {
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

  const bestToSave = upgraded || corrected;
  if (bestToSave) {
    buttons.push(`
      <button type="button" data-save-bank="${escapeHtml(bestToSave)}" data-save-ko="${escapeHtml(meaningKo)}"
        class="save-bank-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold transition">
        ⭐ 내 IH 문장 저장
      </button>
    `);
  }

  return `
    ${bodyHtml}
    <div class="mt-3 pt-3 border-t border-violet-200/80 flex flex-wrap items-center gap-2">
      <span class="text-[11px] font-bold text-violet-700 mr-1">음성 듣기 &amp; 저장:</span>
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
  rootEl.querySelectorAll('.save-bank-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = addSentenceToBank({
        text: btn.dataset.saveBank,
        meaningKo: btn.dataset.saveKo || '',
        sourceLessonId: lesson.id,
        sourceLabel: `${lesson.week}주차 ${lesson.day}일차`
      });
      if (res.added) {
        showToast('⭐ 내 IH 문장 뱅크에 저장되었습니다! (대시보드 라디오에서 연속 듣기 가능)');
      } else if (res.duplicate) {
        showToast('이미 내 IH 문장 뱅크에 저장된 문장입니다.');
      }
    });
  });
}

function buildCustomSttVocabulary(targetKey) {
  const vocab = [];
  if (lesson?.expressions) {
    for (const e of lesson.expressions) {
      if (e.expression) vocab.push(e.expression);
      if (Array.isArray(e.keywords)) vocab.push(...e.keywords);
    }
  }
  if (targetKey && targetKey.startsWith('drill-') && lesson?.drills) {
    const id = Number(targetKey.replace('drill-', ''));
    const d = lesson.drills.find((item) => item.id === id);
    if (d?.modelAnswer) {
      // Include notable proper/content words from the target drill to improve ASR recall without forcing
      const tokens = d.modelAnswer
        .replace(/[^A-Za-z0-9'\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      vocab.push(...tokens);
    }
  }
  return vocab;
}

function startGeminiAudioRecording(targetKey, textarea, micBtn, labelEl, iconEl, onUpdate) {
  const settings = getSettings();
  const previousText = textarea.value;
  const maxDurationSec = targetKey === 'monologue' ? 65 : 30;
  let stream = null;
  let audioCtx = null;
  let processor = null;
  let chunks = [];
  let elapsedSec = 0;
  let secTimer = null;
  let stopped = false;

  recordingTarget = targetKey;
  micBtn.classList.add('is-recording');
  if (iconEl) iconEl.textContent = '⏹';
  if (labelEl) labelEl.textContent = '말하기 완료 (0s)';

  const cleanupCapture = () => {
    if (secTimer) {
      clearInterval(secTimer);
      secTimer = null;
    }
    if (processor) {
      try { processor.disconnect(); } catch {}
      processor = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch {}
      audioCtx = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
  };

  const resetUi = () => {
    micBtn.classList.remove('is-recording');
    micBtn.disabled = false;
    if (iconEl) iconEl.textContent = '🎤';
    if (labelEl) labelEl.textContent = textarea.value.trim() ? '다시 말하기' : '말하기';
    if (recordingTarget === targetKey) {
      recordingTarget = null;
      sttStopCurrent = null;
    }
  };

  sttStopCurrent = async () => {
    if (stopped) return;
    stopped = true;
    const sampleRate = audioCtx?.sampleRate || 48000;
    const capturedChunks = chunks;
    chunks = [];
    cleanupCapture();

    micBtn.classList.remove('is-recording');

    if (!capturedChunks.length) {
      resetUi();
      return;
    }

    micBtn.disabled = true;
    if (iconEl) iconEl.textContent = '⏳';
    if (labelEl) labelEl.textContent = 'AI 인식 중...';
    textarea.placeholder = '고정밀 AI가 방금 녹음한 영어를 변환 중입니다...';

    try {
      const wavBase64 = encodeWavBase64FromFloat32(capturedChunks, sampleRate, 16000);
      const res = await transcribeAudioWithGemini({
        apiKey: settings.apiKey,
        wavBase64,
        customVocabulary: buildCustomSttVocabulary(targetKey),
        languageCodes: ['en-US']
      });
      const text = (res.text || '').trim();
      if (text) {
        textarea.value = text;
        onUpdate();
      } else {
        if (!textarea.value.trim() && previousText.trim()) textarea.value = previousText;
        showToast('목소리가 감지되지 않았습니다. 마이크에 조금 더 가까이 대고 말해 보세요.', true);
      }
    } catch (err) {
      if (!textarea.value.trim() && previousText.trim()) textarea.value = previousText;
      showToast(`AI 음성인식 실패: ${err.message} (브라우저 STT로 전환해 사용하실 수 있어요)`, true);
    } finally {
      textarea.placeholder = '마이크 버튼을 눌러 영어로 말하거나, 여기에 직접 적어보세요...';
      resetUi();
    }
  };

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      if (stopped) {
        cleanupCapture();
        resetUi();
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (stopped) return;
        chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(audioCtx.destination);

      textarea.value = '';
      secTimer = setInterval(() => {
        elapsedSec++;
        if (labelEl) labelEl.textContent = `말하기 완료 (${elapsedSec}s)`;
        if (elapsedSec >= maxDurationSec && sttStopCurrent) {
          sttStopCurrent();
        }
      }, 1000);
    } catch (err) {
      cleanupCapture();
      if (!textarea.value.trim() && previousText.trim()) textarea.value = previousText;
      showToast('마이크 권한을 허용해 주세요. (' + (err?.message || '접근 불가') + ')', true);
      resetUi();
    }
  })();
}

function toggleSpeechRecognition(targetKey, textarea, micBtn, labelEl = null, iconEl = null, onUpdate = () => {}) {
  // Clicking the active mic button stops recording cleanly (works for both browser & Gemini STT)
  if (recordingTarget === targetKey && sttStopCurrent) {
    sttStopCurrent();
    return;
  }

  // If another mic is currently recording, stop it first
  if (sttStopCurrent) {
    sttStopCurrent();
  }

  const settings = getSettings();
  if (settings.sttEngine === 'gemini' && hasGeminiAiAccess(settings) && navigator.mediaDevices?.getUserMedia) {
    startGeminiAudioRecording(targetKey, textarea, micBtn, labelEl, iconEl, onUpdate);
    return;
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    showNotice('이 브라우저는 마이크 음성 인식(STT)을 지원하지 않습니다. Chrome/Edge 브라우저를 쓰거나 직접 타이핑해 주세요.');
    showToast('음성 인식을 지원하지 않는 브라우저입니다.', true);
    return;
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
  if (!hasGeminiAiAccess(settings)) {
    promptForAiAccess('AI 즉시 교정');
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
    fbBox.innerHTML = renderDrillFeedbackHTML(res.text, drill.prompt);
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
  if (!hasGeminiAiAccess(settings)) {
    promptForAiAccess('AI 일괄 교정');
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
      selectStep4Tab(btn.dataset.ftTab);
    });
  });

  // Bind Mode C copy
  document.getElementById('copy-freetalk-prompt-btn').addEventListener('click', () => {
    copyToClipboard(appPrompt, 'Gemini Live 앱용 프롬프트가 복사되었습니다!');
  });

  // Bind Mode A (Gemini 4 Live)
  bindGeminiLiveControls();

  // Bind Mode A2 (60-Second OPIc Monologue)
  bindMonologueControls();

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
  const reconnectBtn = document.getElementById('live-reconnect-btn');
  const muteBtn = document.getElementById('live-mute-btn');
  const manualBar = document.getElementById('live-manual-turn-bar');
  const turnBtn = document.getElementById('live-turn-btn');
  const turnHint = document.getElementById('live-turn-hint');
  const nudgeBtn = document.getElementById('live-nudge-btn');
  const reportBtn = document.getElementById('live-report-btn');
  const reportBox = document.getElementById('live-report-box');
  const reportContent = document.getElementById('live-report-content');
  const statusBadge = document.getElementById('live-status-badge');
  const statusDesc = document.getElementById('live-status-desc');
  const indicator = document.getElementById('live-indicator');
  const micBar = document.getElementById('live-mic-bar');
  const transcriptBox = document.getElementById('live-transcript-box');

  liveTurnMode = getSettings().liveTurnMode === 'relaxed' ? 'relaxed' : 'manual';

  const applyTurnModeUI = () => {
    document.querySelectorAll('.live-turn-btn').forEach((b) => {
      const active = b.dataset.liveTurn === liveTurnMode;
      b.className = active
        ? 'live-turn-btn px-2.5 py-1 rounded-md text-xs font-bold bg-white text-indigo-700 shadow-sm transition'
        : 'live-turn-btn px-2.5 py-1 rounded-md text-xs font-semibold text-slate-600 hover:text-slate-900 transition';
    });
    if (!liveSession) {
      statusDesc.textContent =
        liveTurnMode === 'manual'
          ? '수동 턴 모드: 말을 천천히 하거나 중간에 멈춰 생각해도 AI가 절대 끼어들지 않습니다.'
          : '여유 자동 모드: 말을 멈춘 뒤 2.5초간 여유롭게 기다렸다가 AI가 답변합니다. (이어폰 권장)';
    }
  };
  applyTurnModeUI();

  // Populate emergency cheat sheet
  const cheatEl = document.getElementById('live-cheatsheet');
  if (cheatEl) {
    cheatEl.innerHTML = `
      <div class="flex flex-wrap gap-1.5">
        ${lesson.expressions
          .map(
            (e) =>
              `<span class="px-2 py-1 rounded-lg bg-white border border-amber-200 font-semibold"><strong>${escapeHtml(e.expression)}</strong> (${escapeHtml(e.meaning.split(',')[0])})</span>`
          )
          .join('')}
      </div>
      <p class="text-[11px] text-amber-800">
        시간 벌기 긴급 필러: <strong>"Let me think for a second..."</strong> · <strong>"How should I put this..."</strong> · <strong>"To be honest..."</strong>
      </p>
    `;
  }

  // Restore saved Live Coaching Report if any
  if (progress.liveReport && reportBox && reportContent) {
    reportContent.innerHTML = renderSimpleMarkdown(progress.liveReport);
    reportBox.classList.remove('hidden');
  }

  document.getElementById('live-report-close-btn')?.addEventListener('click', () => {
    reportBox.classList.add('hidden');
  });

  // Role-play selector pills
  document.querySelectorAll('.live-role-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      liveRoleMode = btn.dataset.liveRole;
      document.querySelectorAll('.live-role-btn').forEach((b) => {
        const active = b.dataset.liveRole === liveRoleMode;
        b.className = active
          ? 'live-role-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 text-white transition'
          : 'live-role-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition';
      });
    });
  });

  // Turn mode selector pills
  document.querySelectorAll('.live-turn-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      liveTurnMode = btn.dataset.liveTurn === 'relaxed' ? 'relaxed' : 'manual';
      saveSettings({ liveTurnMode });
      applyTurnModeUI();
      if (liveSession) {
        showToast('말하기 방식 변경은 대화를 종료 후 다시 시작하면 적용됩니다.');
      }
    });
  });

  let muted = false;
  let activeSessionTurnMode = liveTurnMode;

  const setManualTurnBtnState = (mode) => {
    if (!turnBtn) return;
    if (mode === 'recording') {
      turnBtn.className =
        'w-full py-3.5 px-4 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-extrabold shadow-md transition flex items-center justify-center gap-2 is-recording';
      turnBtn.innerHTML = `<span>✅ 다 말했어요 · AI에게 넘기기</span><span class="text-[11px] font-semibold opacity-85">(Space)</span>`;
      if (turnHint) turnHint.textContent = '천천히 생각하며 말해도 절대 끊기지 않습니다. 끝나면 위 버튼(또는 Space)을 눌러주세요.';
    } else if (mode === 'thinking') {
      turnBtn.className =
        'w-full py-3.5 px-4 rounded-xl bg-slate-700 hover:bg-indigo-500 text-slate-100 text-sm font-bold transition flex items-center justify-center gap-2';
      turnBtn.innerHTML = `<span>⏳ AI가 답변을 준비 중입니다...</span><span class="text-[11px] font-semibold opacity-75">(누르면 바로 내 차례)</span>`;
      if (turnHint) turnHint.textContent = '잠시만 기다리면 AI가 대답합니다.';
    } else if (mode === 'speaking') {
      turnBtn.className =
        'w-full py-3.5 px-4 rounded-xl bg-indigo-500/80 hover:bg-indigo-500 text-white text-sm font-bold transition flex items-center justify-center gap-2';
      turnBtn.innerHTML = `<span>🔊 AI 말하는 중 · 끝난 뒤 눌러서 대답하기</span><span class="text-[11px] font-semibold opacity-85">(Space)</span>`;
      if (turnHint) turnHint.textContent = 'AI 말이 끝나면 버튼(또는 Space)을 눌러 내 차례를 시작하세요.';
    } else {
      turnBtn.className =
        'w-full py-3.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold shadow-md transition flex items-center justify-center gap-2';
      turnBtn.innerHTML = `<span>🎤 내 차례 말하기 시작</span><span class="text-[11px] font-semibold opacity-75">(Space)</span>`;
      if (turnHint) turnHint.textContent = '준비되면 버튼(또는 Space)을 눌러 편하게 말씀하세요. 다 말한 뒤 한 번 더 누르면 AI가 답합니다.';
    }
  };

  const updateLiveUI = (state) => {
    const isManual = activeSessionTurnMode === 'manual';

    if (state === 'connecting') {
      statusBadge.textContent = '연결 중...';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500 text-slate-950';
      statusDesc.textContent = 'Gemini 4 Live 실시간 음성 세션에 연결하고 마이크 권한을 확인 중입니다...';
      connectBtn.disabled = true;
    } else if (state === 'connected') {
      connectBtn.disabled = false;
      connectBtn.textContent = '■ 대화 종료';
      connectBtn.className = 'px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-extrabold shadow-md transition';
      nudgeBtn.disabled = false;
      if (isManual) {
        muteBtn.classList.add('hidden');
        muteBtn.disabled = true;
        manualBar?.classList.remove('hidden');
        statusBadge.textContent = '수동 턴 연결됨';
        statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400 text-slate-950';
        statusDesc.textContent = 'AI가 먼저 인사를 건넵니다. 들은 뒤 아래 [내 차례 말하기 시작]을 눌러 천천히 대답하세요.';
        setManualTurnBtnState('thinking');
      } else {
        manualBar?.classList.add('hidden');
        muteBtn.classList.remove('hidden');
        muteBtn.disabled = false;
        statusBadge.textContent = muted ? '음소거 중 🔇' : '듣는 중 🎤';
        statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400 text-slate-950';
        statusDesc.textContent = '여유 자동 모드(2.5초 대기): 편하게 영어로 말씀하세요! 잠시 멈춰도 2.5초간 기다립니다.';
      }
      indicator.innerHTML = `<div class="flex items-center gap-1 text-emerald-400"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
    } else if (state === 'waiting-turn') {
      statusBadge.textContent = '내 차례 대기 중';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400 text-slate-950';
      statusDesc.textContent = '천천히 할 말을 정리한 뒤 [내 차례 말하기 시작]을 눌러 대답하세요. (마이크 꺼짐)';
      indicator.textContent = '⏸️';
      setManualTurnBtnState('ready');
    } else if (state === 'user-turn') {
      statusBadge.textContent = '내가 말하는 중 🎤';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500 text-white';
      statusDesc.textContent = '마이크가 켜졌습니다! 중간에 멈춰 생각해도 AI가 끊지 않습니다. 다 말하면 버튼을 눌러 넘기세요.';
      indicator.innerHTML = `<div class="flex items-center gap-1 text-rose-400"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
      setManualTurnBtnState('recording');
    } else if (state === 'thinking') {
      statusBadge.textContent = 'AI 생각하는 중...';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-400 text-slate-950';
      statusDesc.textContent = '방금 하신 말씀을 듣고 AI가 답변을 준비하고 있습니다...';
      indicator.textContent = '💭';
      setManualTurnBtnState('thinking');
    } else if (state === 'listening') {
      statusBadge.textContent = muted ? '음소거 중 🔇' : '듣는 중 🎤';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-400 text-slate-950';
      statusDesc.textContent = '여유 자동 모드(2.5초 대기): 편하게 영어로 말씀하세요! 잠시 멈춰도 2.5초간 기다립니다.';
      indicator.innerHTML = `<div class="flex items-center gap-1 text-emerald-400"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
    } else if (state === 'speaking') {
      statusBadge.textContent = 'AI 말하는 중 🔊';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-400 text-slate-950';
      indicator.innerHTML = `<div class="flex items-center gap-1 text-indigo-300"><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span><span class="live-bar"></span></div>`;
      if (isManual) setManualTurnBtnState('speaking');
    } else {
      // disconnected
      statusBadge.textContent = '대기 중';
      statusBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-700 text-slate-200';
      applyTurnModeUI();
      indicator.textContent = '🎙️';
      connectBtn.disabled = false;
      connectBtn.textContent = '▶ 실시간 대화 시작';
      connectBtn.className = 'px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold shadow-md transition';
      muteBtn.classList.add('hidden');
      muteBtn.disabled = true;
      manualBar?.classList.add('hidden');
      nudgeBtn.disabled = true;
      micBar.style.width = '0%';
      clearInterval(liveTimerInterval);
      liveTimerInterval = null;
      muted = false;
      muteBtn.textContent = '🔇 음소거';
    }
  };

  const toggleManualTurn = () => {
    if (!liveSession || activeSessionTurnMode !== 'manual') return;
    if (liveSession.isUserTurnActive) {
      liveSession.endUserTurn();
    } else {
      liveSession.startUserTurn();
    }
  };

  turnBtn?.addEventListener('click', toggleManualTurn);

  // Spacebar shortcut for Manual Turn (when not typing in a text field)
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    if (!liveSession || activeSessionTurnMode !== 'manual') return;
    const tag = (e.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    const livePanel = document.getElementById('ft-panel-live');
    if (!livePanel || livePanel.classList.contains('hidden')) return;
    e.preventDefault();
    toggleManualTurn();
  });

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

  const startLiveConnection = async (resumePrevious = false) => {
    const settings = getSettings();
    if (!hasGeminiAiAccess(settings)) {
      promptForAiAccess('실시간 Gemini Live');
      return;
    }

    const priorHistory = resumePrevious ? [...liveTranscriptLog] : [];
    if (!resumePrevious) {
      liveTranscriptLog = [];
      liveElapsed = 0;
      document.getElementById('live-timer').textContent = '00:00';
    }
    liveCurrentUserEl = null;
    liveCurrentAiEl = null;
    activeSessionTurnMode = liveTurnMode;
    reconnectBtn?.classList.add('hidden');

    liveSession = new GeminiLiveSession({
      apiKey: settings.apiKey,
      voiceName: settings.liveVoice || 'Puck',
      turnMode: activeSessionTurnMode,
      systemInstruction: buildFreeTalkSystemPrompt(lesson, liveRoleMode),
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
      },
      onUnexpectedClose: () => {
        if (liveTranscriptLog.length > 0 && reconnectBtn) {
          reconnectBtn.classList.remove('hidden');
        }
      }
    });

    try {
      await liveSession.connect(
        `Start our casual English chat now. Give a brief, warm greeting and ask this opening question naturally (1–2 short sentences, no need to use today's target expressions): "${lesson.freeTalk.starterQuestion}"`,
        priorHistory
      );
    } catch (err) {
      liveSession = null;
      updateLiveUI('disconnected');
      showToast(err.message || '마이크 권한 또는 연결에 실패했습니다.', true);
    }
  };

  connectBtn.addEventListener('click', async () => {
    if (liveSession) {
      liveSession.disconnect();
      liveSession = null;
      reconnectBtn?.classList.add('hidden');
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
    await startLiveConnection(false);
  });

  reconnectBtn?.addEventListener('click', async () => {
    if (liveSession) return;
    await startLiveConnection(true);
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

  reportBtn?.addEventListener('click', async () => {
    const settings = getSettings();
    if (!hasGeminiAiAccess(settings)) {
      promptForAiAccess('Live 코칭 리포트');
      return;
    }
    const mergedLog = liveTranscriptLog.length ? liveTranscriptLog : progress.freeTalkHistory || [];
    if (!mergedLog.length) {
      showToast('분석할 대화 자막이 아직 없습니다. 먼저 실시간 대화를 진행해 주세요.', true);
      return;
    }
    reportBtn.disabled = true;
    reportBtn.textContent = '⏳ 리포트 분석 중...';
    reportBox.classList.remove('hidden');
    reportContent.innerHTML = `<p class="text-xs font-semibold text-violet-700 animate-pulse">방금 나눈 대화 자막을 분석해 IH 코칭 리포트를 생성 중입니다...</p>`;

    try {
      const res = await generateLiveCoachingReport({
        apiKey: settings.apiKey,
        model: settings.model,
        lesson,
        transcriptLog: mergedLog,
        usedExprIds: progress.freeTalkUsedExprs || []
      });
      reportContent.innerHTML = renderSimpleMarkdown(res.text);
      progress = saveLessonProgress(lesson.id, (cur) => ({ ...cur, liveReport: res.text }));
      showToast('📊 Live 세션 코칭 리포트가 완성되었습니다!');
    } catch (err) {
      reportContent.innerHTML = `<p class="text-xs font-bold text-rose-700">✕ ${escapeHtml(err.message)}</p>`;
    } finally {
      reportBtn.disabled = false;
      reportBtn.textContent = '📊 Live 세션 코칭 리포트';
    }
  });

  window.addEventListener('beforeunload', () => {
    if (liveSession) liveSession.disconnect();
  });
}

/* ---------- Mode A2: 60-Second One-Take OPIc Monologue ---------- */
function bindMonologueControls() {
  const qSelect = document.getElementById('mono-question-select');
  const speakQBtn = document.getElementById('mono-speak-q-btn');
  const recordBtn = document.getElementById('mono-record-btn');
  const timerEl = document.getElementById('mono-timer');
  const wordCountEl = document.getElementById('mono-word-count');
  const wpmEl = document.getElementById('mono-wpm');
  const progBar = document.getElementById('mono-progress-bar');
  const textarea = document.getElementById('mono-transcript');
  const gradeBtn = document.getElementById('mono-grade-btn');
  const fbBox = document.getElementById('mono-feedback-box');
  const fbContent = document.getElementById('mono-feedback-content');

  const questions = [lesson.freeTalk.starterQuestion, ...(lesson.freeTalk.followUpQuestions || [])].filter(Boolean);
  qSelect.innerHTML = questions
    .map((q, idx) => `<option value="${escapeHtml(q)}">Q${idx + 1}. ${escapeHtml(q)}</option>`)
    .join('');

  if (progress.monologue?.question && questions.includes(progress.monologue.question)) {
    qSelect.value = progress.monologue.question;
  }
  const qDisplay = document.getElementById('mono-question-display');
  const syncQuestionDisplay = () => {
    if (qDisplay) qDisplay.textContent = `"${qSelect.value}"`;
  };
  syncQuestionDisplay();
  qSelect.addEventListener('change', syncQuestionDisplay);
  if (progress.monologue?.transcript) {
    textarea.value = progress.monologue.transcript;
  }

  const updateMetrics = () => {
    const words = textarea.value.trim() ? textarea.value.trim().split(/\s+/).length : 0;
    const elapsed = Math.max(1, 60 - monoRemaining);
    wordCountEl.textContent = `${words} words`;
    wpmEl.textContent = words > 0 ? `${Math.round((words / elapsed) * 60)} WPM` : '-';
    return { words, elapsed };
  };

  const renderMonologueFeedback = (rawText) => {
    const scriptMatch = rawText.match(/<<<SCRIPT>>>([\s\S]*?)<<<END_SCRIPT>>>/i);
    const cleanScript = scriptMatch ? scriptMatch[1].trim() : '';
    const displayMd = rawText.replace(/<<<SCRIPT>>>[\s\S]*?<<<END_SCRIPT>>>/i, '').trim();

    fbContent.innerHTML = `
      <div>${renderSimpleMarkdown(displayMd)}</div>
      ${
        cleanScript
          ? `
            <div class="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 space-y-3 mt-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-xs font-extrabold text-emerald-800">✨ 내 스토리 기반 IH 완성 스크립트</span>
                <div class="flex items-center gap-2">
                  <button type="button" data-speak="${escapeHtml(cleanScript)}"
                    class="fb-speak-btn px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-600 text-emerald-800 hover:text-white border border-emerald-300 text-xs font-bold transition">
                    🔊 스크립트 통째로 듣기
                  </button>
                  <button type="button" data-save-bank="${escapeHtml(cleanScript)}" data-save-ko="60초 OPIc 모놀로그 IH 스크립트"
                    class="save-bank-btn px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold transition">
                    ⭐ 문장 뱅크 저장
                  </button>
                </div>
              </div>
              <p class="text-sm sm:text-base font-semibold text-emerald-950 leading-relaxed">${escapeHtml(cleanScript)}</p>
            </div>
          `
          : ''
      }
    `;
    bindFeedbackAudioButtons(fbContent);
    fbBox.classList.remove('hidden');
  };

  if (progress.monologue?.feedback) {
    renderMonologueFeedback(progress.monologue.feedback);
  }
  updateMetrics();

  speakQBtn.addEventListener('click', () => {
    speakText(qSelect.value, { speed: currentSpeed, btnEl: speakQBtn });
  });

  textarea.addEventListener('input', () => {
    const { words, elapsed } = updateMetrics();
    detectTargetExpressionsInSpeech(textarea.value);
    progress = saveLessonProgress(lesson.id, (cur) => ({
      ...cur,
      monologue: {
        ...(cur.monologue || {}),
        question: qSelect.value,
        transcript: textarea.value,
        wordCount: words,
        durationSec: elapsed
      }
    }));
  });

  const stopMonologueRecording = () => {
    clearInterval(monoTimerInterval);
    monoTimerInterval = null;
    monoRecording = false;
    if (recordingTarget === 'monologue' && sttStopCurrent) {
      sttStopCurrent();
    }
    recordBtn.textContent = '🎙️ 60초 원테이크 다시 시작';
    recordBtn.className =
      'px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-extrabold shadow-md transition';
  };

  recordBtn.addEventListener('click', () => {
    if (monoRecording) {
      stopMonologueRecording();
      showToast('60초 원테이크 녹음이 종료되었습니다. 아래 AI 채점 버튼을 눌러보세요!');
      return;
    }

    monoRecording = true;
    monoRemaining = 60;
    timerEl.textContent = '01:00';
    progBar.style.width = '0%';
    recordBtn.textContent = '⏹ 녹음 종료';
    recordBtn.className =
      'px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-sm font-extrabold shadow-md transition';

    toggleSpeechRecognition('monologue', textarea, recordBtn, null, null, () => {
      const { words, elapsed } = updateMetrics();
      detectTargetExpressionsInSpeech(textarea.value);
      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        monologue: {
          ...(cur.monologue || {}),
          question: qSelect.value,
          transcript: textarea.value,
          wordCount: words,
          durationSec: elapsed
        }
      }));
    });

    monoTimerInterval = setInterval(() => {
      monoRemaining--;
      const m = String(Math.floor(monoRemaining / 60)).padStart(2, '0');
      const s = String(monoRemaining % 60).padStart(2, '0');
      timerEl.textContent = `${m}:${s}`;
      progBar.style.width = `${Math.round(((60 - monoRemaining) / 60) * 100)}%`;
      updateMetrics();
      if (monoRemaining <= 0) {
        stopMonologueRecording();
        showToast('⏰ 60초 완주 성공! 이제 OPIc IH 루브릭 AI 채점을 받아보세요!');
      }
    }, 1000);
  });

  gradeBtn.addEventListener('click', async () => {
    const settings = getSettings();
    if (!hasGeminiAiAccess(settings)) {
      promptForAiAccess('OPIc 채점');
      return;
    }
    const transcript = textarea.value.trim();
    if (!transcript) {
      showToast('먼저 60초 원테이크로 말하거나 답변을 입력해 주세요.', true);
      return;
    }
    if (monoRecording) stopMonologueRecording();

    const { words, elapsed } = updateMetrics();
    gradeBtn.disabled = true;
    gradeBtn.textContent = '⏳ OPIc 채점관 분석 중...';
    fbBox.classList.remove('hidden');
    fbContent.innerHTML = `<p class="text-sm font-semibold text-indigo-700 animate-pulse">OPIc IH 루브릭(발화량·연결성·시제 통제력)으로 채점하고 IH 완성 스크립트를 작성 중입니다...</p>`;

    try {
      const res = await gradeMonologue({
        apiKey: settings.apiKey,
        model: settings.model,
        lesson,
        question: qSelect.value,
        transcript,
        durationSec: elapsed,
        wordCount: words
      });
      renderMonologueFeedback(res.text);
      progress = saveLessonProgress(lesson.id, (cur) => ({
        ...cur,
        monologue: {
          ...(cur.monologue || {}),
          question: qSelect.value,
          transcript,
          wordCount: words,
          durationSec: elapsed,
          feedback: res.text
        }
      }));
      recordMonologueSnapshot({
        lessonId: lesson.id,
        week: lesson.week,
        day: lesson.day,
        question: qSelect.value,
        transcript,
        durationSec: elapsed,
        wordCount: words,
        feedback: res.text
      });
      recordStudyActivity('full');
      tryAutoCloudSync();
    } catch (err) {
      fbContent.innerHTML = `<p class="text-sm font-bold text-rose-700">✕ ${escapeHtml(err.message)}</p>`;
    } finally {
      gradeBtn.disabled = false;
      gradeBtn.textContent = '🤖 OPIc IH 루브릭 AI 채점받기';
    }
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
    if (!hasGeminiAiAccess(settings)) {
      promptForAiAccess('웹 내 AI 대화');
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
        task: 'turn_chat',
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
    if (progress.completed) {
      recordStudyActivity(getSettings().studyMode === 'short' || commuteMode ? 'short' : 'full');
      tryAutoCloudSync();
    }
    showToast(progress.completed ? '🎉 오늘 세션 학습 완료! 대시보드 진도·주간 리듬에 반영되었습니다.' : '완료 표시가 해제되었습니다.');
  });

  document.getElementById('copy-md-log-btn').addEventListener('click', () => {
    const md = buildLessonMarkdownLog(lesson, progress);
    copyToClipboard(md, '오늘 학습 로그(Markdown)가 복사되었습니다!');
  });

  document.getElementById('ai-autofill-notes-btn').addEventListener('click', async (e) => {
    const settings = getSettings();
    if (!hasGeminiAiAccess(settings)) {
      promptForAiAccess('마무리 노트 자동 요약');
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
