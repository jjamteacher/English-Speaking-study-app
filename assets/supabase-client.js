/**
 * Browser-Native Supabase Auth, Cloud Sync & Shared Gemini Proxy Client
 * - Loads @supabase/supabase-js lazily from ESM CDN ONLY when SUPABASE_URL & SUPABASE_ANON_KEY are configured.
 * - Zero overhead and zero errors when Supabase is not configured yet.
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY, isSupabaseConfigured } from './supabase-config.js';

export { isSupabaseConfigured };

let clientPromise = null;
let supabaseClient = null;
let currentSession = null;
let currentAllowlist = null; // { allowed, displayName, limits, usage } | null
const authListeners = new Set();

function notifyAuthListeners() {
  const user = currentSession?.user || null;
  for (const fn of authListeners) {
    try {
      fn(user, currentAllowlist);
    } catch {}
  }
}

export async function getSupabaseClient() {
  if (!isSupabaseConfigured()) return null;
  if (supabaseClient) return supabaseClient;
  if (!clientPromise) {
    clientPromise = (async () => {
      const mod = await import('https://esm.sh/@supabase/supabase-js@2');
      const client = mod.createClient(SUPABASE_URL.trim(), SUPABASE_ANON_KEY.trim(), {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      });
      supabaseClient = client;

      const { data } = await client.auth.getSession();
      currentSession = data?.session || null;
      if (currentSession?.user) {
        await refreshSharedAccessStatus();
      }

      client.auth.onAuthStateChange(async (_event, session) => {
        currentSession = session || null;
        if (currentSession?.user) {
          await refreshSharedAccessStatus();
        } else {
          currentAllowlist = null;
        }
        notifyAuthListeners();
      });

      return client;
    })();
  }
  return clientPromise;
}

export async function initSupabaseAuth(onChange = () => {}) {
  authListeners.add(onChange);
  if (!isSupabaseConfigured()) {
    onChange(null, null);
    return null;
  }
  const client = await getSupabaseClient();
  onChange(currentSession?.user || null, currentAllowlist);
  return client;
}

export function getCurrentUser() {
  return currentSession?.user || null;
}

export function getAccessToken() {
  return currentSession?.access_token || '';
}

export function getSharedAccessInfo() {
  return currentAllowlist;
}

export async function refreshSharedAccessStatus() {
  if (!supabaseClient || !currentSession?.user) {
    currentAllowlist = null;
    return null;
  }
  const user = currentSession.user;
  try {
    const { data: allowRow } = await supabaseClient
      .from('allowed_users')
      .select('email, display_name, daily_text_limit, daily_stt_limit, daily_tts_limit, daily_live_limit, enabled')
      .maybeSingle();

    const { data: usageRows } = await supabaseClient
      .from('api_usage_daily')
      .select('usage_date, text_calls, stt_calls, tts_calls, live_tokens')
      .order('usage_date', { ascending: false })
      .limit(1);

    const todayRow = usageRows?.[0] || null;

    if (allowRow && allowRow.enabled) {
      currentAllowlist = {
        allowed: true,
        displayName: allowRow.display_name || user.email?.split('@')[0] || '멤버',
        limits: {
          text: allowRow.daily_text_limit,
          stt: allowRow.daily_stt_limit,
          tts: allowRow.daily_tts_limit,
          live: allowRow.daily_live_limit
        },
        usage: todayRow
          ? {
              date: todayRow.usage_date,
              text: todayRow.text_calls || 0,
              stt: todayRow.stt_calls || 0,
              tts: todayRow.tts_calls || 0,
              live: todayRow.live_tokens || 0
            }
          : { date: '', text: 0, stt: 0, tts: 0, live: 0 }
      };
    } else {
      currentAllowlist = { allowed: false, displayName: user.email?.split('@')[0] || '게스트' };
    }
  } catch {
    currentAllowlist = { allowed: false, displayName: user.email?.split('@')[0] || '유저' };
  }
  return currentAllowlist;
}

export async function signInWithEmail(email, password) {
  const client = await getSupabaseClient();
  if (!client) throw new Error('Supabase가 아직 설정되지 않았습니다.');
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password
  });
  if (error) {
    if (/Invalid login credentials/i.test(error.message)) {
      throw new Error('이메일 또는 비밀번호가 올바르지 않습니다.');
    }
    if (/Email not confirmed/i.test(error.message)) {
      throw new Error('이메일 인증이 필요합니다. 받은편지함의 인증 링크를 클릭해 주세요.');
    }
    throw new Error(error.message);
  }
  currentSession = data.session;
  await refreshSharedAccessStatus();
  notifyAuthListeners();
  return data.user;
}

export async function signUpWithEmail(email, password) {
  const client = await getSupabaseClient();
  if (!client) throw new Error('Supabase가 아직 설정되지 않았습니다.');
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password
  });
  if (error) {
    if (/already registered/i.test(error.message)) {
      throw new Error('이미 가입된 이메일입니다. 로그인을 이용해 주세요.');
    }
    throw new Error(error.message);
  }
  currentSession = data.session || null;
  if (currentSession?.user) {
    await refreshSharedAccessStatus();
  }
  notifyAuthListeners();
  return { user: data.user, needsEmailConfirm: !data.session };
}

export async function signOutSupabase() {
  const client = await getSupabaseClient();
  if (!client) return;
  await client.auth.signOut();
  currentSession = null;
  currentAllowlist = null;
  notifyAuthListeners();
}

/* ========================================================================
 * Per-User Cloud Sync (user_study_data table)
 * ======================================================================== */
