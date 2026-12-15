import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatCapture, health, ledger, opportunities, pendingAction, projects, sek, syntheticSnapshot, treasury,
} from './snapshot';
import { restorePreview, setPreviewOffline } from './snapshot-cache';
import { NavigationRail } from './navigation-rail';
import type { Tab } from './navigation-rail';
import { inset, palettes, raised } from './theme';
import type { Colors } from './theme';
import { useMobileCore } from './mobile-core';
import { formatCoreCapture } from './core-snapshot';
import { useCoreUnlock } from './core-unlock';
import { canApprove, canDecide, deferUntil, formatAmount } from './core-actions';
import type { MobileAction } from './core-actions';

type Screen = Tab | 'Treasury' | 'Intelligence' | 'Settings' | 'Action details' | 'Core action';
type Navigation = { tab: Tab; details: Screen[]; actionId?: string };
type PairingDraft = { host: string; code: string };
type DashboardProps = {
  navigation: Navigation;
  setNavigation: Dispatch<SetStateAction<Navigation>>;
  lock: ReturnType<typeof useCoreUnlock>;
  pairing: PairingDraft;
  setPairing: Dispatch<SetStateAction<PairingDraft>>;
  core?: ReturnType<typeof useMobileCore>;
};

export default function App() {
  return (
    <SafeAreaProvider style={styles.root}>
      <CoreDashboard />
    </SafeAreaProvider>
  );
}

function CoreDashboard() {
  const [navigation, setNavigation] = useState<Navigation>({ tab: 'Overview', details: [] });
  const [pairing, setPairing] = useState<PairingDraft>({ host: '', code: '' });
  const lock = useCoreUnlock();
  const props = { navigation, setNavigation, lock, pairing, setPairing };
  return lock.unlocked ? <UnlockedDashboard {...props} /> : <Dashboard {...props} />;
}

function UnlockedDashboard(props: DashboardProps) {
  const core = useMobileCore();
  return <Dashboard {...props} core={core} />;
}

