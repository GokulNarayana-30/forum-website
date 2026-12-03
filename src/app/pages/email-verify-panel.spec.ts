import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WebsiteClock } from '../core/clock';
import { WebsiteStore } from '../core/store';
import { EmailVerifyPanel } from './email-verify-panel';

const NOW = Date.parse('2026-12-03T10:00:00Z');

interface FakeProfile {
  id: string;
  email?: string | null;
  email_verified?: boolean;
  pending_email?: string | null;
  pending_email_expires_at?: string | null;
  pending_email_resend_at?: string | null;
}

function fakeStore() {
  return {
    profile: signal<FakeProfile | null>({
      id: 'owner-a',
      email: 'old@example.test',
      email_verified: true,
      pending_email: 'new@example.test',
      pending_email_expires_at: '2026-12-03T10:15:00Z',
      pending_email_resend_at: null,
    }),
    busy: signal(false),
    preview: signal(false),
    message: signal(''),
    error: signal(''),
    verifyEmail: vi.fn(),
    resendEmailCode: vi.fn(),
    cancelPendingEmail: vi.fn().mockResolvedValue(true),
  };
}

function button(root: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.trim().startsWith(text),
  );
  if (!found) throw new Error('Missing button: ' + text);
  return found;
}
function hasButton(root: HTMLElement, text: string): boolean {
  return Array.from(root.querySelectorAll('button')).some((b) =>
    b.textContent?.trim().startsWith(text),
  );
}

