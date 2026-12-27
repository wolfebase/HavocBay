import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -70;
const CZ = 152;
const SHIFT_LEN = 240;
const GOAL = 4;
const MAX_PEDS = 6;
const POST_R = 5;
const ESCAPE_RANGE = 4.5;
const SECURE_RANGE = 3.2;

interface Suspect {
  model: CharacterModel;
  x: number;
  z: number;
  heading: number;
  speed: number;
  dirT: number;
  car: number;
  marked: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = c.r;
    a[i * 3 + 1] = c.g;
    a[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n.hasAttribute('uv')) n.deleteAttribute('uv');
  return n;
}

function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

function dogGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(flat(g), hex)); return g; };
  add(new THREE.SphereGeometry(0.34, 12, 9).scale(0.92, 0.88, 1.5).translate(0, 0.44, 0), 0x2b2b30);
  add(new THREE.SphereGeometry(0.23, 12, 9).translate(0, 0.66, 0.48), 0x2b2b30);
  add(new THREE.BoxGeometry(0.19, 0.13, 0.24).translate(0, 0.6, 0.72), 0x111111);
  add(new THREE.SphereGeometry(0.05, 8, 6).translate(0, 0.63, 0.85), 0x111111);
  for (const s of [-1, 1]) {
    add(new THREE.SphereGeometry(0.035, 6, 5).translate(s * 0.11, 0.72, 0.66), 0x111111);
    add(new THREE.ConeGeometry(0.09, 0.26, 8).translate(s * 0.16, 0.86, 0.44), 0x111111);
    for (const zz of [0.32, -0.32]) add(new THREE.CylinderGeometry(0.055, 0.045, 0.44, 7).translate(s * 0.17, 0.22, zz), 0x2b2b30);
  }
  add(new THREE.BoxGeometry(0.36, 0.09, 0.14).translate(0, 0.62, 0.3), 0xffd23f);
  add(new THREE.CylinderGeometry(0.035, 0.02, 0.36, 6).rotateX(-0.7).translate(0, 0.56, -0.52), 0x111111);
  return mergeGeometries(parts, false);
}

