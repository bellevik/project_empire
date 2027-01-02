import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  Pressable, RefreshControl, ScrollView, StatusBar, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions,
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
import { useMobileCore, useNotificationTaps } from './mobile-core';
import { formatCoreCapture } from './core-snapshot';
import { useCoreUnlock } from './core-unlock';
import { canApprove, canComplete, canDecide, completionFrom, deferUntil, formatAmount } from './core-actions';
import type { MobileAction } from './core-actions';
import { formatDay, lifeView } from './life';
import type { LifeItem, LifeView, Meter as LifeMeter } from './life';
import { syntheticLife } from './life-fixture';
import { LifeScene } from './life-scene';
import { coverageView, treasuryView } from './core-finance';
import { driftAlerts, intelligenceView } from './core-intelligence';
import { closestPriorArt } from './core-proposals';
import { kinds, linkHost, projectIdFrom, registrationFrom, removalSummary, statusLabel as projectStatus } from './core-projects';
import type { ProjectKind, RemovalPreview } from './core-projects';
import { sourceHost } from './core-research';
import { buildExpiry } from './build-expiry';
import { buildInfo } from './build-info';

// Shown, and labeled, only until the app has read Core's progression.
const syntheticLifeView = lifeView(syntheticLife);
type LifeSource = { view: LifeView; label: string; live: boolean };
type Coverage = ReturnType<typeof coverageView>;
type CoverageSource = { view: Coverage; label: string };

