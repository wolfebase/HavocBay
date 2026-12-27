import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = -24, CZ = 518; // dial hub on open ground at -24,518
const NEAR = 300;
const RUN_SECS = 240;
const WINDOW_MIN = 2; // +/-2 game-minutes around the hidden mark = a 4 s real window
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

interface Safe { x: number; z: number; name: string; targetMin: number; ring: InstHandle; opened: boolean; lockUntil: number; openNow: boolean; waitSec: number; }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; wp: number; alert: number; seeT: number; spotCd: number; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; }

const SAFE_DEFS: Array<[number, number, string, number]> = [
  [-36, 518, 'West Safe', 0], [-12, 518, 'East Safe', 15], [-24, 530, 'South Safe', 30], [-24, 506, 'North Safe', 45],
];
const WPS: Array<[number, number]> = [[-36, 518], [-12, 518], [-24, 530], [-24, 506], [-24, 518]];
const VIEW = 12, HALF = 0.55;

export class ClockworkJewelHeist implements System {
  static anchor = { x: -24, z: 518, r: 140 };
  static spot = [-20, 2, 503.5, -23, 2, 519];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private safes: Safe[] = [];
  private guards: Guard[] = [];
  private safeBatch!: InstBatch;
  private startRing!: InstHandle;
  private dialGlow!: InstHandle;
  private hourHand!: THREE.Mesh;
  private minuteHand!: THREE.Mesh;
  private faceMat = mats.unique({ color: 0x1a2530, roughness: 0.4, metalness: 0.6, emissive: 0xffc93f, emissiveIntensity: 0.35 });
  private hourMat = mats.uniqueBasic({ color: 0xffd23f });
  private minuteMat = mats.uniqueBasic({ color: 0xffffff });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private acc = 0;
  private openedCount = 0;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private localTod = 22.0; // fallback clock if game.gfx.timeOfDay is unavailable

