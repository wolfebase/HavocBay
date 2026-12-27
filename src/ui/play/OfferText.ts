// The words on the E button. Features write long lines ("Board the freight - hold - 240s hop, 4 crates, finish +2500 dollars"); the button shows
// what it does and the money: "Board the freight · $2,500". What was cut comes back in `rest` for the card at the start (Interact.fire).
// The one place for this: PlayHud.updatePrompt(). Pure. Test over every text in src: node tools/offer-text.test.mjs
export const MAX = 34;

/** how to press, never what happens: the button itself says Hold */
const HOW = /^(?:e|hold|hold e|press e|tap e|press|hold it|hold still|hold to work(?: to)?|hold e to work|hold [\d.]+ ?s(?:ec(?:onds)?)?|e: [a-z ]+)$/i;
/** in front of the first word */
const KEY = /^\s*(?:(?:press|tap|hold)\s+)?\[?E\]?\s*[-—–:]\s+|^\s*hold(?: e| the (?:button|prompt))? to (?:work (?:to )?)?(?!work\b)/i;
/** a name out of the code: "ferry-mail-bag", with the small word before it */
const SLUG = /(?:\b(?:at|to|from|for|of|the)\s+)?(?<![\w-])[a-z]+(?:-[a-z]+){2,}(?![\w-])/g;
const SMALL = new Set(['up-to-date', 'hand-to-hand', 'jack-in-the-box', 'merry-go-round', 'one-on-one']);
const CASH = /([+-]?)\$?(\d[\d,]*)(?:\s*[-–]\s*\$?(\d[\d,]*))?\s*dollars?\b|([+-]?)\$(\d[\d,]*)(?:\s*[-–]\s*\$?(\d[\d,]*))?/i;
const COST = /\b(entry|rent|fee|deposit|stake)\b/i, END = /\b(finish|pays?|payout|all|gig|takedown|win|to finish|for)\b/i, EACH = /\b(each|an?|per|x|bottle)\b|\bup to\b/i;
const HOURS = /(\d{1,2}):\d\d\s*(?:-|–|to)\s*\d{1,2}:\d\d/;
/** what it does to the player is worth the room beside the price */
const EFFECT = /^[+-]?\s?\d+ (?:HP|stars?|heat|armou?r)$/i;
/** needs a keyboard to mean anything */
const KEYS = /\b[A-Z]\/[A-Z]\b|\bWASD\b/;
/** where a long line can end */
const JOINT = /\s(?:and|to|at|past|from|then|in|into|on|with|through|under|over|near|before|while|for|off|of|toward|towards|alongside|onto)\s/gi;
const DANGLING = /\s(?:and|to|at|past|from|then|in|into|on|with|through|under|over|near|the|an?|of|for|your|its|before|while)$/i;

