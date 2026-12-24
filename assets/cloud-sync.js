/**
 * PC <-> Mobile Cloud Sync Adapter
 * - Primary: Supabase per-user cloud sync (when logged in — zero GitHub token needed!)
 * - Fallback: Private GitHub Gist BYOK (for solo/unconfigured mode)
 * - Auto-Pull on page load & login + Debounced Auto-Push on `esp:data-changed`
 */
import {
  getSettings,
  saveSettings,
  exportAllDataAsJSON,
  mergeSyncPayload,
  getActiveLocalOwner,
  setActiveLocalOwner,
  resetLocalUserCache
} from './storage.js';
import {
  getCurrentUser,
  pullSupabaseStudyData,
  pushSupabaseStudyData
} from './supabase-client.js';

const GIST_FILENAME = 'english-speaking-study-sync.json';
const GIST_DESCRIPTION = 'English Speaking Studio — Personal Study Sync (Private)';
const GITHUB_API = 'https://api.github.com';

let autoPushTimer = null;
let isSyncing = false;
let syncStateListeners = [];

function notifySyncState(state, detail = '') {
  for (const fn of syncStateListeners) {
    try {
      fn(state, detail);
    } catch {}
  }
}

function authHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json'
  };
}

function formatGitHubError(status, body) {
  const msg = body?.message || '';
  if (status === 401) return 'GitHub 토큰 인증 실패(401). 토큰을 다시 확인해 주세요.';
  if (status === 403) return '권한 부족(403). 토큰에 gist 쓰기 권한이 포함되어 있는지 확인해 주세요.';
  if (status === 404) return '동기화 Gist를 찾을 수 없습니다(404). Gist ID를 비우고 다시 시도해 주세요.';
  return `GitHub 동기화 오류 (${status}): ${msg || '알 수 없는 오류'}`;
}

async function discoverExistingSyncGist(token) {
  const res = await fetch(`${GITHUB_API}/gists?per_page=50`, {
    headers: authHeaders(token)
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(formatGitHubError(res.status, body));
  }
  const gists = await res.json();
  const match = (gists || []).find((g) => g.files && g.files[GIST_FILENAME]);
  return match ? match.id : '';
}

function isSupabaseSyncActive() {
  return Boolean(getCurrentUser());
}

function isAnyCloudSyncAvailable() {
  return isSupabaseSyncActive() || Boolean(getSettings().githubToken);
}

export async function pushCloudSync({ token = '', gistId = '' } = {}) {
  if (isSupabaseSyncActive() && !token) {
    const user = getCurrentUser();
    const snapshot = JSON.parse(exportAllDataAsJSON());
    const res = await pushSupabaseStudyData(snapshot);
    if (user?.id) setActiveLocalOwner(user.id);
    saveSettings({ lastSyncedAt: res.syncedAt }, { silentSync: true });
    return { provider: 'supabase', syncedAt: res.syncedAt };
  }

  const settings = getSettings();
  const activeToken = (token || settings.githubToken || '').trim();
  if (!activeToken) {
    throw new Error('GitHub Personal Access Token (gist 권한)을 먼저 입력해 주세요.');
  }

  let activeGistId = (gistId || settings.syncGistId || '').trim();
  if (!activeGistId) {
    activeGistId = await discoverExistingSyncGist(activeToken);
  }

  const content = exportAllDataAsJSON();
  const payload = {
    description: GIST_DESCRIPTION,
    public: false,
    files: {
      [GIST_FILENAME]: { content }
    }
  };

  const url = activeGistId ? `${GITHUB_API}/gists/${activeGistId}` : `${GITHUB_API}/gists`;
  const method = activeGistId ? 'PATCH' : 'POST';

  const res = await fetch(url, {
    method,
    headers: authHeaders(activeToken),
    body: JSON.stringify(payload)
  });

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(formatGitHubError(res.status, body));
  }

  const savedId = body.id;
  const now = new Date().toISOString();
  saveSettings({
    githubToken: activeToken,
    syncGistId: savedId,
    lastSyncedAt: now
  });

  return { gistId: savedId, syncedAt: now, created: !activeGistId };
}

export async function pullCloudSync({ token = '', gistId = '' } = {}) {
  if (isSupabaseSyncActive() && !token) {
    const user = getCurrentUser();
    const prevOwner = getActiveLocalOwner();
    // If another account previously used this browser, wipe their local cache before loading this user's data!
    if (prevOwner && user?.id && prevOwner !== user.id) {
      resetLocalUserCache();
    }
    const remote = await pullSupabaseStudyData();
    if (user?.id) setActiveLocalOwner(user.id);
    if (!remote) {
      throw new Error('클라우드에 저장된 학습 데이터가 아직 없습니다.');
    }
    mergeSyncPayload(remote.payload);
    const now = remote.updatedAt || new Date().toISOString();
    saveSettings({ lastSyncedAt: now }, { silentSync: true });
    return { provider: 'supabase', syncedAt: now };
  }

  const settings = getSettings();
  const activeToken = (token || settings.githubToken || '').trim();
  if (!activeToken) {
    throw new Error('GitHub Personal Access Token을 먼저 입력해 주세요.');
  }

  let activeGistId = (gistId || settings.syncGistId || '').trim();
  if (!activeGistId) {
    activeGistId = await discoverExistingSyncGist(activeToken);
  }
  if (!activeGistId) {
    throw new Error('클라우드에 저장된 학습 동기화 Gist가 아직 없습니다. 먼저 [☁️ 업로드]를 실행해 주세요.');
  }

  const res = await fetch(`${GITHUB_API}/gists/${activeGistId}`, {
    headers: authHeaders(activeToken)
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(formatGitHubError(res.status, body));
  }

  const fileObj = body?.files?.[GIST_FILENAME];
  if (!fileObj) {
    throw new Error(`해당 Gist 안에 ${GIST_FILENAME} 파일이 없습니다.`);
  }

  let rawText = fileObj.content;
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetch(fileObj.raw_url);
    rawText = await rawRes.text();
  }

  const parsed = JSON.parse(rawText);
  mergeSyncPayload(parsed);

  const now = new Date().toISOString();
  saveSettings({
    githubToken: activeToken,
    syncGistId: activeGistId,
    lastSyncedAt: now
  });

  return { gistId: activeGistId, syncedAt: now };
}

