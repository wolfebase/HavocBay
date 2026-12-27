/**
 * S699 Zoo Keeper Shift - feed the beasts, keep them fed.
 * The fun is a route you have to walk: 5 enclosures in order around the real
 * zoo (src/world/Zoo.ts ENC + giraffe feeder), each a 1 s hold to feed, each
 * pays PAY.petty. 40% of enclosures a hungry animal charges the fence: a
 * second 1 s hold tosses extra food, or you lose that enclosure. Finish all
 * 5 in 3 minutes for PAY.job. A keeper ped walks the same route as you.
 * Hours 09:00-18:00 (the zoo's hours). Entry free: the zoo pays for fed
 * animals. Perf: one merged kit, one ring batch, one box batch, one ped.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 451, CZ = 287, NEAR = 260;
const GATE = { x: CX, z: 268.6 };
const OPEN_H = 9, CLOSE_H = 18, ROUND = 180, HOLD = 1;
const ENC = [
  { name: 'LION', x: 435, z: 298 },
  { name: 'GIRAFFE', x: 467, z: 298 },
  { name: 'PENGUIN', x: 435, z: 308 },
  { name: 'MONKEY', x: 467, z: 308 },
  { name: 'GIRAFFE FEEDER', x: 466, z: 288.5 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class ZooKeeperShift implements System {
  static anchor = { x: 450, z: 258, r: 75 };

  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings: InstBatch | null = null;
  private buckets: InstBatch | null = null;
  private keeper: CharacterModel | null = null;
  private keeperX = GATE.x; private keeperZ = GATE.z; private keeperYaw = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: ENC[0].x, z: ENC[0].z, color: '#ffd23f', size: 10 };
  private disposed = false;
  private base = 0.18;

  private active = false;
  private idx = 0;
  private state: 'idle' | 'feed' | 'hungry' = 'idle';
  private timeLeft = 0;
  private fed = 0; private lost = 0; private hungryCount = 0; private hungryT = 0;
  private rounds = 0; private wins = 0;

  constructor(private game: Game) {
    (game as any).zooKeeperShift = this;
    this.group.name = 'zoo-keeper-shift';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.buildKit();
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', ENC.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    this.buckets = inst.batch('box', ENC.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 0.55, 0.7) });
    this.paintTargets(false);
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.37));
      this.keeper.object.position.set(this.keeperX, this.base, this.keeperZ);
      this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'zoo-keeper', name: 'KEEPER', glyph: 'Z', bg: '#2fa84f',
        rows: () => [
          { t: 'Zoo Keeper Shift', s: this.active ? `${ENC[this.idx]?.name ?? 'Done'} - ${this.fed}/5 fed, ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, feed 5 enclosures`, c: '#ffd23f' },
          { t: this.active ? 'Round live' : 'Start a round', s: this.active ? 'Hold to feed each enclosure' : `5 feeds pay ${PAY.job} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  start() { this.begin(); }
  cancel() { this.stop(false, 'Round called off'); }
  abort() { this.stop(false, 'Round called off'); }
  stop(force?: boolean, why?: string) { if (this.active) this.end(false, why ?? 'Round over'); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      idx: this.idx, state: this.state, fed: this.fed, lost: this.lost,
      hungry: this.hungryCount, timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), rounds: this.rounds, wins: this.wins,
      keeper: this.keeper ? [Math.round(this.keeperX), Math.round(this.keeperZ)] : null,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // Keeper desk apron + feed trolley at the gate, on the zoo's own path.
    parts.push(part(new THREE.BoxGeometry(8, 0.1, 3), GATE.x, b + 0.05, GATE.z, 0, 0, 0, 0xc9b183));
    parts.push(part(new THREE.BoxGeometry(2.4, 1.0, 1.0), GATE.x - 2, b + 0.5, GATE.z, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.7, 0.12), GATE.x - 2, b + 1.45, GATE.z - 0.55, 0, 0, 0, 0x2fa84f));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.9, 0.8), GATE.x + 2.2, b + 0.45, GATE.z, 0, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(0.14, 3.2, 0.14), GATE.x + 3.4, b + 1.6, GATE.z, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.BoxGeometry(0.14, 3.2, 0.14), GATE.x - 3.4, b + 1.6, GATE.z, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.BoxGeometry(7.2, 0.18, 0.18), GATE.x, b + 3.2, GATE.z, 0, 0, 0, 0xe25822));
    // Feed bucket + post at each enclosure gate (inside the zoo lawn).
    for (const e of ENC) {
      parts.push(part(new THREE.BoxGeometry(0.7, 0.55, 0.7), e.x + 3.2, b + 0.28, e.z, 0, 0, 0, 0xe25822));
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 2.4, 6), e.x + 3.2, b + 1.2, e.z - 1.4, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.4, 0.06), e.x + 3.2, b + 2.3, e.z - 1.4, 0, 0, 0, 0xffd23f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'desk', { x: GATE.x, y: b, z: GATE.z + 1.2, rotY: 0, text: 'KEEPER', color: 0x2fa84f });
    props.add(this.group, 'neon', { x: GATE.x, y: b + 3.0, z: GATE.z - 0.4, rotY: 0, text: 'KEEPER SHIFT', color: 0x2fa84f });
    props.add(this.group, 'lamp', { x: GATE.x + 4.2, y: b, z: GATE.z, color: 0x2fd8c8 });
    props.add(this.group, 'crates', { x: GATE.x - 5, y: b, z: GATE.z + 1, rotY: 0.3, color: 0x8a5a3a });
  }

  private paintTargets(live: boolean) {
    if (!this.rings || !this.buckets) return;
    for (let i = 0; i < ENC.length; i++) {
      const e = ENC[i];
      _m.makeTranslation(e.x, this.base + 0.06, e.z);
      this.rings.setMatrixAt(i, _m);
      _m.makeTranslation(e.x + 3.2, this.base + 0.3, e.z);
      this.buckets.setMatrixAt(i, _m);
      const done = live && i < this.idx;
      const cur = live && i === this.idx;
      this.rings.setColorAt(i, _c.setHex(done ? 0x3cdc5a : cur ? 0xffd23f : 0x888888));
      this.buckets.setColorAt(i, _c.setHex(cur ? 0xffd23f : 0xe25822));
    }
  }

  private begin() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('ZOO CLOSED', `Keeper rounds run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.idx = 0; this.state = 'feed';
    this.timeLeft = ROUND; this.fed = 0; this.lost = 0; this.hungryCount = 0;
    this.keeperX = GATE.x; this.keeperZ = GATE.z;
    this.paintTargets(true);
    this.rounds++;
    this.game.bus.emit('mission', { kind: 'start', id: 'zoo-keeper-shift', text: `Feed ${ENC.length} enclosures in ${ROUND / 60} minutes` });
    this.game.hud.toast('KEEPER SHIFT!', `Feed 5 enclosures - finish for ${PAY.job} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.state = 'idle';
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'zoo-keeper-shift' });
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'zoo keeper shift' });
      this.game.hud.toast('SHIFT DONE!', `All 5 fed - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.hud.toast('SHIFT OVER', `${why} - ${this.fed}/5 fed`);
    }
    this.setHud('');
    this.paintTargets(false);
  }

  private advance() {
    this.idx++;
    this.state = 'feed';
    if (this.idx >= ENC.length) this.end(true, 'All fed');
  }

  private feedCurrent() {
    if (!this.active || this.state !== 'feed') return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `feed ${ENC[this.idx].name.toLowerCase()}` });
    this.game.hud.toast(`FED ${ENC[this.idx].name}`, `+${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
    if (Math.random() < 0.4) {
      this.state = 'hungry'; this.hungryCount++; this.hungryT = 12;
      this.game.hud.toast('HUNGRY!', `A ${ENC[this.idx].name} animal charges the fence - toss extra food`);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    } else {
      this.fed++;
      this.advance();
    }
  }

  private tossExtra() {
    if (!this.active || this.state !== 'hungry') return;
    this.fed++;
    this.game.hud.toast(`${ENC[this.idx].name} CALMED`, 'Extra food tossed - enclosure kept');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    this.advance();
  }

  private loseEnclosure() {
    if (!this.active || this.state !== 'hungry') return;
    this.lost++;
    this.game.hud.toast(`${ENC[this.idx].name} LOST`, 'No extra food - the enclosure goes hungry');
    this.advance();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
  }

  private offerAt(x: number, z: number, id: string, label: string, hold: number, act: () => void) {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 > 36) return;
    inter.offer({ id, x, y: this.base + 1, z, r: 6, priority: 3, hold, label, act });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.active) return;
    const p = this.game.player.position;
    const atGate = (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 36;

    if (!this.active) {
      if (atGate && !this.game.player.vehicle && !this.game.dead) {
        this.setHud(this.hoursOpen() ? `KEEPER SHIFT - feed 5 enclosures for ${PAY.job} dollars` : `KEEPER SHIFT ${OPEN_H}:00-${CLOSE_H}:00`);
        this.offerAt(GATE.x, GATE.z, 'zoo-keeper-start', this.hoursOpen() ? `Start keeper round - 5 feeds pay ${PAY.job}` : `Keeper shift ${OPEN_H}:00-${CLOSE_H}:00`, 0, () => this.begin());
      } else this.setHud('');
      this.moveKeeper(d, GATE.x, GATE.z);
      return;
    }

    this.timeLeft -= d;
    if (this.game.dead) { this.end(false, 'You went down'); return; }
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    const target = ENC[this.idx];
    if (!target) { this.end(true, 'All fed'); return; }
    // The keeper walks the same route, a few metres behind the player.
    this.moveKeeper(d, target.x, target.z);
    if (this.state === 'feed') {
      this.offerAt(target.x, target.z, 'zoo-keeper-feed', `Feed ${target.name} - +${PAY.petty}`, HOLD, () => this.feedCurrent());
    } else {
      this.hungryT -= d;
      if (this.hungryT <= 0) { this.loseEnclosure(); return; }
      this.offerAt(target.x, target.z, 'zoo-keeper-toss', `Toss extra food for ${target.name} - ${Math.ceil(this.hungryT)}s`, HOLD, () => this.tossExtra());
    }
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(this.state === 'hungry'
      ? `HUNGRY ${target.name} - toss extra food! ${this.fed}/5 fed - ${mm}:${ss}`
      : `FEED ${target.name} ${this.idx + 1}/5 - ${this.fed} fed, ${this.lost} lost - ${mm}:${ss}`);
  }

  private moveKeeper(d: number, tx: number, tz: number) {
    if (!this.keeper) return;
    const dx = tx - this.keeperX, dz = tz - this.keeperZ, dist = Math.hypot(dx, dz);
    if (dist > 0.4) {
      const step = Math.min(dist, 2.2 * d);
      this.keeperX += (dx / dist) * step; this.keeperZ += (dz / dist) * step;
      this.keeperYaw = Math.atan2(dx, dz);
      try { this.keeper.locomote(2.2); } catch { /* not ready */ }
    } else {
      try { this.keeper.play('idle', 0); } catch { /* not ready */ }
    }
    this.keeper.object.position.set(this.keeperX, this.base, this.keeperZ);
    this.keeper.object.rotation.y = this.keeperYaw;
    try { this.keeper.update(d); } catch { /* not ready */ }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.rings?.dispose();
    this.buckets?.dispose();
    this.hud?.remove();
    delete (this.game as any).zooKeeperShift;
  }
}