function Dashboard({ navigation, setNavigation, lock, core, pairing, setPairing }: DashboardProps) {
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof restorePreview>>>();
  const [saving, setSaving] = useState(false);
  const writeInProgress = useRef(false);
  const dark = useColorScheme() === 'dark';
  const colors = palettes[dark ? 'dark' : 'light'];
  const { width, height, fontScale } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  // The Duo reports its system control column as a large, asymmetric safe-area inset.
  const hasRightColumn = right >= 68 && right > left;
  const railWidth = hasRightColumn ? right : 64;
  const railTop = hasRightColumn ? Math.min(right * 2, height * 0.3) : 0;
  const rightPadding = hasRightColumn ? 0 : right;
  const wide = width - left - railWidth - rightPadding >= 550 && fontScale <= 1.3;
  const { tab, details } = navigation;
  const trail = [tab, ...details];
  const screen = trail[trail.length - 1];

  useEffect(() => {
    let mounted = true;
    void restorePreview(AsyncStorage).then((restored) => {
      if (mounted) setPreview(restored);
    });
    return () => { mounted = false; };
  }, []);

  if (preview === undefined) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
        <Text accessibilityLiveRegion="polite" style={[styles.content, styles.body, { color: colors.text }]}>
          Loading dashboard
        </Text>
      </SafeAreaView>
    );
  }
  const { offline, storageUnavailable } = preview;

  async function toggleOffline() {
    if (writeInProgress.current) return;
    writeInProgress.current = true;
    setSaving(true);
    try {
      setPreview(await setPreviewOffline(AsyncStorage, !offline));
    } finally {
      writeInProgress.current = false;
      setSaving(false);
    }
  }

  function open(next: Screen, actionId?: string) {
    if (next === 'Projects') {
      switchTab(next);
      return;
    }
    setNavigation((previous) => ({ ...previous, details: [...previous.details, next], actionId: actionId ?? previous.actionId }));
  }

  function switchTab(next: Tab) {
    setNavigation({ tab: next, details: [] });
  }

  function back() {
    setNavigation((previous) => ({ ...previous, details: previous.details.slice(0, -1) }));
  }

  const ui = { colors, open };
  const corePanelTitle = {
    live: 'Live Core · Read only', offline: 'Offline Core · Read only', saved: 'Saved Core · Read only',
  }[core?.status ?? 'saved'];

  return (
    <SafeAreaView edges={['top', 'left', 'bottom']} style={[styles.root, { backgroundColor: colors.background }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <View style={[styles.workspace, { paddingRight: rightPadding }]}>
        <View style={styles.main}>
          <ScrollView key={screen} style={styles.root} contentContainerStyle={[styles.frame, styles.content]}
            keyboardShouldPersistTaps="handled">
            <View style={styles.pageHeading}>
              <Text style={[styles.wordmark, { color: colors.accent }]}>Empire</Text>
              <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{screen}</Text>
            </View>
            {(screen === 'Overview' || screen === 'Projects') && !core && lock.hasSnapshot && (
              <CoreLocked colors={colors} lock={lock} />
            )}
            {(screen === 'Overview' || screen === 'Projects') && core && (core.expiresAt || core.dashboard) && (
              <Panel title={corePanelTitle} colors={colors}>
                {core.dashboard ? (
                  <>
                    <Row colors={colors} label="Core"
                      value={core.status === 'live' ? 'Reachable' : 'Last known'}
                      detail={`Captured ${formatCoreCapture(core.dashboard.captured_at)} (Stockholm)`} />
                    {core.dashboard.projects.map(({ id, name, status }) => (
                      <Row key={id} colors={colors} label={name} value={status} />
                    ))}
                    {core.dashboard.projects.length === 0 && (
                      <Text style={{ color: colors.muted }}>The Core registry is empty.</Text>
                    )}
                  </>
                ) : <Text style={{ color: colors.muted }}>Live data is unavailable.</Text>}
                {!!core.storageMessage && <Text style={{ color: colors.warning }}>{core.storageMessage}</Text>}
                {core.expiresAt && <Button title="Refresh Core" colors={colors}
                  disabled={core.busy || core.offline} onPress={core.refresh} />}
              </Panel>
            )}
            <View style={styles.notice}>
              <Text accessibilityLiveRegion="polite" style={[styles.label, { color: offline ? colors.warning : colors.accent }]}>
                {offline ? 'Synthetic data · Offline example · Read only' : 'Synthetic data · Read only'}
              </Text>
              <Text style={[styles.body, { color: colors.muted }]}>
                {offline ? 'Last known' : 'Example snapshot'} · {formatCapture(syntheticSnapshot.capturedAt)} (Stockholm)
              </Text>
            </View>
            {screen === 'Overview' && <Overview {...ui} wide={wide} />}
            {screen === 'Projects' && (
              <Panel title="Project registry" colors={colors}>
                {projects.map(({ id, name, status, detail }) => (
                  <Row key={id} colors={colors} label={name} value={status} detail={detail} />
                ))}
              </Panel>
            )}
            {screen === 'Actions' && core && (core.expiresAt || core.actions) && (
              <CoreActions colors={colors} core={core} onOpen={(id) => open('Core action', id)} />
            )}
            {screen === 'Actions' && !core && lock.hasSnapshot && <CoreLocked colors={colors} lock={lock} />}
            {screen === 'Core action' && (core ? (
              <CoreActionDetails colors={colors} core={core}
                action={core.actions?.actions.find(({ action_id }) => action_id === navigation.actionId)} />
            ) : <CoreLocked colors={colors} lock={lock} />)}
            {screen === 'Actions' && (
              <Panel title="Pending review" colors={colors}>
                <Row colors={colors} label={pendingAction.title} value={pendingAction.status} />
                <Button title="View action" colors={colors} onPress={() => open('Action details')} />
              </Panel>
            )}
            {screen === 'Action details' && (
              <Panel title={pendingAction.title} colors={colors}>
                <Row colors={colors} label="Status" value={pendingAction.status} detail={pendingAction.detail} />
                <Row colors={colors} label="Proposed spend" value={sek(pendingAction.budgetMinor)} />
                <Button title="Approve" colors={colors} disabled />
                <Text style={[styles.body, { color: colors.muted }]}>
                  {offline ? 'Approval is unavailable offline.' : 'Approval is disabled for synthetic data.'}
                </Text>
              </Panel>
            )}
            {screen === 'Discover' && (
              <Panel title="Opportunities" colors={colors}>
                {opportunities.map((item) => <Row key={item.label} colors={colors} {...item} />)}
              </Panel>
            )}
            {screen === 'Life' && (
              <Panel title="Progression" colors={colors}>
                <Row colors={colors} label="Milestones unlocked" value="0" detail="Progression uses reconciled results." />
                <Button title="Open Treasury" colors={colors} onPress={() => open('Treasury')} />
              </Panel>
            )}
            {screen === 'Treasury' && (
              <>
                <Panel title="Available funds" colors={colors} featured>
                  <Text style={[styles.amount, { color: colors.text }]}>{sek(treasury.availableMinor)}</Text>
                  <Row colors={colors} label={treasury.goal} value={sek(treasury.goalMinor)}
                    detail={`${sek(treasury.reservedMinor)} reserved`} />
                </Panel>
                <Panel title="Withdrawal history" colors={colors}>
                  <Text style={[styles.body, { color: colors.muted }]}>No withdrawals recorded.</Text>
                </Panel>
              </>
            )}
            {screen === 'Intelligence' && (
              <Panel title="Gateway status" colors={colors}>
                <Row colors={colors} label="Routing" value="Rules and defer" />
                <Row colors={colors} label="Codex dispatch" value="Manual only" />
                <Row colors={colors} label="Routing metrics" value="Unavailable" />
              </Panel>
            )}
            {screen === 'Settings' && (
              <>
                {core ? <CoreConnection colors={colors} core={core} pairing={pairing} setPairing={setPairing} /> :
                  lock.supported && <CoreLocked colors={colors} lock={lock} />}
                <Panel title="Offline preview" colors={colors}>
                <Text style={[styles.body, { color: colors.muted }]}>
                  Simulate an interruption and keep reading the last synthetic snapshot.
                </Text>
                <Button title={offline ? 'Show current example' : 'Show offline example'}
                  colors={colors} disabled={saving} onPress={() => { void toggleOffline(); }} />
                {storageUnavailable && (
                  <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.warning }]}>
                    Local storage is unavailable. This setting may reset when you reopen the app.
                  </Text>
                )}
                </Panel>
              </>
            )}
          </ScrollView>
        </View>
        <NavigationRail colors={colors} tab={tab} width={railWidth} top={railTop}
          settingsOpen={screen === 'Settings'} backTo={trail[trail.length - 2]}
          onTab={switchTab} onSettings={() => open('Settings')} onBack={back} />
      </View>
    </SafeAreaView>
  );
}

