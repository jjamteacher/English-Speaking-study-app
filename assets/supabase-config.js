/**
 * Supabase Public Frontend Configuration (Safe to commit to GitHub Pages)
 * - SUPABASE_ANON_KEY is a public publishable key protected by Row-Level Security (RLS).
 * - NEVER put your GEMINI_API_KEY or SUPABASE_SERVICE_ROLE_KEY here!
 *   GEMINI_API_KEY lives strictly in Supabase Edge Function Secrets (see supabase/SETUP_GUIDE.md).
 */
export const SUPABASE_URL = '';
export const SUPABASE_ANON_KEY = '';

export function isSupabaseConfigured() {
  return Boolean(SUPABASE_URL.trim() && SUPABASE_ANON_KEY.trim());
}
