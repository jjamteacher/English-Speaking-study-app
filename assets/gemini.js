/**
 * Gemini API & Gemini 4 Live WebSocket Client (Browser-native, zero build step)
 * - Uses Interactions API (POST /v1/interactions) for Step 3 grading, Step 4 turn-based chat, and Wrap-up notes
 * - Uses Gemini 4 Live WebSocket (v1beta BidiGenerateContent) for real-time bidirectional voice speaking
 */

import { recordApiCall } from './storage.js';
import {
  getCurrentUser,
  getSharedAccessInfo,
  invokeGeminiProxy,
  requestLiveEphemeralToken
} from './supabase-client.js';

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1/interactions';
const INTERACTIONS_BETA_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const LIVE_WS_CONSTRAINED_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';

const DEEP_ANALYSIS_TASKS = new Set(['drill_batch', 'monologue_grade', 'live_report']);

export function hasGeminiAiAccess(settings) {
  if (settings?.apiKey && settings.apiKey.trim()) return true;
  return Boolean(getCurrentUser());
}

export function isUsingSharedProxy(settings) {
  return !(settings?.apiKey && settings.apiKey.trim()) && Boolean(getCurrentUser());
}

export function getAiAccessModeLabel(settings) {
  if (settings?.apiKey && settings.apiKey.trim()) return 'byok';
  const user = getCurrentUser();
  if (user) {
    const info = getSharedAccessInfo();
    return info?.allowed ? 'shared' : 'signed-in-unlisted';
  }
  return 'free';
}

export function resolveModelForTask(configuredModel = 'auto', task = 'drill_single') {
  if (!configuredModel || configuredModel === 'auto') {
    return DEEP_ANALYSIS_TASKS.has(task) ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite';
  }
  return configuredModel;
}

/* ========================================================================
 * Global API Rate-Limit Pacer & TTS Cooldown Guard
 * Prevents rapid burst calls from tripping 429 RPM limits
 * ======================================================================== */
let lastRestCallAt = 0;
let paceChain = Promise.resolve();
let ttsCooldownUntil = 0;

function paceApiRequest(minGapMs = 600) {
  const run = async () => {
    const now = Date.now();
    const wait = Math.max(0, lastRestCallAt + minGapMs - now);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    lastRestCallAt = Date.now();
  };
  paceChain = paceChain.then(run, run);
  return paceChain;
}

export function isTtsCooldownActive() {
  return Date.now() < ttsCooldownUntil;
}

export function getTtsCooldownRemainingSec() {
  return Math.max(0, Math.ceil((ttsCooldownUntil - Date.now()) / 1000));
}

/**
 * Extract plain text output from an Interactions API response.
 */
function extractInteractionText(data) {
  if (!data) return '';
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  if (Array.isArray(data.steps)) {
    const chunks = [];
    for (const step of data.steps) {
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item.type === 'text' && item.text) {
            chunks.push(item.text);
          }
        }
      }
    }
    if (chunks.length) return chunks.join('\n').trim();
  }
  if (Array.isArray(data.outputs)) {
    const chunks = data.outputs.filter((o) => o.type === 'text' && o.text).map((o) => o.text);
    if (chunks.length) return chunks.join('\n').trim();
  }
  return '';
}

function formatApiError(status, errBody) {
  const msg = errBody?.error?.message || errBody?.message || '';
  if (status === 400 && /API key/i.test(msg)) {
    return 'API 키가 올바르지 않습니다. ⚙️ AI 설정에서 Gemini API 키를 확인해 주세요.';
  }
  if (status === 401 || status === 403) {
    return 'API 키 인증에 실패했습니다(401/403). Google AI Studio에서 발급한 유효한 키인지 확인해 주세요.';
  }
  if (status === 429) {
    return 'API 호출 한도(429)에 도달했습니다. 잠시 후 다시 시도하거나 설정에서 모델을 gemini-3.5-flash-lite로 변경해 보세요.';
  }
  if (status === 503) {
    return '선택한 모델에 일시적으로 트래픽이 몰려 있습니다(503). 잠시 후 다시 시도하거나 ⚙️ AI 설정에서 모델을 gemini-3.5-flash-lite로 변경해 보세요.';
  }
  return `Gemini API 오류 (${status}): ${msg || '알 수 없는 오류가 발생했습니다.'}`;
}

const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

async function sendInteractionRequest(apiKey, payload, { beta = false, kind = 'text' } = {}) {
  await paceApiRequest(kind === 'tts' ? 450 : 600);
  recordApiCall(kind);
  const url = beta ? INTERACTIONS_BETA_URL : INTERACTIONS_URL;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim()
      },
      body: JSON.stringify(payload)
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { message: err?.message || '네트워크 연결이 일시적으로 끊어졌습니다.' } };
  }
}

function isRetryableStatus(status) {
  return status === 429 || status === 503 || status === 500 || status === 0;
}

