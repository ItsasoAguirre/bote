import { t } from '@/i18n';

import { splitEqually } from './money';
import type { Expense } from './types';

/**
 * Splits `cents` proportionally to whole-number weights, so the parts always add up exactly.
 * Uses the largest-remainder method; ties go to the member listed first.
 */
export function splitByWeights(cents: number, weights: [string, number][]): Record<string, number> {
  const positive = weights.filter(([, w]) => w > 0);
  const total = positive.reduce((sum, [, w]) => sum + w, 0);
  const result: Record<string, number> = {};
  if (total === 0) return result;

  const parts = positive.map(([id, w], index) => {
    const exact = (cents * w) / total;
    return { id, index, floor: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let left = cents - parts.reduce((sum, p) => sum + p.floor, 0);
  const byRemainder = [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const p of byRemainder) {
    result[p.id] = p.floor + (left > 0 ? 1 : 0);
    if (left > 0) left--;
  }
  return result;
}

/**
 * Each member's part of an expense as an exact fraction of a cent: `numerators[id] / denominator`.
 * 7,75 € between two is 775/2 = 387,5 cents each; nothing is rounded here.
 */
export type ShareFractions = { numerators: Record<string, number>; denominator: number };

export function shareFractions(e: Expense): ShareFractions {
  const mode = e.splitMode ?? 'equal';
  const numerators: Record<string, number> = {};
  if (mode === 'equal' || !e.splitValues) {
    for (const id of e.splitAmong) numerators[id] = e.amount;
    return { numerators, denominator: Math.max(Object.keys(numerators).length, 1) };
  }
  if (mode === 'amounts') {
    for (const id of e.splitAmong) {
      const cents = e.splitValues[id] ?? 0;
      if (cents > 0) numerators[id] = cents;
    }
    return { numerators, denominator: 1 };
  }
  let total = 0;
  for (const id of e.splitAmong) {
    const weight = e.splitValues[id] ?? 0;
    if (weight > 0) {
      numerators[id] = e.amount * weight;
      total += weight;
    }
  }
  return total > 0 ? { numerators, denominator: total } : { numerators: {}, denominator: 1 };
}

/**
 * What each member consumed from this expense, in cents and without rounding: it can have
 * fractions of a cent (387,5). Balances add these up exactly and round only once, at the end
 * (see computeBalances). To show them, formatMoney rounds; the PDF prints them in full.
 */
export function expenseShares(e: Expense): Record<string, number> {
  const { numerators, denominator } = shareFractions(e);
  const result: Record<string, number> = {};
  for (const [id, n] of Object.entries(numerators)) result[id] = n / denominator;
  return result;
}

/**
 * The same split in whole cents that add up exactly to `amount` (leftover cents go to the
 * first members). Only for turning a split into editable amounts in the form.
 */
export function expenseSharesInCents(e: Expense): Record<string, number> {
  const mode = e.splitMode ?? 'equal';
  if (mode === 'equal' || !e.splitValues) return splitEqually(e.amount, e.splitAmong);
  if (mode === 'amounts') {
    const result: Record<string, number> = {};
    for (const id of e.splitAmong) {
      const cents = e.splitValues[id] ?? 0;
      if (cents > 0) result[id] = cents;
    }
    return result;
  }
  return splitByWeights(
    e.amount,
    e.splitAmong.map((id) => [id, e.splitValues?.[id] ?? 0]),
  );
}

/** What each member paid for this expense, in cents. Always adds up to `amount`. */
export function expensePayments(e: Expense): Record<string, number> {
  if (e.payers && Object.keys(e.payers).length > 0) {
    const result: Record<string, number> = {};
    for (const [id, cents] of Object.entries(e.payers)) if (cents > 0) result[id] = cents;
    return result;
  }
  return { [e.paidBy]: e.amount };
}

/** Every member the expense refers to, as payer or participant. */
export function expenseMembers(e: Expense): Set<string> {
  return new Set([...Object.keys(expensePayments(e)), ...e.splitAmong]);
}

const sum = (values: Record<string, number>) => Object.values(values).reduce((s, v) => s + v, 0);

/** Why an expense can't be saved, or null if it's consistent. Mirrors the database checks. */
export function validateExpense(e: Omit<Expense, 'id'>): string | null {
  if (!(e.amount > 0)) return t('split.errors.noAmount');
  if (e.splitAmong.length === 0) return t('split.errors.noPeople');
  if (e.payers && Object.keys(e.payers).length > 0 && sum(e.payers) !== e.amount) {
    return t(e.kind === 'income' ? 'split.errors.receiversMismatch' : 'split.errors.payersMismatch');
  }
  const mode = e.splitMode ?? 'equal';
  if (mode === 'amounts' && sum(e.splitValues ?? {}) !== e.amount) {
    return t('split.errors.amountsMismatch');
  }
  if (mode === 'shares' && sum(e.splitValues ?? {}) <= 0) return t('split.errors.noShares');
  return null;
}
