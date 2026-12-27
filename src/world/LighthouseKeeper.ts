/**
 * S594 — Harbour Lighthouse Keeper: keep the ships honest.
 * Over the existing harbour only (the RoomLighthouse tower at -154,1936 is
 * never rebuilt; the keeper's post sits on the breakwater crest (262, 812)).
 * Take the post for a 4-minute shift: swing the single rotating beam onto
 * 6 passing ships in order and hold 2 s to signal each. The beam shines
 * only from 19:00 to 06:00.
 * 6 signalled pays PAY.gig; a ship that sails past un-signalled costs one.
 * Perf: one cone mesh, one ship mesh, one blip, one ring; beam rotation is
 * skipped when the camera is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 262, CZ = 812;           // keeper's post, crest of the breakwater
const SHIFT_TIME = 240, TOTAL = 6, HOLD = 2;
const NEAR = 600, AT_POST = 8, LOCK_TOL = 0.14, BEAM_RANGE = 88;
const ROT_SPEED = 1.5;              // rad/s of beam swing (A/D or arrows)

interface Lane { bearing: number; offset: number; speed: number; name: string }
const LANES: Lane[] = [
  { bearing: 0.85, offset: 38, speed: 13, name: 'TIDE RUNNER' },
  { bearing: -0.55, offset: -46, speed: 15, name: 'SALT PINE' },
  { bearing: 1.25, offset: 30, speed: 14, name: 'GULL WING' },
  { bearing: -1.15, offset: -42, speed: 16, name: 'HARBOUR LIGHT' },
  { bearing: 0.35, offset: 52, speed: 13, name: 'PELICAN STAR' },
  { bearing: -0.9, offset: -36, speed: 15, name: 'FORTUNA DAWN' },
];

function wrapAngle(a: number) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

export class LighthouseKeeper implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private beamPivot = new THREE.Group();
  private cone!: THREE.Mesh;
  private coneMat!: THREE.MeshBasicMaterial;
  private ship!: THREE.Mesh;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 2.3;

  private shift = false;
  private shiftT = 0;
  private idx = 0;                 // next ship, 0..TOTAL
  private signalled = 0;
  private missed = 0;
  private angle = 0;               // beam yaw; direction = (sin, cos)
  private lock = false;
  private lockShown = false;
  private shipActive = false;
  private shipT = 0;
  private spawnDelay = 0;
  private sx = 0;
  private sz = 0;
  private svx = 0;
  private svz = 0;

  constructor(private game: Game) {
    (game as any).lighthouseKeeper = this;
    this.group.name = 'lighthouse-keeper';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y) && y > 0.4) this.gy = y; } catch { /* breakwater crest fallback */ }
    this.buildPost();
    this.buildBeam();
    this.buildShip();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 1.5, z: CZ, scale: 6, color: 0x7fe8ff, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.shift) this.endShift(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'keeper', name: 'LIGHTHOUSE', glyph: 'L', bg: '#1d3350',
      rows: () => [
        { t: 'Harbour Lighthouse', s: this.shift ? `Shift running - ${this.signalled}/${TOTAL} signalled` : 'Keeper post on the breakwater - beam 19:00-06:00', c: '#ffc95a' },
        { t: 'Take the keeper post', s: `${TOTAL} ships - ${PAY.gig} dollars`, act: () => { if (!this.shift) this.startShift(); } },
      ],
    });
  }

  debug() {
    return { active: this.shift, visible: this.visible, shift: this.shift ? 'on' : 'off',
      signalled: this.signalled, missed: this.missed, ship: this.idx, lock: this.lock,
      angle: +this.angle.toFixed(2), shiftLeft: Math.max(0, Math.ceil(this.shiftT)) };
  }

  busy() { return this.shift; }
  private beamHours() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 6; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 3, CZ) });
  }

  // ---- build -------------------------------------------------------------
  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  private merged(list: THREE.BufferGeometry[], name: string, parent: THREE.Object3D) {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    parent.add(mesh);
  }

  private buildPost() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); if (yaw) g.rotateY(yaw); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(9, 0.4, 9, CX, this.gy + 0.2, CZ, 0, 0x7d7a72);                       // platform
    for (const [dx, dz] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]] as const)
      box(0.35, 6.6, 0.35, CX + dx, this.gy + 3.7, CZ + dz, 0, 0xd8641e);    // lamp mast legs
    for (const y of [1.6, 3.4, 5.2]) {
      box(2.2, 0.28, 0.28, CX, this.gy + y, CZ - 0.9, 0, 0xb05018);
      box(2.2, 0.28, 0.28, CX, this.gy + y, CZ + 0.9, 0, 0xb05018);
      box(0.28, 0.28, 2.2, CX - 0.9, this.gy + y, CZ, 0, 0xb05018);
      box(0.28, 0.28, 2.2, CX + 0.9, this.gy + y, CZ, 0, 0xb05018);
    }
    box(1.6, 1.0, 1.6, CX, this.gy + 7.4, CZ, 0, 0x39424a);                  // lamp housing
    box(1.8, 0.3, 1.8, CX, this.gy + 8.05, CZ, 0, 0xc23b2a);                 // housing cap
    box(1.2, 1.1, 0.5, CX + 2.6, this.gy + 0.95, CZ + 1.5, 0.3, 0x2a4a72);   // signal panel
    box(0.2, 0.2, 0.2, CX + 2.6, this.gy + 1.6, CZ + 1.75, 0, 0x7dff9a);      // panel light
    props.add(this.group, 'bench', { x: CX - 3.0, y: this.gy + 0.4, z: CZ + 2.0, rotY: -0.2, scale: 1.6 / 1.8 });
    for (let i = -4; i <= 4; i += 2) box(0.18, 1.0, 0.18, CX + i, this.gy + 0.9, CZ - 4.2, 0, 0x39424a); // railing posts
    box(8.6, 0.14, 0.14, CX, this.gy + 1.45, CZ - 4.2, 0, 0x39424a);
    const cyl = new THREE.CylinderGeometry(0.55, 0.55, 1.2, 10);           // lamp globe housing
    cyl.translate(CX, this.gy + 7.4, CZ); p.push(this.tint(cyl, 0x9adfff).toNonIndexed());
    this.merged(p, 'lighthouse-keeper-post', this.group);
    this.beamPivot.position.set(CX, this.gy + 7.4, CZ);
    this.group.add(this.beamPivot);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), mats.basic({ color: 0xfff2b0 }));
    lamp.name = 'lighthouse-keeper-lamp'; lamp.castShadow = false;
    this.beamPivot.add(lamp);
  }

  private buildBeam() {
    // One cone: apex at the lamp, widening along +Z, 90 m long.
    const geo = new THREE.ConeGeometry(4.5, 90, 16, 1, true);
    geo.translate(0, -45, 0); geo.rotateX(-Math.PI / 2);
    this.coneMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.12,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.cone = new THREE.Mesh(geo, this.coneMat);
    this.cone.name = 'lighthouse-keeper-beam';
    this.cone.castShadow = false; this.cone.frustumCulled = false;
    this.beamPivot.add(this.cone);
  }

  private buildShip() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(3.6, 2.0, 11, 0, 1.0, 0, 0x2a4a72);        // hull
    box(3.2, 0.4, 10.4, 0, 2.2, 0, 0x8a6a42);      // deck
    box(2.6, 1.8, 3.0, 0, 3.3, -1.5, 0xe8dfc8);    // cabin
    box(1.2, 1.4, 1.2, 0, 3.1, 3.2, 0xc23b2a);     // funnel
    const mast = new THREE.CylinderGeometry(0.12, 0.12, 4.5, 6); mast.translate(0, 4.8, 1.0);
    p.push(this.tint(mast, 0x39424a).toNonIndexed());
    this.merged(p, 'lighthouse-keeper-ship', this.group);
    this.ship = this.group.getObjectByName('lighthouse-keeper-ship') as THREE.Mesh;
    this.ship.visible = false;
  }

  // ---- shift flow --------------------------------------------------------
  private startShip() {
    const l = LANES[this.idx];
    const dx = Math.sin(l.bearing), dz = Math.cos(l.bearing);
    const px = Math.cos(l.bearing), pz = -Math.sin(l.bearing);
    this.sx = CX - dx * 240 + px * l.offset;
    this.sz = CZ - dz * 240 + pz * l.offset;
    this.svx = dx * l.speed; this.svz = dz * l.speed;
    this.shipT = 0; this.shipActive = true;
    this.ship.rotation.y = l.bearing;
    this.ship.visible = true;
    this.game.hud.toast(`SHIP ${this.idx + 1}/${TOTAL}`, `${l.name} inbound - swing the beam onto her`, 3);
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
  }

  private resolveShip(signalledShip: boolean) {
    const l = LANES[this.idx];
    if (signalledShip) {
      this.signalled++;
      this.game.hud.toast('SIGNALLED', `${l.name} - ${this.signalled}/${TOTAL} signalled`, 3);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    } else {
      this.missed++;
      this.game.hud.toast('SHIP LOST', `${l.name} sailed past un-signalled - one gone`, 3);
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
    }
    this.shipActive = false; this.ship.visible = false; this.ring.setVisible(false);
    this.idx++; this.spawnDelay = 2.5;
    if (this.idx >= TOTAL) this.endShift();
  }

  private startShift() {
    this.shift = true; this.shiftT = SHIFT_TIME; this.idx = 0;
    this.signalled = 0; this.missed = 0; this.shipActive = false; this.spawnDelay = 0.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'lighthouse-keeper', text: 'Signal 6 passing ships' });
    this.game.hud.toast('KEEPER SHIFT', `6 ships - ${Math.round(SHIFT_TIME / 60)} minutes - swing the beam, hold to signal`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private endShift() {
    if (!this.shift) return;
    this.shift = false; this.shipActive = false; this.ship.visible = false; this.ring.setVisible(false);
    this.setHud('');
    if (this.signalled >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lighthouse keeper shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lighthouse-keeper' });
      this.game.hud.toast('SHIFT COMPLETE', `All ${TOTAL} ships signalled - +${PAY.gig} dollars`, 5);
    } else if (this.signalled > 0) {
      const pay = this.signalled * 40;
      this.game.bus.emit('cash', { amount: pay, reason: 'lighthouse keeper partial shift' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-keeper' });
      this.game.hud.toast('SHIFT OVER', `${this.signalled}/${TOTAL} signalled - +${pay} dollars`, 4);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-keeper' });
      this.game.hud.toast('SHIFT OVER', 'No ships signalled - no pay this shift', 4);
    }
  }

  // ---- per frame ---------------------------------------------------------
  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); this.lock = false; return; }

    const p = this.game.player;
    const atPost = !p.vehicle && !this.game.dead &&
      Math.hypot(p.position.x - CX, p.position.z - CZ) < AT_POST;

    if (!this.shift) {
      this.angle += dt * 0.25; // idle sweep, no player input needed
      this.cone.visible = this.beamHours();
      this.coneMat.opacity = 0.08 + this.game.gfx.night * 0.12;
      if (atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-keeper-start', x: CX, y: this.gy, z: CZ, r: 6, priority: 4,
        label: `Take the keeper's post - 6 ships - ${PAY.gig} dollars`,
        act: () => this.startShift(),
      });
      this.setHud(`HARBOUR LIGHTHOUSE - keeper's post on the breakwater - ${PAY.gig} dollars a full shift`);
      this.beamPivot.rotation.y = this.angle;
      return;
    }

    this.shiftT -= dt;
    if (this.shiftT <= 0 || this.game.dead || p.vehicle ||
        Math.hypot(p.position.x - CX, p.position.z - CZ) > 140) { this.endShift(); return; }
    this.cone.visible = true;

    // Beam swing: A/D or arrows (phone stick feeds the same keys).
    const swing = (this.game.input.down('KeyA') || this.game.input.down('ArrowLeft') ? -1 : 0) +
      (this.game.input.down('KeyD') || this.game.input.down('ArrowRight') ? 1 : 0);
    if (swing !== 0) this.angle += swing * ROT_SPEED * dt;
    this.beamPivot.rotation.y = this.angle;

    if (!this.shipActive) {
      this.lock = false;
      this.coneMat.opacity = 0.22;
      if (this.lockShown) { this.lockShown = false; this.coneMat.color.setHex(0xffe9a0); }
      this.spawnDelay -= dt;
      if (this.spawnDelay <= 0 && this.idx < TOTAL) this.startShip();
      this.setHud(`SHIFT ${Math.ceil(this.shiftT)}s - next ship incoming - signalled ${this.signalled} - missed ${this.missed}`);
    } else {
      this.shipT += dt;
      this.sx += this.svx * dt; this.sz += this.svz * dt;
      this.ship.position.set(this.sx, 0, this.sz);
      const dist = Math.hypot(this.sx - CX, this.sz - CZ);
      const bearing = Math.atan2(this.sx - CX, this.sz - CZ);
      this.lock = dist < BEAM_RANGE && Math.abs(wrapAngle(bearing - this.angle)) < LOCK_TOL;
      // one blip + one ring, only for the live ship
      this.blip.x = this.sx; this.blip.z = this.sz;
      this.game.frameBlips.push(this.blip);
      this.ring.set(this.sx, this.gy + 1.5, this.sz, 6 + Math.sin(this.game.time * 5) * 0.6);
      this.ring.setColor(this.lock ? 0x3cdc5a : 0x7fe8ff);
      this.ring.setVisible(true);
      this.coneMat.opacity = this.lock ? 0.3 : 0.22;
      if (this.lock !== this.lockShown) {
        this.lockShown = this.lock;
        this.coneMat.color.setHex(this.lock ? 0x7dff9a : 0xffe9a0);
      }
      if (this.lock && atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-keeper-signal', x: CX, y: this.gy, z: CZ, r: 6, priority: 5, hold: HOLD,
        label: `Hold to signal ${LANES[this.idx].name} - ${this.signalled + 1}/${TOTAL}`,
        act: () => this.resolveShip(true),
      });
      this.setHud(`SHIFT ${Math.ceil(this.shiftT)}s - SHIP ${this.idx + 1}/${TOTAL} ${LANES[this.idx].name} - signalled ${this.signalled} - missed ${this.missed} - ${this.lock ? 'LOCKED - hold to signal' : 'swing the beam onto the ship (A/D)'}`);
      if (dist > 115 || this.shipT > 40) this.resolveShip(false);
    }
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.coneMat?.dispose();
    delete (this.game as any).lighthouseKeeper;
  }
}
