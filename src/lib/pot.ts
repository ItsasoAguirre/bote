import { computeBalances, computeExactBalances, spentPerMember } from './balances';
import type { Expense, Group, Member, SplitMode } from './types';

/**
 * Shared account groups (type `pot`) reuse the expense model. The account is one more member,
 * marked with `isPot`:
 * - a contribution is a `transfer` from a person to the account;
 * - a withdrawal is a `transfer` from the account to a person;
 * - an expense is paid by the account, or by someone out of pocket (which then counts as money
 *   they put in), and is split among people, never the account.
 * So a person's balance is what they have left, and the account's balance, with the opposite
 * sign, is the money in it.
 */

export function potOf(group: Pick<Group, 'type' | 'members'>): Member | undefined {
  return group.type === 'pot' ? group.members.find((m) => m.isPot) : undefined;
}

/** The members who are people: everyone except the shared account. */
export function people(group: Pick<Group, 'members'>): Member[] {
  return group.members.filter((m) => !m.isPot);
}

export type PotMovement = 'contribution' | 'withdrawal';

export const POT_EMOJIS: Record<PotMovement, string> = { contribution: '📥', withdrawal: '📤' };

/** Whether a movement puts money into the account or takes it out. Null for anything else. */
export function potMovement(group: Group, e: Pick<Expense, 'kind' | 'paidBy' | 'splitAmong'>): PotMovement | null {
  const pot = potOf(group);
  if (!pot || e.kind !== 'transfer') return null;
  if (e.splitAmong[0] === pot.id) return 'contribution';
  return e.paidBy === pot.id ? 'withdrawal' : null;
}

export const defaultWeight = (m: Member): number => m.defaultWeight ?? 1;

/** How new expenses start: by shares, or equally when everyone counts the same. */
export function defaultSplit(members: Member[]): { mode: SplitMode; splitAmong: string[] } {
  const included = members.filter((m) => defaultWeight(m) > 0);
  const even = included.every((m) => defaultWeight(m) === defaultWeight(included[0]));
  return { mode: even ? 'equal' : 'shares', splitAmong: included.map((m) => m.id) };
}

export type PotPerson = {
  member: Member;
  /** Put into the account or paid out of pocket, minus what they took out. */
  contributed: number;
  /** Their part of the expenses. It can have fractions of a cent. */
  spent: number;
  /** What is left of their money. Negative: they have to put more in. */
  left: number;
};

export type PotSummary = {
  /** Money in the account now. */
  left: number;
  people: PotPerson[];
};

export function potSummary(group: Group): PotSummary {
  const balances = computeBalances(group);
  const exact = computeExactBalances(group);
  const spent = spentPerMember(group);
  const pot = potOf(group);
  return {
    // `0 - x` rather than `-x`: avoids -0, which would print as "-0,00 €".
    left: pot ? 0 - (balances[pot.id] ?? 0) : 0,
    people: people(group).map((member) => ({
      member,
      contributed: Math.round((exact[member.id] ?? 0) + (spent[member.id] ?? 0)),
      spent: spent[member.id] ?? 0,
      left: balances[member.id] ?? 0,
    })),
  };
}
