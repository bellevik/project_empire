import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import type { DimensionValue, ViewStyle } from 'react-native';

// Original layered artwork drawn from shapes. A level is the home's position in Core's catalog,
// so a tier Core adds later renders with the richest art this build has, under its own title.
const scenes = {
  light: {
    wall: '#E6DDCF', wallTrim: '#D3C6B2', floor: '#B98E62', floorEdge: '#A27A51', sky: '#BFE3F2', garden: '#7FB77E',
    sea: '#4FA3C7', wood: '#8A5A3B', desk: '#9C6B45', metal: '#59666D', screen: '#2E3D44', glow: '#9EF0E2',
    fabric: '#5E8C9A', rug: '#C9775A', leaf: '#3F8A5A', frame: '#C7A04B', skin: '#E2B48C', shirt: '#2F7A70',
    hair: '#3A2A22', crack: '#C9D3D6', gold: '#D9B04C',
  },
  dark: {
    wall: '#3A3F45', wallTrim: '#30353A', floor: '#5A4635', floorEdge: '#4B3A2C', sky: '#22374A', garden: '#2F5B3C',
    sea: '#1F4D66', wood: '#5E3F2B', desk: '#6E4C33', metal: '#7D8A90', screen: '#111A1E', glow: '#5FD3C2',
    fabric: '#41636E', rug: '#7D4A3A', leaf: '#3E7A55', frame: '#A8873E', skin: '#C99B75', shirt: '#2A6A62',
    hair: '#1E1612', crack: '#7D8A90', gold: '#C49B3C',
  },
};

const pct = (value: number): DimensionValue => `${value}%`;
function box(left: number, top: number, width: number, height: number, color: string, extra: ViewStyle = {}): ViewStyle {
  return { position: 'absolute', left: pct(left), top: pct(top), width: pct(width), height: pct(height), backgroundColor: color, ...extra };
}

export function sceneDescription(level: number, title: string) {
  const items = level === 0 ? ['a mattress on the floor', 'a tiny desk', 'a battered laptop'] : [
    level >= 1 && 'a sofa and rug', level >= 2 ? 'a desk with a monitor' : 'a small desk',
    level >= 3 && 'two monitors, an office chair and a plant', level >= 4 && 'a bookshelf',
    level >= 5 && 'framed art', level >= 6 && 'a garden view', level >= 11 && 'the sea outside', level >= 8 && 'gold trim',
  ].filter(Boolean);
  return `Your character's home, ${title.toLowerCase()}: ${items.join(', ')}.`;
}

export function useReduceMotion() {
  // Assume reduced motion until iOS answers, so nothing moves against the setting.
  const [reduce, setReduce] = useState(true);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReduce(value); }, () => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => { mounted = false; subscription.remove(); };
  }, []);
  return reduce;
}

