// Supabase Edge Function: gemini-proxy
// Securely proxies Gemini REST Interactions (text grading/chat, STT, TTS)
// using the owner's server-only GEMINI_API_KEY, with allowlist + daily quota + smart model tiering.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1/interactions';
const INTERACTIONS_BETA_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

// Smart cost-efficient model routing by task
const TEXT_MODEL_CHAINS: Record<string, string[]> = {
  // High-frequency / lightweight tasks -> fast & cost-efficient flash-lite
  drill_single: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  turn_chat: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  wrapup_notes: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  ping: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],

  // High-value holistic evaluation tasks -> high-precision hydrogen with automatic lite fallback
  drill_batch: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  monologue_grade: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  live_report: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
  });
}

async function callUpstream(url: string, apiKey: string, payload: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(payload)
  });
  let data: Record<string, unknown> | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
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

    // 1. Authenticate caller via Supabase JWT
    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: { message: '로그인이 필요합니다.' } }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: { message: '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.' } }, 401);
    }

    const user = userData.user;
    const body = await req.json();
    const kind = String(body?.kind || 'text'); // 'text' | 'stt' | 'tts'
    if (!['text', 'stt', 'tts'].includes(kind)) {
      return jsonResponse({ error: { message: 'Invalid kind' } }, 400);
    }

    // 2. Check allowlist & atomic daily quota via service_role RPC
    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: quota, error: quotaErr } = await adminClient.rpc('check_and_increment_usage', {
      p_user_id: user.id,
      p_email: user.email || '',
      p_kind: kind
    });

    if (quotaErr) {
      console.error('Quota RPC error:', quotaErr);
      return jsonResponse({ error: { message: '사용량 확인 중 오류가 발생했습니다.' } }, 500);
    }
    if (!quota?.allowed) {
      const code = quota?.code === 'QUOTA_EXCEEDED' ? 429 : 403;
      return jsonResponse({ error: { message: quota?.reason || '권한이 없습니다.', code: quota?.code } }, code);
    }

    // 3. Route by kind with smart cost-efficient models + automatic fallback
    if (kind === 'text') {
      const task = String(body?.task || 'drill_single');
      const chain = TEXT_MODEL_CHAINS[task] || TEXT_MODEL_CHAINS.drill_single;
      const systemInstruction = typeof body?.systemInstruction === 'string' ? body.systemInstruction : '';
      const input = body?.input;
      const temperature = typeof body?.temperature === 'number' ? body.temperature : 0.4;
      const store = Boolean(body?.store);
      const previousInteractionId = body?.previousInteractionId || null;

      let lastRes: { ok: boolean; status: number; data: Record<string, unknown> | null } = {
        ok: false,
        status: 500,
        data: null
      };
      let usedModel = chain[0];

      for (let i = 0; i < chain.length; i++) {
        const targetModel = chain[i];
        const payload: Record<string, unknown> = {
          model: targetModel,
          input,
          store,
          generation_config: { temperature }
        };
        if (systemInstruction) payload.system_instruction = systemInstruction;
        if (previousInteractionId && i === 0) payload.previous_interaction_id = previousInteractionId;

        const res = await callUpstream(INTERACTIONS_URL, geminiApiKey, payload);
        lastRes = res;
        if (res.ok) {
          usedModel = targetModel;
          return jsonResponse({ data: res.data, model: usedModel, quota });
        }
        if (res.status !== 429 && res.status !== 503 && res.status !== 500) break;
        await new Promise((r) => setTimeout(r, res.status === 429 ? 1100 : 700));
      }

      return jsonResponse(
        { error: lastRes.data?.error || { message: `Gemini 호출 실패 (${lastRes.status})` } },
        lastRes.status || 502
      );
    }

    if (kind === 'stt') {
      const wavBase64 = String(body?.wavBase64 || '');
      if (!wavBase64) return jsonResponse({ error: { message: 'wavBase64 is required' } }, 400);
      const customVocabulary = Array.isArray(body?.customVocabulary) ? body.customVocabulary.slice(0, 80) : [];
      const languageCodes = Array.isArray(body?.languageCodes) && body.languageCodes.length ? body.languageCodes : ['en-US'];

      const sttModels = ['gemini-transcribe-1', 'gemini-3.5-transcribe'];
      let lastRes: { ok: boolean; status: number; data: Record<string, unknown> | null } = {
        ok: false,
        status: 500,
        data: null
      };

      for (const m of sttModels) {
        const payload = {
          model: m,
          store: false,
          input: [{ type: 'audio', data: wavBase64, mime_type: 'audio/wav' }],
          generation_config: {
            transcription_config: {
              language_codes: languageCodes,
              ...(customVocabulary.length ? { custom_vocabulary: customVocabulary } : {})
            }
          }
        };
        const res = await callUpstream(INTERACTIONS_BETA_URL, geminiApiKey, payload);
        lastRes = res;
        if (res.ok) {
          return jsonResponse({ data: res.data, model: m, quota });
        }
        if (![429, 503, 404, 400].includes(res.status)) break;
      }

      // Final high-RPM multimodal fallback
      const vocabHint = customVocabulary.length
        ? ` Helpful context phrases (only if spoken): ${customVocabulary.slice(0, 15).join(', ')}.`
        : '';
      const fbRes = await callUpstream(INTERACTIONS_BETA_URL, geminiApiKey, {
        model: 'gemini-3.5-flash-lite',
        store: false,
        input: [
          {
            type: 'text',
            text: `Transcribe the spoken English in this audio accurately and verbatim. Output ONLY the plain English transcript with no quotes or commentary.${vocabHint}`
          },
          { type: 'audio', data: wavBase64, mime_type: 'audio/wav' }
        ],
        generation_config: { temperature: 0 }
      });
      if (fbRes.ok) {
        return jsonResponse({ data: fbRes.data, model: 'gemini-3.5-flash-lite', quota });
      }
      return jsonResponse(
        { error: lastRes.data?.error || { message: `STT 호출 실패 (${lastRes.status})` } },
        lastRes.status || 502
      );
    }

    // kind === 'tts'
    const text = String(body?.text || '').trim();
    if (!text) return jsonResponse({ error: { message: 'text is required' } }, 400);
    const voice = String(body?.voice || 'Aoede');
    const accent = body?.accent === 'en-GB' ? 'en-GB' : 'en-US';
    const styleDesc =
      accent === 'en-GB'
        ? 'natural conversational British English (UK) accent, clear and warm pronunciation'
        : 'natural conversational American English (US) accent, clear and warm pronunciation';

    const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
    let lastTts: { ok: boolean; status: number; data: Record<string, unknown> | null } = {
      ok: false,
      status: 500,
      data: null
    };

    for (const m of ttsModels) {
      const payload = {
        model: m,
        store: false,
        input: [
          {
            type: 'user_input',
            content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: styleDesc }] }]
          }
        ],
        response_format: { type: 'audio', mime_type: 'audio/wav', sample_rate: 24000 },
        generation_config: { speech_config: [{ voice, language: accent }] }
      };
      const res = await callUpstream(INTERACTIONS_BETA_URL, geminiApiKey, payload);
      lastTts = res;
      if (res.ok) {
        return jsonResponse({ data: res.data, model: m, quota });
      }
      if (res.status !== 503 && res.status !== 404) break;
    }

    return jsonResponse(
      { error: lastTts.data?.error || { message: `TTS 호출 실패 (${lastTts.status})` } },
      lastTts.status || 502
    );
  } catch (err) {
    console.error('gemini-proxy fatal error:', err);
    return jsonResponse({ error: { message: err instanceof Error ? err.message : 'Internal error' } }, 500);
  }
});
