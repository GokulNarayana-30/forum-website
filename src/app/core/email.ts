/**
 * The email rule the API applies (apps/api/src/account/rules/profile-rules.ts, EMAIL_MAX and
 * isValidEmail). Keep the two in step. The website checks only to answer the customer quickly;
 * the API checks every write again.
 */

/** The longest email address the server accepts (maxEmailLength). */
export const EMAIL_MAX = 254;

/**
 * Whether [email] (already trimmed) is acceptable: at most EMAIL_MAX characters, no whitespace,
 * exactly one '@' with text on both sides, and a dot inside the part after the '@' (not first or
 * last).
 */
export function isValidEmail(email: string): boolean {
  if (email.length === 0 || email.length > EMAIL_MAX) return false;
  if (/\s/.test(email)) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts as [string, string];
  if (local.length === 0 || domain.length === 0) return false;
  return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}
