// clearing: 24
/**
 * S2652 - Frozen Lake Tug: pull the rope, save the ice.
 * Flat forest plot at (1160, -2110), ground y 76.2, open 09:00-17:00.
 * Entry PAY.petty, 4 minutes. You stand on the south end of a rope across
 * the ice; the rival ped pulls the north end. Hold E to pull - but timing
 * is everything: pull while the rival is leaning back (his windup) to
 * counter him, or in the sweet flex of the ice for a strong safe pull.
 * Pulling while the ice is loaded adds stress; at full stress the ice
 * cracks, you lose PAY.petty and the round. Win 4 rounds for PAY.job,
 * 4 rounds with no crack for PAY.score.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHintCap } from '../ui/KeyHint';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1160, CZ = -2110, GY_FALLBACK = 76.2, NEAR = 300, RUN_TIME = 240;
const ICE_Y = 0.25;                 // top of the ice slab, local to the group
const MAX_ROUNDS = 8, NEED_WINS = 4;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

export class FrozenLakeTug implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cracks!: InstBatch;
  private ring!: import('../render/SharedInst').InstHandle;
  private knot!: THREE.Mesh;
  private rope!: THREE.Mesh;
  private rival: CharacterModel | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private knotMat = mats.unique({ color: 0xd9a13c, roughness: 0.6, emissive: 0xcc8800, emissiveIntensity: 0.4 });
  private gy = GY_FALLBACK;
  private disposed = false;
  private running = false;
  private tug = 0;                  // -1 rival dragged you, +1 you dragged him
  private stress = 0;               // ice load 0..100
  private wins = 0;
  private rounds = 0;
  private cracksHit = 0;
  private runLeft = RUN_TIME;
  private pullCd = 0;
  private rivalNext = 1.6;          // idle countdown to the next windup
  private windup = 0;               // >0: rival is leaning back, about to pull
  private crackFlash = 0;
  private tickAcc = 0;
  private lastBand = -1;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#9fd8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).frozenLakeTug = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.name = 'frozen-lake-tug';
    this.group.position.set(CX, this.gy, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cracks = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1.4, 1.4) });
    this.paintCracks();
    this.ring = inst.add('ring', { x: CX, y: this.gy + ICE_Y + 0.06, z: CZ, scale: 5, color: 0x9fd8ff, owner: this.group });
    // Rival ped on the north end, facing south (+z) towards the player.
    const rival = new CharacterModel(MODELS.man);
    this.rival = rival;
    rival.applyLook(randomLook('worker', false, () => 0.35));
    rival.object.position.set(0, ICE_Y, -9);
    rival.object.rotation.y = 0;
    this.group.add(rival.object);
    rival.whenReady.then(() => { if (!this.disposed) rival.play('idle', 0); }).catch(() => {});
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'frozen-lake-tug', name: 'FROZEN LAKE TUG', glyph: 'T', bg: '#2f6f9f',
        rows: () => [
          { t: 'Frozen Lake Tug', s: this.running ? `${this.wins}/${NEED_WINS} rounds - ice stress ${Math.ceil(this.stress)}` : this.open() ? `Open 09:00-17:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#9fd8ff' },
          { t: 'Start a tug', s: `4 rounds pays ${PAY.job} dollars, no cracks pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private build() {
    const ice: THREE.BufferGeometry[] = [];
    const snow: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    box(snow, 0, -0.08, 0, 48, 0.16, 40);                       // snow field over the forest floor
    box(ice, 0, ICE_Y - 0.2, 0, 34, 0.4, 26);                   // frozen lake slab
    box(ice, 0, ICE_Y + 0.02, 0, 0.35, 0.04, 26);               // centre line
    // crack lines etched across the ice (thin, pale)
    box(ice, -6, ICE_Y + 0.02, -5, 8, 0.03, 0.18);
    box(ice, -4, ICE_Y + 0.02, -2.2, 0.18, 0.03, 4.5);
    box(ice, 5, ICE_Y + 0.02, 1.5, 9, 0.03, 0.16);
    box(ice, 3.5, ICE_Y + 0.02, 4.8, 0.16, 0.03, 4.2);
    box(ice, -5.5, ICE_Y + 0.02, 7, 7, 0.03, 0.16);
    box(ice, -3.5, ICE_Y + 0.02, 9.4, 0.16, 0.03, 3.6);
    box(ice, 6.5, ICE_Y + 0.02, -8.5, 6, 0.03, 0.16);
    // shore rocks / snow mounds at the corners
    for (const [x, z] of [[-17, -13], [17, -13], [-17, 13], [17, 13], [-19, 0], [19, 0]] as const) {
      box(snow, x, 0.12, z, 3.2, 0.35, 3.2);
      box(dark, x, 0.32, z, 1.4, 0.3, 1.2);
    }
    // anchor posts + crossbars at both pull ends, hand bars for the rope
    for (const z of [-10.5, 10.5]) {
      box(wood, -1.6, 0.8, z, 0.3, 1.6, 0.3); box(wood, 1.6, 0.8, z, 0.3, 1.6, 0.3);
      box(wood, 0, 1.6, z, 3.6, 0.25, 0.25);
      box(dark, 0, ICE_Y + 0.15, z, 2.2, 0.3, 0.35);          // hand bar
    }
    const mk = (arr: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!arr.length) return;
      const geo = mergeGeometries(arr, false);
      arr.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(snow, mats.std({ color: 0xeef4fa, roughness: 0.95 }));
    mk(ice, mats.std({ color: 0x9fc8e8, roughness: 0.22, metalness: 0.1 }));
    mk(wood, mats.look('wood'));
    mk(dark, mats.std({ color: 0x3a3f46, roughness: 0.7, metalness: 0.4 }));
    // rope: one cylinder along z, sag-free line from hand bar to hand bar
    const ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6).rotateX(Math.PI / 2);
    this.geos.push(ropeGeo);
    this.rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0x8a6a40, roughness: 0.9 }));
    this.rope.scale.set(1, 1, 21); this.rope.position.set(0, ICE_Y + 0.55, 0);
    this.rope.castShadow = false;
    this.group.add(this.rope);
    // knot: the marker that slides with the tug
    const knotGeo = new THREE.BoxGeometry(0.55, 0.3, 0.9).toNonIndexed();
    this.geos.push(knotGeo);
    this.knot = new THREE.Mesh(knotGeo, this.knotMat);
    this.knot.position.set(0, ICE_Y + 0.55, 0);
    this.knot.castShadow = false;
    this.group.add(this.knot);
    props.add(this.group, 'tent', { x: 12, z: 10, rotY: -0.4 });
    props.add(this.group, 'stall', { x: -12, z: 10, rotY: 0.35, text: 'ICE\nTUG', color: 0x9fd8ff });
    props.add(this.group, 'lamp', { x: -11, z: -12 });
    props.add(this.group, 'floodlight', { x: 12, z: -12, rotY: 0.6 });
    props.add(this.group, 'crates', { x: -13, z: -12, rotY: 0.4, color: 0x9fd8ff });
    props.add(this.group, 'barrels', { x: 13, z: 12, color: 0x9fd8ff });
  }

  private paintCracks() {
    const band = this.crackFlash > 0 ? 3 : this.stress >= 70 ? 2 : this.stress >= 35 ? 1 : 0;
    if (band === this.lastBand) return;
    this.lastBand = band;
    const zs = [-6.5, -2.2, 2.2, 6.5];
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(0, ICE_Y + 0.07, zs[i]);
      this.cracks.setMatrixAt(i, _m);
      this.cracks.setColorAt(i, _c.setHex(band === 3 ? 0xffffff : band === 2 ? 0xff4433 : band === 1 ? 0xffc833 : 0x7fc4ff));
    }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: _pos.set(CX, this.gy + 1, CZ) });
  }

  private phase(): number { return (this.game.time % 3.4) / 3.4; }
  private sweet(): boolean { const p = this.phase(); return p >= 0.25 && p < 0.55; }

  start() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'frozen lake tug entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true;
    this.tug = 0; this.stress = 0; this.wins = 0; this.rounds = 0; this.cracksHit = 0;
    this.runLeft = RUN_TIME; this.pullCd = 0; this.windup = 0; this.rivalNext = 1.6; this.crackFlash = 0; this.tickAcc = 0; this.lastBand = -1;
    this.game.player.frozen = true;
    this.game.player.position.set(CX, this.gy + ICE_Y, CZ + 9);
    this.game.player.facing = Math.PI;
    try { this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.paintCracks();
    this.game.bus.emit('mission', { kind: 'start', id: 'frozen-lake-tug', text: 'Pull in the sweet flex - counter his lean' });
    this.game.hud.toast('FROZEN LAKE TUG', `${keyHintCap('E', true)} to pull - time it with his lean`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.windup = 0; this.tug = 0; this.stress = 0; this.crackFlash = 0; this.lastBand = -1;
    this.paintCracks();
    this.setHud('');
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.game.player.position.set(CX + 12, this.gy, CZ + 12);
  }

  private resetRound() {
    this.tug = 0; this.stress = 0; this.pullCd = 0.4; this.windup = 0;
    this.rivalNext = 1.4 + Math.random() * 0.8;
    this.paintCracks();
  }

  private finish() {
    if (this.wins >= NEED_WINS) {
      const clean = this.cracksHit === 0;
      const amount = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount, reason: clean ? 'frozen lake tug, flawless' : 'frozen lake tug, four rounds' });
      this.game.hud.toast(clean ? 'FLAWLESS TUG!' : 'TUG WON!', `+${amount} dollars - ${this.wins} rounds, ${this.cracksHit} cracks`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'frozen-lake-tug' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.6);
    } else {
      this.game.hud.toast('TUG OVER', `${this.wins}/${NEED_WINS} rounds won - no payout`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'frozen-lake-tug' });
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    }
    this.stop();
  }

  private roundOver(lost: boolean, cracked: boolean) {
    this.rounds++;
    if (cracked) {
      this.cracksHit++;
      const lostCash = takeUpTo(this.game, PAY.petty, 'ice crack');
      this.game.hud.toast('ICE CRACKS!', `-${lostCash} dollars - round lost, ice re-frozen`);
      this.crackFlash = 1.4;
      this.sound('/assets/audio/kenney-impact-sounds/impactGlass_medium_001.ogg', 0.6);
    } else if (lost) {
      this.game.hud.toast('RIVAL TAKES IT', 'He dragged you off the ice');
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    } else {
      this.wins++;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'frozen-lake-tug', text: `Round won ${this.wins}/${NEED_WINS}` });
      this.game.hud.toast(`ROUND WON ${this.wins}/${NEED_WINS}`, this.cracksHit === 0 ? 'No cracks - keep it clean for the big pay!' : 'Keep pulling!');
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    }
    if (this.wins >= NEED_WINS || this.rounds >= MAX_ROUNDS) { this.finish(); return; }
    this.resetRound();
  }

  private doPull() {
    if (!this.running || this.pullCd > 0) return;
    this.pullCd = 0.45;
    if (this.windup > 0) {
      // Counter: catch the rival mid-lean and steal his pull.
      this.windup = 0; this.rivalNext = 1.5 + Math.random() * 0.9;
      this.tug += 0.3; this.stress += 2;
      this.game.hud.toast('COUNTER!', 'Caught his lean - big gain');
      this.sound('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.6);
    } else if (this.sweet()) {
      this.tug += 0.32; this.stress += 3;
      this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    } else {
      // Loaded ice: weak pull, and the strain builds towards a crack.
      this.tug += 0.15; this.stress += 24;
      this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
    }
    if (this.stress >= 100) { this.stress = 100; this.roundOver(true, true); return; }
    if (this.tug >= 1) { this.tug = 1; this.roundOver(false, false); return; }
    if (this.tug <= -1) { this.tug = -1; this.roundOver(true, false); }
    this.paintCracks();
  }

  private rivalPull() {
    this.tug -= 0.24 + Math.random() * 0.12;
    this.stress += 14;
    if (this.rival) { try { this.rival.play('punch', 0.08, true); } catch { /* not ready */ } }
    this.sound('/assets/audio/kenney-impact-sounds/impactGeneric_light_002.ogg', 0.5);
    if (this.stress >= 100) { this.stress = 100; this.roundOver(true, true); return; }
    if (this.tug <= -1) { this.tug = -1; this.roundOver(true, false); return; }
    if (this.tug >= 1) { this.tug = 1; this.roundOver(false, false); return; }
    this.paintCracks();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.stop(); this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // Rival ped follows the rope and leans during windup.
    if (this.rival) {
      const targetZ = -9 + this.tug * 3;
      this.rival.object.position.set(0, ICE_Y, targetZ);
      this.rival.object.rotation.x = this.running && this.windup > 0 ? -0.18 : 0;
      if (dx * dx + dz * dz < 120 * 120) this.rival.update(d);
    }
    this.knot.position.z = this.tug * 5.5;
    if (!this.running) {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - (CX + 12)) ** 2 + (p.z - (CZ + 10)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'frozen-lake-tug-start', x: CX + 12, y: this.gy + 1, z: CZ + 10, r: 6, priority: 3,
          label: `Start Frozen Lake Tug - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    // 10 Hz gameplay tick: rival schedule, stress decay, clock, HUD.
    this.tickAcc += d;
    this.pullCd -= d;
    if (this.crackFlash > 0) this.crackFlash -= d;
    if (this.tickAcc < 0.1) {
      (this.game as any).interact?.offer({
        id: 'frozen-lake-tug-pull', x: CX, y: this.gy + ICE_Y + 1, z: CZ + 9, r: 5, priority: 6, hold: 0.4,
        label: 'Pull the rope - hold',
        act: () => this.doPull(),
      });
      return;
    }
    this.tickAcc = 0;
    if (this.windup > 0) {
      this.windup -= 0.1;
      if (this.windup <= 0) { this.windup = 0; this.rivalNext = 1.6 + Math.random() * 1.0; this.rivalPull(); if (!this.running) return; }
    } else {
      this.rivalNext -= 0.1;
      if (this.rivalNext <= 0) { this.windup = 0.85; this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.35); }
    }
    if (!this.running) return;
    this.stress = Math.max(0, this.stress - 1.2);
    this.runLeft -= 0.1;
    if (this.runLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.wins}/${NEED_WINS} rounds won`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'frozen-lake-tug' });
      this.stop(); return;
    }
    this.paintCracks();
    const hint = this.windup > 0 ? 'RIVAL LEANING - PULL NOW!' : this.sweet() ? 'SWEET FLEX - PULL!' : 'ICE LOADED - WAIT';
    this.setHud(`TUG ${this.wins}/${NEED_WINS} WINS - ${hint} - stress ${Math.ceil(this.stress)} - ${Math.ceil(this.runLeft)}s`);
    (this.game as any).interact?.offer({
      id: 'frozen-lake-tug-pull', x: CX, y: this.gy + ICE_Y + 1, z: CZ + 9, r: 5, priority: 6, hold: 0.4,
      label: `Pull the rope - hold - ${hint}`,
      act: () => this.doPull(),
    });
  }

  debug() {
    return { active: this.running, visible: this.group.visible, wins: this.wins, rounds: this.rounds, cracks: this.cracksHit, tug: Math.round(this.tug * 100) / 100, stress: Math.ceil(this.stress), runLeft: Math.max(0, Math.ceil(this.runLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* player gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.knotMat.dispose();
    try { this.cracks.dispose(); this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).frozenLakeTug;
  }
}
