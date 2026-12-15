import { Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { ImageSourcePropType } from 'react-native';
import { inset, raised } from './theme';
import type { Colors } from './theme';

const tabIcons = {
  Overview: require('./icons/overview.png'),
  Projects: require('./icons/projects.png'),
  Actions: require('./icons/actions.png'),
  Discover: require('./icons/discover.png'),
  Life: require('./icons/life.png'),
} satisfies Record<string, ImageSourcePropType>;

export type Tab = keyof typeof tabIcons;
const tabs = Object.keys(tabIcons) as Tab[];

export function NavigationRail({ colors, tab, width, top, settingsOpen, backTo, onTab, onSettings, onBack }: {
  colors: Colors;
  tab: Tab;
  width: number;
  top: number;
  settingsOpen: boolean;
  backTo?: string;
  onTab: (tab: Tab) => void;
  onSettings: () => void;
  onBack: () => void;
}) {
  const surface = { backgroundColor: colors.background, boxShadow: raised(colors) };
  return (
    <View style={[styles.rail, { width, paddingTop: top }]}>
      <ScrollView contentContainerStyle={styles.controls} showsVerticalScrollIndicator={false}>
        {backTo && (
          <IconButton title={`Back to ${backTo}`} icon={require('./icons/back.png')} colors={colors}
            isolated onPress={onBack} />
        )}
        <View style={styles.spacer} />
        <IconButton title="Settings" icon={require('./icons/settings.png')} colors={colors}
          active={settingsOpen} isolated onPress={onSettings} />
        <View accessibilityRole="tablist" accessibilityLabel="Main navigation" style={[styles.dock, surface]}>
          {tabs.map((item) => (
            <IconButton key={item} title={item} icon={tabIcons[item]} colors={colors}
              tab active={item === tab} onPress={() => onTab(item)} />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function IconButton({ title, icon, colors, active = false, isolated = false, tab = false, onPress }: {
  title: string; icon: ImageSourcePropType; colors: Colors; active?: boolean;
  isolated?: boolean; tab?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityLabel={title} accessibilityRole={tab ? 'tab' : 'button'}
      aria-selected={tab ? active : undefined} aria-current={!tab && active ? 'page' : undefined}
      disabled={!tab && active} onPress={onPress}
      style={({ pressed }) => [styles.target, (isolated || active || pressed) && {
        backgroundColor: active || pressed ? colors.selected : colors.background,
        boxShadow: active || pressed ? inset(colors) : raised(colors),
      }]}>
      <Image accessible={false} source={icon} style={[styles.icon, { tintColor: active ? colors.accent : colors.text }]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rail: { flexShrink: 0 },
  controls: { flexGrow: 1, alignItems: 'center', paddingVertical: 10, gap: 12 },
  spacer: { flexGrow: 1 },
  dock: { padding: 4, borderRadius: 28, borderCurve: 'continuous' },
  target: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 24, height: 24 },
});
