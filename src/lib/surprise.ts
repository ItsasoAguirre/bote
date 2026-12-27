/** What a member can get when opening the group (table `member_surprises`). */
export type SurpriseConfig = { phrases: string[]; minDays: number; maxDays: number };

/** A plain heart, a robin, or a heart with a phrase inside. */
export type Surprise = { kind: 'heart' | 'robin' } | { kind: 'phrase'; text: string };

/** Kept on the device: when the next one is due, and the last one shown. */
export type SurpriseState = { nextAt: number; last: string };

const DAY_MS = 24 * 60 * 60 * 1000;

const keyOf = (s: Surprise) => (s.kind === 'phrase' ? `phrase:${s.text}` : s.kind);

/** The first time there is no state yet, so it is due right away. */
export function isDue(state: SurpriseState | null, now: number): boolean {
  return !state || now >= state.nextAt;
}

/** Picks one at random, never the same twice in a row, and when the next one is due. */
export function drawSurprise(
  config: SurpriseConfig,
  last: string | undefined,
  now: number,
  random: () => number = Math.random,
): { surprise: Surprise; state: SurpriseState } {
  const all: Surprise[] = [
    { kind: 'heart' },
    { kind: 'robin' },
    ...config.phrases.map((text) => ({ kind: 'phrase' as const, text })),
  ];
  const options = all.filter((s) => keyOf(s) !== last);
  const surprise = options[Math.floor(random() * options.length)];
  const days = config.minDays + random() * (config.maxDays - config.minDays);
  return { surprise, state: { nextAt: now + days * DAY_MS, last: keyOf(surprise) } };
}
