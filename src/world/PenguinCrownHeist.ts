/**
 * S3449 — Penguin Crown Heist: the ice-cream wagon at Sunset Shore (134, 566).
 * 08:00-18:00, an on-foot hold offer starts a 240-second heist: slide the
 * crown sled through 4 blipped gates in order, hold 1.5 s at each. The fun is:
 * the ice is the road — the sled sits on a 2.2 m crushed-ice lane between
 * gates, so work a gate standing on ice and it slides clean. Work it on dry
 * sand (cutting across the inside) and the sled skips: Ice Skip, -10 seconds.
 * A guard penguin waddles to each gate — caught within 3 m costs 10 seconds.
 * Clearing a gate while wanted pays +25%. Finishing banks PAY.heist.
 * Idle picture: one white / sea-green wagon, striped awning, penguins on the
 * counter, a 2 m crushed-ice heap, crown on a cushion in the window, plus
 * six PropKit props. Gates, ice lanes, ramps and posts exist only during a
 * run. One moving thing idle: the guard waddles and the awning lamp pulses
 * on one unique emissive material. Two merged materials + that lamp. Skip
 * when the camera is over 400 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 134, CZ = 566;
const START_H = 8, END_H = 18, HEIST_SECS = 240, HOLD = 1.5, CATCH_DIST = 3, CATCH_COST = 10;
const NEAR = 400;
const ICE_HALF = 1.25, SKIP_COST = 10; // ice lanes are 2.2 m wide; sand = Ice Skip
const MERGED = { vertexColors: true, roughness: 0.7, flatShading: true };
const GATES: ReadonlyArray<readonly [number, number]> = [[154, 588], [114, 588], [114, 544], [154, 544]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function ball(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(r, 12, 10); g.scale(sx, sy, sz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function penguinGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    ball(0.32, 0, 0.52, 0, 0x23262e, 0.85, 1.35, 0.9),
    ball(0.27, 0, 0.5, 0.09, 0xf2f4f6, 0.78, 1.2, 0.75),
    ball(0.21, 0, 0.98, 0.02, 0x1d2026),
    tint(flat(new THREE.ConeGeometry(0.06, 0.2, 8).rotateX(Math.PI / 2).translate(0, 0.96, 0.26)), 0xf08a2e),
    tint(flat(new THREE.BoxGeometry(0.07, 0.42, 0.2).rotateZ(-0.35).translate(-0.33, 0.55, 0)), 0x1d2026),
    tint(flat(new THREE.BoxGeometry(0.07, 0.42, 0.2).rotateZ(0.35).translate(0.33, 0.55, 0)), 0x1d2026),
    tint(flat(new THREE.BoxGeometry(0.14, 0.04, 0.22).translate(-0.12, 0.02, 0.08)), 0xf08a2e),
    tint(flat(new THREE.BoxGeometry(0.14, 0.04, 0.22).translate(0.12, 0.02, 0.08)), 0xf08a2e),
    tint(flat(new THREE.ConeGeometry(0.11, 0.3, 6).rotateX(-Math.PI / 2.4).translate(0, 0.68, -0.3)), 0x1d2026),
  ];
  return mergeGeometries(parts, false)!;
}
function sledGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(1.4, 0.14, 2.2, 0, 0.28, 0, 0xd98a3a),
    box(1.5, 0.12, 0.18, 0, 0.18, -1.15, 0x8a5a2a),
    box(1.5, 0.12, 0.18, 0, 0.18, 1.15, 0x8a5a2a),
    box(0.9, 0.12, 0.9, 0, 0.42, 0, 0x6a4a2e),
    box(0.7, 0.35, 0.7, 0, 0.68, 0, 0xffd23f),
    box(0.8, 0.12, 0.8, 0, 0.95, 0, 0xff8a2e),
  ];
  return mergeGeometries(parts, false)!;
}

export class PenguinCrownHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private run = new THREE.Group();
  private base = 0;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private catchCd = 0;
  private heists = 0;
  private guard: THREE.Mesh | null = null;
  private guardX = CX; private guardZ = CZ - 4; private guardYaw = 0; private guardPhase = 0;
  private sleds: THREE.Mesh[] = [];
  private slideIdx = -1; private slideT = 0;
  private iceGates = 0;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private sledFrom = new THREE.Vector3(); private sledTo = new THREE.Vector3();
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private shore: number | null = null;

  constructor(private game: Game) {
    (game as any).penguinCrownHeist = this;
    this.group.name = 'penguin-crown-heist';
    try { const y = (game as any).city?.waterLevel?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.shore = y; } catch { /* no waterLevel */ }
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.run);
    this.buildStatic();
    this.buildGuard();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  /** direction the sled travels into gate i: from the previous gate along the ice lane */
  private incoming(i: number): [number, number] {
    const [px, pz] = GATES[(i + GATES.length - 1) % GATES.length];
    const [gx, gz] = GATES[i], dx = gx - px, dz = gz - pz, len = Math.hypot(dx, dz) || 1;
    return [dx / len, dz / len];
  }
  /** on the crushed-ice lanes (the rectangle between consecutive gates)? */
  private onIce(x: number, z: number): boolean {
    for (let i = 0; i < GATES.length; i++) {
      const [ax, az] = GATES[i], [bx, bz] = GATES[(i + 1) % GATES.length];
      const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz || 1;
      let t = ((x - ax) * dx + (z - az) * dz) / len2; t = Math.max(0, Math.min(1, t));
      const ex = x - (ax + dx * t), ez = z - (az + dz * t);
      if (ex * ex + ez * ez <= ICE_HALF * ICE_HALF) return true;
    }
    return false;
  }
  private colonyPresent(): boolean {
    try { const d = this.game.feature('Penguins')?.debug?.(); return !!d && typeof d === 'object'; } catch { return false; }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) });
  }

  private buildStatic() {
    const b = this.base;
    // Idle picture: an old ice-cream wagon (white / sea green, striped awning),
    // penguins on its counter and on a low heap of crushed ice, crown in the window.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(3.4, 0.5, 4.6, CX, b + 0.25, CZ, 0x5f9a94)); // chassis
    parts.push(box(3.0, 1.5, 4.2, CX, b + 1.25, CZ, 0xf2ece0)); // wagon body
    parts.push(box(3.05, 0.35, 4.25, CX, b + 2.15, CZ, 0x5f9a94)); // sea-green roof band
    parts.push(box(3.2, 0.85, 0.5, CX, b + 1.55, CZ - 2.25, 0x5f9a94)); // counter front
    parts.push(box(3.3, 0.08, 0.6, CX, b + 2.02, CZ - 2.25, 0x9a7b58)); // counter top
    parts.push(box(2.6, 0.7, 0.1, CX, b + 1.5, CZ - 2.12, 0x9fd4e8)); // window glass
    parts.push(box(0.55, 0.14, 0.4, CX, b + 1.55, CZ - 2.1, 0xd9705a)); // cushion
    parts.push(box(0.35, 0.12, 0.35, CX, b + 1.68, CZ - 2.1, 0xffd23f)); // crown in the window
    for (let i = 0; i < 5; i++) { // striped awning
      parts.push(box(0.68, 0.06, 1.1, CX - 1.36 + i * 0.68, b + 2.5, CZ - 2.7, i % 2 ? 0xf2ece0 : 0xd9705a, 0.35));
    }
    for (const dx of [-1.4, 1.4]) parts.push(box(0.14, 1.1, 0.14, CX + dx, b + 0.55, CZ - 2.9, 0x9a7b58));
    for (const [wx, wz] of [[-1.2, -1.6], [1.2, -1.6], [-1.2, 1.6], [1.2, 1.6]])
      parts.push(box(0.5, 0.5, 0.5, CX + wx, b + 0.25, CZ + wz, 0x2a2f36));
    // Crushed-ice heap: low, uneven, about 2 m wide, beside the wagon.
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * Math.PI * 2, r = 0.55 + (i % 3) * 0.32;
      parts.push(ball(0.3 + (i % 4) * 0.07, CX + 3.1 + Math.cos(a) * r, b + 0.18 + (i % 3) * 0.12, CZ + Math.sin(a) * r * 1.3, i % 2 ? 0xeaf6fb : 0xd6ecf5, 1, 0.55, 1));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std(MERGED));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The one moving light: a pulsing lamp under the awning, own material.
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffc873, emissiveIntensity: 1 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    lamp.position.set(CX, b + 2.28, CZ - 2.7); lamp.castShadow = false;
    this.group.add(lamp);
    // Six PropKit props around the wagon, inside the gate loop, off the lanes.
    props.add(this.group, 'stall', { x: CX - 6.5, z: CZ + 3.5, rotY: 0.3, text: 'COLD CROWN', color: 0x5f9a94 });
    props.add(this.group, 'sign', { x: CX + 6, z: CZ - 4.5, rotY: -0.4, text: 'CROWN', color: 0xd9705a });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ - 5, color: 0xd9705a });
    props.add(this.group, 'desk', { x: CX + 5.5, z: CZ + 4, rotY: -0.5, text: 'TICKETS', color: 0x5f9a94 });
    props.add(this.group, 'barrels', { x: CX - 4, z: CZ + 5.5, rotY: 0.4, color: 0x5f9a94 });
    props.add(this.group, 'cones', { x: CX - 7.5, z: CZ - 4, rotY: 0.9, color: 0xd9705a });
    // Penguins: some on the counter, some on the ice heap, a few on the sand.
    const pGeo = penguinGeo();
    const pParts: THREE.BufferGeometry[] = [];
    const spots: Array<[number, number, number, number]> = [
      [CX - 0.9, b + 2.06, CZ - 2.25, 0.2], [CX + 0.9, b + 2.06, CZ - 2.25, -0.3],
      [CX + 3.1, b + 0.55, CZ - 0.6, 0.5], [CX + 3.5, b + 0.45, CZ + 0.7, -0.4],
      [CX - 3.5, b, CZ - 1.5, 1.2], [CX - 3.2, b, CZ + 2, 0.1], [CX + 3.8, b, CZ + 2.4, -1.0],
    ];
    for (const [x, y, z, ry] of spots) {
      const g = pGeo.clone(); g.rotateY(ry); g.translate(x, y, z); pParts.push(g);
    }
    const merged = mergeGeometries(pParts, false);
    pParts.forEach((g) => g.dispose()); pGeo.dispose();
    if (merged) {
      const peng = new THREE.Mesh(merged, mats.std(MERGED));
      peng.castShadow = false; this.group.add(peng);
    }
    // Run only: crushed-ice lanes (flat sheets, not boxes), stepped ramps,
    // gates and the ring of posts. The lanes are the road between gates.
    const run: THREE.BufferGeometry[] = [];
    for (let i = 0; i < GATES.length; i++) {
      const [ax, az] = GATES[i], [bx, bz] = GATES[(i + 1) % GATES.length];
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
      const lane = tint(flat(new THREE.PlaneGeometry(2.2, len).rotateX(-Math.PI / 2)), 0xcfeefb);
      lane.rotateY(Math.atan2(dx, dz)); lane.translate((ax + bx) / 2, 0.04, (az + bz) / 2);
      run.push(lane);
      const [gx, gz] = GATES[i];
      const px = -dz / len, pz = dx / len, ry = Math.atan2(dx, dz);
      // ramp steps approaching this gate along its incoming lane
      run.push(box(2.2, 0.12, 1.2, gx - dx / len * 3.6, 0.06, gz - dz / len * 3.6, 0xdff2ff, ry));
      run.push(box(2.2, 0.24, 1.2, gx - dx / len * 2.3, 0.12, gz - dz / len * 2.3, 0xbfe4f7, ry));
      run.push(box(0.35, 2.6, 0.35, gx - px * 2.4, 1.3, gz - pz * 2.4, 0x8fd0ff));
      run.push(box(0.35, 2.6, 0.35, gx + px * 2.4, 1.3, gz + pz * 2.4, 0x8fd0ff));
      run.push(box(5.2, 0.3, 0.3, gx, 2.6, gz, 0x6fc2f5, ry));
      run.push(box(4.6, 0.12, 0.12, gx, 1.9, gz, 0xffd23f, ry));
    }
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * Math.PI * 2;
      run.push(box(0.18, 1.1, 0.18, CX + Math.cos(a) * 34, 0.55, CZ + Math.sin(a) * 34, 0x6a4a2e));
    }
    const runGeo = mergeGeometries(run, false);
    run.forEach((g) => g.dispose());
    if (runGeo) {
      const mesh = new THREE.Mesh(runGeo, mats.std(MERGED));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.run.add(mesh);
    }
    this.run.visible = false;
  }

  private buildGuard() {
    const geo = penguinGeo();
    const mesh = new THREE.Mesh(geo, mats.std(MERGED));
    mesh.castShadow = false; mesh.scale.setScalar(1.25);
    mesh.position.set(this.guardX, 0, this.guardZ);
    this.group.add(mesh);
    this.guard = mesh;
  }

  private start() {
    if (this.active || !this.inHours()) return;
    this.active = true; this.idx = 0; this.timeLeft = HEIST_SECS; this.catchCd = 0; this.slideIdx = -1; this.iceGates = 0;
    this.guardX = CX; this.guardZ = CZ - 4;
    GATES.forEach(([gx, gz], i) => {
      const old = this.sleds[i]; if (old) { this.group.remove(old); old.geometry.dispose(); }
      const mesh = new THREE.Mesh(sledGeo(), mats.std(MERGED));
      mesh.castShadow = false;
      const [dx, dz] = this.incoming(i); // on the ice lane, 5 m before the gate
      mesh.position.set(gx - dx * 5, this.groundY(gx, gz), gz - dz * 5);
      mesh.rotation.y = Math.atan2(dx, dz);
      this.group.add(mesh);
      this.sleds[i] = mesh;
    });
    this.game.bus.emit('mission', { kind: 'start', id: 'penguin-crown-heist', text: 'Slide the crown through 4 ice gates' });
    this.game.bus.emit('toast', { big: 'CROWN HEIST!', small: `4 ice gates, ${HEIST_SECS} seconds — dodge the guard penguin` });
    try { this.game.wanted.addHeat(60); } catch { /* wanted optional */ }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private clearGate() {
    const [gx, gz] = GATES[this.idx];
    // Ice Skip: the sled is dragged to the gate from where you stand — on the
    // crushed-ice lane it slides clean; on dry sand it skips and costs 10 s.
    if (this.onIce(this.game.player.position.x, this.game.player.position.z)) {
      this.iceGates++;
    } else {
      this.timeLeft -= SKIP_COST;
      this.game.hud.toast('ICE SKIP!', `Sled on dry sand - -${SKIP_COST} seconds, slide on ice between gates`);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', gx, gz);
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `crown gate ${this.idx + 1}${wanted ? ' (wanted bonus)' : ''}` });
    this.game.hud.toast(`GATE ${this.idx + 1} SLID!`, `+${pay} dollars${wanted ? ' - wanted +25%' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', gx, gz);
    // Slide this gate's sled forward through the gate.
    const mesh = this.sleds[this.idx];
    if (mesh) {
      const [dx, dz] = this.incoming(this.idx);
      this.sledFrom.copy(mesh.position);
      this.sledTo.set(gx + dx * 4, mesh.position.y, gz + dz * 4);
      this.slideIdx = this.idx; this.slideT = 0;
    }
    this.idx++;
    if (this.idx >= GATES.length) this.finish(true);
  }

  private finish(ok: boolean) {
    this.active = false; this.slideIdx = -1;
    if (ok) {
      this.heists++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'penguin crown heist' });
      this.game.hud.toast('CROWN BANKED!', `+${PAY.heist} dollars`);
      try { this.game.wanted.addHeat(80); } catch { /* wanted optional */ }
    } else {
      this.game.hud.toast('HEIST LOST', 'The emperor is awake and the guard penguin remembers');
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'penguin-crown-heist' });
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR;
    this.group.visible = near;
    this.run.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const playerNear = Math.hypot(p.x - CX, p.z - CZ) <= 120;
    const open = this.inHours();
    const interact = (this.game as any).interact;

    if (!this.active) {
      if (playerNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#ffd23f' : '#888888';
        this.game.frameBlips.push(this.blip);
        this.ring?.set(CX, this.groundY(CX, CZ) + 0.06, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring?.setColor(open ? 0xffd23f : 0x888888);
        this.ring?.setVisible(true);
      } else this.ring?.setVisible(false);
      if (interact && typeof interact.offer === 'function' && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        interact.offer({
          id: 'penguin-crown-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: open ? `Start the crown heist - 4 gates, finish pays ${PAY.heist} dollars` : 'Crown rookery closed - open 08:00-18:00',
          act: () => this.start(),
        });
      }
      this.setHud(playerNear ? (open ? `CROWN ROOKERY - heist open, finish pays ${PAY.heist} dollars${this.colonyPresent() ? ' (real colony on the sandbar)' : ''}` : 'CROWN ROOKERY - open 08:00-18:00') : '');
      // Idle life: guard penguin waddles in place, awning lamp pulses.
      this.guardPhase += dt * 6;
      if (this.guard) {
        this.guard.position.set(this.guardX, this.groundY(this.guardX, this.guardZ) + Math.abs(Math.sin(this.guardPhase)) * 0.06, this.guardZ);
        this.guard.rotation.set(Math.sin(this.guardPhase) * 0.08, Math.sin(this.game.time * 0.4) * 0.5, Math.cos(this.guardPhase) * 0.08);
      }
      if (this.lampMat) this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3.2) * 0.5;
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.finish(false); return; }
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3.2) * 0.5;

    // Guard penguin waddles to the current gate; caught within 3 m costs 10 s.
    const [gx, gz] = GATES[this.idx];
    const dx = gx - this.guardX, dz = gz - this.guardZ, dist = Math.hypot(dx, dz);
    if (dist > 0.4) {
      const speed = 4.2 * dt;
      this.guardX += dx / dist * Math.min(speed, dist);
      this.guardZ += dz / dist * Math.min(speed, dist);
      this.guardYaw = Math.atan2(dx, dz);
      this.guardPhase += dt * 9;
    }
    if (this.guard) {
      this.guard.position.set(this.guardX, this.groundY(this.guardX, this.guardZ) + Math.abs(Math.sin(this.guardPhase)) * 0.06, this.guardZ);
      this.guard.rotation.set(Math.sin(this.guardPhase) * 0.08, this.guardYaw, Math.cos(this.guardPhase) * 0.08);
    }
    if (this.catchCd <= 0 && Math.hypot(p.x - this.guardX, p.z - this.guardZ) < CATCH_DIST) {
      this.catchCd = 5;
      this.timeLeft -= CATCH_COST;
      this.game.hud.toast('GUARD PENGUIN GOT YOU!', `Caught - -${CATCH_COST} seconds`);
      try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
      this.guardX = CX; this.guardZ = CZ - 4; // guard scurries back to the nest
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }

    // Sled slide-through animation.
    if (this.slideIdx >= 0 && this.sleds[this.slideIdx]) {
      this.slideT += dt / 0.8;
      const mesh = this.sleds[this.slideIdx];
      const t = Math.min(1, this.slideT);
      mesh.position.lerpVectors(this.sledFrom, this.sledTo, t * t * (3 - 2 * t));
      if (t >= 1) this.slideIdx = -1;
    }

    this.blip.x = gx; this.blip.z = gz; this.blip.color = '#ff5a3a'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring?.set(gx, this.groundY(gx, gz) + 0.06, gz, 2.8 + Math.sin(this.game.time * 5) * 0.3);
    this.ring?.setColor(0xff5a3a);
    this.ring?.setVisible(true);

    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && Math.hypot(p.x - gx, p.z - gz) < 3.5) {
      interact.offer({
        id: 'penguin-crown-gate', x: gx, y: 1, z: gz, r: 3.5, priority: 6, hold: HOLD,
          label: this.onIce(p.x, p.z) ? `Hold to slide gate ${this.idx + 1}/4 on ice${this.game.wanted.level > 0 ? ' - wanted +25%' : ''}` : `Hold gate ${this.idx + 1}/4 on sand - Ice Skip costs ${SKIP_COST}s`,
        act: () => this.clearGate(),
      });
    }
    const m = Math.floor(Math.max(0, this.timeLeft) / 60);
    const s = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`CROWN HEIST ${this.idx}/4 - ${m}:${String(s).padStart(2, '0')} left - ${this.iceGates} on ice, dodge the guard`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx, done: this.idx,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.inHours(),
      heists: this.heists, shore: this.shore, colony: this.colonyPresent(),
      guard: [Math.round(this.guardX), Math.round(this.guardZ)], sleds: this.sleds.length, iceGates: this.iceGates,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.run);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.run.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove(); this.ring = null;
    this.lampMat?.dispose(); this.lampMat = null;
    this.hud?.remove();
    delete (this.game as any).penguinCrownHeist;
  }
}
