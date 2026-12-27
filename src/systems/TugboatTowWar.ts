import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { Boat, BOAT_DEFS, SEA_Y, bestYaw } from '../entities/Boat';
import { terrainHeight } from '../world/Layout';

const FX = -205, FZ = 369;
// Start ring / offer on the pavement of street z=328, outside the MagicTheatre;
// the fleet dressing at FX,FZ only shows once a run is on.
const ENTRY_X = -205, ENTRY_Z = 340;
const DX = -205, DZ = 328;
const NEAR = 400;
const WAR_SECS = 240;
const HOOK_SECS = 1.5;
const BARGE_SPOTS: [number, number][] = [[-228, 408], [-205, 438], [-182, 468]];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}

export class TugboatTowWar implements System {
  static anchor = { x: ENTRY_X, z: ENTRY_Z, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private barges: THREE.Mesh[] = [];
  private bargePos: { x: number; z: number }[] = [];
  private dockMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private dockRing!: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private left = 0;
  private idx = 0;
  private hooked = false;
  private cutDone = [false, false, false];
  private cutT = 0;
  private boxedT = 0;
  private rival: Boat | null = null;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).tugboatTowWar = this;
    this.group.name = 'tugboat-tow-war';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildBarges();
    this.startRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 4, color: 0xff5a4a, owner: this.group, visible: false });
    this.dockRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 1.2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endWar(false, 'You were taken down mid-tow'); });
    try { const s = JSON.parse(localStorage.getItem('havocbay-tugboat-tow-war') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, barge: this.idx, delivered: this.idx, hooked: this.hooked, timeLeft: Math.max(0, Math.ceil(this.left)), open: this.isOpen(), wins: this.wins, rival: !!this.rival }; }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private playerBoat(): Boat | null { const b = (this.game as any).boating as Boat | null | undefined; return b ?? null; }
  private playerPos(): THREE.Vector3 { const b = this.playerBoat(); return b ? b.position : this.game.player.position; }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    try {
      const c = this.game.city;
      for (let z = z0; z < z0 + 400; z += 3) if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.6) return new THREE.Vector3(x, SEA_Y, z);
    } catch { /* fall through */ }
    return new THREE.Vector3(x, SEA_Y, z0 + 12);
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = DZ - 8 + i * 8;
      parts.push(box(DX - 12, 0.18, z, 10, 0.36, 5, 0x7a5a34));
      parts.push(box(DX + 12, 0.18, z, 10, 0.36, 5, 0x7a5a34));
      parts.push(cyl(DX - 15, 0.8, z - 2, 0.16, 1.6, 0x3a3a42));
      parts.push(cyl(DX + 15, 0.8, z - 2, 0.16, 1.6, 0x3a3a42));
    }
    parts.push(box(FX, 1.1, FZ - 10, 4, 2.2, 3.4, 0xc8372b));
    parts.push(box(FX, 2.35, FZ - 10, 4.4, 0.25, 3.8, 0x15181c));
    parts.push(box(FX - 8, 0.7, FZ + 6, 2.2, 1.4, 2.2, 0x8a5a2a));
    parts.push(box(FX + 8, 0.7, FZ + 6, 2.2, 1.4, 2.2, 0x36554a));
    parts.push(box(FX, 0.45, FZ + 10, 3, 0.9, 2, 0xd8552e));
    parts.push(cyl(FX, 0.15, FZ, 1.1, 0.3, 0x2c2f33, 12));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    // Dock planks straddle the z=328 street, so the whole dressing shows only while a run is on.
    mesh.visible = false;
    this.dockMesh = mesh;
    this.group.add(mesh);
  }

  private buildBarges() {
    const colours = [0x2a6fd8, 0xd8552e, 0x3a7d4a];
    for (let i = 0; i < 3; i++) {
      const parts: THREE.BufferGeometry[] = [
        box(0, 0.35, 0, 7, 0.8, 11, colours[i]),
        box(0, 0.95, -2.5, 6.2, 0.7, 4, 0x4a4f55),
        box(-1.6, 1.55, -2.5, 1.8, 1.2, 1.8, 0x8a5a2a),
        box(1.6, 1.55, -2.5, 1.8, 1.2, 1.8, 0x8a5a2a),
        box(0, 1.35, 2.8, 2.4, 0.9, 2.4, 0xc8b48a),
        cyl(0, 1.3, -4.6, 0.35, 1.1, 0x15181c, 8),
      ];
      const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (!merged) continue;
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
      mesh.castShadow = false;
      mesh.visible = false;
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.barges.push(mesh);
    }
  }

  private patrolPts(): THREE.Vector2[] {
    return [new THREE.Vector2(FX - 30, FZ + 40), new THREE.Vector2(FX + 30, FZ + 40), new THREE.Vector2(FX + 30, FZ + 90), new THREE.Vector2(FX - 30, FZ + 90)];
  }

  private spawnRival() {
    this.clearRival();
    try {
      const boats = (this.game.feature('Boats') as any)?.boats as Boat[] | undefined;
      if (!boats) return;
      const def = BOAT_DEFS.find((d) => d.id === 'tug-a') ?? BOAT_DEFS[0];
      const home = this.waterSpot(FX + 24, FZ + 20);
      const b = new Boat(this.game, def, home, bestYaw(home.x, home.z));
      b.driver = 'ai'; b.moored = false;
      b.ai = { pts: this.patrolPts(), i: 0 };
      boats.push(b);
      this.rival = b;
    } catch { this.rival = null; }
  }

  private clearRival() {
    const b = this.rival; if (!b) return;
    this.rival = null;
    try {
      const boats = (this.game.feature('Boats') as any)?.boats as Boat[] | undefined;
      if (boats) { const i = boats.indexOf(b); if (i >= 0) boats.splice(i, 1); }
      const loops = (this.game.feature('Boats') as any)?.loops as Map<Boat, { stop(): void }> | undefined;
      loops?.get(b)?.stop(); loops?.delete(b);
      b.dispose();
    } catch { /* already gone */ }
  }

  private startWar() {
    if (this.active || this.disposed || !this.isOpen() || !this.playerBoat()) return;
    this.active = true; this.left = WAR_SECS; this.idx = 0; this.hooked = false;
    if (this.dockMesh) this.dockMesh.visible = true;
    this.cutDone = [false, false, false]; this.cutT = 0; this.boxedT = 0;
    this.bargePos = BARGE_SPOTS.map(([x, z]) => { const p = this.waterSpot(x, z); return { x: p.x, z: p.z }; });
    this.barges.forEach((m, i) => { m.visible = true; m.position.set(this.bargePos[i].x, SEA_Y + 0.4, this.bargePos[i].z); m.rotation.y = 0.4 * i - 0.3; });
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'tugboat-tow-war', text: 'Tow 3 barges to the dock' });
    this.game.hud.toast('TOW WAR STARTED', `3 barges in order, ${WAR_SECS}s - hook pays ${PAY.petty} dollars, finish pays ${PAY.big} dollars - out-manoeuvre the rival tug`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(FX, 1, FZ) });
  }

  private hookBarge() {
    if (!this.active || this.hooked || this.idx >= 3 || this.boxedT > 0) return;
    const b = this.bargePos[this.idx];
    if (Math.hypot(this.playerPos().x - b.x, this.playerPos().z - b.z) > 17) return;
    this.hooked = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'barge hooked' });
    this.game.hud.toast(`BARGE ${this.idx + 1}/3 HOOKED`, `+${PAY.petty} dollars - tow it to the green dock ring`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(b.x, 1, b.z) });
  }

  private deliverBarge() {
    const m = this.barges[this.idx];
    if (m) m.visible = false;
    this.hooked = false;
    this.idx++;
    if (this.idx >= 3) {
      this.active = false;
      this.wins++; try { localStorage.setItem('havocbay-tugboat-tow-war', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tow war complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tugboat-tow-war' });
      this.game.hud.toast('TOW WAR WON', `All 3 barges delivered - +${PAY.big} dollars`);
      if (this.dockMesh) this.dockMesh.visible = false;
      this.clearRival(); this.setHud('');
      return;
    }
    this.game.hud.toast(`BARGE ${this.idx}/3 DELIVERED`, `Next barge blipped - watch for the rival tug`);
  }

  private endWar(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.dockMesh) this.dockMesh.visible = false;
    this.barges.forEach((m) => { m.visible = false; });
    this.clearRival();
    this.setHud('');
    if (ok) return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'tugboat-tow-war', text: why });
    this.game.hud.toast('TOW WAR LOST', why);
    this.game.wanted.addHeat(30);
  }

  private triggerCutIn() {
    if (this.idx >= 3 || this.cutDone[this.idx] || this.hooked) return;
    const b = this.bargePos[this.idx];
    if (Math.hypot(this.playerPos().x - b.x, this.playerPos().z - b.z) > 30) return;
    this.cutDone[this.idx] = true;
    if (!this.rival) return;
    const dx = DX - b.x, dz = DZ - b.z, d = Math.hypot(dx, dz) || 1;
    const ahead = { x: b.x + (dx / d) * 18, z: b.z + (dz / d) * 18 };
    this.rival.ai = { pts: [new THREE.Vector2(ahead.x, ahead.z)], i: 0 };
    this.cutT = 8;
    this.game.bus.emit('toast', { big: 'RIVAL TUG CUTTING IN', small: 'Stay clear of the red tug - or lose 10 seconds' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(b.x, 1, b.z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - ENTRY_X) ** 2 + (cam.z - ENTRY_Z) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far && !this.active) return;
    const open = this.isOpen();
    const pp = this.playerPos();
    const nearFleet = (pp.x - ENTRY_X) ** 2 + (pp.z - ENTRY_Z) ** 2 < 35 * 35;

    if (!this.active) {
      this.startRing.setVisible(open);
      this.targetRing.setVisible(false);
      // Idle: no green ring on the z=328 street - a small hidden marker at the start ring until a run starts.
      this.dockRing.set(ENTRY_X, 0.06, ENTRY_Z, 1.2);
      this.dockRing.setVisible(false);
      if (!open) {
        this.setHud(nearFleet ? 'Tow war runs 08:00-18:00 - the tug fleet is idle' : '');
        return;
      }
      if (nearFleet && !this.playerBoat() && !this.game.dead) {
        this.setHud('Board a tug (F by a moored boat) to start the tow war');
        return;
      }
      this.setHud(nearFleet ? (this.wins ? `Tow war - ${this.wins} won - board a tug at the fleet ring` : 'Board a tug to start the tow war') : '');
      if (nearFleet && this.playerBoat() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'tugboat-tow-war-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 35, priority: 5, vehicleOk: true,
          label: `Tow war - 3 barges in ${WAR_SECS}s - finish pays ${PAY.big} dollars`,
          act: () => this.startWar(),
        });
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.endWar(false, 'Out of time - the fleet takes the barges back'); return; }
    if (this.boxedT > 0) this.boxedT -= dt;
    if (this.game.dead) { this.endWar(false, 'You were taken down mid-tow'); return; }

    const barge = this.bargePos[this.idx];
    if (!this.hooked) {
      // dropped barge: leaving the boat while hooked is handled below; idle barges bob
      this.triggerCutIn();
      if (this.cutT > 0) {
        this.cutT -= dt;
        if (this.rival && Math.hypot(pp.x - this.rival.position.x, pp.z - this.rival.position.z) < 14) {
          this.boxedT = 10; this.cutT = 0;
          this.rival.ai = { pts: this.patrolPts(), i: 0 };
          this.game.wanted.addHeat(20);
          this.game.bus.emit('toast', { big: 'BOXED IN BY THE RIVAL', small: 'Hook blocked for 10 seconds' });
          this.game.hud.toast('RIVAL BOXED YOU IN', 'Hook blocked 10 seconds - keep clear next time');
        } else if (this.cutT <= 0 && this.rival) {
          this.rival.ai = { pts: this.patrolPts(), i: 0 };
        }
      }
      const m = this.barges[this.idx];
      if (m) { m.position.y = SEA_Y + 0.4 + Math.sin(this.game.time * 1.3 + this.idx * 2) * 0.12; m.rotation.y += dt * 0.05; }
      this.targetRing.setVisible(true);
      this.targetRing.set(barge.x, 0.06, barge.z, 5 + Math.sin(this.game.time * 4) * 0.4);
      this.dockRing.setVisible(false);
      this.blip.x = barge.x; this.blip.z = barge.z; this.blip.color = this.boxedT > 0 ? '#ff4444' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      if (Math.hypot(pp.x - barge.x, pp.z - barge.z) < 17 && this.boxedT <= 0 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'tugboat-tow-war-hook', x: barge.x, y: 1, z: barge.z, r: 17, priority: 6, hold: HOOK_SECS, vehicleOk: true,
          label: `Hook barge ${this.idx + 1}/3 - hold - +${PAY.petty} dollars`,
          act: () => this.hookBarge(),
        });
      }
    } else {
      if (!this.playerBoat()) {
        this.endWar(false, `Dropped barge ${this.idx + 1} - leaving the tug costs that barge`);
        return;
      }
      const boat = this.playerBoat()!;
      const m = this.barges[this.idx];
      if (m) {
        const tx = boat.position.x - Math.sin(boat.yaw) * 15;
        const tz = boat.position.z - Math.cos(boat.yaw) * 15;
        m.position.x += (tx - m.position.x) * Math.min(1, 3 * dt);
        m.position.z += (tz - m.position.z) * Math.min(1, 3 * dt);
        m.position.y = SEA_Y + 0.4 + Math.sin(this.game.time * 1.6 + this.idx) * 0.1;
        m.rotation.y = boat.yaw;
      }
      this.targetRing.setVisible(false);
      this.dockRing.setVisible(true);
      this.dockRing.set(DX, 0.06, DZ, 5 + Math.sin(this.game.time * 4) * 0.4);
      this.blip.x = DX; this.blip.z = DZ; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      if (Math.hypot(pp.x - DX, pp.z - DZ) < 18) this.deliverBarge();
    }

    const mm = Math.floor(Math.max(0, this.left) / 60), ss = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`TOW WAR ${Math.min(this.idx, 3)}/3${this.hooked ? ' - towing to the green dock' : ' - hook the blipped barge'} - ${mm}:${String(ss).padStart(2, '0')} left${this.boxedT > 0 ? ` - BOXED IN ${Math.ceil(this.boxedT)}s` : ''}${this.cutT > 0 ? ' - RIVAL CUTTING IN!' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.clearRival();
    this.barges.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.startRing.remove(); this.targetRing.remove(); this.dockRing.remove();
    this.hud?.remove();
    delete (this.game as any).tugboatTowWar;
  }
}
