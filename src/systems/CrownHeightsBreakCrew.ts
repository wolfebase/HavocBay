/**
 * S3204 Crown Heights Break Crew - the floor lights one square per beat.
 * 6 x 6 warm stone tiles on the (-16, -12) pavement of street z = 0,
 * ground y 0. At 112 bpm one tile glows amber per beat. Hold the offer on
 * the glowing tile to score; holding a dark tile costs 10 s of lockout.
 * 12 points pays PAY.job. One mirror ped repeats your last tile move.
 * Hours 17:00-23:00, unchanged.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = -16, CZ = -12; // pavement centre, street z = 0, ground y 0
const NEAR = 300;
const TILE = 1.1, GRID = 6, NEED = 12, HOLD_S = 0.5, PENALTY_S = 10;
const BPM = 112, BEAT = 60 / BPM;
const ORIGIN_X = CX - (GRID - 1) * TILE / 2, ORIGIN_Z = CZ - (GRID - 1) * TILE / 2;

// A permutation of all 36 tiles: every beat lights a different square.
const SEQ: number[] = Array.from({ length: 36 }, (_, i) => (i * 7 + 3) % 36);

export class CrownHeightsBreakCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // tile floor, glow, crew and mirror: only while a set is live
  private ring!: InstHandle;
  private glowMat = mats.uniqueBasic({ color: 0xffb347 });
  private glow: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private beatT = 0;
  private glowIdx = 0;
  private seqPos = 0;
  private score = 0;
  private penaltyT = 0;
  private lastTile = -1;
  private mirrorTx = CX;
  private peds: CharacterModel[] = [];
  private mirror: CharacterModel | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private farHidden = false;
  private ringShown = true;
  private lastGlowPlaced = -1;
  private disposed = false;
  private onDeath = () => { if (!this.disposed) this.stop(); };

  constructor(private game: Game) {
    (game as any).crownHeightsBreakCrew = this;
    this.group.name = 'crown-heights-break-crew';
    this.runGroup.name = 'crown-heights-break-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildFloor();
    this.buildCrew();
    // At rest: only the BREAK sign and one 2.5 m ring (12 m east of the CHASE front).
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.6, rotY: 0, text: 'BREAK', color: 0xffb347 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group, visible: true });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, score: this.score, need: NEED, glow: this.glowIdx, penalty: Math.round(this.penaltyT), hoursOpen: this.hoursOpen(), busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  private setRing(shown: boolean) {
    if (shown === this.ringShown) return;
    this.ringShown = shown; this.ring.setVisible(shown);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 6 x 6 warm stone tiles plus speakers, cassette deck and standing mirrors:
   *  one merged mesh with one shared vertex-colour material (1 material total
   *  for all standing parts). The glowing tile stays a separate mesh. */
  private buildFloor() {
    const parts: THREE.BufferGeometry[] = [];
    const P = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      g.translate(x, y, z);
      const t = g.toNonIndexed(); const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(t);
    };
    const tones = [0x9c7a52, 0xa88a5f, 0x8f6f4c, 0xb09267];
    for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) {
      P(new THREE.BoxGeometry(TILE - 0.04, 0.06, TILE - 0.04), tones[(r + c) % 4], ORIGIN_X + c * TILE, 0.03, ORIGIN_Z + r * TILE);
    }
    const w = GRID * TILE;
    P(new THREE.BoxGeometry(w + 0.24, 0.05, 0.14), 0x3d332a, CX, 0.025, CZ - w / 2 - 0.07);
    P(new THREE.BoxGeometry(w + 0.24, 0.05, 0.14), 0x3d332a, CX, 0.025, CZ + w / 2 + 0.07);
    P(new THREE.BoxGeometry(0.14, 0.05, w + 0.24), 0x3d332a, CX - w / 2 - 0.07, 0.025, CZ);
    P(new THREE.BoxGeometry(0.14, 0.05, w + 0.24), 0x3d332a, CX + w / 2 + 0.07, 0.025, CZ);
    // Speaker stacks flanking the floor, front panels facing the tiles.
    for (const sx of [CX - 4.7, CX + 4.7]) {
      P(new THREE.BoxGeometry(0.72, 1.15, 0.5), 0x2b2b30, sx, 0.58, CZ - 1.8);
      P(new THREE.BoxGeometry(0.56, 0.9, 0.04), 0x3a3a42, sx, 0.58, CZ - 1.53);
      P(new THREE.BoxGeometry(0.72, 0.08, 0.54), 0xffb347, sx, 1.19, CZ - 1.8);
    }
    // Cassette deck on a low stand, west side.
    P(new THREE.BoxGeometry(1.6, 0.42, 0.7), 0x4a3b2c, CX - 4.7, 0.21, CZ + 0.2);
    P(new THREE.BoxGeometry(1.24, 0.08, 0.52), 0x1c1c20, CX - 4.7, 0.46, CZ + 0.2);
    P(new THREE.CylinderGeometry(0.17, 0.17, 0.04, 12), 0xc8cdd2, CX - 4.7 - 0.32, 0.52, CZ + 0.2);
    P(new THREE.CylinderGeometry(0.17, 0.17, 0.04, 12), 0xc8cdd2, CX - 4.7 + 0.32, 0.52, CZ + 0.2);
    P(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 8), 0xffb347, CX - 4.7 - 0.32, 0.52, CZ + 0.2);
    P(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 8), 0xffb347, CX - 4.7 + 0.32, 0.52, CZ + 0.2);
    // Standing mirrors with dark frames, east and west of the floor.
    for (const mx of [CX - 4.7, CX + 4.7]) {
      P(new THREE.BoxGeometry(1.02, 1.72, 0.06), 0x2e2a26, mx, 0.86, CZ + 2.2);
      P(new THREE.BoxGeometry(0.88, 1.58, 0.03), 0xcfe0e6, mx, 0.86, CZ + 2.2);
      P(new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x2e2a26, mx - 0.4, 0.05, CZ + 2.2);
      P(new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x2e2a26, mx + 0.4, 0.05, CZ + 2.2);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.runGroup.add(m); // dance floor kit: only while a set is live, hidden at rest
    }
    const gg = new THREE.PlaneGeometry(TILE - 0.1, TILE - 0.1).rotateX(-Math.PI / 2);
    this.myGeos.push(gg);
    this.glow = new THREE.Mesh(gg, this.glowMat);
    this.glow.position.set(ORIGIN_X, 0.08, ORIGIN_Z);
    this.glow.visible = false; this.glow.castShadow = false;
    this.runGroup.add(this.glow);
  }

  private makePed(model: string, kind: LookKind, female: boolean, seed: number, x: number, z: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[model]);
      m.applyLook(randomLook(kind, female, () => seed));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.runGroup.add(m.object);
      return m;
    } catch { return null; }
  }

  private buildCrew() {
    const defs: Array<[string, LookKind, boolean, number, number, number]> = [
      ['man', 'gang', false, 0.31, CX - 1.65, CZ - 1.1],
      ['woman', 'casual', true, 0.47, CX + 0.55, CZ - 1.1],
      ['man', 'gang', false, 0.63, CX + 2.2, CZ + 0.6],
    ];
    for (const d of defs) { const m = this.makePed(d[0], d[1], d[2], d[3], d[4], d[5]); if (m) this.peds.push(m); }
    // Mirror ped: stands just behind the floor, facing it.
    this.mirror = this.makePed('woman', 'beach', true, 0.79, CX, CZ - 4.1);
    if (this.mirror) this.mirror.object.rotation.y = 0;
  }

  private tileOf(x: number, z: number): number {
    const c = Math.round((x - ORIGIN_X) / TILE), r = Math.round((z - ORIGIN_Z) / TILE);
    if (c < 0 || c >= GRID || r < 0 || r >= GRID) return -1;
    if (Math.abs(x - (ORIGIN_X + c * TILE)) > TILE / 2 || Math.abs(z - (ORIGIN_Z + r * TILE)) > TILE / 2) return -1;
    return r * GRID + c;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.beatT = 0; this.seqPos = 0; this.glowIdx = SEQ[0]; this.score = 0; this.penaltyT = 0; this.lastTile = -1;
    this.runGroup.visible = true;
    this.lastGlowPlaced = -1; this.placeGlow();
    this.setRing(false);
    if (this.glow && !this.glow.visible) this.glow.visible = true;
    for (const m of this.peds) { try { m.dance([2, 4, 3][this.peds.indexOf(m)] ?? 2, BPM); } catch { /* clip loading */ } }
    if (this.mirror) { try { this.mirror.dance(2, BPM); } catch { /* clip loading */ } }
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-heights-break-crew', text: 'Break crew - hold the amber tile on the beat' });
    this.game.hud.toast('BREAK CREW!', `Hold the amber tile, ${NEED} points pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endSet(false); }

  private placeGlow() {
    if (!this.glow || this.glowIdx === this.lastGlowPlaced) return;
    this.lastGlowPlaced = this.glowIdx;
    const c = this.glowIdx % GRID, r = Math.floor(this.glowIdx / GRID);
    this.glow.position.set(ORIGIN_X + c * TILE, 0.08, ORIGIN_Z + r * TILE);
  }

  private endSet(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.score = 0; this.penaltyT = 0;
    this.runGroup.visible = false;
    if (this.glow && this.glow.visible) this.glow.visible = false;
    this.setRing(true);
    for (const m of this.peds) { try { m.dance(0); } catch { /* clip loading */ } }
    if (this.mirror) { try { this.mirror.dance(0); } catch { /* clip loading */ } }
    this.setHud('');
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'crown-heights-break-crew', text: paid ? '12 points banked' : 'Set over' });
  }

  /** Hold finished on a tile: amber scores, dark costs 10 s. */
  private holdTile() {
    if (!this.active || this.penaltyT > 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    const tile = this.tileOf(p.x, p.z);
    if (tile < 0) return;
    if (tile === this.glowIdx) {
      this.score++;
      this.game.hud.toast('ON THE BEAT', `${this.score}/${NEED} points`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
      if (this.score >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'held the beat with the Crown Heights break crew' });
        this.game.hud.toast('CROWD GOES WILD', `+${PAY.job} dollars - ${NEED} points banked`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        this.endSet(true);
      }
    } else {
      this.penaltyT = PENALTY_S;
      this.game.hud.toast('DARK TILE', `Wrong square - ${PENALTY_S} s off the floor`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (!this.farHidden && !this.disposed) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
      if (this.mirror) { try { this.mirror.update(d); } catch { /* clip loading */ } }
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if (!this.active) {
      if (this.hoursOpen() && Math.hypot(p.x - CX, p.z - CZ) < 12) this.start();
      else { this.setRing(true); this.setHud(''); return; }
    }
    this.beatT += d;
    if (this.beatT >= BEAT) { this.beatT -= BEAT; this.seqPos = (this.seqPos + 1) % SEQ.length; this.glowIdx = SEQ[this.seqPos]; this.placeGlow(); }
    this.game.frameBlips.push(this.blip);
    if (this.penaltyT > 0) this.penaltyT -= d;
    // Mirror ped follows your last tile move.
    const tile = this.tileOf(p.x, p.z);
    if (tile >= 0 && tile !== this.lastTile) {
      this.lastTile = tile;
      this.mirrorTx = CX + (tile % GRID - 2.5) * 0.6;
      if (this.mirror) { try { this.mirror.dance(2, BPM); } catch { /* clip loading */ } }
    }
    if (this.mirror) {
      const o = this.mirror.object;
      const nx = o.position.x + (this.mirrorTx - o.position.x) * Math.min(1, d * 6);
      if (Math.abs(nx - o.position.x) > 0.001) o.position.x = nx;
      if (o.rotation.y !== 0) o.rotation.y = 0;
    }
    if (this.penaltyT > 0) this.setHud(`DARK TILE - ${Math.ceil(this.penaltyT)} s off the floor`);
    else if (Math.hypot(p.x - CX, p.z - CZ) < 12) this.setHud(`BREAK CREW ${this.score}/${NEED} - hold the amber tile`);
    else this.setHud('');
    if (!this.game.player.vehicle && this.penaltyT <= 0 && tile >= 0) {
      const glow = tile === this.glowIdx;
      (this.game as any).interact?.offer({
        id: 'crown-heights-break-tile', x: ORIGIN_X + (tile % GRID) * TILE, y: 1, z: ORIGIN_Z + Math.floor(tile / GRID) * TILE,
        r: 1.6, priority: 8, hold: HOLD_S,
        label: glow ? `Hold the lit tile - ${this.score}/${NEED} points` : `Hold a dark tile - costs ${PENALTY_S} s`,
        act: () => this.holdTile(),
      });
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const m of this.peds) this.runGroup.remove(m.object);
    this.peds.length = 0;
    if (this.mirror) { this.runGroup.remove(this.mirror.object); this.mirror = null; }
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownHeightsBreakCrew;
  }
}