describe('Email code panel (quick 261203-mv8)', () => {
  let store: ReturnType<typeof fakeStore>;
  let clock: { t: number; now(): number; iso(): string };
  beforeEach(() => {
    store = fakeStore();
    clock = {
      t: NOW,
      now() {
        return this.t;
      },
      iso() {
        return new Date(this.t).toISOString();
      },
    };
    TestBed.configureTestingModule({
      imports: [EmailVerifyPanel],
      providers: [
        { provide: WebsiteStore, useValue: store },
        { provide: WebsiteClock, useValue: clock },
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  async function render(showCancel = false) {
    const fixture = TestBed.createComponent(EmailVerifyPanel);
    if (showCancel) fixture.componentRef.setInput('showCancel', true);
    const verified = vi.fn();
    const changeAddress = vi.fn();
    fixture.componentInstance.verified.subscribe(verified);
    fixture.componentInstance.changeAddress.subscribe(changeAddress);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const input = () => root.querySelector('input[name="emailCode"]') as HTMLInputElement | null;
    return { fixture, root, input, verified, changeAddress };
  }
  async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function typeCode(
    fixture: { detectChanges(): void; whenStable(): Promise<unknown> },
    input: HTMLInputElement,
    value: string,
  ) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  }
  function alertText(root: HTMLElement): string {
    return root.querySelector('[role="alert"]')?.textContent?.trim() ?? '';
  }

  it('with a live code names the address and offers the code field and its actions', async () => {
    const { root, input } = await render();
    expect(root.textContent).toContain('We sent a 6-digit code to new@example.test.');
    const field = input()!;
    expect(field).not.toBeNull();
    expect(field.getAttribute('inputmode')).toBe('numeric');
    expect(field.getAttribute('autocomplete')).toBe('one-time-code');
    expect(field.getAttribute('maxlength')).toBe('6');
    expect(button(root, 'Verify')).toBeTruthy();
    expect(button(root, 'Send new code').disabled).toBe(false);
    expect(button(root, 'Change address')).toBeTruthy();
    expect(hasButton(root, 'Cancel this change')).toBe(false);
    expect(root.textContent).toContain(
      'Until then, booking and report emails keep going to your current email.',
    );
  });

  it('with no live code asks to send one', async () => {
    store.profile.update((p) => ({ ...p!, pending_email_expires_at: null }));
    const { root, input } = await render();
    expect(root.textContent).toContain('Send a code to new@example.test to confirm it.');
    expect(input()).toBeNull();
    expect(button(root, 'Send code').disabled).toBe(false);
  });

  it('an expired code counts as no code', async () => {
    store.profile.update((p) => ({ ...p!, pending_email_expires_at: '2026-12-03T09:59:00Z' }));
    const { root, input } = await render();
    expect(input()).toBeNull();
    expect(root.textContent).toContain('Send a code to new@example.test to confirm it.');
  });

  it('targets a saved unverified email when nothing new is waiting', async () => {
    store.profile.set({
      id: 'owner-a',
      email: 'saved@example.test',
      email_verified: false,
      pending_email: null,
      pending_email_expires_at: null,
      pending_email_resend_at: null,
    });
    const { root } = await render();
    expect(root.textContent).toContain('Send a code to saved@example.test to confirm it.');
    expect(root.textContent).toContain(
      'Booking and report emails start after you confirm this email.',
    );
  });

  it('shows nothing when there is nothing to verify', async () => {
    store.profile.set({ id: 'owner-a', email: 'me@example.test', email_verified: true });
    const { root } = await render();
    expect(root.textContent?.trim()).toBe('');
  });

  it('Send new code waits until the resend time, counting down from the injected clock', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    store.profile.update((p) => ({ ...p!, pending_email_resend_at: '2026-12-03T10:00:30Z' }));
    const { fixture, root } = await render();
    const resend = button(root, 'Send new code');
    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toContain('30 s');
    clock.t = NOW + 31_000;
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(button(root, 'Send new code').disabled).toBe(false);
    expect(button(root, 'Send new code').textContent?.trim()).toBe('Send new code');
  });

  it('a short code is refused on the page, with no request', async () => {
    const { fixture, root, input } = await render();
    await typeCode(fixture, input()!, '12345');
    button(root, 'Verify').click();
    await settle(fixture);
    expect(alertText(root)).toBe('Enter the 6-digit code.');
    expect(input()!.getAttribute('aria-invalid')).toBe('true');
    expect(input()!.getAttribute('aria-describedby')).toBe(
      root.querySelector('[role="alert"]')!.id,
    );
    expect(store.verifyEmail).not.toHaveBeenCalled();
  });

  it('a right code emits verified', async () => {
    store.verifyEmail.mockResolvedValue('verified');
    const { fixture, root, input, verified } = await render();
    await typeCode(fixture, input()!, '123456');
    button(root, 'Verify').click();
    await settle(fixture);
    expect(store.verifyEmail).toHaveBeenCalledWith('123456');
    expect(verified).toHaveBeenCalledTimes(1);
  });

  const verifyOutcomes: [string, string][] = [
    ['incorrect', 'That code is not right. Check the latest email from Forum Labs and try again.'],
    ['expired', 'This code has expired. Send a new code.'],
    ['locked', 'Too many wrong tries. Send a new code.'],
  ];
  for (const [outcome, text] of verifyOutcomes) {
    it(`says so when the code is ${outcome}`, async () => {
      store.verifyEmail.mockResolvedValue(outcome);
      const { fixture, root, input, verified } = await render();
      await typeCode(fixture, input()!, '123456');
      button(root, 'Verify').click();
      await settle(fixture);
      expect(alertText(root)).toBe(text);
      expect(alertText(root)).not.toContain('@');
      expect(verified).not.toHaveBeenCalled();
    });
  }

  const resendOutcomes: [string, string][] = [
    ['wait', 'Please wait a moment before asking for another code.'],
    ['unavailable', 'We could not send a code right now. Try again in a few minutes.'],
  ];
  for (const [outcome, text] of resendOutcomes) {
    it(`says so when a new code is refused (${outcome})`, async () => {
      store.resendEmailCode.mockResolvedValue(outcome);
      const { fixture, root } = await render();
      button(root, 'Send new code').click();
      await settle(fixture);
      expect(store.resendEmailCode).toHaveBeenCalledTimes(1);
      expect(alertText(root)).toBe(text);
    });
  }

  it('a sent code says so without naming the address', async () => {
    store.resendEmailCode.mockResolvedValue('sent');
    const { fixture, root } = await render();
    button(root, 'Send new code').click();
    await settle(fixture);
    const status = root.querySelector('[role="status"]')?.textContent ?? '';
    expect(status).toContain('We sent a new code.');
    expect(status).not.toContain('@');
  });

  it('Change address emits changeAddress', async () => {
    const { fixture, root, changeAddress } = await render();
    button(root, 'Change address').click();
    fixture.detectChanges();
    expect(changeAddress).toHaveBeenCalledTimes(1);
  });

  it('with showCancel, Cancel this change drops the pending address', async () => {
    const { fixture, root } = await render(true);
    button(root, 'Cancel this change').click();
    await settle(fixture);
    expect(store.cancelPendingEmail).toHaveBeenCalledTimes(1);
  });
});
