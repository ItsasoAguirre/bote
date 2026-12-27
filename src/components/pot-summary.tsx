import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText, Avatar, Card } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { colorAt } from '@/lib/colors';
import { formatMoney } from '@/lib/money';
import { potSummary } from '@/lib/pot';
import type { Group } from '@/lib/types';

/** Top of a shared account group: money in the account and what I have left of mine. */
export function PotHeaderCard({ group, me }: { group: Group; me?: string }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const summary = potSummary(group);
  const mine = summary.people.find((p) => p.member.id === me);
  const money = (cents: number) => formatMoney(cents, group.currency);

  return (
    <Card style={{ flexDirection: 'row' }}>
      <View style={{ flex: 1, gap: 2 }}>
        <AppText variant="caption">{summary.left < 0 ? t('potSummary.overdrawn') : t('potSummary.left')}</AppText>
        <AppText variant="heading" color={summary.left < 0 ? theme.negative : theme.text}>
          {money(summary.left)}
        </AppText>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push({ pathname: '/group/[id]/who', params: { id: group.id } })}
        style={{ flex: 1, gap: 2, alignItems: 'flex-end' }}>
        <AppText variant="caption">
          {mine ? t('groupScreen.meName', { name: mine.member.name }) : t('groupScreen.chooseWho')}
        </AppText>
        {mine ? (
          <AppText
            variant="heading"
            style={{ textAlign: 'right' }}
            color={mine.left > 0 ? theme.positive : mine.left < 0 ? theme.negative : theme.textSecondary}>
            {mine.left < 0
              ? t('potSummary.youOwe', { amount: money(-mine.left) })
              : t('potSummary.youHave', { amount: money(mine.left) })}
          </AppText>
        ) : (
          <AppText variant="heading" color={theme.primary}>
            {t('groupScreen.whoAreYou')}
          </AppText>
        )}
      </Pressable>
    </Card>
  );
}

/** "Cuenta" tab: what each person put in, spent and has left. */
export function PotPeople({ group, me }: { group: Group; me?: string }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const summary = potSummary(group);
  const money = (cents: number) => formatMoney(cents, group.currency);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: Spacing.md, gap: Spacing.md }}>
      {summary.people.map(({ member, contributed, spent, left }) => (
        <Card key={member.id} style={{ gap: Spacing.sm }}>
          <View style={styles.row}>
            <Avatar name={member.name} color={colorAt(group.members, group.members.indexOf(member))} size={32} />
            <AppText style={{ flex: 1, fontWeight: '600' }} numberOfLines={1}>
              {member.name}
              {member.id === me ? t('potSummary.you') : ''}
            </AppText>
          </View>
          <View style={styles.row}>
            <Figure label={t('potSummary.contributed')} value={money(contributed)} />
            <Figure label={t('potSummary.spent')} value={money(spent)} />
            <Figure
              label={left < 0 ? t('potSummary.personOwes') : t('potSummary.personLeft')}
              value={money(Math.abs(left))}
              color={left > 0 ? theme.positive : left < 0 ? theme.negative : theme.textSecondary}
              end
            />
          </View>
        </Card>
      ))}
      <AppText variant="caption">{t('potSummary.help')}</AppText>
    </ScrollView>
  );
}

function Figure({ label, value, color, end }: { label: string; value: string; color?: string; end?: boolean }) {
  return (
    <View style={[styles.figure, end && { alignItems: 'flex-end' }]}>
      <AppText variant="caption">{label}</AppText>
      <AppText style={{ fontWeight: '700' }} color={color}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  figure: { flex: 1, gap: 2 },
});
