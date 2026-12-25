import { getSettings, saveSettings, getApiUsageStats, recordTtsCacheHit, resetLocalUserCache } from './storage.js';
import {
  testGeminiConnection,
  synthesizeGeminiSpeech,
  isTtsCooldownActive,
  isUsingSharedProxy,
  getAiAccessModeLabel
} from './gemini.js';
import { pushCloudSync, pullCloudSync, syncTwoWay } from './cloud-sync.js';
import {
  isSupabaseConfigured,
  initSupabaseAuth,
  getCurrentUser,
  getSharedAccessInfo,
  isCurrentUserAdmin,
  signInWithEmail,
  signUpWithEmail,
  signOutSupabase,
  checkSignupAllowed,
  submitAccessRequest,
  fetchAdminAccessSummary,
  adminApproveMember,
  adminRejectRequest,
  adminToggleMember,
  updateMyDisplayName,
  adminRenameMember
} from './supabase-client.js';
import { icon } from './icons.js';

/* ========================================================================
 * Theme (Light Editorial <-> Deep Charcoal Dark Mode)
 * ======================================================================== */
const THEME_KEY = 'esp_theme_v1';

export function getSavedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  try {
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  } catch {}
  const btn = document.getElementById('theme-toggle-btn');
  if (btn) {
    btn.innerHTML = isDark ? icon('sun', 'w-4 h-4') : icon('moon', 'w-4 h-4');
    btn.title = isDark ? '라이트 모드로 전환' : '다크 모드로 전환';
    btn.setAttribute('aria-label', btn.title);
  }
}

let pwaInitDone = false;
let deferredInstallPrompt = null;

function initPwaSupport() {
  if (pwaInitDone || typeof window === 'undefined') return;
  pwaInitDone = true;

  // Register lightweight Network-First Service Worker on HTTPS / localhost
  const isSecureHost =
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && isSecureHost) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
        console.warn('SW registration skipped:', err);
      });
    });
  }

  // Capture Chrome/Edge/Android install prompt and surface 1-click install pill in header
  const installBtn = document.getElementById('pwa-install-btn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) {
      installBtn.classList.remove('hidden');
    }
  });

  if (installBtn && !installBtn.dataset.bound) {
    installBtn.dataset.bound = '1';
    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try {
        const choice = await deferredInstallPrompt.userChoice;
        if (choice?.outcome === 'accepted') {
          installBtn.classList.add('hidden');
          showToast('📲 앱으로 설치되었습니다! 바탕화면/홈 화면에서 바로 실행해 보세요.');
        }
      } catch {}
      deferredInstallPrompt = null;
    });
  }

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installBtn?.classList.add('hidden');
  });
}

export function bindThemeToggle() {
  initPwaSupport();
  applyTheme(getSavedTheme());
  const btn = document.getElementById('theme-toggle-btn');
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
      const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      applyTheme(next);
    });
  }
}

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
 * Speech Synthesis (Hybrid: Gemini 3.8 TTS + Browser Web Speech API)
 * Supports US / UK / Alternating (US ↔ UK) accents + in-memory WAV caching
 * ======================================================================== */
let availableVoices = [];
let activePlayButton = null;
let activeAudioEl = null;
let activeBufferSource = null;
let ttsAudioCtx = null;
let activeUtterance = null;
let speakSeqToken = 0;
let mixToggleIndex = 0;
const geminiAudioCache = new Map(); // key -> Blob (decodable via unlocked AudioContext on iOS/Desktop)
const TTS_DISK_CACHE_NAME = 'esp-tts-cache-v1';

function ensureUnlockedAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ttsAudioCtx || ttsAudioCtx.state === 'closed') {
    ttsAudioCtx = new AudioCtx();
  }
  if (ttsAudioCtx.state === 'suspended') {
    ttsAudioCtx.resume().catch(() => {});
  }
  return ttsAudioCtx;
}

function buildTtsCacheUrl(cacheKey) {
  return `https://esp-tts.local/${encodeURIComponent(cacheKey)}`;
}

async function readTtsDiskCache(cacheKey) {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(TTS_DISK_CACHE_NAME);
    const res = await cache.match(buildTtsCacheUrl(cacheKey));
    if (!res) return null;
    const blob = await res.blob();
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

async function writeTtsDiskCache(cacheKey, blob) {
  if (typeof caches === 'undefined' || !blob) return;
  try {
    const cache = await caches.open(TTS_DISK_CACHE_NAME);
    await cache.put(
      buildTtsCacheUrl(cacheKey),
      new Response(blob, { headers: { 'Content-Type': blob.type || 'audio/wav' } })
    );
    // Prune oldest entries if cache grows beyond 240 clips
    const keys = await cache.keys();
    if (keys.length > 240) {
      for (let i = 0; i < keys.length - 200; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch {}
}

function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  availableVoices = window.speechSynthesis.getVoices() || [];
  populateBrowserVoiceDropdown();
}

export function getEnglishBrowserVoices() {
  if (!availableVoices.length && 'speechSynthesis' in window) {
    availableVoices = window.speechSynthesis.getVoices() || [];
  }
  return availableVoices
    .filter((v) => v.lang && v.lang.toLowerCase().startsWith('en'))
    .sort((a, b) => {
      const rank = (v) => {
        if (/en-US/i.test(v.lang) && /Natural|Google/i.test(v.name)) return 0;
        if (/en-GB/i.test(v.lang) && /Natural|Google/i.test(v.name)) return 1;
        if (/en-US/i.test(v.lang)) return 2;
        if (/en-GB/i.test(v.lang)) return 3;
        return 4;
      };
      return rank(a) - rank(b) || a.name.localeCompare(b.name);
    });
}

function pickBrowserVoice(accent, preferredVoiceName = '') {
  const enVoices = getEnglishBrowserVoices();
  if (!enVoices.length) return null;

  // Use explicit browser voice if set (when not alternating US/UK)
  if (preferredVoiceName && accent !== 'mix') {
    const exact = enVoices.find((v) => v.name === preferredVoiceName);
    if (exact) return exact;
  }

  const targetLang = accent === 'en-GB' ? 'en-GB' : 'en-US';
  return (
    enVoices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase() && /Natural|Google|Online|Samantha|Daniel|Martha|Aria|Guy|Sonia|Ryan/i.test(v.name)) ||
    enVoices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
    enVoices.find((v) => v.lang.toLowerCase().startsWith('en-')) ||
    enVoices[0]
  );
}

if ('speechSynthesis' in window) {
  loadVoices();
  if (window.speechSynthesis.onvoiceschanged !== undefined) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }
}

export function stopSpeaking() {
  speakSeqToken++;
  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
      activeBufferSource.disconnect();
    } catch {}
    activeBufferSource = null;
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {}
    activeAudioEl = null;
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  activeUtterance = null;
  if (activePlayButton) {
    activePlayButton.classList.remove('is-playing', 'opacity-70');
    activePlayButton = null;
  }
}

function resolveEffectiveAccent(configuredAccent) {
  if (configuredAccent === 'mix') {
    const picked = mixToggleIndex % 2 === 0 ? 'en-US' : 'en-GB';
    mixToggleIndex++;
    return picked;
  }
  return configuredAccent === 'en-GB' ? 'en-GB' : 'en-US';
}

