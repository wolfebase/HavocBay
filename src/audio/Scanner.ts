import type { Game, System } from '../core/Game';

/**
 * Police scanner: while wanted heat is up, dispatch chatter appears as
 * bottom-centre captions, each preceded by a radio squelch. Lines are built
 * from the player's district, vehicle paint + model, heading, star level and
 * the pursuit role mix. DOM is only touched when a new line lands.
 */

interface ColourName { name: string; r: number; g: number; b: number }
const COLOURS: ColourName[] = [
  { name: 'black', r: 0x10, g: 0x10, b: 0x10 }, { name: 'white', r: 0xe8, g: 0xe8, b: 0xe8 },
  { name: 'grey', r: 0x8a, g: 0x8a, b: 0x8a }, { name: 'silver', r: 0xc8, g: 0xc8, b: 0xd0 },
  { name: 'red', r: 0xc0, g: 0x20, b: 0x20 }, { name: 'orange', r: 0xe0, g: 0x70, b: 0x10 },
  { name: 'yellow', r: 0xe8, g: 0xc8, b: 0x20 }, { name: 'green', r: 0x20, g: 0x90, b: 0x30 },
  { name: 'teal', r: 0x10, g: 0x90, b: 0x90 },
  { name: 'blue', r: 0x20, g: 0x40, b: 0xd0 }, { name: 'purple', r: 0x70, g: 0x30, b: 0xb0 },
];

