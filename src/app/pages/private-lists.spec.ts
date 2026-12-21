import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { WebsiteApi, WebsiteError } from '../core/api';
import { Config } from '../core/models';
import { WebsiteStore } from '../core/store';
import { Journey } from './journey';

/**
 * Audit 2026-12-20, C3: opening My bookings or Reports while another action is running must end in a loaded,
 * empty or failed list. It used to ask for nothing and say "Loading your reports…" for ever.
 */
describe('My bookings and Reports opened during another action (C3)', () => {
  const reports = [
    { id: 'rep-a', patient_first_name: 'Asha', test_name: 'CBC', status: 'ready', version: 1 },
  ];
  const orders = [
    {
      id: 'order-a',
      booking_ref: 'FL-EXAMPLE',
      status: 'confirmed',
      total_paise: 15000,
      patients: [],
    },
  ];
  let request: ReturnType<typeof vi.fn>;
  let signedIn: ReturnType<typeof signal<boolean>>;
  let route: BehaviorSubject<{ view: string }>;
  let store: WebsiteStore;
  let fixture: ComponentFixture<Journey>;

  beforeEach(() => {
    sessionStorage.clear();
    route = new BehaviorSubject({ view: 'tests' });
    signedIn = signal(true);
    request = vi.fn();
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: route, queryParamMap: of(convertToParamMap({})) },
        },
        {
          provide: WebsiteApi,
          useValue: {
            config: signal<Config>({
              mode: 'live',
              apiBaseUrl: 'https://api.example.invalid/v1',
              supabaseUrl: 'https://auth.example.invalid',
              publishableKey: 'sb_publishable_example',
            }),
            signedIn,
            request,
          },
        },
      ],
    });
    store = TestBed.inject(WebsiteStore);
    store.ready.set(true);
    fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
  });

  async function settle() {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r));
      TestBed.tick();
      fixture.detectChanges();
    }
  }
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const asked = (path: string) => request.mock.calls.filter((c) => c[0] === path).length;

  /** Starts an unrelated action (checkout, saving the profile) and opens [view] while it runs. */
  async function openDuringAction(view: 'reports' | 'bookings') {
    let finish!: (error?: Error) => void;
    const action = store.run(
      () => new Promise<void>((resolve, reject) => (finish = (e) => (e ? reject(e) : resolve()))),
    );
    route.next({ view });
    await settle();
    return async (error?: Error) => {
      finish(error);
      await action;
      await settle();
    };
  }

  it('Reports waits its turn, then loads once', async () => {
    request.mockResolvedValue(reports);
    const finish = await openDuringAction('reports');
    expect(asked('/reports')).toBe(0);
    expect(text()).toContain('Loading your reports…');
    await finish();
    expect(asked('/reports')).toBe(1);
    expect(text()).toContain('CBC');
    expect(store.busy()).toBe(false);
  });

  it('an empty answer says there are none, and a failed one offers Try again', async () => {
    request.mockResolvedValueOnce([]);
    await (
      await openDuringAction('reports')
    )();
    expect(text()).toContain('No reports to show yet.');

    route.next({ view: 'tests' });
    await settle();
    request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
    await (
      await openDuringAction('reports')
    )();
    expect(text()).toContain('We could not load your reports.');
    expect(text()).toContain('Try again');
  });

  it('My bookings waits as well, and never says "no bookings" before it knows', async () => {
    request.mockResolvedValue(orders);
    const finish = await openDuringAction('bookings');
    expect(asked('/orders')).toBe(0);
    expect(text()).toContain('Loading your bookings…');
    expect(text()).not.toContain('No bookings to show yet.');
    await finish();
    expect(asked('/orders')).toBe(1);
    expect(text()).toContain('FL-EXAMPLE');
  });

  it('a bookings list that could not load says so and can be tried again', async () => {
    request.mockRejectedValueOnce(new WebsiteError('network', 'Connection interrupted.'));
    route.next({ view: 'bookings' });
    await settle();
    expect(text()).toContain('We could not load your bookings.');
    expect(text()).not.toContain('No bookings to show yet.');
    request.mockResolvedValueOnce([]);
    const retry = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
    ).find((b) => b.textContent?.includes('Try again'));
    retry!.click();
    await settle();
    expect(text()).toContain('No bookings to show yet.');
  });

  it('what the earlier action said stays on screen while the list loads after it', async () => {
    request.mockResolvedValue(reports);
    const finish = await openDuringAction('reports');
    await finish(new WebsiteError('price_changed', 'Your total has changed.'));
    expect(asked('/reports')).toBe(1);
    expect(store.reportsState()).toBe('loaded');
    expect(store.error()).toBe('Your total has changed.');
  });

  it('both lists asked for during one action load, one after the other', async () => {
    request.mockImplementation(async (path: string) => (path === '/orders' ? orders : reports));
    const finish = await openDuringAction('reports');
    route.next({ view: 'bookings' });
    await settle();
    route.next({ view: 'reports' });
    await settle();
    await finish();
    expect(asked('/reports')).toBe(1);
    expect(asked('/orders')).toBe(1);
    expect(store.reports()).toHaveLength(1);
    expect(store.orders()).toHaveLength(1);
  });

  it('a waiting list is forgotten when the session ends first', async () => {
    const finish = await openDuringAction('reports');
    signedIn.set(false);
    await settle();
    await finish();
    expect(request).not.toHaveBeenCalled();
    expect(store.reportsState()).toBe('idle');
    expect(store.error()).toBe('');
  });
});
