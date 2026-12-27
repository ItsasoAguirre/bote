import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { cubicBezier, Easing, FadeIn, FadeOut, useReducedMotion, ZoomIn } from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';

import { useTheme } from '@/hooks/use-theme';
import { storagePrefix, supabase } from '@/lib/supabase';
import { drawSurprise, isDue, type Surprise, type SurpriseState } from '@/lib/surprise';
import { useGroups } from '@/store/groups';

const VISIBLE_MS = 4500;
const SIZE = 260;
/** Added to the app's background color, so the group stays visible behind (60%). */
const BACKDROP_ALPHA = '99';
const HEART = 'M50 88 C20 64 6 48 6 30 C6 16 17 7 29 7 C38 7 46 12 50 20 C54 12 62 7 71 7 C83 7 94 16 94 30 C94 48 80 64 50 88 Z';

const heartbeat = {
  animationName: {
    '0%': { transform: [{ scale: 1 }] },
    '15%': { transform: [{ scale: 1.07 }] },
    '30%': { transform: [{ scale: 1 }] },
    '45%': { transform: [{ scale: 1.05 }] },
    '60%': { transform: [{ scale: 1 }] },
    '100%': { transform: [{ scale: 1 }] },
  },
  animationDuration: '1300ms',
  animationIterationCount: 'infinite',
  animationTimingFunction: cubicBezier(0.77, 0, 0.175, 1),
} as const;

/** The surprise this member gets now, if any. Errors only mean there is none this time. */
async function nextSurprise(memberId: string): Promise<Surprise | null> {
  const key = `${storagePrefix}:surprise:v1:${memberId}`;
  const raw = await AsyncStorage.getItem(key);
  const state = raw ? (JSON.parse(raw) as SurpriseState) : null;
  if (!isDue(state, Date.now())) return null;
  const { data } = await supabase
    .from('member_surprises')
    .select('phrases, min_days, max_days')
    .eq('member_id', memberId)
    .maybeSingle<{ phrases: string[]; min_days: number; max_days: number }>();
  if (!data) return null;
  const config = { phrases: data.phrases, minDays: data.min_days, maxDays: data.max_days };
  const next = drawSurprise(config, state?.last, Date.now());
  await AsyncStorage.setItem(key, JSON.stringify(next.state));
  return next.surprise;
}

