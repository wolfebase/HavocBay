/**
 * S1303 Cage Fight League - 3 rounds, 19:00-24:00, on foot. Hold 1.5 s at
 * each of 2 strike markers per round to win it (double pay for a knockout
 * inside 25 s); the door locks for the last 20 s. Win all 3 for the belt.
 * Cage at (299, -59), run only; poster and start offer stay at the club house (280, -59).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 299, CZ = -59; // cage centre (run only); poster + offer stay at the club house
const START_X = 280, START_Z = -59; // club house (BrawlBouncer)
const RX = CX, RZ = CZ + 6; // ring centre, in front of the club door
const NEAR = 260;
const NIGHT_S = 240;
const ROUND_S = 60;
const HOLD_S = 1.5;
const KO_S = 25;
const LOCK_S = 20;
const BETWEEN_S = 3;
const MARKER_R = 4.5;
const SPOT_R = 3;
const PENALTY = 10;
const COOLDOWN = 20;
const HALF = 4.5;

const OPP_NAMES = ['RUSTY', 'MARA', 'KING PIN'];
const MARKERS: readonly (readonly [number, number])[] = [
  [RX - 2.2, RZ - 2.2], [RX + 2.2, RZ + 2.2],
];
const CORNERS: readonly (readonly [number, number])[] = [
  [RX - 6, RZ - 2], [RX + 6, RZ + 2],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class CageFightLeague implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private doorMat: THREE.MeshStandardMaterial;
  private idleFighters: CharacterModel[] = [];
  private crowd: CharacterModel[] = [];
  private doorPivot = new THREE.Group();
  private lastLocked = false;
  private startRing: InstHandle | null = null;
  private doorRing: InstHandle | null = null;
  private markerRings: (InstHandle | null)[] = [null, null];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: RX, z: RZ, color: '#ff3d6e', size: 9 };
  private state: 'idle' | 'fight' | 'between' = 'idle';
  private round = 0;
  private nightLeft = 0;
  private roundT = 0;
  private comboT = 0;
  private stamina = 100;
  private combos = [false, false];
  private locked = false;
  private betweenT = 0;
  private pollT = 0;
  private cornerCd = 0;
  private cornerTarget = 0;
  private cooldown = 0;
  private swing = 0;
  private roarTier = 0;
  private belts = 0;
  private disposed = false;
  private opponents: (CharacterModel | null)[] = [null, null, null];
  private corner: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).cageFightLeague = this;
    this.group.name = 'cage-fight-league';
    this.dyn.name = 'cage-fight-league-dyn';
    this.dyn.visible = false;
    this.doorMat = mats.unique({ color: 0x8a8f96, emissive: 0x000000, emissiveIntensity: 0.4, roughness: 0.5, metalness: 0.6 });
    this.buildCage();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0xff3d6e, owner: this.group });
    props.add(this.dyn, 'sign', { x: START_X, z: START_Z + 7, rotY: Math.PI, text: 'CAGE\nFIGHT', color: 0xff3d6e });
    this.doorRing = inst.add('ring', { x: RX, y: 0.06, z: RZ + HALF, scale: 2.4, color: 0xff3d6e, owner: this.dyn, visible: false });
    this.markerRings[0] = inst.add('ring', { x: MARKERS[0][0], y: 0.06, z: MARKERS[0][1], scale: 1.8, color: 0xffd23f, owner: this.dyn, visible: false });
    this.markerRings[1] = inst.add('ring', { x: MARKERS[1][0], y: 0.06, z: MARKERS[1][1], scale: 1.8, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try { this.belts = Number(JSON.parse(localStorage.getItem('havocbay-cage-fight') ?? '{}').belts) || 0; } catch { this.belts = 0; }
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible || this.dyn.visible,
      round: this.round + 1,
      stamina: Math.round(this.stamina),
      nightLeft: this.state === 'idle' ? 0 : Math.ceil(this.nightLeft),
      locked: this.locked,
      hoursOpen: this.hoursOpen(),
      belts: this.belts,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 24; }

  private buildCage() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(9.4, 0.3, 9.4), RX, 0.15, RZ, 0x4a3a30));
    parts.push(part(new THREE.BoxGeometry(8.6, 0.12, 8.6), RX, 0.33, RZ, 0x8a5a3a));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.25, 9.4), RX, 0.42, RZ, 0x2b2b33));
    parts.push(part(new THREE.BoxGeometry(8.2, 0.08, 8.2), RX, 0.5, RZ, 0x6b4a2f));
    // see-through cage: thin vertical bars + pink rails, south gap kept for the door
    const bar = (x: number, z: number) => parts.push(part(new THREE.BoxGeometry(0.07, 2.4, 0.07), x, 1.5, z, 0x9aa2ac));
    for (let i = 0; i <= 12; i++) { const t = -HALF + (i / 12) * 9; bar(RX + t, RZ - HALF); if (Math.abs(t) >= 1.2) bar(RX + t, RZ + HALF); bar(RX - HALF, RZ + t); bar(RX + HALF, RZ + t); }
    for (const y of [0.55, 1.45]) {
      parts.push(part(new THREE.BoxGeometry(9.4, 0.09, 0.09), RX, y, RZ - HALF, 0xd63a6e));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 9.4), RX - HALF, y, RZ, 0xd63a6e));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 9.4), RX + HALF, y, RZ, 0xd63a6e));
      parts.push(part(new THREE.BoxGeometry(3.5, 0.09, 0.09), RX - 2.95, y, RZ + HALF, 0xd63a6e));
      parts.push(part(new THREE.BoxGeometry(3.5, 0.09, 0.09), RX + 2.95, y, RZ + HALF, 0xd63a6e));
    }
    parts.push(part(new THREE.BoxGeometry(9.4, 0.15, 0.3), RX, 2.8, RZ - HALF, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.15, 9.4), RX + HALF, 2.8, RZ, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.15, 9.4), RX - HALF, 2.8, RZ, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.15, 0.3), RX, 2.8, RZ + HALF, 0x8a8f96));
    for (const sx of [-HALF, HALF]) for (const sz of [-HALF, HALF]) {
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.16, 2.9, 8), RX + sx, 1.45, RZ + sz, 0xd63a6e));
      parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), RX + sx, 3, RZ + sz, 0xffd23f));
    }
    // judge podium on the west apron + neon poles
    parts.push(part(new THREE.BoxGeometry(1.2, 0.9, 1.2), RX - HALF - 1.1, 0.45, RZ, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(1.4, 0.15, 1.4), RX - HALF - 1.1, 0.97, RZ, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), RX - HALF - 1.1, 1.3, RZ, 0xff3d6e));
    for (const sx of [-2.4, 2.4]) parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 4.7, 6), RX + sx, 2.35, RZ - HALF - 1.2, 0x39434e));
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dyn.add(mesh);
    }
    // lettered signs, crowd barriers, floodlights and the betting desk (PropKit)
    props.add(this.dyn, 'neon', { x: RX, y: 4.2, z: RZ - HALF - 1.2, scale: 1.8, text: 'CAGE FIGHT\nLEAGUE', color: 0xff3d6e });
    props.add(this.dyn, 'sign', { x: RX, z: RZ + HALF + 1.3, rotY: Math.PI, text: 'CAGE\nFIGHT', color: 0xff3d6e });
    for (let i = -3; i <= 3; i++) props.add(this.dyn, 'barrier', { x: RX + i * 3, z: RZ + 9, color: 0xd8322a });
    for (const sz of [-3, 0, 3]) {
      props.add(this.dyn, 'barrier', { x: RX - 9, z: RZ + sz, rotY: Math.PI / 2, color: 0xd8322a });
      props.add(this.dyn, 'barrier', { x: RX + 9, z: RZ + sz, rotY: -Math.PI / 2, color: 0xd8322a });
    }
    props.add(this.dyn, 'floodlight', { x: RX - 9, z: RZ + 2, rotY: Math.PI / 2, color: 0xf0b01c });
    props.add(this.dyn, 'floodlight', { x: RX + 9, z: RZ - 2, rotY: -Math.PI / 2, color: 0xf0b01c });
    props.add(this.dyn, 'desk', { x: RX + 6.8, z: RZ + 7.6, rotY: Math.PI, text: 'BETTING', color: 0xff3d6e });
    props.add(this.dyn, 'crates', { x: RX - 8.2, z: RZ + 7.4, rotY: 0.3 });
    props.add(this.dyn, 'barrels', { x: RX - 9.8, z: RZ + 5.6, rotY: -0.2, color: 0xff3d6e });
    // hinged door on the south gap
    const doorGeo = new THREE.BoxGeometry(2.3, 2.4, 0.12);
    this.geos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, this.doorMat);
    door.position.set(1.15, 1.2, 0);
    door.castShadow = false;
    this.doorPivot.position.set(RX - 1.15, 0.5, RZ + HALF);
    this.doorPivot.rotation.y = -1.9; // open
    this.doorPivot.add(door);
    this.dyn.add(this.doorPivot);
  }

  private makePed(female: boolean, kind: 'gang' | 'casual' | 'business', seed: number, parent: THREE.Group = this.dyn): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.1 + seed * 0.13));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    parent.add(m.object);
    return m;
  }

  private ensureIdleFighters() {
    if (this.idleFighters.length) return;
    const a = this.makePed(false, 'gang', 21); a.object.position.set(RX - 1.3, 0, RZ); a.object.rotation.y = Math.PI / 2;
    const b = this.makePed(true, 'gang', 23); b.object.position.set(RX + 1.3, 0, RZ); b.object.rotation.y = -Math.PI / 2;
    this.idleFighters = [a, b];
  }

  private ensureCrowd() {
    if (this.crowd.length) return;
    const spots: readonly (readonly [number, number, number])[] = [
      [RX - 9, RZ + 10.2, Math.PI], [RX - 3, RZ + 10.2, Math.PI], [RX + 3, RZ + 10.2, Math.PI], [RX + 9, RZ + 10.2, Math.PI],
      [RX - 10.2, RZ + 1, Math.PI / 2], [RX + 10.2, RZ - 1, -Math.PI / 2],
    ];
    spots.forEach((s, i) => {
      const m = this.makePed(i % 2 === 1, i % 3 === 0 ? 'casual' : 'gang', 31 + i * 2);
      m.object.position.set(s[0], 0, s[1]); m.object.rotation.y = s[2];
      this.crowd.push(m);
    });
  }

  private updateCrowd(dt: number) {
    for (const m of this.crowd) { try { m.update(dt); } catch { /* not ready */ } }
    for (const m of this.idleFighters) { try { m.update(dt); } catch { /* not ready */ } }
  }
  private setPeds(arr: CharacterModel[], v: boolean) { for (const m of arr) m.object.visible = v; }

  private ensurePeds() {
    if (!this.opponents[0]) {
      this.opponents[0] = this.makePed(false, 'gang', 1);
      this.opponents[1] = this.makePed(true, 'gang', 3);
      this.opponents[2] = this.makePed(false, 'business', 5);
      this.opponents[1]?.object.position.set(RX + 7, 0, RZ - 6);
      this.opponents[2]?.object.position.set(RX - 7, 0, RZ - 6);
    }
    if (!this.corner) {
      this.corner = this.makePed(true, 'casual', 9);
      this.corner.object.position.set(CORNERS[0][0], 0, CORNERS[0][1]);
    }
    for (const o of this.opponents) if (o) o.object.visible = true;
    if (this.corner) this.corner.object.visible = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(RX, 1, RZ) }); } catch { /* optional */ }
  }

  private roar() {
    const vol = 0.25 + (1 - this.stamina / 100) * 0.6;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', vol);
  }

  private start() {
    if (this.state !== 'idle' || this.cooldown > 0 || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CAGE CLOSED', 'The league fights 19:00-24:00'); return; }
    this.ensurePeds();
    this.state = 'fight';
    this.round = 0; this.nightLeft = NIGHT_S; this.stamina = 100;
    this.pollT = 0; this.cornerCd = 0; this.cornerTarget = 0; this.roarTier = 0;
    this.dyn.visible = true;
    this.startRound(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'cage-fight-league', text: 'Win 3 cage rounds and take the belt' });
    this.game.hud.toast('CAGE LEAGUE', `3 rounds, ${NIGHT_S / 60} minutes - the belt pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
  }

  private startRound(r: number) {
    this.round = r;
    this.roundT = ROUND_S; this.comboT = 0;
    this.combos = [false, false];
    this.locked = false; this.swing = 0; this.roarTier = 0;
    const opp = this.opponents[r];
    if (opp) { opp.object.visible = true; opp.object.position.set(RX, 0, RZ); opp.object.rotation.y = Math.PI; }
    if (this.corner) this.corner.object.position.set(CORNERS[this.cornerTarget][0], 0, CORNERS[this.cornerTarget][1]);
    this.refreshMarkers();
    this.doorRing?.setVisible(true);
  }

  private refreshMarkers() {
    for (let i = 0; i < 2; i++) {
      const h = this.markerRings[i];
      if (!h) continue;
      h.set(MARKERS[i][0], 0.06, MARKERS[i][1], this.combos[i] ? 1.4 : 1.8);
      h.setColor(this.combos[i] ? 0x3cdc5a : 0xffd23f);
      h.setVisible(this.state !== 'idle');
    }
    const first = this.combos[0] ? 1 : 0;
    this.blip.x = MARKERS[first][0]; this.blip.z = MARKERS[first][1];
  }

  private landCombo(i: number) {
    if (this.state !== 'fight' || this.combos[i] || this.roundT <= 0) return;
    this.combos[i] = true;
    const opp = this.opponents[this.round];
    if (opp) { try { opp.play('hit', 0.05, true); } catch { /* not ready */ } }
    this.stamina = Math.min(100, this.stamina + 8);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    this.refreshMarkers();
    if (this.combos[0] && this.combos[1]) this.winRound();
  }

  private winRound() {
    const ko = this.comboT <= KO_S;
    const pay = ko ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `cage round ${this.round + 1} won` });
    this.game.hud.toast(`ROUND ${this.round + 1}/3 WON`, `+${pay} dollars${ko ? ' - KNOCKOUT, double pay' : ''}`);
    const opp = this.opponents[this.round];
    if (opp) { try { opp.play('hit', 0.05, true); } catch { /* not ready */ } }
    if (this.round >= 2) { this.finish(true); return; }
    this.state = 'between';
    this.betweenT = BETWEEN_S;
    this.cornerTarget = 1 - this.cornerTarget;
    this.stamina = Math.min(100, this.stamina + 30);
    this.roar();
    this.refreshMarkers();
  }

  private finish(ok: boolean, why = '') {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.locked = false;
    if (ok) {
      this.belts++;
      try { localStorage.setItem('havocbay-cage-fight', JSON.stringify({ belts: this.belts })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cage league belt won' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cage-fight-league' });
      this.game.hud.toast('BELT WON', `Champion of the cage - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cage-fight-league' });
      this.game.hud.toast('LEAGUE OVER', why || 'The judge stopped the fight');
    }
    this.dyn.visible = false;
    this.doorRing?.setVisible(false);
    this.refreshMarkers();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateOpponent(dt: number) {
    const opp = this.opponents[this.round];
    if (!opp || this.state === 'idle') return;
    const o = opp.object;
    if (this.state === 'between') {
      // beaten opponent limps to the queue, next one walks into the ring
      const out = [RX + (this.round % 2 === 0 ? 7 : -7), RZ - 6];
      const dx = out[0] - o.position.x, dz = out[1] - o.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const sp = Math.min(d, 1.8 * dt);
        o.position.x += (dx / d) * sp; o.position.z += (dz / d) * sp;
        o.rotation.y = Math.atan2(dx, dz);
        try { opp.play('walk', 0.1); opp.update(dt); } catch { /* not ready */ }
      }
      const next = this.opponents[this.round + 1];
      if (next) {
        const dx2 = RX - next.object.position.x, dz2 = RZ - next.object.position.z;
        const d2 = Math.hypot(dx2, dz2);
        if (d2 > 0.3) {
          const sp = Math.min(d2, 2.2 * dt);
          next.object.position.x += (dx2 / d2) * sp; next.object.position.z += (dz2 / d2) * sp;
          next.object.rotation.y = Math.atan2(dx2, dz2);
          try { next.play('walk', 0.1); next.update(dt); } catch { /* not ready */ }
        }
      }
      return;
    }
    if (this.state !== 'fight') return;
    this.swing -= dt;
    const jx = Math.sin(this.game.time * 8 + this.round) * 0.14, jz = Math.cos(this.game.time * 6.4 + this.round) * 0.14;
    o.position.set(RX + jx, 0, RZ + jz);
    o.rotation.y = Math.PI;
    if (this.swing <= 0) {
      this.swing = this.stamina < 40 ? 0.32 : 0.5;
      try { opp.play('punch', 0.05, true); } catch { /* not ready */ }
    }
    try { opp.update(dt); } catch { /* not ready */ }
  }

  private updateCorner(dt: number) {
    if (!this.corner || this.state === 'idle') return;
    const o = this.corner.object;
    const [tx, tz] = CORNERS[this.cornerTarget];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.4) {
      const sp = Math.min(d, 2.6 * dt);
      o.position.x += (dx / d) * sp; o.position.z += (dz / d) * sp;
      o.rotation.y = Math.atan2(dx, dz);
      try { this.corner.play('walk', 0.1); this.corner.update(dt); } catch { /* not ready */ }
    } else {
      try { this.corner.play('idle', 0.1); this.corner.update(dt); } catch { /* not ready */ }
    }
    o.visible = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.cornerCd > 0) this.cornerCd -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setPeds(this.crowd, false); this.setPeds(this.idleFighters, false); this.setHud(''); return; }
    const camNear = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 130 * 130;
    if (camNear) {
      this.ensureCrowd(); this.setPeds(this.crowd, true);
      if (this.state === 'idle') { this.ensureIdleFighters(); this.setPeds(this.idleFighters, true); } else this.setPeds(this.idleFighters, false);
      this.updateCrowd(dt);
    } else { this.setPeds(this.crowd, false); this.setPeds(this.idleFighters, false); }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state !== 'idle') this.finish(false, 'You were knocked out');
      this.setHud('');
      return;
    }
    if (this.state !== 'idle') {
      this.nightLeft -= dt;
      if (this.nightLeft <= 0) { this.finish(false, 'Out of time - the league moved on'); return; }
      if (this.state === 'fight') {
        this.roundT -= dt; this.comboT += dt;
        this.stamina -= (this.locked ? 1.8 : 0.85) * dt;
        if (this.stamina < 0) this.stamina = 0;
        // 1 Hz round / hazard bookkeeping.
        this.pollT -= dt;
        if (this.pollT <= 0) {
          this.pollT = 1;
          if (!this.locked && this.roundT <= LOCK_S) {
            this.locked = true;
            this.doorRing?.setColor(0xff4444);
            this.game.hud.toast('DOOR LOCKED', 'Last 20 seconds - finish the combos');
            this.roar();
          }
          if (this.roundT <= 0) { this.finish(false, `Round ${this.round + 1} timed out - the judge ruled against you`); return; }
          if (this.stamina <= 0) { this.finish(false, 'Stamina gone - you were knocked down'); return; }
          const tier = this.stamina < 25 ? 2 : this.stamina < 50 ? 1 : 0;
          if (tier > this.roarTier) { this.roarTier = tier; this.roar(); }
          if (this.cornerCd <= 0 && this.corner) {
            const o = this.corner.object;
            if (Math.hypot(p.position.x - o.position.x, p.position.z - o.position.z) < SPOT_R) {
              this.cornerCd = 4;
              this.nightLeft = Math.max(0, this.nightLeft - PENALTY);
              this.game.hud.toast('CORNER CAUGHT YOU', `The corner ped ratted on you - -${PENALTY} seconds`);
              this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
              if (this.nightLeft <= 0) { this.finish(false, 'Out of time'); return; }
            }
          }
        }
      } else {
        this.betweenT -= dt;
        if (this.betweenT <= 0) { this.state = 'fight'; this.startRound(this.round + 1); }
      }
      if (this.doorPivot.rotation.y !== (this.locked ? 0 : -1.9)) {
        this.doorPivot.rotation.y = this.locked ? 0 : -1.9;
        this.doorMat.emissive.set(this.locked ? 0xff2222 : 0x000000);
      }
      const cd2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
      if (cd2 < 130 * 130) { this.updateOpponent(dt); this.updateCorner(dt); }
      const secs = Math.ceil(this.nightLeft);
      const roundSecs = Math.max(0, Math.ceil(this.roundT));
      this.setHud(this.state === 'between'
        ? `BETWEEN ROUNDS - next opponent in ${Math.ceil(this.betweenT)}s - stamina ${Math.round(this.stamina)}%`
        : `ROUND ${this.round + 1}/3 vs ${OPP_NAMES[this.round]} - ${Math.floor(roundSecs / 60)}:${String(roundSecs % 60).padStart(2, '0')} left, ${secs}s night - combos ${this.combos.filter(Boolean).length}/2 - stamina ${Math.round(this.stamina)}%${this.locked ? ' - DOOR LOCKED' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && this.state === 'fight' && !p.vehicle) {
        const idx = this.combos[0] ? 1 : 0;
        const [mx, mz] = MARKERS[idx];
        if (Math.hypot(p.position.x - mx, p.position.z - mz) < MARKER_R) {
          inter.offer({
            id: 'cage-fight-combo', x: mx, y: 1, z: mz, r: MARKER_R, priority: 9, hold: HOLD_S,
            label: `Hold to land combo ${idx + 1}/2 on ${OPP_NAMES[this.round]} - ${this.comboT <= KO_S ? PAY.petty * 2 : PAY.petty} dollars${this.locked ? ' - door locked' : ''}`,
            act: () => this.landCombo(idx),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `CAGE LEAGUE - next fight in ${Math.ceil(this.cooldown)}s` : `CAGE LEAGUE - 3 rounds, belt pays ${PAY.gig} dollars`)
      : 'CAGE FIGHT LEAGUE - open 19:00-24:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - START_X, p.position.z - START_Z) < 6) {
      inter.offer({
        id: 'cage-fight-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 5,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Fight in ${Math.ceil(this.cooldown)}s` : `Enter the cage - 3 rounds, belt pays ${PAY.gig} dollars`)
          : 'Cage fight - open 19:00-24:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.startRing?.remove(); this.startRing = null;
    this.doorRing?.remove(); this.doorRing = null;
    for (const h of this.markerRings) h?.remove();
    this.markerRings = [null, null];
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.doorMat.dispose();
    this.idleFighters = [];
    this.crowd = [];
    this.opponents = [null, null, null];
    this.corner = null;
    delete (this.game as any).cageFightLeague;
  }
}
