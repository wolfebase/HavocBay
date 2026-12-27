import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 205, CZ = 246;
const NEAR = 300;
const ROPE_LEN = 3.4;
const GRAV = 9.81;
const HIJACK_S = 240;
const STOLEN_GOAL = 3;
const CALM_DEG = 20;
const DROP_DEG = 45;
const WAYPOINTS: [number, number][] = [[168, CZ], [242, CZ]];

const _fwd = new THREE.Vector3();
const _anchor = new THREE.Vector3();
const _load = new THREE.Vector3();
const _right = new THREE.Vector3();
const _pos = new THREE.Vector3();

export class HookTheHook implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private cranePivot = new THREE.Group();
  private craneTex: THREE.Texture | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private loadGroup = new THREE.Group();
  private rope: THREE.Line | null = null;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private beaconMat: THREE.MeshStandardMaterial;
  private towGeos: THREE.BufferGeometry[] = [];
  private tow: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackSpeed = 6;
  private fallbackDir = 1;
  private wp = 0;
  private phase: 'patrol' | 'hijack' = 'patrol';
  private left = 0;
  private stolen = 0;
  private drops = 0;
  private cooldown = 0;
  private theta = 0;
  private omega = 0;
  private prevSpeed = 0;
  private prevYaw = Math.PI / 2;
  private droppedT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).hookTheHook = this;
    this.group.name = 'hook-the-hook';
    this.runGroup.name = 'hook-the-hook-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.beaconMat = mats.unique({ color: 0xffcc33, emissive: 0xffaa00, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.beaconMat);
    this.buildStaging();
    this.buildCrane();
    this.buildLoad();
    this.buildRope();
    this.spawnTow(CX - 37);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 11, scale: 3, color: 0xff9f1c, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ + 11, sx: 1.2, sy: 14, sz: 1.2, color: 0xff9f1c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hookthehook', name: 'HOOK THE HOOK', glyph: 'H', bg: '#c96a00',
        rows: () => [{ t: 'Tow hijack', s: this.phase === 'hijack' ? `${this.stolen}/${STOLEN_GOAL} stolen - ${Math.ceil(this.left)}s left` : `Road z=${CZ} - 13:00-21:00`, act: () => this.beginHijack() }],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private hoursOk(): boolean { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 21; }

  private buildStaging() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-4, 4]) {
      const b = new THREE.BoxGeometry(3.4, 0.9, 0.5).toNonIndexed(); b.translate(CX + sx, 0.45, CZ + 11); parts.push(b);
      const s = new THREE.BoxGeometry(3.4, 0.4, 0.55).toNonIndexed(); s.translate(CX + sx, 0.95, CZ + 11); parts.push(s);
    }
    const post = new THREE.BoxGeometry(0.25, 3.4, 0.25).toNonIndexed(); post.translate(CX, 1.7, CZ + 11); parts.push(post);
    const board = new THREE.BoxGeometry(4.6, 1.1, 0.15).toNonIndexed(); board.translate(CX, 3.1, CZ + 11); parts.push(board);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd97a12, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
    const signMat = mats.unique({ color: 0x1a1208, emissive: 0xff9f1c, emissiveIntensity: 0.9, roughness: 0.5 });
    this.myMats.push(signMat);
    const signGeo = new THREE.BoxGeometry(4.4, 0.9, 0.06);
    this.myGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, signMat);
    sign.position.set(CX, 3.1, CZ + 11.1); sign.castShadow = false;
    this.runGroup.add(sign);
  }

  private part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const col = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    list.push(g.toNonIndexed());
  }

  private buildCrane() {
    // Short iron arm 3.4 m high along the pavement (z 257), hook + bath tub swing from it.
    const parts: THREE.BufferGeometry[] = [];
    this.part(parts, 0.3, 3.4, 0.3, CX - 2.2, 1.7, CZ + 11, 0, 0x39424a);
    this.part(parts, 0.3, 3.4, 0.3, CX + 2.2, 1.7, CZ + 11, 0, 0x39424a);
    this.part(parts, 5.0, 0.28, 0.28, CX, 3.4, CZ + 11, 0, 0x2b2f36);
    this.part(parts, 0.7, 0.5, 0.7, CX - 2.2, 3.6, CZ + 11, 0, 0x39424a);
    this.part(parts, 0.7, 0.5, 0.7, CX + 2.2, 3.6, CZ + 11, 0, 0x39424a);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.7 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // tin sign with the name on the arm
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 48;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#39424a'; c.fillRect(0, 0, 256, 48);
    c.fillStyle = '#efe4cc'; c.font = '700 26px Rajdhani, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('HOOK THE HOOK', 128, 26);
    this.craneTex = new THREE.CanvasTexture(cv); this.craneTex.colorSpace = THREE.SRGBColorSpace;
    const signGeo = new THREE.PlaneGeometry(2.6, 0.49); this.myGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, mats.uniqueBasic({ map: this.craneTex }));
    sign.position.set(CX, 3.4, CZ + 10.84); sign.rotation.y = Math.PI;
    this.group.add(sign);
    // swinging pivot: worn dark-yellow hook + enamel bath tub full of flowers
    this.cranePivot.name = 'hook-the-hook-crane';
    this.cranePivot.position.set(CX, 3.4, CZ + 11);
    const cableGeo = new THREE.CylinderGeometry(0.04, 0.04, 1.2, 8);
    this.myGeos.push(cableGeo);
    const cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x2b2f36, roughness: 0.5, metalness: 0.7 }));
    cable.position.y = -0.6; cable.castShadow = false;
    this.cranePivot.add(cable);
    const hookParts: THREE.BufferGeometry[] = [];
    this.part(hookParts, 0.34, 0.28, 0.16, 0, -1.3, 0, 0, 0xd8a020);
    this.part(hookParts, 0.34, 0.14, 0.14, 0.16, -1.42, 0, 0, 0xb8924e);
    this.part(hookParts, 1.1, 0.45, 0.62, 0, -1.85, 0, 0, 0xefe4cc);
    this.part(hookParts, 1.18, 0.08, 0.68, 0, -1.62, 0, 0, 0xd8dde2);
    for (const [fx, fz] of [[-0.4, -0.2], [0.4, -0.2], [-0.4, 0.2], [0.4, 0.2]] as const) {
      this.part(hookParts, 0.14, 0.3, 0.14, fx, -2.12, fz, 0.3, 0xb8924e);
    }
    const hg = mergeGeometries(hookParts, false); hookParts.forEach((g) => g.dispose());
    if (hg) {
      this.myGeos.push(hg);
      const hook = new THREE.Mesh(hg, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      hook.castShadow = false; hook.matrixAutoUpdate = false; hook.updateMatrix();
      this.cranePivot.add(hook);
    }
    const flowerCols = [0xd9705a, 0xefe4cc, 0xf2c94c, 0x8a5fd0];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), mats.std({ color: flowerCols[i % 4]!, roughness: 0.7 }));
      f.position.set(Math.cos(a) * 0.36, -1.58, Math.sin(a) * 0.2); f.castShadow = false;
      this.cranePivot.add(f);
    }
    this.group.add(this.cranePivot);
  }

  private buildLoad() {
    // Rounded slate-blue car body, merged, with windows and four round wheels.
    const parts: THREE.BufferGeometry[] = [];
    this.part(parts, 1.8, 0.55, 4.1, 0, 0.55, 0, 0, 0x4a525c);
    this.part(parts, 1.66, 0.5, 2.0, 0, 1.08, -0.15, 0, 0x5a6572);
    this.part(parts, 1.7, 0.34, 0.06, 0, 1.08, 0.9, 0, 0x9fc4d8);
    this.part(parts, 1.7, 0.34, 0.06, 0, 1.08, -1.2, 0, 0x9fc4d8);
    this.part(parts, 0.06, 0.34, 1.7, -0.84, 1.08, -0.15, 0, 0x9fc4d8);
    this.part(parts, 0.06, 0.34, 1.7, 0.84, 1.08, -0.15, 0, 0x9fc4d8);
    this.part(parts, 0.3, 0.12, 0.12, -0.55, 0.6, 2.08, 0, 0xffe9a8);
    this.part(parts, 0.3, 0.12, 0.12, 0.55, 0.6, 2.08, 0, 0xffe9a8);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const body = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.5 }));
      body.castShadow = false; body.matrixAutoUpdate = false; body.updateMatrix();
      this.loadGroup.add(body);
    }
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 12).rotateZ(Math.PI / 2);
    this.myGeos.push(wheelGeo);
    const wheelMat = mats.std({ color: 0x14161a, roughness: 0.9 });
    for (const [wx, wz] of [[0.85, 1.35], [-0.85, 1.35], [0.85, -1.35], [-0.85, -1.35]] as const) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.position.set(wx, 0.36, wz); w.castShadow = false;
      this.loadGroup.add(w);
    }
    this.loadGroup.name = 'hook-the-hook-load';
    this.group.add(this.loadGroup);
  }

  private buildRope() {
    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 3.4, 0, 0, 0, 0], 3));
    this.myGeos.push(this.ropeGeo);
    this.rope = new THREE.Line(this.ropeGeo, mats.basic({ color: 0xffcc33 }));
    this.rope.frustumCulled = false; this.rope.castShadow = false;
    this.group.add(this.rope);
  }

  private towKind(): string {
    for (const k of ['truck', 'truck-flat', 'van', 'delivery']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private spawnTow(x: number) {
    this.cleanupTow();
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') throw new Error('no spawnVehicle');
      const v = this.game.spawnVehicle(this.towKind(), new THREE.Vector3(x, 0.9, CZ), x < CX ? Math.PI / 2 : -Math.PI / 2, 0xe8a020);
      if (!v) throw new Error('spawn failed');
      this.tow = v; this.fallback = null;
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      const stripeGeo = new THREE.BoxGeometry(2.1, 0.5, 5.2);
      this.towGeos.push(stripeGeo);
      const stripe = new THREE.Mesh(stripeGeo, mats.std({ color: 0x222222, roughness: 0.6, emissive: 0xff9f1c, emissiveIntensity: 0.35 }));
      stripe.position.set(0, 1.1, 0); stripe.castShadow = false;
      v.mesh.add(stripe);
      const beaconGeo = new THREE.SphereGeometry(0.22, 10, 8);
      this.towGeos.push(beaconGeo);
      const beacon = new THREE.Mesh(beaconGeo, this.beaconMat);
      beacon.position.set(0, 2.5, 1.1); beacon.castShadow = false;
      v.mesh.add(beacon);
    } catch {
      this.tow = null;
      this.fallback = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(2.1, 1.1, 5.4);
      this.towGeos.push(bodyGeo);
      const fb = new THREE.Mesh(bodyGeo, mats.std({ color: 0xe8a020, roughness: 0.6 }));
      fb.position.y = 1; fb.castShadow = false;
      const cabGeo = new THREE.BoxGeometry(2, 1, 1.8);
      this.towGeos.push(cabGeo);
      const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0x333a44, roughness: 0.4 }));
      cab.position.set(0, 1.8, 1.6); cab.castShadow = false;
      this.fallback.add(fb, cab);
      this.fallback.position.set(x, 0, CZ);
      this.fallback.rotation.y = x < CX ? Math.PI / 2 : -Math.PI / 2;
      this.group.add(this.fallback);
    }
    this.wp = x < CX ? 0 : 1;
    this.prevSpeed = 0; this.theta *= 0.2; this.omega = 0;
  }

  private cleanupTow() {
    for (const g of this.towGeos) g.dispose();
    this.towGeos.length = 0;
    if (this.tow) {
      const v = this.tow; this.tow = null;
      if (v.destroyed || this.game.player.vehicle === v) { try { v.input.throttle = 0; v.input.handbrake = true; } catch { /* gone */ } }
      else { try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
  }

  private towPos(out: THREE.Vector3): THREE.Vector3 | null {
    if (this.tow && !this.tow.destroyed) return out.copy(this.tow.position);
    if (this.fallback) return out.copy(this.fallback.position);
    return null;
  }

  private towForward(out: THREE.Vector3): THREE.Vector3 {
    if (this.tow && !this.tow.destroyed) return this.tow.forward(out);
    const a = this.fallback ? this.fallback.rotation.y : Math.PI / 2;
    return out.set(Math.sin(a), 0, Math.cos(a));
  }

  private towSpeed(): number { return this.tow && !this.tow.destroyed ? this.tow.speed : (this.fallback ? this.fallbackSpeed : 0); }
  private towSteer(): number { return this.tow && !this.tow.destroyed ? this.tow.input.steer : 0; }

  private driveTow() {
    if (this.tow && !this.tow.destroyed) {
      const t = WAYPOINTS[this.wp];
      if (!t) return;
      const dx = t[0] - this.tow.position.x, dz = t[1] - this.tow.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 4) { this.wp = this.wp === 0 ? 1 : 0; return; }
      this.towForward(_fwd);
      const cross = _fwd.z * dx - _fwd.x * dz;
      this.tow.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
      this.tow.input.throttle = dist < 12 ? 0.4 : Math.abs(cross) > dist * 0.85 ? 0.28 : 0.55;
      this.tow.input.handbrake = false;
      return;
    }
    if (this.fallback) {
      this.fallback.position.x += this.fallbackDir * this.fallbackSpeed * (1 / 60);
      if (this.fallback.position.x > WAYPOINTS[1][0]) { this.fallbackDir = -1; this.fallback.rotation.y = -Math.PI / 2; }
      if (this.fallback.position.x < WAYPOINTS[0][0]) { this.fallbackDir = 1; this.fallback.rotation.y = Math.PI / 2; }
    }
  }

  private swingDeg(): number { return Math.round(Math.abs(THREE.MathUtils.radToDeg(this.theta))); }

  fixedUpdate(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    this.driveTow();
    const pos = this.towPos(_anchor);
    if (!pos) { this.loadGroup.visible = false; if (this.rope) this.rope.visible = false; return; }
    const speed = this.towSpeed();
    const accel = dt > 0 ? THREE.MathUtils.clamp((speed - this.prevSpeed) / dt, -6, 6) : 0;
    this.prevSpeed = speed;
    let exc = -accel * 0.55 - this.towSteer() * 0.9 + Math.sin(this.game.time * 1.7) * 0.02;
    const pv = this.game.player.vehicle;
    if (pv && pv !== this.tow && !pv.destroyed) {
      const d = Math.hypot(pv.position.x - pos.x, pv.position.z - pos.z);
      if (d < 16) exc += pv.input.throttle * (1 - d / 16) * 1.1 + pv.input.steer * (1 - d / 16) * 0.5;
    }
    this.omega += (-(GRAV / ROPE_LEN) * Math.sin(this.theta) - this.omega * 0.55 + exc) * dt;
    this.theta = THREE.MathUtils.clamp(this.theta + this.omega * dt, -1.15, 1.15);
    if (Math.abs(THREE.MathUtils.radToDeg(this.theta)) > DROP_DEG && this.droppedT <= 0) this.dropLoad();
    if (this.droppedT > 0) {
      this.droppedT -= dt;
      this.loadGroup.visible = false; if (this.rope) this.rope.visible = false;
      if (this.droppedT <= 0) { this.theta = 0.1; this.omega = 0; this.loadGroup.visible = true; if (this.rope) this.rope.visible = true; }
    } else {
      this.towForward(_fwd);
      _right.set(_fwd.z, 0, -_fwd.x);
      _anchor.copy(pos).addScaledVector(_fwd, -3.2); _anchor.y = pos.y + 2.6;
      _load.copy(_anchor).addScaledVector(_right, Math.sin(this.theta) * ROPE_LEN);
      _load.y = _anchor.y - Math.cos(this.theta) * ROPE_LEN;
      this.loadGroup.position.copy(_load);
      this.loadGroup.rotation.set(0, Math.atan2(_fwd.x, _fwd.z), -this.theta * 0.7);
      if (this.rope && this.ropeGeo) {
        const a = this.ropeGeo.attributes.position as THREE.BufferAttribute;
        a.setXYZ(0, _anchor.x, _anchor.y, _anchor.z);
        a.setXYZ(1, _load.x, _load.y, _load.z);
        a.needsUpdate = true;
      }
    }
  }

  private dropLoad() {
    this.droppedT = 6; this.theta = 0; this.omega = 0;
    if (this.phase === 'hijack') { // on patrol the truck drops its load by itself: not the player's doing
      this.drops++;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('LOAD DROPPED!', 'Load down 6 s -10 s - +25 heat');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: this.towPos(_load) ?? undefined });
    this.game.bus.emit('crime', { kind: 'hook-the-hook-drop', heat: 0, position: this.towPos(_load) ?? this.game.player.position });
  }

  private beginHijack(force = false) {
    if (this.disposed || this.phase === 'hijack' || this.cooldown > 0 || this.game.dead) return;
    if (!force && !this.hoursOk()) { this.game.hud.toast('HOOK THE HOOK CLOSED', 'Tow hijacks run 13:00-21:00'); return; }
    this.phase = 'hijack'; this.left = HIJACK_S; this.stolen = 0; this.drops = 0;
    this.beam?.setVisible(true); this.ring?.setVisible(true); this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'hook-the-hook', text: `Steal ${STOLEN_GOAL} tow trucks - keep the swing under ${CALM_DEG} degrees` });
    this.game.hud.toast('HOOK THE HOOK!', `Steal ${STOLEN_GOAL} tow trucks in 4 minutes - gentle hands`);
  }

  private steal() {
    if (this.phase !== 'hijack' || this.droppedT > 0) return;
    this.stolen++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'hook the hook steal' });
    try { this.game.wanted.addHeat(10); } catch { /* optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.towPos(_load) ?? undefined });
    if (this.stolen >= STOLEN_GOAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hook the hook gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hook-the-hook' });
      this.game.hud.toast('GIG BANKED!', `All ${STOLEN_GOAL} trucks stolen - +${PAY.gig} dollars`);
      this.phase = 'patrol'; this.cooldown = 20; this.beam?.setVisible(false); this.ring?.setVisible(false); this.runGroup.visible = false;
      this.spawnTow(CX - 37);
      this.setHud('');
      return;
    }
    this.game.hud.toast(`TRUCK ${this.stolen}/${STOLEN_GOAL} STOLEN!`, `+${PAY.job} dollars - next tow truck on the road`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'hook-the-hook', text: `Next tow truck - ${STOLEN_GOAL - this.stolen} to go` });
    const cur = this.towPos(_anchor);
    this.spawnTow(cur && cur.x < CX ? CX + 37 : CX - 37);
  }

  private stop() {
    if (this.phase !== 'hijack') return;
    this.phase = 'patrol'; this.beam?.setVisible(false); this.ring?.setVisible(false); this.runGroup.visible = false;
    this.setHud('');
  }

  start() { this.cooldown = 0; this.beginHijack(true); }
  busy(): boolean { return this.phase === 'hijack'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cranePivot.rotation.z = Math.sin(this.game.time * 0.55) * 0.1;
    if (this.beaconMat) this.beaconMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 7) * 0.8;
    const pos = this.towPos(_pos);
    if (pos) { this.blip.x = pos.x; this.blip.z = pos.z; this.blip.size = this.phase === 'hijack' ? 9 : 7; this.game.frameBlips.push(this.blip); }
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.phase === 'hijack') {
      this.left -= dt;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'hook-the-hook' });
        this.game.hud.toast('HIJACK FAILED', 'Time ran out - the tow crew escaped');
        this.stop(); return;
      }
      this.setHud(`HOOK THE HOOK ${this.stolen}/${STOLEN_GOAL} - ${Math.ceil(this.left)}s - SWING ${this.swingDeg} deg${this.droppedT > 0 ? ' - LOAD DOWN' : ''}`);
    } else if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - (CZ + 11)) < 16) {
      this.setHud(`Tow truck on z=${CZ} - swing ${this.swingDeg} deg - ${this.hoursOk() ? 'start a hijack' : 'hijacks 13:00-21:00'}`);
    } else this.setHud('');
    if (this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const p = this.game.player.position;
    if (this.phase === 'patrol' && Math.hypot(p.x - CX, p.z - (CZ + 11)) < 6) {
      interact.offer({ id: 'hook-the-hook-start', x: CX, y: 1, z: CZ + 11, r: 6, priority: 3, vehicleOk: true,
        label: this.hoursOk() ? `Start tow hijack - ${STOLEN_GOAL} trucks - ${PAY.gig} dollars gig` : 'Hook the Hook - opens 13:00',
        act: () => this.beginHijack() });
    }
    if (pos) {
      const d = Math.hypot(p.x - pos.x, p.z - pos.z);
      const pvPos = this.game.player.vehicle ? this.game.player.vehicle.position : p;
      const dv = Math.hypot(pvPos.x - pos.x, pvPos.z - pos.z);
      if (this.phase === 'hijack' && dv < 8) {
        interact.offer({ id: 'hook-the-hook-steal', x: pos.x, y: 1, z: pos.z, r: 8, priority: 4, vehicleOk: true,
          label: this.swingDeg() < CALM_DEG ? `Take the cab - swing ${this.swingDeg()} deg - gentle!` : `Too wild - swing ${this.swingDeg()} deg, wait for calm`,
          act: () => { if (this.swingDeg() < CALM_DEG && this.droppedT <= 0) this.steal(); else this.game.hud.toast('TOO WILD', 'Wait until the swing falls under 20 degrees'); } });
      } else if (this.phase === 'patrol' && d < 8 && this.hoursOk()) {
        interact.offer({ id: 'hook-the-hook-start-truck', x: pos.x, y: 1, z: pos.z, r: 8, priority: 4, vehicleOk: true,
          label: 'Start tow hijack here', act: () => this.beginHijack() });
      }
    }
  }

  debug() {
    return { active: this.phase === 'hijack', visible: this.group.visible, phase: this.phase, stolen: this.stolen, drops: this.drops, swingDeg: this.swingDeg(), tow: !!this.tow || !!this.fallback, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.cleanupTow();
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.beam?.remove(); this.beam = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.craneTex?.dispose(); this.craneTex = null;
    delete (this.game as any).hookTheHook;
  }
}