// The synthetic break-even panel, shown and labeled only until the app has read Core's ledger.
const syntheticCoverage: Coverage = {
  title: `Subscription coverage · ${ledger.month}`, qualifying: sek(ledger.qualifyingMinor),
  progress: Math.floor(ledger.qualifyingMinor / ledger.subscriptionTargetMinor * 100),
  target: sek(ledger.subscriptionTargetMinor), afterSubscription: sek(ledger.afterSubscriptionMinor),
  afterTax: 'Unavailable', status: 'Synthetic', streak: `${ledger.closedMonthsAtTarget} of 3`,
};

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
  // A notification opens the exact action it names. Core details and decisions still need Touch ID and a live read.
  useNotificationTaps((actionId) => setNavigation({ tab: 'Actions', details: ['Core action'], actionId }));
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
  const { left, right, bottom } = useSafeAreaInsets();
  // The Duo reports its system control column as a large, asymmetric safe-area inset.
  const hasRightColumn = right >= 68 && right > left;
  const railWidth = hasRightColumn ? right : 64;
  const railTop = hasRightColumn ? Math.min(right * 2, height * 0.3) : 0;
  const rightPadding = hasRightColumn ? 0 : right;
  const wide = width - left - railWidth - rightPadding >= 550 && fontScale <= 1.3;
  const { tab, details } = navigation;
  const trail = [tab, ...details];
  const screen = trail[trail.length - 1];
  // Pull to refresh does what Refresh Core does, including the Touch ID renewal when the session has ended.
  const [pulling, setPulling] = useState(false);
  const pullToRefresh = core && !core.offline && (core.expiresAt || core.renewable) ? (
    <RefreshControl refreshing={pulling} tintColor={colors.muted} onRefresh={() => {
      setPulling(true);
      void core.refresh().finally(() => setPulling(false));
    }} />
  ) : undefined;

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
    if (next === 'Projects' || next === 'Life') {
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
  const coreLife = core?.life;
  const life: LifeSource = coreLife ? {
    view: lifeView(coreLife.progression), live: true,
    label: `${core?.status === 'live' ? 'Live Core' : 'Last known Core'} · Captured ${formatCoreCapture(coreLife.captured_at)} (Stockholm)`,
  } : { view: syntheticLifeView, live: false, label: 'Synthetic example · Not your results' };
  const captureLabel = (captured: string) =>
    `${core?.status === 'live' ? 'Live Core' : 'Last known Core'} · Captured ${formatCoreCapture(captured)} (Stockholm)`;
  const coverage: CoverageSource = core?.ledger
    ? { view: coverageView(core.ledger.ledger), label: captureLabel(core.ledger.captured_at) }
    : { view: syntheticCoverage, label: 'Synthetic example · Not your results' };
  const liveTreasury = core?.treasury;
  const liveIntelligence = core?.intelligence;
  const expiry = buildExpiry(buildInfo.archivedAt, buildInfo.buildNumber, Date.now());
  // Projects can change from the phone with Touch ID (P05-06); every other Core view is read only.
  const readOnly = !(screen === 'Projects' && core?.projects?.changes);
  const corePanelTitle = `${{ live: 'Live Core', offline: 'Offline Core', saved: 'Saved Core' }[core?.status ?? 'saved']}` +
    (readOnly ? ' · Read only' : '');
  // Projects lists the managed registry itself once Core has sent it (P05-06).
  const managedProjects = screen === 'Projects' && !!core?.projects;

  // The bottom inset goes inside the scroll view, so content scrolls under the home indicator
  // instead of stopping at a strip above it.
  return (
    <SafeAreaView edges={['top', 'left']} style={[styles.root, { backgroundColor: colors.background }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <View style={[styles.workspace, { paddingRight: rightPadding }]}>
        <View style={styles.main}>
          <ScrollView key={screen} style={styles.root}
            contentContainerStyle={[styles.frame, styles.content, { paddingBottom: 32 + bottom }]}
            keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
            keyboardDismissMode="interactive" refreshControl={pullToRefresh}>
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
                    {!managedProjects && core.dashboard.projects.map(({ id, name, status }) => (
                      <Row key={id} colors={colors} label={name} value={status} />
                    ))}
                    {!managedProjects && core.dashboard.projects.length === 0 && (
                      <Text style={{ color: colors.muted }}>The Core registry is empty.</Text>
                    )}
                  </>
                ) : <Text style={{ color: colors.muted }}>Live data is unavailable.</Text>}
                {!!core.message && (
                  <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.muted }]}>{core.message}</Text>
                )}
                {!!core.storageMessage && <Text style={{ color: colors.warning }}>{core.storageMessage}</Text>}
                {(core.expiresAt || core.renewable) && <Button
                  title={core.expiresAt ? 'Refresh Core' : 'Unlock Core with Touch ID'} colors={colors}
                  disabled={core.busy || core.offline} onPress={core.refresh} />}
              </Panel>
            )}
            {screen === 'Overview' && core && !!core.message && !(core.expiresAt || core.dashboard) && (
              // A revoked pairing clears the saved view, so say why Core is gone and where to pair again.
              <Panel title={corePanelTitle} colors={colors}>
                <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.muted }]}>{core.message}</Text>
                <Text style={{ color: colors.muted }}>Pair under Settings → Private Core connection.</Text>
              </Panel>
            )}
            {screen === 'Life' && !core && lock.hasSnapshot && <CoreLocked colors={colors} lock={lock} />}
            {screen === 'Treasury' && !core && lock.hasSnapshot && <CoreLocked colors={colors} lock={lock} />}
            {screen === 'Overview' && expiry?.warn && (
              <Panel title="TestFlight build" colors={colors}>
                <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.warning }]}>{expiry.message}</Text>
              </Panel>
            )}
            {!(screen === 'Life' && life.live) && !(screen === 'Treasury' && liveTreasury) && <View style={styles.notice}>
              <Text accessibilityLiveRegion="polite" style={[styles.label, { color: offline ? colors.warning : colors.accent }]}>
                {offline ? 'Synthetic data · Offline example · Read only' : 'Synthetic data · Read only'}
              </Text>
              <Text style={[styles.body, { color: colors.muted }]}>
                {offline ? 'Last known' : 'Example snapshot'} · {formatCapture(syntheticSnapshot.capturedAt)} (Stockholm)
              </Text>
            </View>}
            {screen === 'Overview' && <Overview {...ui} wide={wide} dark={dark} life={life} coverage={coverage}
              drift={liveIntelligence ? driftAlerts(liveIntelligence.intelligence) : []} />}
            {screen === 'Projects' && core && (core.expiresAt || core.projects) && (
              <CoreProjects colors={colors} core={core} />
            )}
            {screen === 'Projects' && !core?.projects && (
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
              <CoreActionDetails key={navigation.actionId} colors={colors} core={core}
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
            {screen === 'Discover' && core && (core.expiresAt || core.research) && (
              <CoreResearch colors={colors} core={core} />
            )}
            {screen === 'Discover' && core && (core.expiresAt || core.proposals) && (
              <CoreProposals colors={colors} core={core} />
            )}
            {screen === 'Discover' && !core && lock.hasSnapshot && <CoreLocked colors={colors} lock={lock} />}
            {screen === 'Discover' && (
              <Panel title="Opportunities" colors={colors}>
                {opportunities.map((item) => <Row key={item.label} colors={colors} {...item} />)}
              </Panel>
            )}
            {screen === 'Life' && <Life colors={colors} dark={dark} wide={wide} source={life}
              onTreasury={() => open('Treasury')} />}
            {screen === 'Treasury' && (liveTreasury ? (
              <CoreTreasury colors={colors} view={treasuryView(liveTreasury.treasury)}
                label={captureLabel(liveTreasury.captured_at)} />
            ) : (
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
            ))}
            {screen === 'Intelligence' && (liveIntelligence ? (
              <CoreIntelligence colors={colors} view={intelligenceView(liveIntelligence.intelligence)}
                label={formatCapture(liveIntelligence.captured_at)} />
            ) : (
              <Panel title="Gateway status" colors={colors}>
                <Row colors={colors} label="Routing" value="Rules and defer" />
                <Row colors={colors} label="Coding agent" value="Manual only" />
                <Row colors={colors} label="Routing metrics" value="Pair with Core to see them" />
              </Panel>
            ))}
            {screen === 'Settings' && (
              <>
                {core ? <CoreConnection colors={colors} core={core} pairing={pairing} setPairing={setPairing} /> :
                  lock.supported && <CoreLocked colors={colors} lock={lock} />}
                {expiry && (
                  <Panel title="TestFlight build" colors={colors}>
                    <Row colors={colors} label={`Build ${buildInfo.buildNumber ?? 'unknown'}`}
                      value={expiry.daysLeft > 0 ? `${expiry.daysLeft} days left` : 'Expired'}
                      detail={`Expires about ${expiry.expiresOn}. TestFlight builds last 90 days from upload.`} />
                  </Panel>
                )}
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

const pushLabel = {
  registered: 'On', denied: 'Off in iOS Settings', failed: 'Not registered', unavailable: 'Unavailable', pending: 'Not yet set up',
};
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
  const [evidence, setEvidence] = useState('');
  const [minutes, setMinutes] = useState('');
  const [completionError, setCompletionError] = useState('');
  if (!action) {
    return (
      <Panel title="Action unavailable" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>
          {core.decisionMessage || (core.actions
            ? 'Core no longer lists this action as open. Go back to Actions to see the current list.'
            : 'This action needs a live Core connection. Decisions are unavailable offline.')}
        </Text>
      </Panel>
    );
  }
  const now = Date.now();
  const live = core.status === 'live' && !core.busy;
  const field = [styles.field, { color: colors.text, backgroundColor: colors.well, boxShadow: inset(colors) }];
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
        <Row colors={colors} label={action.source === 'core' ? 'Raised by' : 'Project'}
          value={action.project_id ?? 'Empire Core'} />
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
      <Panel title="Mark done" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>
          Done it yourself? Record what shows it, such as a receipt or confirmation number. This closes the action.
        </Text>
        <TextInput value={evidence} onChangeText={setEvidence} autoCorrect={false} maxLength={256}
          accessibilityLabel="Completion evidence" placeholder="Evidence, such as a receipt or confirmation number"
          placeholderTextColor={colors.muted} editable={live} style={field} />
        <TextInput value={minutes} onChangeText={setMinutes} keyboardType="number-pad" maxLength={4}
          accessibilityLabel="Minutes it took, optional" placeholder="Minutes it took (optional)"
          placeholderTextColor={colors.muted} editable={live} style={field} />
        <Button title="Mark done" colors={colors} disabled={!live || !canComplete(action, now) || !evidence.trim()}
          onPress={() => {
            const completion = completionFrom(evidence, minutes);
            if ('error' in completion) {
              setCompletionError(completion.error);
              return;
            }
            setCompletionError('');
            void core.decide(action, 'complete_manually', completion);
          }} />
        {!!completionError && (
          <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.warning }]}>{completionError}</Text>
        )}
        {core.status !== 'live' && <Text style={[styles.body, { color: colors.muted }]}>Unavailable offline.</Text>}
      </Panel>
    </>
  );
}

