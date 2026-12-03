import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { WebsiteApi } from '../core/api';
import { WebsiteClock } from '../core/clock';
import { CHECKOUT_STEP, Config } from '../core/models';
import { WebsiteStore } from '../core/store';
import { CheckoutEmailStep } from './checkout-email-step';
import { Journey } from './journey';
import { By } from '@angular/platform-browser';
import { EmailVerifyPanel } from './email-verify-panel';

function fakeStore() {
  return {
    saveCheckoutEmail: vi.fn(),
    skipCheckoutEmail: vi.fn(),
    finishCheckoutEmail: vi.fn(),
    verifyEmail: vi.fn(),
    resendEmailCode: vi.fn(),
    cancelPendingEmail: vi.fn(),
    canEdit: signal(true),
    busy: signal(false),
    preview: signal(false),
    profile: signal<Record<string, unknown> | null>({ id: 'owner-a', email: null }),
  };
}
const PENDING = {
  id: 'owner-a',
  email: null,
  email_verified: false,
  pending_email: 'me@example.test',
  pending_email_expires_at: '2099-12-03T10:15:00Z',
  pending_email_resend_at: null,
};

function button(root: HTMLElement, text: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === text,
  );
  if (!found) throw new Error('Missing button: ' + text);
  return found;
}

