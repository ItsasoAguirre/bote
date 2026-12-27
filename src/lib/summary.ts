import { currentLanguage, formatDate, t } from '@/i18n';

import { computeBalances, computeExactBalances, computeSettlements, totalSpent } from './balances';
import { findCategory, INCOME_CATEGORY, TRANSFER_CATEGORY } from './categories';
import { formatExactMoney, formatMoney } from './money';
import { people, POT_EMOJIS, potMovement, potOf, potSummary } from './pot';
import { expensePayments, expenseShares } from './split';
import { categoryTotals, groupInMonth, memberTotals, parseMonth, totalIncome } from './stats';
import type { Expense, Group } from './types';

/**
 * HTML for the group's PDF summary (printed with expo-print). Pure function, so it can be tested.
 * Everything typed by people (names, concepts) is escaped.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const day = (date: Date | string) => formatDate(date, { day: 'numeric', month: 'short', year: 'numeric' });
const long = (date: Date) => formatDate(date, { day: 'numeric', month: 'long', year: 'numeric' });

/** "Enero de 2026" for "2026-01", capitalized (some languages write months in lowercase). */
export function monthLabel(month: string): string {
  const label = formatDate(parseMonth(month), { month: 'long', year: 'numeric' });
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

/**
 * The whole group or, with `month` ("2026-01"), only that month: its totals, categories,
 * movements and what each member paid and consumed in it. How to settle up always uses the
 * whole group, because that is what is really owed today.
 */
export function buildSummaryHtml(fullGroup: Group, now = new Date(), month?: string): string {
  const group = month ? groupInMonth(fullGroup, month) : fullGroup;
  const e = escapeHtml;
  const money = (cents: number) => e(formatMoney(cents, group.currency));
  const nameOf = (id: string) => group.members.find((m) => m.id === id)?.name ?? '?';

  const spent = totalSpent(group);
  const income = totalIncome(group);
  const balances = computeBalances(group);
  // The real calculation: shares and balances before rounding, with fractions of a cent.
  const exactMoney = (cents: number) => e(formatExactMoney(cents, group.currency));
  const exactBalances = computeExactBalances(group);
  const isRounded = (id: string) => Math.abs((exactBalances[id] ?? 0) - (balances[id] ?? 0)) > 1e-6;
  const anyRounded = group.members.some((m) => isRounded(m.id));
  const settlements = computeSettlements(month ? computeBalances(fullGroup) : balances);
  const perMember = memberTotals(group);
  // Shared account: what each person put in, spent and has left, instead of who owes whom.
  const pot = potOf(group);
  const account = pot ? potSummary(group) : null;
  const persons = people(group).length;
  const categories = categoryTotals(group);
  const movements = [...group.expenses].sort((a, b) => a.date.localeCompare(b.date));
  const dates = movements.map((m) => new Date(m.date));
  const period = month
    ? monthLabel(month)
    : dates.length > 0
      ? `${day(dates[0])} – ${day(dates[dates.length - 1])}`
      : t('summary.noMovementsPeriod');

  const signed = (cents: number) =>
    cents > 0 ? `<span class="pos">+${money(cents)}</span>` : cents < 0 ? `<span class="neg">${money(cents)}</span>` : '0';

  const exactSigned = (cents: number) => (cents > 0 ? `+${exactMoney(cents)}` : exactMoney(cents));
  /** The rounded balance and, when rounding changed it, the exact one underneath. */
  const balanceCell = (id: string) =>
    signed(balances[id] ?? 0) +
    (isRounded(id)
      ? `<br /><span class="muted small">${t('summary.unrounded', { amount: exactSigned(exactBalances[id] ?? 0) })}</span>`
      : '');

  const amounts = (byMember: Record<string, number>) =>
    Object.entries(byMember)
      .map(([id, cents]) => `${e(nameOf(id))} ${exactMoney(cents)}`)
      .join(', ');
  const owes = (s: { from: string; to: string; amount: number }) =>
    t('summary.settlement', { from: e(nameOf(s.from)), amount: exactMoney(s.amount), to: e(nameOf(s.to)) });

  /** Who paid (or received) how much, each one's part, and who owes whom because of this movement. */
  const who = (m: Expense) => {
    if (m.kind === 'transfer') return `${e(nameOf(m.paidBy))} → ${e(nameOf(m.splitAmong[0]))}`;
    const payments = expensePayments(m);
    const shares = expenseShares(m);
    // Same rule as the group balances: an income is the mirror of an expense.
    const sign = m.kind === 'income' ? -1 : 1;
    const net: Record<string, number> = {};
    for (const [id, cents] of Object.entries(payments)) net[id] = (net[id] ?? 0) + sign * cents;
    for (const [id, cents] of Object.entries(shares)) net[id] = (net[id] ?? 0) - sign * cents;
    const debts = computeSettlements(net);
    return [
      t(m.kind === 'income' ? 'summary.whoReceived' : 'summary.whoPaid', { list: amounts(payments) }),
      t('summary.whoShares', { list: amounts(shares) }),
      ...(pot ? [] : debts.map((d) => `<b>${owes(d)}</b>`)),
    ].join('<br />');
  };

  const categoryOf = (m: Expense) => {
    const movement = potMovement(group, m);
    if (movement) return `${POT_EMOJIS[movement]} ${e(t(`summary.${movement}`))}`;
    const c =
      m.kind === 'transfer'
        ? TRANSFER_CATEGORY
        : m.kind === 'income' && !m.category
          ? INCOME_CATEGORY
          : findCategory(group, m.category);
    return `${c.emoji} ${e(c.name)}`;
  };

  const amountCell = (m: Expense) =>
    m.kind === 'income'
      ? `<span class="pos">+${money(m.amount)}</span>`
      : m.kind === 'transfer'
        ? `<span class="muted">${money(m.amount)}</span>`
        : money(m.amount);

  return `<!doctype html>
<html lang="${currentLanguage()}">
<head>
<meta charset="utf-8" />
<title>${e(month ? `${group.name} – ${monthLabel(month)}` : group.name)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font-family: -apple-system, Roboto, "Segoe UI", sans-serif; color: #111418; font-size: 11pt; margin: 0; }
  h1 { font-size: 20pt; margin: 0 0 2pt; }
  h2 { font-size: 13pt; margin: 18pt 0 6pt; border-bottom: 1px solid #E1E4EA; padding-bottom: 3pt; }
  .sub { color: #5F6670; font-size: 9.5pt; margin-bottom: 10pt; }
  .tiles { display: flex; gap: 8pt; }
  .tile { flex: 1; border: 1px solid #E1E4EA; border-radius: 6pt; padding: 7pt 9pt; }
  .tile .label { color: #5F6670; font-size: 9pt; }
  .tile .value { font-size: 14pt; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th { text-align: left; color: #5F6670; font-weight: 600; font-size: 9pt; border-bottom: 1px solid #E1E4EA; padding: 4pt 4pt; }
  td { border-bottom: 1px solid #F0F1F4; padding: 4pt 4pt; vertical-align: top; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tr { page-break-inside: avoid; }
  .pos { color: #2B8A3E; font-weight: 600; }
  .neg { color: #C92A2A; font-weight: 600; }
  .muted { color: #5F6670; }
  .small { font-size: 8.5pt; font-weight: 400; }
  ul { margin: 0; padding-left: 16pt; }
  .foot { color: #5F6670; font-size: 8.5pt; margin-top: 18pt; }
</style>
</head>
<body>
  <h1>${e(group.emoji ?? '👥')} ${e(group.name)}</h1>
  <div class="sub">${e(period)} · ${e(t('summary.movementCount', { count: group.expenses.length }))} · ${e(t('summary.peopleCount', { count: persons }))} · ${e(group.currency)}</div>

  <div class="tiles">
    <div class="tile"><div class="label">${e(t('summary.totalSpent'))}</div><div class="value">${money(spent)}</div></div>
    <div class="tile"><div class="label">${e(t('summary.perPerson'))}</div><div class="value">${money(Math.round(spent / Math.max(persons, 1)))}</div></div>
    ${pot ? `<div class="tile"><div class="label">${e(t('summary.inAccount'))}</div><div class="value">${money(potSummary(fullGroup).left)}</div></div>` : ''}
    ${income > 0 ? `<div class="tile"><div class="label">${e(t('summary.income'))}</div><div class="value pos">+${money(income)}</div></div>` : ''}
  </div>

  <h2>${e(t(month ? 'summary.monthBalances' : 'summary.balances'))}</h2>
  ${month ? `<p class="muted">${e(t('summary.monthBalancesHint'))}</p>` : ''}
  <table>
    <tr><th>${e(t('summary.person'))}</th><th class="num">${e(t(pot ? 'summary.putIn' : 'summary.paid'))}</th><th class="num">${e(t('summary.share'))}</th><th class="num">${e(t(pot ? 'summary.left' : 'summary.balance'))}</th></tr>
    ${(account
      ? account.people.map(({ member, contributed, spent: share }) => ({ member, paid: contributed, share }))
      : perMember
    )
      .map(
        ({ member, paid, share }) =>
          `<tr><td>${e(member.name)}</td><td class="num">${money(paid)}</td><td class="num">${exactMoney(share)}</td><td class="num">${balanceCell(member.id)}</td></tr>`,
      )
      .join('\n    ')}
  </table>
  ${anyRounded ? `<p class="muted small">${e(t('summary.roundingNote'))}</p>` : ''}

  ${pot ? '' : `<h2>${e(t(month ? 'summary.settleUpAll' : 'summary.settleUp'))}</h2>`}
  ${
    pot
      ? ''
      : settlements.length === 0
      ? `<p>${e(t('summary.allSettled'))}</p>`
      : `<ul>${settlements.map((s) => `<li>${owes(s)}</li>`).join('')}</ul>`
  }

  ${
    categories.length > 0
      ? `<h2>${e(t('summary.byCategory'))}</h2>
  <table>
    <tr><th>${e(t('summary.category'))}</th><th class="num">${e(t('summary.expenses'))}</th><th class="num">${e(t('summary.amount'))}</th><th class="num">%</th></tr>
    ${categories
      .map(
        (c) =>
          `<tr><td>${c.category.emoji} ${e(c.category.name)}</td><td class="num">${c.count}</td><td class="num">${money(c.amount)}</td><td class="num">${spent > 0 ? Math.round((c.amount / spent) * 100) : 0}%</td></tr>`,
      )
      .join('\n    ')}
  </table>`
      : ''
  }

  <h2>${e(t('summary.movements'))}</h2>
  ${
    movements.length === 0
      ? `<p class="muted">${e(t('summary.noMovements'))}</p>`
      : `<table>
    <tr><th>${e(t('summary.date'))}</th><th>${e(t('summary.title'))}</th><th>${e(t('summary.category'))}</th><th>${e(t('summary.who'))}</th><th class="num">${e(t('summary.amount'))}</th></tr>
    ${movements
      .map(
        (m) =>
          `<tr><td>${e(day(m.date))}</td><td>${e(m.title)}${m.recurringId ? ' 🔁' : ''}</td><td>${categoryOf(m)}</td><td>${who(m)}</td><td class="num">${amountCell(m)}</td></tr>`,
      )
      .join('\n    ')}
  </table>`
  }

  <div class="foot">${e(t('summary.footer', { date: long(now) }))}</div>
</body>
</html>`;
}