const kindLabel = Object.fromEntries(kinds.map(({ value, label }) => [value, label])) as Record<ProjectKind, string>;
type ProjectDraft = { name: string; id: string; idEdited: boolean; kind?: ProjectKind; link: string };
const emptyDraft: ProjectDraft = { name: '', id: '', idEdited: false, link: '' };

// Register and remove projects with Touch ID (P05-06). Removal first asks Core what it would do, shows that, and
// only then asks for the fingerprint; Core refuses if the answer changed in between.
function CoreProjects({ colors, core }: { colors: Colors; core: ReturnType<typeof useMobileCore> }) {
  const [draft, setDraft] = useState<ProjectDraft>(emptyDraft);
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirm, setConfirm] = useState<RemovalPreview>();
  const live = core.status === 'live';
  const list = core.projects;
  const ready = live && !core.busy && !!list?.changes;
  const field = [styles.field, { color: colors.text, backgroundColor: colors.well, boxShadow: inset(colors) }];
  let note = '';
  if (!live) note = 'Project changes are unavailable offline.';
  else if (list && !list.changes) note = 'Project changes need a pairing with Touch ID. Revoke the session in Settings and pair again.';
  return (
    <>
      <Panel title={live ? 'Projects · Live' : 'Projects · Offline'} colors={colors}>
        {list ? (
          <>
            {list.projects.map((project) => {
              const details = [project.kind ? kindLabel[project.kind] : 'Kind not set', project.id,
                project.link && linkHost(project.link)].filter(Boolean).join(' · ');
              const confirming = confirm?.project_id === project.id;
              return (
                <View key={project.id} style={styles.actionEntry}>
                  <Row colors={colors} label={project.name} value={projectStatus[project.status]} detail={details} />
                  {!confirming && project.removal.removable && (
                    <Button title={project.removal.outcome === 'delete' ? 'Remove…' : 'Remove (archive)…'} colors={colors}
                      disabled={!ready} onPress={() => {
                        void core.previewRemoval(project).then((preview) => setConfirm(preview));
                      }} />
                  )}
                  {confirming && (
                    <>
                      <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.text }]}>
                        {removalSummary(confirm)}
                      </Text>
                      <View style={styles.decisions}>
                        {confirm.removable && (
                          <Button title={confirm.outcome === 'delete' ? 'Delete with Touch ID' : 'Archive with Touch ID'}
                            colors={colors} disabled={!ready} onPress={() => {
                              void core.changeProject({ remove: confirm }).then((done) => { if (done) setConfirm(undefined); });
                            }} />
                        )}
                        <Button title="Cancel" colors={colors} onPress={() => setConfirm(undefined)} />
                      </View>
                    </>
                  )}
                </View>
              );
            })}
            {list.projects.length === 0 && <Text style={{ color: colors.muted }}>The Core registry is empty.</Text>}
            <Text style={[styles.body, { color: colors.muted }]}>
              Removing a project with money, commands, credentials or lifecycle history stops it and archives it, and
              keeps that history. Only a project with none is deleted. The app shows which before Touch ID.
            </Text>
          </>
        ) : <Text style={{ color: colors.muted }}>Projects need a live Core read. Pull down to refresh.</Text>}
        {!!core.projectMessage && (
          <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.accent }]}>{core.projectMessage}</Text>
        )}
        {!!note && <Text style={[styles.body, { color: colors.muted }]}>{note}</Text>}
      </Panel>
      {list && (
        <Panel title="Register a project" colors={colors}>
          {!adding ? (
            <Button title="Register a project…" colors={colors} disabled={!ready} onPress={() => setAdding(true)} />
          ) : (
            <>
              <TextInput value={draft.name} maxLength={120} accessibilityLabel="Project name" placeholder="Name"
                placeholderTextColor={colors.muted} editable={ready} style={field}
                onChangeText={(name) => setDraft((previous) => ({
                  ...previous, name, id: previous.idEdited ? previous.id : projectIdFrom(name),
                }))} />
              <TextInput value={draft.id} maxLength={63} autoCapitalize="none" autoCorrect={false}
                accessibilityLabel="Project ID" placeholder="ID, such as pour-tones" placeholderTextColor={colors.muted}
                editable={ready} style={field} onChangeText={(id) => setDraft((previous) => ({ ...previous, id, idEdited: true }))} />
              <View accessibilityRole="radiogroup" accessibilityLabel="Kind" style={styles.decisions}>
                {kinds.map(({ value, label }) => (
                  <Button key={value} title={draft.kind === value ? `✓ ${label}` : label} colors={colors} disabled={!ready}
                    onPress={() => setDraft((previous) => ({ ...previous, kind: value }))} />
                ))}
              </View>
              <TextInput value={draft.link} maxLength={512} autoCapitalize="none" autoCorrect={false} keyboardType="url"
                accessibilityLabel="Store or repository link, optional" placeholder="Store or repository link (optional)"
                placeholderTextColor={colors.muted} editable={ready} style={field}
                onChangeText={(link) => setDraft((previous) => ({ ...previous, link }))} />
              <View style={styles.decisions}>
                <Button title="Register with Touch ID" colors={colors} disabled={!ready || !draft.name.trim()}
                  onPress={() => {
                    const registration = registrationFrom(draft);
                    if ('error' in registration) {
                      setFormError(registration.error);
                      return;
                    }
                    setFormError('');
                    void core.changeProject({ register: registration }).then((done) => {
                      if (!done) return;
                      setDraft(emptyDraft);
                      setAdding(false);
                    });
                  }} />
                <Button title="Cancel" colors={colors} onPress={() => {
                  setDraft(emptyDraft);
                  setFormError('');
                  setAdding(false);
                }} />
              </View>
              {!!formError && (
                <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.warning }]}>{formError}</Text>
              )}
            </>
          )}
        </Panel>
      )}
    </>
  );
}

