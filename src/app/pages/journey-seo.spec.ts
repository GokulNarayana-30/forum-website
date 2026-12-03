import { TestBed } from '@angular/core/testing';
import { Meta } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { Detail, Item, detailMetaDescription, money } from '../core/models';
import { Journey } from './journey';

const item = (extra: Partial<Item> = {}): Item =>
  ({
    id: 'tst-hba1c',
    name: 'HbA1c',
    kind: 'test',
    category_ids: ['cat-diabetes'],
    mrp_paise: 49900,
    ...extra,
  }) as Item;
const detail = (description: string | null, extra: Partial<Item> = {}): Detail => ({
  item: item(extra),
  description,
  preparation: [],
  parameters: [],
  inclusions: [],
  faqs: [],
});

function render(data: Record<string, unknown>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: {
          data: of(data),
          queryParamMap: of(new Map()),
          snapshot: { paramMap: convertToParamMap({ id: 'tst-hba1c' }) },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Journey);
  fixture.detectChanges();
  const meta = TestBed.inject(Meta);
  return {
    robots: meta.getTag("name='robots'")?.content,
    description: meta.getTag("name='description'")?.content,
  };
}

describe('detailMetaDescription', () => {
  it('uses the trimmed catalogue description', () => {
    expect(detailMetaDescription(detail('  Measures average blood sugar.  '))).toBe(
      'Measures average blood sugar.',
    );
  });
  it('falls back to a booking sentence with the name and price', () => {
    const text = detailMetaDescription(detail(null));
    expect(text).toBe(
      `Book HbA1c with home sample collection from Forum Labs, Forum Hospital. Price ${money(49900)}.`,
    );
  });
  it('uses the offer price and treats a blank description as missing', () => {
    const text = detailMetaDescription(detail('   ', { offer_price_paise: 39900 }));
    expect(text).toContain('HbA1c');
    expect(text).toContain(money(39900));
    expect(text).not.toContain(money(49900));
  });
});

describe('Journey search engine tags', () => {
  afterEach(() => {
    for (const tag of ["name='robots'", "name='description'"])
      document.head.querySelector(`meta[${tag}]`)?.remove();
    TestBed.resetTestingModule();
  });

  it.each(['tests', 'detail', 'help', 'privacy', 'terms', 'delete-account'])(
    'lets search engines index the public %s page',
    (view) => {
      expect(render({ view }).robots).toBe('index,follow');
    },
  );

  it.each([
    'cart',
    'checkout',
    'bookings',
    'reports',
    'account',
    'sign-in',
    'callback',
    'confirmation',
    'not-found',
  ])('keeps the %s page out of search engines', (view) => {
    expect(render({ view }).robots).toBe('noindex,nofollow');
  });

  it('describes a test page with its catalogue description', () => {
    const d = detail('Measures average blood sugar over three months.');
    expect(render({ view: 'detail', detail: d }).description).toBe(
      'Measures average blood sugar over three months.',
    );
  });

  it('describes a test page without a description with its name and price', () => {
    expect(render({ view: 'detail', detail: detail(null) }).description).toBe(
      detailMetaDescription(detail(null)),
    );
  });
});
