import type { useDialogs } from '../../design/components';
import { t } from '../../i18n';

/** The delete chooser: move to trash or delete forever, drawn in the destructive colour; resolves to null when dismissed. */
export function chooseDeleteMode(dialogs: ReturnType<typeof useDialogs>, o: { subtitle: string }) {
  return dialogs.choose<'trash' | 'forever'>({
    title: t('deleteTitle'),
    subtitle: o.subtitle,
    destructive: true,
    options: [
      { value: 'trash', label: t('moveToTrashButton') },
      { value: 'forever', label: t('deleteForeverButton'), destructive: true },
    ],
  });
}
