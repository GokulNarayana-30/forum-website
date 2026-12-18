import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { WebsiteApi, WebsiteError } from '../core/api';
import { WebsiteClock } from '../core/clock';
import {
  Slot,
  SlotDay,
  groupSlotsByPeriod,
  instant,
  istDayKey,
  money,
  slotDayLabel,
  slotTimeRange,
} from '../core/models';

const AVAILABILITIES = [
  'allowed',
  'after_cutoff',
  'not_available',
  'not_confirmed',
  'limit_reached',
] as const;
type Availability = (typeof AVAILABILITIES)[number];
type Refusal = Exclude<Availability, 'allowed'>;

export const RESCHEDULE_LIMIT_MESSAGE =
  'This booking has already been moved as many times as allowed. Please contact support to change it again.';
export const RESCHEDULE_REFUSALS: Record<Refusal, string> = {
  after_cutoff:
    'It is too close to the collection time to change it online. Please contact support.',
  limit_reached: RESCHEDULE_LIMIT_MESSAGE,
  not_confirmed: 'You can reschedule this booking once it is confirmed.',
  not_available: 'This booking cannot be rescheduled now.',
};
/** Why a new collection cannot be booked now. The server answers only not_available here. */
export const RECOLLECTION_REFUSAL =
  'A new collection cannot be booked for this booking now. Please contact support.';
export const SLOT_TAKEN_MESSAGE = 'That time is no longer available. Please pick another time.';
export const RESCHEDULE_UNCERTAIN_MESSAGE =
  'We could not confirm the new time. Please check your connection and try again.';

/** An answer that may hide a change the server already made: network, unreadable, 409 or 5xx (audit I6). */
export function isUncertainAnswer(err: unknown): boolean {
  if (!(err instanceof WebsiteError)) return false;
  return (
    err.code === 'network' ||
    err.code === 'response' ||
    err.code === 'http_409' ||
    /^http_5\d\d$/.test(err.code)
  );
}

interface RescheduleQuote {
  order_id: string;
  availability: Availability;
  policy: string;
  pincode: string;
  address_line: string;
  current_starts_at: string | null;
  current_ends_at: string | null;
  fee_paise: number;
}

interface RescheduleAnswer {
  kind?: string;
  order?: { slot_starts_at?: string };
  availability?: string;
}

const isAvailability = (value: unknown): value is Availability =>
  AVAILABILITIES.includes(value as Availability);

/** What the panel does, and the words and API paths that differ. The quote and the answer have one shape. */
const MODES = {
  reschedule: {
    quotePath: '/reschedule-quote',
    path: '/reschedule',
    keyPrefix: 'rsc_',
    loading: 'Loading reschedule options…',
    loadFailed: 'We could not load the reschedule options.',
    fee: 'Rescheduling fee: ',
    currentTime: 'Current time: ',
    pick: 'Pick a new time',
    confirm: 'Confirm new time',
    close: 'Keep current time',
    failed: 'Could not reschedule this booking. Please try again.',
  },
  recollection: {
    quotePath: '/recollection-quote',
    path: '/recollection',
    keyPrefix: 'rcl_',
    loading: 'Loading collection options…',
    loadFailed: 'We could not load the collection options.',
    fee: 'New collection fee: ',
    currentTime: 'Earlier time: ',
    pick: 'Pick a time for the new collection',
    confirm: 'Book new collection',
    close: 'Not now',
    failed: 'Could not book the new collection. Please try again.',
  },
} as const;
export type SlotChangeMode = keyof typeof MODES;

/**
 * Moves a booking to another collection time from booking details (audit M1), as the app's reschedule screen
 * does, or books the free new collection after a visit that failed or a sample the lab could not use (deep
 * audit H4). The server decides everything: the quote says whether a change is allowed and the call re-checks
 * it. No slot hold is taken; the server converts the chosen slot itself.
 */
