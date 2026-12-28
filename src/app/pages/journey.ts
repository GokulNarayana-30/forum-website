import { isPlatformBrowser } from '@angular/common';
import {
  Component,
  Injector,
  PLATFORM_ID,
  RESPONSE_INIT,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Title, Meta } from '@angular/platform-browser';
import { SafeSignInReturn, safeSignInReturn } from '../core/api';
import { WebsiteStore } from '../core/store';
import { SupportChatService } from '../core/support-chat.service';
import {
  CouponOffer,
  Detail,
  Item,
  Order,
  addressLine,
  detailMetaDescription,
  image,
  itemImage,
  instant,
  itemPrice,
  money,
  steps,
  CHECKOUT_STEP,
  groupSlotsByPeriod,
  istDayKey,
  slotDayLabel,
  slotTimeRange,
} from '../core/models';
import { Summary } from './summary';
import { BookingStatus } from './booking-status';
import { Account } from './account';
import { PhoneCode } from './phone-code';
import { FastingDialog } from './fasting-dialog';
import { OnlineOffDialog } from './online-off-dialog';
import { CouponOfferDialog } from './coupon-offer-dialog';
import { EmailVerifyPrompt } from './email-verify-prompt';
import { LegalDocument } from './legal-document';
import { PRIVACY_POLICY, TERMS_OF_USE } from './legal-text';
import { ReportsList } from './reports-list';

