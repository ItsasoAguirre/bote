import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ExpenseForm } from '@/components/expense-form';
import { t } from '@/i18n';
import { loanSummary } from '@/lib/loan';
import { people, potOf } from '@/lib/pot';
import { canEdit, type Expense, type Group } from '@/lib/types';
import { useGroup, useGroups, useMe } from '@/store/groups';

/** Prefilled forms for loan groups. Amount 0 means "left empty for you to type". */
function loanPreset(group: Group, preset: 'repay' | 'extend', me?: string): Expense | undefined {
  const summary = loanSummary(group);
  if (!summary.lender) return undefined;
  const base = { id: '', date: new Date().toISOString(), category: null, amount: 0, payers: null, splitValues: null };
  if (preset === 'repay') {
    // Who repays: me if I'm a borrower; otherwise the first person who still owes something.
    const owing = summary.borrowers.filter((b) => b.pending > 0);
    const from =
      summary.borrowers.find((b) => b.memberId === me)?.memberId ?? owing[0]?.memberId ?? summary.borrowers[0]?.memberId;
    if (!from) return undefined;
    return { ...base, kind: 'transfer', title: t('newExpenseScreen.repaymentTitle'), paidBy: from, splitAmong: [summary.lender] };
  }
  return {
    ...base,
    kind: 'expense',
    title: t('newExpenseScreen.loanExtensionTitle'),
    paidBy: summary.lender,
    splitAmong: summary.borrowers.map((b) => b.memberId),
  };
}

/** Someone (me, if known) putting money into the shared account, with the amount left to type. */
function contributionPreset(group: Group, me?: string): Expense | undefined {
  const pot = potOf(group);
  const from = me ?? people(group)[0]?.id;
  if (!pot || !from) return undefined;
  return { id: '', kind: 'transfer', title: '', amount: 0, paidBy: from, splitAmong: [pot.id], date: new Date().toISOString() };
}

export default function NewExpenseScreen() {
  // `from`: id of an expense to duplicate. `preset`: loan shortcuts ("repay" / "extend")
  // or putting money into a shared account ("contribute").
  const { t } = useTranslation();
  const { id, from, preset } = useLocalSearchParams<{ id: string; from?: string; preset?: 'repay' | 'extend' | 'contribute' }>();
  const group = useGroup(id);
  const me = useMe(id);
  const { addExpense, addRecurring } = useGroups();

  if (!group) return null;
  // Viewers have no way here, but a deep link could still open it.
  if (!canEdit(group)) return <Redirect href={{ pathname: '/group/[id]', params: { id: group.id } }} />;

  const duplicate = from ? group.expenses.find((e) => e.id === from) : undefined;
  const fromPreset =
    preset === 'contribute' ? contributionPreset(group, me) : preset ? loanPreset(group, preset, me) : undefined;
  const template = duplicate ?? fromPreset;
  const title = duplicate
    ? t('newExpenseScreen.duplicate')
    : preset === 'repay'
      ? t('newExpenseScreen.recordRepayment')
      : preset === 'extend'
        ? t('newExpenseScreen.extendLoan')
        : preset === 'contribute'
          ? t('newExpenseScreen.contribute')
          : undefined;

  return (
    <>
      {title ? <Stack.Screen options={{ title }} /> : null}
      <ExpenseForm
        group={group}
        template={template}
        me={me}
        allowRepeat
        onSubmit={(input, options) => {
          if (options?.repeatMonthly) void addRecurring(group.id, input);
          else addExpense(group.id, input);
          router.back();
        }}
      />
    </>
  );
}
