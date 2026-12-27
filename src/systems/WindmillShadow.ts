import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 850, CZ = -356;
const MILL_X = 862, MILL_Z = -356;
const START_X = 862, START_Z = -340;
const GATE_X = 862, GATE_Z = -372;
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 18;
const NEED = 6, RUN_S = 360, PENALTY = 10;
const SHADOW_HALF = 0.28, SHADOW_IN = 9, SHADOW_OUT = 25;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler();

function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  return new THREE.Mesh(geo, mats.std({ color: 0xffffff, roughness: 0.85 }));
}

export class WindmillShadow implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private gy = 0;
  private blades = new THREE.Group();
  private bladeGeo: THREE.BufferGeometry;
  private shadows!: InstBatch;
  private startRing!: InstHandle;
  private gateRing!: InstHandle;
  private stallRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private crossed = 0;
  private timeLeft = RUN_S;
  private angle = 0.4;
  private armed = false;
  private inShadowPrev = false;
  private gateCd = 0;
  private checkAcc = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).windmillShadow = this;
    this.group.name = 'windmill-shadow';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(MILL_X, MILL_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    try { const s = JSON.parse(localStorage.getItem('havocbay-windmill-shadow') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    this.bladeGeo = new THREE.BoxGeometry(1.15, 11, 0.18).translate(0, 6.1, 0);
    this.build();
    this.startRing = inst.add('ring', { x: START_X, y: this.gy + 0.06, z: START_Z, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.gateRing = inst.add('ring', { x: GATE_X, y: this.gy + 0.06, z: GATE_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.stallRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.4, color: 0xff8a3a, owner: this.group });
    this.shadows = inst.batch('shadow', 4, { owner: this.group, color: 0x1a2030 });
    this.updateShadows(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'windmill', name: 'WINDMILL', glyph: 'M', bg: '#c97a2a',
      rows: () => [{ t: 'Windmill Shadow', s: this.active ? `${this.crossed}/${NEED} crossings - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - ${NEED} crossings pay ${PAY.gig} dollars`, c: '#ffd23f' },
        { t: 'Start a run', s: this.active ? 'Run live' : `${PAY.gig} dollars`, act: () => this.start() }],
    });
  }

  private build() {
    const gy = this.gy;
    const stone: THREE.BufferGeometry[] = [];
    const tower = new THREE.CylinderGeometry(1.7, 2.5, 12, 12).toNonIndexed();
    tower.translate(MILL_X, gy + 6, MILL_Z); stone.push(tower);
    const base = new THREE.BoxGeometry(6.4, 1.6, 6.4).toNonIndexed();
    base.translate(MILL_X, gy + 0.8, MILL_Z); stone.push(base);
    const door = new THREE.BoxGeometry(1.4, 2.6, 0.3).toNonIndexed();
    door.translate(MILL_X - 2.2, gy + 1.3, MILL_Z + 2.4); stone.push(door);
    const win = new THREE.BoxGeometry(0.9, 1.1, 0.25).toNonIndexed();
    win.translate(MILL_X - 1.2, gy + 8.5, MILL_Z + 2.1); stone.push(win);
    const stoneMesh = merged(stone);
    if (stoneMesh) { stoneMesh.material = mats.std({ color: 0xb8a888, roughness: 0.95 }); stoneMesh.castShadow = false; stoneMesh.receiveShadow = true; this.group.add(stoneMesh); }

    const wood: THREE.BufferGeometry[] = [];
    const roof = new THREE.ConeGeometry(2.6, 3.4, 12).toNonIndexed();
    roof.translate(MILL_X, gy + 13.7, MILL_Z); wood.push(roof);
    const rim = new THREE.BoxGeometry(4.2, 0.5, 4.2).toNonIndexed();
    rim.translate(MILL_X, gy + 12.1, MILL_Z); wood.push(rim);
    const fenceGeo = new THREE.BoxGeometry(0.16, 1.1, 0.16).toNonIndexed();
    for (let i = 0; i < 9; i++) { const g = fenceGeo.clone().toNonIndexed(); g.translate(838 + i * 5.5, gy + 0.55, -330); wood.push(g); }
    const rail = new THREE.BoxGeometry(44, 0.12, 0.12).toNonIndexed();
    rail.translate(860, gy + 1.0, -330); wood.push(rail);
    const woodMesh = merged(wood);
    if (woodMesh) { woodMesh.material = mats.std({ color: 0x7a4f2a, roughness: 0.8 }); woodMesh.castShadow = false; this.group.add(woodMesh); }
    fenceGeo.dispose();

    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), mats.std({ color: 0x8a8f96, roughness: 0.45, metalness: 0.7 }));
    hub.position.set(MILL_X - 2.3, gy + 12.6, MILL_Z); hub.castShadow = false;
    this.group.add(hub);
    const bladeMat = mats.std({ color: 0xe8ddc0, roughness: 0.75 });
    this.blades.position.set(MILL_X - 2.7, gy + 12.6, MILL_Z);
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(this.bladeGeo, bladeMat);
      b.rotation.x = i * Math.PI / 2; b.castShadow = false;
      this.blades.add(b);
    }
    this.group.add(this.blades);

    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'MILL SHADOW', color: 0xc97a2a });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ + 9 });
    props.add(this.group, 'neon', { x: CX - 2, y: gy + 4.2, z: CZ, rotY: Math.PI / 2, text: 'MILL', color: 0xffa03a });
    props.add(this.group, 'crates', { x: CX - 4, z: CZ + 6, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 4, z: CZ - 6, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX + 6, z: CZ + 10, rotY: Math.PI });
  }

  private windFactor(): number {
    const w: any = (this.game as any).weather;
    let wind = 0.4;
    if (w) {
      if (typeof w.cur?.wind === 'number') wind = w.cur.wind;
      else if (w.wind && typeof w.wind.x === 'number') wind = Math.hypot(w.wind.x, w.wind.z) * 0.4;
      else if (typeof w.windSpeed === 'number') wind = w.windSpeed * 0.1;
      if (w.raining === true) wind *= 0.7;
    }
    return Math.max(0.7, Math.min(1.5, 0.85 + wind * 0.35));
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private shadowAngle(): number { return this.angle + 0.7; }

  inShadowAt(x: number, z: number): boolean {
    const dx = x - MILL_X, dz = z - MILL_Z;
    const r = Math.hypot(dx, dz);
    if (r < SHADOW_IN || r > SHADOW_OUT) return false;
    return Math.abs(angDiff(Math.atan2(dx, dz), this.shadowAngle())) < SHADOW_HALF;
  }

  private updateShadows(force = false) {
    const sa = this.shadowAngle();
    for (let i = 0; i < 4; i++) {
      const a = sa + i * Math.PI / 2;
      _p.set(MILL_X + Math.sin(a) * 17, this.gy + 0.07, MILL_Z + Math.cos(a) * 17);
      _e.set(0, a, 0); _q.setFromEuler(_e);
      _s.set(6, 1, 12);
      _m.compose(_p, _q, _s);
      this.shadows.setMatrixAt(i, _m);
    }
    void force;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private cue(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(MILL_X, this.gy + 2, MILL_Z) });
  }

  start() {
    if (this.active || !this.open()) return;
    this.active = true; this.crossed = 0; this.timeLeft = RUN_S;
    this.armed = false; this.inShadowPrev = false; this.gateCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'windmill-shadow', text: `Cross ${NEED} gaps - pays ${PAY.gig} dollars` });
    this.game.hud.toast('WINDMILL SHADOW', `Wait for the gap, cross ${NEED} in ${RUN_S / 60} minutes - +${PAY.gig} dollars`);
    this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private stop(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.armed = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'windmill shadow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'windmill-shadow', text: `${NEED} gaps crossed - +${PAY.gig} dollars` });
      this.game.hud.toast('ALL GAPS CROSSED!', `+${PAY.gig} dollars - no dust traps tripped`);
      if (NEED > this.best) { this.best = NEED; try { localStorage.setItem('havocbay-windmill-shadow', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'windmill-shadow', text: why });
      this.game.hud.toast('RUN OVER', why);
    }
    this.setHud('');
  }

  stopRun() { this.stop(false, `${this.crossed}/${NEED} gaps crossed`); }

  private bankGate() {
    if (!this.active || this.gateCd > 0) return;
    const p = this.game.player.position;
    if (!this.armed) { this.game.hud.toast('GO TO THE START RING', 'Cross from the green ring, then tap the gate'); return; }
    if (this.inShadowAt(p.x, p.z)) {
      this.timeLeft -= PENALTY; this.gateCd = 2;
      this.game.hud.toast('MISSED GAP!', 'Shadow on the gate -10 seconds');
      this.cue('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.4);
      return;
    }
    this.crossed++; this.armed = false;
    this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.crossed >= NEED) { this.stop(true, ''); return; }
    this.game.hud.toast(`GAP CROSSED ${this.crossed}/${NEED}`, 'Back to the start ring for the next one');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    this.angle += Math.min(dt, 0.05) * 0.45 * this.windFactor();
    this.blades.rotation.x = this.angle;
    this.updateShadows();

    this.frameBlip();
    this.offers();
    if (!this.active) {
      const p = this.game.player.position;
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64
        ? this.open() ? `WINDMILL SHADOW - ${NEED} crossings pay ${PAY.gig} dollars` : `WINDMILL SHADOW opens ${OPEN_H}:00-${CLOSE_H}:00`
        : '');
      return;
    }

    this.timeLeft -= dt;
    this.gateCd = Math.max(0, this.gateCd - dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 9) this.armed = true;
    if (this.timeLeft <= 0) { this.stop(false, `Time up - ${this.crossed}/${NEED} gaps crossed`); return; }

    this.checkAcc += dt;
    if (onFoot && this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const inSh = this.inShadowAt(p.x, p.z);
      if (inSh && !this.inShadowPrev) {
        this.timeLeft -= PENALTY;
        this.game.hud.toast('DUST TRAP!', 'You crossed in the blade shadow -10 seconds');
        this.cue('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.45);
        (this.game as any).pedestrians?.scare?.(p, 12);
      }
      this.inShadowPrev = inSh;
    }
    const sh = this.inShadowAt(p.x, p.z);
    this.setHud(`WINDMILL ${this.crossed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${sh ? 'SHADOW! WAIT' : this.armed ? 'GO - TAP THE GATE' : 'GO TO START RING'}`);
  }

  private frameBlip() { this.game.frameBlips.push(this.blip); }

  private offers() {
    const g = this.game;
    const p = g.player.position;
    if (g.player.vehicle || g.dead) return;
    const interact = (g as any).interact;
    if (!interact?.offer) return;
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({
          id: 'windmill-shadow-start', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: this.open() ? `Cross ${NEED} gaps - pays ${PAY.gig} dollars` : `Windmill Shadow opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
      }
      return;
    }
    if ((p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 16) {
      const sh = this.inShadowAt(p.x, p.z);
      interact.offer({
        id: 'windmill-shadow-gate', x: GATE_X, y: this.gy + 1, z: GATE_Z, r: 4, priority: 4,
        label: sh ? 'Shadow on the gate - wait' : `Bank gap ${this.crossed + 1}/${NEED} - cross in the gap`,
        act: () => this.bankGate(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, crossed: this.crossed,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), armed: this.armed,
      angle: Number(this.angle.toFixed(2)), open: this.open(), best: this.best, gy: this.gy,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.bladeGeo) m.geometry.dispose(); });
    this.bladeGeo.dispose();
    this.startRing.remove(); this.gateRing.remove(); this.stallRing.remove();
    this.shadows.dispose();
    this.hud?.remove();
    delete (this.game as any).windmillShadow;
  }
}
