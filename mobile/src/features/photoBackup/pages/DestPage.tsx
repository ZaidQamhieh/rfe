import { Pencil } from 'lucide-react-native';
import { useState } from 'react';

import { Group, RadioCard, Row, SectionLabel, Segmented, useDialogs } from '../../../design/components';
import { useScheme } from '../../../design/theme';
import { t } from '../../../i18n';
import { useHosts } from '../../hosts/useHosts';
import { BackupPage, Block, Note, RowEmoji } from '../parts';
import { backupRemotePath, FOLDER_LAYOUTS, sanitizeSegment } from '../photoBackupLogic';
import { useBackupHostStates } from '../useBackupHostStates';
import { usePrefs } from '../usePrefs';

export function DestPage() {
  const c = useScheme();
  const dialogs = useDialogs();
  const hosts = useHosts() ?? [];
  const { prefs, loaded, update } = usePrefs();
  const [now] = useState(() => new Date());
  const states = useBackupHostStates(hosts.length ? hosts : undefined);
  if (!loaded) return null;

  async function editNickname() {
    const v = await dialogs.prompt({ title: t('deviceNicknameLabel'), placeholder: t('deviceNicknameHint'), initialValue: prefs.deviceName ?? '', helper: t('deviceNicknameHelper'), confirmLabel: t('saveButton'), allowEmpty: true });
    if (v !== null) await update({ deviceName: v.trim() === '' ? null : v.trim() });
  }

  const stateNote = (id: string) => {
    const s = states?.find((x) => x.id === id);
    return s ? t(s.online ? 'pbOnline' : 'pbOffline') : undefined;
  };
  const segment = prefs.deviceName ? sanitizeSegment(prefs.deviceName) : '';
  return (
    <BackupPage>
      <Block>
        <SectionLabel title={t('pbComputer')} />
        <RadioCard options={hosts.map((h) => ({ label: h.label, note: stateNote(h.id) }))} selectedIndex={hosts.findIndex((h) => h.id === prefs.hostId)} onChange={(i) => void update({ hostId: hosts[i].id })} />
      </Block>
      <Group>
        <Row lead={<RowEmoji name="phone" />} title={t('pbPhoneCalled')} subtitle={prefs.deviceName ?? t('pbPhoneNameUnset')} trailing={<Pencil size={20} color={c.outline} />} onPress={() => void editNickname()} />
      </Group>
      <Block>
        <SectionLabel title={t('pbFolders')} />
        <Segmented options={[t('pbLayoutFlat'), t('pbLayoutYear'), t('pbLayoutMonth'), t('pbLayoutAlbum')]} selectedIndex={FOLDER_LAYOUTS.indexOf(prefs.layout)} onChange={(i) => void update({ layout: FOLDER_LAYOUTS[i] })} />
      </Block>
      <Note text={backupRemotePath('', now, 'IMG_0421.jpg', segment, prefs.layout, 'Camera').replace(/^\/+/, '')} />
    </BackupPage>
  );
}
