import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// Repo Rampage - the owner is part of the tow.
// The fun is a hook with an owner: the owner blocks the hook, the blocker only steps aside
// when you threaten the car, and a hook that lands while he watches costs the whole tow,
// so you bluff, hook, and drive off. Tow 3 cars unseen in 4 minutes pays PAY.gig.
const CX = 164, CZ = 205;              // road centre (multiple of 82, runs north-south)
const SX = 176, SZ = 205;              // front: 12 m east of the road centre, on the east pavement
const CAR_X = 171.8;                   // kerb-side parking, just off the driving lanes
const NEAR = 300, OPEN_H = 12, CLOSE_H = 20, RUN_S = 240, NEED = 3;
const SPOTS = [188, 205, 222];
const KINDS = ['sedan', 'suv', 'hatchback', 'muscle', 'van'];
const COLORS = [0x3a7bd5, 0xd8b13a, 0x3fbf6a, 0xd84a3a, 0x8a5fd0];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Target {
  x: number; z: number; car: Vehicle | null; owner: CharacterModel | null;
  ox: number; oz: number; yaw: number; mode: 'home' | 'aside' | 'road';
  asideT: number; heatGiven: boolean; lost: boolean; towed: boolean;
  hooked: boolean; hookT: number; hx: number; hz: number;
}

