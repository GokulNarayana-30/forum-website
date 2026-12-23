import { Injectable, signal } from '@angular/core';
import { Config } from './models';
import { publicConfig } from './public-config';

export class WebsiteError extends Error {
  constructor(
    public code: string,
    message = 'We could not complete that request. Please try again.',
    /** The request fields a 422 named (for example 'email'), so a form can mark them. */
    public fields: string[] = [],
  ) {
    super(message);
  }
}
/**
 * The session that asked has ended since (signed out, expired, refused, or someone else signed in), so its
 * answer was thrown away: it belongs to nobody on this page any more (audit 2026-12-20, C2).
 */
export class SessionEndedError extends WebsiteError {
  constructor() {
    super('sign_in', 'Please sign in again to continue.');
  }
}
/** What a Supabase Auth phone-code error means to the visitor. */
export function phoneErrorMessage(code: string, status: number): string {
  if (code === 'phone_exists')
    return 'This number is already used by another account. Sign in with it instead.';
  if (code === 'otp_expired' || code === 'invalid_credentials')
    return 'That code didn’t match or has expired. Check it or ask for a new one.';
  if (code.startsWith('over_') || status === 429)
    return 'Too many codes requested. Please wait a minute and try again.';
  if (code === 'sms_send_failed' || code === 'hook_timeout' || code === 'unexpected_failure')
    return 'We couldn’t send the code. Please try again in a minute.';
  return 'We couldn’t complete that. Please check the number and try again.';
}
/**
 * Where Google sends the visitor back to. It follows the page's <base href>, so it is
 * /auth/callback at a domain root and /forum-website/auth/callback on GitHub Pages.
 */
export function authCallbackPath(
  baseUri: string = document.querySelector('base')?.href ?? location.origin + '/',
): string {
  return new URL('auth/callback', baseUri).pathname;
}
/** Whether [pathname] is the page Google returns the visitor to, at whatever base path the site is served from. */
export function isAuthCallback(pathname: string = location.pathname, baseUri?: string): boolean {
  return pathname === authCallbackPath(baseUri);
}

// The signed-in session lives in this tab's session storage: it survives a refresh and is erased
// when the tab or browser closes. It is never written to local storage.
const SESSION_KEY = 'forum-web-session';
// A token this close to its end is renewed first, so a request never leaves with one that expires mid-flight.
const RENEW_MARGIN_MS = 30000;

export const ALLOWED_SIGN_IN_RETURNS = [
  '/chat',
  '/cart',
  '/checkout',
  '/bookings',
  '/reports',
] as const;
export type SafeSignInReturn = (typeof ALLOWED_SIGN_IN_RETURNS)[number];

export function safeSignInReturn(next: string | null | undefined): SafeSignInReturn | null {
  if (typeof next !== 'string') return null;
  const trimmed = next.trim();
  return (ALLOWED_SIGN_IN_RETURNS as readonly string[]).includes(trimmed)
    ? (trimmed as SafeSignInReturn)
    : null;
}

/** What a blocked or closed account sees; the API's own text is never shown (audit S2). */
export const ACCOUNT_UNAVAILABLE_MESSAGE =
  'This account is not available. Please contact Forum Labs support.';
/** True for the API's 403 answers that mean the account can no longer be used. */
/** The parts of an API error body the website reads. */
interface ErrorBody {
  code?: unknown;
  details?: { fields?: { path?: unknown }[] };
}
/** The website's own sentence for each answer of the email code routes (quick 261203-mv8). */
const EMAIL_CODE_MESSAGES: Record<string, string> = {
  email_code_incorrect:
    'That code is not right. Check the latest email from Forum Labs and try again.',
  email_code_expired: 'This code has expired. Send a new code.',
  email_code_locked: 'Too many wrong tries. Send a new code.',
  email_not_pending: 'There is no email waiting for a code.',
  rate_limited: 'Please wait a moment before asking for another code.',
  service_unavailable: 'We could not send a code right now. Try again in a few minutes.',
};
function emailCodeError(status: number, body: ErrorBody | null): WebsiteError {
  const fields = [
    ...new Set(
      (Array.isArray(body?.details?.fields) ? body.details.fields : [])
        .map((f) => (typeof f?.path === 'string' ? f.path : ''))
        .filter(Boolean),
    ),
  ];
  const code = typeof body?.code === 'string' ? body.code : '';
  if (Object.hasOwn(EMAIL_CODE_MESSAGES, code))
    return new WebsiteError(code, EMAIL_CODE_MESSAGES[code], fields);
  if (status === 422 && fields.length > 0)
    return new WebsiteError('validation_error', 'Enter the 6-digit code.', fields);
  return new WebsiteError(
    `http_${status}`,
    status === 429
      ? 'Too many requests. Please wait before trying again.'
      : 'The request was not accepted. Check your details or try again.',
  );
}
/** An answer that may hide a change the server already made: network, unreadable, 409 or 5xx (audit I6). */
export function isUncertainAnswer(err: unknown): boolean {
  if (!(err instanceof WebsiteError)) return false;
  return (
    err.code === 'network' ||
    err.code === 'response' ||
    err.code === 'http_409' ||
    /^http_5\d\d$/.test(err.code)
  );
}

