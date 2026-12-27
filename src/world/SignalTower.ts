/**
 * Signal Tower - the Palm Flats signal rebuild (S3599).
 * A stucco foot with a coral beacon mast on the east block edge off street
 * x = 492 (BX 508, CZ 41, ground y 0), sand, coral and turquoise. The beacon
 * is the code: it flashes SHORT and LONG. The Flash Answer - one offer at the
 * log desk for PAY.petty starts a 120-second watch; hold 1 s to flash back
 * only while a matching flash burns. Each match pays PAY.petty, a wrong flash
 * costs 10 s, 6 matches pay PAY.job and a clean watch clears 25 heat.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 533, CZ = 41; // block centre from the brief (anchor/debug reference)
const BX = 508, BZ = 41; // the foot itself: free ground 16 m off street x = 492
const NEAR = 300;
const DESK = { x: BX + 3.4, z: BZ + 3.6 };
const WATCH_S = 120, NEED = 6, WRONG_S = 10;
const SAND = 0xe8d9b0, STUCCO = 0xf3e6c8, STUCCO2 = 0xe2d2ae, CORAL = 0xff6b5e,
  CORAL_D = 0xd84a3c, TEAL = 0x22c3b8, BRASS = 0xc9a227, DARK = 0x3a3f45, STEEL = 0x8a9098;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); return tint(flat(g), hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class SignalTower implements System {
  static anchor = { x: BX, z: BZ, r: 35 };
  private group = new THREE.Group();
  private disposed = false;
  private ring: InstHandle | null = null;
  private beaconMat = mats.unique({ color: 0x33100c, emissive: 0xff5544, emissiveIntensity: 0.15, roughness: 0.4 });
  private beacon!: THREE.Mesh;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private beaconGeo: THREE.BufferGeometry | null = null;
  private cols: RAPIER.Collider[] = [];
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private signaller: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BX, z: BZ, color: '#ff6b5e', size: 8 };
  private watching = false;
  private timeLeft = 0;
  private answers = 0;
  private wrongs = 0;
  private required: 'short' | 'long' = 'short';
  private flashState: 'off' | 'short' | 'long' = 'off';
  private flashT = 0; // time left in the current flash (burst + answer window)
  private gapT = 1.2; // time until the next flash
  private burst = 0.35; // bright part of the current flash
  private soundPos = new THREE.Vector3(BX, 7, BZ);

  constructor(private game: Game) {
    (game as any).signalTower = this;
    this.group.name = 'signal-tower';
    this.build();
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.ring = inst.add('ring', { x: BX, y: 0.08, z: BZ, scale: 1.5, color: CORAL, owner: this.group });
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(499, 0.9, 34), Math.PI / 2, TEAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    try {
      this.signaller = new CharacterModel(MODELS.man);
      this.signaller.applyLook(randomLook('worker', false, () => 0.31));
      this.signaller.object.position.set(BX + 4.6, 0, BZ + 1.8);
      this.signaller.object.rotation.y = -Math.PI / 2;
      this.signaller.whenReady.then(() => this.signaller?.play('idle', 0)).catch(() => {});
      this.group.add(this.signaller.object);
    } catch { this.signaller = null; }
  }

  private build() {
    const p: THREE.BufferGeometry[] = [];
    // sand apron
    p.push(box(14, 0.25, 12, BX, 0.12, BZ, SAND));
    // stucco foot: plinth, two tiers, coral trim, turquoise door and windows
    p.push(box(5.4, 0.5, 5.4, BX, 0.25, BZ, DARK));
    p.push(box(5, 2.2, 5, BX, 1.35, BZ, STUCCO));
    p.push(box(5.4, 0.3, 5.4, BX, 2.6, BZ, CORAL));
    p.push(box(4.1, 3.2, 4.1, BX, 4.3, BZ, STUCCO2));
    p.push(box(4.5, 0.3, 4.5, BX, 6.05, BZ, CORAL_D));
    p.push(box(1.1, 2.1, 0.14, BX - 1.1, 1.35, BZ - 2.56, TEAL));
    p.push(box(1.2, 1.1, 0.14, BX + 1.05, 1.75, BZ - 2.56, 0x9fd4e8));
    p.push(box(1.2, 1.1, 0.14, BX - 2.11, 4.5, BZ + 0.6, 0x9fd4e8));
    p.push(box(1.2, 1.1, 0.14, BX + 2.11, 4.5, BZ - 0.6, 0x9fd4e8));
    // coral beacon mast on the roof: tapering legs, braces, platform
    const baseY = 6.2, topY = 17.5;
    for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      for (let y = baseY; y < topY - 2; y += 2.8) {
        const w0 = 1.1 + (0.3 - 1.1) * ((y - baseY) / (topY - baseY));
        const w1 = 1.1 + (0.3 - 1.1) * ((y + 2.8 - baseY) / (topY - baseY));
        p.push(beam(BX + sx * w0, y, BZ + sz * w0, BX + sx * w1, y + 2.8, BZ + sz * w1, 0.09, CORAL));
        p.push(beam(BX + sx * w0, y, BZ + sz * w0, BX - sx * w1, y + 2.8, BZ - sz * w1, 0.06, CORAL_D));
      }
    }
    p.push(box(1.8, 0.25, 1.8, BX, topY, BZ, DARK));
    p.push(cyl(0.22, 0.3, 1.1, BX, topY + 0.9, BZ, BRASS, 10));
    p.push(cyl(0.45, 0.45, 0.18, BX, topY + 0.45, BZ, STEEL, 10));
    const geo = mergeGeometries(p);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'signal-tower-foot';
    this.group.add(mesh);
    // beacon lamp: the one moving thing, one unique emissive material
    this.beaconGeo = new THREE.SphereGeometry(0.42, 12, 10);
    this.beacon = new THREE.Mesh(this.beaconGeo, this.beaconMat);
    this.beacon.position.set(BX, topY + 1.85, BZ);
    this.beacon.name = 'signal-tower-beacon';
    this.group.add(this.beacon);
    // PropKit dressing: 5 props, all off the lanes (road x = 492 spans 483-501)
    props.add(this.group, 'neon', { x: BX - 2.6, y: 4.6, z: BZ, rotY: -Math.PI / 2, text: 'SIGNAL', color: CORAL });
    props.add(this.group, 'desk', { x: DESK.x, y: 0, z: DESK.z, rotY: -Math.PI / 2, text: 'LOG' });
    props.add(this.group, 'lamp', { x: BX - 2, y: 0, z: BZ + 6 });
    props.add(this.group, 'floodlight', { x: BX + 6, y: 0, z: BZ - 5.4, rotY: Math.PI });
    props.add(this.group, 'cones', { x: 503, y: 0, z: BZ, rotY: Math.PI / 2 });
    try {
      this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(2.5, 3, 2.5).setTranslation(BX, 3, BZ).setFriction(0.9)));
    } catch { /* no collider */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private beep(ok: boolean) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${ok ? 'confirmation_001' : 'error_004'}.ogg`, { volume: 0.5, position: this.soundPos }); } catch { /* no audio */ }
  }
  private nextRequired() { this.required = Math.random() < 0.5 ? 'short' : 'long'; }

  private startWatch() {
    if (this.watching || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'signal flash watch')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to take the watch`);
      return;
    }
    this.watching = true; this.timeLeft = WATCH_S; this.answers = 0; this.wrongs = 0;
    this.nextRequired(); this.flashState = 'off'; this.flashT = 0; this.gapT = 0.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'signal-flash-watch', text: 'Flash back on the beacon code' });
    this.game.hud.toast('FLASH WATCH', `${WATCH_S} seconds - answer the ${this.required.toUpperCase()} flash at the desk`);
    this.beep(true);
  }

  private answer() {
    if (!this.watching || this.disposed) return;
    if (this.flashState !== 'off') {
      this.answers++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'signal flash answer' });
      this.game.hud.toast(`FLASH ANSWERED`, `${this.required.toUpperCase()} - ${this.answers} of ${NEED} - +${PAY.petty} dollars`);
      this.beep(true);
      this.flashState = 'off'; this.flashT = 0; this.gapT = 0.7;
      if (this.answers >= NEED) { this.endWatch(true); return; }
      this.nextRequired();
    } else {
      this.wrongs++;
      this.timeLeft -= WRONG_S;
      this.game.shake = Math.max(this.game.shake, 0.02);
      this.game.hud.toast('WRONG FLASH', 'No flash burning - 10 seconds lost');
      this.beep(false);
      if (this.timeLeft <= 0) this.endWatch(false);
    }
  }

  private endWatch(done: boolean) {
    if (!this.watching) return;
    this.watching = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'signal-flash-watch' });
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'signal flash watch' });
      if (this.wrongs === 0) {
        this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
        this.game.hud.toast('WATCH BANKED', `6 answers - +${PAY.job} dollars, 25 heat cleared`);
      } else {
        this.game.hud.toast('WATCH BANKED', `6 answers - +${PAY.job} dollars, wrong flashes spoiled the clean watch`);
      }
    } else {
      this.game.hud.toast('WATCH OVER', `${this.answers} of ${NEED} answers - no bonus`);
    }
    this.setHud('');
  }

  stop() { this.endWatch(false); }

  private stepBeacon(d: number) {
    if (this.flashState === 'off') {
      this.gapT -= d;
      if (this.gapT <= 0) {
        this.flashState = this.required;
        this.burst = this.required === 'short' ? 0.35 : 1.1;
        this.flashT = this.burst + 1.8;
        if (!this.watching) this.nextRequired(); // at rest the code keeps changing on its own
      }
    } else {
      this.flashT -= d;
      if (this.flashT <= 0) { this.flashState = 'off'; this.gapT = 0.9 + Math.random() * 0.8; if (!this.watching) this.nextRequired(); }
    }
    const on = this.flashState !== 'off';
    const inBurst = on && this.flashT > 1.8;
    const target = inBurst ? 3.2 : on ? 1.1 : 0.15;
    if (Math.abs(this.beaconMat.emissiveIntensity - target) > 0.01) this.beaconMat.emissiveIntensity = target;
    const s = inBurst ? 1.35 : on ? 1.1 : 1;
    if (Math.abs(this.beacon.scale.x - s) > 0.01) this.beacon.scale.setScalar(s);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - BX, dz = cam.z - BZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.stepBeacon(d);
    if (this.signaller && dx * dx + dz * dz < 120 * 120) this.signaller.update(d);
    if (this.watching) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endWatch(false); return; }
      this.setHud(`FLASH WATCH ${this.answers}/${NEED} - ${Math.ceil(this.timeLeft)}s - CODE ${this.required.toUpperCase()}${this.flashState === 'off' ? ' - WAIT FOR FLASH' : ' - FLASH BACK NOW'}`);
      if ((this.game as any).interact && !this.game.player.vehicle && !this.game.dead &&
        (this.game.player.position.x - DESK.x) ** 2 + (this.game.player.position.z - DESK.z) ** 2 < 20) {
        (this.game as any).interact.offer({
          id: 'signal-flash-answer', x: DESK.x, y: 1, z: DESK.z, r: 4.5, priority: 5, hold: 1,
          label: `Flash back - ${this.required.toUpperCase()} code, ${this.answers}/${NEED}`,
          act: () => this.answer(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    const p = this.game.player.position;
    const nearDesk = !this.game.player.vehicle && !this.game.dead && (p.x - DESK.x) ** 2 + (p.z - DESK.z) ** 2 < 20;
    if (nearDesk && (this.game as any).interact) {
      (this.game as any).interact.offer({
        id: 'signal-flash-watch', x: DESK.x, y: 1, z: DESK.z, r: 4.5, priority: 4,
        label: `Take the flash watch - ${PAY.petty} dollars, ${NEED} answers pays ${PAY.job}`,
        act: () => this.startWatch(),
      });
      this.setHud(`SIGNAL - take the flash watch, ${PAY.petty} dollars`);
    } else this.setHud('');
    if (dx * dx + dz * dz < 80 * 80) this.game.frameBlips.push(this.blip);
  }

  busy() { return this.watching; }

  debug() {
    return { active: this.watching, visible: this.group.visible, answers: this.answers, wrongs: this.wrongs,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), flash: this.flashState, code: this.required, cx: CX, cz: CZ };
  }

  dispose() {
    this.disposed = true;
    this.watching = false;
    if (this.car && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose(); this.mergedGeo = null;
    this.beaconGeo?.dispose(); this.beaconGeo = null;
    this.beaconMat.dispose();
    delete (this.game as any).signalTower;
  }
}
