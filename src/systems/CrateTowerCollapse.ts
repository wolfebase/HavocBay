import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { artSingle } from '../render/PropKitArt';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

// clearing: 60
// Crate Tower Collapse - a tower that is the score. Every crate you stack
// raises the payout, but one loose drop brings the whole thing down, so you
// build tall and then push the rival tower over. Slope clearing at (-296,-1262).
const CX = -296, CZ = -1262;
const GY = 57.4; // fallback ground height
const NEAR = 300;
const SESSION = 300;
const CRATE = 1.1;
const N = 12;
const RIVAL_X = CX + 9, RIVAL_Z = CZ - 2;
const STALL_X = CX - 8, STALL_Z = CZ + 7;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Crate {
  mode: 'pool' | 'tower' | 'held' | 'fall';
  slot: number;
  x: number; y: number; z: number;
  rotY: number;
  fallT: number; fallFrom: number; tx: number; tz: number; spin: number;
  dirty: boolean;
}

export class CrateTowerCollapse implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private crates!: InstBatch;
  private pool: Crate[] = [];
  private slots: { x: number; z: number }[] = [];
  private towerRing!: InstHandle;
  private rivalRing!: InstHandle;
  private rivalBeam!: InstHandle;
  private rivalPivot = new THREE.Group();
  private rivalGeo: THREE.BufferGeometry | null = null;
  private rivalFlagGeo: THREE.BufferGeometry | null = null;
  private rivalTip = 0; // 0 upright, 1 down
  private tipping = false;
  private people: CharacterModel[] = [];
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffb340', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = 0;
  private banked = 0;
  private tower = 0;
  private lean = 0;
  private paid5 = false;
  private paid8 = false;
  private rivalDown = false;
  private holding = false;
  private heldIdx = -1;
  private holdT = 0;
  private offset = 0; // A/D placement offset, metres
  private sway = 0;
  private autoDrop = -1;
  private wasE = false;
  private cooldown = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).crateTowerCollapse = this;
    this.group.name = 'crate-tower-collapse';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    try { this.best = Number(localStorage.getItem('havocbay-crate-tower-best')) || 0; } catch { /* first run */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'crate-tower', name: 'CRATE TOWER', glyph: 'C', bg: '#b06a1e',
        rows: () => [
          { t: 'Crate Tower', s: this.running ? `Tower ${this.tower}/8 - ${Math.ceil(this.left)}s` : this.open() ? `Open 10:00-19:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffb340' },
          { t: 'Start a build', s: `5 high ${PAY.petty}, 8 high ${PAY.job}, topple rival ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, y: this.gy, z: STALL_Z, rotY: 0.55, text: 'CRATE\nTOWER', color: 0xe08a1e });
    props.add(this.group, 'lamp', { x: CX + 5, y: this.ground(CX + 5, CZ + 6), z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX - 12, y: this.ground(CX - 12, CZ - 5), z: CZ - 5, rotY: 0.9 });
    props.add(this.group, 'crates', { x: CX - 12, y: this.ground(CX - 12, CZ + 3), z: CZ + 3, rotY: -0.3 });
    props.add(this.group, 'pallets', { x: RIVAL_X + 4, y: this.ground(RIVAL_X + 4, RIVAL_Z + 4), z: RIVAL_Z + 4, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX - 5, y: this.ground(CX - 5, CZ - 8), z: CZ - 8, rotY: 0.4 });
    props.add(this.group, 'bench', { x: CX + 4, y: this.ground(CX + 4, CZ + 7), z: CZ + 7, rotY: -0.5 });

    this.towerRing = inst.add('ring', { x: CX, y: this.gy + 0.07, z: CZ, scale: 2.1, color: 0xffb340, owner: this.group });
    this.rivalRing = inst.add('ring', { x: RIVAL_X, y: this.ground(RIVAL_X, RIVAL_Z) + 0.07, z: RIVAL_Z, scale: 2.1, color: 0xff5544, owner: this.group });
    this.rivalBeam = inst.add('beam', { x: RIVAL_X, y: this.ground(RIVAL_X, RIVAL_Z), z: RIVAL_Z, sy: 9, color: 0xff5544, owner: this.group });

    // Pool slots: 3 rows of 4 behind the player's tower.
    for (let i = 0; i < N; i++) {
      const x = CX - 5.2 + (i % 4) * 1.45;
      const z = CZ - 5.5 + Math.floor(i / 4) * 1.45;
      this.slots.push({ x, z });
      this.pool.push({ mode: 'pool', slot: i, x, y: this.ground(x, z) + CRATE / 2, z, rotY: (i % 3) * 0.18 - 0.18, fallT: 0, fallFrom: 0, tx: x, tz: z, spin: 0, dirty: true });
    }
    this.crates = inst.batch(prop('crateUnit'), N, { owner: this.group, base: new THREE.Matrix4().makeScale(CRATE, CRATE, CRATE) });
    this.crates.count = N;
    for (let i = 0; i < N; i++) {
      this.crates.setColorAt(i, _c.setHex(i % 2 ? 0xc99a52 : 0x9d7439));
      this.syncCrate(i);
    }

    // Rival tower: six real prop crates on a tipping pivot (foot at y, stacked).
    const built = artSingle('crate');
    const crateParts = [built.lit, built.metal, built.glow].filter((g): g is THREE.BufferGeometry => !!g);
    const crateGeo = crateParts.length > 1 ? mergeGeometries(crateParts.map((g) => (g.index ? g.toNonIndexed() : g)), false) : crateParts[0] ?? null;
    if (crateGeo) {
      this.rivalGeo = crateGeo;
      for (let i = 0; i < 6; i++) {
        const mesh = new THREE.Mesh(crateGeo, props.material);
        mesh.position.y = i * CRATE;
        mesh.scale.setScalar(CRATE);
        mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.rivalPivot.add(mesh);
      }
    }
    const flag = new THREE.BoxGeometry(0.9, 0.55, 0.05).toNonIndexed();
    flag.translate(0, 6 * CRATE + 0.3, 0);
    this.rivalFlagGeo = flag;
    const flagMesh = new THREE.Mesh(flag, mats.basic({ color: 0xff4433 }));
    flagMesh.matrixAutoUpdate = false; flagMesh.updateMatrix();
    this.rivalPivot.add(flagMesh);
    this.rivalPivot.position.set(RIVAL_X, this.ground(RIVAL_X, RIVAL_Z), RIVAL_Z);
    this.group.add(this.rivalPivot);

    // Rival stacker and two spectators.
    const spots: [number, number, number, LookKind][] = [
      [RIVAL_X + 2.6, RIVAL_Z + 1, 2.4, 'gang'],
      [CX - 4.5, CZ + 4.5, 0.8, 'casual'],
      [CX + 3.5, CZ - 4.5, -2.2, 'worker'],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, ry, look] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(look, i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = ry;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.people.push(m);
    }
    this.showIdleTower();
  }

  private syncCrate(i: number) {
    const c = this.pool[i];
    _q.setFromAxisAngle(_up, c.rotY);
    _m.compose(_p.set(c.x, c.y, c.z), _q, _s.set(1, 1, 1));
    this.crates.setMatrixAt(i, _m);
    c.dirty = false;
  }

  private syncAll() { for (let i = 0; i < N; i++) if (this.pool[i].dirty) this.syncCrate(i); }

  /** Idle show: a 4-crate demo tower so the spot reads before a run starts. */
  private showIdleTower() {
    for (let i = 0; i < N; i++) {
      const c = this.pool[i];
      if (i < 4) {
        c.mode = 'tower'; c.x = CX + (i % 2 ? 0.1 : -0.08); c.y = this.gy + CRATE / 2 + i * CRATE; c.z = CZ; c.rotY = i * 0.06; c.dirty = true;
      } else {
        c.mode = 'pool'; c.x = this.slots[i].x; c.y = this.ground(c.x, this.slots[i].z) + CRATE / 2; c.z = this.slots[i].z; c.rotY = (i % 3) * 0.18 - 0.18; c.dirty = true;
      }
    }
    this.syncAll();
  }

  private resetCrates() {
    for (let i = 0; i < N; i++) {
      const c = this.pool[i];
      c.mode = 'pool'; c.x = this.slots[i].x; c.y = this.ground(c.x, this.slots[i].z) + CRATE / 2; c.z = this.slots[i].z;
      c.rotY = (i % 3) * 0.18 - 0.18; c.fallT = 0; c.dirty = true;
    }
    this.syncAll();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 19;
  }

  private audio(url: string, volume: number) {
    (this.game as any).audio?.play(url, { volume, position: _v.set(CX, this.gy + 2, CZ) });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CRATE TOWER', 'Open 10:00-19:00'); return; }
    if (!charge(this.game, PAY.petty, 'crate tower entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.left = SESSION; this.banked = 0; this.tower = 0; this.lean = 0;
    this.paid5 = false; this.paid8 = false; this.rivalDown = false; this.tipping = false; this.rivalTip = 0;
    this.holding = false; this.heldIdx = -1; this.cooldown = 0; this.offset = 0; this.autoDrop = -1;
    this.rivalPivot.rotation.z = 0;
    this.rivalBeam.setVisible(true);
    this.resetCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'crate-tower-collapse', text: 'Crate Tower Collapse - build tall, topple the rival' });
    this.game.hud.toast('CRATE TOWER', `Build to 8, then drop the rival - ${SESSION / 60} minutes`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.holding = false; this.heldIdx = -1; this.autoDrop = -1;
    this.setHud('');
    this.showIdleTower();
  }

  private nextPoolCrate(): number {
    for (let i = 0; i < N; i++) if (this.pool[i].mode === 'pool') return i;
    return -1;
  }

  private startLift(auto: boolean) {
    if (!this.running || this.holding || this.cooldown > 0 || this.tower >= N) return;
    const idx = this.nextPoolCrate();
    if (idx < 0) return;
    this.holding = true; this.heldIdx = idx; this.holdT = 0; this.sway = 0;
    this.pool[idx].mode = 'held'; this.pool[idx].dirty = true;
    this.autoDrop = auto ? 0.9 : -1;
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
  }

  private dropHeld() {
    if (!this.holding || this.heldIdx < 0) return;
    const idx = this.heldIdx;
    const c = this.pool[idx];
    this.holding = false; this.heldIdx = -1; this.autoDrop = -1;
    const eff = this.offset + this.sway;
    const tol = Math.max(0.22, 0.38 - this.tower * 0.015);
    if (Math.abs(eff) <= tol) {
      this.lean += eff * 0.22;
      c.mode = 'tower'; c.x = CX + this.lean; c.z = CZ;
      c.y = this.gy + CRATE / 2 + this.tower * CRATE; c.rotY = this.lean * 0.12; c.dirty = true;
      this.tower++;
      this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
      if (this.tower > this.best) {
        this.best = this.tower;
        try { localStorage.setItem('havocbay-crate-tower-best', String(this.best)); } catch { /* private mode */ }
      }
      if (this.tower >= 5 && !this.paid5) {
        this.paid5 = true; this.banked += PAY.petty;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate tower of five' });
        this.game.hud.toast('TOWER OF 5!', `+${PAY.petty} dollars - keep climbing`);
      } else if (this.tower >= 8 && !this.paid8) {
        this.paid8 = true; this.banked += PAY.job;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate tower of eight' });
        this.game.hud.toast('TOWER OF 8!', `+${PAY.job} dollars - now push the rival over`);
      } else {
        this.game.hud.toast(`CRATE ${this.tower}`, this.tower < 5 ? `${5 - this.tower} more for ${PAY.petty} dollars` : `${8 - this.tower} more for ${PAY.job} dollars`);
      }
    } else {
      // Loose drop: the whole tower goes down and the drop costs petty.
      c.mode = 'fall'; c.fallT = 0; c.fallFrom = c.y; c.tx = CX + (Math.random() - 0.5) * 5; c.tz = CZ + (Math.random() - 0.5) * 5;
      c.spin = (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random()); c.dirty = true;
      for (const o of this.pool) {
        if (o.mode === 'tower') {
          o.mode = 'fall'; o.fallT = 0; o.fallFrom = o.y;
          o.tx = o.x + (Math.random() - 0.5) * 6; o.tz = o.z + (Math.random() - 0.5) * 6;
          o.spin = (Math.random() < 0.5 ? -1 : 1) * (1 + Math.random()); o.dirty = true;
        }
      }
      this.tower = 0; this.lean = 0; this.cooldown = 1.5;
      const lost = takeUpTo(this.game, PAY.petty, 'crate tower collapse');
      this.game.hud.toast('TOWER DOWN!', lost > 0 ? `-${lost} dollars - drop it straight` : 'Tower down - drop it straight');
      this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    }
    this.offset = 0;
  }

  private pushRival() {
    if (!this.running || this.tower < 8 || this.rivalDown || this.tipping) return;
    this.tipping = true;
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private finishRival() {
    this.tipping = false; this.rivalDown = true;
    this.rivalBeam.setVisible(false);
    this.banked += PAY.score;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'rival tower toppled' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'crate-tower-collapse' });
    this.game.hud.toast('RIVAL TOWER DOWN!', `+${PAY.score} dollars - showtime`);
    this.stop();
  }

  private stepFalling(d: number) {
    let any = false;
    for (let i = 0; i < N; i++) {
      const c = this.pool[i];
      if (c.mode !== 'fall') continue;
      any = true;
      c.fallT += d;
      const t = Math.min(1, c.fallT / 0.7);
      c.y = c.fallFrom + (this.gy + CRATE / 2 - c.fallFrom) * t * t;
      c.x += (c.tx - c.x) * d * 4; c.z += (c.tz - c.z) * d * 4;
      c.rotY += c.spin * d * 2;
      c.dirty = true;
      if (t >= 1 && c.fallT > 0.9) {
        c.mode = 'pool'; c.x = this.slots[c.slot].x; c.z = this.slots[c.slot].z;
        c.y = this.ground(c.x, c.z) + CRATE / 2; c.rotY = (c.slot % 3) * 0.18 - 0.18; c.dirty = true;
      }
    }
    return any;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStall = onFoot && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
    const nearTower = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30;
    const nearRival = onFoot && (p.x - RIVAL_X) ** 2 + (p.z - RIVAL_Z) ** 2 < 30;
    if (this.open() && nearStall) this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 14400) for (const m of this.people) m.update(d);

    if (this.tipping) {
      this.rivalTip = Math.min(1, this.rivalTip + d / 1.1);
      this.rivalPivot.rotation.z = -this.rivalTip * 1.35;
      if (this.rivalTip >= 1) this.finishRival();
    }

    if (!this.running) {
      if (this.open() && nearStall) {
        (this.game as any).interact?.offer({
          id: 'crate-tower-start', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 5, priority: 3,
          label: `Crate Tower - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
        this.setHud(`CRATE TOWER - 5 high ${PAY.petty}, 8 high ${PAY.job}, topple rival ${PAY.score} dollars`);
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: this.banked > 0 ? 'pass' : 'fail', id: 'crate-tower-collapse' });
      this.game.hud.toast('BUILD OVER', `Banked ${this.banked} dollars - best tower ${this.best}`);
      this.stop();
      return;
    }
    this.cooldown = Math.max(0, this.cooldown - d);
    this.stepFalling(d);

    if (this.holding) {
      this.holdT += d;
      this.offset += this.game.input.axis('KeyA', 'KeyD') * 0.85 * d;
      this.offset = Math.max(-0.55, Math.min(0.55, this.offset));
      const swayAmp = 0.06 + this.tower * 0.022;
      this.sway = Math.sin(this.holdT * 2.6) * swayAmp + Math.sin(this.holdT * 1.1 + 1.7) * swayAmp * 0.5;
      const c = this.pool[this.heldIdx];
      c.x = CX + this.offset + this.sway;
      c.z = CZ + Math.cos(this.holdT * 2.1) * swayAmp * 0.4;
      c.y = this.gy + CRATE / 2 + this.tower * CRATE + 2.1 + Math.sin(this.holdT * 3.2) * 0.06;
      c.rotY = this.offset * 0.25;
      c.dirty = true;
      if (this.autoDrop >= 0) {
        this.autoDrop -= d;
        if (this.autoDrop < 0) this.dropHeld();
      }
      const eDown = this.game.input.down('KeyE');
      if (this.wasE && !eDown) this.dropHeld();
      this.wasE = eDown;
      if (this.holding) {
        (this.game as any).interact?.offer({
          id: 'crate-tower-drop', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4,
          label: 'Drop crate on the tower', act: () => this.dropHeld(),
        });
        this.setHud(`TOWER ${this.tower} - ${keyHint('E', true)} to drop - ${Math.ceil(this.left)}s`);
      }
    } else {
      const eDown = this.game.input.down('KeyE');
      if (this.wasE && !eDown) this.wasE = false;
      else if (eDown && !this.wasE && nearTower && this.cooldown <= 0) this.startLift(false);
      this.wasE = eDown;
      if (nearTower && this.cooldown <= 0 && this.tower < N) {
        (this.game as any).interact?.offer({
          id: 'crate-tower-lift', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4, hold: 0.8,
          label: `Lift crate - tower ${this.tower}/8`, act: () => this.startLift(true),
        });
      }
      const next = this.tower < 5 ? `${5 - this.tower} more for ${PAY.petty}` : this.tower < 8 ? `${8 - this.tower} more for ${PAY.job}` : 'push the rival over';
      this.setHud(`TOWER ${this.tower}/8 - ${next} - ${Math.ceil(this.left)}s`);
    }

    if (this.tower >= 8 && !this.rivalDown && nearRival) {
      (this.game as any).interact?.offer({
        id: 'crate-tower-push-rival', x: RIVAL_X, y: this.ground(RIVAL_X, RIVAL_Z) + 1, z: RIVAL_Z, r: 5, priority: 5,
        label: `Push rival tower - +${PAY.score} dollars`, act: () => this.pushRival(),
      });
    }
    this.syncAll();
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      tower: this.tower, rivalDown: this.rivalDown, banked: this.banked,
      left: Math.max(0, Math.ceil(this.left)), open: this.open(), holding: this.holding,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    if (this.rivalGeo) this.rivalGeo.dispose();
    if (this.rivalFlagGeo) this.rivalFlagGeo.dispose();
    this.crates.dispose();
    this.towerRing.remove(); this.rivalRing.remove(); this.rivalBeam.remove();
    this.hud?.remove();
    delete (this.game as any).crateTowerCollapse;
  }
}