function CoreLocked({ colors, lock }: { colors: Colors; lock: DashboardProps['lock'] }) {
  return (
    <Panel title="Core locked" colors={colors}>
      <Button title="Unlock with Touch ID" colors={colors} disabled={lock.prompting} onPress={lock.unlock} />
      {!!lock.message && (
        <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.muted }]}>{lock.message}</Text>
      )}
    </Panel>
  );
}

const riskLabel = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' };
const statusLabel = {
  pending: 'Awaiting owner', deferred: 'Deferred', research_requested: 'Research requested',
  approved: 'Approved', approval_expired: 'Approval expired',
};

function CoreActions({ colors, core, onOpen }: {
  colors: Colors; core: ReturnType<typeof useMobileCore>; onOpen: (actionId: string) => void;
}) {
  const live = core.status === 'live';
  return (
    <Panel title={live ? 'Core actions · Live' : 'Core actions · Last read'} colors={colors}>
      {core.actions ? (
        <>
          <Row colors={colors} label="Core" value={live ? 'Reachable' : 'Decisions disabled'}
            detail={`Read ${formatCoreCapture(core.actions.captured_at)} (Stockholm)`} />
          {core.actions.actions.map((action) => (
            <View key={action.action_id} style={styles.actionEntry}>
              <Row colors={colors} label={action.title} value={statusLabel[action.status]}
                detail={[riskLabel[action.risk] + ' risk', action.amount && formatAmount(action.amount)].filter(Boolean).join(' · ')} />
              <Button title="Review" colors={colors} onPress={() => onOpen(action.action_id)} />
            </View>
          ))}
          {core.actions.actions.length === 0 && <Text style={{ color: colors.muted }}>No open actions.</Text>}
        </>
      ) : <Text style={{ color: colors.muted }}>Actions need a live Core read. Refresh on Overview.</Text>}
    </Panel>
  );
}