export function LifeScene({ level, title, dark, compact = false }: {
  level: number; title: string; dark: boolean; compact?: boolean;
}) {
  const c = scenes[dark ? 'dark' : 'light'];
  const reduce = useReduceMotion();
  const breath = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) {
      breath.stopAnimation();
      breath.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(breath, { toValue: 1, duration: 1800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(breath, { toValue: 0, duration: 1800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [breath, reduce]);
  const bob = { transform: [{ translateY: breath.interpolate({ inputRange: [0, 1], outputRange: [0, -2] }) }] };
  const glow = { opacity: breath.interpolate({ inputRange: [0, 1], outputRange: [0.75, 1] }) };
  const view = level >= 11 ? c.sea : level >= 6 ? c.garden : c.sky;
  const wide = level >= 4;

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={sceneDescription(level, title)}
      style={[styles.scene, compact && styles.compact, { backgroundColor: c.wall }]}>
      <View style={box(0, 0, 100, 4, c.wallTrim)} />
      <View style={box(wide ? 8 : 12, 12, wide ? 34 : 20, wide ? 34 : 26, c.frame, { borderRadius: 4 })}>
        <View style={[styles.pane, { backgroundColor: view }]}>
          {level >= 6 && <View style={box(0, 62, 100, 38, level >= 11 ? c.sky : c.leaf)} />}
          {level >= 11 && <View style={box(58, 44, 30, 20, c.garden, { borderRadius: 40 })} />}
        </View>
      </View>
      {level >= 5 && <View style={box(50, 12, 13, 16, c.frame, { borderRadius: 3, padding: 3 })}>
        <View style={[styles.pane, { backgroundColor: c.rug }]} />
      </View>}
      {level >= 4 && <View style={box(84, 18, 12, 50, c.wood, { borderRadius: 3 })}>
        {[22, 50, 78].map((top) => <View key={top} style={box(6, top, 88, 4, c.floorEdge)} />)}
      </View>}
      <View style={box(0, 68, 100, 32, c.floor)} />
      <View style={box(0, 68, 100, 2, c.floorEdge)} />
      {level >= 1 && <View style={box(6, 82, 38, 8, c.rug, { borderRadius: 20 })} />}
      {level === 0 && <View style={box(4, 76, 30, 9, c.fabric, { borderRadius: 6 })} />}
      {level >= 1 && <>
        <View style={box(6, 58, 30, 18, c.fabric, { borderRadius: 8 })} />
        <View style={box(4, 64, 34, 10, c.fabric, { borderRadius: 6, opacity: 0.9 })} />
      </>}
      {level >= 3 && <>
        <View style={box(42, 54, 6, 12, c.frame, { borderRadius: 2 })} />
        <View style={box(40, 44, 10, 12, c.leaf, { borderRadius: 20 })} />
      </>}
      <View style={box(level >= 2 ? 52 : 56, 52, level >= 2 ? 32 : 22, 4, c.desk, { borderRadius: 2 })} />
      <View style={box(level >= 2 ? 54 : 58, 56, 2, 14, c.desk)} />
      <View style={box(level >= 2 ? 81 : 75, 56, 2, 14, c.desk)} />
      {level >= 2 ? <>
        <Animated.View style={[box(level >= 3 ? 56 : 62, 32, 13, 15, c.screen, { borderRadius: 2, borderWidth: 2, borderColor: c.metal }), glow]}>
          <View style={box(12, 22, 60, 8, c.glow, { borderRadius: 2 })} />
          <View style={box(12, 46, 44, 8, c.glow, { borderRadius: 2 })} />
        </Animated.View>
        <View style={box(level >= 3 ? 61 : 67, 47, 3, 5, c.metal)} />
        {level >= 3 && <Animated.View style={[box(70, 32, 13, 15, c.screen, { borderRadius: 2, borderWidth: 2, borderColor: c.metal }), glow]}>
          <View style={box(12, 30, 70, 8, c.glow, { borderRadius: 2 })} />
        </Animated.View>}
      </> : <>
        <Animated.View style={[box(61, 42, 11, 10, c.screen, { borderRadius: 2, borderWidth: 2, borderColor: c.metal }), glow]}>
          <View style={box(14, 30, 50, 10, c.glow, { borderRadius: 2 })} />
          {level === 0 && <View style={box(50, 0, 3, 100, c.crack, { transform: [{ rotate: '25deg' }] })} />}
        </Animated.View>
        <View style={box(59, 51, 15, 2, c.metal, { borderRadius: 1 })} />
      </>}
      {level >= 3 && <View style={box(63, 58, 10, 20, c.metal, { borderRadius: 4 })} />}
      <Animated.View style={[box(level >= 2 ? 62 : 60, 46, 9, 30, 'transparent'), bob]}>
        <View style={box(18, 0, 64, 30, c.skin, { borderRadius: 40 })} />
        <View style={box(14, -4, 72, 16, c.hair, { borderTopLeftRadius: 40, borderTopRightRadius: 40 })} />
        <View style={box(0, 32, 100, 50, c.shirt, { borderTopLeftRadius: 12, borderTopRightRadius: 12 })} />
      </Animated.View>
      {level >= 8 && <View style={box(0, 4, 100, 1.5, c.gold)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  scene: { width: '100%', maxWidth: 640, alignSelf: 'center', aspectRatio: 16 / 9, borderRadius: 18, borderCurve: 'continuous', overflow: 'hidden' },
  compact: { borderRadius: 14 },
  pane: { flex: 1, margin: 3, borderRadius: 2, overflow: 'hidden' },
});
