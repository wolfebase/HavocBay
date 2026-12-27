// The same texts for a player with a controller: "Hold E to dig" -> "Hold X to dig" (or the PlayStation sign). Pure, tested in tools/pad-map.test.mjs
import { padSymbol } from '../../core/PadMap';

const KEYS = 'E|F|Z|R|C|H|X|Y|G|J|SPACE|SHIFT|TAB|BACKSPACE|WASD';
const ANY = new RegExp(`\\b(?:press|hit|tap|hold|use|push)\\s+(?:the\\s+)?\\[?(?:${KEYS})\\b|\\bWASD\\b|\\[[EF]\\]|\\bSPACE\\b|^\\s*[EF]\\s*[-—–:]\\s|[-,;:] E (?:to|alongside|at|near|by|on|in|for|when|beside|inside)\\b`, 'i');
const VERB = new RegExp(`\\b(press|hit|tap|push|hold|use)\\s+(?:the\\s+)?\\[?(${KEYS})\\b\\]?(?:\\s+key\\b)?`, 'gi');
const CODE: Record<string, string> = { SPACE: 'Space', TAB: 'Tab' };
/** keys that D-pad down stands for (PadControls.specialKey) */
const DOWN = /^(Y|G|J|X|BACKSPACE)$/;

function name(k: string): string {
  if (k === 'WASD') return 'the left stick';
  if (k === 'SHIFT') return 'RB';
  if (k === 'H') return padSymbol('KeyC'); // horn
  return DOWN.test(k) ? 'D-pad down' : padSymbol(CODE[k] ?? 'Key' + k);
}

export function padText(s: string): string {
  if (!s || !ANY.test(s)) return s;
  return s
    .replace(VERB, (all, verb: string, k: string) => (k.length === 1 && k !== k.toUpperCase() ? all : `${verb} ${name(k.toUpperCase())}`)) // "use a", "hit c...": words, not keys
    .replace(/^(\s*)([EF])(?=\s*[-—–:]\s)/, (_, a: string, k: string) => a + name(k))
    .replace(/([-,;:]) E (?=(?:to|alongside|at|near|by|on|in|for|when|beside|inside)\b)/g, (_, a: string) => `${a} ${name('E')} `)
    .replace(/\[([EF])\]/g, (_, k: string) => `[${name(k)}]`)
    .replace(/\bWASD\b/g, 'the left stick').replace(/\bSPACE\b/g, name('SPACE'));
}
