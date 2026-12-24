/**
 * LocalStorage Manager for English-Speaking-study-app
 * All personal API keys, GitHub sync tokens, answers, SRS, IH sentence bank, activity, and logs stay strictly in the user's browser.
 */
const STORAGE_KEYS = {
  SETTINGS: 'esp_settings_v1',
  PROGRESS: 'esp_progress_v1',
  SRS: 'esp_srs_v1',
  BANK: 'esp_bank_v1',
  ACTIVITY: 'esp_activity_v1',
  MONO_HISTORY: 'esp_mono_history_v1',
  API_STATS: 'esp_api_stats_v1',
  ACTIVE_OWNER: 'esp_active_owner_v1'
};

const SYNCABLE_PREF_KEYS = [
  'model',
  'liveVoice',
  'liveTurnMode',
  'sttEngine',
  'ttsEngine',
  'ttsAccent',
  'geminiTtsVoice',
  'ttsSpeed',
  'studyMode',
  'commuteMode',
  'drillLevel'
];

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'auto', // 'auto' (smart tiering: lite for fast tasks, hydrogen for deep grading) | explicit model id
  liveVoice: 'Puck',
  liveTurnMode: 'manual', // 'manual' (Push/Toggle turn, never interrupts) | 'relaxed' (2.5s VAD pause)
  sttEngine: 'browser', // 'browser' (free instant Web Speech) | 'gemini' (high-precision gemini-transcribe-1)
  ttsEngine: 'auto', // 'auto' | 'gemini' | 'browser'
  ttsAccent: 'en-US', // 'en-US' | 'en-GB' | 'mix'
  ttsVoiceName: '', // '' = auto-select browser voice by accent
  geminiTtsVoice: 'Aoede',
  ttsSpeed: 1.0,
  studyMode: 'full', // 'full' (60m) | 'short' (30m: Step 1 & 3)
  commuteMode: false, // true = No-Speak commute mode (listening + typing only)
  drillLevel: 1, // 1: Korean Guide | 2: Situation Cues | 3: Audio Q&A
  githubToken: '',
  syncGistId: '',
  autoCloudSync: true,
  lastSyncedAt: ''
};

function notifyDataChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('esp:data-changed'));
  }
}

export function localTodayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

export function getSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial, { silentSync = false } = {}) {
  const prev = getSettings();
  const next = { ...prev, ...partial };
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(next));
  if (!silentSync && partial && SYNCABLE_PREF_KEYS.some((k) => k in partial && partial[k] !== prev[k])) {
    notifyDataChanged();
  }
  return next;
}

export function getActiveLocalOwner() {
  try {
    return localStorage.getItem(STORAGE_KEYS.ACTIVE_OWNER) || '';
  } catch {
    return '';
  }
}

export function setActiveLocalOwner(userId) {
  try {
    if (userId) localStorage.setItem(STORAGE_KEYS.ACTIVE_OWNER, String(userId));
    else localStorage.removeItem(STORAGE_KEYS.ACTIVE_OWNER);
  } catch {}
}

/**
 * Clear local cached study data & user preferences (preserves nothing from previous user)
 * Used when logging out or switching between accounts on the same browser so accounts never mix!
 */
export function resetLocalUserCache() {
  try {
    localStorage.removeItem(STORAGE_KEYS.PROGRESS);
    localStorage.removeItem(STORAGE_KEYS.SRS);
    localStorage.removeItem(STORAGE_KEYS.BANK);
    localStorage.removeItem(STORAGE_KEYS.ACTIVITY);
    localStorage.removeItem(STORAGE_KEYS.MONO_HISTORY);
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_OWNER);
    // Reset syncable personal preferences to defaults while keeping device-local keys untouched if needed
    const cur = getSettings();
    const cleaned = { ...DEFAULT_SETTINGS, githubToken: cur.githubToken, syncGistId: cur.syncGistId };
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(cleaned));
  } catch {}
}

/* ========================================================================
 * Local Daily API Usage & TTS Cache Telemetry (never synced to cloud)
 * ======================================================================== */
export function getApiUsageStats() {
  const today = localTodayISO();
  const empty = { date: today, textCalls: 0, ttsCalls: 0, sttCalls: 0, ttsCacheHits: 0 };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.API_STATS);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (parsed.date !== today) return empty;
    return { ...empty, ...parsed };
  } catch {
    return empty;
  }
}

export function recordApiCall(kind = 'text') {
  const stats = getApiUsageStats();
  if (kind === 'tts') stats.ttsCalls++;
  else if (kind === 'stt') stats.sttCalls++;
  else stats.textCalls++;
  try {
    localStorage.setItem(STORAGE_KEYS.API_STATS, JSON.stringify(stats));
  } catch {}
  return stats;
}