// Blind review of research filter results (IG08): one item at a time, without the filter's decision.
function CoreResearch({ colors, core }: { colors: Colors; core: ReturnType<typeof useMobileCore> }) {
  const live = core.status === 'live';
  const queue = core.research?.research;
  const item = queue?.items[0];
  const answerable = live && !core.busy;
  return (
    <>
      <Panel title={live ? 'Research review · Live' : 'Research review · Offline'} colors={colors}>
        {queue ? (
          <>
            <Row colors={colors} label="To review" value={String(queue.pending)}
              detail={`${queue.reviewed} reviewed so far · Read ${formatCoreCapture(core.research!.captured_at)} (Stockholm)`} />
            <Text style={[styles.body, { color: colors.muted }]}>
              {!queue.available ? 'Core has no research store yet. Items appear after a research run is triaged on the Mac.'
                : queue.pending === 0 ? 'Nothing to review. New items appear after the next triaged research run.'
                : 'Is each finding relevant to its topic? The filter\'s own answer is hidden so it cannot sway yours. Answers cannot be changed.'}
            </Text>
          </>
        ) : <Text style={{ color: colors.muted }}>Research review needs a live Core read. Refresh on Overview.</Text>}
        {!!core.reviewMessage && (
          <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.accent }]}>{core.reviewMessage}</Text>
        )}
      </Panel>
      {item && (
        <Panel title={item.title} colors={colors} featured>
          <Row colors={colors} label="Topic" value={item.topic_terms.join(', ')} />
          <Row colors={colors} label="Source" value={sourceHost(item.url)}
            detail={item.published_on ? `Published ${item.published_on} · Retrieved ${item.retrieved_on}`
              : `Retrieved ${item.retrieved_on}`} />
          <Text style={[styles.label, { color: colors.text }]}>{item.claim}</Text>
          <Text style={[styles.body, { color: colors.muted }]}>
            {item.kind === 'excerpt' ? 'Excerpt' : 'Summary'}: {item.text}
          </Text>
          <View style={styles.decisions}>
            <Button title="Relevant" colors={colors} disabled={!answerable}
              onPress={() => { void core.reviewResearch(item, true); }} />
            <Button title="Not relevant" colors={colors} disabled={!answerable}
              onPress={() => { void core.reviewResearch(item, false); }} />
          </View>
          {!live && <Text style={[styles.body, { color: colors.muted }]}>Reviews are unavailable offline.</Text>}
        </Panel>
      )}
    </>
  );
}