function speakWithBrowser(text, { speed, accent, preferredVoiceName, btnEl, onEnd, token }) {
  if (!('speechSynthesis' in window)) {
    showToast('이 브라우저는 음성 재생(TTS)을 지원하지 않습니다.', true);
    if (typeof onEnd === 'function') onEnd();
    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = accent;
  utterance.rate = speed;
  const voice = pickBrowserVoice(accent, preferredVoiceName);
  if (voice) utterance.voice = voice;
  activeUtterance = utterance;

  if (btnEl) {
    activePlayButton = btnEl;
    btnEl.classList.remove('opacity-70');
    btnEl.classList.add('is-playing');
  }

  const done = () => {
    if (activeUtterance === utterance) activeUtterance = null;
    if (btnEl) btnEl.classList.remove('is-playing', 'opacity-70');
    if (activePlayButton === btnEl) activePlayButton = null;
    if (token === speakSeqToken && typeof onEnd === 'function') onEnd();
  };

  utterance.onend = done;
  utterance.onerror = done;
  window.speechSynthesis.speak(utterance);
  try {
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
  } catch {}
}

async function playWavBlob(wavBlob, { speed, btnEl, onEnd, myToken }) {
  const cleanup = () => {
    if (btnEl) btnEl.classList.remove('is-playing', 'opacity-70');
    if (activePlayButton === btnEl) activePlayButton = null;
    if (myToken === speakSeqToken && typeof onEnd === 'function') onEnd();
  };

  // Prefer unlocked Web Audio API (bypasses iOS Safari / KakaoTalk post-await autoplay block!)
  const ctx = ensureUnlockedAudioContext();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      const arrBuf = await wavBlob.arrayBuffer();
      if (myToken !== speakSeqToken) return;
      const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
      if (myToken !== speakSeqToken) return;
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.playbackRate.value = speed;
      src.connect(ctx.destination);
      activeBufferSource = src;
      src.onended = () => {
        if (activeBufferSource === src) activeBufferSource = null;
        cleanup();
      };
      src.start(0);
      return;
    } catch (decodeErr) {
      console.warn('AudioContext decode failed, falling back to HTMLAudioElement:', decodeErr);
    }
  }

  // Fallback to HTMLAudioElement
  const audioUrl = URL.createObjectURL(wavBlob);
  const audio = new Audio(audioUrl);
  audio.playsInline = true;
  audio.playbackRate = speed;
  activeAudioEl = audio;

  const audioCleanup = () => {
    URL.revokeObjectURL(audioUrl);
    if (activeAudioEl === audio) activeAudioEl = null;
    cleanup();
  };
  audio.onended = audioCleanup;
  audio.onerror = () => {
    URL.revokeObjectURL(audioUrl);
    if (activeAudioEl === audio) activeAudioEl = null;
    throw new Error('오디오 재생 실패');
  };
  await audio.play();
}

export async function speakText(text, { speed = 1.0, btnEl = null, onEnd = null, onStatus = null, overrideSettings = null } = {}) {
  const wasBrowserSpeaking =
    'speechSynthesis' in window && (window.speechSynthesis.speaking || window.speechSynthesis.pending);
  stopSpeaking();
  const myToken = speakSeqToken;
  const settings = overrideSettings ? { ...getSettings(), ...overrideSettings } : getSettings();
  const effectiveAccent = resolveEffectiveAccent(settings.ttsAccent || 'en-US');

  const hasPersonalKey = Boolean(settings.apiKey && settings.apiKey.trim());
  const sharedProxy = isUsingSharedProxy(settings);
  // Cost-efficiency: on shared proxy, 'auto' uses free browser TTS by default unless user explicitly opts into 'gemini'
  const shouldUseGemini =
    (hasPersonalKey && (settings.ttsEngine === 'gemini' || settings.ttsEngine === 'auto')) ||
    (sharedProxy && settings.ttsEngine === 'gemini');

  if (!shouldUseGemini) {
    const startBrowser = () => {
      if (myToken !== speakSeqToken) return;
      const chosenVoice = pickBrowserVoice(effectiveAccent, settings.ttsAccent === 'mix' ? '' : settings.ttsVoiceName);
      if (typeof onStatus === 'function') {
        onStatus(`🔊 브라우저 음성 재생 중 (${chosenVoice?.name || effectiveAccent})`);
      }
      speakWithBrowser(text, {
        speed,
        accent: effectiveAccent,
        preferredVoiceName: settings.ttsAccent === 'mix' ? '' : settings.ttsVoiceName,
        btnEl,
        onEnd,
        token: myToken
      });
    };
    if (wasBrowserSpeaking) {
      setTimeout(startBrowser, 45);
    } else {
      startBrowser();
    }
    return;
  }

  // Synchronously unlock Web AudioContext inside user click gesture (critical for iOS Safari / KakaoTalk!)
  ensureUnlockedAudioContext();

  // Gemini AI TTS with persistent CacheStorage + in-memory Blob cache + 429 cooldown guard
  const voice = settings.geminiTtsVoice || settings.liveVoice || 'Aoede';
  const cacheKey = `${text}::${voice}::${effectiveAccent}`;

  if (btnEl) {
    activePlayButton = btnEl;
    btnEl.classList.add('is-playing');
  }

  try {
    let wavBlob = geminiAudioCache.get(cacheKey);
    if (wavBlob) {
      recordTtsCacheHit();
      if (typeof onStatus === 'function') onStatus(`🔊 Gemini AI 음성 재생 중 · 캐시 (${voice} · ${effectiveAccent === 'en-GB' ? 'UK' : 'US'})`);
    } else {
      const diskBlob = await readTtsDiskCache(cacheKey);
      if (myToken !== speakSeqToken) return;
      if (diskBlob) {
        wavBlob = diskBlob;
        geminiAudioCache.set(cacheKey, wavBlob);
        recordTtsCacheHit();
        if (typeof onStatus === 'function') onStatus(`🔊 Gemini AI 음성 재생 중 · 캐시 (${voice} · ${effectiveAccent === 'en-GB' ? 'UK' : 'US'})`);
      } else if (isTtsCooldownActive()) {
        if (typeof onStatus === 'function') onStatus('⚡ 한도 보호 중 · 브라우저 무료 음성으로 재생합니다.');
        speakWithBrowser(text, {
          speed,
          accent: effectiveAccent,
          preferredVoiceName: settings.ttsAccent === 'mix' ? '' : settings.ttsVoiceName,
          btnEl,
          onEnd,
          token: myToken
        });
        return;
      } else {
        if (btnEl) btnEl.classList.add('opacity-70');
        if (typeof onStatus === 'function') onStatus(`⏳ Gemini AI 음성 생성 중... (${voice} · ${effectiveAccent === 'en-GB' ? 'UK' : 'US'})`);
        wavBlob = await synthesizeGeminiSpeech({
          apiKey: settings.apiKey,
          text,
          voice,
          accent: effectiveAccent
        });
        if (myToken !== speakSeqToken) return;
        geminiAudioCache.set(cacheKey, wavBlob);
        writeTtsDiskCache(cacheKey, wavBlob);
        if (btnEl) btnEl.classList.remove('opacity-70');
        if (typeof onStatus === 'function') onStatus(`🔊 Gemini AI 음성 재생 중 (${voice} · ${effectiveAccent === 'en-GB' ? 'UK' : 'US'})`);
      }
    }

    await playWavBlob(wavBlob, { speed, btnEl, onEnd, myToken });
  } catch (err) {
    if (myToken !== speakSeqToken) return;
    console.warn('Gemini TTS failed, falling back to browser TTS:', err);
    if (err?.code === 'TTS_COOLDOWN') {
      showToast('⚡ API 호출 한도 보호: 60초간 브라우저 무료 음성으로 자동 전환합니다.');
      if (typeof onStatus === 'function') onStatus('⚡ 한도 보호(60초) · 브라우저 무료 음성으로 재생 중');
    } else {
      const reason = err?.message ? ` (${err.message})` : '';
      showToast('Gemini 음성 일시 지연으로 브라우저 음성으로 재생합니다.');
      if (typeof onStatus === 'function') onStatus(`⚠️ Gemini 음성 대체 → 브라우저 음성 재생 중${reason}`);
    }
    speakWithBrowser(text, {
      speed,
      accent: effectiveAccent,
      preferredVoiceName: settings.ttsAccent === 'mix' ? '' : settings.ttsVoiceName,
      btnEl,
      onEnd,
      token: myToken
    });
  }
}