function colourName(hex: number): string {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  let best = COLOURS[0], bd = Infinity;
  for (const c of COLOURS) {
    const d = (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
    if (d < bd) { bd = d; best = c; }
  }
  return best.name;
}

// A line that already opens with a speaker ("Dispatch:" or "Unit <n>:") uses
// that as its speaker (upper case) and the prefix is cut from the text, so the
// caption never shows two speakers. Anything else keeps the fallback prefix.
function splitSpeaker(line: string, fallback: string): { speaker: string; text: string } {
  const m = /^(Dispatch|Unit(?:\s+\d+)?):\s*/i.exec(line);
  if (!m) return { speaker: fallback, text: line };
  const text = line.slice(m[0].length);
  return text ? { speaker: m[1].replace(/\s+/g, ' ').toUpperCase(), text } : { speaker: fallback, text: line };
}

const POS = [
  'Suspect {veh} last seen heading {hdg} through {dist}.',
  'All units: {veh} spotted in {dist}, moving {hdg}.',
  'We have a {veh} on the move in {dist}, heading {hdg}.',
  'Eyes on a {veh} in {dist} — travelling {hdg}.',
  '{veh} reported in {dist}, last heading {hdg}.',
  'Dispatch: {veh} in {dist}, going {hdg}. Keep eyes open.',
  'Unit: confirm {veh} position in {dist}, heading {hdg}.',
  'We are tracking a {veh} through {dist}, {hdg} bound.',
  '{veh} just crossed into {dist}, heading {hdg}.',
  'Suspect vehicle {veh} sighted in {dist}, {hdg} at {spd} km/h.',
  'Traffic cam caught a {veh} in {dist}, heading {hdg}.',
  'Last fix: {veh} in {dist}, {hdg}, {spd} km/h and closing.',
  'Confirming {veh} in {dist} — {hdg}, {spd} km/h.',
  'Suspect {veh} moving {hdg} out of {dist} at {spd} km/h.',
];
const TACTIC = [
  'Unit {n}, cut him off at the next crossing.',
  'Unit {n}, take the inside line and box him in.',
  'Unit {n}, set up ahead — do not let him turn.',
  'Unit {n}, hold the junction, we will roll him up.',
  'Unit {n}, watch the {hdg} exit from {dist}.',
  'Unit {n}, trail at a distance, let the lead unit close.',
  'Unit {n}, prepare to deploy the spike strip on the {hdg} leg.',
  'Unit {n}, sweep the side streets off {dist} now.',
  'Unit {n}, cordon the next block in {dist}.',
  'Unit {n}, do not pit yet — wait for the second unit.',
  'Unit {n}, slow him down with a rolling block.',
  'Unit {n}, stay on the {hdg} corridor, he is not shaking us.',
  'Unit {n}, take point at the next lights in {dist}.',
  'Unit {n}, fan out and cover both turns ahead.',
];
const ROLE = [
  '{role} package is on the {veh} in {dist}.',
  'Role check: {role} on the suspect in {dist}.',
  'We have {role} assigned to the {veh} in {dist}.',
  'Holding {role} formation on the {veh}, {dist}.',
  '{role} units converging on {dist} — stay sharp.',
  'Dispatch confirms {role} coverage in {dist}.',
  'Suspect {veh} in {dist} has {role} pressure on it.',
  'All {role} units: eyes on the {veh} in {dist}.',
];
const SPEED = [
  '{veh} is doing {spd} km/h through {dist} — too fast for that stretch.',
  'Speed check: {spd} km/h for the {veh} in {dist}.',
  '{veh} accelerating in {dist} — now {spd} km/h heading {hdg}.',
  'Unit {n}: {veh} at {spd} km/h, {hdg} bound through {dist}.',
  'We are chasing {spd} km/h in {dist} — keep up, do not lose him.',
  'That {veh} hit {spd} km/h in {dist}. This is getting hot.',
  'Dispatch: {veh} speeding in {dist} at {spd} km/h.',
  'Speeding {veh} in {dist} — {spd} km/h and climbing.',
];
const STAR = [
  'Escalation: {stars} on the {veh} in {dist}. Full response.',
  'Heat is up to {stars} — every unit in {dist} respond.',
  '{stars} confirmed on the suspect in {dist}. No solo pursuits.',
  'Dispatch raising it to {stars} — back units to {dist} now.',
  'Suspect is at {stars}. Air support requested over {dist}.',
  'All units: {stars} in {dist}. Coordinate, do not ram blind.',
  'Heat level {stars} — {veh} in {dist} is a priority.',
  'Command: {stars} on the suspect, {hdg} out of {dist}.',
];
const FOOT = [
  'Suspect on foot in {dist}, heading {hdg}. Foot units, converge.',
  'We lost the car — suspect is on foot in {dist}.',
  'Pedestrian suspect moving {hdg} through {dist}.',
  'Unit {n}: suspect ditched the vehicle, on foot in {dist}.',
  'Suspect on foot in {dist} at {spd} km/h — walkers, pick it up.',
  'Dispatch: suspect on foot, {hdg} bound in {dist}.',
  'On-foot suspect in {dist} — do not let him slip into the crowd.',
  'Suspect running {hdg} through {dist}. Cut off the exits.',
];
const LOST = [
  'All units, suspect lost — resume patrol.',
  'Dispatch: suspect lost in {dist}. Stand down and resume patrol.',
  'Heat cleared. All units, suspect lost — resume patrol.',
  'Suspect lost. Units in {dist}, return to patrol routes.',
];

export class Scanner implements System {
  lines = 0;
  private el: HTMLDivElement;
  private next = 3 + Math.random() * 4;
  private prevLevel = 0;
  private active = false;
  private lastUsed = -1;
  private readonly expiry: number[] = [];

  constructor(private game: Game) {
    (game as any).scanner = this;
    this.el = document.createElement('div');
    this.el.id = 'scanner';
    this.el.style.cssText = 'pointer-events:none;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#5dff8a;text-shadow:0 0 6px rgba(30,255,100,.55),0 1px 2px #000;text-align:center;opacity:.95;max-width:70vw;margin:0 auto;';
    try { game.hud.region('bc').appendChild(this.el); } catch { document.body.appendChild(this.el); }
  }

  debug() {
    return { active: this.active, visible: this.el.childElementCount > 0, lines: this.lines };
  }

  update(dt: number) {
    while (this.expiry.length && performance.now() > this.expiry[0]) { this.expiry.shift(); this.el.firstElementChild?.remove(); }
    const w = this.game.wanted as { level: number } | undefined;
    const level = w?.level ?? 0;
    if (level === 0 && this.prevLevel > 0) this.say(this.pick(LOST), true);
    if (level > 0 && level > this.prevLevel) this.next = Math.min(this.next, 1.2);
    this.prevLevel = level;
    this.active = level > 0;
    if (!level) return;
    this.next -= dt;
    if (this.next <= 0) {
      this.say(this.build(level));
      this.next = 7 + Math.random() * 7;
    }
  }

  private pick(pool: string[]): string {
    let i = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && i === this.lastUsed) i = (i + 1) % pool.length;
    this.lastUsed = i;
    return pool[i];
  }

  private build(level: number): string {
    const p = this.game.player;
    const dist = (() => { try { return this.game.city.districtAt(p.position.x, p.position.z).name; } catch { return 'the bay'; } })();
    const v = p.vehicle;
    let veh = 'suspect on foot', spd = 0, vx = 0, vz = 0;
    if (v) {
      let hex = 0x888888;
      try { hex = (v.bodyMat?.color?.getHex?.() ?? (v.spec as any)?.color ?? 0x888888) as number; } catch { /* keep grey */ }
      veh = `${colourName(hex)} ${v.spec?.name ?? v.kind}`;
      try { const lv = v.body.linvel(); vx = lv.x; vz = lv.z; } catch { vx = 0; vz = 0; }
      spd = Math.round(Math.abs(v.speed) * 3.6);
    } else {
      const vel = (p as any).velocity as { x?: number; z?: number } | undefined;
      vx = vel?.x ?? 0; vz = vel?.z ?? 0;
      spd = Math.round(Math.hypot(vx, vz) * 3.6);
    }
    const hdg = Math.abs(vx) > Math.abs(vz) ? (vx > 0 ? 'E' : 'W') : vz < 0 ? 'N' : 'S';
    const units = (this.game.wanted as any)?.units?.length ?? 0;
    const chase = Math.ceil(units / 4), cut = Math.floor(units / 4), block = cut, watch = units - chase - cut - block;
    const role = `CHASE ${Math.max(1, chase)} · CUT ${cut} · BLOCK ${block} · WATCH ${watch}`;
    const ctx = { veh, dist, hdg, spd: String(spd), stars: '★'.repeat(Math.max(1, level)), n: String(2 + Math.floor(Math.random() * 18)), role };
    const pool = v ? (Math.random() < 0.35 ? POS : Math.random() < 0.45 ? TACTIC : Math.random() < 0.5 ? ROLE : Math.random() < 0.55 ? SPEED : STAR)
      : (Math.random() < 0.6 ? FOOT : POS);
    return this.pick(pool).replace(/\{(\w+)\}/g, (_, k: string) => ctx[k as keyof typeof ctx] ?? '');
  }

  private say(template: string, isLost = false) {
    const p = this.game.player;
    let line = template;
    if (template.includes('{dist}')) {
      try { line = template.replace('{dist}', this.game.city.districtAt(p.position.x, p.position.z).name); } catch { line = template.replace('{dist}', 'the bay'); }
    }
    const fallback = isLost ? 'DISPATCH' : Math.random() < 0.45 ? 'DISPATCH' : `UNIT ${2 + Math.floor(Math.random() * 18)}`;
    const { speaker, text } = splitSpeaker(line, fallback);
    const node = document.createElement('div');
    node.textContent = `${speaker}: ${text}`;
    this.squelch();
    this.el.appendChild(node);
    while (this.el.childElementCount > 3) this.el.firstElementChild?.remove();
    this.lines++;
    this.expiry.push(performance.now() + 6500);
  }

  private squelch() {
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; noise?: () => AudioBuffer | null } | undefined;
      const ctx = eng?.ctx;
      if (!ctx || ctx.state !== 'running' || !eng?.bus || !eng.noise) return;
      const buf = eng.noise(); if (!buf) return;
      const t = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      src.connect(bp); bp.connect(g); g.connect(eng.bus('sfx'));
      src.start(t, Math.random() * 1.5, 0.14); src.stop(t + 0.15);
    } catch { /* audio locked or unavailable: caption still shows */ }
  }
}