const num = (s: string) => Number(s.replace(/,/g, '')).toLocaleString('en-US');
const cashOf = (m: RegExpExecArray) => { const a = m[2] ?? m[5], b = m[3] ?? m[6]; return '$' + num(a) + (b ? '–' + num(b) : ''); };
const dollars = (s: string) => s.replace(new RegExp(CASH.source, 'gi'), (...m) => { const a = m[2] ?? m[5], b = m[3] ?? m[6], sign = m[1] ?? m[4]; return (sign === '-' ? '-' : '') + '$' + num(a) + (b ? '–' + num(b) : ''); });
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.:;·—–-]+(?!\d)|[\s,.:;·—–-]+$/g, '').trim();
/** "REPO SEASON" -> "Repo Season" */
const title = (s: string) => s.replace(/[A-Z][A-Z'’]+/g, (w) => w[0] + w.slice(1).toLowerCase());

/** at most n characters, ending at a whole word, if possible before "and", "to", "at" ... */
function short(s: string, n: number): string {
  if (s.length <= n) return s;
  if (/:00\b/.test(s)) { s = s.replace(/(\d):00\b/g, '$1'); if (s.length <= n) return s; }
  const step = / \d+ ?\/ ?\d+$/.exec(s); // "through ring 2/5": how far the player is stays
  if (step && n - step[0].length > 12) { const t = short(s.slice(0, step.index), n - step[0].length); return t + step[0].replace(/ \/ | \/|\/ /, '/'); }
  let at = 0;
  JOINT.lastIndex = 0;
  for (let m = JOINT.exec(s); m && m.index <= n; m = JOINT.exec(s)) { if (m.index >= 9) at = m.index; JOINT.lastIndex = m.index + 1; }
  if (at) return s.slice(0, at);
  let t = s.slice(0, n - 1);
  t = t.slice(0, Math.max(t.lastIndexOf(' '), n > 12 ? 8 : 1)).trimEnd();
  while (DANGLING.test(t)) t = t.replace(DANGLING, '');
  return t + '…';
}

export interface OfferWords { text: string; rest: string }

/** a job giver's line: "Corva · REPO SEASON — $250 · the blurb"; the face beside it says who when there is no room for the name */
function job(s: string): OfferWords | null {
  const m = /^(.+?) · (?:or now: )?(.+?) — (\$[\d,]+)(?: · (.*))?$/.exec(s);
  if (!m) return null;
  const name = title(m[2]), full = `${m[1]} · ${name} · ${m[3]}`;
  if (/· or now: /.test(s)) return { text: short(`Now: ${name}`, MAX - m[3].length - 3) + ` · ${m[3]}`, rest: m[1] };
  return { text: full.length <= MAX ? full : short(name, MAX - m[3].length - 3) + ` · ${m[3]}`, rest: m[4] ?? '' };
}

export function offerText(label: string): OfferWords {
  const src = label.trim();
  const j = job(src);
  if (j) return j;
  const parts: string[] = [];
  const plain = src.replace(KEY, '').replace(SLUG, (w) => (SMALL.has(w) ? w : /[a-z]{2}/i.test(src.replace(KEY, '').replace(w, '').replace(/dollars?/i, '')) ? '' : w.replace(/-/g, ' ')));
  // the parts of the line; brackets are parts of their own
  for (const p of plain.replace(/\s*\(([^)]*)\)/g, ' - $1 - ').split(/\s+[-—–·]+(?:\s+|$)|,\s+|:\s+(?=\D)/)) {
    const t = tidy(tidy(p).replace(/^hold(?: e)? to (?:work to )?(?!work\b)/i, ''));
    if (t && !HOW.test(t)) parts.push(t);
  }
  if (!parts.length) return { text: short(tidy(src) || src, MAX), rest: '' };
  // the first part with a word in it is what the button does
  let h = parts.findIndex((p) => /[a-z]{2}/i.test(p) && !/^[+-]?\$?[\d,]+ dollars?$/i.test(p));
  if (h < 0) h = 0;
  let head = parts[h], from = h;
  if (h > 0 && /^\d+ ?\/ ?\d+$/.test(parts[0])) { head += ' ' + parts[0]; parts[0] = ''; }
  // the one amount that counts: what it costs to begin, else what it pays at the end, else any
  let best = -1, rank = 9, money = '';
  for (let i = 0; i < parts.length; i++) {
    const m = CASH.exec(parts[i]);
    if (!m || /\bunder\b|\bless than\b/i.test(parts[i])) continue;
    const word = COST.exec(parts[i]), after = parts[i].slice(m.index + m[0].length), each = EACH.test(after) && !/for all|to finish/i.test(after);
    const r = word ? 0 : each ? 3 : END.test(parts[i]) ? 1 : 2;
    if (r < rank) { rank = r; best = i; money = word ? `${word[1].toLowerCase()} ${cashOf(m)}` : each ? `${cashOf(m)} each` : cashOf(m); }
  }
  if (best === from) { // "Herd 12 crabs for 80 dollars"
    const m = CASH.exec(head)!, before = tidy(head.slice(0, m.index).replace(/\s(?:for|pays?|finish|x)\s*[+-]?$/i, '')), after = head.slice(m.index + m[0].length);
    if (/[a-z]{2}/i.test(before)) head = before + (/^\s+(?:of|worth)\b/.test(after) ? '' : after && !/^\s+(?:each|an?|per|for|to finish|entry)\b/.test(after) ? ' ' + tidy(after) : '');
    else { head = dollars(head); money = ''; best = -1; }
  }
  head = tidy(dollars(head));
  if (head.length + (money ? money.length + 3 : 0) > MAX) { const t = head.replace(/^Start (?:an? |the )?(?=\S+ \S+)/, ''); if (t !== head) head = t[0].toUpperCase() + t.slice(1); }
  const used = new Set<number>([from]);
  let text = head;
  if (money) {
    const room = MAX - money.length - 3;
    if (head.length <= room || room >= 14) { text = short(head, room) + ' · ' + money; if (best >= 0 && tidy(parts[best].replace(CASH, '').replace(COST, '').replace(/\b(finish|pays?|to finish|each|gig)\b/gi, '')) === '') used.add(best); }
  } else text = short(head, MAX);
  for (let n = 0; n < parts.length * 2; n++) { // one more thing if there is room: when it opens, what it does to the player, or a word that says more
    const i = n % parts.length, p = parts[i];
    if (n < parts.length && !HOURS.test(p) || KEYS.test(p)) continue;
    if (!p || used.has(i) || i === best) continue;
    const hours = HOURS.exec(p), more = hours ? hours[0].replace(/\s*(?:-|to)\s*/, '–') : p;
    if (!(hours || EFFECT.test(p) || (!money && i === from + 1 && !/\d/.test(p))) || text.length + more.length + 3 > MAX || text.endsWith('…')) continue;
    text += ' · ' + more; used.add(i); break;
  }
  const rest: string[] = []; // what did not fit
  if (!text.startsWith(head) && !/^start\b/i.test(parts[from])) rest.push(head);
  for (let i = 0; i < parts.length; i++) if (parts[i] && !used.has(i)) rest.push(tidy(dollars(parts[i])));
  return { text: text.charAt(0).toUpperCase() + text.slice(1), rest: rest.join(' · ') };
}