function populateBrowserVoiceDropdown() {
  const select = document.getElementById('setting-browser-voice');
  if (!select) return;
  const savedVoice = getSettings().ttsVoiceName || '';
  const voices = getEnglishBrowserVoices();
  const options = ['<option value="">자동 추천 (선택한 미국/영국 억양 기준)</option>'];
  for (const v of voices) {
    const flag = /en-GB/i.test(v.lang) ? '🇬🇧' : /en-US/i.test(v.lang) ? '🇺🇸' : '🌐';
    options.push(
      `<option value="${escapeHtml(v.name)}">${flag} ${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`
    );
  }
  select.innerHTML = options.join('');
  select.value = savedVoice;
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

      <div class="p-6 space-y-4 max-h-[72vh] overflow-y-auto">
        <div id="settings-ai-mode-banner" class="rounded-xl bg-indigo-50/70 border border-indigo-100 p-3.5 text-xs text-indigo-900 leading-relaxed">
          <strong>안전한 개인용(BYOK) / 공유 AI 연동:</strong> 팀 계정에 로그인하면 <strong>API 키 입력 없이</strong> 공유 AI를 바로 쓸 수 있고, 본인 Google AI Studio 키를 입력해 개별 사용할 수도 있습니다.
        </div>

        <div id="settings-personal-key-box">
          <label class="block text-xs font-bold text-slate-700 mb-1.5" for="setting-api-key">Gemini API Key <span id="settings-key-optional-tag" class="hidden font-normal text-slate-400">(팀 공유 AI 사용 중이면 비워두세요)</span></label>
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
              <option value="auto">스마트 자동 분배 (추천 · 일반 lite / 핵심 hydrogen)</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (가성비 · 초고속 · 안정)</option>
              <option value="gemini-4-hydrogen">gemini-4-hydrogen (전체 고정밀)</option>
              <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (경량 백업)</option>
              <option value="gemini-4-neon">gemini-4-neon (최고정밀 교정)</option>
            </select>
          </div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5" for="setting-live-voice">Step 4 실시간 Live 음성</label>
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

        <!-- Speech Recognition (STT) & API Quota Saver -->
        <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h3 class="text-xs font-extrabold text-slate-800">🎤 내 말하기 음성인식(STT) &amp; API 절약</h3>
              <p class="text-[11px] text-slate-500">고정밀 AI 인식은 한국인 억양 영어 인식률이 높으며, 예문 TTS는 브라우저 디스크에 자동 캐시되어 재재생 시 API를 쓰지 않습니다.</p>
            </div>
            <button id="apply-quota-saver-btn" type="button"
              class="shrink-0 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold transition">
              ⚡ API 절약 세팅
            </button>
          </div>

          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-stt-engine">Step 3 · 모놀로그 음성인식 엔진</label>
            <select id="setting-stt-engine"
              class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white">
              <option value="browser">브라우저 즉시 인식 (무료 · API 0회 · 가장 빠름)</option>
              <option value="gemini">고정밀 AI 음성인식 (gemini-transcribe-1 · 한국인 억양 강함)</option>
            </select>
          </div>

          <p id="api-usage-summary" class="text-[11px] font-medium text-slate-500"></p>
        </div>

        <!-- Example TTS Voice Settings -->
        <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-xs font-extrabold text-slate-800">🔊 예문·표현 읽기 (TTS) 목소리 설정</h3>
              <p class="text-[11px] text-slate-500">API 키가 있으면 고품질 Gemini AI 음성, 없으면 브라우저 무료 음성으로 재생됩니다.</p>
            </div>
            <button id="preview-tts-btn" type="button"
              class="shrink-0 px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 text-xs font-bold transition">
              ▶ 미리듣기
            </button>
          </div>

          <div class="grid sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-tts-engine">음성 엔진</label>
              <select id="setting-tts-engine"
                class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white">
                <option value="auto">자동 절약 (공유 AI는 무료 브라우저 · 개인 키는 Gemini)</option>
                <option value="gemini">항상 Gemini AI 원어민 음성 (고품질 · 영구 캐시)</option>
                <option value="browser">항상 브라우저 기본 음성 (무료 · API 0회)</option>
              </select>
            </div>

            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-tts-accent">영어 억양 (미국/영국)</label>
              <select id="setting-tts-accent"
                class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white">
                <option value="en-US">🇺🇸 미국 영어 (American)</option>
                <option value="en-GB">🇬🇧 영국 영어 (British)</option>
                <option value="mix">🔀 미국·영국 번갈아 듣기</option>
              </select>
            </div>
          </div>

          <div class="grid sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-gemini-tts-voice">Gemini AI 예문 목소리</label>
              <select id="setting-gemini-tts-voice"
                class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white">
                <option value="Aoede">Aoede (부드러운 여성)</option>
                <option value="Puck">Puck (친근한 남성)</option>
                <option value="Kore">Kore (차분한 여성)</option>
                <option value="Charon">Charon (깊고 안정된 남성)</option>
                <option value="Fenrir">Fenrir (활기찬 남성)</option>
              </select>
            </div>

            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-browser-voice">브라우저 기본 목소리</label>
              <select id="setting-browser-voice"
                class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold bg-white">
                <option value="">자동 추천 (선택한 미국/영국 억양 기준)</option>
              </select>
            </div>
          </div>

          <p id="tts-preview-status" class="hidden text-[11px] font-semibold text-indigo-700 bg-white border border-indigo-100 rounded-lg px-2.5 py-1.5"></p>
        </div>

        <!-- Supabase Cloud Sync Status (shown when Supabase is configured) -->
        <div id="supabase-sync-box" class="hidden rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-xs font-extrabold text-emerald-900">☁️ 계정 자동 클라우드 동기화 (Supabase)</h3>
              <p id="supabase-sync-desc" class="text-[11px] text-emerald-800 mt-0.5"></p>
            </div>
            <button id="supabase-sync-now-btn" type="button"
              class="shrink-0 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition">
              지금 동기화
            </button>
          </div>
        </div>

        <!-- Legacy GitHub Secret Gist Sync (hidden when logged into Supabase) -->
        <div id="github-gist-sync-box" class="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="text-xs font-extrabold text-slate-800">☁️ PC ↔ 모바일 클라우드 동기화 (GitHub 비공개 Gist)</h3>
              <p class="text-[11px] text-slate-500">GitHub 토큰(<code>gist</code> 권한)을 입력하면 PC·스마트폰 간 학습 진도·SRS·문장 뱅크가 자동 동기화됩니다.</p>
            </div>
          </div>

          <div class="grid sm:grid-cols-2 gap-2.5">
            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-gh-token">GitHub Token (gist 권한)</label>
              <input id="setting-gh-token" type="password" autocomplete="off" placeholder="ghp_... 또는 github_pat_..."
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
            </div>
            <div>
              <label class="block text-[11px] font-bold text-slate-600 mb-1" for="setting-gist-id">동기화 Gist ID (비워두면 자동 검색/생성)</label>
              <input id="setting-gist-id" type="text" autocomplete="off" placeholder="자동 생성됨"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
              <input id="setting-auto-sync" type="checkbox" class="rounded text-indigo-600" />
              접속 시 자동 불러오기 · 변경 시 자동 저장
            </label>
            <div class="flex items-center gap-1.5">
              <button id="cloud-push-btn" type="button"
                class="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold transition">
                ☁️ 업로드
              </button>
              <button id="cloud-pull-btn" type="button"
                class="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold transition">
                ⬇️ 불러오기
              </button>
            </div>
          </div>
          <p id="cloud-sync-status" class="text-[11px] text-slate-500"></p>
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
  const sttEngineSelect = modal.querySelector('#setting-stt-engine');
  const ttsEngineSelect = modal.querySelector('#setting-tts-engine');
  const ttsAccentSelect = modal.querySelector('#setting-tts-accent');
  const geminiTtsVoiceSelect = modal.querySelector('#setting-gemini-tts-voice');
  const browserVoiceSelect = modal.querySelector('#setting-browser-voice');
  const ghTokenInput = modal.querySelector('#setting-gh-token');
  const gistIdInput = modal.querySelector('#setting-gist-id');
  const autoSyncCb = modal.querySelector('#setting-auto-sync');
  const syncStatusEl = modal.querySelector('#cloud-sync-status');
  const testRes = modal.querySelector('#settings-test-result');

  populateBrowserVoiceDropdown();

  modal.querySelector('#supabase-sync-now-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '동기화 중...';
    try {
      await syncTwoWay();
      showToast('☁️ 내 계정 학습 기록과 개인 설정이 클라우드에 동기화되었습니다!');
      onSaved(getSettings());
    } catch (err) {
      showToast(err.message || '동기화에 실패했습니다.', true);
    } finally {
      btn.disabled = false;
      btn.textContent = '지금 동기화';
    }
  });

  modal.querySelector('#cloud-push-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ 업로드 중...';
    try {
      const res = await pushCloudSync({ token: ghTokenInput.value.trim(), gistId: gistIdInput.value.trim() });
      gistIdInput.value = res.gistId;
      syncStatusEl.textContent = `✓ 클라우드 업로드 완료 (${new Date(res.syncedAt).toLocaleString('ko-KR')})`;
      showToast('☁️ 비공개 GitHub Gist에 학습 기록이 백업되었습니다!');
      onSaved(getSettings());
    } catch (err) {
      syncStatusEl.textContent = `✕ ${err.message}`;
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '☁️ 업로드';
    }
  });

  modal.querySelector('#cloud-pull-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ 불러오는 중...';
    try {
      const res = await pullCloudSync({ token: ghTokenInput.value.trim(), gistId: gistIdInput.value.trim() });
      gistIdInput.value = res.gistId;
      syncStatusEl.textContent = `✓ 클라우드 불러오기 완료 (${new Date(res.syncedAt).toLocaleString('ko-KR')})`;
      showToast('⬇️ 클라우드 학습 기록을 병합했습니다! 화면을 갱신합니다.');
      onSaved(getSettings());
      setTimeout(() => window.location.reload(), 650);
    } catch (err) {
      syncStatusEl.textContent = `✕ ${err.message}`;
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '⬇️ 불러오기';
    }
  });

  modal.querySelector('#apply-quota-saver-btn').addEventListener('click', () => {
    modelSelect.value = 'gemini-3.5-flash-lite';
    ttsEngineSelect.value = 'browser';
    showToast('⚡ 절약 추천(flash-lite + 브라우저 무료 TTS)을 적용했습니다. [저장하기]를 눌러주세요!');
  });

  const ttsPreviewStatus = modal.querySelector('#tts-preview-status');

  // Auto-select matching engine when user picks a specific voice dropdown so preview immediately reflects their choice
  geminiTtsVoiceSelect.addEventListener('change', () => {
    if (keyInput.value.trim() || getCurrentUser()) {
      ttsEngineSelect.value = 'gemini';
    }
  });
  browserVoiceSelect.addEventListener('change', () => {
    if (browserVoiceSelect.value) {
      ttsEngineSelect.value = 'browser';
    }
  });

  modal.querySelector('#preview-tts-btn').addEventListener('click', (e) => {
    if (ttsPreviewStatus) {
      ttsPreviewStatus.classList.remove('hidden');
      ttsPreviewStatus.textContent = '⏳ 미리듣기 준비 중...';
    }
    speakText("To be honest, I've never tried out that cafe, but it sounds totally worth it!", {
      speed: getSettings().ttsSpeed || 1.0,
      btnEl: e.currentTarget,
      onStatus: (msg) => {
        if (ttsPreviewStatus) {
          ttsPreviewStatus.classList.remove('hidden');
          ttsPreviewStatus.textContent = msg;
        }
      },
      overrideSettings: {
        apiKey: keyInput.value.trim(),
        ttsEngine: ttsEngineSelect.value,
        ttsAccent: ttsAccentSelect.value,
        geminiTtsVoice: geminiTtsVoiceSelect.value,
        ttsVoiceName: browserVoiceSelect.value
      }
    });
  });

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
    if (!key && !getCurrentUser()) {
      showToast('테스트할 API 키를 입력하거나 먼저 계정에 로그인해 주세요.', true);
      return;
    }
    testRes.className = 'rounded-xl px-3.5 py-2.5 text-xs font-semibold bg-slate-100 text-slate-700';
    testRes.textContent = 'Gemini AI 연결 확인 중...';
    testRes.classList.remove('hidden');
    try {
      const res = await testGeminiConnection(key, model);
      testRes.className = 'rounded-xl px-3.5 py-2.5 text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800';
      if (res.viaSharedProxy) {
        testRes.textContent = `✓ 팀 공유 AI 연결 정상! (${res.model} 응답 · 오늘 잔여 ${res.quota?.remaining ?? '-'}회)`;
      } else if (res.model && model !== 'auto' && res.model !== model) {
        testRes.textContent = `✓ API 키 정상! (${model} 일시 혼잡으로 ${res.model} 자동 대체 응답 성공)`;
      } else {
        testRes.textContent = `✓ 연결 성공! (${res.model} 정상 응답)`;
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
      liveVoice: voiceSelect.value,
      sttEngine: sttEngineSelect.value,
      ttsEngine: ttsEngineSelect.value,
      ttsAccent: ttsAccentSelect.value,
      geminiTtsVoice: geminiTtsVoiceSelect.value,
      ttsVoiceName: browserVoiceSelect.value,
      githubToken: ghTokenInput.value.trim(),
      syncGistId: gistIdInput.value.trim(),
      autoCloudSync: autoSyncCb.checked
    });
    showToast('AI·목소리·동기화 설정이 브라우저에 저장되었습니다.');
    onSaved(updated);
    closeModal();
  });
}

