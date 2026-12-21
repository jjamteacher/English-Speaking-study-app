import { getSettings, saveSettings } from './storage.js';
import { testGeminiConnection } from './gemini.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Lightweight, XSS-safe Markdown-to-HTML formatter for Gemini feedback output.
 */
export function renderSimpleMarkdown(md) {
  const safe = escapeHtml(md || '');
  const lines = safe.split(/\r?\n/);
  let html = '';
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) { html += '</ul>'; inUl = false; }
    if (inOl) { html += '</ol>'; inOl = false; }
  };

  const inlineFormat = (text) =>
    text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }
    if (/^###\s+/.test(line)) {
      closeLists();
      html += `<h4 class="font-bold text-slate-900 mt-3 mb-1 text-sm">${inlineFormat(line.replace(/^###\s+/, ''))}</h4>`;
    } else if (/^##\s+/.test(line)) {
      closeLists();
      html += `<h3 class="font-bold text-slate-900 mt-3 mb-1 text-base">${inlineFormat(line.replace(/^##\s+/, ''))}</h3>`;
    } else if (/^[-*]\s+/.test(line)) {
      if (inOl) { html += '</ol>'; inOl = false; }
      if (!inUl) { html += '<ul>'; inUl = true; }
      html += `<li>${inlineFormat(line.replace(/^[-*]\s+/, ''))}</li>`;
    } else if (/^\d+\.\s+/.test(line)) {
      if (inUl) { html += '</ul>'; inUl = false; }
      if (!inOl) { html += '<ol>'; inOl = true; }
      html += `<li>${inlineFormat(line.replace(/^\d+\.\s+/, ''))}</li>`;
    } else {
      closeLists();
      html += `<p>${inlineFormat(line)}</p>`;
    }
  }
  closeLists();
  return html;
}

let toastTimer = null;
export function showToast(msg, isError = false) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.className =
      'toast fixed bottom-6 left-1/2 -translate-x-1/2 z-50 pointer-events-none opacity-0 translate-y-3 bg-slate-900 text-white px-5 py-3 rounded-xl shadow-lg text-sm font-semibold flex items-center gap-2 max-w-[92vw]';
    toast.innerHTML = `<span id="toast-icon" class="text-emerald-400">✓</span><span id="toast-message"></span>`;
    document.body.appendChild(toast);
  }
  const icon = document.getElementById('toast-icon');
  const text = document.getElementById('toast-message');
  if (icon) {
    icon.textContent = isError ? '!' : '✓';
    icon.className = isError ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold';
  }
  if (text) text.textContent = msg;

  toast.classList.remove('opacity-0', 'translate-y-3');
  toast.classList.add('opacity-100', 'translate-y-0');

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('opacity-100', 'translate-y-0');
    toast.classList.add('opacity-0', 'translate-y-3');
  }, 2800);
}

export async function copyToClipboard(text, successMsg = '복사 완료!') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
      return true;
    }
  } catch {}

  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try {
    const ok = document.execCommand('copy');
    showToast(ok ? successMsg : '복사에 실패했습니다. 직접 복사해 주세요.', !ok);
    return ok;
  } catch {
    showToast('복사에 실패했습니다. 직접 복사해 주세요.', true);
    return false;
  } finally {
    document.body.removeChild(ta);
  }
}

/* ========================================================================
 * Speech Synthesis (TTS) Helper
 * ======================================================================== */
let englishVoice = null;
let activePlayButton = null;

function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  const voices = window.speechSynthesis.getVoices();
  englishVoice =
    voices.find((v) => v.lang === 'en-US' && /Google|Samantha|Aaron|Alex|Natural/i.test(v.name)) ||
    voices.find((v) => v.lang === 'en-US') ||
    voices.find((v) => v.lang.startsWith('en')) ||
    null;
}

if ('speechSynthesis' in window) {
  loadVoices();
  if (window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }
}

export function stopSpeaking() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  if (activePlayButton) {
    activePlayButton.classList.remove('is-playing');
    activePlayButton = null;
  }
}

export function speakText(text, { speed = 1.0, btnEl = null, onEnd = null } = {}) {
  if (!('speechSynthesis' in window)) {
    showToast('이 브라우저는 음성 재생(TTS)을 지원하지 않습니다.', true);
    return;
  }
  stopSpeaking();

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.rate = speed;
  if (englishVoice) utterance.voice = englishVoice;

  if (btnEl) {
    activePlayButton = btnEl;
    btnEl.classList.add('is-playing');
  }

  const done = () => {
    if (btnEl) btnEl.classList.remove('is-playing');
    if (activePlayButton === btnEl) activePlayButton = null;
    if (typeof onEnd === 'function') onEnd();
  };

  utterance.onend = done;
  utterance.onerror = done;
  window.speechSynthesis.speak(utterance);
}

/* ========================================================================
 * Shared AI Settings Modal (BYOK - Browser localStorage only)
 * ======================================================================== */