export class RepoRampage implements System {
  static anchor = { x: SX, z: SZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private towed = 0;
  private timeLeft = 0;
  private targets: Target[] = [];
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private ring: InstHandle;
  private beam: InstHandle;
  private cones: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private sculptGlow: THREE.MeshStandardMaterial | null = null;
  private watchAcc = 0;
  private ringKey = '';

  constructor(private game: Game) {
    (game as any).repoRampage = this;
    this.group.name = 'repo-rampage';
    this.runGroup.name = 'repo-rampage-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the REPO sign (in build) and this one 3 m ring on the east pavement.
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 1.4, sy: 9, sz: 1.4, color: 0xffd23f, owner: this.group });
    this.beam.setVisible(false);
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.75, 0.42) });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(176.6, 0, 192 + i * 3.4);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xf0621c));
    }
    this.cones.instanceMatrix.needsUpdate = true;
    if (this.cones.instanceColor) this.cones.instanceColor.needsUpdate = true;
    this.cones.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'repo-rampage', name: 'REPO RAMPAGE', glyph: 'R', bg: '#8a1f1f',
        rows: () => [{ t: 'Repo Rampage', s: this.active ? `Tow ${this.towed}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : `12:00-20:00 - bluff, hook, tow 3, ${PAY.gig} dollars`, c: '#ffd98a' },
          { t: 'Start the tow', s: this.active ? 'Run live' : '12:00-20:00', act: () => { if (!this.active && this.inHours()) this.start(); } }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    // At rest only the REPO neon sign shows (group). Desk, crates, barrels, hook
    // frame and the pressed-car sculpture are run-only, in runGroup.
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'REPO', color: 0xc8322a });
    props.add(this.runGroup, 'desk', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'REPO', color: 0x8a3530 });
    props.add(this.runGroup, 'crates', { x: SX + 2.4, z: SZ - 3.6, rotY: 0.25, color: 0x8a6a40 });
    props.add(this.runGroup, 'barrels', { x: SX + 2.6, z: SZ + 7.4, rotY: 0.1, color: 0x3f7a4a });
    // Tow-hook gantry frame by the desk: two posts, a beam and a hanging hook, one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const post = new THREE.BoxGeometry(0.22, 3.4, 0.22).toNonIndexed();
      post.translate(SX + 0.8 + s * 1.3, 1.7, SZ + 3.4); parts.push(post);
    }
    const beamG = new THREE.BoxGeometry(2.9, 0.22, 0.22).toNonIndexed();
    beamG.translate(SX + 0.8, 3.4, SZ + 3.4); parts.push(beamG);
    const cable = new THREE.BoxGeometry(0.06, 1.4, 0.06).toNonIndexed();
    cable.translate(SX + 0.8, 2.7, SZ + 3.4); parts.push(cable);
    const hook = new THREE.BoxGeometry(0.5, 0.14, 0.14).toNonIndexed();
    hook.translate(SX + 0.45, 1.95, SZ + 3.4); parts.push(hook);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2b2f36, roughness: 0.5, metalness: 0.7 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    this.buildSculpture();
  }

  private sculptPart(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const col = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    list.push(g.toNonIndexed());
  }

  private buildSculpture() {
    // Three cars pressed into soft-edged blocks, stacked crooked to 3.4 m.
    const BX = 176.2, BZ = 209, parts: THREE.BufferGeometry[] = [];
    const rows: [number, number, number, number][] = [
      [0.55, 0.05, 0.1, 0x4a2a4d], [1.65, -0.06, -0.08, 0x3f5a47], [2.75, 0.08, 0.12, 0xefe4cc],
    ];
    for (const [y, ox, oz, hex] of rows) {
      this.sculptPart(parts, 1.5, 1.1, 1.1, BX + ox, y, BZ + oz, 0.08, hex);
      // folded edge strip along the top of each block
      this.sculptPart(parts, 1.34, 0.1, 0.12, BX + ox, y + 0.55, BZ + oz - 0.49, 0.08, 0x2b2b30);
    }
    // chrome bumper on the bottom block, half a door on the middle one
    this.sculptPart(parts, 1.56, 0.16, 0.1, BX + 0.05, 0.35, BZ - 0.58, 0.05, 0xd8dde2);
    this.sculptPart(parts, 0.85, 0.75, 0.06, BX - 0.2, 1.65, BZ - 0.6, -0.04, 0x6a2f4a);
    this.sculptPart(parts, 0.5, 0.06, 0.08, BX - 0.2, 1.85, BZ - 0.66, -0.04, 0xd8dde2);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // two headlamps still glow in the middle block
    this.sculptGlow = mats.unique({ color: 0xfff2c0, emissive: 0xffd98a, emissiveIntensity: 1.4, roughness: 0.4 });
    for (const s of [-1, 1]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), this.sculptGlow);
      lamp.position.set(BX + s * 0.42, 1.85, BZ - 0.6); lamp.castShadow = false;
      this.runGroup.add(lamp);
    }
    // a small yellow flower grows from the top block
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.35, 6), mats.std({ color: 0x3f7a3a, roughness: 0.9 }));
    stem.position.set(BX + 0.25, 3.45, BZ + 0.1); stem.castShadow = false;
    this.runGroup.add(stem);
    const petalGeo = new THREE.SphereGeometry(0.07, 8, 6);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const petal = new THREE.Mesh(petalGeo, mats.std({ color: 0xf2c94c, roughness: 0.6 }));
      petal.position.set(BX + 0.25 + Math.cos(a) * 0.09, 3.65, BZ + 0.1 + Math.sin(a) * 0.09); petal.castShadow = false;
      this.runGroup.add(petal);
    }
    const centre = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), mats.std({ color: 0x8a5a1c, roughness: 0.8 }));
    centre.position.set(BX + 0.25, 3.67, BZ + 0.1); centre.castShadow = false;
    this.runGroup.add(centre);
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private sound(url: string, vol = 0.6) {
    try { (this.game as any).audio?.play(url, { volume: vol }); } catch { /* optional */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* heat optional */ }
  }

  private makeOwner(x: number, z: number, seed: number): CharacterModel | null {
    try {
      const m = new CharacterModel(seed % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', seed % 2 === 1, () => 0.15 + seed * 0.13));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
      this.group.add(m.object);
      return m;
    } catch { return null; }
  }

  start() {
    if (this.disposed || this.active || !this.inHours()) return;
    const spawn = (this.game as any).spawnVehicle?.bind(this.game);
    if (typeof spawn !== 'function') {
      this.game.hud.toast('NO TOW CARS', 'The repo lot is a prop at 176, 205 - cars are not spawning');
      return;
    }
    const kinds = KINDS.filter((k) => k in VEHICLE_SPECS);
    if (!kinds.length) return;
    this.clearTargets();
    this.active = true; this.runGroup.visible = true; this.cones.visible = true; this.towed = 0; this.timeLeft = RUN_S; this.watchAcc = 0; this.ringKey = '';
    for (let i = 0; i < NEED; i++) {
      const z = SPOTS[i];
      let car: Vehicle | null = null;
      try {
        car = spawn(kinds[i % kinds.length], new THREE.Vector3(CAR_X, 0.9, z), Math.PI, COLORS[i % COLORS.length]);
        if (car) car.input.handbrake = true;
      } catch { car = null; }
      if (!car) continue; // prop at the stall still marks the lot; run continues with the rest
      const owner = this.makeOwner(173.8, z + 2.2, i + 1);
      this.targets.push({ x: CAR_X, z, car, owner, ox: 173.8, oz: z + 2.2, yaw: -Math.PI / 2,
        mode: 'home', asideT: 0, heatGiven: false, lost: false, towed: false, hooked: false, hookT: 0, hx: 0, hz: 0 });
    }
    if (!this.targets.length) { this.active = false; this.game.hud.toast('NO CARS', 'The lot is empty today'); return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'repo-rampage', text: 'Bluff the owner, hook the car unseen, drive it 25 m - 3 cars' });
    this.game.hud.toast('REPO RAMPAGE', 'Bluff the owner aside, hook unseen, drive it 25 m. Watched hooks cost the car.');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
  }

  private current(): Target | null {
    for (const t of this.targets) if (!t.lost && !t.towed) return t;
    return null;
  }

  private watching(t: Target): boolean {
    const p = this.game.player.position;
    const dx = p.x - t.ox, dz = p.z - t.oz;
    if (dx * dx + dz * dz > 13 * 13) return false;
    const off = Math.atan2(dx, dz) - t.yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.65;
  }

  private bluff(t: Target) {
    if (!this.active || t.lost || t.towed) return;
    if (t.mode === 'road') { t.mode = 'aside'; t.asideT = 6; this.game.hud.toast('OWNER BACKS OFF', 'He steps off the road - hook now'); }
    else { t.mode = 'aside'; t.asideT = 10; this.game.hud.toast('BLUFFED ASIDE', 'The owner steps off the car - hook now'); }
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
  }

  private hook(t: Target) {
    if (!this.active || t.lost || t.towed || t.hooked || !t.car || t.car.destroyed) return;
    if (t.mode === 'road') { this.game.hud.toast('BLOCKED', 'The owner is standing in the road - bluff him aside'); return; }
    if (t.mode === 'home' && (t.ox - t.x) ** 2 + (t.oz - t.z) ** 2 < 12.25) {
      this.game.hud.toast('BLOCKED', 'The owner is on the car - bluff him aside first');
      return;
    }
    if (this.watching(t)) {
      t.lost = true; t.mode = 'road';
      this.timeLeft -= 10;
      if (!t.heatGiven) { t.heatGiven = true; this.addHeat(10); }
      this.game.hud.toast('SEEN HOOKING!', 'The owner watched it - car lost, +10 seconds, heat');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.7);
      if (!this.current()) this.finish(false, 'Every owner watched the hook');
      return;
    }
    t.hooked = true; t.hookT = 30; t.hx = t.car.position.x; t.hz = t.car.position.z;
    this.game.hud.toast('HOOKED UNSEEN', 'Get in and drive it 25 m before the hook drops');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.7);
  }

  private bankTow(t: Target) {
    const car = t.car; if (!car) return;
    t.towed = true; t.hooked = false; this.towed++;
    if (this.game.player.vehicle === car) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!car.destroyed && this.game.player.vehicle !== car) {
      try { this.game.removeVehicle(car); } catch { /* gone */ }
    }
    t.car = null;
    this.game.hud.toast(`CAR ${this.towed}/${NEED} TOWED`, this.towed >= NEED ? 'All three banked unseen' : 'Next owner is watching');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.8);
    if (this.towed >= NEED) this.finish(true, `Three cars towed unseen - banked ${PAY.gig} dollars`);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'repo-rampage', text: why });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'repo rampage' });
      this.game.hud.toast('REPO RAMPAGE BANKED', `+${PAY.gig} dollars - three cars, unseen`);
    } else this.game.hud.toast('REPO RAMPAGE FAILED', why);
    this.stop(false);
  }

  private clearTargets() {
    for (const t of this.targets) {
      if (t.car && !t.car.destroyed && this.game.player.vehicle !== t.car) {
        try { this.game.removeVehicle(t.car); } catch { /* gone */ }
      }
      if (t.owner) { this.group.remove(t.owner.object); t.owner = null; }
    }
    this.targets.length = 0;
  }

  stop(_quiet = true) {
    if (!this.active && !this.targets.length) return;
    this.active = false; this.runGroup.visible = false; this.cones.visible = false; this.setHud('');
    this.clearTargets();
    this.beam.setVisible(false); this.ringKey = 'rest';
    this.ring.set(SX, 0.06, SZ, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepOwner(t: Target, d: number) {
    if (!t.owner) return;
    let gx = t.x + 1.8, gz = t.z + 2.2, speed = 3.2;
    if (t.mode === 'aside') { gx = 176.5; gz = t.z + 2.2; }
    else if (t.mode === 'road') { gx = 165.2; gz = t.z + 1; speed = 4.5; }
    if (t.mode === 'aside') t.asideT -= d;
    const dx = gx - t.ox, dz = gz - t.oz, dist = Math.hypot(dx, dz);
    if (dist > 0.25) {
      const step = Math.min(dist, speed * d);
      t.ox += dx / dist * step; t.oz += dz / dist * step;
      t.yaw = Math.atan2(dx, dz);
      try { t.owner.locomote(speed); } catch { /* anim optional */ }
    } else if (t.mode === 'home' && !t.hooked) {
      const p = this.game.player.position;
      if ((p.x - t.ox) ** 2 + (p.z - t.oz) ** 2 < 256) {
        const want = Math.atan2(p.x - t.ox, p.z - t.oz);
        const off = Math.atan2(Math.sin(want - t.yaw), Math.cos(want - t.yaw));
        t.yaw += off * Math.min(1, d * 4);
      } else t.yaw = -Math.PI / 2; // face the road
      try { t.owner.play('idle', 0.2); } catch { /* anim optional */ }
    } else {
      if (t.mode === 'aside') t.yaw = Math.PI / 2; // face away from the road
      try { t.owner.play('idle', 0.2); } catch { /* anim optional */ }
    }
    t.owner.object.position.set(t.ox, 0, t.oz);
    t.owner.object.rotation.y = t.yaw;
    try { t.owner.update(d); } catch { /* anim optional */ }
    if (t.asideT <= 0 && t.mode === 'aside' && !t.hooked) t.mode = 'home';
  }

  private watchCheck() {
    const t = this.current(); if (!t || !t.car) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - t.ox, p.z - t.oz);
    if (Math.abs(pv.speed) > 8 && dist < 7.5 && t.mode !== 'road') {
      t.mode = 'aside'; t.asideT = 8;
      this.game.hud.toast('THREATENED!', 'You drive at the owner - he steps aside');
      return;
    }
    if (this.watching(t)) {
      if (t.hooked && pv === t.car) {
        t.hooked = false; this.game.hud.toast('HOOK DROPPED', 'The owner watched you drive off - hook again');
      } else if (t.mode === 'home' || t.mode === 'aside') {
        t.mode = 'road';
        if (!t.heatGiven) { t.heatGiven = true; this.addHeat(10); }
        this.game.hud.toast('OWNER IN THE ROAD!', 'Heat +10 - bluff him aside, then hook');
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (this.group.visible) this.group.visible = false;
      return;
    }
    this.group.visible = true;
    if (this.sculptGlow) this.sculptGlow.emissiveIntensity = 1.2 + Math.sin(this.game.time * 2.2) * 0.45;
    const p = this.game.player.position;
    const inHours = this.inHours();
    if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'repo-rampage', x: SX, y: 1, z: SZ, r: 8, priority: 4, vehicleOk: true,
        label: this.active ? `Repo Rampage - ${this.towed}/${NEED} towed` : inHours ? `Start Repo Rampage - 3 cars, ${PAY.gig} dollars` : 'Repo Rampage opens 12:00-20:00',
        act: () => {
          if (this.active) { this.stop(false); this.game.hud.toast('REPO CALLED OFF', `${this.towed} cars towed - gig needs ${NEED}`); }
          else if (inHours) this.start();
          else this.game.hud.toast('CLOSED', 'Repo Rampage runs 12:00-20:00');
        },
      });
    }
    if (!this.active) {
      if (this.ringKey !== 'rest') { this.ringKey = 'rest'; this.ring.set(SX, 0.06, SZ, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true); this.beam.setVisible(false); }
      if (this.lastHud) this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'The 4 minutes ran out'); return; }
    const t = this.current();
    if (!t) { this.finish(false, 'Every owner watched the hook'); return; }
    if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: `repo-bluff-${this.targets.indexOf(t)}`, x: t.ox, y: 1, z: t.oz, r: 4.5, priority: 6, vehicleOk: true,
        label: t.mode === 'aside' ? 'Owner is aside - hook now' : 'Bluff the owner - step aside',
        act: () => this.bluff(t),
      });
      if (t.car && !t.car.destroyed) {
        (this.game as any).interact?.offer({
          id: `repo-hook-${this.targets.indexOf(t)}`, x: t.car.position.x, y: 1, z: t.car.position.z, r: 5, priority: 7, vehicleOk: true,
          label: t.hooked ? 'Hooked - drive it 25 m' : t.mode === 'aside' ? 'Hook the car - unseen' : 'Hook the car',
          act: () => this.hook(t),
        });
      }
    }
    // 10 Hz watch check, only while the player is in a car.
    this.watchAcc += d;
    if (this.watchAcc >= 0.1) { this.watchAcc = 0; if (this.game.player.vehicle) this.watchCheck(); }
    // Hooked tow: drive the hooked car 25 m from where it was hooked.
    if (t.hooked && t.car && !t.car.destroyed) {
      t.hookT -= d;
      if (t.hookT <= 0) { t.hooked = false; this.game.hud.toast('HOOK DROPPED', 'Too slow - hook again while he is aside'); }
      else if (this.game.player.vehicle === t.car && (t.car.position.x - t.hx) ** 2 + (t.car.position.z - t.hz) ** 2 > 625) this.bankTow(t);
    }
    for (const tg of this.targets) if (!tg.towed) this.stepOwner(tg, d);
    if (t.car && !t.car.destroyed) {
      this.game.frameBlips.push(this.blip);
      this.blip.x = t.car.position.x; this.blip.z = t.car.position.z;
      const key = `${this.targets.indexOf(t)}|${t.mode}|${t.hooked ? 1 : 0}|${Math.round(t.car.position.x)}|${Math.round(t.car.position.z)}`;
      if (key !== this.ringKey) {
        this.ringKey = key;
        this.ring.set(t.car.position.x, 0.06, t.car.position.z, 3.4);
        this.ring.setColor(t.hooked ? 0x3cdc5a : t.mode === 'aside' ? 0x3cdc5a : t.mode === 'road' ? 0xff4433 : 0xffd23f);
        this.ring.setVisible(true);
        this.beam.setTRS(t.car.position.x, 0, t.car.position.z, 1.4, 9, 1.4);
        this.beam.setColor(t.hooked ? 0x3cdc5a : 0xffd23f);
        this.beam.setVisible(true);
      }
    }
    const hint = t.hooked ? 'DRIVE IT 25 M' : t.mode === 'aside' ? 'HOOK NOW' : t.mode === 'road' ? 'OWNER IN THE ROAD - BLUFF HIM ASIDE' : 'BLUFF, THEN HOOK';
    this.setHud(`REPO ${this.towed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${hint}`);
  }

  busy() { return this.active; }

  debug() {
    const t = this.current();
    return {
      active: this.active, visible: this.group.visible, towed: this.towed, need: NEED,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), targets: this.targets.length,
      hasCar: !!t?.car, ownerMode: t?.mode ?? '-', hooked: !!t?.hooked, hours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.ring.remove(); this.beam.remove(); this.cones.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.sculptGlow?.dispose(); this.sculptGlow = null;
    delete (this.game as any).repoRampage;
  }
}
