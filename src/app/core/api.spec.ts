import { TestBed } from '@angular/core/testing';
import { WebsiteApi, authCallbackPath, isAuthCallback, safeSignInReturn } from './api';

describe('Website network boundaries', () => {
  let api: WebsiteApi;
  const fakeFetch = vi.fn();
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [WebsiteApi] });
    api = TestBed.inject(WebsiteApi);
    // Keep this suite independent of the owner's local live/preview configuration.
    api.config.set({ mode: 'preview', apiBaseUrl: '', supabaseUrl: '', publishableKey: '' });
    fakeFetch.mockReset();
    vi.stubGlobal('fetch', fakeFetch);
  });
  afterEach(() => {
    sessionStorage.clear();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });
  function live() {
    api.config.set({
      mode: 'live',
      apiBaseUrl: 'https://api.example.invalid/v1',
      supabaseUrl: 'https://auth.example.invalid',
      publishableKey: 'sb_publishable_example',
    });
  }
  it('preview mode cannot accidentally call any backend', async () => {
    await expect(api.request('/orders', 'POST', {})).rejects.toMatchObject({ code: 'preview' });
    expect(fakeFetch).not.toHaveBeenCalled();
  });
  it('protected resources require authentication before any network request', async () => {
    live();
    await expect(api.request('/reports')).rejects.toMatchObject({ code: 'sign_in' });
    expect(fakeFetch).not.toHaveBeenCalled();
  });
  it('public catalog reads omit credentials and do not attach an auth token', async () => {
    live();
    fakeFetch.mockResolvedValue({ ok: true, status: 200, json: async () => [] });
    await api.request('/catalog/items', 'GET', undefined, undefined, false);
    expect(fakeFetch.mock.calls[0][0]).toBe('https://api.example.invalid/v1/catalog/items');
    const init = fakeFetch.mock.calls[0][1];
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(init.headers).not.toHaveProperty('Authorization');
  });
  it('does not expose raw error bodies containing private data', async () => {
    live();
    const body = vi.fn();
    fakeFetch.mockResolvedValue({ ok: false, status: 500, json: body });
    await expect(
      api.request('/catalog/items', 'GET', undefined, undefined, false),
    ).rejects.toMatchObject({ code: 'http_500' });
    expect(body).not.toHaveBeenCalled();
  });
  it('sanitizes network failures instead of displaying URLs or raw exceptions', async () => {
    live();
    fakeFetch.mockRejectedValue(new Error('SECRET query'));
    await expect(
      api.request('/catalog/items', 'GET', undefined, undefined, false),
    ).rejects.toMatchObject({ code: 'network' });
  });
  it('keeps the raw 422 field paths beside the unchanged message (quick 261201-nha)', async () => {
    live();
    fakeFetch.mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ details: { fields: [{ path: 'email' }, { path: 'email' }] } }),
    });
    await expect(
      api.request('/me', 'PATCH', { email: 'bad' }, undefined, false),
    ).rejects.toMatchObject({
      code: 'validation_error',
      fields: ['email'],
      message: 'Please check email and try again.',
    });
  });
  it('POST /orders 422 names the fields: the body is read once (AUDIT-11)', async () => {
    live();
    fakeFetch.mockResolvedValue(
      new Response(JSON.stringify({ details: { fields: [{ path: 'slot_id' }] } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(
      api.request('/orders', 'POST', { slot_id: 'x' }, 'key-1', false),
    ).rejects.toMatchObject({
      code: 'validation_error',
      fields: ['slot_id'],
      message: 'Please check slot id and try again.',
    });
  });
  it('POST /orders 422 on the cart speaks of the cart, not of a "cart id" (audit 2026-12-23)', async () => {
    live();
    fakeFetch.mockResolvedValue(
      new Response(JSON.stringify({ details: { fields: [{ path: 'cart_id' }] } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(api.request('/orders', 'POST', {}, 'key-1', false)).rejects.toMatchObject({
      code: 'cart_refused',
      message:
        'Your cart needs a change before it can be booked. Check the tests and the details of each patient.',
    });
  });
  it('POST /orders 422 on payment_choice and a PayU attempt 422 on email keep their own messages', async () => {
    live();
    const unprocessable = (path: string) =>
      new Response(JSON.stringify({ details: { fields: [{ path }] } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      });
    fakeFetch.mockResolvedValueOnce(unprocessable('payment_choice'));
    await expect(api.request('/orders', 'POST', {}, 'key-2', false)).rejects.toMatchObject({
      code: 'payment_choice_unavailable',
    });
    fakeFetch.mockResolvedValueOnce(unprocessable('email'));
    await expect(
      api.request(
        '/orders/1a2b3c4d-0000-4000-8000-000000000000/payu/attempts',
        'POST',
        {},
        'key-3',
        false,
      ),
    ).rejects.toMatchObject({ code: 'payu_email_required' });
  });
  it('a 422 without a field list has no field paths', async () => {
    live();
    fakeFetch.mockResolvedValue({ ok: false, status: 422, json: async () => ({}) });
    await expect(
      api.request('/me', 'PATCH', { email: 'bad' }, undefined, false),
    ).rejects.toMatchObject({ code: 'http_422', fields: [] });
  });
  describe('email code routes (quick 261203-mv8)', () => {
    function answer(status: number, body: unknown) {
      fakeFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    const verify = () =>
      api.request('/me/email/verify', 'POST', { code: '123456' }, undefined, false);
    const resend = () => api.request('/me/email/resend', 'POST', undefined, undefined, false);
    it('a wrong code keeps its own code and the code field, and never the server text', async () => {
      live();
      answer(422, {
        code: 'email_code_incorrect',
        message: 'That code is not right. Check the latest email and try again.',
        details: { fields: [{ path: 'code' }], attempts_left: 3 },
      });
      const error = (await verify().catch((e: Error) => e)) as Error;
      expect(error).toMatchObject({ code: 'email_code_incorrect', fields: ['code'] });
      expect(error.message).toBe(
        'That code is not right. Check the latest email from Forum Labs and try again.',
      );
    });
    it('maps the 409 answers to their own codes', async () => {
      live();
      for (const code of ['email_code_expired', 'email_code_locked', 'email_not_pending']) {
        answer(409, { code, message: 'server text with someone@example.test' });
        const error = (await verify().catch((e: Error) => e)) as Error;
        expect(error).toMatchObject({ code, fields: [] });
        expect(error.message).not.toContain('@');
      }
    });
    it('a resend that is too soon is rate_limited, and mail being off is service_unavailable', async () => {
      live();
      answer(429, { code: 'rate_limited', details: { retry_after_seconds: 42 } });
      await expect(resend()).rejects.toMatchObject({ code: 'rate_limited' });
      answer(503, { code: 'service_unavailable', details: { email: 'down' } });
      await expect(resend()).rejects.toMatchObject({ code: 'service_unavailable' });
    });
    it('a malformed code is a validation_error on the code field', async () => {
      live();
      answer(422, { code: 'validation_failed', details: { fields: [{ path: 'code' }] } });
      await expect(verify()).rejects.toMatchObject({
        code: 'validation_error',
        fields: ['code'],
      });
    });
    it('an unknown code on these routes falls back to the status', async () => {
      live();
      answer(409, { code: 'something_else' });
      await expect(verify()).rejects.toMatchObject({ code: 'http_409' });
    });
    it('other routes keep their mapping for the same answers', async () => {
      live();
      answer(409, { code: 'email_code_expired' });
      await expect(api.request('/me', 'PATCH', {}, undefined, false)).rejects.toMatchObject({
        code: 'http_409',
      });
      answer(429, { code: 'rate_limited' });
      await expect(api.request('/me', 'PATCH', {}, undefined, false)).rejects.toMatchObject({
        code: 'http_429',
      });
    });
  });
  it('rejects an expired OAuth callback and erases its verifier and URL code', async () => {
    live();
    history.replaceState(null, '', '/auth/callback?code=expired-code');
    sessionStorage.setItem(
      'forum-web-pkce',
      JSON.stringify({ verifier: 'a'.repeat(43), expiresAt: 1 }),
    );
    await expect(api.finishSignIn()).rejects.toMatchObject({ code: 'sign_in' });
    expect(sessionStorage.getItem('forum-web-pkce')).toBeNull();
    expect(location.search).toBe('');
    expect(fakeFetch).not.toHaveBeenCalled();
    history.replaceState(null, '', '/');
  });
  async function finishSignIn(extra: object = {}) {
    live();
    history.replaceState(null, '', '/auth/callback?code=test-code');
    sessionStorage.setItem(
      'forum-web-pkce',
      JSON.stringify({ verifier: 'a'.repeat(43), expiresAt: Date.now() + 60000 }),
    );
    fakeFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: 'test-access-token', expires_in: 3600, ...extra }),
    });
    await api.finishSignIn();
  }
  it('exchanges the callback code and uses the resulting token only on protected API calls', async () => {
    await finishSignIn();
    expect(fakeFetch.mock.calls[0][0]).toBe(
      'https://auth.example.invalid/auth/v1/token?grant_type=pkce',
    );
    const exchange = fakeFetch.mock.calls[0][1];
    expect(exchange.headers.apikey).toBe('sb_publishable_example');
    expect(JSON.parse(exchange.body)).toEqual({
      auth_code: 'test-code',
      code_verifier: 'a'.repeat(43),
    });
    expect(api.signedIn()).toBe(true);
    expect(sessionStorage.getItem('forum-web-pkce')).toBeNull();
    expect(location.search).toBe('');

    fakeFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'test-user' }) });
    await api.request('/me');
    expect(fakeFetch.mock.calls[1][0]).toBe('https://api.example.invalid/v1/me');
    expect(fakeFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer test-access-token');

    await api.request('/catalog/items', 'GET', undefined, undefined, false);
    expect(fakeFetch.mock.calls[2][1].headers).not.toHaveProperty('Authorization');
  });
  // A page refresh drops everything held in memory; the session kept by the tab brings it back.
  function freshPage() {
    const page = new WebsiteApi();
    page.config.set({
      mode: 'live',
      apiBaseUrl: 'https://api.example.invalid/v1',
      supabaseUrl: 'https://auth.example.invalid',
      publishableKey: 'sb_publishable_example',
    });
    return page;
  }
  function keepSession(expiresAt: number, refresh = 'refresh-1') {
    sessionStorage.setItem(
      'forum-web-session',
      JSON.stringify({ access: 'old-access', refresh, expiresAt }),
    );
  }
  it('keeps the visitor signed in across a page refresh without calling the network', async () => {
    await finishSignIn({ refresh_token: 'refresh-1' });
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const page = freshPage();
    expect(await page.restoreSession()).toBe(true);
    expect(page.signedIn()).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    fakeFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'u' }) });
    await page.request('/me');
    expect(fakeFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer test-access-token');
  });
  it('does not keep a session it could not renew later', async () => {
    await finishSignIn();
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
  });
  it('renews an expired kept session with its refresh token and stores the new one', async () => {
    live();
    keepSession(Date.now() - 1000);
    fakeFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        expires_in: 3600,
        refresh_token: 'refresh-2',
      }),
    });
    const page = freshPage();
    expect(await page.restoreSession()).toBe(true);
    expect(fakeFetch.mock.calls[0][0]).toBe(
      'https://auth.example.invalid/auth/v1/token?grant_type=refresh_token',
    );
    expect(JSON.parse(fakeFetch.mock.calls[0][1].body)).toEqual({ refresh_token: 'refresh-1' });
    expect(JSON.parse(sessionStorage.getItem('forum-web-session')!).refresh).toBe('refresh-2');
    fakeFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    await page.request('/me');
    expect(fakeFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer new-access');
  });
  it('renews once when several protected calls start together, because the token is single-use', async () => {
    live();
    keepSession(Date.now() - 1000);
    const page = freshPage();
    fakeFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        expires_in: 3600,
        refresh_token: 'refresh-2',
      }),
    });
    fakeFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    await Promise.all([page.request('/me'), page.request('/reports'), page.request('/orders')]);
    const renewals = fakeFetch.mock.calls.filter((c) =>
      String(c[0]).includes('grant_type=refresh_token'),
    );
    expect(renewals).toHaveLength(1);
  });
  it('signs the visitor out and forgets the session when the refresh token is refused', async () => {
    live();
    keepSession(Date.now() - 1000);
    fakeFetch.mockResolvedValueOnce({ ok: false, status: 400 });
    const page = freshPage();
    expect(await page.restoreSession()).toBe(false);
    expect(page.signedIn()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    await expect(page.request('/me')).rejects.toMatchObject({ code: 'sign_in' });
  });
  it('keeps the kept session when the renewal only failed because the network was down', async () => {
    live();
    keepSession(Date.now() - 1000);
    fakeFetch.mockRejectedValueOnce(new Error('offline'));
    const page = freshPage();
    expect(await page.restoreSession()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).not.toBeNull();
  });
  it('ignores a damaged kept session instead of failing', async () => {
    live();
    sessionStorage.setItem('forum-web-session', '{not json');
    expect(await freshPage().restoreSession()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    sessionStorage.setItem('forum-web-session', JSON.stringify({ access: 5 }));
    expect(await freshPage().restoreSession()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    expect(fakeFetch).not.toHaveBeenCalled();
  });
  it('erases the kept session on sign-out', async () => {
    await finishSignIn({ refresh_token: 'refresh-1' });
    expect(sessionStorage.getItem('forum-web-session')).not.toBeNull();
    api.clearSession();
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    expect(await freshPage().restoreSession()).toBe(false);
  });
  it('clears a refused session and blocks further protected calls before the network', async () => {
    await finishSignIn();
    fakeFetch.mockResolvedValueOnce({ ok: false, status: 401 });
    await expect(api.request('/me')).rejects.toMatchObject({ code: 'sign_in' });
    expect(api.signedIn()).toBe(false);
    const calls = fakeFetch.mock.calls.length;
    await expect(api.request('/reports')).rejects.toMatchObject({ code: 'sign_in' });
    expect(fakeFetch).toHaveBeenCalledTimes(calls);
  });
  it('returns to /reports after sign-in and refuses anything near it (I8)', async () => {
    expect(safeSignInReturn('/reports')).toBe('/reports');
    expect(safeSignInReturn('/reports/x')).toBeNull();
    live();
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });
    await api.signIn('/reports');
    expect(JSON.parse(sessionStorage.getItem('forum-web-pkce')!).returnTo).toBe('/reports');
    await api.signIn('/reports-evil');
    expect(JSON.parse(sessionStorage.getItem('forum-web-pkce')!).returnTo).toBeUndefined();
  });
  const transientRefresh: [string, () => void][] = [
    ['503', () => fakeFetch.mockResolvedValueOnce({ ok: false, status: 503 })],
    ['429', () => fakeFetch.mockResolvedValueOnce({ ok: false, status: 429 })],
    ['a network failure', () => fakeFetch.mockRejectedValueOnce(new Error('offline'))],
  ];
  it.each(transientRefresh)(
    'a refresh call failing with %s keeps the session and asks to retry (I7)',
    async (_label, fail) => {
      live();
      keepSession(Date.now() - 1000);
      fail();
      const page = freshPage();
      await expect(page.request('/me')).rejects.toMatchObject({ code: 'network' });
      expect(sessionStorage.getItem('forum-web-session')).not.toBeNull();
      expect(
        fakeFetch.mock.calls.filter((c) => String(c[0]).startsWith('https://api.example.invalid')),
      ).toHaveLength(0);
    },
  );
  it.each([400, 401])(
    'a refresh call refused with %s signs the visitor out (I7)',
    async (status) => {
      live();
      keepSession(Date.now() - 1000);
      fakeFetch.mockResolvedValueOnce({ ok: false, status });
      const page = freshPage();
      await expect(page.request('/me')).rejects.toMatchObject({ code: 'sign_in' });
      expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    },
  );
  it('accessToken after a temporary refresh failure returns null and keeps the session (I7)', async () => {
    live();
    keepSession(Date.now() - 1000);
    fakeFetch.mockResolvedValueOnce({ ok: false, status: 503 });
    const page = freshPage();
    expect(await page.accessToken()).toBeNull();
    expect(sessionStorage.getItem('forum-web-session')).not.toBeNull();
  });
  it('a renewal that finishes after sign-out cannot sign the visitor back in (S3)', async () => {
    live();
    keepSession(Date.now() - 1000);
    let reply!: (value: unknown) => void;
    fakeFetch.mockReturnValueOnce(new Promise((r) => (reply = r)));
    const page = freshPage();
    const pending = page.request('/me');
    page.signOut();
    reply({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'late', expires_in: 3600, refresh_token: 'refresh-2' }),
    });
    await expect(pending).rejects.toMatchObject({ code: 'sign_in' });
    expect(page.signedIn()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
  });
  it('sign-out clears the session at once and revokes it at Supabase (S3)', async () => {
    await finishSignIn({ refresh_token: 'refresh-1' });
    fakeFetch.mockResolvedValueOnce({ ok: true, status: 204 });
    api.signOut();
    expect(api.signedIn()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    const [url, init] = fakeFetch.mock.calls[1];
    expect(url).toBe('https://auth.example.invalid/auth/v1/logout?scope=local');
    expect(init.method).toBe('POST');
    expect(init.headers.apikey).toBe('sb_publishable_example');
    expect(init.headers.Authorization).toBe('Bearer test-access-token');
    expect(init.credentials).toBe('omit');
    expect(init.keepalive).toBe(true);
    fakeFetch.mockClear();
    api.signOut();
    expect(fakeFetch).not.toHaveBeenCalled();
  });
  it('a failing logout call never breaks sign-out (S3)', async () => {
    await finishSignIn();
    fakeFetch.mockRejectedValueOnce(new Error('offline'));
    expect(() => api.signOut()).not.toThrow();
    await Promise.resolve();
    expect(api.signedIn()).toBe(false);
    await finishSignIn();
    fakeFetch.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(() => api.signOut()).not.toThrow();
    expect(api.signedIn()).toBe(false);
  });
  it.each(['account_blocked', 'account_closed'])(
    'a 403 %s signs the visitor out with a support message (S2)',
    async (code) => {
      await finishSignIn({ refresh_token: 'refresh-1' });
      fakeFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ code, message: 'internal', details: {} }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await expect(api.request('/me')).rejects.toMatchObject({
        code,
        message: 'This account is not available. Please contact Forum Labs support.',
      });
      expect(api.signedIn()).toBe(false);
      expect(sessionStorage.getItem('forum-web-session')).toBeNull();
    },
  );
  it('an ordinary 403 keeps the session (S2)', async () => {
    await finishSignIn({ refresh_token: 'refresh-1' });
    fakeFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'forbidden', message: 'x' }), { status: 403 }),
    );
    await expect(api.request('/me')).rejects.toMatchObject({ code: 'http_403' });
    expect(api.signedIn()).toBe(true);
    expect(sessionStorage.getItem('forum-web-session')).not.toBeNull();
  });
});

describe('Sign-in return address', () => {
  it('is /auth/callback at a domain root', () => {
    expect(authCallbackPath('https://example.test/')).toBe('/auth/callback');
  });
  it('follows the base path when the site is served from a sub-path', () => {
    expect(authCallbackPath('https://gokulnarayana-30.github.io/forum-website/')).toBe(
      '/forum-website/auth/callback',
    );
  });
  it('recognises the callback page at the root and under a sub-path, and nothing else', () => {
    const pages = 'https://gokulnarayana-30.github.io/forum-website/';
    expect(isAuthCallback('/auth/callback', 'https://example.test/')).toBe(true);
    expect(isAuthCallback('/forum-website/auth/callback', pages)).toBe(true);
    // A root-style address is not the callback when the site lives under /forum-website/.
    expect(isAuthCallback('/auth/callback', pages)).toBe(false);
    expect(isAuthCallback('/forum-website/cart', pages)).toBe(false);
  });
});
