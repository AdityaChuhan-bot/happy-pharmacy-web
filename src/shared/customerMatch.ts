import { normalizeIndianPhone } from './migrationLogic';
import type { Account } from './types';

export interface CustomerAutoMatch {
  customer: Account;
  matchedBy: 'PHONE' | 'NAME';
}

/**
 * Ranks active customers matching a free-text name, phone, or GSTIN query.
 * Exact and prefix matches are ordered ahead of substring matches.
 */
export function filterMatchingCustomers(
  customers: Account[],
  query: string,
  limit = 6,
): Account[] {
  const active = customers.filter((c) => c.account_type === 'CUSTOMER' && c.is_archived === 0);
  const trimmed = query.trim();
  if (!trimmed) {
    return [...active]
      .sort((a, b) => a.name.localeCompare(b.name, 'en-IN'))
      .slice(0, limit);
  }

  const qLower = trimmed.toLowerCase();
  const qDigits = trimmed.replace(/\D/g, '');
  const qNormPhone = normalizeIndianPhone(trimmed);

  const scored: Array<{ customer: Account; score: number }> = [];

  for (const customer of active) {
    const nameLower = customer.name.trim().toLowerCase();
    const rawPhoneDigits = customer.phone.replace(/\D/g, '');
    const normPhone = normalizeIndianPhone(customer.phone);
    const gstinLower = (customer.gstin || '').trim().toLowerCase();

    let score = Number.POSITIVE_INFINITY;

    if (qNormPhone.length === 10 && normPhone === qNormPhone) {
      score = Math.min(score, 0);
    }
    if (nameLower === qLower) {
      score = Math.min(score, 0);
    }
    if (nameLower.startsWith(qLower)) {
      score = Math.min(score, 1);
    }
    if (qDigits.length >= 3 && (normPhone.startsWith(qDigits) || rawPhoneDigits.startsWith(qDigits))) {
      score = Math.min(score, 1);
    }
    if (nameLower.includes(qLower)) {
      score = Math.min(score, 2);
    }
    if (
      qDigits.length >= 3 &&
      (normPhone.includes(qDigits) ||
        (qNormPhone.length >= 3 && normPhone.includes(qNormPhone)) ||
        rawPhoneDigits.includes(qDigits))
    ) {
      score = Math.min(score, 2);
    }
    if (gstinLower && gstinLower.includes(qLower)) {
      score = Math.min(score, 2);
    }

    if (Number.isFinite(score)) {
      scored.push({ customer, score });
    }
  }

  return scored
    .sort((a, b) => a.score - b.score || a.customer.name.localeCompare(b.customer.name, 'en-IN'))
    .slice(0, limit)
    .map((entry) => entry.customer);
}

/**
 * Finds an automatic existing-customer match:
 * - Strong match: exact 10-digit normalized Indian phone number.
 * - Optional exact name match (when `allowNameMatch` is true): unique exact
 *   case-insensitive full name match and no conflicting 10-digit phone typed.
 */
export function findAutoMatchCustomer(
  customers: Account[],
  input: { name?: string; phone?: string },
  options?: { allowNameMatch?: boolean },
): CustomerAutoMatch | null {
  const active = customers.filter((c) => c.account_type === 'CUSTOMER' && c.is_archived === 0);
  const normPhone = normalizeIndianPhone(input.phone);

  if (normPhone.length === 10) {
    const phoneMatch = active.find((c) => normalizeIndianPhone(c.phone) === normPhone);
    if (phoneMatch) {
      return { customer: phoneMatch, matchedBy: 'PHONE' };
    }
    // User explicitly typed a complete 10-digit phone that is not in the DB:
    // treat as a new customer rather than merging onto a homonymous name.
    return null;
  }

  if (options?.allowNameMatch) {
    const cleanName = String(input.name || '').trim().toLowerCase();
    if (cleanName.length >= 3) {
      const nameMatches = active.filter((c) => c.name.trim().toLowerCase() === cleanName);
      if (nameMatches.length === 1) {
        const candidate = nameMatches[0];
        const partialDigits = String(input.phone || '').replace(/\D/g, '');
        if (!partialDigits || normalizeIndianPhone(candidate.phone).includes(partialDigits)) {
          return { customer: candidate, matchedBy: 'NAME' };
        }
      }
    }
  }

  return null;
}
