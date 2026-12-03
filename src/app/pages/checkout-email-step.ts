import { Component, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EMAIL_MAX } from '../core/email';
import { WebsiteStore } from '../core/store';
import { EmailVerifyPanel } from './email-verify-panel';

/**
 * The optional "Get booking and report updates by email?" step (quick 261201-nha), the website
 * twin of the app's checkout email screen. It is shown at Coupon & review, before the payment
 * choice, only for a signed-in customer whose profile has no email. Nothing is kept in the browser.
 * A new address waits for its 6-digit code, so the step then shows the shared code panel
 * (quick 261203-mv8).
 */
@Component({
  selector: 'forum-checkout-email-step',
  imports: [FormsModule, EmailVerifyPanel],
  template: `
    @if (mode() === 'verify') {
      <p class="email-step-body">
        Booking and report emails start once you confirm this email. You can also confirm it later
        in your account.
      </p>
      <forum-email-verify-panel (verified)="confirmed()" (changeAddress)="changeAddress()" />
      <div class="actions step-actions email-step-actions">
        <button
          class="button outline"
          type="button"
          [disabled]="store.busy() || !store.canEdit()"
          (click)="back.emit()"
        >
          ← Back
        </button>
        <div class="email-step-choices">
          <button class="button outline" type="button" [disabled]="store.busy()" (click)="skip()">
            Skip for now
          </button>
        </div>
      </div>
    } @else {
      <p class="email-step-body">
        We’ll save it in your Personal details. You can switch email updates off in Notifications in
        your account.
      </p>
      <form (ngSubmit)="save()" novalidate>
        <label class="email-step-field"
          >Email
          <input
            name="checkoutEmail"
            type="email"
            inputmode="email"
            autocomplete="email"
            [attr.maxlength]="emailMax"
            [(ngModel)]="email"
            (ngModelChange)="error.set('')"
            [disabled]="saving()"
            [attr.aria-invalid]="error() ? 'true' : null"
            [attr.aria-describedby]="error() ? 'checkout-email-error' : null"
          />
        </label>
        @if (error()) {
          <p class="inline-error" id="checkout-email-error" role="alert">{{ error() }}</p>
        }
        <div class="actions step-actions email-step-actions">
          <button
            class="button outline"
            type="button"
            [disabled]="saving() || !store.canEdit()"
            (click)="back.emit()"
          >
            ← Back
          </button>
          <div class="email-step-choices">
            <button class="button outline" type="button" [disabled]="saving()" (click)="skip()">
              Skip
            </button>
            <button class="button" type="submit" [disabled]="saving()">
              {{ saving() ? 'Saving…' : 'Save & continue' }}
            </button>
          </div>
        </div>
      </form>
    }
  `,
  styles: `
    .email-step-body {
      color: var(--body);
      line-height: 1.6;
      margin: 0 0 18px;
    }
    .email-step-field {
      display: block;
      max-width: 420px;
      color: var(--ink);
      font-weight: 600;
    }
    .email-step-field input {
      display: block;
      width: 100%;
      margin-top: 8px;
    }
    .email-step-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      justify-content: space-between;
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px solid var(--border);
    }
    .email-step-choices {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-left: auto;
    }
    @media (max-width: 760px) {
      /* The phone bar (global styles) lets the last button grow; here that is Save & continue. */
      .email-step-choices {
        flex: 1;
        flex-wrap: nowrap;
      }
      .email-step-choices .button:last-child {
        flex: 1;
      }
    }
  `,
})
export class CheckoutEmailStep {
  protected readonly store = inject(WebsiteStore);
  protected readonly emailMax = EMAIL_MAX;
  readonly back = output<void>();
  readonly answered = output<void>();
  protected email = '';
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  /** 'verify' shows the code panel for an address waiting for its code (quick 261203-mv8). */
  protected readonly mode = signal<'enter' | 'verify'>(
    this.store.profile()?.pending_email ? 'verify' : 'enter',
  );

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    this.saving.set(true);
    try {
      const result = await this.store.saveCheckoutEmail(this.email);
      if (result === 'saved') this.answered.emit();
      else if (result === 'pending') this.mode.set('verify');
      else if (result === 'invalid') this.error.set('Enter a valid email address.');
      else this.error.set('Couldn’t save your email. Try again, or skip.');
    } finally {
      this.saving.set(false);
    }
  }

  /** The code panel confirmed the email: review opens. */
  protected confirmed(): void {
    this.store.finishCheckoutEmail();
    this.answered.emit();
  }

  /** Change address on the code panel: back to the field, with the address waiting for a code. */
  protected changeAddress(): void {
    this.email = this.store.profile()?.pending_email ?? this.email;
    this.error.set('');
    this.mode.set('enter');
  }

  protected skip(): void {
    if (this.saving()) return;
    this.store.skipCheckoutEmail();
    this.answered.emit();
  }
}
