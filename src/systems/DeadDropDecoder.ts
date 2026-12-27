import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is a stateful cipher: every drop has 3 dials (0-9). A wrong code does
// not just fail - it shifts the true code by +1 on every dial, so the dials
// remember your last guess. Feedback says how many dials were right, the shift
// carries into the next drop, and your last guess carries over as the start.
// Learn the shift, chase it, crack five drops before the 4-minute clock dies.
const CX = 310, CZ = -340; // hub 18 m west, 12 m south of the road centres (328, -328)
const NEAR = 300;
const HEIST_T = 240;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

interface Drop { x: number; z: number; base: number[]; cracked: boolean; attempts: number; ring: InstHandle }
interface Guard { model: CharacterModel; x: number; z: number; seg: number; t: number }

const DROPS: { x: number; z: number }[] = [
  { x: 296, z: -364 }, { x: 317, z: -364 }, { x: 296, z: -352 },
  { x: 317, z: -352 }, { x: 306, z: -340 },
];
// Guard patrol rectangle around the hub, hands-free, sidewalks only.
const PATROL: { x: number; z: number }[] = [
  { x: 298, z: -354 }, { x: 314, z: -354 }, { x: 314, z: -342 }, { x: 298, z: -342 },
];

export class DeadDropDecoder implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3d7f', size: 9 };
  private dials!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private drops: Drop[] = [];
  private guards: Guard[] = [];
  private run = false;
  private left = 0;
  private cracked = 0;
  private shift = 0; // cumulative wrong-attempt shift, mod 10, remembered
  private guess = [0, 0, 0]; // last guess, carried into the next drop / heist
  private dialDirty = true;
  private tickAcc = 0;
  private useLocalGuards = true;

  constructor(private game: Game) {
    (game as any).deadDropDecoder = this;
    this.group.name = 'dead-drop-decoder';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.spawnGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  busy() { return this.run; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }
  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* wanted optional */ } }
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-dead-drop') ?? '{}');
      this.shift = Math.floor(Number(s.shift) || 0) % 10;
      const g = Array.isArray(s.guess) ? s.guess : [];
      for (let i = 0; i < 3; i++) this.guess[i] = Math.floor(Number(g[i]) || 0) % 10;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-dead-drop', JSON.stringify({ shift: this.shift, guess: this.guess })); } catch { /* private mode */ }
  }

  private build() {
    // Desk, lamp and DEAD DROP neon on the sidewalk, 14 m off the road centre.
    props.add(this.group, 'desk', { x: CX, z: CZ, rotY: 0, text: 'DEAD DROP', color: 0xff3d7f });
    props.add(this.group, 'neon', { x: CX, y: 3.9, z: CZ + 0.9, rotY: 0, text: 'DEAD DROP', color: 0xff3d7f });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ - 1, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 1, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 7, z: CZ + 1, rotY: 0.25, color: 0xff3d7f });
    props.add(this.group, 'barrels', { x: CX + 7, z: CZ - 3, color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX - 2, z: CZ - 4, rotY: 0, color: 0x8a5a3a });
    // One merged safe body per drop: dark foot, steel box, trim strip, glowing face.
    const parts: THREE.BufferGeometry[] = [];
    for (const d of DROPS) {
      const foot = new THREE.BoxGeometry(1.3, 0.18, 1.3); foot.translate(d.x, 0.09, d.z);
      const body = new THREE.BoxGeometry(1.0, 1.05, 0.85); body.translate(d.x, 0.72, d.z);
      const trim = new THREE.BoxGeometry(1.06, 0.1, 0.9); trim.translate(d.x, 1.22, d.z);
      const face = new THREE.BoxGeometry(0.7, 0.5, 0.06); face.translate(d.x, 0.85, d.z + 0.46);
      parts.push(foot.toNonIndexed(), body.toNonIndexed(), trim.toNonIndexed(), face.toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a4a55, roughness: 0.55, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Dials: one batch of 15 boxes (5 drops x 3 dials), rotated by the digit.
    this.dials = inst.batch('box', DROPS.length * 3, { owner: this.group, color: 0x35e0ff });
    for (let i = 0; i < DROPS.length; i++) {
      const ring = inst.add('ring', { x: DROPS[i].x, y: 0.05, z: DROPS[i].z, scale: 2.2, color: 0xff3d7f, owner: this.group });
      this.drops.push({ x: DROPS[i].x, z: DROPS[i].z, base: [0, 0, 0], cracked: false, attempts: 0, ring });
    }
    this.refreshDials();
  }

  private spawnGuards() {
    for (let i = 0; i < 3; i++) {
      try {
        const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('gang', i % 2 === 1, () => 0.35 + i * 0.13));
        const start = PATROL[i];
        model.object.position.set(start.x, 0, start.z);
        model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
        this.group.add(model.object);
        this.guards.push({ model, x: start.x, z: start.z, seg: i % PATROL.length, t: 0.1 + i * 0.22 });
      } catch { /* guards are dressing: the cipher still works without them */ }
    }
  }

  private effective(d: Drop): number[] {
    return [0, 1, 2].map((i) => (d.base[i] + this.shift) % 10);
  }

  private start() {
    if (this.run || !this.open() || this.game.player.vehicle || this.game.dead) return;
    for (const d of this.drops) {
      d.cracked = false; d.attempts = 0;
      d.base = [Math.floor(Math.random() * 10), Math.floor(Math.random() * 10), Math.floor(Math.random() * 10)];
      d.ring.setVisible(true);
    }
    this.run = true; this.left = HEIST_T; this.cracked = 0;
    this.dialDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'dead-drop-decoder', text: 'Crack 5 dead drops - wrong codes shift the cipher +1' });
    this.game.hud.toast('DEAD DROP HEIST', '3 dials per drop - wrong turns shift the code +1');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
  }

  private stop() { this.endRun(false); }
  private cancel() { this.endRun(false); }
  private abort() { this.endRun(false); }

  private endRun(pass: boolean) {
    if (!this.run) return;
    this.run = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'dead-drop-decoder' });
    if (!pass) this.game.hud.toast('HEIST OVER', `${this.cracked} of 5 drops cracked - the dials remember`);
    for (const d of this.drops) d.ring.setVisible(false);
    this.dialDirty = true;
  }

  private turnDial(i: number) {
    if (!this.run) return;
    this.guess[i] = (this.guess[i] + 1) % 10;
    this.dialDirty = true;
    this.save();
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', this.nearDrop()?.x ?? CX, this.nearDrop()?.z ?? CZ);
  }

  private nearDrop(): Drop | null {
    const p = this.game.player.position;
    for (const d of this.drops) if (!d.cracked && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 16) return d;
    return null;
  }

  private tryCode(d: Drop) {
    if (!this.run || d.cracked) return;
    const eff = this.effective(d);
    let right = 0;
    for (let i = 0; i < 3; i++) if (this.guess[i] === eff[i]) right++;
    d.attempts++;
    if (right === 3) {
      d.cracked = true; this.cracked++;
      d.ring.setColor(0x3cdc5a);
      if (d.attempts === 1) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'dead drop first crack' });
        this.game.hud.toast('FIRST CODE!', `+${PAY.job} dollars - ${this.cracked} of 5`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dead drop cracked' });
        this.game.hud.toast('CRACKED', `+${PAY.petty} dollars - ${this.cracked} of 5`);
      }
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', d.x, d.z);
      this.dialDirty = true;
      if (this.cracked >= DROPS.length) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'dead drop heist' });
        this.game.hud.toast('ALL FIVE!', `Heist paid: +${PAY.heist} dollars`);
        this.endRun(true);
      }
      return;
    }
    // Wrong: the cipher shifts +1 on every dial, the clock bleeds, heat climbs.
    this.shift = (this.shift + 1) % 10;
    this.left = Math.max(0, this.left - 10);
    this.addHeat(15);
    this.game.hud.toast('WRONG - SHIFTED +1', `${right} of 3 dials right - code moved, shift now +${this.shift}, -10s, +15 heat`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', d.x, d.z);
    this.save();
    this.dialDirty = true;
  }

  private refreshDials() {
    if (!this.dialDirty) return;
    this.dialDirty = false;
    const cur = this.nearDrop();
    for (let di = 0; di < this.drops.length; di++) {
      const d = this.drops[di];
      for (let k = 0; k < 3; k++) {
        const idx = di * 3 + k;
        _q.setFromAxisAngle(_up, this.guess[k] * 0.63);
        _m.compose(_p.set(d.x - 0.55 + k * 0.55, 0.92, d.z + 0.52), _q, _s.set(0.32, 0.32, 0.32));
        this.dials.setMatrixAt(idx, _m);
        this.dials.setColorAt(idx, _col.setHex(d.cracked ? 0x3cdc5a : cur === d ? 0xffd23f : 0x35e0ff));
        this.dials.handles[idx]?.setVisible(this.run);
      }
    }
  }

  private scanPolice() {
    // 1 Hz: real police peds nearby win; otherwise the local guards patrol.
    const peds = (this.game as any).pedestrians?.peds as { position?: THREE.Vector3; kind?: string; alive?: boolean }[] | undefined;
    let real = false;
    if (peds) for (const p of peds) {
      if (!p || p.alive === false || p.kind !== 'police' || !p.position) continue;
      if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 1600) { real = true; break; }
    }
    this.useLocalGuards = !real;
  }

  private updateGuards(dt: number) {
    for (const g of this.guards) {
      g.model.object.visible = this.useLocalGuards && this.group.visible;
      if (!this.useLocalGuards) continue;
      const from = PATROL[g.seg], to = PATROL[(g.seg + 1) % PATROL.length];
      const dx = to.x - from.x, dz = to.z - from.z;
      const len = Math.max(1, Math.hypot(dx, dz));
      g.t += (dt * 1.6) / len;
      if (g.t >= 1) { g.t = 0; g.seg = (g.seg + 1) % PATROL.length; }
      g.x = from.x + dx * g.t; g.z = from.z + dz * g.t;
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = Math.atan2(dx, dz);
      g.model.update(dt);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;

    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.scanPolice(); }

    // One blip while a heist runs: the next uncracked drop.
    if (this.run) {
      for (const drop of this.drops) if (!drop.cracked) { this.blip.x = drop.x; this.blip.z = drop.z; break; }
      this.game.frameBlips.push(this.blip);
    }

    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && onFoot) {
      if (!this.run && this.open() && playerNear) {
        interact.offer({ id: 'dead-drop-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, label: `Start Dead Drop Heist - 5 drops, 4 minutes`, act: () => this.start() });
      }
      if (this.run) {
        const cur = this.nearDrop();
        if (cur) {
          // Dials are physically spaced; equal priority + nearest wins, so
          // the player walks / taps to the dial they want to turn.
          for (let k = 0; k < 3; k++) {
            interact.offer({
              id: `dead-drop-dial-${k}`, x: cur.x - 0.55 + k * 0.55, y: 1, z: cur.z + 0.52, r: 1.7, priority: 4,
              label: `Dial ${k + 1}: ${this.guess[k]} - turn +1`,
              act: () => this.turnDial(k),
            });
          }
          interact.offer({
            id: 'dead-drop-try', x: cur.x, y: 1, z: cur.z + 1.9, r: 1.9, priority: 4,
            label: `Try ${this.guess[0]}${this.guess[1]}${this.guess[2]} - wrong shifts +1, -10s, +15 heat`,
            act: () => this.tryCode(cur),
          });
        }
      }
    }

    if (dx * dx + dz * dz < 120 * 120) this.updateGuards(d);
    this.refreshDials();

    if (!this.run) {
      this.setHud(playerNear ? (this.open() ? 'DEAD DROP - heist open 21:00-02:00, on foot' : 'DEAD DROP - opens 21:00') : '');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.endRun(false); return; }
    const secs = Math.ceil(this.left);
    this.setHud(`DEAD DROP ${this.cracked}/5 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - code ${this.guess[0]}${this.guess[1]}${this.guess[2]} - shift +${this.shift}`);
  }

  debug() {
    return { active: this.run, visible: this.group.visible, cracked: this.cracked, left: Math.ceil(this.left), shift: this.shift, guess: [...this.guess], open: this.open(), guards: this.guards.length, useLocalGuards: this.useLocalGuards, drops: this.drops.length };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group); // PropKit geometries are shared/cached: only dispose our merged safe
    for (const g of this.geos) g.dispose();
    this.dials?.dispose();
    for (const drop of this.drops) drop.ring.remove();
    this.hud?.remove();
    delete (this.game as any).deadDropDecoder;
  }
}
