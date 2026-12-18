import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { WebsiteStore } from '../core/store';
import { Account } from './account';
import { AddressPicker, PickedLocation } from './address-picker';

function fakeStore() {
  return {
    signedIn: signal(true),
    busy: signal(false),
    preview: signal(false),
    canEdit: signal(true),
    error: signal(''),
    errorFields: signal<string[]>([]),
    profile: signal<{
      id?: string;
      name: string;
      date_of_birth: string;
      gender: string;
      phone: string;
      email: string | null;
      email_verified?: boolean;
      pending_email?: string | null;
      pending_email_expires_at?: string | null;
      pending_email_resend_at?: string | null;
    } | null>({
      id: 'owner-a',
      name: 'Sample customer',
      date_of_birth: '1990-01-01',
      gender: 'male',
      phone: '+919876543210',
      email: 'sample@example.invalid',
      email_verified: true,
    }),
    people: signal([
      { id: 'me', name: 'Sample customer', relation: 'self' },
      { id: 'family', name: 'Sample relative', relation: 'parent' },
    ]),
    addresses: signal<any[]>([]),
    saveProfile: vi.fn().mockResolvedValue(undefined),
    addFamily: vi.fn().mockResolvedValue(undefined),
    addAddress: vi.fn().mockResolvedValue(undefined),
    updateAddress: vi.fn().mockResolvedValue(undefined),
    deleteFamily: vi.fn().mockResolvedValue(true),
    deleteAddress: vi.fn().mockResolvedValue(true),
    notificationPreferences: vi
      .fn()
      .mockResolvedValue({ booking_updates: true, email_updates: true, reminders: true }),
    setNotificationPreference: vi.fn(),
    signOut: vi.fn(),
    verifyEmail: vi.fn(),
    resendEmailCode: vi.fn().mockResolvedValue('sent'),
    cancelPendingEmail: vi.fn().mockResolvedValue(true),
  };
}
describe('Customer account sections', () => {
  let store: ReturnType<typeof fakeStore>;
  beforeEach(() => {
    store = fakeStore();
    TestBed.configureTestingModule({
      imports: [Account],
      providers: [provideRouter([]), { provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());
  async function render() {
    const fixture = TestBed.createComponent(Account);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  function button(root: HTMLElement, text: string) {
    const found = Array.from(root.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(text),
    );
    if (!found) throw new Error('Missing button: ' + text);
    return found;
  }
  it('starts with a read-only profile and counts family without the account holder', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('form')).toBeNull();
    expect(root.querySelector('dd')?.textContent).toContain('Sample customer');
    expect(button(root, 'Family members').querySelector('small')?.textContent).toBe('1');
    button(root, 'Family members').click();
    fixture.detectChanges();
    expect(root.querySelector('.records')?.textContent).toContain('Sample relative');
    expect(root.querySelector('.records')?.textContent).not.toContain('Sample customer');
  });
  it('opens current details, saves through the existing store, and confirms success', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Edit details').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((root.querySelector('[name="name"]') as HTMLInputElement).value).toBe('Sample customer');
    button(root, 'Save details').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.saveProfile).toHaveBeenCalledWith(
      'Sample customer',
      '1990-01-01',
      'male',
      '', // the mobile changes only by code, never from the details form
      'sample@example.invalid',
    );
    expect(root.querySelector('form')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain('have been saved');
  });
  it('says what is missing instead of silently refusing to save (mobile browsers)', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Edit details').click();
    fixture.detectChanges();
    await fixture.whenStable();
    const name = root.querySelector('[name="name"]') as HTMLInputElement;
    name.value = '';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button(root, 'Save details').disabled).toBe(false);
    button(root, 'Save details').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(store.saveProfile).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('your full name');
    expect(root.querySelector('[name="phone"]')).toBeNull();
  });
  it('keeps failed input open without showing success', async () => {
    store.saveProfile.mockImplementation(async () => {
      store.error.set('Connection interrupted.');
    });
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Edit details').click();
    fixture.detectChanges();
    await fixture.whenStable();
    button(root, 'Save details').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('form')).not.toBeNull();
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Connection interrupted.');
  });
  it('shows the address empty state and cancels additions without saving', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Saved addresses').click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Your doorstep, saved.');
    button(root, 'Add address').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button(root, 'Save address').disabled).toBe(true);
    button(root, 'Cancel').click();
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();
    expect(store.addAddress).not.toHaveBeenCalled();
  });
  describe('changing a saved address', () => {
    const SAVED = {
      id: 'addr-1',
      type: 'home',
      house: 'Flat 12',
      street: '4th Cross Road',
      area: 'Jayanagar',
      pincode: '560011',
      landmark: 'Near the park',
    };
    async function openEdit() {
      store.addresses.set([SAVED] as never);
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      button(root, 'Saved addresses').click();
      fixture.detectChanges();
      button(root, 'Edit').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return { fixture, root };
    }
    it('opens the saved address in the form and saves the change under the same id', async () => {
      const { fixture, root } = await openEdit();
      const field = (name: string) => root.querySelector(`[name="${name}"]`) as HTMLInputElement;
      expect(field('house').value).toBe('Flat 12');
      expect(field('pincode').value).toBe('560011');
      field('house').value = 'Flat 14';
      field('house').dispatchEvent(new Event('input'));
      fixture.detectChanges();
      await fixture.whenStable();
      button(root, 'Save changes').click();
      await fixture.whenStable();
      expect(store.updateAddress).toHaveBeenCalledWith(
        'addr-1',
        expect.objectContaining({ house: 'Flat 14', pincode: '560011' }),
      );
      expect(store.addAddress).not.toHaveBeenCalled();
    });
    it('adds a new address, not a change, after Add address follows an edit', async () => {
      const { fixture, root } = await openEdit();
      button(root, 'Cancel').click();
      fixture.detectChanges();
      button(root, '+ Add address').click();
      fixture.detectChanges();
      expect(button(root, 'Save address')).toBeDefined();
    });
  });
  describe('the address form with the map picker', () => {
    const PLACE: PickedLocation = {
      latitude: 12.925,
      longitude: 77.5938,
      street: '4th Cross Road',
      area: 'Jayanagar',
      pincode: '560011',
      landmark: 'Near the park',
      formatted_address: '4th Cross Road, Jayanagar, Bengaluru 560011',
      serviceable: true,
      collection_fee_paise: 0,
    };
    async function openAddressForm() {
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      button(root, 'Saved addresses').click();
      fixture.detectChanges();
      button(root, 'Add address').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const picker = fixture.debugElement.query(By.directive(AddressPicker));
      const field = (name: string) => root.querySelector(`[name="${name}"]`) as HTMLInputElement;
      const typeInto = async (name: string, value: string) => {
        field(name).value = value;
        field(name).dispatchEvent(new Event('input'));
        fixture.detectChanges();
        await fixture.whenStable();
      };
      const pick = async () => {
        (picker.componentInstance as AddressPicker).located.emit(PLACE);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      return { fixture, root, picker, field, typeInto, pick };
    }

    it('offers the picker above the fields, and fills street, area and pincode from a place', async () => {
      const { picker, field, pick } = await openAddressForm();
      expect(picker).not.toBeNull();
      await pick();
      expect(field('street').value).toBe('4th Cross Road');
      expect(field('area').value).toBe('Jayanagar');
      expect(field('pincode').value).toBe('560011');
      expect(field('landmark').value).toBe('Near the park');
      expect(field('house').value).toBe('');
    });

    it('saves the pin with the address, but only once the house or flat is typed', async () => {
      const { fixture, root, field, typeInto, pick } = await openAddressForm();
      await pick();
      expect(button(root, 'Save address').disabled).toBe(true);
      await typeInto('house', 'Flat 12');
      fixture.detectChanges();
      button(root, 'Save address').click();
      await fixture.whenStable();
      expect(store.addAddress).toHaveBeenCalledWith({
        type: 'home',
        house: 'Flat 12',
        street: '4th Cross Road',
        area: 'Jayanagar',
        pincode: '560011',
        landmark: 'Near the park',
        access_notes: '',
        latitude: 12.925,
        longitude: 77.5938,
      });
      expect(field('house')).toBeDefined();
    });

    it('drops the pin when the pincode is then edited by hand, so the two never disagree', async () => {
      const { fixture, root, typeInto, pick } = await openAddressForm();
      await pick();
      await typeInto('house', 'Flat 12');
      await typeInto('pincode', '560041');
      fixture.detectChanges();
      button(root, 'Save address').click();
      await fixture.whenStable();
      const saved = store.addAddress.mock.calls[0][0] as Record<string, unknown>;
      expect(saved['pincode']).toBe('560041');
      expect(saved).not.toHaveProperty('latitude');
      expect(saved).not.toHaveProperty('longitude');
    });

    it('still saves a typed address, without coordinates', async () => {
      const { fixture, root, typeInto } = await openAddressForm();
      await typeInto('house', 'Flat 12');
      await typeInto('street', 'MG Road');
      await typeInto('area', 'Indiranagar');
      await typeInto('pincode', '560038');
      fixture.detectChanges();
      button(root, 'Save address').click();
      await fixture.whenStable();
      const saved = store.addAddress.mock.calls[0][0] as Record<string, unknown>;
      expect(saved).toMatchObject({ street: 'MG Road', area: 'Indiranagar', pincode: '560038' });
      expect(saved).not.toHaveProperty('latitude');
    });

    it('needs a street, because the API requires one', async () => {
      const { fixture, root, typeInto } = await openAddressForm();
      await typeInto('house', 'Flat 12');
      await typeInto('area', 'Indiranagar');
      await typeInto('pincode', '560038');
      fixture.detectChanges();
      expect(button(root, 'Save address').disabled).toBe(true);
      expect(store.addAddress).not.toHaveBeenCalled();
    });
  });
  it('keeps sample mode read-only and removes an open form on sign-out', async () => {
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Edit details').click();
    fixture.detectChanges();
    store.signedIn.set(false);
    fixture.detectChanges();
    expect(root.textContent).toContain('Sign in to your account');
    store.preview.set(true);
    store.signedIn.set(true);
    fixture.detectChanges();
    expect(root.querySelector('form')).toBeNull();
    expect(root.textContent).not.toContain('Edit details');
    button(root, 'Family members').click();
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Add member');
  });

  it('confirms before removing a saved family member or address', async () => {
    store.addresses.set([
      {
        id: 'addr-1',
        type: 'home',
        house: '12',
        street: 'MG Road',
        area: 'Indiranagar',
        pincode: '560038',
      },
    ]);
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;

    button(root, 'Family members').click();
    fixture.detectChanges();
    button(root, 'Remove').click();
    fixture.detectChanges();
    button(root, 'Confirm remove').click();
    await fixture.whenStable();
    expect(store.deleteFamily).toHaveBeenCalledWith('family');

    button(root, 'Saved addresses').click();
    fixture.detectChanges();
    button(root, 'Remove').click();
    fixture.detectChanges();
    button(root, 'Confirm remove').click();
    await fixture.whenStable();
    expect(store.deleteAddress).toHaveBeenCalledWith('addr-1');
  });

  describe('Email in Edit details (quick 261201-nha)', () => {
    async function openEdit() {
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      button(root, 'Edit details').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return { fixture, root, email: root.querySelector('[name="email"]') as HTMLInputElement };
    }
    async function typeAndSave(
      fixture: { detectChanges(): void; whenStable(): Promise<unknown> },
      root: HTMLElement,
      email: HTMLInputElement,
      value: string,
    ) {
      email.value = value;
      email.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      button(root, 'Save details').click();
      await fixture.whenStable();
      fixture.detectChanges();
    }
    it('shows an optional Email input prefilled with the profile email', async () => {
      const { root, email } = await openEdit();
      expect(email).not.toBeNull();
      expect(email.type).toBe('email');
      expect(email.getAttribute('autocomplete')).toBe('email');
      expect(email.getAttribute('maxlength')).toBe('254');
      expect(email.required).toBe(false);
      expect(email.value).toBe('sample@example.invalid');
      expect(root.textContent).toContain('You can leave this empty.');
    });
    it('saves a changed email trimmed, and an emptied one as null', async () => {
      let { fixture, root, email } = await openEdit();
      await typeAndSave(fixture, root, email, '  new@example.test  ');
      expect(store.saveProfile).toHaveBeenLastCalledWith(
        'Sample customer',
        '1990-01-01',
        'male',
        '',
        'new@example.test',
      );
      fixture.destroy();
      ({ fixture, root, email } = await openEdit());
      await typeAndSave(fixture, root, email, '   ');
      expect(store.saveProfile).toHaveBeenLastCalledWith(
        'Sample customer',
        '1990-01-01',
        'male',
        '',
        null,
      );
    });
    it('shows an invalid email inline and sends nothing', async () => {
      const { fixture, root, email } = await openEdit();
      await typeAndSave(fixture, root, email, 'not-an-email');
      expect(store.saveProfile).not.toHaveBeenCalled();
      const error = root.querySelector('#profile-email-error') as HTMLElement;
      expect(error?.textContent).toContain('Enter a valid email address.');
      expect(error.getAttribute('role')).toBe('alert');
      expect(email.getAttribute('aria-invalid')).toBe('true');
      expect(email.getAttribute('aria-describedby')).toContain('profile-email-error');
      expect(root.querySelector('form')).not.toBeNull();
    });
    it('shows a server refusal of the email inline and keeps the form open', async () => {
      store.saveProfile.mockImplementation(async () => {
        store.error.set('Please check email and try again.');
        store.errorFields.set(['email']);
      });
      const { fixture, root, email } = await openEdit();
      await typeAndSave(fixture, root, email, 'taken@example.test');
      expect(store.saveProfile).toHaveBeenCalled();
      expect(root.querySelector('#profile-email-error')?.textContent).toContain(
        'Enter a valid email address.',
      );
      expect(email.getAttribute('aria-invalid')).toBe('true');
      expect(root.querySelector('form')).not.toBeNull();
      expect(root.querySelector('[role="status"]')).toBeNull();
      // The inline message says it all: no global banner as well (AUDIT-5e).
      expect(store.error()).toBe('');
      expect(store.errorFields()).toEqual([]);
    });
    it('cannot open while the profile is still loading, so it never saves an email it did not show (AUDIT-4)', async () => {
      store.profile.set(null);
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      const edit = button(root, 'Edit details');
      expect(edit.disabled).toBe(true);
      const account = fixture.componentInstance as unknown as {
        edit(): void;
        openEmail(): void;
        editing(): boolean;
      };
      account.edit();
      expect(account.editing()).toBe(false);
      account.openEmail();
      expect(account.editing()).toBe(false);
      fixture.detectChanges();
      expect(root.querySelector('form [name="email"]')).toBeNull();
      expect(store.saveProfile).not.toHaveBeenCalled();
    });
    it('an email that arrives after the form opened empty is kept, not wiped with null (AUDIT-4)', async () => {
      store.profile.set({ ...store.profile()!, email: null });
      const { fixture, root, email } = await openEdit();
      expect(email.value).toBe('');
      store.profile.set({ ...store.profile()!, email: 'late@example.test' });
      await typeAndSave(fixture, root, email, '');
      expect(store.saveProfile).toHaveBeenLastCalledWith(
        'Sample customer',
        '1990-01-01',
        'male',
        '',
        'late@example.test',
      );
    });
  });
  describe('Email verification (quick 261203-mv8)', () => {
    function emailRow(root: HTMLElement): HTMLElement {
      const dt = Array.from(root.querySelectorAll('dt')).find(
        (d) => d.textContent?.trim() === 'Email address',
      );
      if (!dt) throw new Error('Missing Email address row');
      return dt.parentElement as HTMLElement;
    }
    const later = '2099-12-03T10:15:00Z';
    it('a verified email shows the Verified badge and no code link', async () => {
      const fixture = await render();
      const row = emailRow(fixture.nativeElement);
      expect(row.textContent).toContain('sample@example.invalid');
      expect(row.querySelector('.badge.verified')?.textContent).toContain('Verified');
      expect(row.querySelector('button')).toBeNull();
      expect(fixture.nativeElement.querySelector('forum-email-verify-panel')).toBeNull();
    });
    it('a saved unverified email offers Verify with a code, which sends a code and opens the panel', async () => {
      store.profile.set({ ...store.profile()!, email_verified: false });
      store.resendEmailCode.mockImplementation(async () => {
        store.profile.set({
          ...store.profile()!,
          pending_email: 'sample@example.invalid',
          pending_email_expires_at: later,
        });
        return 'sent';
      });
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      const row = emailRow(root);
      expect(row.querySelector('.badge.verified')).toBeNull();
      const link = Array.from(row.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Verify with a code'),
      ) as HTMLButtonElement;
      expect(link).toBeTruthy();
      expect(link.classList).toContain('link-button');
      link.click();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(store.resendEmailCode).toHaveBeenCalledTimes(1);
      expect(root.querySelector('forum-email-verify-panel')).not.toBeNull();
      expect(root.textContent).toContain('We sent a 6-digit code to sample@example.invalid.');
    });
    describe('the Verify your email prompt (quick 261217-s9v)', () => {
      const ASK = 'Verify your email to get booking updates by email.';
      function sendsCode() {
        store.profile.set({ ...store.profile()!, email_verified: false });
        store.resendEmailCode.mockImplementation(async () => {
          store.profile.set({
            ...store.profile()!,
            pending_email: 'sample@example.invalid',
            pending_email_expires_at: later,
          });
          return 'sent';
        });
      }
      const promptButton = (root: HTMLElement) =>
        root.querySelector<HTMLButtonElement>('forum-email-verify-prompt button');
      async function settle(fixture: Awaited<ReturnType<typeof render>>) {
        await fixture.whenStable();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      }
      it('starts the code once, opens and focuses the code panel, and goes away', async () => {
        sendsCode();
        const fixture = await render();
        const root: HTMLElement = fixture.nativeElement;
        expect(root.textContent).toContain(ASK);
        promptButton(root)!.click();
        await settle(fixture);
        expect(store.resendEmailCode).toHaveBeenCalledTimes(1);
        expect(root.querySelector('.verify-email forum-email-verify-panel')).not.toBeNull();
        expect(document.activeElement).toBe(root.querySelector('.verify-email'));
        expect(root.textContent).not.toContain(ASK);
      });
      it('from another section it goes to Personal details first', async () => {
        sendsCode();
        const fixture = await render();
        const root: HTMLElement = fixture.nativeElement;
        button(root, 'Family members').click();
        fixture.detectChanges();
        promptButton(root)!.click();
        await settle(fixture);
        expect(root.querySelector('#account-section-heading')?.textContent).toContain(
          'Personal details',
        );
        expect(root.querySelector('forum-email-verify-panel')).not.toBeNull();
        expect(store.resendEmailCode).toHaveBeenCalledTimes(1);
      });
      it('a code that could not be sent shows the message in the email row, not the prompt', async () => {
        store.profile.set({ ...store.profile()!, email_verified: false });
        store.resendEmailCode.mockResolvedValue('unavailable');
        const fixture = await render();
        const root: HTMLElement = fixture.nativeElement;
        promptButton(root)!.click();
        await settle(fixture);
        expect(emailRow(root).textContent).toContain('We could not send a code right now.');
        expect(root.textContent).not.toContain(ASK);
      });
      it('is hidden while a form is open, for a verified email and for a pending address', async () => {
        const fixture = await render();
        const root: HTMLElement = fixture.nativeElement;
        expect(promptButton(root)).toBeNull(); // verified
        store.profile.set({ ...store.profile()!, email_verified: false });
        fixture.detectChanges();
        expect(promptButton(root)).not.toBeNull();
        button(root, 'Edit details').click();
        fixture.detectChanges();
        expect(promptButton(root)).toBeNull();
        button(root, 'Cancel').click();
        store.profile.set({ ...store.profile()!, pending_email: 'new@example.test' });
        fixture.detectChanges();
        expect(promptButton(root)).toBeNull();
      });
    });
    it('a pending address shows its own row with the panel under the current email', async () => {
      store.profile.set({
        ...store.profile()!,
        pending_email: 'new@example.test',
        pending_email_expires_at: later,
      });
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      const row = emailRow(root);
      expect(row.textContent).toContain('sample@example.invalid');
      expect(row.querySelector('.badge.verified')).not.toBeNull();
      const dts = Array.from(root.querySelectorAll('dt')).map((d) => d.textContent?.trim());
      const pendingIndex = dts.indexOf('New email waiting for a code');
      expect(pendingIndex).toBeGreaterThan(dts.indexOf('Email address'));
      const pendingRow = root.querySelectorAll('dt')[pendingIndex].parentElement as HTMLElement;
      expect(pendingRow.textContent).toContain('new@example.test');
      expect(pendingRow.querySelector('forum-email-verify-panel')).not.toBeNull();
      expect(
        Array.from(pendingRow.querySelectorAll('button')).some((b) =>
          b.textContent?.includes('Cancel this change'),
        ),
      ).toBe(true);
    });
    it('Edit details prefills the pending address', async () => {
      store.profile.set({
        ...store.profile()!,
        pending_email: 'new@example.test',
        pending_email_expires_at: later,
      });
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      button(root, 'Edit details').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect((root.querySelector('[name="email"]') as HTMLInputElement).value).toBe(
        'new@example.test',
      );
      expect(root.textContent).toContain(
        'You can leave this empty. We send a code to confirm a new email.',
      );
    });
    it('a saved change that waits for its code says to enter the code, without the address', async () => {
      store.saveProfile.mockImplementation(async () => {
        store.profile.set({
          ...store.profile()!,
          pending_email: 'new@example.test',
          pending_email_expires_at: later,
        });
      });
      const fixture = await render();
      const root: HTMLElement = fixture.nativeElement;
      button(root, 'Edit details').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const email = root.querySelector('[name="email"]') as HTMLInputElement;
      email.value = 'new@example.test';
      email.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      button(root, 'Save details').click();
      await fixture.whenStable();
      fixture.detectChanges();
      const status = root.querySelector('p[role="status"]')?.textContent ?? '';
      expect(status).toContain(
        'Your details have been saved. Enter the code we sent to confirm your email.',
      );
      expect(status).not.toContain('@');
    });
  });
  it('has a Notifications section whose Add email opens Edit details (quick 261201-nha)', async () => {
    store.profile.set({ ...store.profile()!, email: '' });
    const fixture = await render();
    const root: HTMLElement = fixture.nativeElement;
    button(root, 'Notifications').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('forum-notification-preferences')).not.toBeNull();
    expect(store.notificationPreferences).toHaveBeenCalled();
    expect(root.textContent).not.toContain('Edit details');
    expect(root.textContent).not.toContain('+ Add');
    button(root, 'Add email').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('forum-notification-preferences')).toBeNull();
    expect(root.querySelector('#account-section-heading')?.textContent).toContain(
      'Personal details',
    );
    expect(root.querySelector('form [name="email"]')).not.toBeNull();
  });
});
