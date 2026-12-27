/**
 * S1292 - Subway Roof Run. game.feature('Subway') is an underground line
 * between (-41,-20) and (41,341) with no usable roof/tunnel API at
 * (-123,-205), so this is a scripted fallback: one elevated train car set
 * on a straight elevated track, 5 roof-cargo sections in order, 3 tunnel
 * mouths to duck, a roof-walking conductor, grip meter, 4-minute clock.
 * Hours 17:00-24:00, on foot. One train mesh, one conductor ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123;
const START_Z = -205;
// Start ring / offer / platform on the pavement corner at x=-164 / z=-164,
// outside the Prison; the elevated run itself is unchanged.
const ENTRY_X = -152;
const ENTRY_Z = -176;
// Deck underside 8.5 m: clears the chase camera over the z=-164 and z=-82 roads.
const DECK_Y = 9.0;
// Piers >= 12 m from every road centre (multiples of 82): none stands on a road.
const PIER_ZS = [-220, -202, -176, -152, -134, -116, -98, -70, -52, -34];
const ROOF_Y = DECK_Y + 3.6;
const RUN_TIME = 240;
const HOLD_S = 1;
const SPEED = 4.5;
const DWELL_S = 5;
const COND_CYCLE = 25;
const TUNNELS: { start: number; end: number }[] = [
  { start: -180, end: -164 },
  { start: -144, end: -128 },
  { start: -108, end: -92 },
];
const SECTIONS: { z: number; crateOff: number; color: number }[] = [
  { z: -188, crateOff: -11, color: 0xff2d78 },
  { z: -152, crateOff: -5.5, color: 0x22d8ff },
  { z: -116, crateOff: 0, color: 0xffe23f },
  { z: -80, crateOff: 5.5, color: 0x3dff7a },
  { z: -44, crateOff: 11, color: 0xff8a3d },
];
const END_Z = -30;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class SubwayRoofRun implements System {
  static anchor = { x: CX, z: START_Z, r: 140 };
  private group = new THREE.Group();
  private trainGroup = new THREE.Group();
  private entryRing: InstHandle;
  private targetRing: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private grip = 100;
  private tz = START_Z;
  private dwell = 0;
  private dwellGrace = 0;
  private ducked = false;
  private tunnelPenalized = -1;
  private roofOff = 0;
  private roofLat = 0;
  private condCycle = 0;
  private condOff = -13;
  private condDir = 1;
  private condVisible = false;
  private catchCd = 0;
  private hzAcc = 0;
  private pollT = 0;
  private subwaySeen = false;
  private cleared = 0;
  private crates: THREE.Mesh[] = [];
  private conductor: CharacterModel | null = null;
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).subwayRoofRun = this;
    this.group.name = 'subway-roof-run';
    this.trainGroup.name = 'subway-roof-run-train';
    game.gfx.scene.add(this.group, this.trainGroup);
    this.buildTrack();
    this.buildTrain();
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ringThin', { x: CX, y: DECK_Y + 0.15, z: SECTIONS[0].z, scale: 2.2, color: 0xff2d78, owner: this.group });
    this.targetRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - the roof run is over'); });
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 17 && h < 24;
  }

  private buildTrack() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 3.4, 0.5, 200, CX, DECK_Y - 0.25, -125, 0x39434e); // deck
    for (const r of [-1.1, 1.1]) box(parts, 0.3, 0.14, 200, CX + r, DECK_Y + 0.07, -125, 0x9aa3ad); // rails
    for (const z of PIER_ZS) {
      box(parts, 1.2, DECK_Y - 0.5, 1.2, CX, (DECK_Y - 0.5) / 2, z, 0x5a646e); // pier
      box(parts, 3.8, 0.5, 1.8, CX, DECK_Y - 0.75, z, 0x42484f); // pier cap
    }
    // start platform, shrunk to fit the pavement corner (12 m from both roads)
    box(parts, 6, 0.4, 4, ENTRY_X, 0.2, ENTRY_Z, 0x6a7076);
    box(parts, 6, 2.2, 0.3, ENTRY_X + 5, 1.1, ENTRY_Z, 0x1f7a8a);
    box(parts, 2, 0.3, 2, ENTRY_X + 2, 0.55, ENTRY_Z, 0xffd23f);
    for (const t of TUNNELS) {
      const mid = (t.start + t.end) / 2;
      box(parts, 6.5, 0.5, t.end - t.start, CX, DECK_Y + 5.4, mid, 0x2b3238); // tunnel roof slab
      box(parts, 0.5, 5.4, t.end - t.start, CX - 3.4, DECK_Y + 2.7, mid, 0x565d66);
      box(parts, 0.5, 5.4, t.end - t.start, CX + 3.4, DECK_Y + 2.7, mid, 0x565d66);
      box(parts, 7, 5.6, 0.7, CX, DECK_Y + 2.8, t.start + 0.35, 0xff8a3d); // mouth frame
      box(parts, 5.4, 0.6, 0.8, CX, DECK_Y + 5.5, t.start + 0.35, 0xffd23f);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildTrain() {
    const parts: THREE.BufferGeometry[] = [];
    for (let c = -1; c <= 1; c++) {
      const z = c * 8.6;
      parts.push(tint(new THREE.BoxGeometry(2.9, 2.8, 8.2).toNonIndexed().translate(0, 1.6, z), 0x2e7d8f));
      parts.push(tint(new THREE.BoxGeometry(2.94, 0.7, 8.22).toNonIndexed().translate(0, 2.95, z), 0xe8e2d2));
      parts.push(tint(new THREE.BoxGeometry(2.6, 0.45, 7.8).toNonIndexed().translate(0, 3.42, z), 0x23282e)); // roof
      parts.push(tint(new THREE.BoxGeometry(2.94, 0.9, 8.22).toNonIndexed().translate(0, 2.35, z), 0x9fd8e8));
      parts.push(tint(new THREE.BoxGeometry(2.7, 0.5, 0.3).toNonIndexed().translate(0, 0.5, z + (c === -1 ? -4.2 : 4.2)), 0x23282e));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.55 }));
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.trainGroup.add(mesh);
    }
    for (const s of SECTIONS) {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.1, 1.6), mats.std({ color: s.color, roughness: 0.7, emissive: s.color, emissiveIntensity: 0.25 }));
      crate.position.set(0, 3.75, s.crateOff);
      crate.castShadow = false;
      crate.visible = false;
      this.trainGroup.add(crate);
      this.crates.push(crate);
    }
    this.trainGroup.position.set(CX, DECK_Y, this.tz);
  }

  private spawnConductor() {
    if (this.conductor) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.41));
    m.object.position.set(CX, ROOF_Y, this.tz + this.condOff);
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed && this.conductor === m) m.play('walk', 0); }).catch(() => {});
    this.trainGroup.add(m.object);
    this.conductor = m;
  }
  private removeConductor() {
    if (!this.conductor) return;
    this.trainGroup.remove(this.conductor.object);
    this.conductor = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, this.tz) }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.active || !this.hoursOpen()) return;
    this.active = true; this.idx = 0; this.cleared = 0; this.timeLeft = RUN_TIME;
    this.grip = 100; this.tz = START_Z; this.dwell = 0; this.dwellGrace = 0; this.ducked = false;
    this.tunnelPenalized = -1; this.roofOff = 0; this.roofLat = 0;
    this.condCycle = 0; this.condOff = -13; this.condDir = 1; this.condVisible = false; this.catchCd = 0;
    this.crates.forEach((c) => { c.visible = true; });
    this.spawnConductor();
    this.targetRing.setVisible(true);
    this.targetRing.set(CX, DECK_Y + 0.15, SECTIONS[0].z, 2.2);
    this.targetRing.setColor(SECTIONS[0].color);
    this.game.player.frozen = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-roof-run', text: 'Ride the roof, clear 5 cargo sections, duck 3 tunnels' });
    this.game.hud.toast('ROOF RUN', 'Ride the roof - clear 5 sections, duck every tunnel');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private clearSection() {
    if (!this.active || this.dwell <= 0) return;
    const s = SECTIONS[this.idx];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roof cargo' });
    this.grip = Math.min(100, this.grip + 10);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.crates[this.idx]) this.crates[this.idx].visible = false;
    this.cleared++; this.idx++; this.dwell = 0;
    this.game.hud.toast(`SECTION ${this.cleared}/5 CLEARED`, `+${PAY.petty} dollars - grip ${Math.round(this.grip)}%`);
    if (this.idx >= SECTIONS.length) { this.endRun(true, ''); return; }
    this.targetRing.set(CX, DECK_Y + 0.15, SECTIONS[this.idx].z, 2.2);
    this.targetRing.setColor(SECTIONS[this.idx].color);
  }

  private duck() {
    if (!this.active || this.ducked) return;
    this.ducked = true;
    this.game.hud.toast('DUCKED', 'Inside the car - the tunnel passes overhead');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private endRun(ok: boolean, reason: string) {
    if (!this.active && !ok) return;
    this.active = false;
    this.ducked = false;
    this.game.player.frozen = false;
    this.targetRing.setVisible(false);
    if (this.conductor) this.conductor.object.visible = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'roof run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'subway-roof-run' });
      this.game.hud.toast('ROOF RUN COMPLETE', `All 5 sections cleared - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'subway-roof-run' });
      if (reason) this.game.hud.toast('ROOF RUN FAILED', reason);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  private penaltyTunnel() {
    const ti = TUNNELS.findIndex((t) => this.tz >= t.start && this.tz <= t.end);
    if (ti < 0 || ti === this.tunnelPenalized || this.ducked) return;
    this.tunnelPenalized = ti;
    this.timeLeft -= 10;
    this.grip -= 34;
    this.game.hud.toast('TUNNEL! STAYED ON THE ROOF', '10 seconds lost - grip dropping');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    if (this.grip <= 0) this.endRun(false, 'Grip gone - you slid off the roof');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - START_Z) ** 2 > 300 * 300;
    if (!this.active && camFar) { this.group.visible = false; this.trainGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.trainGroup.visible = true;

    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.subwaySeen = this.game.feature('Subway') !== undefined; } catch { /* optional */ }
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.hoursOpen();
    const inter = (this.game as any).interact;

    if (!this.active) {
      this.tz = START_Z;
      this.trainGroup.position.set(CX, DECK_Y, this.tz);
      this.entryRing.setVisible(open && onFoot && Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) < 8);
      if (open && onFoot && inter && Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) < 6) {
        inter.offer({
          id: 'subway-roof-run-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 6, priority: 6, hold: HOLD_S,
          label: `Hold to climb the roof - 5 sections, finish ${PAY.big} dollars`,
          act: () => this.startRun(),
        });
        if (Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) < 60) this.game.frameBlips.push(this.blip);
      }
      this.setHud(Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) < 12
        ? (open ? 'ROOF RUN - hold the prompt to climb aboard' : `ROOF RUN - open 17:00-24:00${this.subwaySeen ? ' (real line is underground)' : ''}`)
        : '');
      return;
    }

    // ---- active: ride ----
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the roof run ends'); return; }

    const nextTunnel = TUNNELS.find((t) => t.end > this.tz && this.tz < t.start + 1);
    const inTunnel = TUNNELS.some((t) => this.tz >= t.start && this.tz <= t.end);
    if (this.ducked && !inTunnel && this.tz > (nextTunnel?.end ?? -999)) this.ducked = false;
    if (this.ducked && !TUNNELS.some((t) => this.tz >= t.start - 2 && this.tz <= t.end + 2)) this.ducked = false;

    if (this.catchCd > 0) this.catchCd -= dt;
    // 1 Hz tunnel penalty check
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; if (!this.ducked) this.penaltyTunnel(); if (this.active) this.catchCheck(); }

    // roof movement (keyboard; phones ride hands-free and eat the odd catch)
    if (!this.ducked) {
      this.roofOff = THREE.MathUtils.clamp(this.roofOff + this.game.input.axis('KeyS', 'KeyW') * 7 * dt, -11.5, 11.5);
      this.roofLat = THREE.MathUtils.clamp(this.roofLat + -this.game.input.axis('KeyA', 'KeyD') * 3.5 * dt, -0.9, 0.9);
    }
    // conductor cycle: walks the roof every 25 s
    this.condCycle += dt;
    if (this.condCycle >= COND_CYCLE) { this.condCycle = 0; this.condOff = -13; this.condDir = 1; }
    this.condVisible = this.condCycle < 13;
    if (this.condVisible) {
      this.condOff += this.condDir * 2.2 * dt;
      if (this.condOff > 13) { this.condOff = 13; this.condDir = -1; }
      if (this.condOff < -13) { this.condOff = -13; this.condDir = 1; }
    }
    if (this.conductor) {
      this.conductor.object.visible = this.condVisible;
      if (this.condVisible) {
        this.conductor.object.position.set(CX + 0, ROOF_Y, this.tz + this.condOff);
        this.conductor.object.rotation.y = this.condDir > 0 ? 0 : Math.PI;
        this.conductor.update(dt);
      }
    }

    // train motion + dwells at sections
    const sec = SECTIONS[this.idx];
    if (sec && this.dwell <= 0 && this.dwellGrace <= 0 && Math.abs(this.tz - sec.z) < 0.4) this.dwell = DWELL_S;
    if (this.dwell > 0) {
      this.dwell -= dt;
      if (this.dwell <= 0) this.dwellGrace = 0.35; // brief grace for a completed hold
    } else if (this.dwellGrace > 0) {
      this.dwellGrace -= dt;
      if (this.dwellGrace <= 0) { this.endRun(false, 'Cargo left behind - section missed'); return; }
    } else if (this.tz < END_Z) {
      this.tz += SPEED * dt;
    }
    this.trainGroup.position.set(CX, DECK_Y, this.tz);

    // keep the player glued to the roof
    this._v.set(CX + this.roofLat, this.ducked ? ROOF_Y - 1.4 : ROOF_Y, this.tz + this.roofOff);
    this.game.player.teleport(this._v);
    this.game.player.facing = 0;

    // offers: clear current section while dwelling, duck before a tunnel mouth
    const px = this._v.x, pz = this._v.z;
    if (sec && this.dwell > 0 && inter && Math.abs(this.roofOff - sec.crateOff) < 4.5) {
      inter.offer({
        id: 'subway-roof-run-section', x: px, y: ROOF_Y, z: pz, r: 4, priority: 9, hold: HOLD_S,
        label: `Hold to clear roof cargo ${this.idx + 1}/5 - ${PAY.petty} dollars`,
        act: () => this.clearSection(),
      });
    }
    if (inter && !this.ducked && nextTunnel && this.tz < nextTunnel.start && nextTunnel.start - this.tz < 22 && this.dwell <= 0) {
      inter.offer({
        id: 'subway-roof-run-duck', x: px, y: ROOF_Y, z: pz, r: 4, priority: 8, hold: HOLD_S,
        label: 'Hold to duck inside before the tunnel',
        act: () => this.duck(),
      });
    }
    if (sec) {
      this.blip.x = CX; this.blip.z = sec.z; this.blip.color = '#' + sec.color.toString(16).padStart(6, '0');
      this.game.frameBlips.push(this.blip);
    }
    const off = sec ? sec.crateOff - this.roofOff : 0;
    this.setHud(`ROOF RUN ${this.cleared}/5 - ${sec ? `crate ${Math.abs(off) < 4 ? 'HERE' : `${Math.round(Math.abs(off))} m ${off > 0 ? 'ahead (W)' : 'back (S)'}`} - ` : ''}${Math.ceil(this.timeLeft)}s - GRIP ${Math.max(0, Math.round(this.grip))}%${this.ducked ? ' - DUCKED' : inTunnel ? ' - IN THE TUNNEL!' : nextTunnel && nextTunnel.start - this.tz < 22 ? ' - TUNNEL MOUTH AHEAD: DUCK' : ''}`);
  }

  private catchCheck() {
    if (!this.condVisible || this.ducked || this.catchCd > 0) return;
    if (Math.abs(this.roofOff - this.condOff) < 3 && Math.abs(this.roofLat) < 1.2) {
      this.catchCd = 3;
      this.timeLeft -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('CONDUCTOR SPOTTED YOU', '10 seconds lost - 25 heat');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      if (this.timeLeft <= 0) this.endRun(false, 'Spotted with the clock gone');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, cleared: this.cleared, grip: Math.round(this.grip), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tz: Math.round(this.tz), ducked: this.ducked, conductor: this.condVisible, subwaySeen: this.subwaySeen };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.player.frozen = false;
    this.removeConductor();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.trainGroup);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.trainGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.entryRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).subwayRoofRun;
  }
}