// Invention proposals (P12-02): the best concepts that passed the skeptic and every gate, with the same rows each
// so they can be compared. Pursue or decline records interest only; nothing starts until it is promoted.
const formLabel = { game: 'Game', website: 'Website', app: 'App', service: 'Service' } as const;
function CoreProposals({ colors, core }: { colors: Colors; core: ReturnType<typeof useMobileCore> }) {
  const live = core.status === 'live';
  const list = core.proposals?.proposals;
  const answerable = live && !core.busy;
  return (
    <>
      <Panel title={live ? 'Proposals · Live' : 'Proposals · Offline'} colors={colors}>
        {list ? (
          <>
            <Row colors={colors} label="To decide" value={String(list.pending)}
              detail={`${list.pursued} pursued · ${list.declined} declined · ${list.rejected} rejected by the gates · ` +
                `Read ${formatCoreCapture(core.proposals!.captured_at)} (Stockholm)`} />
            <Text style={[styles.body, { color: colors.muted }]}>
              {!list.available ? 'Core has no research store yet. Proposals appear after an invention round on the Mac.'
                : list.pending === 0 ? 'No proposals waiting. New ones appear after the next invention round.'
                : `The best ${list.items.length} of ${list.pending}, highest score first. An inventor proposed each and a separate skeptic reviewed it. Pursue adds it to the ideas to plan; decisions cannot be changed.`}
            </Text>
          </>
        ) : <Text style={{ color: colors.muted }}>Proposals need a live Core read. Refresh on Overview.</Text>}
        {!!core.proposalMessage && (
          <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.accent }]}>{core.proposalMessage}</Text>
        )}
      </Panel>
      {list?.items.map((proposal, index) => {
        const closest = closestPriorArt(proposal)[0];
        return (
          <Panel key={proposal.concept_id} title={`${index + 1}. ${proposal.title}`} colors={colors} featured={index === 0}>
            <Text style={[styles.label, { color: colors.text }]}>{proposal.hook}</Text>
            <Row colors={colors} label="Score" value={`${Math.round(proposal.score_out_of_100)} / 100`}
              detail={`${formLabel[proposal.form]} · about ${proposal.owner_minutes_per_week} owner minutes a week`} />
            <Row colors={colors} label="Combines" value={proposal.mechanisms.join(' + ')} />
            <Row colors={colors} label="What is new" value={proposal.what_is_new} />
            <Row colors={colors} label="Closest prior art" value={`${closest.title} (${closest.similarity})`}
              detail={`${sourceHost(closest.url)} · ${closest.difference}` +
                (proposal.prior_art.length > 1 ? ` · ${proposal.prior_art.length - 1} more checked` : '')} />
            <Row colors={colors} label="Rights risk" value={proposal.rights_risk === 'low' ? 'Low' : 'Medium'}
              detail={proposal.rights_notes} />
            <Row colors={colors} label="Skeptic" value={proposal.counterargument} />
            <Row colors={colors} label="Cheapest test" value={proposal.falsification_test} />
            <Text style={[styles.body, { color: colors.muted }]}>{proposal.description}</Text>
            <View style={styles.decisions}>
              <Button title="Pursue" colors={colors} disabled={!answerable}
                onPress={() => { void core.decideProposal(proposal, 'pursue'); }} />
              <Button title="Decline" colors={colors} disabled={!answerable}
                onPress={() => { void core.decideProposal(proposal, 'decline'); }} />
            </View>
            {!live && <Text style={[styles.body, { color: colors.muted }]}>Decisions are unavailable offline.</Text>}
          </Panel>
        );
      })}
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
          <Row colors={colors} label="Notifications" value={pushLabel[core.push ?? 'pending']}
            detail={core.push === 'denied' ? 'Allow notifications for Empire in iOS Settings, then pair again.' : undefined} />
          <Button title="Revoke session" colors={colors} disabled={core.busy} onPress={core.disconnect} />
        </>
      ) : core.renewable ? (
        <>
          <Row colors={colors} label="Paired" value="Locked"
            detail="Core renews the session when you unlock with Touch ID. Opening Empire asks for it." />
          <Button title="Unlock Core with Touch ID" colors={colors} disabled={core.busy || core.offline}
            onPress={core.refresh} />
          <Button title="Forget pairing" colors={colors} disabled={core.busy} onPress={core.disconnect} />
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

function CoreIntelligence({ colors, view, label }:
  { colors: Colors; view: ReturnType<typeof intelligenceView>; label: string }) {
  const rows = (items: { label: string; value: string; detail?: string }[], empty: string) => items.length
    ? items.map((row, index) => <Row key={`${row.label}-${index}`} colors={colors} label={row.label} value={row.value}
      detail={row.detail} />)
    : <Text style={[styles.body, { color: colors.muted }]}>{empty}</Text>;
  return (
    <>
      <Panel title="Routes · last 30 days" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>Recorded by Core · {label}</Text>
        {rows(view.routes, 'No routing decisions recorded yet.')}
        <Text style={[styles.body, { color: colors.muted }]}>{view.versions}</Text>
      </Panel>
      <Panel title="Coding agent · last 7 days" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>Tokens as the agent reported them</Text>
        {rows(view.agents, 'No agent runs yet.')}
        {view.paused && <Text style={[styles.body, { color: colors.warning }]}>Paused at a usage limit until resumed.</Text>}
      </Panel>
      <Panel title="Usage pace" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>From your usage readings</Text>
        {rows(view.pace, 'No usage readings yet.')}
      </Panel>
      <Panel title="Model reviews" colors={colors}>
        <Text style={[styles.body, { color: colors.muted }]}>Drift reviews of the active versions</Text>
        {view.models ? rows(view.models, 'No reviewed models yet.')
          : <Text style={[styles.body, { color: colors.muted }]}>This Core does not report model reviews yet.</Text>}
        {view.alerts.length > 0 && <Text style={[styles.body, { color: colors.warning }]}>
          Rollback and promotion are decided on the Mac.</Text>}
      </Panel>
    </>
  );
}

function CoreTreasury({ colors, view, label }: { colors: Colors; view: ReturnType<typeof treasuryView>; label: string }) {
  return (
    <>
      <Panel title="Available funds · Read only" colors={colors} featured>
        <Text style={[styles.amount, { color: view.verified ? colors.text : colors.warning }]}>{view.available}</Text>
        {view.blockers.map((text) => <Text key={text} style={[styles.body, { color: colors.warning }]}>{text}</Text>)}
        <Row colors={colors} label="Lifetime profit after subscription" value={view.lifetimeProfit} />
        <Row colors={colors} label="Eligible profit after tax" value={view.afterTax} />
        <Row colors={colors} label="Tax provision" value={view.taxProvision} />
        <Row colors={colors} label="Protected reserves" value={view.reserves} />
        <Row colors={colors} label="Cumulative withdrawals" value={view.withdrawn} />
        <Text style={[styles.body, { color: colors.muted }]}>{label}</Text>
      </Panel>
      <Panel title="Personal goals" colors={colors}>
        {view.goals.map((goal) => (
          <Row key={goal.id} colors={colors} label={`${goal.name} · ${goal.target}`} value={goal.state} detail={goal.detail} />
        ))}
        {view.goals.length === 0 && <Text style={[styles.body, { color: colors.muted }]}>No goals recorded.</Text>}
      </Panel>
      <Panel title="Withdrawal history" colors={colors}>
        {view.withdrawals.map((item) => (
          <Row key={item.id} colors={colors} label={item.label} value={item.amount} detail={item.day} />
        ))}
        {view.withdrawals.length === 0 && (
          <Text style={[styles.body, { color: colors.muted }]}>No withdrawals recorded.</Text>
        )}
        <Text style={[styles.body, { color: colors.muted }]}>
          Empire never moves money. Record a withdrawal on the Mac after it happens.
        </Text>
      </Panel>
    </>
  );
}

function Overview({ colors, open, wide, dark, life: { view: life, label }, coverage: { view: coverage, label: source },
  drift }: {
  colors: Colors; open: (screen: Screen) => void; wide: boolean; dark: boolean; life: LifeSource; coverage: CoverageSource;
  drift: string[];
}) {
  const { progress } = coverage;
  return (
    <>
      <View style={[styles.grid, wide && styles.columns]}>
        <Panel title={coverage.title} colors={colors} column={wide} featured>
          <Text style={[styles.amount, { color: colors.text }]}>{coverage.qualifying}</Text>
          <Text style={[styles.body, { color: colors.muted }]}>{progress}% of {coverage.target} monthly target</Text>
          <View aria-hidden style={[styles.track, { backgroundColor: colors.well, boxShadow: inset(colors) }]}>
            <View style={[styles.fill, { backgroundColor: colors.accent, width: `${Math.min(100, Math.max(0, progress))}%` }]} />
          </View>
          <Row colors={colors} label="Net after subscription, before tax" value={coverage.afterSubscription} />
          <Row colors={colors} label="Net after tax" value={coverage.afterTax} />
          <Row colors={colors} label="Consecutive qualifying closed months" value={coverage.streak} />
          <Row colors={colors} label="Month status" value={coverage.status} />
          <Text style={[styles.body, { color: colors.muted }]}>{source}</Text>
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
          {drift.length > 0 && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.warning }]}>
            Drift alert: {drift.join(', ')}</Text>}
          <Button title="Open Intelligence" colors={colors} onPress={() => open('Intelligence')} />
        </Panel>
      </View>
      <Panel title={`Life · ${life.lifestyle.title}`} colors={colors}>
        <View style={[styles.grid, wide && styles.columns]}>
          <View style={wide ? styles.column : undefined}>
            <LifeScene level={life.lifestyle.level} title={life.lifestyle.title} dark={dark} compact />
          </View>
          {life.next && (
            <View style={[styles.lifeCopy, wide && styles.column]}>
              <Text style={[styles.label, { color: colors.text }]}>Next: {life.next.title}</Text>
              <Text style={[styles.body, { color: colors.muted }]}>{life.next.requirement}</Text>
              {life.next.meters.map((meter) => <Meter key={meter.label} colors={colors} meter={meter} />)}
            </View>
          )}
        </View>
        <Text style={[styles.body, { color: colors.muted }]}>{label}</Text>
        <Button title="Open Life" colors={colors} onPress={() => open('Life')} />
      </Panel>
    </>
  );
}

