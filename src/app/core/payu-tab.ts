/**
 * What this tab remembers around PayU's page. Going there leaves the website, and on the way back the
 * browser may load the website again, so none of this can live in memory. Only ids, gone with the tab
 * or at sign-out. A browser that refuses to store them loses this, never the payment.
 */
const TRIP_KEY = 'forum-web-payu';
const OFFERED_KEY = 'forum-web-coupon-offered';

function read(key: string): unknown {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* no storage: nothing is remembered */
  }
}

/** This tab opens PayU's page: for which booking, whose it is, and from which page of the website. */
export function keepPayuTrip(order: string, owner: string): void {
  write(TRIP_KEY, { order, owner, page: location.pathname });
}
export function forgetPayuTrip(): void {
  write(TRIP_KEY, null);
}
/**
 * The booking of [owner] when the browser's Back left PayU and loaded the page before it again. Not when
 * PayU sent the customer here, and not on another page of the website: that one was chosen by the customer.
 * It is told once: the page load after it is no return from PayU any more.
 */
export function leftPayuWithBack(owner: string): string | null {
  const trip = read(TRIP_KEY) as { order?: unknown; owner?: unknown; page?: unknown } | null;
  forgetPayuTrip();
  const [load] = performance.getEntriesByType?.('navigation') ?? [];
  return (load as PerformanceNavigationTiming | undefined)?.type === 'back_forward' &&
    trip?.owner === owner &&
    trip.page === location.pathname &&
    typeof trip.order === 'string'
    ? trip.order
    : null;
}

/** The coupon window comes up once for a booking (owner, 2026-12-28), also when PayU was open in between. */
export function couponWasOffered(orderId: string): boolean {
  const offered = read(OFFERED_KEY);
  return Array.isArray(offered) && offered.includes(orderId);
}
export function keepCouponOffered(orderId: string): void {
  const offered = read(OFFERED_KEY);
  write(OFFERED_KEY, [...(Array.isArray(offered) ? offered : []), orderId]);
}

export function forgetPayuTab(): void {
  forgetPayuTrip();
  write(OFFERED_KEY, null);
}
