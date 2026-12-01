import { EMAIL_MAX, isValidEmail } from './email';

describe('Email rule (same as the API, quick 261201-nha)', () => {
  it('accepts a plain address and one of exactly EMAIL_MAX characters', () => {
    expect(EMAIL_MAX).toBe(254);
    expect(isValidEmail('a@b.co')).toBe(true);
    const longest = 'a'.repeat(EMAIL_MAX - '@b.co'.length) + '@b.co';
    expect(longest).toHaveLength(254);
    expect(isValidEmail(longest)).toBe(true);
  });
  it('refuses empty, spaced, malformed and over-long addresses', () => {
    for (const bad of [
      '',
      'a b@c.co',
      'a@b',
      'a@@b.co',
      'a@b@c.co',
      '@b.co',
      'a@',
      'a@.b.co',
      'a@b.co.',
      'a'.repeat(EMAIL_MAX + 1 - '@b.co'.length) + '@b.co',
    ]) {
      expect(isValidEmail(bad), bad).toBe(false);
    }
  });
});
