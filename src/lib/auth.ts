const TOKEN_KEY = 'tradegorilla.token';
const EMAIL_KEY = 'tradegorilla.email';

export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '');
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';
export const authEnabled = Boolean(supabaseUrl && supabaseAnonKey);

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getEmail(): string | null {
  try {
    return localStorage.getItem(EMAIL_KEY);
  } catch {
    return null;
  }
}

function storeSession(accessToken: string, email: string) {
  try {
    localStorage.setItem(TOKEN_KEY, accessToken);
    localStorage.setItem(EMAIL_KEY, email);
  } catch {
    /* private mode: session lasts for the tab only */
  }
}

export function signOut() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EMAIL_KEY);
  } catch {
    /* ignore */
  }
}

async function authRequest(path: string, body: Record<string, unknown>): Promise<{ access_token: string; user?: { email?: string } }> {
  const response = await fetch(`${supabaseUrl}/auth/v1/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: supabaseAnonKey },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => null)) as { access_token?: string; user?: { email?: string }; msg?: string; error_description?: string } | null;
  if (!response.ok || !payload?.access_token) {
    throw new Error(payload?.msg || payload?.error_description || 'Sign-in failed.');
  }
  storeSession(payload.access_token, payload.user?.email ?? String(body.email ?? ''));
  return payload as { access_token: string; user?: { email?: string } };
}

export function signIn(email: string, password: string) {
  return authRequest('token?grant_type=password', { email, password });
}

export function signUp(email: string, password: string) {
  return authRequest('signup', { email, password });
}
