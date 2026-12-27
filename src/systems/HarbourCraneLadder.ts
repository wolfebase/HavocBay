import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -632, CZ = -340;
const NEAR = 300;
const LEG_H = 13;
const RUNG_Y = 2; // rungs at 2, 4, 6, 8, 10, 12
const RUNG_COUNT = 6;
const CLIMB_TIME = 120;
const HOOK_PERIOD = 12;
const HOOK_LOW_Y = 4.6;
const LADDER_X = CX + 1.6, LADDER_Z = CZ;
const HOOK_X = CX + 9;
const ATTACH_Y = 12.6;
const _v = new THREE.Vector3();
const _c = new THREE.Color();

export class HarbourCraneLadder implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private hook = new THREE.Group();
  private cable!: THREE.Mesh;
  private lampMat = mats.unique({ color: 0x332200, emissive: 0xffaa33, emissiveIntensity: 1 });
  private ring: InstHandle;
  private climber: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private time = 0;
  private climbing = false;
  private rungs = 0;
  private left = 0;
  private hookY = 8;
  private hookWasLow = false;
  private climberShown = -1;

  constructor(private game: Game) {
    (game as any).harbourCraneLadder = this;
    this.group.name = 'harbour-crane-ladder';
    game.gfx.scene.add(this.group);
    this.build();
    this.hook.add(this.buildHook());
    this.group.add(this.hook);
    const cgeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6).toNonIndexed();
    this.geos.push(cgeo);
    this.cable = new THREE.Mesh(cgeo, mats.std({ color: 0x1a1a1c, roughness: 0.6, metalness: 0.7 }));
    this.cable.matrixAutoUpdate = false;
    this.group.add(this.cable);
    this.ring = inst.add('ring', { x: LADDER_X, y: 0.06, z: LADDER_Z, scale: 3, color: 0x2fd8ff, owner: this.group });
    this.climber = inst.add('orb', { x: LADDER_X, y: 0.5, z: LADDER_Z, scale: 0.45, color: 0xffd23f, owner: this.group });
    this.climber.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.cancel(); });
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const count = (g.getAttribute('position') as THREE.BufferAttribute).count;
    const arr = new Float32Array(count * 3);
    _c.setHex(hex);
    for (let i = 0; i < count; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }
  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z); parts.push(this.tint(g, hex));
  }
  private cyl(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8, rx = 0, rz = 0) {
    const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
    if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
    g.translate(x, y, z); parts.push(this.tint(g, hex));
  }
  private merged(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private build() {
    const RUST = 0x8a4a2e, RUST_D = 0x5f3320, TEAL = 0x2a8a8a, TEAL_D = 0x1e5a5a,
      SODIUM = 0xd8b02a, DARK = 0x2a2c30, BLUE = 0x1e5a9a, WOOD = 0x8a6a42, CONC = 0x6d7278;
    const p: THREE.BufferGeometry[] = [];
    // base + crane leg (two posts, bracing, foot plates)
    this.box(p, 7, 0.3, 6, CX, 0.15, CZ, CONC);
    for (const sz of [-1.4, 1.4]) this.box(p, 0.9, LEG_H, 0.9, CX, LEG_H / 2, CZ + sz, RUST);
    this.box(p, 1.3, 0.6, 1.3, CX, 0.3, CZ - 1.4, RUST_D); this.box(p, 1.3, 0.6, 1.3, CX, 0.3, CZ + 1.4, RUST_D);
    for (let i = 0; i < 4; i++) {
      const y = 2.2 + i * 3.1;
      this.box(p, 0.3, 0.3, 3.1, CX, y, CZ, RUST_D, 0.6, 0, 0);
      this.box(p, 0.3, 0.3, 3.1, CX, y + 1.5, CZ, RUST_D, -0.6, 0, 0);
      this.box(p, 0.3, 0.3, 0.3, CX + 0.35, y + 0.8, CZ, TEAL_D);
    }
    // top beam, apex and jib east (over the ladder) + counterweight west
    this.box(p, 13, 0.9, 1.1, CX + 1, LEG_H + 0.4, CZ, RUST);
    this.box(p, 1.1, 3.4, 1.1, CX, LEG_H + 2.4, CZ, RUST);
    this.box(p, 2.2, 2.4, 2.6, CX - 5.2, LEG_H - 0.6, CZ, DARK);
    this.box(p, 0.5, 0.5, 0.5, HOOK_X, ATTACH_Y + 0.5, CZ, TEAL);
    // cargo ladder on the east face: rails + 6 teal rungs + cage hoops
    for (const off of [-0.8, 0.8]) this.box(p, 0.14, LEG_H - 1, 0.14, LADDER_X + off, (LEG_H - 1) / 2 + 0.5, LADDER_Z, SODIUM);
    for (let i = 0; i < RUNG_COUNT; i++) this.cyl(p, 0.06, 1.6, LADDER_X, RUNG_Y * (i + 1), LADDER_Z, TEAL, 6, 0, Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const y = 2.6 + i * 3;
      this.box(p, 1.7, 0.1, 0.1, LADDER_X, y, LADDER_Z + 0.55, RUST_D);
      this.box(p, 0.1, 0.1, 0.6, LADDER_X - 0.8, y, LADDER_Z + 0.28, RUST_D);
      this.box(p, 0.1, 0.1, 0.6, LADDER_X + 0.8, y, LADDER_Z + 0.28, RUST_D);
    }
    // weathered Docks-blue container on wooden blocks, west of the leg
    const bx = CX - 9.5, bz = CZ + 3.2;
    this.box(p, 6.1, 2.5, 2.4, bx, 1.45, bz, BLUE);
    for (let i = 0; i < 5; i++) this.box(p, 0.35, 2.55, 2.5, bx - 2.4 + i * 1.2, 1.45, bz, TEAL_D);
    this.box(p, 6.3, 0.18, 2.55, bx, 2.78, bz, DARK);
    this.box(p, 6.3, 0.3, 2.55, bx, 0.28, bz, BLUE);
    for (const dx of [-2.2, 0, 2.2]) { this.box(p, 1.2, 0.3, 2.2, bx + dx, 0.15, bz, WOOD); this.box(p, 0.3, 0.3, 2.2, bx + dx, 0.15, bz, RUST_D); }
    this.box(p, 0.8, 0.8, 0.8, bx + 2.2, 3.2, bz + 0.8, SODIUM);
    this.merged(p, this.group);
    // leg lamp (unique emissive, breathes)
    const lampGeo = new THREE.SphereGeometry(0.32, 10, 8).toNonIndexed();
    lampGeo.translate(CX + 0.8, 9, CZ + 1.9);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
    // at most 6 PropKit props
    props.add(this.group, 'neon', { x: CX + 2.6, y: 4.2, z: CZ - 3.2, rotY: Math.PI / 2, text: 'LADDER', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: CX + 5.5, z: CZ + 5.5 });
    props.add(this.group, 'floodlight', { x: CX - 3.5, z: CZ - 6.5, rotY: 0.8 });
    props.add(this.group, 'crates', { x: CX + 6.5, z: CZ - 4.5, rotY: 0.3 });
    props.add(this.group, 'sign', { x: CX + 3.6, z: CZ + 5.8, rotY: -0.5, text: 'LOW HOOK', color: 0xd8b02a });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ - 6.5, rotY: Math.PI / 2 });
  }

  private buildHook(): THREE.Object3D {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const rust = mats.std({ color: 0x8a4a2e, roughness: 0.6, metalness: 0.55 });
    this.box(parts, 0.55, 0.55, 0.55, 0, 0, 0, 0); // colour unused: hook uses rust material below
    const geo = mergeGeometries(parts, false); parts.forEach((x) => x.dispose());
    if (geo) { this.geos.push(geo); const m = new THREE.Mesh(geo, rust); m.matrixAutoUpdate = false; m.updateMatrix(); g.add(m); }
    const jawGeo = new THREE.CylinderGeometry(0.28, 0.28, 1.1, 8).toNonIndexed();
    jawGeo.translate(0, -0.7, 0); this.geos.push(jawGeo);
    const jaw = new THREE.Mesh(jawGeo, rust); jaw.matrixAutoUpdate = false; jaw.updateMatrix(); g.add(jaw);
    return g;
  }

  busy(): boolean { return this.climbing; }
  debug() {
    return { active: this.climbing, visible: this.group.visible, climbing: this.climbing, rungs: this.rungs, hookY: Math.round(this.hookY * 10) / 10, hookLow: this.hookY < HOOK_LOW_Y, left: Math.ceil(this.left) };
  }

  private sound(name: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, 4, CZ) });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private startClimb() {
    if (this.climbing || this.game.player.vehicle) return;
    this.climbing = true; this.rungs = 0; this.left = CLIMB_TIME;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-crane-ladder', text: 'Low Hook Climb' });
    this.game.hud.toast('LOW HOOK CLIMB', 'Climb on the drop - wait for the hook to hang low');
    this.sound('bong_001.ogg', 0.6);
  }
  private climbRung() {
    if (!this.climbing || this.rungs >= RUNG_COUNT) return;
    const low = this.hookY < HOOK_LOW_Y;
    this.rungs++;
    if (low) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'low hook rung' });
      this.game.hud.toast('RUNG', `+${PAY.petty} dollars - hook was low`);
      this.sound('confirmation_001.ogg', 0.5);
    } else {
      this.game.hud.toast('RUNG', 'Hook was high - that one cost you time');
      this.sound('click_003.ogg', 0.4);
    }
    if (this.rungs >= RUNG_COUNT) {
      this.climbing = false; this.left = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harbour crane ladder climb' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-crane-ladder' });
      this.game.hud.toast('CLIMB BANKED', `+${PAY.job} dollars`);
      this.sound('bong_001.ogg', 0.7);
    }
  }
  private cancel() {
    if (!this.climbing) return;
    this.climbing = false; this.rungs = 0; this.left = 0;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'harbour-crane-ladder' });
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.time += d;
    // hook rises and falls on a 12 s cycle; low (y < 4.6) for about 3.3 s each drop
    this.hookY = 7.6 - 4.6 * Math.cos((this.time / HOOK_PERIOD) * Math.PI * 2);
    this.hook.position.set(HOOK_X, this.hookY, CZ);
    const len = Math.max(0.2, ATTACH_Y - this.hookY);
    this.cable.position.set(HOOK_X, (ATTACH_Y + this.hookY) / 2, CZ);
    this.cable.scale.set(1, len, 1);
    this.cable.updateMatrix();
    const low = this.hookY < HOOK_LOW_Y;
    if (low !== this.hookWasLow) {
      this.hookWasLow = low;
      this.ring.setColor(low ? 0x7dff5a : 0x2fd8ff);
      if (this.climbing) this.sound('drop_002.ogg', 0.35);
    }
    this.lampMat.emissiveIntensity = low ? 2.2 + Math.sin(this.time * 6) * 0.5 : 1.1 + Math.sin(this.time * 2.2) * 0.7;

    if (this.climbing) {
      this.left -= d;
      if (this.left <= 0) { this.cancel(); this.game.hud.toast('TIME UP', 'The crane kept the shift'); }
    }
    const shown = this.climbing ? this.rungs : -1;
    if (shown !== this.climberShown) {
      this.climberShown = shown;
      if (this.climbing) this.climber.set(LADDER_X, 0.5 + this.rungs * RUNG_Y, LADDER_Z);
      this.climber.setVisible(this.climbing);
    }
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead) {
      const nearLadder = (p.x - LADDER_X) ** 2 + (p.z - LADDER_Z) ** 2 < 36;
      if (!this.climbing && nearLadder) {
        (this.game as any).interact?.offer({ id: 'harbour-crane-ladder', x: LADDER_X, y: 1, z: LADDER_Z, r: 6, priority: 5, label: `Start Low Hook Climb - ${PAY.job} dollars`, act: () => this.startClimb() });
      } else if (this.climbing && nearLadder) {
        (this.game as any).interact?.offer({
          id: 'harbour-crane-ladder-rung', x: LADDER_X, y: 1, z: LADDER_Z, r: 4, priority: 6,
          hold: low ? 1 : 10,
          label: low ? `Climb rung ${this.rungs + 1}/${RUNG_COUNT} - hold - hook LOW +${PAY.petty}` : `Climb rung ${this.rungs + 1}/${RUNG_COUNT} - hook HIGH - hold 10s or wait for the drop`,
          act: () => this.climbRung(),
        });
        (this.game as any).interact?.offer({ id: 'harbour-crane-ladder-down', x: LADDER_X, y: 1, z: LADDER_Z, r: 4, priority: 4, label: 'Leave climb', act: () => this.cancel() });
      }
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.climbing ? `LOW HOOK CLIMB ${this.rungs}/${RUNG_COUNT} - ${Math.ceil(this.left)}s - hook ${low ? 'LOW - CLIMB!' : 'HIGH - WAIT'}` : '');
  }

  dispose() {
    this.disposed = true;
    this.climbing = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove(); this.climber.remove();
    this.hud?.remove();
    delete (this.game as any).harbourCraneLadder;
  }
}