export function recordTtsCacheHit() {
  const stats = getApiUsageStats();
  stats.ttsCacheHits++;
  try {
    localStorage.setItem(STORAGE_KEYS.API_STATS, JSON.stringify(stats));
  } catch {}
  return stats;
}

export function getAllProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PROGRESS);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function getLessonProgress(lessonId) {
  const all = getAllProgress();
  const base = {
    completed: false,
    completedAt: null,
    masteredExprs: [],
    completedDrills: [],
    drillAnswers: {},
    drillFeedback: {},
    batchFeedback: '',
    freeTalkUsedExprs: [],
    freeTalkHistory: [],
    freeTalkSummary: '',
    liveReport: '',
    monologue: {
      question: '',
      transcript: '',
      durationSec: 0,
      wordCount: 0,
      feedback: '',
      upgradedScript: ''
    },
    notes: {
      mistake1: '',
      mistake2: '',
      ihSentence: '',
      reflection: ''
    },
    updatedAt: null
  };
  return {
    ...base,
    ...(all[lessonId] || {}),
    monologue: {
      ...base.monologue,
      ...((all[lessonId] && all[lessonId].monologue) || {})
    },
    notes: {
      ...base.notes,
      ...((all[lessonId] && all[lessonId].notes) || {})
    }
  };
}

export function saveLessonProgress(lessonId, updater) {
  const all = getAllProgress();
  const current = getLessonProgress(lessonId);
  const next = typeof updater === 'function' ? updater(current) : { ...current, ...updater };
  next.updatedAt = new Date().toISOString();
  all[lessonId] = next;
  localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(all));
  notifyDataChanged();
  return next;
}

/* ========================================================================
 * Daily Activity & Weekly Rhythm Tracker (Full / Short / Review)
 * ======================================================================== */
export function getAllActivity() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.ACTIVITY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const MODE_RANK = { review: 1, short: 2, full: 3 };

export function recordStudyActivity(mode = 'short', dateStr = localTodayISO()) {
  const all = getAllActivity();
  const cur = all[dateStr] || { mode: 'review', sessions: 0 };
  const bestMode = (MODE_RANK[mode] || 1) >= (MODE_RANK[cur.mode] || 0) ? mode : cur.mode;
  all[dateStr] = {
    mode: bestMode,
    sessions: (cur.sessions || 0) + 1,
    updatedAt: new Date().toISOString()
  };
  localStorage.setItem(STORAGE_KEYS.ACTIVITY, JSON.stringify(all));
  notifyDataChanged();
  return all;
}

export function computeStreakAndWeeklyRhythm() {
  const all = getAllActivity();
  const today = new Date();
  const fmt = (d) => {
    const offset = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - offset).toISOString().slice(0, 10);
  };

  // Current streak (counts today or yesterday as active anchor)
  let streak = 0;
  const cursor = new Date(today);
  if (!all[fmt(cursor)]) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (all[fmt(cursor)]) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }

  // Current week Mon -> Sun
  const dayOfWeek = today.getDay(); // 0=Sun, 1=Mon...
  const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(today);
  monday.setDate(today.getDate() + diffToMon);

  const dayLabels = ['월', '화', '수', '목', '금', '토', '일'];
  const weekDays = [];
  let fullCount = 0;
  let lightCount = 0;

  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const iso = fmt(d);
    const entry = all[iso] || null;
    if (entry) {
      if (entry.mode === 'full') fullCount++;
      else lightCount++;
    }
    weekDays.push({
      label: dayLabels[i],
      date: iso,
      isToday: iso === fmt(today),
      mode: entry?.mode || null
    });
  }

  return {
    streak,
    weekDays,
    fullCount,
    lightCount,
    totalActiveDays: fullCount + lightCount
  };
}

/* ========================================================================
 * Before & After Monologue Growth Timeline
 * ======================================================================== */
export function getMonologueHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.MONO_HISTORY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function extractEstimatedOpicLevel(feedbackText) {
  const txt = String(feedbackText || '');
  const match = txt.match(/\b(AL|IH|IM3|IM2|IM1|IL)\b/);
  return match ? match[1] : 'IM2';
}