  constructor(private game: Game) {
    (game as any).clockworkJewelHeist = this;
    this.group.name = 'clockwork-jewel-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.dialGlow = inst.add('orb', { x: CX, y: 3.9, z: CZ, scale: 0.22, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'clockwork', name: 'CLOCKWORK', glyph: 'C', bg: '#8a5a12', rows: () => [
          { t: 'Jewel Heist', s: this.active ? `${this.openedCount}/4 safes - ${Math.max(0, Math.ceil(this.runT))}s left` : 'Open 21:00-02:00, on foot', c: '#ffd23f' },
          { t: 'Start heist', s: `Finish bonus +${PAY.heist} dollars`, act: () => this.startHeist() },
        ] });
      } catch { /* phone app optional */ }
    }
    this.belt = new BeltGround(this.game.gfx.scene, { name: 'CLOCKWORK', x0: -40, x1: -6, z0: 507, z1: 531, gate: ['n', -23], path: [[-23, 505.6]], floor: 'paving', edge: 'hedge', trees: [[-2, 519]], tree: 'bush', people: [[-25, 508, 0.2], [-24, 509, -2.4], [-18, 508, -0.4], [-28, 509, 1.7]] });
    this.buildSundial();
  }

  private buildSundial() {
    const x = -26, z = 514;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    add(new THREE.CylinderGeometry(0.9, 0.95, 0.8, 20), x, gy + 0.4, z, 0x9a958a);
    add(new THREE.CylinderGeometry(0.55, 0.7, 0.16, 20), x, gy + 0.88, z, 0xb5b0a4);
    const blade = new THREE.BoxGeometry(0.06, 0.9, 0.22); blade.rotateX(-0.5);
    add(blade, x, gy + 1.25, z - 0.18, 0xc9a227);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const notch = new THREE.BoxGeometry(0.07, 0.06, 0.16); notch.rotateY(-a);
      add(notch, x + Math.sin(a) * 0.72, gy + 0.98, z + Math.cos(a) * 0.72, 0x5a554d);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'clockwork-sundial'; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(x, y, z); parts.push(n);
    };
    add(new THREE.CylinderGeometry(0.14, 0.18, 3.4, 8), CX, 1.7, CZ, 0x39424a); // dial post
    add(new THREE.BoxGeometry(2.6, 0.25, 2.6), CX, 0.13, CZ, 0x22262b); // base slab
    add(new THREE.BoxGeometry(3.4, 0.18, 3.0), CX, 3.55, CZ, 0x8a5a12); // canopy roof
    add(new THREE.BoxGeometry(0.14, 0.6, 0.14), CX - 1.5, 3.2, CZ - 1.3, 0x555a60);
    add(new THREE.BoxGeometry(0.14, 0.6, 0.14), CX + 1.5, 3.2, CZ - 1.3, 0x555a60);
    add(new THREE.SphereGeometry(0.16, 8, 6), CX, 3.75, CZ, 0xffcf3f); // lamp
    for (const [x, z] of SAFE_DEFS) add(new THREE.BoxGeometry(1.6, 0.3, 1.2), x, 0.15, z, 0x2a2f36); // safe plinths
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'clockwork-kit'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    const faceGeo = new THREE.CylinderGeometry(1.05, 1.05, 0.12, 24).rotateX(Math.PI / 2);
    this.geoToDispose.push(faceGeo);
    const face = new THREE.Mesh(faceGeo, this.faceMat);
    face.position.set(CX, 2.4, CZ + 0.12); face.castShadow = false; face.userData.noBatch = true;
    this.group.add(face);
    const rimGeo = new THREE.TorusGeometry(1.08, 0.07, 8, 28);
    this.geoToDispose.push(rimGeo);
    const rim = new THREE.Mesh(rimGeo, mats.std({ color: 0xd9a72e, roughness: 0.3, metalness: 0.8 }));
    rim.position.set(CX, 2.4, CZ + 0.18); rim.castShadow = false; rim.userData.noBatch = true;
    this.group.add(rim);
    const mkHand = (len: number, mat: THREE.Material) => {
      const g = new THREE.BoxGeometry(0.09, len, 0.04); g.translate(0, len / 2, 0);
      this.geoToDispose.push(g);
      const mesh = new THREE.Mesh(g, mat);
      mesh.position.set(CX, 2.4, CZ + 0.22); mesh.castShadow = false; mesh.userData.noBatch = true;
      this.group.add(mesh); return mesh;
    };
    this.hourHand = mkHand(0.55, this.hourMat);
    this.minuteHand = mkHand(0.9, this.minuteMat);
    this.safeBatch = inst.batch('box', SAFE_DEFS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.1, 0.8), color: 0x2a4a6b });
    for (let i = 0; i < SAFE_DEFS.length; i++) {
      const [x, z, name, targetMin] = SAFE_DEFS[i];
      _m.makeTranslation(x, 0.85, z);
      this.safeBatch.setMatrixAt(i, _m);
      this.safeBatch.setColorAt(i, _col.setHex(0x2a4a6b));
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.2, color: 0xff5533, owner: this.group, visible: false });
      this.safes.push({ x, z, name, targetMin, ring, opened: false, lockUntil: 0, openNow: false, waitSec: 0 });
    }
  }

  private hour(): number {
    const h = this.game.gfx?.timeOfDay;
    if (typeof h === 'number' && isFinite(h)) return ((h % 24) + 24) % 24;
    return this.localTod;
  }
  private inHours(): boolean { const h = this.hour(); return h >= 21 || h < 2; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private todMin(): number { return this.hour() * 60; }
  private inWindow(s: Safe): boolean { const d = Math.abs(((this.todMin() - s.targetMin + 720) % 1440) - 720); return d <= WINDOW_MIN; }
  private waitFor(s: Safe): number {
    const fwd = ((this.todMin() - s.targetMin + 1440) % 1440); // game-minutes until the mark
    if (fwd <= WINDOW_MIN || fwd >= 1440 - WINDOW_MIN) return 0; // inside the window already
    return Math.max(1, Math.round(fwd - WINDOW_MIN)); // 1 game-minute = 1 real second
  }

  start() { this.startHeist(); }
  private startHeist() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('HEIST AT REST', 'The clockwork crew works 21:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and watch the dial'); return; }
    this.begin();
  }

  private begin() {
    this.active = true; this.runT = RUN_SECS; this.openedCount = 0; this.acc = 0;
    for (const s of this.safes) { s.opened = false; s.lockUntil = 0; s.ring.setVisible(false); }
    this.safeBatch.setColorAt(0, _col.setHex(0x2a4a6b)); this.safeBatch.setColorAt(1, _col.setHex(0x2a4a6b));
    this.safeBatch.setColorAt(2, _col.setHex(0x2a4a6b)); this.safeBatch.setColorAt(3, _col.setHex(0x2a4a6b));
    this.spawnGuards();
    this.game.bus.emit('mission', { kind: 'start', id: 'clockwork-jewel-heist', text: 'Open 4 safes in their clock windows' });
    this.game.hud.toast('CLOCKWORK HEIST LIVE', 'Watch the dial - each safe opens for 4 seconds');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private openSafe(s: Safe) {
    if (!this.active || s.opened || this.game.time < s.lockUntil) return;
    if (!this.inWindow(s)) {
      s.lockUntil = this.game.time + 5;
      this.addHeat(25);
      this.runT = Math.max(1, this.runT - 10);
      this.game.hud.toast('LOCKED - WRONG TIME!', '+25 heat and -10 seconds - wait for the hands');
      this.game.bus.emit('crime', { kind: 'clockwork-early', heat: 0, position: this.game.player.position.clone() });
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', s.x, s.z);
      return;
    }
    s.opened = true; this.openedCount++;
    s.ring.setVisible(false);
    const idx = this.safes.indexOf(s);
    if (idx >= 0) this.safeBatch.setColorAt(idx, _col.setHex(0x22aa44));
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'clockwork safe' });
    this.game.hud.toast(`SAFE OPEN ${this.openedCount}/4`, `+${PAY.job} dollars - ${s.name} caught the hour`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', s.x, s.z);
    if (this.openedCount >= this.safes.length) this.end(true);
  }

  private spawnGuards() {
    this.dropGuards();
    for (let i = 0; i < 3; i++) {
      const wp = WPS[i];
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53 + i * 0.17));
      m.object.position.set(wp[0], 0, wp[1]);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('walk', 0); }).catch(() => {});
      this.group.add(m.object);
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(wp[0], 0.08, wp[1]); cone.castShadow = false; cone.userData.noBatch = true;
      this.group.add(cone);
      this.geoToDispose.push(coneGeo);
      this.guards.push({ model: m, x: wp[0], z: wp[1], yaw: 0, wp: (i + 1) % WPS.length, alert: 0, seeT: 0, spotCd: 0, cone, coneMat });
    }
  }
  private dropGuards() {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }
  private stepGuard(g: Guard, dt: number) {
    const w = WPS[g.wp];
    if (w) {
      const dx = w[0] - g.x, dz = w[1] - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.4) {
        const step = Math.min(dist, 3.2 * dt);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
        g.model.locomote(3.2);
      } else g.wp = (g.wp + 1) % WPS.length;
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z;
    const dist = Math.hypot(dx, dz);
    g.seeT -= dt;
    if (g.seeT <= 0 && dist < VIEW && dist > 0.5 && !this.game.player.vehicle) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      if (inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) g.alert = Math.min(1, g.alert + 0.34);
      else g.alert = Math.max(0, g.alert - 0.34);
    } else g.alert = Math.max(0, g.alert - dt * 0.25);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.spotCd > 0) g.spotCd -= dt;
    if (g.alert >= 1 && g.spotCd <= 0) {
      g.spotCd = 8; g.alert = 0.4;
      this.addHeat(50);
      this.game.hud.toast('GUARD SPOTTED YOU!', '+50 heat - break line of sight');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', g.x, g.z);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) s.ring.setVisible(false);
    this.startRing.setVisible(false);
    this.dialGlow.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'clockwork-jewel-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'clockwork jewel heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 4 safes: +${PAY.heist} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'clockwork-jewel-heist' });
      this.game.hud.toast('HEIST FAILED', 'The clockwork crew reset the dial');
    }
  }
  stop() { this.end(false); }
  busy(): boolean { return this.active; }

  debug() {
    let openNow = 0;
    for (const s of this.safes) if (s.openNow && !s.opened) openNow++;
    return { active: this.active, visible: this.group.visible, opened: this.openedCount, openNow, guards: this.guards.length, timeLeft: Math.max(0, Math.round(this.runT)), completions: this.completions, hour: Math.round(this.hour() * 100) / 100, hub: `${CX},${CZ}` };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.dropGuards();
    for (const s of this.safes) s.ring.remove();
    this.startRing.remove();
    this.dialGlow.remove();
    this.safeBatch.dispose();
    this.faceMat.dispose(); this.hourMat.dispose(); this.minuteMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).clockworkJewelHeist;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const d = Math.min(dt, 0.05);
    this.localTod = (this.localTod + d / 60) % 24; // only used if gfx clock is missing
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // Dial hands follow the real in-game clock every frame (cheap, two rotations).
    const tm = this.todMin();
    this.minuteHand.rotation.z = -((tm % 60) / 60) * Math.PI * 2;
    this.hourHand.rotation.z = -(((this.hour() % 12) + (tm % 60) / 60) / 12) * Math.PI * 2;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
      this.startRing.setVisible(open && onFoot && atStart);
      this.dialGlow.setVisible(open);
      for (const s of this.safes) s.ring.setVisible(false);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'clockwork-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, label: `Start clockwork heist - 4 safes, finish +${PAY.heist} dollars`, act: () => this.startHeist() });
      }
      this.setHud(atStart && !open ? 'Clockwork heist closed - back 21:00 to 02:00' : '');
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    this.acc += d;
    if (this.acc >= 1) { // 1 Hz window check: refresh ring colours + wait times
      this.acc -= 1;
      let anyOpen = false;
      for (const s of this.safes) {
        if (s.opened) { s.openNow = false; s.waitSec = 0; s.ring.setVisible(false); continue; }
        s.openNow = this.inWindow(s);
        s.waitSec = s.openNow ? 0 : this.waitFor(s);
        if (s.openNow) anyOpen = true;
        s.ring.setVisible(true);
        s.ring.setColor(s.openNow ? 0x3cdc5a : 0xff5533);
      }
      this.dialGlow.setVisible(anyOpen);
    }
    // One blip on the next safe that is still shut (nearest unopened).
    let target: Safe | null = null; let best = Infinity;
    for (const s of this.safes) {
      if (s.opened) continue;
      const dd = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (dd < best) { best = dd; target = s; }
    }
    if (target) {
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
      if (onFoot && interact?.offer && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 16) {
        interact.offer({
          id: `clockwork-safe-${this.safes.indexOf(target)}`, x: target.x, y: 1.2, z: target.z, r: 4, priority: 7,
          label: target.openNow ? `Open ${target.name} - WINDOW! +${PAY.job} dollars` : `Open ${target.name} - locked, window in ${target.waitSec}s - early: +25 heat, -10s`,
          act: () => this.openSafe(target as Safe),
        });
      }
    }
    for (const g of this.guards) this.stepGuard(g, d);
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const hTxt = `${Math.floor(this.hour())}:${Math.floor((this.hour() % 1) * 60) < 10 ? '0' : ''}${Math.floor((this.hour() % 1) * 60)}`;
    this.setHud(`CLOCKWORK ${this.openedCount}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - dial ${hTxt} - strike in the green window`);
  }
}