/**
 * Two-way sync: Pull & smart-merge remote data first, then Push merged state back.
 */
export async function syncTwoWay(onDataMerged = () => {}) {
  if (isSyncing) return null;
  if (!isAnyCloudSyncAvailable()) return null;

  isSyncing = true;
  notifySyncState('syncing', '동기화 중...');
  try {
    try {
      await pullCloudSync();
      onDataMerged();
    } catch (pullErr) {
      // If first-ever sync (no remote record exists yet), continue straight to push
      if (!/아직 없습니다/.test(pullErr.message)) {
        throw pullErr;
      }
    }
    const res = await pushCloudSync();
    notifySyncState('synced', res.syncedAt);
    return res;
  } catch (err) {
    notifySyncState('error', err.message);
    throw err;
  } finally {
    isSyncing = false;
  }
}

export async function tryAutoCloudSync() {
  const s = getSettings();
  if (!isSupabaseSyncActive() && (!s.autoCloudSync || !s.githubToken)) return null;
  if (isSyncing) return null;
  isSyncing = true;
  notifySyncState('syncing', '자동 저장 중...');
  try {
    const res = await pushCloudSync();
    notifySyncState('synced', res.syncedAt);
    return res;
  } catch (err) {
    console.warn('Auto cloud sync skipped:', err.message);
    notifySyncState('error', err.message);
    return null;
  } finally {
    isSyncing = false;
  }
}

export function scheduleAutoPush(delayMs = 2800) {
  const s = getSettings();
  if (!isSupabaseSyncActive() && (!s.autoCloudSync || !s.githubToken)) return;
  if (autoPushTimer) clearTimeout(autoPushTimer);
  notifySyncState('pending', '저장 대기 중...');
  autoPushTimer = setTimeout(() => {
    autoPushTimer = null;
    tryAutoCloudSync();
  }, delayMs);
}

/**
 * Initialize automatic cloud sync on page load:
 * 1. Binds the optional header sync button (hidden for guests without a token)
 * 2. Auto-pulls latest remote progress from GitHub Gist if autoCloudSync is on
 * 3. Listens for local data changes and schedules debounced Auto-Push
 */
export function initAutoCloudSync({ buttonEl = null, onDataMerged = () => {}, onToast = () => {} } = {}) {
  const refreshButton = (state = 'idle', detail = '') => {
    if (!buttonEl) return;
    const s = getSettings();
    if (!isAnyCloudSyncAvailable()) {
      buttonEl.classList.add('hidden');
      return;
    }
    buttonEl.classList.remove('hidden');

    if (state === 'syncing') {
      buttonEl.disabled = true;
      buttonEl.textContent = '☁️ 동기화 중...';
      buttonEl.className =
        'inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold transition';
    } else if (state === 'pending') {
      buttonEl.disabled = false;
      buttonEl.textContent = '☁️ 저장 대기...';
      buttonEl.className =
        'inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-bold transition';
    } else if (state === 'error') {
      buttonEl.disabled = false;
      buttonEl.textContent = '☁️ 동기화 재시도';
      buttonEl.title = detail || '동기화 오류';
      buttonEl.className =
        'inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold transition';
    } else {
      buttonEl.disabled = false;
      buttonEl.textContent = '☁️ 동기화됨';
      buttonEl.title = s.lastSyncedAt ? `마지막 동기화: ${new Date(s.lastSyncedAt).toLocaleString('ko-KR')}` : '클릭해 양방향 동기화';
      buttonEl.className =
        'inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold transition';
    }
  };

  syncStateListeners.push(refreshButton);
  refreshButton('idle');

  if (buttonEl) {
    buttonEl.addEventListener('click', async () => {
      try {
        await syncTwoWay(onDataMerged);
        onToast('☁️ PC·모바일 양방향 동기화가 완료되었습니다!');
      } catch (err) {
        onToast(err.message, true);
      }
    });
  }

  // Listen to local study mutations for debounced Auto-Push
  window.addEventListener('esp:data-changed', () => {
    scheduleAutoPush(2800);
  });

  const triggerAutoPull = async () => {
    const s = getSettings();
    if (!isSupabaseSyncActive() && !(s.githubToken && s.autoCloudSync)) return;
    if (isSyncing) return;
    isSyncing = true;
    refreshButton('syncing');
    try {
      await pullCloudSync();
      onDataMerged();
      refreshButton('synced');
    } catch (err) {
      if (/아직 없습니다/.test(err.message)) {
        // First-time Supabase login with local data -> push initial snapshot cleanly
        if (isSupabaseSyncActive()) {
          try {
            await pushCloudSync();
            refreshButton('synced');
            return;
          } catch {}
        }
        refreshButton('idle');
      } else {
        console.warn('Auto-pull skipped:', err.message);
        refreshButton('error', err.message);
      }
    } finally {
      isSyncing = false;
    }
  };

  triggerAutoPull();

  return { refreshButton, triggerAutoPull };
}
