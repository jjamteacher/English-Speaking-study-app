/**
 * LocalStorage Manager for English-Speaking-study-app
 * All personal API keys, answers, and study logs stay strictly in the user's browser.
 */
const STORAGE_KEYS = {
  SETTINGS: 'esp_settings_v1',
  PROGRESS: 'esp_progress_v1'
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
  studyMode: 'full' // 'full' (60m) | 'short' (30m: Step 1 & 3)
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

export function exportAllDataAsJSON() {
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'English-Speaking-study-app',
    version: 1,
    // Intentionally excludes apiKey for safe backup/sharing
    preferences: {
      model: getSettings().model,
      liveVoice: getSettings().liveVoice,
      ttsSpeed: getSettings().ttsSpeed
    },
    progress: getAllProgress()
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
