import { Component, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EMAIL_MAX } from '../core/email';
import { WebsiteStore } from '../core/store';

/**
 * "What is your email?" (owner, 2026-12-19), the website twin of the app's Your email screen: every
 * signed-in customer needs an email. It opens on top of the page, so nothing underneath is lost, and
 * has no Skip; the other way out is Sign out. The address is used as soon as it is saved, with no
 * code, which is why the text asks to check the spelling. Nothing is kept in the browser.
 */
@Component({
  selector: 'forum-your-email-dialog',
  imports: [FormsModule],
  template: `
    @if (open()) {
      <dialog
        #dialog
        class="email-dialog"
        aria-labelledby="your-email-title"
        aria-describedby="your-email-body"
        (cancel)="$event.preventDefault()"
        (close)="reopen()"
      >
        <h2 id="your-email-title">What is your email?</h2>
        <p id="your-email-body">
          Your booking updates, bills and reports are sent to this email. Please check the spelling,
          so they don’t reach someone else.
        </p>
        <form (ngSubmit)="save()" novalidate>
          <label
            >Email
            <input
              name="yourEmail"
              type="email"
              inputmode="email"
              autocomplete="email"
              [attr.maxlength]="emailMax"
              [(ngModel)]="email"
              (ngModelChange)="error.set('')"
              [disabled]="saving()"
              [attr.aria-invalid]="error() ? 'true' : null"
              [attr.aria-describedby]="error() ? 'your-email-error' : null"
            />
          </label>
          @if (error()) {
            <p class="inline-error" id="your-email-error" role="alert">{{ error() }}</p>
          }
          <button class="button" type="submit" [disabled]="saving()">
            {{ saving() ? 'Saving…' : 'Save and continue' }}
          </button>
        </form>
        <button
          class="sign-out"
          type="button"
          [disabled]="saving() || store.busy()"
          (click)="store.signOut()"
        >
          Sign out
        </button>
      </dialog>
    }
  `,
  styles: `
    .email-dialog {
      width: min(calc(100% - 32px), 28rem);
      padding: 2rem 1.5rem 1.5rem;
      border: 0;
      border-radius: 16px;
      background: var(--white);
      color: var(--ink);
      box-shadow: 0 20px 40px rgb(17 24 39 / 20%);
    }
    .email-dialog::backdrop {
      background: rgb(17 24 39 / 45%);
    }
    h2 {
      font-size: 1.25rem;
      margin: 0 0 0.5rem;
    }
    p {
      color: var(--body);
      line-height: 1.6;
      margin: 0.5rem 0 1rem;
    }
    label {
      display: block;
      font-weight: 600;
    }
    input {
      display: block;
      width: 100%;
      margin-top: 8px;
    }
    .button {
      margin-top: 0.75rem;
      width: 100%;
    }
    .sign-out {
      display: block;
      min-height: 44px;
      margin: 0.5rem auto 0;
      padding: 0 1rem;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
  `,
})
export class YourEmailDialog {
  protected readonly store = inject(WebsiteStore);
  readonly open = input(false);
  protected readonly emailMax = EMAIL_MAX;
  protected email = '';
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      const element = this.dialog()?.nativeElement;
      if (element) this.show(element);
      else {
        // Closed: the next customer on this computer never sees what was typed.
        this.email = '';
        this.error.set('');
      }
    });
  }

  /** showModal keeps the page behind out of reach of the mouse, the keyboard and screen readers. */
  private show(element: HTMLDialogElement): void {
    if (element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }

  /** A browser may still close a dialog on a second Escape: it opens again while it is needed. */
  protected reopen(): void {
    const element = this.dialog()?.nativeElement;
    if (element && this.open()) this.show(element);
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    this.saving.set(true);
    try {
      const result = await this.store.saveEmail(this.email);
      if (result === 'invalid') this.error.set('Enter a valid email address.');
      else if (result === 'failed') this.error.set('Couldn’t save your email. Try again.');
    } finally {
      this.saving.set(false);
    }
  }
}
