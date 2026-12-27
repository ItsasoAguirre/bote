import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, FlatList, Platform, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useActionSheet } from '@/components/action-sheet';
import { useExpenseActions } from '@/components/expense-actions';
import { LoanSummaryCard } from '@/components/loan-summary';
import { PotHeaderCard, PotPeople } from '@/components/pot-summary';
import { StatsView } from '@/components/stats-view';
import { SurpriseOnOpen } from '@/components/surprise';
import { useToast } from '@/components/toast';
import { AppText, Avatar, Button, Card, Segmented } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { colorAt } from '@/lib/colors';
import { useTheme } from '@/hooks/use-theme';
import { computeBalances, computeSettlements, spentPerMember, totalSpent } from '@/lib/balances';
import { findCategory, INCOME_CATEGORY, TRANSFER_CATEGORY } from '@/lib/categories';
import { groupEmoji } from '@/lib/group-emoji';
import { formatMoney } from '@/lib/money';
import { joinNames } from '@/lib/names';
import { POT_EMOJIS, potMovement } from '@/lib/pot';
import { expensePayments } from '@/lib/split';
import { appEnv } from '@/lib/supabase';
import { INVITE_HOST } from '@/config/environments';
import { formatDate, t } from '@/i18n';
import { canEdit, type Expense, type Group } from '@/lib/types';
import { useGroup, useGroups, useMe } from '@/store/groups';

type Tab = 'expenses' | 'balances' | 'stats';

/** Shares the editor or the read-only invite. The codes come from the server (editors only). */
async function shareInvite(group: Group, kind: 'editor' | 'viewer', getInviteCodes: (id: string) => Promise<{ editor: string; viewer: string }>) {
  let code: string;
  try {
    code = (await getInviteCodes(group.id))[kind];
  } catch {
    Alert.alert(t('groupScreen.invite.noCodeTitle'), t('groupScreen.invite.noCodeMessage'));
    return;
  }
  // The link opens the app on Android (App Links) or, without it, the web version on the join
  // screen. The code is also included, for anyone who prefers to type it.
  const link = appEnv === 'local' ? null : `https://${INVITE_HOST[appEnv]}/join?code=${encodeURIComponent(code)}`;
  const viewer = kind === 'viewer';
  void Share.share({
    message: link
      ? t(viewer ? 'groupScreen.invite.viewerMessageWithLink' : 'groupScreen.invite.messageWithLink', { group: group.name, link, code })
      : t(viewer ? 'groupScreen.invite.viewerMessage' : 'groupScreen.invite.message', { group: group.name, code }),
  });
}

