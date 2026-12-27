/**
 * S3552 - Harbour Crane Shift: the load is the clock.
 * Dark-yellow weathered crane on the east strip (-517, 130). The hanging
 * crate swings on its cable and only hangs level in short windows.
 * One offer starts a 120-second shift (PAY.petty). Hold 1 s at the rack to
 * settle a crate: on level it pays PAY.petty, swinging costs 10 s.
 * Six settles bank PAY.job. At rest only the SHIFT neon + one ring
 * (1.5 m radius, 3 m across) at (-517, 130); the crane, rack, crate and
 * dressing appear only mid-shift, and are hidden again when it ends.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = 130;
const NEAR = 300;
const SHIFT = 120, TOTAL = 6, PENALTY = 10;
const JIB_H = 13.5, CABLE = 9.5;
const HZ = CZ + 4; // rack / crate line
const YELLOW = 0xd9a419, DARK_YELLOW = 0x9c7210, RUST = 0x8a4a2a, STEEL = 0x39424a, TEAL = 0x2fb8a6, DARK = 0x222222;
const LEVEL = 0.22; // radians: inside this the load counts as level
const AMP = 0.42, OMEGA = Math.PI * 2 / 6.5; // slow pendulum: level windows last ~1.2 s

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class HarbourCraneShift implements System {
  static anchor = { x: CX, z: CZ, r: 35 };
  private group = new THREE.Group();
  private front = new THREE.Group(); // at rest: neon CRANE + ring only
  private run = new THREE.Group(); // crane, swinging crate, rack, props: shifts only
  private staticMat = mats.std({ color: 0xffffff, vertexColors: true });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffb340, emissiveIntensity: 1.2 }); // sodium yard lamp, breathes
  private pivot = new THREE.Group(); // cable + hanging crate swing from here
  private crateMesh!: THREE.Mesh;
  private slots: InstHandle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb340', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private timeLeft = 0;
  private settled = 0;
  private cooldown = 0;
  private shifts = 0;
  private swingT = 0;
  private theta = 0;
  private wasLevel = false;

  constructor(private game: Game) {
    (game as any).harbourCraneShift = this;
    this.group.name = 'harbour-crane-shift';
    this.group.userData.noBatch = true;
    this.group.add(this.front);
    this.group.add(this.run);
    this.run.visible = false;
    game.gfx.scene.add(this.group);
    props.add(this.front, 'neon', { x: CX, y: 4.2, z: CZ + 1.2, text: 'SHIFT', color: 0xffb340 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb340, owner: this.front });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'You went down mid-shift'); });
  }

  private play(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      tint(g, hex); g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      const ng = g.toNonIndexed(); g.dispose(); parts.push(ng);
    };
    // tower legs + lattice braces
    for (const [dx, dz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]] as const)
      part(new THREE.BoxGeometry(0.6, JIB_H, 0.6), YELLOW, CX + dx, JIB_H / 2, CZ + dz);
    for (let y = 2.4; y < JIB_H; y += 2.7) {
      part(new THREE.BoxGeometry(3.5, 0.3, 0.3), RUST, CX, y, CZ - 1.5);
      part(new THREE.BoxGeometry(3.5, 0.3, 0.3), DARK_YELLOW, CX, y, CZ + 1.5);
      part(new THREE.BoxGeometry(0.3, 0.3, 3.5), STEEL, CX - 1.5, y, CZ);
      part(new THREE.BoxGeometry(0.3, 0.3, 3.5), STEEL, CX + 1.5, y, CZ);
    }
    part(new THREE.BoxGeometry(4.6, 0.5, 4.6), STEEL, CX, 0.45, CZ); // foot
    part(new THREE.BoxGeometry(2.4, 1.7, 2.4), RUST, CX + 3, 1.05, CZ + 3); // yard box
    // cab + apex
    part(new THREE.BoxGeometry(2.3, 2.1, 2.3), DARK_YELLOW, CX, JIB_H + 1.05, CZ);
    part(new THREE.BoxGeometry(2.1, 0.9, 0.15), TEAL, CX, JIB_H + 1.1, CZ + 1.17); // cab window
    part(new THREE.BoxGeometry(0.35, 3.4, 0.35), YELLOW, CX, JIB_H + 2.3, CZ);
    // jib east-west over the rack, chords + diagonals
    for (const dy of [-0.55, 0.55]) part(new THREE.BoxGeometry(30, 0.35, 0.35), YELLOW, CX, JIB_H + 1.4 + dy, HZ);
    for (let x = -14; x <= 14; x += 2.8) {
      part(new THREE.BoxGeometry(0.26, 1.5, 0.26), DARK_YELLOW, CX + x, JIB_H + 1.4, HZ);
      part(new THREE.BoxGeometry(2.8, 0.24, 0.24), RUST, CX + x + 1.4, JIB_H + 1.4, HZ, 0, 0, x % 5.6 < 2.8 ? 0.55 : -0.55);
    }
    part(new THREE.BoxGeometry(2.4, 1.5, 2.4), STEEL, CX - 15.5, JIB_H + 0.75, HZ); // counterweight
    part(new THREE.BoxGeometry(0.3, 0.3, 6.4), STEEL, CX - 1, JIB_H + 2.8, CZ + 2.4, -0.6); // backstay
    part(new THREE.BoxGeometry(1.2, 0.5, 1.2), TEAL, CX, JIB_H + 1.4, HZ); // trolley block
    // low rack: two rails + 6 slot bases under the jib
    for (const dz of [-1.6, 1.6]) part(new THREE.BoxGeometry(22, 0.45, 0.4), DARK_YELLOW, CX, 0.35, HZ + dz);
    for (let i = 0; i < TOTAL; i++) {
      const sx = CX - 9 + i * 3.6;
      part(new THREE.BoxGeometry(2.6, 0.3, 3.2), i % 2 ? STEEL : RUST, sx, 0.15, HZ);
      part(new THREE.BoxGeometry(0.35, 0.8, 3.2), STEEL, sx - 1.4, 0.55, HZ);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.name = 'harbour-crane-static'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.run.add(mesh);
    }
    // swinging cable + crate, hanging from the trolley
    this.pivot.position.set(CX, JIB_H + 1.4, HZ);
    const cableGeo = tint(new THREE.BoxGeometry(0.14, CABLE, 0.14), DARK).toNonIndexed();
    this.myGeos.push(cableGeo);
    const cable = new THREE.Mesh(cableGeo, this.staticMat);
    cable.name = 'harbour-crane-cable'; cable.castShadow = false; cable.position.y = -CABLE / 2;
    this.pivot.add(cable);
    const crateGeo = tint(new THREE.BoxGeometry(1.7, 1.5, 1.7), 0xc98a2e).toNonIndexed();
    this.myGeos.push(crateGeo);
    this.crateMesh = new THREE.Mesh(crateGeo, this.staticMat);
    this.crateMesh.name = 'harbour-crane-crate'; this.crateMesh.castShadow = false;
    this.crateMesh.position.y = -CABLE - 0.75;
    this.pivot.add(this.crateMesh);
    const slingGeo = tint(new THREE.BoxGeometry(0.3, 0.5, 0.3), STEEL).toNonIndexed();
    this.myGeos.push(slingGeo);
    const sling = new THREE.Mesh(slingGeo, this.staticMat);
    sling.position.y = -CABLE + 0.25; sling.castShadow = false;
    this.pivot.add(sling);
    this.run.add(this.pivot);
    // settled-crate slots (hidden until settled), one instanced box each
    for (let i = 0; i < TOTAL; i++) {
      const h = inst.add('box', { x: CX - 9 + i * 3.6, y: 1.15, z: HZ, sx: 2.2, sy: 1.4, sz: 2.6, color: 0xd9a419, owner: this.run });
      h.setVisible(false); this.slots.push(h);
    }
    // sodium yard lamp head on the one unique emissive material
    const lampGeo = tint(new THREE.BoxGeometry(0.7, 0.35, 1.1), 0x554422).toNonIndexed();
    this.myGeos.push(lampGeo);
    const head = new THREE.Mesh(lampGeo, this.lampMat);
    head.name = 'harbour-crane-yard-lamp'; head.castShadow = false;
    head.position.set(CX - 13, 3.9, CZ - 6); this.run.add(head);
    // PropKit dress: 5 more (neon CRANE is in front) = 6 max
    props.add(this.run, 'lamp', { x: CX - 13, z: CZ - 6, color: 0xffb340 });
    props.add(this.run, 'floodlight', { x: CX + 13, z: CZ - 6, rotY: Math.PI, color: TEAL });
    props.add(this.run, 'crates', { x: CX - 8, z: CZ - 7, rotY: 0.3, color: 0xffb340 });
    props.add(this.run, 'sign', { x: CX, z: CZ + 6.5, rotY: Math.PI, text: 'SHIFT', color: 0xffb340 });
    props.add(this.run, 'cones', { x: CX + 11, z: CZ + 8, rotY: -0.4, color: 0xff8a2a });
  }

  start() { this.startShift(); }
  stop() { this.endShift(false); }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'harbour crane shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the shift`); return; }
    this.settled = 0; this.timeLeft = SHIFT; this.cooldown = 0;
    for (const h of this.slots) h.setVisible(false);
    this.active = true;
    this.run.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-crane-shift', text: `Level-settle 6 crates - pays ${PAY.job}` });
    this.game.hud.toast('CRANE SHIFT', `120 seconds - settle only while the crate hangs level - pays ${PAY.job} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private settle() {
    if (!this.active || this.cooldown > 0) return;
    this.cooldown = 1;
    if (Math.abs(this.theta) <= LEVEL) {
      this.settled++;
      this.slots[this.settled - 1]?.setVisible(true);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'harbour crane level settle' });
      this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      this.game.hud.toast(`CRATE ${this.settled}/${TOTAL} SETTLED`, `Level! +${PAY.petty} dollars`);
      if (this.settled >= TOTAL) this.finishShift(true);
    } else {
      this.timeLeft -= PENALTY;
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      this.game.hud.toast('SWINGING!', 'The load was not level - 10 seconds lost');
      if (this.timeLeft <= 0) this.endShift(false, 'Out of time - the shift ended');
    }
  }

  private finishShift(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.run.visible = false;
    this.ring.set(CX, 0.06, CZ, 1.5); this.ring.setColor(0xffb340);
    this.setHud('');
    if (ok) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harbour crane shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-crane-shift', text: `6 crates settled - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `All 6 settled level - +${PAY.job} dollars`, 5);
      this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-crane-shift', text: `${this.settled}/${TOTAL} crates settled` });
      this.game.hud.toast('SHIFT OVER', `${this.settled}/${TOTAL} settled - no bonus`, 4);
    }
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    if (why) this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-crane-shift', text: why });
    this.finishShift(false);
    if (why) this.game.hud.toast('SHIFT OVER', why, 4);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > NEAR && !this.active) {
      this.group.visible = false; this.visible = false;
      this.ring.setVisible(false); this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    this.run.visible = this.active;
    const d = Math.min(dt, 0.05);
    this.cooldown = Math.max(0, this.cooldown - d);
    // the swing: pendulum, always running when near so the load visibly levels
    this.swingT += d;
    this.theta = AMP * Math.sin(this.swingT * OMEGA);
    this.pivot.rotation.z = -this.theta;
    this.pivot.rotation.x = this.theta * 0.18;
    const level = Math.abs(this.theta) <= LEVEL;
    if (level !== this.wasLevel) {
      this.wasLevel = level;
      if (this.active) { this.ring.setColor(level ? 0x35e07a : 0xff8a2a); }
    }
    if (this.active) this.lampMat.emissiveIntensity = 1.25 + Math.sin(this.game.time * 2.2) * 0.35; // sodium breathes
    const p = this.game.player.position;
    const onFoot = !this.game.dead && !this.game.player.vehicle;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 1.5); this.ring.setColor(0xffb340); this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffb340'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (onFoot && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        (this.game as any).interact?.offer({
          id: 'harbour-crane-shift', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start crane shift - ${PAY.petty} dollars, settle 6 level, pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
        this.setHud('Crane shift: settle each crate only while it hangs level');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the shift ended'); return; }
    // ring tracks the load's ground projection
    this.ring.set(CX + Math.sin(this.theta) * CABLE, 0.06, HZ, 1.5);
    this.ring.setVisible(true);
    this.blip.x = CX; this.blip.z = HZ; this.blip.color = level ? '#35e07a' : '#ffb340'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    if (onFoot && this.cooldown <= 0 && Math.abs(p.x - CX) < 12 && Math.abs(p.z - HZ) < 4.5) {
      (this.game as any).interact?.offer({
        id: 'harbour-crane-settle', x: CX, y: 1, z: HZ, r: 4.5, priority: 6, hold: 1,
        label: level ? `Settle crate ${this.settled + 1} - LEVEL!` : `Settle crate ${this.settled + 1} - swinging, wait for level`,
        act: () => this.settle(),
      });
    }
    const m = Math.floor(this.timeLeft / 60), s = Math.floor(this.timeLeft % 60);
    this.setHud(`CRANE ${this.settled}/${TOTAL} settled - ${level ? 'LEVEL' : 'SWINGING'} - ${m}:${String(s).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, settled: this.settled, level: Math.abs(this.theta) <= LEVEL,
      theta: Math.round(this.theta * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)), shifts: this.shifts, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    for (const h of this.slots) { try { h.remove(); } catch { /* already gone */ } }
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).harbourCraneShift;
  }
}