describe('Checkout email step (quick 261201-nha)', () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    TestBed.configureTestingModule({
      imports: [CheckoutEmailStep],
      providers: [{ provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function render() {
    const fixture = TestBed.createComponent(CheckoutEmailStep);
    const answered = vi.fn();
    const back = vi.fn();
    fixture.componentInstance.answered.subscribe(answered);
    fixture.componentInstance.back.subscribe(back);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const input = root.querySelector('input[name="checkoutEmail"]') as HTMLInputElement;
    return { fixture, root, input, answered, back };
  }
  async function type(
    fixture: { detectChanges(): void; whenStable(): Promise<unknown> },
    input: HTMLInputElement,
    value: string,
  ) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
  }
  async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('shows the body, an Email input and Back, Skip, Save & continue', async () => {
    const { root, input } = await render();
    expect(root.textContent).toContain('We’ll save it in your Personal details.');
    expect(root.textContent).toContain('Notifications');
    expect(input.type).toBe('email');
    expect(input.getAttribute('autocomplete')).toBe('email');
    expect(input.getAttribute('maxlength')).toBe('254');
    expect(button(root, '← Back')).toBeTruthy();
    expect(button(root, 'Skip')).toBeTruthy();
    expect(button(root, 'Save & continue')).toBeTruthy();
  });

  it('Save & continue sends the typed value and continues once it is saved', async () => {
    store.saveCheckoutEmail.mockResolvedValue('saved');
    const { fixture, root, input, answered } = await render();
    await type(fixture, input, 'me@example.test');
    button(root, 'Save & continue').click();
    await settle(fixture);
    expect(store.saveCheckoutEmail).toHaveBeenCalledWith('me@example.test');
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it('shows an invalid email inline, and typing clears it', async () => {
    store.saveCheckoutEmail.mockResolvedValue('invalid');
    const { fixture, root, input, answered } = await render();
    await type(fixture, input, 'nope');
    button(root, 'Save & continue').click();
    await settle(fixture);
    const error = root.querySelector('#checkout-email-error') as HTMLElement;
    expect(error.textContent).toContain('Enter a valid email address.');
    expect(error.getAttribute('role')).toBe('alert');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('checkout-email-error');
    expect(answered).not.toHaveBeenCalled();
    await type(fixture, input, 'nope2');
    fixture.detectChanges();
    expect(root.querySelector('#checkout-email-error')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('a failed save stays with a message; Skip still continues', async () => {
    store.saveCheckoutEmail.mockResolvedValue('failed');
    const { fixture, root, input, answered } = await render();
    await type(fixture, input, 'me@example.test');
    button(root, 'Save & continue').click();
    await settle(fixture);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Couldn’t save your email. Try again, or skip.',
    );
    expect(answered).not.toHaveBeenCalled();
    button(root, 'Skip').click();
    fixture.detectChanges();
    expect(store.skipCheckoutEmail).toHaveBeenCalledTimes(1);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it('disables every button while a save is pending', async () => {
    let finish!: (value: string) => void;
    store.saveCheckoutEmail.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { fixture, root, input, answered } = await render();
    await type(fixture, input, 'me@example.test');
    button(root, 'Save & continue').click();
    fixture.detectChanges();
    expect(button(root, '← Back').disabled).toBe(true);
    expect(button(root, 'Skip').disabled).toBe(true);
    expect(button(root, 'Saving…').disabled).toBe(true);
    button(root, 'Skip').click();
    expect(store.skipCheckoutEmail).not.toHaveBeenCalled();
    finish('saved');
    await settle(fixture);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  describe('confirming the email with a code (quick 261203-mv8)', () => {
    function panel(fixture: {
      debugElement: { query(p: unknown): { componentInstance: unknown } | null };
    }) {
      return fixture.debugElement.query(By.directive(EmailVerifyPanel))?.componentInstance as
        EmailVerifyPanel | undefined;
    }
    it('a saved email that waits for its code keeps the step open on the code panel', async () => {
      store.saveCheckoutEmail.mockImplementation(async () => {
        store.profile.set({ ...PENDING });
        return 'pending';
      });
      const { fixture, root, input, answered } = await render();
      await type(fixture, input, 'me@example.test');
      button(root, 'Save & continue').click();
      await settle(fixture);
      expect(answered).not.toHaveBeenCalled();
      expect(root.querySelector('forum-email-verify-panel')).not.toBeNull();
      expect(root.querySelector('input[name="checkoutEmail"]')).toBeNull();
      expect(root.textContent).toContain(
        'Booking and report emails start once you confirm this email. You can also confirm it later in your account.',
      );
      expect(button(root, 'Skip for now')).toBeTruthy();
      expect(button(root, '← Back')).toBeTruthy();
    });
    it('opens on the panel when the profile already has a pending address', async () => {
      store.profile.set({ ...PENDING });
      const { root } = await render();
      expect(root.querySelector('forum-email-verify-panel')).not.toBeNull();
      expect(root.textContent).toContain('We sent a 6-digit code to me@example.test.');
    });
    it('a confirmed code finishes the step and continues', async () => {
      store.profile.set({ ...PENDING });
      const { fixture, answered } = await render();
      panel(fixture)!.verified.emit();
      fixture.detectChanges();
      expect(store.finishCheckoutEmail).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledTimes(1);
    });
    it('Change address returns to the email field with the pending address', async () => {
      store.profile.set({ ...PENDING });
      const { fixture, root } = await render();
      panel(fixture)!.changeAddress.emit();
      await settle(fixture);
      const input = root.querySelector('input[name="checkoutEmail"]') as HTMLInputElement;
      expect(input).not.toBeNull();
      expect(input.value).toBe('me@example.test');
      expect(root.querySelector('forum-email-verify-panel')).toBeNull();
    });
    it('Skip for now skips the step', async () => {
      store.profile.set({ ...PENDING });
      const { fixture, root, answered } = await render();
      button(root, 'Skip for now').click();
      fixture.detectChanges();
      expect(store.skipCheckoutEmail).toHaveBeenCalledTimes(1);
      expect(answered).toHaveBeenCalledTimes(1);
    });
  });

  it('Back emits back', async () => {
    const { fixture, root, back } = await render();
    button(root, '← Back').click();
    fixture.detectChanges();
    expect(back).toHaveBeenCalledTimes(1);
    expect(store.saveCheckoutEmail).not.toHaveBeenCalled();
  });
});

describe('Checkout email step in the journey (quick 261201-nha)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('replaces the review body and payment button while the question is open', async () => {
    const api = {
      config: signal<Config>({
        mode: 'live',
        apiBaseUrl: 'https://api.example.invalid/v1',
        supabaseUrl: 'https://auth.example.invalid',
        publishableKey: 'sb_publishable_example',
      }),
      signedIn: signal(true),
      request: vi.fn().mockResolvedValue(null),
      configure: vi.fn().mockResolvedValue(undefined),
      clearSession: vi.fn(),
    };
    const now = Date.parse('2026-11-02T06:00:00Z');
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'checkout' }), queryParamMap: of(convertToParamMap({})) },
        },
        { provide: WebsiteApi, useValue: api },
        {
          provide: WebsiteClock,
          useValue: { now: () => now, iso: () => new Date(now).toISOString() },
        },
      ],
    });
    const store = TestBed.inject(WebsiteStore);
    store.profile.set({
      id: 'owner-a',
      name: 'Test',
      relation: 'self',
      mobile_verified: true,
    } as never);
    store.lines.set([
      {
        id: 'line-1',
        item_id: 'test-1',
        item_name: 'Test',
        kind: 'test',
        person_id: 'me',
        price_paise: 10000,
        mrp_paise: 10000,
      },
    ]);
    store.step.set(CHECKOUT_STEP.review);
    store.emailStep.set(true);
    const fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('forum-checkout-email-step')).not.toBeNull();
    expect(root.querySelector('#checkout-step-heading')?.textContent?.trim()).toBe(
      'Get booking and report updates by email?',
    );
    expect(root.textContent).not.toContain('Have a coupon?');
    const labels = Array.from(root.querySelectorAll('button')).map((b) => b.textContent ?? '');
    expect(labels.some((t) => t.includes('Confirm booking'))).toBe(false);
    expect(labels.some((t) => t.includes('Book and pay online'))).toBe(false);

    store.emailStep.set(false);
    fixture.detectChanges();
    expect(root.querySelector('forum-checkout-email-step')).toBeNull();
    expect(root.querySelector('#checkout-step-heading')?.textContent?.trim()).toBe(
      'Coupon & review',
    );
    expect(root.textContent).toContain('Have a coupon?');
    expect(
      Array.from(root.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('Confirm booking · Pay at collection'),
      ),
    ).toBe(true);
  });
});
