/**
 * LocalStorage Manager for English-Speaking-study-app
 * All personal API keys, answers, SRS review states, IH sentence bank, and logs stay strictly in the user's browser.
 */
const STORAGE_KEYS = {
  SETTINGS: 'esp_settings_v1',
  PROGRESS: 'esp_progress_v1',
  SRS: 'esp_srs_v1',
  BANK: 'esp_bank_v1'
};

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'gemini-4-hydrogen',
  liveVoice: 'Puck',
  ttsEngine: 'auto', // 'auto' | 'gemini' | 'browser'
  ttsAccent: 'en-US', // 'en-US' | 'en-GB' | 'mix'
  ttsVoiceName: '', // '' = auto-select browser voice by accent
  geminiTtsVoice: 'Aoede',
  ttsSpeed: 1.0,
  studyMode: 'full', // 'full' (60m) | 'short' (30m: Step 1 & 3)
  drillLevel: 1 // 1: Korean Guide | 2: Situation Cues | 3: Audio Q&A
};

export function getSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const next = { ...getSettings(), ...partial };
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(next));
  return next;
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
  return next;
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
    // Due right away / tomorrow morning so tricky expressions come back fast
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
  return { item: all[key], intervalDays };
}

export function getDueSrsItems(limit = 5) {
  const all = Object.values(getAllSrsItems());
  const nowMs = Date.now();
  const due = all.filter((it) => {
    if (!it.nextReviewAt) return true;
    return new Date(it.nextReviewAt).getTime() <= nowMs;
  });
  // Prioritize most-missed & earliest due items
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
  return { added: true, entry, list: next };
}

export function removeSentenceFromBank(id) {
  const next = getSentenceBank().filter((item) => item.id !== id);
  localStorage.setItem(STORAGE_KEYS.BANK, JSON.stringify(next));
  return next;
}

/* ========================================================================
 * Backup / Restore & Markdown Export
 * ======================================================================== */
export function exportAllDataAsJSON() {
  const s = getSettings();
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'English-Speaking-study-app',
    version: 2,
    // Intentionally excludes apiKey for safe backup/sharing
    preferences: {
      model: s.model,
      liveVoice: s.liveVoice,
      ttsEngine: s.ttsEngine,
      ttsAccent: s.ttsAccent,
      geminiTtsVoice: s.geminiTtsVoice,
      ttsSpeed: s.ttsSpeed
    },
    progress: getAllProgress(),
    srs: getAllSrsItems(),
    sentenceBank: getSentenceBank()
  };
  return JSON.stringify(payload, null, 2);
}

export function importProgressFromJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || !parsed.progress || typeof parsed.progress !== 'object') {
    throw new Error('올바른 학습 백업 JSON 파일이 아닙니다.');
  }
  const merged = { ...getAllProgress(), ...parsed.progress };
  localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(merged));

  if (parsed.srs && typeof parsed.srs === 'object') {
    const mergedSrs = { ...getAllSrsItems(), ...parsed.srs };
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
  return merged;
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
