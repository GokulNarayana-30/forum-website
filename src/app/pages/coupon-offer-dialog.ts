import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { CouponOffer, rupees } from '../core/models';

/**
 * How the window ended: the coupon is on the booking; the customer said no, with the second button or
 * with Escape; or nothing was decided, because the offer was gone or the booking no longer needs it.
 */
export type CouponChoice = 'used' | 'declined' | 'closed';

/** What became of using the coupon. Not used: what the window offers from here on, and why; null offers nothing. */
export type CouponUse = 'used' | { offer: CouponOffer | null; notice?: string };

export interface CouponQuestion {
  offer: CouponOffer;
  useLabel: string;
  declineLabel: string;
  /** Adds the coupon. When it throws, nothing was changed and the customer may try again. */
  use: (offer: CouponOffer) => Promise<CouponUse>;
}

/**
 * The coupon that saves the most, shown once to a customer who goes back from payment (owner,
 * 2026-12-28), the website twin of the app's window. Nothing is added without a click, the way out is
 * always there, and there is no countdown: it only names the price with and without the coupon.
 */
@Component({
  selector: 'forum-coupon-offer-dialog',
  template: `
    @if (question(); as asked) {
      <dialog
        #dialog
        class="coupon-dialog"
        aria-labelledby="coupon-offer-title"
        [attr.aria-describedby]="offer() ? 'coupon-offer-body' : null"
        (cancel)="$event.preventDefault(); leave()"
        (close)="closedByBrowser()"
      >
        <span class="coupon-icon" aria-hidden="true">%</span>
        @if (offer(); as offer) {
          <h2 id="coupon-offer-title">
            Save {{ rupees(offer.saving_paise) }} with {{ offer.code }}
          </h2>
          <p id="coupon-offer-body">
            Pay <strong>{{ rupees(offer.to_pay_paise) }}</strong> instead of
            {{ rupees(offer.price_before_paise) }}.
          </p>
        } @else {
          <h2 id="coupon-offer-title">This offer is no longer available</h2>
        }
        @if (notice()) {
          <p class="notice-box" role="status">{{ notice() }}</p>
        }
        @if (offer(); as offer) {
          <button class="button" type="button" [disabled]="busy()" (click)="use(asked, offer)">
            {{ busy() ? 'Please wait…' : asked.useLabel }}
          </button>
        }
        <button class="button outline" type="button" [disabled]="busy()" (click)="leave()">
          {{ offer() ? asked.declineLabel : 'Close' }}
        </button>
      </dialog>
    }
  `,
  styles: `
    .coupon-dialog {
      width: min(calc(100% - 32px), 26rem);
      padding: 2rem 1.5rem 1.5rem;
      border: 0;
      border-radius: 16px;
      background: var(--white);
      color: var(--ink);
      text-align: center;
      box-shadow: 0 20px 40px rgb(17 24 39 / 20%);
    }
    .coupon-dialog::backdrop {
      background: rgb(17 24 39 / 45%);
    }
    .coupon-icon {
      display: grid;
      place-items: center;
      width: 3.5rem;
      height: 3.5rem;
      margin: 0 auto 0.75rem;
      border-radius: 50%;
      background: var(--blush);
      color: var(--primary);
      font-weight: 700;
      font-size: 1.5rem;
    }
    h2 {
      font-size: 1.25rem;
      margin: 0 0 0.5rem;
      overflow-wrap: anywhere;
    }
    p {
      color: var(--body);
      line-height: 1.6;
      margin: 0.5rem 0;
    }
    strong {
      color: var(--ink);
    }
    .button {
      margin-top: 0.75rem;
      width: 100%;
    }
  `,
})
export class CouponOfferDialog {
  /** Open, or about to be drawn: a second press on the button behind it changes nothing. */
  readonly asking = computed(() => !!this.question());
  protected readonly question = signal<CouponQuestion | null>(null);
  protected readonly offer = signal<CouponOffer | null>(null);
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly rupees = rupees;
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private answer: ((choice: CouponChoice) => void) | undefined;
  /** The booking no longer waits for this window: it closes, after an answer that is on its way. */
  private over = false;

  constructor() {
    effect(() => {
      const element = this.dialog()?.nativeElement;
      if (this.question() && element) this.show(element);
    });
    inject(DestroyRef).onDestroy(() => this.finish('closed'));
  }

  ask(question: CouponQuestion): Promise<CouponChoice> {
    this.finish('closed');
    this.over = false;
    this.offer.set(question.offer);
    this.notice.set('');
    this.question.set(question);
    return new Promise((resolve) => (this.answer = resolve));
  }

  /** Closes the window when the booking was paid meanwhile, or its hold ran out. */
  end(): void {
    this.over = true;
    if (!this.busy()) this.finish('closed');
  }

  protected leave(): void {
    if (!this.busy()) this.finish(this.offer() ? 'declined' : 'closed');
  }

  protected async use(question: CouponQuestion, offer: CouponOffer): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set('');
    let result: CouponUse;
    try {
      result = await question.use(offer);
    } catch {
      result = { offer, notice: 'Couldn’t apply this coupon. Try again.' };
    }
    if (this.question() !== question) return;
    this.busy.set(false);
    if (result === 'used') this.finish('used');
    else if (this.over) this.finish('closed');
    else {
      this.offer.set(result.offer);
      this.notice.set(result.notice ?? '');
    }
  }

  /** A browser may close a dialog on Escape without asking first: that is a no, unless an answer is on its way. */
  protected closedByBrowser(): void {
    const element = this.dialog()?.nativeElement;
    if (!element || element.open) return;
    if (this.busy()) this.show(element);
    else this.leave();
  }

  /** showModal keeps the page behind out of reach of the mouse, the keyboard and screen readers. */
  private show(element: HTMLDialogElement): void {
    if (element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }

  private finish(choice: CouponChoice): void {
    const { answer } = this;
    if (!answer) return;
    this.answer = undefined;
    // Closed before it leaves the page: only then does the browser give the focus back.
    this.dialog()?.nativeElement.close?.();
    this.question.set(null);
    this.busy.set(false);
    answer(choice);
  }
}
