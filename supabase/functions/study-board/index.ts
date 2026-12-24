// Supabase Edge Function: study-board
// Privacy-safe Study Club Attendance, Weekly/Cumulative Ranking & Daily Peer Cheers.
// Only accessible to authenticated members in public.allowed_users (enabled = true).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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

function getKstTodayISO() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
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

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: { message: '로그인이 필요합니다.' } }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user?.email) {
      return jsonResponse({ error: { message: '로그인 세션이 만료되었습니다.' } }, 401);
    }

    const viewer = userData.user;
    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // Ensure caller is an active member
    const { data: allowRow } = await adminClient
      .from('allowed_users')
      .select('email, enabled')
      .eq('email', viewer.email.trim().toLowerCase())
      .maybeSingle();

    if (!allowRow || !allowRow.enabled) {
      return jsonResponse({ error: { message: '승인된 스터디 멤버만 보드를 볼 수 있습니다.' } }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'get_board');

    if (action === 'get_board') {
      const { data, error } = await adminClient.rpc('get_study_club_board', {
        p_viewer_id: viewer.id
      });
      if (error) {
        console.error('get_study_club_board error:', error);
        return jsonResponse({ error: { message: '스터디 보드를 불러오지 못했습니다.' } }, 500);
      }
      return jsonResponse(data);
    }

    if (action === 'toggle_cheer') {
      const targetUserId = String(body?.targetUserId || '').trim();
      if (!targetUserId) {
        return jsonResponse({ error: { message: '응원할 멤버를 선택해 주세요.' } }, 400);
      }
      if (targetUserId === viewer.id) {
        return jsonResponse({ error: { message: '본인 말고 스터디 동료에게 응원을 보내보세요!' } }, 400);
      }

      const todayKst = getKstTodayISO();
      const { data: existing } = await adminClient
        .from('study_cheers')
        .select('id')
        .eq('from_user_id', viewer.id)
        .eq('to_user_id', targetUserId)
        .eq('cheer_date', todayKst)
        .maybeSingle();

      let cheered = false;
      if (existing?.id) {
        await adminClient.from('study_cheers').delete().eq('id', existing.id);
        cheered = false;
      } else {
        const { error: insErr } = await adminClient.from('study_cheers').insert({
          from_user_id: viewer.id,
          to_user_id: targetUserId,
          cheer_date: todayKst
        });
        if (insErr) {
          return jsonResponse({ error: { message: '응원 저장 중 오류가 발생했습니다.' } }, 500);
        }
        cheered = true;
      }

      const { data: board } = await adminClient.rpc('get_study_club_board', {
        p_viewer_id: viewer.id
      });
      return jsonResponse({ ok: true, cheered, board });
    }

    return jsonResponse({ error: { message: 'Unknown action' } }, 400);
  } catch (err) {
    console.error('study-board fatal error:', err);
    return jsonResponse({ error: { message: err instanceof Error ? err.message : 'Internal error' } }, 500);
  }
});
