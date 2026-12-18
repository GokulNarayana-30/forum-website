import { TestBed } from '@angular/core/testing';
import { WebsiteApi, WebsiteError } from '../core/api';
import { WebsiteClock } from '../core/clock';
import { Slot, instant, slotTimeRange } from '../core/models';
import { BookingReschedule } from './booking-reschedule';

// Audit M1 (quick 261203-dqm): reschedule a booking from booking details, following the app's journey.

const NOW = Date.parse('2026-11-02T06:30:00Z');
const quote = {
  order_id: 'sample-order',
  availability: 'allowed',
  policy: 'Free changes until 2 hours before your visit.',
  pincode: '560062',
  address_line: '12, Indiranagar, 560062',
  current_starts_at: '2026-11-03T03:30:00Z',
  current_ends_at: '2026-11-03T04:30:00Z',
  fee_paise: 0,
  patient_first_names: ['Rahul'],
};
const S1: Slot = {
  id: 'S1',
  starts_at: '2026-11-03T03:30:00Z',
  ends_at: '2026-11-03T04:30:00Z',
  capacity_left: 2,
  best_for_fasting: true,
};
const S2: Slot = {
  id: 'S2',
  starts_at: '2026-11-03T04:30:00Z',
  ends_at: '2026-11-03T05:30:00Z',
  capacity_left: 3,
  best_for_fasting: false,
};
const S3: Slot = {
  id: 'S3',
  starts_at: '2026-11-03T05:30:00Z',
  ends_at: '2026-11-03T06:30:00Z',
  capacity_left: 0,
  best_for_fasting: false,
};
const days = () => [{ day_key: '2026-11-03', slots: [S1, S2, S3] }];

const SLOT_TAKEN = 'That time is no longer available. Please pick another time.';
const UNCERTAIN = 'We could not confirm the new time. Please check your connection and try again.';

