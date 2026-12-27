import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -232, CZ = 340;
const NEAR = 300;
const GOAL = 6, AUTO_EVERY = 360, CYCLE = 4.2;
const _crateColor = new THREE.Color();
const SLOTS: ReadonlyArray<readonly [number, number]> = [
  [-235.5, 339.2], [-233.8, 338.6], [-232.2, 339.4], [-230.6, 338.8], [-229.2, 339.3], [-234.2, 340.2],
];

function tinted(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateY(ry), g.rotateX(rx), g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class DowntownLobbySpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private crates: ReturnType<typeof inst.batch>;
  private geos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc36a, emissiveIntensity: 1.2 });
  private doorL = new THREE.Group();
  private doorR = new THREE.Group();
  private porter: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private catches = 0;
  private swingT = 0;
  private tickAcc = 0;
  private doorsWide = false;
  private swingUsed = false;
  private spawnAcc = 0;
  private slotUse: boolean[] = [false, false, false, false, false, false];
  private activeCrate: number[] = [];
  private autoAcc = 0;
  private lastAuto = -AUTO_EVERY;
  private ringWide = false;

  constructor(private game: Game) {
    (game as any).downtownLobbySpill = this;
    this.group.name = 'downtown-lobby-spill';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildDoors();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 3.4, rotY: Math.PI, text: 'SPILL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 2, z: CZ + 3.6, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX + 7, z: CZ + 3.6, rotY: Math.PI, color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2f8f, owner: this.group });
    this.crates = inst.batch('box', SLOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 0.75, 0.75) });
    this.hideCrates();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX + 3.4, 0, CZ + 1.8);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.porter = m;
    } catch { this.porter = null; }
    if ('sedan' in VEHICLE_SPECS) {
      try {
        const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 9, 0.9, CZ - 1.4), 0, 0x2a6fd8);
        v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.car = v;
      } catch { this.car = null; }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.catches = 0; this.swingT = 0; this.tickAcc = 0;
    this.spawnAcc = 0; this.doorsWide = false; this.swingUsed = false;
    this.timeLeft = 60 + Math.random() * 30;
    this.hideCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-lobby-spill', text: 'Catch crates only while the lobby doors swing wide' });
    this.game.hud.toast('LOBBY SPILL', 'Catch a crate only while the doors swing wide');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tinted(new THREE.BoxGeometry(16, 5.2, 0.35), 0x2b3138, CX, 2.6, CZ + 4.2));
    parts.push(tinted(new THREE.BoxGeometry(16.6, 0.5, 1.0), 0x8a6a3f, CX, 5.4, CZ + 3.9));
    parts.push(tinted(new THREE.BoxGeometry(16.6, 0.28, 1.15), 0x1c2026, CX, 0.14, CZ + 3.95));
    parts.push(tinted(new THREE.BoxGeometry(4.4, 4.1, 0.18), 0x6aa0c8, CX, 2.05, CZ + 4.02));
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      parts.push(tinted(new THREE.BoxGeometry(0.22, 4.4, 0.22), 0x9aa4ae, CX + i * 2.25, 2.2, CZ + 3.95));
      parts.push(tinted(new THREE.BoxGeometry(1.9, 3.9, 0.1), 0x5d8fb8, CX + i * 2.25, 1.95, CZ + 4.05));
    }
    parts.push(tinted(new THREE.BoxGeometry(3.0, 3.9, 0.12), 0xffd98a, CX, 1.95, CZ + 4.0));
    parts.push(tinted(new THREE.BoxGeometry(0.16, 4.6, 0.4), 0xc9a24a, CX - 1.3, 2.3, CZ + 3.9));
    parts.push(tinted(new THREE.BoxGeometry(0.16, 4.6, 0.4), 0xc9a24a, CX + 1.3, 2.3, CZ + 3.9));
    parts.push(tinted(new THREE.BoxGeometry(2.7, 0.18, 0.5), 0xc9a24a, CX, 4.05, CZ + 3.9));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lampGeo = new THREE.BoxGeometry(0.7, 0.22, 0.3); this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 4.35, CZ + 3.85); lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  private buildDoors() {
    const make = (sign: 1 | -1): THREE.BufferGeometry[] => {
      const p: THREE.BufferGeometry[] = [];
      p.push(tinted(new THREE.BoxGeometry(1.2, 3.6, 0.1), 0x33506b, sign * 0.6, 1.8, 0));
      p.push(tinted(new THREE.BoxGeometry(0.9, 3.0, 0.06), 0x8fc4e8, sign * 0.6, 1.9, -0.07));
      p.push(tinted(new THREE.BoxGeometry(1.24, 0.14, 0.14), 0xc9a24a, sign * 0.6, 0.3, 0));
      return p;
    };
    const mk = (sign: 1 | -1, pivot: THREE.Group) => {
      const parts = make(sign);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.3 }));
      mesh.castShadow = false;
      pivot.add(mesh);
      pivot.position.set(CX + sign * 1.2, 0, CZ + 3.85);
      this.group.add(pivot);
    };
    mk(1, this.doorL); mk(-1, this.doorR);
  }

  private hideCrates() {
    const m = new THREE.Matrix4();
    for (let i = 0; i < SLOTS.length; i++) {
      this.slotUse[i] = false;
      m.makeScale(0.001, 0.001, 0.001);
      this.crates.setMatrixAt(i, m);
    }
    this.crates.instanceMatrix.needsUpdate = true;
    this.activeCrate.length = 0;
  }

  private spillCrate() {
    for (let i = 0; i < SLOTS.length; i++) {
      if (this.slotUse[i]) continue;
      this.slotUse[i] = true; this.activeCrate.push(i);
      const m = new THREE.Matrix4().makeRotationY(i * 0.37);
      m.setPosition(SLOTS[i][0], 0.4, SLOTS[i][1]);
      this.crates.setMatrixAt(i, m);
      this.crates.setColorAt(i, _crateColor.setHex(i % 2 ? 0xc9a24a : 0x8a5a3a));
      this.crates.instanceMatrix.needsUpdate = true;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.35, position: new THREE.Vector3(SLOTS[i][0], 1, SLOTS[i][1]) });
      return;
    }
  }

  private catchOne() {
    const i = this.activeCrate.pop();
    if (i === undefined) return;
    this.slotUse[i] = false;
    this.crates.setMatrixAt(i, new THREE.Matrix4().makeScale(0.001, 0.001, 0.001));
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private openAmount(): number {
    const ph = ((this.swingT % CYCLE) + CYCLE) % CYCLE;
    if (ph < 1) return ph;
    if (ph < 2.4) return 1;
    if (ph < 3.4) return 3.4 - ph;
    return 0;
  }

  private tick(step: number) {
    this.timeLeft -= step;
    if (this.timeLeft <= 0) { this.end(false); return; }
    const wide = this.openAmount() > 0.85;
    if (wide && !this.doorsWide) this.swingUsed = false;
    if (!wide) this.swingUsed = false;
    this.doorsWide = wide;
    if (wide !== this.ringWide) {
      this.ringWide = wide;
      this.ring.setColor(wide ? 0xffd23f : 0xff2f8f);
    }
    if (wide) {
      this.spawnAcc += step;
      if (this.spawnAcc >= 0.5) { this.spawnAcc = 0; this.spillCrate(); }
    }
    this.setHud(wide
      ? `SPILL ${this.catches}/${GOAL} - DOORS WIDE - CATCH NOW`
      : `SPILL ${this.catches}/${GOAL} - wait for the doors to swing wide`);
  }

  private catchCrate() {
    if (!this.live) return;
    if (!this.doorsWide || this.swingUsed) {
      this.timeLeft -= 10;
      this.game.hud.toast('DOORS SHUT', 'Shut-door catch costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.end(false);
      return;
    }
    this.swingUsed = true;
    this.catchOne();
    this.catches++;
    this.game.hud.toast('CAUGHT ON THE SWING', `${this.catches} of ${GOAL}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.catches >= GOAL) this.end(true);
  }

  private end(success: boolean) {
    if (!this.live) { this.hideCrates(); this.setHud(''); return; }
    this.live = false; this.doorsWide = false; this.swingT = 0;
    this.doorL.rotation.y = 0; this.doorR.rotation.y = 0;
    this.ringWide = false; this.ring.setColor(0xff2f8f);
    this.hideCrates(); this.setHud('');
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lobby spill' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-lobby-spill' });
      this.game.hud.toast('SPILL CAUGHT', `${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else if (this.catches > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-lobby-spill' });
      this.game.hud.toast('SPILL OVER', `${this.catches} of ${GOAL} caught`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.porter && dx * dx + dz * dz < 14400) this.porter.update(dt);
    if (this.live) {
      this.swingT += dt;
      const a = this.openAmount() * 1.25;
      this.doorL.rotation.y = a; this.doorR.rotation.y = -a;
      this.lampMat.emissiveIntensity = this.doorsWide ? 2.4 : 1.1;
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) { const step = this.tickAcc; this.tickAcc = 0; this.tick(step); }
      if (this.live) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-lobby-spill-catch', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: this.doorsWide && !this.swingUsed ? `Catch crate - ${this.catches}/${GOAL}` : `Spill - wait for the swing`,
          act: () => this.catchCrate(),
        });
      }
    } else {
      this.lampMat.emissiveIntensity = 0.9;
      this.autoAcc += dt;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 19.5 && this.game.time - this.lastAuto >= AUTO_EVERY) { this.lastAuto = this.game.time; this.start(); }
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, doorsWide: this.doorsWide, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    if (this.porter) { this.group.remove(this.porter.object); this.porter = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    this.ring.remove();
    this.crates.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).downtownLobbySpill;
  }
}
