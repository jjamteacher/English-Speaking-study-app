// Supabase Edge Function: gemini-live-token
// Issues a short-lived, single-use Gemini Live Ephemeral Token (POST /v1beta/auth_tokens)
// for allowlisted authenticated users so Step 4 Realtime Live works WITHOUT exposing GEMINI_API_KEY.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const AUTH_TOKENS_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: { message: 'Method not allowed' } }, 405);
  }

  try {
    const geminiApiKey = Deno.env.get('GEMINI_API_KEY') || '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';

    if (!geminiApiKey || !supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: { message: '서버 환경변수(GEMINI_API_KEY 등)가 설정되지 않았습니다.' } }, 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: { message: '실시간 Live를 사용하려면 먼저 로그인해 주세요.' } }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: { message: '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.' } }, 401);
    }

    const user = userData.user;
    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: quota, error: quotaErr } = await adminClient.rpc('check_and_increment_usage', {
      p_user_id: user.id,
      p_email: user.email || '',
      p_kind: 'live'
    });

    if (quotaErr) {
      console.error('Live quota RPC error:', quotaErr);
      return jsonResponse({ error: { message: '세션 한도 확인 중 오류가 발생했습니다.' } }, 500);
    }
    if (!quota?.allowed) {
      const code = quota?.code === 'QUOTA_EXCEEDED' ? 429 : 403;
      return jsonResponse({ error: { message: quota?.reason || '권한이 없습니다.', code: quota?.code } }, code);
    }

    const now = Date.now();
    const expireTime = new Date(now + 25 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();

    const tokenRes = await fetch(AUTH_TOKENS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiApiKey
      },
      body: JSON.stringify({
        uses: 1,
        expireTime,
        newSessionExpireTime
      })
    });

    let tokenData: Record<string, unknown> | null = null;
    try {
      tokenData = await tokenRes.json();
    } catch {
      tokenData = null;
    }

    if (!tokenRes.ok || !tokenData?.name) {
      return jsonResponse(
        { error: tokenData?.error || { message: `Live 임시 토큰 발급 실패 (${tokenRes.status})` } },
        tokenRes.status || 502
      );
    }

    return jsonResponse({
      token: String(tokenData.name),
      expireTime,
      quota
    });
  } catch (err) {
    console.error('gemini-live-token fatal error:', err);
    return jsonResponse({ error: { message: err instanceof Error ? err.message : 'Internal error' } }, 500);
  }
});
