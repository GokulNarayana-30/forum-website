import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import {
  Component,
  DestroyRef,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, Meta, SafeUrl } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  CouponOffer,
  instant,
  money,
  Order,
  paymentOrderId,
  rupees,
  slotTimeRange,
  PaymentStatusView,
  PayuLaunch,
  refundProgressText,
} from '../core/models';
import { couponWasOffered, keepCouponOffered } from '../core/payu-tab';
import { WebsiteStore } from '../core/store';
import { CouponChoice, CouponOfferDialog, CouponUse } from './coupon-offer-dialog';
import { EmailVerifyPanel } from './email-verify-panel';

const MAX_CHECKS = 8;
/** While the server confirms PayU's reply with its own check: up to two minutes. */
const MAX_PROCESSING_CHECKS = 40;
const POLL_MS = 3000;

/**
 * The Android link back into the app (`forumlabs://app/payment-return`). The button's link has a website
 * fallback (My bookings) for a phone without the app. The automatic attempt on load has none: Chrome blocks
 * opening an app without a fresh tap and would then follow the fallback to the website sign-in (seen
 * 2026-11-24), so a blocked attempt now just leaves this page and its button.
 */
export function appReturnLink(orderId: string | null, fallback = true): string {
  const query = orderId ? `?order=${orderId}` : '';
  const web = fallback
    ? `S.browser_fallback_url=${encodeURIComponent('https://forumlabs.in/bookings')};`
    : '';
  return `intent://app/payment-return${query}#Intent;scheme=forumlabs;package=com.forumhospital.forum_labs;${web}end`;
}

