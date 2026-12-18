import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WebsiteStore } from '../core/store';
import { EmailVerifyPrompt } from './email-verify-prompt';

interface FakeProfile {
  email?: string | null;
  email_verified?: boolean;
  pending_email?: string | null;
}
const unverified: FakeProfile = { email: 'saved@example.test', email_verified: false };

function fakeStore() {
  return {
    signedIn: signal(true),
    preview: signal(false),
    busy: signal(false),
    profile: signal<FakeProfile | null>(unverified),
  };
}

describe('Verify your email prompt (quick 261217-s9v)', () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    TestBed.configureTestingModule({
      imports: [EmailVerifyPrompt],
      providers: [{ provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());
  function render() {
    const fixture = TestBed.createComponent(EmailVerifyPrompt);
    fixture.detectChanges();
    return fixture;
  }

  it('asks to verify a saved, unverified email, without naming the address', () => {
    const root: HTMLElement = render().nativeElement;
    expect(root.textContent).toContain('Verify your email to get booking updates by email.');
    expect(root.querySelector('button')?.textContent).toContain('Verify with a code');
    expect(root.textContent).not.toContain('@');
  });

  it('an API that does not send email_verified counts as not verified', () => {
    store.profile.set({ email: 'saved@example.test' });
    expect(render().nativeElement.querySelector('button')).not.toBeNull();
  });

  it.each<[string, () => void]>([
    ['signed out', () => store.signedIn.set(false)],
    ['in preview', () => store.preview.set(true)],
    ['before the profile loads', () => store.profile.set(null)],
    ['with no email', () => store.profile.set({ email: null, email_verified: false })],
    ['with a blank email', () => store.profile.set({ email: ' ', email_verified: false })],
    ['with a verified email', () => store.profile.set({ ...unverified, email_verified: true })],
    [
      'with a code waiting',
      () => store.profile.set({ ...unverified, pending_email: 'new@example.test' }),
    ],
  ])('shows nothing %s', (_label, change) => {
    change();
    expect((render().nativeElement as HTMLElement).textContent?.trim()).toBe('');
  });

  it('emits start once for a click, and waits while the store is busy', () => {
    const fixture = render();
    const start = vi.fn();
    fixture.componentInstance.start.subscribe(start);
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    button.click();
    expect(start).toHaveBeenCalledTimes(1);
    store.busy.set(true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
  });
});