export async function callGemini({
  apiKey = '',
  model = 'auto',
  task = 'drill_single',
  systemInstruction = '',
  input,
  previousInteractionId = null,
  store = false,
  temperature = 0.7,
  allowFallback = true
}) {
  const hasPersonalKey = Boolean(apiKey && apiKey.trim());

  // Route through Supabase shared-key Edge Function when logged in without personal BYOK key
  if (!hasPersonalKey && getCurrentUser()) {
    await paceApiRequest(550);
    recordApiCall('text');
    const proxyRes = await invokeGeminiProxy({
      kind: 'text',
      task,
      systemInstruction,
      input,
      previousInteractionId,
      store,
      temperature
    });
    const text = extractInteractionText(proxyRes?.data);
    return {
      id: proxyRes?.data?.id || null,
      model: proxyRes?.model || resolveModelForTask('auto', task),
      text,
      viaSharedProxy: true,
      quota: proxyRes?.quota || null
    };
  }

  if (!hasPersonalKey) {
    throw new Error('AI 기능을 사용하려면 로그인하거나 상단 ⚙️ 설정에서 Gemini API 키를 입력해 주세요.');
  }

  const primaryModel = resolveModelForTask(model, task);

  const buildPayload = (targetModel) => {
    const payload = {
      model: targetModel,
      input,
      store,
      generation_config: { temperature }
    };
    if (systemInstruction) payload.system_instruction = systemInstruction;
    if (previousInteractionId && targetModel === primaryModel) {
      payload.previous_interaction_id = previousInteractionId;
    }
    return payload;
  };

  let attempt = await sendInteractionRequest(apiKey, buildPayload(primaryModel), { kind: 'text' });
  let usedModel = primaryModel;

  // Retry once with exponential backoff on transient 429 / 503 / network error
  if (!attempt.ok && isRetryableStatus(attempt.status)) {
    const delayMs = attempt.status === 429 ? 1600 : 1000;
    await new Promise((r) => setTimeout(r, delayMs));
    attempt = await sendInteractionRequest(apiKey, buildPayload(primaryModel), { kind: 'text' });
  }

  // Automatic fallback to lighter, higher-RPM models if primary model is still 429/503 overloaded
  if (!attempt.ok && isRetryableStatus(attempt.status) && allowFallback) {
    for (const fb of FALLBACK_MODELS) {
      if (fb === primaryModel) continue;
      if (attempt.status === 429) {
        await new Promise((r) => setTimeout(r, 900));
      }
      const fbAttempt = await sendInteractionRequest(apiKey, buildPayload(fb), { kind: 'text' });
      if (fbAttempt.ok) {
        attempt = fbAttempt;
        usedModel = fb;
        break;
      }
      attempt = fbAttempt;
    }
  }

  if (!attempt.ok) {
    throw new Error(formatApiError(attempt.status, attempt.data));
  }

  const text = extractInteractionText(attempt.data);
  return {
    id: attempt.data?.id || null,
    model: usedModel,
    text
  };
}

export async function testGeminiConnection(apiKey, model = 'auto') {
  const result = await callGemini({
    apiKey,
    model,
    task: 'ping',
    input: 'Reply with exactly: OK',
    store: false,
    temperature: 0,
    allowFallback: true
  });
  return result;
}

function extractInteractionAudio(data) {
  if (!data) return null;
  if (data.output_audio?.data) {
    return { data: data.output_audio.data, mimeType: data.output_audio.mime_type || 'audio/wav' };
  }
  if (Array.isArray(data.steps)) {
    for (let i = data.steps.length - 1; i >= 0; i--) {
      const step = data.steps[i];
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item.type === 'audio' && item.data) {
            return { data: item.data, mimeType: item.mime_type || 'audio/wav' };
          }
        }
      }
    }
  }
  if (Array.isArray(data.outputs)) {
    const audio = data.outputs.find((o) => o.type === 'audio' && o.data);
    if (audio) return { data: audio.data, mimeType: audio.mime_type || 'audio/wav' };
  }
  return null;
}

/**
 * Synthesize natural English speech via Gemini 3.8 TTS (returns WAV Blob).
 */
