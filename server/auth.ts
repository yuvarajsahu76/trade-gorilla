/**
 * Optional Supabase Auth verification.
 *
 * When SUPABASE_URL and SUPABASE_ANON_KEY are configured the API requires a
 * bearer access token on every request, and the paper account is keyed to the
 * verified Supabase user id. Without them the app runs in single-user local mode.
 */
export interface AuthContext {
  userId: string;
  email: string | null;
}

const cache = new Map<string, { ctx: AuthContext; at: number }>();
const TTL_MS = 60_000;

export function supabaseAuthConfig(): { url: string; anonKey: string } | null {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;
  return { url: url.replace(/\/$/, ''), anonKey };
}

export async function verifySupabaseToken(token: string): Promise<AuthContext | null> {
  const config = supabaseAuthConfig();
  if (!config) return null;
  const cached = cache.get(token);
  if (cached && Date.now() - cached.at < TTL_MS) return cached.ctx;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${config.url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: config.anonKey },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const user = (await response.json()) as { id?: string; email?: string };
    if (!user.id) return null;
    const ctx: AuthContext = { userId: user.id, email: user.email ?? null };
    cache.set(token, { ctx, at: Date.now() });
    return ctx;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export const LOCAL_USER: AuthContext = { userId: 'local-user', email: null };
