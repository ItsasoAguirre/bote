import { t } from '@/i18n';

/** "Ana", "Ana y Ben", "Ana, Ben y Cris". */
export function joinNames(names: string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : t('groupScreen.andList', { list: names.slice(0, -1).join(', '), last: names[names.length - 1] });
}
