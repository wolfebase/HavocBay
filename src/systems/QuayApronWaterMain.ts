/**
 * S2742 Quay Apron Water Main - the apron washes itself.
 * A burst main on the (-517, 0) quay apron floods a flat sheet from a pipe
 * at the west end (-528.5, -12) east to a drain at (-505.5, -12). The sheet
 * rises, rides peds and crates east and pushes the player with it. Join the
 * clear-out at the pipe, ride the current to the drain ring before the sheet
 * falls and bank PAY.job; knocking a crate into the sheet costs PAY.petty.
 * The z=0 driving lane stays dry: the sheet is the z -16..-8 strip only.
 * At rest only the WATER sign and its 2.5 m ring show at -517, 0; pipe, sheet,
 * jet, peds and crates appear only while a burst is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -517, CZ = 0; // apron centre (anchor)
const X0 = -529, X1 = -505, Z0 = -16, Z1 = -8; // water sheet rect, lane dry
const SX = -517, SZ = -12; // sheet centre
const PIPE_X = -528.5, PIPE_Z = -12;
const DRAIN_X = -505.5, DRAIN_Z = -12;
const NEAR = 300;
const CURRENT = 2.4; // m/s the sheet pushes on-foot players and peds

interface Crate { x: number; z: number; homeX: number; homeZ: number; knocked: boolean; }
interface Floater { model: CharacterModel; x: number; z: number; homeX: number; homeZ: number; }

const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class QuayApronWaterMain implements System {
  static anchor = { x: -517, z: 0, r: 120 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private startRing!: InstHandle;
  private drainRing!: InstHandle;
  private restRing!: InstHandle;
  private crates!: InstBatch;
  private sheet: THREE.Mesh | null = null;
  private sheetMat = mats.unique({ color: 0x2a3236, transparent: true, opacity: 0.4, roughness: 0.15, metalness: 0.1, depthWrite: false });
  private jet: THREE.Mesh | null = null;
  private jetMat = mats.uniqueBasic({ color: 0x9fdcff, transparent: true, opacity: 0.7, depthWrite: false });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#38b6ff', size: 9 };
  private active = false;
  private elapsed = 0;
  private duration = 75;
  private nextIn = 3; // first burst comes quickly so the show spot is alive
  private pollT = 0;
  private joined = false;
  private paid = false;
  private depth = 0; // 0..1 sheet height factor
  private crateList: Crate[] = [];
  private peds: Floater[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) this.forfeit('You were down in the flood'); };

  constructor(private game: Game) {
    (game as any).quayApronWaterMain = this;
    this.group.name = 'quay-apron-water-main';
    this.runGroup.name = 'quay-apron-water-main-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    props.add(this.runGroup, 'lamp', { x: -525, z: -18.5 });
    props.add(this.runGroup, 'floodlight', { x: -509, z: -18.5, rotY: Math.PI });
    props.add(this.runGroup, 'barrier', { x: -521, z: -17.2, rotY: Math.PI / 2, color: 0xff8a2a });
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, rotY: Math.PI / 2, text: 'WATER', color: 0x2fa8dd });
    this.buildPipe();
    this.buildSheet();
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x38b6ff, owner: this.group });
    this.startRing = inst.add('ring', { x: PIPE_X, y: 0.06, z: PIPE_Z, scale: 2.4, color: 0xffd23f, owner: this.runGroup });
    this.drainRing = inst.add('ring', { x: DRAIN_X, y: 0.06, z: DRAIN_Z, scale: 3.2, color: 0x38e6ff, owner: this.runGroup });
    this.crates = inst.batch(prop('crateUnit'), 2, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0x9a6a35 });
    this.crateList = [
      { x: -523, z: -13.6, homeX: -523, homeZ: -13.6, knocked: false },
      { x: -518, z: -10.4, homeX: -518, homeZ: -10.4, knocked: false },
    ];
    this.placeCrates();
    this.makePeds();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'quay-water-main', name: 'QUAY WATER', glyph: 'W', bg: '#1565a0',
        rows: () => [
          { t: 'Burst main on the quay apron', s: this.active ? `Ride the sheet to the drain, ${Math.ceil(this.duration - this.elapsed)}s left` : `Next burst 08:00-18:00, in ${Math.ceil(this.nextIn)}s`, c: '#9fdcff' },
          { t: 'Call the clear-out now', s: `Drain pays ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, paid: this.paid, depth: Math.round(this.depth * 100) / 100, elapsed: Math.round(this.elapsed), duration: Math.round(this.duration), nextIn: Math.round(this.nextIn), hoursOpen: this.hoursOpen(), busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g, hex)); };
    const main = new THREE.CylinderGeometry(0.55, 0.55, 6, 12); main.rotateZ(Math.PI / 2); main.translate(-527, 0.6, PIPE_Z); add(main, 0x5a6a72);
    const riser = new THREE.CylinderGeometry(0.4, 0.4, 1.3, 10); riser.translate(PIPE_X, 1.25, PIPE_Z); add(riser, 0x6d7d84);
    const cap = new THREE.CylinderGeometry(0.5, 0.5, 0.3, 10); cap.translate(PIPE_X, 1.95, PIPE_Z); add(cap, 0xc8562a);
    const f1 = new THREE.BoxGeometry(0.3, 1.3, 1.3); f1.translate(-530.6, 0.6, PIPE_Z); add(f1, 0x39434a);
    const f2 = new THREE.BoxGeometry(0.3, 1.3, 1.3); f2.translate(-523.4, 0.6, PIPE_Z); add(f2, 0x39434a);
    const valve = new THREE.TorusGeometry(0.32, 0.06, 8, 16); valve.rotateX(Math.PI / 2); valve.translate(PIPE_X, 2.15, PIPE_Z); add(valve, 0xd8a41c);
    const stem = new THREE.CylinderGeometry(0.06, 0.06, 0.3, 8); stem.translate(PIPE_X, 2.05, PIPE_Z); add(stem, 0x9aa3ad);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildSheet() {
    const geo = new THREE.PlaneGeometry(X1 - X0, Z1 - Z0, 12, 3);
    geo.rotateX(-Math.PI / 2);
    // Uneven wet edge: pull the rim vertices inward a deterministic amount.
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const hx = (X1 - X0) / 2, hz = (Z1 - Z0) / 2;
      const jitter = 0.35 + 0.3 * Math.sin(x * 1.7 + z * 2.3) + 0.15 * Math.sin(x * 3.1 - z);
      if (Math.abs(x) > hx - 0.01) pos.setX(i, Math.sign(x) * Math.max(0, Math.abs(x) - jitter));
      if (Math.abs(z) > hz - 0.01) pos.setZ(i, Math.sign(z) * Math.max(0, Math.abs(z) - jitter * 0.7));
    }
    pos.needsUpdate = true;
    this.myGeos.push(geo);
    this.sheet = new THREE.Mesh(geo, this.sheetMat);
    this.sheet.position.set(SX, 0.06, SZ);
    this.sheet.renderOrder = 2; this.sheet.castShadow = false; this.sheet.receiveShadow = false;
    this.sheet.visible = false;
    this.runGroup.add(this.sheet);
    const jgeo = new THREE.CylinderGeometry(0.28, 0.55, 2.6, 10, 1, true);
    this.myGeos.push(jgeo);
    this.jet = new THREE.Mesh(jgeo, this.jetMat);
    this.jet.position.set(PIPE_X, 3, PIPE_Z);
    this.jet.renderOrder = 3; this.jet.castShadow = false; this.jet.visible = false;
    this.runGroup.add(this.jet);
  }

  private makePeds() {
    const defs = [
      { model: 'man', x: -525, z: -14.2, yaw: Math.PI / 2, kind: 'worker' as const, female: false, seed: 0.31 },
      { model: 'woman', x: -520, z: -9.6, yaw: Math.PI / 2, kind: 'worker' as const, female: true, seed: 0.47 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = d.yaw;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.runGroup.add(m.object);
        this.peds.push({ model: m, x: d.x, z: d.z, homeX: d.x, homeZ: d.z });
      } catch { /* ped optional */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.runGroup.visible = true; this.restRing.setVisible(false); this.elapsed = 0; this.duration = 60 + Math.random() * 30;
    this.joined = false; this.paid = false; this.depth = 0; this.pollT = 0;
    for (const c of this.crateList) { c.x = c.homeX; c.z = c.homeZ; c.knocked = false; }
    for (const f of this.peds) { f.x = f.homeX; f.z = f.homeZ; f.model.object.position.set(f.x, 0, f.z); }
    this.placeCrates();
    this.startRing.setColor(0xff3344);
    this.drainRing.setColor(0x38e6ff);
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-apron-water-main', text: 'Water main burst - ride the sheet to the drain' });
    this.game.hud.toast('MAIN BURST!', 'Join at the pipe and ride the sheet to the drain');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PIPE_X, 1, PIPE_Z) }); } catch { /* optional */ }
  }

  stop() { this.endBurst(false); }

  private join() {
    if (!this.active || this.joined || this.paid || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - PIPE_X, p.z - PIPE_Z) > 6) return;
    this.joined = true;
    this.game.hud.toast('RIDING THE CURRENT', 'Stay in the sheet - reach the drain ring before it falls');
  }

  private forfeit(why: string) {
    if (!this.joined) return;
    this.joined = false;
    this.game.hud.toast('CLEAR-OUT LOST', why);
    this.game.bus.emit('mission', { kind: 'fail', id: 'quay-apron-water-main', text: why });
  }

  private endBurst(done: boolean) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.joined = false; this.depth = 0;
    this.restRing.setVisible(true);
    this.startRing.setColor(0xffd23f);
    this.setHud('');
    this.nextIn = 120 + Math.random() * 120; // 2-4 in-game hours (1 h = 60 real s)
    if (this.sheet) this.sheet.visible = false;
    if (this.jet) this.jet.visible = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'quay-apron-water-main', text: done ? 'Clear-out paid' : 'Sheet drained' });
  }

  private pay() {
    if (this.paid) return;
    this.paid = true; this.joined = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'quay apron water main clear-out' });
    this.game.hud.toast('DRAIN REACHED', `+${PAY.job} dollars - clear-out paid`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endBurst(true);
  }

  private placeCrates() {
    for (let i = 0; i < this.crateList.length; i++) {
      const c = this.crateList[i];
      const y = this.active ? 0.06 + 0.38 * this.depth + 0.55 : 0.6;
      _m.makeRotationY(c.x * 0.35); _m.setPosition(c.x, y, c.z);
      this.crates.setMatrixAt(i, _m);
    }
  }

  private sheetAt(x: number, z: number): boolean {
    return x >= X0 && x <= X1 && z >= Z0 && z <= Z1;
  }

  // 10 Hz: win check plus crate knock / wash-away handling.
  private sheetCheck() {
    const p = this.game.player.position;
    if (this.joined && !this.game.player.vehicle && !this.game.dead &&
        Math.hypot(p.x - DRAIN_X, p.z - DRAIN_Z) < 3.2) { this.pay(); return; }
    if (this.joined && (this.game.player.vehicle || this.game.dead)) this.forfeit('You left the sheet');
    for (const c of this.crateList) {
      if (this.sheetAt(p.x, p.z) && !this.game.player.vehicle && !c.knocked &&
          Math.hypot(p.x - c.x, p.z - c.z) < 1.7) {
        c.knocked = true; c.x += 1.2; // shoved east into the current
        const lost = takeUpTo(this.game, PAY.petty, 'crate washed away');
        this.game.hud.toast('CRATE LOST', lost > 0 ? `-${lost} dollars - the sheet took it` : 'The sheet took the crate');
      }
      if (c.x >= DRAIN_X - 0.5) { c.x = c.homeX - 4; c.z = c.homeZ; } // washed through the drain, back to the pipe end
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.active && (cam.x - SX) ** 2 + (cam.z - SZ) ** 2 < 130 * 130) {
      for (const f of this.peds) { try { f.model.update(d); } catch { /* clip loading */ } }
    }

    if (!this.active && this.hoursOpen()) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    }
    if (!this.active) {
      // Rest front only: WATER sign + 2.5 m ring. Pipe, sheet, jet, peds,
      // crates, barriers and floodlight stay in the hidden runGroup.
      this.runGroup.visible = false;
      this.restRing.setVisible(true);
      if (this.sheet) this.sheet.visible = false;
      if (this.jet) this.jet.visible = false;
      // Peds drift back home once the sheet has fallen.
      for (const f of this.peds) {
        const dx = f.homeX - f.x, dz = f.homeZ - f.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.05) { const step = Math.min(dist, 2 * d); f.x += (dx / dist) * step; f.z += (dz / dist) * step; f.model.object.position.set(f.x, 0, f.z); }
      }
      this.setHud(''); return;
    }

    this.elapsed += d;
    this.game.frameBlips.push(this.blip);
    // Sheet rises over 18 s, holds, falls over the last 12 s.
    const rise = Math.min(1, this.elapsed / 18);
    const fall = this.duration - this.elapsed < 12 ? (12 - (this.duration - this.elapsed)) / 12 : 0;
    this.depth = Math.max(0, Math.min(1, rise - fall));
    const sheetY = 0.06 + 0.38 * this.depth;
    if (this.sheet) {
      this.sheet.visible = this.depth > 0.02;
      if (this.sheet.visible) this.sheet.position.y = sheetY;
    }
    if (this.jet) {
      this.jet.visible = this.depth > 0.05;
      if (this.jet.visible) { this.jet.scale.set(1, 1 + Math.sin(this.game.time * 9) * 0.12, 1); this.jetMat.opacity = 0.35 + 0.4 * this.depth; }
    }
    this.sheetMat.opacity = 0.4 * this.depth;
    this.drainRing.setColor(Math.floor(this.game.time * 2) % 2 === 0 ? 0x38e6ff : 0xbaffff);

    // The current: peds and crates ride east, the player rides too.
    const push = CURRENT * this.depth;
    for (const f of this.peds) {
      if (this.sheetAt(f.x, f.z) && f.x < DRAIN_X - 1) f.x = Math.min(DRAIN_X - 1, f.x + push * 0.7 * d);
      f.model.object.position.set(f.x, 0, f.z);
    }
    for (const c of this.crateList) {
      if (this.sheetAt(c.x, c.z) && c.x < X1) c.x = Math.min(X1, c.x + push * 0.8 * d);
    }
    this.placeCrates();
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.sheetAt(p.x, p.z)) {
      p.x = Math.min(X1, p.x + push * d);
    }

    this.pollT += d;
    if (this.pollT >= 0.1) { this.pollT -= 0.1; this.sheetCheck(); if (!this.active) return; }

    if (this.joined) {
      this.setHud(`RIDE THE SHEET - drain in ${Math.max(0, Math.ceil(DRAIN_X - p.x))}m, ${Math.ceil(this.duration - this.elapsed)}s left`);
    } else if (!this.paid && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - PIPE_X, p.z - PIPE_Z) < 6) {
      (this.game as any).interact?.offer({
        id: 'quay-apron-water-main-join', x: PIPE_X, y: 1, z: PIPE_Z, r: 6, priority: 8,
        label: `Join the clear-out - ride to the drain for ${PAY.job} dollars`,
        act: () => this.join(),
      });
      this.setHud('Main burst - join at the pipe and ride the sheet');
    } else if (Math.hypot(p.x - SX, p.z - SZ) < 30) {
      this.setHud(`Main burst - ${Math.ceil(this.duration - this.elapsed)}s left, drain east`);
    } else this.setHud('');
    if (this.elapsed >= this.duration) { if (this.joined) this.forfeit('The sheet fell'); this.endBurst(false); }
  }

  dispose() {
    this.disposed = true; this.active = false; this.joined = false;
    for (const f of this.peds) this.runGroup.remove(f.model.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.restRing.remove();
    this.startRing.remove();
    this.drainRing.remove();
    this.crates.dispose();
    for (const g of this.myGeos) g.dispose();
    this.sheetMat.dispose();
    this.jetMat.dispose();
    this.hud?.remove();
    delete (this.game as any).quayApronWaterMain;
  }
}
