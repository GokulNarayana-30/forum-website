import { isPlatformBrowser } from '@angular/common';
import {
  DOCUMENT,
  Injectable,
  PLATFORM_ID,
  WritableSignal,
  computed,
  inject,
  signal,
  effect,
  untracked,
} from '@angular/core';
import {
  SafeSignInReturn,
  SessionEndedError,
  WebsiteApi,
  WebsiteError,
  isAccountUnavailable,
  isUncertainAnswer,
} from './api';
import {
  Address,
  Category,
  Detail,
  Item,
  Line,
  Order,
  CHECKOUT_STEP,
  PaymentChoice,
  PaymentStatusView,
  PayuLaunch,
  paymentOrderId,
  paymentStates,
  cartNotices,
  CouponOffer,
  CouponRefusal,
  couponRefusalText,
  readCouponOffer,
  PLACEMENT_REFUSALS,
  Person,
  Quote,
  Report,
  Slot,
  SlotDay,
  Snapshot,
  itemPrice,
  WebBanner,
  readBanners,
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationChannel,
  NotificationPreferences,
  readNotificationPreferences,
} from './models';
import { WebsiteClock } from './clock';
import { isValidEmail } from './email';
import { forgetPayuTab, forgetPayuTrip, keepPayuTrip, leftPayuWithBack } from './payu-tab';
import { previewCatalog } from './preview-catalog';
import { SERVER_CATALOG } from './server-catalog';

interface Outcome {
  kind: string;
  snapshot?: Snapshot;
  order?: Order;
  current?: Quote;
  reason?: CouponRefusal;
}
/** A short-lived report PDF link, bound to the one report, version and patient it was made for (audit I3). */
export interface ReportLink {
  url: string;
  expiresAt: number;
  reportId: string;
  version: number;
  patientFirstName: string;
  testName: string;
}
export type ListState = 'idle' | 'loading' | 'loaded' | 'failed';
/** What a 6-digit email code check came to (quick 261203-mv8). */
export type EmailVerifyResult =
  'verified' | 'incorrect' | 'expired' | 'locked' | 'not_pending' | 'invalid' | 'failed';
/** What the server says to a coupon for a booking that waits for its payment (owner, 2026-12-28). */
export type BookingCouponResult =
  | { kind: 'added'; coupon: CouponOffer }
  /** Nothing was changed: the offer is another one now, or there is none any more. */
  | { kind: 'changed'; coupon: CouponOffer | null }
  /** PayU has not said yet whether the last payment went through. */
  | { kind: 'checking' };
/** What asking for a new email code came to (quick 261203-mv8). */
export type EmailResendResult = 'sent' | 'wait' | 'not_pending' | 'unavailable' | 'failed';
interface Profile extends Omit<Person, 'relation'> {
  email?: string | null;
  phone?: string | null;
  /** True when Supabase confirmed this same number by code (read by the API). */
  mobile_verified?: boolean;
  /** True when the saved email is proven (by code, or equal to the confirmed sign-in email). */
  email_verified?: boolean;
  /** A new address waiting for its 6-digit code (quick 261203-mv8); never a delivery address. */
  pending_email?: string | null;
  /** When the current code stops working; null when there is no usable code. */
  pending_email_expires_at?: string | null;
  /** Before this instant a new code is refused; null when one can be asked for now. */
  pending_email_resend_at?: string | null;
  patient_id?: string;
  account_status?: string;
}
interface Attempt {
  key: string;
  owner: string;
  body: Record<string, unknown> | null;
  /** When it was first sent, in milliseconds. */
  startedAt: number;
}
/** The server makes a booking or gives up within 40 seconds, so after this time a missing one was never made. */
const ATTEMPT_SETTLED_MS = 2 * 60_000;
export function checkedPayuCheckoutUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1024) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.href !== value ||
    !['https://api.payu.in', 'https://apitest.payu.in'].includes(url.origin) ||
    url.pathname !== '/public/' ||
    url.username ||
    url.password ||
    url.search ||
    !/^#[A-Za-z0-9/_.~=&?%-]{1,1000}$/.test(url.hash)
  )
    return null;
  return url.href;
}

@Injectable({ providedIn: 'root' })
export class WebsiteStore {
  readonly api = inject(WebsiteApi);
  private readonly clock = inject(WebsiteClock);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly document = inject(DOCUMENT);
  /** The build-time catalogue reader (server render only); null in the browser and in specs. */
  private readonly serverCatalog = inject(SERVER_CATALOG, { optional: true });
  readonly ready = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  /** The request fields the last failed run's 422 named (for example 'email'); empty otherwise. */
  readonly errorFields = signal<string[]>([]);
  readonly message = signal('');
  readonly preview = computed(() => this.api.config().mode === 'preview');
  readonly items = signal<Item[]>(previewCatalog.items as Item[]);
  readonly categories = signal<Category[]>(previewCatalog.categories);
  /** The Home banners made in the admin; empty in preview or when they cannot be read. */
  readonly banners = signal<WebBanner[]>([]);
  readonly lines = signal<Line[]>([]);
  readonly people = signal<Person[]>([]);
  readonly addresses = signal<Address[]>([]);
  readonly profile = signal<Profile | null>(null);
  readonly quote = signal<Quote | null>(null);
  readonly priceChanged = signal(false);
  readonly snapshot = signal<Snapshot | null>(null);
  readonly days = signal<SlotDay[]>([]);
  readonly address = signal<Address | null>(null);
  readonly slot = signal<Slot | null>(null);
  readonly held = signal(false);
  readonly step = signal(0);
  readonly consent = signal(false);
  readonly preparationRead = signal(false);
  /**
   * Whether any test in the booking needs fasting (owner, 2026-11-22): only then is the fasting note
   * shown and acknowledged. The server's summary says it when the hours are known, the catalogue always.
   */
  readonly needsFasting = computed(
    () =>
      (this.snapshot()?.preparation?.fasting_min_hours ?? null) !== null ||
      this.lines().some(
        (line) => this.items().find((item) => item.id === line.item_id)?.fasting_required === true,
      ),
  );
  /** The preparation acknowledgement is needed only for a fasting booking. */
  private readonly preparationDone = computed(() => !this.needsFasting() || this.preparationRead());
  readonly orders = signal<Order[]>([]);
  /** Whether the bookings list is loading, loaded, or failed to load, so "no bookings" is said only when true. */
  readonly ordersState = signal<ListState>('idle');
  readonly reports = signal<Report[]>([]);
  readonly documentLink = signal<ReportLink | null>(null);
  /** Whether the reports list is loading, loaded, or failed to load (audit I9). */
  readonly reportsState = signal<ListState>('idle');
  readonly confirmed = signal<Order | null>(null);
  readonly previewComplete = signal(false);
  readonly demoSignedIn = signal(false);
  readonly terms = signal(false);
  readonly policy = signal('');
  readonly onlinePaymentEnabled = signal(false);
  /** The server answered that online payment is off (PayU unreachable or switched off), not merely "not loaded yet". */
  readonly onlinePaymentOff = signal(false);
  /** Review says online payment is off instead of the option silently vanishing (owner, 2026-11-23). */
  readonly showOnlinePaymentOff = computed(
    () => !this.preview() && this.onlinePaymentOff() && (this.quote()?.to_pay_paise ?? 0) > 0,
  );
  readonly canPayOnline = computed(
    () => !this.preview() && this.onlinePaymentEnabled() && (this.quote()?.to_pay_paise ?? 0) > 0,
  );
  readonly preferredPayment = signal<PaymentChoice>('payu');
  readonly paymentChoice = computed<PaymentChoice>(() =>
    this.canPayOnline() ? this.preferredPayment() : 'pay_at_collection',
  );
  readonly paymentOrder = signal<Order | null>(null);
  readonly initialPayuFeedback = signal<{ orderId: string; kind: PayuLaunch } | null>(null);
  /**
   * The order whose PayU page the browser is opening. The cart is already
   * empty by then, so checkout shows "Taking you to secure payment" for these
   * seconds instead of "Your cart is empty" (owner, 2026-11-22).
   */
  readonly payuRedirecting = signal<string | null>(null);
  /**
   * The unpaid booking whose PayU page the customer closed or left with Back: its payment page is shown,
   * and offers a coupon by itself there (owner, 2026-12-28).
   */
  readonly payuClosed = signal<string | null>(null);
  /** The coupon window came up in this checkout already. */
  checkoutCouponOffered = false;
  private readonly launchingOrders = new Set<string>();
  readonly attempt = signal<Attempt | null>(null);
  readonly holdExpires = signal(0);
  readonly signedIn = computed(() => (this.preview() ? this.demoSignedIn() : this.api.signedIn()));
  /**
   * Every signed-in customer needs an email (owner, 2026-12-19): true once the profile has loaded
   * without one, and the website then asks for it on top of the page. A profile that could not be
   * read asks nothing, so it never locks the visitor out.
   */
  readonly needsEmail = computed(() => {
    const profile = this.profile();
    return (
      !this.preview() &&
      this.signedIn() &&
      !!profile &&
      !profile.email?.trim() &&
      !profile.pending_email?.trim()
    );
  });
  /** What the first step says about the cart; what [blocks] there keeps the visitor from booking. */
  readonly cartNotices = computed(() =>
    cartNotices(this.lines(), this.people(), this.snapshot()?.issues ?? []),
  );
  private readonly blocker = computed(() => this.cartNotices().find((notice) => notice.blocks));
  readonly total = computed(
    () => this.quote()?.to_pay_paise ?? this.lines().reduce((n, l) => n + l.price_paise, 0),
  );
  readonly canEdit = computed(() => !this.busy() && !this.attempt());
  private guestIds: string[] = [];
  private consentAt = '';
  private initPromise: Promise<void> | null = null;
  /** Lists asked for while another action was running: each loads once, as soon as that action ends (C3). */
  private readonly waitingLists = new Set<'orders' | 'reports'>();

