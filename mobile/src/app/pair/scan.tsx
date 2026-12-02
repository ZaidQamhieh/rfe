import { CameraView, useCameraPermissions } from 'expo-camera';
import { Stack, useRouter } from 'expo-router';
import { Flashlight } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentApiError } from '../../core/api/agentClient';
import { CertPinMismatch } from '../../core/api/pin';
import { humanizeError } from '../../core/humanizeError';
import { Button, Disclosure, DuoIcon, Pressable, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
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

/** Dark panel colour of the viewfinder. */
const VIEWFINDER = '#2a2c28';
const VIEWFINDER_INK = '#f3f2ee';
/** Veil over the viewfinder while a scanned code is checked. */
const VIEWFINDER_BUSY_VEIL = 'rgba(42,44,40,0.7)';

/**
 * Scans a pairing QR code with the camera and pairs with the computer it names.
 * A failed scan shows a plain message and its technical detail.
 * Pairing pins the certificate fingerprint carried in the code.
 */
export default function Scan() {
  const router = useRouter();
  const toast = useToast();
  const dialogs = useDialogs();
  const insets = useSafeAreaInsets();
  const c = useScheme();
  const [perm, requestPerm] = useCameraPermissions();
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
      toast.success(t('pairedWith', { name: host.label }));
      router.dismissTo('/');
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
          toast.success(t('pairedWith', { name: host.label }));
          router.dismissTo('/');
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
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <GettingInBar onClose={() => router.back()} back title={t('giAddComputer')} />
        </View>
        <View style={{ paddingTop: insets.top, paddingRight: Spacing.xs }}>
          <Pressable onPress={() => setTorch((v) => !v)} accessibilityLabel={t('torchLabel')} accessibilityState={{ selected: torch }} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
            <DuoIcon icon={Flashlight} size={24} color={torch ? c.primary : c.onSurface} />
          </Pressable>
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
        <Text style={{ paddingHorizontal: Spacing.md, fontSize: 15, lineHeight: 22 }}>{t('giAddIntro')}</Text>
        <View style={{ marginHorizontal: Spacing.md, marginTop: Spacing.md2, height: 300, borderRadius: Radii.card, backgroundColor: VIEWFINDER, overflow: 'hidden' }}>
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
              <Text style={[LumenType.meta, { textAlign: 'center' }]} color={VIEWFINDER_INK}>
                {blocked ? t('giCameraBlocked') : t('giCameraNeeded')}
              </Text>
              {!blocked ? <Button label={t('giAllowCamera')} kind="neutral" onPress={requestPerm} /> : null}
            </View>
          )}
          <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents="none">
            <Brackets size={28} width={3} inset={24} color={VIEWFINDER_INK} />
            <Text style={{ position: 'absolute', left: 0, right: 0, bottom: 12, textAlign: 'center', fontSize: 14 }} color={VIEWFINDER_INK}>
              {t('giHoldStill')}
            </Text>
          </View>
          {busy ? (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: VIEWFINDER_BUSY_VEIL, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator size="large" color={VIEWFINDER_INK} />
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
