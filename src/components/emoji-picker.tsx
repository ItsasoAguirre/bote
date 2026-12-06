import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText, Field, Input } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { replaceEmoji } from '@/lib/emoji';

/**
 * Emoji chooser: a large preview, a grid of suggestions (all visible, no scrolling)
 * and "Otro" to type any emoji with the keyboard.
 */
export function EmojiPicker({
  label,
  value,
  onChange,
  suggestions,
  fallback,
}: {
  label: string;
  value: string;
  onChange: (emoji: string) => void;
  suggestions: string[];
  /** Shown in the preview when nothing is chosen. */
  fallback: string;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const isCustom = value.trim() !== '' && !suggestions.includes(value.trim());
  const [typing, setTyping] = useState(isCustom);

  return (
    <Field label={label}>
      <View style={styles.previewRow}>
        <View style={[styles.preview, { backgroundColor: theme.primarySoft }]}>
          <AppText style={{ fontSize: 36, opacity: value.trim() ? 1 : 0.4 }}>{value.trim() || fallback}</AppText>
        </View>
        <AppText variant="caption" style={{ flex: 1 }}>
          {t('emojiPicker.help')}
        </AppText>
      </View>

      <View style={styles.grid}>
        {suggestions.map((e) => {
          const selected = value.trim() === e;
          return (
            <Pressable
              key={e}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={t('emojiPicker.chooseA11y', { emoji: e })}
              onPress={() => {
                setTyping(false);
                onChange(e);
              }}
              style={[
                styles.option,
                {
                  backgroundColor: selected ? theme.primarySoft : theme.card,
                  borderColor: selected ? theme.primary : theme.border,
                  borderWidth: selected ? 2 : 1,
                },
              ]}>
              <AppText style={{ fontSize: 24 }}>{e}</AppText>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: typing }}
          onPress={() => {
            setTyping(true);
            if (!isCustom) onChange('');
          }}
          style={[
            styles.option,
            styles.other,
            {
              backgroundColor: typing ? theme.primarySoft : theme.card,
              borderColor: typing ? theme.primary : theme.border,
              borderWidth: typing ? 2 : 1,
            },
          ]}>
          <AppText style={{ fontWeight: '600' }} color={theme.primary}>
            {t('emojiPicker.other')}
          </AppText>
        </Pressable>
      </View>

      {typing ? (
        <Input
          // "Otro" clears a suggested emoji, so here the value is always the typed one. Typing an
          // emoji that is also a suggestion keeps it in the field instead of emptying it.
          value={value}
          // A single emoji: typing another one replaces it.
          onChangeText={(text) => onChange(replaceEmoji(value, text))}
          placeholder={t('emojiPicker.placeholder')}
          selectTextOnFocus
          autoFocus
          accessibilityLabel={label}
          style={{ fontSize: 22 }}
        />
      ) : null}
    </Field>
  );
}

const styles = StyleSheet.create({
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md },
  preview: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  option: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  other: { width: 'auto', paddingHorizontal: Spacing.md },
});
