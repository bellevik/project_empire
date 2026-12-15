import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Pressable, ScrollView, StatusBar, StyleSheet, Text, View, useColorScheme, useWindowDimensions,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatCapture, health, ledger, opportunities, pendingAction, projects, sek, syntheticSnapshot, treasury,
} from './snapshot';
import { restorePreview, setPreviewOffline } from './snapshot-cache';

const tabs = ['Overview', 'Projects', 'Actions', 'Discover', 'Life'] as const;
const tabRailWidth = 72;
type Tab = typeof tabs[number];
type Screen = Tab | 'Treasury' | 'Intelligence' | 'Settings' | 'Action details';

const palettes = {
  dark: {
    background: '#101218', panel: '#181c26', feature: '#202d47', text: '#eef1f7',
    muted: '#bbc6d9', border: '#394357', accent: '#aac6ff', warning: '#f3cb8b',
  },
  light: {
    background: '#eef2f8', panel: '#ffffff', feature: '#dce7fb', text: '#182337',
    muted: '#465670', border: '#b9c6db', accent: '#224889', warning: '#775019',
  },
};

export default function App() {
  return (
    <SafeAreaProvider style={styles.root}>
      <Dashboard />
    </SafeAreaProvider>
  );
}

function Dashboard() {
  const [trail, setTrail] = useState<Screen[]>(['Overview']);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof restorePreview>>>();
  const [saving, setSaving] = useState(false);
  const writeInProgress = useRef(false);
  const dark = useColorScheme() === 'dark';
  const colors = palettes[dark ? 'dark' : 'light'];
  const { width, fontScale } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const wide = width - left - right - tabRailWidth >= 550 && fontScale <= 1.3;
  const tab = trail[0];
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

  function open(next: Screen) {
    if (next === 'Projects') {
      setTrail([next]);
      return;
    }
    setTrail((previous) => [...previous, next]);
  }

  function back() {
    setTrail((previous) => previous.slice(0, -1));
  }

  const ui = { colors, open };

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <View style={styles.workspace}>
        <View style={styles.main}>
          <View style={[styles.header, { borderColor: colors.border }]}>
            <View style={[styles.frame, styles.bar]}>
              <Text style={[styles.wordmark, { color: colors.text }]}>Empire</Text>
              <Button title="Settings" colors={colors} onPress={() => open('Settings')} disabled={screen === 'Settings'} />
            </View>
          </View>
          <ScrollView key={screen} style={styles.root} contentContainerStyle={[styles.frame, styles.content]}>
            {trail.length > 1 && <Button title={`Back to ${trail[trail.length - 2]}`} colors={colors} onPress={back} />}
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{screen}</Text>
            <View style={[styles.notice, { borderColor: colors.border }]}>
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
            )}
          </ScrollView>
        </View>
        <ScrollView style={[styles.tabRail, { borderColor: colors.border }]}
          contentContainerStyle={styles.tabRailContent} showsVerticalScrollIndicator={false}>
          <View accessibilityRole="tablist" style={styles.tabs}>
            {tabs.map((item) => (
              <Pressable key={item} accessibilityRole="tab" aria-selected={item === tab}
                onPress={() => setTrail([item])}
                style={({ pressed }) => [styles.tab, {
                  backgroundColor: item === tab || pressed ? colors.feature : colors.background,
                }]}>
                <Text style={[styles.tabText, { color: item === tab ? colors.accent : colors.text }]}>{item}</Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

type Colors = typeof palettes.dark;

function Overview({ colors, open, wide }: { colors: Colors; open: (screen: Screen) => void; wide: boolean }) {
  const progress = Math.floor(ledger.qualifyingMinor / ledger.subscriptionTargetMinor * 100);
  return (
    <>
      <View style={[styles.grid, wide && styles.columns]}>
        <Panel title={`Subscription coverage · ${ledger.month}`} colors={colors} column={wide} featured>
          <Text style={[styles.amount, { color: colors.text }]}>{sek(ledger.qualifyingMinor)}</Text>
          <Text style={[styles.body, { color: colors.muted }]}>{progress}% of {sek(ledger.subscriptionTargetMinor)} monthly target</Text>
          <View aria-hidden style={[styles.track, { backgroundColor: colors.panel }]}>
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
    <View style={[styles.panel, column && styles.column, { backgroundColor: featured ? colors.feature : colors.panel, borderColor: colors.border }]}>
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
        borderColor: colors.border, backgroundColor: pressed ? colors.feature : colors.panel,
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
  header: { borderBottomWidth: 1 },
  bar: { paddingHorizontal: 20, paddingVertical: 8, flexDirection: 'row', flexWrap: 'wrap',
    justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  content: { padding: 20, paddingBottom: 28, gap: 16 },
  wordmark: { fontSize: 22, fontWeight: '800', letterSpacing: -0.5 },
  title: { fontSize: 38, fontWeight: '800', letterSpacing: -1 },
  notice: { borderLeftWidth: 2, paddingLeft: 12, gap: 4 },
  grid: { gap: 16 },
  columns: { flexDirection: 'row', alignItems: 'stretch' },
  panel: { gap: 12, padding: 16, borderWidth: 1, borderRadius: 16 },
  column: { flex: 1, minWidth: 0 },
  heading: { fontSize: 20, fontWeight: '700' },
  amount: { fontSize: 38, fontWeight: '700' },
  label: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  body: { fontSize: 15, flexShrink: 1 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: '100%' },
  row: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10,
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  rowCopy: { flexShrink: 1, gap: 4 },
  button: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center',
    borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, maxWidth: '100%' },
  tabRail: { width: tabRailWidth, flexGrow: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  tabRailContent: { flexGrow: 1, justifyContent: 'flex-end', paddingVertical: 8, paddingHorizontal: 4 },
  tabs: { gap: 4 },
  tab: { minHeight: 44, borderRadius: 8, justifyContent: 'center', paddingVertical: 6 },
  tabText: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
});
