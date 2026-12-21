/**
 * PC <-> Mobile Cloud Sync via Private GitHub Gist (BYOK)
 * - Stores user's GitHub Personal Access Token strictly in browser localStorage (never in repo)
 * - Automatically discovers or creates a Secret Gist named `english-speaking-study-sync.json`
 */
import { getSettings, saveSettings, exportAllDataAsJSON, mergeSyncPayload } from './storage.js';

const GIST_FILENAME = 'english-speaking-study-sync.json';
const GIST_DESCRIPTION = 'English Speaking Studio — Personal Study Sync (Private)';
const GITHUB_API = 'https://api.github.com';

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

export async function pushCloudSync({ token = '', gistId = '' } = {}) {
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
    throw new Error('클라우드에 저장된 학습 동기화 Gist가 아직 없습니다. 먼저 [☁️ 클라우드 업로드]를 실행해 주세요.');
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

export async function tryAutoCloudSync() {
  const s = getSettings();
  if (!s.autoCloudSync || !s.githubToken) return null;
  try {
    return await pushCloudSync();
  } catch (err) {
    console.warn('Auto cloud sync skipped:', err.message);
    return null;
  }
}