export function recordMonologueSnapshot({
  lessonId,
  week,
  day,
  question,
  transcript,
  durationSec,
  wordCount,
  feedback
}) {
  const list = getMonologueHistory();
  const level = extractEstimatedOpicLevel(feedback);
  const wpm = durationSec > 0 ? Math.round((wordCount / durationSec) * 60) : 0;
  const entry = {
    id: `mh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    lessonId,
    week,
    day,
    date: localTodayISO(),
    question,
    transcript,
    durationSec,
    wordCount,
    wpm,
    level,
    createdAt: new Date().toISOString()
  };
  const next = [...list, entry].slice(-50);
  localStorage.setItem(STORAGE_KEYS.MONO_HISTORY, JSON.stringify(next));
  notifyDataChanged();
  return entry;
}

/* ========================================================================
 * Spaced Repetition System (SRS) — 1d -> 3d -> 7d -> 14d -> 30d
 * ======================================================================== */
const SRS_INTERVAL_DAYS = [1, 3, 7, 14, 30];

export function getAllSrsItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SRS);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function recordSrsResult(item, isCorrect) {
  const all = getAllSrsItems();
  const key = item.srsKey || `${item.lessonId || 'global'}::expr::${item.id || item.expression}`;
  const existing = all[key] || {
    srsKey: key,
    lessonId: item.lessonId || '',
    lessonLabel: item.lessonLabel || '',
    expression: item.expression,
    speakExpr: item.speakExpr || item.expression,
    meaning: item.meaning || '',
    example: item.example || '',
    exampleKo: item.exampleKo || '',
    stage: 0,
    hits: 0,
    misses: 0
  };

  const now = new Date();
  let nextStage;
  let intervalDays;

  if (isCorrect) {
    nextStage = Math.min(SRS_INTERVAL_DAYS.length - 1, (existing.stage || 0) + 1);
    intervalDays = SRS_INTERVAL_DAYS[nextStage];
    existing.hits = (existing.hits || 0) + 1;
  } else {
    nextStage = 0;
    intervalDays = 0;
    existing.misses = (existing.misses || 0) + 1;
  }

  const nextDue = new Date(now.getTime() + intervalDays * 86400000);
  all[key] = {
    ...existing,
    stage: nextStage,
    lastReviewedAt: now.toISOString(),
    nextReviewAt: nextDue.toISOString()
  };

  localStorage.setItem(STORAGE_KEYS.SRS, JSON.stringify(all));
  notifyDataChanged();
  return { item: all[key], intervalDays };
}

export function getDueSrsItems(limit = 5) {
  const all = Object.values(getAllSrsItems());
  const nowMs = Date.now();
  const due = all.filter((it) => {
    if (!it.nextReviewAt) return true;
    return new Date(it.nextReviewAt).getTime() <= nowMs;
  });
  due.sort((a, b) => (b.misses || 0) - (a.misses || 0) || new Date(a.nextReviewAt) - new Date(b.nextReviewAt));
  return due.slice(0, limit);
}

/* ========================================================================
 * My IH Sentence Bank (Personal Radio Playlist)
 * ======================================================================== */
export function getSentenceBank() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.BANK);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addSentenceToBank({ text, meaningKo = '', sourceLessonId = '', sourceLabel = '' }) {
  const clean = String(text || '').trim();
  if (!clean) return { added: false, list: getSentenceBank() };
  const list = getSentenceBank();
  if (list.some((item) => item.text.toLowerCase() === clean.toLowerCase())) {
    return { added: false, duplicate: true, list };
  }
  const entry = {
    id: `sb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text: clean,
    meaningKo: meaningKo.trim(),
    sourceLessonId,
    sourceLabel,
    createdAt: new Date().toISOString()
  };
  const next = [entry, ...list];
  localStorage.setItem(STORAGE_KEYS.BANK, JSON.stringify(next));
  notifyDataChanged();
  return { added: true, entry, list: next };
}

export function removeSentenceFromBank(id) {
  const next = getSentenceBank().filter((item) => item.id !== id);
  localStorage.setItem(STORAGE_KEYS.BANK, JSON.stringify(next));
  notifyDataChanged();
  return next;
}

/* ========================================================================
 * Backup / Restore (JSON & Cloud Sync Payload)
 * ======================================================================== */
export function buildSyncPayloadObject() {
  const s = getSettings();
  return {
    exportedAt: new Date().toISOString(),
    app: 'English-Speaking-study-app',
    version: 4,
    // Intentionally excludes apiKey and githubToken for security; syncs all personal study preferences per user
    preferences: {
      model: s.model,
      liveVoice: s.liveVoice,
      liveTurnMode: s.liveTurnMode,
      sttEngine: s.sttEngine,
      ttsEngine: s.ttsEngine,
      ttsAccent: s.ttsAccent,
      geminiTtsVoice: s.geminiTtsVoice,
      ttsSpeed: s.ttsSpeed,
      studyMode: s.studyMode,
      commuteMode: Boolean(s.commuteMode),
      drillLevel: s.drillLevel
    },
    progress: getAllProgress(),
    srs: getAllSrsItems(),
    sentenceBank: getSentenceBank(),
    activity: getAllActivity(),
    monologueHistory: getMonologueHistory()
  };
}

