import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { WebsiteApi, WebsiteError } from '../core/api';
import { CHECKOUT_STEP, Config, Quote, Snapshot } from '../core/models';
import { WebsiteStore } from '../core/store';
import { Journey } from './journey';

@Component({ template: '' })
class Elsewhere {}

/** Owner, 2026-12-28: a customer who goes back from the last step is offered the best coupon, once. */
describe('The coupon offered on the way back from the last step', () => {
  const quote: Quote = {
    quote_id: 'quote-a',
    cart_id: 'cart-a',
    item_total_paise: 99900,
    discount_paise: 0,
    collection_fee_paise: 0,
    taxes_paise: 0,
    to_pay_paise: 99900,
    expires_at: '2099-12-28T12:00:00+05:30',
    applied_coupon: null,
  };
  const withCoupon: Quote = {
    ...quote,
    quote_id: 'quote-b',
    discount_paise: 10000,
    to_pay_paise: 89900,
    applied_coupon: { code: 'WELCOME100', saving_paise: 10000 },
  };
  const snapshot = (price: Quote): Snapshot => ({
    cart: {
      id: 'cart-a',
      lines: [
        {
          id: 'line-cbc',
          item_id: 'tst-cbc',
          item_name: 'CBC',
          person_id: 'me',
          price_paise: 99900,
          mrp_paise: 99900,
          kind: 'test',
        },
      ],
    },
    people: [
      { id: 'me', relation: 'self', name: 'Ravi', date_of_birth: '1990-01-01', gender: 'male' },
    ],
    quote: { kind: 'quote_ok', quote: price },
  });
  const best = {
    code: 'WELCOME100',
    title: 'Welcome',
    saving_paise: 10000,
    to_pay_paise: 89900,
    best: true,
  };

  let answers: Record<string, () => unknown>;
  let request: ReturnType<typeof vi.fn>;
  let store: WebsiteStore;
  let fixture: ComponentFixture<Journey>;

  async function open({
    step = CHECKOUT_STEP.review as number,
    mode = 'live',
    price = quote,
    view = 'checkout',
  } = {}) {
    answers = {
      'GET /coupons': () => [best],
      'PUT /cart/coupon': () => ({ kind: 'coupon_applied', snapshot: snapshot(withCoupon) }),
      'GET /cart/snapshot': () => snapshot(price),
      'POST /cart/quote': () => snapshot(price),
      'GET /orders': () => [],
    };
    request = vi.fn(async (path: string, method = 'GET') => answers[`${method} ${path}`]?.());
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([{ path: '**', component: Elsewhere }]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view }), queryParamMap: of(convertToParamMap({})) },
        },
        {
          provide: WebsiteApi,
          useValue: {
            config: signal<Config>({
              mode: mode as Config['mode'],
              apiBaseUrl: 'https://api.example.invalid/v1',
              supabaseUrl: 'https://auth.example.invalid',
              publishableKey: 'sb_publishable_example',
            }),
            signedIn: signal(true),
            request,
          },
        },
      ],
    });
    store = TestBed.inject(WebsiteStore);
    store.ready.set(true);
    store.demoSignedIn.set(mode === 'preview');
    store.lines.set(snapshot(price).cart.lines);
    store.quote.set(price);
    store.step.set(step);
    fixture = TestBed.createComponent(Journey);
    await settle();
  }
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      TestBed.tick();
      fixture.detectChanges();
    }
  }
  const page = () => fixture.nativeElement as HTMLElement;
  const clean = (element?: Element | null) =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const dialog = () => page().querySelector('dialog');
  const asked = (call: string) =>
    request.mock.calls.filter(([path, method = 'GET']) => `${method} ${path}` === call).length;
  async function press(label: string, inside: ParentNode = page()): Promise<void> {
    const button = [...inside.querySelectorAll('button')].find((item) => clean(item) === label);
    if (!button) throw new Error(`No button "${label}"`);
    button.click();
    await settle();
  }
  const inWindow = (label: string) => press(label, dialog()!);

  beforeEach(() => {
    Element.prototype.scrollIntoView = () => undefined;
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('is looked up on the last step, and shown only when the customer goes back', async () => {
    await open({ step: CHECKOUT_STEP.slot });
    expect(asked('GET /coupons')).toBe(0);
    store.step.set(CHECKOUT_STEP.review);
    await settle();
    expect(asked('GET /coupons')).toBe(1);
    expect(dialog()).toBeNull();
    await press('← Back');
    expect(clean(dialog())).toContain('Save ₹100 with WELCOME100');
    expect(clean(dialog())).toContain('Pay ₹899 instead of ₹999.');
    expect([...dialog()!.querySelectorAll('button')].map(clean)).toEqual(['Use coupon', 'Go back']);
    expect(store.step()).toBe(CHECKOUT_STEP.review);
  });

  it('Use coupon keeps the customer on the last step, at the new price', async () => {
    await open();
    store.consent.set(true);
    await press('← Back');
    await inWindow('Use coupon');
    expect(request).toHaveBeenCalledWith('/cart/coupon', 'PUT', { code: 'WELCOME100' });
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.review);
    expect(store.quote()?.to_pay_paise).toBe(89900);
    expect(document.activeElement?.id).toBe('checkout-step-heading');
    // The customer agrees to the price that they pay, not to the one before.
    expect(store.consent()).toBe(false);
    // A coupon is on: nothing more to offer, Back goes back.
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('Go back goes to the step before, and the window does not come again', async () => {
    await open();
    await press('← Back');
    await inWindow('Go back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
    expect(store.quote()?.applied_coupon).toBeNull();
    expect(asked('PUT /cart/coupon')).toBe(0);
    store.step.set(CHECKOUT_STEP.review);
    await settle();
    expect(asked('GET /coupons')).toBe(1);
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('an offer that is gone says so and keeps the customer where they are', async () => {
    await open();
    answers['PUT /cart/coupon'] = () => ({
      kind: 'coupon_rejected',
      reason: { kind: 'coupon_expired' },
    });
    await press('← Back');
    await inWindow('Use coupon');
    expect(clean(dialog())).toContain('This offer is no longer available');
    expect(store.error()).toBe('');
    await inWindow('Close');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.review);
    expect(store.quote()?.to_pay_paise).toBe(99900);
    // It came up once: from here on Back goes back.
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('no connection: the window says so, and the next try works', async () => {
    await open();
    const works = answers['PUT /cart/coupon'];
    answers['PUT /cart/coupon'] = () => {
      throw new WebsiteError('network', 'Connection interrupted.');
    };
    await press('← Back');
    await inWindow('Use coupon');
    expect(clean(dialog())).toContain('Couldn’t apply this coupon. Try again.');
    expect(store.error()).toBe('');
    answers['PUT /cart/coupon'] = works;
    await inWindow('Use coupon');
    expect(dialog()).toBeNull();
    expect(store.quote()?.applied_coupon?.code).toBe('WELCOME100');
    expect(store.step()).toBe(CHECKOUT_STEP.review);
  });

  it.each([
    ['nothing saves money', () => []],
    ['the coupons cannot be read', () => Promise.reject(new WebsiteError('network'))],
    // Back never waits for the server.
    ['the answer is not there yet', () => new Promise(() => undefined)],
  ])('Back goes back at once when %s', async (_what, coupons) => {
    await open({ step: CHECKOUT_STEP.slot });
    answers['GET /coupons'] = coupons;
    store.step.set(CHECKOUT_STEP.review);
    await settle();
    expect(asked('GET /coupons')).toBe(1);
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it.each([
    ['a coupon is on already', { price: withCoupon }],
    ['this is the preview', { mode: 'preview' }],
  ])('nothing is looked up when %s', async (_what, options) => {
    await open(options);
    expect(asked('GET /coupons')).toBe(0);
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('a new price is agreed to first: no window over it', async () => {
    await open();
    store.priceChanged.set(true);
    await settle();
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('an offer for the price before is never shown against the new one', async () => {
    await open({ step: CHECKOUT_STEP.slot });
    const waiting: ((value: unknown) => void)[] = [];
    answers['GET /coupons'] = () => new Promise((resolve) => waiting.push(resolve));
    store.step.set(CHECKOUT_STEP.review);
    await settle();
    store.quote.set({ ...quote, quote_id: 'quote-c', to_pay_paise: 120000 });
    await settle();
    expect(waiting).toHaveLength(2);
    waiting[1]([{ ...best, to_pay_paise: 110000 }]);
    waiting[0]([best]);
    await settle();
    await press('← Back');
    expect(clean(dialog())).toContain('Pay ₹1,100 instead of ₹1,200.');
  });

  it('the offer before is gone as soon as the price changes', async () => {
    await open();
    answers['GET /coupons'] = () => new Promise(() => undefined);
    store.quote.set({ ...quote, quote_id: 'quote-c', to_pay_paise: 120000 });
    await settle();
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.slot);
  });

  it('a second press on Back while the window is open neither leaves nor asks again', async () => {
    await open();
    await press('← Back');
    await press('← Back');
    expect(page().querySelectorAll('dialog')).toHaveLength(1);
    expect(store.step()).toBe(CHECKOUT_STEP.review);
  });

  it('the Back buttons of the other steps stay as they were', async () => {
    await open({ step: CHECKOUT_STEP.slot });
    await press('← Back');
    expect(dialog()).toBeNull();
    expect(store.step()).toBe(CHECKOUT_STEP.people);
  });

  it('leaves the browser’s own Back alone', async () => {
    const watched = vi.spyOn(window, 'addEventListener');
    await open();
    expect(watched.mock.calls.map(([type]) => type)).not.toContain('beforeunload');
    watched.mockRestore();
    // The step is no page of its own, so nothing is put into the browser's history either.
    const added = vi.spyOn(TestBed.inject(Location), 'go');
    await press('← Back');
    await inWindow('Go back');
    expect(added).not.toHaveBeenCalled();
    store.step.set(CHECKOUT_STEP.review);
    store.checkoutCouponOffered = false;
    await settle();
    // Leaving for another page asks nothing, also with a coupon at hand.
    expect(await TestBed.inject(Router).navigateByUrl('/tests')).toBe(true);
    expect(dialog()).toBeNull();
  });

  describe('Back from PayU', () => {
    const order = 'abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd';

    it('opens the payment page of the waiting booking, never "Your cart is empty"', async () => {
      await open();
      store.lines.set([]);
      store.quote.set(null);
      store.payuRedirecting.set(order);
      await settle();
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
      await settle();
      expect(TestBed.inject(Router).url).toBe('/');
      const added = vi.spyOn(TestBed.inject(Location), 'go');
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      await settle();
      expect(TestBed.inject(Router).url).toBe(`/payment-status?order=${order}`);
      // It takes the place of the finished checkout: the next Back goes to the page before it.
      expect(added).not.toHaveBeenCalled();
      expect(clean(page())).toContain('Opening your booking…');
      expect(clean(page())).not.toContain('Your cart is empty');
      // The payment page still has to learn that PayU was closed.
      expect(store.payuClosed()).toBe(order);
    });

    it('from My bookings, Back leads to My bookings again', async () => {
      await open({ view: 'bookings' });
      const added = vi.spyOn(TestBed.inject(Location), 'go');
      store.payuClosed.set(order);
      await settle();
      expect(TestBed.inject(Router).url).toBe(`/payment-status?order=${order}`);
      expect(added).toHaveBeenCalledTimes(1);
    });

    it('a page the browser kept for another reason stays as it is', async () => {
      await open();
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      await settle();
      expect(TestBed.inject(Router).url).toBe('/');
      expect(store.step()).toBe(CHECKOUT_STEP.review);
    });
  });
});
