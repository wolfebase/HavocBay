// clearing: 24
// Windmill Blade Swap - the fun is phase, not strength: a blade only takes a
// swap while it is in the top 20 degrees of its turn. Wait for the rotation,
// pick the blade with A/D, hold E at the gantry and swap as it tops.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 2240, CZ = -70, NEAR = 300;
const GY_FALLBACK = 74.9;
const RUN_S = 240, NEED = 4, TOP_HALF = Math.PI / 9; // 20 degrees either side of top
const HUB_Y = 11, BLADE_LEN = 5.2;
const GANTRY_X = CX + 10, GANTRY_Z = CZ + 6;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class WindmillBladeSwap implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY_FALLBACK;
  private rotor = new THREE.Group();
  private blades: THREE.Mesh[] = [];
  private bladeMats: THREE.MeshStandardMaterial[] = [];
  private spares: InstBatch | null = null;
  private topMark: InstHandle | null = null;
  private gantryRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private left = 0;
  private sel = 0;
  private swaps = 0;
  private hits = 0;
  private rotorAngle = 0.6;
  private windSpeed = 3;
  private rotSpeed = 0.8;
  private checkT = 0;
  private lastOpen = false;
  private runs = 0;
  private bestClean = 0;

  constructor(private game: Game) {
    (game as any).windmillBladeSwap = this;
    this.group.name = 'windmill-blade-swap';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.topMark = inst.add('orb', { x: CX, y: this.gy + HUB_Y + BLADE_LEN, z: CZ + 2.2, scale: 0.35, color: 0xffd23f, owner: this.group });
    this.gantryRing = inst.add('ring', { x: GANTRY_X, y: this.gy + 0.06, z: GANTRY_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    game.gfx.scene.add(this.group);
  }

  private build() {
    const gy = this.gy;
    // Tower, cap, door and platform: one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const tower = coloured(new THREE.CylinderGeometry(1.25, 2.3, HUB_Y, 12), 0xb8c8d8);
    tower.translate(CX, gy + HUB_Y / 2, CZ); parts.push(tower);
    const cap = coloured(new THREE.CylinderGeometry(0.4, 1.7, 1.6, 12), 0x8a4a2a);
    cap.translate(CX, gy + HUB_Y + 0.8, CZ); parts.push(cap);
    const door = coloured(new THREE.BoxGeometry(1.1, 2.2, 0.2), 0x5a3a22);
    door.translate(CX, gy + 1.1, CZ + 2.05); parts.push(door);
    const platform = coloured(new THREE.BoxGeometry(4.2, 0.5, 4.2), 0x6e6255);
    platform.translate(CX, gy + 0.25, CZ + 0.4); parts.push(platform);
    const beam = coloured(new THREE.BoxGeometry(0.3, 0.3, 3.4), 0x4a3a2a);
    beam.translate(CX, gy + HUB_Y - 0.4, CZ + 0.8); parts.push(beam);
    const mesh = mergeParts(parts); if (mesh) this.group.add(mesh);
    // Rotor hub + 4 blades facing +z (toward the show camera).
    this.rotor.position.set(CX, gy + HUB_Y, CZ + 2.2);
    this.group.add(this.rotor);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.7, 10), mats.std({ color: 0x39424a, roughness: 0.4, metalness: 0.7 }));
    hub.rotation.x = Math.PI / 2; hub.castShadow = false;
    this.rotor.add(hub);
    const colours = [0xe8e4da, 0xd8542a, 0x2f8f5b, 0x2a6fd8];
    for (let i = 0; i < 4; i++) {
      const bp: THREE.BufferGeometry[] = [];
      const shaft = coloured(new THREE.BoxGeometry(0.32, BLADE_LEN, 0.32), 0x8a6a40);
      shaft.translate(0, BLADE_LEN / 2, 0); bp.push(shaft);
      const sail = coloured(new THREE.BoxGeometry(1.7, 3.9, 0.12), colours[i]);
      sail.translate(1.05, BLADE_LEN - 1.6, 0); bp.push(sail);
      const tip = coloured(new THREE.BoxGeometry(1.7, 0.35, 0.16), 0xffd23f);
      tip.translate(1.05, BLADE_LEN - 0.18, 0); bp.push(tip);
      const geo = mergeGeometries(bp.map((g) => g.toNonIndexed()), false);
      bp.forEach((g) => g.dispose());
      if (!geo) continue;
      const mat = mats.unique({ vertexColors: true, roughness: 0.7, emissive: colours[i], emissiveIntensity: 0 });
      const blade = new THREE.Mesh(geo, mat);
      blade.rotation.z = -i * Math.PI / 2;
      blade.castShadow = false;
      this.rotor.add(blade);
      this.blades.push(blade); this.bladeMats.push(mat);
    }
    // Spare rack + 4 spare blades in one SharedInst batch.
    const rack: THREE.BufferGeometry[] = [];
    for (const dx of [-2.1, 2.1]) {
      const post = coloured(new THREE.BoxGeometry(0.25, 1.1, 0.25), 0x5a4a38);
      post.translate(CX - 7 + dx, gy + 0.55, CZ + 6); rack.push(post);
    }
    const rail = coloured(new THREE.BoxGeometry(4.6, 0.18, 0.3), 0x7a6a50);
    rail.translate(CX - 7, gy + 1.1, CZ + 6); rack.push(rail);
    const rackMesh = mergeParts(rack); if (rackMesh) this.group.add(rackMesh);
    this.spares = inst.batch('box', 4, { owner: this.group, color: 0xc8b08a });
    for (let i = 0; i < 4; i++) {
      _q.setFromAxisAngle(_up, 0.25 * (i % 2 ? 1 : -1));
      _m.compose(_p.set(CX - 9 + i * 1.4, gy + 0.9, CZ + 6), _q, _s.set(1.1, 0.28, 4.0));
      this.spares.setMatrixAt(i, _m);
    }
    // Dressing: gantry, stall, lamps, floodlight, neon.
    props.add(this.group, 'gantry', { x: GANTRY_X, y: gy, z: GANTRY_Z, rotY: -Math.PI / 2, text: 'MILL SWAP', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX - 13, y: gy, z: CZ + 2, rotY: 0.4, text: 'BLADE SHED', color: 0xd8542a });
    props.add(this.group, 'lamp', { x: CX + 6, y: gy, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 7, y: gy, z: CZ - 6, rotY: Math.PI });
    props.add(this.group, 'neon', { x: CX - 4, y: gy + 6.5, z: CZ + 2.3, text: 'MILL', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 4, y: gy, z: CZ + 8, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX + 4, y: gy, z: CZ + 10, rotY: 0.2 });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  start(chargeEntry = false): void {
    if (this.running || this.disposed) return;
    if (chargeEntry && !charge(this.game, PAY.petty, 'mill swap entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.left = RUN_S; this.sel = 0; this.swaps = 0; this.hits = 0;
    if (this.spares) for (const h of this.spares.handles) h.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'windmill-blade-swap', text: 'Swap 4 blades at the top' });
    this.game.hud.toast('MILL SWAP', `4 swaps in 4 minutes - entry ${PAY.petty} dollars`);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'windmill-blade-swap' });
  }

  busy(): boolean { return this.running; }

  private atTop(i: number): boolean {
    const a = this.rotorAngle - i * Math.PI / 2;
    return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) <= TOP_HALF;
  }

  private trySwap() {
    if (!this.running) return;
    if (this.atTop(this.sel)) {
      this.swaps++;
      if (this.spares && this.spares.handles[this.swaps - 1]) this.spares.handles[this.swaps - 1].setVisible(false);
      const mat = this.bladeMats[this.sel];
      if (mat) { const fresh = [0xffd23f, 0x3cdc5a, 0x35e0ff, 0xff6bd6][this.swaps % 4]; mat.color.setHex(fresh); mat.emissive.setHex(fresh); }
      this.game.bus.emit('toast', { big: 'CLEAN SWAP', small: `${this.swaps}/${NEED} blades` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      this.sel = (this.sel + 1) % 4;
      if (this.swaps >= NEED) this.finish(true);
    } else {
      this.hits++;
      const lost = takeUpTo(this.game, PAY.petty, 'clumsy blade swap');
      this.game.bus.emit('toast', { big: 'HIT THE BLADE', small: `-${lost} dollars - wait for the top` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    }
  }

  private finish(ok: boolean) {
    const clean = ok && this.hits === 0;
    this.running = false; this.runs++;
    if (ok && clean) this.bestClean++;
    if (ok) {
      const pay = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: clean ? 'clean mill swap' : 'mill swap' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'windmill-blade-swap' });
      this.game.hud.toast(clean ? 'FLAWLESS MILL' : 'MILL DONE', `+${pay} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'windmill-blade-swap' });
      this.game.hud.toast('TIME UP', 'The mill keeps turning - try again');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    // Wind-driven rotation speed, sampled 10 Hz; rotation itself every frame.
    this.checkT += d;
    if (this.checkT >= 0.1) {
      this.checkT = 0;
      let ws = 3;
      try { const w = (this.game as any).weather?.wind; if (w) ws = Math.hypot(w.x, w.z); } catch { /* calm default */ }
      this.windSpeed = ws;
      this.rotSpeed = Math.max(0.4, Math.min(1.25, 0.35 + ws * 0.14));
    }
    this.rotorAngle += this.rotSpeed * d;
    this.rotor.rotation.z = this.rotorAngle;
    const isOpen = this.open();
    if (isOpen !== this.lastOpen) { this.lastOpen = isOpen; this.gantryRing?.setColor(isOpen ? 0xffd23f : 0x888888); }
    const p = this.game.player.position;
    const nearGantry = (p.x - GANTRY_X) ** 2 + (p.z - GANTRY_Z) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (isOpen && nearGantry) {
        (this.game as any).interact?.offer({ id: 'windmill-blade-swap-start', x: GANTRY_X, y: this.gy + 1, z: GANTRY_Z, r: 4, priority: 4, hold: 1, label: `Start blade swap - ${PAY.petty} dollars`, act: () => this.start(true) });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 3) % 4;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 4;
    const top = this.atTop(this.sel);
    for (let i = 0; i < this.bladeMats.length; i++) {
      const m = this.bladeMats[i];
      const want = i === this.sel ? (top ? 1.1 : 0.35) : 0;
      if (Math.abs(m.emissiveIntensity - want) > 0.01) m.emissiveIntensity = want;
    }
    if (this.topMark) this.topMark.setColor(top ? 0x3cdc5a : 0xffd23f);
    if (nearGantry) {
      (this.game as any).interact?.offer({ id: 'windmill-blade-swap-swap', x: GANTRY_X, y: this.gy + 1, z: GANTRY_Z, r: 3, priority: 8, hold: 0.6, label: `Hold to swap blade ${this.sel + 1} - ${top ? 'AT TOP!' : 'wait for top'}`, act: () => this.trySwap() });
      (this.game as any).interact?.offer({ id: 'windmill-blade-swap-prev', x: GANTRY_X - 4, y: this.gy + 1, z: GANTRY_Z, r: 2.2, priority: 5, label: 'Previous blade', act: () => { this.sel = (this.sel + 3) % 4; } });
      (this.game as any).interact?.offer({ id: 'windmill-blade-swap-next', x: GANTRY_X + 4, y: this.gy + 1, z: GANTRY_Z, r: 2.2, priority: 5, label: 'Next blade', act: () => { this.sel = (this.sel + 1) % 4; } });
    }
    this.game.frameBlips.push(this.blip);
    const secs = Math.ceil(this.left);
    this.setHud(`Blade ${this.sel + 1} - ${this.swaps}/${NEED} swapped - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${top ? ' - AT THE TOP!' : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, swaps: this.swaps, hits: this.hits, blade: this.sel + 1, atTop: this.running ? this.atTop(this.sel) : false, wind: Math.round(this.windSpeed * 10) / 10, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.left)), runs: this.runs, bestClean: this.bestClean, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const b of this.blades) b.geometry.dispose();
    for (const m of this.bladeMats) m.dispose();
    this.topMark?.remove(); this.topMark = null;
    this.gantryRing?.remove(); this.gantryRing = null;
    this.spares?.dispose(); this.spares = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).windmillBladeSwap;
  }
}
