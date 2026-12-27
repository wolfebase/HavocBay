import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Depot on the pavement of street x = 328 (4.5 m wide, 313.5-319): counter,
// canopy and crates run ALONG the street at x = 316, leaving the east strip
// (x >= 317.5) free to walk. The spawned van sits on the road at (328, -34).
const CX = 316;
const CZ = -40;
const NEAR = 300;
const RUN_TIME = 180;
const DROP_COUNT = 5;
const OPEN_H = 10;
const CLOSE_H = 15;
const SUN_TAX_AT = 20;
const SUN_TAX_COST = 10;

// Crates sit on pavement corners, 13 m from both road centre lines (multiples of 82).
// rx, rz is the kerb ring 3 m toward the nearer horizontal road, so a car can stop there.
const DROPS: ReadonlyArray<{ x: number; z: number; rx: number; rz: number; name: string }> = [
  { x: 233, z: -69, rx: 233, rz: -72, name: 'Market Row' },
  { x: 341, z: -69, rx: 341, rz: -72, name: 'Harbour Gate' },
  { x: 341, z: 13, rx: 341, rz: 10, name: 'Union Yard' },
  { x: 259, z: 13, rx: 259, rz: 10, name: 'Clinic Steps' },
  { x: 177, z: 13, rx: 177, rz: 10, name: 'School Gate' },
];

