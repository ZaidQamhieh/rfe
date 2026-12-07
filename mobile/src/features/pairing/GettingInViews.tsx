import { ArrowLeft, Info, Plus, QrCode, Wifi, X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Disclosure, DuoIcon, Emoji, Pressable, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { ExplainerText, Spacing, Radii } from '../../design/tokens';
import { t } from '../../i18n';
import { ArtCaption, ComputerArt, RouteLine } from './art';
import { spokenCode, type PairProblem } from './gettingInLogic';

/** A 56 high row under the status bar: close or back on the left, an optional centred title, room for one action on the right. */
export function GettingInBar({ onClose, back = false, title, trailing }: { onClose: () => void; back?: boolean; title?: string; trailing?: ReactNode }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top, flexDirection: 'row', alignItems: 'center', height: 56 + insets.top, paddingHorizontal: Spacing.xs }}>
      <Pressable onPress={onClose} accessibilityLabel={back ? t('searchBack') : t('cancelButton')} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
        <DuoIcon icon={back ? ArrowLeft : X} size={24} color={c.onSurface} />
      </Pressable>
      <Text style={[LumenType.appbar, { flex: 1, textAlign: 'center' }]} numberOfLines={1} accessibilityRole={title ? 'header' : undefined}>
        {title ?? ''}
      </Text>
      <View style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>{trailing}</View>
    </View>
  );
}

/** `.state`: a small coloured dot and a short word, for what is happening now (waiting, not connected). */
function StateLine({ label, tone }: { label: string; tone: 'wait' | 'stop' | 'go' }) {
  const c = useScheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: 14 }}>
      <View style={{ width: 8, height: 8, borderRadius: Radii.file, backgroundColor: c[tone] }} />
      <Text style={LumenType.caption} color={tone === 'stop' ? c.stop : c.onSurfaceVariant}>
        {label}
      </Text>
    </View>
  );
}

/** `.empty`: padded 24 on the sides, the content left-aligned, scrolling when the phone is small. */
function EmptyBody({ children, top = 24 }: { children: ReactNode; top?: number }) {
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingTop: top, paddingHorizontal: Spacing.lg, paddingBottom: Spacing.lg }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

/** `.empty h5` and `.empty p`: a heading and a muted sentence; [size] 24 is the first-run headline. */
function Heading({ children, big = false }: { children: string; big?: boolean }) {
  return (
    <Text style={[big ? { fontSize: 24, lineHeight: 32, fontFamily: LumenType.pageTitle.fontFamily } : LumenType.pageTitle, { marginBottom: Spacing.sm }]} accessibilityRole="header">
      {children}
    </Text>
  );
}

function Para({ children, quiet = false, gap = Spacing.md3 }: { children: ReactNode; quiet?: boolean; gap?: number }) {
  return (
    <Text style={[quiet ? LumenType.meta : { ...ExplainerText, fontFamily: LumenType.name.fontFamily }, { maxWidth: ExplainerText.maxWidth, marginBottom: gap }]} muted>
      {children}
    </Text>
  );
}

/** A full-width button; `primary` is the one filled action, `quiet` a bare text button, `danger` the red outlined one. */
function Action({ label, onPress, kind = 'neutral', icon, destructive }: { label: string; onPress: () => void; kind?: 'filled' | 'neutral' | 'text'; icon?: ReactNode; destructive?: boolean }) {
  return <Button label={label} kind={kind} onPress={onPress} icon={icon} destructive={destructive} style={{ alignSelf: 'stretch' }} />;
}

/** A centred headline and one muted line under the phone-and-computer drawing. */
function RouteHead({ title, body }: { title: string; body?: string }) {
  return (
    <View style={{ alignItems: 'center', paddingHorizontal: Spacing.lg, paddingTop: Spacing.md2, gap: Spacing.sm }}>
      <Text style={[LumenType.appbar, { fontSize: 24, lineHeight: 30, textAlign: 'center' }]} textBreakStrategy="balanced" accessibilityRole="header">
        {title}
      </Text>
      {body ? (
        <Text style={[LumenType.name, { textAlign: 'center' }]} muted>
          {body}
        </Text>
      ) : null}
    </View>
  );
}