@Component({
  selector: 'forum-booking-reschedule',
  template: `<div class="reschedule-panel">
    @if (quoteState() === 'loading') {
      <p role="status">{{ words().loading }}</p>
    } @else if (quoteState() === 'failed') {
      <p class="inline-error" role="alert">{{ words().loadFailed }}</p>
      <button class="button outline" type="button" (click)="loadQuote()">Try again</button>
    } @else if (refusal()) {
      <p class="notice-box">{{ refusal() }}</p>
    } @else if (quote(); as q) {
      @if (q.policy) {
        <p class="notice-box">{{ q.policy }}</p>
      }
      <p>{{ words().fee }}{{ q.fee_paise > 0 ? money(q.fee_paise) : 'Free' }}</p>
      <p>Your payment: Stays with this booking</p>
      @if (q.current_starts_at) {
        <p>{{ words().currentTime }}{{ instant(q.current_starts_at) }}</p>
      }
      <p>Same address: {{ q.address_line }}</p>
      <p class="hint">Your address, patients and tests stay the same.</p>
      <h3>{{ words().pick }}</h3>
      <p class="hint">Times are in India time.</p>
      @if (daysState() === 'loading') {
        <p role="status">Loading collection times…</p>
      } @else if (daysState() === 'failed') {
        <p class="inline-error" role="alert">We could not load collection times.</p>
        <button class="button outline" type="button" (click)="loadTimes()">Try again</button>
      } @else if (daysState() === 'ready' && !anyOpen()) {
        <p>
          No other collection times are open right now. Please try again later or contact support.
        </p>
      } @else {
        <div class="day-strip" role="tablist" aria-label="Collection day">
          @for (day of dayTabs(); track day.key) {
            <button
              type="button"
              role="tab"
              class="day-tab"
              [class.active]="activeDay()?.key === day.key"
              [attr.aria-selected]="activeDay()?.key === day.key"
              [disabled]="acting() || !day.open"
              (click)="chosenDay.set(day.key)"
            >
              <strong>{{ day.title }}</strong
              ><span>{{ day.date }}</span
              ><small>{{
                day.open ? day.open + (day.open === 1 ? ' time' : ' times') : 'Full'
              }}</small>
            </button>
          }
        </div>
        @if (activeDay(); as day) {
          @for (group of day.groups; track group.period) {
            <p class="slot-period">{{ group.period }}</p>
            <div class="slot-grid">
              @for (slot of group.slots; track slot.id) {
                <button
                  type="button"
                  class="slot-chip"
                  [class.chosen]="selected()?.id === slot.id"
                  [attr.aria-pressed]="selected()?.id === slot.id"
                  [disabled]="acting() || slot.capacity_left < 1"
                  (click)="choose(slot)"
                >
                  <strong>{{ slotTimeRange(slot) }}</strong>
                  @if (slot.capacity_left < 1) {
                    <small>Full</small>
                  } @else if (slot.capacity_left === 1) {
                    <small>1 place left</small>
                  }
                </button>
              }
            </div>
          }
        }
      }
      @if (chosenLabel(); as label) {
        <p class="hint">New time: {{ label }}</p>
      }
    }
    @if (error()) {
      <p class="inline-error" role="alert">{{ error() }}</p>
    }
    <div class="reschedule-buttons">
      @if (quoteState() === 'ready' && !refusal()) {
        <button
          class="button"
          type="button"
          [disabled]="!selected() || acting()"
          (click)="confirm()"
        >
          {{ acting() ? 'Saving…' : words().confirm }}
        </button>
      }
      <button class="button outline" type="button" [disabled]="acting()" (click)="closed.emit()">
        {{ words().close }}
      </button>
    </div>
  </div>`,
  styles: `
    :host {
      display: block;
      width: 100%;
    }
    .reschedule-panel {
      width: 100%;
      padding: 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--blush-light);
      display: grid;
      gap: 10px;
    }
    p,
    h3 {
      margin: 0;
    }
    h3 {
      font-size: 16px;
    }
    .reschedule-buttons {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
  `,
})
export class BookingReschedule {
  readonly orderId = input.required<string>();
  readonly mode = input<SlotChangeMode>('reschedule');
  /** The new collection start, once the server moved the booking. */
  readonly rescheduled = output<string>();
  readonly closed = output<void>();
  private readonly api = inject(WebsiteApi);
  private readonly clock = inject(WebsiteClock);
  protected readonly instant = instant;
  protected readonly money = money;
  protected readonly slotTimeRange = slotTimeRange;
  protected readonly quote = signal<RescheduleQuote | null>(null);
  protected readonly quoteState = signal<'loading' | 'ready' | 'failed'>('loading');
  /** A refusal from the reschedule call itself (the quote may have said allowed). */
  protected readonly rejected = signal<Refusal | null>(null);
  protected readonly days = signal<SlotDay[]>([]);
  protected readonly daysState = signal<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  protected readonly chosenDay = signal<string | null>(null);
  protected readonly selected = signal<Slot | null>(null);
  protected readonly acting = signal(false);
  protected readonly error = signal('');

  /** The reschedule in progress: one key per order and slot until a definite answer (as the cancel, audit I6). */
  private attempt: { orderId: string; slotId: string; key: string } | null = null;
  private quoteSequence = 0;
  private timesSequence = 0;

