// Touch players have no keys. Features write "Hold E to dig" or "press F to board" (~1000 strings); every place that puts such a
// text on a phone screen runs it through touchText(), which names the on-screen control that does the same (see TouchControls.ts).
import { IS_TOUCH } from '../../core/Tier';
import { PAD } from '../../core/PadMap';
import { padText } from './padText';

const ANY = /[-,;:] E (?:to|alongside|at|near|by|on|in|for|when|beside|inside)\b|\b(?:press|hit|tap|hold|use|push)\s+\[?(?:E|F|Z|M|R|C|X|SPACE|SHIFT|WASD)\b|\bWASD\b|\[[EF]\]|\(F\)|\bpress [1-9]\b|\bSPACE\b|^\s*[EF]\s*[-—–:]\s/i;
/** key -> [name of the control] as the button shows it */
const BTN: Record<string, string> = { F: 'CAR', Z: 'PHONE', M: 'MAP', R: 'RELOAD', C: 'DUCK', X: 'WPN', SPACE: 'JUMP', SHIFT: 'RUN', WASD: 'the stick' };

/** same text with on-screen controls in place of keys; unchanged with a keyboard */
export function touchText(s: string): string {
  if (PAD.on) return padText(s);
  if (!IS_TOUCH || !s || !ANY.test(s)) return s;
  return s
    .replace(/\b(press|hit|tap|push|hold|use)\s+(?:the\s+)?\[?(E|F|Z|M|R|C|X|SPACE|SHIFT|WASD)\b\]?(?:\s+key\b)?/gi, (all, verb: string, k: string) => {
      const key = k.toUpperCase();
      if (key.length === 1 && k !== key) return all; // "use a", "hit c...": words, not keys
      const caps = verb === verb.toUpperCase(), hold = /hold/i.test(verb), name = key === 'E' ? (caps ? 'THE BUTTON' : 'the button') : caps ? BTN[key].toUpperCase() : BTN[key];
      const v = key === 'WASD' ? 'use' : hold ? 'hold' : 'tap';
      return `${caps ? v.toUpperCase() : verb[0] === verb[0].toUpperCase() ? v[0].toUpperCase() + v.slice(1) : v} ${name}`;
    })
    .replace(/^\s*E\s*[-—–:]\s*/, '').replace(/^\s*F\s*([-—–:])/, 'CAR $1')
    .replace(/([-,;:]) E (?=(?:to|alongside|at|near|by|on|in|for|when|beside|inside)\b)/g, '$1 the button ')
    .replace(/\[E\]\s*/g, '').replace(/\[F\]/g, 'CAR').replace(/\(F\)/g, '(CAR)').replace(/\bpress [1-9]\b/gi, 'tap WPN')
    .replace(/\bWASD\b/g, 'the stick').replace(/\bSPACE\b/g, 'JUMP');
}
