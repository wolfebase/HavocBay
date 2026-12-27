import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 800, CZ = 300, NEAR = 300;
const DOCK_X = 812, FERRY_Z = 314, HOME_X = 884;
const CAP = 8, GOAL = 4, SHIFT_LEN = 300;
const BEAT = 1.5, BEAT_WIN = 0.35;
const OPEN_H = 7, CLOSE_H = 19;

type Phase = 'parked' | 'idle' | 'approach' | 'board' | 'depart';
interface Ped { m: CharacterModel; x: number; z: number; tx: number; tz: number; state: 'wait' | 'walk' | 'aboard'; }

function part(hex: number, x: number, y: number, z: number, w = 1, h = 1, d = 1, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return g;
}
function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class FerryBellRing implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private ferry!: THREE.Mesh;
  private ferryX = DOCK_X;
  private bellMat = mats.unique({ color: 0xd8b13a, metalness: 0.85, roughness: 0.35, emissive: 0xffaa22, emissiveIntensity: 0.25 });
  private peds: Ped[] = [];
  private phase: Phase = 'parked';
  private phaseT = 0;
  private shift = false;
  private shiftT = 0;
  private ferriesFull = 0;
  private boarded = 0;
  private beatAcc = 0;
  private gy = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private bellFlash = 0;
  private stallWall: any = null;

  constructor(private game: Game) {
    (game as any).ferryBellRing = this;
    this.group.name = 'ferry-bell-ring';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat apron */ }
    this.buildStatic();
    this.buildFerry();
    this.buildPeds();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: this.gy, z: CZ, sx: 1.6, sy: 14, sz: 1.6, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aeeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildStatic() {
    const post = mergeAll([
      part(0x3a4a55, 0, 1.1, 0, 0.35, 2.2, 0.35),
      part(0x22303a, 0, 2.35, 0, 1.1, 0.18, 0.5),
      part(0x8a5a3a, 0, 0.1, 0, 1.4, 0.2, 1.4),
    ]);
    if (post) {
      const m = new THREE.Mesh(post, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      m.position.set(CX, this.gy, CZ); m.castShadow = false; m.receiveShadow = true; this.group.add(m);
    }
    const bellGeo = new THREE.ConeGeometry(0.42, 0.6, 12);
    const bell = new THREE.Mesh(bellGeo, this.bellMat);
    bell.position.set(CX, this.gy + 2.7, CZ); bell.castShadow = false;
    this.group.add(bell);
    const s = props.add(this.group, 'stall', { x: CX - 6, y: this.gy, z: CZ - 2, rotY: Math.PI / 2, text: 'TICKETS', color: 0x35e0ff });
    try { this.stallWall = props.solid(this.game as any, s); } catch { this.stallWall = null; }
    props.add(this.group, 'lamp', { x: CX + 6, y: this.gy, z: CZ + 6 });
    props.add(this.group, 'neon', { x: CX + 6, y: this.gy + 4.2, z: CZ + 6, rotY: Math.PI / 2, text: 'FERRY', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 10, y: this.gy, z: CZ + 4, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'cart', { x: CX + 10, y: this.gy, z: CZ - 4, rotY: -0.4, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX - 4, y: this.gy, z: CZ + 9, color: 0xd8642a });
  }

  private buildFerry() {
    const geo = mergeAll([
      part(0x1d4e89, 0, 1.1, 0, 17, 2.2, 6.2),
      part(0x2f6fb8, 0, 2.35, 0, 16.4, 0.35, 5.6),
      part(0xf2ead8, -2.5, 3.4, 0, 7, 2, 4.6),
      part(0x111a24, -2.5, 3.9, 0, 7.2, 0.7, 4.8),
      part(0xffd23f, -2.5, 3.4, 2.35, 6.6, 0.6, 0.1),
      part(0xffd23f, -2.5, 3.4, -2.35, 6.6, 0.6, 0.1),
      part(0xd84a32, 4.5, 4.6, 0, 1.4, 2.4, 1.4),
      part(0x8a8f96, 7.6, 4.4, 0, 0.25, 3.6, 0.25),
      part(0x35e0ff, 7.6, 6.3, 0, 0.6, 0.5, 0.6),
      part(0x22303a, -7.6, 1.6, 0, 1.2, 1.4, 5.4),
      part(0xffffff, 0, 2.9, 2.85, 4, 0.5, 0.12),
      part(0xffffff, 0, 2.9, -2.85, 4, 0.5, 0.12),
    ]);
    if (!geo) return;
    this.ferry = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    this.ferry.castShadow = false; this.ferry.receiveShadow = true;
    this.ferry.position.set(this.ferryX, this.gy + 0.35, FERRY_Z);
    this.group.add(this.ferry);
  }

  private buildPeds() {
    for (let i = 0; i < CAP; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.11));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const x = CX - 13 + i * 1.15, z = CZ - 5 + (i % 2) * 1.6;
      m.object.position.set(x, this.gy, z);
      this.group.add(m.object);
      this.peds.push({ m, x, z, tx: x, tz: z, state: 'wait' });
    }
  }

  private groundY(): number { return this.gy; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private beatDist(): number { const ph = (this.game.time / BEAT) % 1; return Math.min(ph, 1 - ph) * BEAT; }
  private onBeat(): boolean { return this.beatDist() <= BEAT_WIN; }
  private beatActive(): boolean { return this.shift && (this.phase === 'approach' || this.phase === 'board'); }

  start() {
    if (this.shift || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('FERRY CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    this.shift = true; this.shiftT = SHIFT_LEN; this.ferriesFull = 0; this.boarded = 0;
    this.phase = 'idle'; this.phaseT = 4; this.ferryX = DOCK_X;
    this.resetPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-bell-ring', text: 'Ring on the beat - board 4 full ferries' });
    this.game.hud.toast('FERRY SHIFT', `Board ${GOAL} full ferries in 5 minutes`);
  }

  async startWithDialogue() {
    if (this.shift) return;
    if (!this.open()) { this.game.hud.toast('FERRY CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      const pick = await d.play([
        { who: 'Marisol', text: 'Ring the bell on the beat and the passengers climb aboard. Off the beat and you lose ten seconds.' },
        { who: 'player', text: 'Four full boats, five minutes?', choice: [{ label: 'Ring the bell', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick !== 'yes') return;
    }
    this.start();
  }

  stop() {
    if (!this.shift) return;
    this.shift = false; this.phase = 'parked'; this.ferryX = DOCK_X; this.boarded = 0;
    this.resetPeds();
    this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'abandon', id: 'ferry-bell-ring' }); } catch { /* optional */ }
  }

  private resetPeds() {
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      p.state = 'wait'; p.x = CX - 13 + i * 1.15; p.z = CZ - 5 + (i % 2) * 1.6;
      p.m.object.position.set(p.x, this.gy, p.z); p.m.object.visible = true;
      try { p.m.play('idle', 0); } catch { /* not ready */ }
    }
  }

  private ringBell() {
    if (!this.shift) return;
    if (!this.beatActive()) { this.game.hud.toast('NO FERRY YET', 'Wait for the boat to come in'); return; }
    this.bellFlash = 1;
    if (this.onBeat()) {
      const p = this.peds.find((q) => q.state === 'wait');
      if (!p) { this.game.hud.toast('BOAT FULL', 'All passengers aboard'); return; }
      p.state = 'walk'; p.tx = this.ferryX - 2.5; p.tz = FERRY_Z - 2;
      this.boarded++;
      this.game.hud.toast('ON THE BEAT', `${this.boarded}/${CAP} aboard`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.shiftT = Math.max(0, this.shiftT - 10);
      this.game.hud.toast('OFF BEAT', 'Ten seconds lost');
      this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* optional */ }
  }

  private arrive() {
    if (this.boarded >= CAP) {
      this.ferriesFull++;
      this.game.bus.emit('cash', { amount: 30, reason: 'full ferry' });
      this.game.hud.toast('FULL FERRY', `${this.ferriesFull}/${GOAL} full - +30 dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
      if (this.ferriesFull >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry bell shift' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-bell-ring' });
        this.game.hud.toast('SHIFT COMPLETE', `+${PAY.job} dollars`);
        this.stop(); return;
      }
    } else if (this.shift) {
      this.shiftT = Math.max(0, this.shiftT - 10);
      this.game.hud.toast('HALF EMPTY', `${this.boarded}/${CAP} aboard - ten seconds lost`);
    }
    this.phase = 'depart'; this.phaseT = 12;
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
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    if (this.bellFlash > 0) this.bellFlash = Math.max(0, this.bellFlash - dt * 3);
    this.bellMat.emissiveIntensity = 0.25 + this.bellFlash * 1.6 + (this.beatActive() && this.onBeat() ? 0.7 : 0);
    const pulse = this.beatActive() && this.onBeat() ? 2.9 : 2.2;
    this.ring.set(CX, this.gy + 0.06, CZ, pulse);
    this.ring.setColor(this.beatActive() && this.onBeat() ? 0x7dff6a : 0x35e0ff);
    this.beam.setVisible(this.beatActive() && this.onBeat());

    // 1 Hz housekeeping only while a shift runs (state changes, timeout)
    if (this.shift) {
      this.beatAcc += dt;
      if (this.beatAcc >= 1) {
        this.beatAcc = 0;
        if (this.shiftT <= 0) {
          this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-bell-ring' });
          this.game.hud.toast('TIME UP', `${this.ferriesFull}/${GOAL} full ferries`);
          this.stop();
        }
      }
    }

    if (this.shift) {
      this.shiftT -= dt;
      this.phaseT -= dt;
      if (this.phase === 'idle' && this.phaseT <= 0) { this.phase = 'approach'; this.phaseT = 18; this.ferryX = HOME_X; }
      else if (this.phase === 'approach') {
        this.ferryX = Math.max(DOCK_X, this.ferryX - (HOME_X - DOCK_X) / 18 * dt);
        if (this.phaseT <= 0) { this.phase = 'board'; this.phaseT = 24; }
      } else if (this.phase === 'board' && this.phaseT <= 0) this.arrive();
      else if (this.phase === 'depart') {
        this.ferryX = Math.min(HOME_X, this.ferryX + (HOME_X - DOCK_X) / 12 * dt);
        if (this.phaseT <= 0) { this.phase = 'idle'; this.phaseT = 6; this.boarded = 0; this.resetPeds(); }
      }
      this.ferry.position.set(this.ferryX, this.gy + 0.35 + Math.sin(this.game.time * 1.1) * 0.04, FERRY_Z);
      this.setHud(`FERRY ${this.ferriesFull}/${GOAL} full - ${this.boarded}/${CAP} aboard - ${Math.max(0, Math.ceil(this.shiftT))}s`);
    } else {
      this.ferry.position.set(DOCK_X, this.gy + 0.35, FERRY_Z);
      const p = this.game.player.position;
      const nearBell = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
      this.setHud(nearBell && this.open() ? 'Ring the bell to start a ferry shift' : '');
    }

    // offers (on foot only)
    if (!this.game.player.vehicle && !this.game.dead && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'ferry-bell-ring', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
        label: this.shift ? 'Ring the bell' : `Start ferry shift - ${PAY.job} dollars`,
        act: () => (this.shift ? this.ringBell() : this.startWithDialogue()),
      });
    }

    // passengers: walk to the deck, then vanish aboard
    for (const p of this.peds) {
      if (p.state === 'walk') {
        p.tx = this.ferryX - 2.5; p.tz = FERRY_Z - 2;
        const ddx = p.tx - p.x, ddz = p.tz - p.z, dist = Math.hypot(ddx, ddz);
        if (dist < 0.4) { p.state = 'aboard'; p.m.object.visible = false; continue; }
        const sp = Math.min(3.2 * dt, dist);
        p.x += ddx / dist * sp; p.z += ddz / dist * sp;
        p.m.object.position.set(p.x, this.gy, p.z);
        p.m.object.rotation.y = Math.atan2(ddx, ddz);
        try { p.m.locomote(3.2); } catch { /* not ready */ }
      } else if (p.state === 'wait') {
        p.m.object.position.set(p.x, this.gy, p.z);
        p.m.object.rotation.y = Math.atan2(DOCK_X - p.x, FERRY_Z - p.z);
      }
      if (cam.distanceToSquared(p.m.object.position) < 14400) { try { p.m.update(dt); } catch { /* not ready */ } }
    }
  }

  busy(): boolean { return this.shift; }

  debug() {
    let boats = false;
    try { boats = !!this.game.feature('Boats'); } catch { /* optional */ }
    return {
      active: this.shift, visible: this.group.visible, phase: this.phase,
      boarded: this.boarded, ferriesFull: this.ferriesFull, shiftLeft: Math.max(0, Math.ceil(this.shiftT)),
      onBeat: this.onBeat(), boats, peds: this.peds.length, groundY: this.gy,
    };
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    this.hud?.remove();
    this.ring.remove(); this.beam.remove();
    if (this.stallWall) { try { this.game.world.removeCollider(this.stallWall, false); } catch { /* gone */ } this.stallWall = null; }
    this.game.gfx.scene.remove(this.group);
    this.bellMat.dispose();
    for (const child of [...this.group.children]) {
      const m = child as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose(); // only our own direct meshes: ferry, bell, post (props are shared)
    }
    delete (this.game as any).ferryBellRing;
  }
}