  constructor() {
    let wasSignedIn = false;
    effect(() => {
      const signed = this.api.signedIn();
      if (wasSignedIn && !signed) {
        untracked(() => this.clearPrivateState());
      }
      wasSignedIn = signed;
    });
    effect(() => {
      if (!this.busy()) untracked(() => this.loadWaitingList());
    });
  }
  private clearPrivateState(): void {
    this.waitingLists.clear();
    this.payuRedirecting.set(null);
    this.payuClosed.set(null);
    this.checkoutCouponOffered = false;
    forgetPayuTab();
    this.profile.set(null);
    this.people.set([]);
    this.addresses.set([]);
    this.lines.set([]);
    this.snapshot.set(null);
    this.quote.set(null);
    this.address.set(null);
    this.slot.set(null);
    this.orders.set([]);
    this.ordersState.set('idle');
    this.reports.set([]);
    this.documentLink.set(null);
    this.reportsState.set('idle');
    this.confirmed.set(null);
    this.paymentOrder.set(null);
    this.initialPayuFeedback.set(null);
    this.onlinePaymentEnabled.set(false);
    this.onlinePaymentOff.set(false);
    this.preferredPayment.set('payu');
    this.attempt.set(null);
    this.step.set(CHECKOUT_STEP.people);
    this.consent.set(false);
  }
  /** Runs one action at a time. [keepNotice] leaves what the action before it said on screen. */
  async run(action: () => Promise<void>, keepNotice = false): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    if (!keepNotice) {
      this.error.set('');
      this.errorFields.set([]);
      this.message.set('');
    }
    try {
      await action();
      return true;
    } catch (e) {
      // An answer for a session that ended is dropped. Once someone else is signed in, it is not their
      // problem either, so they see no error for it (audit 2026-12-20, C2).
      if (e instanceof SessionEndedError && this.signedIn()) return false;
      if (isAccountUnavailable(e)) {
        // A blocked or closed account keeps nothing private on screen (audit S2).
        this.clearPrivateState();
        this.demoSignedIn.set(false);
      }
      this.errorFields.set(e instanceof WebsiteError ? e.fields : []);
      this.error.set(
        e instanceof WebsiteError
          ? e.message
          : 'We could not complete this request. Please try again.',
      );
      return false;
    } finally {
      this.busy.set(false);
    }
  }
  /**
   * Loads the tests and the visitor's account. The app start and the first page both call it, so a call after it
   * is ready has nothing to load; after a failed start it tries again. [callback] finishes the sign-in on the page
   * that Google returns to.
   */
  async initialize(callback = false): Promise<void> {
    while (this.initPromise) await this.initPromise;
    if (this.ready() && !callback) return;
    const runInit = this.run(async () => {
      if (!this.ready()) await this.loadCatalog();
      if (this.preview()) {
        this.ready.set(true);
        return;
      }
      if (callback) {
        await this.api.finishSignIn();
        try {
          await this.api.request('/me/consents/terms', 'PUT', {
            text_version: 'terms-2026-12-v1.3',
          });
          await this.loadAccount();
        } catch {
          if (this.api.signedIn())
            this.message.set('Your account could not be loaded. Refresh the page to try again.');
        }
      } else if (await this.api.restoreSession()) {
        // A refresh keeps the visitor signed in: bring their account back the same way sign-in does.
        try {
          await this.loadAccount();
        } catch {
          if (this.api.signedIn())
            this.message.set('Your account could not be loaded. Refresh the page to try again.');
        }
      }
      this.ready.set(true);
    })
      .then(() => undefined)
      .finally(() => {
        if (this.initPromise === runInit) {
          this.initPromise = null;
        }
      });
    this.initPromise = runInit;
    return runInit;
  }
  /** The settings, the public tests and packages, and what a visitor without an account had in the cart. */
  private async loadCatalog(): Promise<void> {
    await this.api.configure();
    if (this.preview()) return;
    this.items.set([]);
    this.categories.set([]);
    const [items, categories] = this.serverCatalog
      ? await Promise.all([this.serverCatalog.items(), this.serverCatalog.categories()])
      : await Promise.all([
          this.api.request<Item[]>('/catalog/items', 'GET', undefined, undefined, false),
          this.api.request<Category[]>('/catalog/categories', 'GET', undefined, undefined, false),
        ]);
    if (
      !Array.isArray(items) ||
      !items.every(
        (i) =>
          typeof i.id === 'string' &&
          typeof i.name === 'string' &&
          Number.isInteger(i.mrp_paise) &&
          Array.isArray(i.category_ids),
      ) ||
      !Array.isArray(categories)
    )
      throw new WebsiteError('response');
    this.items.set(items);
    this.categories.set(categories);
    void this.loadBanners();
    try {
      const ids = JSON.parse(sessionStorage.getItem('forum-web-guest') ?? '[]');
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) this.guestIds = ids;
    } catch {
      /* no persistent draft */
    }
    this.restoreGuestLines();
  }
  /** Banners are decoration: a failure here never blocks the catalogue or shows an error. */
  async loadBanners(): Promise<void> {
    // The server render never shows banners (this call is not awaited): skip the request there.
    if (this.preview() || this.serverCatalog) return;
    try {
      const home = await this.api.request<{ banners?: unknown }>(
        '/home',
        'GET',
        undefined,
        undefined,
        false,
      );
      this.banners.set(readBanners(home?.banners));
    } catch {
      this.banners.set([]);
    }
  }
  private restoreGuestLines(): void {
    this.lines.set(
      this.guestIds.flatMap((id) => {
        const item = this.items().find((i) => i.id === id);
        return item
          ? [
              {
                id: 'guest-' + id,
                item_id: id,
                item_name: item.name,
                person_id: 'me',
                price_paise: itemPrice(item),
                mrp_paise: item.mrp_paise,
                kind: item.kind,
              },
            ]
          : [];
      }),
    );
  }
  async detail(id: string): Promise<Detail> {
    if (!this.preview() && this.serverCatalog) return this.serverCatalog.detail(id);
    if (!this.preview())
      return this.api.request<Detail>(
        '/catalog/items/' + encodeURIComponent(id),
        'GET',
        undefined,
        undefined,
        false,
      );
    const raw = previewCatalog.items.find((i) => i.id === id);
    if (!raw) throw new WebsiteError('not_found', 'This test could not be found.');
    return {
      item: raw as Item,
      description: raw.description,
      preparation: raw.preparation ?? [],
      parameters: raw.parameters ?? [],
      inclusions: raw.inclusions ?? [],
      faqs: raw.faqs ?? [],
    } as Detail;
  }
  async add(item: Item): Promise<void> {
    if (!this.canEdit()) return;
    await this.run(async () => {
      this.invalidate();
      if (this.preview() || !this.signedIn()) {
        if (this.lines().some((l) => l.item_id === item.id && l.person_id === 'me')) {
          this.message.set('This test is already in your cart for you.');
          return;
        }
        this.lines.update((ls) => [
          ...ls,
          {
            id: 'guest-' + item.id,
            item_id: item.id,
            item_name: item.name,
            person_id: 'me',
            price_paise: itemPrice(item),
            mrp_paise: item.mrp_paise,
            kind: item.kind,
          },
        ]);
        if (!this.preview()) {
          this.guestIds = this.lines().map((l) => l.item_id);
          sessionStorage.setItem('forum-web-guest', JSON.stringify(this.guestIds));
        }
      } else {
        await this.cartResult(
          await this.api.request<Outcome>('/cart/lines', 'POST', {
            item_id: item.id,
            person_id: 'me',
          }),
        );
      }
      this.message.set('Cart updated.');
    });
  }
  private applySnapshot(s: Snapshot): void {
    if (
      !s?.cart ||
      !Array.isArray(s.cart.lines) ||
      !s.cart.lines.every(
        (l) =>
          typeof l.id === 'string' &&
          typeof l.item_id === 'string' &&
          Number.isSafeInteger(l.price_paise),
      ) ||
      !Array.isArray(s.people)
    )
      throw new WebsiteError('response');
    this.snapshot.set(s);
    this.lines.set(s.cart.lines);
    this.people.set(s.people);
    const quote = s.quote?.quote ?? s.quote?.current ?? null;
    if (
      quote &&
      (typeof quote.quote_id !== 'string' ||
        !Number.isSafeInteger(quote.to_pay_paise) ||
        !Number.isFinite(Date.parse(quote.expires_at)))
    )
      throw new WebsiteError('response');
    this.quote.set(quote);
    this.priceChanged.set(s.quote?.kind === 'quote_price_changed');
    if (s.dropped_coupon?.code) {
      this.message.set(
        `Coupon ${s.dropped_coupon.code} was removed because cart conditions changed.`,
      );
    }
  }
  private async cartResult(result: Outcome): Promise<void> {
    if (result.snapshot) {
      this.applySnapshot(result.snapshot);
      return;
    }
    const labels: Record<string, string> = {
      add_blocked_duplicate: 'This test is already assigned to this person.',
      add_blocked_not_eligible: 'This test is not eligible for the selected person.',
      add_needs_person_details:
        'Complete your date of birth and gender in Account before adding this test.',
    };
    throw new WebsiteError('cart', labels[result.kind] ?? 'The cart change was not accepted.');
  }
  async refreshCart(): Promise<void> {
    if (this.preview() || !this.signedIn()) return;
    const pin = this.address()?.pincode;
    this.applySnapshot(
      await this.api.request<Snapshot>('/cart/snapshot' + (pin ? '?pincode=' + pin : '')),
    );
  }
  async remove(line: Line): Promise<void> {
    if (!this.canEdit()) return;
    await this.run(async () => {
      this.invalidate();
      if (this.preview() || !this.signedIn()) {
        this.lines.update((ls) => ls.filter((l) => l.id !== line.id));
        if (!this.preview()) {
          this.guestIds = this.lines().map((l) => l.item_id);
          sessionStorage.setItem('forum-web-guest', JSON.stringify(this.guestIds));
        }
      } else
        this.applySnapshot(
          await this.api.request<Snapshot>('/cart/lines/' + encodeURIComponent(line.id), 'DELETE'),
        );
    });
  }
  async assign(line: Line, id: string): Promise<void> {
    if (!this.canEdit()) return;
    await this.run(async () => {
      this.invalidate();
      if (this.preview()) {
        if (
          this.lines().some(
            (l) => l.id !== line.id && l.item_id === line.item_id && l.person_id === id,
          )
        )
          throw new WebsiteError('duplicate', 'This person already has this test.');
        this.lines.update((ls) => ls.map((l) => (l.id === line.id ? { ...l, person_id: id } : l)));
      } else
        await this.cartResult(
          await this.api.request<Outcome>(
            '/cart/lines/' + encodeURIComponent(line.id) + '/person',
            'PUT',
            { person_id: id },
          ),
        );
    });
  }
  async signIn(next?: string | null): Promise<void> {
    if (!this.terms()) {
      this.error.set('Please accept the terms and privacy notice to continue.');
      return;
    }
    await this.run(async () => {
      if (this.preview()) {
        this.demoSignedIn.set(true);
        this.people.set([
          {
            id: 'me',
            name: 'Sample customer',
            relation: 'self',
            date_of_birth: '1990-01-01',
            gender: 'male',
          },
          {
            id: 'sample-family',
            name: 'Sample family member',
            relation: 'spouse',
            date_of_birth: '1992-01-01',
            gender: 'female',
          },
        ]);
        this.addresses.set([
          {
            id: 'sample-home',
            type: 'home',
            house: 'Sample home',
            area: 'Sample collection area',
            pincode: '560068',
          },
        ]);
        this.profile.set({ id: 'sample-account', name: 'Sample customer' });
      } else await this.api.signIn(next);
    });
  }
  consumeSignInReturn(): SafeSignInReturn | null {
    return this.api.consumeSignInReturn();
  }
  /** A signed-in account with no name yet (a new account): shown My details once after sign-in. */
  needsDetails(): boolean {
    const p = this.profile();
    return !this.preview() && this.signedIn() && !!p && !(p.name ?? '').trim();
  }
  /** Checkout needs a mobile Supabase confirmed by code (live mode only; preview has none). */
  needsVerifiedMobile(): boolean {
    const p = this.profile();
    return !this.preview() && this.signedIn() && !!p && !p.mobile_verified;
  }
  /** Mobile sign-in, step 1. The terms box must be ticked, as for Google. */
  async sendSignInCode(phone: string): Promise<boolean> {
    if (!this.terms()) {
      this.error.set('Please accept the terms and privacy notice to continue.');
      return false;
    }
    return this.run(() => this.api.sendPhoneOtp(phone));
  }
  /** Mobile sign-in, step 2: signs in, records the terms and loads the account, as Google sign-in does. */
  async verifySignInCode(phone: string, code: string): Promise<boolean> {
    return this.run(async () => {
      const replacesSession = this.signedIn();
      await this.api.verifyPhoneOtp(phone, code);
      // Signing in over an open session may be another person: theirs goes before anything loads (C2).
      if (replacesSession) this.clearPrivateState();
      await this.api.request('/me/consents/terms', 'PUT', { text_version: 'terms-2026-12-v1.3' });
      await this.loadAccount();
    });
  }
  /** Verifying the mobile of a signed-in account, step 1: texts a code. */
  async sendMobileCode(phone: string): Promise<boolean> {
    return this.run(() => this.api.requestPhoneChange(phone));
  }
  /** Step 2: a right code confirms the number; it is then saved on the profile, where it reads as verified. */
  async confirmMobileCode(phone: string, code: string): Promise<boolean> {
    return this.run(async () => {
      await this.api.verifyPhoneChange(phone, code);
      await this.api.request('/me/mobile', 'PUT', { phone });
      await this.loadAccount();
      this.message.set('Mobile number verified.');
    });
  }
  private async loadAccount(): Promise<void> {
    this.onlinePaymentEnabled.set(false);
    const p = await this.api.request<Profile>('/me');
    this.profile.set(p);
    // On Back from PayU the browser may load the website again: the cart is empty then, but a booking waits.
    const unpaid = leftPayuWithBack(p.id);
    if (unpaid) this.payuClosed.set(paymentOrderId(unpaid));
    const [family, addresses] = await Promise.all([
      this.api.request<Person[]>('/me/family'),
      this.api.request<Address[]>('/me/addresses'),
      this.refreshPaymentPolicy(),
    ]);
    this.people.set([{ ...p, id: 'me', relation: 'self' }, ...family]);
    this.addresses.set(addresses);
    // Guest selections are removed one at a time only after a confirmed server outcome.
    for (const id of [...this.guestIds]) {
      const r = await this.api.request<Outcome>('/cart/lines', 'POST', {
        item_id: id,
        person_id: 'me',
      });
      if (!['added_to_cart', 'add_blocked_duplicate'].includes(r.kind)) break;
      this.guestIds = this.guestIds.filter((x) => x !== id);
      sessionStorage.setItem('forum-web-guest', JSON.stringify(this.guestIds));
    }
    await this.refreshCart();
    try {
      const a = JSON.parse(sessionStorage.getItem('forum-web-attempt') ?? 'null') as Attempt | null;
      if (a?.owner === p.id && typeof a.key === 'string') {
        // One saved without a usable time counts from now.
        const now = this.clock.now();
        const startedAt = Number.isFinite(a.startedAt) && a.startedAt <= now ? a.startedAt : now;
        this.keepAttempt({ key: a.key, owner: a.owner, body: null, startedAt });
      }
    } catch {
      /* invalid attempt ignored */
    }
    if (this.guestIds.length)
      this.message.set(
        'Some guest selections need your profile details before they can be added. Complete your Account details, then add them again.',
      );
  }
  private async refreshPaymentPolicy(): Promise<void> {
    this.onlinePaymentEnabled.set(false);
    this.onlinePaymentOff.set(false);
    try {
      const policy = await this.api.request<{
        cancellation_policy: string;
        online_payment_enabled?: boolean;
      }>('/checkout/policy');
      this.policy.set(policy.cancellation_policy);
      this.onlinePaymentEnabled.set(policy.online_payment_enabled === true);
      this.onlinePaymentOff.set(policy.online_payment_enabled !== true);
    } catch {
      // Without an affirmative policy, checkout only offers payment at collection.
    }
  }
  signOut(): void {
    if (this.busy()) return;
    // Signs out at once and asks Supabase to revoke this session (audit S3).
    this.api.signOut();
    this.demoSignedIn.set(false);
    this.clearPrivateState();
    this.terms.set(false);
    this.error.set('');
    this.message.set('You have signed out.');
  }
  private invalidate(): void {
    this.quote.set(null);
    this.consent.set(false);
    this.consentAt = '';
    this.previewComplete.set(false);
  }
  async chooseAddress(id: string): Promise<void> {
    if (!this.canEdit()) return;
    this.address.set(this.addresses().find((a) => a.id === id) ?? null);
    this.slot.set(null);
    this.held.set(false);
    this.days.set([]);
    this.preparationRead.set(false);
    this.invalidate();
    await this.run(async () => {
      const a = this.address();
      if (!a) return;
      if (this.preview()) {
        // Fixed fixture dates are labelled as examples and never indicate real availability.
        this.days.set([
          {
            day_key: 'Example day',
            slots: [
              {
                id: 'sample-0700',
                starts_at: '2026-11-05T07:00:00+05:30',
                ends_at: '2026-11-05T08:00:00+05:30',
                capacity_left: 2,
                best_for_fasting: true,
              },
              {
                id: 'sample-0900',
                starts_at: '2026-11-05T09:00:00+05:30',
                ends_at: '2026-11-05T10:00:00+05:30',
                capacity_left: 1,
                best_for_fasting: false,
              },
            ],
          },
        ]);
        return;
      }
      const service = await this.api.request<{ serviceable: boolean }>(
        '/serviceability/' + a.pincode,
        'GET',
        undefined,
        undefined,
        false,
      );
      if (!service.serviceable)
        throw new WebsiteError(
          'unserviceable',
          'Home collection is not available at this pincode. Choose another address.',
        );
      this.days.set(
        await this.api.request<SlotDay[]>(
          '/slots?pincode=' + a.pincode,
          'GET',
          undefined,
          undefined,
          false,
        ),
      );
      await this.refreshCart();
    });
  }
  async chooseSlot(slot: Slot): Promise<void> {
    if (!this.canEdit() || slot.capacity_left < 1) return;
    await this.run(async () => {
      this.invalidate();
      this.slot.set(null);
      this.held.set(false);
      if (this.preview()) {
        this.slot.set(slot);
        this.held.set(true);
        return;
      }
      const r = await this.api.request<{ kind: string; expires_at?: string }>(
        '/slots/' + encodeURIComponent(slot.id) + '/hold',
        'POST',
      );
      if (r.kind !== 'slot_held')
        throw new WebsiteError(
          'slot_taken',
          'That slot is no longer available. Choose another time.',
        );
      this.slot.set(slot);
      this.held.set(true);
      this.holdExpires.set(Date.parse(r.expires_at ?? ''));
      await this.refreshCart();
    });
  }
  async next(): Promise<boolean> {
    if (this.busy() || this.attempt()) return false;
    // Cleared first: a second press for the same reason then says it again.
    this.error.set('');
    const index = this.step();
    if (index === CHECKOUT_STEP.people) {
      const blocker = this.blocker();
      if (!this.lines().length || blocker) {
        this.error.set(blocker?.text ?? 'Your cart is empty.');
        return false;
      }
      if (!this.address() || !this.days().some((d) => d.slots.length)) {
        this.error.set('Choose an address with collection availability.');
        return false;
      }
    }
    if (index === CHECKOUT_STEP.slot) {
      if (!this.slot() || !this.held()) {
        this.error.set('Choose an available collection slot.');
        return false;
      }
      if (!this.preparationDone()) {
        this.error.set('Please read the fasting instructions before you continue.');
        return false;
      }
      if (!this.preview()) {
        const ok = await this.run(async () => {
          await this.refreshCart();
          await this.refreshPaymentPolicy();
          await this.recheckEmail();
        });
        if (!ok) return false;
        if (!this.signedIn()) {
          this.error.set('Please sign in again to continue.');
          return false;
        }
      }
    }
    const target = Math.min(CHECKOUT_STEP.review, index + 1);
    this.step.set(target);
    return true;
  }
  back(): void {
    if (this.canEdit()) {
      this.step.update((i) => Math.max(0, i - 1));
      this.consent.set(false);
    }
  }
  /**
   * Before review, reads the profile again when it has no email here: one added elsewhere is taken
   * over, and a missing one makes the website ask ([needsEmail]). Never throws, so a failed read
   * never blocks checkout.
   */
  private async recheckEmail(serverSaysMissing = false): Promise<void> {
    const cached = this.profile();
    if (this.preview() || !this.signedIn()) return;
    if (cached?.email?.trim() && !serverSaysMissing) return;
    try {
      const fresh = await this.api.request<Profile>('/me');
      if (!fresh || typeof fresh !== 'object' || typeof fresh.id !== 'string') return;
      if (!this.signedIn() || (cached && cached.id !== fresh.id)) return;
      this.profile.set(fresh);
    } catch {
      /* the booking goes on; the next page load asks again */
    }
  }
  /**
   * Saves only the email (PATCH /me/details keeps every other profile field). It is used as soon
   * as it is saved, with no code. Never shows the global error banner: the dialog says what
   * happened, and never with an address in it.
   */
  async saveEmail(value: string): Promise<'saved' | 'invalid' | 'failed'> {
    if (this.preview() || !this.signedIn() || this.busy()) return 'failed';
    const email = value.trim();
    if (!isValidEmail(email)) return 'invalid';
    const owner = this.profile()?.id ?? null;
    this.busy.set(true);
    try {
      const saved = await this.api.request<Profile>('/me/details', 'PATCH', { email });
      if (!this.signedIn() || (this.profile()?.id ?? null) !== owner) return 'failed';
      if (!saved || typeof saved !== 'object' || (owner !== null && saved.id !== owner))
        return 'failed';
      this.profile.set(saved);
      return 'saved';
    } catch (e) {
      return e instanceof WebsiteError && e.fields.includes('email') ? 'invalid' : 'failed';
    } finally {
      this.busy.set(false);
    }
  }
  async coupon(code: string): Promise<void> {
    if (!this.canEdit()) return;
    await this.run(async () => {
      if (this.preview()) {
        this.invalidate();
        this.message.set(
          'Coupons are checked by Forum when live booking is connected. No discount has been applied in this preview.',
        );
        return;
      }
      const trimmed = code.trim();
      if (!trimmed) {
        const removed = await this.api.request<Snapshot | Outcome>('/cart/coupon', 'DELETE');
        this.invalidate();
        if (removed && 'cart' in removed && Array.isArray(removed.cart?.lines)) {
          this.applySnapshot(removed as Snapshot);
        } else if (removed && 'snapshot' in removed && removed.snapshot) {
          this.applySnapshot(removed.snapshot);
        }
        this.message.set('Coupon removed.');
        return;
      }
      const refusal = await this.putCoupon(trimmed);
      if (refusal) throw new WebsiteError('coupon', refusal);
    });
  }
  /** Adds [code] to the cart. Answers why not when the server refuses it. */
  private async putCoupon(code: string): Promise<string> {
    const r = await this.api.request<Outcome>('/cart/coupon', 'PUT', { code });
    if (r.kind !== 'coupon_applied' || !r.snapshot) return couponRefusalText(r.reason);
    this.invalidate();
    this.applySnapshot(r.snapshot);
    this.message.set('Coupon applied.');
    return '';
  }
  /** The coupon that saves the most on the cart as it is now; null when there is none, or it could not be read. */
  async cartCoupon(): Promise<CouponOffer | null> {
    const quote = this.quote();
    if (this.preview() || !this.signedIn() || !quote || quote.applied_coupon) return null;
    try {
      const offers = await this.api.request<{ best?: boolean }[]>('/coupons');
      const best = offers.find((offer) => offer.best);
      return best ? readCouponOffer({ ...best, price_before_paise: quote.to_pay_paise }) : null;
    } catch {
      return null;
    }
  }
  /**
   * The same as [coupon], for the coupon window, which says itself what happened: false when the coupon is
   * gone. Throws when the server could not be asked.
   */
  async takeCoupon(code: string): Promise<boolean> {
    if (!this.canEdit()) throw new WebsiteError('busy');
    let refusal = '';
    const answered = await this.run(async () => {
      refusal = await this.putCoupon(code);
    });
    if (!answered) {
      if (this.signedIn()) this.error.set('');
      throw new WebsiteError('coupon');
    }
    return !refusal;
  }
  async acceptPrice(): Promise<void> {
    await this.run(async () => {
      const q = this.quote();
      if (!q) return;
      const r = await this.api.request<{ kind: string; quote?: Quote; current?: Quote }>(
        '/cart/price-change-acceptances',
        'POST',
        { current_quote_id: q.quote_id },
      );
      this.quote.set(r.quote ?? r.current ?? null);
      this.priceChanged.set(r.kind !== 'quote_ok');
      this.consent.set(false);
    });
  }
  setConsent(value: boolean): void {
    if (!this.attempt()) {
      this.consent.set(value);
      this.consentAt = value ? this.clock.iso() : '';
    }
  }
  async place(email = ''): Promise<boolean> {
    return this.run(async () => {
      if (this.preview()) {
        if (
          !this.consent() ||
          !this.preparationDone() ||
          !this.slot() ||
          !this.address() ||
          !this.lines().length
        )
          throw new WebsiteError(
            'incomplete',
            'Complete the steps and consent before finishing the preview.',
          );
        this.previewComplete.set(true);
        return;
      }
      if (!this.browser) return;
      let a = this.attempt();
      if (!a) {
        const q = this.quote(),
          address = this.address(),
          slot = this.slot(),
          profile = this.profile();
        if (
          !this.signedIn() ||
          !profile ||
          !q ||
          !address ||
          !slot ||
          !this.consent() ||
          !this.consentAt ||
          !this.preparationDone() ||
          !this.held() ||
          this.blocker() ||
          this.priceChanged() ||
          this.needsEmail()
        )
          throw new WebsiteError(
            'incomplete',
            'Complete checkout and accept the current quote before booking.',
          );
        if (
          Date.parse(q.expires_at) <= this.clock.now() ||
          this.holdExpires() <= this.clock.now()
        ) {
          await this.refreshCart();
          this.consent.set(false);
          this.held.set(false);
          this.step.set(CHECKOUT_STEP.slot);
          throw new WebsiteError(
            'expired',
            'Your quote or slot hold has expired. Choose a slot again and review the current total.',
          );
        }
        const key = 'chk_' + crypto.randomUUID().replaceAll('-', '');
        a = {
          key,
          owner: profile.id,
          startedAt: this.clock.now(),
          body: {
            checkout_attempt_id: key,
            cart_id: q.cart_id,
            quote_id: q.quote_id,
            address_id: address.id,
            address_pincode: address.pincode,
            slot_id: slot.id,
            coupon_code: q.applied_coupon?.code ?? null,
            payment_choice: this.paymentChoice(),
            consent: {
              diagnostic_accepted: true,
              marketing_accepted: false,
              text_version: 'consent-2026-10-draft',
              accepted_at: this.consentAt,
            },
          },
        };
        this.keepAttempt(a);
      }
      if (!this.isPaymentOwner(a.owner)) throw new WebsiteError('sign_in');
      // Freeze both payload and key after an uncertain response. Edits remain blocked until resolved.
      const found = await this.api.request<Order | null>(
        '/checkout/attempts/' + encodeURIComponent(a.key) + '/order',
      );
      if (!this.isPaymentOwner(a.owner)) return;
      if (found) {
        this.finishOrder(found);
        return;
      }
      if (!a.body) {
        if (this.clock.now() - a.startedAt < ATTEMPT_SETTLED_MS)
          throw new WebsiteError(
            'pending',
            'We are still checking your earlier booking. Please try again in two minutes.',
          );
        // It was never made and cannot be made any more: the cart opens again (audit 2026-12-22, A5).
        this.releaseAttempt();
        throw new WebsiteError(
          'not_booked',
          'Your earlier booking was not placed. Check your selection, then book again.',
        );
      }
      let result: Outcome;
      try {
        result = await this.api.request<Outcome>('/orders', 'POST', a.body, a.key);
      } catch (error) {
        if (this.isPaymentOwner(a.owner) && error instanceof WebsiteError) {
          if (error.code === 'payment_choice_unavailable') {
            this.onlinePaymentEnabled.set(false);
            this.onlinePaymentOff.set(true);
          }
          // A refusal means that nothing was booked, so the cart opens again (A5). A session that ended says
          // nothing about the booking: that attempt is checked after the next sign-in.
          if (!isUncertainAnswer(error) && error.code !== 'sign_in') {
            this.releaseAttempt();
            // What was refused may have changed elsewhere: show the cart as it is now.
            if (error.code !== 'payment_choice_unavailable')
              await this.refreshCart().catch(() => undefined);
            // What keeps the cart from being booked is said, and put right, on the first step.
            if (this.blocker()) this.step.set(CHECKOUT_STEP.people);
          }
        }
        throw error;
      }
      if (!this.isPaymentOwner(a.owner)) return;
      if (result.kind === 'order_placed' && result.order) {
        this.finishOrder(result.order);
        if (
          this.paymentOrder()?.id === result.order.id &&
          result.order.payment_status === 'payment_pending' &&
          result.order.status === 'payment_pending'
        ) {
          let kind: PayuLaunch = 'failed';
          try {
            kind = await this.startPayu(result.order.id, email);
          } catch (error) {
            if (error instanceof WebsiteError && error.code === 'network') kind = 'checking';
          }
          if (this.isPaymentOwner(a.owner))
            this.initialPayuFeedback.set({ orderId: result.order.id, kind });
        }
        return;
      }
      this.releaseAttempt();
      if (result.kind === 'price_changed' && result.current) {
        this.quote.set(result.current);
        this.priceChanged.set(true);
      }
      if (result.kind === 'slot_unavailable') {
        this.slot.set(null);
        this.held.set(false);
        this.step.set(CHECKOUT_STEP.slot);
      }
      // The server found no email on the account: read it again, so the website asks for one (C4).
      if (result.kind === 'email_required') await this.recheckEmail(true);
      throw new WebsiteError(
        result.kind,
        (PLACEMENT_REFUSALS as Record<string, string | undefined>)[result.kind] ??
          'The booking was not placed. Refresh your cart and review your details.',
      );
    });
  }
  /** Kept over a page load without the booking's details, because they hold the consent. */
  private keepAttempt(a: Attempt): void {
    const { key, owner, startedAt } = a;
    sessionStorage.setItem('forum-web-attempt', JSON.stringify({ key, owner, startedAt }));
    this.attempt.set(a);
  }
  /** Nothing was booked: the cart can change again, and a new booking needs a new consent. */
  private releaseAttempt(): void {
    this.clearAttempt();
    this.setConsent(false);
  }
  private clearAttempt(): void {
    this.attempt.set(null);
    sessionStorage.removeItem('forum-web-attempt');
  }
  private finishOrder(o: Order): void {
    if (
      typeof o.id !== 'string' ||
      typeof o.booking_ref !== 'string' ||
      !Number.isSafeInteger(o.total_paise)
    )
      throw new WebsiteError('response');
    const online =
      o.payment_status === 'payment_pending' ||
      o.status === 'payment_pending' ||
      !!o.payu_hold_expires_at;
    if (online && !paymentOrderId(o.id)) throw new WebsiteError('response');
    this.confirmed.set(online ? null : o);
    this.paymentOrder.set(online ? o : null);
    this.initialPayuFeedback.set(null);
    this.checkoutCouponOffered = false;
    this.lines.set([]);
    this.quote.set(null);
    this.snapshot.set(null);
    this.clearAttempt();
    this.step.set(CHECKOUT_STEP.people);
    this.slot.set(null);
    this.address.set(null);
    this.held.set(false);
    this.consent.set(false);
    this.preparationRead.set(false);
  }
  private isPaymentOwner(owner: string): boolean {
    return this.browser && !this.preview() && this.signedIn() && this.profile()?.id === owner;
  }

  private payuPath(id: string): string {
    const orderId = paymentOrderId(id);
    if (!orderId || !this.isPaymentOwner(this.profile()?.id ?? ''))
      throw new WebsiteError('payment_unavailable');
    return `/orders/${orderId}/payu`;
  }

  async paymentStatus(orderId: string): Promise<PaymentStatusView> {
    const owner = this.profile()?.id ?? '';
    const result = await this.api.request<PaymentStatusView>(this.payuPath(orderId) + '/status');
    if (
      !this.isPaymentOwner(owner) ||
      result?.order_id !== paymentOrderId(orderId) ||
      !paymentStates.includes(result.payment_state) ||
      typeof result.can_retry !== 'boolean' ||
      typeof result.can_switch !== 'boolean' ||
      (result.expires_at !== null && !Number.isFinite(Date.parse(result.expires_at)))
    ) {
      throw new WebsiteError('response', 'Payment status could not be checked. Please try again.');
    }
    return result;
  }

  async switchPayu(orderId: string): Promise<string> {
    const path = this.payuPath(orderId);
    const owner = this.profile()?.id ?? '';
    const result = await this.api.request<{ kind: string }>(
      path + '/switch',
      'POST',
      undefined,
      crypto.randomUUID(),
    );
    if (
      !this.isPaymentOwner(owner) ||
      ![
        'pay_at_collection',
        'payment_not_due',
        'payu_checkout_pending',
        'payu_unavailable',
      ].includes(result?.kind)
    )
      throw new WebsiteError(
        'response',
        'Payment choice could not be changed. Check your booking status.',
      );
    return result.kind;
  }

  async paymentRefund(
    orderId: string,
  ): Promise<Pick<Order, 'refund' | 'status' | 'payment_status'> | null> {
    const result = await this.paymentBooking(orderId);
    return (
      result && {
        refund: result.refund,
        status: result.status,
        payment_status: result.payment_status,
      }
    );
  }

  /** The signed-in owner's booking behind a payment, for the result page; null for anyone else. */
  async paymentBooking(orderId: string): Promise<Order | null> {
    const path = this.payuPath(orderId);
    const owner = this.profile()?.id ?? '';
    const result = await this.api.request<Order>(path.slice(0, -'/payu'.length));
    if (!this.isPaymentOwner(owner) || result?.id !== paymentOrderId(orderId)) return null;
    return result;
  }

  /** The coupon that saves the most on a booking that waits for its payment; null when there is none, or it could not be read. */
  async bookingCoupon(orderId: string): Promise<CouponOffer | null> {
    try {
      const path = this.payuPath(orderId);
      const owner = this.profile()?.id ?? '';
      const answer = await this.api.request<{ offer?: unknown }>(path + '/coupon');
      return this.isPaymentOwner(owner) ? readCouponOffer(answer?.offer) : null;
    } catch {
      return null;
    }
  }

  /** Adds [offer] to such a booking. The server asks PayU first whether the last payment went through. */
  async addBookingCoupon(orderId: string, offer: CouponOffer): Promise<BookingCouponResult> {
    const path = this.payuPath(orderId);
    const owner = this.profile()?.id ?? '';
    const answer = await this.api.request<{ kind: string; coupon?: unknown; offer?: unknown }>(
      path + '/coupon',
      'POST',
      { code: offer.code, to_pay_paise: offer.to_pay_paise },
    );
    const coupon = readCouponOffer(answer?.coupon);
    if (!this.isPaymentOwner(owner)) throw new WebsiteError('sign_in');
    if (answer?.kind === 'coupon_added' && coupon) return { kind: 'added', coupon };
    if (answer?.kind === 'payu_checkout_pending') return { kind: 'checking' };
    if (answer?.kind === 'offer_changed')
      return { kind: 'changed', coupon: readCouponOffer(answer.offer) };
    if (['payment_not_due', 'payu_unavailable'].includes(answer?.kind))
      return { kind: 'changed', coupon: null };
    throw new WebsiteError('response');
  }

  /** The browser brought back the page from which PayU was opened. True when a booking waits for its payment. */
  backFromPayu(): boolean {
    const orderId = this.payuRedirecting();
    if (!orderId) return false;
    this.payuRedirecting.set(null);
    forgetPayuTrip();
    this.payuClosed.set(paymentOrderId(orderId));
    return true;
  }

  async startPayu(orderId: string, email = ''): Promise<PayuLaunch> {
    const path = this.payuPath(orderId);
    const owner = this.profile()!;
    if (this.launchingOrders.has(path)) return 'checking';
    this.launchingOrders.add(path);
    try {
      const value = email.trim();
      // PayU gets only a verified email (quick 261203-mv8): a typed one is saved, and waits for
      // its code when the server does not count it as verified at once.
      if (value && owner.email_verified !== true) {
        const profile = await this.patchProfile(
          owner.name,
          value,
          owner.date_of_birth,
          owner.gender,
        );
        if (!this.isPaymentOwner(owner.id) || profile.id !== owner.id) return 'unavailable';
        this.profile.set(profile);
        if (profile.email_verified !== true) return 'email_verify';
      }
      if (!this.isPaymentOwner(owner.id)) return 'unavailable';
      const result = await this.api.request<{ kind: string; checkout_url?: unknown }>(
        path + '/attempts',
        'POST',
        undefined,
        crypto.randomUUID(),
      );
      if (!this.isPaymentOwner(owner.id)) return 'unavailable';
      switch (result.kind) {
        case 'payu_checkout_ready': {
          const url = checkedPayuCheckoutUrl(result.checkout_url);
          if (!url || !this.document.defaultView) return 'failed';
          this.payuRedirecting.set(orderId);
          keepPayuTrip(orderId, owner.id);
          this.document.defaultView.location.assign(url);
          return 'redirected';
        }
        case 'payu_checkout_pending':
          return 'checking';
        case 'payu_unavailable':
          return 'unavailable';
        case 'payment_not_due':
          return 'not_due';
        default:
          return 'failed';
      }
    } catch (error) {
      if (error instanceof WebsiteError && error.code === 'payu_email_required')
        return 'email_required';
      throw error;
    } finally {
      this.launchingOrders.delete(path);
    }
  }

  /**
   * Opening My bookings or Reports while another action runs (checkout, saving the profile) must not lose the
   * load: the page would say "loading" for ever. The list waits its turn instead (audit 2026-12-20, C3).
   */
  private waitForTurn(list: 'orders' | 'reports', state: WritableSignal<ListState>): void {
    this.waitingLists.add(list);
    if (state() !== 'loaded') state.set('loading');
  }
  private loadWaitingList(): void {
    const [next] = this.waitingLists;
    if (!next) return;
    this.waitingLists.delete(next);
    // What the finished action said (a refused booking, for one) stays on screen.
    if (next === 'orders') void this.loadOrders(true);
    else void this.loadReports(true);
  }
  async loadOrders(keepNotice = false): Promise<void> {
    if (this.busy()) return this.waitForTurn('orders', this.ordersState);
    const ok = await this.run(async () => {
      this.ordersState.set('loading');
      this.orders.set(this.preview() ? [] : await this.api.request<Order[]>('/orders'));
      this.ordersState.set('loaded');
    }, keepNotice);
    if (!ok && this.ordersState() === 'loading') this.ordersState.set('failed');
  }
  async loadReports(keepNotice = false): Promise<void> {
    if (this.busy()) return this.waitForTurn('reports', this.reportsState);
    const ok = await this.run(async () => {
      this.documentLink.set(null);
      this.reportsState.set('loading');
      if (this.preview()) {
        this.reports.set([]);
        this.reportsState.set('loaded');
        return;
      }
      this.reports.set(await this.api.request<Report[]>('/reports'));
      this.reportsState.set('loaded');
    }, keepNotice);
    if (!ok && this.reportsState() === 'loading') this.reportsState.set('failed');
  }
  /** Asks for a short-lived link to the displayed version of [report]; the view is logged only on click. */
  async openReport(report: Report): Promise<void> {
    await this.run(async () => {
      // An earlier link (maybe another family member's report) goes before anything else (audit I3).
      this.documentLink.set(null);
      if (this.preview()) return;
      const link = await this.api.request<{ source: string; expires_at: string; version: number }>(
        '/reports/' + encodeURIComponent(report.id) + '/document-links',
        'POST',
        { version: report.version },
      );
      const u = new URL(link.source);
      if (u.protocol !== 'https:' || !(Date.parse(link.expires_at) > this.clock.now()))
        throw new WebsiteError('link', 'The report link has expired. Please try again.');
      if (link.version !== report.version)
        throw new WebsiteError(
          'link',
          'This report changed. Please refresh your reports and try again.',
        );
      this.documentLink.set({
        url: u.toString(),
        expiresAt: Date.parse(link.expires_at),
        reportId: report.id,
        version: report.version,
        patientFirstName: report.patient_first_name,
        testName: report.test_name,
      });
    });
  }
  /**
   * The customer clicked 'View PDF' for [report]. Only a matching, unexpired link may open; then the view is
   * logged for that report and version (audit S4), fire-and-forget.
   */
  viewDocument(event: Event, report: Report): void {
    const link = this.documentLink();
    if (!link || link.reportId !== report.id || link.version !== report.version) {
      event.preventDefault();
      this.documentLink.set(null);
      return;
    }
    if (link.expiresAt <= this.clock.now()) {
      event.preventDefault();
      this.documentLink.set(null);
      this.error.set('Your report link has expired. Request a fresh link.');
      return;
    }
    try {
      void Promise.resolve(
        this.api.request('/reports/' + encodeURIComponent(link.reportId) + '/access-log', 'POST', {
          kind: 'viewed',
          version: link.version,
        }),
      ).catch(() => undefined);
    } catch {
      /* logging a view never blocks opening the report */
    }
  }
  private patchProfile(
    name: Person['name'],
    email: string | null,
    dob: Person['date_of_birth'],
    gender: Person['gender'],
  ) {
    return this.api.request<Profile>('/me', 'PATCH', {
      name: name ?? null,
      email,
      date_of_birth: dob ?? null,
      gender: gender ?? null,
    });
  }

  /** Saves the account holder's details; [email] is already trimmed (it can be changed, not removed). */
  async saveProfile(
    name: string,
    dob: string,
    gender: string,
    phone: string,
    email: string | null,
  ): Promise<void> {
    if (this.preview()) return;
    await this.run(async () => {
      const p = await this.patchProfile(name, email, dob, gender);
      this.profile.set(p);
      if (phone) await this.api.request('/me/mobile', 'PUT', { phone });
      await this.loadAccount();
    });
  }
  /**
   * Checks the 6-digit code sent to the pending (or saved unverified) email. It shows no global
   * banner: the code panel says what happened, and never with an address in it (quick 261203-mv8).
   */
  async verifyEmail(value: string): Promise<EmailVerifyResult> {
    if (this.preview() || !this.signedIn()) return 'failed';
    const code = value.trim();
    if (!/^\d{6}$/.test(code)) return 'invalid';
    const answer = await this.emailRequest(() =>
      this.api.request<Profile>('/me/email/verify', 'POST', { code }),
    );
    if (answer === true) return 'verified';
    switch (answer) {
      case 'email_code_incorrect':
        return 'incorrect';
      case 'email_code_expired':
        return 'expired';
      case 'email_code_locked':
        return 'locked';
      case 'email_not_pending':
        return 'not_pending';
      case 'validation_error':
        return 'invalid';
      default:
        return 'failed';
    }
  }
  /** Sends a new code (or the first code for a saved unverified email). */
  async resendEmailCode(): Promise<EmailResendResult> {
    if (this.preview() || !this.signedIn()) return 'failed';
    const answer = await this.emailRequest(() =>
      this.api.request<Profile>('/me/email/resend', 'POST'),
    );
    if (answer === true) return 'sent';
    switch (answer) {
      case 'rate_limited':
      case 'http_429':
        return 'wait';
      case 'email_not_pending':
        return 'not_pending';
      case 'service_unavailable':
        return 'unavailable';
      default:
        return 'failed';
    }
  }
  /** Drops the address waiting for its code; the saved email stays. */
  async cancelPendingEmail(): Promise<boolean> {
    if (this.preview() || !this.signedIn()) return false;
    return (
      (await this.emailRequest(() => this.api.request<Profile>('/me/email/pending', 'DELETE'))) ===
      true
    );
  }
  /**
   * One email code request: keeps a 200 Profile only for the same signed-in account and answers
   * true, else the error code. A refusal reads the profile again (best effort), so the panel shows
   * the server's current code and wait times.
   */
  private async emailRequest(send: () => Promise<Profile>): Promise<true | string> {
    if (this.busy()) return 'busy';
    const owner = this.profile()?.id ?? null;
    if (!owner) return 'failed';
    this.busy.set(true);
    try {
      const answer = await send();
      if (!this.keepOwnProfile(owner, answer)) return 'failed';
      return true;
    } catch (e) {
      if (isAccountUnavailable(e)) {
        this.clearPrivateState();
        this.demoSignedIn.set(false);
        return 'failed';
      }
      const code = e instanceof WebsiteError ? e.code : 'failed';
      if (e instanceof WebsiteError && !['network', 'sign_in', 'preview'].includes(code)) {
        try {
          this.keepOwnProfile(owner, await this.api.request<Profile>('/me'));
        } catch {
          /* the panel still says what happened */
        }
      }
      return code;
    } finally {
      this.busy.set(false);
    }
  }
  private keepOwnProfile(owner: string, answer: unknown): boolean {
    if (
      !answer ||
      typeof answer !== 'object' ||
      (answer as Profile).id !== owner ||
      !this.signedIn() ||
      this.profile()?.id !== owner
    )
      return false;
    this.profile.set(answer as Profile);
    return true;
  }
  async addFamily(data: Record<string, unknown>): Promise<void> {
    if (this.preview()) return;
    await this.run(async () => {
      await this.api.request('/me/family', 'POST', data, 'fam_' + crypto.randomUUID());
      await this.loadAccount();
    });
  }
  /** Changes a saved address, keeping its id; the list is read again so checkout sees the new text. */
  async updateAddress(id: string, data: Record<string, unknown>): Promise<void> {
    if (this.preview()) return;
    const prevPincode =
      this.addresses().find((a) => a.id === id)?.pincode ??
      (this.address()?.id === id ? this.address()?.pincode : undefined) ??
      null;
    let recheckAddressId: string | null = null;
    await this.run(async () => {
      await this.api.request('/me/addresses/' + encodeURIComponent(id), 'PATCH', data);
      this.addresses.set(await this.api.request<Address[]>('/me/addresses'));
      const open = this.address();
      if (open && open.id === id) {
        const updated = this.addresses().find((a) => a.id === open.id) ?? null;
        this.address.set(updated);
        if (!updated || (prevPincode && updated.pincode !== prevPincode)) {
          this.invalidate();
          this.slot.set(null);
          this.held.set(false);
          this.holdExpires.set(0);
          this.days.set([]);
          this.quote.set(null);
          if (updated) {
            recheckAddressId = updated.id;
          }
        }
      }
    });
    if (recheckAddressId) {
      await this.chooseAddress(recheckAddressId);
    }
  }
  async addAddress(data: Record<string, unknown>): Promise<void> {
    if (this.preview()) return;
    await this.run(async () => {
      await this.api.request('/me/addresses', 'POST', data, 'addr_' + crypto.randomUUID());
      this.addresses.set(await this.api.request<Address[]>('/me/addresses'));
    });
  }
  async deleteFamily(id: string): Promise<boolean> {
    if (this.preview()) return false;
    let deleted = false;
    await this.run(async () => {
      const res = await this.api.request<{ kind: string }>(
        '/me/family/' + encodeURIComponent(id),
        'DELETE',
      );
      if (res?.kind === 'blocked_by_active_booking') {
        throw new WebsiteError(
          'blocked_by_active_booking',
          'This family member has an active booking and cannot be removed right now.',
        );
      }
      deleted = true;
      await this.loadAccount();
      this.message.set('Family member removed.');
    });
    return deleted;
  }
  async deleteAddress(id: string): Promise<boolean> {
    if (this.preview()) return false;
    let deleted = false;
    await this.run(async () => {
      const res = await this.api.request<{ kind: string }>(
        '/me/addresses/' + encodeURIComponent(id),
        'DELETE',
      );
      if (res?.kind === 'blocked_by_active_booking') {
        throw new WebsiteError(
          'blocked_by_active_booking',
          'This address is used by an active booking and cannot be removed right now.',
        );
      }
      deleted = true;
      this.addresses.set(await this.api.request<Address[]>('/me/addresses'));
      if (this.address()?.id === id) {
        this.address.set(null);
        this.slot.set(null);
        this.held.set(false);
        this.days.set([]);
        this.invalidate();
      }
      this.message.set('Address removed.');
    });
    return deleted;
  }
  async cancelOrder(orderId: string, reasonCode: string): Promise<boolean> {
    if (this.preview()) return false;
    let cancelled = false;
    await this.run(async () => {
      const key = 'can_' + crypto.randomUUID().replaceAll('-', '');
      const res = await this.api.request<{ kind?: string }>(
        '/orders/' + encodeURIComponent(orderId) + '/cancellation',
        'POST',
        { reason_code: reasonCode },
        key,
      );
      if (res?.kind && res.kind.includes('not_allowed')) {
        throw new WebsiteError(
          'cancel_not_allowed',
          'This booking can no longer be cancelled online. Contact support for help.',
        );
      }
      cancelled = true;
      this.orders.set(await this.api.request<Order[]>('/orders'));
      this.message.set('Your booking has been cancelled.');
    });
    return cancelled;
  }
  /**
   * The account's notification switches (quick 261201-nha). Not run through run(): the
   * Notifications section shows its own messages, without the global busy state or banner.
   */
  async notificationPreferences(): Promise<NotificationPreferences> {
    if (this.preview()) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    return this.preferenceRequest(() => this.api.request<unknown>('/me/notification-preferences'));
  }
  /** Turns one notification channel on or off at once; answers every switch as saved. */
  async setNotificationPreference(
    channel: NotificationChannel,
    enabled: boolean,
  ): Promise<NotificationPreferences> {
    if (this.preview())
      throw new WebsiteError('preview', 'This preview does not save notification choices.');
    return this.preferenceRequest(() =>
      this.api.request<unknown>('/me/notification-preferences', 'PUT', { channel, enabled }),
    );
  }
  private async preferenceRequest(send: () => Promise<unknown>): Promise<NotificationPreferences> {
    const signedOut = () => new WebsiteError('sign_in', 'Please sign in again to continue.');
    if (!this.signedIn()) throw signedOut();
    const owner = this.profile()?.id ?? null;
    const answer = await send();
    // A profile that only finished loading meanwhile (null, then an id) is the same account; only
    // two different known ids are an account switch (AUDIT-5b).
    const now = this.profile()?.id ?? null;
    if (!this.signedIn() || (owner !== null && now !== null && owner !== now)) throw signedOut();
    const preferences = readNotificationPreferences(answer);
    if (!preferences) throw new WebsiteError('response');
    return preferences;
  }
  async requestServiceAlert(pincode: string): Promise<boolean> {
    if (this.preview() || !this.signedIn()) return false;
    return this.run(async () => {
      await this.api.request('/serviceability/' + encodeURIComponent(pincode) + '/alert', 'PUT');
      this.message.set(`We’ll notify you when home collection opens in ${pincode}.`);
    });
  }
}
