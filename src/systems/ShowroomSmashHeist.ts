import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { BeltGround } from '../world/BeltGround';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Moved from (205, 205), inside other houses, to a free 38 x 26 m plot at
// (233, 521) (near.mjs rect, ground y 0.1). Hall stays 36 x 24 m; every
// position below is an offset from the new centre.
const CX = 233, CZ = 521;
const NEAR = 300;
const CRACK_HOLD = 1.2;
const SWEEP_S = 12;
const X0 = CX - 18, X1 = CX + 18, Z0 = CZ - 12, Z1 = CZ + 12;
const WINDOW_X = [CX - 10, CX - 4, CX + 2, CX + 8];
const WINDOW_Z = Z0;
const DOOR_X = CX, DOOR_Z = Z1;
const CAR_KINDS = ['sports', 'muscle', 'suv', 'race'];
const CAR_COLORS = [0xff7a1a, 0xd8121f, 0x22d3ee, 0xf5c518];
const CAR_X = [CX - 11, CX - 5, CX + 1, CX + 7];
const CAR_Z = CZ - 4;
const PATROL: [number, number][] = [[CX - 13, CZ - 7], [CX + 13, CZ - 7], [CX + 13, CZ + 7], [CX - 13, CZ + 7]];

export class ShowroomSmashHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  static spot = [230, 2, 503.5, 233, 2, 523];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private glass: THREE.Mesh[] = [];
  private door: THREE.Mesh | null = null;
  private beaconMat: THREE.MeshBasicMaterial | null = null;
  private beacon: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: WINDOW_X[0], z: WINDOW_Z, color: '#ff4444', size: 10 };
  private active = false;
  private phase: 'idle' | 'inside' | 'fleeing' = 'idle';
  private smashed = [false, false, false, false];
  private carTaken = [false, false, false, false];
  private loot = 0;
  private stay = 0;
  private lootT = 0;
  private cars: Vehicle[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 1;
  private guardCd = 0;
  private sweepCd = SWEEP_S;
  private hzAcc = 0;
  private disposed = false;
  private dealerSeen = false;

  constructor(private game: Game) {
    (game as any).showroomSmashHeist = this;
    this.dealerSeen = !!this.game.feature('Dealership');
    this.group.name = 'showroom-smash-heist';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    for (let i = 0; i < 4; i++) {
      this.rings.push(inst.add('ring', { x: WINDOW_X[i], y: 0.06, z: WINDOW_Z - 1.2, scale: 2.2, color: 0x888888, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', (e) => { if (!this.disposed && this.active) this.end(false, e?.cause === 'busted' ? 'BUSTED - haul lost' : 'Went down - haul lost'); });
    this.belt = new BeltGround(this.game.gfx.scene, { name: 'SHOWROOM', x0: 215, x1: 251, z0: 507, z1: 538, hole: [215, 251, 509, 533], gate: ['n', 233], path: [[233, 505.6]], floor: 'paving', edge: 'hedge', trees: [[224, 542], [242, 542]], tree: 'bush' });
  }

  private box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildKit() {
    const wall: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const floor: THREE.BufferGeometry[] = [];
    const H = 5;
    // North + east + west walls (full), south wall split around the door gap.
    this.box(wall, CX, H / 2, Z0, X1 - X0, H, 0.5);
    this.box(wall, X1, H / 2, CZ, 0.5, H, Z1 - Z0);
    this.box(wall, X0, H / 2, CZ, 0.5, H, Z1 - Z0);
    this.box(wall, X0 + 5, H / 2, Z1, 10, H, 0.5);
    this.box(wall, X1 - 5, H / 2, Z1, 10, H, 0.5);
    this.box(wall, CX, H + 0.25, CZ, X1 - X0 + 1, 0.5, Z1 - Z0 + 1);
    // Floor pad + display platforms under the show cars.
    this.box(floor, CX, 0.06, CZ, X1 - X0, 0.12, Z1 - Z0);
    for (const x of CAR_X) this.box(floor, x, 0.14, CAR_Z, 4.4, 0.28, 5.4);
    // Window mullions + door frame + pillars + sign band.
    for (const x of WINDOW_X) {
      this.box(trim, x - 1.5, 1.7, Z0, 0.18, 3.4, 0.18);
      this.box(trim, x + 1.5, 1.7, Z0, 0.18, 3.4, 0.18);
      this.box(trim, x, 3.4, Z0, 3.2, 0.18, 0.18);
    }
    this.box(trim, DOOR_X - 4.2, 1.7, Z1, 0.3, 3.4, 0.3);
    this.box(trim, DOOR_X + 4.2, 1.7, Z1, 0.3, 3.4, 0.3);
    this.box(trim, DOOR_X, 3.4, Z1, 8.7, 0.3, 0.3);
    this.box(trim, CX, H - 0.6, Z0, X1 - X0, 0.7, 0.7);
    this.box(trim, CX, H - 0.6, Z1, X1 - X0, 0.7, 0.7);
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    };
    addMesh(wall, mats.std({ color: 0x9aa3ad, roughness: 0.85 }));
    addMesh(trim, mats.std({ color: 0x2c3138, roughness: 0.5, metalness: 0.6 }));
    addMesh(floor, mats.std({ color: 0x3a3f47, roughness: 0.35, metalness: 0.4 }));
    // Glass panes (individual so each can crack open).
    for (const x of WINDOW_X) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(2.9, 3.2),
        mats.uniqueBasic({ color: 0x8fd8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
      );
      m.position.set(x, 1.7, Z0);
      m.castShadow = false;
      this.group.add(m);
      this.glass.push(m);
    }
    // Alarm door (hidden while open, slams shut on a sweep lock).
    this.door = new THREE.Mesh(new THREE.BoxGeometry(8.2, 3.3, 0.3), mats.unique({ color: 0xb02020, roughness: 0.4, metalness: 0.6, emissive: 0x440000, emissiveIntensity: 0.6 }));
    this.door.position.set(DOOR_X, 1.65, DOOR_Z);
    this.door.visible = false;
    this.group.add(this.door);
    // Alarm beacon on the roof.
    this.beaconMat = mats.uniqueBasic({ color: 0xff2222, transparent: true, opacity: 0 });
    this.beacon = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.5, 1.2), this.beaconMat);
    this.beacon.position.set(CX, H + 0.8, CZ);
    this.group.add(this.beacon);
    this.group.userData.noBatch = true;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private dist2(ax: number, az: number, bx: number, bz: number) {
    const dx = ax - bx, dz = az - bz;
    return dx * dx + dz * dz;
  }

  private start() {
    if (this.active || this.disposed || !this.inHours() || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.phase = 'inside';
    this.smashed = [false, false, false, false];
    this.carTaken = [false, false, false, false];
    this.loot = 0;
    this.stay = 0;
    this.lootT = 0;
    this.sweepCd = SWEEP_S;
    this.guardCd = 0;
    this.guardWp = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'showroom-smash-heist', text: 'Smash glass in any order, grab show cars, leave when you dare' });
    this.game.hud.toast('SHOWROOM SMASH', 'Alarm is live: every second in pays more - and burns hotter. Leave when you dare.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR_X, 1, DOOR_Z) });
    this.spawnShowCars();
    this.spawnGuard();
    this.syncRings();
  }

  private insideBuilding(p: { x: number; z: number }): boolean {
    return p.x > X0 && p.x < X1 && p.z > Z0 && p.z < Z1;
  }

  private smashedCount(): number {
    let n = 0;
    for (const s of this.smashed) if (s) n++;
    return n;
  }

  private spawnShowCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    for (let i = 0; i < 4; i++) {
      const kind = CAR_KINDS[i] ?? 'sports';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X[i], 0.9, CAR_Z), 0, CAR_COLORS[i]);
      v.input.handbrake = true;
      this.cars.push(v);
    }
  }

  private spawnGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(PATROL[0][0], 0, PATROL[0][1]);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private removeGuard() {
    if (!this.guard) return;
    this.group.remove(this.guard.object);
    this.guard = null;
  }

  private syncRings() {
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (!r) continue;
      if (this.phase === 'fleeing') { r.setVisible(false); continue; }
      if (this.smashed[i]) r.setColor(0x2ecc71);
      else if (this.active) r.setColor(0xffd23f);
      else r.setColor(0x888888);
      r.setVisible(true);
    }
  }

  private crackWindow(i: number) {
    if (!this.active || this.phase !== 'inside' || this.smashed[i]) return;
    const g = this.glass[i];
    if (g) g.visible = false;
    this.smashed[i] = true;
    const gain = 60 + this.stay * 15;
    this.loot += gain;
    this.game.wanted.addHeat(20 + Math.min(30, this.stay));
    this.game.hud.toast('GLASS SMASHED', `+${gain} dollars held - ${this.smashedCount()}/4 down, haul ${this.loot}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(WINDOW_X[i], 1.5, WINDOW_Z) });
    this.syncRings();
    if (this.smashedCount() >= 4) {
      this.game.bus.emit('mission', { kind: 'objective', id: 'showroom-smash-heist', text: 'All glass down - grab a show car or walk out. Paid only at 0 stars' });
      this.game.hud.toast('ALL GLASS DOWN', 'The show cars are the biggest greed - or leave now');
    }
  }

  private takeCar(idx: number) {
    if (this.carTaken[idx]) return;
    this.carTaken[idx] = true;
    const gain = 1200 + this.stay * 50;
    this.loot += gain;
    this.game.wanted.addHeat(60);
    this.game.bus.emit('mission', { kind: 'objective', id: 'showroom-smash-heist', text: 'Show car secured - drive out and lose the heat' });
    this.game.hud.toast('SHOW CAR SECURED', `+${gain} dollars held - haul ${this.loot}. Drive out, then ditch the heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CAR_X[idx], 1, CAR_Z) });
  }

  private leave() {
    this.phase = 'fleeing';
    if (this.loot <= 0) { this.cleanup(); this.game.bus.emit('mission', { kind: 'abandon', id: 'showroom-smash-heist' }); return; }
    this.game.bus.emit('mission', { kind: 'objective', id: 'showroom-smash-heist', text: `Haul held: ${this.loot} dollars - lose the heat (0 stars)` });
    this.game.hud.toast('YOU LEFT', `Haul held: ${this.loot} dollars - paid only when wanted is back to 0`);
    this.syncRings();
  }

  private cleanup() {
    this.active = false;
    this.phase = 'idle';
    this.smashed = [false, false, false, false];
    this.carTaken = [false, false, false, false];
    this.loot = 0;
    this.stay = 0;
    this.lootT = 0;
    if (this.beaconMat) this.beaconMat.opacity = 0;
    for (const g of this.glass) g.visible = true;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.removeGuard();
    this.setHud('');
    this.syncRings();
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    const haul = this.loot;
    this.cleanup();
    if (ok) this.payOutSilent(haul);
    else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'showroom-smash-heist' });
      if (why) this.game.hud.toast('HEIST FAILED', why);
    }
  }

  private payOutSilent(haul: number) {
    if (haul <= 0) return;
    this.game.bus.emit('cash', { amount: haul, reason: 'showroom smash heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'showroom-smash-heist' });
    this.game.hud.toast('CLEAN GETAWAY', `+${haul} dollars - heat lost, haul banked`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateHud() {
    if (!this.active) { this.setHud(''); return; }
    const stars = '★'.repeat(Math.max(0, Math.min(5, this.game.wanted.level)));
    if (this.phase === 'inside') {
      const next = 12 + (this.stay + 1) * 6;
      this.setHud(`INSIDE ${this.stay}s - HAUL ${this.loot} dollars (next second +${next}) - ${this.smashedCount()}/4 glass - ${stars || 'no heat'} - leave when you dare`);
    } else {
      this.setHud(`HAUL HELD ${this.loot} dollars - ${stars || 'no heat'} - lose the heat to bank it`);
    }
  }

  private alarmSweep() {
    if (!this.active || this.phase !== 'inside') return;
    this.game.wanted.addHeat(20);
    this.game.hud.toast('ALARM SWEEP', 'Security sweep - heat rising');
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const near = this.dist2(cam.x, cam.z, CX, CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const inHours = this.inHours();
    if (!this.active) {
      this.setHud('');
      if (inHours && !this.game.player.vehicle && !this.game.dead && this.dist2(p.x, p.z, DOOR_X, DOOR_Z + 1) < 36) {
        (this.game as any).interact?.offer({
          id: 'showroom-smash-start', x: DOOR_X, y: 1, z: DOOR_Z + 1, r: 5, priority: 4,
          label: 'Smash the showroom - night heist', act: () => this.start(),
        });
      }
      return;
    }
    // Greed tick: only while inside the showroom. Every second pays more, burns hotter.
    const inside = this.insideBuilding(p);
    if (this.phase === 'inside' && inside) {
      this.lootT += dt;
      if (this.lootT >= 1) {
        this.lootT = 0;
        this.stay++;
        this.loot += 12 + this.stay * 6;
        this.game.wanted.addHeat(3 + this.stay);
      }
      this.hzAcc += dt;
      if (this.hzAcc >= SWEEP_S) { this.hzAcc = 0; this.alarmSweep(); }
    }
    if (this.phase === 'inside' && !inside) this.leave();
    else if (this.phase === 'fleeing' && inside) {
      this.phase = 'inside';
      this.game.hud.toast('BACK IN', 'Greed resumes - the alarm remembers you');
      this.syncRings();
    }
    if (this.phase === 'fleeing' && this.game.wanted.level === 0) { this.end(true, ''); return; }
    // Any-order window offers.
    if (this.phase === 'inside' && !this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < 4; i++) {
        if (this.smashed[i]) continue;
        if (this.dist2(p.x, p.z, WINDOW_X[i], WINDOW_Z) < 16) {
          (this.game as any).interact?.offer({
            id: `showroom-smash-crack-${i}`, x: WINDOW_X[i], y: 1.2, z: WINDOW_Z, r: 4, priority: 5, hold: CRACK_HOLD, vehicleOk: true,
            label: `Crack the glass - window ${i + 1}`, act: () => this.crackWindow(i),
          });
        }
      }
    }
    // Show car secured by climbing in (biggest greed, and the getaway).
    const veh = this.game.player.vehicle;
    if (this.phase === 'inside' && veh) {
      const ci = this.cars.indexOf(veh);
      if (ci >= 0) this.takeCar(ci);
    }
    // Blip: nearest unsmashed window, else nearest untaken show car, else the door.
    if (this.phase === 'inside') {
      let bi = -1; let bd = Infinity;
      for (let i = 0; i < 4; i++) if (!this.smashed[i]) { const d = this.dist2(p.x, p.z, WINDOW_X[i], WINDOW_Z); if (d < bd) { bd = d; bi = i; } }
      if (bi >= 0) { this.blip.x = WINDOW_X[bi]; this.blip.z = WINDOW_Z; this.blip.color = '#ff4444'; }
      else if (this.cars.length) { const c = this.cars.find((v, i) => !this.carTaken[i] && !v.destroyed) ?? this.cars[0]; this.blip.x = c.position.x; this.blip.z = c.position.z; this.blip.color = '#ffd23f'; }
      else { this.blip.x = DOOR_X; this.blip.z = Z1 + 1; this.blip.color = '#ffd23f'; }
      this.game.frameBlips.push(this.blip);
    }
    // Security ped patrol + catch.
    if (this.guard) {
      const gp = this.guard.object.position;
      const wp = PATROL[this.guardWp];
      if (wp) {
        const dx = wp[0] - gp.x, dz = wp[1] - gp.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 1.2) { this.guardWp = (this.guardWp + 1) % PATROL.length; }
        else { const inv = 1 / Math.sqrt(d2); const sp = 2.2 + Math.min(2, this.stay * 0.05); gp.x += dx * inv * sp * dt; gp.z += dz * inv * sp * dt; this.guard.object.rotation.y = Math.atan2(dx, dz); }
      }
      if (this.guardCd > 0) this.guardCd -= dt;
      else if (!this.game.dead && this.dist2(p.x, p.z, gp.x, gp.z) < 9) {
        this.guardCd = 6;
        this.game.wanted.addHeat(50);
        this.game.hud.toast('CAUGHT BY SECURITY', 'Heat up - run or you are done for');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(gp.x, 1, gp.z) });
      }
    }
    if (this.beaconMat) this.beaconMat.opacity = this.phase === 'idle' ? 0 : 0.35 + 0.3 * Math.sin(this.game.time * 6);
    this.updateHud();
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      smashed: this.smashedCount(), loot: this.loot, stay: this.stay,
      cars: this.cars.length, guard: !!this.guard, inHours: this.inHours(), dealerSeen: this.dealerSeen,
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.removeGuard();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).showroomSmashHeist;
  }
}
