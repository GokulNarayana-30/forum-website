import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WebsiteStore } from '../core/store';
import { YourEmailDialog } from './your-email-dialog';

@Component({
  imports: [YourEmailDialog],
  template: `<forum-your-email-dialog [open]="open()" />`,
})
class Host {
  readonly open = signal(true);
}

describe('What is your email? (quick 261219-r4v)', () => {
  let store: {
    saveEmail: ReturnType<typeof vi.fn>;
    signOut: ReturnType<typeof vi.fn>;
    busy: ReturnType<typeof signal<boolean>>;
  };
  beforeEach(() => {
    store = { saveEmail: vi.fn(), signOut: vi.fn(), busy: signal(false) };
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: WebsiteStore, useValue: store }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  async function render() {
    const fixture = TestBed.createComponent(Host);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const input = () => root.querySelector('input[name="yourEmail"]') as HTMLInputElement;
    const type = async (value: string) => {
      input().value = value;
      input().dispatchEvent(new Event('input'));
      await settle();
    };
    const button = (text: string) => {
      const found = Array.from(root.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === text,
      );
      if (!found) throw new Error('Missing button: ' + text);
      return found;
    };
    return { fixture, root, input, type, button, settle };
  }

  it('asks on top of the page, says what the email is for, and offers no Skip', async () => {
    const { root, input } = await render();
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(root.querySelector('#your-email-title')?.textContent).toBe('What is your email?');
    expect(root.textContent).toContain('booking updates, bills and reports');
    expect(root.textContent).toContain('check the spelling');
    expect(input().type).toBe('email');
    expect(input().getAttribute('autocomplete')).toBe('email');
    expect(input().getAttribute('maxlength')).toBe('254');
    expect(root.textContent).not.toContain('Skip');
    expect(root.textContent).not.toContain('code');
  });

  it('saves what was typed; the page closes it once the profile has the email', async () => {
    const { fixture, root, type, button, settle } = await render();
    store.saveEmail.mockImplementation(async () => {
      fixture.componentInstance.open.set(false);
      return 'saved';
    });
    await type('me@example.test');
    button('Save and continue').click();
    await settle();
    expect(store.saveEmail).toHaveBeenCalledWith('me@example.test');
    expect(root.querySelector('dialog')).toBeNull();
    // Nothing typed is left for the next customer on the same computer.
    fixture.componentInstance.open.set(true);
    await settle();
    expect((root.querySelector('input[name="yourEmail"]') as HTMLInputElement).value).toBe('');
  });

  it('shows a refused email inline, and typing clears it', async () => {
    store.saveEmail.mockResolvedValue('invalid');
    const { root, input, type, button, settle } = await render();
    await type('nope');
    button('Save and continue').click();
    await settle();
    const error = root.querySelector('#your-email-error') as HTMLElement;
    expect(error.textContent).toContain('Enter a valid email address.');
    expect(error.getAttribute('role')).toBe('alert');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toBe('your-email-error');
    await type('nope2');
    expect(root.querySelector('#your-email-error')).toBeNull();
  });

  it('a failed save stays open, says so and can be tried again', async () => {
    store.saveEmail.mockResolvedValue('failed');
    const { root, type, button, settle } = await render();
    await type('me@example.test');
    button('Save and continue').click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t save your email');
    expect((root.querySelector('dialog') as HTMLDialogElement).open).toBe(true);
    expect(button('Save and continue').disabled).toBe(false);
  });

  it('Escape does not close it, and a forced close opens it again', async () => {
    const { root } = await render();
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.open).toBe(true);
  });

  it('Sign out is the other way out', async () => {
    const { button } = await render();
    button('Sign out').click();
    expect(store.signOut).toHaveBeenCalledTimes(1);
  });

  it('shows nothing while it is closed', async () => {
    const { fixture, root, settle } = await render();
    fixture.componentInstance.open.set(false);
    await settle();
    expect(root.querySelector('dialog')).toBeNull();
  });
});