function CoreActionDetails({ colors, core, action }: {
  colors: Colors; core: ReturnType<typeof useMobileCore>; action?: MobileAction;
}) {
  if (!action) {
    return (
      <Panel title="Action unavailable" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>
          {core.decisionMessage || 'Core no longer lists this action as open. Go back to Actions to see the current list.'}
        </Text>
      </Panel>
    );
  }
  const now = Date.now();
  const live = core.status === 'live' && !core.busy;
  const decidable = live && canDecide(action, now);
  const approvable = decidable && core.approvals && canApprove(action, now);
  let approvalNote = '';
  if (core.status !== 'live') approvalNote = 'Decisions are unavailable offline.';
  else if (!core.approvals) approvalNote = 'Approvals need a pairing with Touch ID. Revoke the session in Settings and pair again.';
  else if (!action.approval) approvalNote = 'This action does not ask for approval.';
  else if (!canApprove(action, now)) approvalNote = 'The approval window has closed.';
  return (
    <>
      <Panel title={action.title} colors={colors} featured>
        <Row colors={colors} label="Status" value={statusLabel[action.status]} />
        <Row colors={colors} label="Risk" value={riskLabel[action.risk]} />
        {action.amount && <Row colors={colors} label="Amount" value={formatAmount(action.amount)} />}
        <Row colors={colors} label="Project" value={action.project_id} />
        <Row colors={colors} label="Deadline" value={formatCoreCapture(action.deadline_at)} />
        {action.approval && (
          <Row colors={colors} label="Approval scope" value={`Until ${formatCoreCapture(action.approval.expires_at)}`}
            detail={action.approval.scope} />
        )}
        <Row colors={colors} label="Estimated time" value={`${action.estimated_minutes} min`} />
      </Panel>
      <Panel title="Why and how" colors={colors}>
        <Text style={[styles.body, { color: colors.text }]}>{action.reason}</Text>
        <Text style={[styles.body, { color: colors.muted }]}>{action.instructions}</Text>
        {action.external_host && <Row colors={colors} label="Destination" value={action.external_host} />}
        <Row colors={colors} label="Evidence" value={String(action.evidence_references.length)}
          detail={action.evidence_references.join(' · ')} />
      </Panel>
      <Panel title="Decision" colors={colors}>
        <Button title="Approve with Touch ID" colors={colors} disabled={!approvable}
          onPress={() => { void core.decide(action, 'approve'); }} />
        {!!approvalNote && <Text style={[styles.body, { color: colors.muted }]}>{approvalNote}</Text>}
        <View style={styles.decisions}>
          <Button title="Reject" colors={colors} disabled={!decidable} onPress={() => { void core.decide(action, 'reject'); }} />
          <Button title="Defer one day" colors={colors} disabled={!decidable || !deferUntil(action, now)}
            onPress={() => { void core.decide(action, 'defer'); }} />
          <Button title="Request research" colors={colors} disabled={!decidable}
            onPress={() => { void core.decide(action, 'request_research'); }} />
        </View>
        {!!core.decisionMessage && (
          <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.accent }]}>{core.decisionMessage}</Text>
        )}
      </Panel>
    </>
  );
}

function CoreConnection({ colors, core, pairing, setPairing }: {
  colors: Colors;
  core: ReturnType<typeof useMobileCore>;
  pairing: PairingDraft;
  setPairing: DashboardProps['setPairing'];
}) {
  const { host, code } = pairing;
  const field = [styles.field, { color: colors.text, backgroundColor: colors.well, boxShadow: inset(colors) }];
  return (
    <Panel title="Private Core connection" colors={colors}>
      {core.expiresAt ? (
        <>
          <Row colors={colors} label={core.approvals ? 'Session expires' : 'Read-only session expires'}
            value={formatCapture(core.expiresAt)}
            detail={core.approvals ? 'Approvals need Touch ID each time.' : 'Approvals are unavailable for this pairing.'} />
          <Button title="Revoke session" colors={colors} disabled={core.busy} onPress={core.disconnect} />
        </>
      ) : (
        <>
          <TextInput value={host} onChangeText={(host) => setPairing((draft) => ({ ...draft, host }))}
            autoCapitalize="none" autoCorrect={false}
            accessibilityLabel="Tailscale HTTPS hostname" placeholder="Mac’s Tailscale hostname"
            placeholderTextColor={colors.muted} keyboardType="url" style={field} />
          <TextInput value={code} onChangeText={(code) => setPairing((draft) => ({ ...draft, code }))}
            autoCapitalize="none" autoCorrect={false}
            accessibilityLabel="Pairing code" placeholder="One-time pairing code" secureTextEntry
            placeholderTextColor={colors.muted} style={field} />
          <Button title="Connect" colors={colors} disabled={core.busy || !host.trim() || !code.trim()}
            onPress={() => { void core.connect(host, code); setPairing((draft) => ({ ...draft, code: '' })); }} />
        </>
      )}
      {!!core.message && (
        <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.muted }]}>{core.message}</Text>
      )}
      {!!core.storageMessage && <Text style={{ color: colors.warning }}>{core.storageMessage}</Text>}
      {(core.dashboard || core.storageMessage) && (
        <Button title="Clear saved snapshot" colors={colors} disabled={core.busy} onPress={core.removeSnapshot} />
      )}
    </Panel>
  );
}

