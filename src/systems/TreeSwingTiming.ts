/**
 * S2409 - Tree Swing Timing: release on the beat or land in the mud.
 * Forest slope at (1650, 256), 10:00-19:00. A pendulum that only counts
 * at the top: hold E to pump the arc, let go within 0.3 s of the forward
 * crest to fly to the next flag pole and plant a flag. Too early or too
 * late lands in the mud and costs PAY.petty. 4 flags pays PAY.job, a
 * flawless run pays PAY.score. One swing mesh, 4 onlookers, camera > 300 m
 * does no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 1650, CZ = 256;
const OPEN_H = 10, CLOSE_H = 19, ROUND_T = 240, NEAR = 300;
const L = 6; // rope length
const PIVOT_H = 5.2; // branch height above ground
const WINDOW = 0.3; // seconds after the crest that still counts
const MIN_ARC = 0.55; // radians of forward crest needed to reach a pole

const _v = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class TreeSwingTiming implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private swingPivot = new THREE.Group(); // rotates around Z: the pendulum
  private flags: THREE.Mesh[] = [];
  private flagColors = [0xff3b3b, 0xffc93c, 0x3ee06a, 0x3cb8ff];
  private onlookers: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private mounted = false;
  private flying = false;
  private left = 0;
  private flagsPlanted = 0;
  private attempts = 0;
  private perfect = true;
  private theta = 0;
  private omega = 0;
  private prevOmega = 0;
  private crestTime = -10;
  private crestArc = 0;
  private pumpFlash = 0;
  private flyT = 0;
  private flyDur = 0.9;
  private flyFrom = new THREE.Vector3();
  private flyTo = new THREE.Vector3();
  private flyOk = false;
  private eWasDown = false;
  private gy = 100;

  constructor(private game: Game) {
    (game as any).treeSwingTiming = this;
    this.group.name = 'tree-swing-timing';
    game.gfx.scene.add(this.group);
    this.gy = this.groundY(CX, CZ);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: this.gy, z: CZ, scale: 1, color: 0x3ee06a, owner: this.group });
    this.beam.setVisible(false);
    this.spawnOnlookers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe066;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tree-swing', name: 'TREE SWING', glyph: 'T', bg: '#2f7a3d',
        rows: () => [
          { t: 'Tree Swing Timing', s: this.active ? `Flags ${this.flagsPlanted}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `Entry ${PAY.petty} dollars, 4 flags pays ${PAY.job} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a swing session', s: this.active ? 'Session live' : `Entry ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private groundY(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 100;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private polePos(i: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(CX + 11 + i * 6.5, this.groundY(CX + 11 + i * 6.5, CZ), CZ);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8, rz = 0) => {
      const g = new THREE.CylinderGeometry(r, r * 1.25, h, seg);
      if (rz) g.rotateZ(rz);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    // Big host tree: trunk, low branch reaching forward, canopy blobs.
    const gy = this.gy;
    cyl(CX, gy + 3.2, CZ, 0.85, 6.4, 0x6b4a2e, 9);
    cyl(CX - 1.2, gy + 6.8, CZ, 0.35, 2.4, 0x6b4a2e, 7, 0.6);
    cyl(CX + 1.4, gy + 6.4, CZ, 0.3, 2.0, 0x5a3d26, 7, -0.5);
    // Low branch the rope hangs from: pivot at +2.6 m forward of the trunk.
    cyl(CX + 1.3, gy + PIVOT_H, CZ, 0.28, 2.8, 0x7a5636, 8, Math.PI / 2 - 0.08);
    for (const [dx, dy, dz, r] of [[0, 8.4, 0, 2.6], [-1.8, 7.6, 0.6, 1.9], [1.9, 7.8, -0.5, 2.0], [0.4, 9.2, 0.4, 1.6]] as const)
      parts.push(paint(new THREE.SphereGeometry(r, 10, 7).translate(CX + dx, gy + dy, CZ + dz), 0x3d7a3a));
    // 4 flag poles in a row, plus a mud patch and a sand landing strip.
    for (let i = 0; i < 4; i++) {
      const px = CX + 11 + i * 6.5, pz = CZ;
      cyl(px, this.groundY(px, pz) + 1.6, pz, 0.09, 3.2, 0xd8cdb4, 6);
      box(px, this.groundY(px, pz) + 0.15, pz, 1.6, 0.3, 1.6, 0x8a7a5a);
    }
    box(CX - 6, this.groundY(CX - 6, CZ + 6) + 0.06, CZ + 6, 4.5, 0.12, 3.4, 0x6a4a2a); // mud
    box(CX - 6, this.groundY(CX - 6, CZ + 6) + 0.13, CZ + 6, 3.6, 0.05, 2.6, 0x7a5a34);
    box(CX + 3, this.groundY(CX + 3, CZ) + 0.06, CZ, 8, 0.12, 3.2, 0xc9b98a); // sand strip
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.name = 'tree-swing-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Flag cloths, hidden until planted.
    for (let i = 0; i < 4; i++) {
      const px = CX + 11 + i * 6.5;
      const f = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.75, 0.06), mats.basic({ color: this.flagColors[i] }));
      f.position.set(px + 0.62, this.groundY(px, CZ) + 2.9, CZ);
      f.visible = false;
      this.flags.push(f);
      this.group.add(f);
    }
    // The swing itself: one pivot group holding rope + seat, rotated by theta.
    this.swingPivot.position.set(CX + 2.6, gy + PIVOT_H, CZ);
    const ropeMat = mats.std({ color: 0xd8c9a0, roughness: 0.9 });
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, L, 6), ropeMat);
    rope.position.y = -L / 2;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.12, 0.55), mats.std({ color: 0x8a5a2a, roughness: 0.8 }));
    seat.position.y = -L;
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.2, 6).rotateZ(Math.PI / 2), mats.std({ color: 0x4a6a3a, roughness: 0.7 }));
    bar.position.y = -L + 0.5;
    this.swingPivot.add(rope, seat, bar);
    this.group.add(this.swingPivot);
    // Dressing: stall, lamp, floodlight, crates, bench on the slope side.
    props.add(this.group, 'stall', { x: CX - 9, y: this.groundY(CX - 9, CZ - 7), z: CZ - 7, rotY: 0.4, text: 'SWING\nTIMING', color: 0x3d7a3a });
    props.add(this.group, 'lamp', { x: CX - 4, y: this.groundY(CX - 4, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX + 6, y: this.groundY(CX + 6, CZ - 6), z: CZ - 6, rotY: -0.5, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 11, y: this.groundY(CX - 11, CZ + 4), z: CZ + 4, rotY: 0.3 });
    props.add(this.group, 'bench', { x: CX - 3, y: this.groundY(CX - 3, CZ + 4), z: CZ + 4, rotY: 0.2 });
  }

  private spawnOnlookers() {
    const spots: [number, number, number][] = [
      [CX - 5, CZ - 3, 0.7], [CX - 2, CZ + 3, -0.5], [CX + 8, CZ + 4, 2.6], [CX + 20, CZ - 4, -2.2],
    ];
    for (let i = 0; i < spots.length; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(spots[i][0], this.groundY(spots[i][0], spots[i][1]), spots[i][1]);
        m.object.rotation.y = spots[i][2];
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.onlookers.push(m);
      } catch { /* no crowd this visit */ }
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  start(): boolean {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return false;
    if (!this.open()) { this.game.hud.toast('TREE SWING', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return false; }
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 8) {
      this.game.hud.toast('TREE SWING', 'Go to the swing ring first');
      return false;
    }
    if (!charge(this.game, PAY.petty, 'tree swing entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return false;
    }
    this.active = true; this.left = ROUND_T; this.flagsPlanted = 0; this.attempts = 0; this.perfect = true;
    for (const f of this.flags) f.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'tree-swing-timing', text: 'Plant 4 flags - release at the crest' });
    this.game.hud.toast('TREE SWING', `4 flags in 4 minutes - entry ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    return true;
  }

  stop(ok = false, why = '') { this.end(ok, why); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.mounted || this.flying) { this.game.player.frozen = false; this.mounted = false; this.flying = false; }
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tree-swing-timing', text: why || 'Session over' });
      this.game.hud.toast('SWING OVER', why || 'Session over');
    }
    this.setHud('');
  }

  private mount() {
    if (!this.active || this.mounted || this.flying) return;
    this.mounted = true;
    this.theta = 0.3; this.omega = 0; this.prevOmega = 0;
    this.crestTime = -10; this.crestArc = 0; this.eWasDown = false;
    this.game.player.frozen = true;
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private seatPos(out: THREE.Vector3): THREE.Vector3 {
    return out.set(CX + 2.6 + L * Math.sin(this.theta), this.gy + PIVOT_H - L * Math.cos(this.theta) + 0.4, CZ);
  }

  private release() {
    if (!this.active || !this.mounted || this.flying) return;
    this.mounted = false;
    this.attempts++;
    const sinceCrest = this.game.time - this.crestTime;
    const ok = this.crestArc >= MIN_ARC && sinceCrest >= 0 && sinceCrest <= WINDOW;
    this.flying = true; this.flyT = 0;
    this.seatPos(this.flyFrom);
    this.polePos(Math.min(this.flagsPlanted, 3), this.flyTo);
    this.flyTo.y += 1.1;
    this.flyOk = ok;
    if (ok) {
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.perfect = false;
      takeUpTo(this.game, PAY.petty, 'mud landing');
      this.game.hud.toast('IN THE MUD!', `Released ${sinceCrest < 0 ? 'before any crest' : `${sinceCrest.toFixed(1)}s after the crest`} - ${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
  }

  private landFlight() {
    this.flying = false;
    if (this.flyOk) {
      const idx = this.flagsPlanted;
      this.flagsPlanted++;
      if (this.flags[idx]) this.flags[idx].visible = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crest release flag' });
      this.game.hud.toast(`FLAG PLANTED ${this.flagsPlanted}/4`, `Crest release - +${PAY.petty} dollars`);
      this.polePos(idx, _v);
      this.game.player.teleport(_v.set(_v.x, this.groundY(_v.x, CZ) + 0.3, CZ));
      this.game.player.frozen = false;
      if (this.flagsPlanted >= 4) {
        const bonus = this.perfect ? PAY.score : PAY.job;
        this.active = false;
        this.game.bus.emit('cash', { amount: bonus, reason: this.perfect ? 'flawless swing run' : 'all 4 flags' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'tree-swing-timing', text: `All 4 flags - +${bonus} dollars` });
        this.game.hud.toast(this.perfect ? 'FLAWLESS!' : 'ALL 4 FLAGS!', `+${bonus} dollars${this.perfect ? ' - every flag on first try' : ''}`);
        this.setHud('');
      }
    } else {
      const mx = CX - 6, mz = CZ + 6;
      this.game.player.teleport(_v.set(mx, this.groundY(mx, mz) + 0.3, mz));
      this.game.player.frozen = false;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, mounted: this.mounted, flying: this.flying,
      flags: this.flagsPlanted, attempts: this.attempts, arc: Math.abs(this.theta),
      crestArc: this.crestArc, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      open: this.open(), x: CX, z: CZ,
    };
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    for (const o of this.onlookers) o.update(d);

    if (!this.active) {
      this.swingPivot.rotation.z = Math.sin(this.game.time * 0.9) * 0.12; // idle sway on camera
      this.ring.set(CX, this.gy + 0.08, CZ, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffd23f : 0x5a6a72);
      this.ring.setVisible(true);
      this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'tree-swing-start', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4,
          label: this.open() ? `Swing timing session - entry ${PAY.petty} dollars, 4 flags pays ${PAY.job} dollars` : `Tree Swing (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open() && Math.hypot(p.x - CX, p.z - CZ) < 12
        ? `TREE SWING - hold E to pump, let go at the top - entry ${PAY.petty} dollars`
        : '');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, `Out of time - ${this.flagsPlanted}/4 flags`); return; }

    if (this.flying) {
      this.flyT += d;
      const u = Math.min(1, this.flyT / this.flyDur);
      const x = this.flyFrom.x + (this.flyTo.x - this.flyFrom.x) * u;
      const y = this.flyFrom.y + (this.flyTo.y - this.flyFrom.y) * u + Math.sin(Math.PI * u) * 2.2;
      this.game.player.teleport(_v.set(x, y, CZ));
      if (u >= 1) this.landFlight();
      this.setHud(`FLAG ${Math.min(this.flagsPlanted + 1, 4)}/4 - ${Math.ceil(this.left)}s left`);
      return;
    }

    if (this.mounted) {
      // Pendulum: gravity restores, holding E pumps energy in step with motion.
      const pumping = this.game.input.down('KeyE');
      this.prevOmega = this.omega;
      this.omega += (-(9.8 / L) * Math.sin(this.theta) - (pumping ? 0.03 : 0.1) * this.omega) * d;
      if (pumping && Math.abs(this.omega) > 0.15) this.omega += Math.sign(this.omega) * 2.6 * d;
      this.theta += this.omega * d;
      if (this.theta > 1.2) { this.theta = 1.2; this.omega = Math.min(0, this.omega); }
      if (this.theta < -1.2) { this.theta = -1.2; this.omega = Math.max(0, this.omega); }
      // Forward crest: angular velocity flips through zero at the top.
      if (this.prevOmega > 0 && this.omega <= 0 && this.theta > 0.15) {
        this.crestTime = this.game.time;
        this.crestArc = this.theta;
        this.pumpFlash = 0.4;
      }
      this.swingPivot.rotation.z = -this.theta;
      this.seatPos(_v);
      this.game.player.teleport(_v);
      this.game.player.facing = 0;
      const arcPct = Math.round(Math.min(1, Math.abs(this.theta) / 1.1) * 100);
      const nearCrest = this.theta > 0.55 && this.omega > 0 && this.omega < 0.9;
      this.beam.setTRS(CX + 2.6 + L * Math.sin(this.theta), this.gy + PIVOT_H - L * Math.cos(this.theta) + 0.4, CZ, 1.6, 4, 1.6, 0);
      this.beam.setColor(nearCrest ? 0xffc93c : this.game.time - this.crestTime < WINDOW ? 0x3ee06a : 0xffd23f);
      this.beam.setVisible(true);
      // Let go: key release, or the tap prompt shown only near the crest.
      const eDown = this.game.input.down('KeyE');
      if (this.eWasDown && !eDown) this.release();
      this.eWasDown = eDown;
      if (nearCrest && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'tree-swing-release', x: CX + 2.6, y: this.gy + 2, z: CZ, r: 8, priority: 6,
          label: 'LET GO NOW - crest!',
          act: () => this.release(),
        });
      }
      const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
      this.setHud(nearCrest ? `CREST! LET GO - flag ${this.flagsPlanted + 1}/4 - ${mins}:${String(secs).padStart(2, '0')}`
        : this.game.time - this.crestTime < WINDOW ? `RELEASE NOW! - flag ${this.flagsPlanted + 1}/4 - ${mins}:${String(secs).padStart(2, '0')}`
        : `ARC ${arcPct}% - hold E to pump, let go at the top - flag ${this.flagsPlanted + 1}/4 - ${mins}:${String(secs).padStart(2, '0')}`);
      if (Math.hypot(p.x - CX, p.z - CZ) < 60) this.game.frameBlips.push(this.blip);
      return;
    }

    // Session live, player on foot: remount offer at the swing.
    this.swingPivot.rotation.z = Math.sin(this.game.time * 0.9) * 0.12;
    this.ring.set(CX, this.gy + 0.08, CZ, 3.2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.beam.setVisible(false);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'tree-swing-mount', x: CX, y: this.gy + 1, z: CZ, r: 4.5, priority: 5,
        label: `Grab the swing - flag ${this.flagsPlanted + 1}/4, ${Math.ceil(this.left)}s left`,
        act: () => this.mount(),
      });
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`FLAGS ${this.flagsPlanted}/4 - grab the swing - ${mins}:${String(secs).padStart(2, '0')} left`);
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.mounted = false; this.flying = false;
    if (this.game.player.frozen) this.game.player.frozen = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).treeSwingTiming;
  }
}
