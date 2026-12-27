import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import type { Expense, Group } from './types.ts';

// The app's modules import each other without extension and use the "@/i18n" alias, which only
// Metro understands. Texts don't matter here, so i18n is replaced by a stub.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/i18n') {
      const source = 'export const t = (key) => key; export const currentLanguage = () => "es"; export const intlLocale = () => "es-ES"; export const formatDate = String;';
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});

const { defaultSplit, potMovement, potSummary } = await import('./pot.ts');
const { balanceTotals } = await import('./balances.ts');
const { BackupError, buildBackup, parseBackup, planImport } = await import('./backup.ts');

const WEIGHTS = { a: 2, b: 1, c: 1 };
let nextId = 0;

function movement(kind: Expense['kind'], amount: number, paidBy: string, splitAmong: string[], extra: Partial<Expense> = {}): Expense {
  return { id: `e${nextId++}`, title: 'x', kind, amount, paidBy, splitAmong, date: '2026-12-01T12:00:00.000Z', ...extra };
}
const put = (who: string, amount: number) => movement('transfer', amount, who, ['pot']);
const take = (who: string, amount: number) => movement('transfer', amount, 'pot', [who]);
const spend = (amount: number, paidBy = 'pot', extra: Partial<Expense> = {}) =>
  movement('expense', amount, paidBy, ['a', 'b', 'c'], { splitMode: 'shares', splitValues: WEIGHTS, ...extra });

function group(...expenses: Expense[]): Group {
  return {
    id: 'g', name: 'Casa', type: 'pot', currency: 'EUR', categories: [], createdAt: '', expenses,
    members: [
      { id: 'a', name: 'A', defaultWeight: 2 },
      { id: 'b', name: 'B', defaultWeight: 1 },
      { id: 'c', name: 'C', defaultWeight: 1 },
      { id: 'pot', name: 'Cuenta común', isPot: true },
    ],
  };
}

function figures(g: Group) {
  const s = potSummary(g);
  return { left: s.left, people: s.people.map((p) => [p.member.id, p.contributed, p.spent, p.left]) };
}

test('an empty account has nothing left', () => {
  assert.deepEqual(figures(group()), { left: 0, people: [['a', 0, 0, 0], ['b', 0, 0, 0], ['c', 0, 0, 0]] });
});

test('contributions go in and expenses come out by shares', () => {
  assert.deepEqual(figures(group(put('a', 10000), put('b', 6000), put('c', 4000), spend(8000))), {
    left: 12000,
    people: [['a', 10000, 4000, 6000], ['b', 6000, 2000, 4000], ['c', 4000, 2000, 2000]],
  });
});

test('someone who put nothing in ends up owing money to the account', () => {
  const s = potSummary(group(put('a', 10000), spend(10000)));
  assert.equal(s.left, 0);
  assert.deepEqual(s.people.map((p) => p.left), [5000, -2500, -2500]);
});

test('an expense paid out of pocket counts as money put in and leaves the account alone', () => {
  assert.deepEqual(figures(group(put('a', 10000), spend(4000, 'b'))), {
    left: 10000,
    people: [['a', 10000, 2000, 8000], ['b', 4000, 1000, 3000], ['c', 0, 1000, -1000]],
  });
});

test('an expense paid partly by the account only takes that part out', () => {
  const s = potSummary(group(put('a', 10000), spend(4000, 'pot', { payers: { pot: 3000, b: 1000 } })));
  assert.equal(s.left, 7000);
  assert.equal(s.people[1].contributed, 1000);
});

test('a withdrawal takes money out and lowers what that person put in', () => {
  assert.deepEqual(figures(group(put('a', 10000), take('a', 3000))), {
    left: 7000,
    people: [['a', 7000, 0, 7000], ['b', 0, 0, 0], ['c', 0, 0, 0]],
  });
});

test('what people have left always adds up to the account, even with fractions of a cent', () => {
  const s = potSummary(group(put('a', 1000), spend(333), spend(101), spend(7)));
  assert.equal(s.left, 559);
  assert.equal(s.people.reduce((sum, p) => sum + p.left, 0), 559);
});

test('movements in and out of the account are told apart', () => {
  const g = group();
  assert.equal(potMovement(g, put('a', 1)), 'contribution');
  assert.equal(potMovement(g, take('a', 1)), 'withdrawal');
  assert.equal(potMovement(g, movement('transfer', 1, 'a', ['b'])), null);
  assert.equal(potMovement(g, spend(1)), null);
});

test('new expenses start with the default split', () => {
  const m = (id: string, defaultWeight?: number) => ({ id, name: id, defaultWeight });
  assert.deepEqual(defaultSplit([m('a', 2), m('b', 1)]), { mode: 'shares', splitAmong: ['a', 'b'] });
  assert.deepEqual(defaultSplit([m('a'), m('b', 1)]), { mode: 'equal', splitAmong: ['a', 'b'] });
  assert.deepEqual(defaultSplit([m('a', 1), m('b', 0)]), { mode: 'equal', splitAmong: ['a'] });
});

test('money in a shared account is not counted as money others owe me', () => {
  assert.deepEqual(balanceTotals([group(put('a', 10000))], { g: 'a' }), []);
});

test('a backup keeps the account and the default split', () => {
  const text = JSON.stringify(buildBackup(group(put('a', 10000), spend(8000))));
  let n = 0;
  const plan = planImport(parseBackup(text), () => `new-${n++}`);
  assert.equal(plan.type, 'pot');
  assert.deepEqual(plan.members.map((m) => [m.isPot, m.defaultWeight]), [[false, 2], [false, 1], [false, 1], [true, 1]]);
  assert.equal(potSummary({ ...group(), ...plan }).left, 2000);
});

test('a backup of a shared account without its account is refused', () => {
  const g = group();
  const text = JSON.stringify(buildBackup({ ...g, members: g.members.filter((m) => !m.isPot) }));
  assert.throws(() => parseBackup(text), BackupError);
});
