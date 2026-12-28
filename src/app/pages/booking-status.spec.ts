import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Component, input, signal } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { WebsiteApi, WebsiteError } from '../core/api';
import { WebsiteStore } from '../core/store';
import { Order, instant } from '../core/models';
import { BookingReschedule } from './booking-reschedule';
import { BookingStatus } from './booking-status';
import { Journey } from './journey';
import { PaymentStatus } from './payment-status';

/** Stands in for the payment panel, which needs the whole website store. */
@Component({ selector: 'forum-payment-status', template: '' })
class PaymentStatusStub {
  readonly orderId = input<string>();
}

const order: Order = {
  id: 'sample-order',
  booking_ref: 'SAMPLE-001',
  status: 'confirmed',
  total_paise: 10000,
  slot_starts_at: '2026-11-03T03:30:00Z',
  patients: [],
};
const history = (id = order.id) => ({
  order_id: id,
  events: [{ kind: 'on_the_way', at: '2026-11-03T03:00:00Z' }],
});

describe('Booking status feedback', () => {
  const request = vi.fn();
  beforeEach(() => {
    request.mockReset();
    TestBed.configureTestingModule({
      imports: [BookingStatus],
      providers: [provideRouter([]), { provide: WebsiteApi, useValue: { request } }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function render(selectedOrder = order) {
    const fixture = TestBed.createComponent(BookingStatus);
    fixture.componentRef.setInput('order', selectedOrder);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  it('renders an exact pending refund and the committed terminal state', async () => {
    request.mockResolvedValue(history());
    const fixture = await render({ ...order, refund: { state: 'pending', amount_paise: 123456 } });
    expect(fixture.nativeElement.textContent).toContain('Refund of ₹1,234.56 started');
    expect(fixture.nativeElement.textContent).not.toContain('refunded');
    fixture.componentRef.setInput('order', {
      ...order,
      refund: { state: 'done', amount_paise: 123456 },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('₹1,234.56 refunded.');
  });

  it('says when the phlebotomist gave the samples to the lab', async () => {
    request.mockResolvedValue({
      order_id: order.id,
      events: [
        { kind: 'collected', at: '2026-11-03T03:00:00Z' },
        { kind: 'handed_over', at: '2026-11-03T05:10:00Z' },
        { kind: 'received_by_lab', at: '2026-11-03T05:20:00Z' },
      ],
    });
    const fixture = await render({ ...order, status: 'received_by_lab' });
    const steps = [
      ...fixture.nativeElement.querySelectorAll('ol[aria-label="Booking updates"] strong'),
    ];
    expect(steps.map((step: Element) => step.textContent)).toEqual([
      'Collected',
      'Handed over at the lab',
      'Received by lab',
    ]);
  });

  it('shows the collection address as the server sends it', async () => {
    request.mockResolvedValue(history());
    const fixture = await render({
      ...order,
      address: { type: 'home', line: 'Flat 101, 1st Main Road, Indiranagar', pincode: '560038' },
    });
    expect(fixture.nativeElement.textContent).toContain(
      'Address: Flat 101, 1st Main Road, Indiranagar · 560038',
    );
  });

  it('opens immediately with the booking summary and loading feedback', async () => {
    request.mockReturnValue(new Promise(() => {}));
    const fixture = await render();
    expect(fixture.nativeElement.textContent).toContain('SAMPLE-001 · Status');
    expect(fixture.nativeElement.textContent).toContain('Confirmed');
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Loading');
    expect(request).toHaveBeenCalledWith('/orders/sample-order/tracking');
  });

  it('renders API event kinds as readable updates with IST times', async () => {
    request.mockResolvedValue(history());
    const fixture = await render();
    expect(fixture.nativeElement.textContent).toContain('On the way');
    expect(fixture.nativeElement.querySelector('time').textContent).toContain('8:30 am IST');
    expect(fixture.nativeElement.querySelector('[role="status"]')).toBeNull();
  });

  it('explains an empty history instead of leaving a blank panel', async () => {
    request.mockResolvedValue({ order_id: order.id, events: [] });
    const fixture = await render();
    expect(fixture.nativeElement.textContent).toContain('No tracking updates yet.');
    expect(fixture.nativeElement.textContent).toContain('Confirmed');
  });

  it('shows a local failure and retries the selected booking', async () => {
    request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'Connection interrupted.',
    );
    request.mockResolvedValueOnce(history());
    fixture.nativeElement.querySelector('button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(request).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('On the way');
  });

  it.each([
    { order_id: 'another-order', events: [] },
    { order_id: order.id, events: [{ kind: 'confirmed', at: 'invalid-date' }] },
    { order_id: order.id },
  ])('shows a recoverable error for malformed or mismatched history: %j', async (result) => {
    request.mockResolvedValue(result);
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'could not be read',
    );
    expect(fixture.nativeElement.querySelector('button').textContent).toContain('Retry status');
  });

  it('ignores an old response after the selected booking changes', async () => {
    let resolveOld!: (value: unknown) => void;
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    const fixture = await render();
    request.mockResolvedValueOnce({ order_id: 'second-order', events: [] });
    fixture.componentRef.setInput('order', {
      ...order,
      id: 'second-order',
      booking_ref: 'SAMPLE-002',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    resolveOld(history());
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('SAMPLE-002');
    expect(fixture.nativeElement.textContent).toContain('No tracking updates yet.');
    expect(fixture.nativeElement.textContent).not.toContain('On the way');
  });

  it('cancels a cancellable booking only with a chosen reason code', async () => {
    request
      .mockResolvedValueOnce(history())
      .mockResolvedValueOnce({ kind: 'order_cancelled' })
      .mockResolvedValueOnce(history());
    const fixture = await render();
    const cancelBtn = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.includes('Cancel booking'),
    ) as HTMLButtonElement;
    expect(cancelBtn).toBeDefined();
    cancelBtn.click();
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = 'changed_plans';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const confirmBtn = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.includes('Confirm cancellation'),
    ) as HTMLButtonElement;
    confirmBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(request).toHaveBeenCalledWith(
      '/orders/sample-order/cancellation',
      'POST',
      { reason_code: 'changed_plans' },
      expect.stringMatching(/^can_/),
    );
    expect(fixture.nativeElement.textContent).toContain('cancelled');
  });

  describe('cancellation retries (I6)', () => {
    const buttonWith = (fixture: any, text: string) =>
      Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement | undefined;
    async function cancelWith(fixture: any, reason: string) {
      if (!buttonWith(fixture, 'Confirm cancellation')) {
        buttonWith(fixture, 'Cancel booking')!.click();
        fixture.detectChanges();
      }
      const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
      select.value = reason;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      buttonWith(fixture, 'Confirm cancellation')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }
    const cancelKeys = () =>
      request.mock.calls.filter((c) => String(c[0]).endsWith('/cancellation')).map((c) => c[3]);

    it('a lost answer is checked by reloading, and a server-side cancel is shown as cancelled', async () => {
      request
        .mockResolvedValueOnce(history())
        .mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'))
        .mockResolvedValueOnce({
          order_id: order.id,
          events: [{ kind: 'cancelled', at: '2026-11-03T03:10:00Z' }],
        });
      const fixture = await render();
      const cancelled = vi.fn();
      fixture.componentInstance.cancelled.subscribe(cancelled);
      await cancelWith(fixture, 'changed_plans');
      expect(request).toHaveBeenNthCalledWith(3, '/orders/sample-order/tracking');
      expect(fixture.nativeElement.textContent).toContain('Your booking has been cancelled.');
      expect(cancelled).toHaveBeenCalledTimes(1);
    });

    it('an unconfirmed cancel keeps the same key for the same reason and a new key for another', async () => {
      request
        .mockResolvedValueOnce(history())
        .mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'))
        .mockResolvedValueOnce(history())
        .mockRejectedValueOnce(new WebsiteError('http_503', 'Server busy.'))
        .mockResolvedValueOnce(history())
        .mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'))
        .mockResolvedValueOnce(history());
      const fixture = await render();
      await cancelWith(fixture, 'changed_plans');
      expect(fixture.nativeElement.textContent).toContain(
        'We could not confirm the cancellation. Please check your connection and try again.',
      );
      await cancelWith(fixture, 'changed_plans');
      await cancelWith(fixture, 'booked_by_mistake');
      const keys = cancelKeys();
      expect(keys).toHaveLength(3);
      expect(keys[0]).toMatch(/^can_/);
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    });

    it('a definite answer ends the attempt, so the next cancel gets a new key', async () => {
      request
        .mockResolvedValueOnce(history())
        .mockResolvedValueOnce({ kind: 'cancellation_not_allowed' })
        .mockRejectedValueOnce(new WebsiteError('http_404', 'Not found.'))
        .mockResolvedValueOnce({ kind: 'order_cancelled' })
        .mockResolvedValueOnce(history());
      const fixture = await render();
      await cancelWith(fixture, 'changed_plans');
      await cancelWith(fixture, 'changed_plans');
      await cancelWith(fixture, 'changed_plans');
      const keys = cancelKeys();
      expect(keys).toHaveLength(3);
      expect(new Set(keys).size).toBe(3);
    });
  });

  describe('rescheduling from booking details (M1)', () => {
    const LIMIT =
      'This booking has already been moved as many times as allowed. Please contact support to change it again.';
    const withActions = (reschedule?: string) => ({
      ...history(),
      ...(reschedule
        ? { actions: { cancel: 'allowed', reschedule, recollection: 'not_available' } }
        : {}),
    });
    const buttonWith = (fixture: any, text: string) =>
      Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement | undefined;
    function route(tracking: unknown) {
      request.mockImplementation(async (path: string) => {
        if (path.endsWith('/tracking')) return tracking;
        return new Promise(() => {});
      });
    }

    it('offers Reschedule booking only when the server allows it', async () => {
      route(withActions('allowed'));
      expect(buttonWith(await render(), 'Reschedule booking')).toBeDefined();
    });

    it.each(['after_cutoff', 'not_confirmed', undefined])(
      'offers no Reschedule booking when the server says %s',
      async (reschedule) => {
        route(withActions(reschedule));
        const fixture = await render();
        expect(buttonWith(fixture, 'Reschedule booking')).toBeUndefined();
        expect(fixture.nativeElement.textContent).not.toContain(LIMIT);
      },
    );

    it('explains the limit instead of offering the button', async () => {
      route(withActions('limit_reached'));
      const fixture = await render();
      expect(buttonWith(fixture, 'Reschedule booking')).toBeUndefined();
      expect(fixture.nativeElement.textContent).toContain(LIMIT);
    });

    it('offers no Reschedule booking while an online payment is pending', async () => {
      route(withActions('allowed'));
      TestBed.overrideComponent(BookingStatus, {
        remove: { imports: [PaymentStatus] },
        add: { imports: [PaymentStatusStub] },
      });
      const fixture = await render({ ...order, payment_status: 'payment_pending' });
      expect(buttonWith(fixture, 'Reschedule booking')).toBeUndefined();
    });

    it('opens the reschedule panel, and a new time closes it, reloads updates and says so', async () => {
      route(withActions('allowed'));
      const fixture = await render();
      const rescheduled = vi.fn();
      fixture.componentInstance.rescheduled.subscribe(rescheduled);
      buttonWith(fixture, 'Cancel booking')!.click();
      fixture.detectChanges();
      expect(buttonWith(fixture, 'Confirm cancellation')).toBeDefined();

      buttonWith(fixture, 'Reschedule booking')!.click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('forum-booking-reschedule')).not.toBeNull();
      expect(buttonWith(fixture, 'Confirm cancellation')).toBeUndefined();
      expect(buttonWith(fixture, 'Reschedule booking')).toBeUndefined();

      const trackingReads = () =>
        request.mock.calls.filter((c) => String(c[0]).endsWith('/tracking')).length;
      const before = trackingReads();
      const child = fixture.debugElement.query(By.directive(BookingReschedule))
        .componentInstance as BookingReschedule;
      child.rescheduled.emit('2026-11-03T04:30:00Z');
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('forum-booking-reschedule')).toBeNull();
      expect(trackingReads()).toBe(before + 1);
      expect(fixture.nativeElement.textContent).toContain(
        'Booking rescheduled to ' + instant('2026-11-03T04:30:00Z'),
      );
      expect(rescheduled).toHaveBeenCalledTimes(1);
    });

    it('Keep current time closes the reschedule panel', async () => {
      route(withActions('allowed'));
      const fixture = await render();
      buttonWith(fixture, 'Reschedule booking')!.click();
      fixture.detectChanges();
      const child = fixture.debugElement.query(By.directive(BookingReschedule))
        .componentInstance as BookingReschedule;
      child.closed.emit();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('forum-booking-reschedule')).toBeNull();
      expect(buttonWith(fixture, 'Reschedule booking')).toBeDefined();
    });
  });

  describe('a new collection and what the server allows (deep audit H4, L6)', () => {
    const CUTOFF = 'too close to the collection time to cancel or change it online';
    const buttonWith = (fixture: any, text: string) =>
      Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement | undefined;
    const text = (fixture: any) => fixture.nativeElement.textContent as string;
    function allow(actions: Record<string, string>) {
      request.mockImplementation(async (path: string) =>
        path.endsWith('/tracking') ? { ...history(), actions } : new Promise(() => {}),
      );
    }

    it('a rejected sample offers a free new collection, and support for a cancel', async () => {
      allow({ cancel: 'not_available', reschedule: 'not_available', recollection: 'allowed' });
      const fixture = await render({ ...order, status: 'recollection_required' });
      expect(text(fixture)).toContain('Your sample needs to be collected again.');
      expect(text(fixture)).toContain('no extra cost');
      expect(buttonWith(fixture, 'Book a new collection')).toBeDefined();
      expect(buttonWith(fixture, 'Cancel booking')).toBeUndefined();
      expect(text(fixture)).toContain('To cancel this booking instead, please contact support.');
    });

    it.each(['confirmed', 'phlebotomist_assigned', 'collection_failed'])(
      'once a sample was taken, support cancels a booking that is %s (audit JRN-3)',
      async (status) => {
        allow({ cancel: 'not_available', reschedule: 'allowed', recollection: 'not_available' });
        const fixture = await render({ ...order, status });
        expect(buttonWith(fixture, 'Cancel booking')).toBeUndefined();
        expect(text(fixture)).toContain('To cancel this booking, please contact support.');
      },
    );

    it('a visit that did not take place offers a new collection and a cancel', async () => {
      allow({ cancel: 'allowed', reschedule: 'not_available', recollection: 'allowed' });
      const fixture = await render({ ...order, status: 'collection_failed' });
      expect(text(fixture)).toContain('This collection did not take place.');
      expect(buttonWith(fixture, 'Book a new collection')).toBeDefined();
      expect(buttonWith(fixture, 'Cancel booking')).toBeDefined();
    });

    it('opens the panel for a new collection and confirms the new time', async () => {
      allow({ cancel: 'allowed', reschedule: 'not_available', recollection: 'allowed' });
      const fixture = await render({ ...order, status: 'collection_failed' });
      buttonWith(fixture, 'Book a new collection')!.click();
      fixture.detectChanges();
      const child = fixture.debugElement.query(By.directive(BookingReschedule))
        .componentInstance as BookingReschedule;
      expect(child.mode()).toBe('recollection');
      child.rescheduled.emit('2026-11-03T04:30:00Z');
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      expect(text(fixture)).toContain(
        'New collection booked for ' + instant('2026-11-03T04:30:00Z'),
      );
    });

    it('no Cancel button after the cut-off, with the reason', async () => {
      allow({ cancel: 'after_cutoff', reschedule: 'after_cutoff', recollection: 'not_available' });
      const fixture = await render();
      expect(buttonWith(fixture, 'Cancel booking')).toBeUndefined();
      expect(buttonWith(fixture, 'Book a new collection')).toBeUndefined();
      expect(text(fixture)).toContain(CUTOFF);
    });

    it.each(['on_the_way', 'arrived'])('no Cancel button once the visit is %s', async (status) => {
      allow({
        cancel: 'not_available',
        reschedule: 'not_available',
        recollection: 'not_available',
      });
      const fixture = await render({ ...order, status });
      expect(buttonWith(fixture, 'Cancel booking')).toBeUndefined();
      expect(text(fixture)).not.toContain('contact support');
    });

    it('keeps Cancel for a confirmed booking when the updates could not be read', async () => {
      request.mockRejectedValue(new WebsiteError('network', 'Connection interrupted.'));
      expect(buttonWith(await render(), 'Cancel booking')).toBeDefined();
    });
  });

  it('requests a short-lived HTTPS receipt link for paid/collected orders', async () => {
    request.mockResolvedValueOnce(history()).mockResolvedValueOnce({
      source: 'https://files.example.invalid/receipt.pdf',
      expires_at: '2099-01-01T00:00:00Z',
    });
    const fixture = await render({ ...order, payment_status: 'paid' });
    const receiptBtn = Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.includes('Get receipt'),
    ) as HTMLButtonElement;
    receiptBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(request).toHaveBeenCalledWith('/orders/sample-order/invoice/document-links', 'POST');
    expect(fixture.nativeElement.textContent).toContain('Download receipt PDF');
  });
});

describe('My bookings status button', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('opens under the clicked card, closes on another click, and clears on sign-out', async () => {
    const signedIn = signal(true);
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'bookings' }), queryParamMap: of(convertToParamMap({})) },
        },
        { provide: WebsiteApi, useValue: { request: vi.fn().mockResolvedValue(history()) } },
        {
          provide: WebsiteStore,
          useValue: {
            ready: signal(false),
            signedIn,
            busy: signal(false),
            preview: signal(false),
            profile: signal(null),
            payuClosed: signal(null),
            orders: signal([order, { ...order, id: 'second-order', booking_ref: 'SAMPLE-002' }]),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('.booking-card button') as HTMLButtonElement;
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.closest('article')?.nextElementSibling?.tagName).toBe('FORUM-BOOKING-STATUS');
    expect(fixture.nativeElement.querySelector('forum-booking-status').textContent).toContain(
      'On the way',
    );
    button.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('forum-booking-status')).toBeNull();
    button.click();
    fixture.detectChanges();
    signedIn.set(false);
    fixture.detectChanges();
    signedIn.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('forum-booking-status')).toBeNull();
  });

  it('a rescheduled booking reloads My bookings so the card shows the new time (M1)', async () => {
    const loadOrders = vi.fn();
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'bookings' }), queryParamMap: of(convertToParamMap({})) },
        },
        { provide: WebsiteApi, useValue: { request: vi.fn().mockResolvedValue(history()) } },
        {
          provide: WebsiteStore,
          useValue: {
            ready: signal(false),
            signedIn: signal(true),
            busy: signal(false),
            preview: signal(false),
            profile: signal(null),
            payuClosed: signal(null),
            orders: signal([order]),
            loadOrders,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.booking-card button') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const status = fixture.debugElement.query(By.directive(BookingStatus))
      .componentInstance as BookingStatus;
    status.rescheduled.emit();
    expect(loadOrders).toHaveBeenCalledTimes(1);
  });

  it('asks to verify an unverified email and opens My account (quick 261217-s9v)', async () => {
    const profile = signal({ email: 'saved@example.test', email_verified: false });
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'bookings' }), queryParamMap: of(convertToParamMap({})) },
        },
        { provide: WebsiteApi, useValue: { request: vi.fn().mockResolvedValue(history()) } },
        {
          provide: WebsiteStore,
          useValue: {
            ready: signal(false),
            signedIn: signal(true),
            busy: signal(false),
            preview: signal(false),
            profile,
            payuClosed: signal(null),
            orders: signal([]),
            ordersState: signal('loaded'),
          },
        },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const ask = () => root.querySelector<HTMLButtonElement>('forum-email-verify-prompt button');
    expect(ask()?.textContent).toContain('Verify in My account');
    ask()!.click();
    expect(navigate).toHaveBeenCalledWith('/account');
    profile.set({ email: 'saved@example.test', email_verified: true });
    fixture.detectChanges();
    expect(ask()).toBeNull();
  });
});