export function exportAllDataAsJSON() {
  return JSON.stringify(buildSyncPayloadObject(), null, 2);
}

export function mergeSyncPayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || !parsed.progress || typeof parsed.progress !== 'object') {
    throw new Error('올바른 학습 백업 JSON 형식이 아닙니다.');
  }

  // Restore synced personal preferences (excluding secrets)
  if (parsed.preferences && typeof parsed.preferences === 'object') {
    const prefPatch = {};
    for (const key of SYNCABLE_PREF_KEYS) {
      if (parsed.preferences[key] !== undefined && parsed.preferences[key] !== null) {
        prefPatch[key] = parsed.preferences[key];
      }
    }
    if (Object.keys(prefPatch).length) {
      saveSettings(prefPatch, { silentSync: true });
    }
  }

  // Merge progress by keeping whichever lesson record was updated more recently
  const localProg = getAllProgress();
  const mergedProg = { ...localProg };
  for (const [lid, remoteRec] of Object.entries(parsed.progress)) {
    const localRec = localProg[lid];
    if (!localRec || (remoteRec?.updatedAt && (!localRec.updatedAt || remoteRec.updatedAt > localRec.updatedAt))) {
      mergedProg[lid] = remoteRec;
    }
  }
  localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(mergedProg));

  if (parsed.srs && typeof parsed.srs === 'object') {
    const localSrs = getAllSrsItems();
    const mergedSrs = { ...localSrs };
    for (const [k, rItem] of Object.entries(parsed.srs)) {
      const lItem = localSrs[k];
      if (!lItem || (rItem?.lastReviewedAt && (!lItem.lastReviewedAt || rItem.lastReviewedAt > lItem.lastReviewedAt))) {
        mergedSrs[k] = rItem;
      }
    }
    localStorage.setItem(STORAGE_KEYS.SRS, JSON.stringify(mergedSrs));
  }

  if (Array.isArray(parsed.sentenceBank)) {
    const existing = getSentenceBank();
    const seen = new Set(existing.map((e) => e.text.toLowerCase()));
    const combined = [...existing];
    for (const item of parsed.sentenceBank) {
      if (item?.text && !seen.has(item.text.toLowerCase())) {
        combined.push(item);
        seen.add(item.text.toLowerCase());
      }
    }
    localStorage.setItem(STORAGE_KEYS.BANK, JSON.stringify(combined));
  }

  if (parsed.activity && typeof parsed.activity === 'object') {
    const localAct = getAllActivity();
    const mergedAct = { ...localAct };
    for (const [dateStr, rAct] of Object.entries(parsed.activity)) {
      const lAct = localAct[dateStr];
      if (!lAct || (MODE_RANK[rAct?.mode] || 0) > (MODE_RANK[lAct?.mode] || 0)) {
        mergedAct[dateStr] = rAct;
      }
    }
    localStorage.setItem(STORAGE_KEYS.ACTIVITY, JSON.stringify(mergedAct));
  }

  if (Array.isArray(parsed.monologueHistory)) {
    const localMh = getMonologueHistory();
    const seenIds = new Set(localMh.map((m) => m.id));
    const combined = [...localMh];
    for (const item of parsed.monologueHistory) {
      if (item?.id && !seenIds.has(item.id)) {
        combined.push(item);
        seenIds.add(item.id);
      }
    }
    combined.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    localStorage.setItem(STORAGE_KEYS.MONO_HISTORY, JSON.stringify(combined.slice(-50)));
  }

  return mergedProg;
}

export function importProgressFromJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  return mergeSyncPayload(parsed);
}

export function buildLessonMarkdownLog(lesson, progress) {
  const dateStr = (progress.completedAt || lesson.date || new Date().toISOString()).slice(0, 10);
  const exprList = (lesson.expressions || []).map((e) => `\`${e.expression}\``).join(', ');
  const m1 = progress.notes?.mistake1?.trim() || '(미기록)';
  const m2 = progress.notes?.mistake2?.trim() || '(미기록)';
  const ih = progress.notes?.ihSentence?.trim() || '(미기록)';
  const ref = progress.notes?.reflection?.trim();

  const lines = [
    `## ${lesson.week}주차 ${lesson.day}일 차 (${dateStr})`,
    `- **주제**: ${lesson.grammarTitle} · ${lesson.topic}`,
    `- **오늘의 표현 5개**: ${exprList}`,
    `- **단골 실수 Top 2**:`,
    `  1. ${m1}`,
    `  2. ${m2}`,
    `- **IH급 업그레이드 내 문장 1개**: ${ih}`
  ];
  if (ref) {
    lines.push(`- **한 줄 회고**: ${ref}`);
  }
  return lines.join('\n');
}