export async function pullSupabaseStudyData() {
  const client = await getSupabaseClient();
  if (!client || !currentSession?.user) {
    throw new Error('Supabase에 로그인되어 있지 않습니다.');
  }
  const { data, error } = await client
    .from('user_study_data')
    .select('payload, updated_at')
    .eq('user_id', currentSession.user.id)
    .maybeSingle();

  if (error) throw new Error(`Supabase 불러오기 오류: ${error.message}`);
  if (!data || !data.payload) return null;
  return { payload: data.payload, updatedAt: data.updated_at };
}

export async function pushSupabaseStudyData(payloadObj) {
  const client = await getSupabaseClient();
  if (!client || !currentSession?.user) {
    throw new Error('Supabase에 로그인되어 있지 않습니다.');
  }
  const now = new Date().toISOString();
  const { error } = await client.from('user_study_data').upsert(
    {
      user_id: currentSession.user.id,
      payload: payloadObj,
      updated_at: now
    },
    { onConflict: 'user_id' }
  );

  if (error) throw new Error(`Supabase 저장 오류: ${error.message}`);
  return { syncedAt: now };
}

/* ========================================================================
 * Shared Gemini Edge Function Proxy & Ephemeral Live Token
 * ======================================================================== */
async function callEdgeFunction(fnName, body = {}) {
  const client = await getSupabaseClient();
  if (!client) throw new Error('Supabase가 설정되지 않았습니다.');
  const { data: sessionData } = await client.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) {
    throw new Error('공유 AI 기능을 사용하려면 먼저 로그인해 주세요.');
  }

  const url = `${SUPABASE_URL.trim().replace(/\/$/, '')}/functions/v1/${fnName}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY.trim(),
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });

  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const msg = parsed?.error?.message || `공유 AI 서버 오류 (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = parsed?.error?.code || '';
    throw err;
  }
  return parsed;
}

export async function invokeGeminiProxy(body) {
  return callEdgeFunction('gemini-proxy', body);
}

export async function requestLiveEphemeralToken() {
  return callEdgeFunction('gemini-live-token', {});
}

/* ========================================================================
 * Invite-Only Access Control & In-App Admin Approval
 * ======================================================================== */
const ADMIN_EMAILS = new Set(['agasu4514@gmail.com']);

export function isCurrentUserAdmin() {
  const email = (currentSession?.user?.email || '').trim().toLowerCase();
  return Boolean(email && ADMIN_EMAILS.has(email));
}

async function callPublicEdgeFunction(fnName, body = {}) {
  if (!isSupabaseConfigured()) throw new Error('Supabase가 설정되지 않았습니다.');
  const url = `${SUPABASE_URL.trim().replace(/\/$/, '')}/functions/v1/${fnName}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY.trim()
    },
    body: JSON.stringify(body)
  });
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    throw new Error(parsed?.error?.message || `요청 처리 실패 (${res.status})`);
  }
  return parsed;
}

export async function checkSignupAllowed(email) {
  return callPublicEdgeFunction('access-control', { action: 'check_signup', email });
}

export async function submitAccessRequest({ email, displayName = '', note = '' }) {
  return callPublicEdgeFunction('access-control', {
    action: 'submit_request',
    email,
    displayName,
    note
  });
}

export async function fetchAdminAccessSummary() {
  return callEdgeFunction('access-control', { action: 'admin_summary' });
}

export async function adminApproveMember({ email, displayName = '' }) {
  return callEdgeFunction('access-control', {
    action: 'admin_approve',
    email,
    displayName
  });
}

export async function adminRejectRequest(email) {
  return callEdgeFunction('access-control', { action: 'admin_reject', email });
}

export async function adminToggleMember(email, enabled) {
  return callEdgeFunction('access-control', { action: 'admin_toggle_member', email, enabled });
}

export async function updateMyDisplayName(displayName) {
  const res = await callEdgeFunction('access-control', { action: 'update_my_profile', displayName });
  await refreshSharedAccessStatus();
  notifyAuthListeners();
  return res;
}

export async function adminRenameMember(email, displayName) {
  const res = await callEdgeFunction('access-control', { action: 'admin_rename_member', email, displayName });
  await refreshSharedAccessStatus();
  notifyAuthListeners();
  return res;
}

/* ========================================================================
 * Study Club Attendance, Ranking & Daily Peer Cheers
 * ======================================================================== */
export async function fetchStudyClubBoard() {
  return callEdgeFunction('study-board', { action: 'get_board' });
}

export async function toggleStudyCheer(targetUserId) {
  return callEdgeFunction('study-board', { action: 'toggle_cheer', targetUserId });
}
