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
  removeSentenceFromBank,
  recordStudyActivity,
  computeStreakAndWeeklyRhythm,
  getMonologueHistory
} from './storage.js';
import {
  escapeHtml,
  showToast,
  copyToClipboard,
  speakText,
  stopSpeaking,
  mountSettingsModal,
  openSettingsModal,
  bindThemeToggle,
  bindAuthHeader
} from './ui-helpers.js';
import { getAiAccessModeLabel } from './gemini.js';
import { initAutoCloudSync } from './cloud-sync.js';
import { getSharedAccessInfo, fetchStudyClubBoard, toggleStudyCheer } from './supabase-client.js';

let curriculum = null;
let lessonIndex = [];
let loadedLessons = new Map();
let quizItems = [];
let quizState = { index: 0, score: 0, revealed: false, finished: false };
let isBankRadioPlaying = false;

async function init() {
  bindThemeToggle();
  let syncController = null;
  mountSettingsModal((s) => {
    updateAiStatusPill(s);
    syncController?.refreshButton();
  });
  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);
  updateAiStatusPill(getSettings());
  bindTabs();

  syncController = initAutoCloudSync({
    buttonEl: document.getElementById('header-sync-btn'),
    onDataMerged: () => {
      if (!curriculum) return;
      renderStatsAndContinue();
      renderWeeklyRhythm();
      renderRoadmap();
      renderBank();
      renderGrowthTimeCapsule();
      renderLogs();
    },
    onToast: showToast
  });

  bindAuthHeader({
    buttonEl: document.getElementById('auth-account-btn'),
    onAuthChange: (user) => {
      updateAiStatusPill(getSettings());
      syncController?.refreshButton();
      if (user) {
        syncController?.triggerAutoPull();
        loadStudyClubBoard();
      } else {
        document.getElementById('study-club-section')?.classList.add('hidden');
      }
    }
  });

  document.getElementById('club-refresh-btn')?.addEventListener('click', () => loadStudyClubBoard(true));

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
    renderWeeklyRhythm();
    renderRoadmap();
    populateQuizWeeks();
    renderBank();
    renderGrowthTimeCapsule();
    renderLogs();
    bindQuizControls();
    bindBankControls();
    bindLogControls();
    document.getElementById('open-cloud-sync-shortcut')?.addEventListener('click', openSettingsModal);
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
  if (!pill) return;
  const mode = getAiAccessModeLabel(settings);
  if (mode === 'shared') {
    pill.className =
      'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
    pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>팀 공유 AI`;
  } else if (mode === 'byok') {
    pill.className =
      'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
    pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Gemini 연결됨`;
  } else {
    pill.className =
      'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-slate-600 border border-slate-200';
    pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span>무료 모드`;
  }
}

function bindTabs() {
  const tabs = document.querySelectorAll('.dash-tab');
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      tabs.forEach((b) => {
        b.classList.toggle('is-active', b.dataset.tab === target);
      });
      ['roadmap', 'quiz', 'bank', 'growth', 'logs'].forEach((id) => {
        document.getElementById(`tab-${id}`).classList.toggle('hidden', id !== target);
      });
      if (target === 'bank') renderBank();
      if (target === 'growth') renderGrowthTimeCapsule();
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

  const bar = document.getElementById('hero-progress-bar');
  if (bar && lessonIndex.length) {
    bar.style.width = `${Math.round((completedDays / lessonIndex.length) * 100)}%`;
  }

  const cta = document.getElementById('continue-lesson-btn');
  const heroTitle = document.getElementById('hero-lesson-title');
  const heroDesc = document.getElementById('hero-lesson-desc');
  const heroPhase = document.getElementById('hero-phase-badge');
  if (nextLesson) {
    const np = allProgress[nextLesson.id];
    const hasStarted =
      Boolean(np) &&
      !np.completed &&
      ((Number(np.lastStep) || 1) > 1 ||
        (np.completedDrills || []).length > 0 ||
        Object.values(np.drillAnswers || {}).some((v) => String(v || '').trim()));
    const resumeStep = Math.max(1, Math.min(5, Number(np?.lastStep) || 1));

    cta.href = `lesson.html?id=${encodeURIComponent(nextLesson.id)}`;
    cta.querySelector('span').textContent = hasStarted
      ? `${nextLesson.week}주차 ${nextLesson.day}일차 이어하기${resumeStep > 1 ? ` (Step ${resumeStep})` : ''}`
      : `${nextLesson.week}주차 ${nextLesson.day}일차 시작`;
    if (heroTitle) heroTitle.textContent = `${nextLesson.week}주차 ${nextLesson.day}일차 · ${nextLesson.title}`;
    if (heroDesc) {
      heroDesc.textContent = hasStarted
        ? `진행 중 (${nextLesson.topic}) — 멈췄던 지점부터 바로 이어서 학습할 수 있습니다. 출퇴근길에는 상단 🎧 출퇴근 모드를 켜보세요!`
        : `오늘의 일상 주제: ${nextLesson.topic} — 표현 5개 쉐도잉부터 60초 모놀로그·실시간 프리토킹까지 바로 이어가세요.`;
    }
    if (heroPhase) heroPhase.textContent = `Phase ${Math.ceil(nextLesson.week / 4)} · ${nextLesson.week <= 4 ? '밸런스형 교정' : '점진적 강화'}`;
  }
}

/* ========================================================================
 * Study Club: Today's Attendance, Weekly Ranking & Daily Peer Cheers
 * ======================================================================== */
async function loadStudyClubBoard(manual = false) {
  const section = document.getElementById('study-club-section');
  const attList = document.getElementById('club-attendance-list');
  const rankList = document.getElementById('club-ranking-list');
  const summaryPill = document.getElementById('club-today-summary');
  if (!section || !attList || !rankList) return;

  const info = getSharedAccessInfo();
  if (!info?.allowed) {
    section.classList.add('hidden');
    return;
  }

  section.classList.remove('hidden');
  if (manual) {
    summaryPill.textContent = '갱신 중...';
  }

  try {
    const board = await fetchStudyClubBoard();
    renderStudyClubBoard(board);
    if (manual) showToast('🔥 스터디 출석판 & 랭킹을 최신 상태로 불러왔습니다!');
  } catch (err) {
    console.warn('Study club board load skipped:', err.message);
    attList.innerHTML = `<p class="text-xs text-slate-400 py-2">보드를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.</p>`;
  }
}

function renderStudyClubBoard(board) {
  const attList = document.getElementById('club-attendance-list');
  const rankList = document.getElementById('club-ranking-list');
  const summaryPill = document.getElementById('club-today-summary');
  const members = Array.isArray(board?.members) ? board.members : [];
  if (!members.length) return;

  const activeTodayCount = members.filter((m) => Boolean(m.todayMode) || Boolean(m.inProgressToday)).length;
  if (summaryPill) {
    summaryPill.textContent = `오늘 ${activeTodayCount} / ${members.length}명 출석`;
  }

  // Sort attendance: finished today -> in progress today -> waiting -> not joined yet
  const attScore = (m) => (m.todayMode === 'full' ? 4 : m.todayMode ? 3 : m.inProgressToday ? 2 : m.isJoined ? 1 : 0);
  const attSorted = [...members].sort((a, b) => attScore(b) - attScore(a) || b.cheersToday - a.cheersToday);

  attList.innerHTML = attSorted
    .map((m) => {
      let statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">💤 대기 중</span>`;
      if (m.todayMode === 'full') {
        statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">✅ 풀 완료</span>`;
      } else if (m.todayMode === 'short' || m.todayMode === 'review') {
        statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800">🎧 숏/복습</span>`;
      } else if (m.inProgressToday) {
        statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800">✍️ 진행 중</span>`;
      } else if (!m.isJoined) {
        statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-400">가입 대기</span>`;
      }

      const initial = escapeHtml((m.displayName || '?').slice(0, 1));
      const cheerBtnHtml = m.isSelf
        ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-50 text-slate-500 border border-slate-200" title="오늘 받은 응원">👏 ${m.cheersToday || 0}</span>`
        : !m.isJoined
          ? `<span class="text-[11px] text-slate-400">-</span>`
          : `<button type="button" data-cheer-uid="${escapeHtml(m.userId)}" data-cheer-name="${escapeHtml(m.displayName)}"
               class="club-cheer-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                 m.cheeredByMe
                   ? 'bg-amber-100 text-amber-900 border-amber-300 shadow-sm'
                   : 'bg-white hover:bg-amber-50 text-slate-700 hover:text-amber-900 border-slate-200 hover:border-amber-300'
               }">
               <span>👏</span>
               <span>${m.cheeredByMe ? '응원함' : '응원'}</span>
               <span class="font-en tabular-nums">${m.cheersToday || 0}</span>
             </button>`;

      return `
        <div class="rounded-xl border ${m.isSelf ? 'border-indigo-200 bg-indigo-50/30' : 'border-slate-200 bg-white'} px-3 py-2.5 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-8 h-8 rounded-full ${m.todayMode || m.inProgressToday ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'} flex items-center justify-center text-xs font-extrabold shrink-0">
              ${initial}
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-xs font-bold text-slate-900 truncate">${escapeHtml(m.displayName)}</span>
                ${m.isSelf ? `<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700">나</span>` : ''}
              </div>
              <div class="mt-0.5">${statusBadge}</div>
            </div>
          </div>
          <div class="shrink-0">${cheerBtnHtml}</div>
        </div>
      `;
    })
    .join('');

  // Sort ranking: weekly active days -> completed lessons -> streak -> total cheers
  const ranked = [...members].sort(
    (a, b) =>
      (b.weekDays || 0) - (a.weekDays || 0) ||
      (b.completedLessons || 0) - (a.completedLessons || 0) ||
      (b.streak || 0) - (a.streak || 0) ||
      (b.cheersTotal || 0) - (a.cheersTotal || 0)
  );

  const medals = ['🥇', '🥈', '🥉'];
  rankList.innerHTML = ranked
    .map((m, idx) => {
      const rankMark = medals[idx] || `<span class="font-en text-xs font-bold text-slate-400">${idx + 1}</span>`;
      return `
        <div class="rounded-xl border ${idx === 0 && (m.weekDays > 0 || m.completedLessons > 0) ? 'border-amber-200 bg-amber-50/40' : 'border-slate-200 bg-white'} px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-6 text-center text-sm shrink-0">${rankMark}</span>
            <span class="text-xs sm:text-sm font-bold text-slate-900 truncate">${escapeHtml(m.displayName)}</span>
            ${m.isSelf ? `<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700">나</span>` : ''}
          </div>
          <div class="flex items-center gap-2 sm:gap-3 text-[11px] font-semibold text-slate-600 tabular-nums">
            <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800">주간 <strong>${m.weekDays || 0}/7</strong>일</span>
            <span>누적 <strong>${m.completedLessons || 0}</strong>일</span>
            <span class="text-amber-700">🔥 ${m.streak || 0}일</span>
            <span class="text-indigo-700" title="누적 받은 응원">👏 ${m.cheersTotal || 0}</span>
          </div>
        </div>
      `;
    })
    .join('');

  // Bind cheer buttons
  attList.querySelectorAll('.club-cheer-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.cheerUid;
      const name = btn.dataset.cheerName || '동료';
      btn.disabled = true;
      try {
        const res = await toggleStudyCheer(uid);
        if (res?.board) renderStudyClubBoard(res.board);
        showToast(res?.cheered ? `👏 ${name}님께 오늘의 응원을 보냈습니다!` : `${name}님 응원을 취소했습니다.`);
      } catch (err) {
        showToast(err.message || '응원 처리에 실패했습니다.', true);
        btn.disabled = false;
      }
    });
  });
}

function renderWeeklyRhythm() {
  const { streak, weekDays, fullCount, lightCount } = computeStreakAndWeeklyRhythm();
  const streakEl = document.getElementById('stat-streak');
  if (streakEl) streakEl.textContent = `${streak}일`;

  const sumEl = document.getElementById('weekly-rhythm-summary');
  if (sumEl) {
    sumEl.innerHTML = `이번 주 리듬: <strong>풀세션 ${fullCount}/3회</strong> · <strong>숏/복습 ${lightCount}/2회</strong>`;
  }

  const dotsEl = document.getElementById('weekly-rhythm-dots');
  if (!dotsEl) return;
  dotsEl.innerHTML = weekDays
    .map((d) => {
      let cls = 'bg-slate-50 text-slate-500 border-slate-200';
      let badge = '';
      if (d.mode === 'full') {
        cls = 'bg-emerald-50 text-emerald-800 border-emerald-300 font-extrabold';
        badge = '풀';
      } else if (d.mode === 'short' || d.mode === 'review') {
        cls = 'bg-indigo-50 text-indigo-700 border-indigo-200 font-extrabold';
        badge = d.mode === 'short' ? '숏' : '복';
      }
      const todayRing = d.isToday ? 'ring-2 ring-indigo-500/40 border-indigo-400' : '';
      return `
        <div title="${escapeHtml(d.date)} (${d.mode || '미진행'})"
          class="h-11 rounded-xl border ${cls} ${todayRing} flex flex-col items-center justify-center text-[11px] leading-none">
          <span>${d.label}</span>
          ${badge ? `<span class="text-[9px] mt-1">${badge}</span>` : '<span class="text-[9px] mt-1 opacity-40">·</span>'}
        </div>
      `;
    })
    .join('');
}

function renderGrowthTimeCapsule() {
  const history = getMonologueHistory();
  const chartBox = document.getElementById('growth-chart-container');
  const baBox = document.getElementById('before-after-container');
  const listBox = document.getElementById('growth-timeline-list');

  if (!history.length) {
    chartBox.innerHTML = `
      <div class="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center space-y-2">
        <p class="text-sm font-bold text-slate-700">아직 60초 원테이크 모놀로그 기록이 없습니다.</p>
        <p class="text-xs text-slate-500">일별 학습 페이지의 <strong>Step 4 → ⏱️ 60초 원테이크 (OPIc)</strong>에서 AI 채점을 받으면, 발화량과 예상 OPIc 등급 성장 그래프가 여기에 자동으로 그려집니다!</p>
      </div>
    `;
    baBox.innerHTML = '';
    listBox.innerHTML = '';
    return;
  }

  // Render inline responsive SVG Bar + Level Growth Chart
  const levelScore = { IL: 1, IM1: 2, IM2: 3, IM3: 4, IH: 5, AL: 6 };
  const recent = history.slice(-12);
  const maxWords = Math.max(100, ...recent.map((r) => r.wordCount || 0));
  const chartW = 680;
  const chartH = 210;
  const padX = 42;
  const padY = 26;
  const plotW = chartW - padX * 2;
  const plotH = chartH - padY * 2;
  const stepX = recent.length > 1 ? plotW / (recent.length - 1) : plotW / 2;

  const bars = recent
    .map((r, i) => {
      const x = recent.length > 1 ? padX + i * stepX : padX + plotW / 2;
      const barH = Math.max(8, ((r.wordCount || 0) / maxWords) * (plotH - 16));
      const y = padY + plotH - barH;
      const label = `W${r.week}D${r.day}`;
      return `
        <g>
          <rect x="${x - 14}" y="${y}" width="28" height="${barH}" rx="6" fill="#c7d2fe" />
          <text x="${x}" y="${y - 5}" text-anchor="middle" font-size="10" font-weight="700" fill="#4338ca">${r.wordCount}w</text>
          <text x="${x}" y="${chartH - 6}" text-anchor="middle" font-size="10" font-weight="600" fill="#64748b">${escapeHtml(label)}</text>
        </g>
      `;
    })
    .join('');

  const points = recent
    .map((r, i) => {
      const x = recent.length > 1 ? padX + i * stepX : padX + plotW / 2;
      const sc = levelScore[r.level] || 2;
      const y = padY + plotH - ((sc - 1) / 5) * (plotH - 18) - 10;
      return { x, y, level: r.level };
    });

  const polyline = points.length > 1
    ? `<polyline fill="none" stroke="#10b981" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${points.map((p) => `${p.x},${p.y}`).join(' ')}" />`
    : '';

  const levelDots = points
    .map(
      (p) => `
      <g>
        <circle cx="${p.x}" cy="${p.y}" r="5.5" fill="#10b981" stroke="#ffffff" stroke-width="2" />
        <rect x="${p.x - 16}" y="${p.y - 24}" width="32" height="16" rx="6" fill="#065f46" />
        <text x="${p.x}" y="${p.y - 13}" text-anchor="middle" font-size="9.5" font-weight="800" fill="#ffffff">${escapeHtml(p.level)}</text>
      </g>
    `
    )
    .join('');

  chartBox.innerHTML = `
    <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
        <span class="text-slate-700">최근 ${recent.length}회 발화량(막대) &amp; 예상 OPIc 등급(초록 선) 추이</span>
        <div class="flex items-center gap-3 text-[11px]">
          <span class="inline-flex items-center gap-1 text-indigo-700"><span class="w-2.5 h-2.5 rounded bg-indigo-300 inline-block"></span>60초 단어 수</span>
          <span class="inline-flex items-center gap-1 text-emerald-700"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>예상 등급</span>
        </div>
      </div>
      <div class="overflow-x-auto">
        <svg viewBox="0 0 ${chartW} ${chartH}" class="w-full min-w-[460px] h-52">
          <line x1="${padX}" y1="${padY + plotH}" x2="${chartW - padX}" y2="${padY + plotH}" stroke="#cbd5e1" stroke-width="1" />
          ${bars}
          ${polyline}
          ${levelDots}
        </svg>
      </div>
    </div>
  `;

  // Before vs After Side-by-Side Comparison
  const first = history[0];
  const latest = history[history.length - 1];
  const wordDiff = (latest.wordCount || 0) - (first.wordCount || 0);
  const diffBadge =
    history.length > 1
      ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold ${
          wordDiff >= 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'
        }">${wordDiff >= 0 ? `+${wordDiff}` : wordDiff} words 변화</span>`
      : '';

  baBox.innerHTML = `
    <div class="space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-extrabold text-slate-900">⏳ Before &amp; After 타임캡슐 비교</h3>
        ${diffBadge}
      </div>
      <div class="grid md:grid-cols-2 gap-3.5">
        <div class="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-slate-200 text-slate-700">BEFORE · 첫 기록</span>
            <span class="text-xs font-bold text-slate-500">${first.week}주차 ${first.day}일차 (${escapeHtml(first.date)})</span>
          </div>
          <div class="flex items-center gap-2 text-xs font-extrabold">
            <span class="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800">등급 ${escapeHtml(first.level)}</span>
            <span class="text-slate-600">${first.wordCount} words · ${first.wpm} WPM</span>
          </div>
          <p class="text-xs text-slate-700 leading-relaxed line-clamp-4">"${escapeHtml(first.transcript)}"</p>
        </div>

        <div class="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-600 text-white">AFTER · 최근 기록</span>
            <span class="text-xs font-bold text-emerald-800">${latest.week}주차 ${latest.day}일차 (${escapeHtml(latest.date)})</span>
          </div>
          <div class="flex items-center gap-2 text-xs font-extrabold">
            <span class="px-2 py-0.5 rounded-md bg-emerald-600 text-white">등급 ${escapeHtml(latest.level)}</span>
            <span class="text-emerald-900">${latest.wordCount} words · ${latest.wpm} WPM</span>
          </div>
          <p class="text-xs text-emerald-950 leading-relaxed line-clamp-4">"${escapeHtml(latest.transcript)}"</p>
        </div>
      </div>
    </div>
  `;

  // Full history list (newest first)
  listBox.innerHTML = [...history]
    .reverse()
    .map(
      (h) => `
      <details class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
        <summary class="cursor-pointer flex flex-wrap items-center justify-between gap-2 font-bold text-slate-800 select-none">
          <span>${h.week}주차 ${h.day}일차 (${escapeHtml(h.date)}) · <strong class="text-emerald-700">${escapeHtml(h.level)}</strong> · ${h.wordCount} words (${h.wpm} WPM)</span>
          <span class="text-indigo-600">원문 보기 ▾</span>
        </summary>
        <div class="mt-2.5 pt-2.5 border-t border-slate-100 space-y-1.5 text-slate-700">
          <p class="text-[11px] font-bold text-slate-500">Q: ${escapeHtml(h.question)}</p>
          <p class="text-xs leading-relaxed">${escapeHtml(h.transcript)}</p>
        </div>
      </details>
    `
    )
    .join('');
}

