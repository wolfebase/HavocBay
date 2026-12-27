/**
 * S2432 Beehive Bandit - steal the honey, mind the swarm.
 * A forest-clearing apiary at (95, -969), open 10:00-17:00. Pay a petty
 * entry at the stall, then hold E at honey pots beside the hives. Every
 * grab shakes the hive: the swarm ring around it grows 1 m. The swarm
 * calms 1 m every 8 s, so grab, step back, wait, grab again. Step into
 * the ring and you get stung and shoved 5 m back. 4 pots pays a heist
 * bonus, all 8 with the swarm under 8 m pays a score bonus, 5-minute run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 95, CZ = -969;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 17;
const RUN_S = 300;
const GRAB_HOLD = 2;
const GRAB_R = 3.6;
const START_R = 3.4;
const SWARM_MIN = 2;
const CALM_EVERY = 8;
const STING_CD = 2.5;
const N_BEES = 110;
const N_POTS = 8;

const HIVES: readonly (readonly [number, number])[] = [
  [CX - 14, CZ - 8], [CX - 5, CZ + 9], [CX + 14, CZ - 9], [CX + 6, CZ + 10],
];
const KEEPER_WP: readonly (readonly [number, number])[] = [
  [CX - 20, CZ - 2], [CX - 2, CZ - 14], [CX + 18, CZ + 2], [CX + 2, CZ + 16],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) {
  return part(new THREE.ConeGeometry(r, h, seg), x, y, z, hex);
}
const _m = new THREE.Matrix4();

export class BeehiveBandit implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private pots!: InstBatch;
  private bees: THREE.Points | null = null;
  private beeMat: THREE.PointsMaterial | null = null;
  private beePos = new Float32Array(N_BEES * 3);
  private beePhase = new Float32Array(N_BEES);
  private beeHome = new Float32Array(N_BEES * 2);
  private hiveY: number[] = [];
  private potX: number[] = [];
  private potZ: number[] = [];
  private potY: number[] = [];
  private potTaken: boolean[] = new Array(N_POTS).fill(false);
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf3f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private grabbed = 0;
  private swarm = SWARM_MIN;
  private calmAcc = 0;
  private stingCd = 0;
  private heistPaid = false;
  private scorePaid = false;
  private keepers: CharacterModel[] = [];
  private keeperWp = [0, 1];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).beehiveBandit = this;
    this.group.name = 'beehive-bandit';
    this.dynGroup.name = 'beehive-bandit-dyn';
    for (let i = 0; i < N_BEES; i++) {
      this.beePhase[i] = Math.random() * Math.PI * 2;
      const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 0.8;
      this.beeHome[i * 2] = Math.cos(a) * r; this.beeHome[i * 2 + 1] = Math.sin(a) * r;
    }
    this.buildApiary();
    this.buildBees();
    this.group.add(this.dynGroup);
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: SWARM_MIN, color: 0xffd23f, owner: this.group });
    this.pots = inst.batch('sphere', N_POTS, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.42, 0.5), color: 0xffb62e,
    });
    this.placePots();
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
      grabbed: this.grabbed, swarm: this.swarm, timeLeft: Math.ceil(this.timeLeft),
      hoursOpen: this.hoursOpen(), keepers: this.keepers.length, potsLeft: this.potTaken.filter((t) => !t).length,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 46.6;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildApiary() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of HIVES) {
      const y = this.ground(x, z);
      this.hiveY.push(y);
      for (const [lx, lz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]] as const)
        parts.push(box(0.12, 0.5, 0.12, x + lx, y + 0.25, z + lz, 0x7a5a38));
      parts.push(box(1.15, 0.1, 1.15, x, y + 0.55, z, 0x8a6b45));
      parts.push(box(0.95, 0.4, 0.95, x, y + 0.8, z, 0xf6f1df));
      parts.push(box(0.9, 0.08, 0.9, x, y + 1.04, z, 0xd9a441));
      parts.push(box(0.88, 0.36, 0.88, x, y + 1.24, z, 0xf6e7b8));
      parts.push(box(0.84, 0.08, 0.84, x, y + 1.46, z, 0xd9a441));
      parts.push(box(0.82, 0.3, 0.82, x, y + 1.64, z, 0xffffff));
      parts.push(cone(0.85, 0.45, x, y + 1.99, z, 0x5a4630, 4));
      parts.push(box(0.34, 0.06, 0.05, x, y + 0.8, z + 0.49, 0x2e2418));
      parts.push(cyl(0.09, 0.09, 0.18, x + 0.55, y + 0.64, z + 0.55, 0x777777, 8));
    }
    // Clearing pad, fence posts, flower clumps, trees on the clearing edge.
    parts.push(box(46, 0.08, 34, CX, this.ground(CX, CZ) + 0.03, CZ, 0x7a8f4a));
    for (let i = 0; i < 11; i++) {
      const fx = CX - 22 + i * 4.4, y = this.ground(fx, CZ - 16);
      parts.push(box(0.14, 1.1, 0.14, fx, y + 0.55, CZ - 16, 0x8a6b45));
    }
    for (let i = 0; i < 9; i++) {
      const fx = CX - 20 + i * 5, y = this.ground(fx, CZ + 16);
      parts.push(box(0.14, 1.1, 0.14, fx, y + 0.55, CZ + 16, 0x8a6b45));
    }
    for (let i = 0; i < 14; i++) {
      const fx = CX - 21 + (i % 7) * 6.5, fz = CZ - 13 + Math.floor(i / 7) * 26, y = this.ground(fx, fz);
      parts.push(cyl(0.04, 0.04, 0.5, fx, y + 0.35, fz, 0x3f7a34, 5));
      parts.push(cyl(0.06, 0.06, 0.12, fx, y + 0.62, fz, i % 2 ? 0xffd23f : 0xff8fb3, 6));
    }
    const trees: readonly (readonly [number, number])[] = [
      [CX - 26, CZ - 14], [CX - 24, CZ + 12], [CX + 26, CZ - 12], [CX + 24, CZ + 14],
      [CX - 18, CZ - 20], [CX + 20, CZ - 19], [CX - 29, CZ + 2], [CX + 29, CZ - 2],
    ];
    for (const [x, z] of trees) {
      const y = this.ground(x, z);
      parts.push(cyl(0.22, 0.34, 3.2, x, y + 1.6, z, 0x6b4a2c, 7));
      parts.push(cone(2.1, 4.2, x, y + 4.6, z, 0x2f6b2e, 8));
      parts.push(cone(1.5, 3.2, x, y + 6.4, z, 0x3a7d36, 8));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'stall', { x: CX - 10, y: this.ground(CX - 10, CZ + 6), z: CZ + 6, rotY: 0.35, text: 'HONEY\nSTALL', color: 0xd9a441 });
    props.add(this.group, 'lamp', { x: CX + 9, y: this.ground(CX + 9, CZ + 7), z: CZ + 7 });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.ground(CX - 8, CZ - 10), z: CZ - 10, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 12, y: this.ground(CX + 12, CZ + 8), z: CZ + 8, rotY: -0.3, color: 0xd9a441 });
    props.add(this.group, 'barrels', { x: CX - 12, y: this.ground(CX - 12, CZ - 12), z: CZ - 12, rotY: 0.2, color: 0x8a5a2a });
    this.ensureKeepers();
  }

  private buildBees() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.beePos, 3));
    this.geos.push(geo);
    this.beeMat = new THREE.PointsMaterial({ color: 0xffd45a, size: 0.22, sizeAttenuation: true, transparent: true, opacity: 0.95 });
    this.bees = new THREE.Points(geo, this.beeMat);
    this.bees.name = 'beehive-bandit-bees';
    this.bees.frustumCulled = false;
    this.bees.visible = false;
    this.dynGroup.add(this.bees);
  }

  private ensureKeepers() {
    if (this.keepers.length) return;
    for (let i = 0; i < 2; i++) {
      try {
        const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i === 1, () => 0.3 + i * 0.23));
        const [x, z] = KEEPER_WP[this.keeperWp[i]];
        m.object.position.set(x, this.ground(x, z), z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.keepers.push(m);
      } catch { /* keepers are decoration */ }
    }
  }

  private placePots() {
    for (let i = 0; i < N_POTS; i++) {
      const [hx, hz] = HIVES[i >> 1];
      const px = hx + (i % 2 ? 2.3 : -2.3), pz = hz + 0.6;
      this.potX.push(px); this.potZ.push(pz); this.potY.push(this.ground(px, pz));
    }
    this.refreshPots();
  }

  private refreshPots() {
    for (let i = 0; i < N_POTS; i++) {
      _m.makeTranslation(this.potX[i], this.potY[i] + 0.35, this.potZ[i]);
      this.pots.setMatrixAt(i, _m);
      this.pots.handles[i].setVisible(!this.potTaken[i]);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.state === 'active') return;
    if (!this.hoursOpen()) { this.game.hud.toast('APIARY CLOSED', `Beehive Bandit runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'beehive bandit entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.state = 'active';
    this.timeLeft = RUN_S;
    this.grabbed = 0;
    this.swarm = SWARM_MIN;
    this.calmAcc = 0;
    this.stingCd = 0;
    this.heistPaid = false;
    this.scorePaid = false;
    this.potTaken.fill(false);
    this.refreshPots();
    this.dynGroup.visible = true;
    this.bees!.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'beehive-bandit', text: 'Grab 8 honey pots - watch the swarm' });
    this.game.hud.toast('HONEY RUN', `${keyHintCap()} a pot, watch the swarm ring, ${RUN_S / 60} minutes`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private grabPot(i: number) {
    if (this.state !== 'active' || this.potTaken[i]) return;
    this.potTaken[i] = true;
    this.grabbed++;
    this.swarm = Math.min(14, this.swarm + 1);
    this.calmAcc = 0;
    this.stingCd = STING_CD; // grace: step out before the grown ring reaches you
    this.pots.handles[i].setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'honey pot' });
    this.game.hud.toast(`POT ${this.grabbed}/8`, `+${PAY.petty} dollars - swarm ${this.swarm.toFixed(0)} m, wait for it to calm`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.grabbed === 4 && !this.heistPaid) {
      this.heistPaid = true;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'half the apiary' });
      this.game.hud.toast('HALF THE APIARY', `+${PAY.heist} dollars bonus`);
    }
    if (this.grabbed >= N_POTS) {
      if (this.swarm < 8 && !this.scorePaid) {
        this.scorePaid = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean sweep, calm swarm' });
        this.game.hud.toast('CLEAN SWEEP', `Swarm under 8 m - +${PAY.score} dollars`);
      }
      this.finish(true);
    }
  }

  private sting(hx: number, hz: number) {
    const p = this.game.player.position;
    const dx = p.x - hx, dz = p.z - hz, len = Math.hypot(dx, dz) || 1;
    const lost = takeUpTo(this.game, PAY.petty, 'bee sting');
    this.game.wanted.addHeat(25);
    p.x = hx + (dx / len) * (this.swarm + 5);
    p.z = hz + (dz / len) * (this.swarm + 5);
    this.stingCd = STING_CD;
    this.game.hud.toast('STUNG!', `-${lost} dollars, shoved 5 m back`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.dynGroup.visible = false;
    if (this.bees) this.bees.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'beehive-bandit' });
    if (ok) this.game.hud.toast('HONEY RUN DONE', `${this.grabbed} pots grabbed`);
    else this.game.hud.toast('TIME UP', `${this.grabbed} pots - the swarm wins this round`);
  }

  stop() { this.finish(false); }

  private nearestHive(px: number, pz: number): number {
    let best = 0, bd = Infinity;
    for (let i = 0; i < HIVES.length; i++) {
      const d = (px - HIVES[i][0]) ** 2 + (pz - HIVES[i][1]) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private stepKeepers(dt: number) {
    for (let i = 0; i < this.keepers.length; i++) {
      const m = this.keepers[i];
      if (!m) continue;
      const [tx, tz] = KEEPER_WP[this.keeperWp[i]];
      const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) {
        this.keeperWp[i] = (this.keeperWp[i] + 1) % KEEPER_WP.length;
        m.play('idle', 0.25);
      } else {
        const speed = 1.6;
        m.object.position.x += (dx / d) * speed * dt;
        m.object.position.z += (dz / d) * speed * dt;
        m.object.position.y = this.ground(m.object.position.x, m.object.position.z);
        m.object.rotation.y = Math.atan2(dx, dz);
        try { m.locomote(speed); } catch { /* not ready yet */ }
      }
      m.update(dt);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.state !== 'active') this.dynGroup.visible = false;
    const p = this.game.player.position;
    const open = this.hoursOpen();
    const interact = (this.game as any).interact;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (onFoot && this.state === 'idle' && open) {
      const sx = CX - 10, sz = CZ + 6;
      if ((p.x - sx) ** 2 + (p.z - sz) ** 2 < START_R * START_R) {
        interact?.offer({
          id: 'beehive-bandit-start', x: sx, y: this.ground(sx, sz) + 1, z: sz, r: 5, priority: 4, hold: 1,
          label: `Steal the honey - ${PAY.petty} dollars entry`,
          act: () => this.startRun(),
        });
        this.setHud(`Honey run: ${keyHintCap()} at the stall - grab 8 pots, mind the swarm`);
      } else this.setHud('');
    } else if (this.state !== 'active') {
      if (onFoot && !open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) this.setHud(`Apiary opens ${OPEN_H}:00 - ${CLOSE_H}:00`);
      else this.setHud('');
    }

    if (this.state === 'active') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.calmAcc += d;
      if (this.calmAcc >= CALM_EVERY) {
        this.calmAcc = 0;
        if (this.swarm > SWARM_MIN) { this.swarm -= 1; this.game.hud.toast('SWARM CALMING', `Swarm now ${this.swarm.toFixed(0)} m`); }
      }
      this.stingCd -= d;
      const hi = this.nearestHive(p.x, p.z);
      const hx = HIVES[hi][0], hz = HIVES[hi][1];
      if (this.stingCd <= 0 && (p.x - hx) ** 2 + (p.z - hz) ** 2 < this.swarm * this.swarm) this.sting(hx, hz);
      if (onFoot) {
        for (let i = 0; i < N_POTS; i++) {
          if (this.potTaken[i]) continue;
          if ((p.x - this.potX[i]) ** 2 + (p.z - this.potZ[i]) ** 2 < GRAB_R * GRAB_R) {
            interact?.offer({
              id: `beehive-bandit-pot-${i}`, x: this.potX[i], y: this.potY[i] + 1, z: this.potZ[i], r: GRAB_R,
              priority: 7, hold: GRAB_HOLD,
              label: `Hold to grab honey pot - +${PAY.petty} dollars, swarm grows`,
              act: () => this.grabPot(i),
            });
          }
        }
      }
      this.setHud(`Pots ${this.grabbed}/8 - swarm ${this.swarm.toFixed(0)} m - ${Math.ceil(this.timeLeft)} s`);
      if (this.state === 'active') this.game.frameBlips.push(this.blip);
      this.updateBees(d, hx, this.hiveY[hi], hz);
    }

    // Swarm ring follows the nearest hive; it stays on show even when idle.
    const hi2 = this.nearestHive(p.x, p.z);
    this.ring.set(HIVES[hi2][0], this.hiveY[hi2] + 0.08, HIVES[hi2][1], this.state === 'active' ? this.swarm : SWARM_MIN);
    this.ring.setColor(this.state === 'active' ? 0xff5533 : 0xffd23f);
    this.ring.setVisible(true);

    if (cam.x - CX < 130 && cam.z - CZ < 130 && cam.x - CX > -130 && cam.z - CZ > -130) this.stepKeepers(d);
  }

  private updateBees(dt: number, hx: number, hy: number, hz: number) {
    if (!this.bees) return;
    const t = this.game.time;
    for (let i = 0; i < N_BEES; i++) {
      const a = this.beePhase[i] + t * (1.6 + (i % 5) * 0.22);
      const r = this.swarm * (0.55 + 0.45 * this.beeHome[i * 2] * 0.4 + 0.25 * Math.sin(this.beePhase[i] * 3 + t * 2));
      this.beePos[i * 3] = hx + Math.cos(a) * r;
      this.beePos[i * 3 + 1] = hy + 1.2 + 0.5 * Math.sin(t * 3 + this.beePhase[i] * 7) + (i % 4) * 0.35;
      this.beePos[i * 3 + 2] = hz + Math.sin(a) * r;
    }
    this.bees.geometry.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.beeMat?.dispose();
    this.pots?.dispose();
    this.ring?.remove();
    for (const m of this.keepers) this.group.remove(m.object);
    this.hud?.remove();
    delete (this.game as any).beehiveBandit;
  }
}
