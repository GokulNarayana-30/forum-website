import {
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { WebsiteClock } from '../core/clock';
import { EmailResendResult, WebsiteStore } from '../core/store';

let nextId = 0;

/** What the visitor reads when a code could not be sent; '' when it was sent. */
export function emailResendMessage(result: EmailResendResult): string {
  switch (result) {
    case 'sent':
      return '';
    case 'wait':
      return 'Please wait a moment before asking for another code.';
    case 'unavailable':
      return 'We could not send a code right now. Try again in a few minutes.';
    case 'not_pending':
      return 'There is no email waiting for a code now.';
    default:
      return 'We could not send a code. Please try again.';
  }
}

/**
 * The 6-digit email code panel (quick 261203-mv8), shared by Account, the checkout email step and
 * the PayU email prompt. It verifies the pending address (or a saved one that is not verified yet),
 * sends a new code once the wait is over, and offers Change address and Cancel this change. Only
 * its own sentence names the address; no banner or status message ever does.
 */
@Component({
  selector: 'forum-email-verify-panel',
  imports: [FormsModule],
  template: `
    @if (target(); as address) {
      <div class="email-verify" [attr.aria-busy]="store.busy()">
        @if (liveCode()) {
          <p class="ev-lead">
            We sent a 6-digit code to <strong>{{ address }}</strong
            >.
          </p>
          <form class="ev-form" (ngSubmit)="verify()" novalidate>
            <label class="ev-field"
              >Code
              <input
                name="emailCode"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="6"
                [(ngModel)]="code"
                (ngModelChange)="error.set('')"
                [disabled]="store.busy()"
                [attr.aria-invalid]="error() ? 'true' : null"
                [attr.aria-describedby]="error() ? errorId : null"
              />
            </label>
            <div class="ev-actions">
              <button class="button small" type="submit" [disabled]="store.busy()">Verify</button>
              <button
                class="button outline small"
                type="button"
                [disabled]="store.busy() || waitSeconds() > 0"
                (click)="resend()"
              >
                {{
                  waitSeconds() > 0 ? 'Send new code in ' + waitSeconds() + ' s' : 'Send new code'
                }}
              </button>
            </div>
          </form>
        } @else {
          <p class="ev-lead">
            Send a code to <strong>{{ address }}</strong> to confirm it.
          </p>
          <div class="ev-actions">
            <button
              class="button small"
              type="button"
              [disabled]="store.busy() || waitSeconds() > 0"
              (click)="resend()"
            >
              {{ waitSeconds() > 0 ? 'Send code in ' + waitSeconds() + ' s' : 'Send code' }}
            </button>
          </div>
        }
        @if (error()) {
          <p class="inline-error" [id]="errorId" role="alert">{{ error() }}</p>
        }
        @if (note()) {
          <p class="ev-note" role="status">{{ note() }}</p>
        }
        <p class="ev-quiet">
          {{
            keepsCurrent()
              ? 'Until then, booking and report emails keep going to your current email.'
              : 'Booking and report emails start after you confirm this email.'
          }}
        </p>
        <div class="ev-links">
          <button
            type="button"
            class="ev-link"
            [disabled]="store.busy()"
            (click)="changeAddress.emit()"
          >
            Change address
          </button>
          @if (showCancel() && pending()) {
            <button type="button" class="ev-link" [disabled]="store.busy()" (click)="cancel()">
              Cancel this change
            </button>
          }
        </div>
      </div>
    }
  `,
  styles: `
    .email-verify {
      padding: 16px;
      border-radius: 16px;
      background: var(--blush-light);
      max-width: 460px;
    }
    .ev-lead {
      margin: 0 0 12px;
      color: var(--ink);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    .ev-field {
      display: block;
      color: var(--ink);
      font-weight: 600;
    }
    .ev-field input {
      display: block;
      width: 100%;
      max-width: 200px;
      margin-top: 8px;
      letter-spacing: 0.3em;
      font-variant-numeric: tabular-nums;
    }
    .ev-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 12px;
    }
    .ev-note {
      margin: 10px 0 0;
      color: var(--body);
    }
    .ev-quiet {
      margin: 12px 0 0;
      color: var(--body);
      font-size: 0.875rem;
    }
    .ev-links {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      margin-top: 10px;
    }
    .ev-link {
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      font-weight: 600;
      color: var(--primary);
      text-decoration: underline;
      cursor: pointer;
    }
    .ev-link:disabled {
      opacity: 0.5;
      cursor: default;
    }
  `,
})
export class EmailVerifyPanel {
  protected readonly store = inject(WebsiteStore);
  private readonly clock = inject(WebsiteClock);
  /** Show "Cancel this change" (Account only). */
  readonly showCancel = input(false);
  readonly verified = output<void>();
  readonly changeAddress = output<void>();
  protected readonly errorId = `email-code-error-${++nextId}`;
  protected code = '';
  protected readonly error = signal('');
  protected readonly note = signal('');
  /** The clock, refreshed once a second in the browser only, so SSR never schedules a timer. */
  private readonly now = signal(this.clock.now());

  protected readonly pending = computed(() => this.store.profile()?.pending_email?.trim() || null);
  /** The address being confirmed: the pending one, else a saved email that is not verified. */
  protected readonly target = computed(() => {
    const p = this.store.profile();
    if (!p) return null;
    const saved = p.email?.trim();
    return this.pending() ?? (saved && p.email_verified !== true ? saved : null);
  });
  protected readonly liveCode = computed(() => {
    const p = this.store.profile();
    const expires = Date.parse(p?.pending_email_expires_at ?? '');
    return !!this.pending() && Number.isFinite(expires) && expires > this.now();
  });
  protected readonly waitSeconds = computed(() => {
    const at = Date.parse(this.store.profile()?.pending_email_resend_at ?? '');
    return Number.isFinite(at) ? Math.max(0, Math.ceil((at - this.now()) / 1000)) : 0;
  });
  /** A verified email keeps receiving until the new one is confirmed. */
  protected readonly keepsCurrent = computed(() => {
    const p = this.store.profile();
    return !!this.pending() && !!p?.email?.trim() && p.email_verified === true;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const timer = setInterval(() => this.now.set(this.clock.now()), 1000);
      destroyRef.onDestroy(() => clearInterval(timer));
    });
  }

  protected async verify(): Promise<void> {
    if (this.store.busy()) return;
    this.note.set('');
    const code = this.code.trim();
    if (!/^\d{6}$/.test(code)) {
      this.error.set('Enter the 6-digit code.');
      return;
    }
    this.error.set('');
    const result = await this.store.verifyEmail(code);
    this.now.set(this.clock.now());
    switch (result) {
      case 'verified':
        this.code = '';
        this.verified.emit();
        return;
      case 'incorrect':
        this.error.set(
          'That code is not right. Check the latest email from Forum Labs and try again.',
        );
        return;
      case 'expired':
        this.error.set('This code has expired. Send a new code.');
        return;
      case 'locked':
        this.error.set('Too many wrong tries. Send a new code.');
        return;
      case 'not_pending':
        this.error.set('There is no email waiting for a code now.');
        return;
      case 'invalid':
        this.error.set('Enter the 6-digit code.');
        return;
      default:
        this.error.set('We could not check the code. Please try again.');
    }
  }

  protected async resend(): Promise<void> {
    if (this.store.busy() || this.waitSeconds() > 0) return;
    this.error.set('');
    this.note.set('');
    const result = await this.store.resendEmailCode();
    this.now.set(this.clock.now());
    if (result === 'sent') {
      this.code = '';
      this.note.set('We sent a new code. It works for 15 minutes.');
    } else this.error.set(emailResendMessage(result));
  }

  protected async cancel(): Promise<void> {
    if (this.store.busy()) return;
    this.error.set('');
    this.note.set('');
    if (!(await this.store.cancelPendingEmail()))
      this.error.set('We could not cancel this change. Please try again.');
  }
}