export function mountSettingsModal(onSaved = () => {}) {
  if (document.getElementById('ai-settings-modal')) return;

  const modal = document.createElement('div');
  modal.id = 'ai-settings-modal';
  modal.className =
    'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
  modal.innerHTML = `
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
      <div class="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
        <div>
          <h2 class="text-lg font-bold text-slate-900">⚙️ Gemini AI 설정</h2>
          <p class="text-xs text-slate-500 mt-0.5">API 키는 Git에 저장되지 않고 오직 내 브라우저에만 보관됩니다.</p>
        </div>
        <button id="close-settings-btn" type="button" class="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center text-lg">✕</button>
      </div>

      <div class="p-6 space-y-4">
        <div class="rounded-xl bg-indigo-50/70 border border-indigo-100 p-3.5 text-xs text-indigo-900 leading-relaxed">
          <strong>안전한 개인용(BYOK) 연동:</strong> Google AI Studio에서 발급한 Gemini API 키를 입력하면
          웹페이지 안에서 <strong>Step 3 즉시 교정</strong>과 <strong>Step 4 실시간 Gemini Live 음성 대화</strong>가 바로 작동합니다.
          키가 없어도 프롬프트 원클릭 복사 모드로 무료 학습이 가능합니다.
        </div>

        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1.5" for="setting-api-key">Gemini API Key</label>
          <div class="flex gap-2">
            <input id="setting-api-key" type="password" autocomplete="off"
              placeholder="AIzaSy..."
              class="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
            <button id="toggle-key-vis" type="button"
              class="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              보기
            </button>
          </div>
          <p class="text-[11px] text-slate-500 mt-1">
            키 발급: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" class="text-indigo-600 underline">Google AI Studio (aistudio.google.com/apikey)</a>
          </p>
        </div>

        <div class="grid sm:grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5" for="setting-model">교정/채팅 모델</label>
            <select id="setting-model"
              class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500">
              <option value="gemini-4-hydrogen">gemini-4-hydrogen (추천 · 균형)</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (초고속 · 무료 티어 안정)</option>
              <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (경량 백업)</option>
              <option value="gemini-4-neon">gemini-4-neon (고정밀 교정)</option>
            </select>
          </div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5" for="setting-live-voice">Gemini Live 음성</label>
            <select id="setting-live-voice"
              class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500">
              <option value="Puck">Puck (친근한 남성 톤)</option>
              <option value="Aoede">Aoede (부드러운 여성 톤)</option>
              <option value="Kore">Kore (차분한 여성 톤)</option>
              <option value="Charon">Charon (깊고 안정된 톤)</option>
              <option value="Fenrir">Fenrir (활기찬 톤)</option>
            </select>
          </div>
        </div>

        <div id="settings-test-result" class="hidden rounded-xl px-3.5 py-2.5 text-xs font-semibold"></div>
      </div>

      <div class="px-6 py-4 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <button id="test-api-btn" type="button"
            class="px-3.5 py-2 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-semibold transition">
            🔌 연결 테스트
          </button>
          <button id="clear-api-btn" type="button"
            class="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 text-slate-600 hover:text-rose-700 text-xs font-semibold transition">
            키 삭제
          </button>
        </div>
        <button id="save-settings-btn" type="button"
          class="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-sm transition">
          저장하기
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const keyInput = modal.querySelector('#setting-api-key');
  const modelSelect = modal.querySelector('#setting-model');
  const voiceSelect = modal.querySelector('#setting-live-voice');
  const testRes = modal.querySelector('#settings-test-result');

  const closeModal = () => modal.classList.add('hidden');
  modal.querySelector('#close-settings-btn').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  modal.querySelector('#toggle-key-vis').addEventListener('click', (e) => {
    const isPw = keyInput.type === 'password';
    keyInput.type = isPw ? 'text' : 'password';
    e.target.textContent = isPw ? '숨기기' : '보기';
  });

  modal.querySelector('#clear-api-btn').addEventListener('click', () => {
    keyInput.value = '';
    saveSettings({ apiKey: '' });
    testRes.classList.add('hidden');
    showToast('API 키가 브라우저에서 삭제되었습니다.');
    onSaved(getSettings());
  });

  modal.querySelector('#test-api-btn').addEventListener('click', async () => {
    const key = keyInput.value.trim();
    const model = modelSelect.value;
    if (!key) {
      showToast('테스트할 API 키를 먼저 입력해 주세요.', true);
      return;
    }
    testRes.className = 'rounded-xl px-3.5 py-2.5 text-xs font-semibold bg-slate-100 text-slate-700';
    testRes.textContent = 'Gemini API 연결 확인 중...';
    testRes.classList.remove('hidden');
    try {
      const res = await testGeminiConnection(key, model);
      testRes.className = 'rounded-xl px-3.5 py-2.5 text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800';
      if (res.model && res.model !== model) {
        testRes.textContent = `✓ API 키 정상! (${model} 일시 혼잡으로 ${res.model} 자동 대체 응답 성공)`;
      } else {
        testRes.textContent = `✓ 연결 성공! (${model} 정상 응답)`;
      }
    } catch (err) {
      testRes.className = 'rounded-xl px-3.5 py-2.5 text-xs font-semibold bg-rose-50 border border-rose-200 text-rose-800';
      testRes.textContent = `✕ ${err.message}`;
    }
  });

  modal.querySelector('#save-settings-btn').addEventListener('click', () => {
    const updated = saveSettings({
      apiKey: keyInput.value.trim(),
      model: modelSelect.value,
      liveVoice: voiceSelect.value
    });
    showToast('AI 설정이 브라우저에 저장되었습니다.');
    onSaved(updated);
    closeModal();
  });
}

export function openSettingsModal() {
  const modal = document.getElementById('ai-settings-modal');
  if (!modal) return;
  const s = getSettings();
  modal.querySelector('#setting-api-key').value = s.apiKey || '';
  modal.querySelector('#setting-model').value = s.model || 'gemini-4-hydrogen';
  modal.querySelector('#setting-live-voice').value = s.liveVoice || 'Puck';
  modal.querySelector('#settings-test-result').classList.add('hidden');
  modal.classList.remove('hidden');
}
