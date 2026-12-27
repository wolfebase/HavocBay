// clearing: 48
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

/**
 * S2642 - Quicksand Sprint: light feet win, heavy loads sink.
 * The sand keeps score: linger and it sinks under your boots, sprint and it
 * stays firm, carry a crate and you move slower while sinking twice as fast.
 * 4 distinct exits in 4 minutes pays PAY.job; 4 exits with no sink pays PAY.score.
 * Sinking past 1.5 m costs PAY.petty and resets your depth. Open 09:00-18:00,
 * PAY.petty entry at the gantry. On foot only: sprint is the stick, picking
 * up a crate is a tap.
 */

const CX = 2300, CZ = -1050, GY = 58.7;
const NEAR = 300, RUN_S = 240;
const FX0 = 2278, FX1 = 2322, FZ0 = -1064, FZ1 = -1036; // sand field rect
const EXITS: { x: number; z: number }[] = [
  { x: 2300, z: -1073 }, { x: 2330, z: -1050 }, { x: 2270, z: -1050 }, { x: 2300, z: -1027 },
];
const CRATES: { x: number; z: number }[] = [
  { x: 2288, z: -1058 }, { x: 2312, z: -1042 },
];
const _m = new THREE.Matrix4(), _c = new THREE.Color();
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export class QuicksandSprint implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private runT = 0;
  private depth = 0;
  private sunk = false;
  private exitsHit: boolean[] = [false, false, false, false];
  private exits = 0;
  private carrying = false;
  private crateFree: boolean[] = [true, true];
  private checkT = 0;
  private sinkWarnT = 0;
  private gy = GY;
  private sandGeo: THREE.BufferGeometry | null = null;
  private crateGeo: THREE.BufferGeometry | null = null;
  private rings: InstBatch | null = null;
  private crateMarks: InstBatch | null = null;
  private foot: ReturnType<typeof inst.add> | null = null;
  private carryMesh: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: -1026, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).quicksandSprint = this;
    this.group.name = 'quicksand-sprint';
    this.group.userData.noBatch = true;
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y) && Math.abs(y - GY) < 3) this.gy = y; } catch { /* keep spec ground */ }
    this.game.gfx.scene.add(this.group);
    this.buildField();
    this.buildProps();
    this.buildMarkers();
    this.buildCarryMesh();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'quicksand', name: 'QUICKSAND', glyph: 'Q', bg: '#c98a3a',
        rows: () => [
          { t: 'Quicksand Sprint', s: this.running ? `Exits ${this.exits}/4 - depth ${this.depth.toFixed(1)}m` : `Open 09:00-18:00 - entry ${PAY.petty} dollars`, c: '#ffd23f' },
          { t: 'Start a sprint', s: this.running ? 'Sprinting now' : `4 exits pays ${PAY.job} dollars, no sink pays ${PAY.score}`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildField() {
    const NX = 22, NZ = 14, x0 = FX0, z0 = FZ0;
    const stepX = (FX1 - FX0) / NX, stepZ = (FZ1 - FZ0) / NZ;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const dry = new THREE.Color(0xd9b06a), wet = new THREE.Color(0xb58a44), pale = new THREE.Color(0xecca8a), tmp = new THREE.Color();
    for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) {
      const x = x0 + i * stepX, z = z0 + j * stepZ;
      const edge = Math.min(i, NX - i, j, NZ - j);
      const y = this.gy + 0.06 + Math.sin(x * 0.9 + z * 1.3) * 0.05 + Math.cos(x * 2.1 - z * 0.7) * 0.03;
      pos.push(x, y, z);
      const v = 0.5 + 0.5 * Math.sin(x * 1.7 + z * 2.3) * Math.sin(z * 0.9 - x * 0.4);
      tmp.copy(wet).lerp(pale, v * 0.7).lerp(dry, 0.25);
      if (edge === 0) tmp.lerp(wet, 0.55); // darker rim so the field reads at a glance
      col.push(tmp.r, tmp.g, tmp.b);
    }
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.sandGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildProps() {
    const y = this.gy;
    props.add(this.group, 'gantry', { x: CX, y, z: -1025, rotY: Math.PI, text: 'QUICKSAND SPRINT', color: 0xd9a03a });
    props.add(this.group, 'stall', { x: 2269, y, z: -1026, rotY: 0.3, text: 'SAND SHOES', color: 0xc98a2a });
    props.add(this.group, 'lamp', { x: 2331, y, z: -1033, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: 2268, y, z: -1066, rotY: 0.9 });
    props.add(this.group, 'crates', { x: 2331, y, z: -1027, rotY: -0.3 });
    props.add(this.group, 'cones', { x: 2300, y, z: -1022, rotY: Math.PI / 2 });
  }

  private buildMarkers() {
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0xffd23f });
    for (let i = 0; i < 4; i++) {
      _p.set(EXITS[i].x, this.gy + 0.12, EXITS[i].z); _q.identity(); _s.set(1, 1, 1);
      _m.compose(_p, _q, _s); this.rings.setMatrixAt(i, _m);
      _c.setHex(0xffd23f); this.rings.setColorAt(i, _c);
    }
    this.crateMarks = inst.batch('box', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1), color: 0xc98a3a });
    for (let i = 0; i < 2; i++) {
      _p.set(CRATES[i].x, this.gy + 0.55, CRATES[i].z); _q.identity(); _s.set(1, 1, 1);
      _m.compose(_p, _q, _s); this.crateMarks.setMatrixAt(i, _m);
      _c.setHex(0xc98a3a); this.crateMarks.setColorAt(i, _c);
    }
    this.foot = inst.add('shadow', { x: CX, y: this.gy + 0.08, z: CZ, scale: 1, color: 0x332211, owner: this.group, visible: false });
  }

  private buildCarryMesh() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.9, 0.8, 0.9).toNonIndexed(); body.translate(0, 0.45, 0); parts.push(body);
    const lid = new THREE.BoxGeometry(0.98, 0.12, 0.98).toNonIndexed(); lid.translate(0, 0.9, 0); parts.push(lid);
    const strap = new THREE.BoxGeometry(0.96, 0.14, 0.2).toNonIndexed(); strap.translate(0, 0.45, 0); parts.push(strap);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.crateGeo = geo;
    this.carryMesh = new THREE.Mesh(geo, mats.std({ color: 0xb57e2e, roughness: 0.8 }));
    this.carryMesh.castShadow = false; this.carryMesh.visible = false;
    this.group.add(this.carryMesh);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }
  private inField(p: THREE.Vector3): boolean { return p.x >= FX0 && p.x <= FX1 && p.z >= FZ0 && p.z <= FZ1; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    if (!charge(this.game, PAY.petty, 'quicksand sprint entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.runT = RUN_S; this.depth = 0; this.sunk = false;
    this.exitsHit = [false, false, false, false]; this.exits = 0;
    this.carrying = false; this.crateFree = [true, true]; this.checkT = 0; this.sinkWarnT = 0;
    for (let i = 0; i < 4; i++) { _c.setHex(0xffd23f); this.rings?.setColorAt(i, _c); }
    this.game.bus.emit('mission', { kind: 'start', id: 'quicksand-sprint', text: 'Sprint the sand - 4 exits, do not linger' });
    this.game.hud.toast('QUICKSAND!', 'Sprint the field - slow feet sink. 4 exits in 4 minutes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, -1026) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.carrying = false;
    if (this.carryMesh) this.carryMesh.visible = false; this.foot?.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'quicksand-sprint', text: 'Sprint stopped' });
  }

  private endRun() {
    this.running = false; this.carrying = false;
    if (this.carryMesh) this.carryMesh.visible = false; this.foot?.setVisible(false);
    this.setHud('');
  }

  private finish() {
    this.endRun();
    if (!this.sunk) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'quicksand sprint, no sink' });
      this.game.hud.toast('NO SINK!', `4 exits, feet dry - +${PAY.score} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'quicksand-sprint', text: `4 exits, no sink - +${PAY.score} dollars` });
    } else {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quicksand sprint complete' });
      this.game.hud.toast('4 EXITS!', `+${PAY.job} dollars (you sank once - sprint harder next time)`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'quicksand-sprint', text: `4 exits - +${PAY.job} dollars` });
    }
  }

  private sinkPenalty() {
    this.sunk = true; this.depth = 0;
    if (this.carrying) { this.carrying = false; if (this.carryMesh) this.carryMesh.visible = false; this.crateFree = [true, true]; this.refreshCrates(); }
    const lost = takeUpTo(this.game, PAY.petty, 'quicksand sink');
    this.game.hud.toast('SUNK!', lost > 0 ? `-${lost} dollars - up again, sprint!` : 'Up again - sprint before it grabs you');
    this.game.bus.emit('mission', { kind: 'objective', id: 'quicksand-sprint', text: 'Sunk past 1.5 m - depth reset' });
  }

  private refreshCrates() {
    if (!this.crateMarks) return;
    for (let i = 0; i < 2; i++) {
      _p.set(CRATES[i].x, this.gy + 0.55, CRATES[i].z); _q.identity(); _s.set(1, 1, 1);
      _m.compose(_p, _q, _s); this.crateMarks.setMatrixAt(i, _m);
      this.crateMarks.handles[i].setVisible(this.crateFree[i]);
    }
  }

  private pickCrate(i: number) {
    if (this.carrying || !this.crateFree[i]) return;
    this.crateFree[i] = false; this.carrying = true; this.refreshCrates();
    this.carryMesh!.visible = true;
    this.game.hud.toast('CRATE!', 'Heavy: half speed, double sink - sprint it out');
  }

  private dropCrate() {
    if (!this.carrying) return;
    this.carrying = false; this.carryMesh!.visible = false; this.crateFree = [true, true]; this.refreshCrates();
    this.game.hud.toast('CRATE DROPPED', 'Light feet again');
  }

  fixedUpdate(_dt: number) {
    if (this.disposed || !this.running) return;
    const p = this.game.player;
    if (!p || p.vehicle) return;
    // Only while a sprint is live: a crate (or deep sand) caps the on-foot
    // velocity before Player.fixedUpdate re-accelerates toward its max.
    const cap = this.carrying ? 3.2 : this.depth > 1.0 ? 3.8 : 99;
    if (cap < 99) {
      const len = Math.hypot(p.velocity.x, p.velocity.z);
      if (len > cap) { const k = cap / len; p.velocity.x *= k; p.velocity.z *= k; }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    if (!this.running) {
      if (p && !p.vehicle && !(this.game as any).dead && this.open() && (p.position.x - CX) ** 2 + (p.position.z + 1026) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'quicksand-sprint-start', x: CX, y: this.gy + 1, z: -1026, r: 6, priority: 3,
          label: `Quicksand sprint - ${PAY.petty} dollars entry, 4 exits pays ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud('QUICKSAND - sprint the sand, slow feet sink');
      } else this.setHud('');
      return;
    }

    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) {
      this.endRun();
      this.game.hud.toast('TIME UP', `${this.exits}/4 exits`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'quicksand-sprint', text: 'Time up' });
      return;
    }

    const inside = this.inField(p.position);
    const speed = Math.max(0, p.moveSpeed || 0);

    // Sink check, 10 Hz: lingering deepens, sprinting recovers.
    this.checkT += d;
    if (this.checkT >= 0.1) {
      this.checkT = 0;
      if (inside) {
        let rate = speed < 1 ? 0.09 : speed < 3 ? 0.045 : speed < 5.5 ? 0.015 : -0.06;
        if (this.carrying) rate = rate > 0 ? rate * 2 : rate * 0.5;
        this.depth = Math.max(0, Math.min(2, this.depth + rate));
        if (this.depth > 1.5) this.sinkPenalty();
      } else if (this.depth > 0) {
        this.depth = Math.max(0, this.depth - 0.03);
      }
    }

    // Exit rings: 4 distinct exits finish the sprint.
    for (let i = 0; i < 4; i++) {
      if (this.exitsHit[i]) continue;
      if ((p.position.x - EXITS[i].x) ** 2 + (p.position.z - EXITS[i].z) ** 2 < 10.24) {
        this.exitsHit[i] = true; this.exits++;
        _c.setHex(0x3cdc5a); this.rings?.setColorAt(i, _c);
        if (this.carrying) { this.carrying = false; this.carryMesh!.visible = false; this.crateFree = [true, true]; this.refreshCrates(); this.game.hud.toast('EXIT + CRATE DELIVERED', `${this.exits}/4 exits`); }
        else this.game.hud.toast(`EXIT ${this.exits}/4`, this.exits < 4 ? 'Next exit - sprint, do not linger' : 'All 4 exits!');
        if (this.exits >= 4) { this.finish(); return; }
      }
    }

    // Crate pickup / drop offers (tap on phones, hold E on desktop).
    if (!this.carrying) {
      for (let i = 0; i < 2; i++) {
        if (!this.crateFree[i]) continue;
        if ((p.position.x - CRATES[i].x) ** 2 + (p.position.z - CRATES[i].z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `quicksand-crate-${i}`, x: CRATES[i].x, y: this.gy + 1, z: CRATES[i].z, r: 3.5, priority: 4, hold: 1,
            label: 'Pick up crate - heavy: half speed, double sink',
            act: () => this.pickCrate(i),
          });
        }
      }
    } else {
      (this.game as any).interact?.offer({
        id: 'quicksand-drop', x: p.position.x, y: p.position.y + 1, z: p.position.z, r: 2.5, priority: 4,
        label: 'Drop crate', act: () => this.dropCrate(),
      });
    }

    // Sink feedback at the feet: a dark patch that grows as depth climbs.
    if (this.foot) {
      const show = inside && this.depth > 0.05;
      this.foot.setVisible(show);
      if (show) this.foot.set(p.position.x, this.gy + 0.08, p.position.z, 1 + this.depth * 1.1);
    }
    if (this.carryMesh && this.carrying) {
      this.carryMesh.position.set(p.position.x + Math.sin(p.facing) * 0.55, Math.max(this.gy, p.position.y) + 0.9 - this.depth * 0.25, p.position.z + Math.cos(p.facing) * 0.55);
      this.carryMesh.rotation.y = p.facing;
    }

    this.sinkWarnT -= d;
    if (this.depth > 1.0 && this.sinkWarnT <= 0) { this.sinkWarnT = 2; this.game.hud.toast('SINKING!', 'Move! Sprint out before 1.5 m'); }
    this.setHud(`QUICKSAND ${this.exits}/4 - ${Math.ceil(this.runT)}s - depth ${this.depth.toFixed(1)}m${this.carrying ? ' - CRATE' : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, exits: this.exits, depth: Math.round(this.depth * 100) / 100, carrying: this.carrying, sunk: this.sunk, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.runT)), x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.rings?.dispose(); this.rings = null;
    this.crateMarks?.dispose(); this.crateMarks = null;
    this.foot?.remove(); this.foot = null;
    this.sandGeo?.dispose(); this.sandGeo = null;
    this.crateGeo?.dispose(); this.crateGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).quicksandSprint;
  }
}
