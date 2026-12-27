import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is decoding: street peds gossip one slang word each, the corner
// phrase needs four words in the right order. Recite it right and the corner
// is yours; a wrong word resets the phrase, costs 10 s, adds 10 heat and
// brings a rival ped - so you collect gossip instead of fighting.
const CX = 348, CZ = 11; // hub: 20 m east of the x=328 road, 11 m off the z = 0 road
const NEAR = 300;
const RUN_T = 240;

interface Corner { x: number; z: number; name: string }
const CORNERS: Corner[] = [
  { x: 348, z: 11, name: 'Hub Corner' },
  { x: 426, z: 23, name: 'East Corner' },
  { x: 258, z: 23, name: 'West Corner' },
  { x: 348, z: 101, name: 'North Corner' },
];
const PHRASES: string[][] = [
  ['velvet', 'harbour', 'second', 'static'],
  ['copper', 'lantern', 'soft', 'weather'],
  ['marble', 'ferry', 'quiet', 'ticket'],
  ['silver', 'market', 'loud', 'signal'],
];
const ALL_WORDS = PHRASES.flat();
const GOSSIP_OFFS: [number, number][] = [[-3, 0.5], [-1, 2.5], [1, 2.5], [3, 0.5]];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Gossiper { model: CharacterModel | null; x: number; z: number; slot: number; learned: boolean }
interface Ambient { model: CharacterModel | null; x: number; z: number; dir: number }

