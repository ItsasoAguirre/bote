import { expenseMembers, expensePayments, expenseShares, shareFractions } from './split';
import type { Group, Settlement } from './types';

/** Differences smaller than this (in cents) are floating-point noise, not money. */
const EPSILON = 1e-6;

/** A balance split into whole cents and the fraction of a cent left over (0 ≤ rest < 1). */
type ExactBalance = { whole: number; rest: number };

/**
 * Net balance per member, kept exact. Shares can be fractions of a cent (775 / 2), so instead
 * of adding decimals, the numerators are added as integers per denominator and only divided at
 * the end. The result doesn't depend on the order of the movements.
 */
function exactBalances(group: Group): Record<string, ExactBalance> {
  // numerators[denominator][memberId], all integers.
  const numerators = new Map<number, Record<string, number>>();
  const add = (denominator: number, id: string, n: number) => {
    const bucket = numerators.get(denominator) ?? {};
    bucket[id] = (bucket[id] ?? 0) + n;
    numerators.set(denominator, bucket);
  };
  const ids = group.members.map((m) => m.id);
  const known = new Set(ids);
  const see = (id: string) => {
    if (!known.has(id)) {
      known.add(id);
      ids.push(id);
    }
  };

  for (const e of group.expenses) {
    // An income is the mirror of an expense: whoever received it now holds money that
    // belongs to the others (they owe it), and each owner is owed their share.
    const sign = e.kind === 'income' ? -1 : 1;
    for (const [id, paid] of Object.entries(expensePayments(e))) {
      see(id);
      add(1, id, sign * paid);
    }
    const shares = shareFractions(e);
    for (const [id, n] of Object.entries(shares.numerators)) {
      see(id);
      add(shares.denominator, id, -sign * n);
    }
  }

  const result: Record<string, ExactBalance> = {};
  for (const id of ids) {
    let whole = 0;
    let rest = 0;
    for (const [denominator, bucket] of numerators) {
      const n = bucket[id] ?? 0;
      const quotient = Math.floor(n / denominator);
      whole += quotient;
      rest += (n - quotient * denominator) / denominator;
    }
    // `rest` adds a few small fractions (one per denominator): clean the noise and carry.
    rest = Math.round(rest / EPSILON) / Math.round(1 / EPSILON);
    const carry = Math.floor(rest + EPSILON / 2);
    result[id] = { whole: whole + carry, rest: Math.max(rest - carry, 0) };
  }
  return result;
}

/**
 * Net balance per member in cents, without rounding (it can have fractions of a cent).
 * Only to show the real calculation; what is owed is computeBalances.
 */
export function computeExactBalances(group: Group): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [id, b] of Object.entries(exactBalances(group))) result[id] = b.whole + b.rest;
  return result;
}

/**
 * Net balance per member in whole cents.
 * Positive: the group owes this member money. Negative: this member owes money.
 *
 * Shares are never rounded movement by movement. The exact balances are rounded here, once:
 * every balance is rounded down and the cents that are missing for them to add up to zero go
 * to the balances closest to the next cent (ties: the member listed first in the group).
 */
export function computeBalances(group: Group): Record<string, number> {
  const exact = Object.entries(exactBalances(group)).map(([id, b], index) => ({ id, index, ...b }));
  const balances: Record<string, number> = {};
  for (const b of exact) balances[b.id] = b.whole;

  let left = Math.round(exact.reduce((sum, b) => sum + b.rest, 0));
  const byRest = [...exact].sort((a, b) =>
    Math.abs(b.rest - a.rest) > EPSILON ? b.rest - a.rest : a.index - b.index,
  );
  for (const b of byRest) {
    if (left <= 0) break;
    balances[b.id] += 1;
    left--;
  }
  return balances;
}

/**
 * Minimal-ish list of transfers that brings every balance to zero (greedy matching).
 * Also used with the exact (fractional) amounts of a single movement in the PDF.
 */
export function computeSettlements(balances: Record<string, number>): Settlement[] {
  const debtors = Object.entries(balances)
    .filter(([, b]) => b < -EPSILON)
    .map(([id, b]) => ({ id, amount: -b }))
    .sort((a, b) => b.amount - a.amount);
  const creditors = Object.entries(balances)
    .filter(([, b]) => b > EPSILON)
    .map(([id, b]) => ({ id, amount: b }))
    .sort((a, b) => b.amount - a.amount);

  const result: Settlement[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i].amount, creditors[j].amount);
    if (amount > EPSILON) result.push({ from: debtors[i].id, to: creditors[j].id, amount });
    debtors[i].amount -= amount;
    creditors[j].amount -= amount;
    if (debtors[i].amount <= EPSILON) i++;
    if (creditors[j].amount <= EPSILON) j++;
  }
  return result;
}

/** Total real spending of the group (reimbursements and incomes excluded). */
export function totalSpent(group: Group): number {
  return group.expenses.filter((e) => e.kind === 'expense').reduce((sum, e) => sum + e.amount, 0);
}

/** What each member has consumed (their share of the expenses, reimbursements excluded). */
export function spentPerMember(group: Group): Record<string, number> {
  const spent: Record<string, number> = {};
  for (const m of group.members) spent[m.id] = 0;
  for (const e of group.expenses) {
    if (e.kind !== 'expense') continue;
    for (const [id, share] of Object.entries(expenseShares(e))) {
      spent[id] = (spent[id] ?? 0) + share;
    }
  }
  return spent;
}

/** Members referenced by any expense can't be removed without breaking the balances. */
export function memberIsUsed(group: Group, memberId: string): boolean {
  return [...group.expenses, ...(group.recurring ?? []).map((r) => ({ ...r, date: '' }))].some((e) =>
    expenseMembers(e).has(memberId),
  );
}


/** My balance in a group, or undefined if I haven't said who I am there. */
export function myBalance(group: Group, memberId: string | undefined): number | undefined {
  if (!memberId || !group.members.some((m) => m.id === memberId)) return undefined;
  return computeBalances(group)[memberId] ?? 0;
}

export type CurrencyTotals = { currency: string; owedToMe: number; iOwe: number };

/**
 * What I'm owed and what I owe across all my groups, one entry per currency
 * (amounts in different currencies are never added together). Shared accounts don't count: what
 * I have left there is my own money, not something others owe me.
 */
export function balanceTotals(groups: Group[], me: Record<string, string>): CurrencyTotals[] {
  const totals = new Map<string, CurrencyTotals>();
  for (const g of groups) {
    if (g.type === 'pot') continue;
    const b = myBalance(g, me[g.id]);
    if (b === undefined || b === 0) continue;
    const t = totals.get(g.currency) ?? { currency: g.currency, owedToMe: 0, iOwe: 0 };
    if (b > 0) t.owedToMe += b;
    else t.iOwe += -b;
    totals.set(g.currency, t);
  }
  return [...totals.values()];
}
