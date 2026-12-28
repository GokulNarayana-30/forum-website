import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CouponOffer } from '../core/models';
import { CouponOfferDialog, CouponQuestion, CouponUse } from './coupon-offer-dialog';

const offer: CouponOffer = {
  code: 'WELCOME100',
  saving_paise: 10000,
  price_before_paise: 99900,
  to_pay_paise: 89900,
};

/** jsdom draws dialogs without their methods. These do what a browser does: the close event comes a moment later. */
const methods = {
  showModal(this: HTMLDialogElement) {
    if (this.open) throw new DOMException('already open', 'InvalidStateError');
    this.setAttribute('open', '');
  },
  close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.removeAttribute('open');
    setTimeout(() => this.dispatchEvent(new Event('close')));
  },
};

describe('The coupon window (quick 261228-gca)', () => {
  let fixture: ComponentFixture<CouponOfferDialog>;
  let use: ReturnType<typeof vi.fn<CouponQuestion['use']>>;
  beforeAll(() => void Object.assign(HTMLDialogElement.prototype, methods));
  afterAll(() => {
    for (const name of Object.keys(methods))
      Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  });
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CouponOfferDialog] });
    fixture = TestBed.createComponent(CouponOfferDialog);
    use = vi.fn<CouponQuestion['use']>().mockResolvedValue('used');
  });
  afterEach(() => TestBed.resetTestingModule());

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  /** Opens the window; `answers` gets how it ended, once. */
  const open = async (question: Partial<CouponQuestion> = {}) => {
    const answers: string[] = [];
    void fixture.componentInstance
      .ask({ offer, useLabel: 'Use coupon', declineLabel: 'Go back', use, ...question })
      .then((choice) => answers.push(choice));
    await settle();
    return answers;
  };
  const dialog = () => fixture.nativeElement.querySelector('dialog') as HTMLDialogElement | null;
  /** What it says, without the picture. */
  const text = () => (dialog()?.textContent ?? '').replace('%', '').replace(/\s+/g, ' ').trim();
  const buttons = () => [...(dialog()?.querySelectorAll('button') ?? [])];
  const labels = () => buttons().map((button) => button.textContent?.trim());
  const press = async (label: string) => {
    buttons()
      .find((button) => button.textContent?.trim() === label)!
      .click();
    await settle();
  };
  const escape = async () => {
    const cancel = new Event('cancel', { cancelable: true });
    dialog()!.dispatchEvent(cancel);
    await settle();
    return cancel;
  };

  it('is not there until it is asked, and names the price with and without the coupon', async () => {
    await settle();
    expect(dialog()).toBeNull();
    const answers = await open();
    expect(dialog()!.open).toBe(true);
    expect(text()).toBe('Save ₹100 with WELCOME100 Pay ₹899 instead of ₹999. Use coupon Go back');
    const title = dialog()!.getAttribute('aria-labelledby')!;
    const body = dialog()!.getAttribute('aria-describedby')!;
    expect(dialog()!.querySelector(`#${title}`)?.textContent).toContain('Save ₹100');
    expect(dialog()!.querySelector(`#${body}`)?.textContent).toContain('instead of');
    expect(answers).toEqual([]);
    expect(use).not.toHaveBeenCalled();
  });

  it('keeps the paise of an amount that is not whole', async () => {
    await open({ offer: { ...offer, saving_paise: 4995, to_pay_paise: 94905 } });
    expect(text()).toContain('Save ₹49.95 with WELCOME100 Pay ₹949.05 instead of ₹999.');
  });

  it('adds the coupon only on the click, once, and then closes', async () => {
    let added!: (use: CouponUse) => void;
    use.mockReturnValue(new Promise((resolve) => (added = resolve)));
    const answers = await open();
    // A double click arrives before the button is drawn as switched off.
    buttons()[0].click();
    await press('Use coupon');
    expect(labels()).toEqual(['Please wait…', 'Go back']);
    expect(buttons().every((button) => button.disabled)).toBe(true);
    // Neither Escape nor the browser closing it ends a request that is on its way.
    expect((await escape()).defaultPrevented).toBe(true);
    dialog()!.close();
    await settle();
    expect(dialog()!.open).toBe(true);
    expect(answers).toEqual([]);
    added('used');
    await settle();
    expect(use).toHaveBeenCalledExactlyOnceWith(offer);
    expect(answers).toEqual(['used']);
    expect(dialog()).toBeNull();
  });

  it.each([
    ['the second button', () => press('Go back')],
    ['Escape', () => escape()],
    [
      'a browser that closes it without asking',
      async () => {
        dialog()!.close();
        await settle();
      },
    ],
  ])('%s is a no', async (_what, act) => {
    const answers = await open();
    await act();
    expect(answers).toEqual(['declined']);
    expect(dialog()).toBeNull();
    expect(use).not.toHaveBeenCalled();
  });

  it('is closed before it leaves the page: only then does the browser give the focus back', async () => {
    await open();
    const element = dialog()!;
    let onPage: boolean | undefined;
    vi.spyOn(element, 'close').mockImplementation(() => (onPage = element.isConnected));
    await press('Go back');
    expect(onPage).toBe(true);
  });

  it('shows the new offer when it changed meanwhile, and takes that one', async () => {
    const smaller = { ...offer, code: 'HEART50', saving_paise: 5000, to_pay_paise: 94900 };
    use.mockResolvedValueOnce({ offer: smaller, notice: 'The offer has changed.' });
    const answers = await open();
    await press('Use coupon');
    expect(text()).toContain('Save ₹50 with HEART50 Pay ₹949 instead of ₹999.');
    expect(dialog()!.querySelector('[role=status]')?.textContent).toBe('The offer has changed.');
    expect(answers).toEqual([]);
    await press('Use coupon');
    expect(use).toHaveBeenLastCalledWith(smaller);
    expect(answers).toEqual(['used']);
  });

  it('says so when the offer is gone; closing it then decides nothing', async () => {
    use.mockResolvedValue({ offer: null });
    const answers = await open();
    await press('Use coupon');
    expect(text()).toBe('This offer is no longer available Close');
    expect(dialog()!.hasAttribute('aria-describedby')).toBe(false);
    await press('Close');
    expect(answers).toEqual(['closed']);
  });

  it('a failed request leaves the offer there to try again', async () => {
    use.mockRejectedValueOnce(new Error('offline'));
    const answers = await open();
    await press('Use coupon');
    expect(text()).toContain('Couldn’t apply this coupon. Try again.');
    expect(labels()).toEqual(['Use coupon', 'Go back']);
    let answer!: (use: CouponUse) => void;
    use.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await press('Use coupon');
    // The note of the last try goes, so that the same words are read out again when it fails again.
    expect(dialog()!.querySelector('[role=status]')).toBeNull();
    answer('used');
    await settle();
    expect(answers).toEqual(['used']);
  });

  it('ends by itself when the booking no longer needs it, but waits for an answer on its way', async () => {
    const answers = await open();
    fixture.componentInstance.end();
    await settle();
    expect(answers).toEqual(['closed']);
    expect(dialog()).toBeNull();

    for (const [result, choice] of [
      ['used', 'used'],
      [{ offer, notice: 'Still checking.' }, 'closed'],
    ] as const) {
      let answer!: (use: CouponUse) => void;
      use.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const later = await open();
      await press('Use coupon');
      fixture.componentInstance.end();
      await settle();
      expect(later).toEqual([]);
      answer(result);
      await settle();
      expect(later).toEqual([choice]);
    }

    // The next question starts afresh.
    use.mockResolvedValue({ offer, notice: 'Still checking.' });
    const next = await open();
    await press('Use coupon');
    expect(text()).toContain('Still checking.');
    expect(next).toEqual([]);
  });

  it('a new question takes the place of the old one, in an open window', async () => {
    const first = await open();
    const second = await open({ declineLabel: 'Not now' });
    expect(first).toEqual(['closed']);
    expect(second).toEqual([]);
    expect(dialog()!.open).toBe(true);
    expect(labels()).toEqual(['Use coupon', 'Not now']);
  });

  it('an answer to the old question never counts for the new one', async () => {
    let answer!: (use: CouponUse) => void;
    use.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = await open();
    await press('Use coupon');
    const second = await open({ declineLabel: 'Not now' });
    answer('used');
    await settle();
    expect(first).toEqual(['closed']);
    expect(second).toEqual([]);
    expect(labels()).toEqual(['Use coupon', 'Not now']);
  });

  it('also works in a browser that knows no dialog methods', async () => {
    const { showModal, close } = HTMLDialogElement.prototype;
    Object.assign(HTMLDialogElement.prototype, { showModal: undefined, close: undefined });
    try {
      const answers = await open();
      expect(dialog()!.open).toBe(true);
      await press('Go back');
      expect(answers).toEqual(['declined']);
      expect(dialog()).toBeNull();
    } finally {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    }
  });

  it('leaves nobody waiting when the page goes away, also in the middle of a request', async () => {
    use.mockReturnValue(new Promise(() => undefined));
    const answers = await open();
    await press('Use coupon');
    fixture.destroy();
    await new Promise((resolve) => setTimeout(resolve));
    expect(answers).toEqual(['closed']);
  });
});
