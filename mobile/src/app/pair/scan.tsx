import { CameraView, useCameraPermissions } from 'expo-camera';
import { Stack, useRouter } from 'expo-router';
import { Flashlight, QrCode } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentApiError } from '../../core/api/agentClient';
import { CertPinMismatch } from '../../core/api/pin';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { Button, Disclosure, DuoIcon, Pressable, Text, useDialogs } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { ON_DARK } from '../../design/overlayPalette';
import { useScheme } from '../../design/theme';
import { showAdded } from '../../features/pairing/added';
import { ArtCaption, ComputerArt } from '../../features/pairing/art';
import { GettingInBar } from '../../features/pairing/GettingInViews';
import { pairWithCode, parsePairingQr, registerAccount } from '../../features/pairing/pairingService';
import { Brackets } from '../../features/pairing/QrPanel';
import { t } from '../../i18n';
import { pairingDeps } from '../../services';
import { Radii, Spacing } from '../../design/tokens';

/** Bytes of randomness in a generated owner password (base64url: 24 bytes is 32 characters). */
const PASSWORD_BYTES = 24;

/** Returns a random base64url string built from random bytes. */
function generatePassword(): string {
  const bytes = pairingDeps.randomBytes(PASSWORD_BYTES);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A scan error: a plain message and its technical detail. */
type ScanError = { message: string; detail: string };

/**
 * Scans a pairing QR code with the camera and pairs with the computer it names.
 * A failed scan shows a plain message and its technical detail.
 * Pairing pins the certificate fingerprint carried in the code.
 */
export default function Scan() {
  const router = useRouter();
  const dialogs = useDialogs();
  const insets = useSafeAreaInsets();
  const c = useScheme();
  const [perm, requestPerm, readPerm] = useCameraPermissions();
  // The camera may be allowed in system Settings while this screen stays open.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void readPerm().catch(ignoreError('camera permission'));
    });
    return () => sub.remove();
  }, [readPerm]);
  const [torch, setTorch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ScanError | null>(null);
  const handling = useRef(false);
  /** The last code that failed, skipped for 8 seconds when the camera reads it again. */
  const lastFailed = useRef<{ raw: string; at: number } | null>(null);

  async function onScan(raw: string) {
    if (handling.current) return;
    if (lastFailed.current && lastFailed.current.raw === raw && Date.now() - lastFailed.current.at < 8000) return;
    const parsed = parsePairingQr(raw);
    if (!parsed.ok) {
      setError({ message: t('giScanBad'), detail: t(parsed.error) });
      return;
    }
    handling.current = true;
    setBusy(true);
    setError(null);
    try {
      const host = await pairWithCode(pairingDeps, { address: parsed.qr.address, fingerprint: parsed.qr.certFingerprint }, parsed.qr.pairingCode);
      showAdded(router, host.label, true);
    } catch (e) {
      // An owner code needs an account, so the account is created next.
      if (e instanceof AgentApiError && e.code === 'OWNER_CODE_NEEDS_ACCOUNT') {
        // Without a username in the code, the user enters the account details instead.
        if (!parsed.qr.username) {
          router.replace({ pathname: '/pair/register', params: { address: parsed.qr.address, code: parsed.qr.pairingCode } });
          return;
        }
        try {
          // Creates the owner account with a generated password.
          const target = { address: parsed.qr.address, fingerprint: parsed.qr.certFingerprint };
          const username = parsed.qr.username;
          const password = generatePassword();
          // Shows the generated password; the account is created only after confirmation.
          const saved = await dialogs.confirm({
            title: t('ownerCreatedTitle'),
            description: t('ownerCreatedBody', { username, password }),
            confirmLabel: t('ownerCreatedDone'),
            cancelLabel: t('cancelButton'),
          });
          if (!saved) {
            lastFailed.current = { raw, at: Date.now() };
            handling.current = false;
            return;
          }
          const host = await registerAccount(pairingDeps, target, { pairingCode: parsed.qr.pairingCode, username, password });
          showAdded(router, host.label);
          return;
        } catch (e2) {
          setError({ message: t('giScanFailed'), detail: humanizeError(e2) });
          lastFailed.current = { raw, at: Date.now() };
          handling.current = false;
          return;
        }
      }
      setError({ message: e instanceof CertPinMismatch ? t('giScanIdentity') : t('giScanFailed'), detail: humanizeError(e) });
      lastFailed.current = { raw, at: Date.now() };
      handling.current = false;
    } finally {
      setBusy(false);
    }
  }

  const blocked = perm && !perm.canAskAgain;
  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <Stack.Screen options={{ headerShown: false }} />
      <GettingInBar
        onClose={() => router.back()}
        back
        title={t('giAddComputer')}
        trailing={!perm?.granted ? undefined : (
          <Pressable onPress={() => setTorch((v) => !v)} accessibilityLabel={t('torchLabel')} accessibilityState={{ selected: torch }} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
            <DuoIcon icon={Flashlight} size={24} color={torch ? c.primary : c.onSurface} />
          </Pressable>
        )}
      />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
        <ComputerArt label={t('giAddIntro')}>
          <ArtCaption>{t('giPairAPhone')}</ArtCaption>
          <QrCode size={64} color={c.onSurface} />
        </ComputerArt>
        <View style={{ marginHorizontal: Spacing.md, marginTop: Spacing.md2, height: 300, borderRadius: Radii.card, backgroundColor: ON_DARK.canvas, overflow: 'hidden' }}>
          {perm?.granted ? (
            <CameraView
              style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={(r) => onScan(r.data)}
            />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg, gap: Spacing.md }}>
              <Text style={[LumenType.meta, { textAlign: 'center' }]} color={ON_DARK.ink}>
                {blocked ? t('giCameraBlocked') : t('giCameraNeeded')}
              </Text>
              {perm ? (
                <Pressable onPress={blocked ? () => void Linking.openSettings() : requestPerm} accessibilityRole="button" style={{ minHeight: 48, borderRadius: Radii.card, paddingHorizontal: Spacing.lg, backgroundColor: ON_DARK.ink, justifyContent: 'center' }}>
                  <Text style={LumenType.action} color={ON_DARK.canvas}>
                    {blocked ? t('openSettingsButton') : t('giAllowCamera')}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents="none">
            <Brackets size={28} width={3} inset={24} color={ON_DARK.ink} />
            {perm?.granted ? (
              <Text style={{ position: 'absolute', left: 0, right: 0, bottom: 12, textAlign: 'center', fontSize: 14 }} color={ON_DARK.ink}>
                {t('giHoldStill')}
              </Text>
            ) : null}
          </View>
          {busy ? (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: ON_DARK.bar, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator size="large" color={ON_DARK.ink} />
            </View>
          ) : null}
        </View>
        {error ? (
          <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2, flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start' }} accessibilityRole="alert">
            <View style={{ width: 8, height: 8, borderRadius: Radii.file, marginTop: 7, backgroundColor: c.stop }} />
            <Text style={[LumenType.name, { flex: 1 }]}>{error.message}</Text>
          </View>
        ) : null}
        <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
          <Button label={t('giTypeInstead')} kind="neutral" onPress={() => router.replace({ pathname: '/pair', params: { mode: 'code' } })} style={{ alignSelf: 'stretch' }} />
        </View>
        {error ? (
          <View style={{ marginTop: Spacing.md2 }}>
            <Disclosure label={t('giTechnical')}>
              <Text style={LumenType.meta} color={c.onSurfaceVariant} selectable>
                {error.detail}
              </Text>
            </Disclosure>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
