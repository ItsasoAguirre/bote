/**
 * One emoji as the user sees it: flags, keycaps (1️⃣), skin tones and sequences joined with
 * ZWJ (👩‍👩‍👧) count as a single emoji.
 */
const EMOJI =
  /\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}️?\p{Emoji_Modifier}?[\u{E0020}-\u{E007F}]*(?:‍\p{Extended_Pictographic}️?\p{Emoji_Modifier}?)*/gu;

/** Every emoji in the text, in order. Anything else (letters, spaces…) is left out. */
export function emojisIn(text: string): string[] {
  return text.match(EMOJI) ?? [];
}

/**
 * For a field that holds a single emoji: given what it held before and its new text, the emoji
 * to keep. Typing a new emoji replaces the old one (no need to delete it first), other characters
 * are ignored and only emptying the field clears it.
 */
export function replaceEmoji(previous: string, text: string): string {
  if (text === '') return '';
  const found = emojisIn(text);
  // Only letters or spaces (even typed over the selected emoji): keep the emoji there was.
  if (found.length === 0) return previous;
  // The new text is the old emoji plus what was typed or pasted, so drop one copy of the old one.
  const old = found.indexOf(previous);
  if (old !== -1 && found.length > 1) found.splice(old, 1);
  return found[found.length - 1];
}
