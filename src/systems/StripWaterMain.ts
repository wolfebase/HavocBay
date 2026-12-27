/**
 * S2674 Burst Water Main - the street washes itself.
 * At rest only a pink WATER neon sign and one ring (scale 2) at (178, 152.5).
 * The oxblood hydrant at (181, 152.5), its basin, duck, leak, sheet, crates
 * and watchers appear only while a burst run is live, and hide when it ends.
 * Bursts flood the (178, 152.5) pavement (off street z 164, lanes stay dry)
 * with a rising sheet z 150..155 that flows west to the drain at
 * (174, 152.5). Bursts start by themselves every 2-4 in-game hours
 * (08:00-18:00) and last 60-90 s. Join the clear-out at the hydrant,
 * ride the current to the drain ring before the sheet falls for PAY.job;
 * a crate shoved into the sheet costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';

const CX = 178, CZ = 152.5;
const BURST_X = 181, BURST_Z = 152.5;
const DRAIN_X = 174, DRAIN_Z = 152.5;
const SHEET_X0 = 173.5, SHEET_X1 = 182, SHEET_Z0 = 150, SHEET_Z1 = 155;
const NEAR = 300, FLOW = 2.4, RISE_S = 12;
interface Crate { h: InstHandle; x: number; z: number; homeX: number; homeZ: number; hit: boolean; gone: boolean }
interface Watcher { model: CharacterModel; homeX: number; homeZ: number; x: number; z: number }

export class StripWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // barriers + floodlight: run only
  private sheet!: THREE.Mesh;
  private sheetMat = mats.uniqueBasic({ color: 0x20262b, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
  private jet!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0xbfeaff, transparent: true, opacity: 0.8, depthWrite: false });
  private duck!: THREE.Group;
  private leakMat = mats.uniqueBasic({ color: 0xeaf6ff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  private drainRing!: InstHandle;
  private crates: Crate[] = [];
  private watchers: Watcher[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fb8e6', size: 9 };
  private active = false;
  private elapsed = 0;
  private duration = 75;
  private level = 0;
  private nextIn = 8; // first burst quickly so the Show spot is alive
  private pollT = 0;
  private joined = false;
  private paid = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private onDeath = () => { if (!this.disposed && this.joined) { this.joined = false; this.game.hud.toast('WASHED OUT', 'You were down - the sheet kept going'); } };

  constructor(private game: Game) {
    (game as any).stripWaterMain = this;
    this.group.name = 'strip-water-main';
    this.runGroup.name = 'strip-water-main-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    props.add(this.runGroup, 'floodlight', { x: 184, z: 153.5, rotY: Math.PI });
    props.add(this.runGroup, 'barrier', { x: 174, z: 152.5, rotY: Math.PI / 2, color: 0xff8830 });
    props.add(this.runGroup, 'barrier', { x: 174, z: 153.5, rotY: Math.PI / 2, color: 0xff8830 });
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, text: 'WATER', color: 0xff3fd8 });
    this.buildHydrant();
    this.buildSheet();
    this.drainRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x35e0ff, owner: this.group });
    const crateDefs = [{ x: 179, z: 151 }, { x: 180, z: 154 }];
    for (const c of crateDefs) {
      const h = inst.add('box', { x: c.x, y: 0.55, z: c.z, sx: 1.1, sy: 1.1, sz: 1.1, color: 0xb0783a, owner: this.runGroup });
      h.setVisible(false); // crates only in the sheet, run only
      this.crates.push({ h, x: c.x, z: c.z, homeX: c.x, homeZ: c.z, hit: false, gone: false });
    }
    this.makeWatchers();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'strip-water-main', name: 'WATER MAIN', glyph: 'W', bg: '#1a6fa8',
        rows: () => [
          { t: this.active ? 'Main is burst' : 'Burst water main', s: this.active ? `Reach the drain - ${PAY.job} dollars` : `Next burst 08:00-18:00, in ${Math.ceil(this.nextIn)}s`, c: '#9be8ff' },
          { t: 'Ride the current', s: `Clear-out pays ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); this.join(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, paid: this.paid, level: Math.round(this.level * 100) / 100, elapsed: Math.round(this.elapsed), duration: Math.round(this.duration), nextIn: Math.round(this.nextIn), crates: this.crates.length, busy: this.busy() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildHydrant() {
    // Oxblood hydrant 1.4 m, brass caps + chain, leaking into a stone basin
    // with a tin duck. All static except the duck (one rotation per frame).
    const body: THREE.BufferGeometry[] = [];
    const b = new THREE.CylinderGeometry(0.22, 0.3, 1.1, 12).toNonIndexed(); b.translate(BURST_X, 0.55, BURST_Z); body.push(b);
    const dome = new THREE.SphereGeometry(0.26, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed(); dome.translate(BURST_X, 1.1, BURST_Z); body.push(dome);
    const base = new THREE.CylinderGeometry(0.38, 0.42, 0.18, 12).toNonIndexed(); base.translate(BURST_X, 0.09, BURST_Z); body.push(base);
    for (const a of [0, Math.PI * 2 / 3, Math.PI * 4 / 3]) { // side nozzles
      const n = new THREE.CylinderGeometry(0.09, 0.09, 0.3, 8).toNonIndexed();
      n.rotateZ(Math.PI / 2); n.rotateY(a); n.translate(BURST_X + Math.cos(a) * 0.3, 0.8, BURST_Z + Math.sin(a) * 0.3); body.push(n);
    }
    const wheel = new THREE.TorusGeometry(0.14, 0.03, 6, 14).toNonIndexed(); wheel.translate(BURST_X, 1.42, BURST_Z); body.push(wheel);
    const brass: THREE.BufferGeometry[] = [];
    for (const a of [0, Math.PI * 2 / 3, Math.PI * 4 / 3]) {
      const cap = new THREE.CylinderGeometry(0.13, 0.13, 0.1, 10).toNonIndexed();
      cap.rotateZ(Math.PI / 2); cap.rotateY(a); cap.translate(BURST_X + Math.cos(a) * 0.45, 0.8, BURST_Z + Math.sin(a) * 0.45); brass.push(cap);
    }
    const chain = new THREE.TorusGeometry(0.2, 0.02, 5, 12, Math.PI).toNonIndexed(); chain.translate(BURST_X + 0.45, 0.68, BURST_Z); brass.push(chain);
    const basin = new THREE.CylinderGeometry(0.8, 0.65, 0.35, 16).toNonIndexed(); basin.translate(BURST_X, 0.18, BURST_Z + 0.9); body.push(basin);
    for (const parts of [body, brass]) {
      const geo = mergeGeometries(parts, false); if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std(parts === body ? { color: 0x7a2f26, roughness: 0.45, metalness: 0.4 } : { color: 0xb8924e, roughness: 0.3, metalness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const waterGeo = new THREE.CircleGeometry(0.68, 16).rotateX(-Math.PI / 2); this.myGeos.push(waterGeo);
    const water = new THREE.Mesh(waterGeo, mats.uniqueBasic({ color: 0x9fc8d8, transparent: true, opacity: 0.7 }));
    water.position.set(BURST_X, 0.37, BURST_Z + 0.9); water.matrixAutoUpdate = false; water.updateMatrix(); this.runGroup.add(water);
    // Thin clear leak arc: one bent tube, hydrant nozzle to basin.
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(BURST_X, 0.82, BURST_Z + 0.22), new THREE.Vector3(BURST_X, 0.7, BURST_Z + 0.6), new THREE.Vector3(BURST_X, 0.38, BURST_Z + 0.88));
    const leakGeo = new THREE.TubeGeometry(curve, 10, 0.025, 6); this.myGeos.push(leakGeo);
    const leak = new THREE.Mesh(leakGeo, this.leakMat); leak.matrixAutoUpdate = false; leak.updateMatrix(); this.runGroup.add(leak);
    // Tin duck, pivoted at basin centre so it turns on the water.
    this.duck = new THREE.Group();
    const duckParts: THREE.BufferGeometry[] = [];
    const db = new THREE.SphereGeometry(0.16, 10, 8).scale(1, 0.7, 1.3).toNonIndexed(); db.translate(0, 0.42, 0); duckParts.push(db);
    const dh = new THREE.SphereGeometry(0.09, 8, 6).toNonIndexed(); dh.translate(0, 0.56, 0.18); duckParts.push(dh);
    const bk = new THREE.BoxGeometry(0.09, 0.03, 0.09).toNonIndexed(); bk.translate(0, 0.55, 0.3); duckParts.push(bk);
    const dgeo = mergeGeometries(duckParts, false);
    if (dgeo) { this.myGeos.push(dgeo); const dm = new THREE.Mesh(dgeo, mats.std({ color: 0xb8b8ac, roughness: 0.35, metalness: 0.8 })); dm.matrixAutoUpdate = false; dm.updateMatrix(); this.duck.add(dm); }
    this.duck.position.set(BURST_X, 0, BURST_Z + 0.9);
    this.runGroup.add(this.duck);
    const jetGeo = new THREE.ConeGeometry(0.5, 4.5, 12);
    this.myGeos.push(jetGeo);
    this.jet = new THREE.Mesh(jetGeo, this.jetMat);
    this.jet.position.set(BURST_X + 1.6, 2.2, BURST_Z); this.jet.rotation.z = -0.45;
    this.jet.visible = false; this.jet.matrixAutoUpdate = false; this.jet.updateMatrix();
    this.runGroup.add(this.jet);
  }

  private buildSheet() {
    // Dark wet asphalt, uneven jagged edge (no straight border): push border
    // vertices inward by a deterministic hash, keep the interior flat.
    const geo = new THREE.PlaneGeometry(SHEET_X1 - SHEET_X0, SHEET_Z1 - SHEET_Z0, 8, 10).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const hw = (SHEET_X1 - SHEET_X0) / 2, hd = (SHEET_Z1 - SHEET_Z0) / 2;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const onEdge = Math.abs(Math.abs(x) - hw) < 0.01 || Math.abs(Math.abs(z) - hd) < 0.01;
      if (!onEdge) continue;
      const h = Math.sin(i * 12.9898) * 43758.5453;
      const push = 0.3 + ((h - Math.floor(h)) * 0.8);
      if (Math.abs(Math.abs(x) - hw) < 0.01) pos.setX(i, x - Math.sign(x) * push);
      if (Math.abs(Math.abs(z) - hd) < 0.01) pos.setZ(i, z - Math.sign(z) * push);
    }
    geo.computeVertexNormals();
    this.myGeos.push(geo);
    this.sheet = new THREE.Mesh(geo, this.sheetMat);
    this.sheet.position.set((SHEET_X0 + SHEET_X1) / 2, 0.05, (SHEET_Z0 + SHEET_Z1) / 2);
    this.sheet.visible = false; this.sheet.renderOrder = 2;
    this.runGroup.add(this.sheet);
  }

  private makeWatchers() {
    const defs: { model: string; x: number; z: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'man', x: 178, z: 151.5, kind: 'worker', female: false, seed: 0.41 },
      { model: 'woman', x: 180, z: 154.5, kind: 'casual', female: true, seed: 0.73 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z); m.object.rotation.y = -Math.PI / 2;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.runGroup.add(m.object);
        this.watchers.push({ model: m, homeX: d.x, homeZ: d.z, x: d.x, z: d.z });
      } catch { /* ped optional */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.elapsed = 0; this.duration = 60 + Math.random() * 30;
    this.joined = false; this.paid = false; this.level = 0;
    for (const c of this.crates) { c.x = c.homeX; c.z = c.homeZ; c.hit = false; c.gone = false; c.h.setVisible(true); c.h.set(c.x, 0.55, c.z, 1.1); }
    for (const w of this.watchers) { w.x = w.homeX; w.z = w.homeZ; w.model.object.position.set(w.x, 0, w.z); }
    this.runGroup.visible = true;
    this.sheet.visible = true; this.jet.visible = true;
    this.drainRing.set(DRAIN_X, 0.06, DRAIN_Z, 2); // run only: ring moves to the drain
    this.drainRing.setColor(0x2fb8e6);
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-water-main', text: 'Burst water main - ride the current to the drain' });
    this.game.hud.toast('WATER MAIN BURST!', 'Join at the pipe and ride the sheet to the drain');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(BURST_X, 1, BURST_Z) }); } catch { /* optional */ }
  }

  stop() { this.end(false); }

  private join() {
    if (!this.active || this.joined || this.paid || this.game.player.vehicle || this.game.dead) return;
    this.joined = true;
    this.game.hud.toast('IN THE CURRENT', 'The sheet pushes you west - reach the drain ring');
  }

  private end(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false; this.level = 0;
    this.runGroup.visible = false;
    this.sheet.visible = false; this.jet.visible = false;
    this.drainRing.set(CX, 0.06, CZ, 2); // rest: one ring at the WATER front
    this.drainRing.setColor(0x35e0ff);
    for (const c of this.crates) { c.x = c.homeX; c.z = c.homeZ; c.hit = false; c.gone = false; c.h.setVisible(false); c.h.set(c.x, 0.55, c.z, 1.1); }
    for (const w of this.watchers) { w.x = w.homeX; w.z = w.homeZ; w.model.object.position.set(w.x, 0, w.z); }
    this.nextIn = 120 + Math.random() * 120; // 2-4 in-game hours (1 h = 60 real s)
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'strip-water-main', text: done ? 'Clear-out paid' : 'Sheet drained' });
  }

  private pay() {
    if (this.paid) return;
    this.paid = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'water main clear-out' });
    this.game.hud.toast('CLEAR-OUT PAID', `+${PAY.job} dollars - you rode the current`);
    this.end(true);
  }

  private inSheet(x: number, z: number): boolean {
    return x >= SHEET_X0 && x <= SHEET_X1 && z >= SHEET_Z0 && z <= SHEET_Z1;
  }

  /** 10 Hz: current pushes crates, watchers and city peds west; checks drain and crate hits. */
  private sheetCheck() {
    const step = FLOW * 0.1;
    for (const c of this.crates) {
      if (c.gone) continue;
      c.x -= step;
      if (c.x <= DRAIN_X + 0.4) { c.gone = true; c.h.setVisible(false); continue; }
      c.h.set(c.x, 0.35 + this.level, c.z, 1.1);
    }
    for (const w of this.watchers) {
      w.x = Math.max(DRAIN_X + 0.8, w.x - step * 0.7);
      w.model.object.position.set(w.x, 0, w.z);
      w.model.object.rotation.y = -Math.PI / 2;
    }
    const peds = (this.game as any).pedestrians?.peds as { position?: THREE.Vector3; alive?: boolean }[] | undefined;
    if (peds) for (const p of peds) {
      if (!p.alive || !p.position) continue;
      if (this.inSheet(p.position.x, p.position.z)) p.position.x -= step * 0.6;
    }
    if (!this.joined || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if (!this.inSheet(p.x, p.z)) return;
    if (Math.hypot(p.x - DRAIN_X, p.z - DRAIN_Z) < 2.2) { this.pay(); return; }
    for (const c of this.crates) {
      if (c.gone || c.hit) continue;
      if (Math.hypot(p.x - c.x, p.z - c.z) < 2.2) {
        c.hit = true;
        takeUpTo(this.game, PAY.petty, 'crate washed away');
        this.game.hud.toast('CRATE WASHED AWAY', `-${PAY.petty} dollars - keep clear of the crates`);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const w of this.watchers) { try { w.model.update(d); } catch { /* clip loading */ } }
    }
    if (this.active) { this.duck.rotation.y += d * 0.5; this.leakMat.opacity = 0.45 + Math.sin(this.game.time * 2.2) * 0.12; }
    if (!this.active && this.hoursOpen()) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    }
    if (!this.active) { this.setHud(''); return; }
    this.elapsed += d;
    const drainLeft = this.duration - this.elapsed;
    this.level = drainLeft <= 8 ? Math.max(0, drainLeft / 8) * 0.35 : Math.min(0.35, (this.elapsed / RISE_S) * 0.35);
    this.sheet.position.y = 0.05 + this.level;
    this.sheetMat.opacity = 0.35 + this.level * 0.3; // dark wet asphalt, ~0.45 at full level
    this.jetMat.opacity = 0.5 + Math.sin(this.game.time * 9) * 0.25;
    this.jet.scale.set(1, 1 + Math.sin(this.game.time * 7) * 0.15, 1);
    this.jet.updateMatrix();
    this.drainRing.setColor(this.joined ? 0x3cdc5a : 0x2fb8e6);
    this.game.frameBlips.push(this.blip);
    this.pollT += d;
    if (this.pollT >= 0.1) { this.pollT -= 0.1; this.sheetCheck(); }
    // Current carries a joined player on foot west, on top of their own walking.
    const p = this.game.player.position;
    if (this.joined && !this.game.player.vehicle && !this.game.dead && this.level > 0.08 && this.inSheet(p.x, p.z)) {
      p.x -= FLOW * 0.55 * d;
      if (p.x < SHEET_X0) p.x = SHEET_X0;
    }
    if (this.joined && this.level <= 0.08 && drainLeft <= 8) this.joined = false;
    if (this.joined) {
      this.setHud(`RIDE THE CURRENT - drain in ${Math.max(0, Math.ceil(p.x - DRAIN_X))} m, ${Math.ceil(drainLeft)}s`);
    } else if (!this.paid && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - BURST_X, p.z - BURST_Z) < 7) {
      (this.game as any).interact?.offer({
        id: 'strip-water-main-join', x: BURST_X, y: 1, z: BURST_Z, r: 7, priority: 8,
        label: `Join the clear-out - ride to the drain for ${PAY.job} dollars`,
        act: () => this.join(),
      });
      this.setHud('Main burst - join at the pipe, ride the sheet to the drain');
    } else if (Math.hypot(p.x - CX, p.z - CZ) < 30) {
      this.setHud(`Water main burst - ${Math.ceil(drainLeft)}s left`);
    } else this.setHud('');
    if (this.elapsed >= this.duration) this.end(false);
  }

  dispose() {
    this.disposed = true; this.active = false; this.joined = false;
    for (const w of this.watchers) this.group.remove(w.model.object);
    this.watchers.length = 0;
    for (const c of this.crates) c.h.remove();
    this.crates.length = 0;
    this.drainRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const g of this.myGeos) g.dispose();
    this.sheetMat.dispose(); this.jetMat.dispose(); this.leakMat.dispose();
    this.hud?.remove();
    delete (this.game as any).stripWaterMain;
  }
}