  protected readonly words = computed(() => MODES[this.mode()]);
  protected readonly refusal = computed(() => {
    const availability = this.rejected() ?? this.quote()?.availability;
    if (!availability || availability === 'allowed') return '';
    return this.mode() === 'recollection'
      ? RECOLLECTION_REFUSAL
      : RESCHEDULE_REFUSALS[availability];
  });
  /** The days with times other than the current one; the current time is never offered. */
  protected readonly dayTabs = computed(() => {
    const current = Date.parse(this.quote()?.current_starts_at ?? '');
    const today = istDayKey(this.clock.now());
    return this.days()
      .map((day) => ({
        key: day.day_key,
        slots: day.slots.filter((slot) => Date.parse(slot.starts_at) !== current),
      }))
      .filter((day) => day.slots.length)
      .map((day) => ({
        key: day.key,
        ...slotDayLabel(day.key, today),
        open: day.slots.filter((slot) => slot.capacity_left > 0).length,
        groups: groupSlotsByPeriod(day.slots),
      }));
  });
  protected readonly anyOpen = computed(() => this.dayTabs().some((day) => day.open > 0));
  protected readonly activeDay = computed(() => {
    const days = this.dayTabs();
    const chosen = this.selected();
    const key =
      this.chosenDay() ??
      (chosen
        ? days.find((day) => day.groups.some((g) => g.slots.some((s) => s.id === chosen.id)))?.key
        : undefined);
    return days.find((day) => day.key === key) ?? days.find((day) => day.open > 0) ?? null;
  });
  protected readonly chosenLabel = computed(() => {
    const slot = this.selected();
    if (!slot) return '';
    const day = this.dayTabs().find((d) =>
      d.groups.some((g) => g.slots.some((s) => s.id === slot.id)),
    );
    return (day ? `${day.title}, ${day.date}, ` : '') + slotTimeRange(slot);
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.quoteSequence++;
      this.timesSequence++;
    });
    effect(() => {
      this.orderId();
      this.mode();
      untracked(() => {
        this.attempt = null;
        this.rejected.set(null);
        this.selected.set(null);
        this.chosenDay.set(null);
        this.error.set('');
        void this.loadQuote();
      });
    });
  }

  protected choose(slot: Slot): void {
    if (this.acting() || slot.capacity_left < 1) return;
    this.selected.set(slot);
    this.error.set('');
  }

  protected async loadQuote(): Promise<void> {
    const sequence = ++this.quoteSequence;
    this.quoteState.set('loading');
    this.error.set('');
    try {
      const quote = await this.readQuote(this.orderId());
      if (sequence !== this.quoteSequence) return;
      this.quote.set(quote);
      this.quoteState.set('ready');
      if (quote.availability === 'allowed') await this.loadTimes();
    } catch {
      if (sequence === this.quoteSequence) this.quoteState.set('failed');
    }
  }

  protected async loadTimes(): Promise<void> {
    const quote = this.quote();
    if (!quote) return;
    const sequence = ++this.timesSequence;
    this.daysState.set('loading');
    try {
      const days = await this.api.request<SlotDay[]>(
        '/slots?pincode=' + encodeURIComponent(quote.pincode),
        'GET',
        undefined,
        undefined,
        false,
      );
      if (
        !Array.isArray(days) ||
        !days.every((day) => typeof day?.day_key === 'string' && Array.isArray(day.slots))
      )
        throw new WebsiteError('response');
      if (sequence !== this.timesSequence) return;
      this.days.set(days);
      this.daysState.set('ready');
    } catch {
      if (sequence === this.timesSequence) this.daysState.set('failed');
    }
  }

  protected async confirm(): Promise<void> {
    const slot = this.selected();
    if (!slot || this.acting()) return;
    const orderId = this.orderId();
    this.acting.set(true);
    this.error.set('');
    const previous = this.attempt;
    const key =
      previous && previous.orderId === orderId && previous.slotId === slot.id
        ? previous.key
        : this.words().keyPrefix + crypto.randomUUID().replaceAll('-', '');
    this.attempt = { orderId, slotId: slot.id, key };
    try {
      const answer = await this.api.request<RescheduleAnswer>(
        '/orders/' + encodeURIComponent(orderId) + this.words().path,
        'POST',
        { slot_id: slot.id },
        key,
      );
      // Any 2xx answer is definite.
      this.attempt = null;
      if (answer?.kind === 'slot_changed') {
        this.rescheduled.emit(answer.order?.slot_starts_at ?? slot.starts_at);
        return;
      }
      this.selected.set(null);
      if (answer?.kind === 'slot_unavailable') {
        this.error.set(SLOT_TAKEN_MESSAGE);
        await this.loadTimes();
        return;
      }
      const availability = answer?.availability;
      this.rejected.set(
        answer?.kind === 'slot_change_not_allowed' &&
          isAvailability(availability) &&
          availability !== 'allowed'
          ? availability
          : 'not_available',
      );
    } catch (err) {
      if (!isUncertainAnswer(err)) {
        this.attempt = null;
        this.error.set(err instanceof WebsiteError ? err.message : this.words().failed);
        return;
      }
      // The answer was lost or unclear: read the booking's current time to see what really happened.
      const current = await this.readQuote(orderId).catch(() => null);
      const startsAt = current?.current_starts_at;
      if (startsAt && Date.parse(startsAt) === Date.parse(slot.starts_at)) {
        this.attempt = null;
        this.rescheduled.emit(startsAt);
        return;
      }
      this.error.set(RESCHEDULE_UNCERTAIN_MESSAGE);
    } finally {
      this.acting.set(false);
    }
  }

  private async readQuote(orderId: string): Promise<RescheduleQuote> {
    const quote = await this.api.request<RescheduleQuote>(
      '/orders/' + encodeURIComponent(orderId) + this.words().quotePath,
    );
    if (
      quote?.order_id !== orderId ||
      !isAvailability(quote.availability) ||
      typeof quote.pincode !== 'string'
    )
      throw new WebsiteError('response');
    return quote;
  }
}
