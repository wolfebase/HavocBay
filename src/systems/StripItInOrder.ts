import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -222, CZ = -140;
const NEAR = 280;
const RUN_TIME = 180;
const CAR_COUNT = 5;
const CAR_OFFSETS: readonly (readonly [number, number])[] = [[-13, -6], [0, -6], [13, -6], [-7, 6], [7, 6]];
const PARTS = ['wheels', 'doors', 'engine'] as const;
type Part = (typeof PARTS)[number];
const COLORS = [0x9a3a2a, 0x2a5a8a, 0x6a7a3a, 0x8a6a2a, 0x4a6a5a];

interface StripCar {
  x: number; z: number; order: Part[]; stage: number;
  group: THREE.Group; wheels: THREE.Mesh; doors: THREE.Mesh; engine: THREE.Mesh;
  done: boolean; dropT: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

export class StripItInOrder implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private cars: StripCar[] = [];
  private partsBatch!: InstBatch;
  private startRing: InstHandle;
  private carRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private idx = 0;
  private acc = 0;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).stripItInOrder = this;
    this.group.name = 'strip-it-in-order';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'strip-it-in-order-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildYard();
    for (let i = 0; i < CAR_COUNT; i++) this.cars.push(this.buildCar(i));
    this.partsBatch = inst.batch('box', CAR_COUNT * 3, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.8, 0.5, 0.8) });
    this.refreshAllParts();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.carRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry {
    this.geos.push(g); return g;
  }

  private merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    const arr = parts.map((p) => p.toNonIndexed());
    const out = mergeGeometries(arr, false);
    arr.forEach((g) => g.dispose());
    if (out) this.geos.push(out);
    return out;
  }

  private buildYard() {
    // No slab: the park lawn is the yard. One red tool chest stays at the
    // start ring; the strip cars and their parts are run-only (runGroup).
    const parts: THREE.BufferGeometry[] = [];
    const chest = new THREE.BoxGeometry(1.5, 0.9, 0.7); chest.translate(CX, 0.45, CZ + 4.2); parts.push(chest);
    const lid = new THREE.BoxGeometry(1.56, 0.12, 0.76); lid.translate(CX, 0.94, CZ + 4.2); parts.push(lid);
    const handle = new THREE.BoxGeometry(0.5, 0.08, 0.1); handle.translate(CX, 1.06, CZ + 4.2); parts.push(handle);
    const geo = this.merged(parts);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a2f26, roughness: 0.5, metalness: 0.5 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildCar(i: number): StripCar {
    const [ox, oz] = CAR_OFFSETS[i]; const x = CX + ox, z = CZ + oz;
    const wheelsFirst = i % 2 === 0;
    const order: Part[] = wheelsFirst ? ['wheels', 'doors', 'engine'] : ['doors', 'wheels', 'engine'];
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.name = `strip-car-${i}`;
    const bodyParts: THREE.BufferGeometry[] = [];
    const lower = new THREE.BoxGeometry(1.9, 0.7, 4.4); lower.translate(0, 0.65, 0); bodyParts.push(lower);
    const cabin = new THREE.BoxGeometry(1.7, 0.65, 2.1); cabin.translate(0, 1.3, 0.25); bodyParts.push(cabin);
    const hood = new THREE.BoxGeometry(1.6, 0.35, 1.1); hood.translate(0, 1.08, -1.55); bodyParts.push(hood);
    const bodyGeo = this.merged(bodyParts);
    if (bodyGeo) {
      const body = new THREE.Mesh(bodyGeo, mats.std({ color: COLORS[i], roughness: 0.45, metalness: 0.5 }));
      body.castShadow = false; body.receiveShadow = true;
      g.add(body);
    }
    const wheelParts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.95, 0.95]) for (const sz of [-1.45, 1.45]) {
      const w = new THREE.CylinderGeometry(0.38, 0.38, 0.28, 12);
      w.rotateZ(Math.PI / 2); w.translate(sx, 0.38, sz); wheelParts.push(w);
    }
    const wheelGeo = this.merged(wheelParts);
    const wheels = new THREE.Mesh(wheelGeo ?? this.geo(new THREE.BoxGeometry(0.3, 0.7, 0.7)), mats.std({ color: 0x141414, roughness: 0.95 }));
    wheels.castShadow = false;
    if (wheelsFirst) wheels.scale.y = 0.6;
    g.add(wheels);
    const doorParts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.98, 0.98]) {
      const d = new THREE.BoxGeometry(0.12, 1.05, 1.5); d.translate(sx, 0.95, 0.25); doorParts.push(d);
    }
    const doorGeo = this.merged(doorParts);
    const doors = new THREE.Mesh(doorGeo ?? this.geo(new THREE.BoxGeometry(0.12, 1.05, 1.5)), mats.std({ color: COLORS[i], roughness: 0.5, metalness: 0.4 }));
    doors.castShadow = false;
    if (!wheelsFirst) doors.position.x = 0.22;
    g.add(doors);
    const engine = new THREE.Mesh(this.geo(new THREE.BoxGeometry(1.2, 0.5, 0.9)), mats.std({ color: 0x3a3f45, roughness: 0.35, metalness: 0.85 }));
    engine.position.set(0, 1.35, -1.55); engine.castShadow = false;
    g.add(engine);
    this.runGroup.add(g);
    return { x, z, order, stage: 0, group: g, wheels, doors, engine, done: false, dropT: 0 };
  }

  private refreshCar(c: StripCar) {
    const taken = (p: Part) => c.stage > c.order.indexOf(p);
    c.wheels.visible = !taken('wheels');
    c.doors.visible = !taken('doors');
    c.engine.visible = !taken('engine');
    c.group.visible = !c.done;
    const ci = this.cars.indexOf(c);
    for (let pi = 0; pi < 3; pi++) {
      const k = ci * 3 + pi;
      if (taken(PARTS[pi])) {
        _e.set(0, pi * 0.7, 0); _q.setFromEuler(_e);
        _p.set(c.x - 3.2 + pi * 1.1, 0.35, c.z + 3.2);
        _m.compose(_p, _q, _s.set(1, 1, 1));
      } else {
        _m.makeTranslation(c.x, -10, c.z);
      }
      this.partsBatch.setMatrixAt(k, _m);
    }
  }

  private refreshAllParts() { for (const c of this.cars) this.refreshCar(c); }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 8 || h >= 18) { this.game.hud.toast('YARD CLOSED', 'Strip hours 08:00 to 18:00'); return; }
    const scrap = this.game.feature<{ debug?: () => unknown }>('ScrapYard');
    const vehicles = (this.game as any).vehicles as unknown[] | undefined;
    if (!scrap && !(vehicles && vehicles.length)) this.game.hud.toast('LOCAL WRECKS', 'Using the parked strip cars');
    for (const c of this.cars) { c.stage = 0; c.done = false; c.dropT = 0; c.group.rotation.set(0, 0, 0); c.group.position.y = 0; }
    this.refreshAllParts();
    this.runGroup.visible = true;
    this.running = true; this.idx = 0; this.timeLeft = RUN_TIME; this.acc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-it-in-order', text: 'Strip 5 cars in order - engine last' });
    this.game.hud.toast('STRIP IT IN ORDER', 'Wheels or doors first - read the damage. Engine last.');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.setHud('');
    this.carRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'strip-it-in-order' });
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy(): boolean { return this.running; }

  private clue(c: StripCar): string {
    if (c.order[0] === 'wheels') return 'Flat tyres - wheels first, then doors, engine last';
    return 'Doors hanging - doors first, then wheels, engine last';
  }

  private take(c: StripCar, part: Part) {
    if (!this.running || this.cars[this.idx] !== c || c.done) return;
    const want = c.order[c.stage];
    if (part === want) {
      c.stage++;
      this.refreshCar(c);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
      if (c.stage >= 3) {
        c.done = true;
        this.refreshCar(c);
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'strip car' });
        this.game.hud.toast(`CAR STRIPPED ${this.idx + 1}/5`, `+${PAY.job} dollars`);
        this.idx++;
        if (this.idx >= CAR_COUNT) {
          this.running = false;
          this.runGroup.visible = false;
          this.setHud('');
          this.carRing.setVisible(false);
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'strip gig complete' });
          this.game.bus.emit('mission', { kind: 'pass', id: 'strip-it-in-order' });
          this.game.hud.toast('GIG COMPLETE', `All 5 cars - +${PAY.gig} dollars bonus`);
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
        }
      }
    } else {
      c.dropT = 1.2;
      c.stage = 0;
      this.refreshCar(c);
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CHASSIS DROPPED', `Wrong part first - car reset, -10 s`);
      this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 8 && hour < 18;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && onFoot) {
      if (!this.running && open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        interact.offer({ id: 'strip-it-in-order-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
          label: `Start strip - 5 cars, ${PAY.gig} dollars gig`, act: () => this.start() });
      }
      if (this.running) {
        const c = this.cars[this.idx];
        if (c && !c.done) {
          const d2 = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
          if (d2 < 100) {
            interact.offer({ id: `strip-${this.idx}-wheels`, x: c.x, y: 1, z: c.z + 2.6, r: 3.2, priority: 6, label: 'Strip wheels', act: () => this.take(c, 'wheels') });
            interact.offer({ id: `strip-${this.idx}-doors`, x: c.x + 2.2, y: 1, z: c.z, r: 3.2, priority: 6, label: 'Strip doors', act: () => this.take(c, 'doors') });
            interact.offer({ id: `strip-${this.idx}-engine`, x: c.x, y: 1, z: c.z - 2.6, r: 3.2, priority: 6, label: 'Pull engine', act: () => this.take(c, 'engine') });
          }
        }
      }
    }
    if (this.running) {
      this.timeLeft -= dt;
      const c = this.cars[this.idx];
      if (c && !c.done) {
        this.blip.x = c.x; this.blip.z = c.z;
        this.game.frameBlips.push(this.blip);
        this.carRing.setVisible(true);
        this.carRing.set(c.x, 0.06, c.z, 4 + Math.sin(this.game.time * 3) * 0.3);
        this.carRing.setColor(c.stage === 0 ? 0xffd23f : 0x3cdc5a);
      }
      if (this.timeLeft <= 0) {
        this.running = false;
        this.runGroup.visible = false;
        this.setHud('');
        this.carRing.setVisible(false);
        this.game.bus.emit('mission', { kind: 'fail', id: 'strip-it-in-order' });
        this.game.hud.toast('TIME UP', 'The yard crew took the rest');
      }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        const cur = this.cars[this.idx];
        if (this.running && cur && !cur.done) {
          const nearCar = (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 400;
          this.setHud(nearCar ? `STRIP ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s - ${this.clue(cur)}` : `STRIP ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left`);
        } else this.setHud('');
      }
    } else {
      this.setHud('');
      this.carRing.setVisible(false);
    }
    for (const c of this.cars) {
      if (c.dropT <= 0) continue;
      c.dropT -= dt;
      const k = Math.max(0, Math.min(1, c.dropT / 1.2));
      const s = Math.sin((1 - k) * Math.PI);
      c.group.rotation.z = s * 0.13;
      c.group.position.y = -s * 0.22;
      if (c.dropT <= 0) { c.group.rotation.z = 0; c.group.position.y = 0; }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, cars: this.cars.length,
      current: this.running ? this.idx + 1 : 0, timeLeft: Math.ceil(this.timeLeft), busy: this.running };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.partsBatch.dispose();
    this.startRing.remove(); this.carRing.remove();
    this.hud?.remove();
    delete (this.game as any).stripItInOrder;
  }
}
