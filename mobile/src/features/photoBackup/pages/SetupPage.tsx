import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button, Emoji, RadioCard, Ring, useToast } from '../../../design/components';
import { useScheme } from '../../../design/theme';
import { Spacing } from '../../../design/tokens';
import { humanizeError } from '../../../core/humanizeError';
import { t } from '../../../i18n';
import { useHosts } from '../../hosts/useHosts';
import { BackupPage, Block, Hero, Primary } from '../parts';
import { soleHostId } from '../photoBackupLogic';
import { countPending, hasPhotoAccess, requestPhotoAccess, runPhotoBackup, type BackupResult } from '../photoBackupService';
import { backupStatus } from '../photoBackupStatus';
import { usePrefs } from '../usePrefs';
import { AlbumList } from './AlbumList';

const SEGMENT = 4;
type Step = 'computer' | 'access' | 'albums' | 'done';
const ORDER: Step[] = ['computer', 'access', 'albums'];

function Steps({ at }: { at: number }) {
  const c = useScheme();
  return (
    <View accessibilityLabel={t('pbStepOf', { step: at + 1 })} style={{ flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md }}>
      {ORDER.map((s, i) => (
        <View key={s} style={{ flex: 1, height: SEGMENT, borderRadius: SEGMENT / 2, backgroundColor: i <= at ? c.onSurface : c.fill2 }} />
      ))}
    </View>
  );
}

/** First-time set-up: which computer, photo access, which albums. A step that is already settled is passed over. */
export function SetupPage() {
  const toast = useToast();
  const router = useRouter();
  const hosts = useHosts();
  const { prefs, loaded, update } = usePrefs();
  const [step, setStep] = useState<Step>('computer');
  const [busy, setBusy] = useState(false);
  const [toCopy, setToCopy] = useState(0);
  const [first, setFirst] = useState<BackupResult | null>(null);
  const sole = soleHostId((hosts ?? []).map((h) => h.id));
  const fail = (e: unknown) => toast.error(t('backupFailed', { error: humanizeError(e) }));

  async function toAlbumsOrAccess() {
    setStep((await hasPhotoAccess(prefs.includeVideos)) ? 'albums' : 'access');
  }

  useEffect(() => {
    if (!loaded || !sole || step !== 'computer') return;
    void update({ hostId: sole }).then(toAlbumsOrAccess).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- passes the computer step once, when the only computer is known
  }, [loaded, sole]);

  if (!loaded || !hosts) return null;
  const computer = hosts.find((h) => h.id === prefs.hostId)?.label ?? '';

  async function allow() {
    try {
      if (!(await requestPhotoAccess(prefs.includeVideos))) return void toast.error(t('backupStatusPhotoAccessOff'));
      setStep('albums');
    } catch (e) {
      fail(e);
    }
  }

  async function start() {
    setBusy(true);
    try {
      await update({ enabled: true });
      setToCopy((await countPending()).pending);
      setStep('done');
      setFirst(await runPhotoBackup());
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  if (step === 'done') {
    // The first run may be unable to copy anything (no Wi-Fi, computer off): say why instead of showing success.
    const stuck = first && first.kind !== 'enqueued' && first.kind !== 'waiting' && first.kind !== 'upToDate' ? backupStatus({ hostChosen: true, enabled: true, computer, backedUp: 0, pending: 0, last: first, reached: false }) : null;
    if (stuck) {
      const why = stuck.detail ?? stuck.headline;
      return (
        <BackupPage>
          <Hero heading={t('pbOnTitle')} line={t(why.key, why.params)}>
            <Ring percent={100} tone="stop" label={t('pbOnTitle')}>
              <Emoji name="image" size={64} />
            </Ring>
          </Hero>
          <Primary>
            <Button size="lg" label={t('doneButton')} onPress={() => router.back()} />
          </Primary>
        </BackupPage>
      );
    }
    return (
      <BackupPage>
        <Hero heading={t('pbOnTitle')} line={t('pbToCopy', { count: toCopy })}>
          <Ring percent={100} tone="go" draw label={t('pbOnTitle')}>
            <Emoji name="image" size={64} />
          </Ring>
        </Hero>
        <Primary>
          <Button size="lg" label={t('pbSeeProgress')} onPress={() => router.replace('/settings/backup/copying')} />
        </Primary>
      </BackupPage>
    );
  }

  return (
    <BackupPage>
      <Steps at={ORDER.indexOf(step)} />
      {step === 'computer' ? (
        <>
          <Hero heading={t('choosePc')} line={t('pbStepOf', { step: 1 })} />
          <Block>
            <RadioCard options={hosts.map((h) => ({ label: h.label }))} selectedIndex={hosts.findIndex((h) => h.id === prefs.hostId)} onChange={(i) => void update({ hostId: hosts[i].id })} />
          </Block>
          <Primary>
            <Button size="lg" label={t('pbContinue')} disabled={!computer} onPress={() => void toAlbumsOrAccess().catch(fail)} />
          </Primary>
        </>
      ) : step === 'access' ? (
        <>
          <Hero heading={t('pbAllowTitle')} line={t('pbSentOnlyTo', { computer })}>
            <Ring label={t('pbAllowTitle')}>
              <Emoji name="lock" size={64} />
            </Ring>
          </Hero>
          <Primary>
            <Button size="lg" label={t('pbAllowPhotos')} onPress={() => void allow()} />
          </Primary>
        </>
      ) : (
        <>
          <Hero heading={t('pbChooseAlbums')} line={t('pbStepOf', { step: 3 })} />
          <AlbumList prefs={prefs} update={update} />
          <Primary>
            <Button size="lg" label={t('pbStartBackup')} busy={busy} onPress={() => void start()} />
          </Primary>
        </>
      )}
    </BackupPage>
  );
}
