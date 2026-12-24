/**
 * Supabase Public Frontend Configuration (Safe to commit to GitHub Pages)
 * - Uses Supabase's public publishable key protected by Row-Level Security (RLS).
 * - NEVER put your GEMINI_API_KEY or SUPABASE_SERVICE_ROLE_KEY here!
 *   GEMINI_API_KEY lives strictly in Supabase Edge Function Secrets.
 */
export const SUPABASE_URL = 'https://hezpkbnukkkcltfvhahm.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_TX8RBOXPZztlgvB3ZnOGZQ_bklbWAh8';

export function isSupabaseConfigured() {
  return Boolean(SUPABASE_URL.trim() && SUPABASE_ANON_KEY.trim());
}
