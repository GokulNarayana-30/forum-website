import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { WebsiteApi } from './api';
import { WebsiteStore } from './store';
import { ReportsList } from '../pages/reports-list';

/**
 * Audit 2026-12-20, C2: an answer that arrives after its session ended belongs to nobody on the page. These
 * tests use the real store and the real API client over a small pretend server with two customers.
 */
describe('A late answer never reaches the next customer (C2)', () => {
  const API = 'https://api.example.invalid/v1';
  const AUTH = 'https://auth.example.invalid/auth/v1';
  const report = (who: 'a' | 'b') => ({
    id: `rep-${who}`,
    patient_first_name: who === 'a' ? 'Asha' : 'Ravi',
    test_name: who === 'a' ? 'CBC' : 'LFT',
    status: 'ready',
    version: 1,
  });
  const order = (who: 'a' | 'b') => ({
    id: `order-${who}`,
    booking_ref: `FL-${who}`,
    status: 'confirmed',
    total_paise: 10000,
    patients: [],
  });

  let api: WebsiteApi;
  let store: WebsiteStore;
  let nextSignIn: 'a' | 'b';
  /** Answers the test holds back, by path; each is sent with [answer]. */
  let held: Map<string, (r: Response | Error) => void>;
  let hold: Set<string>;
  let calls: string[];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  function serve(url: string, init: RequestInit): Response {
    const token = new Headers(init.headers).get('Authorization');
    if (url === AUTH + '/verify') {
      const { type } = JSON.parse(String(init.body)) as { type: string };
      const who = type === 'sms' ? nextSignIn : token === 'Bearer token-a' ? 'a' : 'b';
      return json({ access_token: `token-${who}`, expires_in: 3600, refresh_token: `r-${who}` });
    }
    if (url === AUTH + '/token?grant_type=refresh_token')
      return json({ access_token: 'token-a', expires_in: 3600, refresh_token: 'r-a2' });
    if (url.startsWith(AUTH)) return json({});
    const path = url.slice(API.length);
    const who = token === 'Bearer token-a' ? 'a' : 'b';
    switch (path) {
      case '/me':
        return json({ id: `owner-${who}`, name: who, relation: 'self', email: `${who}@x.test` });
      case '/me/family':
      case '/me/addresses':
        return json([]);
      case '/cart/snapshot':
        return json({ cart: { lines: [] }, people: [], issues: [], quote: null });
      case '/checkout/policy':
        return json({ cancellation_policy: 'Policy', online_payment_enabled: true });
      case '/reports':
        return json([report(who)]);
      case '/orders':
        return json([order(who)]);
      case '/reports/rep-a/document-links':
        return json({
          source: 'https://files.example.invalid/a',
          expires_at: new Date(Date.now() + 60000).toISOString(),
          version: 1,
        });
      default:
        return json({});
    }
  }

  beforeEach(() => {
    sessionStorage.clear();
    held = new Map();
    hold = new Set();
    calls = [];
    nextSignIn = 'a';
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const path = url.startsWith(API) ? url.slice(API.length) : url.slice(AUTH.length);
      calls.push(path);
      if (!hold.has(path)) return Promise.resolve(serve(url, init));
      return new Promise<Response>((resolve, reject) =>
        held.set(path, (r) => (r instanceof Error ? reject(r) : resolve(r))),
      );
    });
    TestBed.configureTestingModule({
      imports: [ReportsList],
      providers: [provideRouter([])],
    });
    api = TestBed.inject(WebsiteApi);
    store = TestBed.inject(WebsiteStore);
    api.config.set({
      mode: 'live',
      apiBaseUrl: API,
      supabaseUrl: 'https://auth.example.invalid',
      publishableKey: 'sb_publishable_example',
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  async function signIn(who: 'a' | 'b') {
    nextSignIn = who;
    expect(await store.verifySignInCode('+919876543210', '123456')).toBe(true);
    TestBed.tick();
    expect(store.profile()?.id).toBe(`owner-${who}`);
  }
  async function until(check: () => boolean) {
    for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r));
    expect(check()).toBe(true);
  }
  /** The chat or a tracking card finds the session refused while the store still waits for an answer. */
  function sessionExpires() {
    api.clearSession();
    TestBed.tick();
    expect(store.signedIn()).toBe(false);
  }
  function page(): HTMLElement {
    const fixture = TestBed.createComponent(ReportsList);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each(['slow', 'failed'])(
    "A's delayed reports list is dropped, and B with a %s load sees nothing of A",
    async (load) => {
      await signIn('a');
      hold.add('/reports');
      const late = store.loadReports();
      await until(() => held.has('/reports'));
      sessionExpires();
      held.get('/reports')!(json([report('a')]));
      await late;
      expect(store.reports()).toEqual([]);

      held.clear();
      await signIn('b');
      const own = store.loadReports();
      await until(() => held.has('/reports'));
      expect(page().textContent).toContain('Loading your reports…');
      expect(page().textContent).not.toContain('Asha');
      if (load === 'failed') held.get('/reports')!(new Error('offline'));
      else held.get('/reports')!(json([report('b')]));
      await own;
      const text = page().textContent;
      expect(text).not.toContain('Asha');
      expect(text).toContain(load === 'failed' ? 'We could not load your reports.' : 'Ravi');
    },
  );

  it("A's delayed PDF link is dropped", async () => {
    await signIn('a');
    await store.loadReports();
    hold.add('/reports/rep-a/document-links');
    const late = store.openReport(store.reports()[0]);
    await until(() => held.has('/reports/rep-a/document-links'));
    sessionExpires();
    held.get('/reports/rep-a/document-links')!(
      json({
        source: 'https://files.example.invalid/a',
        expires_at: new Date(Date.now() + 60000).toISOString(),
        version: 1,
      }),
    );
    await late;
    expect(store.documentLink()).toBeNull();
    await signIn('b');
    expect(store.documentLink()).toBeNull();
    expect(store.reports()).toEqual([]);
  });

  it("A's delayed bookings and profile are dropped too", async () => {
    await signIn('a');
    hold.add('/orders');
    const late = store.loadOrders();
    await until(() => held.has('/orders'));
    sessionExpires();
    held.get('/orders')!(json([order('a')]));
    await late;
    expect(store.orders()).toEqual([]);

    await signIn('a');
    hold.add('/me');
    const profile = store.run(async () => {
      store.profile.set(await api.request('/me'));
    });
    await until(() => held.has('/me'));
    sessionExpires();
    held.get('/me')!(json({ id: 'owner-a', name: 'a', relation: 'self' }));
    await profile;
    expect(store.profile()).toBeNull();
  });

  it.each([
    ['a 401', () => json({}, 401)],
    ['account_blocked', () => json({ code: 'account_blocked' }, 403)],
    ['a network failure', () => new Error('offline')],
  ])("%s for A's old request leaves B signed in, with no error", async (_name, answer) => {
    await signIn('a');
    hold.add('/support/unread');
    const late = api.request('/support/unread');
    const settled = late.catch((e: unknown) => e);
    await until(() => held.has('/support/unread'));
    sessionExpires();
    await signIn('b');
    held.get('/support/unread')!(answer());
    expect(await settled).toMatchObject({ code: 'sign_in' });
    TestBed.tick();
    expect(api.signedIn()).toBe(true);
    expect(store.profile()?.id).toBe('owner-b');
    expect(store.error()).toBe('');
    expect(sessionStorage.getItem('forum-web-session')).toContain('token-b');
  });

  it('a body still being read when the session ends is dropped as well', async () => {
    await signIn('a');
    let finish!: (value: unknown) => void;
    const body = new Promise((r) => (finish = r));
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: () => body }));
    const late = api.request('/reports').catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r));
    sessionExpires();
    finish([report('a')]);
    expect(await late).toMatchObject({ code: 'sign_in' });
  });

  it("a late answer to A's number change does not sign A back in", async () => {
    await signIn('a');
    hold.add('/verify');
    const late = store.confirmMobileCode('+919876543210', '123456');
    await until(() => held.has('/verify'));
    sessionExpires();
    held.get('/verify')!(json({ access_token: 'token-a', expires_in: 3600, refresh_token: 'r' }));
    expect(await late).toBe(false);
    expect(api.signedIn()).toBe(false);
    expect(sessionStorage.getItem('forum-web-session')).toBeNull();
  });

  it('signing in as B over an open session of A clears what A had on screen first', async () => {
    await signIn('a');
    await store.loadReports();
    await store.loadOrders();
    hold.add('/me');
    nextSignIn = 'b';
    const signingIn = store.verifySignInCode('+919876543211', '123456');
    await until(() => held.has('/me'));
    expect(store.reports()).toEqual([]);
    expect(store.orders()).toEqual([]);
    expect(store.profile()).toBeNull();
    held.get('/me')!(json({ id: 'owner-b', name: 'b', relation: 'self', email: 'b@x.test' }));
    expect(await signingIn).toBe(true);
    expect(store.profile()?.id).toBe('owner-b');
  });

  it('renewing the token of the same session keeps the answer', async () => {
    await signIn('a');
    hold.add('/reports');
    const pending = store.loadReports();
    await until(() => held.has('/reports'));
    expect(await api.accessToken({ forceRefresh: true })).toBe('token-a');
    expect(sessionStorage.getItem('forum-web-session')).toContain('r-a2');
    held.get('/reports')!(json([report('a')]));
    await pending;
    expect(store.reports()).toEqual([report('a')]);
    expect(store.error()).toBe('');
  });
});
