/**
 * Swap Meet Heist, now a Sunday car meet at Sunset Shore (260, 430).
 * The angle is the clue: all four real cars sit bonnet-first to the
 * street with the same slight nose-in stance, but each leans a little
 * differently - hard left, a touch left, a touch right, hard right.
 * Every part carries the stance of the car it fits. Fit a part into a
 * car whose angle matches and it pays double; fit it into a wrong-angle
 * car and it screams: -10 s and +15 heat, part still in hand. Match all
 * 4 in 4 minutes to bank the heist. Cars and part stances shuffle
 * every run, so you read the stance, not the label.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 260, CZ = 430;
const NEAR = 300;
const DURATION = 240;
const CAR_Z = 430, STALL_Z = 434, BOARD_Z = 432.6;
const BAYS = [262, 271, 280, 289];
// stance -2..2 -> yaw offset from bonnet-to-street (PI = nose north, -z)
const STANCE_ANGLE: Record<number, number> = { '-2': -0.24, '-1': -0.09, '1': 0.09, '2': 0.24 };
const stanceAngle = (s: number) => STANCE_ANGLE[s] ?? 0;
const stanceWord = (s: number) => s === 2 ? 'hard left' : s === 1 ? 'a touch left' : s === -1 ? 'a touch right' : 'hard right';

interface PartDef { id: string; name: string; carKind: string; carLabel: string; color: number; clue: string; stance: number }
const PARTS: PartDef[] = [
  { id: 'engine', name: 'ENGINE', carKind: 'sports', carLabel: 'Banshee GT sports car', color: 0xff3b30, clue: 'red block, twin pipes', stance: 2 },
  { id: 'tyres', name: 'TYRES', carKind: 'sedan', carLabel: 'Vesper sedan', color: 0xffd23f, clue: 'gold stack of four', stance: -2 },
  { id: 'battery', name: 'BATTERY', carKind: 'muscle', carLabel: 'Brawler 440 muscle car', color: 0x35e0ff, clue: 'cyan box, green terminals', stance: 1 },
  { id: 'gearbox', name: 'GEARBOX', carKind: 'suv', carLabel: 'Granite SUV', color: 0x3cdc5a, clue: 'green drum, six gears', stance: -1 },
];
const KINDS: { kind: string; label: string; color: number }[] = [
  { kind: 'sports', label: 'Banshee GT sports car', color: 0xd8121f },
  { kind: 'sedan', label: 'Vesper sedan', color: 0x2a6fd8 },
  { kind: 'muscle', label: 'Brawler 440 muscle car', color: 0xe08a1e },
  { kind: 'suv', label: 'Granite SUV', color: 0x4a7a4a },
];

interface Bay { x: number; kind: string; label: string; color: number; stance: number; yaw: number; done: boolean; vehicle: Vehicle | null; ring: ReturnType<typeof inst.add> }
interface Stall { x: number; part: PartDef | null; taken: boolean }

function shuffled<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}

export class SwapMeetHeist implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private bays: Bay[] = [];
  private stalls: Stall[] = [];
  private partBoxes!: InstBatch;
  private fitBoxes!: InstBatch;
  private fallbackMeshes: THREE.Mesh[] = [];
  private bunting: THREE.Group[] = [];
  private lampPivots: THREE.Group[] = [];
  private ownGeos: THREE.BufferGeometry[] = [];
  private ownMats: THREE.Material[] = [];
  private swayMat!: THREE.MeshStandardMaterial;
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private endsAt = 0;
  private carrying: PartDef | null = null;
  private matched = 0;
  private wrong = 0;
  private acc = 0;
  private disposed = false;
  private nextAt = 0;

  constructor(private game: Game) {
    (game as any).swapMeetHeist = this;
    this.group.name = 'swap-meet-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    for (const x of BAYS) this.bays.push({ x, kind: '', label: '', color: 0, stance: 0, yaw: Math.PI, done: false, vehicle: null, ring: inst.add('ring', { x, y: 0.06, z: CAR_Z, scale: 3.2, color: 0xffd23f, owner: this.group }) });
    this.partBoxes = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.2, 0.7, 1.2) });
    this.fitBoxes = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 0.6, 1.1) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnCars(shuffled(KINDS));
    this.layoutParts();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'swapmeet', name: 'SWAP MEET', glyph: 'S', bg: '#7a1e2e',
        rows: () => [
          { t: 'Swap Meet Heist', s: this.active ? `${this.matched}/4 matched - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Open 11:00-19:00 at 260, 430', c: '#ff3b30' },
          { t: this.active ? 'Heist running' : 'Start the swap', s: this.active ? `${this.matched}/4 matched` : `4 parts - match the stance, right angle pays double, all 4 bank ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 19;
  }

  private build() {
    // Six PropKit props only: two canvas stalls (cream + navy), a SWAP sign,
    // two lamps, a prices desk. No slabs, neon, crates or tyres.
    props.add(this.group, 'stall', { x: BAYS[0], z: STALL_Z, rotY: Math.PI, text: 'ENGINE', color: 0xf2ece0 });
    props.add(this.group, 'stall', { x: BAYS[2], z: STALL_Z, rotY: Math.PI, text: 'BATTERY', color: 0x24384e });
    props.add(this.group, 'sign', { x: 275, z: 438, rotY: Math.PI, text: 'SWAP', color: 0x35e0ff });
    props.add(this.group, 'desk', { x: 271, z: 436, rotY: Math.PI, text: 'PRICES', color: 0xd9705a });
    props.add(this.group, 'lamp', { x: 258, z: 428 });
    props.add(this.group, 'lamp', { x: 292, z: 429 });

    // One unique emissive material for every swaying thing: bunting flags + price-board lamps.
    this.swayMat = mats.unique({ color: 0xffe8c8, emissive: 0xff7a5a, emissiveIntensity: 1.2, roughness: 0.4 });
    this.ownMats.push(this.swayMat);

    // Static merged set: two low tables, four price boards on sticks, four bunting poles.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, c));
    };
    const cyl = (x: number, y: number, z: number, rt: number, rb: number, h: number, c: number) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, 8).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, c));
    };
    for (const i of [1, 3]) box(BAYS[i], 0.45, STALL_Z, 1.6, 0.9, 1.0, 0x9a7b58);
    for (const x of BAYS) {
      cyl(x, 0.65, BOARD_Z, 0.05, 0.05, 1.3, 0x9a7b58);
      box(x, 1.4, BOARD_Z, 1.1, 0.7, 0.06, 0xf2ece0);
      box(x, 1.4, BOARD_Z + 0.04, 1.0, 0.6, 0.02, 0x24384e);
    }
    for (const [px, pz] of [[258, 427], [292, 427], [258, 437], [292, 437]] as const) cyl(px, 1.5, pz, 0.06, 0.08, 3.0, 0x9a7b58);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Two bunting lines (z 427 and 437) between the poles: cord + flags, one mesh each, pivoted at the top.
    for (const pz of [427, 437]) {
      const p: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 9; i++) {
        const lx = -17 + i * 4, sag = Math.sin((i / 8) * Math.PI) * 0.35;
        const cord = new THREE.BoxGeometry(4, 0.05, 0.05).toNonIndexed();
        cord.translate(lx + 2, -sag + 0.1, 0); p.push(cord);
        const flag = new THREE.BoxGeometry(0.7, 0.5, 0.04).toNonIndexed();
        flag.translate(lx, -sag - 0.27, 0); p.push(flag);
      }
      const bg = mergeGeometries(p, false);
      p.forEach((g) => g.dispose());
      if (bg) {
        this.ownGeos.push(bg);
        const pivot = new THREE.Group();
        pivot.position.set(275, 2.95, pz);
        const m = new THREE.Mesh(bg, this.swayMat);
        m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
        pivot.add(m);
        this.group.add(pivot);
        this.bunting.push(pivot);
      }
    }

    // Price-board lamps: one small bulb on a pivot at the top of each board.
    const bulb = new THREE.SphereGeometry(0.11, 8, 6);
    this.ownGeos.push(bulb);
    for (const x of BAYS) {
      const pivot = new THREE.Group();
      pivot.position.set(x, 1.72, BOARD_Z);
      const lamp = new THREE.Mesh(bulb, this.swayMat);
      lamp.position.y = 0.2; lamp.castShadow = false;
      pivot.add(lamp);
      this.group.add(pivot);
      this.lampPivots.push(pivot);
    }
  }

  private spawnCars(kinds: { kind: string; label: string; color: number }[]) {
    this.clearCars();
    for (let i = 0; i < BAYS.length; i++) {
      const k = kinds[i];
      const stance = PARTS.find((p) => p.carKind === k.kind)?.stance ?? 0;
      const yaw = Math.PI + stanceAngle(stance); // bonnet to the street, stance leans the nose
      const bay = this.bays[i];
      bay.kind = k.kind; bay.label = k.label; bay.color = k.color; bay.stance = stance; bay.yaw = yaw; bay.done = false;
      bay.ring.setColor(0xffd23f);
      try {
        const v = this.game.spawnVehicle(k.kind, new THREE.Vector3(BAYS[i], 0.9, CAR_Z), yaw, k.color);
        if (v) { v.input.handbrake = true; bay.vehicle = v; continue; }
      } catch { /* fall through to local car */ }
      bay.vehicle = null;
      this.makeFallbackCar(BAYS[i], yaw, k.color);
    }
  }

  private makeFallbackCar(x: number, yaw: number, color: number) {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(4.4, 0.65, 1.9).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(2.2, 0.55, 1.7).toNonIndexed(); cab.translate(-0.2, 1.1, -0.35); parts.push(cab);
    for (const dx of [-1.6, 1.6]) for (const dz of [-0.95, 0.95]) {
      const w = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 10).toNonIndexed();
      w.rotateX(Math.PI / 2); w.translate(dx, 0.38, dz); parts.push(w);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.35, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.position.set(x, 0, CAR_Z); mesh.rotation.y = yaw;
    this.group.add(mesh);
    this.fallbackMeshes.push(mesh);
  }

  private clearCars() {
    for (const b of this.bays) {
      const v = b.vehicle;
      if (v && !v.destroyed && this.game.player.vehicle !== v && Array.isArray(this.game.vehicles) && this.game.vehicles.includes(v)) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
      b.vehicle = null;
    }
    for (const m of this.fallbackMeshes) {
      m.geometry.dispose();
      const gi = this.ownGeos.indexOf(m.geometry); if (gi >= 0) this.ownGeos.splice(gi, 1);
      m.parent?.remove(m);
    }
    this.fallbackMeshes.length = 0;
  }

  private layoutParts() {
    this.stalls = PARTS.map((p, i) => ({ x: BAYS[i], part: p, taken: false }));
    for (let i = 0; i < 4; i++) {
      this.dummy.makeRotationY((i % 3 - 1) * 0.12);
      this.dummy.setPosition(BAYS[i], 1.5, STALL_Z - 0.4);
      this.partBoxes.setMatrixAt(i, this.dummy);
      this.partBoxes.setColorAt(i, this.col.setHex(this.stalls[i].part!.color));
      this.partBoxes.handles[i].setVisible(true);
    }
    for (let i = 0; i < 4; i++) {
      this.dummy.makeRotationY(Math.PI / 2);
      this.dummy.setPosition(BAYS[i] - 1.1, 1.15, CAR_Z);
      this.fitBoxes.setMatrixAt(i, this.dummy);
      this.fitBoxes.handles[i].setVisible(false);
    }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'SWAP MEET CLOSED', small: 'The meet runs 11:00-19:00' }); return; }
    if (this.game.time < this.nextAt) return;
    this.active = true;
    this.endsAt = this.game.time + DURATION;
    this.carrying = null; this.matched = 0; this.wrong = 0; this.acc = 0;
    this.spawnCars(shuffled(KINDS));
    this.layoutParts();
    this.game.bus.emit('crime', { kind: 'swap-meet-heist', heat: 25, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'swap-meet-heist', text: 'Match 4 parts by stance in 4 minutes' });
    this.game.bus.emit('toast', { big: 'SWAP MEET LIVE', small: `4 minutes - read the stance, right angle pays double, all 4 bank ${PAY.heist} dollars` });
    this.playSound();
  }

  private stop(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.carrying = null;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'swap meet heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'swap-meet-heist' });
      this.game.bus.emit('toast', { big: 'HEIST BANKED', small: `All 4 stances matched - +${PAY.heist} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'swap-meet-heist' });
      this.game.bus.emit('toast', { big: 'MEET PACKED UP', small: `Only ${this.matched} of 4 stances matched` });
    }
  }

  private takePart(stallIdx: number) {
    if (!this.active || this.carrying) return;
    const s = this.stalls[stallIdx];
    if (!s || !s.part || s.taken) return;
    s.taken = true;
    this.partBoxes.handles[stallIdx].setVisible(false);
    this.carrying = s.part;
    this.game.bus.emit('toast', { big: `${s.part.name} IN HAND`, small: `Leans ${stanceWord(s.part.stance)} - fits only the ${s.part.carLabel} (${s.part.clue})` });
    this.playSound();
  }

  private fitPart(bayIdx: number) {
    if (!this.active || !this.carrying) return;
    const bay = this.bays[bayIdx];
    if (bay.done) return;
    const part = this.carrying;
    if (part.stance === bay.stance && part.carKind === bay.kind) {
      bay.done = true;
      this.carrying = null;
      this.matched++;
      this.fitBoxes.setColorAt(bayIdx, this.col.setHex(part.color));
      this.fitBoxes.handles[bayIdx].setVisible(true);
      bay.ring.setColor(0x3cdc5a);
      this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'swap meet stance match' });
      this.game.bus.emit('toast', { big: 'STANCE MATCH!', small: `+${PAY.job * 2} dollars double - the ${bay.label} runs` });
      this.playSound();
      if (this.matched >= 4) this.stop(true);
    } else {
      this.wrong++;
      this.endsAt -= 10;
      try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
      bay.ring.setColor(0xff4444);
      this.game.bus.emit('toast', { big: 'WRONG ANGLE - IT SCREAMS', small: `${part.name} leans ${stanceWord(part.stance)}, that car leans ${stanceWord(bay.stance)} -10 s, +15 heat. Still carrying it.` });
      this.playSound();
    }
  }

  private playSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number, p: THREE.Vector3) {
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    // One moving thing: bunting and price-board lamps sway on one emissive material.
    const t = this.game.time;
    if (this.swayMat) this.swayMat.emissiveIntensity = 1.15 + Math.sin(t * 2.3) * 0.4;
    for (let i = 0; i < this.bunting.length; i++) {
      this.bunting[i].rotation.x = Math.sin(t * 1.25 + i * 1.7) * 0.045;
      this.bunting[i].rotation.z = Math.cos(t * 0.9 + i * 1.7) * 0.02;
    }
    for (let i = 0; i < this.lampPivots.length; i++) {
      this.lampPivots[i].rotation.z = Math.sin(t * 1.8 + i * 1.31) * 0.14;
      this.lampPivots[i].rotation.x = Math.cos(t * 1.5 + i * 1.31) * 0.08;
    }
    const p = this.game.player.position;
    const dead = !!(this.game as any).dead;

    if (!this.active) {
      this.setHud('');
      if (this.open() && !dead && this.near(CX, CZ + 11, 7, p)) {
        (this.game as any).interact?.offer({
          id: 'swap-meet-start', x: CX, y: 1, z: CZ + 11, r: 7, priority: 4, vehicleOk: true,
          label: `Start the swap - match the stance, right angle pays double`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.stop(false); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      for (let i = 0; i < 4; i++) if (!this.bays[i].done && this.bays[i].ring) this.bays[i].ring.setColor(0xffd23f);
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      this.setHud(this.carrying
        ? `SWAP ${this.matched}/4 - ${left}s - ${this.carrying.name} leans ${stanceWord(this.carrying.stance)}`
        : `SWAP ${this.matched}/4 - ${left}s - grab a part at a stall`);
    }

    let bx = CX, bz = CZ + 11;
    if (this.carrying) {
      let best = Infinity;
      for (const b of this.bays) if (!b.done) { const d = (p.x - b.x) ** 2 + (p.z - CAR_Z) ** 2; if (d < best) { best = d; bx = b.x; bz = CAR_Z; } }
    } else {
      let best = Infinity;
      for (const s of this.stalls) if (s.part && !s.taken) { const d = (p.x - s.x) ** 2 + (p.z - STALL_Z) ** 2; if (d < best) { best = d; bx = s.x; bz = STALL_Z; } }
    }
    this.blip.x = bx; this.blip.z = bz;
    this.game.frameBlips.push(this.blip);

    if (!dead) {
      for (let i = 0; i < 4; i++) {
        const s = this.stalls[i];
        if (s && s.part && !s.taken && !this.carrying && this.near(s.x, STALL_Z, 4, p)) {
          (this.game as any).interact?.offer({
            id: `swap-part-${i}`, x: s.x, y: 1, z: STALL_Z, r: 4, priority: 5, vehicleOk: true,
            label: `Take ${s.part.name} - leans ${stanceWord(s.part.stance)}`,
            act: () => this.takePart(i),
          });
        }
      }
      if (this.carrying) {
        for (let i = 0; i < 4; i++) {
          const b = this.bays[i];
          if (!b.done && this.near(b.x, CAR_Z, 4.5, p)) {
            (this.game as any).interact?.offer({
              id: `swap-fit-${i}`, x: b.x, y: 1, z: CAR_Z, r: 4.5, priority: 5, vehicleOk: true,
              label: `Fit ${this.carrying.name} - leans ${stanceWord(this.carrying.stance)}, read the car's angle`,
              act: () => this.fitPart(i),
            });
          }
        }
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      matched: this.matched, wrong: this.wrong,
      carrying: this.carrying?.id ?? null,
      stances: this.bays.map((b) => b.stance),
      cars: this.bays.filter((b) => b.vehicle && !b.vehicle.destroyed).length,
      fallbackCars: this.fallbackMeshes.length,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.clearCars();
    this.partBoxes?.dispose();
    this.fitBoxes?.dispose();
    for (const b of this.bays) b.ring?.remove();
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    for (const m of this.ownMats) m.dispose();
    this.ownMats.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).swapMeetHeist;
  }
}
