/**
 * S1203 - Cloud Farm Milk Run. The real Cloud Farm sits at (-520, 1850) and
 * Balloon Rides at (246, 369), so this run builds its own merged cloud deck
 * on the free lot at (-220, -188) and only checks both via `?.` as a courtesy.
 * On foot, 11:00-16:00: a 4-minute run milks 4 cloud cows in order - hold
 * 1.5 s at each for PAY.petty (double under 40 s per bucket), PAY.gig for
 * all 4. The deck drifts every 25 s (milking mid-drift costs 10 s) and a
 * rival farmer ped races the same cows (being overtaken costs 10 s).
 * One merged kit, one shared cow geometry (4 meshes), one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -220, CZ = -188;
const NEAR = 180;
const DURATION = 240, HOLD = 1.5, DRIFT_EVERY = 25, DRIFT_LEN = 4, DOUBLE_UNDER = 40;
const COWS: { dx: number; dz: number; name: string }[] = [
  { dx: -10, dz: -10, name: 'Cumulus' },
  { dx: 10, dz: -10, name: 'Stratus' },
  { dx: -10, dz: 10, name: 'Cirrus' },
  { dx: 10, dz: 10, name: 'Nimbus' },
];
const RIVAL_SPEED = 2.8, RIVAL_DWELL = 3;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz); if (ry) g.rotateY(ry); g.translate(x, y, z); list.push(tint(flat(g), hex));
}
function sph(list: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, hex: number) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.translate(x, y, z); list.push(tint(flat(g), hex));
}
function cyl(list: THREE.BufferGeometry[], x: number, y: number, z: number, rt: number, rb: number, h: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); list.push(tint(flat(g), hex));
}

export class CloudFarmMilkRun implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private ring!: InstHandle;
  private signMat = mats.unique({ color: 0x22333a, emissive: 0x9fe8ff, emissiveIntensity: 0.8, roughness: 0.6 });
  private cowMeshes: THREE.Mesh[] = [];
  private rival: CharacterModel;
  private gy = 2;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private active = false;
  private idx = 0;
  private milked = 0;
  private endsAt = 0;
  private nextDriftAt = 0;
  private driftUntil = 0;
  private drifts = 0;
  private cowAt = 0;
  private nextAt = 0;
  private acc = 0;
  private driftX = 0; private driftZ = 0;
  private driftTx = 0; private driftTz = 0;
  private rivalIdx = 0;
  private rivalDone = 0;
  private rivalDwell = 0;
  private disposed = false;
  private farmKnown = false;
  private balloonKnown = false;

  constructor(private game: Game) {
    (game as any).cloudFarmMilkRun = this;
    this.group.name = 'cloud-farm-milk-run';
    this.set.name = 'cloud-farm-milk-run-set';
    this.group.add(this.set);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 2 */ }
    this.farmKnown = this.knows((game as any).cloudFarm);
    this.balloonKnown = this.knows((game as any).balloonRides);
    this.buildKit();
    this.buildGate();
    this.buildCows();
    this.realHerd = dress(this.cowMeshes, 'cow', { trial: true, owner: this.set });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('worker', false, () => 0.42));
    const r0 = this.cowPos(0);
    this.rival.object.position.set(r0.x, this.gy, r0.z);
    this.rival.object.visible = false;
    this.rival.whenReady.then(() => this.rival.play('idle', 0)).catch(() => {});
    this.set.add(this.rival.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff2b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'cloudfarmmilk', name: 'CLOUD FARM', glyph: 'C', bg: '#22333a',
        rows: () => [
          { t: 'Milk Run', s: this.active ? `${this.milked}/4 milked - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Cloud deck 11:00-16:00 at -220, -188`, c: '#ffd23f' },
          { t: this.active ? 'Run live' : 'Start the milk run', s: this.active ? `Finish pays ${PAY.gig} dollars` : `4 cows, each ${PAY.petty} dollars (double under 40 s)`, act: () => this.start() },
        ],
      });
    }
    game.gfx.scene.add(this.group);
    this.set.visible = false;
  }

  busy() { return this.active; }

  private knows(v: unknown): boolean {
    const f = v as { debug?: unknown } | undefined;
    if (!f || typeof f.debug !== 'function') return false;
    try { return (f.debug as () => unknown).call(f) != null; } catch { return false; }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 16; }
  private cowPos(i: number): { x: number; z: number } { return { x: CX + COWS[i].dx + this.driftX, z: CZ + COWS[i].dz + this.driftZ }; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    // Cloud deck: puffy white cloud base under a wooden plank platform (27 m, inside the 28 m lot).
    for (const [dx, dz, r] of [[-8, -6, 3.2], [-2, -7, 3.6], [3, -6, 3.4], [8, -5, 3.0], [-7, 1, 3.8], [0, 1.5, 4.0], [7, 1, 3.8], [-6, 7, 3.2], [0, 7, 3.6], [6, 6, 3.0]] as const)
      sph(parts, CX + dx, gy + 0.4, CZ + dz, r, 0xf4fbff);
    for (let x = -13.5; x <= 13.6; x += 2.1) box(parts, CX + x, gy + 0.55, CZ, 2.0, 0.28, 27, 0x9a6f42);
    box(parts, CX, gy + 0.42, CZ - 13.5, 27, 0.3, 0.5, 0x6a4a2a);
    box(parts, CX, gy + 0.42, CZ + 13.5, 27, 0.3, 0.5, 0x6a4a2a);
    box(parts, CX - 13.5, gy + 0.42, CZ, 0.5, 0.3, 27, 0x6a4a2a);
    box(parts, CX + 13.5, gy + 0.42, CZ, 0.5, 0.3, 27, 0x6a4a2a);
    // Fence posts + rail around the deck edge.
    for (let i = -6; i <= 6; i += 2) {
      box(parts, CX + i * 2, gy + 1.1, CZ - 13.5, 0.16, 1.6, 0.16, 0x8a6238);
      box(parts, CX + i * 2, gy + 1.1, CZ + 13.5, 0.16, 1.6, 0.16, 0x8a6238);
    }
    box(parts, CX, gy + 1.7, CZ - 13.5, 27, 0.12, 0.12, 0x8a6238);
    box(parts, CX, gy + 1.7, CZ + 13.5, 27, 0.12, 0.12, 0x8a6238);
    // Milking shed: cream walls, red roof, door, window.
    box(parts, CX, gy + 1.6, CZ + 10.5, 9, 3.2, 4.5, 0xe8e0c8);
    box(parts, CX, gy + 3.35, CZ + 10.5, 10, 0.22, 6, 0x8a3a3a);
    box(parts, CX, gy + 3.75, CZ + 10.5, 9.4, 0.7, 5.4, 0xb03a2e);
    box(parts, CX - 2.2, gy + 1.1, CZ + 12.85, 1.4, 2.2, 0.1, 0x6a4a2a);
    box(parts, CX + 2.4, gy + 1.8, CZ + 12.85, 1.6, 1.1, 0.1, 0x9fd8ff);
    // Buckets, feed crates and a hay bale near the shed.
    for (const dx of [-4.5, -3.4, -2.3]) cyl(parts, CX + dx, gy + 0.95, CZ + 8, 0.34, 0.28, 0.55, 0xb8bcc2);
    box(parts, CX + 5.5, gy + 0.7, CZ + 8, 1.8, 1.2, 1.2, 0x9a7a4a);
    box(parts, CX + 5.5, gy + 1.7, CZ + 8, 1.8, 0.12, 1.2, 0x7a5a30);
    cyl(parts, CX - 6.5, gy + 0.65, CZ + 8, 0.65, 0.65, 1.4, 0xd8b45a, 12);
    // Rain barrel and a water trough at the north edge.
    cyl(parts, CX - 12, gy + 1.1, CZ - 11, 0.5, 0.45, 2.2, 0x2a8a9a, 12);
    box(parts, CX + 6, gy + 0.8, CZ - 11, 4.4, 0.7, 1.1, 0x8a6238);
    box(parts, CX + 6, gy + 1.18, CZ - 11, 4.2, 0.1, 0.95, 0x9fd8ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.castShadow = false; mesh.name = 'cloud-deck-kit';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.1), this.signMat);
    sign.position.set(CX, gy + 2.4, CZ + 13.1); sign.castShadow = false;
    this.set.add(sign);
  }

  private buildGate() {
    // The only thing left on the lawn when no run is live: a wooden gate
    // with a milk churn beside it on the south edge of the old deck.
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    box(parts, CX - 1.4, gy + 0.55, CZ + 14.2, 0.14, 1.1, 0.14, 0x8a6238);
    box(parts, CX + 1.4, gy + 0.55, CZ + 14.2, 0.14, 1.1, 0.14, 0x8a6238);
    box(parts, CX, gy + 1.02, CZ + 14.2, 2.9, 0.1, 0.1, 0xa8793f);
    box(parts, CX, gy + 0.62, CZ + 14.2, 2.9, 0.1, 0.1, 0xa8793f);
    cyl(parts, CX + 2.3, gy + 0.42, CZ + 14.2, 0.32, 0.26, 0.85, 0xb8bcc2, 12);
    cyl(parts, CX + 2.3, gy + 0.9, CZ + 14.2, 0.2, 0.32, 0.14, 0x9aa2ad, 12);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'cloud-farm-gate';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCows() {
    const p: THREE.BufferGeometry[] = [];
    // Cow body built once at the origin, facing +Z; the 4 meshes share it.
    const body = new THREE.BoxGeometry(1.15, 1.15, 1.9); body.translate(0, 1.15, 0); p.push(tint(flat(body), 0xf2f0e8));
    box(p, -0.3, 1.35, 0.5, 0.7, 0.7, 0.8, 0x6a4a3a);
    box(p, 0.25, 1.25, -0.5, 0.55, 0.55, 0.7, 0x6a4a3a);
    box(p, 0, 1.25, 1.05, 0.62, 0.62, 0.55, 0xe8d8b8); // head
    box(p, -0.42, 1.35, 1.0, 0.22, 0.16, 0.3, 0xf2f0e8); // ears
    box(p, 0.42, 1.35, 1.0, 0.22, 0.16, 0.3, 0xf2f0e8);
    cyl(p, -0.18, 1.62, 1.05, 0.05, 0.05, 0.35, 0xf2e8d0, 6);
    cyl(p, 0.18, 1.62, 1.05, 0.05, 0.05, 0.35, 0xf2e8d0, 6);
    box(p, 0, 0.85, 1.35, 0.4, 0.5, 0.25, 0xd8b89a); // muzzle
    sph(p, 0, 0.78, -0.95, 0.3, 0x6a4a3a); // tail head
    for (const [lx, lz] of [[-0.42, 0.7], [0.42, 0.7], [-0.42, -0.7], [0.42, -0.7]] as const)
      box(p, lx, 0.4, lz, 0.22, 0.8, 0.22, 0xf2f0e8);
    sph(p, 0, 0.55, -0.35, 0.28, 0xe8a0b8); // udder
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mat = mats.std({ vertexColors: true, roughness: 0.85 });
    for (let i = 0; i < COWS.length; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.name = 'cloud-cow-' + i;
      m.castShadow = false; m.receiveShadow = true;
      const cp = this.cowPos(i);
      m.position.set(cp.x, this.gy + 0.7, cp.z);
      m.rotation.y = Math.atan2(-COWS[i].dx, -COWS[i].dz);
      this.set.add(m);
      this.cowMeshes.push(m);
    }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'DECK CLOSED', small: 'The milk run runs 11:00-16:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'DECK', small: 'The cows reset in a moment' }); return; }
    this.set.visible = true;
    this.active = true;
    this.idx = 0; this.milked = 0; this.drifts = 0;
    this.endsAt = this.game.time + DURATION;
    this.nextDriftAt = this.game.time + DRIFT_EVERY;
    this.driftUntil = 0; this.driftX = 0; this.driftZ = 0; this.driftTx = 0; this.driftTz = 0;
    this.cowAt = this.game.time;
    this.rivalIdx = 0; this.rivalDone = 0; this.rivalDwell = 0;
    this.acc = 0;
    const r0 = this.cowPos(0);
    this.rival.object.position.set(r0.x, this.gy, r0.z);
    this.rival.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-farm-milk-run', text: 'Milk 4 cloud cows in 4 minutes - beat the rival farmer' });
    this.game.bus.emit('toast', { big: 'MILK RUN LIVE', small: `4 minutes - hold ${HOLD} s per cow, finish pays ${PAY.gig} dollars` });
    this.playSound();
  }

  private milk(i: number) {
    if (!this.active || i !== this.idx) return;
    const fast = this.game.time - this.cowAt < DOUBLE_UNDER;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.game.time < this.driftUntil) {
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'MILKED MID-DRIFT', small: 'The deck was drifting - 10 s off the clock' });
    }
    this.milked++;
    this.game.bus.emit('cash', { amount: pay, reason: 'cloud cow milked' });
    this.game.bus.emit('toast', { big: `COW ${i + 1}/4 MILKED`, small: `+${pay} dollars${fast ? ' (under 40 s - double!)' : ''} - ${COWS[i].name}` });
    this.playSound();
    this.idx++;
    this.cowAt = this.game.time;
    if (this.idx >= COWS.length) this.finish(true);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.set.visible = false;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.rival.object.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cloud farm milk run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-farm-milk-run' });
      this.game.bus.emit('toast', { big: 'BARN FULL!', small: `All 4 cows - bonus +${PAY.gig} dollars, rival beat ${this.rivalDone}/4` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cloud-farm-milk-run' });
      this.game.bus.emit('toast', { big: this.rivalDone >= COWS.length ? 'RIVAL WINS' : 'TIME UP', small: `${this.milked} of 4 cows milked` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const near = camD2 < NEAR * NEAR || this.active;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // Idle cows bob gently; current cow bobs a touch faster while a run is live.
    for (let i = 0; i < this.cowMeshes.length; i++) {
      const m = this.cowMeshes[i];
      m.position.x = CX + COWS[i].dx + this.driftX;
      m.position.z = CZ + COWS[i].dz + this.driftZ;
      m.position.y = this.gy + 0.7 + Math.sin(this.game.time * (i === this.idx && this.active ? 3.2 : 1.6) + i * 1.7) * 0.035;
      m.rotation.y = Math.atan2(-COWS[i].dx, -COWS[i].dz) + (this.game.time < this.driftUntil ? Math.sin(this.game.time * 2) * 0.08 : 0);
    }
    if (!this.active) {
      this.ring.setVisible(false);
      this.setHud(this.open() ? '' : 'CLOUD FARM DECK - milk run 11:00-16:00');
      if (this.open() && onFoot && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'cloud-farm-milk-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start the milk run - 4 cows, finish ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.game.dead || this.game.time >= this.endsAt) { this.finish(false); return; }
    // 1 Hz drift check: every DRIFT_EVERY s the deck drifts for DRIFT_LEN s.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.game.time >= this.nextDriftAt) {
        this.drifts++;
        this.nextDriftAt = this.game.time + DRIFT_EVERY;
        this.driftUntil = this.game.time + DRIFT_LEN;
        this.driftTx = (Math.random() - 0.5) * 3;
        this.driftTz = (Math.random() - 0.5) * 3;
        this.game.bus.emit('toast', { big: 'THE DECK DRIFTS', small: `Drift #${this.drifts} - milking for ${DRIFT_LEN} s costs 10 s` });
        this.playSound();
      }
    }
    // Ease the drift offset in during the window, settle it back after.
    const drifting = this.game.time < this.driftUntil;
    const k = Math.min(1, dt * 2.5);
    if (drifting) { this.driftX += (this.driftTx - this.driftX) * k; this.driftZ += (this.driftTz - this.driftZ) * k; }
    else { this.driftX += (0 - this.driftX) * k; this.driftZ += (0 - this.driftZ) * k; }
    const cur = COWS[this.idx];
    const cp = this.cowPos(this.idx);
    this.blip.x = cp.x; this.blip.z = cp.z;
    this.game.frameBlips.push(this.blip);
    this.ring.setVisible(true);
    this.ring.setColor(drifting ? 0xff6b6b : 0xffd23f);
    this.ring.set(cp.x, this.gy + 0.75, cp.z, 2.4 + Math.sin(this.game.time * 3) * 0.25);
    const left = Math.ceil(this.endsAt - this.game.time);
    const fastLeft = Math.max(0, Math.ceil(DOUBLE_UNDER - (this.game.time - this.cowAt)));
    this.setHud(`MILK RUN - ${left}s - cow ${this.idx + 1}/4 ${cur.name}${drifting ? ' - DECK DRIFTING!' : ''}${fastLeft > 0 ? ` - double in ${fastLeft}s` : ''} - rival ${this.rivalDone}/4`);
    if (onFoot && (p.x - cp.x) ** 2 + (p.z - cp.z) ** 2 < 12.25) {
      const fast = this.game.time - this.cowAt < DOUBLE_UNDER;
      (this.game as any).interact?.offer({
        id: `cloud-cow-${this.idx}`, x: cp.x, y: 1, z: cp.z, r: 3.5, priority: 5, hold: HOLD,
        label: `Milk ${cur.name} ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double!)' : ''}${drifting ? ' (deck drifting!)' : ''}`,
        act: () => this.milk(this.idx),
      });
    }
    this.updateRival(dt);
  }

  private updateRival(dt: number) {
    const o = this.rival.object;
    if (this.rivalDone >= COWS.length) { this.finish(false); return; }
    const target = this.cowPos(this.rivalIdx);
    if (this.rivalDwell > 0) {
      this.rivalDwell -= dt;
      o.rotation.y = Math.atan2(CX - target.x, CZ - target.z);
      if (this.rivalDwell <= 0) {
        this.rivalDone++;
        if (this.rivalDone > this.milked) {
          this.endsAt -= 10;
          this.game.bus.emit('toast', { big: 'RIVAL OVERTAKES YOU', small: `Rival milked ${COWS[this.rivalIdx].name} first - 10 s off the clock` });
          this.playSound();
        }
        this.game.bus.emit('toast', { big: `RIVAL MILKS ${COWS[this.rivalIdx].name}`, small: `Rival ${this.rivalDone}/4 - you ${this.milked}/4` });
        if (this.rivalDone >= COWS.length) { this.finish(false); return; }
        this.rivalIdx++;
        this.rivalDwell = 0;
      }
    } else {
      const dx = target.x - o.position.x, dz = target.z - o.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 1.5) {
        const d = Math.sqrt(d2);
        o.position.x += (dx / d) * RIVAL_SPEED * dt;
        o.position.z += (dz / d) * RIVAL_SPEED * dt;
        o.rotation.y = Math.atan2(dx, dz);
      } else {
        this.rivalDwell = RIVAL_DWELL;
        o.position.y = this.gy;
      }
    }
    if (this.rivalIdx < COWS.length) o.position.y = this.gy;
    this.rival.update(dt);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      farmKnown: this.farmKnown, balloonKnown: this.balloonKnown,
      milked: this.milked, idx: this.idx, rivalDone: this.rivalDone,
      drifts: this.drifts, cows: COWS.length,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.set.visible = false;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.rival.object.parent) this.rival.object.parent.remove(this.rival.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry?.dispose(); if (m.material === this.signMat) this.signMat.dispose(); }
    });
    delete (this.game as any).cloudFarmMilkRun;
  }
}