export function openSettingsModal() {
  const modal = document.getElementById('ai-settings-modal');
  if (!modal) return;
  const s = getSettings();
  populateBrowserVoiceDropdown();
  modal.querySelector('#setting-api-key').value = s.apiKey || '';
  modal.querySelector('#setting-model').value = s.model || 'auto';
  modal.querySelector('#setting-live-voice').value = s.liveVoice || 'Puck';
  modal.querySelector('#setting-stt-engine').value = s.sttEngine || 'browser';
  modal.querySelector('#setting-tts-engine').value = s.ttsEngine || 'auto';
  const modeBanner = modal.querySelector('#settings-ai-mode-banner');
  if (modeBanner) {
    const mode = getAiAccessModeLabel(s);
    const info = getSharedAccessInfo();
    if (mode === 'shared') {
      modeBanner.innerHTML = `<strong>☁️ 팀 공유 AI 연결됨 (${escapeHtml(info?.displayName || '멤버')}):</strong> 별도 API 키 입력 없이 AI 교정·고정밀 STT·실시간 Live가 바로 작동합니다. (일반 교정은 가성비 <code>flash-lite</code>, 전체평가·모놀로그는 <code>hydrogen</code> 자동 분배)`;
    } else if (mode === 'signed-in-unlisted') {
      modeBanner.innerHTML = `<strong>☁️ 계정 로그인됨 (클라우드 동기화 활성):</strong> 공유 AI 화이트리스트 미등록 상태입니다. 관리자에게 이메일 등록을 요청하거나 아래에 본인 Gemini API 키를 입력해 주세요.`;
    } else if (mode === 'byok') {
      modeBanner.innerHTML = `<strong>🔑 개인 Gemini API 키 사용 중:</strong> 스마트 자동 분배로 일반 교정은 가성비 <code>flash-lite</code>, 핵심 평가는 <code>hydrogen</code>으로 효율적으로 호출합니다.`;
    } else {
      modeBanner.innerHTML = `<strong>🆓 무료 모드로 실행 중:</strong> 표현 듣기·무료 STT·모범답안·프롬프트 복사는 키 없이 바로 쓸 수 있습니다. 웹 내 AI 교정·Live를 쓰려면 로그인하거나 API 키를 입력하세요.`;
    }
  }
  const usage = getApiUsageStats();
  const totalCalls = usage.textCalls + usage.ttsCalls + usage.sttCalls;
  const usageEl = modal.querySelector('#api-usage-summary');
  if (usageEl) {
    usageEl.textContent = `오늘 API 호출: 총 ${totalCalls}회 (교정/채팅 ${usage.textCalls} · TTS ${usage.ttsCalls} · AI STT ${usage.sttCalls}) | 디스크 캐시로 절약한 TTS: ${usage.ttsCacheHits}회`;
  }
  const sbBox = modal.querySelector('#supabase-sync-box');
  const sbDesc = modal.querySelector('#supabase-sync-desc');
  const gistBox = modal.querySelector('#github-gist-sync-box');
  const keyOptTag = modal.querySelector('#settings-key-optional-tag');
  const curUser = getCurrentUser();
  if (isSupabaseConfigured() && curUser) {
    sbBox?.classList.remove('hidden');
    gistBox?.classList.add('hidden');
    keyOptTag?.classList.remove('hidden');
    if (sbDesc) {
      const syncedStr = s.lastSyncedAt ? ` · 마지막 동기화 ${new Date(s.lastSyncedAt).toLocaleString('ko-KR')}` : '';
      sbDesc.textContent = `${curUser.email} 계정으로 진도·SRS·문장 뱅크·개인 취향 설정(목소리/억양/속도/STT)이 자동 동기화됩니다.${syncedStr}`;
    }
  } else {
    sbBox?.classList.add('hidden');
    gistBox?.classList.remove('hidden');
    keyOptTag?.classList.add('hidden');
  }

  modal.querySelector('#setting-tts-accent').value = s.ttsAccent || 'en-US';
  modal.querySelector('#setting-gemini-tts-voice').value = s.geminiTtsVoice || 'Aoede';
  modal.querySelector('#setting-browser-voice').value = s.ttsVoiceName || '';
  modal.querySelector('#setting-gh-token').value = s.githubToken || '';
  modal.querySelector('#setting-gist-id').value = s.syncGistId || '';
  modal.querySelector('#setting-auto-sync').checked = Boolean(s.autoCloudSync);
  modal.querySelector('#cloud-sync-status').textContent = s.lastSyncedAt
    ? `마지막 동기화: ${new Date(s.lastSyncedAt).toLocaleString('ko-KR')}`
    : '토큰 발급: github.com/settings/tokens (gist 체크)';
  modal.querySelector('#settings-test-result').classList.add('hidden');
  modal.classList.remove('hidden');
}