/** The views search engines may index: the public catalogue and the public static pages. */
const INDEXABLE_VIEWS = ['tests', 'detail', 'help', 'privacy', 'terms', 'delete-account'];
@Component({
  selector: 'forum-journey',
  imports: [
    FormsModule,
    RouterLink,
    Summary,
    BookingStatus,
    Account,
    PhoneCode,
    FastingDialog,
    OnlineOffDialog,
    CouponOfferDialog,
    EmailVerifyPrompt,
    LegalDocument,
    ReportsList,
  ],
  templateUrl: './journey.html',
  styleUrl: './journey.scss',
  host: { '(window:pageshow)': 'onPageShow($event)' },
})
export class Journey {
  protected readonly privacyPolicy = PRIVACY_POLICY;
  protected readonly termsOfUse = TERMS_OF_USE;
  protected readonly store = inject(WebsiteStore);
  private readonly chat = inject(SupportChatService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  // Only set while the server renders a page; the browser has no response to change.
  private readonly responseInit = inject(RESPONSE_INIT, { optional: true });
  protected readonly view = signal('');
  protected readonly nextReturn = signal<SafeSignInReturn | null>(null);
  protected readonly detail = signal<Detail | null>(null);
  protected readonly detailLoading = signal(false);
  protected readonly query = signal('');
  protected readonly category = signal('');
  protected readonly kind = signal('');
  protected readonly sort = signal('popular');
  protected readonly fasting = signal('');
  protected readonly filtersOpen = signal(false);
  protected readonly activeFilters = computed(
    () => Number(!!this.kind()) + Number(!!this.fasting()) + Number(this.sort() !== 'popular'),
  );
  protected readonly money = money;
  protected readonly instant = instant;
  protected readonly addressLine = addressLine;
  protected readonly image = image;
  protected readonly itemImage = itemImage;
  protected readonly itemPrice = itemPrice;
  protected readonly steps = steps;
  protected readonly STEP = CHECKOUT_STEP;
  /** The fasting popup (owner, 2026-11-22): opens by itself on the time step of a fasting booking. */
  protected readonly fastingOpen = signal(false);
  /** Online payment is down: Confirm asks first (owner, 2026-11-23). */
  protected readonly onlineOffOpen = signal(false);
  /** The coupon that saves the most on this cart, read on the last step; null when there is none to offer. */
  private readonly coupon = signal<CouponOffer | null>(null);
  private readonly couponWindow = viewChild(CouponOfferDialog);
  protected readonly fastingHours = computed(() => {
    const preparation = this.store.snapshot()?.preparation;
    if (preparation)
      return {
        min: preparation.fasting_min_hours ?? null,
        max: preparation.fasting_max_hours ?? null,
      };
    const fasting = this.store
      .lines()
      .map((line) => this.store.items().find((item) => item.id === line.item_id))
      .filter((item) => item?.fasting_required);
    const mins = fasting.map((item) => item?.fasting_hours_min ?? 0).filter(Boolean);
    const maxes = fasting.map((item) => item?.fasting_hours_max ?? 0).filter(Boolean);
    return {
      min: mins.length ? Math.max(...mins) : null,
      max: maxes.length ? Math.max(...maxes) : null,
    };
  });
  protected fastingHoursShort(): string {
    const { min, max } = this.fastingHours();
    if (min && max && max > min) return `${min}–${max} hours`;
    return min || max ? `at least ${min || max} hours` : 'as the lab instructs';
  }
  protected acknowledgeFasting(): void {
    this.store.preparationRead.set(true);
    this.fastingOpen.set(false);
  }
  protected readonly slotTimeRange = slotTimeRange;
  /** The day tab the customer picked; until then the held slot's day or the first day with open times. */
  protected readonly chosenDay = signal<string | null>(null);
  protected readonly slotDays = computed(() => {
    const today = istDayKey(Date.now());
    return this.store.days().map((day) => ({
      key: day.day_key,
      ...slotDayLabel(day.day_key, today),
      open: day.slots.filter((slot) => slot.capacity_left > 0).length,
      groups: groupSlotsByPeriod(day.slots),
    }));
  });
  protected readonly activeDay = computed(() => {
    const days = this.slotDays();
    const held = this.store.slot();
    const heldDay = held
      ? days.find((day) =>
          day.groups.some((group) => group.slots.some((slot) => slot.id === held.id)),
        )?.key
      : undefined;
    const key = this.chosenDay() ?? heldDay;
    return (
      days.find((day) => day.key === key) ?? days.find((day) => day.open > 0) ?? days[0] ?? null
    );
  });
  protected couponCode = '';
  protected paymentEmail = '';
  protected readonly selectedOrder = signal<Order | null>(null);
  protected readonly filtered = computed(() => {
    const search = this.query().trim().toLowerCase();
    let items = this.store
      .items()
      .filter(
        (i) =>
          (!this.category() || i.category_ids.includes(this.category())) &&
          (!this.kind() || i.kind === this.kind()) &&
          (!this.fasting() ||
            (this.fasting() === 'yes'
              ? i.fasting_required === true
              : i.fasting_required === false)) &&
          (!search || `${i.name} ${i.id}`.toLowerCase().includes(search)),
      );
    if (this.sort() === 'price-low') items = items.sort((a, b) => itemPrice(a) - itemPrice(b));
    if (this.sort() === 'price-high') items = items.sort((a, b) => itemPrice(b) - itemPrice(a));
    return items;
  });
  private detailSequence = 0;
  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.query.set(params.get('q') ?? '');
      this.category.set(params.get('category') ?? '');
      this.nextReturn.set(safeSignInReturn(params.get('next')));
    });
    this.route.data.pipe(takeUntilDestroyed()).subscribe((d) => {
      this.view.set(d['view']);
      // An unknown address still shows the helpful page, but search engines must see a 404.
      if (d['view'] === 'not-found' && this.responseInit) this.responseInit.status = 404;
      if (d['detail']) {
        this.detail.set(d['detail']);
        this.title.setTitle(d['detail'].item.name + ' | Forum Labs');
        this.meta.updateTag({ name: 'description', content: detailMetaDescription(d['detail']) });
      } else if (d['view'] !== 'detail') {
        this.detail.set(null);
      }
    });
    effect(() => {
      const ready = this.store.ready(),
        signed = this.store.signedIn(),
        view = this.view();
      untracked(() => {
        if (!ready) return;

        if (signed && view === 'bookings') void this.store.loadOrders();
        if (signed && view === 'reports') void this.store.loadReports();
        if (signed && ['cart', 'checkout'].includes(view))
          void this.store.run(() => this.store.refreshCart());
        if (isPlatformBrowser(this.platformId) && view === 'help' && this.chat.canConnectLive())
          void this.chat.refreshUnread();
      });
    });
    effect(() => {
      const view = this.view();
      // help, privacy, terms and delete-account are public and prerendered, and the owner's
      // hand-written sitemap (f6e99c7c) already submitted them; the generated sitemap lists only
      // indexable pages. Every private or per-visitor page stays noindex.
      this.meta.updateTag({
        name: 'robots',
        content: INDEXABLE_VIEWS.includes(view) ? 'index,follow' : 'noindex,nofollow',
      });
    });
    // Open the fasting popup once on the time step of a fasting booking, until it is read.
    effect(() => {
      const open =
        this.view() === 'checkout' &&
        this.store.step() === CHECKOUT_STEP.slot &&
        this.store.needsFasting() &&
        !this.store.preparationRead();
      if (open && isPlatformBrowser(this.platformId)) untracked(() => this.fastingOpen.set(true));
    });
    // The last step looks up the coupon for the window, quietly and in time: Back never waits for it.
    effect((onCleanup) => {
      const lastStep = this.view() === 'checkout' && this.store.step() === CHECKOUT_STEP.review;
      const quote = lastStep ? this.store.quote() : null;
      let outdated = false;
      onCleanup(() => (outdated = true));
      untracked(() => {
        this.coupon.set(null);
        if (!quote || quote.applied_coupon || this.store.checkoutCouponOffered) return;
        void this.store.cartCoupon().then((coupon) => {
          if (!outdated) this.coupon.set(coupon);
        });
      });
    });
    // Back from PayU: the cart is empty by now, but a booking waits for its payment. The payment page takes
    // the place of the finished checkout, so the next Back does not lead to an empty cart first.
    effect(() => {
      const orderId = this.store.payuClosed();
      if (orderId) untracked(() => void this.openPayment(orderId, this.view() === 'checkout'));
    });
    // On the checkout a refusal is said far above the buttons: unseen, pressing one looks like nothing happened.
    effect(() => {
      const reason = this.view() === 'checkout' && this.store.error();
      if (reason) untracked(() => this.showRefusal(reason));
    });
    effect(() => {
      const signedIn = this.store.signedIn();
      const view = this.view();
      if (!signedIn || view !== 'bookings') this.selectedOrder.set(null);
      if (!signedIn || view !== 'checkout') this.paymentEmail = '';
    });
  }
  protected contains(item: Item): boolean {
    return this.store.lines().some((l) => l.item_id === item.id && l.person_id === 'me');
  }
  protected categoryName(id: string): string {
    return this.store.categories().find((c) => c.id === id)?.name ?? 'Lab test';
  }
  protected async loadDetail(): Promise<void> {
    const seq = ++this.detailSequence;
    this.detail.set(null);
    this.store.error.set('');
    this.detailLoading.set(true);
    try {
      const d = await this.store.detail(this.route.snapshot.paramMap.get('id') ?? '');
      if (seq === this.detailSequence) {
        this.detail.set(d);
        this.title.setTitle(d.item.name + ' | Forum Labs');
        this.meta.updateTag({ name: 'description', content: detailMetaDescription(d) });
      }
    } catch {
      this.store.error.set('This test could not be loaded. Please try again.');
    } finally {
      if (seq === this.detailSequence) this.detailLoading.set(false);
    }
  }
  protected async checkout(): Promise<void> {
    if (!this.store.lines().length) return;
    await this.router.navigateByUrl(this.store.signedIn() ? '/checkout' : '/sign-in');
  }
  protected async signIn(): Promise<void> {
    const next = this.nextReturn();
    await this.store.signIn(next);
    if (this.store.signedIn()) await this.afterSignIn();
  }
  /** After a mobile or sample sign-in: a new account adds its details first, then the visitor goes on. */
  protected async afterSignIn(): Promise<void> {
    if (this.store.needsDetails()) {
      this.store.message.set(
        'Welcome! Add your name and details to finish setting up your account.',
      );
      await this.router.navigateByUrl('/account');
      return;
    }
    await this.router.navigateByUrl(this.nextReturn() ?? '/checkout');
  }
  /**
   * Back from PayU's page restores this page from the browser's cache, still
   * saying "Taking you to secure payment". Show the booking's payment status instead.
   */
  protected onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) this.store.backFromPayu();
  }
  private openPayment(orderId: string, replaceUrl = false): Promise<boolean> {
    return this.router.navigate(['/payment-status'], {
      queryParams: { order: orderId },
      replaceUrl,
    });
  }
  protected async place(): Promise<void> {
    if (this.store.showOnlinePaymentOff()) {
      this.onlineOffOpen.set(true);
      return;
    }
    await this.placeBooking();
  }
  protected async bookAtCollection(): Promise<void> {
    this.onlineOffOpen.set(false);
    await this.placeBooking();
  }
  private async placeBooking(): Promise<void> {
    const ok = await this.store.place(this.paymentEmail);
    if (!ok) return;
    this.paymentEmail = '';
    const payment = this.store.paymentOrder();
    if (payment) {
      if (this.store.initialPayuFeedback()?.kind !== 'redirected') {
        await this.openPayment(payment.id);
      }
      return;
    }
    if (this.store.previewComplete() || this.store.confirmed())
      await this.router.navigateByUrl('/confirmation');
  }
  private focusStep(): void {
    const heading = document.getElementById('checkout-step-heading');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }
  /** Brings [reason] into view: next to the patients when it is said there, else at the top of the page. */
  private showRefusal(reason: string): void {
    afterNextRender(
      () => {
        const places = document.querySelectorAll('.feedback.error, .checkout-layout .inline-error');
        const nearest = [...places].reverse().find((place) => place.textContent?.includes(reason));
        nearest?.scrollIntoView?.({ block: 'center' });
      },
      { injector: this.injector },
    );
  }
  protected async next(): Promise<void> {
    if (await this.store.next()) this.focusStep();
  }
  protected async back(): Promise<void> {
    if (await this.stayWithCoupon()) return;
    this.store.back();
    this.focusStep();
  }
  /**
   * Back from the last step offers the coupon that saves the most, once in a checkout (owner, 2026-12-28).
   * Only this button asks: a website that holds up the browser's own Back counts as spam for Google
   * (Search spam policies, "back button hijacking").
   */
  private async stayWithCoupon(): Promise<boolean> {
    const offer = this.coupon();
    const window = this.couponWindow();
    if (window?.asking()) return true;
    if (!offer || !window || this.store.checkoutCouponOffered || this.store.priceChanged())
      return false;
    this.store.checkoutCouponOffered = true;
    const choice = await window.ask({
      offer,
      useLabel: 'Use coupon',
      declineLabel: 'Go back',
      use: async ({ code }) => ((await this.store.takeCoupon(code)) ? 'used' : { offer: null }),
    });
    if (choice === 'used') this.focusStep();
    return choice !== 'declined';
  }
  /** My bookings asks to verify the email: the code flow is in My account. */
  protected openAccount(): void {
    void this.router.navigateByUrl('/account');
  }
  protected closeFilters(trigger: HTMLButtonElement): void {
    this.filtersOpen.set(false);
    trigger.focus();
  }
}