/** The drawing and headline in the middle of the screen, with the actions docked at the bottom. */
function RouteScreen({ state, title, body, bar, footer }: { state: 'apart' | 'contacting' | 'joined'; title: string; body?: string; bar?: ReactNode; footer?: ReactNode }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: c.surface, paddingTop: bar ? 0 : insets.top, paddingBottom: insets.bottom + Spacing.md }}>
      {bar}
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
        <RouteLine state={state} />
        <RouteHead title={title} body={body} />
      </ScrollView>
      <View style={{ paddingHorizontal: Spacing.md, gap: Spacing.md2 }}>{footer}</View>
    </View>
  );
}

/** The first thing a new person sees: what RFE is for, one button to add a computer, and what the computer needs. */
export function FirstRunView({ onAdd }: { onAdd: () => void }) {
  return (
    <RouteScreen
      state="apart"
      title={t('giFirstRunTitle')}
      body={t('giFirstRunBody')}
      footer={
        <Button label={t('giAddComputer')} renderIcon={(k) => <Plus size={20} color={k} />} onPress={onAdd} />
      }
    />
  );
}

/** Reaching the computer, before it has answered. */
export function ContactingView({ onCancel }: { onCancel: () => void }) {
  return <RouteScreen state="contacting" title={t('giConnecting')} bar={<GettingInBar onClose={onCancel} />} />;
}

/** The computer is added. [limited] says that a phone added by code starts with browsing only. */
export function AddedView({ name, limited, onOpen }: { name: string; limited: boolean; onOpen: () => void }) {
  return <RouteScreen state="joined" title={t('pairedWith', { name })} body={limited ? t('giBrowseOnlyStart') : undefined} footer={<Button label={t('giOpenComputer', { name })} onPress={onOpen} />} />;
}

/** The lower part of a request screen: a raised sheet that scrolls, filling the space under the computer drawing. */
function Sheet({ children }: { children: ReactNode }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surfaceContainer, borderTopLeftRadius: Radii.card, borderTopRightRadius: Radii.card }}
      contentContainerStyle={{ flexGrow: 1, padding: Spacing.md, paddingBottom: insets.bottom + Spacing.md }}
    >
      {children}
    </ScrollView>
  );
}

/**
 * "Allow this phone": the 8-digit number is the biggest thing on screen. The person types it on the computer, whose
 * screen is drawn above. The address stays under Technical details.
 */
export function WaitingView({ matchCode, minutes, details, onSignIn, onCancel }: { matchCode: string; minutes: number; details: string[]; onSignIn: () => void; onCancel: () => void }) {
  const c = useScheme();
  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <GettingInBar onClose={onCancel} />
      <ComputerArt>
        <ArtCaption>{t('giTypeThere')}</ArtCaption>
        <View style={{ borderWidth: 1, borderColor: c.rule2, borderRadius: Radii.file, paddingHorizontal: Spacing.md2, paddingVertical: Spacing.xs }} importantForAccessibility="no-hide-descendants">
          <Text style={LumenType.monoCode} maxFontSizeMultiplier={1.2}>
            {matchCode}
          </Text>
        </View>
      </ComputerArt>
      <Sheet>
        <StateLine label={t('giWaiting')} tone="wait" />
        <Heading>{t('giAllowTitle')}</Heading>
        <Para gap={Spacing.sm}>{t('giAllowBody')}</Para>
        <Text style={{ fontFamily: LumenType.monoCode.fontFamily, fontSize: 40, lineHeight: 48, textAlign: 'center', marginVertical: Spacing.xs }} accessibilityLabel={spokenCode(matchCode)} selectable>
          {matchCode}
        </Text>
        <Para quiet gap={Spacing.lg}>
          {minutes === 1 ? t('giWaitsForOne') : t('giWaitsFor', { count: minutes })}
        </Para>
        <View style={{ flex: 1 }} />
        <Para gap={Spacing.sm}>{t('giNotNear')}</Para>
        <View style={{ gap: Spacing.sm }}>
          <Action label={t('giSignInInstead')} onPress={onSignIn} />
          <Action label={t('cancelButton')} kind="text" onPress={onCancel} />
        </View>
        <TechnicalDetails lines={details} inset={false} />
      </Sheet>
    </View>
  );
}