export default function GroupScreen() {
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const group = useGroup(id);
  const me = useMe(id);
  const theme = useTheme();
  const [tab, setTab] = useState<Tab>('expenses');
  const askedWho = useRef(false);
  const { ready, setArchived, getInviteCodes } = useGroups();
  const inviteSheet = useActionSheet();

  // The group can disappear while open (its creator deleted it, or I left it on another screen).
  useEffect(() => {
    if (ready && !group) router.dismissTo('/');
  }, [ready, group]);

  // The first time you open a group on this device, ask who you are.
  useEffect(() => {
    if (group && !me && !askedWho.current) {
      askedWho.current = true;
      router.push({ pathname: '/group/[id]/who', params: { id: group.id } });
    }
  }, [group, me]);

  if (!group) return null;

  const isLoan = group.type === 'loan';
  const isPot = group.type === 'pot';
  const editable = canEdit(group);
  const invite = () =>
    inviteSheet.show({
      title: t('groupScreen.invite.chooseTitle'),
      actions: [
        {
          label: t('groupScreen.invite.asEditor'),
          emoji: '✏️',
          onPress: () => void shareInvite(group, 'editor', getInviteCodes),
        },
        {
          label: t('groupScreen.invite.asViewer'),
          emoji: '👀',
          onPress: () => void shareInvite(group, 'viewer', getInviteCodes),
        },
      ],
    });
  const myName = group.members.find((m) => m.id === me)?.name;
  const myBalance = me ? (computeBalances(group)[me] ?? 0) : 0;
  const money = (cents: number) => formatMoney(cents, group.currency);

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen
        options={{
          title: `${groupEmoji(group)} ${group.name}`,
          headerRight: () => (
            <View style={styles.headerActions}>
              {editable ? (
                <Pressable accessibilityRole="button" hitSlop={8} onPress={invite}>
                  <AppText color={theme.primary} style={{ fontWeight: '600' }}>
                    {t('groupScreen.invite.button')}
                  </AppText>
                </Pressable>
              ) : null}
              {/* Viewers still get the screen, for notifications, export, archive and leave. */}
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => router.push({ pathname: '/group/[id]/edit', params: { id: group.id } })}>
                <AppText color={theme.primary} style={{ fontWeight: '600' }}>
                  {editable ? t('common.edit') : t('readOnly.options')}
                </AppText>
              </Pressable>
            </View>
          ),
        }}
      />
      {inviteSheet.sheet}
      <View style={{ padding: Spacing.md, gap: Spacing.md }}>
        {!editable ? (
          <Card style={{ backgroundColor: theme.primarySoft }}>
            <AppText>{t('readOnly.banner')}</AppText>
          </Card>
        ) : null}
        {group.archived ? (
          <Card style={{ ...styles.row, backgroundColor: theme.primarySoft }}>
            <AppText style={{ flex: 1 }}>{t('groupScreen.archived')}</AppText>
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void setArchived(group.id, false)}>
              <AppText color={theme.primary} style={{ fontWeight: '700' }}>
                {t('groupScreen.unarchive')}
              </AppText>
            </Pressable>
          </Card>
        ) : null}
        {isLoan ? (
          <LoanSummaryCard group={group} me={me} />
        ) : (
          <>
            {isPot ? <PotHeaderCard group={group} me={me} /> : <Card style={{ flexDirection: 'row' }}>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="caption">{t('groupScreen.totalSpent')}</AppText>
                <AppText variant="heading">{money(totalSpent(group))}</AppText>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push({ pathname: '/group/[id]/who', params: { id: group.id } })}
                style={{ flex: 1, gap: 2, alignItems: 'flex-end' }}>
                <AppText variant="caption">{myName ? t('groupScreen.meName', { name: myName }) : t('groupScreen.chooseWho')}</AppText>
                {me ? (
                  <AppText
                    variant="heading"
                    color={myBalance > 0 ? theme.positive : myBalance < 0 ? theme.negative : theme.textSecondary}>
                    {myBalance > 0
                      ? t('groupScreen.owedToMe', { amount: money(myBalance) })
                      : myBalance < 0
                        ? t('groupScreen.iOwe', { amount: money(-myBalance) })
                        : t('groupScreen.settled')}
                  </AppText>
                ) : (
                  <AppText variant="heading" color={theme.primary}>
                    {t('groupScreen.whoAreYou')}
                  </AppText>
                )}
              </Pressable>
            </Card>}
            <Segmented
              options={[
                { value: 'expenses', label: t('groupScreen.tabs.expenses') },
                { value: 'balances', label: isPot ? t('groupScreen.tabs.account') : t('groupScreen.tabs.balances') },
                { value: 'stats', label: t('groupScreen.tabs.stats') },
              ]}
              value={tab}
              onChange={setTab}
            />
          </>
        )}
      </View>

      {isLoan || tab === 'expenses' ? (
        <ExpensesList group={group} />
      ) : tab === 'balances' ? (
        isPot ? <PotPeople group={group} me={me} /> : <BalancesView group={group} me={me} />
      ) : (
        <StatsView group={group} me={me} />
      )}

      {!editable ? (
        <SafeAreaView edges={['bottom']} />
      ) : isLoan ? (
        <SafeAreaView edges={['bottom']} style={{ padding: Spacing.md, flexDirection: 'row', gap: Spacing.sm }}>
          <View style={{ flex: 1 }}>
            <Button
              title={t('groupScreen.extendLoan')}
              variant="secondary"
              onPress={() =>
                router.push({ pathname: '/group/[id]/expense/new', params: { id: group.id, preset: 'extend' } })
              }
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              title={t('groupScreen.recordRepayment')}
              onPress={() =>
                router.push({ pathname: '/group/[id]/expense/new', params: { id: group.id, preset: 'repay' } })
              }
            />
          </View>
        </SafeAreaView>
      ) : isPot ? (
        <SafeAreaView edges={['bottom']} style={{ padding: Spacing.md, flexDirection: 'row', gap: Spacing.sm }}>
          <View style={{ flex: 1 }}>
            <Button
              title={t('groupScreen.contribute')}
              variant="secondary"
              onPress={() =>
                router.push({ pathname: '/group/[id]/expense/new', params: { id: group.id, preset: 'contribute' } })
              }
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              title={t('groupScreen.addExpense')}
              onPress={() => router.push({ pathname: '/group/[id]/expense/new', params: { id: group.id } })}
            />
          </View>
        </SafeAreaView>
      ) : (
        <SafeAreaView edges={['bottom']} style={{ padding: Spacing.md }}>
          <Button
            title={t('groupScreen.addExpense')}
            onPress={() => router.push({ pathname: '/group/[id]/expense/new', params: { id: group.id } })}
          />
        </SafeAreaView>
      )}
      {me ? <SurpriseOnOpen key={me} memberId={me} /> : null}
    </View>
  );
}

