import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { routes } from '../app.routes';
import { Journey } from './journey';

describe('Delete account page (Play Console deletion link)', () => {
  it('has a public route', () => {
    const route = routes.find((r) => r.path === 'delete-account');
    expect(route?.data?.['view']).toBe('delete-account');
    expect(route?.canActivate).toBeUndefined();
  });

  it('explains both the in-app and the no-app way to delete', () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { data: of({ view: 'delete-account' }), queryParamMap: of(new Map()) },
        },
      ],
    });
    const fixture = TestBed.createComponent(Journey);
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Delete your Forum Labs account');
    expect(text).toContain('Privacy and consents');
    expect(text).toContain('support@forumlabs.in');
    expect(text).toContain('within 30 days');
  });
});