/** The closed "Technical details" row at the foot of a screen, listing [lines] (addresses, error text) once opened. */
export function TechnicalDetails({ lines, inset = true }: { lines: string[]; inset?: boolean }) {
  const c = useScheme();
  const insets = useSafeAreaInsets();
  const shown = lines.filter((l) => l.length > 0);
  if (shown.length === 0) return null;
  return (
    <View style={{ paddingBottom: inset ? insets.bottom : 0 }}>
      <Disclosure label={t('giTechnical')}>
        {shown.map((l, i) => (
          <Text key={i} style={LumenType.meta} color={c.onSurfaceVariant} selectable>
            {l}
          </Text>
        ))}
      </Disclosure>
    </View>
  );
}

/** What the computer drawing shows for each way a request can fail. */
const PROBLEM_ICON = { declined: X, expired: X, identity: X, closed: Info, failed: Wifi, busy: Info, limited: Info, tooOld: QrCode } as const;

/** A pairing request that ended without a computer: a short title, one sentence, a primary action and a way out. */
export function ProblemView({ problem, title, body, primary, onCancel, details }: { problem: PairProblem; title: string; body: string; primary: { label: string; onPress: () => void }; onCancel: () => void; details: string[] }) {
  const c = useScheme();
  const Icon = PROBLEM_ICON[problem];
  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <GettingInBar onClose={onCancel} />
      <ComputerArt>
        <View style={{ width: 56, height: 56, borderRadius: Radii.card, backgroundColor: c.stop, alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={28} color={c.surfaceContainerLowest} />
        </View>
      </ComputerArt>
      <Sheet>
        <StateLine label={t('giIdentityState')} tone="stop" />
        <Heading>{title}</Heading>
        <Para gap={Spacing.lg}>{body}</Para>
        <View style={{ flex: 1 }} />
        <View style={{ gap: Spacing.sm }}>
          <Action label={primary.label} kind="filled" onPress={primary.onPress} />
          <Action label={t('cancelButton')} kind="text" onPress={onCancel} />
        </View>
        <TechnicalDetails lines={details} inset={false} />
      </Sheet>
    </View>
  );
}

/**
 * The identity-changed screen: the computer answered with a different key than the one saved when it was added. RFE has
 * already stopped; the person may add it again, forget it (the only red), or leave it. Fingerprints are not shown here.
 */
export function IdentityChangedView({ name, details, kind = 'changed', onAddAgain, onForget, onNotNow }: { name: string; details: string[]; kind?: 'changed' | 'unknown'; onAddAgain: () => void; onForget: () => void; onNotNow: () => void }) {
  const c = useScheme();
  const changed = kind === 'changed';
  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <GettingInBar onClose={onNotNow} back />
      <EmptyBody top={8}>
        <StateLine label={changed ? t('giIdentityState') : t('giUnknownState')} tone={changed ? 'stop' : 'wait'} />
        <View style={{ marginBottom: Spacing.md }}>
          <Emoji name="lock" size={48} />
        </View>
        <Heading>{changed ? t('giIdentityTitle', { name }) : t('giUnknownTitle', { name })}</Heading>
        <Para gap={12}>{changed ? t('giIdentityBody1') : t('giUnknownBody1', { name })}</Para>
        <Para gap={24}>{changed ? t('giIdentityBody2') : t('giUnknownBody2')}</Para>
        <View style={{ gap: Spacing.sm }}>
          <Action label={t('giAddAgain')} kind="filled" onPress={onAddAgain} />
          <Action label={t('giForget', { name })} kind="neutral" destructive onPress={onForget} />
          <Action label={t('giNotNow')} kind="text" onPress={onNotNow} />
        </View>
      </EmptyBody>
      <TechnicalDetails lines={details} />
    </View>
  );
}
