import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { useActionSheet } from '@/components/action-sheet';
import { ExportUnavailable, shareBackup, shareSummaryPdf } from '@/lib/export';
import { movementMonths } from '@/lib/stats';
import { monthLabel } from '@/lib/summary';
import type { Group } from '@/lib/types';

export type ExportKind = 'pdf' | 'backup';

/**
 * Runs an export (PDF summary or backup file), tracks which one is busy and shows errors.
 * `exportPdf()` first asks which period to sum up (everything or one month) when the group has
 * movements in more than one month. Render `sheet` once in the screen.
 */
export function useExport(group: Group | undefined) {
  const { t } = useTranslation();
  const [exporting, setExporting] = useState<ExportKind | null>(null);
  const { show, sheet } = useActionSheet();

  const run = async (what: ExportKind, month?: string) => {
    if (!group || exporting) return;
    setExporting(what);
    try {
      await (what === 'pdf' ? shareSummaryPdf(group, month) : shareBackup(group));
    } catch (e) {
      Alert.alert(
        t('useExport.failedTitle'),
        e instanceof ExportUnavailable ? t('useExport.mobileOnly') : t('useExport.failedMessage'),
      );
    } finally {
      setExporting(null);
    }
  };

  const exportPdf = () => {
    if (!group || exporting) return;
    const months = movementMonths(group);
    if (months.length < 2) {
      void run('pdf');
      return;
    }
    show({
      title: t('useExport.periodTitle'),
      message: t('useExport.periodMessage'),
      actions: [
        { label: t('useExport.wholeGroup'), emoji: '🗂️', onPress: () => void run('pdf') },
        ...months.map((month) => ({ label: monthLabel(month), emoji: '📅', onPress: () => void run('pdf', month) })),
      ],
    });
  };

  return { exporting, run, exportPdf, sheet };
}