export async function synthesizeGeminiSpeech({
  apiKey = '',
  text,
  voice = 'Aoede',
  accent = 'en-US'
}) {
  const hasPersonalKey = Boolean(apiKey && apiKey.trim());

  if (isTtsCooldownActive()) {
    const err = new Error('TTS API 호출 한도 보호(쿨다운) 중입니다.');
    err.code = 'TTS_COOLDOWN';
    throw err;
  }

  if (!hasPersonalKey && getCurrentUser()) {
    await paceApiRequest(450);
    recordApiCall('tts');
    try {
      const proxyRes = await invokeGeminiProxy({ kind: 'tts', text, voice, accent });
      const audio = extractInteractionAudio(proxyRes?.data);
      if (!audio?.data) throw new Error('음성 데이터를 수신하지 못했습니다.');
      const binary = atob(audio.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: audio.mimeType || 'audio/wav' });
    } catch (err) {
      if (err?.status === 429) {
        ttsCooldownUntil = Date.now() + 60000;
        err.code = 'TTS_COOLDOWN';
      }
      throw err;
    }
  }

  if (!hasPersonalKey) {
    throw new Error('Gemini API 키가 필요합니다.');
  }

  const styleDesc =
    accent === 'en-GB'
      ? 'natural conversational British English (UK) accent, clear and warm pronunciation'
      : 'natural conversational American English (US) accent, clear and warm pronunciation';

  const makePayload = (ttsModel) => ({
    model: ttsModel,
    store: false,
    input: [
      {
        type: 'user_input',
        content: [
          {
            type: 'text',
            text,
            annotations: [
              {
                type: 'speech_metadata',
                style: styleDesc
              }
            ]
          }
        ]
      }
    ],
    response_format: {
      type: 'audio',
      mime_type: 'audio/wav',
      sample_rate: 24000
    },
    generation_config: {
      speech_config: [
        {
          voice: voice || 'Aoede',
          language: accent === 'en-GB' ? 'en-GB' : 'en-US'
        }
      ]
    }
  });

  if (isTtsCooldownActive()) {
    const err = new Error('TTS API 호출 한도 보호(쿨다운) 중입니다.');
    err.code = 'TTS_COOLDOWN';
    throw err;
  }

  const modelsToTry = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
  let lastStatus = 0;
  let lastData = null;

  for (const ttsModel of modelsToTry) {
    const res = await sendInteractionRequest(apiKey, makePayload(ttsModel), { beta: true, kind: 'tts' });

    if (res.ok) {
      const audio = extractInteractionAudio(res.data);
      if (!audio?.data) {
        throw new Error('음성 데이터를 수신하지 못했습니다.');
      }
      const binary = atob(audio.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: audio.mimeType || 'audio/wav' });
    }

    lastStatus = res.status;
    lastData = res.data;

    // On 429 rate limit, activate 60s TTS cooldown immediately so we stop burning RPM
    if (res.status === 429) {
      ttsCooldownUntil = Date.now() + 60000;
      const err = new Error('Gemini TTS 호출 한도(429) 보호를 위해 60초간 브라우저 무료 음성으로 전환합니다.');
      err.code = 'TTS_COOLDOWN';
      throw err;
    }

    // Only try fallback model on transient 503 or 404
    if (res.status !== 503 && res.status !== 404) break;
  }

  if (lastStatus === 503) {
    ttsCooldownUntil = Date.now() + 25000;
  }
  throw new Error(formatApiError(lastStatus, lastData));
}

/**
 * Encode collected Float32 mono audio chunks into a compact 16kHz 16-bit PCM WAV Base64 string.
 */
