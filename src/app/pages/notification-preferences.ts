import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, computed, inject, output, signal } from '@angular/core';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationChannel,
  NotificationPreferences as Preferences,
} from '../core/models';
import { WebsiteStore } from '../core/store';

interface Row {
  channel: NotificationChannel;
  title: string;
  subtitle: string;
}

/**
 * Account > Notifications (quick 261201-nha): the app's Booking updates, Email updates and
 * Reminders switches over /me/notification-preferences. Each change saves at once. The app's
 * marketing row is not here: the website asks for no marketing consent (decision N-04).
 */
@Component({
  selector: 'forum-notification-preferences',
  template: `
    <p class="pref-intro">Choose which messages you’d like to get from Forum Labs.</p>
    @if (store.preview()) {
      <p class="hint">This preview does not save notification choices.</p>
    }
    @if (loading()) {
      <p class="hint" role="status">Loading your notification choices…</p>
    }
    @if (loadFailed()) {
      <div class="pref-load-failed">
        <p class="inline-error" role="alert">We couldn’t load your notification choices.</p>
        <button type="button" class="button outline small" (click)="load()">Try again</button>
      </div>
    }
    @if (loaded()) {
      <ul class="pref-list">
        @for (row of rows; track row.channel) {
          <li>
            @if (row.channel === 'email_updates' && !profileLoading() && !hasEmail()) {
              <div class="pref-row">
                <span class="pref-text">
                  <span class="pref-title" id="pref-email_updates-title">{{ row.title }}</span>
                  <small id="pref-email_updates-hint">{{
                    unverifiedEmail()
                      ? 'Verify your email in your details to get email updates.'
                      : 'Add an email in your details to get email updates.'
                  }}</small>
                  @if (!store.preview()) {
                    <button
                      type="button"
                      class="button outline small pref-add-email"
                      (click)="addEmail.emit()"
                    >
                      {{ unverifiedEmail() ? 'Verify email' : 'Add email' }}
                    </button>
                  }
                </span>
                <input
                  id="pref-email_updates"
                  type="checkbox"
                  role="switch"
                  [checked]="false"
                  disabled
                  aria-labelledby="pref-email_updates-title"
                  aria-describedby="pref-email_updates-hint"
                />
              </div>
            } @else {
              <label class="pref-row">
                <span class="pref-text">
                  <span class="pref-title">{{ row.title }}</span>
                  <small [id]="'pref-' + row.channel + '-hint'">{{
                    row.channel === 'email_updates' && profileLoading()
                      ? 'Loading your details…'
                      : row.subtitle
                  }}</small>
                </span>
                @if (isSaving(row.channel)) {
                  <span class="pref-saving">Saving…</span>
                }
                <input
                  [id]="'pref-' + row.channel"
                  type="checkbox"
                  role="switch"
                  [checked]="value(row.channel)"
                  [disabled]="isDisabled(row.channel)"
                  [attr.aria-busy]="isSaving(row.channel) ? 'true' : null"
                  [attr.aria-describedby]="'pref-' + row.channel + '-hint'"
                  (change)="change(row.channel, $event)"
                />
              </label>
            }
          </li>
        }
      </ul>
    }
    @if (status(); as s) {
      @if (s.kind === 'saved') {
        <p class="notice-box" role="status">{{ s.text }}</p>
      } @else {
        <p class="inline-error" role="alert">{{ s.text }}</p>
      }
    }
    <p class="hint pref-footnote">
      Some messages about your bookings and payments are always sent, even if you turn these off.
    </p>
  `,
  styles: `
    .pref-intro {
      color: var(--body);
      margin: 0 0 12px;
    }
    .pref-list {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .pref-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 16px 0;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
    }
    div.pref-row {
      cursor: default;
    }
    .pref-text {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      flex: 1;
    }
    .pref-title {
      color: var(--ink);
      font-weight: 600;
    }
    .pref-text small {
      color: var(--body);
      font-size: 12px;
    }
    .pref-add-email {
      margin-top: 6px;
    }
    .pref-saving {
      color: var(--body);
      font-size: 12px;
    }
    .pref-load-failed {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
    }
    .pref-footnote {
      margin-top: 16px;
    }
    input[role='switch'] {
      appearance: none;
      flex: none;
      position: relative;
      width: 44px;
      height: 24px;
      margin: 0;
      border-radius: 999px;
      background: var(--outline);
      cursor: pointer;
      transition: background 0.15s;
    }
    input[role='switch']::after {
      content: '';
      position: absolute;
      top: 3px;
      left: 3px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: var(--white);
      transition: transform 0.15s;
    }
    input[role='switch']:checked {
      background: var(--primary);
    }
    input[role='switch']:checked::after {
      transform: translateX(20px);
    }
    input[role='switch']:focus-visible {
      outline: 2px solid var(--primary);
      outline-offset: 2px;
    }
    input[role='switch']:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
  `,
})
export class NotificationPreferences {
  protected readonly store = inject(WebsiteStore);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  readonly addEmail = output<void>();
  protected readonly rows: Row[] = [
    {
      channel: 'booking_updates',
      title: 'Booking updates',
      subtitle: 'Confirmations, visit updates and report notices.',
    },
    {
      channel: 'email_updates',
      title: 'Email updates',
      subtitle: 'Booking updates, bills and reports by email.',
    },
    { channel: 'reminders', title: 'Reminders', subtitle: 'A reminder before your visit.' },
  ];
  protected readonly loaded = signal<Preferences | null>(null);
  protected readonly loading = signal(false);
  protected readonly loadFailed = signal(false);
  private readonly saving = signal<ReadonlySet<NotificationChannel>>(new Set());
  /** Counts saves started, so an answer knows whether another save began after it was sent. */
  private saveSeq = 0;
  /** The value a switch shows while its change is being saved. */
  private readonly shown = signal<Partial<Record<NotificationChannel, boolean>>>({});
  protected readonly status = signal<{ kind: 'saved' | 'failed'; text: string } | null>(null);
  /** Email updates go only to a verified email (quick 261203-mv8). */
  protected readonly hasEmail = computed(() => {
    const p = this.store.profile();
    return !!p?.email?.trim() && p.email_verified === true;
  });
  /** An email is saved or waiting for its code, but not verified yet. */
  protected readonly unverifiedEmail = computed(() => {
    const p = this.store.profile();
    return !this.hasEmail() && !!(p?.email?.trim() || p?.pending_email?.trim());
  });
  /** Live and the profile not loaded yet: whether there is an email is not known (AUDIT-5d). */
  protected readonly profileLoading = computed(
    () => !this.store.preview() && this.store.profile() === null,
  );

