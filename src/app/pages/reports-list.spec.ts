import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Report } from '../core/models';
import { WebsiteStore } from '../core/store';
import { ReportsList } from './reports-list';

const reportA: Report = {
  id: 'rep-a',
  patient_first_name: 'Asha',
  test_name: 'CBC',
  status: 'ready',
  version: 1,
};
const reportB: Report = {
  id: 'rep-b',
  patient_first_name: 'Ravi',
  test_name: 'LFT',
  status: 'revised',
  version: 2,
};

function fakeStore() {
  return {
    signedIn: signal(true),
    preview: signal(false),
    busy: signal(false),
    reports: signal<Report[]>([]),
    reportsState: signal<'idle' | 'loading' | 'loaded' | 'failed'>('loading'),
    documentLink: signal<unknown>(null),
    loadReports: vi.fn(),
    openReport: vi.fn(),
    viewDocument: vi.fn((event: Event) => event.preventDefault()),
  };
}

describe('Reports list (I3, I8, I9)', () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    TestBed.configureTestingModule({
      imports: [ReportsList],
      providers: [provideRouter([]), { provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function render() {
    const fixture = TestBed.createComponent(ReportsList);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('signed out: asks to sign in and comes back to /reports', async () => {
    store.signedIn.set(false);
    const root = await render();
    expect(root.textContent).toContain('Sign in to access your reports.');
    const link = root.querySelector('a[href^="/sign-in"]') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toContain('next=%2Freports');
  });

  it('while loading says so, never "No reports to show yet."', async () => {
    store.reportsState.set('loading');
    const root = await render();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Loading your reports…');
    expect(root.textContent).not.toContain('No reports to show yet.');
  });

  it('after a failure offers Try again', async () => {
    store.reportsState.set('failed');
    const root = await render();
    expect(root.textContent).toContain('We could not load your reports.');
    expect(root.textContent).not.toContain('No reports to show yet.');
    const retry = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Try again'),
    ) as HTMLButtonElement;
    expect(retry).toBeDefined();
    retry.click();
    expect(store.loadReports).toHaveBeenCalled();
  });

  it('after a successful empty answer shows the empty state', async () => {
    store.reportsState.set('loaded');
    const root = await render();
    expect(root.textContent).toContain('No reports to show yet.');
    expect(root.textContent).not.toContain('Loading your reports…');
  });

  it('shows View PDF only inside the card of the report and version the link was made for', async () => {
    store.reportsState.set('loaded');
    store.reports.set([reportA, reportB]);
    store.documentLink.set({
      url: 'https://files.example.invalid/b',
      expiresAt: Date.now() + 60000,
      reportId: 'rep-b',
      version: 2,
      patientFirstName: 'Ravi',
      testName: 'LFT',
    });
    const root = await render();
    const cards = Array.from(root.querySelectorAll('article'));
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).not.toContain('View PDF');
    expect(cards[1].textContent).toContain('View PDF');
    expect(cards[1].textContent).toContain('Secure link ready: LFT for Ravi.');
    const anchor = cards[1].querySelector('a') as HTMLAnchorElement;
    expect(anchor.getAttribute('href')).toBe('https://files.example.invalid/b');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    anchor.click();
    expect(store.viewDocument).toHaveBeenCalledWith(expect.any(Event), reportB);

    // The same report at another version shows no link.
    store.reports.set([reportA, { ...reportB, version: 3 }]);
    const fixture = TestBed.createComponent(ReportsList);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('View PDF');
  });

  it('shows two distinct report cards for the same patient when both module and uploaded PDF reports are released (N4)', async () => {
    const mixedA: Report = {
      id: 'rep-asha-lab',
      patient_first_name: 'Asha',
      test_name: 'CBC',
      status: 'ready',
      version: 1,
    };
    const mixedB: Report = {
      id: 'rep-asha-pdf',
      patient_first_name: 'Asha',
      test_name: 'Vitamin D',
      status: 'ready',
      version: 1,
    };
    store.reportsState.set('loaded');
    store.reports.set([mixedA, mixedB]);
    store.documentLink.set({
      url: 'https://files.example.invalid/vitd',
      expiresAt: Date.now() + 60000,
      reportId: 'rep-asha-pdf',
      version: 1,
      patientFirstName: 'Asha',
      testName: 'Vitamin D',
    });

    const root = await render();
    const cards = Array.from(root.querySelectorAll('article'));
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('CBC');
    expect(cards[0].textContent).toContain('Asha');
    expect(cards[0].textContent).not.toContain('View PDF');
    expect(cards[1].textContent).toContain('Vitamin D');
    expect(cards[1].textContent).toContain('Asha');
    expect(cards[1].textContent).toContain('View PDF');
  });
});