export class TurfTranslator implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private cornerBatch!: InstBatch;
  private orbBatch!: InstBatch;
  private dirty = true;
  private run = false;
  private starting = false;
  private reciting = false;
  private talking = false;
  private left = 0;
  private order: number[] = [];
  private target = 0; // index into this.order
  private claimed = new Set<number>();
  private gossipers: Gossiper[] = [];
  private ambients: Ambient[] = [];
  private rival: { model: CharacterModel | null; x: number; z: number; life: number } | null = null;
  private tickAcc = 0;

  constructor(private game: Game) {
    (game as any).turfTranslator = this;
    this.group.name = 'turf-translator';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI, text: 'TALK', color: 0xffb020 });
    props.add(this.group, 'tent', { x: CX + 8, z: CZ + 1, rotY: Math.PI, color: 0xff5c39 });
    props.add(this.group, 'neon', { x: CX - 6, y: 4.2, z: CZ, rotY: Math.PI, text: 'TALK', color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 1, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX + 4, z: CZ + 2, color: 0x8a6a40 });
    props.add(this.group, 'bench', { x: CX + 11, z: CZ, rotY: Math.PI });
    for (const c of CORNERS) props.add(this.group, 'lamp', { x: c.x - 4, z: c.z, color: 0xffd98a });
    this.cornerBatch = inst.batch('ring', CORNERS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2) });
    this.orbBatch = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    for (let i = 0; i < 4; i++) this.makeGossiper(i);
    for (let i = 0; i < 3; i++) this.makeAmbient(322 + i * 16, i % 2 === 0 ? 1 : -1);
    this.refreshBatch();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'turf', name: 'TALK', glyph: 'T', bg: '#b8860b',
          rows: () => [
            { t: 'Turf Translator', s: this.run ? `Corner ${this.claimed.size + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? 'Open 16:00-23:00 - learn the street' : 'Opens 16:00', c: '#ffd98a' },
            { t: 'Start a run', s: `Claim all 4 - ${PAY.gig} dollars`, act: () => void this.startRun() },
          ],
        });
      } catch { /* phone optional */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 23; }
  busy() { return this.run; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(x: number, z: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }
  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* wanted optional */ } }
  }
  private currentCorner(): Corner { return CORNERS[this.order[this.target] ?? 0]; }
  private currentPhrase(): string[] { return PHRASES[this.order[this.target] ?? 0]; }
  private learnedCount(): number { let n = 0; for (const g of this.gossipers) if (g.learned) n++; return n; }

  private makeModel(i: number, female: boolean, look: 'casual' | 'gang' = 'casual'): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(look, female, () => 0.15 + i * 0.11));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      return m;
    } catch { return null; }
  }
  private makeGossiper(slot: number) {
    const g: Gossiper = { model: this.makeModel(slot, slot % 2 === 1), x: CX, z: CZ, slot, learned: false };
    if (g.model) { g.model.object.position.set(CX, 0, CZ); g.model.object.rotation.y = Math.PI; }
    this.gossipers.push(g);
  }
  private makeAmbient(x: number, dir: number) {
    const a: Ambient = { model: this.makeModel(this.ambients.length + 4, this.ambients.length % 2 === 1), x, z: CZ + 3, dir };
    if (a.model) { a.model.object.position.set(x, 0, a.z); a.model.object.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
    this.ambients.push(a);
  }
  private placeGossipers() {
    const c = this.currentCorner();
    for (const g of this.gossipers) {
      g.x = c.x + GOSSIP_OFFS[g.slot][0]; g.z = c.z + GOSSIP_OFFS[g.slot][1]; g.learned = false;
      if (g.model) { g.model.object.position.set(g.x, 0, g.z); g.model.object.rotation.y = Math.PI; }
    }
    this.dirty = true;
  }
  private refreshBatch() {
    for (let i = 0; i < CORNERS.length; i++) {
      _m.makeTranslation(CORNERS[i].x, 0.05, CORNERS[i].z);
      this.cornerBatch.setMatrixAt(i, _m);
      const isTarget = this.run && this.order[this.target] === i;
      this.cornerBatch.setColorAt(i, _col.setHex(this.claimed.has(i) ? 0x3cdc5a : isTarget ? 0xffb020 : 0x8a94a6));
    }
    for (const g of this.gossipers) {
      _m.makeTranslation(g.x, 1.9, g.z);
      this.orbBatch.setMatrixAt(g.slot, _m);
      this.orbBatch.setColorAt(g.slot, _col.setHex(g.learned ? 0x3cdc5a : this.run ? 0xffb020 : 0xff5c39));
    }
    this.dirty = false;
  }

  start() { void this.startRun(); }
  stop() { this.endRun(false); }

  private async startRun() {
    if (this.run || this.starting) return;
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Street Talk', text: 'Four corners, four phrases. The gossipers know one word each - hear them all, then recite in order. Wrong word: rival shows up, heat rises.' },
        { who: 'player', text: 'Teach me the street.', choice: [{ label: 'Start the run', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick !== 'yes') { this.starting = false; return; }
    }
    this.starting = false;
    if (this.run || this.disposed) return;
    const crowd = (this.game as any).pedestrians?.peds as { position: THREE.Vector3 }[] | undefined;
    if (crowd?.length) {
      let near = 0;
      for (const p of crowd) if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 3600) near++;
      if (near >= 2) this.game.hud.toast('STREET TALKING', `${near} locals nearby - the gossip is thick`);
    }
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp;
    }
    this.target = 0; this.claimed.clear(); this.run = true; this.left = RUN_T; this.tickAcc = 0;
    this.placeGossipers();
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-translator', text: 'Learn the phrases, claim all 4 corners' });
    this.game.hud.toast('TURF TRANSLATOR', `First corner: ${this.currentCorner().name} - hear the gossipers`);
    this.sound(CX, CZ);
  }

  private async hear(g: Gossiper) {
    if (!this.run || this.talking || g.learned) return;
    this.talking = true;
    const word = this.currentPhrase()[g.slot];
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      await dlg.play([{ who: 'Gossiper', text: `Psst. The phrase runs: ... "${word}" ... don't tell the corner crew.` }]).catch(() => {});
    }
    this.talking = false;
    if (this.disposed || !this.run) return;
    g.learned = true; this.dirty = true;
    this.game.hud.toast('GOSSIP LEARNED', `"${word}" - ${this.learnedCount()}/4 words for ${this.currentCorner().name}`);
    this.sound(g.x, g.z);
  }

  private async recite() {
    if (!this.run || this.reciting) return;
    if (this.learnedCount() < 4) {
      this.game.hud.toast('NOT READY', `Hear all 4 gossipers first - ${this.learnedCount()}/4 words`);
      return;
    }
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.claimCorner(); return; }
    this.reciting = true;
    const phrase = this.currentPhrase();
    for (let step = 0; step < 4; step++) {
      const pool = ALL_WORDS.filter((w) => !phrase.includes(w));
      const picks: string[] = [phrase[step]];
      while (picks.length < 3) {
        const w = pool[Math.floor(Math.random() * pool.length)];
        if (!picks.includes(w)) picks.push(w);
      }
      for (let i = picks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = picks[i]; picks[i] = picks[j]; picks[j] = tmp;
      }
      const pick = await dlg.play([
        { who: 'Corner Crew', text: `${this.currentCorner().name} - word ${step + 1} of 4. What comes next?` },
        { who: 'player', text: 'I got this.', choice: picks.map((w) => ({ label: w, value: w })) },
      ]).catch(() => null);
      if (this.disposed || !this.run) { this.reciting = false; return; }
      if (pick !== phrase[step]) { this.reciting = false; this.wrongWord(step); return; }
    }
    this.reciting = false;
    this.claimCorner();
  }

  private wrongWord(step: number) {
    this.left = Math.max(0, this.left - 10);
    this.addHeat(10);
    this.spawnRival();
    this.game.hud.toast('WRONG WORD', `Phrase reset - -10s, +10 heat. Rival at ${this.currentCorner().name}`);
    this.sound(this.currentCorner().x, this.currentCorner().z);
  }

  private spawnRival() {
    if (this.rival?.model) {
      this.group.remove(this.rival.model.object);
      this.rival = null;
    }
    const c = this.currentCorner();
    const m = this.makeModel(9, false, 'gang');
    if (m) {
      m.object.position.set(c.x + 5, 0, c.z + 2); m.object.rotation.y = Math.PI;
      this.rival = { model: m, x: c.x + 5, z: c.z + 2, life: 15 };
    }
  }

  private claimCorner() {
    const idx = this.order[this.target];
    this.claimed.add(idx);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'turf translator corner' });
    this.game.hud.toast(`${this.currentCorner().name} CLAIMED`, `+${PAY.job} dollars - ${this.claimed.size}/4 corners`);
    this.sound(this.currentCorner().x, this.currentCorner().z);
    if (this.claimed.size >= 4) {
      this.run = false;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turf translator - all corners' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'turf-translator' });
      this.game.hud.toast('ALL CORNERS YOURS', `Gig bonus +${PAY.gig} dollars`);
      this.setHud('');
      this.dirty = true;
      return;
    }
    this.target++;
    this.placeGossipers();
    this.game.hud.toast('NEXT CORNER', this.currentCorner().name);
  }

  private endRun(silent: boolean) {
    if (!this.run) return;
    this.run = false;
    if (!silent) this.game.bus.emit('mission', { kind: 'abandon', id: 'turf-translator' });
    this.setHud('');
    this.dirty = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.dirty) this.refreshBatch();
    for (const g of this.gossipers) g.model?.update(dt);
    for (const a of this.ambients) {
      a.x += a.dir * 1.2 * dt;
      if (a.x > 376) a.dir = -1; else if (a.x < 320) a.dir = 1;
      if (a.model) { a.model.object.position.set(a.x, 0, a.z); a.model.object.rotation.y = a.dir > 0 ? Math.PI / 2 : -Math.PI / 2; a.model.update(dt); }
    }
    if (this.rival) {
      const r = this.rival, rm = r.model;
      if (!rm) { this.rival = null; }
      else {
      r.life -= dt;
      const p = this.game.player.position;
      const ddx = p.x - r.x, ddz = p.z - r.z;
      if (ddx * ddx + ddz * ddz > 36) {
        const len = Math.hypot(ddx, ddz) || 1;
        r.x += (ddx / len) * 3.2 * dt; r.z += (ddz / len) * 3.2 * dt;
        rm.object.rotation.y = Math.atan2(ddx, ddz);
      }
      rm.object.position.set(r.x, 0, r.z);
      rm.update(dt);
      if (r.life <= 0) { this.group.remove(rm.object); this.rival = null; }
      }
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearHub = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.run) {
      if (onFoot && this.open() && !this.starting && nearHub) {
        (this.game as any).interact?.offer({ id: 'turf-translator-start', x: CX, y: 1, z: CZ, r: 4, priority: 3, label: `Learn the street - ${PAY.gig} dollars if all 4 corners`, act: () => void this.startRun() });
      } else if (nearHub && !this.open()) {
        this.setHud('TURF TRANSLATOR - opens 16:00, runs to 23:00');
      } else this.setHud('');
      return;
    }
    this.blip.x = this.currentCorner().x; this.blip.z = this.currentCorner().z;
    this.game.frameBlips.push(this.blip);
    if (onFoot) {
      for (const g of this.gossipers) {
        if (!g.learned && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({ id: `turf-gossip-${g.slot}`, x: g.x, y: 1, z: g.z, r: 3.5, priority: 4, label: 'Hear the gossip', act: () => void this.hear(g) });
        }
      }
      const c = this.currentCorner();
      if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 16) {
        (this.game as any).interact?.offer({ id: 'turf-recite', x: c.x, y: 1, z: c.z, r: 4, priority: 5, label: `Recite the phrase (${this.learnedCount()}/4 learned) - ${PAY.job} dollars`, act: () => void this.recite() });
      }
    }
    this.left -= dt;
    if (this.left <= 0) {
      this.run = false;
      this.game.hud.toast('TIME UP', `${this.claimed.size}/4 corners claimed - no gig`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-translator' });
      this.dirty = true;
      this.setHud('');
      return;
    }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      this.setHud(`TURF ${this.claimed.size}/4 - ${this.currentCorner().name} ${this.learnedCount()}/4 words - ${Math.ceil(this.left)}s`);
    }
  }

  debug() {
    return {
      active: this.run, visible: this.group.visible, open: this.open(),
      claimed: this.claimed.size, target: this.run ? this.currentCorner().name : '',
      learned: this.learnedCount(), left: Math.ceil(this.left), busy: this.run,
      peds: this.gossipers.length + this.ambients.length + (this.rival ? 1 : 0),
    };
  }

  dispose() {
    this.disposed = true;
    this.endRun(true);
    this.cornerBatch.dispose();
    this.orbBatch.dispose();
    this.game.gfx.scene.remove(this.group); // PropKit / CharacterModel assets are shared: do not dispose
    this.hud?.remove();
    delete (this.game as any).turfTranslator;
  }
}