  constructor() {
    if (this.store.preview()) this.loaded.set({ ...DEFAULT_NOTIFICATION_PREFERENCES });
    else if (this.browser) void this.load();
  }

  protected async load(): Promise<void> {
    if (this.store.preview() || this.loading()) return;
    this.loading.set(true);
    this.loadFailed.set(false);
    try {
      this.loaded.set(await this.store.notificationPreferences());
    } catch {
      this.loadFailed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected isSaving(channel: NotificationChannel): boolean {
    return this.saving().has(channel);
  }

  protected value(channel: NotificationChannel): boolean {
    return this.shown()[channel] ?? this.loaded()?.[channel] ?? false;
  }

  /** The component tracks its own saves, so the account being busy elsewhere does not lock it. */
  protected isDisabled(channel: NotificationChannel): boolean {
    return (
      this.store.preview() ||
      this.isSaving(channel) ||
      !this.loaded() ||
      (channel === 'email_updates' && this.profileLoading())
    );
  }

  protected async change(channel: NotificationChannel, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    const before = this.value(channel);
    if (this.isDisabled(channel)) {
      input.checked = before;
      return;
    }
    this.shown.update((shown) => ({ ...shown, [channel]: enabled }));
    this.saving.update((saving) => new Set(saving).add(channel));
    const seq = ++this.saveSeq;
    this.status.set(null);
    try {
      const saved = await this.store.setNotificationPreference(channel, enabled);
      // With another save started meanwhile (in flight or already answered), take only this channel
      // from the answer: the other switch must keep the value its own save stored, not this possibly
      // older reply (AUDIT-5a). A save on its own takes every value the server answered.
      const alone = this.saveSeq === seq && this.saving().size === 1;
      this.loaded.update((loaded) =>
        loaded && !alone ? { ...loaded, [channel]: saved[channel] } : saved,
      );
      this.dropShown(channel);
      input.checked = saved[channel];
      this.status.set({ kind: 'saved', text: 'Preference saved.' });
    } catch {
      this.dropShown(channel);
      input.checked = before;
      this.status.set({ kind: 'failed', text: 'Couldn’t save. Try again.' });
    } finally {
      this.saving.update((saving) => {
        const next = new Set(saving);
        next.delete(channel);
        return next;
      });
    }
  }

  private dropShown(channel: NotificationChannel): void {
    this.shown.update((shown) => {
      const next = { ...shown };
      delete next[channel];
      return next;
    });
  }
}
