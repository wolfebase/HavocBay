import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

// S2985: moved out of the x=164 / z=164 crossing into the midtown park
// around (-123, -205): every mast is 11-12 m from the pivot (inside the
// 19 m line's swing) and >= 14 m from a street centre line (x=-82, z=-164,
// z=-246). Old places (138,140), (190,140), (164,192) / pivot (164,164)
// stood on the streets; new pivot (-104, -212), masts (-112,-220), (-96,-220),
// (-104,-201). Slim lattice masts only - no solid tower blocks.
const CX = -104, CZ = -212;
const NEAR = 300;
const TOTAL = 5;
const TIME_LIMIT = 240;
const PIVOT = new THREE.Vector3(CX, 30, CZ);
const LINE_LEN = 19;
const TOWERS = [
  { x: -112, z: -220, h: 22 },
  { x: -96, z: -220, h: 26 },
  { x: -104, z: -201, h: 24 },
];

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class SkylineSkyhook implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private phase: 'idle' | 'raising' | 'carrying' | 'dropping' | 'done' = 'idle';
  private crateIdx = 0;
  private timeLeft = TIME_LIMIT;
  private shiftStarted = false;
  private gust = false;
  private ax = 0; private az = 0;
  private vx = 0; private vz = 0;
  private lastPX = 0; private lastPZ = 0;
  private hook = new THREE.Vector3(CX, PIVOT.y - LINE_LEN, CZ);
  private tmpMid = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpUp = new THREE.Vector3(0, 1, 0);
  private cratePos = new THREE.Vector3(TOWERS[0].x, 1, TOWERS[0].z);
  private delivered = 0;
  private goldHits = 0;
  private prevHour = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private pickupRing: InstHandle;
  private goldRing: InstHandle;
  private beam: InstHandle;
  private crateMesh!: THREE.Mesh;
  private lineMesh!: THREE.Mesh;
  private hookMesh!: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).skylineSkyhook = this;
    this.group.name = 'skyline-skyhook';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.pickupRing = inst.add('ring', { x: TOWERS[0].x, y: 0.06, z: TOWERS[0].z, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.goldRing = inst.add('ring', { x: TOWERS[1].x, y: 0.06, z: TOWERS[1].z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 30, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.shiftStarted; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      g.translate(x, y, z);
      parts.push(tinted(g, color));
    };
    // Slim lattice mast: four tapered legs, ring beams every 5 m and diagonal
    // braces, plus a small cap platform and beacon. No solid block anywhere.
    const lattice = (x: number, z: number, h: number, hex: number) => {
      const half = 1.35, topHalf = 0.65;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const leg = new THREE.BoxGeometry(0.32, h, 0.32);
        leg.rotateZ(sx * 0.045); leg.rotateX(-sz * 0.045);
        push(leg.toNonIndexed(), x + sx * (half + topHalf) / 2, h / 2, z + sz * (half + topHalf) / 2, hex);
      }
      for (let y = 3; y < h; y += 5) {
        const f = 1 - (y / h) * (half - topHalf) / half;
        push(new THREE.BoxGeometry(2 * half * f + 0.3, 0.3, 0.3).toNonIndexed(), x, y, z - half * f, hex);
        push(new THREE.BoxGeometry(2 * half * f + 0.3, 0.3, 0.3).toNonIndexed(), x, y, z + half * f, hex);
        push(new THREE.BoxGeometry(0.3, 0.3, 2 * half * f + 0.3).toNonIndexed(), x - half * f, y, z, hex);
        push(new THREE.BoxGeometry(0.3, 0.3, 2 * half * f + 0.3).toNonIndexed(), x + half * f, y, z, hex);
      }
      push(new THREE.BoxGeometry(2.6, 0.35, 2.6).toNonIndexed(), x, h + 0.18, z, 0x8a93a6);
      push(new THREE.BoxGeometry(0.5, 1.6, 0.5).toNonIndexed(), x, h + 1.1, z, 0xffb040);
      push(new THREE.BoxGeometry(2.4, 2.4, 2.4).toNonIndexed(), x + 1.8, 1.2, z + 1.8, 0xb07830);
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.7, h / 2, 0.7).setTranslation(x, h / 2, z));
    };
    lattice(TOWERS[0].x, TOWERS[0].z, TOWERS[0].h, 0x6b7c93);
    lattice(TOWERS[1].x, TOWERS[1].z, TOWERS[1].h, 0x7c8aa0);
    lattice(TOWERS[2].x, TOWERS[2].z, TOWERS[2].h, 0x5d6b80);
    lattice(CX, CZ, PIVOT.y, 0x8a93a6);
    push(new THREE.BoxGeometry(9, 1.6, 1.8).toNonIndexed(), CX, PIVOT.y + 0.8, CZ, 0xd9a03a);
    push(new THREE.BoxGeometry(1.8, 1.6, 9).toNonIndexed(), CX, PIVOT.y + 0.8, CZ, 0xd9a03a);
    push(new THREE.BoxGeometry(3.2, 1.4, 3.2).toNonIndexed(), CX, PIVOT.y + 1.6, CZ, 0x8a93a6);
    push(new THREE.BoxGeometry(2.4, 2.4, 2.4).toNonIndexed(), CX + 2.2, 1.2, CZ - 2.2, 0xb07830);
    push(new THREE.BoxGeometry(2.4, 2.4, 2.4).toNonIndexed(), CX - 2.2, 1.2, CZ + 2.2, 0x8a6a30);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);

    const crateGeo = new THREE.BoxGeometry(2.4, 2.4, 2.4);
    this.myGeos.push(crateGeo);
    this.crateMesh = new THREE.Mesh(crateGeo, mats.std({ color: 0xb07830, roughness: 0.8 }));
    this.crateMesh.castShadow = false;
    this.group.add(this.crateMesh);

    const lineGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
    this.myGeos.push(lineGeo);
    this.lineMesh = new THREE.Mesh(lineGeo, mats.basic({ color: 0xdddddd }));
    this.lineMesh.castShadow = false;
    this.group.add(this.lineMesh);

    const hookGeo = new THREE.BoxGeometry(0.5, 1.1, 0.5);
    this.myGeos.push(hookGeo);
    this.hookMesh = new THREE.Mesh(hookGeo, mats.basic({ color: 0xffd23f }));
    this.hookMesh.castShadow = false;
    this.group.add(this.hookMesh);
    this.syncVisuals(0);
  }

  private pickupTower(): number { return this.crateIdx % TOWERS.length; }
  private targetTower(): number { return (this.crateIdx + 1) % TOWERS.length; }

  private startShift() {
    if (this.shiftStarted) return;
    this.shiftStarted = true;
    this.timeLeft = TIME_LIMIT;
    this.game.bus.emit('mission', { kind: 'start', id: 'skyline-skyhook', text: 'Swing 5 crates between the towers' });
    this.game.hud.toast('SKYLINE SKYHOOK', `Swing ${TOTAL} crates - the load swings the way you run, drop it at the gold ring`);
    this.audio('bong_001.ogg');
  }

  private grab() {
    if (this.phase !== 'idle') return;
    this.startShift();
    this.phase = 'raising';
    const src = TOWERS[this.pickupTower()];
    this.cratePos.set(src.x, 1, src.z);
    this.ax = 0; this.az = 0; this.vx = 0; this.vz = 0;
    this.gust = false;
    const hour = this.game.gfx.timeOfDay;
    if (hour >= 17 && hour < 21 && Math.random() < 0.3) {
      this.gust = true;
      this.game.hud.toast('GUST!', 'Dusk wind is swinging the load wider');
      this.audio('impact');
    }
    this.game.hud.toast('RAISING CRATE', this.gust ? 'Gust incoming - keep your feet moving' : 'Crate rising - steer toward the gold ring');
    this.audio('bong_001.ogg');
  }

  private drop() {
    if (this.phase !== 'carrying') return;
    this.phase = 'dropping';
    const dist = Math.hypot(this.hook.x - TOWERS[this.targetTower()].x, this.hook.z - TOWERS[this.targetTower()].z);
    const gold = dist <= 2.6;
    this.cratePos.set(this.hook.x, 1, this.hook.z);
    this.delivered++;
    if (gold) {
      this.goldHits++;
      this.game.bus.emit('cash', { amount: PAY.petty * 2, reason: 'skyhook gold-ring drop' });
      this.game.hud.toast('GOLD RING!', `+${PAY.petty * 2} dollars - perfect drop`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skyhook delivery' });
      this.game.hud.toast('DELIVERED', `+${PAY.petty} dollars - ${this.delivered}/${TOTAL} crates`);
    }
    this.audio('bong_001.ogg');
    this.crateIdx++;
    if (this.delivered >= TOTAL) {
      this.phase = 'done';
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'skyline skyhook shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'skyline-skyhook' });
      this.game.hud.toast('SHIFT COMPLETE', `+${PAY.gig} dollars gig payout - ${this.goldHits} gold-ring drops`);
      this.resetShift();
    } else {
      this.phase = 'idle';
      const t = TOWERS[this.pickupTower()];
      this.cratePos.set(t.x, 1, t.z);
      this.ax = 0; this.az = 0; this.vx = 0; this.vz = 0;
    }
  }

  private resetShift() {
    this.shiftStarted = false;
    this.crateIdx = 0;
    this.delivered = 0;
    this.goldHits = 0;
    this.timeLeft = TIME_LIMIT;
    this.phase = 'idle';
    this.cratePos.set(TOWERS[0].x, 1, TOWERS[0].z);
  }

  private audio(name: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private syncVisuals(_dt: number) {
    const carrying = this.phase === 'carrying' || this.phase === 'raising' || this.phase === 'dropping';
    if (carrying) {
      const s = Math.sin(this.ax), c = Math.cos(this.ax);
      const sx = Math.sin(this.az), cz = Math.cos(this.az);
      const len = LINE_LEN;
      this.hook.set(
        PIVOT.x + len * s * c,
        PIVOT.y - len * c * cz,
        PIVOT.z + len * sx * c,
      );
      this.cratePos.set(this.hook.x, Math.max(1.2, this.hook.y - 1.6), this.hook.z);
    }
    this.crateMesh.position.copy(this.cratePos);
    this.crateMesh.visible = this.phase !== 'done';
    this.hookMesh.position.copy(this.hook);
    this.hookMesh.visible = carrying || this.phase === 'idle';
    this.tmpMid.addVectors(PIVOT, this.hook).multiplyScalar(0.5);
    this.lineMesh.position.copy(this.tmpMid);
    this.tmpDir.subVectors(this.hook, PIVOT);
    const len = this.tmpDir.length() || 1;
    this.lineMesh.scale.set(1, len, 1);
    this.lineMesh.quaternion.setFromUnitVectors(this.tmpUp, this.tmpDir.normalize());
    this.lineMesh.visible = carrying || this.phase === 'idle';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    this.prevHour = hour;
    const dusk = hour >= 17 && hour < 21;

    if (this.shiftStarted && this.phase !== 'done') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'skyline-skyhook' });
        this.game.hud.toast('SHIFT OVER', `Only ${this.delivered}/${TOTAL} crates - the crane shuts down`);
        this.resetShift();
      }
    }

    const src = TOWERS[this.pickupTower()];
    const dst = TOWERS[this.targetTower()];
    this.blip.x = this.phase === 'idle' ? src.x : dst.x;
    this.blip.z = this.phase === 'idle' ? src.z : dst.z;
    this.blip.color = this.phase === 'idle' ? '#3cdc5a' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.pickupRing.set(src.x, 0.06, src.z, this.phase === 'idle' ? 3 + Math.sin(this.game.time * 4) * 0.3 : 0.01);
    this.pickupRing.setVisible(this.phase === 'idle');
    this.goldRing.set(dst.x, 0.06, dst.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
    this.goldRing.setVisible(this.phase === 'carrying');
    this.beam.set(CX, 0, CZ, 1.2);
    this.beam.setVisible(dusk || this.shiftStarted);

    if (!this.game.dead && !this.game.player.vehicle) {
      if (this.phase === 'idle') {
        if ((p.x - src.x) ** 2 + (p.z - src.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'skyline-skyhook-grab', x: src.x, y: 1, z: src.z, r: 4, priority: 5, hold: 1,
            label: `Grab crate ${this.delivered + 1}/${TOTAL} - hold to work, pays ${PAY.petty} dollars`,
            act: () => this.grab(),
          });
        }
      } else if (this.phase === 'carrying') {
        const hookNear = Math.hypot(this.hook.x - dst.x, this.hook.z - dst.z) < 9;
        if (hookNear && (p.x - dst.x) ** 2 + (p.z - dst.z) ** 2 < 25) {
          const gold = Math.hypot(this.hook.x - dst.x, this.hook.z - dst.z) <= 2.6;
          (this.game as any).interact?.offer({
            id: 'skyline-skyhook-drop', x: dst.x, y: 1, z: dst.z, r: 5, priority: 6,
            label: gold ? `Drop in the GOLD ring - pays ${PAY.petty * 2} dollars` : `Drop crate - pays ${PAY.petty} dollars`,
            act: () => this.drop(),
          });
        }
      }
    }

    if (this.phase === 'raising') {
      this.ax += dt * 0.35;
      this.phase = 'carrying';
    } else if (this.phase === 'carrying') {
      const pdx = dt > 0 ? (p.x - this.lastPX) / dt : 0;
      const pdz = dt > 0 ? (p.z - this.lastPZ) / dt : 0;
      const amp = this.gust ? 1.8 : 1.0;
      this.vx += (-this.ax * 9.8 + THREE.MathUtils.clamp(pdx, -6, 6) * 0.55) * dt;
      this.vz += (-this.az * 9.8 + THREE.MathUtils.clamp(pdz, -6, 6) * 0.55) * dt;
      this.vx *= 1 - 0.35 * dt;
      this.vz *= 1 - 0.35 * dt;
      this.ax += this.vx * dt;
      this.az += this.vz * dt;
      const maxA = 0.75 * amp;
      if (this.ax > maxA) { this.ax = maxA; this.vx = 0; }
      if (this.ax < -maxA) { this.ax = -maxA; this.vx = 0; }
      if (this.az > maxA) { this.az = maxA; this.vz = 0; }
      if (this.az < -maxA) { this.az = -maxA; this.vz = 0; }
    }
    this.lastPX = p.x; this.lastPZ = p.z;
    this.syncVisuals(dt);

    const mins = Math.max(0, Math.floor(this.timeLeft / 60)), secs = Math.max(0, Math.floor(this.timeLeft % 60));
    if (this.phase === 'idle' && !this.shiftStarted) {
      this.setHud(`SKYLINE SKYHOOK - ${dusk ? 'Dusk shift open - gusts on!' : 'Any hour works - dusk 17:00-21:00 brings gusts'} - grab crate 1 at the green ring`);
    } else if (this.phase === 'carrying') {
      this.setHud(`SWINGING ${this.delivered + 1}/${TOTAL} - ${this.gust ? 'GUST! ' : ''}run to the gold ring, the load swings the way you run - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else if (this.phase === 'idle') {
      this.setHud(`CRATE ${this.delivered + 1}/${TOTAL} - grab at the green ring - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.shiftStarted || this.phase === 'carrying', visible: this.group.visible, phase: this.phase, delivered: this.delivered, gust: this.gust, dusk: this.game.gfx.timeOfDay >= 17 && this.game.gfx.timeOfDay < 21 };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.pickupRing.remove();
    this.goldRing.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).skylineSkyhook;
  }
}
