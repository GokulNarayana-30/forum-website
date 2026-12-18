import { Component, computed, inject, input, output } from '@angular/core';
import { WebsiteStore } from '../core/store';

/**
 * Asks a signed-in customer to verify a saved email (quick 261217-s9v): booking emails go only to a
 * verified address. Shown by Account and My bookings while the email is unverified and no code is
 * waiting. It never names the address and sends nothing itself: the page acts on `start`.
 */
@Component({
  selector: 'forum-email-verify-prompt',
  template: `
    @if (visible()) {
      <section class="email-prompt" aria-label="Verify your email">
        <p>Verify your email to get booking updates by email.</p>
        <button type="button" class="button small" [disabled]="store.busy()" (click)="start.emit()">
          {{ action() }}
        </button>
      </section>
    }
  `,
  styles: `
    .email-prompt {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px 20px;
      margin-bottom: 20px;
      padding: 16px 20px;
      border: 1px solid var(--border);
      border-radius: 16px;
      background: var(--white);
    }
    p {
      flex: 1 1 220px;
      margin: 0;
      color: var(--ink);
      font-weight: 600;
      line-height: 1.5;
    }
  `,
})
export class EmailVerifyPrompt {
  protected readonly store = inject(WebsiteStore);
  /** The button text. */
  readonly action = input('Verify with a code');
  readonly start = output<void>();
  protected readonly visible = computed(() => {
    const profile = this.store.profile();
    return (
      this.store.signedIn() &&
      !this.store.preview() &&
      !!profile?.email?.trim() &&
      profile.email_verified !== true &&
      !profile.pending_email?.trim()
    );
  });
}
