import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { WebsiteStore } from './store';
import { WebsiteApi, WebsiteError } from './api';
import { WebsiteClock } from './clock';
import { CHECKOUT_STEP, CartIssue, Config, Line, Order, Person, Snapshot, steps } from './models';

describe('Customer website booking boundaries', () => {
  const now = Date.parse('2026-11-02T06:00:00Z');
  let store: WebsiteStore;
  let api: {
    config: ReturnType<typeof signal<Config>>;
    signedIn: ReturnType<typeof signal<boolean>>;
    request: ReturnType<typeof vi.fn>;
    configure: ReturnType<typeof vi.fn>;
    clearSession: ReturnType<typeof vi.fn>;
    signOut: ReturnType<typeof vi.fn>;
  };
  beforeEach(() => {
    sessionStorage.clear();
    api = {
      config: signal<Config>({
        mode: 'preview',
        apiBaseUrl: '',
        supabaseUrl: '',
        publishableKey: '',
      }),
      signedIn: signal(false),
      request: vi.fn(),
      configure: vi.fn().mockResolvedValue(undefined),
      clearSession: vi.fn(),
      signOut: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        WebsiteStore,
        { provide: WebsiteApi, useValue: api },
        {
          provide: WebsiteClock,
          useValue: { now: () => now, iso: () => new Date(now).toISOString() },
        },
      ],
    });
    store = TestBed.inject(WebsiteStore);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });
  function liveCheckout() {
    api.config.set({
      mode: 'live',
      apiBaseUrl: 'https://api.example.invalid/v1',
      supabaseUrl: 'https://auth.example.invalid',
      publishableKey: 'sb_publishable_example',
    });
    api.signedIn.set(true);
    // Every customer who books has an email (owner, 2026-12-19).
    store.profile.set({
      id: 'owner-a',
      name: 'Test',
      email: 'owner@example.test',
    });
    store.lines.set([
      {
        id: 'line-1',
        item_id: 'test-1',
        item_name: 'Test',
        kind: 'test',
        person_id: 'me',
        price_paise: 10000,
        mrp_paise: 10000,
      },
    ]);
    store.address.set({
      id: 'address-a',
      type: 'home',
      house: 'Test',
      area: 'Test',
      pincode: '560068',
    });
    store.slot.set({
      id: 'slot-a',
      starts_at: '2026-11-05T07:00:00+05:30',
      ends_at: '2026-11-05T08:00:00+05:30',
      capacity_left: 1,
      best_for_fasting: true,
    });
    store.quote.set({
      quote_id: 'quote-a',
      cart_id: 'cart-a',
      item_total_paise: 10000,
      collection_fee_paise: 5000,
      taxes_paise: 0,
      discount_paise: 0,
      to_pay_paise: 15000,
      expires_at: '2026-11-02T07:00:00Z',
    });
    store.held.set(true);
    store.holdExpires.set(now + 3600000);
    store.preparationRead.set(true);
    store.setConsent(true);
  }
  const order: Order = {
    id: 'order-a',
    booking_ref: 'FL-EXAMPLE',
    status: 'confirmed',
    total_paise: 15000,
    patients: [],
  };
  describe('online payment off note (owner, 2026-11-23)', () => {
    const refresh = () =>
      (store as unknown as { refreshPaymentPolicy(): Promise<void> }).refreshPaymentPolicy();
    it('shows when the server answers that online payment is off', async () => {
      liveCheckout();
      api.request.mockResolvedValue({
        cancellation_policy: 'Policy',
        online_payment_enabled: false,
      });
      await refresh();
      expect(store.canPayOnline()).toBe(false);
      expect(store.showOnlinePaymentOff()).toBe(true);
    });
    it('stays hidden when online payment is on, or the policy could not be read', async () => {
      liveCheckout();
      api.request.mockResolvedValue({
        cancellation_policy: 'Policy',
        online_payment_enabled: true,
      });
      await refresh();
      expect(store.showOnlinePaymentOff()).toBe(false);
      api.request.mockRejectedValue(new Error('offline'));
      await refresh();
      expect(store.showOnlinePaymentOff()).toBe(false);
    });
    it('stays hidden in preview mode', async () => {
      api.request.mockResolvedValue({
        cancellation_policy: 'Policy',
        online_payment_enabled: false,
      });
      await refresh();
      expect(store.showOnlinePaymentOff()).toBe(false);
    });
  });
  it('preview completion makes no server request and no fake booking', async () => {
    store.terms.set(true);
    await store.signIn();
    await store.add(store.items()[0]);
    await store.chooseAddress('sample-home');
    await store.chooseSlot(store.days()[0].slots[0]);
    store.preparationRead.set(true);
    store.setConsent(true);
    expect(await store.place()).toBe(true);
    expect(store.previewComplete()).toBe(true);
    expect(store.confirmed()).toBeNull();
    expect(api.request).not.toHaveBeenCalled();
  });
  it('deduplicates guest selections instead of doubling their price', async () => {
    await store.add(store.items()[0]);
    await store.add(store.items()[0]);
    expect(store.lines()).toHaveLength(1);
    expect(store.total()).toBe(store.lines()[0].price_paise);
  });
  it('an address change clears the old slot and consent', async () => {
    store.terms.set(true);
    await store.signIn();
    await store.chooseAddress('sample-home');
    await store.chooseSlot(store.days()[0].slots[0]);
    store.preparationRead.set(true);
    store.setConsent(true);
    await store.chooseAddress('sample-home');
    expect(store.slot()).toBeNull();
    expect(store.held()).toBe(false);
    expect(store.consent()).toBe(false);
  });
  it('has three steps: patients & address, collection time, coupon & review', () => {
    expect(steps).toEqual(['Patients & address', 'Collection time', 'Coupon & review']);
    expect(CHECKOUT_STEP).toEqual({ people: 0, slot: 1, review: 2 });
  });
  it('leaves patients & address only with an address that has collection times', async () => {
    store.terms.set(true);
    await store.signIn();
    await store.add(store.items()[0]);
    expect(await store.next()).toBe(false);
    expect(store.step()).toBe(CHECKOUT_STEP.people);
    await store.chooseAddress('sample-home');
    expect(await store.next()).toBe(true);
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });
  it('leaves slot & preparation only with a held slot and the preparation read', async () => {
    store.terms.set(true);
    await store.signIn();
    await store.add(store.items()[0]);
    await store.chooseAddress('sample-home');
    store.step.set(CHECKOUT_STEP.slot);
    expect(await store.next()).toBe(false);
    await store.chooseSlot(store.days()[0].slots[0]);
    expect(await store.next()).toBe(false);
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
    store.preparationRead.set(true);
    expect(await store.next()).toBe(true);
    expect(store.step()).toBe(CHECKOUT_STEP.review);
    expect(await store.next()).toBe(true);
    expect(store.step()).toBe(CHECKOUT_STEP.review);
  });
  // Owner, 2026-11-22: preparation matters only when a test needs fasting.
  it('a booking with no fasting test needs no preparation tick to continue or to book', async () => {
    liveCheckout();
    store.preparationRead.set(false);
    store.snapshot.set({ preparation: { fasting_min_hours: null, instructions: [] } } as never);
    expect(store.needsFasting()).toBe(false);
    store.step.set(CHECKOUT_STEP.slot);
    api.request.mockResolvedValue({
      cart: { id: 'cart-a', lines: store.lines() },
      people: [],
      quote: store.quote(),
    });
    expect(await store.next()).toBe(true);
    expect(store.step()).toBe(CHECKOUT_STEP.review);
  });
  it('a Continue at the time step that ends signed out says why (AUDIT-6b)', async () => {
    liveCheckout();
    store.preparationRead.set(true);
    store.snapshot.set({ preparation: { fasting_min_hours: null, instructions: [] } } as never);
    store.step.set(CHECKOUT_STEP.slot);
    api.request.mockImplementation(async () => {
      api.signedIn.set(false);
      return { cart: { id: 'cart-a', lines: store.lines() }, people: [], quote: store.quote() };
    });
    expect(await store.next()).toBe(false);
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
    expect(store.error()).toBe('Please sign in again to continue.');
  });
  it('a fasting booking still needs the fasting note acknowledged before it continues', async () => {
    liveCheckout();
    store.preparationRead.set(false);
    store.snapshot.set({
      preparation: { fasting_min_hours: 10, fasting_max_hours: 12 },
    } as never);
    expect(store.needsFasting()).toBe(true);
    store.step.set(CHECKOUT_STEP.slot);
    expect(await store.next()).toBe(false);
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });
  it('a test that needs fasting without stated hours still needs the note', async () => {
    liveCheckout();
    store.snapshot.set({ preparation: { fasting_min_hours: null, instructions: [] } } as never);
    store.items.set([
      {
        id: 'test-1',
        name: 'Fasting glucose',
        kind: 'test',
        category_ids: [],
        mrp_paise: 1000,
        fasting_required: true,
      },
    ]);
    expect(store.needsFasting()).toBe(true);
  });
  it('places a live booking using server quote IDs and total, never client amounts', async () => {
    liveCheckout();
    api.request.mockResolvedValueOnce(null).mockResolvedValueOnce({ kind: 'order_placed', order });
    expect(await store.place()).toBe(true);
    const [path, method, body, key] = api.request.mock.calls[1];
    expect(path).toBe('/orders');
    expect(method).toBe('POST');
    expect(body.quote_id).toBe('quote-a');
    expect(body.checkout_attempt_id).toBe(key);
    expect(key).toMatch(/^chk_[a-f0-9]{32}$/);
    expect(body).not.toHaveProperty('amount');
    expect(body).not.toHaveProperty('total_paise');
    expect(store.confirmed()).toEqual(order);
    expect(store.lines()).toHaveLength(0);
  });
  const pendingOrder: Order = {
    ...order,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    status: 'payment_pending',
    payment_status: 'payment_pending',
  };

  it('preselects PayU when policy enables it, and launches without saving an email again', async () => {
    liveCheckout();
    store.onlinePaymentEnabled.set(true);
    expect(store.paymentChoice()).toBe('payu');
    api.request
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ kind: 'order_placed', order: pendingOrder })
      .mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.place()).toBe(true);
    expect(api.request.mock.calls[1][2]).toHaveProperty('payment_choice', 'payu');
    expect(api.request.mock.calls[2]).toEqual([
      `/orders/${pendingOrder.id}/payu/attempts`,
      'POST',
      undefined,
      expect.any(String),
    ]);
    expect(
      api.request.mock.calls.some(([path, method]) => path === '/me' && method === 'PATCH'),
    ).toBe(false);
    expect(store.confirmed()).toBeNull();
    expect(store.paymentOrder()?.id).toBe(pendingOrder.id);
  });

  it('marks the order as opening PayU, so checkout does not flash an empty cart', async () => {
    liveCheckout();
    store.onlinePaymentEnabled.set(true);
    api.request
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ kind: 'order_placed', order: pendingOrder })
      .mockResolvedValueOnce({
        kind: 'payu_checkout_ready',
        checkout_url: 'https://apitest.payu.in/public/#/abc123',
      });
    expect(store.payuRedirecting()).toBeNull();
    expect(await store.place()).toBe(true);
    expect(store.lines()).toEqual([]);
    expect(store.payuRedirecting()).toBe(pendingOrder.id);
    expect(store.initialPayuFeedback()).toEqual({ orderId: pendingOrder.id, kind: 'redirected' });
  });

  it('does not mark a redirect when PayU is not ready', async () => {
    liveCheckout();
    store.onlinePaymentEnabled.set(true);
    api.request
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ kind: 'order_placed', order: pendingOrder })
      .mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.place()).toBe(true);
    expect(store.payuRedirecting()).toBeNull();
  });

  it('saves an optional email with the full profile and prompts only for the email refusal', async () => {
    liveCheckout();
    store.onlinePaymentEnabled.set(true);
    store.profile.set({
      id: 'owner-a',
      name: 'Account name',
      date_of_birth: '1999-01-01',
      gender: 'female',
    });
    api.request.mockRejectedValueOnce(new WebsiteError('payu_email_required'));
    expect(await store.startPayu(pendingOrder.id)).toBe('email_required');
    expect(api.request).toHaveBeenCalledTimes(1);
    api.request
      .mockResolvedValueOnce({
        ...store.profile(),
        email: 'payer@example.test',
        email_verified: true,
      })
      .mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.startPayu(pendingOrder.id, ' payer@example.test ')).toBe('checking');
    expect(api.request.mock.calls[1]).toEqual([
      '/me',
      'PATCH',
      {
        name: 'Account name',
        email: 'payer@example.test',
        date_of_birth: '1999-01-01',
        gender: 'female',
      },
    ]);
  });

  it('a typed PayU email that is still waiting for its code stops before PayU (quick 261203-mv8)', async () => {
    liveCheckout();
    store.profile.set({
      id: 'owner-a',
      name: 'Account name',
      relation: 'self',
      date_of_birth: '1999-01-01',
      gender: 'female',
      email: 'old@example.test',
      email_verified: false,
    } as never);
    api.request.mockResolvedValueOnce({
      ...store.profile(),
      pending_email: 'payer@example.test',
      pending_email_expires_at: '2026-11-02T06:15:00Z',
    });
    expect(await store.startPayu(pendingOrder.id, 'payer@example.test')).toBe('email_verify');
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.request.mock.calls[0][0]).toBe('/me');
    expect(api.request.mock.calls[0][1]).toBe('PATCH');
    expect(store.profile()?.pending_email).toBe('payer@example.test');
    expect(store.message()).not.toContain('@');
    expect(store.error()).not.toContain('@');
  });

  it('a typed PayU email that comes back verified goes on to PayU (quick 261203-mv8)', async () => {
    liveCheckout();
    store.profile.set({ id: 'owner-a', name: 'Account name' });
    api.request
      .mockResolvedValueOnce({ ...store.profile(), email: 'me@example.test', email_verified: true })
      .mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.startPayu(pendingOrder.id, 'me@example.test')).toBe('checking');
    expect(api.request.mock.calls[1][0]).toBe(`/orders/${pendingOrder.id}/payu/attempts`);
  });

  it('a verified owner is never PATCHed again before PayU (quick 261203-mv8)', async () => {
    liveCheckout();
    store.profile.set({
      id: 'owner-a',
      name: 'Account name',
      relation: 'self',
      email: 'me@example.test',
      email_verified: true,
    } as never);
    api.request.mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.startPayu(pendingOrder.id, 'other@example.test')).toBe('checking');
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.request.mock.calls[0][0]).toBe(`/orders/${pendingOrder.id}/payu/attempts`);
  });

  it('offers only collection payment for an unknown or zero total and recovers from a disabled PayU choice', async () => {
    liveCheckout();
    expect(store.paymentChoice()).toBe('pay_at_collection');
    store.onlinePaymentEnabled.set(true);
    const quote = store.quote()!;
    store.quote.set({ ...quote, to_pay_paise: 0 });
    expect(store.paymentChoice()).toBe('pay_at_collection');
    store.quote.set(quote);
    api.request
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new WebsiteError('payment_choice_unavailable'));
    expect(await store.place()).toBe(false);
    expect(store.paymentChoice()).toBe('pay_at_collection');
    expect(store.attempt()).toBeNull();
  });

  it('switches the same order through the keyed API without posting another booking', async () => {
    liveCheckout();
    api.request.mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
    expect(await store.switchPayu(pendingOrder.id)).toBe('payu_checkout_pending');
    expect(api.request).toHaveBeenCalledExactlyOnceWith(
      `/orders/${pendingOrder.id}/payu/switch`,
      'POST',
      undefined,
      expect.any(String),
    );
  });

  it('recovers an existing pending booking without starting another session', async () => {
    liveCheckout();
    store.onlinePaymentEnabled.set(true);
    api.request
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new WebsiteError('network'))
      .mockResolvedValueOnce(pendingOrder);
    expect(await store.place()).toBe(false);
    store.onlinePaymentEnabled.set(false);
    expect(await store.place()).toBe(true);
    expect(store.paymentOrder()?.id).toBe(pendingOrder.id);
    expect(api.request.mock.calls.filter((call) => call[1] === 'POST')).toHaveLength(1);
    expect(api.request.mock.calls[1][2]).toHaveProperty('payment_choice', 'payu');
  });

  it('freezes the exact payload and key when an order response is lost', async () => {
    liveCheckout();
    api.request
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new WebsiteError('network'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ kind: 'order_placed', order });
    expect(await store.place()).toBe(false);
    const first = api.request.mock.calls[1];
    expect(store.canEdit()).toBe(false);
    const saved = sessionStorage.getItem('forum-web-attempt')!;
    expect(saved).not.toContain('accepted_at');
    expect(saved).not.toContain('diagnostic_accepted');
    await store.place();
    const second = api.request.mock.calls[3];
    expect(second[2]).toEqual(first[2]);
    expect(second[3]).toBe(first[3]);
    expect(store.confirmed()).toEqual(order);
  });
  it('recovers an already-created booking without issuing a second POST', async () => {
    liveCheckout();
    api.request
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new WebsiteError('network'))
      .mockResolvedValueOnce(order);
    await store.place();
    await store.place();
    expect(api.request.mock.calls.filter((c) => c[1] === 'POST')).toHaveLength(1);
    expect(store.confirmed()).toEqual(order);
  });
  it('refuses to post without consent or when a changed quote is unaccepted', async () => {
    liveCheckout();
    store.consent.set(false);
    expect(await store.place()).toBe(false);
    expect(api.request).not.toHaveBeenCalled();
    store.preparationRead.set(true);
    store.setConsent(true);
    store.priceChanged.set(true);
    expect(await store.place()).toBe(false);
    expect(api.request).not.toHaveBeenCalled();
  });
  it('does not post an expired quote or hold', async () => {
    liveCheckout();
    store.holdExpires.set(now - 1);
    api.request.mockResolvedValue({
      cart: { id: 'cart-a', lines: store.lines() },
      people: [],
      quote: null,
    });
    expect(await store.place()).toBe(false);
    expect(api.request.mock.calls.some((c) => c[1] === 'POST')).toBe(false);
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });
  it('never labels a slot refusal as a confirmed booking', async () => {
    liveCheckout();
    api.request.mockResolvedValueOnce(null).mockResolvedValueOnce({ kind: 'slot_unavailable' });
    expect(await store.place()).toBe(false);
    expect(store.confirmed()).toBeNull();
    expect(store.slot()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
    expect(store.attempt()).toBeNull();
  });
  it('blocks overlapping actions while a request is in flight', async () => {
    let finish!: () => void;
    const pending = store.run(() => new Promise<void>((r) => (finish = r)));
    expect(
      await store.run(async () => {
        throw new Error('must not run');
      }),
    ).toBe(false);
    finish();
    await pending;
    expect(store.busy()).toBe(false);
  });
  it('sign out clears private patient, cart, report and checkout state', async () => {
    liveCheckout();
    store.signOut();
    expect(store.people()).toEqual([]);
    expect(store.profile()).toBeNull();
    expect(store.lines()).toEqual([]);
    expect(store.address()).toBeNull();
    expect(store.slot()).toBeNull();
    expect(store.consent()).toBe(false);
  });
  it('a recovered attempt without its original consent cannot create a new POST', async () => {
    liveCheckout();
    store.attempt.set({ key: 'chk_existing', owner: 'owner-a', body: null, startedAt: now });
    api.request.mockResolvedValue(null);
    expect(await store.place()).toBe(false);
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.request.mock.calls[0][0]).toContain('/checkout/attempts/');
    expect(store.attempt()).not.toBeNull();
  });
  describe('a booking that failed does not lock the cart (audit 2026-12-22, A5)', () => {
    /** The page loads again: the server knows the account and the cart, and no booking for the attempt. */
    async function reload(saved: object) {
      api.config.set({ ...api.config(), mode: 'live' });
      api.signedIn.set(true);
      const answers: Record<string, unknown> = {
        '/catalog/items': [],
        '/catalog/categories': [],
        '/me': { id: 'owner-a', name: 'Test', email: 'owner@example.test' },
        '/me/family': [],
        '/me/addresses': [],
        '/cart/snapshot': { cart: { id: 'cart-a', lines: [] }, people: [] },
      };
      Object.assign(api, { restoreSession: vi.fn().mockResolvedValue(true) });
      api.request.mockImplementation(async (path: string) => answers[path] ?? null);
      sessionStorage.setItem('forum-web-attempt', JSON.stringify(saved));
      await store.initialize();
    }
    const at = (time: number) =>
      vi.spyOn(TestBed.inject(WebsiteClock), 'now').mockReturnValue(time);

    it('opens again after a refresh, once the server cannot make the booking any more', async () => {
      await reload({ key: 'chk_existing', owner: 'owner-a', startedAt: now - 60_000 });
      expect(store.canEdit()).toBe(false);
      expect(await store.place()).toBe(false);
      expect(store.error()).toContain('try again in two minutes');
      expect(store.canEdit()).toBe(false);

      at(now + 60_000);
      expect(await store.place()).toBe(false);
      expect(store.error()).toContain('was not placed');
      expect(store.canEdit()).toBe(true);
      expect(sessionStorage.getItem('forum-web-attempt')).toBeNull();
      expect(api.request.mock.calls.filter((c) => c[1] === 'POST')).toHaveLength(0);
    });

    it('waits two minutes from the page load for an attempt saved without a time', async () => {
      await reload({ key: 'chk_existing', owner: 'owner-a' });
      at(now + 119_000);
      await store.place();
      expect(store.canEdit()).toBe(false);
      at(now + 120_000);
      await store.place();
      expect(store.canEdit()).toBe(true);
    });

    it('opens again at once when the server refused the booking', async () => {
      liveCheckout();
      api.request
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new WebsiteError('validation_error', 'Please check cart id.'))
        .mockResolvedValueOnce({ cart: { id: 'cart-b', lines: [] }, people: [] });
      expect(await store.place()).toBe(false);
      expect(store.error()).toBe('Please check cart id.');
      expect(store.canEdit()).toBe(true);
      expect(store.consent()).toBe(false);
      expect(store.lines()).toEqual([]);
    });

    it.each(['network', 'response', 'http_409', 'http_500', 'http_503', 'sign_in'])(
      'stays closed after %s, which does not say whether the booking was made',
      async (code) => {
        liveCheckout();
        api.request.mockResolvedValueOnce(null).mockRejectedValueOnce(new WebsiteError(code));
        expect(await store.place()).toBe(false);
        expect(store.canEdit()).toBe(false);
        expect(sessionStorage.getItem('forum-web-attempt')).not.toBeNull();
      },
    );
  });
  describe('report links (I3, S4, I9)', () => {
    const reportA = {
      id: 'rep-a',
      patient_first_name: 'Asha',
      test_name: 'CBC',
      status: 'ready',
      version: 1,
    };
    const reportB = {
      id: 'rep-b',
      patient_first_name: 'Ravi',
      test_name: 'LFT',
      status: 'revised',
      version: 2,
    };
    const linkA = {
      url: 'https://files.example.invalid/a',
      expiresAt: now + 60000,
      reportId: 'rep-a',
      version: 1,
      patientFirstName: 'Asha',
      testName: 'CBC',
    };
    const linkB = {
      url: 'https://files.example.invalid/b',
      expiresAt: now + 60000,
      reportId: 'rep-b',
      version: 2,
      patientFirstName: 'Ravi',
      testName: 'LFT',
    };
    function liveReports() {
      api.config.set({
        mode: 'live',
        apiBaseUrl: 'https://api.example.invalid/v1',
        supabaseUrl: 'https://auth.example.invalid',
        publishableKey: 'sb_publishable_example',
      });
      api.signedIn.set(true);
    }
    it('opening a report clears the earlier link at once and binds the new one to its report, version and patient', async () => {
      liveReports();
      store.documentLink.set(linkA);
      let answer!: (value: unknown) => void;
      api.request.mockReturnValueOnce(new Promise((r) => (answer = r)));
      const pending = store.openReport(reportB);
      expect(store.documentLink()).toBeNull();
      answer({
        source: 'https://files.example.invalid/b',
        expires_at: new Date(now + 60000).toISOString(),
        version: 2,
      });
      await pending;
      expect(api.request).toHaveBeenCalledTimes(1);
      expect(api.request).toHaveBeenCalledWith('/reports/rep-b/document-links', 'POST', {
        version: 2,
      });
      expect(store.documentLink()).toEqual(linkB);
    });
    it('a failed open leaves no link', async () => {
      liveReports();
      store.documentLink.set(linkA);
      api.request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
      await store.openReport(reportB);
      expect(store.documentLink()).toBeNull();
    });
    it('a link for another version is refused', async () => {
      liveReports();
      api.request.mockResolvedValueOnce({
        source: 'https://files.example.invalid/b',
        expires_at: new Date(now + 60000).toISOString(),
        version: 1,
      });
      await store.openReport(reportB);
      expect(store.documentLink()).toBeNull();
      expect(store.error()).toBe('This report changed. Please refresh your reports and try again.');
    });
    it('logs a view only when the customer opens the matching, unexpired link', () => {
      liveReports();
      api.request.mockResolvedValue(undefined);
      store.documentLink.set(linkB);
      const ok = new Event('click', { cancelable: true });
      store.viewDocument(ok, reportB);
      expect(ok.defaultPrevented).toBe(false);
      expect(api.request).toHaveBeenCalledWith('/reports/rep-b/access-log', 'POST', {
        kind: 'viewed',
        version: 2,
      });
      api.request.mockClear();
      const other = new Event('click', { cancelable: true });
      store.viewDocument(other, reportA);
      expect(other.defaultPrevented).toBe(true);
      store.documentLink.set(linkB);
      const oldVersion = new Event('click', { cancelable: true });
      store.viewDocument(oldVersion, { ...reportB, version: 1 });
      expect(oldVersion.defaultPrevented).toBe(true);
      expect(api.request).not.toHaveBeenCalled();
    });
    it('expired report links are blocked before navigation and log nothing', () => {
      liveReports();
      store.documentLink.set({ ...linkB, expiresAt: now - 1 });
      const event = new Event('click', { cancelable: true });
      store.viewDocument(event, reportB);
      expect(event.defaultPrevented).toBe(true);
      expect(store.documentLink()).toBeNull();
      expect(store.error()).toBe('Your report link has expired. Request a fresh link.');
      expect(api.request).not.toHaveBeenCalled();
    });
    it('reportsState follows the reports request and a reload drops the old link', async () => {
      liveReports();
      store.documentLink.set(linkB);
      let answer!: (value: unknown) => void;
      api.request.mockReturnValueOnce(new Promise((r) => (answer = r)));
      const pending = store.loadReports();
      expect(store.reportsState()).toBe('loading');
      expect(store.documentLink()).toBeNull();
      answer([reportA]);
      await pending;
      expect(store.reportsState()).toBe('loaded');
      api.request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
      await store.loadReports();
      expect(store.reportsState()).toBe('failed');
    });
  });
  it('a booking refused for a missing email asks for one, then goes through (C4)', async () => {
    liveCheckout();
    let email: string | undefined;
    api.request.mockImplementation(async (path: string) => {
      if (path === '/me') return { id: 'owner-a', name: 'Test', relation: 'self', email };
      if (path === '/me/details') {
        email = 'new.person@example.test';
        return { id: 'owner-a', name: 'Test', relation: 'self', email };
      }
      if (path.startsWith('/checkout/attempts/')) return null;
      if (path === '/orders')
        return email ? { kind: 'order_placed', order } : { kind: 'email_required' };
      return undefined;
    });
    expect(store.needsEmail()).toBe(false);
    expect(await store.place()).toBe(false);
    expect(store.needsEmail()).toBe(true);
    expect(store.error()).toContain('Add your email address');
    expect(store.attempt()).toBeNull();
    expect(store.lines()).toHaveLength(1);

    expect(await store.saveEmail('new.person@example.test')).toBe('saved');
    expect(store.needsEmail()).toBe(false);
    store.setConsent(true);
    expect(await store.place()).toBe(true);
    expect(store.confirmed()?.id).toBe('order-a');
  });
  it('a blocked or closed account loses every cached private record (S2)', async () => {
    liveCheckout();
    store.orders.set([order]);
    store.reports.set([
      { id: 'rep-a', patient_first_name: 'Asha', test_name: 'CBC', status: 'ready', version: 1 },
    ]);
    store.people.set([{ id: 'p-1', name: 'Asha', relation: 'mother' }]);
    store.addresses.set([
      { id: 'address-a', type: 'home', house: 'Test', area: 'Test', pincode: '560068' },
    ]);
    const ok = await store.run(async () => {
      throw new WebsiteError(
        'account_closed',
        'This account is not available. Please contact Forum Labs support.',
      );
    });
    expect(ok).toBe(false);
    expect(store.orders()).toEqual([]);
    expect(store.reports()).toEqual([]);
    expect(store.documentLink()).toBeNull();
    expect(store.profile()).toBeNull();
    expect(store.people()).toEqual([]);
    expect(store.addresses()).toEqual([]);
    expect(store.lines()).toEqual([]);
    expect(store.error()).toBe('This account is not available. Please contact Forum Labs support.');
  });
  it('sign out asks the API to sign out and revoke the session (S3)', () => {
    liveCheckout();
    store.signOut();
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });
  it('session expiry clears private data while the application remains open', () => {
    liveCheckout();
    TestBed.tick();
    api.signedIn.set(false);
    TestBed.tick();
    expect(store.profile()).toBeNull();
    expect(store.lines()).toEqual([]);
    expect(store.address()).toBeNull();
  });
  describe('Home banners', () => {
    const live = () =>
      api.config.set({
        mode: 'live',
        apiBaseUrl: 'https://api.example.invalid/v1',
        supabaseUrl: 'https://auth.example.invalid',
        publishableKey: 'sb_publishable_example',
      });
    const banner = (extra: Record<string, unknown> = {}) => ({
      id: 'promo-1',
      eyebrow: 'Offer',
      headline: 'A trained phlebotomist comes to you',
      body: 'Book a home collection.',
      cta_label: 'Browse tests',
      target: { kind: 'tests', target_id: null, item: null },
      web_image_url: 'https://cdn.forumhospital.com/promos/banner-web.webp',
      ...extra,
    });

    it('reads them from the public Home feed without signing in', async () => {
      live();
      api.request.mockResolvedValue({ banners: [banner()], categories: [] });
      await store.loadBanners();
      expect(api.request).toHaveBeenCalledWith('/home', 'GET', undefined, undefined, false);
      expect(store.banners().map((b) => b.id)).toEqual(['promo-1']);
    });

    it('keeps only banners it can draw', async () => {
      live();
      api.request.mockResolvedValue({ banners: [banner(), banner({ id: 'x', headline: '' })] });
      await store.loadBanners();
      expect(store.banners().map((b) => b.id)).toEqual(['promo-1']);
    });

    it('shows none, quietly, when the Home feed fails', async () => {
      live();
      api.request.mockRejectedValue(new WebsiteError('http_503'));
      await store.loadBanners();
      expect(store.banners()).toEqual([]);
      expect(store.error()).toBe('');
    });

    it('drops banners that were showing when a later read fails', async () => {
      live();
      api.request.mockResolvedValueOnce({ banners: [banner()] });
      await store.loadBanners();
      expect(store.banners()).toHaveLength(1);
      api.request.mockRejectedValueOnce(new WebsiteError('network'));
      await store.loadBanners();
      expect(store.banners()).toEqual([]);
    });

    it('makes no request in preview, which has no API', async () => {
      await store.loadBanners();
      expect(api.request).not.toHaveBeenCalled();
      expect(store.banners()).toEqual([]);
    });
  });

  describe('What stops a booking is said on the first step (audit 2026-12-23)', () => {
    const line = (id: string, name: string, person = 'me'): Line => ({
      id,
      item_id: 'item-' + id,
      item_name: name,
      person_id: person,
      price_paise: 10000,
      mrp_paise: 10000,
      kind: 'test',
    });
    const me: Person = {
      id: 'me',
      relation: 'self',
      name: 'Ravi',
      date_of_birth: '1990-01-01',
      gender: 'male',
    };
    const cart = (extra: Partial<Snapshot>): Snapshot => ({
      cart: { id: 'cart-a', lines: [line('cbc', 'CBC')] },
      people: [me],
      ...extra,
    });
    /** On the first step, with an address that has times. */
    async function firstStep(snapshot: Snapshot) {
      liveCheckout();
      store.days.set([{ day_key: '2026-11-05', slots: [store.slot()!] }]);
      api.request.mockResolvedValueOnce(snapshot);
      await store.refreshCart();
    }
    const overlap: CartIssue = {
      kind: 'included_in_package',
      line_id: 'cbc',
      package_line_id: 'full',
      package_name: 'Full Body Checkup',
      test_name: 'CBC',
      person_id: 'me',
    };

    it('a customer without details is told what to add, and cannot go on without it', async () => {
      await firstStep(
        cart({
          people: [{ id: 'me', relation: 'self', name: null, date_of_birth: null, gender: null }],
          issues: [{ kind: 'needs_person_details', line_id: 'cbc', person_id: 'me' }],
        }),
      );
      expect(store.cartNotices()).toEqual([
        {
          text: 'Add your name, date of birth and gender before you book.',
          blocks: true,
          fix: 'details',
        },
      ]);
      expect(await store.next()).toBe(false);
      expect(store.error()).toBe('Add your name, date of birth and gender before you book.');
      expect(store.step()).toBe(CHECKOUT_STEP.people);
    });

    it('asks only for what is missing, and only for the people on the booking', async () => {
      await firstStep(
        cart({
          cart: { id: 'cart-a', lines: [line('cbc', 'CBC', 'fam-1')] },
          people: [
            { ...me, gender: null },
            { ...me, id: 'fam-1', relation: 'spouse', name: 'Asha', date_of_birth: null },
          ],
        }),
      );
      expect(store.cartNotices().map((n) => n.text)).toEqual([
        'Add Asha’s date of birth before you book.',
      ]);
    });

    it('a test that is already in a package of the cart is said, but does not stop the booking', async () => {
      await firstStep(cart({ issues: [overlap] }));
      expect(store.cartNotices()).toEqual([
        {
          text: 'CBC is already part of Full Body Checkup for Ravi.',
          blocks: false,
          fix: line('cbc', 'CBC'),
        },
      ]);
      expect(await store.next()).toBe(true);
      expect(store.step()).toBe(CHECKOUT_STEP.slot);
    });

    it('a test that this patient cannot take stops the booking, with the reason', async () => {
      const rule = { gender: 'female', min_age_years: 18, max_age_years: null };
      const issue: CartIssue = {
        kind: 'not_eligible',
        line_id: 'cbc',
        person_id: 'me',
        reason: 'women_only',
        rule,
      };
      const textFor = async (extra: Partial<CartIssue>) => {
        await firstStep(cart({ issues: [{ ...issue, ...extra } as CartIssue] }));
        return store.cartNotices()[0]?.text;
      };
      expect(await textFor({})).toBe('CBC is for women, so it can’t be booked for Ravi.');
      expect(await store.next()).toBe(false);
      expect(store.error()).toBe('CBC is for women, so it can’t be booked for Ravi.');
      expect(await textFor({ reason: 'too_young' } as Partial<CartIssue>)).toBe(
        'CBC is for ages 18 and above, so it can’t be booked for Ravi.',
      );
    });

    it('a booking that the server refuses for the cart goes back to the step that says why', async () => {
      liveCheckout();
      store.step.set(CHECKOUT_STEP.review);
      api.request
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new WebsiteError('cart_refused', 'Your cart needs a change.'))
        .mockResolvedValueOnce(cart({ people: [{ ...me, gender: null }] }));
      expect(await store.place()).toBe(false);
      expect(store.error()).toBe('Your cart needs a change.');
      expect(store.step()).toBe(CHECKOUT_STEP.people);
      expect(store.cartNotices()[0]?.text).toBe('Add your gender before you book.');
    });
  });

  describe('The start of a page loads everything once (audit 2026-12-23)', () => {
    const answers: Record<string, unknown> = {
      '/catalog/items': [{ id: 'tst-cbc', name: 'CBC', mrp_paise: 100, category_ids: [] }],
      '/catalog/categories': [],
      '/me': { id: 'owner-a', name: 'Test', email: 'owner@example.test' },
      '/me/family': [],
      '/me/addresses': [],
      '/cart/snapshot': { cart: { id: 'cart-a', lines: [] }, people: [] },
    };
    const reads = (path: string) => api.request.mock.calls.filter((c) => c[0] === path).length;
    const session = { restoreSession: vi.fn(), finishSignIn: vi.fn() };
    beforeEach(() => {
      api.config.set({ ...api.config(), mode: 'live' });
      api.request.mockImplementation(async (path: string) => answers[path] ?? null);
      session.restoreSession.mockReset().mockImplementation(async () => {
        api.signedIn.set(true);
        return true;
      });
      session.finishSignIn.mockReset().mockImplementation(async () => api.signedIn.set(true));
      Object.assign(api, session);
    });

    it('the app start and the first page together read the tests and the account once', async () => {
      await store.initialize();
      await store.initialize();
      expect(store.ready()).toBe(true);
      for (const path of ['/catalog/items', '/catalog/categories', '/home', '/me'])
        expect(reads(path), path).toBe(1);
    });

    it('two calls at the same time also read once', async () => {
      await Promise.all([store.initialize(), store.initialize()]);
      expect(reads('/catalog/items')).toBe(1);
    });

    it('coming back from Google finishes the sign-in and keeps the tests on screen', async () => {
      session.restoreSession.mockResolvedValue(false);
      await store.initialize();
      const signIn = store.initialize(true);
      expect(store.items()).toHaveLength(1);
      await signIn;
      expect(session.finishSignIn).toHaveBeenCalledTimes(1);
      expect(store.profile()?.id).toBe('owner-a');
      expect(reads('/catalog/items')).toBe(1);
      expect(reads('/me')).toBe(1);
    });

    it('a start without a connection is tried again', async () => {
      api.request.mockRejectedValueOnce(new WebsiteError('network', 'Offline'));
      await store.initialize();
      expect(store.ready()).toBe(false);
      expect(store.error()).toBe('Offline');
      await store.initialize();
      expect(store.ready()).toBe(true);
      expect(store.error()).toBe('');
      expect(store.items()).toHaveLength(1);
    });

    it('a sign-in that failed leaves the website usable', async () => {
      session.restoreSession.mockResolvedValue(false);
      session.finishSignIn.mockRejectedValue(new WebsiteError('sign_in', 'Sign-in expired.'));
      await store.initialize();
      await store.initialize(true);
      expect(store.error()).toBe('Sign-in expired.');
      expect(store.ready()).toBe(true);
      expect(store.signedIn()).toBe(false);
    });
  });

  describe('The coupon offered on the way back from payment (quick 261228-gca)', () => {
    const cartOffer = {
      code: 'WELCOME100',
      title: 'Welcome',
      saving_paise: 1000,
      to_pay_paise: 14000,
      best: true,
    };
    const offer = {
      code: 'WELCOME100',
      saving_paise: 1000,
      price_before_paise: 15000,
      to_pay_paise: 14000,
    };
    const path = `/orders/${pendingOrder.id}/payu/coupon`;

    describe('on the last step', () => {
      it('is the one that the server calls the best, against the price on the page', async () => {
        liveCheckout();
        api.request.mockResolvedValueOnce([
          { ...cartOffer, code: 'HEART15', to_pay_paise: null, best: false },
          cartOffer,
        ]);
        expect(await store.cartCoupon()).toEqual(offer);
        expect(api.request).toHaveBeenCalledExactlyOnceWith('/coupons');
      });

      it.each([
        ['none works', [{ ...cartOffer, best: false }]],
        ['there are none', []],
        ['it saves nothing', [{ ...cartOffer, to_pay_paise: 15000 }]],
        ['an amount is missing', [{ ...cartOffer, to_pay_paise: null }]],
        ['the code is missing', [{ ...cartOffer, code: '' }]],
        ['the answer is no list', { kind: 'other' }],
      ])('there is no offer when %s', async (_what, answer) => {
        liveCheckout();
        api.request.mockResolvedValueOnce(answer);
        expect(await store.cartCoupon()).toBeNull();
      });

      it('a failed look-up is quiet: no offer and no message', async () => {
        liveCheckout();
        api.request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
        expect(await store.cartCoupon()).toBeNull();
        expect(store.error()).toBe('');
      });

      it('is not looked up in the preview, signed out, without a price, or with a coupon already', async () => {
        liveCheckout();
        const quote = store.quote()!;
        store.quote.set({ ...quote, applied_coupon: { code: 'OLD', saving_paise: 1 } });
        expect(await store.cartCoupon()).toBeNull();
        store.quote.set(null);
        expect(await store.cartCoupon()).toBeNull();
        store.quote.set(quote);
        api.config.update((config) => ({ ...config, mode: 'preview' }));
        expect(await store.cartCoupon()).toBeNull();
        api.config.update((config) => ({ ...config, mode: 'live' }));
        api.signedIn.set(false);
        expect(await store.cartCoupon()).toBeNull();
        expect(api.request).not.toHaveBeenCalled();
      });

      it('goes on the cart like a typed code: new price, and the consent is asked again', async () => {
        liveCheckout();
        const quote = {
          ...store.quote()!,
          quote_id: 'quote-b',
          to_pay_paise: 14000,
          applied_coupon: { code: 'WELCOME100', saving_paise: 1000 },
        };
        api.request.mockResolvedValueOnce({
          kind: 'coupon_applied',
          snapshot: {
            cart: { id: 'cart-a', lines: store.lines() },
            people: [],
            quote: { kind: 'quote_ok', quote },
          },
        });
        expect(await store.takeCoupon('WELCOME100')).toBe(true);
        expect(api.request).toHaveBeenCalledExactlyOnceWith('/cart/coupon', 'PUT', {
          code: 'WELCOME100',
        });
        expect(store.quote()).toEqual(quote);
        expect(store.consent()).toBe(false);
        expect(store.message()).toBe('Coupon applied.');
      });

      it('one that ended meanwhile changes nothing, and the window says so, not the page', async () => {
        liveCheckout();
        const quote = store.quote();
        api.request.mockResolvedValueOnce({
          kind: 'coupon_rejected',
          reason: { kind: 'coupon_expired' },
        });
        expect(await store.takeCoupon('WELCOME100')).toBe(false);
        expect(store.quote()).toBe(quote);
        expect(store.consent()).toBe(true);
        expect(store.error()).toBe('');
      });

      it('no answer is a failure to try again, also said by the window only', async () => {
        liveCheckout();
        api.request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
        await expect(store.takeCoupon('WELCOME100')).rejects.toThrow(WebsiteError);
        expect(store.error()).toBe('');
        expect(store.busy()).toBe(false);
      });

      it('changes nothing while a booking is being checked', async () => {
        liveCheckout();
        store.attempt.set({ key: 'chk_a', owner: 'owner-a', body: null, startedAt: now });
        await expect(store.takeCoupon('WELCOME100')).rejects.toThrow(WebsiteError);
        expect(api.request).not.toHaveBeenCalled();
      });
    });

    describe('on an unpaid booking', () => {
      it('reads the best coupon of the booking', async () => {
        liveCheckout();
        const answer = { order_id: pendingOrder.id, offer: { ...offer, title: 'Welcome' } };
        api.request.mockResolvedValueOnce(answer);
        expect(await store.bookingCoupon(pendingOrder.id)).toEqual(offer);
        expect(api.request).toHaveBeenCalledExactlyOnceWith(path);
      });

      it.each([
        ['none', async () => ({ order_id: pendingOrder.id, offer: null })],
        ['an older server', () => Promise.reject(new WebsiteError('http_404'))],
        ['no connection', () => Promise.reject(new WebsiteError('network'))],
      ])('%s: no offer, and no message', async (_what, answer) => {
        liveCheckout();
        api.request.mockImplementationOnce(answer);
        expect(await store.bookingCoupon(pendingOrder.id)).toBeNull();
        expect(store.error()).toBe('');
      });

      it('an offer that arrives for another account is dropped', async () => {
        liveCheckout();
        api.request.mockImplementationOnce(async () => {
          store.profile.set({ id: 'owner-b' });
          return { offer };
        });
        expect(await store.bookingCoupon(pendingOrder.id)).toBeNull();
      });

      it.each([
        [
          { kind: 'coupon_added', coupon: offer },
          { kind: 'added', coupon: offer },
        ],
        [
          { kind: 'offer_changed', offer: { ...offer, code: 'HEART50' } },
          { kind: 'changed', coupon: { ...offer, code: 'HEART50' } },
        ],
        [
          { kind: 'offer_changed', offer: null },
          { kind: 'changed', coupon: null },
        ],
        [{ kind: 'payment_not_due' }, { kind: 'changed', coupon: null }],
        [{ kind: 'payu_unavailable' }, { kind: 'changed', coupon: null }],
        [{ kind: 'payu_checkout_pending' }, { kind: 'checking' }],
      ])('adding it, and the server says %j', async (answer, result) => {
        liveCheckout();
        api.request.mockResolvedValueOnce(answer);
        expect(await store.addBookingCoupon(pendingOrder.id, offer)).toEqual(result);
        // The price that the customer saw goes along: the server adds nothing at another price.
        expect(api.request).toHaveBeenCalledExactlyOnceWith(path, 'POST', {
          code: 'WELCOME100',
          to_pay_paise: 14000,
        });
      });

      it('an answer for another account is never "added"', async () => {
        liveCheckout();
        api.request.mockImplementationOnce(async () => {
          store.profile.set({ id: 'owner-b' });
          return { kind: 'coupon_added', coupon: offer };
        });
        await expect(store.addBookingCoupon(pendingOrder.id, offer)).rejects.toThrow(WebsiteError);
      });

      it.each([
        { kind: 'coupon_added' },
        { kind: 'coupon_added', coupon: { ...offer, to_pay_paise: 'x' } },
        { kind: 'something_new' },
        null,
      ])('an answer that cannot be read is a failure, never "added": %j', async (answer) => {
        liveCheckout();
        api.request.mockResolvedValueOnce(answer);
        await expect(store.addBookingCoupon(pendingOrder.id, offer)).rejects.toThrow(WebsiteError);
      });
    });

    describe('coming back from PayU', () => {
      const ready = {
        kind: 'payu_checkout_ready',
        checkout_url: 'https://apitest.payu.in/public/#/abc123',
      };
      const load = (type: string) =>
        Object.assign(performance, { getEntriesByType: () => [{ type }] });
      const loadAccount = async () => {
        const answers: Record<string, unknown> = {
          '/catalog/items': [],
          '/catalog/categories': [],
          '/me': { id: 'owner-a', name: 'Test', email: 'owner@example.test' },
          '/me/family': [],
          '/me/addresses': [],
          '/cart/snapshot': { cart: { id: 'cart-a', lines: [] }, people: [] },
        };
        api.config.set({ ...api.config(), mode: 'live' });
        api.request.mockImplementation(async (address: string) => answers[address] ?? null);
        Object.assign(api, {
          restoreSession: async () => {
            api.signedIn.set(true);
            return true;
          },
        });
        await store.initialize();
      };
      const trip = (owner = 'owner-a', page = location.pathname) =>
        sessionStorage.setItem(
          'forum-web-payu',
          JSON.stringify({ order: pendingOrder.id, owner, page }),
        );
      afterEach(() => Reflect.deleteProperty(performance, 'getEntriesByType'));

      it('writes down the booking before it leaves for PayU, and only then', async () => {
        liveCheckout();
        api.request.mockResolvedValueOnce({ kind: 'payu_checkout_pending' });
        await store.startPayu(pendingOrder.id);
        expect(sessionStorage.getItem('forum-web-payu')).toBeNull();
        api.request.mockResolvedValueOnce(ready);
        expect(await store.startPayu(pendingOrder.id)).toBe('redirected');
        expect(JSON.parse(sessionStorage.getItem('forum-web-payu')!)).toEqual({
          order: pendingOrder.id,
          owner: 'owner-a',
          page: location.pathname,
        });
      });

      it('a page that the browser kept knows its booking, once', async () => {
        liveCheckout();
        expect(store.backFromPayu()).toBe(false);
        expect(store.payuClosed()).toBeNull();
        api.request.mockResolvedValueOnce(ready);
        await store.startPayu(pendingOrder.id);
        expect(store.backFromPayu()).toBe(true);
        expect(store.payuClosed()).toBe(pendingOrder.id);
        expect(store.payuRedirecting()).toBeNull();
        // A page load later on is no return from PayU any more.
        expect(sessionStorage.getItem('forum-web-payu')).toBeNull();
        expect(store.backFromPayu()).toBe(false);
      });

      it('a page that the browser loaded again finds the booking too', async () => {
        trip();
        load('back_forward');
        await loadAccount();
        expect(store.payuClosed()).toBe(pendingOrder.id);
        expect(sessionStorage.getItem('forum-web-payu')).toBeNull();
      });

      it.each<[string, string, string, string?]>([
        ['PayU sent the customer back', 'navigate', 'owner-a'],
        ['the customer reloads the page', 'reload', 'owner-a'],
        ['somebody else is signed in now', 'back_forward', 'owner-b'],
        ['the customer went to another page', 'back_forward', 'owner-a', '/tests'],
      ])('it is no Back when %s, and the trip is over', async (_what, type, owner, page) => {
        trip(owner, page);
        load(type);
        await loadAccount();
        expect(store.payuClosed()).toBeNull();
        expect(sessionStorage.getItem('forum-web-payu')).toBeNull();
      });

      it('sign-out forgets the booking and where the window was shown', () => {
        liveCheckout();
        trip();
        sessionStorage.setItem('forum-web-coupon-offered', JSON.stringify([pendingOrder.id]));
        store.payuClosed.set(pendingOrder.id);
        store.checkoutCouponOffered = true;
        store.signOut();
        expect(sessionStorage.length).toBe(0);
        expect(store.payuClosed()).toBeNull();
        expect(store.checkoutCouponOffered).toBe(false);
      });

      it('the next checkout may offer a coupon again', async () => {
        liveCheckout();
        store.checkoutCouponOffered = true;
        api.request
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ kind: 'order_placed', order });
        expect(await store.place()).toBe(true);
        expect(store.checkoutCouponOffered).toBe(false);
      });
    });
  });

  describe('Coupons, pincode alerts, address edits, and account deletions', () => {
    it('coupon("") handles raw Snapshot returned by DELETE /cart/coupon', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce({
        cart: { id: 'cart-a', lines: store.lines() },
        people: [],
        quote: { kind: 'quote_ok', quote: { ...store.quote()!, discount_paise: 0 } },
      });
      await store.coupon('');
      expect(api.request).toHaveBeenCalledWith('/cart/coupon', 'DELETE');
      expect(store.error()).toBe('');
      expect(store.quote()?.discount_paise).toBe(0);
    });

    it.each([
      [
        { kind: 'coupon_minimum_not_reached', shortfall_paise: 45000 },
        'Add ₹450.00 more to use this coupon.',
      ],
      [
        { kind: 'coupon_not_valid_for_tests' },
        'This coupon isn’t valid for the tests in your cart.',
      ],
      [{ kind: 'coupon_expired' }, 'This coupon has expired.'],
      [{ kind: 'coupon_already_used' }, 'You’ve already used this coupon.'],
      [{ kind: 'coupon_exhausted' }, 'This coupon has been used up.'],
      [{ kind: 'coupon_unknown' }, 'We don’t recognise this code. Check it and try again.'],
      [{ kind: 'a_later_reason' }, 'This coupon could not be applied.'],
    ])('a refused coupon says why and keeps the quote: %o', async (reason, message) => {
      liveCheckout();
      const beforeQuote = store.quote();
      api.request.mockResolvedValueOnce({ kind: 'coupon_rejected', reason });
      await store.coupon('SAVE100');
      expect(store.quote()).toEqual(beforeQuote);
      expect(store.error()).toContain(message);
    });

    it('a coupon that the server refuses with the booking says why, too', async () => {
      liveCheckout();
      api.request
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ kind: 'coupon_already_used' });
      expect(await store.place()).toBe(false);
      expect(store.error()).toBe(
        'You’ve already used this coupon. Remove it and review your total.',
      );
    });

    it('deleteFamily and deleteAddress handle removed and blocked_by_active_booking cleanly', async () => {
      liveCheckout();
      store.addresses.set([
        { id: 'address-a', type: 'home', house: '12', area: 'Test', pincode: '560068' },
      ]);
      api.request.mockResolvedValueOnce({ kind: 'blocked_by_active_booking' });
      expect(await store.deleteFamily('fam-1')).toBe(false);
      expect(store.error()).toContain('active booking');

      api.request.mockResolvedValueOnce({ kind: 'removed' }).mockResolvedValueOnce([]);
      expect(await store.deleteAddress('address-a')).toBe(true);
      expect(store.address()).toBeNull();
    });

    it('requestServiceAlert calls PUT /serviceability/:pincode/alert when signed in', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce(undefined);
      expect(await store.requestServiceAlert('560067')).toBe(true);
      expect(api.request).toHaveBeenCalledWith('/serviceability/560067/alert', 'PUT');
    });

    it('updateAddress invalidates slot and re-checks serviceability when pincode changes', async () => {
      liveCheckout();
      api.request
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce([
          { id: 'address-a', type: 'home', house: '12', area: 'New Area', pincode: '560001' },
        ])
        .mockResolvedValueOnce({ serviceable: true })
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce({ cart: { id: 'cart-a', lines: store.lines() }, people: [] });
      await store.updateAddress('address-a', { house: '12', area: 'New Area', pincode: '560001' });
      expect(store.slot()).toBeNull();
      expect(api.request).toHaveBeenCalledWith(
        '/serviceability/560001',
        'GET',
        undefined,
        undefined,
        false,
      );
    });
  });
  /** Answers each API call by its method and path, so a test does not depend on the call order. */
  function answerByPath(answers: Record<string, (body: unknown) => unknown>) {
    api.request.mockImplementation(async (path: string, method = 'GET', body?: unknown) => {
      const exact = `${method} ${path.split('?')[0]}`;
      const prefix = Object.keys(answers).find(
        (k) => k.endsWith('*') && exact.startsWith(k.slice(0, -1)),
      );
      const handler = answers[exact] ?? (prefix ? answers[prefix] : undefined);
      if (!handler) throw new Error(`unexpected ${method} ${path}`);
      return handler(body);
    });
  }
  function accountAnswers(profile: Record<string, unknown>) {
    return {
      'PATCH /me': (body: unknown) => ({ ...profile, ...(body as object) }),
      'GET /me': () => profile,
      'GET /me/family': () => [],
      'GET /me/addresses': () => [],
      'GET /checkout/policy': () => ({ cancellation_policy: 'Policy' }),
      'GET /cart/snapshot': () => ({ cart: { id: 'cart-a', lines: store.lines() }, people: [] }),
    };
  }
  describe('Profile email (quick 261201-nha)', () => {
    const owner = { id: 'owner-a', name: 'Name', relation: 'self' };
    it('saveProfile sends the typed email with the other profile fields', async () => {
      liveCheckout();
      answerByPath(accountAnswers(owner));
      await store.saveProfile('Name', '1990-01-01', 'female', '', 'new@example.test');
      expect(api.request).toHaveBeenCalledWith('/me', 'PATCH', {
        name: 'Name',
        email: 'new@example.test',
        date_of_birth: '1990-01-01',
        gender: 'female',
      });
      expect(store.error()).toBe('');
    });
    it('saveProfile with null clears the email', async () => {
      liveCheckout();
      store.profile.set({ ...owner, email: 'old@example.test' } as never);
      answerByPath(accountAnswers(owner));
      await store.saveProfile('Name', '1990-01-01', 'female', '', null);
      expect(api.request).toHaveBeenCalledWith('/me', 'PATCH', {
        name: 'Name',
        email: null,
        date_of_birth: '1990-01-01',
        gender: 'female',
      });
    });
    it('keeps the 422 field paths of a refused save, and the next good run clears them', async () => {
      liveCheckout();
      api.request.mockRejectedValueOnce(
        new WebsiteError('validation_error', 'Please check email and try again.', ['email']),
      );
      await store.saveProfile('Name', '1990-01-01', 'female', '', 'bad@');
      expect(store.errorFields()).toEqual(['email']);
      expect(store.error()).toBe('Please check email and try again.');
      expect(await store.run(async () => undefined)).toBe(true);
      expect(store.errorFields()).toEqual([]);
      expect(store.error()).toBe('');
    });
  });
  describe('Every customer needs an email (quick 261219-r4v)', () => {
    function checkoutAnswers(me: () => unknown) {
      return {
        'GET /cart/snapshot': () => ({
          cart: { id: 'cart-a', lines: store.lines() },
          people: [],
          quote: { quote: store.quote() },
        }),
        'GET /checkout/policy': () => ({
          cancellation_policy: 'Policy',
          online_payment_enabled: false,
        }),
        'GET /me': me,
      };
    }
    const noEmail = () => ({ id: 'owner-a', name: 'Test', relation: 'self' });
    const meCalls = () =>
      api.request.mock.calls.filter(
        ([path, method]) => path === '/me' && (method ?? 'GET') === 'GET',
      ).length;
    async function reachReview() {
      store.step.set(CHECKOUT_STEP.slot);
      return store.next();
    }
    it('is needed only by a signed-in customer whose loaded profile has none', () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      expect(store.needsEmail()).toBe(true);
      store.profile.set({ ...noEmail(), email: '  ' } as never);
      expect(store.needsEmail()).toBe(true);
      store.profile.set({ ...noEmail(), email: 'me@example.test' } as never);
      expect(store.needsEmail()).toBe(false);
      // While the server asks for codes, an address that waits for one was given already.
      store.profile.set({ ...noEmail(), pending_email: 'me@example.test' } as never);
      expect(store.needsEmail()).toBe(false);
      // A profile that could not be read never locks the visitor out.
      store.profile.set(null);
      expect(store.needsEmail()).toBe(false);
      store.profile.set(noEmail() as never);
      store.signOut();
      expect(store.needsEmail()).toBe(false);
    });
    it('checks the email, then saves only the email, with no code', async () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      for (const typed of ['', '   ', 'not-an-email'])
        expect(await store.saveEmail(typed)).toBe('invalid');
      expect(api.request).not.toHaveBeenCalled();
      api.request.mockResolvedValueOnce({
        ...noEmail(),
        email: 'me@example.test',
        email_verified: true,
        pending_email: null,
      });
      expect(await store.saveEmail('  me@example.test ')).toBe('saved');
      expect(api.request.mock.calls).toEqual([
        ['/me/details', 'PATCH', { email: 'me@example.test' }],
      ]);
      expect(store.profile()?.email).toBe('me@example.test');
      expect(store.needsEmail()).toBe(false);
      expect(store.busy()).toBe(false);
    });
    it('a server refusal of the email is invalid, any other failure is failed, and it is still needed', async () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      api.request.mockRejectedValueOnce(
        new WebsiteError('validation_error', 'Please check email and try again.', ['email']),
      );
      expect(await store.saveEmail('taken@example.test')).toBe('invalid');
      api.request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
      expect(await store.saveEmail('me@example.test')).toBe('failed');
      // An answer about another account is never taken over.
      api.request.mockResolvedValueOnce({ ...noEmail(), id: 'owner-b', email: 'b@example.test' });
      expect(await store.saveEmail('me@example.test')).toBe('failed');
      expect(store.needsEmail()).toBe(true);
      expect(store.busy()).toBe(false);
      expect(store.error()).toBe('');
    });
    it('checkout reads a profile without an email again before review, so the question is not missed', async () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      answerByPath(checkoutAnswers(noEmail));
      expect(await reachReview()).toBe(true);
      expect(store.step()).toBe(CHECKOUT_STEP.review);
      expect(meCalls()).toBe(1);
      expect(store.needsEmail()).toBe(true);
      // One added elsewhere meanwhile is taken over.
      answerByPath(checkoutAnswers(() => ({ ...noEmail(), email: 'new@example.test' })));
      expect(await reachReview()).toBe(true);
      expect(store.needsEmail()).toBe(false);
      expect(store.profile()?.email).toBe('new@example.test');
      // With an email here, nothing is asked of the server.
      const before = meCalls();
      expect(await reachReview()).toBe(true);
      expect(meCalls()).toBe(before);
    });
    it('a profile that cannot be read, or another account, never blocks checkout', async () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      answerByPath(
        checkoutAnswers(() => {
          throw new WebsiteError('network', 'Connection interrupted.');
        }),
      );
      expect(await reachReview()).toBe(true);
      expect(store.step()).toBe(CHECKOUT_STEP.review);
      expect(store.error()).toBe('');
      answerByPath(checkoutAnswers(() => ({ ...noEmail(), id: 'owner-b' })));
      expect(await reachReview()).toBe(true);
      expect(store.profile()?.id).toBe('owner-a');
    });
    it('posts no booking while the email is missing', async () => {
      liveCheckout();
      store.profile.set(noEmail() as never);
      store.step.set(CHECKOUT_STEP.review);
      api.request.mockResolvedValue(null);
      expect(await store.place()).toBe(false);
      expect(api.request.mock.calls.some(([path]) => path === '/orders')).toBe(false);
    });
    it('is never asked in preview', async () => {
      store.terms.set(true);
      await store.signIn();
      expect(store.signedIn()).toBe(true);
      expect(store.needsEmail()).toBe(false);
      expect(await store.saveEmail('me@example.test')).toBe('failed');
      expect(api.request).not.toHaveBeenCalled();
    });
  });
  describe('Email verification (quick 261203-mv8)', () => {
    const pending = {
      id: 'owner-a',
      name: 'Test',
      relation: 'self',
      email: 'old@example.test',
      email_verified: true,
      pending_email: 'new@example.test',
      pending_email_expires_at: '2026-11-02T06:15:00Z',
      pending_email_resend_at: '2026-11-02T06:01:00Z',
    };
    function noAt() {
      expect(store.message()).not.toContain('@');
      expect(store.error()).not.toContain('@');
    }
    it('verifyEmail posts the trimmed code, keeps the answer and says verified', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      api.request.mockResolvedValueOnce({
        ...pending,
        email: 'new@example.test',
        pending_email: null,
        pending_email_expires_at: null,
        pending_email_resend_at: null,
      });
      expect(await store.verifyEmail(' 123456 ')).toBe('verified');
      expect(api.request.mock.calls[0]).toEqual(['/me/email/verify', 'POST', { code: '123456' }]);
      expect(store.profile()?.email).toBe('new@example.test');
      expect(store.profile()?.pending_email).toBeNull();
      expect(store.busy()).toBe(false);
      noAt();
    });
    it('a malformed code is invalid with no request', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      expect(await store.verifyEmail('12a456')).toBe('invalid');
      expect(await store.verifyEmail('12345')).toBe('invalid');
      expect(api.request).not.toHaveBeenCalled();
    });
    it('maps each refusal to its outcome', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      const cases: [WebsiteError | Error, string][] = [
        [new WebsiteError('email_code_incorrect', 'x', ['code']), 'incorrect'],
        [new WebsiteError('email_code_expired'), 'expired'],
        [new WebsiteError('email_code_locked'), 'locked'],
        [new WebsiteError('email_not_pending'), 'not_pending'],
        [new WebsiteError('validation_error', 'x', ['code']), 'invalid'],
        [new WebsiteError('network'), 'failed'],
        [new Error('boom'), 'failed'],
      ];
      for (const [error, outcome] of cases) {
        api.request.mockReset();
        api.request.mockImplementation(async (path: string) => {
          if (path === '/me/email/verify') throw error;
          return pending;
        });
        expect(await store.verifyEmail('123456')).toBe(outcome);
        expect(store.busy()).toBe(false);
        noAt();
      }
    });
    it('resendEmailCode posts with no body and maps each answer', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      api.request.mockResolvedValueOnce({
        ...pending,
        pending_email_resend_at: '2026-11-02T06:02:00Z',
      });
      expect(await store.resendEmailCode()).toBe('sent');
      expect(api.request.mock.calls[0]).toEqual(['/me/email/resend', 'POST']);
      expect(store.profile()?.pending_email_resend_at).toBe('2026-11-02T06:02:00Z');
      const cases: [WebsiteError | Error, string][] = [
        [new WebsiteError('rate_limited'), 'wait'],
        [new WebsiteError('http_429'), 'wait'],
        [new WebsiteError('email_not_pending'), 'not_pending'],
        [new WebsiteError('service_unavailable'), 'unavailable'],
        [new WebsiteError('network'), 'failed'],
      ];
      for (const [error, outcome] of cases) {
        api.request.mockReset();
        api.request.mockImplementation(async (path: string) => {
          if (path === '/me/email/resend') throw error;
          return pending;
        });
        expect(await store.resendEmailCode()).toBe(outcome);
        expect(store.busy()).toBe(false);
        noAt();
      }
    });
    it('cancelPendingEmail sends DELETE and keeps the answer', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      api.request.mockResolvedValueOnce({ ...pending, pending_email: null });
      expect(await store.cancelPendingEmail()).toBe(true);
      expect(api.request.mock.calls[0]).toEqual(['/me/email/pending', 'DELETE']);
      expect(store.profile()?.pending_email).toBeNull();
      api.request.mockRejectedValueOnce(new WebsiteError('network'));
      expect(await store.cancelPendingEmail()).toBe(false);
      noAt();
    });
    it('drops an answer for another account', async () => {
      liveCheckout();
      store.profile.set(pending as never);
      api.request.mockResolvedValueOnce({ ...pending, id: 'owner-b' });
      expect(await store.verifyEmail('123456')).toBe('failed');
      expect(store.profile()?.id).toBe('owner-a');
    });
    it('does nothing in preview', async () => {
      expect(await store.verifyEmail('123456')).toBe('failed');
      expect(await store.resendEmailCode()).toBe('failed');
      expect(await store.cancelPendingEmail()).toBe(false);
      expect(api.request).not.toHaveBeenCalled();
    });
  });
  describe('Notification preferences (quick 261201-nha)', () => {
    const server = { booking_updates: true, reminders: false, email_updates: false, offers: true };
    it('reads the three switches from the server and ignores the marketing value', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce(server);
      expect(await store.notificationPreferences()).toEqual({
        booking_updates: true,
        email_updates: false,
        reminders: false,
      });
      expect(api.request).toHaveBeenCalledWith('/me/notification-preferences');
    });
    it('treats a missing email_updates (older API) as on', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce({ booking_updates: false, reminders: true });
      expect(await store.notificationPreferences()).toEqual({
        booking_updates: false,
        email_updates: true,
        reminders: true,
      });
    });
    it('refuses an answer it cannot read', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce({ booking_updates: 'yes', reminders: true });
      await expect(store.notificationPreferences()).rejects.toMatchObject({ code: 'response' });
      api.request.mockResolvedValueOnce({ booking_updates: true, reminders: null });
      await expect(store.notificationPreferences()).rejects.toMatchObject({ code: 'response' });
    });
    it('saves one switch with PUT {channel, enabled} and answers the new values', async () => {
      liveCheckout();
      api.request.mockResolvedValueOnce({ ...server, email_updates: false });
      expect(await store.setNotificationPreference('email_updates', false)).toEqual({
        booking_updates: true,
        email_updates: false,
        reminders: false,
      });
      expect(api.request.mock.calls).toEqual([
        ['/me/notification-preferences', 'PUT', { channel: 'email_updates', enabled: false }],
      ]);
      expect(store.busy()).toBe(false);
      expect(store.error()).toBe('');
    });
    it('drops an answer that arrives after the account changed', async () => {
      liveCheckout();
      api.request.mockImplementationOnce(async () => {
        store.profile.set({ id: 'owner-b', name: 'Other' });
        return server;
      });
      await expect(store.setNotificationPreference('reminders', true)).rejects.toMatchObject({
        code: 'sign_in',
      });
    });
    it('a request started before the profile loaded resolves once the profile arrives (AUDIT-5b)', async () => {
      liveCheckout();
      store.profile.set(null);
      api.request.mockImplementationOnce(async () => {
        store.profile.set({ id: 'owner-a', name: 'Test' });
        return server;
      });
      expect(await store.notificationPreferences()).toEqual({
        booking_updates: true,
        email_updates: false,
        reminders: false,
      });
    });
    it('a real account switch (owner A to owner B) is still refused with sign_in', async () => {
      liveCheckout();
      api.request.mockImplementationOnce(async () => {
        store.profile.set({ id: 'owner-b', name: 'Other' });
        return server;
      });
      await expect(store.notificationPreferences()).rejects.toMatchObject({ code: 'sign_in' });
    });
    it('in preview reads all on and saves nothing, with no request', async () => {
      expect(await store.notificationPreferences()).toEqual({
        booking_updates: true,
        email_updates: true,
        reminders: true,
      });
      await expect(store.setNotificationPreference('reminders', false)).rejects.toMatchObject({
        code: 'preview',
      });
      expect(api.request).not.toHaveBeenCalled();
    });
    it('asks to sign in again when signed out, with no request', async () => {
      liveCheckout();
      api.signedIn.set(false);
      await expect(store.notificationPreferences()).rejects.toMatchObject({ code: 'sign_in' });
      await expect(store.setNotificationPreference('reminders', false)).rejects.toMatchObject({
        code: 'sign_in',
      });
      expect(api.request).not.toHaveBeenCalled();
    });
  });
});