function Life({ colors, dark, wide, source: { view, label, live }, onTreasury }: {
  colors: Colors; dark: boolean; wide: boolean; source: LifeSource; onTreasury: () => void;
}) {
  const { lifestyle, next, reality } = view;
  return (
    <>
      <Panel title={lifestyle.title} colors={colors} featured>
        <LifeScene level={lifestyle.level} title={lifestyle.title} dark={dark} />
        <Text accessibilityLiveRegion="polite" style={[styles.label, { color: live ? colors.accent : colors.warning }]}>
          {label}
        </Text>
        <Text style={[styles.body, { color: colors.muted }]}>
          Progression as of {formatDay(view.asOf)}. Core calculates every unlock; this app only displays them.
        </Text>
      </Panel>
      <View style={[styles.grid, wide && styles.columns]}>
        <Panel title="Next unlock" colors={colors} column={wide}>
          {next ? (
            <>
              <Text style={[styles.label, { color: colors.text }]}>{next.title}</Text>
              <Text style={[styles.body, { color: colors.muted }]}>Requires {next.requirement}.</Text>
              {next.meters.map((meter) => <Meter key={meter.label} colors={colors} meter={meter} />)}
            </>
          ) : <Text style={[styles.body, { color: colors.muted }]}>Every home in this catalog is unlocked.</Text>}
        </Panel>
        <Panel title="Current results" colors={colors} column={wide}>
          <Row colors={colors} label="Cumulative verified wealth" value={reality.wealth} />
          <Row colors={colors} label={`Qualifying profit · ${reality.latestMonth}`}
            value={reality.latestProfit ?? 'Month not closed'} />
          <Row colors={colors} label="Consecutive qualifying closed months" value={String(reality.streak)} />
          <Row colors={colors} label="Confirmed personal withdrawals" value={reality.withdrawals} />
          {reality.belowHome && (
            <Text style={[styles.body, { color: colors.warning }]}>
              Current results are below this home's requirement. Earned homes and trophies stay unlocked;
              these figures show where things stand now.
            </Text>
          )}
          <Button title="Open Treasury" colors={colors} onPress={onTreasury} />
        </Panel>
      </View>
      <Panel title="Homes and furniture" colors={colors}>
        {view.homes.map((home, index) => (
          <Unlock key={home.id} colors={colors} item={home}
            current={index === lifestyle.level} reached={index <= lifestyle.level} />
        ))}
      </Panel>
      <Panel title="Trophy room" colors={colors}>
        {view.tracks.map(({ track, title, items }) => (
          <View key={track} style={styles.lifeCopy}>
            <Text accessibilityRole="header" style={[styles.subheading, { color: colors.text }]}>{title}</Text>
            {items.map((item) => <Unlock key={item.id} colors={colors} item={item} reached={!!item.earnedAt} />)}
          </View>
        ))}
      </Panel>
      <Panel title="Milestone history" colors={colors}>
        {view.history.map((event) => (
          <Row key={event.id} colors={colors} label={event.title} value={event.transition} detail={event.detail} />
        ))}
        {view.history.length === 0 && <Text style={[styles.body, { color: colors.muted }]}>No milestones yet.</Text>}
      </Panel>
      <Panel title="Where the numbers come from" colors={colors}>
        <Text style={[styles.body, { color: colors.text }]}>
          Wealth is verified, realized, non-gambling portfolio profit after operating costs and the AI subscription.
          Deposits, unrealized gains, projections, backtests, simulated entries and gambling results never count.
        </Text>
        <Text style={[styles.body, { color: colors.muted }]}>
          Higher homes need their monthly profit in three consecutive closed months and three times that amount in
          wealth. Personal rewards use confirmed withdrawals. A loss lowers current results but never removes a trophy;
          only a correction to the evidence that earned it can, and that revocation is recorded. Rewards are cosmetic and
          never affect spending or risk.
        </Text>
      </Panel>
    </>
  );
}

