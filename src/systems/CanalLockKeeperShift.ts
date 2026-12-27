import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -451, CZ = -52, NEAR = 300; // lock channel in the dock yard at z=-41
const SX = -429, SZ = -60; // sign + clock-in spot, east free strip of the yard
const _audioPos = new THREE.Vector3();
const HOURS: [number, number] = [7, 19];
const SHIFT_TIME = 240, HOLD = 1.5, DROP_EVERY = 30, DROP_WINDOW = 5, DROP_COST = 10, SPOT_COST = 10;
const BOAT_COUNT = 4, FAST_BOAT_S = 40, TRANSIT_S = 3;
const GATES: { x: number; z: number }[] = [
  { x: -451, z: -52 }, { x: -451, z: -40 }, { x: -451, z: -28 }, { x: -451, z: -16 },
];
const BOAT_COLORS = [0xc0392b, 0x2a6fd8, 0x27ae60, 0xd98e2b];

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
  return g;
}

export class CanalLockKeeperShift implements System {
  static anchor = { x: SX, z: SZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // walls, gates, water, boats: visible only during a run
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private gates: THREE.Mesh[] = [];
  private gateOpen: boolean[] = [];
  private boats: THREE.Group[] = [];
  private water: THREE.Mesh | null = null;
  private waterMat: THREE.Material | null = null;
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3(CX + 5.5, 0, CZ);
  private disposed = false;
  private active = false;
  private idx = 0;
  private admitted = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private dropT = 0;
  private boatTimer = 0;
  private phase: 'idle' | 'waiting' | 'transit' = 'idle';
  private transitT = 0;
  private pedDir = 1;
  private spotCd = 0;
  private tickAcc = 0;
  private waterTarget = 0.1;
  private lastDropping = false;
  private gateTarget = [0.12, 0.12, 0.12, 0.12];
  private lastRingX = NaN;
  private lastRingZ = NaN;

  constructor(private game: Game) {
    (game as any).canalLockKeeperShift = this;
    this.group.name = 'canal-lock-keeper-shift';
    this.runGroup.name = 'canal-lock-keeper-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.41));
      this.ped.object.position.copy(this.pedPos);
      this.ped.whenReady.then(() => this.ped?.play('walk', 0)).catch(() => {});
      this.runGroup.add(this.ped.object);
    } catch { this.ped = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'canallockshift', name: 'LOCK SHIFT', glyph: 'L', bg: '#8a6d1d',
          rows: () => [
            { t: 'Canal Lock Keeper', s: this.active ? `Boat ${this.idx + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : `Open ${HOURS[0]}:00-${HOURS[1]}:00 - ${PAY.job} dollars`, c: '#ffd98a' },
            { t: 'Clock in', s: 'Hold each gate to raise the water and admit the boat', act: () => { /* travel: the gate blips on the minimap */ } },
          ],
        });
      } catch {}
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= HOURS[0] && h < HOURS[1];
  }

  private mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, target: THREE.Group = this.runGroup): THREE.Mesh | null {
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    target.add(mesh);
    return mesh;
  }

  private build() {
    const stone = mats.std({ color: 0x8d939b, roughness: 0.9 });
    const dark = mats.std({ color: 0x3a4148, roughness: 0.7, metalness: 0.4 });
    const rust = mats.std({ color: 0xb5532a, roughness: 0.75, metalness: 0.3 });
    const staticParts: THREE.BufferGeometry[] = [];
    for (const l of GATES) {
      box(staticParts, 14, 1.2, 3, l.x - 6.5, 0.6, l.z - 6.5);
      box(staticParts, 14, 1.2, 3, l.x + 6.5, 0.6, l.z - 6.5);
      box(staticParts, 3, 1.2, 14, l.x - 6.5, 0.6, l.z);
      box(staticParts, 3, 1.2, 14, l.x + 6.5, 0.6, l.z);
      box(staticParts, 1, 3.4, 1, l.x - 4.6, 1.7, l.z - 6.2);
      box(staticParts, 1, 3.4, 1, l.x + 4.6, 1.7, l.z - 6.2);
      box(staticParts, 1, 3.4, 1, l.x - 4.6, 1.7, l.z + 6.2);
      box(staticParts, 1, 3.4, 1, l.x + 4.6, 1.7, l.z + 6.2);
      box(staticParts, 0.6, 1.1, 12, l.x - 5.4, 2.6, l.z - 6.2);
      box(staticParts, 0.6, 1.1, 12, l.x + 5.4, 1.6, l.z - 6.2);
      box(staticParts, 2.4, 1.6, 2.4, l.x + 8.6, 0.8, l.z - 4.5);
      box(staticParts, 1.2, 2.6, 1.2, l.x + 8.6, 2.6, l.z - 4.5);
      box(staticParts, 4, 0.5, 4, l.x, 0.15, l.z - 8.4);
    }
    this.mergedMesh(staticParts, stone);
    const gateParts: THREE.BufferGeometry[] = [];
    for (const l of GATES) {
      box(gateParts, 0.5, 2.6, 10.5, l.x - 4.6, 1.3, l.z, 0.06);
      box(gateParts, 0.5, 2.6, 10.5, l.x + 4.6, 1.3, l.z, -0.06);
    }
    this.mergedMesh(gateParts, rust);
    for (let i = 0; i < GATES.length; i++) {
      const l = GATES[i];
      const gate = new THREE.Mesh(new THREE.BoxGeometry(0.45, 2.8, 11), dark);
      this.geos.push(gate.geometry);
      gate.position.set(l.x - (i % 2 === 0 ? 4.6 : -4.6), 1.3, l.z);
      gate.rotation.y = 0.12;
      gate.castShadow = false;
      this.runGroup.add(gate);
      this.gates.push(gate);
      this.gateOpen.push(false);
    }
    const waterGeo = new THREE.PlaneGeometry(15, 48);
    this.geos.push(waterGeo);
    this.waterMat = mats.unique({ color: 0x1d333c, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.82 });
    this.myMats.push(this.waterMat);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(CX, 0.1, CZ + 18); // spans z -58..-10, clear of street z=0
    this.water.receiveShadow = true;
    this.runGroup.add(this.water);
    const boatParts: THREE.BufferGeometry[] = [];
    box(boatParts, 2.2, 0.7, 6.5, 0, 0.45, 0);
    box(boatParts, 2.4, 0.5, 1, 0, 0.85, -3);
    box(boatParts, 2.4, 0.5, 1, 0, 0.85, 3);
    box(boatParts, 1.8, 0.6, 3, 0, 1.05, 0.6);
    box(boatParts, 0.15, 1.1, 0.15, -0.7, 1.5, -1.4);
    box(boatParts, 0.15, 1.1, 0.15, 0.7, 1.5, -1.4);
    const boatGeo = mergeGeometries(boatParts, false);
    boatParts.forEach((g) => g.dispose());
    if (boatGeo) {
      this.geos.push(boatGeo);
      for (let i = 0; i < BOAT_COUNT; i++) {
        const hull = new THREE.Mesh(boatGeo, mats.std({ color: BOAT_COLORS[i], roughness: 0.6, metalness: 0.25 }));
        hull.castShadow = false;
        const g = new THREE.Group();
        g.add(hull);
        g.visible = false;
        this.runGroup.add(g);
        this.boats.push(g);
      }
    }
    // Always-visible clock-in sign, on the east free strip: the only rest front.
    props.add(this.group, 'sign', { x: SX, z: SZ, text: 'LOCK', color: 0x2a4a7a });
  }

  private start() {
    if (this.active || !this.open()) return;
    const hasHeist = this.game.feature('CanalLockHeist') !== undefined;
    const hasBoats = this.game.feature('CanalBoats') !== undefined;
    this.active = true; this.idx = 0; this.admitted = 0;
    this.runGroup.visible = true;
    this.timeLeft = SHIFT_TIME; this.elapsed = 0; this.dropT = 0; this.spotCd = 0;
    this.gateOpen = GATES.map(() => false);
    this.gateTarget = [0.12, 0.12, 0.12, 0.12]; this.waterTarget = 0.1; this.lastDropping = false;
    this.gates.forEach((g, i) => { g.rotation.y = 0.12; g.position.x = GATES[i].x - (i % 2 === 0 ? 4.6 : -4.6); });
    this.boats.forEach((b) => { b.visible = false; });
    this.spawnBoat();
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-lock-keeper-shift', text: 'Admit 4 boats through the lock' });
    this.game.hud.toast('LOCK KEEPER SHIFT', hasBoats || hasHeist ? '4 boats, 4 minutes - work each gate' : 'Fallback gate kit - 4 boats, 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private spawnBoat() {
    const boat = this.boats[this.idx];
    if (!boat) { this.phase = 'idle'; return; }
    const l = GATES[this.idx];
    boat.position.set(l.x, 0, l.z - 10);
    boat.rotation.y = 0;
    boat.visible = true;
    this.boatTimer = 0;
    this.phase = 'waiting';
  }

  private admitBoat() {
    if (!this.active || this.phase !== 'waiting') return;
    const l = GATES[this.idx];
    const dropping = this.dropT < DROP_WINDOW;
    const fast = this.boatTimer < FAST_BOAT_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'canal lock boat' });
    this.gateOpen[this.idx] = true;
    this.admitted++;
    this.phase = 'transit';
    this.transitT = 0;
    if (dropping) {
      this.timeLeft = Math.max(0, this.timeLeft - DROP_COST);
      this.game.hud.toast('WATER DROPPING', `-${DROP_COST} seconds - gate worked mid-drop (+${pay} dollars)`);
    } else {
      this.game.hud.toast(fast ? 'FAST ADMISSION' : 'BOAT ADMITTED', `Boat ${this.admitted} of 4 +${pay} dollars`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_003.ogg', { volume: 0.4, position: _audioPos.set(l.x, 1, l.z) });
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.phase = 'idle';
    this.gateTarget = [0.12, 0.12, 0.12, 0.12]; this.waterTarget = 0.1; this.lastDropping = false;
    this.boats.forEach((b) => { b.visible = false; });
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'canal lock shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'canal-lock-keeper-shift' });
      this.game.hud.toast('SHIFT COMPLETE', `All 4 boats through - +${PAY.job} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-lock-keeper-shift' });
      this.game.hud.toast('SHIFT FAILED', 'Out of time - the boats hold back');
    }
  }

  busy() { return this.active; }

  private setRing(x: number, z: number) {
    if (x === this.lastRingX && z === this.lastRingZ) return;
    this.lastRingX = x; this.lastRingZ = z;
    if (this.ring) this.ring.set(x, 0.06, z, 2.5);
  }

  private refreshWaterAndGates() {
    const dropping = this.active && this.dropT < DROP_WINDOW;
    this.waterTarget = dropping ? -0.6 : 0.1;
    const m = this.waterMat as THREE.MeshStandardMaterial | null;
    if (m) {
      if (dropping !== this.lastDropping) {
        this.lastDropping = dropping;
        m.emissive.setHex(dropping ? 0x0a5a80 : 0x000000);
      }
      m.emissiveIntensity = dropping ? 0.6 + Math.sin(this.elapsed * 8) * 0.3 : 0;
    }
    for (let i = 0; i < this.gates.length; i++) {
      const target = this.active && this.gateOpen[i] ? 1.0 : 0.12;
      if (this.gateTarget[i] !== target) this.gateTarget[i] = target;
    }
  }

  private stepWaterAndGates(dt: number) {
    if (this.water) {
      const ny = this.water.position.y + (this.waterTarget - this.water.position.y) * Math.min(1, dt * 2.2);
      if (Math.abs(ny - this.water.position.y) > 0.0005) this.water.position.y = ny;
    }
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      if (!g) continue;
      const target = this.gateTarget[i] ?? 0.12;
      if (Math.abs(g.rotation.y - target) > 0.001) {
        const nr = g.rotation.y + (target - g.rotation.y) * Math.min(1, dt * 3);
        if (Math.abs(nr - g.rotation.y) > 0.0005) g.rotation.y = nr;
      }
    }
  }

  update(dt: number) {
    this.runGroup.visible = this.active;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - SX) * (cam.x - SX) + (cam.z - SZ) * (cam.z - SZ) < NEAR * NEAR;
    if (!this.active && !near) { this.setHud(''); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      this.refreshWaterAndGates();
    }
    this.stepWaterAndGates(dt);
    if (!this.open() && !this.active) {
      this.setHud(`CANAL LOCK KEEPER - open ${HOURS[0]}:00 to ${HOURS[1]}:00`);
      this.setRing(SX, SZ);
      return;
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && (p.x - SX) * (p.x - SX) + (p.z - SZ) * (p.z - SZ) < 49) {
        interact?.offer({
          id: 'canal-lock-shift-clock-in', x: SX, y: 1, z: SZ, r: 7, priority: 4,
          label: `Clock in as lock keeper (${PAY.job} dollars bonus)`,
          act: () => this.start(),
        });
      }
      this.setRing(SX, SZ);
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    this.dropT += dt;
    if (this.dropT >= DROP_EVERY) this.dropT = 0;
    const cur = GATES[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.setRing(cur.x, cur.z);
      if (this.phase === 'waiting' && !this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 25) {
        interact?.offer({
          id: `canal-lock-shift-gate-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 5, priority: 6, hold: HOLD,
          label: `Work gate ${this.idx + 1} of 4 - raise the water (${PAY.petty} dollars)`,
          act: () => this.admitBoat(),
        });
      }
    }
    const boat = this.boats[this.idx];
    if (boat && boat.visible) {
      if (this.phase === 'waiting') {
        this.boatTimer += dt;
        boat.position.y = Math.sin(this.elapsed * 1.6) * 0.08;
      } else if (this.phase === 'transit') {
        this.transitT += dt;
        const t = Math.min(1, this.transitT / TRANSIT_S);
        boat.position.z = cur.z - 10 + t * 17; // ends at cur.z+7, clear of street z=0
        boat.position.y = Math.sin(this.elapsed * 1.6) * 0.08;
        if (t >= 1) {
          boat.visible = false;
          this.idx++;
          if (this.idx >= BOAT_COUNT) this.finish(true);
          else this.spawnBoat();
        }
      }
    }
    if (this.ped) {
      this.pedPos.z += this.pedDir * dt * 2.4;
      if (this.pedPos.z > CZ + 36) this.pedDir = -1;
      if (this.pedPos.z < CZ - 3) this.pedDir = 1;
      this.ped.object.position.set(this.pedPos.x, 0, this.pedPos.z);
      this.ped.object.rotation.y = this.pedDir > 0 ? Math.PI : 0;
      if ((cam.x - this.pedPos.x) ** 2 + (cam.z - this.pedPos.z) ** 2 < 150 * 150) this.ped.update(dt);
      this.spotCd = Math.max(0, this.spotCd - dt);
      if (this.spotCd <= 0 && (p.x - this.pedPos.x) ** 2 + (p.z - this.pedPos.z) ** 2 < 9) {
        this.spotCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
        this.game.hud.toast('LOCK PED SPOTTED YOU', `-${SPOT_COST} seconds - keep clear of the walkway`);
      }
    }
    const dropWarn = this.lastDropping ? '  WATER DROPPING' : '';
    const boatWarn = this.phase === 'waiting' && this.boatTimer < FAST_BOAT_S ? '  FAST PAY' : '';
    this.setHud(`LOCK KEEPER - boat ${Math.min(4, this.idx + 1)}/4 - ${Math.ceil(this.timeLeft)}s${dropWarn}${boatWarn}`);
    if (this.timeLeft <= 0) this.finish(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, admitted: this.admitted, timeLeft: Math.ceil(this.timeLeft), phase: this.phase };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.geos.includes(m.geometry)) m.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).canalLockKeeperShift;
  }
}