function ExpensesList({ group }: { group: Group }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const actions = useExpenseActions(group);
  const { status, pendingExpenses } = useGroups();
  const nameOf = (memberId: string) => group.members.find((m) => m.id === memberId)?.name ?? '?';
  const sorted = [...group.expenses].sort((a, b) => b.date.localeCompare(a.date));

  const paidBy = (names: string[]) => t('groupScreen.paidBy', { count: names.length, names: joinNames(names) });
  const receivedBy = (receivers: string[], owners: string[]) =>
    t('groupScreen.receivedBy', {
      count: receivers.length,
      receivers: joinNames(receivers),
      names: joinNames(owners),
    });
  const subtitle = (e: Expense) =>
    e.kind === 'transfer'
      ? `${nameOf(e.paidBy)} → ${nameOf(e.splitAmong[0])}`
      : e.kind === 'income'
        ? receivedBy(Object.keys(expensePayments(e)).map(nameOf), e.splitAmong.map(nameOf))
        : paidBy(Object.keys(expensePayments(e)).map(nameOf));

  const signOf = (e: Expense) => {
    const movement = potMovement(group, e);
    if (movement) return movement === 'contribution' ? '+' : '−';
    return e.kind === 'income' ? '+' : '';
  };
  const emojiOf = (e: Expense) => {
    const movement = potMovement(group, e);
    if (movement) return POT_EMOJIS[movement];
    if (e.kind === 'transfer') return TRANSFER_CATEGORY.emoji;
    return e.kind === 'income' && !e.category ? INCOME_CATEGORY.emoji : findCategory(group, e.category).emoji;
  };

  return (
    <>
      <FlatList
        data={sorted}
        keyExtractor={(e) => e.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: Spacing.md, gap: Spacing.sm, flexGrow: 1 }}
        ListEmptyComponent={
          <View style={styles.empty}>
            <AppText variant="caption">{group.type === 'pot' ? t('potSummary.empty') : t('groupScreen.noExpenses')}</AppText>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t('groupScreen.expenseHint')}
            onPress={() =>
              router.push({
                pathname: '/group/[id]/expense/[expenseId]',
                params: { id: group.id, expenseId: item.id },
              })
            }
            onLongPress={() => actions.open(item)}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
            <Card style={styles.row}>
              <View style={[styles.emoji, { backgroundColor: theme.primarySoft }]}>
                <AppText style={{ fontSize: 20 }}>
                  {emojiOf(item)}
                </AppText>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText style={{ fontWeight: '600' }} numberOfLines={1}>
                  {item.title}
                </AppText>
                <AppText variant="caption" numberOfLines={1}>
                  {item.recurringId ? '🔁 ' : ''}
                {subtitle(item)} · {formatDate(item.date, { day: 'numeric', month: 'short' })}
                </AppText>
                {/* While online they are sent in a moment: showing it would only flicker. */}
                {status !== 'online' && pendingExpenses.has(item.id) ? (
                  <AppText variant="caption">{t('groupScreen.pending')}</AppText>
                ) : null}
              </View>
              <AppText
                style={{ fontWeight: '700' }}
                color={
                  signOf(item) === '+' ? theme.positive : item.kind === 'transfer' ? theme.textSecondary : theme.text
                }>
                {signOf(item)}
                {formatMoney(item.amount, group.currency)}
              </AppText>
            </Card>
          </Pressable>
        )}
      />
      {actions.sheet}
    </>
  );
}

