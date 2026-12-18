import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { EMAIL_MAX, isValidEmail } from '../core/email';
import { Address } from '../core/models';
import { WebsiteStore } from '../core/store';
import { AddressPicker, PickedLocation } from './address-picker';
import { EmailVerifyPanel, emailResendMessage } from './email-verify-panel';
import { EmailVerifyPrompt } from './email-verify-prompt';
import { NotificationPreferences } from './notification-preferences';
import { PhoneCode, displayMobile } from './phone-code';

type Section = 'profile' | 'family' | 'addresses' | 'notifications' | 'support';
/** Form field names as the visitor knows them, for the "Please add ..." message. */
const FIELD_NAMES: Record<string, string> = {
  name: 'your full name',
  dob: 'your date of birth',
  gender: 'your gender',
  familyName: 'their full name',
};
@Component({
  selector: 'forum-account',
  imports: [
    FormsModule,
    RouterLink,
    AddressPicker,
    PhoneCode,
    NotificationPreferences,
    EmailVerifyPanel,
    EmailVerifyPrompt,
  ],
  templateUrl: './account.html',
  styleUrl: './account.scss',
})
export class Account {
  protected readonly store = inject(WebsiteStore);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly section = signal<Section>('profile');
  protected readonly editing = signal(false);
  /** The verify-by-code step under the mobile number is open. */
  protected readonly verifyingMobile = signal(false);
  /** The code panel under a saved, not yet verified email is open (quick 261203-mv8). */
  protected readonly verifyingEmail = signal(false);
  /** Why the first code for a saved email could not be sent (never names the address). */
  protected readonly emailCodeError = signal('');
  /** The saved email, or null. */
  protected readonly savedEmail = computed(() => this.store.profile()?.email?.trim() || null);
  /** The address waiting for its code, or null. */
  protected readonly pendingEmail = computed(
    () => this.store.profile()?.pending_email?.trim() || null,
  );
  /** A pending address that differs from the saved one: a new email waiting for its code. */
  protected readonly newPendingEmail = computed(() => {
    const pending = this.pendingEmail();
    return pending && pending.toLowerCase() !== this.savedEmail()?.toLowerCase() ? pending : null;
  });
  /** The code panel under the saved email: opened by Verify with a code, or a code already sent. */
  protected readonly savedEmailPanel = computed(
    () =>
      !this.store.preview() &&
      !!this.savedEmail() &&
      !this.emailVerified() &&
      !this.newPendingEmail() &&
      (this.verifyingEmail() || !!this.pendingEmail()),
  );
  protected readonly emailVerified = computed(
    () => !!this.savedEmail() && this.store.profile()?.email_verified === true,
  );
  /** The saved address being changed, or null while a new one is added. */
  protected readonly editingAddressId = signal<string | null>(null);
  protected readonly saved = signal('');
  protected readonly saveError = signal('');
  /** The inline message under the Email field in Edit details. */
  protected readonly emailError = signal('');
  protected readonly emailMax = EMAIL_MAX;
  protected readonly family = computed(() =>
    this.store.people().filter((person) => person.relation !== 'self' && person.id !== 'me'),
  );
  protected readonly initials = computed(() =>
    (this.store.profile()?.name || 'Your account')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase(),
  );
  protected readonly sections: { id: Section; title: string; hint: string; icon: string }[] = [
    {
      id: 'profile',
      title: 'Personal details',
      hint: 'Your information for collections',
      icon: 'M20 21v-2a7 7 0 0 0-14 0v2M17 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    },
    {
      id: 'family',
      title: 'Family members',
      hint: 'People you book care for',
      icon: 'M16 21v-2a6 6 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M19 4a4 4 0 0 1 0 8M22 21v-2a6 6 0 0 0-4-5',
    },
    {
      id: 'addresses',
      title: 'Saved addresses',
      hint: 'Where we collect your samples',
      icon: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    },
    {
      id: 'notifications',
      title: 'Notifications',
      hint: 'Choose which messages you’d like to get from Forum Labs.',
      icon: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
    },
    {
      id: 'support',
      title: 'Privacy & help',
      hint: 'Information and support',
      icon: 'M12 22S3 18 3 10V4l9-3 9 3v6c0 8-9 12-9 12M8 11l3 3 5-6',
    },
  ];
  protected profileForm = { name: '', dob: '', gender: '', phone: '', email: '' };
  protected familyForm = this.emptyFamily();
  protected addressForm = this.emptyAddress();
  constructor() {
    effect(() => {
      if (!this.store.signedIn())
        untracked(() => {
          this.section.set('profile');
          this.editing.set(false);
          this.verifyingMobile.set(false);
          this.verifyingEmail.set(false);
          this.emailCodeError.set('');
          this.saved.set('');
          this.saveError.set('');
          this.emailError.set('');
          this.profileForm = { name: '', dob: '', gender: '', phone: '', email: '' };
          this.familyForm = this.emptyFamily();
          this.addressForm = this.emptyAddress();
          this.editingAddressId.set(null);
        });
    });
  }
  protected label(value?: string): string {
    if (!value) return 'Not added';
    return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
  }
  protected birthDate(value?: string): string {
    if (!value) return 'Not added';
    const [year, month, day] = value.split('-');
    return `${day} / ${month} / ${year}`;
  }
  protected select(section: Section): void {
    this.section.set(section);
    this.editing.set(false);
    this.verifyingEmail.set(false);
    this.emailCodeError.set('');
    this.saved.set('');
    this.saveError.set('');
    this.emailError.set('');
  }
  /** The trimmed profile email shown when Edit details opened ('' when none). */
  private emailAtOpen = '';
  protected edit(): void {
    if (!this.store.canEdit()) return;
    const profile = this.store.profile();
    // Personal details open only once the profile has loaded: the save replaces every field, so a
    // form opened on an empty profile could wipe an email it never showed (AUDIT-4).
    if (this.section() === 'profile' && !profile) return;
    // A pending address is what the customer last typed, so the field shows it (quick 261203-mv8).
    const shownEmail = profile?.pending_email?.trim() || profile?.email?.trim() || '';
    this.emailAtOpen = shownEmail;
    this.profileForm = {
      name: profile?.name ?? '',
      dob: profile?.date_of_birth ?? '',
      gender: profile?.gender ?? '',
      phone: profile?.phone ?? '',
      email: shownEmail,
    };
    this.verifyingEmail.set(false);
    this.emailCodeError.set('');
    this.familyForm = this.emptyFamily();
    this.addressForm = this.emptyAddress();
    this.editingAddressId.set(null);
    this.saved.set('');
    this.saveError.set('');
    this.emailError.set('');
    this.editing.set(true);
  }
  /** Add email in Notifications: opens Personal details in Edit details, with the Email field. */
  protected openEmail(): void {
    const profile = this.store.profile();
    if (!profile || !this.store.canEdit()) return;
    this.select('profile');
    // An email that only needs its code is confirmed from Personal details, not retyped.
    if (this.pendingEmail() || (this.savedEmail() && profile.email_verified !== true)) return;
    this.edit();
  }
  /** Verify with a code on a saved email: sends the first code, then shows the code panel. */
  protected async startEmailVerification(): Promise<void> {
    if (this.store.preview() || this.store.busy()) return;
    this.emailCodeError.set('');
    this.saved.set('');
    const result = await this.store.resendEmailCode();
    this.emailCodeError.set(emailResendMessage(result));
    this.verifyingEmail.set(true);
  }
  /** The Verify your email prompt: the same code flow, from any section, ending at the code field. */
  protected async verifyFromPrompt(): Promise<void> {
    if (this.store.preview() || this.store.busy()) return;
    if (this.section() !== 'profile') this.select('profile');
    await this.startEmailVerification();
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.verify-email')?.focus(),
      { injector: this.injector },
    );
  }
  /** The code panel confirmed the email. */
  protected emailConfirmed(): void {
    this.verifyingEmail.set(false);
    this.emailCodeError.set('');
    this.saved.set('Your email is confirmed.');
  }
  /** Change address on the code panel: Edit details, with the Email field. */
  protected changeEmailAddress(): void {
    this.verifyingEmail.set(false);
    this.edit();
  }
  /** The Email field changed: its old message no longer applies. */
  protected emailChanged(): void {
    this.emailError.set('');
  }
  /** Opens a saved address for changing. Its pin is not stored here, so the form starts without one. */
  protected editAddress(address: Address): void {
    this.addressForm = {
      ...this.emptyAddress(),
      type: address.type,
      house: address.house,
      street: address.street ?? '',
      area: address.area,
      pincode: address.pincode,
      landmark: address.landmark ?? '',
      access_notes: address.access_notes ?? '',
      latitude: address.latitude ?? null,
      longitude: address.longitude ?? null,
    };
    this.editingAddressId.set(address.id);
    this.saved.set('');
    this.saveError.set('');
    this.editing.set(true);
  }
  protected readonly confirmDeleteFamilyId = signal<string | null>(null);
  protected readonly confirmDeleteAddressId = signal<string | null>(null);

