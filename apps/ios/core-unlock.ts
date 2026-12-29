import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

type UnlockResult = 'unlocked' | 'cancelled' | 'unavailable' | 'failed';

const supported = Platform.OS === 'ios';
export const coreSnapshot = supported ? requireOptionalNativeModule<{
  hasSnapshot(): Promise<boolean>;
  unlock(): Promise<UnlockResult>;
  /** Signs a session renewal with the fingerprint that just unlocked Empire, if under a minute old (P05-05). */
  signRenewal(message: string): Promise<{ status: 'signed'; signature: string } | { status: 'unavailable' }>;
  isUnlocked(): Promise<boolean>;
  read(): Promise<string | null>;
  write(payload: string): Promise<void>;
  clear(): Promise<void>;
}>('CoreSnapshot') : null;

export function useCoreUnlock() {
  const [unlocked, setUnlocked] = useState(false);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [message, setMessage] = useState('');
  const foreground = useRef(0);
  const attempted = useRef<number | undefined>(undefined);
  const inFlight = useRef(false);

  const unlock = useCallback(async () => {
    if (!supported || inFlight.current || AppState.currentState === 'background') return;
    const attempt = foreground.current;
    attempted.current = attempt;
    inFlight.current = true;
    setPrompting(true);
    setMessage('');
    try {
      const result = await coreSnapshot?.unlock();
      if (attempt !== foreground.current) return;
      if (result === 'unlocked') {
        setUnlocked(true);
      } else if (result === 'failed') {
        setMessage('Touch ID did not verify your fingerprint. Try again.');
      } else if (result !== 'cancelled') {
        setMessage('Touch ID is unavailable. Check your Duo’s Touch ID settings and try again.');
      }
    } catch {
      if (attempt === foreground.current) setMessage('Could not start Touch ID. Try again.');
    } finally {
      inFlight.current = false;
      setPrompting(false);
    }
  }, []);

  useEffect(() => {
    if (!coreSnapshot) return;
    const module = coreSnapshot;
    let mounted = true;
    const check = async () => {
      const generation = foreground.current;
      try {
        const exists = await module.hasSnapshot();
        if (!mounted || generation !== foreground.current) return;
        setHasSnapshot(exists);
        if (exists && attempted.current !== generation && AppState.currentState === 'active') {
          void unlock();
        }
      } catch {
        // Settings still provides the explicit unlock control.
      }
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        foreground.current += 1;
        setUnlocked(false);
        setMessage('');
      } else if (state === 'active') {
        void check();
      }
    });
    void check();
    return () => { mounted = false; subscription.remove(); };
  }, [unlock]);

  return { supported, unlocked, hasSnapshot, prompting, message, unlock };
}
