/**
 * Supabase URL and anon key for the server-side client factories
 * (routeSupabase.ts and requestSupabase.ts).
 *
 * Placeholders keep module load and `next build` page-data collection from
 * throwing when the env vars are missing; real calls then fail loudly.
 * proxy.ts checks hasSupabaseEnv() first and fails closed on protected routes.
 * Read at call time, so tests and the build stub can set them after import.
 */
const PLACEHOLDER_URL = "https://placeholder.supabase.invalid";
const PLACEHOLDER_KEY = "placeholder-key";

export function supabaseUrl(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_URL || PLACEHOLDER_URL;
}

export function supabaseAnonKey(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_KEY || PLACEHOLDER_KEY;
}

export function hasSupabaseEnv(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_KEY);
}
