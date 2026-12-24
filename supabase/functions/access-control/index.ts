// Supabase Edge Function: access-control
// Handles invite-only signup verification, in-app access requests, and admin approval/member management.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const ADMIN_EMAILS = new Set(['agasu4514@gmail.com']);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
  });
}

function normalizeEmail(raw: unknown) {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: { message: 'Method not allowed' } }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: { message: '서버 환경변수가 설정되지 않았습니다.' } }, 500);
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '');

    // 1. Public: Check if an email is pre-approved for signup
    if (action === 'check_signup') {
      const email = normalizeEmail(body?.email);
      if (!isValidEmail(email)) {
        return jsonResponse({ error: { message: '올바른 이메일 주소를 입력해 주세요.' } }, 400);
      }

      const { data: allowRow } = await adminClient
        .from('allowed_users')
        .select('email, enabled')
        .eq('email', email)
        .maybeSingle();

      if (allowRow && allowRow.enabled) {
        return jsonResponse({ allowed: true });
      }

      const { data: reqRow } = await adminClient
        .from('access_requests')
        .select('status, created_at')
        .eq('email', email)
        .maybeSingle();

      return jsonResponse({
        allowed: false,
        requestStatus: reqRow?.status || null
      });
    }

    // 2. Public: Submit an in-app signup/invite request
    if (action === 'submit_request') {
      const email = normalizeEmail(body?.email);
      const displayName = String(body?.displayName || '').trim().slice(0, 40);
      const note = String(body?.note || '').trim().slice(0, 160);

      if (!isValidEmail(email)) {
        return jsonResponse({ error: { message: '올바른 이메일 주소를 입력해 주세요.' } }, 400);
      }

      const { data: allowRow } = await adminClient
        .from('allowed_users')
        .select('email, enabled')
        .eq('email', email)
        .maybeSingle();

      if (allowRow && allowRow.enabled) {
        return jsonResponse({ ok: true, alreadyAllowed: true });
      }

      // Anti-spam guard: cap total pending requests at 50
      const { count } = await adminClient
        .from('access_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending');

      if ((count || 0) >= 50) {
        return jsonResponse({ error: { message: '현재 대기 중인 요청이 많습니다. 관리자에게 직접 연락해 주세요.' } }, 429);
      }

      const { error: upsertErr } = await adminClient.from('access_requests').upsert(
        {
          email,
          display_name: displayName || email.split('@')[0],
          note,
          status: 'pending',
          created_at: new Date().toISOString(),
          reviewed_at: null
        },
        { onConflict: 'email' }
      );

      if (upsertErr) {
        console.error('submit_request upsert error:', upsertErr);
        return jsonResponse({ error: { message: '가입 요청 저장 중 오류가 발생했습니다.' } }, 500);
      }

      return jsonResponse({ ok: true, status: 'pending' });
    }

    // 3. Admin-only actions — strictly verify Supabase Auth JWT + ADMIN_EMAILS
    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: { message: '관리자 로그인이 필요합니다.' } }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user?.email) {
      return jsonResponse({ error: { message: '로그인 세션이 유효하지 않습니다.' } }, 401);
    }

    const callerEmail = normalizeEmail(userData.user.email);

    // 3A. Self-service: any allowed member can update their own display_name
    if (action === 'update_my_profile') {
      const displayName = String(body?.displayName || '').trim().slice(0, 24);
      if (displayName.length < 1) {
        return jsonResponse({ error: { message: '닉네임을 1자 이상 입력해 주세요.' } }, 400);
      }
      const { data: updated, error: updErr } = await adminClient
        .from('allowed_users')
        .update({ display_name: displayName })
        .eq('email', callerEmail)
        .select('email, display_name')
        .maybeSingle();

      if (updErr) {
        return jsonResponse({ error: { message: `닉네임 변경 실패: ${updErr.message}` } }, 500);
      }
      if (!updated) {
        return jsonResponse({ error: { message: '등록된 멤버만 닉네임을 변경할 수 있습니다.' } }, 403);
      }
      return jsonResponse({ ok: true, displayName: updated.display_name });
    }

    // 3B. Admin-only actions
    if (!ADMIN_EMAILS.has(callerEmail)) {
      return jsonResponse({ error: { message: '관리자 권한이 없습니다.' } }, 403);
    }

    if (action === 'admin_rename_member') {
      const email = normalizeEmail(body?.email);
      const displayName = String(body?.displayName || '').trim().slice(0, 24);
      if (!isValidEmail(email) || displayName.length < 1) {
        return jsonResponse({ error: { message: '올바른 이메일과 닉네임을 입력해 주세요.' } }, 400);
      }
      const { error: updErr } = await adminClient
        .from('allowed_users')
        .update({ display_name: displayName })
        .eq('email', email);
      if (updErr) {
        return jsonResponse({ error: { message: `이름 변경 실패: ${updErr.message}` } }, 500);
      }
      return jsonResponse({ ok: true, email, displayName });
    }

    if (action === 'admin_summary') {
      const [{ data: pendingRequests }, { data: members }] = await Promise.all([
        adminClient
          .from('access_requests')
          .select('id, email, display_name, note, status, created_at')
          .eq('status', 'pending')
          .order('created_at', { ascending: false }),
        adminClient
          .from('allowed_users')
          .select('email, display_name, daily_text_limit, daily_stt_limit, daily_tts_limit, daily_live_limit, enabled, created_at')
          .order('created_at', { ascending: true })
      ]);

      return jsonResponse({
        isAdmin: true,
        pendingRequests: pendingRequests || [],
        members: members || []
      });
    }

    if (action === 'admin_approve') {
      const email = normalizeEmail(body?.email);
      if (!isValidEmail(email)) {
        return jsonResponse({ error: { message: '올바른 이메일을 입력해 주세요.' } }, 400);
      }
      const displayName = String(body?.displayName || email.split('@')[0]).trim().slice(0, 40);
      const dailyTextLimit = Math.max(10, Math.min(500, Number(body?.dailyTextLimit) || 80));
      const dailySttLimit = Math.max(5, Math.min(300, Number(body?.dailySttLimit) || 40));
      const dailyTtsLimit = Math.max(5, Math.min(300, Number(body?.dailyTtsLimit) || 30));
      const dailyLiveLimit = Math.max(1, Math.min(50, Number(body?.dailyLiveLimit) || 5));

      const { error: allowErr } = await adminClient.from('allowed_users').upsert(
        {
          email,
          display_name: displayName,
          daily_text_limit: dailyTextLimit,
          daily_stt_limit: dailySttLimit,
          daily_tts_limit: dailyTtsLimit,
          daily_live_limit: dailyLiveLimit,
          enabled: true
        },
        { onConflict: 'email' }
      );
      if (allowErr) {
        return jsonResponse({ error: { message: `멤버 승인 실패: ${allowErr.message}` } }, 500);
      }

      await adminClient
        .from('access_requests')
        .update({ status: 'approved', reviewed_at: new Date().toISOString() })
        .eq('email', email);

      return jsonResponse({ ok: true, email });
    }

    if (action === 'admin_reject') {
      const email = normalizeEmail(body?.email);
      if (!isValidEmail(email)) {
        return jsonResponse({ error: { message: '올바른 이메일을 입력해 주세요.' } }, 400);
      }
      await adminClient
        .from('access_requests')
        .update({ status: 'rejected', reviewed_at: new Date().toISOString() })
        .eq('email', email);

      return jsonResponse({ ok: true, email });
    }

    if (action === 'admin_toggle_member') {
      const email = normalizeEmail(body?.email);
      const enabled = Boolean(body?.enabled);
      if (!isValidEmail(email)) {
        return jsonResponse({ error: { message: '올바른 이메일을 입력해 주세요.' } }, 400);
      }
      if (ADMIN_EMAILS.has(email) && !enabled) {
        return jsonResponse({ error: { message: '관리자 본인 계정은 비활성화할 수 없습니다.' } }, 400);
      }
      const { error: updErr } = await adminClient
        .from('allowed_users')
        .update({ enabled })
        .eq('email', email);
      if (updErr) {
        return jsonResponse({ error: { message: `상태 변경 실패: ${updErr.message}` } }, 500);
      }
      return jsonResponse({ ok: true, email, enabled });
    }

    return jsonResponse({ error: { message: 'Unknown action' } }, 400);
  } catch (err) {
    console.error('access-control fatal error:', err);
    return jsonResponse({ error: { message: err instanceof Error ? err.message : 'Internal error' } }, 500);
  }
});