describe('Reschedule from booking details (M1)', () => {
  const request = vi.fn();
  let quoteAnswers: (() => unknown)[];
  let slotAnswers: (() => unknown)[];
  let postAnswers: (() => unknown)[];

  beforeEach(() => {
    request.mockReset();
    quoteAnswers = [];
    slotAnswers = [];
    postAnswers = [];
    const next = (queue: (() => unknown)[], fallback: () => unknown) =>
      (queue.length ? queue.shift()! : fallback)();
    request.mockImplementation(async (path: string) => {
      if (path.endsWith('/reschedule-quote')) return next(quoteAnswers, () => quote);
      if (path.startsWith('/slots')) return next(slotAnswers, days);
      if (path.endsWith('/reschedule')) return next(postAnswers, () => ({ kind: 'slot_changed' }));
      throw new Error('unexpected ' + path);
    });
    TestBed.configureTestingModule({
      imports: [BookingReschedule],
      providers: [
        { provide: WebsiteApi, useValue: { request } },
        {
          provide: WebsiteClock,
          useValue: { now: () => NOW, iso: () => new Date(NOW).toISOString() },
        },
      ],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function settle(fixture: any) {
    for (let i = 0; i < 4; i++) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  }
  async function render() {
    const fixture = TestBed.createComponent(BookingReschedule);
    fixture.componentRef.setInput('orderId', 'sample-order');
    fixture.detectChanges();
    await settle(fixture);
    return fixture;
  }
  const text = (fixture: any) => fixture.nativeElement.textContent as string;
  const buttonWith = (fixture: any, label: string) =>
    Array.from(fixture.nativeElement.querySelectorAll('button')).find((b: any) =>
      b.textContent?.includes(label),
    ) as HTMLButtonElement | undefined;
  const chips = (fixture: any) =>
    Array.from(fixture.nativeElement.querySelectorAll('.slot-chip')) as HTMLButtonElement[];
  const chipFor = (fixture: any, slot: Slot) =>
    chips(fixture).find((c) => c.textContent?.includes(slotTimeRange(slot)));
  async function choose(fixture: any, slot: Slot) {
    chipFor(fixture, slot)!.click();
    fixture.detectChanges();
  }
  async function confirm(fixture: any) {
    buttonWith(fixture, 'Confirm new time')!.click();
    fixture.detectChanges();
    await settle(fixture);
  }
  const postKeys = () =>
    request.mock.calls.filter((c) => String(c[0]).endsWith('/reschedule')).map((c) => c[3]);
  const slotReads = () =>
    request.mock.calls.filter((c) => String(c[0]).startsWith('/slots')).length;

  it('reads the quote, then the public slots for its pincode, and shows the policy and current booking', async () => {
    const fixture = await render();
    expect(request).toHaveBeenNthCalledWith(1, '/orders/sample-order/reschedule-quote');
    expect(request).toHaveBeenNthCalledWith(
      2,
      '/slots?pincode=560062',
      'GET',
      undefined,
      undefined,
      false,
    );
    const t = text(fixture);
    expect(t).toContain('Free changes until 2 hours before your visit.');
    expect(t).toContain('Rescheduling fee: Free');
    expect(t).toContain('Your payment: Stays with this booking');
    expect(t).toContain(instant(quote.current_starts_at));
    expect(t).toContain('12, Indiranagar, 560062');
    expect(t).toContain('Your address, patients and tests stay the same.');
    expect(t).toContain('Times are in India time.');
  });

  it('never offers the current time, shows a full time as Full and disabled, and needs a choice to confirm', async () => {
    const fixture = await render();
    expect(chipFor(fixture, S1)).toBeUndefined();
    const full = chipFor(fixture, S3)!;
    expect(full.textContent).toContain('Full');
    expect(full.disabled).toBe(true);
    expect(buttonWith(fixture, 'Confirm new time')!.disabled).toBe(true);
    await choose(fixture, S2);
    expect(buttonWith(fixture, 'Confirm new time')!.disabled).toBe(false);
    expect(chipFor(fixture, S2)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('posts the chosen slot with a reschedule key and reports the new time', async () => {
    postAnswers.push(() => ({ kind: 'slot_changed', order: { slot_starts_at: S2.starts_at } }));
    const fixture = await render();
    const rescheduled = vi.fn();
    fixture.componentInstance.rescheduled.subscribe(rescheduled);
    await choose(fixture, S2);
    await confirm(fixture);
    expect(request).toHaveBeenCalledWith(
      '/orders/sample-order/reschedule',
      'POST',
      { slot_id: 'S2' },
      expect.stringMatching(/^rsc_[0-9a-f]{32}$/),
    );
    expect(rescheduled).toHaveBeenCalledTimes(1);
    expect(rescheduled).toHaveBeenCalledWith(S2.starts_at);
  });

  it('a taken time is explained, the times are read again and the next confirm uses a new key', async () => {
    postAnswers.push(() => ({ kind: 'slot_unavailable', slot_id: 'S2' }));
    const fixture = await render();
    const rescheduled = vi.fn();
    fixture.componentInstance.rescheduled.subscribe(rescheduled);
    await choose(fixture, S2);
    await confirm(fixture);
    expect(text(fixture)).toContain(SLOT_TAKEN);
    expect(slotReads()).toBe(2);
    expect(buttonWith(fixture, 'Confirm new time')!.disabled).toBe(true);
    expect(rescheduled).not.toHaveBeenCalled();

    // Pick a time again from the reloaded list; the earlier answer was definite, so a new key.
    await choose(fixture, S2);
    await confirm(fixture);
    const keys = postKeys();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('a refusal after the cut-off shows the reason and no times', async () => {
    postAnswers.push(() => ({ kind: 'slot_change_not_allowed', availability: 'after_cutoff' }));
    const fixture = await render();
    await choose(fixture, S2);
    await confirm(fixture);
    expect(text(fixture)).toContain(
      'It is too close to the collection time to change it online. Please contact support.',
    );
    expect(chips(fixture)).toHaveLength(0);
  });

  it.each([
    [
      'limit_reached',
      'This booking has already been moved as many times as allowed. Please contact support to change it again.',
    ],
    ['not_confirmed', 'You can reschedule this booking once it is confirmed.'],
    ['not_available', 'This booking cannot be rescheduled now.'],
  ])('a %s quote shows its reason and never reads times', async (availability, message) => {
    quoteAnswers.push(() => ({ ...quote, availability }));
    const fixture = await render();
    expect(text(fixture)).toContain(message);
    expect(slotReads()).toBe(0);
    expect(chips(fixture)).toHaveLength(0);
    expect(buttonWith(fixture, 'Keep current time')).toBeDefined();
  });

  it('a lost answer is checked by reading the quote again, and a moved booking counts as done', async () => {
    postAnswers.push(() => {
      throw new WebsiteError('network', 'Connection interrupted.');
    });
    const fixture = await render();
    const rescheduled = vi.fn();
    fixture.componentInstance.rescheduled.subscribe(rescheduled);
    await choose(fixture, S2);
    quoteAnswers.push(() => ({
      ...quote,
      current_starts_at: S2.starts_at,
      current_ends_at: S2.ends_at,
    }));
    await confirm(fixture);
    expect(
      request.mock.calls.filter((c) => String(c[0]).endsWith('/reschedule-quote')),
    ).toHaveLength(2);
    expect(rescheduled).toHaveBeenCalledWith(S2.starts_at);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('unclear answers keep one key for the same slot; another slot or a definite refusal gets a new key', async () => {
    const S5: Slot = {
      ...S2,
      id: 'S5',
      starts_at: '2026-11-03T10:30:00Z',
      ends_at: '2026-11-03T11:30:00Z',
    };
    slotAnswers.push(() => [{ day_key: '2026-11-03', slots: [S1, S2, S3, S5] }]);
    postAnswers.push(
      () => {
        throw new WebsiteError('network', 'Connection interrupted.');
      },
      () => {
        throw new WebsiteError('http_503', 'Server busy.');
      },
      () => {
        throw new WebsiteError('http_409', 'Conflict.');
      },
      () => {
        throw new WebsiteError('http_404', 'That booking was not found.');
      },
      () => {
        throw new WebsiteError('network', 'Connection interrupted.');
      },
    );
    const fixture = await render();
    await choose(fixture, S2);
    for (let i = 0; i < 3; i++) {
      await confirm(fixture);
      expect(text(fixture)).toContain(UNCERTAIN);
    }
    await choose(fixture, S5);
    await confirm(fixture);
    expect(text(fixture)).toContain('That booking was not found.');
    await confirm(fixture);
    const keys = postKeys();
    expect(keys).toHaveLength(5);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
    expect(keys[4]).not.toBe(keys[3]);
  });

  it('a failed quote or times read can be tried again, and Keep current time closes the panel', async () => {
    quoteAnswers.push(() => {
      throw new WebsiteError('network', 'Connection interrupted.');
    });
    const fixture = await render();
    expect(text(fixture)).toContain('We could not load the reschedule options.');
    slotAnswers.push(() => {
      throw new WebsiteError('network', 'Connection interrupted.');
    });
    buttonWith(fixture, 'Try again')!.click();
    await settle(fixture);
    expect(text(fixture)).toContain('We could not load collection times.');
    buttonWith(fixture, 'Try again')!.click();
    await settle(fixture);
    expect(chipFor(fixture, S2)).toBeDefined();
    expect(slotReads()).toBe(2);

    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    buttonWith(fixture, 'Keep current time')!.click();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  describe('a new collection (deep audit H4)', () => {
    // The failed visit is in the past, and this quote carries no policy text.
    const earlier = {
      ...quote,
      policy: '',
      current_starts_at: '2026-11-01T03:30:00Z',
      current_ends_at: '2026-11-01T04:30:00Z',
    };

    beforeEach(() => {
      request.mockImplementation(async (path: string) => {
        if (path.endsWith('/recollection-quote'))
          return (quoteAnswers.length ? quoteAnswers.shift()! : () => earlier)();
        if (path.startsWith('/slots')) return days();
        if (path.endsWith('/recollection'))
          return (postAnswers.length ? postAnswers.shift()! : () => ({ kind: 'slot_changed' }))();
        throw new Error('unexpected ' + path);
      });
    });
    async function renderRecollection() {
      const fixture = TestBed.createComponent(BookingReschedule);
      fixture.componentRef.setInput('orderId', 'sample-order');
      fixture.componentRef.setInput('mode', 'recollection');
      fixture.detectChanges();
      await settle(fixture);
      return fixture;
    }
    async function book(fixture: any) {
      buttonWith(fixture, 'Book new collection')!.click();
      fixture.detectChanges();
      await settle(fixture);
    }

    it('reads the recollection quote, says it is free and shows no empty policy box', async () => {
      const fixture = await renderRecollection();
      expect(request).toHaveBeenNthCalledWith(1, '/orders/sample-order/recollection-quote');
      const t = text(fixture);
      expect(t).toContain('New collection fee: Free');
      expect(t).toContain('Earlier time: ' + instant(earlier.current_starts_at));
      expect(t).toContain('Pick a time for the new collection');
      expect(t).not.toContain('Rescheduling fee');
      expect(fixture.nativeElement.querySelector('.notice-box')).toBeNull();
      expect(chipFor(fixture, S1)).toBeDefined();
    });

    it('books the chosen time on the recollection route with its own key', async () => {
      const fixture = await renderRecollection();
      const rescheduled = vi.fn();
      fixture.componentInstance.rescheduled.subscribe(rescheduled);
      await choose(fixture, S2);
      await book(fixture);
      expect(request).toHaveBeenCalledWith(
        '/orders/sample-order/recollection',
        'POST',
        { slot_id: 'S2' },
        expect.stringMatching(/^rcl_[0-9a-f]{32}$/),
      );
      expect(rescheduled).toHaveBeenCalledWith(S2.starts_at);
    });

    it('a lost answer is checked against the recollection quote', async () => {
      postAnswers.push(() => {
        throw new WebsiteError('network', 'Connection interrupted.');
      });
      const fixture = await renderRecollection();
      const rescheduled = vi.fn();
      fixture.componentInstance.rescheduled.subscribe(rescheduled);
      await choose(fixture, S2);
      quoteAnswers.push(() => ({
        ...earlier,
        availability: 'not_available',
        current_starts_at: S2.starts_at,
      }));
      await book(fixture);
      expect(rescheduled).toHaveBeenCalledWith(S2.starts_at);
    });

    it('a refusal sends the customer to support and offers no times', async () => {
      postAnswers.push(() => ({ kind: 'slot_change_not_allowed', availability: 'not_available' }));
      const fixture = await renderRecollection();
      await choose(fixture, S2);
      await book(fixture);
      expect(text(fixture)).toContain(
        'A new collection cannot be booked for this booking now. Please contact support.',
      );
      expect(chips(fixture)).toHaveLength(0);
      expect(buttonWith(fixture, 'Not now')).toBeDefined();
    });
  });
});