export class K9Handler implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private dogGroup = new THREE.Group();
  private postRing: InstHandle;
  private markRing: InstHandle;
  private dogGeo: THREE.BufferGeometry | null = null;
  private suspects: Suspect[] = [];
  private cars: Vehicle[] = [];
  private carSpots: Array<[number, number]> = [
    [CX + 30, CZ - 24],
    [CX - 32, CZ + 20],
  ];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private secured = 0;
  private escaped = 0;
  private respawnT = 0;
  private dogX = CX;
  private dogZ = CZ + 2;
  private dogYaw = Math.PI;
  private dogSpeed = 0;
  private barkCd = 0;

  constructor(private game: Game) {
    (game as any).k9Handler = this;
    this.group.name = 'k9-handler';
    this.game.gfx.scene.add(this.group);
    this.dogGroup.name = 'k9-dog';
    this.dogGroup.visible = false;
    this.game.gfx.scene.add(this.dogGroup);
    this.buildPost();
    this.buildDog();
    this.postRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: POST_R, color: 0xffd23f, owner: this.group });
    this.markRing = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2.2, color: 0xff4444, owner: this.group });
    this.markRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => {
      if (!this.disposed && this.active) this.endShift(false);
    });
  }

  busy(): boolean {
    return this.active;
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible || this.dogGroup.visible,
      secured: this.secured,
      escaped: this.escaped,
      suspects: this.suspects.length,
      cars: this.cars.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      dogX: Math.round(this.dogX),
      dogZ: Math.round(this.dogZ),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    box(parts, CX, gy + 1.1, CZ, 6, 2.2, 4, 0x3a4a5a);
    box(parts, CX, gy + 2.35, CZ, 6.8, 0.3, 4.8, 0x22282e);
    box(parts, CX - 2.4, gy + 1.1, CZ + 2.15, 1.6, 2.1, 0.15, 0x1c2026);
    box(parts, CX + 2.3, gy + 1.9, CZ + 2.05, 1.4, 0.8, 0.12, 0xffd23f);
    box(parts, CX + 3.4, gy + 0.4, CZ + 3.2, 0.9, 0.8, 0.9, 0x8a6a40);
    box(parts, CX + 4.3, gy + 0.35, CZ + 3.4, 0.7, 0.7, 0.7, 0x6b4a2e);
    box(parts, CX - 3.6, gy + 0.5, CZ + 2.8, 1.8, 1.0, 1.1, 0x7a7f88);
    box(parts, CX - 3.6, gy + 1.15, CZ + 2.8, 1.9, 0.12, 1.2, 0x39404a);
    box(parts, CX + 1.2, gy + 0.3, CZ - 2.6, 1.6, 0.6, 0.8, 0x9a8a68);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDog() {
    this.dogGeo = dogGeometry();
    if (!this.dogGeo) return;
    const mesh = new THREE.Mesh(this.dogGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.scale.setScalar(1.25);
    this.dogGroup.add(mesh);
    this.realHerd = dress([this.dogGroup], 'dog', { trial: true, owner: this.dogGroup, scale: 1.2, colors: [0x35353c] });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 18;
  }

  private startShift() {
    if (this.active || this.disposed || !this.openHours()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 12) {
      this.game.hud.toast('K-9 POST', 'Go to the harbour K-9 post to start a shift');
      return;
    }
    this.active = true;
    this.timeLeft = SHIFT_LEN;
    this.secured = 0;
    this.escaped = 0;
    this.respawnT = 0;
    this.barkCd = 0;
    this.dogX = this.game.player.position.x + 2;
    this.dogZ = this.game.player.position.z + 2;
    this.dogGroup.visible = true;
    for (const spot of this.carSpots) {
      try {
        const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(spot[0], 0.9, spot[1]), Math.random() * Math.PI * 2, 0xc0392b);
        v.input.handbrake = true;
        this.cars.push(v);
      } catch { /* car optional: suspects still flee */ }
    }
    for (let i = 0; i < GOAL; i++) this.spawnSuspect(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'k9-handler', text: 'K-9 handler shift: secure 4 suspects' });
    this.game.bus.emit('toast', { big: 'K-9 SHIFT STARTED', small: `Secure ${GOAL} suspects in ${SHIFT_LEN / 60} minutes - your dog will mark them` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnSuspect(slot: number) {
    if (this.suspects.length >= MAX_PEDS) return;
    const angle = (slot / GOAL) * Math.PI * 2 + Math.random() * 0.5;
    const dist = 26 + Math.random() * 16;
    const x = CX + Math.cos(angle) * dist;
    const z = CZ + Math.sin(angle) * dist;
    if (this.isWater(x, z)) return;
    const female = slot % 2 === 1;
    const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    model.applyLook(randomLook('gang', female, () => 0.13 + slot * 0.19));
    model.object.position.set(x, this.ground(x, z), z);
    model.whenReady.then(() => {
      if (!this.disposed) {
        try { model.play('run', 0); } catch { /* clip optional */ }
      }
    }).catch(() => {});
    this.group.add(model.object);
    this.suspects.push({
      model, x, z,
      heading: angle + Math.PI / 2,
      speed: 4.3 + Math.random() * 0.5,
      dirT: 5 + Math.random() * 3,
      car: slot % Math.max(1, this.cars.length),
      marked: false,
    });
  }

  private removeSuspect(s: Suspect) {
    const i = this.suspects.indexOf(s);
    if (i >= 0) this.suspects.splice(i, 1);
    this.group.remove(s.model.object);
  }

  private secure(s: Suspect) {
    if (!this.active || this.suspects.indexOf(s) < 0) return;
    this.removeSuspect(s);
    this.secured++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'k9 secure suspect' });
    this.game.bus.emit('toast', { big: 'SUSPECT SECURED', small: `+${PAY.petty} dollars - ${this.secured}/${GOAL}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(s.x, 1, s.z) });
    if (this.secured >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'k9 handler shift complete' });
      this.game.hud.toast('SHIFT COMPLETE', `All ${GOAL} secured - bonus +${PAY.job} dollars`);
      this.endShift(true);
    }
  }

  private escape(s: Suspect) {
    if (!this.active || this.suspects.indexOf(s) < 0) return;
    this.removeSuspect(s);
    this.escaped++;
    this.timeLeft = Math.max(0, this.timeLeft - 20);
    this.game.hud.toast('SUSPECT ESCAPED', 'Getaway car reached - 20 seconds lost');
    if (this.suspects.length < GOAL) this.respawnT = 6;
  }

  private endShift(success: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const s of [...this.suspects]) this.removeSuspect(s);
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
    this.dogGroup.visible = false;
    this.markRing.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'k9-handler' });
    if (!success && this.secured < GOAL) {
      this.game.hud.toast('SHIFT OVER', `Secured ${this.secured}/${GOAL} - petty pay already banked`);
    }
  }

  private pickHeading(s: Suspect) {
    const fromPost = Math.hypot(s.x - CX, s.z - CZ);
    if (fromPost > 130) {
      s.heading = Math.atan2(CX - s.x, CZ - s.z);
      return;
    }
    if (fromPost < 20) {
      s.heading = Math.atan2(s.x - CX, s.z - CZ) + (Math.random() - 0.5) * 0.8;
      return;
    }
    const car = this.cars[s.car % Math.max(1, this.cars.length)];
    if (car && !car.destroyed && Math.random() < 0.55) {
      s.heading = Math.atan2(car.position.x - s.x, car.position.z - s.z);
      return;
    }
    s.heading += (Math.random() - 0.5) * 2.4;
  }

  private updateSuspects(dt: number) {
    for (const s of [...this.suspects]) {
      s.dirT -= dt;
      if (s.dirT <= 0) {
        s.dirT = 8;
        this.pickHeading(s);
      }
      const dogD = Math.hypot(s.x - this.dogX, s.z - this.dogZ);
      const wasMarked = s.marked;
      s.marked = dogD < 5;
      if (s.marked && !wasMarked && this.barkCd <= 0) {
        this.barkCd = 3;
        this.game.bus.emit('bark', { text: 'WOOF! MARKED!', position: new THREE.Vector3(s.x, 1, s.z), kind: 'dog' });
      }
      const speed = s.speed * (s.marked ? 0.82 : 1);
      const nx = s.x + Math.sin(s.heading) * speed * dt;
      const nz = s.z + Math.cos(s.heading) * speed * dt;
      if (this.isWater(nx, nz)) {
        s.heading += Math.PI;
        s.dirT = Math.min(s.dirT, 1);
      } else {
        s.x = nx;
        s.z = nz;
      }
      s.model.object.position.set(s.x, this.ground(s.x, s.z), s.z);
      s.model.object.rotation.y = s.heading;
      if (s.model.ready) s.model.locomote(speed);
      s.model.update(dt);
      const car = this.cars[s.car % Math.max(1, this.cars.length)];
      if (car && !car.destroyed && Math.hypot(car.position.x - s.x, car.position.z - s.z) < ESCAPE_RANGE) {
        this.escape(s);
        continue;
      }
    }
  }

  private updateDog(dt: number) {
    let target: Suspect | null = null;
    let best = Infinity;
    for (const s of this.suspects) {
      const d = Math.hypot(s.x - this.dogX, s.z - this.dogZ);
      if (d < best) {
        best = d;
        target = s;
      }
    }
    let tx: number;
    let tz: number;
    if (target) {
      tx = target.x + Math.sin(target.heading) * 4;
      tz = target.z + Math.cos(target.heading) * 4;
    } else {
      const p = this.game.player.position;
      tx = p.x - Math.sin(this.game.player.facing) * 3;
      tz = p.z - Math.cos(this.game.player.facing) * 3;
    }
    const d = Math.hypot(tx - this.dogX, tz - this.dogZ);
    this.dogSpeed = d > 10 ? 7.8 : d > 4 ? 6 : 4.2;
    if (d > 0.3) {
      const step = Math.min(d, this.dogSpeed * dt);
      const nx = this.dogX + ((tx - this.dogX) / d) * step;
      const nz = this.dogZ + ((tz - this.dogZ) / d) * step;
      if (!this.isWater(nx, nz)) {
        this.dogX = nx;
        this.dogZ = nz;
      }
      const want = Math.atan2(tx - this.dogX, tz - this.dogZ);
      let dy = want - this.dogYaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.dogYaw += dy * Math.min(1, 10 * dt);
    } else {
      this.dogSpeed = 0;
    }
    this.dogGroup.position.set(this.dogX, this.ground(this.dogX, this.dogZ) + (this.dogSpeed > 0.5 ? Math.abs(Math.sin(this.game.time * 9)) * 0.05 : 0), this.dogZ);
    this.dogGroup.rotation.set(0, this.dogYaw, this.dogSpeed > 0.5 ? Math.sin(this.game.time * 9) * 0.05 : 0);
  }

  update(dt: number) {
    if (this.disposed) return;
    this.barkCd = Math.max(0, this.barkCd - dt);
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 320;
    if (!this.active && camFar) {
      this.group.visible = false;
      this.dogGroup.visible = false;
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPost = Math.hypot(p.x - CX, p.z - CZ) < 6;
    const interact = (this.game as any).interact;

    if (!this.active) {
      this.markRing.setVisible(false);
      this.postRing.setColor(this.openHours() ? 0xffd23f : 0x666666);
      this.postRing.set(CX, this.ground(CX, CZ) + 0.06, CZ, POST_R);
      if (!camFar && Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
      if (nearPost && !this.game.player.vehicle && !this.game.dead && this.openHours() && interact?.offer) {
        interact.offer({
          id: 'k9-handler-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
          label: `Start K-9 shift - secure ${GOAL} suspects, all four pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud(nearPost && !this.openHours() ? 'K-9 POST CLOSED - hours 08:00 to 18:00' : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.endShift(false);
      return;
    }
    if (this.respawnT > 0 && (this.respawnT -= dt) <= 0 && this.suspects.length < GOAL && this.suspects.length < MAX_PEDS) {
      this.spawnSuspect(this.secured + this.escaped);
    }
    this.updateSuspects(dt);
    this.updateDog(dt);

    let focus: Suspect | null = null;
    for (const s of this.suspects) {
      if (!focus) focus = s;
      else if (s.marked && !focus.marked) focus = s;
    }
    if (focus) {
      this.blip.x = focus.x;
      this.blip.z = focus.z;
      this.blip.color = focus.marked ? '#ff4444' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    const marked = this.suspects.find((s) => s.marked) ?? null;
    if (marked) {
      this.markRing.setVisible(true);
      this.markRing.set(marked.x, this.ground(marked.x, marked.z) + 0.07, marked.z, 2.2 + Math.sin(this.game.time * 6) * 0.35);
    } else {
      this.markRing.setVisible(false);
    }

    let nearest: Suspect | null = null;
    let nd = SECURE_RANGE;
    for (const s of this.suspects) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < nd) {
        nd = d;
        nearest = s;
      }
    }
    if (nearest && !this.game.player.vehicle && !this.game.dead && interact?.offer) {
      const s = nearest;
      interact.offer({
        id: 'k9-secure', x: s.x, y: 1, z: s.z, r: SECURE_RANGE, priority: 6, hold: 1,
        label: nearest.marked ? 'Hold to secure marked suspect' : 'Hold to secure suspect',
        act: () => this.secure(s),
      });
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`K-9 SHIFT ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}  SECURED ${this.secured}/${GOAL}  ESCAPED ${this.escaped}${marked ? '  DOG MARKING' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    if (this.active) {
      this.active = false;
      for (const s of [...this.suspects]) this.group.remove(s.model.object);
      this.suspects.length = 0;
    }
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dogGroup);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    if (this.dogGeo) {
      this.dogGeo.dispose();
      this.dogGeo = null;
    }
    this.postRing.remove();
    this.markRing.remove();
    this.hud?.remove();
    delete (this.game as any).k9Handler;
  }
}
