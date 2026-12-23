import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { WebsiteApi } from '../core/api';
import { CHECKOUT_STEP, Config, Snapshot } from '../core/models';
import { WebsiteStore } from '../core/store';
import { Journey } from './journey';

/** Audit 2026-12-23: what the server says about the cart reaches the checkout page, in words that help. */
describe('The checkout page and what the server says about the cart', () => {
  let request: ReturnType<typeof vi.fn>;
  let store: WebsiteStore;
  let fixture: ComponentFixture<Journey>;

  const cart: Snapshot = {
    cart: {
      id: 'cart-a',
      lines: [
        {
          id: 'line-cbc',
          item_id: 'tst-cbc',
          item_name: 'CBC',
          person_id: 'me',
          price_paise: 10000,
          mrp_paise: 10000,
          kind: 'test',
        },
      ],
    },
    people: [
      { id: 'me', relation: 'self', name: 'Ravi', date_of_birth: '1990-01-01', gender: 'male' },
    ],
  };

  async function open(snapshot: Snapshot, step: number = CHECKOUT_STEP.people) {
    request = vi.fn(async (path: string) => (path.startsWith('/cart/') ? snapshot : null));
    TestBed.configureTestingModule({
      imports: [Journey],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'checkout' }), queryParamMap: of(convertToParamMap({})) },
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
            signedIn: signal(true),
            request,
          },
        },
      ],
    });
    store = TestBed.inject(WebsiteStore);
    store.ready.set(true);
    store.lines.set(snapshot.cart.lines);
    store.step.set(step);
    fixture = TestBed.createComponent(Journey);
    await settle();
  }
  async function settle() {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r));
      TestBed.tick();
      fixture.detectChanges();
    }
  }
  const page = () => fixture.nativeElement as HTMLElement;
  const notices = () =>
    [...page().querySelectorAll('.inline-error, .notice-box')].map((p) =>
      (p.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
  afterEach(() => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('a customer without details is sent to add them', async () => {
    await open({ ...cart, people: [{ id: 'me', relation: 'self', name: null, gender: null }] });
    expect(notices()).toEqual([
      'Add your name, date of birth and gender before you book. Add details',
    ]);
    expect(page().querySelector('.inline-error a')?.getAttribute('href')).toBe('/account');
  });

  /** What the page brings into view; the message at the top belongs to the app around it. */
  function watchView(): string[] {
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push((this.textContent ?? '').replace(/\s+/g, ' ').trim());
    };
    return shown;
  }
  const press = async (label: string) => {
    [...page().querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes(label))!
      .click();
    await settle();
  };

  it('Continue without the details brings the reason into view, every time', async () => {
    const shown = watchView();
    await open({ ...cart, people: [{ id: 'me', relation: 'self', name: null, gender: null }] });
    await press('Continue');
    await press('Continue');
    expect(store.step()).toBe(CHECKOUT_STEP.people);
    const reason = 'Add your name, date of birth and gender before you book. Add details';
    expect(shown).toEqual([reason, reason]);
  });

  it('a refused coupon brings the message at the top into view', async () => {
    const shown = watchView();
    await open(cart, CHECKOUT_STEP.review);
    const top = document.body.appendChild(document.createElement('div'));
    top.className = 'feedback error';
    top.textContent = 'This coupon has expired.';
    request.mockResolvedValue({ kind: 'coupon_refused', reason: { kind: 'coupon_expired' } });
    await store.coupon('OLD');
    await settle();
    top.remove();
    expect(shown).toEqual(['This coupon has expired.']);
  });

  it('a test that a package already covers can be taken out right there', async () => {
    await open({
      ...cart,
      issues: [
        {
          kind: 'included_in_package',
          line_id: 'line-cbc',
          package_line_id: 'line-full',
          package_name: 'Full Body Checkup',
          test_name: 'CBC',
          person_id: 'me',
        },
      ],
    });
    expect(notices()).toEqual(['CBC is already part of Full Body Checkup for Ravi. Remove CBC']);
    expect(page().querySelector('.inline-error')).toBeNull();
    page().querySelector<HTMLButtonElement>('.notice-box button')!.click();
    await settle();
    expect(request).toHaveBeenCalledWith('/cart/lines/line-cbc', 'DELETE');
  });

  it('the two columns hold the form and the order summary, nothing else', async () => {
    await open(cart);
    // Each part takes a column in turn: a third one, even an invisible dialog, pushes the summary down.
    const parts = [...page().querySelector('.checkout-layout')!.children];
    expect(parts.map((part) => part.localName)).toEqual(['section', 'forum-summary']);
    expect(page().querySelector('forum-online-off-dialog')).not.toBeNull();
  });

  it('the fasting note opens on the time step, with the hours of the server', async () => {
    await open(
      {
        ...cart,
        preparation: {
          fasting_min_hours: 10,
          fasting_max_hours: 12,
          instructions: ['Drink only plain water.'],
        },
      },
      CHECKOUT_STEP.slot,
    );
    const note = page().querySelector('[role=dialog]')?.textContent;
    expect(note).toContain('Fast for 10–12 hours before your collection.');
    expect(note).toContain('Drink only plain water.');
    expect(page().querySelector('.fasting-reminder')?.textContent).toContain('10–12 hours');
  });
});