function Overview({ colors, open, wide }: { colors: Colors; open: (screen: Screen) => void; wide: boolean }) {
  const progress = Math.floor(ledger.qualifyingMinor / ledger.subscriptionTargetMinor * 100);
  return (
    <>
      <View style={[styles.grid, wide && styles.columns]}>
        <Panel title={`Subscription coverage · ${ledger.month}`} colors={colors} column={wide} featured>
          <Text style={[styles.amount, { color: colors.text }]}>{sek(ledger.qualifyingMinor)}</Text>
          <Text style={[styles.body, { color: colors.muted }]}>{progress}% of {sek(ledger.subscriptionTargetMinor)} monthly target</Text>
          <View aria-hidden style={[styles.track, { backgroundColor: colors.well, boxShadow: inset(colors) }]}>
            <View style={[styles.fill, { backgroundColor: colors.accent, width: `${Math.min(100, Math.max(0, progress))}%` }]} />
          </View>
          <Row colors={colors} label="Net after subscription, before tax" value={sek(ledger.afterSubscriptionMinor)} />
          <Row colors={colors} label="Net after tax" value={ledger.afterTaxMinor === null ? 'Unavailable' : sek(ledger.afterTaxMinor)} />
          <Row colors={colors} label="Consecutive qualifying closed months" value={`${ledger.closedMonthsAtTarget} of 3`} />
          <Button title="Open Treasury" colors={colors} onPress={() => open('Treasury')} />
        </Panel>
        <Panel title="Next owner decision" colors={colors} column={wide}>
          <Row colors={colors} label={pendingAction.title} value={pendingAction.status} detail={pendingAction.detail} />
          <Button title="View action" colors={colors} onPress={() => open('Action details')} />
        </Panel>
      </View>
      <View style={[styles.grid, wide && styles.columns]}>
        <Panel title="Projects" colors={colors} column={wide}>
          {projects.map(({ id, name, status }) => <Row key={id} colors={colors} label={name} value={status} />)}
          <Button title="View projects" colors={colors} onPress={() => open('Projects')} />
        </Panel>
        <Panel title="System health" colors={colors} column={wide}>
          {health.map((item) => <Row key={item.label} colors={colors} {...item} />)}
          <Button title="Open Intelligence" colors={colors} onPress={() => open('Intelligence')} />
        </Panel>
      </View>
    </>
  );
}

function Panel({ title, children, colors, featured, column }: {
  title: string; children: ReactNode; colors: Colors; featured?: boolean; column?: boolean;
}) {
  return (
    <View style={[styles.panel, column && styles.column, {
      backgroundColor: featured ? colors.feature : colors.background, boxShadow: raised(colors, 'large'),
    }]}>
      <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{title}</Text>
      {children}
    </View>
  );
}

function Row({ label, value, detail, colors }: { label: string; value: string; detail?: string; colors: Colors }) {
  return (
    <View style={[styles.row, { borderColor: colors.border }]}>
      <View style={styles.rowCopy}>
        <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        {detail && <Text style={[styles.body, { color: colors.muted }]}>{detail}</Text>}
      </View>
      <Text style={[styles.body, { color: colors.accent }]}>{value}</Text>
    </View>
  );
}

function Button({ title, colors, onPress, disabled = false }: {
  title: string; colors: Colors; onPress?: () => void; disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.button, {
        backgroundColor: pressed || disabled ? colors.well : colors.background,
        boxShadow: pressed || disabled ? inset(colors) : raised(colors),
      }]}>
      <Text style={[styles.label, { color: disabled ? colors.muted : colors.accent }]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  workspace: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, minWidth: 0 },
  frame: { width: '100%', maxWidth: 1050, alignSelf: 'center' },
  content: { padding: 20, paddingBottom: 32, gap: 22 },
  pageHeading: { gap: 4 },
  wordmark: { fontSize: 16, fontWeight: '700' },
  title: { fontSize: 38, fontWeight: '800', letterSpacing: -1 },
  notice: { gap: 4 },
  grid: { gap: 22 },
  columns: { flexDirection: 'row', alignItems: 'stretch' },
  panel: { gap: 12, padding: 18, borderRadius: 24, borderCurve: 'continuous' },
  column: { flex: 1, minWidth: 0 },
  heading: { fontSize: 20, fontWeight: '700' },
  amount: { fontSize: 38, fontWeight: '700' },
  label: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  body: { fontSize: 15, flexShrink: 1 },
  track: { height: 8, borderRadius: 4, padding: 1 },
  fill: { height: '100%', borderRadius: 3 },
  row: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10,
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  rowCopy: { flexShrink: 1, gap: 4 },
  button: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center',
    borderRadius: 15, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 8, maxWidth: '100%' },
  actionEntry: { gap: 8 },
  decisions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  field: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
});
