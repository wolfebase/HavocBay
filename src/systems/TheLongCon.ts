/**
 * S1589 - The Long Con: one lie, four marks.
 * At (-312, 12), on the pavement south of street z = 0 and in the dock yard to its east, 12:00-20:00, on foot: invent ONE story, then sell the
 * SAME story to four gang marks in person. Each dialogue choice either
 * deepens the lie (mark fooled, pays PAY.job) or cracks it (-10 seconds
 * and +10 heat). Fooled all four and the gig bonus pays PAY.gig.
 * Who believed you and who saw through you is saved, so tomorrow the
 * street - and the marks - still remember. game.dialogue / game.phone /
 * game.pedestrians / game.wanted are all probed with ?. and local mark
 * peds are always used, so the con runs with or without them.
 * One blip, at most four mark peds, one stall kit, checks only on
 * dialogue choices.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -312, CZ = 12; // pavement of street z = 0 (12 m off its centre line); props spread east into the dock yard
const NEAR = 300;
const RUN_SECONDS = 240;
const MARKS = 4;
const CRACK_COST = 10;
const CRACK_HEAT = 10;
const SAVE_KEY = 'havocbay-long-con';

interface Lie {
  title: string;
  pitch: string;
  detail: string;
  safe: string;
  slip: string;
}

const LIES: Lie[] = [
  {
    title: 'The Harbour Vault Key',
    pitch: 'I pulled a vault key out of a sunken harbour crate. The safe room opens tonight, before the tide patrol changes.',
    detail: 'The key is stamped with a harbour bell and it only fits the north vault. Bring nothing, just yourselves.',
    safe: 'North vault, bell stamp. I checked it twice.',
    slip: 'It is... the east vault, maybe? The key is stamped with something.',
  },
  {
    title: 'The Mayor Ledger',
    pitch: 'I copied the mayor ledger page listing every bribe on the waterfront. One clean copy can buy a lot of silence.',
    detail: 'Page forty-two, waterfront crew only. The original stays in the mayor desk until Friday.',
    safe: 'Page forty-two. Waterfront crew only.',
    slip: 'Some page. The ledger is in a desk, I think, somewhere uptown.',
  },
  {
    title: 'The Sunken Gold Crate',
    pitch: 'A gold crate went down off the old pier in 1989. Low tide tonight leaves the anchor chain just above the mud.',
    detail: 'Anchor chain, third post from the north end. One pull and the crate surfaces.',
    safe: 'Third post from the north. Anchor chain.',
    slip: 'A post. Maybe north, maybe south. Just pull a chain.',
  },
  {
    title: 'The Empty Convoy Car',
    pitch: 'The armoured convoy parks empty every Thursday at the depot. The driver naps in the cab for exactly eleven minutes.',
    detail: 'Eleven minutes, depot bay two. He always counts his change the same way.',
    safe: 'Bay two, eleven minutes. Same count, every time.',
    slip: 'Bay two or three, ten minutes, give or take. He naps, usually.',
  },
];

interface MarkDef { name: string; hook: string; question: string; }
const MARK_DEFS: MarkDef[] = [
  { name: 'Dario', hook: 'counts every coin twice', question: 'I count every coin twice. What exactly am I getting my hands on?' },
  { name: 'Sable', hook: 'trusts only what she has seen', question: 'I trust only what I have seen. Show me why this is not a story.' },
  { name: 'Rook', hook: 'asks who else knows', question: 'Who else knows about this? If it is just us, why are you telling me?' },
  { name: 'Vega', hook: 'always checks the clock', question: 'When does this happen, exactly? I check the clock. I do not guess.' },
];

interface Mark { model: CharacterModel; def: MarkDef; x: number; z: number; fooled: boolean; done: boolean; remembered: boolean; }

export class TheLongCon implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX + 12, z: CZ, color: '#ffb020', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private starting = false;
  private talking = false;
  private active = false;
  private timeLeft = 0;
  private stage = 0;
  private lie: Lie = LIES[0];
  private marks: Mark[] = [];
  private fooled = 0;
  private cracked = 0;
  private runs = 0;
  private gigs = 0;
  private memory: Record<string, boolean> = {};
  private lastResult = '';

  constructor(private game: Game) {
    (game as any).theLongCon = this;
    this.group.name = 'the-long-con';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CX + 12, y: 0.06, z: CZ, scale: 2.4, color: 0xffb020, owner: this.group });
    this.applyMemory();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'longcon', name: 'LONG CON', glyph: 'L', bg: '#7a4a12',
        rows: () => [
          { t: 'The Long Con', s: this.active ? `Mark ${Math.min(this.stage + 1, MARKS)}/${MARKS} - ${Math.ceil(this.timeLeft)}s left` : '12:00-20:00, one lie for four marks', c: '#ffb020' },
          { t: 'Lie', s: this.lie.title, c: '#ffd23f' },
          { t: this.active ? 'Sell the lie' : 'Start the con', s: this.active ? 'Go to the blip, then tap the prompt' : `${PAY.job} per mark fooled, ${PAY.gig} for all four`, act: () => { if (!this.active) void this.beginWithIntro(); } },
          { t: 'Street memory', s: this.memorySummary(), c: '#ff8a5a' },
          { t: 'Cons', s: `${this.runs} runs - ${this.gigs} all-four gigs`, c: '#ffd23f' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX + 12, z: CZ, rotY: 0, text: 'CON', color: 0xffb020 });
    props.add(this.group, 'desk', { x: CX + 6, z: CZ + 2, rotY: -0.4, text: 'THE LIE' });
    props.add(this.group, 'neon', { x: CX + 12, y: 4.2, z: CZ + 2, text: 'CON', color: 0xffb020 });
    props.add(this.group, 'crates', { x: CX + 18, z: CZ + 2, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 6, z: CZ + 5, rotY: 0.2 });
    props.add(this.group, 'cart', { x: CX + 17, z: CZ + 5, rotY: -0.3, color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX + 14, z: CZ + 2 });
    props.add(this.group, 'bench', { x: CX + 2, z: CZ + 4, rotY: Math.PI / 2 });
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      if (s && typeof s === 'object') {
        if (s.memory && typeof s.memory === 'object') this.memory = s.memory;
        this.runs = Number(s.runs) || 0;
        this.gigs = Number(s.gigs) || 0;
        this.lastResult = typeof s.lastResult === 'string' ? s.lastResult : '';
        if (typeof s.lie === 'number' && LIES[s.lie]) this.lie = LIES[s.lie];
      }
    } catch { /* first run */ }
  }

  private save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ memory: this.memory, runs: this.runs, gigs: this.gigs, lastResult: this.lastResult, lie: LIES.indexOf(this.lie) }));
    } catch { /* private mode */ }
  }

  private applyMemory() {
    const anyBeliever = MARK_DEFS.some((m) => this.memory[m.name] === true);
    const anyDoubter = MARK_DEFS.some((m) => this.memory[m.name] === false);
    this.ring.setColor(anyBeliever && !anyDoubter ? 0xffd23f : anyDoubter ? 0xff5544 : 0xffb020);
  }

  private memorySummary(): string {
    const parts = MARK_DEFS.map((m) => `${m.name}: ${this.memory[m.name] === true ? 'believes' : this.memory[m.name] === false ? 'doubts' : 'unmet'}`);
    return parts.join('  ');
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  private onFootNear(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  busy(): boolean { return this.active; }

  start() { if (!this.disposed && !this.active && !this.starting) this.beginRun(); }
  stop() { if (this.active) this.endRun(false, 'Con called off'); }

  private async beginWithIntro() {
    if (this.disposed || this.active || this.starting || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('THE CON IS CLOSED', 'Opens 12:00-20:00'); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Handler', text: `One lie. Four marks. The story is ${this.lie.title}: ${this.lie.pitch} Tell all four the same story, and do not slip.` },
          { who: 'player', text: 'What do I make?', choice: [{ label: `${PAY.job} per mark fooled, ${PAY.gig} if all four believe`, value: 'yes' }, { label: 'Not today', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (!this.disposed && !this.active) this.beginRun();
  }

  private beginRun() {
    this.clearMarks();
    this.lie = LIES[Math.floor(Math.random() * LIES.length)];
    this.stage = 0; this.fooled = 0; this.cracked = 0;
    this.timeLeft = RUN_SECONDS;
    this.active = true;
    this.spawnMarks();
    this.game.bus.emit('mission', { kind: 'start', id: 'the-long-con', text: `Sell one lie to four marks: ${this.lie.title}` });
    this.game.hud.toast('THE LONG CON', this.lie.title);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnMarks() {
    const spots: [number, number][] = [[CX + 12, CZ + 2], [CX + 24, CZ + 6], [CX + 9, CZ + 14], [CX + 30, CZ + 6]];
    for (let i = 0; i < MARKS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.atan2(CX + 12 - spots[i][0], CZ - spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marks.push({ model: m, def: MARK_DEFS[i], x: spots[i][0], z: spots[i][1], fooled: false, done: false, remembered: this.memory[MARK_DEFS[i].name] === true });
    }
  }

  private clearMarks() {
    for (const m of this.marks) this.group.remove(m.model.object);
    this.marks.length = 0;
  }

  private async talkToMark() {
    if (!this.active || this.talking || this.stage >= MARKS) return;
    const mark = this.marks[this.stage];
    if (!mark || mark.done) return;
    this.talking = true;
    const recall = mark.remembered ? `Last time you believed ${this.lie.title}. This time I am not selling you the same tale twice - ` : '';
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: mark.def.name, text: `${recall}You said: ${this.lie.pitch} ${this.lie.detail} ${mark.def.question}` },
          { who: 'player', text: mark.def.name + ' is watching. Answer:', choice: [{ label: this.lie.safe, value: 'deepen' }, { label: this.lie.slip, value: 'crack' }] },
        ]);
        if (this.disposed || !this.active) { this.talking = false; return; }
        if (pick === 'deepen') this.foolMark(mark);
        else if (pick === 'crack') this.crackMark(mark);
        else this.crackMark(mark);
      } catch { this.foolMark(mark); }
    } else {
      this.foolMark(mark);
    }
    this.talking = false;
  }

  private foolMark(mark: Mark) {
    mark.done = true; mark.fooled = true;
    this.fooled++;
    this.memory[mark.def.name] = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'long con mark fooled' });
    this.game.hud.toast(`${mark.def.name} BELIEVES`, `${PAY.job} dollars - ${this.fooled}/${MARKS} fooled`);
    this.save();
    this.advance();
  }

  private crackMark(mark: Mark) {
    mark.done = true; mark.fooled = false;
    this.cracked++;
    this.timeLeft -= CRACK_COST;
    this.memory[mark.def.name] = false;
    try { this.game.wanted.addHeat(CRACK_HEAT); } catch { /* wanted optional */ }
    this.game.hud.toast(`${mark.def.name} SEES THROUGH IT`, `${CRACK_COST} seconds gone, heat up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(mark.x, 1, mark.z) });
    this.save();
    this.advance();
  }

  private advance() {
    if (this.timeLeft <= 0) { this.endRun(false, 'The lie ran out of time'); return; }
    this.stage++;
    if (this.stage >= MARKS) this.finishCon();
  }

  private finishCon() {
    if (this.fooled >= MARKS) {
      this.gigs++;
      this.lastResult = 'All four believed';
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'long con gig - all four believed' });
      this.game.hud.toast('THE LIE HOLDS', `${PAY.gig} dollars gig bonus - all four believed`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'the-long-con' });
    } else if (this.fooled > 0) {
      this.lastResult = `${this.fooled} believed, ${this.cracked} saw through it`;
      this.game.hud.toast('THE CON ENDS', `${this.fooled}/${MARKS} believed you`);
      this.game.bus.emit('mission', { kind: this.cracked === 0 ? 'pass' : 'fail', id: 'the-long-con' });
    } else {
      this.lastResult = 'Nobody believed';
      this.game.hud.toast('THE LIE DIES', 'Nobody believed you');
      this.game.bus.emit('mission', { kind: 'fail', id: 'the-long-con' });
    }
    this.save();
    this.endRun(true, '');
  }

  private endRun(_finished: boolean, _why: string) {
    if (!this.active) return;
    this.active = false;
    this.runs++;
    this.clearMarks();
    this.applyMemory();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.ring.setVisible(near && !this.active);
    if (!this.active) {
      if (this.openHours() && this.onFootNear(CX + 12, CZ, 4)) {
        (this.game as any).interact?.offer({
          id: 'long-con-start', x: CX + 12, y: 1, z: CZ, r: 4, priority: 3,
          label: `Sell one lie to four marks - ${PAY.job} each, ${PAY.gig} for all four`,
          act: () => void this.beginWithIntro(),
        });
        this.setHud(this.lastResult ? `LAST CON: ${this.lastResult} - ${this.memorySummary()}` : 'One lie, four marks. The street remembers who believed you.');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', 'The marks walk away from the story');
      this.game.bus.emit('mission', { kind: 'fail', id: 'the-long-con' });
      this.lastResult = `${this.fooled}/${MARKS} believed before time ran out`;
      this.save();
      this.endRun(false, 'timeout');
      return;
    }
    for (const m of this.marks) m.model.update(dt);
    const mark = this.marks[this.stage];
    if (!mark) return;
    this.blip.x = mark.x; this.blip.z = mark.z;
    this.game.frameBlips.push(this.blip);
    if (this.onFootNear(mark.x, mark.z, 3.5)) {
      (this.game as any).interact?.offer({
        id: `long-con-mark-${this.stage}`, x: mark.x, y: 1, z: mark.z, r: 3.5, priority: 4,
        label: `Sell the lie to ${mark.def.name} - ${this.lie.title}`,
        act: () => void this.talkToMark(),
      });
      this.setHud(`THE LONG CON ${this.stage + 1}/${MARKS} - ${Math.ceil(this.timeLeft)}s - ${this.fooled} fooled, ${this.cracked} cracked - ${this.lie.title}`);
    } else {
      this.setHud(`THE LONG CON ${this.stage + 1}/${MARKS} - ${Math.ceil(this.timeLeft)}s - ${this.fooled} fooled, ${this.cracked} cracked - follow the blip to ${mark.def.name}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.stage, fooled: this.fooled, cracked: this.cracked, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), marks: this.marks.length, runs: this.runs, gigs: this.gigs, open: this.openHours(), lie: this.lie.title };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearMarks();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).theLongCon;
  }
}