/** Now and then, shows a drawing over the group when it is opened (see lib/surprise.ts). */
export function SurpriseOnOpen({ memberId }: { memberId: string }) {
  const { status } = useGroups();
  const [surprise, setSurprise] = useState<Surprise | null>(null);
  const checked = useRef(false);

  // Once per visit to the group, as soon as there is a connection.
  useEffect(() => {
    if (status !== 'online' || checked.current) return;
    checked.current = true;
    nextSurprise(memberId).then(setSurprise, () => {});
  }, [memberId, status]);

  useEffect(() => {
    if (!surprise) return;
    const timer = setTimeout(() => setSurprise(null), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [surprise]);

  return surprise ? <SurpriseOverlay surprise={surprise} onClose={() => setSurprise(null)} /> : null;
}

export function SurpriseOverlay({ surprise, onClose }: { surprise: Surprise; onClose: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const label = surprise.kind === 'phrase' ? surprise.text : t(`surprise.${surprise.kind}`);

  return (
    <Animated.View entering={FadeIn.duration(250)} exiting={FadeOut.duration(250)} style={[StyleSheet.absoluteFill, styles.host]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t('surprise.close')}
        onPress={onClose}
        style={[StyleSheet.absoluteFill, styles.backdrop, { backgroundColor: theme.background + BACKDROP_ALPHA }]}>
        <Animated.View entering={reduced ? undefined : ZoomIn.duration(450).easing(Easing.bezier(0.23, 1, 0.32, 1))}>
          <Animated.View style={reduced ? undefined : heartbeat}>
            {surprise.kind === 'robin' ? <Robin /> : <Heart text={surprise.kind === 'phrase' ? surprise.text : undefined} />}
          </Animated.View>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

function Heart({ text }: { text?: string }) {
  return (
    <View style={styles.art}>
      <Svg width={SIZE} height={SIZE} viewBox="0 0 100 95">
        <Path d={HEART} fill="#E03131" />
        <Path d="M17 29 C17 21 23 16 30 16" stroke="#FFC9C9" strokeWidth={4} strokeLinecap="round" fill="none" />
      </Svg>
      {text ? (
        <View style={styles.phrase}>
          <Text numberOfLines={3} adjustsFontSizeToFit maxFontSizeMultiplier={1} style={styles.phraseText}>
            {text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A robin with a small heart by its beak. */
function Robin() {
  return (
    <Svg width={SIZE} height={SIZE} viewBox="45 -35 680 680">
      {/* Legs */}
      <Path d="M340 500 L398 584 M418 494 L474 574" stroke="#B3262B" strokeWidth={13} strokeLinecap="round" />
      <Path
        d="M364 590 Q380 580 402 585 Q436 582 460 598 M404 586 Q434 590 450 604 M440 578 Q456 570 478 575 Q510 570 530 586"
        stroke="#B3262B"
        strokeWidth={11}
        strokeLinecap="round"
        fill="none"
      />
      {/* Tail */}
      <Path d="M206 436 L66 570 Q64 588 84 586 L240 466 Z" fill="#6B5450" />
      <Path d="M222 444 L96 574 Q100 592 122 586 L252 462 Z" fill="#573A38" />
      {/* Body, belly and back */}
      <Path
        d="M510 86 C452 86 412 118 380 166 C340 222 290 262 250 316 L186 430 C226 482 300 512 384 510 C480 508 552 440 574 366 C592 300 578 236 588 200 C594 176 606 166 610 144 C600 108 560 86 510 86 Z"
        fill="#A08C80"
      />
      <Path d="M448 226 C420 300 350 330 330 380 L246 434 C290 480 340 510 396 509 C484 504 550 442 572 372 Z" fill="#C4BAB4" />
      <Path d="M448 226 C436 290 350 344 346 400 C348 446 384 470 430 468 C500 462 552 416 570 372 Z" fill="#F6EEE5" />
      {/* Breast and face */}
      <Path
        d="M426 184 C448 208 486 212 520 200 L606 158 C596 180 584 200 583 236 C584 290 590 336 564 386 L548 380 L538 396 L516 388 L488 403 L468 388 L444 394 L420 374 L412 380 L408 350 L398 354 C430 322 456 270 452 236 C448 214 438 200 426 184 Z"
        fill="#E67E1F"
      />
      <Path d="M430 190 C470 212 510 208 546 180 L570 146 L604 150 C580 180 556 208 562 244 C574 300 540 348 488 350 C444 346 456 300 456 256 C454 226 444 206 430 190 Z" fill="#FB9729" />
      <Path d="M480 122 C510 100 580 108 610 142 L576 145 C556 182 522 204 488 200 C456 194 456 168 476 152 C482 142 470 134 480 122 Z" fill="#E67E1F" />
      {/* Wing */}
      <Path d="M268 288 C320 304 390 300 438 278 C420 330 370 356 316 384 C240 424 170 464 100 494 C150 440 190 390 220 350 Z" fill="#846760" />
      <Path
        d="M372 314 Q250 372 112 486 M350 312 Q250 356 150 440 M322 312 Q250 340 186 396 M392 320 Q270 398 128 480"
        stroke="#573A38"
        strokeWidth={7}
        strokeLinecap="round"
        fill="none"
      />
      {/* Beak and eye */}
      <Path d="M566 167 L612 143 Q640 141 660 148 Q630 166 598 169 Z" fill="#0B1426" />
      <Path d="M572 163 L612 143 Q640 141 660 148 Z" fill="#6B5450" />
      <Circle cx={527} cy={144} r={20} fill="#F3DCC4" />
      <Circle cx={527} cy={144} r={16.5} fill="#0B1426" />
      <Circle cx={525} cy={135} r={4.5} fill="#FFFFFF" />
      <Path d={HEART} fill="#E03131" transform="translate(602 -14) scale(1.15)" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  // Above the cards and buttons, which have elevation on Android.
  host: { zIndex: 10, elevation: 10 },
  backdrop: { alignItems: 'center', justifyContent: 'center' },
  art: { width: SIZE, height: SIZE },
  phrase: {
    position: 'absolute',
    top: SIZE * 0.2,
    left: SIZE * 0.17,
    right: SIZE * 0.17,
    height: SIZE * 0.4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phraseText: { color: '#FFFFFF', fontSize: 32, fontWeight: '800', textAlign: 'center' },
});
