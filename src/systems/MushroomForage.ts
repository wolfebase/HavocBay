import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = 205;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const TRAP_EVERY = 25;
const TRAP_LIFE = 20;
const TOTAL = 4;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < n.attributes.position.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz); if (ry) g.rotateY(ry); g.translate(x, y, z); return paint(g, hex);
}
function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r0, r1, h, seg).translate(x, y, z), hex);
}
function cone(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.ConeGeometry(r, h, seg).translate(x, y, z), hex);
}
// Road bands are 18 m wide at multiples of 82; keep every static part (and
// run-time picks) at least 13 m from a road centre so canopies (r 2.6) /
// trunks never stand on, or over, a driving lane.
function clearOfRoad(x: number, z: number): [number, number] {
  for (let k = -6; k <= 6; k++) {
    const c = 82 * k;
    if (Math.abs(x - c) < 13) x = c + (x >= c ? 13 : -13);
    if (Math.abs(z - c) < 13) z = c + (z >= c ? 13 : -13);
  }
  return [x, z];
}

export class MushroomForage implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private batch!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private trapRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7cff4d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private remaining = DURATION;
  private picks = 0;
  private targets: { x: number; z: number }[] = [];
  private lastPickAt = 0;
  private trap: { x: number; z: number; until: number; active: boolean } = { x: 0, z: 0, until: 0, active: false };
  private trapTimer = TRAP_EVERY;
  private hz = 0;
  private ped: CharacterModel | null = null;
  private pedX = CX + 20; private pedZ = CZ;
  private pedAngle = 0; private pedCaughtAt = -99;
  private decorSpots: { x: number; z: number; s: number }[] = [];

  constructor(private game: Game) {
    (game as any).mushroomForage = this;
    this.group.name = 'mushroom-forage';
    game.gfx.scene.add(this.group);
    this.buildDecor();
    this.batch = inst.batch('sphere', 12, { owner: this.group });
    for (let i = 5; i < 12; i++) {
      const a = i * 2.399, r = 12 + (i * 17) % 42;
      const [x, z] = clearOfRoad(CX + Math.cos(a) * r, CZ + Math.sin(a) * r);
      this.decorSpots.push({ x, z, s: 0.22 + (i % 3) * 0.05 });
      this.place(i, x, z, 0.22 + (i % 3) * 0.05);
      this.batch.handles[i].setColor(0x9a6b4a);
    }
    for (let i = 0; i < 4; i++) this.batch.handles[i].setVisible(false);
    this.batch.handles[4].setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7cff4d, owner: this.group });
    this.trapRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: 0xff3355, owner: this.group, visible: false });
    this.ped = new CharacterModel(MODELS['woman'] ?? MODELS[Object.keys(MODELS)[0]]);
    this.ped.applyLook(randomLook('casual', true, () => 0.31));
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#b6ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'forage', name: 'FORAGE', glyph: 'M', bg: '#2e6b34',
        rows: () => [
          { t: 'Mushroom glade', s: this.active ? `Pick ${this.picks} of ${TOTAL} - ${Math.ceil(this.remaining)}s left` : '06:00-18:00, on foot', c: '#b6ff9a' },
          { t: 'Start a forage', s: `${PAY.gig} dollars payout`, act: () => this.start() },
        ],
      });
    }
  }

  private buildDecor() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.4, r = 38 + (i % 3) * 16;
      const [x, z] = clearOfRoad(CX + Math.cos(a) * r, CZ + Math.sin(a) * r);
      parts.push(cyl(x, 2.2, z, 0.35, 0.5, 4.4, 0x6b4a2f));
      parts.push(cone(x, 6.4, z, 2.6, 5.2, 0x2f6b34));
      parts.push(cone(x, 8.6, z, 1.7, 3.4, 0x3f8a42));
    }
    for (let i = 0; i < 8; i++) {
      const a = i * 1.13 + 0.7, r = 8 + (i * 13) % 34;
      const [x, z] = clearOfRoad(CX + Math.cos(a) * r, CZ + Math.sin(a) * r);
      parts.push(cyl(x, 0.25, z, 1.6, 1.9, 0.5, 0x4a7a35));
    }
    parts.push(box(CX, 0.35, CZ, 5, 0.7, 3, 0x8a6a40, 0.3));
    parts.push(box(CX, 0.85, CZ, 4.4, 0.3, 2.4, 0x6b4a2f, 0.3));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private place(i: number, x: number, z: number, scale: number) {
    _v.set(x, scale * 0.8, z); _s.set(scale, scale * 0.75, scale);
    _m.compose(_v, _q.identity(), _s);
    this.batch.setMatrixAt(i, _m);
  }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= 6 && h < 18;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('TOO LATE', 'The glade is only open 06:00-18:00'); return; }
    this.targets = [];
    for (let i = 0; i < TOTAL; i++) {
      const a = Math.random() * Math.PI * 2, r = 14 + Math.random() * 38;
      const [tx, tz] = clearOfRoad(CX + Math.cos(a) * r, CZ + Math.sin(a) * r);
      this.targets.push({ x: tx, z: tz });
      this.place(i, this.targets[i].x, this.targets[i].z, 0.38);
      this.batch.handles[i].setColor(i === 0 ? 0x7cff4d : 0x4db84d);
      this.batch.handles[i].setVisible(true);
    }
    this.active = true;
    this.remaining = DURATION;
    this.picks = 0;
    this.lastPickAt = this.game.time;
    this.trapTimer = TRAP_EVERY;
    this.trap.active = false;
    this.pedCaughtAt = -99;
    this.batch.handles[4].setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'mushroom-forage', text: 'Cut 4 glowing mushrooms' });
    this.game.hud.toast('FORAGE STARTED', 'Cut the glowing mushrooms in order - the red ones bite');
    this.playSound('bong_001.ogg', 0.5);
  }

  private cut() {
    if (!this.active || this.picks >= TOTAL) return;
    const t = this.targets[this.picks];
    const p = this.game.player.position;
    if ((p.x - t.x) ** 2 + (p.z - t.z) ** 2 > 16) return;
    const fast = this.game.time - this.lastPickAt < 40;
    this.lastPickAt = this.game.time;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'mushroom stem' });
    this.game.hud.toast(fast ? 'FAST CUT' : 'STEM CUT', `+${pay} dollars${fast ? ' - quick pick bonus' : ''}`);
    this.playSound('bong_001.ogg', 0.4);
    this.batch.handles[this.picks].setVisible(false);
    this.picks++;
    if (this.picks >= TOTAL) { this.finish(true); return; }
    this.batch.handles[this.picks].setColor(0x7cff4d);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    for (let i = 0; i < TOTAL; i++) this.batch.handles[i].setVisible(false);
    this.batch.handles[4].setVisible(false);
    this.trap.active = false;
    this.trapRing?.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mushroom forage' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mushroom-forage' });
      this.game.hud.toast('FORAGE COMPLETE', `+${PAY.gig} dollars gig payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mushroom-forage' });
      this.game.hud.toast('FORAGE FAILED', 'The light faded on the glade');
    }
    this.playSound(ok ? 'bong_001.ogg' : 'click_001.ogg', 0.5);
  }

  private penalise(secs: number, msg: string, small: string) {
    this.remaining = Math.max(0, this.remaining - secs);
    this.game.hud.toast(msg, small);
    this.playSound('click_001.ogg', 0.5);
    if (this.remaining <= 0) this.finish(false);
  }

  private spawnTrap() {
    const a = Math.random() * Math.PI * 2, r = 12 + Math.random() * 30;
    [this.trap.x, this.trap.z] = clearOfRoad(CX + Math.cos(a) * r, CZ + Math.sin(a) * r);
    this.trap.until = this.game.time + TRAP_LIFE;
    this.trap.active = true;
    this.place(4, this.trap.x, this.trap.z, 0.45);
    this.batch.handles[4].setColor(0xff3355);
    this.batch.handles[4].setVisible(true);
    this.trapRing?.set(this.trap.x, 0.06, this.trap.z, 1.8);
    this.trapRing?.setVisible(true);
  }

  private playSound(file: string, volume: number) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      this.setHud('');
      if (onFoot && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'mushroom-forage-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start mushroom forage - ${PAY.gig} dollars payout`,
          act: () => this.start(),
        });
      } else if (onFoot && !this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400) {
        this.setHud('Mushroom glade - open 06:00-18:00');
      }
      this.ped?.update(dt);
      return;
    }

    this.remaining -= dt;
    if (this.remaining <= 0) { this.finish(false); return; }
    const cur = this.targets[this.picks];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: `mushroom-forage-${this.picks}`, x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 6, hold: HOLD_S,
          label: `Cut glowing mushroom ${this.picks + 1} of ${TOTAL}`,
          act: () => this.cut(),
        });
      }
    }
    this.setHud(`Mushrooms ${this.picks}/${TOTAL}  |  ${Math.ceil(this.remaining)}s left${this.trap.active ? '  |  POISON LOOKALIKE!' : ''}`);

    // rival forager patrols a circle around the glade
    this.pedAngle += dt * 0.045;
    const tx = CX + Math.cos(this.pedAngle) * 28;
    const tz = CZ + Math.sin(this.pedAngle) * 28;
    const dx = tx - this.pedX, dz = tz - this.pedZ;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      const sp = 2.4 * dt;
      this.pedX += (dx / len) * Math.min(sp, len);
      this.pedZ += (dz / len) * Math.min(sp, len);
      if (this.ped) {
        this.ped.object.position.set(this.pedX, 0, this.pedZ);
        this.ped.object.rotation.y = Math.atan2(dx, dz);
      }
    }
    if (this.ped) {
      this.ped.update(dt);
      if (this.game.time - this.pedCaughtAt > 8 && (p.x - this.pedX) ** 2 + (p.z - this.pedZ) ** 2 < 9) {
        this.pedCaughtAt = this.game.time;
        this.penalise(10, 'RIVAL FORAGER!', 'Caught within 3 m - 10 seconds lost');
      }
    }

    // 1 Hz trap logic: spawn every 25 s, bite if the player steps on it
    this.hz += dt;
    if (this.hz >= 1) {
      this.hz = 0;
      this.trapTimer -= 1;
      if (!this.trap.active && this.trapTimer <= 0) { this.spawnTrap(); this.trapTimer = TRAP_EVERY; }
      if (this.trap.active) {
        if (this.game.time >= this.trap.until) {
          this.trap.active = false;
          this.batch.handles[4].setVisible(false);
          this.trapRing?.setVisible(false);
        } else if ((p.x - this.trap.x) ** 2 + (p.z - this.trap.z) ** 2 < 6.25) {
          this.trap.active = false;
          this.batch.handles[4].setVisible(false);
          this.trapRing?.setVisible(false);
          this.game.hurtPlayer(10, 'poisonous mushroom');
          this.penalise(10, 'POISON LOOKALIKE!', 'Bitten - 10 HP and 10 seconds lost');
        }
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, picks: this.picks, remaining: Math.ceil(this.remaining) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.batch?.dispose();
    this.startRing?.remove();
    this.trapRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).mushroomForage;
  }
}
