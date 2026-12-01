import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WebsiteError } from '../core/api';
import { WebsiteStore } from '../core/store';
import { NotificationPreferences } from './notification-preferences';

const ALL_ON = { booking_updates: true, email_updates: true, reminders: true };

function fakeStore() {
  return {
    profile: signal<{ id: string; email?: string } | null>({
      id: 'owner-a',
      email: 'me@example.test',
    }),
    preview: signal(false),
    canEdit: signal(true),
    busy: signal(false),
    signedIn: signal(true),
    notificationPreferences: vi.fn().mockResolvedValue(ALL_ON),
    setNotificationPreference: vi.fn(),
  };
}

describe('Account notifications (quick 261201-nha)', () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    TestBed.configureTestingModule({
      imports: [NotificationPreferences],
      providers: [{ provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function render() {
    const fixture = TestBed.createComponent(NotificationPreferences);
    const addEmail = vi.fn();
    fixture.componentInstance.addEmail.subscribe(addEmail);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const sw = (channel: string) => root.querySelector(`#pref-${channel}`) as HTMLInputElement;
    return { fixture, root, sw, addEmail };
  }
  async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  function toggle(input: HTMLInputElement) {
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
  }

  it('shows Booking updates, Email updates and Reminders as switches, and no Offers row', async () => {
    const { root, sw } = await render();
    expect(store.notificationPreferences).toHaveBeenCalledTimes(1);
    const switches = Array.from(root.querySelectorAll('input[type="checkbox"]'));
    expect(switches).toHaveLength(3);
    expect(switches.every((s) => s.getAttribute('role') === 'switch')).toBe(true);
    const rowText = (channel: string) => sw(channel).closest('.pref-row')?.textContent ?? '';
    expect(rowText('booking_updates')).toContain('Booking updates');
    expect(rowText('booking_updates')).toContain(
      'Confirmations, visit updates and report notices.',
    );
    expect(rowText('email_updates')).toContain('Email updates');
    expect(rowText('email_updates')).toContain('Booking and report updates by email.');
    expect(rowText('reminders')).toContain('Reminders');
    expect(rowText('reminders')).toContain('A reminder before your visit.');
    expect(root.textContent).toContain('Choose which messages you’d like to get from Forum Labs.');
    expect(root.textContent).toContain(
      'Some messages about your bookings and payments are always sent, even if you turn these off.',
    );
    expect(root.textContent).not.toContain('Offers');
    const subtitle = sw('reminders').getAttribute('aria-describedby');
    expect(subtitle && root.querySelector('#' + subtitle)?.textContent).toContain(
      'A reminder before your visit.',
    );
  });

  it('saves a change at once, disables the switch meanwhile, then shows the server values', async () => {
    let finish!: (value: unknown) => void;
    store.setNotificationPreference.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { fixture, root, sw } = await render();
    toggle(sw('reminders'));
    fixture.detectChanges();
    expect(store.setNotificationPreference).toHaveBeenCalledWith('reminders', false);
    expect(sw('reminders').disabled).toBe(true);
    expect(sw('reminders').checked).toBe(false);
    finish({ booking_updates: false, email_updates: true, reminders: false });
    await settle(fixture);
    expect(sw('reminders').disabled).toBe(false);
    expect(sw('reminders').checked).toBe(false);
    expect(sw('booking_updates').checked).toBe(false);
    const status = root.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Preference saved.');
  });

  it('puts the switch back and says so when saving fails', async () => {
    store.setNotificationPreference.mockRejectedValue(new WebsiteError('network'));
    const { fixture, root, sw } = await render();
    toggle(sw('booking_updates'));
    await settle(fixture);
    expect(sw('booking_updates').checked).toBe(true);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Couldn’t save. Try again.',
    );
    expect(root.querySelector('[role="status"]')).toBeNull();
  });

  it('without an email, Email updates is off and disabled with an Add email shortcut', async () => {
    store.profile.set({ id: 'owner-a', email: '  ' });
    const { fixture, root, sw, addEmail } = await render();
    expect(sw('email_updates').checked).toBe(false);
    expect(sw('email_updates').disabled).toBe(true);
    const row = sw('email_updates').closest('.pref-row') as HTMLElement;
    expect(row.textContent).toContain('Add an email in your details to get email updates.');
    const add = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add email'),
    ) as HTMLButtonElement;
    expect(add).toBeTruthy();
    expect(add.closest('label')).toBeNull();
    add.click();
    fixture.detectChanges();
    expect(addEmail).toHaveBeenCalledTimes(1);
  });

  it('with an email, Email updates is enabled and shows the stored value', async () => {
    store.notificationPreferences.mockResolvedValue({ ...ALL_ON, email_updates: false });
    const { root, sw } = await render();
    expect(sw('email_updates').disabled).toBe(false);
    expect(sw('email_updates').checked).toBe(false);
    expect(
      Array.from(root.querySelectorAll('button')).some((b) => b.textContent?.includes('Add email')),
    ).toBe(false);
  });

  it('says when the choices cannot be loaded, and Try again loads them again', async () => {
    store.notificationPreferences.mockRejectedValueOnce(new WebsiteError('network'));
    const { fixture, root, sw } = await render();
    expect(root.textContent).toContain('We couldn’t load your notification choices.');
    expect(sw('reminders')?.disabled ?? true).toBe(true);
    const retry = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Try again'),
    ) as HTMLButtonElement;
    retry.click();
    await settle(fixture);
    expect(store.notificationPreferences).toHaveBeenCalledTimes(2);
    expect(root.textContent).not.toContain('We couldn’t load your notification choices.');
    expect(sw('reminders').disabled).toBe(false);
  });

  it('in preview makes no call, disables every switch and says nothing is saved', async () => {
    store.preview.set(true);
    const { root } = await render();
    expect(store.notificationPreferences).not.toHaveBeenCalled();
    const switches = Array.from(
      root.querySelectorAll('input[type="checkbox"]'),
    ) as HTMLInputElement[];
    expect(switches).toHaveLength(3);
    expect(switches.every((s) => s.disabled)).toBe(true);
    expect(root.textContent).toContain('This preview does not save notification choices.');
    expect(
      Array.from(root.querySelectorAll('button')).some((b) => b.textContent?.includes('Add email')),
    ).toBe(false);
  });

  it('disables every switch while the account cannot be edited', async () => {
    store.canEdit.set(false);
    const { fixture, root } = await render();
    const switches = Array.from(
      root.querySelectorAll('input[type="checkbox"]'),
    ) as HTMLInputElement[];
    expect(switches).toHaveLength(3);
    expect(switches.every((s) => s.disabled)).toBe(true);
    toggle(switches[2]);
    fixture.detectChanges();
    expect(store.setNotificationPreference).not.toHaveBeenCalled();
  });
});
