/**
 * S1204 Sky Garden Heist - steal the sky tomatoes.
 * The real SkyGarden lives at (82, 123) on a 9 m deck, so this heist builds its
 * own merged sky-deck kit at the anchor (164, -123) - same deck height, same
 * bed layout - and only polls the real garden with ?. (phones may stream it
 * out). Hours 16:00-21:00. On foot on the deck, an interact.offer starts a
 * 4-minute heist: lift 4 blipped sky tomatoes in order, hold 1.5 s at each to
 * strip the vine (PAY.petty each, +25% while wanted). A deck gust every 25 s
 * makes a lift mid-gust cost 10 s, and the gardener patrolling the vines
 * costs 10 s + 50 heat if caught within 3 m. Finish pays PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = -123;
const DECK_Y = 9;
const W = 22, D = 13;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 4;
const GUST_EVERY = 25;
const GUST_LEN = 4;
const COOLDOWN = 30;
const OPEN_H = 16, CLOSE_H = 21;

// 4 target vines on the deck, in steal order (local offsets from centre).
const VINES: readonly (readonly [number, number])[] = [
  [-7.5, -3.4], [-2.5, -3.4], [2.5, 3.4], [7.5, 3.4],
];
const PATROL_WP: readonly (readonly [number, number])[] = [
  [-9, -4.5], [9, -4.5], [9, 4.5], [-9, 4.5],
];
const WOOD = 0x8a6a3a, WOOD_D = 0x5e4526, TERRA = 0xb85a3a, SOIL = 0x4a3826;
const LEAF = 0x3f9a44, LEAF2 = 0x5ab84e, RED = 0xe23b2e, CREAM = 0xd8d0b8;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class SkyGardenHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private tomatoes!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private cols: RAPIER.Collider[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5340', size: 10 };
  private gardener: CharacterModel | null = null;
  private wp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private spotCd = 0;
  private gustT = GUST_EVERY;
  private gustLeft = 0;
  private pollT = 0;
  private skyGardenSeen = false;
  private pulseT = 0;
  private dummy = new THREE.Object3D();
  private disposed = false;

  constructor(private game: Game) {
    (game as any).skyGardenHeist = this;
    this.group.name = 'sky-garden-heist';
    this.dynGroup.name = 'sky-garden-heist-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildTomatoes();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: DECK_Y + 0.06, z: CZ, scale: 3, color: 0xff5340, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      stolen: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      gust: this.gustLeft > 0, hoursOpen: this.hoursOpen(), skyGardenSeen: this.skyGardenSeen,
      gardenerActive: !!this.gardener, deckY: DECK_Y, x: CX, z: CZ,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onDeck() { const p = this.game.player.position; return p.y > DECK_Y - 1.5 && Math.hypot(p.x - CX, p.z - CZ) < 20; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try {
      const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
      if (c) this.cols.push(c);
    } catch { /* no collider */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
      part(parts, new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
    // deck slab on pillars, grass top
    box(W, 0.35, D, CX, DECK_Y - 0.18, CZ, 0x9a8a70);
    box(W - 0.4, 0.1, D - 0.4, CX, DECK_Y, CZ, 0x6f9a4a);
    this.solid(CX, DECK_Y - 0.35, CZ, W / 2, 0.18, D / 2);
    for (const [px, pz] of [[-10, -5.5], [0, -5.5], [10, -5.5], [-10, 5.5], [0, 5.5], [10, 5.5]] as const) {
      box(1.1, DECK_Y - 0.35, 1.1, CX + px, (DECK_Y - 0.35) / 2, CZ + pz, 0x6b5a42);
      this.solid(CX + px, 0, CZ + pz, 0.55, (DECK_Y - 0.35) / 2, 0.55);
    }
    // rails (east + south), low north wall with a door gap
    box(0.12, 1.0, D, CX + W / 2 - 0.1, DECK_Y + 0.5, CZ, WOOD_D);
    box(W, 1.05, 0.12, CX, DECK_Y + 0.5, CZ + D / 2 - 0.1, WOOD);
    box(W / 2 - 1.3, 2.6, 0.15, CX - 5.2, DECK_Y + 1.3, CZ - D / 2, CREAM);
    box(W / 2 - 1.3, 2.6, 0.15, CX + 5.2, DECK_Y + 1.3, CZ - D / 2, CREAM);
    box(2.6, 0.4, 0.15, CX, DECK_Y + 2.2, CZ - D / 2, CREAM);
    // pergola posts + beams + string-light lumps
    for (const px of [-9.5, -4.8, 0, 4.8, 9.5]) for (const pz of [-5.2, 5.2]) box(0.18, 2.9, 0.18, CX + px, DECK_Y + 1.45, CZ + pz, WOOD_D);
    for (const pz of [-5.2, 5.2]) box(W, 0.16, 0.18, CX, DECK_Y + 2.9, CZ + pz, WOOD);
    for (let i = 0; i < 11; i++) box(0.14, 0.12, D + 0.4, CX - 9.5 + i * 1.9, DECK_Y + 3.0, CZ, WOOD);
    for (let i = 0; i < 24; i++) part(parts, new THREE.SphereGeometry(0.07, 6, 5), CX - 9.5 + (i % 12) * 1.7, DECK_Y + 2.75, CZ + (i < 12 ? -5.2 : 5.2), 0, 0, 0, 0xffd76a);
    // 4 raised beds (the target vines) + 2 plain beds, soil + leafy lumps
    const beds: readonly (readonly [number, number])[] = [...VINES, [-7.5, 0], [7.5, 0]];
    for (const [bx, bz] of beds) {
      box(4.4, 0.42, 1.9, CX + bx, DECK_Y + 0.21, CZ + bz, TERRA);
      box(4.1, 0.12, 1.6, CX + bx, DECK_Y + 0.48, CZ + bz, SOIL);
      this.solid(CX + bx, DECK_Y, CZ + bz, 2.2, 0.21, 0.95);
      for (let i = 0; i < 5; i++) part(parts, new THREE.SphereGeometry(0.3, 7, 5), CX + bx - 1.6 + i * 0.8, DECK_Y + 0.75, CZ + bz + (i % 2 ? 0.35 : -0.35), 0, 0, 0, i % 2 ? LEAF : LEAF2);
    }
    // harvest table + vine poles flanking each target bed
    box(2.6, 0.85, 0.9, CX - 7.5, DECK_Y + 0.43, CZ, WOOD);
    box(2.8, 0.07, 1.0, CX - 7.5, DECK_Y + 0.9, CZ, WOOD_D);
    for (const [vx, vz] of VINES) {
      box(0.12, 1.6, 0.12, CX + vx - 2.1, DECK_Y + 0.8, CZ + vz, WOOD_D);
      box(0.12, 1.6, 0.12, CX + vx + 2.1, DECK_Y + 0.8, CZ + vz, WOOD_D);
    }
    // west stair, 36 steps up to the deck
    const sx = CX - W / 2 - 1.0;
    for (let i = 0; i < 36; i++) {
      const topY = 0.25 * (i + 1), z = CZ + 16.5 - i * 0.45;
      box(2.2, 0.25, 0.5, sx, topY - 0.125, z, i % 2 ? 0xb8ac98 : 0xa89c84);
      this.solid(sx, topY - 0.25, z, 1.1, 0.125, 0.25);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'sky-garden-heist-kit';
    this.group.add(mesh);
  }

  private buildTomatoes() {
    // 4 target clusters x 3 + 8 decorative = 20 instanced spheres (kind 'sphere' = 1 m, base scale 0.16 m).
    this.tomatoes = inst.batch('sphere', 20, { owner: this.group, color: 0xe23b2e, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    let i = 0;
    for (const [vx, vz] of VINES) for (const [ox, oz] of [[-0.35, 0.2], [0.35, -0.2], [0, 0.45]] as const) this.placeTomato(i++, CX + vx + ox, DECK_Y + 0.85, CZ + vz + oz);
    for (let k = 0; k < 8; k++) this.placeTomato(i++, CX - 7.5 + k * 0.7, DECK_Y + 1.0, CZ + (k % 2 ? 0.3 : -0.3));
  }

  private placeTomato(i: number, x: number, y: number, z: number, scale = 1) {
    this.dummy.position.set(x, y, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(scale);
    this.dummy.updateMatrix();
    this.tomatoes.setMatrixAt(i, this.dummy.matrix);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SKY GARDEN CLOSED', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION;
    this.spotCd = 0; this.gustT = GUST_EVERY; this.gustLeft = 0; this.wp = 0;
    this.dynGroup.visible = true;
    for (let k = 0; k < 4; k++) for (let j = 0; j < 3; j++) this.placeTomato(k * 3 + j, CX + VINES[k][0] + (j === 0 ? -0.35 : j === 1 ? 0.35 : 0), DECK_Y + 0.85, CZ + VINES[k][1] + (j === 0 ? 0.2 : j === 1 ? -0.2 : 0.45));
    this.spawnGardener();
    this.markTarget();
    this.game.bus.emit('crime', { kind: 'sky-garden-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-garden-heist', text: 'Strip 4 sky tomatoes before the gardener catches you' });
    this.game.hud.toast('SKY GARDEN HEIST', 'Strip 4 tomato vines - gusts every 25 s, watch the gardener');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGardener() {
    if (this.gardener) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.71));
      m.object.position.set(CX + PATROL_WP[0][0], DECK_Y, CZ + PATROL_WP[0][1]);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.gardener = m;
    } catch { this.gardener = null; }
  }

  private markTarget() {
    const [vx, vz] = VINES[this.idx];
    this.ring.set(CX + vx, DECK_Y + 0.06, CZ + vz, 3);
    this.ring.setColor(this.gustLeft > 0 ? 0xff8800 : 0xff5340);
    this.ring.setVisible(true);
    this.blip.x = CX + vx; this.blip.z = CZ + vz;
  }

  private stripVine() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    for (let j = 0; j < 3; j++) this.placeTomato(this.idx * 3 + j, 0, -50, 0, 0.001); // hide stolen cluster
    if (this.gustLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast(`VINE ${this.idx + 1}/4 STRIPPED IN A GUST`, `+${pay} dollars - gust costs 10 s`);
    } else {
      this.game.hud.toast(`VINE ${this.idx + 1}/4 STRIPPED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'sky tomato vine' });
    this.game.bus.emit('crime', { kind: 'sky-garden-heist', heat: 15, position: this.game.player.position.clone() });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= VINES.length) this.finish(true);
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'sky garden heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sky-garden-heist' });
      this.game.hud.toast('SKY GARDEN CLEANED OUT', `All 4 vines - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sky-garden-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the tomatoes stay on the vines');
    }
    if (this.gardener) { this.dynGroup.remove(this.gardener.object); this.gardener = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateGardener(dt: number) {
    const g = this.gardener;
    if (!g) return;
    const [tx, tz] = PATROL_WP[this.wp];
    const o = g.object;
    const dx = CX + tx - o.position.x, dz = CZ + tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.wp = (this.wp + 1) % PATROL_WP.length; return; }
    o.position.x += (dx / dist) * 1.7 * dt;
    o.position.z += (dz / dist) * 1.7 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('GARDENER SPOTTED YOU', '-10 seconds and the cops get a call');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'active') this.finish(false, 'Run over'); this.setHud(''); return; }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.skyGardenSeen = !!this.game.feature('SkyGarden'); } catch { this.skyGardenSeen = false; }
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // gust clock: every 25 s a 4 s gust blows across the deck
      if (this.gustLeft > 0) {
        this.gustLeft -= dt;
        if (this.gustLeft <= 0) { this.gustLeft = 0; this.gustT = GUST_EVERY; this.markTarget(); }
      } else {
        this.gustT -= dt;
        if (this.gustT <= 0) {
          this.gustLeft = GUST_LEN;
          this.game.hud.toast('DECK GUST', 'Lifting a vine right now costs 10 seconds');
          this.markTarget();
        }
      }
      const [vx, vz] = VINES[this.idx];
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      const wanted = this.game.wanted.level > 0;
      this.setHud(`SKY TOMATO ${this.idx + 1}/4 - ${mins}:${secs} left${this.gustLeft > 0 ? ' - GUST! lifting costs 10 s' : ` - gust in ${Math.ceil(this.gustT)} s`}${wanted ? ' - wanted +25%' : ''} - finish pays ${PAY.heist} dollars`);
      this.blip.x = CX + vx; this.blip.z = CZ + vz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true; this.dynGroup.visible = true;
      this.pulseT += dt;
      this.ring.set(CX + vx, DECK_Y + 0.06, CZ + vz, 3 + Math.sin(this.pulseT * 5) * 0.3);
      this.updateGardener(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && this.onDeck() && Math.hypot(p.x - (CX + vx), p.z - (CZ + vz)) < WORK_R) {
        inter.offer({
          id: 'sky-garden-strip', x: CX + vx, y: DECK_Y + 1, z: CZ + vz, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Hold to strip vine ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.gustLeft > 0 ? ' - GUST: -10 s' : ''}`,
          act: () => this.stripVine(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    if (this.cooldown > 0) {
      this.setHud(`SKY GARDEN HEIST - cooling down (${Math.ceil(this.cooldown)} s)`);
      return;
    }
    if (this.onDeck()) {
      this.setHud(this.hoursOpen()
        ? `SKY GARDEN HEIST - strip 4 vines, finish pays ${PAY.heist} dollars`
        : `SKY GARDEN HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - tomatoes ripen in the evening sun`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        inter.offer({
          id: 'sky-garden-start', x: CX, y: DECK_Y + 1, z: CZ, r: 12, priority: 4,
          label: this.hoursOpen() ? `Start sky garden heist - 4 vines, finish pays ${PAY.heist} dollars` : `Sky garden heists ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => { if (this.hoursOpen()) this.startHeist(); else this.game.hud.toast('SKY GARDEN CLOSED', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); },
        });
      }
    } else {
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 40 && p.y < DECK_Y - 2
        ? `SKY GARDEN - climb the west stair (${DECK_Y} m up) - heists ${OPEN_H}:00-${CLOSE_H}:00`
        : '');
    }
  }

  dispose() {
    this.disposed = true;
    if (this.gardener) { this.dynGroup.remove(this.gardener.object); this.gardener = null; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
    this.tomatoes?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).skyGardenHeist;
  }
}