export function isAccountUnavailable(error: unknown): boolean {
  return (
    error instanceof WebsiteError &&
    (error.code === 'account_blocked' || error.code === 'account_closed')
  );
}

/**
 * How a renewal ended. 'transient' (offline, 5xx, 429...) keeps the stored session; 'rejected' (400/401/403)
 * erases it; 'stale' means the visitor signed out while it was running, so its answer was discarded.
 */
type RenewOutcome = 'none' | 'renewed' | 'rejected' | 'transient' | 'stale';

interface StoredSession {
  access: string;
  refresh: string;
  expiresAt: number;
}

@Injectable({ providedIn: 'root' })
export class WebsiteApi {
  readonly config = signal<Config>(publicConfig);
  readonly signedIn = signal(false);
  private token: string | null = null;
  private expiresAt = 0;
  private pendingReturnTo: SafeSignInReturn | null = null;
  async configure(): Promise<void> {
    const c = publicConfig;
    if (!['preview', 'live'].includes(c.mode)) throw new WebsiteError('configuration');
    if (c.mode === 'live') {
      for (const value of [c.apiBaseUrl, c.supabaseUrl]) {
        const u = new URL(value);
        if (
          u.protocol !== 'https:' &&
          !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
        )
          throw new WebsiteError('configuration');
        if (u.username || u.password || u.search || u.hash) throw new WebsiteError('configuration');
      }
      if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.publishableKey))
        throw new WebsiteError('configuration');
    }
    this.config.set(c);
  }
  /**
   * One API call. A signed-in call belongs to the session that started it: when that session ends
   * meanwhile, its answer, refusal or failure is dropped ([SessionEndedError]), so a late answer never
   * reaches the next visitor's page and a late 401 never signs them out (audit 2026-12-20, C2).
   */
  async request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    key?: string,
    authenticated = true,
  ): Promise<T> {
    if (this.config().mode !== 'live') throw new WebsiteError('preview');
    const session = this.sessionGeneration;
    const checkSession = () => {
      if (authenticated && session !== this.sessionGeneration) throw new SessionEndedError();
    };
    const errorBody = async () => {
      const parsed = (await r.json().catch(() => null)) as ErrorBody | null;
      checkSession();
      return parsed;
    };
    if (authenticated && (!this.token || Date.now() >= this.expiresAt - RENEW_MARGIN_MS)) {
      const outcome = await this.renewFromStore();
      checkSession();
      if (!this.token || Date.now() >= this.expiresAt) {
        // A temporary Auth problem keeps the stored session so a retry can still renew it (audit I7).
        if (outcome === 'transient')
          throw new WebsiteError(
            'network',
            'We could not reach the sign-in service. Please check your connection and try again.',
          );
        this.clearSession();
        throw new WebsiteError('sign_in', 'Please sign in again to continue.');
      }
    }
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (authenticated) headers['Authorization'] = `Bearer ${this.token}`;
    if (key) headers['Idempotency-Key'] = key;
    let r: Response;
    try {
      r = await fetch(this.config().apiBaseUrl.replace(/\/$/, '') + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      checkSession();
      throw new WebsiteError(
        'network',
        'Connection interrupted. Your booking may still be processing. Retry the same request to check safely.',
      );
    }
    checkSession();
    if (r.status === 401) {
      this.clearSession();
      throw new WebsiteError('sign_in', 'Please sign in again to continue.');
    }
    if (r.status === 403) {
      // A blocked or closed account is signed out at once (audit S2); other 403s are unchanged.
      const denied = await errorBody();
      if (denied?.code === 'account_blocked' || denied?.code === 'account_closed') {
        this.clearSession();
        throw new WebsiteError(denied.code, ACCOUNT_UNAVAILABLE_MESSAGE);
      }
      throw new WebsiteError(
        'http_403',
        'The request was not accepted. Check your details or try again.',
      );
    }
    // A response body can be read only once: a 422 is parsed here and reused below (AUDIT-11).
    const unprocessable = r.status === 422 ? await errorBody() : null;
    if (
      r.status === 422 &&
      method === 'POST' &&
      (path === '/orders' || /^\/orders\/[0-9a-f-]+\/payu\/attempts$/i.test(path))
    ) {
      const fields = unprocessable?.details?.fields;
      if (Array.isArray(fields)) {
        if (path !== '/orders' && fields.some((field) => field?.path === 'email')) {
          throw new WebsiteError(
            'payu_email_required',
            'Enter an email address to continue online payment.',
          );
        }
        if (path === '/orders' && fields.some((field) => field?.path === 'cart_id')) {
          throw new WebsiteError(
            'cart_refused',
            'Your cart needs a change before it can be booked. Check the tests and the details of each patient.',
          );
        }
        if (path === '/orders' && fields.some((field) => field?.path === 'payment_choice')) {
          throw new WebsiteError(
            'payment_choice_unavailable',
            'Online payment is unavailable. Review payment at collection.',
          );
        }
      }
    }
    if (!r.ok && path.startsWith('/me/email/')) {
      // The email code routes answer with their own codes; the website shows its own sentences,
      // never the server text (quick 261203-mv8).
      throw emailCodeError(r.status, r.status === 422 ? unprocessable : await errorBody());
    }
    if (!r.ok) {
      if (r.status === 422) {
        const paths = [
          ...new Set(
            (unprocessable?.details?.fields ?? [])
              .map((f) => (typeof f?.path === 'string' ? f.path : ''))
              .filter(Boolean),
          ),
        ];
        const fields = paths.map((path) => path.replaceAll('_', ' '));
        if (fields.length > 0) {
          throw new WebsiteError(
            'validation_error',
            `Please check ${[...new Set(fields)].join(', ')} and try again.`,
            paths,
          );
        }
      }
      throw new WebsiteError(
        `http_${r.status}`,
        r.status === 429
          ? 'Too many requests. Please wait before trying again.'
          : 'The request was not accepted. Check your details or try again.',
      );
    }
    if (r.status === 204) return undefined as T;
    let answer: T;
    try {
      answer = (await r.json()) as T;
    } catch {
      checkSession();
      throw new WebsiteError('response');
    }
    checkSession();
    return answer;
  }
  async signIn(next?: string | null): Promise<void> {
    const cfg = this.config();
    if (cfg.mode !== 'live') throw new WebsiteError('preview');
    const returnTo = safeSignInReturn(next);
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const encode = (b: Uint8Array) =>
      btoa(String.fromCharCode(...b))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const verifier = encode(bytes);
    const challenge = encode(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
    );
    sessionStorage.setItem(
      'forum-web-pkce',
      JSON.stringify({
        verifier,
        expiresAt: Date.now() + 600000,
        ...(returnTo ? { returnTo } : {}),
      }),
    );
    const u = new URL(cfg.supabaseUrl + '/auth/v1/authorize');
    u.search = new URLSearchParams({
      provider: 'google',
      redirect_to: location.origin + authCallbackPath(),
      code_challenge: challenge,
      code_challenge_method: 's256',
    }).toString();
    location.assign(u.toString());
  }
  async finishSignIn(): Promise<void> {
    const url = new URL(location.href);
    const code = url.searchParams.get('code');
    // Supabase reports provider problems in the query or the hash (never contains tokens in these fields).
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const providerError =
      url.searchParams.get('error_description') ?? hash.get('error_description');
    history.replaceState(null, '', authCallbackPath());
    let stored: { verifier?: string; expiresAt?: number; returnTo?: string } = {};
    try {
      stored = JSON.parse(sessionStorage.getItem('forum-web-pkce') ?? '{}');
    } catch {
      /* fail closed */
    }
    sessionStorage.removeItem('forum-web-pkce');
    this.pendingReturnTo = safeSignInReturn(stored.returnTo);
    const fail = (reason: string, message: string): never => {
      console.warn('[forum-web] sign-in stopped:', reason);
      throw new WebsiteError('sign_in', message);
    };
    if (providerError)
      fail('provider_error', 'Google sign-in was refused: ' + providerError.slice(0, 160));
    if (!code)
      fail(
        'no_code',
        'Sign-in did not return a code. Check the Supabase redirect URL list, then start again.',
      );
    if (url.pathname !== authCallbackPath())
      fail('wrong_path', 'Sign-in expired. Please start again.');
    if (!/^[\w-]{43,128}$/.test(stored.verifier ?? ''))
      fail(
        'no_verifier',
        'Sign-in started in a different browser tab or address (use the same address, such as 127.0.0.1, for the whole sign-in). Please start again.',
      );
    if (!(stored.expiresAt! > Date.now()))
      fail('verifier_expired', 'Sign-in expired. Please start again.');
    const c = this.config();
    const r = await fetch(c.supabaseUrl + '/auth/v1/token?grant_type=pkce', {
      method: 'POST',
      headers: { apikey: c.publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: stored.verifier }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (!r.ok)
      throw new WebsiteError('sign_in', 'Sign-in could not be completed. Please try again.');
    const data = (await r.json()) as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
    };
    if (typeof data.access_token !== 'string' || !Number.isFinite(data.expires_in))
      throw new WebsiteError('sign_in');
    this.sessionGeneration++;
    this.adopt(data.access_token, data.expires_in, data.refresh_token);
  }
  consumeSignInReturn(): SafeSignInReturn | null {
    const target = this.pendingReturnTo;
    this.pendingReturnTo = null;
    return target;
  }
  /** Mobile sign-in, step 1: Supabase texts a 6-digit code to [phone] (+91..., through the Send SMS hook). */
  async sendPhoneOtp(phone: string): Promise<void> {
    await this.auth('/otp', 'POST', { phone }, false);
  }
  /** Mobile sign-in, step 2: a right code signs the visitor in. */
  async verifyPhoneOtp(phone: string, code: string): Promise<void> {
    const data = await this.auth('/verify', 'POST', { type: 'sms', phone, token: code }, false);
    // A new sign-in: whatever an earlier session still waits for is not this visitor's.
    this.sessionGeneration++;
    this.adoptSession(data);
  }
  /** Mobile verification of a signed-in account (for example Google): Supabase texts a code to [phone]. */
  async requestPhoneChange(phone: string): Promise<void> {
    await this.auth('/user', 'PUT', { phone }, true);
  }
  /** A right code confirms [phone] on the signed-in account. */
  async verifyPhoneChange(phone: string, code: string): Promise<void> {
    const data = await this.auth(
      '/verify',
      'POST',
      { type: 'phone_change', phone, token: code },
      true,
    );
    if (typeof data['access_token'] === 'string') this.adoptSession(data);
  }
  private adoptSession(data: Record<string, unknown>): void {
    const access = data['access_token'];
    const expires = data['expires_in'];
    const refresh = data['refresh_token'];
    if (typeof access !== 'string' || typeof expires !== 'number' || !Number.isFinite(expires))
      throw new WebsiteError('sign_in');
    this.adopt(access, expires, typeof refresh === 'string' ? refresh : undefined);
  }
  /** One Supabase Auth call; its error code becomes a plain message (never the server's own text). */
  private async auth(
    path: string,
    method: 'POST' | 'PUT',
    body: unknown,
    withSession: boolean,
  ): Promise<Record<string, unknown>> {
    const c = this.config();
    if (c.mode !== 'live') throw new WebsiteError('preview');
    const headers: Record<string, string> = {
      apikey: c.publishableKey,
      'Content-Type': 'application/json',
    };
    const session = this.sessionGeneration;
    // A late answer (it can carry new tokens) never brings back a session that ended (C2).
    const checkSession = () => {
      if (withSession && session !== this.sessionGeneration) throw new SessionEndedError();
    };
    if (withSession) {
      const token = await this.accessToken();
      checkSession();
      if (!token) throw new WebsiteError('sign_in', 'Please sign in again to continue.');
      headers['Authorization'] = `Bearer ${token}`;
    }
    let r: Response;
    try {
      r = await fetch(c.supabaseUrl + '/auth/v1' + path, {
        method,
        headers,
        body: JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      checkSession();
      throw new WebsiteError('network', 'Connection interrupted. Please try again.');
    }
    let data: Record<string, unknown> = {};
    try {
      data = (await r.json()) as Record<string, unknown>;
    } catch {
      /* an empty answer */
    }
    checkSession();
    if (!r.ok) {
      const code = String(data['error_code'] ?? data['code'] ?? data['error'] ?? 'unknown');
      throw new WebsiteError(code, phoneErrorMessage(code, r.status));
    }
    return data;
  }
  /** Brings a session kept by this tab back after a page refresh. True when the visitor is signed in. */
  /** Returns an active access token in live mode, renewing through the stored refresh token when needed. */
  async accessToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
    if (this.config().mode !== 'live') return null;
    let outcome: RenewOutcome | null = null;
    const session = this.sessionGeneration;
    if (options?.forceRefresh || !this.token || Date.now() >= this.expiresAt - RENEW_MARGIN_MS) {
      outcome = await this.renewFromStore();
      // Signed out meanwhile: the caller never gets the next visitor's token (C2).
      if (session !== this.sessionGeneration) return null;
    }
    if (!this.token || Date.now() >= this.expiresAt) {
      // A temporary Auth problem keeps the stored session for a later try (audit I7).
      if (outcome !== 'transient') this.clearSession();
      return null;
    }
    return this.token;
  }
  async restoreSession(): Promise<boolean> {
    if (this.config().mode !== 'live') return false;
    const stored = this.readStored();
    if (!stored) return false;
    if (stored.expiresAt - RENEW_MARGIN_MS > Date.now()) {
      this.token = stored.access;
      this.expiresAt = stored.expiresAt;
      this.signedIn.set(true);
      return true;
    }
    await this.renewFromStore();
    return this.signedIn();
  }
  /**
   * Signs out of this tab at once, then asks Supabase to revoke this session's refresh token
   * (scope=local, so the phone app stays signed in). Fire-and-forget: it never blocks or fails sign-out.
   */
  signOut(): void {
    const token = this.token;
    const c = this.config();
    this.clearSession();
    if (c.mode !== 'live' || !token) return;
    try {
      void Promise.resolve(
        fetch(c.supabaseUrl + '/auth/v1/logout?scope=local', {
          method: 'POST',
          headers: { apikey: c.publishableKey, Authorization: `Bearer ${token}` },
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          keepalive: true,
        }),
      ).catch(() => undefined);
    } catch {
      /* the local sign-out already happened */
    }
  }
  /**
   * Which session this is. Bumped on every sign-out and on every new sign-in, so a renewal started before it
   * cannot save the session again (audit S3) and an answer to the earlier session is dropped (C2). Renewing the
   * token of the same session does not change it.
   */
  private sessionGeneration = 0;
  clearSession(): void {
    this.sessionGeneration++;
    this.token = null;
    this.expiresAt = 0;
    this.signedIn.set(false);
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* storage unavailable: nothing was kept */
    }
  }
  private renewing: Promise<RenewOutcome> | null = null;
  private adopt(access: string, expiresInSeconds: number, refresh?: string): void {
    this.token = access;
    this.expiresAt = Date.now() + expiresInSeconds * 1000;
    this.signedIn.set(true);
    // Without a refresh token the session cannot be renewed, so it is not kept across a refresh.
    if (typeof refresh !== 'string' || !refresh) return;
    const kept: StoredSession = { access, refresh, expiresAt: this.expiresAt };
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(kept));
    } catch {
      /* storage unavailable: the session just lasts until this page closes */
    }
  }
  private readStored(): StoredSession | null {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as Partial<StoredSession>;
      if (
        typeof s.access === 'string' &&
        typeof s.refresh === 'string' &&
        typeof s.expiresAt === 'number'
      )
        return s as StoredSession;
    } catch {
      /* unreadable: treated as signed out */
    }
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* nothing to clear */
    }
    return null;
  }
  /** Renews the kept session with its refresh token. One renewal at a time: the token is single-use. */
  private renewFromStore(): Promise<RenewOutcome> {
    if (!this.renewing) {
      const run: Promise<RenewOutcome> = this.renew().finally(() => {
        // Only drop the shared renewal if it is still this one.
        if (this.renewing === run) this.renewing = null;
      });
      this.renewing = run;
    }
    return this.renewing;
  }
  private async renew(): Promise<RenewOutcome> {
    const stored = this.readStored();
    if (!stored) return 'none';
    const c = this.config();
    const generation = this.sessionGeneration;
    let r: Response;
    try {
      r = await fetch(c.supabaseUrl + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: c.publishableKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: stored.refresh }),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      // Offline or slow: keep the stored session so a later try can still renew it.
      return generation === this.sessionGeneration ? 'transient' : 'stale';
    }
    if (generation !== this.sessionGeneration) return 'stale';
    if (!r.ok) {
      if (r.status === 400 || r.status === 401 || r.status === 403) {
        // Supabase refused the refresh token (used, expired or revoked): the visitor must sign in again.
        this.clearSession();
        return 'rejected';
      }
      // 5xx, 429 and the like are temporary: keep the stored session (audit I7).
      return 'transient';
    }
    type Renewed = { access_token?: string; expires_in?: number; refresh_token?: string };
    let data: Renewed | null;
    try {
      data = (await r.json()) as Renewed | null;
    } catch {
      data = null;
    }
    // Signed out while the answer was read: discard it, never save the session again (audit S3).
    if (generation !== this.sessionGeneration) return 'stale';
    if (!data || typeof data.access_token !== 'string' || !Number.isFinite(data.expires_in)) {
      this.clearSession();
      return 'rejected';
    }
    this.adopt(data.access_token, data.expires_in!, data.refresh_token ?? stored.refresh);
    return 'renewed';
  }
}
