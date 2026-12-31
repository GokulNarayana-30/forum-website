import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, map } from 'rxjs';
import { CouponOffer } from '../core/models';
import { BookingCouponResult, checkedPayuCheckoutUrl, WebsiteStore } from '../core/store';
import { PaymentStatus, appReturnLink } from './payment-status';
import { By } from '@angular/platform-browser';
import { EmailVerifyPanel } from './email-verify-panel';

const orderId = 'abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd';
const status = {
  order_id: orderId,
  payment_state: 'paid',
  expires_at: null,
  can_retry: false,
  can_switch: false,
};

describe('Website payment return', () => {
  let read: ReturnType<typeof vi.fn>;
  let booking: ReturnType<typeof vi.fn>;
  let refund: ReturnType<typeof vi.fn>;
  let start: ReturnType<typeof vi.fn>;
  let switchPayu: ReturnType<typeof vi.fn>;
  let coupon: ReturnType<typeof vi.fn>;
  let addCoupon: ReturnType<typeof vi.fn>;
  let backFromPayu: ReturnType<typeof vi.fn>;
  const signedIn = signal(true);
  const profile = signal<Record<string, unknown> | null>({ id: 'owner-one' });
  const payuClosed = signal<string | null>(null);
  const address = new BehaviorSubject<Record<string, string>>({});
  function mount({
    platform = 'browser',
    id = orderId,
    embedded = false,
    app = false,
    cancelled = false,
  } = {}) {
    address.next({
      order: id,
      status: 'success',
      txnid: 'ignore',
      ...(app ? { app: '1' } : {}),
      ...(cancelled ? { cancelled: '1' } : {}),
    });
    TestBed.configureTestingModule({
      imports: [PaymentStatus],
      providers: [
        provideRouter([]),
        { provide: PLATFORM_ID, useValue: platform },
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: address.pipe(map(convertToParamMap)) },
        },
        {
          provide: WebsiteStore,
          useValue: {
            ready: signal(true),
            signedIn,
            profile,
            preview: signal(false),
            initialPayuFeedback: signal(null),
            paymentStatus: read,
            paymentBooking: booking,
            paymentRefund: refund,
            switchPayu,
            startPayu: start,
            payuClosed,
            bookingCoupon: coupon,
            addBookingCoupon: addCoupon,
            backFromPayu,
            busy: signal(false),
            verifyEmail: vi.fn(),
            resendEmailCode: vi.fn(),
            cancelPendingEmail: vi.fn(),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(PaymentStatus);
    if (embedded) fixture.componentRef.setInput('orderId', id);
    fixture.detectChanges();
    return fixture;
  }

  it.each([
    [
      'paid',
      { amount_paise: 45000, state: 'pending', extra_payment: true },
      'Refund of ₹450.00 for an extra payment started',
    ],
    [
      'pay_at_collection',
      { amount_paise: 45000, state: 'done', extra_payment: true },
      'Your extra payment of ₹450.00 was refunded',
    ],
    ['paid', { amount_paise: 10000, state: 'done' }, '₹100.00 refunded.'],
    // Audit recheck M2: ₹100 of the booking and the second payment were shown as one "₹599.00 refunded."
    [
      'paid',
      {
        amount_paise: 59900,
        state: 'done',
        parts: [
          { amount_paise: 10000, state: 'done' },
          { amount_paise: 49900, state: 'done', extra_payment: true },
        ],
      },
      '₹100.00 refunded. Your extra payment of ₹499.00 was refunded.',
    ],
    // PayU refused it: the team has to act, so no number of days.
    [
      'paid',
      { amount_paise: 10000, state: 'pending', needs_review: true },
      'Refund of ₹100.00 is taking longer than usual. Our team is checking it.',
    ],
    // Paid at collection: there is no payment method to send it to (audit APP-2).
    [
      'paid',
      {
        amount_paise: 30000,
        state: 'pending',
        needs_review: true,
        by_hand: true,
        parts: [
          { amount_paise: 30000, state: 'pending', needs_review: true, by_hand: true },
          { amount_paise: 15000, state: 'done', by_hand: true },
        ],
      },
      'We will return ₹300.00 to you in cash or by UPI. ₹150.00 refunded.',
    ],
    ['paid', null, ''],
  ])(
    'a booking that is %s keeps its answer, with the refund below it',
    async (state, refund, text) => {
      read.mockResolvedValue({ ...status, payment_state: state });
      booking.mockResolvedValue({
        booking_ref: 'FL-2026-000022',
        total_paise: 45000,
        patients: [],
        refund,
      });
      const fixture = mount();
      await fixture.whenStable();
      // The booking details load just after the status answer.
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      expect(page.querySelector('h2')?.textContent).toContain(
        state === 'paid' ? 'Payment confirmed' : 'Pay at collection',
      );
      const line = page.querySelector('[data-testid="extra-refund"]')?.textContent ?? '';
      if (text) expect(line).toContain(text);
      else expect(line).toBe('');
      if (text.includes('checking')) expect(line).not.toContain('working days');
    },
  );

  beforeEach(() => {
    signedIn.set(true);
    profile.set({ id: 'owner-one' });
    read = vi.fn().mockResolvedValue(status);
    refund = vi.fn().mockResolvedValue(null);
    start = vi.fn().mockResolvedValue('failed');
    booking = vi.fn().mockResolvedValue({
      booking_ref: 'FL-2026-000022',
      total_paise: 45000,
      slot_starts_at: '2026-11-22T07:00:00+05:30',
      slot_ends_at: '2026-11-22T08:00:00+05:30',
      patients: [{ id: 'p1', first_name: 'Asha', relation: 'self' }],
      lines: [{ test_name: 'Complete Haemogram', amount_paise: 45000 }],
    });
    switchPayu = vi.fn().mockResolvedValue('payu_checkout_pending');
    coupon = vi.fn().mockResolvedValue(null);
    addCoupon = vi.fn();
    backFromPayu = vi.fn().mockReturnValue(false);
    payuClosed.set(null);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });

  describe('a payment started in the app (owner, 2026-11-22)', () => {
    it('hands back to the app instead of asking to sign in', () => {
      signedIn.set(false);
      const fixture = mount({ platform: 'server', app: true });
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Taking you back to the Forum Labs app');
      expect(text).not.toContain('Sign in');
      const link = fixture.nativeElement.querySelector('a.button') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe(appReturnLink(orderId));
    });

    it('the link opens only the Forum Labs app with a checked order id, else My bookings', () => {
      expect(appReturnLink(orderId)).toBe(
        `intent://app/payment-return?order=${orderId}#Intent;scheme=forumlabs;` +
          'package=com.forumhospital.forum_labs;S.browser_fallback_url=https%3A%2F%2Fforumlabs.in%2Fbookings;end',
      );
      expect(appReturnLink(null)).toContain('intent://app/payment-return#Intent;');
    });

    it('the automatic attempt has no website fallback, so a blocked attempt never lands on sign-in (2026-11-24)', () => {
      expect(appReturnLink(orderId, false)).toBe(
        `intent://app/payment-return?order=${orderId}#Intent;scheme=forumlabs;package=com.forumhospital.forum_labs;end`,
      );
      expect(appReturnLink(orderId, false)).not.toContain('browser_fallback_url');
    });

    it('a booking card on the website never shows it, even with app=1', () => {
      const fixture = mount({ platform: 'server', app: true, embedded: true });
      expect(fixture.nativeElement.textContent).not.toContain(
        'Taking you back to the Forum Labs app',
      );
    });
  });

  it('accepts only the hosted checkout URL shape from the API', () => {
    const valid = 'https://apitest.payu.in/public/#/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(checkedPayuCheckoutUrl(valid)).toBe(valid);
    expect(
      checkedPayuCheckoutUrl(valid.replace('apitest.payu.in', 'apitest.payu.in.attacker.test')),
    ).toBeNull();
    expect(checkedPayuCheckoutUrl(valid.replace('/public/', '/public/?target=evil'))).toBeNull();
    expect(checkedPayuCheckoutUrl(valid.replace('https://', 'https://x@'))).toBeNull();
  });

  it('starts at checking and accepts paid only from the owned server response', async () => {
    let answer!: (value: typeof status) => void;
    read.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const fixture = mount();
    expect(fixture.nativeElement.textContent).toContain('Processing your payment');
    expect(fixture.nativeElement.textContent).not.toContain('Payment confirmed');
    expect(read).toHaveBeenCalledExactlyOnceWith(orderId);
    answer(status);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Payment confirmed');
    expect(fixture.nativeElement.textContent).not.toContain('ignore');
  });

  it('honors the switch flag and waits for a new server decision after a refusal', async () => {
    const pending = {
      ...status,
      payment_state: 'retryable',
      can_switch: true,
      expires_at: '2026-11-21T09:30:00Z',
    };
    read
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...pending, payment_state: 'checking' });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    const button = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ].find((item) => item.textContent?.includes('Pay at collection'));
    expect(button).toBeDefined();
    button!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(switchPayu).toHaveBeenCalledExactlyOnceWith(orderId);
    expect(read).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.textContent).toContain('Processing your payment');
    expect(fixture.nativeElement.textContent).not.toContain('Payment confirmed');
  });

  // Owner, 2026-11-21: while our own Verify confirms PayU's reply, say so plainly and never invite a second payment.
  it('shows processing with a calm note and no retry while the server checks the payment', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'checking',
      can_retry: false,
      can_switch: true,
    });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Processing your payment');
    expect(text).toContain('Please don’t pay again');
    expect(fixture.nativeElement.querySelector('.processing-spinner')).not.toBeNull();
    expect(text).not.toContain('Try payment again');
  });

  // Owner, 2026-11-21: the server sends a fallback email, so no state asks for one unless the server requires it.
  it.each(['paid', 'checking', 'retryable', 'awaiting_payment', 'expired'])(
    'shows no email box when %s',
    async (state) => {
      read.mockResolvedValue({
        ...status,
        payment_state: state,
        can_retry: state === 'retryable' || state === 'awaiting_payment',
        can_switch: false,
      });
      const fixture = mount();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('input[type=email]')).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain('Skip email');
    },
  );

  describe('a PayU email that waits for its code (quick 261203-mv8)', () => {
    const waiting = {
      id: 'owner-one',
      email: null,
      email_verified: false,
      pending_email: 'payer@example.test',
      pending_email_expires_at: '2099-12-03T10:15:00Z',
      pending_email_resend_at: null,
    };
    function buttons(fixture: { nativeElement: HTMLElement }) {
      return [
        ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
      ];
    }
    async function reachCodePanel() {
      read.mockResolvedValue({
        ...status,
        payment_state: 'awaiting_payment',
        can_retry: true,
        can_switch: true,
      });
      start.mockImplementation(async () => {
        // The store keeps the PATCH answer: a new profile object for the same account.
        profile.set({ ...waiting });
        return 'email_verify';
      });
      const fixture = mount();
      await fixture.whenStable();
      fixture.detectChanges();
      buttons(fixture)
        .find((button) => button.textContent?.includes('Pay online'))!
        .click();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture;
    }
    it('asks for the code with the shared panel', async () => {
      const fixture = await reachCodePanel();
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Enter the code we sent to your email to continue online payment.');
      expect(fixture.nativeElement.querySelector('forum-email-verify-panel')).not.toBeNull();
      expect(text).toContain('We sent a 6-digit code to payer@example.test.');
      expect(fixture.nativeElement.querySelector('.pay-note')?.textContent).not.toContain('@');
    });
    it('a confirmed code starts the payment again without saving the email again', async () => {
      const fixture = await reachCodePanel();
      start.mockReset();
      start.mockResolvedValue('checking');
      fixture.debugElement.query(By.directive(EmailVerifyPanel)).componentInstance.verified.emit();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith(orderId, '');
    });
    it('Change address returns to the email field', async () => {
      const fixture = await reachCodePanel();
      fixture.debugElement
        .query(By.directive(EmailVerifyPanel))
        .componentInstance.changeAddress.emit();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('input[type=email]')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('forum-email-verify-panel')).toBeNull();
    });
  });

  // Owner, 2026-11-21: a manual check whose answer is unchanged looked like nothing happened.
  it('shows Checking… while a manual check runs, then when it was checked', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'retryable',
      can_retry: true,
      can_switch: false,
    });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    let answer!: (value: unknown) => void;
    read.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const check = () =>
      [...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)].find(
        (button) => /Check status|Checking/.test(button.textContent ?? ''),
      )!;
    check().click();
    fixture.detectChanges();
    expect(check().textContent).toContain('Checking…');
    expect(check().disabled).toBe(true);
    answer({ ...status, payment_state: 'retryable', can_retry: true, can_switch: false });
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    expect(check().textContent).toContain('Check status');
    expect(fixture.nativeElement.textContent).toMatch(/Checked at .+ IST\. No change yet\./);
  });

  // Owner test, 2026-11-22: PayU's test system did not answer, so no payment started.
  it('says PayU could not be reached and nothing was charged when a start fails, once', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'retryable',
      can_retry: true,
      can_switch: true,
    });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    const retry = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ].find((button) => button.textContent?.includes('Try payment again'))!;
    retry.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('We couldn’t reach PayU just now');
    expect(text).toContain('nothing was charged');
    expect(text).not.toContain('Your payment didn’t go through');
  });

  it('names an unfinished payment plainly and offers the retry', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'retryable',
      can_retry: true,
      can_switch: true,
    });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Payment not completed');
    expect(text).toContain('Try payment again');
    expect(fixture.nativeElement.querySelector('.processing-spinner')).toBeNull();
  });

  it('keeps checking for up to two minutes while processing, then stops', async () => {
    vi.useFakeTimers();
    try {
      read.mockResolvedValue({ ...status, payment_state: 'checking', can_retry: false });
      const fixture = mount();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(read).toHaveBeenCalledTimes(40);
      fixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  // Owner, 2026-11-21: the result page is a proper confirmation, not a bare heading.
  it('confirms a paid booking with its details and the next steps', async () => {
    const fixture = mount();
    await fixture.whenStable();
    // The booking details load just after the status answer.
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = el.textContent ?? '';
    expect(text).toContain('Payment confirmed');
    expect(text).toContain('Your home collection is booked and paid');
    expect(text).toContain('FL-2026-000022');
    expect(text).toContain('₹450.00');
    expect(text).toContain('Complete Haemogram');
    expect(text).toContain('Asha');
    expect(text).toContain('7:00 – 8:00 am');
    expect(el.querySelector('.pay-icon.success')).not.toBeNull();
    expect(el.querySelector('a[href="/bookings"]')?.textContent).toContain('View my bookings');
    expect(el.querySelector('a[href="/tests"]')?.textContent).toContain('Book another test');
    expect(text).not.toContain('Check status');
  });

  it('shows the amount and reference while processing', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'checking',
      can_retry: false,
      can_switch: false,
    });
    const fixture = mount();
    await fixture.whenStable();
    // The booking details load just after the status answer.
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('FL-2026-000022');
    expect(text).toContain('₹450.00');
    expect(fixture.nativeElement.querySelector('.pay-icon.processing')).not.toBeNull();
  });

  it('offers no switch to pay at collection while the payment is being confirmed', async () => {
    read.mockResolvedValue({
      ...status,
      payment_state: 'checking',
      can_retry: false,
      can_switch: true,
    });
    const fixture = mount();
    await fixture.whenStable();
    fixture.detectChanges();
    const buttons = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ];
    expect(buttons.some((button) => button.textContent?.includes('Pay at collection'))).toBe(false);
  });

  it('stays compact inside a booking card: no details block and no booking read', async () => {
    const fixture = mount({ embedded: true });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Payment confirmed');
    expect(fixture.nativeElement.querySelector('.pay-details')).toBeNull();
    expect(booking).not.toHaveBeenCalled();
  });

  it('bounds polling and removes the timer on teardown', async () => {
    vi.useFakeTimers();
    try {
      read.mockResolvedValue({ ...status, payment_state: 'retryable' });
      const fixture = mount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(8);
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('makes no server read for SSR, even with a valid order locator', () => {
    mount({ platform: 'server' });
    expect(read).not.toHaveBeenCalled();
  });

  // One test was booked twice: the first booking came back with its late payment after the page had said "Book again".
  describe('Book again when the time ran out (owner, 2026-12-30)', () => {
    const expired = { ...status, payment_state: 'expired' };
    let page: ReturnType<typeof mount>;
    let went: string[];
    const root = () => page.nativeElement as HTMLElement;
    const bookAgain = () =>
      [...root().querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Book again',
      );
    async function settle(): Promise<void> {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        page.detectChanges();
      }
    }
    beforeEach(async () => {
      went = [];
      read.mockResolvedValue(expired);
      page = mount();
      vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(async (url) => {
        went.push(String(url));
        return true;
      });
      await settle();
    });

    it('asks once more, and opens the tests when nothing was paid', async () => {
      bookAgain()!.click();
      page.detectChanges();
      expect(bookAgain()!.disabled).toBe(true);
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(went).toEqual(['/tests']);
    });

    it.each([
      ['paid', 'Your home collection is booked and paid'],
      ['checking', 'We’re confirming your payment with PayU'],
    ])('stays and shows the payment that arrived since: %s', async (state, text) => {
      read.mockResolvedValue({ ...status, payment_state: state });
      bookAgain()!.click();
      await settle();
      expect(went).toEqual([]);
      expect(root().textContent).toContain(text);
      expect(root().textContent).not.toContain('Book again');
    });

    it('opens the tests without an answer too', async () => {
      read.mockRejectedValue(new Error('offline'));
      bookAgain()!.click();
      await settle();
      expect(went).toEqual(['/tests']);
    });

    // The late payment also goes back because the customer has booked again: do not tell them to do it once more.
    it('asks whether the customer has booked again when the money goes back, and lets them go on', async () => {
      read.mockResolvedValue({ ...status, payment_state: 'refund_in_progress' });
      refund.mockResolvedValue({
        status: 'cancelled',
        payment_status: 'payment_pending',
        refund: { amount_paise: 99800, state: 'pending' },
      });
      [...root().querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === 'Check status')!
        .click();
      await settle();
      expect(root().querySelector('.pay-note')!.textContent!.trim()).toBe(
        'Refund of ₹998.00 started. It usually reaches your account in 5–7 working days. Not booked again yet? Choose a new collection slot.',
      );
      bookAgain()!.click();
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(went).toEqual(['/tests']);
    });

    it('goes nowhere when the customer has left the page meanwhile', async () => {
      let answer!: (value: unknown) => void;
      read.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      bookAgain()!.click();
      page.destroy();
      answer(expired);
      await new Promise((resolve) => setTimeout(resolve));
      expect(went).toEqual([]);
    });
  });

  // The page told customers of a cancelled booking that it was confirmed: they would have waited for a visit.
  describe('a booking that was cancelled (audit B1, 2026-12-30)', () => {
    const NOBODY = 'This booking was cancelled, so nobody will come to collect a sample.';
    const order = (change: object) => ({
      booking_ref: 'FL-2026-000022',
      total_paise: 99800,
      patients: [],
      status: 'cancelled',
      payment_status: 'due_at_collection',
      ...change,
    });
    async function settle(page: ReturnType<typeof mount>): Promise<string> {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        page.detectChanges();
      }
      return (page.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    }
    const heading = (page: ReturnType<typeof mount>) =>
      (page.nativeElement as HTMLElement).querySelector('h2')!.textContent!.trim();

    it('says so, never that the time to pay ran out, and offers a new booking', async () => {
      read.mockResolvedValue({ ...status, payment_state: 'expired' });
      booking.mockResolvedValue(order({}));
      const page = mount();
      const text = await settle(page);
      expect(heading(page)).toBe('Booking cancelled');
      expect(text).toContain(NOBODY);
      expect(text).toContain('If any amount was deducted, it will be refunded automatically.');
      expect(text).toContain('Book again');
      expect(text).not.toContain('completed in time');
    });

    it('keeps the other words for a booking that was not paid in time, and when the booking cannot be read', async () => {
      read.mockResolvedValue({ ...status, payment_state: 'expired' });
      booking.mockResolvedValueOnce(order({ payment_status: 'payment_pending' }));
      const page = mount();
      expect(await settle(page)).toContain('The payment wasn’t completed in time');
      expect(heading(page)).toBe('The payment hold expired');
      TestBed.resetTestingModule();
      booking.mockRejectedValue(new Error('offline'));
      const offline = mount();
      expect(await settle(offline)).toContain('Book again');
      expect(heading(offline)).toBe('The payment hold expired');
    });

    it('waits for the booking before it says anything', async () => {
      read.mockResolvedValue({ ...status, payment_state: 'expired' });
      let answer!: (value: unknown) => void;
      booking.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const page = mount();
      await settle(page);
      expect(heading(page)).toBe('Processing your payment…');
      answer(order({}));
      await settle(page);
      expect(heading(page)).toBe('Booking cancelled');
    });

    it('notices a booking that was cancelled in another tab', async () => {
      read.mockResolvedValue({ ...status, payment_state: 'retryable', can_retry: true });
      booking.mockResolvedValue(
        order({ status: 'payment_pending', payment_status: 'payment_pending' }),
      );
      const page = mount();
      await settle(page);
      expect(heading(page)).toBe('Payment not completed');
      read.mockResolvedValue({ ...status, payment_state: 'expired' });
      booking.mockResolvedValue(order({}));
      [...(page.nativeElement as HTMLElement).querySelectorAll('button')]
        .find((button) => button.textContent?.trim() === 'Check status')!
        .click();
      expect(await settle(page)).toContain(NOBODY);
    });

    it.each([
      ['pay_at_collection', {}, 'Your booking is confirmed'],
      [
        'paid',
        { payment_status: 'paid', refund: { amount_paise: 99800, state: 'pending' } },
        'Your home collection is booked and paid',
      ],
    ])(
      'cancelled between the two answers, the first one %s: is not confirmed',
      async (payment_state, change, confirmed) => {
        read.mockResolvedValue({ ...status, payment_state });
        booking.mockResolvedValue(order(change));
        const page = mount();
        const text = await settle(page);
        expect(heading(page)).toBe('Booking cancelled');
        expect(text).toContain(NOBODY);
        expect(text).not.toContain(confirmed);
        expect((page.nativeElement as HTMLElement).querySelector('.pay-icon.success')).toBeNull();
        expect(text.includes('Refund of ₹998.00 started.')).toBe(payment_state === 'paid');
      },
    );
  });

  describe('the coupon offered on the way back from payment (owner, 2026-12-28)', () => {
    const unpaid = { ...status, payment_state: 'retryable', can_retry: true, can_switch: true };
    const offer: CouponOffer = {
      code: 'WELCOME100',
      saving_paise: 10000,
      price_before_paise: 45000,
      to_pay_paise: 35000,
    };
    const added: BookingCouponResult = { kind: 'added', coupon: offer };
    type Page = ReturnType<typeof mount>;
    let page: Page;
    let went: string[];

    beforeEach(() => {
      read.mockResolvedValue(unpaid);
      coupon.mockResolvedValue(offer);
      addCoupon.mockResolvedValue(added);
      start.mockResolvedValue('redirected');
      went = [];
    });
    async function settle(): Promise<void> {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        page.detectChanges();
      }
    }
    async function open(options: Parameters<typeof mount>[0] = {}): Promise<void> {
      page = mount(options);
      vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(async (url) => {
        went.push(String(url));
        return true;
      });
      await settle();
    }
    const clean = (element?: Element | null) =>
      (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const root = () => page.nativeElement as HTMLElement;
    const dialog = () => root().querySelector('dialog');
    const said = () => clean(dialog());
    async function press(label: string, inside: ParentNode = root()): Promise<void> {
      const button = [...inside.querySelectorAll('button')].find((item) => clean(item) === label);
      if (!button) throw new Error(`No button "${label}"`);
      button.click();
      await settle();
    }
    const inWindow = (label: string) => press(label, dialog()!);
    const amount = () => clean(root().querySelector('.pay-details'));

    it('opens by itself for a customer who pressed Cancel at PayU', async () => {
      await open({ cancelled: true });
      expect(coupon).toHaveBeenCalledExactlyOnceWith(orderId);
      expect(said()).toContain('Save ₹100 with WELCOME100');
      expect(said()).toContain('Pay ₹350 instead of ₹450.');
      expect([...dialog()!.querySelectorAll('button')].map(clean)).toEqual([
        'Use coupon and pay',
        'Not now',
      ]);
    });

    it('opens by itself after Back from PayU, for that booking only', async () => {
      payuClosed.set(orderId);
      await open();
      expect(dialog()).not.toBeNull();
      expect(payuClosed()).toBeNull();
      page.destroy();
      TestBed.resetTestingModule();
      sessionStorage.clear();
      payuClosed.set(orderId.replace('abcd', '1234'));
      await open();
      expect(dialog()).toBeNull();
      expect(payuClosed()).toBeNull();
    });

    it('opens by itself when the browser brings this page back from PayU', async () => {
      await open();
      expect(dialog()).toBeNull();
      const show = (persisted: boolean) =>
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
      // Any other page that the browser kept, for example after a look at the terms: nothing to do.
      show(true);
      await settle();
      expect(read).toHaveBeenCalledTimes(1);
      backFromPayu.mockImplementation(() => {
        payuClosed.set(orderId);
        return true;
      });
      show(false);
      await settle();
      expect(backFromPayu).toHaveBeenCalledTimes(1);
      show(true);
      await settle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(said()).toContain('Save ₹100 with WELCOME100');
    });

    it.each(['a payment that failed', 'a booking opened from My bookings'])(
      'waits until the customer goes after %s',
      async () => {
        await open();
        expect(coupon).toHaveBeenCalledTimes(1);
        expect(dialog()).toBeNull();
        await press('My bookings');
        expect(said()).toContain('Save ₹100 with WELCOME100');
        expect(went).toEqual([]);
      },
    );

    it('a second press on My bookings while the window is open neither leaves nor asks again', async () => {
      await open();
      await press('My bookings');
      await press('My bookings');
      expect(root().querySelectorAll('dialog')).toHaveLength(1);
      expect(went).toEqual([]);
    });

    it('Not now on the way out goes on to My bookings', async () => {
      await open();
      await press('My bookings');
      await inWindow('Not now');
      expect(dialog()).toBeNull();
      expect(went).toEqual(['/bookings']);
      expect(addCoupon).not.toHaveBeenCalled();
    });

    it('Not now after PayU stays on the page, and the way out is free from then on', async () => {
      await open({ cancelled: true });
      await inWindow('Not now');
      expect(went).toEqual([]);
      expect(clean(root())).toContain('Try payment again');
      await press('My bookings');
      expect(dialog()).toBeNull();
      expect(went).toEqual(['/bookings']);
    });

    it('comes once for a booking, also when PayU loaded the website again', async () => {
      await open({ cancelled: true });
      await inWindow('Not now');
      page.destroy();
      TestBed.resetTestingModule();
      coupon.mockClear();
      await open({ cancelled: true });
      expect(dialog()).toBeNull();
      expect(coupon).not.toHaveBeenCalled();
      await press('My bookings');
      expect(went).toEqual(['/bookings']);
    });

    it('Use coupon and pay lowers the amount and opens PayU again', async () => {
      await open({ cancelled: true });
      expect(amount()).toContain('Amount₹450.00');
      await inWindow('Use coupon and pay');
      expect(addCoupon).toHaveBeenCalledExactlyOnceWith(orderId, offer);
      expect(start).toHaveBeenCalledExactlyOnceWith(orderId, '');
      expect(addCoupon.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
      expect(dialog()).toBeNull();
      expect(amount()).toContain('Amount₹350.00');
      expect(clean(root())).toContain('WELCOME100 added. You pay ₹350.');
      expect(went).toEqual([]);
    });

    it('the coupon stays named when PayU does not open, and the payment can be tried again', async () => {
      start.mockResolvedValue('failed');
      await open();
      await press('My bookings');
      await inWindow('Use coupon and pay');
      expect(clean(root())).toContain('We couldn’t reach PayU just now');
      expect(clean(root())).toContain('WELCOME100 added. You pay ₹350.');
      expect(went).toEqual([]);
      await press('Try payment again');
      expect(start).toHaveBeenCalledTimes(2);
      expect(addCoupon).toHaveBeenCalledTimes(1);
    });

    it('an email that was typed for PayU goes along', async () => {
      start.mockResolvedValueOnce('email_required');
      await open();
      await press('Try payment again');
      const field = root().querySelector<HTMLInputElement>('input[type=email]')!;
      field.value = 'payer@example.test';
      field.dispatchEvent(new Event('input'));
      await press('My bookings');
      await inWindow('Use coupon and pay');
      expect(start).toHaveBeenLastCalledWith(orderId, 'payer@example.test');
    });

    it('a changed offer is shown first: nothing is paid at a price the customer has not seen', async () => {
      const now = { ...offer, code: 'HEART50', saving_paise: 5000, to_pay_paise: 40000 };
      addCoupon.mockResolvedValueOnce({ kind: 'changed', coupon: now });
      await open({ cancelled: true });
      await inWindow('Use coupon and pay');
      expect(said()).toContain('Save ₹50 with HEART50');
      expect(said()).toContain('The offer has changed. This is the offer now.');
      expect(start).not.toHaveBeenCalled();
      expect(amount()).toContain('Amount₹450.00');
      addCoupon.mockResolvedValueOnce({ kind: 'added', coupon: now });
      await inWindow('Use coupon and pay');
      expect(addCoupon).toHaveBeenLastCalledWith(orderId, now);
      expect(start).toHaveBeenCalledTimes(1);
      expect(amount()).toContain('Amount₹400.00');
    });

    it('an offer that is gone says so and changes nothing', async () => {
      addCoupon.mockResolvedValueOnce({ kind: 'changed', coupon: null });
      await open();
      await press('My bookings');
      await inWindow('Use coupon and pay');
      expect(said()).toContain('This offer is no longer available');
      await inWindow('Close');
      expect(dialog()).toBeNull();
      expect(start).not.toHaveBeenCalled();
      expect(went).toEqual([]);
      expect(clean(root())).not.toContain('added');
    });

    it('waits while PayU still checks the last payment', async () => {
      addCoupon.mockResolvedValueOnce({ kind: 'checking' });
      await open({ cancelled: true });
      await inWindow('Use coupon and pay');
      expect(said()).toContain(
        'PayU is still checking your last payment. Try again in a few minutes.',
      );
      expect(start).not.toHaveBeenCalled();
      await inWindow('Use coupon and pay');
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('no connection: says so in the window, and the next try works', async () => {
      addCoupon.mockRejectedValueOnce(new Error('network'));
      await open({ cancelled: true });
      await inWindow('Use coupon and pay');
      expect(said()).toContain('Couldn’t apply this coupon. Try again.');
      expect(start).not.toHaveBeenCalled();
      await inWindow('Use coupon and pay');
      expect(start).toHaveBeenCalledTimes(1);
    });

    it.each(['paid', 'expired', 'checking'])(
      'closes by itself when the booking is %s meanwhile',
      async (payment_state) => {
        vi.useFakeTimers();
        try {
          page = mount({ cancelled: true });
          await vi.advanceTimersByTimeAsync(10);
          page.detectChanges();
          expect(dialog()).not.toBeNull();
          read.mockResolvedValue({ ...status, payment_state });
          await vi.advanceTimersByTimeAsync(3000);
          page.detectChanges();
          expect(dialog()).toBeNull();
          expect(start).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('keeps asking PayU about the booking after a try that changed nothing', async () => {
      vi.useFakeTimers();
      try {
        addCoupon.mockResolvedValueOnce({ kind: 'checking' });
        page = mount({ cancelled: true });
        await vi.advanceTimersByTimeAsync(10);
        page.detectChanges();
        dialog()!.querySelector('button')!.click();
        await vi.advanceTimersByTimeAsync(10);
        page.detectChanges();
        expect(said()).toContain('PayU is still checking your last payment.');
        const asked = read.mock.calls.length;
        read.mockResolvedValue(status);
        await vi.advanceTimersByTimeAsync(3000);
        page.detectChanges();
        expect(read.mock.calls.length).toBe(asked + 1);
        expect(dialog()).toBeNull();
        expect(clean(root())).toContain('Payment confirmed');
      } finally {
        vi.useRealTimers();
      }
    });

    it('no answer about the last payment comes in between while the coupon is added', async () => {
      vi.useFakeTimers();
      try {
        let answer!: (value: BookingCouponResult) => void;
        addCoupon.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        page = mount({ cancelled: true });
        await vi.advanceTimersByTimeAsync(10);
        page.detectChanges();
        const asked = read.mock.calls.length;
        // The server asks PayU now, and says "checking" to everybody else for that time.
        read.mockResolvedValue({ ...status, payment_state: 'checking' });
        dialog()!.querySelector('button')!.click();
        await vi.advanceTimersByTimeAsync(20_000);
        page.detectChanges();
        expect(read.mock.calls.length).toBe(asked);
        const behind = [...root().querySelectorAll<HTMLButtonElement>('.pay-actions .button')];
        expect(behind.map(clean)).toEqual([
          'Try payment again',
          'Pay at collection',
          'Check status',
        ]);
        expect(behind.every((button) => button.disabled)).toBe(true);
        answer(added);
        await vi.advanceTimersByTimeAsync(10);
        expect(start).toHaveBeenCalledExactlyOnceWith(orderId, '');
      } finally {
        vi.useRealTimers();
      }
    });

    it('a coupon that was added to the booking before never opens PayU for this one', async () => {
      let answer!: (value: BookingCouponResult) => void;
      addCoupon.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await open({ cancelled: true });
      await inWindow('Use coupon and pay');
      address.next({ order: orderId.replace('abcd', '1234') });
      await settle();
      answer(added);
      await settle();
      expect(dialog()).toBeNull();
      expect(start).not.toHaveBeenCalled();
      expect(clean(root())).not.toContain('WELCOME100 added');
      expect(went).toEqual([]);
    });

    it('first says what PayU is still checking; the window then waits for the way out', async () => {
      vi.useFakeTimers();
      try {
        read.mockResolvedValueOnce({ ...status, payment_state: 'checking', can_switch: true });
        page = mount({ cancelled: true });
        await vi.advanceTimersByTimeAsync(10);
        expect(coupon).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(9000);
        page.detectChanges();
        expect(clean(root())).toContain('Payment not completed');
        expect(dialog()).toBeNull();
        // Asked once, however often the page looks at the payment.
        expect(read.mock.calls.length).toBeGreaterThan(3);
        expect(coupon).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('no window on the way out while PayU checks a payment', async () => {
      await open();
      read.mockResolvedValue({ ...status, payment_state: 'checking' });
      await press('Check status');
      await press('My bookings');
      expect(dialog()).toBeNull();
      expect(went).toEqual(['/bookings']);
    });

    it('without an offer nothing changes: no window, and My bookings opens at once', async () => {
      coupon.mockResolvedValue(null);
      await open({ cancelled: true });
      expect(dialog()).toBeNull();
      await press('My bookings');
      expect(went).toEqual(['/bookings']);
      expect(sessionStorage.length).toBe(0);
    });

    it('is not looked up for a booking that needs no payment', async () => {
      read.mockResolvedValue(status);
      await open({ cancelled: true });
      expect(coupon).not.toHaveBeenCalled();
      expect(dialog()).toBeNull();
    });

    it('never opens in a booking card', async () => {
      payuClosed.set(orderId);
      await open({ embedded: true, cancelled: true });
      expect(coupon).not.toHaveBeenCalled();
      expect(dialog()).toBeNull();
      expect(payuClosed()).toBe(orderId);
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      expect(backFromPayu).not.toHaveBeenCalled();
    });

    it('an offer that arrives after the customer left opens nothing and does not count', async () => {
      let answer!: (value: CouponOffer) => void;
      coupon.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await open({ cancelled: true });
      page.destroy();
      answer(offer);
      await new Promise((resolve) => setTimeout(resolve));
      expect(sessionStorage.length).toBe(0);
    });

    it('an offer that arrives while the payment starts does not open over it', async () => {
      let answer!: (value: CouponOffer) => void;
      let started!: (value: string) => void;
      coupon.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      start.mockReturnValue(new Promise((resolve) => (started = resolve)));
      await open({ cancelled: true });
      await press('Try payment again');
      answer(offer);
      await settle();
      expect(dialog()).toBeNull();
      // PayU did not open: the coupon is still there on the way out.
      started('failed');
      await settle();
      await press('My bookings');
      expect(said()).toContain('Save ₹100 with WELCOME100');
    });

    it('sign-out closes the window', async () => {
      await open({ cancelled: true });
      expect(dialog()).not.toBeNull();
      signedIn.set(false);
      profile.set(null);
      await settle();
      expect(dialog()).toBeNull();
      expect(went).toEqual([]);
    });
  });

  it('ignores an in-flight answer from a previous signed-in account', async () => {
    let answer!: (value: typeof status) => void;
    read
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      )
      .mockRejectedValueOnce(new Error('not found'));
    const fixture = mount();
    profile.set({ id: 'owner-two' });
    fixture.detectChanges();
    answer(status);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Payment confirmed');
  });
});
