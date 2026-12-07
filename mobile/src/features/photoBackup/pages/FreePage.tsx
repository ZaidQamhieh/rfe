import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { BottomSheet, Button, Emoji, RadioCard, Ring, Row, SectionLabel, SheetHead, SheetScroll, useToast } from '../../../design/components';
import { Spacing } from '../../../design/tokens';
import { formatSize } from '../../../core/format';
import { humanizeError } from '../../../core/humanizeError';
import { t } from '../../../i18n';
import { BackupPage, Block, Hero, Primary, Thumb } from '../parts';
import { findFreeable, freeUpSpace, type Freeable } from '../photoBackupService';
import { usePrefs } from '../usePrefs';

const KEEP = [0, 30, 90] as const;
/** How many candidates the review sheet lists. */
const REVIEWED = 50;

type Shown = { id: string; name: string; uri: string };

export function FreePage() {
  const toast = useToast();
  const { prefs, loaded, update } = usePrefs();
  const [found, setFound] = useState<Freeable | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Shown[] | null>(null);

  const fail = useCallback((e: unknown) => toast.error(t('backupFailed', { error: humanizeError(e) })), [toast]);
  const scan = useCallback(
    () =>
      findFreeable().then(setFound, (e: unknown) => {
        setFound({ assets: [], bytes: 0 });
        fail(e);
      }),
    [fail],
  );
  useEffect(() => {
    if (loaded) void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scans on opening; a new keep period scans from its own handler
  }, [loaded]);

  if (!loaded) return null;
  const count = found?.assets.length ?? 0;

  async function free() {
    if (!found) return;
    setBusy(true);
    try {
      const removed = await freeUpSpace(found.assets);
      toast.info(t('pbFreed', { count: removed }));
      await scan();
    } catch (e) {
      // Android's own confirmation was declined, or the computer could not be asked: nothing is assumed removed.
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function openReview() {
    try {
      setReview(await Promise.all((found?.assets ?? []).slice(0, REVIEWED).map(async (a) => ({ id: a.id, name: await a.getFilename(), uri: await a.getUri() }))));
    } catch (e) {
      fail(e);
    }
  }

  async function setKeep(i: number) {
    await update({ keepDays: KEEP[i] });
    setFound(null);
    await scan();
  }

  const heading = !found ? t('pbLooking') : count === 0 ? t('pbNothingToFree') : t('pbCanBeFreed', { size: formatSize(found.bytes) });
  return (
    <BackupPage>
      <Hero heading={heading}>
        <Ring percent={count > 0 ? 100 : undefined} label={heading}>
          <Emoji name="trash" size={64} />
        </Ring>
      </Hero>
      {count > 0 ? (
        <Primary>
          <View style={{ gap: Spacing.sm }}>
            <Button size="lg" label={t('pbFreePhotos', { count })} busy={busy} onPress={() => void free()} />
            <Button kind="neutral" label={t('pbReviewPhotos', { count })} disabled={busy} onPress={() => void openReview()} />
          </View>
        </Primary>
      ) : null}
      <Block>
        <SectionLabel title={t('pbKeepOnPhone')} />
        <RadioCard
          options={[
            { label: t('pbNeverRemove'), note: t('pbNeverRemoveNote') },
            { label: t('pbKeep30'), note: t('pbKeep30Note') },
            { label: t('pbKeep90') },
          ]}
          selectedIndex={KEEP.indexOf(prefs.keepDays)}
          onChange={(i) => void setKeep(i)}
        />
      </Block>
      <BottomSheet visible={review !== null} onClose={() => setReview(null)}>
        <SheetHead title={t('pbReviewPhotos', { count })} />
        <SheetScroll>
          {(review ?? []).map((p) => (
            <Row key={p.id} lead={<Thumb uri={p.uri} />} title={p.name} />
          ))}
        </SheetScroll>
      </BottomSheet>
    </BackupPage>
  );
}
