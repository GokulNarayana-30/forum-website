import {
  couponWasOffered,
  forgetPayuTab,
  forgetPayuTrip,
  keepCouponOffered,
  keepPayuTrip,
  leftPayuWithBack,
} from './payu-tab';

describe('What this tab remembers around PayU’s page (quick 261228-gca)', () => {
  const loaded = (...loads: { type: string }[]) =>
    Object.assign(performance, { getEntriesByType: () => loads });
  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState(null, '', '/checkout');
    loaded({ type: 'back_forward' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(performance, 'getEntriesByType');
    history.replaceState(null, '', '/');
  });

  it('knows the booking when Back loads the page before PayU again, once', () => {
    expect(leftPayuWithBack('owner-a')).toBeNull();
    keepPayuTrip('order-a', 'owner-a');
    expect(leftPayuWithBack('owner-a')).toBe('order-a');
    expect(leftPayuWithBack('owner-a')).toBeNull();
  });

  it.each([
    ['PayU sent the customer here', () => loaded({ type: 'navigate' })],
    ['the customer loads the page again', () => loaded({ type: 'reload' })],
    ['the browser does not say', () => loaded()],
    // A long press on Back leads to any page: that is where the customer wants to be.
    ['it is another page', () => history.replaceState(null, '', '/tests')],
    ['PayU was closed already', () => forgetPayuTrip()],
  ])('is no Back from PayU when %s', (_what, otherwise) => {
    keepPayuTrip('order-a', 'owner-a');
    otherwise();
    expect(leftPayuWithBack('owner-a')).toBeNull();
    loaded({ type: 'back_forward' });
    history.replaceState(null, '', '/checkout');
    expect(leftPayuWithBack('owner-a')).toBeNull();
  });

  it('tells nothing to another account', () => {
    keepPayuTrip('order-a', 'owner-a');
    expect(leftPayuWithBack('owner-b')).toBeNull();
    expect(leftPayuWithBack('owner-a')).toBeNull();
  });

  it.each([
    '',
    '{',
    'null',
    '"text"',
    '[]',
    '{"order":1,"owner":"owner-a","page":"/checkout"}',
    '{"owner":"owner-a","page":"/checkout"}',
    '{"order":"order-a","owner":"owner-a"}',
  ])('reads nothing from %j', (stored) => {
    sessionStorage.setItem('forum-web-payu', stored);
    sessionStorage.setItem('forum-web-coupon-offered', stored);
    expect(leftPayuWithBack('owner-a')).toBeNull();
    expect(couponWasOffered('order-a')).toBe(false);
    keepCouponOffered('order-a');
    expect(couponWasOffered('order-a')).toBe(true);
  });

  it('remembers the window for each booking, and forgets everything at sign-out', () => {
    keepCouponOffered('order-a');
    keepCouponOffered('order-b');
    keepPayuTrip('order-a', 'owner-a');
    expect(['order-a', 'order-b', 'order-c'].map(couponWasOffered)).toEqual([true, true, false]);
    forgetPayuTab();
    expect(sessionStorage.length).toBe(0);
    expect(couponWasOffered('order-a')).toBe(false);
    expect(leftPayuWithBack('owner-a')).toBeNull();
  });

  it('a browser that refuses to store anything never gets in the way of the payment', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('refused', 'SecurityError');
      });
    keepPayuTrip('order-a', 'owner-a');
    keepCouponOffered('order-a');
    forgetPayuTab();
    expect(leftPayuWithBack('owner-a')).toBeNull();
    expect(couponWasOffered('order-a')).toBe(false);
  });
});