function BalancesView({ group, me }: { group: Group; me?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { addExpense, deleteExpense } = useGroups();
  const showToast = useToast();
  const balances = computeBalances(group);
  const settlements = computeSettlements(balances);
  const spent = spentPerMember(group);
  const maxAbs = Math.max(1, ...Object.values(balances).map(Math.abs));
  const nameOf = (memberId: string) => group.members.find((m) => m.id === memberId)?.name ?? '?';
  const money = (cents: number) => formatMoney(cents, group.currency);

  // No confirmation dialog: the toast offers "Deshacer" instead.
  const markPaid = (from: string, to: string, amount: number) => {
    const payment = addExpense(group.id, {
      kind: 'transfer',
      title: t('groupScreen.repaymentTo', { name: nameOf(to) }),
      amount,
      paidBy: from,
      splitAmong: [to],
      date: new Date().toISOString(),
    });
    showToast({
      message: t('groupScreen.paymentRecorded', { from: nameOf(from), to: nameOf(to) }),
      actionLabel: t('groupScreen.undo'),
      onAction: () => deleteExpense(group.id, payment),
    });
  };

  /** Opens the share sheet (WhatsApp, Telegram…) with a ready-made reminder message. */
  const remind = (from: string, to: string, amount: number) => {
    const message =
      me === to
        ? t('groupScreen.remind.youOweMe', { name: nameOf(from), group: group.name, amount: money(amount) })
        : me === from
          ? t('groupScreen.remind.iOweYou', { name: nameOf(to), group: group.name, amount: money(amount) })
          : t('groupScreen.remind.others', { group: group.name, from: nameOf(from), to: nameOf(to), amount: money(amount) });
    void Share.share({ message });
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: Spacing.md, gap: Spacing.md }}>
      <Card style={{ gap: Spacing.md }}>
        {group.members.map((m, i) => {
          const b = balances[m.id] ?? 0;
          const color = b > 0 ? theme.positive : b < 0 ? theme.negative : theme.textSecondary;
          return (
            <View key={m.id} style={{ gap: 6 }}>
              <View style={styles.row}>
                <Avatar name={m.name} color={colorAt(group.members, i)} size={32} />
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontWeight: '600' }}>
                    {m.name}
                    {m.id === me ? t('groupScreen.youSuffix') : ''}
                  </AppText>
                  <AppText variant="caption">{t('groupScreen.share', { amount: money(spent[m.id] ?? 0) })}</AppText>
                </View>
                <AppText color={color} style={{ fontWeight: '700' }}>
                  {b > 0 ? '+' : ''}
                  {money(b)}
                </AppText>
              </View>
              <View style={[styles.track, { backgroundColor: theme.border }]}>
                <View
                  style={{
                    position: 'absolute',
                    height: '100%',
                    borderRadius: 3,
                    backgroundColor: color,
                    width: `${(Math.abs(b) / maxAbs) * 50}%`,
                    [b >= 0 ? 'left' : 'right']: '50%',
                  }}
                />
              </View>
            </View>
          );
        })}
      </Card>

      <AppText variant="heading">{t('groupScreen.howToSettle')}</AppText>
      {settlements.length === 0 ? (
        <Card>
          <AppText variant="caption">{t('groupScreen.allSettled')}</AppText>
        </Card>
      ) : (
        settlements.map((s) => (
          <Card key={`${s.from}-${s.to}`} style={{ gap: Spacing.md }}>
            <View style={styles.row}>
              <AppText style={{ flex: 1 }}>
                <AppText style={{ fontWeight: '700' }}>{s.from === me ? t('groupScreen.settle.you') : nameOf(s.from)}</AppText>
                {s.from === me ? t('groupScreen.settle.youOwe') : t('groupScreen.settle.owes')}
                <AppText style={{ fontWeight: '700' }}>{s.to === me ? t('groupScreen.settle.youObject') : nameOf(s.to)}</AppText>
              </AppText>
              <AppText color={theme.negative} style={{ fontWeight: '700' }}>
                {money(s.amount)}
              </AppText>
            </View>
            <View style={{ flexDirection: 'row', gap: Spacing.sm }}>
              <View style={{ flex: 1 }}>
                <Button title={t('groupScreen.remind.button')} variant="secondary" onPress={() => remind(s.from, s.to, s.amount)} />
              </View>
              {canEdit(group) ? (
                <View style={{ flex: 1 }}>
                  <Button title={t('groupScreen.markPaid')} variant="secondary" onPress={() => markPaid(s.from, s.to, s.amount)} />
                </View>
              ) : null}
            </View>
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xl },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  emoji: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  headerActions: {
    flexDirection: 'row',
    gap: Spacing.lg,
    // iOS already insets header buttons from the screen edge; Android and web do not.
    paddingHorizontal: Platform.OS === 'ios' ? 0 : Spacing.md,
  },
});