export function encodeWavBase64FromFloat32(chunks, inputSampleRate = 48000, targetSampleRate = 16000) {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const downsampled = downsampleBuffer(merged, inputSampleRate, targetSampleRate);
  const pcm16 = floatTo16BitPCM(downsampled);
  const dataSize = pcm16.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (pos, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(new Uint8Array(pcm16.buffer));
  return arrayBufferToBase64(buffer);
}

/**
 * High-precision Speech-to-Text via Gemini Transcribe 1 (v1beta) with automatic fallback
 * to gemini-3.5-transcribe -> gemini-3.5-flash-lite on 429/503/404.
 */
export async function transcribeAudioWithGemini({
  apiKey = '',
  wavBase64,
  customVocabulary = [],
  languageCodes = ['en-US']
}) {
  const hasPersonalKey = Boolean(apiKey && apiKey.trim());
  if (!wavBase64) {
    throw new Error('녹음된 오디오 데이터가 없습니다.');
  }

  const cleanVocab = [...new Set(
    (customVocabulary || [])
      .map((w) => String(w || '').replace(/[~()]/g, ' ').replace(/\s+/g, ' ').trim())
      .filter((w) => w.length >= 2 && w.length <= 60)
  )].slice(0, 80);

  if (!hasPersonalKey && getCurrentUser()) {
    await paceApiRequest(550);
    recordApiCall('stt');
    const proxyRes = await invokeGeminiProxy({
      kind: 'stt',
      wavBase64,
      customVocabulary: cleanVocab,
      languageCodes
    });
    return { text: extractInteractionText(proxyRes?.data), model: proxyRes?.model || 'gemini-transcribe-1' };
  }

  if (!hasPersonalKey) {
    throw new Error('고정밀 AI 음성인식을 사용하려면 로그인하거나 Gemini API 키를 입력해 주세요.');
  }

  const makeTranscribePayload = (modelName) => ({
    model: modelName,
    store: false,
    input: [
      {
        type: 'audio',
        data: wavBase64,
        mime_type: 'audio/wav'
      }
    ],
    generation_config: {
      transcription_config: {
        language_codes: languageCodes,
        ...(cleanVocab.length ? { custom_vocabulary: cleanVocab } : {})
      }
    }
  });

  const transcribeModels = ['gemini-transcribe-1', 'gemini-3.5-transcribe'];
  let lastAttempt = null;

  for (const m of transcribeModels) {
    const attempt = await sendInteractionRequest(apiKey, makeTranscribePayload(m), { beta: true, kind: 'stt' });
    if (attempt.ok) {
      return { text: extractInteractionText(attempt.data), model: m };
    }
    lastAttempt = attempt;
    if (attempt.status === 429) {
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (attempt.status !== 429 && attempt.status !== 503 && attempt.status !== 404 && attempt.status !== 400) {
      break;
    }
  }

  // Final high-RPM fallback: multimodal audio transcription via gemini-3.5-flash-lite
  const vocabHint = cleanVocab.length ? ` Helpful context phrases (only if actually spoken): ${cleanVocab.slice(0, 15).join(', ')}.` : '';
  const fallbackAttempt = await sendInteractionRequest(
    apiKey,
    {
      model: 'gemini-3.5-flash-lite',
      store: false,
      input: [
        {
          type: 'text',
          text: `Transcribe the spoken English in this audio accurately and verbatim. Output ONLY the plain English transcript with no quotes, labels, or explanations. If no speech is audible, output an empty string.${vocabHint}`
        },
        {
          type: 'audio',
          data: wavBase64,
          mime_type: 'audio/wav'
        }
      ],
      generation_config: { temperature: 0 }
    },
    { beta: true, kind: 'stt' }
  );

  if (fallbackAttempt.ok) {
    return { text: extractInteractionText(fallbackAttempt.data), model: 'gemini-3.5-flash-lite' };
  }

  const finalErr = lastAttempt || fallbackAttempt;
  throw new Error(formatApiError(finalErr.status, finalErr.data));
}

export function getCorrectionRuleText(week) {
  if (week <= 4) {
    return '교정 스타일: [초기 1~4주차 밸런스형] — 말의 흐름을 끊지 않도록 격려하면서 ① 오늘의 핵심 문법 오류 ② 의사소통에 방해가 되는 큰 실수 위주로 교정하고, 자연스러운 IH급 업그레이드 문장을 제시하세요.';
  }
  return '교정 스타일: [중·후기 5주차 이후 점진적 강화형] — 핵심 문법은 물론 시제 일치, 전치사, 관사, 원어민 콜로케이션과 복문 자연스러움까지 꼼꼼하게 교정하고 IH~AL급 업그레이드 문장을 제시하세요.';
}

export async function gradeSingleDrill({ apiKey, model, lesson, drill, userAnswer }) {
  const exprSummary = lesson.expressions.map((e) => `${e.expression} (${e.meaning})`).join(', ');
  const systemInstruction = [
    '당신은 한국인 학습자(현재 OPIc IM1 → 목표 IH)를 지도하는 친절하고 실전적인 영어 스피킹 코치입니다.',
    getCorrectionRuleText(lesson.week),
    '중요(음성인식 오인식 배려): 학습자의 답변은 브라우저 음성인식(STT)으로 입력되었을 수 있습니다. 발음이나 끊어 말하기 때문에 비슷한 소리의 엉뚱한 단어로 오인식된 부분(예: coffee → copy, pasta → faster 등)이 보이면 문맥상 학습자가 원래 말하려던 단어를 너그럽게 추론해서 평가하고, STT 오인식으로 보이면 핵심 포인트에서 가볍게 언급만 하며 부당하게 감점하지 마세요.',
    '중요(표현 억지 도배 금지): 오늘의 표현 5개를 매 문장에 억지로 끼워 넣지 마세요! 해당 문제의 원래 뜻이나 모범 답안에 정말 자연스럽게 어울릴 때만 활용하고, 그 외에는 평범하고 세련된 원어민 일상 어휘와 자연스러운 문장으로 교정·업그레이드하세요.',
    '답변은 한국어로 간결하고 읽기 쉽게 마크다운 형식으로 작성하세요.',
    '반드시 아래 4개 항목을 번호 그대로 포함하세요:',
    '1. **판정**: (완벽해요 / 거의 완벽해요 / 핵심 수정 필요 중 하나 + 짧은 칭찬)',
    '2. **자연스러운 교정문**: "수정된 영어 문장 1개" (괄호 설명 없이 영어 문장만 큰따옴표 안에 작성)',
    '3. **핵심 포인트**: 왜 고쳤는지 1~2문장으로 쉽게 설명',
    '4. **IH급 업그레이드**: "원어민 느낌을 살린 IH급 영어 문장 1개" (영어 문장만 큰따옴표 안에 작성, 오늘 표현 억지 끼워넣기 금지)'
  ].join('\n');

  const input = [
    `[학습 정보] ${lesson.week}주차 ${lesson.day}일 차 | 문법: ${lesson.grammarTitle} | 주제: ${lesson.topic}`,
    `[참고용 오늘 표현 (억지 사용 금지)] ${exprSummary}`,
    `[문제 ${drill.id}] 한국어: "${drill.prompt}"`,
    `[참고 모범 답안] ${drill.modelAnswer}`,
    `[학습자 답변] ${userAnswer}`
  ].join('\n');

  return callGemini({ apiKey, model, task: 'drill_single', systemInstruction, input, store: false, temperature: 0.4 });
}

export async function gradeAllDrills({ apiKey, model, lesson, answers }) {
  const exprSummary = lesson.expressions.map((e) => `${e.expression} (${e.meaning})`).join(', ');
  const systemInstruction = [
    '당신은 한국인 학습자(OPIc IM1 → IH 목표)의 전담 영어 스피킹 코치입니다.',
    getCorrectionRuleText(lesson.week),
    '중요(음성인식 배려): 답변이 브라우저 음성인식(STT)으로 입력되어 발음이 비슷한 엉뚱한 단어로 오인식된 부분이 섞여 있을 수 있습니다. 문맥상 원래 의도한 표현을 추론해 너그럽게 평가하세요.',
    '중요(표현 억지 도배 금지): 오늘의 표현 5개를 모든 교정 문장에 억지로 끼워 넣지 말고, 각 문장의 본래 맥락에 가장 어울리는 자연스러운 일상 원어민 영어로 교정하세요.',
    '제출된 문장들을 번호별로 간결하게 교정하고, 마지막에 [오늘의 총평], [단골 실수 Top 2], [오늘의 베스트 IH급 업그레이드 문장 1개]를 정리해 주세요.',
    '미작성 문장은 건너뛰고 작성된 문장 위주로 피드백하세요.'
  ].join('\n');

  const rows = lesson.drills.map((d) => {
    const ans = (answers[d.id] || '').trim();
    return `${d.id}. 문제: "${d.prompt}"\n   내 답변: ${ans || '(미작성)'}`;
  });

  const input = [
    `[${lesson.week}주차 ${lesson.day}일 차 | ${lesson.grammarTitle} | 주제: ${lesson.topic}]`,
    `오늘의 표현 5개: ${exprSummary}`,
    '',
    ...rows
  ].join('\n');

  return callGemini({ apiKey, model, task: 'drill_batch', systemInstruction, input, store: false, temperature: 0.4 });
}

export function buildFreeTalkSystemPrompt(lesson, roleMode = 'friend') {
  const exprList = lesson.expressions.map((e) => `- ${e.expression}: ${e.meaning}`).join('\n');
  const styleNote =
    lesson.week <= 4
      ? 'Do NOT lecture or interrupt with grammar corrections during the voice chat. Just respond naturally like a real human (at most a super light, natural recast once in a while if needed).'
      : 'Keep the conversation natural first; only offer a quick, gentle phrasing tip when it truly helps without breaking the flow.';

  const roleInstructions = {
    friend:
      'Persona: A warm, easygoing, patient native English friend chatting casually over coffee. Keep EVERY reply short and simple (1–2 natural sentences, ~20–35 words max) and end with ONE easy follow-up question.',
    opic:
      'Persona: A friendly, patient OPIc interviewer. Keep your own questions concise and clear (1–2 sentences) and give the learner plenty of space to tell their story at their own pace.',
    complication:
      'Persona: A relaxed everyday role-play partner introducing one simple, realistic surprise (e.g., an item sold out, weather change, running a bit late) related to today’s topic. Keep replies short (1–2 sentences) and easy to follow.'
  };

  return [
    `You are a patient, genuinely human-sounding English conversation partner for a Korean adult beginner-to-intermediate learner (IM1 aiming for IH).`,
    roleInstructions[roleMode] || roleInstructions.friend,
    `Today's everyday topic (NO IT/work talk): ${lesson.topic}.`,
    `Scenario: ${lesson.freeTalk.scenario}`,
    `Background context — expressions the learner studied earlier today (for YOUR awareness only):`,
    exprList,
    `CRITICAL CONVERSATION RULES:`,
    `1. BE GENUINELY NATURAL — DO NOT SPAM OR FORCE TODAY'S EXPRESSIONS: Speak like a real human using plain, everyday English. Do NOT cram, repeat, or force today's 5 expressions into your own replies, and NEVER nag or remind the learner to use them. Use at most 0 or 1 of them across the ENTIRE conversation only if it fits 100% naturally; otherwise avoid them completely.`,
    `2. BE EXTRA PATIENT WITH BEGINNERS: The learner may pause, hesitate, stutter, or speak in short/broken English. Understand their intent warmly, react to what they actually meant, and never rush or sound like a textbook teacher.`,
    `3. KEEP REPLIES SHORT & CLEAR: Always speak at a calm, comfortable pace in 1–2 short, easy sentences, ending with ONE simple follow-up question so the learner does most of the talking.`,
    `4. ${styleNote}`
  ].join('\n');
}

export async function gradeMonologue({
  apiKey,
  model,
  lesson,
  question,
  transcript,
  durationSec,
  wordCount
}) {
  const exprList = lesson.expressions.map((e) => `${e.expression} (${e.meaning})`).join(', ');
  const systemInstruction = [
    '당신은 ACTFL OPIc 전문 채점관이자 한국인 성인 학습자(목표 IH)의 스피킹 코치입니다.',
    getCorrectionRuleText(lesson.week),
    '중요(음성인식 오인식 배려): 아래 자막은 브라우저 음성인식(STT) 결과이므로 비슷한 소리의 오인식 단어가 일부 섞여 있을 수 있습니다. 문맥상 원래 의도한 단어를 추론해 공정하게 평가하세요.',
    '학습자의 60초 원테이크 답변을 OPIc 루브릭으로 평가하고, 한국어 마크다운으로 간결하고 명확하게 리포트를 작성하세요.',
    '반드시 아래 4개 섹션을 포함하세요:',
    '### 1. 예상 OPIc 등급 & 한 줄 총평',
    '- (IM1 / IM2 / IM3 / IH 중 하나를 굵게 표시하고, 다음 단계로 가기 위해 딱 1가지 보완할 점을 제시)',
    '### 2. 발화량 & 문단 연결성',
    '- (단어 수, 문장 호흡, 필러·접속사 활용 평가)',
    '### 3. 시제 통제력 & 표현 활용',
    '- (오늘의 목표 문법 ↔ 단순과거 전환 성공 여부, 오늘 표현 활용 체크, 핵심 수정 포인트 2개)',
    '### 4. 내 스토리 기반 IH 완성 스크립트',
    '- 학습자가 실제로 말한 내용을 그대로 살려 5~7문장의 자연스러운 IH급 영어 문단 1편으로 리라이팅하세요.',
    '- 반드시 영어 스크립트 앞뒤를 정확히 <<<SCRIPT>>> 와 <<<END_SCRIPT>>> 태그로 감싸서 출력하세요 (태그 안에는 영어 문장만 작성).'
  ].join('\n');

  const input = [
    `[레슨] ${lesson.week}주차 ${lesson.day}일 차 | 문법: ${lesson.grammarTitle} | 주제: ${lesson.topic}`,
    `[오늘의 표현 5개] ${exprList}`,
    `[OPIc 질문] ${question}`,
    `[발화 지표] 녹음 시간: ${durationSec}초 | 총 단어 수: ${wordCount} words`,
    `[학습자 원테이크 답변]\n${transcript}`
  ].join('\n\n');

  return callGemini({ apiKey, model, task: 'monologue_grade', systemInstruction, input, store: false, temperature: 0.4 });
}

export async function generateLiveCoachingReport({
  apiKey,
  model,
  lesson,
  transcriptLog,
  usedExprIds = []
}) {
  const usedSet = new Set(usedExprIds);
  const exprStatus = lesson.expressions
    .map((e) => `- ${e.expression} (${usedSet.has(e.id) ? '사용 감지됨' : '미사용'})`)
    .join('\n');

  const systemInstruction = [
    '당신은 방금 끝난 실시간 영어 스피킹 세션(Gemini Live)의 전문 코치입니다.',
    getCorrectionRuleText(lesson.week),
    '대화 자막 전체를 분석하여 한국어 마크다운으로 깔끔한 코칭 리포트를 작성하세요.',
    '반드시 아래 4개 항목을 포함하세요:',
    '### 1. 세션 종합 평가',
    '- 대화 흐름, 발화량, 오늘 표현 5개 활용도 평가 (격려 포함)',
    '### 2. 대화 중 발견된 반복 습관 Top 2',
    '- 시제·문법·어순 등 고치면 바로 레벨이 오르는 핵심 포인트 2가지',
    '### 3. 원어민 IH 업그레이드 턴 2개',
    '- 학습자가 실제로 한 말을 인용하고, 더 자연스러운 IH급 영어 문장 2개를 각각 큰따옴표("...") 안에 제시하세요.',
    '### 4. 다음 세션 원포인트 미션',
    '- 내일 대화에서 딱 하나만 의식하면 좋은 실행 팁 1문장'
  ].join('\n');

  const dialogue = (transcriptLog || [])
    .map((m) => `${m.role === 'user' ? 'Learner' : 'Coach'}: ${m.text}`)
    .join('\n');

  const input = [
    `[레슨] ${lesson.week}주차 ${lesson.day}일 차 | 문법: ${lesson.grammarTitle} | 주제: ${lesson.topic}`,
    `[오늘의 표현 5개 현황]\n${exprStatus}`,
    `[실시간 대화 자막]\n${dialogue}`
  ].join('\n\n');

  return callGemini({ apiKey, model, task: 'live_report', systemInstruction, input, store: false, temperature: 0.4 });
}

export async function generateWrapupNotes({ apiKey, model, lesson, drillAnswers, freeTalkHistory }) {
  const systemInstruction = [
    '당신은 영어 스피킹 학습 로그 작성 도우미입니다.',
    '학습자의 Step 3 영작 답변과 Step 4 프리토킹 대화를 분석하여, JSON 형식으로만 응답하세요.',
    '반드시 아래 키만 포함한 순수 JSON 객체를 출력하세요 (코드펜스 없이):',
    '{"mistake1": "단골 실수 1 (한국어 요약 + 예문)", "mistake2": "단골 실수 2 (한국어 요약 + 예문)", "ihSentence": "오늘 학습자 문장을 업그레이드한 IH급 영어 문장 1개 (한국어 뜻 포함)", "reflection": "오늘 학습에 대한 짧은 격려/회고 1문장"}'
  ].join('\n');

  const answered = lesson.drills
    .map((d) => {
      const a = (drillAnswers[d.id] || '').trim();
      return a ? `Q${d.id}(${d.prompt}) -> ${a}` : null;
    })
    .filter(Boolean);

  const chatLines = (freeTalkHistory || [])
    .slice(-16)
    .map((m) => `${m.role === 'user' ? 'Learner' : 'Coach'}: ${m.text}`);

  const input = [
    `[레슨] ${lesson.week}주차 ${lesson.day}일 차: ${lesson.grammarTitle} (${lesson.topic})`,
    `[오늘 표현] ${lesson.expressions.map((e) => e.expression).join(', ')}`,
    `[Step 3 답변들]\n${answered.length ? answered.join('\n') : '(답변 없음 — 오늘 문법에서 IM1 학습자가 가장 자주 하는 실수 2개와 대표 IH 문장으로 제안해 주세요)'}`,
    `[Step 4 프리토킹 기록]\n${chatLines.length ? chatLines.join('\n') : '(기록 없음)'}`
  ].join('\n\n');

  const res = await callGemini({ apiKey, model, task: 'wrapup_notes', systemInstruction, input, store: false, temperature: 0.3 });
  const cleaned = res.text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

/* ========================================================================
 * Gemini 4 Live Real-Time Bidirectional Voice Session (Raw WebSocket)
 * ======================================================================== */

function floatTo16BitPCM(float32Array) {
  const out = new Int16Array(float32Array.length);
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function downsampleBuffer(buffer, inputRate, targetRate) {
  if (inputRate === targetRate) return buffer;
  const ratio = inputRate / targetRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

export class GeminiLiveSession {
  constructor({
    apiKey,
    voiceName = 'Puck',
    turnMode = 'manual', // 'manual' (no interruptions) | 'relaxed' (2.5s auto VAD)
    systemInstruction = '',
    onStateChange = () => {},
    onInputTranscript = () => {},
    onOutputTranscript = () => {},
    onTurnComplete = () => {},
    onMicLevel = () => {},
    onError = () => {},
    onUnexpectedClose = () => {}
  }) {
    this.apiKey = apiKey;
    this.voiceName = voiceName;
    this.turnMode = turnMode === 'relaxed' ? 'relaxed' : 'manual';
    this.systemInstruction = systemInstruction;
    this.onStateChange = onStateChange;
    this.onInputTranscript = onInputTranscript;
    this.onOutputTranscript = onOutputTranscript;
    this.onTurnComplete = onTurnComplete;
    this.onMicLevel = onMicLevel;
    this.onError = onError;
    this.onUnexpectedClose = onUnexpectedClose;

    this.ws = null;
    this.micStream = null;
    this.inputCtx = null;
    this.processorNode = null;
    this.outputCtx = null;
    this.nextPlayTime = 0;
    this.activeSources = [];
    this.isMuted = false;
    this.isUserTurnActive = false;
    this.isSetupDone = false;
    this.closedByUser = false;
  }

  async connect(initialPrompt = '', resumeHistory = []) {
    const hasPersonalKey = Boolean(this.apiKey && this.apiKey.trim());
    if (!hasPersonalKey && !getCurrentUser()) {
      throw new Error('실시간 Live를 사용하려면 로그인하거나 ⚙️ 설정에서 Gemini API 키를 입력해 주세요.');
    }
    this.closedByUser = false;
    this._resumeHistory = Array.isArray(resumeHistory) ? resumeHistory : [];
    this.onStateChange('connecting');

    // Prepare audio playback context on user gesture
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.outputCtx = new AudioCtx({ sampleRate: 24000 });
    if (this.outputCtx.state === 'suspended') {
      await this.outputCtx.resume();
    }
    this.nextPlayTime = this.outputCtx.currentTime;

    // Request microphone permission right away
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });

    let url = '';
    if (hasPersonalKey) {
      url = `${LIVE_WS_BASE}?key=${encodeURIComponent(this.apiKey.trim())}`;
    } else {
      const tokenRes = await requestLiveEphemeralToken();
      if (!tokenRes?.token) {
        throw new Error('실시간 Live 임시 토큰을 발급받지 못했습니다.');
      }
      url = `${LIVE_WS_CONSTRAINED_BASE}?access_token=${encodeURIComponent(tokenRes.token)}`;
    }
    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      const realtimeInputConfig =
        this.turnMode === 'manual'
          ? {
              automaticActivityDetection: {
                disabled: true
              }
            }
          : {
              automaticActivityDetection: {
                disabled: false,
                endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
                silenceDurationMs: 2500
              }
            };

      const setupMsg = {
        setup: {
          model: 'models/gemini-4-live',
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: this.voiceName || 'Puck'
                }
              }
            }
          },
          systemInstruction: {
            parts: [{ text: this.systemInstruction }]
          },
          realtimeInputConfig,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: {
            slidingWindow: {}
          }
        }
      };
      this.ws.send(JSON.stringify(setupMsg));
    };

    this.ws.onmessage = async (event) => {
      try {
        const text = typeof event.data === 'string' ? event.data : await event.data.text();
        const msg = JSON.parse(text);
        this._handleServerMessage(msg, initialPrompt);
      } catch (err) {
        console.error('Live WS parse error:', err);
      }
    };

    this.ws.onerror = () => {
      this.onError('Gemini Live WebSocket 연결 중 오류가 발생했습니다. API 키와 네트워크 상태를 확인해 주세요.');
    };

    this.ws.onclose = (ev) => {
      const wasUser = this.closedByUser;
      this._cleanupAudio();
      this.isSetupDone = false;
      this.onStateChange('disconnected');
      if (!wasUser) {
        let hint = `연결이 종료되었습니다 (code: ${ev.code}${ev.reason ? `, ${ev.reason}` : ''}).`;
        if (ev.code === 1008) {
          hint = '무응답 타임아웃(약 2분) 또는 일시적 혼잡으로 세션이 종료되었습니다. 아래 [이어서 재연결] 버튼으로 대화를 계속할 수 있어요.';
        }
        this.onError(hint);
        this.onUnexpectedClose(ev.code, ev.reason || '');
      }
    };
  }

  _handleServerMessage(msg, initialPrompt) {
    if (msg.setupComplete !== undefined) {
      this.isSetupDone = true;
      this._startMicStreaming();
      this.onStateChange('connected');
      if (this._resumeHistory && this._resumeHistory.length > 0) {
        const turns = this._resumeHistory.slice(-6).map((m) => ({
          role: m.role === 'user' ? 'user' : 'model',
          parts: [{ text: String(m.text || '').trim() }]
        })).filter((t) => t.parts[0].text);
        turns.push({
          role: 'user',
          parts: [{ text: 'We got briefly disconnected. Briefly welcome me back in 1 short sentence and continue right where we left off!' }]
        });
        this.ws.send(JSON.stringify({ clientContent: { turns, turnComplete: true } }));
      } else if (initialPrompt) {
        this.sendText(initialPrompt);
      }
      return;
    }

    if (msg.goAway) {
      this.onError('세션 만료 안내(GoAway)를 수신했습니다. 잠시 후 재연결해 주세요.');
    }

    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      this._clearPlaybackQueue();
      this.onStateChange('listening');
    }

    if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData && part.inlineData.data) {
          this.onStateChange('speaking');
          this._playPcmChunk(part.inlineData.data);
        }
      }
    }

    if (sc.inputTranscription && sc.inputTranscription.text) {
      this.onInputTranscript(sc.inputTranscription.text);
    }

    if (sc.outputTranscription && sc.outputTranscription.text) {
      this.onOutputTranscript(sc.outputTranscription.text);
    }

    if (sc.turnComplete) {
      this.onTurnComplete();
      // Transition back to listening / waiting-turn once audio finishes
      const remainingMs = Math.max(0, (this.nextPlayTime - (this.outputCtx?.currentTime || 0)) * 1000);
      setTimeout(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          if (this.turnMode === 'manual') {
            this.onStateChange(this.isUserTurnActive ? 'user-turn' : 'waiting-turn');
          } else {
            this.onStateChange('listening');
          }
        }
      }, remainingMs + 120);
    }
  }

  _startMicStreaming() {
    if (!this.micStream) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.inputCtx = new AudioCtx();
    const source = this.inputCtx.createMediaStreamSource(this.micStream);
    // ScriptProcessorNode works cleanly across both HTTPS and local file:// without external worklet files
    const bufferSize = 4096;
    this.processorNode = this.inputCtx.createScriptProcessor(bufferSize, 1, 1);

    this.processorNode.onaudioprocess = (ev) => {
      if (!this.isSetupDone || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const inputData = ev.inputBuffer.getChannelData(0);

      // Compute RMS mic level for UI visual meter
      const canSendAudio = !this.isMuted && (this.turnMode !== 'manual' || this.isUserTurnActive);
      let sum = 0;
      for (let i = 0; i < inputData.length; i++) sum += inputData[i] * inputData[i];
      const rms = Math.sqrt(sum / inputData.length);
      this.onMicLevel(canSendAudio ? Math.min(1, rms * 6) : 0);

      if (!canSendAudio) return;

      const downsampled = downsampleBuffer(inputData, this.inputCtx.sampleRate, 16000);
      const pcm16 = floatTo16BitPCM(downsampled);
      const base64 = arrayBufferToBase64(pcm16.buffer);

      this.ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: base64,
              mimeType: 'audio/pcm;rate=16000'
            }
          }
        })
      );
    };

    source.connect(this.processorNode);
    this.processorNode.connect(this.inputCtx.destination);
  }

  _playPcmChunk(base64Data) {
    if (!this.outputCtx) return;
    const int16 = base64ToInt16Array(base64Data);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }

    const audioBuffer = this.outputCtx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const src = this.outputCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(this.outputCtx.destination);

    const now = this.outputCtx.currentTime;
    const startAt = Math.max(now + 0.02, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + audioBuffer.duration;

    this.activeSources.push(src);
    src.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== src);
    };
  }

  _clearPlaybackQueue() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {}
    }
    this.activeSources = [];
    if (this.outputCtx) {
      this.nextPlayTime = this.outputCtx.currentTime;
    }
  }

  startUserTurn() {
    if (this.turnMode !== 'manual' || !this.isSetupDone || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.isUserTurnActive) return;
    this._clearPlaybackQueue();
    this.isUserTurnActive = true;
    this.ws.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
    this.onStateChange('user-turn');
  }

  endUserTurn() {
    if (this.turnMode !== 'manual' || !this.isSetupDone || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (!this.isUserTurnActive) return;
    this.isUserTurnActive = false;
    this.onMicLevel(0);
    this.ws.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
    this.onStateChange('thinking');
  }

  setMuted(muted) {
    this.isMuted = Boolean(muted);
    if (this.turnMode !== 'manual' && this.isMuted && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
  }

  sendText(text) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !text.trim()) return;
    if (this.turnMode === 'manual') {
      if (this.isUserTurnActive) {
        this.isUserTurnActive = false;
        this.onMicLevel(0);
        this.ws.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
      }
      this.ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
            turnComplete: true
          }
        })
      );
      return;
    }
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          text: text.trim()
        }
      })
    );
  }

  disconnect() {
    this.closedByUser = true;
    this.isUserTurnActive = false;
    this._clearPlaybackQueue();
    if (this.ws) {
      try {
        this.ws.close(1000, 'User ended session');
      } catch {}
      this.ws = null;
    }
    this._cleanupAudio();
    this.isSetupDone = false;
    this.onStateChange('disconnected');
  }

  _cleanupAudio() {
    if (this.processorNode) {
      try {
        this.processorNode.disconnect();
      } catch {}
      this.processorNode = null;
    }
    if (this.inputCtx) {
      try {
        this.inputCtx.close();
      } catch {}
      this.inputCtx = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) track.stop();
      this.micStream = null;
    }
    if (this.outputCtx) {
      try {
        this.outputCtx.close();
      } catch {}
      this.outputCtx = null;
    }
    this.onMicLevel(0);
  }
}