/* ========================================================================
 * Shared Supabase Multi-User Auth Modal & Header Account Button
 * ======================================================================== */
export function mountAuthModal({ onAuthChange = () => {} } = {}) {
  if (document.getElementById('auth-modal')) return;

  const modal = document.createElement('div');
  modal.id = 'auth-modal';
  modal.className =
    'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
  modal.innerHTML = `
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
      <div class="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
        <div>
          <h2 class="text-lg font-bold text-slate-900">👤 계정 &amp; 클라우드 연동</h2>
          <p class="text-xs text-slate-500 mt-0.5">로그인하면 PC·스마트폰 자동 동기화와 팀 공유 AI가 바로 활성화됩니다.</p>
        </div>
        <button id="close-auth-btn" type="button" class="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center text-lg">✕</button>
      </div>

      <div id="auth-logged-out-view" class="p-6 space-y-4">
        <div class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200">
          <button id="auth-tab-signin" type="button" class="py-1.5 rounded-lg text-xs font-bold bg-white text-indigo-700 shadow-sm transition">로그인</button>
          <button id="auth-tab-signup" type="button" class="py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition">회원가입</button>
        </div>

        <form id="auth-form" class="space-y-3">
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1" for="auth-email">이메일</label>
            <input id="auth-email" type="email" required autocomplete="email" placeholder="name@gmail.com"
              class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
          </div>
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1" for="auth-password">비밀번호 (6자 이상)</label>
            <input id="auth-password" type="password" required minlength="6" autocomplete="current-password" placeholder="••••••"
              class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500" />
          </div>
          <div id="auth-error-msg" class="hidden rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700"></div>
          <button id="auth-submit-btn" type="submit"
            class="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-sm transition">
            로그인하기
          </button>
        </form>

        <!-- Invite-only signup request panel (shown when unregistered email attempts signup) -->
        <div id="auth-request-box" class="hidden rounded-2xl bg-amber-50/80 border border-amber-200 p-4 space-y-3">
          <div class="space-y-1">
            <h3 class="text-xs font-extrabold text-amber-900">📩 초대 승인 전용 서비스입니다</h3>
            <p id="auth-request-desc" class="text-[11px] text-amber-800 leading-relaxed">
              등록된 멤버만 가입할 수 있습니다. 아래에 이름과 간단한 메모를 남겨주시면 관리자가 앱에서 바로 승인해 드립니다.
            </p>
          </div>
          <div id="auth-request-fields" class="space-y-2">
            <input id="auth-req-name" type="text" maxlength="40" placeholder="이름 또는 닉네임 (예: 홍길동)"
              class="w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-amber-400/40" />
            <input id="auth-req-note" type="text" maxlength="160" placeholder="간단 메모 (선택 · 예: 지인입니다!)"
              class="w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-amber-400/40" />
            <button id="auth-req-submit-btn" type="button"
              class="w-full py-2 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold transition">
              관리자에게 가입 승인 요청 보내기
            </button>
          </div>
        </div>
      </div>

      <div id="auth-logged-in-view" class="hidden p-6 space-y-4">
        <div class="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span id="auth-user-email" class="text-sm font-bold text-slate-900 truncate"></span>
            <span id="auth-shared-badge" class="px-2 py-0.5 rounded-full text-[11px] font-bold"></span>
          </div>
          <p id="auth-quota-desc" class="text-xs text-slate-600 leading-relaxed"></p>
        </div>

        <form id="auth-nickname-form" class="space-y-1.5">
          <label class="block text-xs font-bold text-slate-700" for="auth-nickname-input">스터디 표시 닉네임 (출석판·랭킹 표시)</label>
          <div class="flex gap-2">
            <input id="auth-nickname-input" type="text" maxlength="24" required placeholder="표시할 닉네임 (예: 잼쌤)"
              class="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
            <button id="auth-nickname-save-btn" type="submit"
              class="shrink-0 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold transition">
              이름 변경
            </button>
          </div>
        </form>

        <button id="auth-signout-btn" type="button"
          class="w-full py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-700 text-xs font-bold transition">
          로그아웃
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  let mode = 'signin';
  const closeModal = () => modal.classList.add('hidden');
  modal.querySelector('#close-auth-btn').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  const tabIn = modal.querySelector('#auth-tab-signin');
  const tabUp = modal.querySelector('#auth-tab-signup');
  const submitBtn = modal.querySelector('#auth-submit-btn');
  const errBox = modal.querySelector('#auth-error-msg');
  const pwInput = modal.querySelector('#auth-password');
  const reqBox = modal.querySelector('#auth-request-box');
  const reqDesc = modal.querySelector('#auth-request-desc');
  const reqFields = modal.querySelector('#auth-request-fields');
  const reqNameInput = modal.querySelector('#auth-req-name');
  const reqNoteInput = modal.querySelector('#auth-req-note');
  const reqSubmitBtn = modal.querySelector('#auth-req-submit-btn');
  let pendingReqEmail = '';

  const setMode = (next) => {
    mode = next;
    errBox.classList.add('hidden');
    reqBox.classList.add('hidden');
    tabIn.className =
      mode === 'signin'
        ? 'py-1.5 rounded-lg text-xs font-bold bg-white text-indigo-700 shadow-sm transition'
        : 'py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition';
    tabUp.className =
      mode === 'signup'
        ? 'py-1.5 rounded-lg text-xs font-bold bg-white text-indigo-700 shadow-sm transition'
        : 'py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 transition';
    submitBtn.textContent = mode === 'signin' ? '로그인하기' : '계정 만들기';
    pwInput.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
  };

  tabIn.addEventListener('click', () => setMode('signin'));
  tabUp.addEventListener('click', () => setMode('signup'));

  reqSubmitBtn.addEventListener('click', async () => {
    const email = pendingReqEmail || modal.querySelector('#auth-email').value.trim();
    if (!email) return;
    reqSubmitBtn.disabled = true;
    reqSubmitBtn.textContent = '요청 전송 중...';
    try {
      const res = await submitAccessRequest({
        email,
        displayName: reqNameInput.value.trim(),
        note: reqNoteInput.value.trim()
      });
      if (res.alreadyAllowed) {
        reqBox.classList.add('hidden');
        showToast('✓ 이미 승인된 이메일입니다! 위 [계정 만들기] 버튼을 다시 눌러주세요.');
      } else {
        reqFields.classList.add('hidden');
        reqDesc.textContent = `✓ ${email} 승인 요청이 관리자에게 전달되었습니다! 관리자가 앱에서 승인하면 바로 가입하실 수 있습니다.`;
        showToast('📩 관리자에게 가입 승인 요청을 보냈습니다!');
      }
    } catch (err) {
      errBox.textContent = err.message || '요청 전송 중 오류가 발생했습니다.';
      errBox.classList.remove('hidden');
    } finally {
      reqSubmitBtn.disabled = false;
      reqSubmitBtn.textContent = '관리자에게 가입 승인 요청 보내기';
    }
  });

  modal.querySelector('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    reqBox.classList.add('hidden');
    const email = modal.querySelector('#auth-email').value.trim();
    const password = pwInput.value;
    submitBtn.disabled = true;
    const orig = submitBtn.textContent;
    submitBtn.textContent = '처리 중...';
    try {
      if (mode === 'signin') {
        await signInWithEmail(email, password);
        showToast('✓ 로그인되었습니다! 클라우드 학습 데이터를 동기화합니다.');
        closeModal();
      } else {
        // Invite-only gate: check allowlist before creating auth user
        const check = await checkSignupAllowed(email);
        if (!check.allowed) {
          pendingReqEmail = email;
          reqBox.classList.remove('hidden');
          if (check.requestStatus === 'pending') {
            reqFields.classList.add('hidden');
            reqDesc.textContent = `⏳ ${email} 계정은 이미 가입 승인 대기 중입니다. 관리자가 앱에서 승인한 뒤 다시 시도해 주세요!`;
          } else {
            reqFields.classList.remove('hidden');
            reqDesc.textContent = `${email}은(는) 아직 초대 명단에 없습니다. 이름과 간단한 메모를 남기면 관리자가 앱에서 바로 승인해 드립니다.`;
          }
          return;
        }

        const res = await signUpWithEmail(email, password);
        if (res.needsEmailConfirm) {
          showToast('가입 완료! 이메일 받은편지함에서 인증 링크를 클릭한 뒤 로그인해 주세요.');
          setMode('signin');
        } else {
          showToast('🎉 회원가입 및 로그인 완료!');
          closeModal();
        }
      }
      onAuthChange(getCurrentUser(), getSharedAccessInfo());
    } catch (err) {
      errBox.textContent = err.message || '인증 중 오류가 발생했습니다.';
      errBox.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = orig;
    }
  });

  modal.querySelector('#auth-nickname-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inputEl = modal.querySelector('#auth-nickname-input');
    const saveBtn = modal.querySelector('#auth-nickname-save-btn');
    const nextName = inputEl.value.trim();
    if (!nextName) return;
    saveBtn.disabled = true;
    saveBtn.textContent = '저장 중...';
    try {
      await updateMyDisplayName(nextName);
      showToast(`✓ 닉네임이 "${nextName}"(으)로 변경되었습니다!`);
      onAuthChange(getCurrentUser(), getSharedAccessInfo());
    } catch (err) {
      showToast(err.message || '닉네임 변경에 실패했습니다.', true);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '이름 변경';
    }
  });

  modal.querySelector('#auth-signout-btn').addEventListener('click', async () => {
    const btn = modal.querySelector('#auth-signout-btn');
    btn.disabled = true;
    btn.textContent = '안전하게 저장 후 로그아웃 중...';
    try {
      // Flush latest progress to Supabase before wiping local cache
      try { await pushCloudSync(); } catch {}
      await signOutSupabase();
      resetLocalUserCache();
      showToast('로그아웃되었습니다. 다음 로그인 시 해당 계정의 기록만 깔끔하게 불러옵니다.');
      closeModal();
      onAuthChange(null, null);
      setTimeout(() => window.location.reload(), 450);
    } finally {
      btn.disabled = false;
      btn.textContent = '로그아웃';
    }
  });
}

export function openAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  const user = getCurrentUser();
  const info = getSharedAccessInfo();
  const outView = modal.querySelector('#auth-logged-out-view');
  const inView = modal.querySelector('#auth-logged-in-view');

  if (user) {
    outView.classList.add('hidden');
    inView.classList.remove('hidden');
    modal.querySelector('#auth-user-email').textContent = user.email || '';
    const badge = modal.querySelector('#auth-shared-badge');
    const desc = modal.querySelector('#auth-quota-desc');
    const nickForm = modal.querySelector('#auth-nickname-form');
    const nickInput = modal.querySelector('#auth-nickname-input');
    if (info?.allowed) {
      badge.textContent = '공유 AI 멤버';
      badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800';
      const u = info.usage || { text: 0, stt: 0, tts: 0, live: 0 };
      const l = info.limits || { text: 80, stt: 40, tts: 30, live: 5 };
      desc.textContent = `API 키 입력 없이 공유 AI가 자동 작동합니다. 오늘 사용량 — 교정/채팅 ${u.text}/${l.text} · AI STT ${u.stt}/${l.stt} · AI TTS ${u.tts}/${l.tts} · Live ${u.live}/${l.live}회`;
      nickForm?.classList.remove('hidden');
      if (nickInput) nickInput.value = info.displayName || '';
    } else {
      badge.textContent = '동기화 전용';
      badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800';
      desc.textContent = 'PC·모바일 학습 동기화가 활성화되었습니다. 공유 AI 사용을 원하시면 관리자에게 이 이메일을 알려주시거나 ⚙️ 설정에서 본인 API 키를 입력하세요.';
      nickForm?.classList.add('hidden');
    }
  } else {
    inView.classList.add('hidden');
    outView.classList.remove('hidden');
    modal.querySelector('#auth-error-msg')?.classList.add('hidden');
  }
  modal.classList.remove('hidden');
}

export function bindAuthHeader({ buttonEl = null, onAuthChange = () => {} } = {}) {
  mountAuthModal({ onAuthChange });
  mountAdminModal();

  const adminBtn = document.getElementById('admin-panel-btn');
  if (!isSupabaseConfigured()) {
    buttonEl?.classList.add('hidden');
    adminBtn?.classList.add('hidden');
    return;
  }

  const refreshAdminBadge = async () => {
    if (!adminBtn) return;
    if (!isCurrentUserAdmin()) {
      adminBtn.classList.add('hidden');
      return;
    }
    adminBtn.classList.remove('hidden');
    try {
      const data = await fetchAdminAccessSummary();
      const pendingCount = (data?.pendingRequests || []).length;
      if (pendingCount > 0) {
        adminBtn.className =
          'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 transition';
        adminBtn.textContent = `🔔 승인 대기 ${pendingCount}`;
      } else {
        adminBtn.className =
          'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 transition';
        adminBtn.textContent = '👥 멤버';
      }
      adminBtn.title = '관리자 가입 승인 & 공유 AI 멤버 관리';
    } catch {
      adminBtn.className =
        'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 transition';
      adminBtn.textContent = '👥 멤버';
    }
  };

  if (adminBtn && !adminBtn.dataset.bound) {
    adminBtn.dataset.bound = '1';
    adminBtn.addEventListener('click', () => openAdminModal(refreshAdminBadge));
  }

  const renderBtn = (user, info) => {
    if (!buttonEl) return;
    buttonEl.classList.remove('hidden');
    if (user) {
      const label = info?.displayName || user.email?.split('@')[0] || '내 계정';
      buttonEl.className =
        'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 transition';
      buttonEl.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span><span class="max-w-[90px] truncate">${escapeHtml(label)}</span>`;
      buttonEl.title = `${user.email} (클릭해 계정/잔여량 확인)`;
    } else {
      buttonEl.className =
        'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-indigo-600 text-white transition';
      buttonEl.textContent = '로그인';
      buttonEl.title = '로그인하여 자동 동기화 & 공유 AI 사용';
    }
  };

  buttonEl?.addEventListener('click', openAuthModal);
  initSupabaseAuth((user, info) => {
    renderBtn(user, info);
    refreshAdminBadge();
    onAuthChange(user, info);
  });
}