function Unlock({ colors, item, reached, current = false }: {
  colors: Colors; item: LifeItem; reached: boolean; current?: boolean;
}) {
  const earned = item.earnedAt && `Earned ${formatDay(item.earnedAt)}`;
  const status = current ? (earned ? `Current home · ${earned}` : 'Current home') : item.earnedAt ? `Earned ${formatDay(item.earnedAt)}` :
    reached ? 'Unlocked' : 'Locked';
  return (
    <View style={[styles.row, { borderColor: colors.border, opacity: reached ? 1 : 0.78 }]}>
      <View style={styles.rowCopy}>
        <Text style={[styles.label, { color: colors.text }]}>{item.title}</Text>
        <Text style={[styles.body, { color: colors.muted }]}>{item.requirement}</Text>
      </View>
      <Text style={[styles.body, { color: reached ? colors.accent : colors.muted }]}>{status}</Text>
    </View>
  );
}

function Meter({ colors, meter }: { colors: Colors; meter: LifeMeter }) {
  const percent = Math.round(meter.fraction * 100);
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={meter.label}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={meter.value} style={styles.meter}>
      <View style={styles.meterLabel}>
        <Text style={[styles.body, { color: colors.text }]}>{meter.label}</Text>
        <Text style={[styles.body, { color: colors.accent }]}>{meter.value}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.well, boxShadow: inset(colors) }]}>
        <View style={[styles.fill, { backgroundColor: colors.accent, width: `${percent}%` }]} />
      </View>
    </View>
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
  subheading: { fontSize: 17, fontWeight: '700', marginTop: 4 },
  lifeCopy: { gap: 10 },
  meter: { gap: 6 },
  meterLabel: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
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
