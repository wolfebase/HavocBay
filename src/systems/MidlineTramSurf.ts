/**
 * S3877 - The Midline Tram Surf. The rails are the lift: a tram only pulls
 * you up while the rails sing, so you surf on the song, not on a ticket.
 * A 3-minute surf for PAY.petty: hold 1 s to lift. Lift on the song and the
 * board catches; lift in silence and you lose 10 s and raise heat. Six song
 * lifts bank PAY.gig; a clean surf (no silent lifts) clears 25 heat.
 * Board on the pavement west of street x=246 at 234,-12; the tram shuttles
 * on its own rails at x=234, lanes stay free. 1 tram (bus), 1 rider ped.
 * At rest only a TRAM neon sign and one ring (3 m) at 234,-12: the rail
 * rig, board, song lamp and rider live in a run group that shows only
 * while a surf is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 234, CZ = -12;
const BOARD_X = 231, RAIL_X = 234;
const NEAR = 300, RUN_SECONDS = 180, NEED = 6, PERIOD = 5, SONG_LEN = 3;
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class MidlineTramSurf implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private disposed = false; private active = false;
  private timeLeft = 0; private lifts = 0; private dirty = false; private surfs = 0; private banked = 0;
  private elapsed = 0; private songAcc = 0; private singing = false; private lastSing = -1;
  private hop = 0; private tramZ = CZ; private tramDir = 1;
  private tram: Vehicle | null = null;
  private rider: CharacterModel | null = null;
  private lampMat = mats.unique({ color: 0x223333, emissive: 0x35e0ff, emissiveIntensity: 0.4 });
  private lampHead: THREE.Mesh | null = null;
  private ring!: InstHandle;
  private ownGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).midlineTramSurf = this;
    this.group.name = 'midline-tram-surf';
    this.runGroup.name = 'midline-tram-surf-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffb01e, owner: this.group });
    this.rider = new CharacterModel(MODELS.man);
    this.rider.applyLook(randomLook('beach', false, () => 0.71));
    this.rider.object.position.set(BOARD_X, 0, CZ);
    this.rider.object.rotation.y = Math.PI / 2;
    this.rider.whenReady.then(() => this.rider?.play('idle', 0)).catch(() => {});
    this.runGroup.add(this.rider.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tram-surf', name: 'TRAM SURF', glyph: 'T', bg: '#2f7fe0',
        rows: () => [
          { t: 'Midline Tram Surf', s: this.active ? `${this.lifts}/${NEED} song lifts - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `Surf on the song - ${PAY.petty} entry, 6 lifts pay ${PAY.gig}`, c: '#35e0ff' },
          { t: this.active ? 'Hold to lift on the song' : 'Start a surf', s: this.active ? (this.singing ? 'RAILS SINGING - lift now' : 'RAILS SILENT - wait for the song') : 'Hold 1 s on the board, only while the rails sing', act: () => { if (!this.active) this.start(); } },
          { t: 'Surfs', s: `${this.surfs} started - ${this.banked} banked`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Rail rig: one merged mesh, vertex colours - sleepers, rails, posts.
    const parts: THREE.BufferGeometry[] = [];
    for (let z = -23; z <= -1; z += 2) box(parts, 2.6, 0.14, 0.5, RAIL_X, 0.07, z, 0x6b4a2a);
    for (const rx of [RAIL_X - 0.8, RAIL_X + 0.8]) box(parts, 0.12, 0.16, 22.4, rx, 0.22, CZ, 0xb8c4cc);
    for (const z of [-22.5, -12, -1.5]) {
      box(parts, 0.16, 1.6, 0.16, RAIL_X - 1.5, 0.8, z, 0x3a444c);
      box(parts, 0.16, 1.6, 0.16, RAIL_X + 1.5, 0.8, z, 0x3a444c);
      box(parts, 3.4, 0.14, 0.3, RAIL_X, 1.64, z, 0x35e0ff);
    }
    const railGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (railGeo) {
      this.ownGeos.push(railGeo);
      const mesh = new THREE.Mesh(railGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      this.runGroup.add(mesh);
    }
    // Surf board: one merged mesh - deck, rails, fin, leash.
    const bp: THREE.BufferGeometry[] = [];
    box(bp, 0.85, 0.12, 2.6, BOARD_X, 0.12, CZ, 0xff7a2a);
    box(bp, 0.7, 0.1, 2.2, BOARD_X, 0.24, CZ, 0x35e0ff);
    box(bp, 0.08, 0.4, 0.5, BOARD_X, 0.1, CZ + 1.2, 0x35e0ff);
    box(bp, 0.06, 0.06, 0.9, BOARD_X + 0.8, 0.1, CZ - 1.4, 0xffd23f);
    const boardGeo = mergeGeometries(bp, false);
    bp.forEach((g) => g.dispose());
    if (boardGeo) {
      this.ownGeos.push(boardGeo);
      const mesh = new THREE.Mesh(boardGeo, mats.std({ vertexColors: true, roughness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.runGroup.add(mesh);
    }
    // Song lamp: pole + one unique emissive head.
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3, 6).toNonIndexed();
    poleGeo.translate(BOARD_X - 1.6, 1.5, CZ + 2.4);
    this.ownGeos.push(poleGeo);
    this.runGroup.add(new THREE.Mesh(poleGeo, mats.std({ color: 0x3a444c, roughness: 0.5, metalness: 0.6 })));
    const headGeo = new THREE.SphereGeometry(0.28, 12, 8);
    this.ownGeos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(BOARD_X - 1.6, 3.15, CZ + 2.4);
    this.runGroup.add(this.lampHead);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'TRAM', color: 0xffb01e });
    props.add(this.runGroup, 'floodlight', { x: 229.2, z: -20, rotY: 0.6 });
    props.add(this.runGroup, 'lamp', { x: 229, z: -12.5 });
    props.add(this.runGroup, 'crates', { x: 229.4, z: -18.2, rotY: 0.3 });
  }

  busy(): boolean { return this.active; }

  private spawnTram() {
    this.clearTram();
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    const kind = 'bus' in VEHICLE_SPECS ? 'bus' : 'sedan';
    const v = (this.game as any).spawnVehicle(kind, new THREE.Vector3(RAIL_X, 0.9, this.tramZ), 0, 0x2fd8c8) as Vehicle;
    if (!v) return;
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    this.tram = v;
  }
  private clearTram() {
    if (this.tram && !this.tram.destroyed && this.game.player.vehicle !== this.tram) { try { this.game.removeVehicle(this.tram); } catch { /* gone */ } }
    this.tram = null;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'midline tram surf')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to surf the rails`); return; }
    this.active = true; this.surfs++;
    this.timeLeft = RUN_SECONDS; this.lifts = 0; this.dirty = false;
    this.elapsed = 0; this.songAcc = 0; this.singing = false; this.lastSing = -1; this.hop = 0;
    this.tramZ = CZ; this.tramDir = 1;
    this.lampMat.emissive.setHex(0x35e0ff); this.lampMat.emissiveIntensity = 1.6;
    this.runGroup.visible = true;
    this.spawnTram();
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-tram-surf', text: `Lift on the song - ${NEED} lifts pays ${PAY.gig}` });
    this.game.hud.toast('TRAM SURF!', 'Hold to lift only while the lamp sings cyan - silence costs 10 s and heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.setHud('');
  }

  stop() { if (this.active) this.end(false, 'Surf called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.hop = 0; this.singing = false; this.lastSing = -1;
    this.lampMat.emissive.setHex(0xffb01e); this.lampMat.emissiveIntensity = 0.4;
    this.runGroup.visible = false;
    this.clearTram();
    if (won) {
      this.banked++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'midline tram surf' });
      if (!this.dirty) { try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ } this.game.hud.toast('CLEAN SURF BANKED!', `+${PAY.gig} dollars - 25 heat cleared`); }
      else this.game.hud.toast('SURF BANKED!', `+${PAY.gig} dollars - dirty surf, heat stays`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'midline-tram-surf' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('SURF OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'midline-tram-surf' });
    }
    this.ring.setColor(0xffb01e);
  }

  private lift() {
    if (!this.active) return;
    if (this.singing) {
      this.lifts++; this.hop = 0.6;
      this.game.hud.toast('LIFT ON THE SONG!', `${this.lifts}/${NEED} - the rails pull you up`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.6, position: new THREE.Vector3(BOARD_X, 1, CZ) });
      if (this.lifts >= NEED) this.end(true, '');
    } else {
      this.dirty = true; this.timeLeft -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('SILENT LIFT!', '-10 s and heat raised - wait for the song');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(BOARD_X, 1, CZ) });
      if (this.timeLeft <= 0) this.end(false, 'Time ran out');
    }
  }

  // 10 Hz song check, only while live: singing = first SONG_LEN of each PERIOD.
  private stepSong(dt: number) {
    this.songAcc += dt; if (this.songAcc < 0.1) return;
    this.songAcc = 0;
    const now = (this.elapsed % PERIOD) < SONG_LEN;
    if (now !== this.singing) {
      this.singing = now;
      this.lampMat.emissive.setHex(now ? 0x35e0ff : 0xff4433);
      this.lampMat.emissiveIntensity = now ? 1.6 : 0.25;
      this.ring.setColor(now ? 0x35e0ff : 0xff4433);
    }
    if (now && this.lastSing < 0) this.lastSing = 0;
  }

  private stepTram(dt: number) {
    const v = this.tram; if (!v || v.destroyed) return;
    this.tramZ += this.tramDir * 3 * dt;
    if (this.tramZ > -5) { this.tramZ = -5; this.tramDir = -1; }
    else if (this.tramZ < -19) { this.tramZ = -19; this.tramDir = 1; }
    try {
      v.body.setTranslation({ x: RAIL_X, y: 0.9, z: this.tramZ }, true);
      v.body.setRotation({ x: 0, y: Math.sin((this.tramDir > 0 ? 0 : Math.PI) / 2), z: 0, w: Math.cos((this.tramDir > 0 ? 0 : Math.PI) / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.ring.setVisible(false); this.setHud(''); return; }
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const atBoard = !this.game.player.vehicle && !this.game.dead && (p.x - BOARD_X) ** 2 + (p.z - CZ) ** 2 < 20.25;
    if (!this.active) {
      if (atBoard) {
        (this.game as any).interact?.offer({ id: 'midline-tram-surf-start', x: BOARD_X, y: 1, z: CZ, r: 4.5, priority: 4, hold: 1,
          label: `Tram Surf - ${PAY.petty} dollars, ${NEED} song lifts pays ${PAY.gig}`, act: () => this.start() });
        this.setHud(`TRAM SURF - ${PAY.petty} entry - lift only while the lamp sings`);
      } else this.setHud('');
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    // Rider hop on a lift, then idle; the run group is visible only while live.
    if (this.rider) {
      this.hop = Math.max(0, this.hop - d);
      this.rider.object.position.set(BOARD_X, this.hop > 0 ? Math.sin((1 - this.hop / 0.6) * Math.PI) * 0.8 : 0, CZ);
      try { this.rider.update(d); } catch { /* model not ready */ }
    }
    this.stepSong(d);
    this.stepTram(d);
    this.game.frameBlips.push(this.blip);
    if (atBoard) {
      (this.game as any).interact?.offer({ id: 'midline-tram-surf-lift', x: BOARD_X, y: 1, z: CZ, r: 4.5, priority: 6, hold: 1,
        label: this.singing ? `Lift on the song - ${this.lifts}/${NEED}` : `Lift - RAILS SILENT: -10 s and heat - ${this.lifts}/${NEED}`,
        act: () => this.lift() });
    }
    this.setHud(`${this.singing ? 'RAILS SINGING' : 'RAILS SILENT'} - lifts ${this.lifts}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s left`);
    if (this.timeLeft <= 0) this.end(false, `Time ran out - ${this.lifts}/${NEED} lifts`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lifts: this.lifts, dirty: this.dirty, singing: this.singing, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tram: !!this.tram, tramZ: Math.round(this.tramZ * 10) / 10, surfs: this.surfs, banked: this.banked };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.runGroup.visible = false;
    this.clearTram();
    this.rider = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).midlineTramSurf;
  }
}