export class ColdChainRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private van: Vehicle | null = null;
  private fallbackVan: THREE.Group | null = null;
  private depotRing!: InstHandle;
  private dropRing!: InstHandle;
  private dropBeam!: InstHandle;
  private crateBatch: ReturnType<typeof inst.batch> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7dd8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private dropIdx = 0;
  private timeLeft = RUN_TIME;
  private cold = 100;
  private sunTotal = 0;
  private shaded = false;
  private coldDrops = 0;
  private acc = 0;
  private ringPulse = 0;
  private lastShadedLabel = '';

  constructor(private game: Game) {
    (game as any).coldChainRun = this;
    this.group.name = 'cold-chain-run';
    game.gfx.scene.add(this.group);
    this.build();
    this.depotRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0x7dd8ff, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROPS[0].rx, y: 0.06, z: DROPS[0].rz, scale: 3, color: 0x7dd8ff, owner: this.group, visible: false });
    this.dropBeam = inst.add('beam', { x: DROPS[0].x, y: 0, z: DROPS[0].z, sx: 1.4, sy: 22, sz: 1.4, color: 0x7dd8ff, owner: this.group, visible: false });
    this.crateBatch = inst.batch(prop('crateUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    this.layoutCrates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Pavement depot: a cold counter along the street, a canopy on two
    // posts, and a reefer door at the south end. All at x = CX (315-317);
    // nothing reaches the road or the east walking strip.
    push(1.2, 1.1, 6, CX, 0.55, CZ);                 // counter
    push(1.3, 0.08, 6.3, CX, 1.14, CZ);              // counter top
    push(0.35, 3.2, 0.35, CX, 1.6, CZ - 2.6);        // canopy posts
    push(0.35, 3.2, 0.35, CX, 1.6, CZ + 2.6);
    push(2.4, 0.3, 7, CX, 3.35, CZ);                 // canopy
    push(1.6, 2.4, 0.35, CX, 1.2, CZ - 4.2);         // reefer door (south)
    push(0.4, 0.5, 0.4, CX + 0.7, 2.8, CZ - 2.6);    // lamp on post
    push(0.4, 0.5, 0.4, CX + 0.7, 2.8, CZ + 2.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xbfe3f2, roughness: 0.55, metalness: 0.15 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private layoutCrates() {
    if (!this.crateBatch) return;
    const m = new THREE.Matrix4();
    const put = (i: number, x: number, y: number, z: number) => {
      m.makeTranslation(x, y, z);
      this.crateBatch!.setMatrixAt(i, m);
    };
    for (let i = 0; i < 3; i++) put(i, CX - 1.2, 0.55, CZ - 1.8 + i * 1.3); // west of the counter
    for (let i = 0; i < DROP_COUNT; i++) put(3 + i, DROPS[i].x, 0.55, DROPS[i].z);
    this.crateBatch.instanceMatrix.needsUpdate = true;
  }

  private buildFallbackVan() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    // Fallback van parked on the pavement (only if spawnVehicle fails).
    push(2, 1.9, 4.6, CX, 1.25, CZ + 6);
    push(1.9, 0.7, 1.6, CX, 2.35, CZ + 5.2);
    push(0.45, 0.45, 0.45, CX - 0.7, 0.45, CZ + 7.4);
    push(0.45, 0.45, 0.45, CX + 0.7, 0.45, CZ + 7.4);
    push(0.45, 0.45, 0.45, CX - 0.7, 0.45, CZ + 4.6);
    push(0.45, 0.45, 0.45, CX + 0.7, 0.45, CZ + 4.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.fallbackVan = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a9ec9, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false;
    this.fallbackVan.add(mesh);
    this.group.add(this.fallbackVan);
  }

  start() {
    this.startRun();
  }

  private startRun() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx?.timeOfDay ?? 12;
    if (h < OPEN_H || h >= CLOSE_H) {
      this.game.hud.toast('COLD CHAIN CLOSED', `Depot runs ${OPEN_H}:00-${CLOSE_H}:00, when the sun is high`);
      return;
    }
    this.active = true;
    this.dropIdx = 0;
    this.timeLeft = RUN_TIME;
    this.cold = 100;
    this.sunTotal = 0;
    this.coldDrops = 0;
    this.shaded = false;
    this.lastShadedLabel = '';
    const spawn = (this.game as any).spawnVehicle;
    if (typeof spawn === 'function') {
      const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      try {
        this.van = spawn(kind, new THREE.Vector3(328, 0.9, CZ + 6), Math.PI / 2, 0x2a9ec9); // on the road, south of the depot
      } catch {
        this.van = null;
      }
    }
    if (!this.van && !this.fallbackVan) this.buildFallbackVan();
    this.dropRing.set(DROPS[0].rx, 0.06, DROPS[0].rz, 3);
    this.dropRing.setVisible(true);
    this.dropBeam.set(DROPS[0].x, 0, DROPS[0].z, 1.4);
    this.dropBeam.setVisible(true);
    this.blip.x = DROPS[0].rx;
    this.blip.z = DROPS[0].rz;
    this.game.bus.emit('mission', { kind: 'start', id: 'cold-chain-run', text: `Cold Chain: 5 drops, keep the crates cold` });
    this.game.hud.toast('COLD CHAIN RUN', `5 drops in 3 minutes - shade keeps crates cold`);
  }

  private deliver() {
    if (!this.active) return;
    const d = DROPS[this.dropIdx];
    if (this.cold > 0) {
      this.coldDrops++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cold chain drop' });
      this.game.hud.toast('DELIVERED COLD', `${d.name} - +${PAY.job} dollars (${this.coldDrops}/5)`);
    } else {
      this.game.hud.toast('DELIVERED MELTED', `${d.name} - crates spoiled, no pay`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1, d.z) });
    this.dropIdx++;
    if (this.dropIdx >= DROP_COUNT) {
      this.finish(true);
      return;
    }
    const next = DROPS[this.dropIdx];
    this.dropRing.set(next.rx, 0.06, next.rz, 3);
    this.dropBeam.set(next.x, 0, next.z, 1.4);
    this.blip.x = next.rx;
    this.blip.z = next.rz;
  }

  private finish(completed: boolean) {
    const allCold = completed && this.coldDrops === DROP_COUNT;
    if (allCold) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cold chain all cold' });
      this.game.hud.toast('ALL FIVE COLD', `Gig bonus +${PAY.gig} dollars`);
    }
    this.game.bus.emit('mission', { kind: completed ? 'pass' : 'fail', id: 'cold-chain-run' });
    if (completed && !allCold) this.game.hud.toast('RUN DONE', `${this.coldDrops}/5 cold - the shade lane pays more`);
    this.stop();
  }

  stop() {
    if (!this.active && !this.van) return;
    this.active = false;
    this.dropRing.setVisible(false);
    this.dropBeam.setVisible(false);
    this.setHud('');
    this.clearVan();
  }

  busy(): boolean {
    return this.active;
  }

  private clearVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
  }

  private shadeCheck() {
    const p = this.game.player.position;
    const hour = this.game.gfx?.timeOfDay ?? 12;
    const sunHigh = (this.game.gfx?.sunDir?.y ?? 1) > 0.2 && hour >= OPEN_H && hour < CLOSE_H + 1;
    const cloudy = (this.game.gfx?.wx?.overcast ?? 0) >= 0.55 || (this.game.gfx?.wx?.rain ?? 0) > 0.1;
    let shade = cloudy || !sunHigh;
    if (!shade) {
      const kx = Math.round((p.x - 41) / 82);
      const kz = Math.round((p.z - 41) / 82);
      const bcx = 41 + kx * 82;
      const bcz = 41 + kz * 82;
      if ((p.x - bcx) * (p.x - bcx) + (p.z - bcz) * (p.z - bcz) < 27 * 27) shade = true;
      if ((p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 14 * 14) shade = true;
    }
    this.shaded = shade;
    if (this.active) {
      if (shade) {
        this.cold = Math.min(100, this.cold + 1.5);
      } else {
        this.cold = Math.max(0, this.cold - 2.2);
        this.sunTotal++;
        if (this.sunTotal >= SUN_TAX_AT) {
          this.sunTotal = 0;
          this.timeLeft -= SUN_TAX_COST;
          this.game.hud.toast('SUN TAX', `${SUN_TAX_AT}s in direct sun costs ${SUN_TAX_COST}s`);
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX;
    const dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) {
      this.setHud('');
      return;
    }
    if (!near) this.setHud('');
    const p = this.game.player.position;
    const atDepot = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 49;
    if (!this.active) {
      if (atDepot && !this.game.player.vehicle && !this.game.dead) {
        const h = this.game.gfx?.timeOfDay ?? 12;
        const open = h >= OPEN_H && h < CLOSE_H;
        (this.game as any).interact?.offer({
          id: 'cold-chain-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: open ? `Start cold chain run - 5 drops, 3 minutes` : `Cold chain depot - opens ${OPEN_H}:00`,
          act: () => this.startRun(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.coldDrops}/5 cold drops banked`);
      this.finish(false);
      return;
    }
    this.ringPulse += dt * 2.2;
    const d = DROPS[this.dropIdx];
    this.dropRing.set(d.rx, 0.06, d.rz, 3 + Math.sin(this.ringPulse) * 0.35);
    this.dropRing.setColor(this.cold > 0 ? 0x7dd8ff : 0xff9a3c);
    this.blip.color = this.cold > 0 ? '#7dd8ff' : '#ff9a3c';
    this.game.frameBlips.push(this.blip);
    const atDrop = (p.x - d.x) * (p.x - d.x) + (p.z - d.z) * (p.z - d.z) < 36;
    if (atDrop && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'cold-chain-drop', x: d.x, y: 1, z: d.z, r: 5, priority: 4, vehicleOk: true,
        label: this.cold > 0 ? `Deliver to ${d.name} - cold, +${PAY.job} dollars` : `Deliver to ${d.name} - crates melted`,
        act: () => this.deliver(),
      });
    }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc -= 1;
      this.shadeCheck();
    }
    const shadeLabel = this.shaded ? 'SHADE - cooling' : 'SUN - melting';
    if (shadeLabel !== this.lastShadedLabel) this.lastShadedLabel = shadeLabel;
    this.setHud(`COLD CHAIN ${this.dropIdx + 1}/5 ${d.name} - ${Math.ceil(this.timeLeft)}s - Cold ${Math.round(this.cold)}% - ${shadeLabel}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      drop: this.dropIdx,
      cold: Math.round(this.cold),
      timeLeft: Math.round(Math.max(0, this.timeLeft)),
      shaded: this.shaded,
      coldDrops: this.coldDrops,
      hasVan: !!this.van,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearVan();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !this.geos.includes(m.geometry)) m.geometry.dispose();
    });
    this.geos.forEach((g) => g.dispose());
    this.geos.length = 0;
    this.depotRing?.remove();
    this.dropRing?.remove();
    this.dropBeam?.remove();
    this.crateBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).coldChainRun;
  }
}