function renderRoadmap() {
  const container = document.getElementById('roadmap-container');
  const allProgress = getAllProgress();

  container.innerHTML = curriculum.phases
    .map((phase) => {
      const weeks = curriculum.weeks.filter((w) => w.phase === phase.id);
      const corrInfo = curriculum.correctionStyles[phase.correctionStyle];

      return `
        <div class="space-y-3.5">
          <div class="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1.5 pb-1 border-b border-slate-200/80">
            <div class="flex items-baseline gap-2.5 flex-wrap">
              <span class="font-en text-xs font-bold uppercase tracking-wider text-indigo-600">
                ${escapeHtml(phase.name)} · ${escapeHtml(phase.weekRange)}
              </span>
              <h3 class="text-base sm:text-lg font-extrabold text-slate-900">${escapeHtml(phase.title)}</h3>
            </div>
            <span class="text-xs font-medium text-slate-500">${escapeHtml(corrInfo.shortLabel)}</span>
          </div>

          <div class="grid md:grid-cols-2 gap-4">
            ${weeks
              .map((w) => {
                const weekLessons = lessonIndex.filter((l) => l.week === w.week);
                const doneCount = weekLessons.filter((l) => allProgress[l.id]?.completed).length;

                return `
                  <article class="ed-card rounded-2xl p-5 flex flex-col justify-between gap-4">
                    <div class="space-y-1">
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-en text-xs font-bold text-indigo-600">Week ${w.week}</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          weekLessons.length
                            ? doneCount === weekLessons.length && doneCount > 0
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-slate-100 text-slate-700'
                            : 'bg-slate-50 text-slate-400 border border-slate-200'
                        }">
                          ${weekLessons.length ? `${doneCount} / ${weekLessons.length} 완료` : '오픈 예정'}
                        </span>
                      </div>
                      <h4 class="text-[15px] font-extrabold text-slate-900 leading-snug">${escapeHtml(w.grammar)}</h4>
                      <p class="text-xs text-slate-500 leading-relaxed">${escapeHtml(w.vocabTheme)}</p>
                    </div>

                    ${
                      weekLessons.length
                        ? `
                          <div class="space-y-2.5">
                            <!-- Compact 7-Day Tile Grid -->
                            <div class="grid grid-cols-7 gap-1.5">
                              ${weekLessons
                                .map((l) => {
                                  const p = allProgress[l.id];
                                  const isDone = Boolean(p?.completed);
                                  const drillDone = (p?.completedDrills || []).length;
                                  const started = drillDone > 0 || Boolean(p?.masteredExprs?.length);
                                  const tileCls = isDone
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                    : started
                                    ? 'bg-indigo-50 border-indigo-300 text-indigo-800 hover:bg-indigo-100'
                                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-indigo-400 hover:bg-white';
                                  return `
                                    <a href="lesson.html?id=${encodeURIComponent(l.id)}"
                                      title="${l.week}주차 ${l.day}일차: ${escapeHtml(l.topic)} (${drillDone}/${l.drillCount})"
                                      class="h-12 rounded-xl border ${tileCls} flex flex-col items-center justify-center transition">
                                      <span class="font-en text-xs font-extrabold leading-none">D${l.day}</span>
                                      <span class="text-[10px] mt-1 font-semibold opacity-75">${isDone ? '✓' : `${drillDone}/${l.drillCount}`}</span>
                                    </a>
                                  `;
                                })
                                .join('')}
                            </div>

                            <!-- Optional Expandable Topic List -->
                            <details class="group">
                              <summary class="cursor-pointer list-none flex items-center justify-between text-[11px] font-semibold text-slate-500 hover:text-indigo-600 pt-1">
                                <span>일차별 주제 목록 보기 (${weekLessons.length}일)</span>
                                <span class="group-open:rotate-180 transition-transform">▾</span>
                              </summary>
                              <div class="mt-2 space-y-1.5">
                                ${weekLessons
                                  .map((l) => {
                                    const p = allProgress[l.id];
                                    const isDone = Boolean(p?.completed);
                                    return `
                                      <a href="lesson.html?id=${encodeURIComponent(l.id)}"
                                        class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 hover:bg-indigo-50 border border-slate-200/70 text-xs transition">
                                        <span class="truncate font-medium text-slate-700">
                                          <strong class="${isDone ? 'text-emerald-700' : 'text-indigo-700'} mr-1.5">D${l.day}</strong>${escapeHtml(l.topic)}
                                        </span>
                                        <span class="shrink-0 text-[11px] font-bold text-slate-400">${isDone ? '완료' : '→'}</span>
                                      </a>
                                    `;
                                  })
                                  .join('')}
                              </div>
                            </details>
                          </div>
                        `
                        : `<div class="py-3 rounded-xl border border-dashed border-slate-200 text-xs text-slate-400 text-center">
                             Phase ${phase.id} 오픈 예정
                           </div>`
                    }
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
    recordStudyActivity('review');
    renderWeeklyRhythm();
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