  protected async confirmRemoveFamily(id: string): Promise<void> {
    if (this.store.preview() || !this.store.canEdit()) return;
    this.confirmDeleteFamilyId.set(null);
    this.saveError.set('');
    this.saved.set('');
    const ok = await this.store.deleteFamily(id);
    if (!ok && this.store.error()) this.saveError.set(this.store.error());
    else if (ok) this.saved.set('Family member removed.');
  }

  protected async confirmRemoveAddress(id: string): Promise<void> {
    if (this.store.preview() || !this.store.canEdit()) return;
    this.confirmDeleteAddressId.set(null);
    this.saveError.set('');
    this.saved.set('');
    const ok = await this.store.deleteAddress(id);
    if (!ok && this.store.error()) this.saveError.set(this.store.error());
    else if (ok) this.saved.set('Address removed.');
  }
  /** The account's mobile, as shown: "+91 98765 43210", or "Not added". */
  protected mobileText(): string {
    const phone = this.store.profile()?.phone;
    return phone ? displayMobile(phone) : 'Not added';
  }
  protected async save(form: NgForm): Promise<void> {
    if (this.store.preview() || !this.store.canEdit()) return;
    if (!form.valid) {
      // Say what is missing instead of a silently disabled button.
      form.control.markAllAsTouched();
      const missing = Object.entries(form.controls)
        .filter(([, control]) => control.invalid)
        .map(([name]) => FIELD_NAMES[name] ?? 'a required field');
      this.saveError.set(`Please add ${[...new Set(missing)].join(', ')}.`);
      return;
    }
    this.saveError.set('');
    const section = this.section();
    if (section === 'profile') {
      const p = this.profileForm;
      const email = p.email.trim();
      this.emailError.set('');
      if (email && !isValidEmail(email)) {
        this.emailError.set('Enter a valid email address.');
        return;
      }
      // An empty field clears the email only when the form showed one; otherwise the current
      // profile email (which may have arrived after the form opened) is kept, never wiped.
      const sent = email || (this.emailAtOpen ? null : (this.store.profile()?.email ?? null));
      // The mobile is changed only by code (Verify), never saved from this form.
      await this.store.saveProfile(p.name, p.dob, p.gender, '', sent);
      const fields = this.store.errorFields();
      if (this.store.error() && fields.includes('email')) {
        this.emailError.set('Enter a valid email address.');
        // Only the email was refused: the inline message says it all, without the global banner.
        if (fields.every((field) => field === 'email')) {
          this.store.error.set('');
          this.store.errorFields.set([]);
          return;
        }
      }
    } else if (section === 'family') await this.store.addFamily(this.familyForm);
    else if (section === 'addresses') {
      // The pin's coordinates travel only as a pair, and only while the address still matches it.
      const { latitude, longitude, ...address } = this.addressForm;
      const body =
        latitude !== null && longitude !== null ? { ...address, latitude, longitude } : address;
      const id = this.editingAddressId();
      if (id) await this.store.updateAddress(id, body);
      else await this.store.addAddress(body);
    } else return;
    if (this.store.error()) this.saveError.set(this.store.error());
    else if (this.store.signedIn()) {
      this.editing.set(false);
      const after = this.store.profile();
      this.saved.set(
        section === 'profile'
          ? after?.pending_email
            ? after.pending_email_expires_at
              ? 'Your details have been saved. Enter the code we sent to confirm your email.'
              : 'Your details have been saved. Send a code to confirm your email.'
            : 'Your details have been saved.'
          : section === 'family'
            ? 'Family member added.'
            : this.editingAddressId()
              ? 'Address saved.'
              : 'Address added.',
      );
    }
  }
  /** Fills the address form from a place the customer found; house or flat stays theirs to type. */
  protected applyLocation(place: PickedLocation): void {
    const form = this.addressForm;
    form.street = place.street || form.street;
    form.area = place.area || form.area;
    form.pincode = place.pincode;
    if (place.landmark && !form.landmark) form.landmark = place.landmark;
    form.latitude = place.latitude;
    form.longitude = place.longitude;
  }
  /** A pincode typed by hand no longer matches the picked pin, so the pin's coordinates are dropped. */
  protected clearCoordinates(): void {
    this.addressForm.latitude = null;
    this.addressForm.longitude = null;
  }
  private emptyFamily() {
    return {
      name: '',
      relation: 'spouse',
      date_of_birth: '',
      gender: '',
      share_consent: false,
      guardian_confirmed: false,
    };
  }
  private emptyAddress() {
    return {
      type: 'home',
      house: '',
      street: '',
      area: '',
      pincode: '',
      landmark: '',
      access_notes: '',
      latitude: null as number | null,
      longitude: null as number | null,
    };
  }
}