@Component({
  selector: 'forum-payment-status',
  imports: [RouterLink, FormsModule, EmailVerifyPanel, CouponOfferDialog],
  host: { '(window:pageshow)': 'onPageShow($event)' },
  template: `
    @if (forApp()) {
      <!-- A payment started in the app ends here (owner, 2026-11-22): hand back to the app, never ask to sign in. -->
      <section class="pay-card" aria-label="Back to the app" aria-live="polite">
        <div class="pay-icon processing" aria-hidden="true">
          <span class="processing-spinner"></span>
        </div>
        <h2>Taking you back to the Forum Labs app…</h2>
        <p class="pay-lead">
          Your payment is being confirmed. The app shows the result as soon as PayU confirms it.
        </p>
        <div class="pay-actions">
          <a class="button" [href]="appLink()">Open the Forum Labs app</a>
        </div>
        <p class="pay-note">If the app does not open, close this page to go back to it.</p>
      </section>
    } @else {
      <section
        class="pay-card"
        [class.embedded]="embedded()"
        aria-label="Payment status"
        aria-live="polite"
      >
        @if (!embedded()) {
          <div class="pay-icon" [class]="'pay-icon ' + tone()" aria-hidden="true">
            @switch (tone()) {
              @case ('processing') {
                <span class="processing-spinner"></span>
              }
              @case ('success') {
                <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              }
              @case ('warning') {
                <svg viewBox="0 0 24 24"><path d="M12 7v6M12 16.5v.5" /></svg>
              }
              @default {
                <svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.5" /></svg>
              }
            }
          </div>
        } @else if (tone() === 'processing') {
          <span class="processing-spinner small" aria-hidden="true"></span>
        }
        <h2>{{ heading() }}</h2>
        @if (store.ready() && store.preview()) {
          <p class="pay-lead">Online payment is available for live bookings.</p>
        } @else if (store.ready() && !store.signedIn()) {
          <p class="pay-lead">Sign in to check your booking and payment.</p>
          <div class="pay-actions">
            <a class="button" routerLink="/sign-in" [queryParams]="{ next: '/bookings' }"
              >Sign in</a
            >
          </div>
        } @else if (!activeId()) {
          <p class="pay-lead">Open the booking from My bookings to check its payment.</p>
          <div class="pay-actions">
            <a class="button" routerLink="/bookings">View my bookings</a>
          </div>
        } @else if (store.ready() && store.signedIn()) {
          @if (lead()) {
            <p class="pay-lead" [class.processing]="processing()">{{ lead() }}</p>
          }
          @if (message()) {
            <p class="pay-note" role="status">{{ message() }}</p>
          }
          @if (extraRefund()) {
            <p class="pay-note" data-testid="extra-refund">{{ extraRefund() }}</p>
          }
          @if (isWaiting() && added(); as coupon) {
            <p class="pay-note" role="status">
              {{ coupon.code }} added. You pay {{ rupees(coupon.to_pay_paise) }}.
            </p>
          }
          @if (booking(); as order) {
            <dl class="pay-details">
              <div>
                <dt>Booking</dt>
                <dd>{{ order.booking_ref }}</dd>
              </div>
              <div>
                <dt>{{ status()?.payment_state === 'paid' ? 'Amount paid' : 'Amount' }}</dt>
                <dd>{{ money(order.total_paise) }}</dd>
              </div>
              @if (order.slot_starts_at) {
                <div>
                  <dt>Collection</dt>
                  <dd>{{ collectionTime(order) }}</dd>
                </div>
              }
              @if (order.lines?.length) {
                <div>
                  <dt>Tests</dt>
                  <dd>{{ testNames(order) }}</dd>
                </div>
              }
              @if (order.patients.length) {
                <div>
                  <dt>For</dt>
                  <dd>{{ patientNames(order) }}</dd>
                </div>
              }
            </dl>
          }
          <!-- Only when the server has no fallback email and asks for one (it sends a Forum address otherwise). -->
          @if (feedback() === 'email_required') {
            <label class="pay-email" for="payu-email-{{ activeId() }}"
              >Email
              <input
                id="payu-email-{{ activeId() }}"
                type="email"
                autocomplete="email"
                [ngModel]="email()"
                (ngModelChange)="email.set($event)"
                [required]="feedback() === 'email_required'"
                [disabled]="acting()"
            /></label>
          }
          <!-- A typed email waits for its code: PayU gets only a verified email (quick 261203-mv8). -->
          @if (feedback() === 'email_verify') {
            <div class="pay-email">
              <forum-email-verify-panel (verified)="retry(true)" (changeAddress)="changeEmail()" />
            </div>
          }
          <div class="pay-actions">
            @if (
              (status()?.can_retry || feedback() === 'email_required') &&
              feedback() !== 'email_verify'
            ) {
              <button
                class="button"
                type="button"
                [disabled]="acting() || (feedback() === 'email_required' && !email().trim())"
                (click)="retry()"
              >
                {{
                  status()?.payment_state === 'awaiting_payment'
                    ? 'Pay online'
                    : 'Try payment again'
                }}
              </button>
            }
            @if (status()?.can_switch && !processing()) {
              <button
                class="button outline"
                type="button"
                [disabled]="acting()"
                (click)="switchToCollection()"
              >
                Pay at collection
              </button>
            }
            @if (rebook()) {
              <button class="button" type="button" [disabled]="checkingNow()" (click)="bookAgain()">
                Book again
              </button>
            }
            @if (
              status()?.payment_state === 'paid' || status()?.payment_state === 'pay_at_collection'
            ) {
              @if (!embedded()) {
                <a class="button" routerLink="/bookings">View my bookings</a>
                <a class="button outline" routerLink="/tests">Book another test</a>
              }
            } @else {
              <button
                class="button outline"
                type="button"
                [disabled]="acting() || checkingNow()"
                (click)="refresh()"
              >
                {{ checkingNow() ? 'Checking…' : 'Check status' }}
              </button>
              @if (!embedded()) {
                <button class="text-link" type="button" (click)="leave()">My bookings</button>
              }
            }
          </div>
          @if (!embedded()) {
            <forum-coupon-offer-dialog />
          }
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .pay-card {
      max-width: 34rem;
      margin: 2.5rem auto;
      padding: 2.5rem 2rem;
      background: var(--white);
      border: 1px solid var(--border);
      border-radius: 16px;
      text-align: center;
    }
    .pay-card.embedded {
      margin: 0;
      padding: 1.25rem;
      text-align: left;
      max-width: none;
    }
    .pay-card h2 {
      font-size: 1.5rem;
      margin: 1rem 0 0.5rem;
    }
    .pay-card.embedded h2 {
      font-size: 1.1rem;
      margin-top: 0;
    }
    .pay-icon {
      width: 4.5rem;
      height: 4.5rem;
      margin: 0 auto;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: var(--blush);
    }
    .pay-icon svg {
      width: 2.25rem;
      height: 2.25rem;
      fill: none;
      stroke: var(--primary);
      stroke-width: 2.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .pay-icon.success {
      background: #e7f6ec;
    }
    .pay-icon.success svg {
      stroke: #1e7b45;
    }
    .pay-icon.warning {
      background: #fdf1e3;
    }
    .pay-icon.warning svg {
      stroke: #a15c07;
    }
    .pay-lead {
      color: var(--body);
      line-height: 1.6;
      margin: 0 auto 1.25rem;
      max-width: 28rem;
    }
    .pay-note {
      font-size: 0.9rem;
      color: var(--body);
    }
    .pay-details {
      margin: 1.5rem 0;
      padding: 1.25rem 1.25rem 0.25rem;
      background: var(--blush-light);
      border-radius: 16px;
      text-align: left;
    }
    .pay-details div {
      display: flex;
      justify-content: space-between;
      gap: 1rem;
      margin-bottom: 1rem;
    }
    .pay-details dt {
      color: var(--body);
      font-size: 0.85rem;
    }
    .pay-details dd {
      margin: 0;
      color: var(--ink);
      font-weight: 600;
      font-size: 0.9rem;
      text-align: right;
    }
    .pay-email {
      display: block;
      text-align: left;
      margin: 1rem 0;
    }
    .pay-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      align-items: center;
      gap: 0.75rem;
      margin-top: 1.5rem;
    }
    .pay-card.embedded .pay-actions {
      justify-content: flex-start;
      margin-top: 1rem;
    }
    .processing-spinner {
      display: block;
      width: 2.25rem;
      height: 2.25rem;
      border: 3px solid var(--white);
      border-top-color: var(--primary);
      border-radius: 50%;
      animation: payment-spin 0.9s linear infinite;
    }
    .processing-spinner.small {
      width: 1.25rem;
      height: 1.25rem;
      border-color: var(--blush);
      border-top-color: var(--primary);
    }
    @media (prefers-reduced-motion: reduce) {
      .processing-spinner {
        animation-duration: 2.4s;
      }
    }
    @keyframes payment-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (max-width: 760px) {
      .pay-card {
        margin: 1.25rem 16px;
        padding: 2rem 1.25rem;
      }
      .pay-card.embedded {
        margin: 0;
      }
      .pay-actions .button {
        width: 100%;
      }
    }
  `,
})
export class PaymentStatus {
  readonly orderId = input<string | null>(null);
  protected readonly store = inject(WebsiteStore);
  private readonly platform = inject(PLATFORM_ID);
  private readonly params = signal<string | null>(null);
  protected readonly activeId = computed(() => paymentOrderId(this.orderId() ?? this.params()));
  /** Opened by PayU's return for a payment started in the app (`app=1`), never inside a booking card. */
  private readonly appReturn = signal(false);
  protected readonly forApp = computed(() => !this.orderId() && this.appReturn());
  private readonly router = inject(Router);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly document = inject(DOCUMENT);
  /**
   * The app's own link, with only a checked order id: Android opens the Forum Labs app (closing this tab);
   * a phone without the app falls back to My bookings on this website.
   */
  private readonly rawAppLink = computed(() => appReturnLink(paymentOrderId(this.params())));
  protected readonly appLink = computed<SafeUrl>(() =>
    this.sanitizer.bypassSecurityTrustUrl(this.rawAppLink()),
  );
  protected readonly status = signal<PaymentStatusView | null>(null);
  protected readonly feedback = signal<PayuLaunch | null>(null);
  private readonly ownerId = computed(() => this.store.profile()?.id);
  protected readonly email = signal('');
  protected readonly message = signal('');
  protected readonly rebook = signal(false);
  protected readonly acting = signal(false);
  protected readonly instant = instant;
  protected readonly money = money;
  protected readonly rupees = rupees;
  /** Inside a booking card (an order id input) the page stays compact: no icon, no details block. */
  protected readonly embedded = computed(() => !!this.orderId());
  protected readonly booking = signal<Order | null>(null);
  /** The coupon that was added on this page. */
  protected readonly added = signal<CouponOffer | null>(null);
  private readonly couponWindow = viewChild(CouponOfferDialog);
  /** What the coupon window may offer. Asked for once, when the booking waits for its payment. */
  private coupon: CouponOffer | null = null;
  private couponRead = false;
  /** PayU sent the customer here because they pressed Cancel on its page. */
  private cancelled = false;
  /** The customer came back from PayU without paying: the next answer decides whether the window opens by itself. */
  private closedPayu = false;
  /** Counts how often the browser brought this page back as it was: each time it reads the booking again. */
  private readonly broughtBack = signal(0);
  /** A manual "Check status" in flight; the answer may well be unchanged, so say when it was checked. */
  protected readonly checkingNow = signal(false);
  /** Cancelled by the customer or by us. A booking that was not paid in time keeps its payment pending. */
  private readonly wasCancelled = computed(() => {
    const order = this.booking();
    return (
      !!order &&
      ['cancelled', 'refunded'].includes(order.status) &&
      order.payment_status !== 'payment_pending'
    );
  });
  /** What the page says: the server's answer, but a cancelled booking is never confirmed, nor out of time (audit B1). */
  private readonly shown = computed(() => {
    const state = this.status()?.payment_state;
    return this.wasCancelled() && ['paid', 'pay_at_collection', 'expired'].includes(state ?? '')
      ? 'cancelled'
      : state;
  });
  protected readonly tone = computed(() => {
    switch (this.shown()) {
      case 'paid':
      case 'pay_at_collection':
        return 'success';
      case 'retryable':
      case 'expired':
      case 'cancelled':
        return 'warning';
      case 'awaiting_payment':
      case 'refund_in_progress':
      case 'refunded':
        return 'info';
      default:
        return 'processing';
    }
  });
  protected readonly lead = computed(() => {
    const status = this.status();
    // A failed start has its own, more accurate note: do not repeat "didn't go through" above it.
    if (this.feedback() === 'failed') return '';
    switch (this.shown()) {
      case 'paid':
        return 'Thank you. Your home collection is booked and paid. We’ll keep you updated as your collection time approaches.';
      case 'pay_at_collection':
        return 'Your booking is confirmed. Pay by cash or UPI when we collect your sample.';
      case 'awaiting_payment':
        return status?.expires_at
          ? `Your slot is held until ${instant(status.expires_at)}. Complete the payment to confirm your booking.`
          : 'Complete the payment to confirm your booking.';
      case 'retryable':
        return `Your payment didn’t go through. Try again${status?.expires_at ? ` before ${instant(status.expires_at)}` : ''}, or pay at collection instead. If any amount was deducted, it will be refunded automatically.`;
      case 'expired':
        return 'The payment wasn’t completed in time, so the slot was released. If any amount was deducted, it will be refunded automatically.';
      case 'cancelled':
        return 'This booking was cancelled, so nobody will come to collect a sample. If any amount was deducted, it will be refunded automatically.';
      case 'refund_in_progress':
      case 'refunded':
        return '';
      default:
        return 'We’re confirming your payment with PayU. This usually takes a few seconds. Please don’t pay again.';
    }
  });
  /** The booking is paid or due at collection, and money beside it goes back: say so under the answer (audit M2). */
  protected readonly extraRefund = computed(() =>
    ['paid', 'pay_at_collection'].includes(this.status()?.payment_state ?? '')
      ? refundProgressText(this.booking()?.refund)
      : '',
  );
  protected collectionTime(order: Order): string {
    const range = order.slot_ends_at
      ? slotTimeRange({
          id: '',
          starts_at: order.slot_starts_at!,
          ends_at: order.slot_ends_at,
          capacity_left: 0,
          best_for_fasting: false,
        })
      : '';
    const day = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(Date.parse(order.slot_starts_at!));
    return range ? `${day}, ${range}` : instant(order.slot_starts_at);
  }
  protected testNames(order: Order): string {
    return (order.lines ?? []).map((line) => line.test_name).join(', ');
  }
  protected patientNames(order: Order): string {
    return order.patients.map((patient) => patient.first_name || 'Me').join(', ');
  }
  protected readonly isWaiting = computed(() => {
    const state = this.status()?.payment_state;
    return state === 'checking' || state === 'awaiting_payment' || state === 'retryable';
  });
  /** Before the first answer, and while the server checks PayU's reply. */
  protected readonly processing = computed(() => {
    const state = this.status()?.payment_state;
    return (
      state === 'checking' ||
      (!this.status() && !!this.activeId() && this.store.signedIn() && !this.store.preview())
    );
  });
  protected readonly heading = computed(() => {
    switch (this.shown()) {
      case 'awaiting_payment':
        return 'Complete your payment';
      case 'retryable':
        return 'Payment not completed';
      case 'paid':
        return 'Payment confirmed';
      case 'pay_at_collection':
        return 'Pay at collection';
      case 'expired':
        return 'The payment hold expired';
      case 'cancelled':
        return 'Booking cancelled';
      case 'refund_in_progress':
        return 'Refund in progress';
      case 'refunded':
        return 'Refunded';
      default:
        return 'Processing your payment…';
    }
  });
  private generation = 0;
  private destroyed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(Meta).updateTag({ name: 'robots', content: 'noindex,nofollow' });
    const route = inject(ActivatedRoute);
    route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((query) => {
      const ids = query.getAll('order');
      this.params.set(ids.length === 1 ? ids[0] : null);
      this.appReturn.set(query.get('app') === '1');
      this.cancelled = query.get('cancelled') === '1';
    });
    // Try the app straight away; the button stays for a browser that wants a tap first.
    effect(() => {
      if (!this.forApp() || !isPlatformBrowser(this.platform)) return;
      const link = appReturnLink(paymentOrderId(this.params()), false);
      untracked(() => this.document.defaultView?.location.assign(link));
    });
    inject(DestroyRef).onDestroy(() => {
      this.stop();
      this.destroyed = true;
    });
    effect(() => {
      this.broughtBack();
      const id = this.activeId();
      // Only a different account restarts the page: a saved profile for the same account (for
      // example the PayU email waiting for its code) must keep the page state (quick 261203-mv8).
      const owner = this.ownerId();
      const ready = this.store.ready() && this.store.signedIn() && !this.store.preview();
      untracked(() => {
        this.stop();
        this.status.set(null);
        this.booking.set(null);
        this.checkingNow.set(false);
        this.email.set('');
        this.message.set('');
        this.rebook.set(false);
        this.acting.set(false);
        this.feedback.set(null);
        this.added.set(null);
        this.coupon = null;
        this.couponRead = false;
        this.couponWindow()?.end();
        if (!isPlatformBrowser(this.platform) || !ready || !owner || !id) return;
        if (!this.embedded()) {
          this.closedPayu = this.cancelled || this.store.payuClosed() === id;
          this.store.payuClosed.set(null);
        }
        const feedback = this.store.initialPayuFeedback();
        if (feedback?.orderId === id) this.showFeedback(feedback.kind);
        void this.read(id, owner, this.generation, 1);
      });
    });
  }

  private stop(): void {
    this.generation++;
    clearTimeout(this.timer);
  }

  private current(id: string, owner: string, generation: number): boolean {
    return (
      generation === this.generation &&
      id === this.activeId() &&
      this.store.signedIn() &&
      this.store.profile()?.id === owner
    );
  }

  /** An answer that belongs to the booking on this page, whatever was started on it since. */
  private sameBooking(id: string, owner: string): boolean {
    return !this.destroyed && this.current(id, owner, this.generation);
  }

  private async read(id: string, owner: string, generation: number, count: number): Promise<void> {
    try {
      const status = await this.store.paymentStatus(id);
      const expired = status.payment_state === 'expired';
      // A booking that was cancelled gets the same answer: only the booking tells which of the two it is.
      const order =
        expired && !this.embedded() ? await this.store.paymentBooking(id).catch(() => null) : null;
      if (!this.current(id, owner, generation)) return;
      if (order) this.booking.set(order);
      this.status.set(status);
      this.rebook.set(expired);
      if (!this.embedded()) void this.offerCoupon(id, owner, status);
      if (!this.embedded() && !this.booking()) {
        void this.store.paymentBooking(id).then(
          (order) => {
            if (order && this.current(id, owner, generation)) this.booking.set(order);
          },
          () => undefined,
        );
      }
      if (!this.isWaiting()) {
        this.feedback.set(null);
        this.message.set(expired ? 'Book again to select a new collection slot.' : '');
        if (status.payment_state === 'refund_in_progress' || status.payment_state === 'refunded') {
          const order = await this.store.paymentRefund(id).catch(() => null);
          if (!order || !this.current(id, owner, generation)) return;
          const rebook = order.status === 'cancelled' && order.payment_status === 'payment_pending';
          this.rebook.set(rebook);
          const text =
            status.payment_state === 'refund_in_progress' && order.refund?.state === 'pending'
              ? refundProgressText(order.refund)
              : '';
          this.message.set(
            // This payment also goes back when the customer has booked again by now.
            [text, rebook ? 'Not booked again yet? Choose a new collection slot.' : '']
              .filter(Boolean)
              .join(' '),
          );
        }
      } else if (
        count < (status.payment_state === 'checking' ? MAX_PROCESSING_CHECKS : MAX_CHECKS)
      ) {
        this.timer = setTimeout(() => void this.read(id, owner, generation, count + 1), POLL_MS);
      }
    } catch {
      if (this.current(id, owner, generation))
        this.message.set('Payment status could not be checked. Please try again.');
    }
  }

  protected async refresh(): Promise<void> {
    const id = this.activeId(),
      owner = this.store.profile()?.id;
    if (
      !isPlatformBrowser(this.platform) ||
      !id ||
      !owner ||
      !this.store.signedIn() ||
      this.store.preview()
    )
      return;
    this.stop();
    this.message.set('');
    const before = this.status()?.payment_state;
    const generation = this.generation;
    this.checkingNow.set(true);
    try {
      await this.read(id, owner, generation, MAX_CHECKS);
    } finally {
      if (generation === this.generation) this.checkingNow.set(false);
    }
    if (!this.current(id, owner, generation) || this.message()) return;
    if (this.status()?.payment_state === before) {
      const time = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(Date.now());
      this.message.set(`Checked at ${time} IST. No change yet.`);
    }
  }

  /**
   * The payment can have arrived since the page said that the time was over: then the page shows that, and nothing is booked
   * twice. Without an answer the customer goes on. A payment that arrives after the new booking goes back.
   */
  protected async bookAgain(): Promise<void> {
    const id = this.activeId();
    if (this.status()?.payment_state === 'expired') await this.refresh();
    if (this.destroyed || id !== this.activeId() || !this.rebook()) return;
    await this.router.navigateByUrl('/tests');
  }

  /** The browser brought back this page as it was when PayU's page opened. In a booking card the page around it answers. */
  protected onPageShow(event: PageTransitionEvent): void {
    if (event.persisted && !this.embedded() && this.store.backFromPayu())
      this.broughtBack.update((times) => times + 1);
  }

  /**
   * Every answer of the server: reads the coupon that saves the most once, for a booking that waits for its
   * payment, and closes the window when it no longer does. The window opens by itself only for a customer
   * who came back from PayU without paying. After a payment that failed, the page first says what happened
   * to the money; the coupon then comes on the way out (owner, 2026-12-28).
   */
  private async offerCoupon(id: string, owner: string, status: PaymentStatusView): Promise<void> {
    const byItself = this.closedPayu;
    this.closedPayu = false;
    if (!status.can_retry) this.couponWindow()?.end();
    else if (!this.couponRead && !couponWasOffered(id)) {
      this.couponRead = true;
      const coupon = await this.store.bookingCoupon(id);
      if (!this.sameBooking(id, owner)) return;
      this.coupon = coupon;
      if (byItself) await this.askCoupon();
    }
  }

  /** The coupon window, once for each booking. Null when there is nothing to offer now. */
  private async askCoupon(): Promise<CouponChoice | null> {
    const id = this.activeId(),
      owner = this.store.profile()?.id,
      window = this.couponWindow(),
      { coupon } = this;
    if (
      !id ||
      !owner ||
      !coupon ||
      !window ||
      this.acting() ||
      !this.status()?.can_retry ||
      couponWasOffered(id)
    )
      return null;
    keepCouponOffered(id);
    const choice = await window.ask({
      offer: coupon,
      useLabel: 'Use coupon and pay',
      declineLabel: 'Not now',
      use: (offer) => this.useCoupon(id, owner, offer),
    });
    if (choice === 'used') void this.retry();
    return choice;
  }

  private async useCoupon(id: string, owner: string, offer: CouponOffer): Promise<CouponUse> {
    // No other answer may come in between: the payment that starts next needs the status as it is.
    this.stop();
    const generation = this.generation;
    this.acting.set(true);
    try {
      const result = await this.store.addBookingCoupon(id, offer);
      // The page shows another booking by now: neither its price nor its payment is touched.
      if (!this.sameBooking(id, owner)) return { offer: null };
      if (result.kind === 'checking')
        return {
          offer,
          notice: 'PayU is still checking your last payment. Try again in a few minutes.',
        };
      const { coupon } = result;
      if (result.kind === 'changed')
        return {
          offer: coupon,
          notice: coupon ? 'The offer has changed. This is the offer now.' : '',
        };
      this.added.set(coupon);
      this.booking.update(
        (order) => order && { ...order, total_paise: result.coupon.to_pay_paise },
      );
      return 'used';
    } finally {
      if (this.current(id, owner, generation)) {
        this.acting.set(false);
        this.timer = setTimeout(() => void this.read(id, owner, generation, 1), POLL_MS);
      }
    }
  }

  /** "My bookings" on an unpaid booking: the coupon comes up before the customer goes, if it did not yet. */
  protected async leave(): Promise<void> {
    if (this.couponWindow()?.asking()) return;
    const choice = await this.askCoupon();
    if (choice === null || choice === 'declined') await this.router.navigateByUrl('/bookings');
  }

  /** Change address on the code panel: back to the email field. */
  protected changeEmail(): void {
    if (this.acting()) return;
    this.showFeedback('email_required');
  }

  private showFeedback(kind: PayuLaunch): void {
    this.feedback.set(kind);
    if (kind === 'email_required') this.message.set('Enter your email to continue online payment.');
    if (kind === 'email_verify')
      this.message.set('Enter the code we sent to your email to continue online payment.');
    if (kind === 'failed')
      // The start itself failed (PayU did not answer or refused): no payment began.
      this.message.set(
        'We couldn’t reach PayU just now, so the payment didn’t start and nothing was charged. Try again in a few minutes, or pay at collection.',
      );
    if (kind === 'unavailable') this.message.set('Online payment is currently unavailable.');
    if (kind === 'checking' || kind === 'not_due')
      this.message.set('Checking your payment. Please wait for the booking status.');
  }

  protected async switchToCollection(): Promise<void> {
    const id = this.activeId(),
      owner = this.store.profile()?.id;
    if (
      !isPlatformBrowser(this.platform) ||
      !id ||
      !owner ||
      !this.status()?.can_switch ||
      this.acting()
    )
      return;
    this.stop();
    const generation = this.generation;
    this.acting.set(true);
    try {
      const result = await this.store.switchPayu(id);
      if (!this.current(id, owner, generation)) return;
      this.showFeedback(result === 'payu_unavailable' ? 'unavailable' : 'checking');
      await this.read(id, owner, generation, 1);
    } catch {
      if (this.current(id, owner, generation))
        this.message.set('Payment choice could not be changed. Check your booking status.');
    } finally {
      if (this.current(id, owner, generation)) this.acting.set(false);
    }
  }

  protected async retry(skip = false): Promise<void> {
    const id = this.activeId(),
      owner = this.store.profile()?.id;
    if (
      !isPlatformBrowser(this.platform) ||
      !id ||
      !owner ||
      this.acting() ||
      (!this.status()?.can_retry &&
        this.feedback() !== 'email_required' &&
        this.feedback() !== 'email_verify')
    )
      return;
    this.stop();
    const generation = this.generation;
    this.acting.set(true);
    try {
      const result = await this.store.startPayu(id, skip ? '' : this.email());
      if (!this.current(id, owner, generation)) return;
      this.showFeedback(result);
      if (result !== 'redirected') await this.read(id, owner, generation, 1);
    } catch {
      if (this.current(id, owner, generation))
        this.message.set('Check your booking status before trying again.');
    } finally {
      if (this.current(id, owner, generation)) this.acting.set(false);
    }
  }
}