/* ========================================================================
 * In-App Admin Approval & Member Management Modal (agasu4514@gmail.com only)
 * ======================================================================== */
let adminRefreshCallback = null;

function mountAdminModal() {
  if (document.getElementById('admin-modal')) return;
  const modal = document.createElement('div');
  modal.id = 'admin-modal';
  modal.className =
    'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
  modal.innerHTML = `
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
      <div class="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
        <div>
          <h2 class="text-lg font-bold text-slate-900">👥 가입 승인 &amp; 공유 AI 멤버 관리</h2>
          <p class="text-xs text-slate-500 mt-0.5">승인된 이메일만 회원가입과 공유 AI 기능을 사용할 수 있습니다.</p>
        </div>
        <button id="close-admin-btn" type="button" class="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center text-lg">✕</button>
      </div>

      <div class="p-6 space-y-5 max-h-[74vh] overflow-y-auto">
        <!-- Pending Requests -->
        <div class="space-y-2.5">
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-extrabold text-slate-800 uppercase tracking-wider">🔔 승인 대기 요청</h3>
            <button id="admin-reload-btn" type="button" class="text-xs font-semibold text-indigo-600 hover:underline">새로고침</button>
          </div>
          <div id="admin-pending-list" class="space-y-2 text-xs text-slate-500">불러오는 중...</div>
        </div>

        <!-- Quick Add Member -->
        <form id="admin-add-form" class="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
          <span class="text-xs font-bold text-slate-700 block">➕ 새 멤버 직접 사전 등록</span>
          <div class="grid sm:grid-cols-5 gap-2">
            <input id="admin-add-email" type="email" required placeholder="friend@gmail.com"
              class="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
            <input id="admin-add-name" type="text" maxlength="40" placeholder="이름(선택)"
              class="sm:col-span-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
            <button type="submit"
              class="sm:col-span-1 rounded-lg bg-slate-900 hover:bg-indigo-600 text-white text-xs font-bold py-2 transition">
              추가
            </button>
          </div>
        </form>

        <!-- Approved Members -->
        <div class="space-y-2.5">
          <h3 class="text-xs font-extrabold text-slate-800 uppercase tracking-wider">✅ 등록된 공유 AI 멤버</h3>
          <div id="admin-members-list" class="space-y-2 text-xs text-slate-500">불러오는 중...</div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.classList.add('hidden');
  modal.querySelector('#close-admin-btn').addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  modal.querySelector('#admin-reload-btn').addEventListener('click', () => loadAdminModalData());

  modal.querySelector('#admin-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailEl = modal.querySelector('#admin-add-email');
    const nameEl = modal.querySelector('#admin-add-name');
    const email = emailEl.value.trim();
    if (!email) return;
    try {
      await adminApproveMember({ email, displayName: nameEl.value.trim() });
      emailEl.value = '';
      nameEl.value = '';
      showToast(`✓ ${email} 멤버가 사전 승인되었습니다! 이제 바로 가입할 수 있어요.`);
      await loadAdminModalData();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function loadAdminModalData() {
  const pendingEl = document.getElementById('admin-pending-list');
  const membersEl = document.getElementById('admin-members-list');
  if (!pendingEl || !membersEl) return;

  pendingEl.innerHTML = `<p class="text-xs text-slate-400 py-2">불러오는 중...</p>`;
  membersEl.innerHTML = `<p class="text-xs text-slate-400 py-2">불러오는 중...</p>`;

  try {
    const data = await fetchAdminAccessSummary();
    const pending = data?.pendingRequests || [];
    const members = data?.members || [];

    if (!pending.length) {
      pendingEl.innerHTML = `<p class="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-3 text-xs text-slate-500">현재 대기 중인 가입 승인 요청이 없습니다.</p>`;
    } else {
      pendingEl.innerHTML = pending
        .map(
          (r) => `
          <div class="rounded-xl bg-amber-50/70 border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="min-w-0">
              <p class="text-xs font-bold text-slate-900 truncate">${escapeHtml(r.email)} <span class="font-semibold text-amber-800">(${escapeHtml(r.display_name || '-')})</span></p>
              ${r.note ? `<p class="text-[11px] text-slate-600 mt-0.5">"${escapeHtml(r.note)}"</p>` : ''}
              <p class="text-[10px] text-slate-400 mt-0.5">${new Date(r.created_at).toLocaleString('ko-KR')}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-approve-email="${escapeHtml(r.email)}" data-approve-name="${escapeHtml(r.display_name || '')}"
                class="admin-approve-btn px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition">
                ✅ 승인
              </button>
              <button type="button" data-reject-email="${escapeHtml(r.email)}"
                class="admin-reject-btn px-2.5 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold transition">
                거절
              </button>
            </div>
          </div>
        `
        )
        .join('');

      pendingEl.querySelectorAll('.admin-approve-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await adminApproveMember({
              email: btn.dataset.approveEmail,
              displayName: btn.dataset.approveName
            });
            showToast(`✅ ${btn.dataset.approveEmail} 승인 완료!`);
            await loadAdminModalData();
          } catch (err) {
            showToast(err.message, true);
            btn.disabled = false;
          }
        });
      });

      pendingEl.querySelectorAll('.admin-reject-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await adminRejectRequest(btn.dataset.rejectEmail);
            showToast('요청을 거절 처리했습니다.');
            await loadAdminModalData();
          } catch (err) {
            showToast(err.message, true);
            btn.disabled = false;
          }
        });
      });
    }

    membersEl.innerHTML = members
      .map(
        (m) => `
        <div class="rounded-xl bg-white border border-slate-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-bold text-slate-900 truncate">${escapeHtml(m.email)} <span class="font-normal text-slate-500">· ${escapeHtml(m.display_name || '')}</span></p>
            <p class="text-[10px] text-slate-400">일일 한도: 텍스트 ${m.daily_text_limit} · STT ${m.daily_stt_limit} · TTS ${m.daily_tts_limit} · Live ${m.daily_live_limit}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-rename-email="${escapeHtml(m.email)}" data-current-name="${escapeHtml(m.display_name || '')}"
              class="admin-rename-btn px-2 py-1 rounded-lg text-[11px] font-semibold bg-white hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 border border-slate-200 transition">
              ✏️ 이름
            </button>
            <button type="button" data-toggle-email="${escapeHtml(m.email)}" data-next-enabled="${m.enabled ? '0' : '1'}"
              class="admin-toggle-btn px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                m.enabled
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                  : 'bg-slate-100 text-slate-500 border-slate-200 hover:bg-emerald-50 hover:text-emerald-700'
              }">
              ${m.enabled ? '활성' : '정지됨'}
            </button>
          </div>
        </div>
      `
      )
      .join('');

    membersEl.querySelectorAll('.admin-rename-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.renameEmail;
        const cur = btn.dataset.currentName || '';
        const nextName = window.prompt(`${email} 멤버의 표시 닉네임을 입력하세요 (최대 24자):`, cur);
        if (nextName === null) return;
        const trimmed = nextName.trim();
        if (!trimmed) {
          showToast('닉네임을 1자 이상 입력해 주세요.', true);
          return;
        }
        btn.disabled = true;
        try {
          await adminRenameMember(email, trimmed);
          showToast(`✓ 닉네임이 "${trimmed}"(으)로 변경되었습니다!`);
          await loadAdminModalData();
        } catch (err) {
          showToast(err.message, true);
          btn.disabled = false;
        }
      });
    });

    membersEl.querySelectorAll('.admin-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextEnabled = btn.dataset.nextEnabled === '1';
        btn.disabled = true;
        try {
          await adminToggleMember(btn.dataset.toggleEmail, nextEnabled);
          showToast(nextEnabled ? '멤버를 다시 활성화했습니다.' : '멤버의 공유 AI 권한을 일시 정지했습니다.');
          await loadAdminModalData();
        } catch (err) {
          showToast(err.message, true);
          btn.disabled = false;
        }
      });
    });

    if (typeof adminRefreshCallback === 'function') adminRefreshCallback();
  } catch (err) {
    pendingEl.innerHTML = `<p class="text-xs font-semibold text-rose-700">✕ ${escapeHtml(err.message)}</p>`;
  }
}

export function openAdminModal(onUpdated = null) {
  adminRefreshCallback = onUpdated;
  const modal = document.getElementById('admin-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  loadAdminModalData();
}
