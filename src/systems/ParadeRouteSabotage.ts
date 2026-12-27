/**
 * S1259 - Parade Route Sabotage: stop the show, start the riot.
 * Hours 12:00-18:00, kit at (-45, -67) on the plaza pavement; floats run the z=-82 street only while live. An interact offer starts a 4-minute
 * sabotage: block 4 blipped parade floats in order, hold 1.5 s at each to
 * drop a barrier (PAY.petty each, double if blocked under 40 s since the
 * last one). The parade regroups every 25 s - a block mid-regroup costs
 * 10 s - and a marshal ped patrols the route (caught within 3 m costs
 * 10 s and 25 heat). Finish pays PAY.big. When the real Parade (z=0,
 * 22 m spacing, lead at game.parade.position) is running its floats are
 * used read-only; otherwise a merged float kit marches the fallback
 * route along z=-82. One merged kit, at most 4 float meshes, one ped,
 * one blip, 1 Hz regroup check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -45, CZ = -67;
const ROUTE_Z = -82;
const ROUND_T = 240, HOLD_T = 1.5, FAST_S = 40, REGROUP_EVERY = 25, REGROUP_WIN = 5, PENALTY_S = 10;
const OPEN_H = 12, CLOSE_H = 18, NEAR = 320, FLOAT_SPEED = 2.2, SPACING = 18, PARA_SPACING = 22;
const COLOUR = 0xffd23f;
const FLOAT_COLS = [0xd81f2b, 0x2ec4ff, 0x35e08a, 0xb45cff];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class ParadeRouteSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private getaway: Getaway;
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private floatGeo: THREE.BufferGeometry | null = null;
  private floatMeshes: THREE.Mesh[] = [];
  private floatMat: THREE.MeshStandardMaterial;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private barriers: InstHandle[] = [];
  private marshal: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b3b', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private blocked = 0;
  private left = 0;
  private sinceBlock = 0;
  private regroupIn = REGROUP_EVERY;
  private regroupLeft = 0;
  private acc = 0;
  private catchCd = 0;
  private wins = 0;
  private useParade = false;
  private fx: number[] = [-90, -108, -126, -144];
  private fz: number[] = [ROUTE_Z, ROUTE_Z, ROUTE_Z, ROUTE_Z];
  private done: boolean[] = [false, false, false, false];
  private wp = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-93, -28, 'the corner kiosk'], [-28, -153, "the baker's cellar"]], 90, 'float keys');
    (game as any).paradeRouteSabotage = this;
    this.group.name = 'parade-route-sabotage';
    this.runGroup.name = 'parade-route-sabotage-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.runGroup);
    this.floatMat = mats.unique({ vertexColors: true, roughness: 0.6, metalness: 0.15 });
    this.buildKit();
    this.buildFloats();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: COLOUR, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: COLOUR, owner: this.group });
    this.beam.setVisible(false);
    for (let i = 0; i < 4; i++) {
      const b = inst.add('box', { x: CX, y: 0.7, z: CZ, sx: 6, sy: 1.1, sz: 0.6, color: 0xff3b3b, owner: this.group });
      b.setVisible(false);
      this.barriers.push(b);
    }
    this.ensureMarshal();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-sabotage'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'parade-sabotage', name: 'PARADE SABOTAGE', glyph: 'P', bg: '#8a1f2b',
        rows: () => [
          { t: 'Parade Route Sabotage', s: this.active ? `Float ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `Block 4 floats, each ${PAY.petty} dollars, finish ${PAY.big} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start the sabotage', s: this.active ? 'Sabotage live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    box(CX, 1.5, CZ - 4.4, 5, 3, 3.4, 0x3a4652);
    box(CX, 3.15, CZ - 4.4, 5.4, 0.3, 3.8, 0x8a5a2a);
    box(CX, 1.6, CZ - 2.65, 4.2, 1.4, 0.08, 0xff3b3b);
    box(CX - 6, 0.5, CZ + 3, 1.2, 1, 1.2, 0x6b4a2e);
    box(CX + 6, 0.5, CZ + 3, 1.2, 1, 1.2, 0x2f6a4a);
    cyl(CX - 6, 1.6, CZ + 3, 0.55, 0.65, 1.1, 0xffd23f, 12);
    cyl(CX + 6, 1.6, CZ + 3, 0.55, 0.65, 1.1, 0x2ec4ff, 12);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.2 }));
      mesh.name = 'parade-sabotage-kit';
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Poles stand only while a run is on (with the floats and their balloon balls).
    const poleParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) poleParts.push(paint(new THREE.CylinderGeometry(0.07, 0.07, 1.1, 6).translate(CX + 8, 0.55, CZ - 4 + i * 2.2), 0x7a6a4a));
    const poleGeo = mergeGeometries(poleParts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    poleParts.forEach((g) => g.dispose());
    if (poleGeo) {
      this.myGeos.push(poleGeo);
      const poles = new THREE.Mesh(poleGeo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.2 }));
      poles.castShadow = false; poles.receiveShadow = true;
      this.runGroup.add(poles);
    }
  }

  /** One merged float kit (trailer, dome, wheels, pennant), shared by all 4 float meshes. */
  private buildFloats() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 12, rx = 0) => {
      const g = new THREE.CylinderGeometry(rT, rB, h, seg);
      if (rx) g.rotateX(rx);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const sph = (x: number, y: number, z: number, r: number, hex: number) => {
      parts.push(paint(new THREE.SphereGeometry(r, 14, 10).translate(x, y, z), hex));
    };
    box(0, 1.05, 0, 10, 0.55, 4.6, 0xb8322c);
    box(0, 0.62, 0, 10.4, 0.3, 5, 0x2b2f36);
    for (const wx of [-3.4, 3.4]) for (const wz of [-2.15, 2.15]) cyl(wx, 0.68, wz, 0.68, 0.68, 0.42, 0x15181d, 14, Math.PI / 2);
    cyl(-4.6, 3.4, -2.2, 0.08, 0.08, 3.6, 0xd8d8d8, 6);
    cyl(-4.6, 3.4, 2.2, 0.08, 0.08, 3.6, 0xd8d8d8, 6);
    sph(0, 4.3, 0, 2.4, 0xff8c1a);
    box(2.4, 1.9, 0, 1.6, 0.5, 1.6, 0x5e2490);
    cyl(-2, 2.2, 0, 0.5, 0.5, 2.6, 0x2ec4ff, 12);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.floatGeo = geo;
    this.myGeos.push(geo);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(geo, this.floatMat);
      m.name = `parade-sabotage-float-${i}`;
      m.castShadow = false;
      m.userData.noBatch = true;
      this.group.add(m);
      this.floatMeshes.push(m);
    }
  }

  private ensureMarshal() {
    if (this.marshal) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.42));
      m.object.position.set(CX + 10, 0, CZ - 6);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marshal = m;
    } catch { this.marshal = null; }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('PARADE SABOTAGE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('PARADE SABOTAGE', 'Go to the sabotage kit first'); return; }
    this.active = true; this.idx = 0; this.blocked = 0; this.left = ROUND_T; this.sinceBlock = 0;
    this.regroupIn = REGROUP_EVERY; this.regroupLeft = 0; this.acc = 0; this.catchCd = 0;
    this.done = [false, false, false, false];
    for (const b of this.barriers) b.setVisible(false);
    this.syncParadeFlag();
    if (!this.useParade) { this.fx = [-90, -108, -126, -144]; this.fz = [ROUTE_Z, ROUTE_Z, ROUTE_Z, ROUTE_Z]; }
    this.game.bus.emit('mission', { kind: 'start', id: 'parade-route-sabotage', text: 'Block 4 parade floats in 4 minutes, then get away' });
    this.game.hud.toast('SABOTAGE LIVE!', `Block 4 floats in 4 minutes - then get away - finish pays ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private syncParadeFlag() {
    try {
      const d = (this.game as any).parade?.debug?.();
      this.useParade = !!(d && d.active);
    } catch { this.useParade = false; }
  }

  private paradeFloat(i: number, out: { x: number; z: number }) {
    const pos = (this.game as any).parade?.position;
    if (pos) { out.x = pos.x - i * PARA_SPACING; out.z = 0; }
    else { out.x = this.fx[i]; out.z = this.fz[i]; }
  }

  private blockFloat() {
    if (!this.active) return;
    const i = this.idx;
    if (i >= 4 || this.done[i]) return;
    const pos = { x: this.fx[i], z: this.fz[i] };
    this.paradeFloat(i, pos);
    const fast = this.sinceBlock < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.done[i] = true; this.blocked++; this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'parade float blocked' });
    const b = this.barriers[i];
    b.setTRS(pos.x, 0.7, pos.z, 6, 1.1, 0.6, 0);
    b.setColor(0xff3b3b);
    b.setVisible(true);
    this.game.hud.toast(`FLOAT BLOCKED ${this.blocked}/4`, `+${pay} dollars${fast ? ' (fast double)' : ''}${this.regroupLeft > 0 ? ' - mid-regroup! -10s' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.regroupLeft > 0) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('MID-REGROUP BLOCK!', `The parade regroups - -${PENALTY_S}s`);
    }
    this.sinceBlock = 0;
    if (this.idx >= 4) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        this.beam.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(), () => this.end(false, 'The getaway failed'));
      }
      return;
    }
  }

  private finish() {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false; this.wins++;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'parade sabotage complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'parade-route-sabotage', text: `All 4 floats blocked - +${PAY.big} dollars` });
    this.game.hud.toast('SHOW STOPPED COLD!', `All 4 floats blocked - +${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'parade-route-sabotage', text: why });
      this.game.hud.toast('SABOTAGE FAILED', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.setHud('');
  }

  private regroup() {
    this.regroupLeft = REGROUP_WIN;
    this.regroupIn = REGROUP_EVERY;
    if (this.useParade) return;
    let lead = -1;
    for (let i = 0; i < 4; i++) if (!this.done[i]) { lead = i; break; }
    if (lead < 0) return;
    let k = 0;
    for (let i = lead; i < 4; i++) {
      if (this.done[i]) continue;
      this.fx[i] = this.fx[lead] - k * SPACING;
      this.fz[i] = ROUTE_Z;
      k++;
    }
  }

  private updateMarshal(dt: number) {
    if (!this.marshal) return;
    const wps: [number, number][] = [[-70, -68], [-40, -68], [5, -68], [-70, -70]];
    const o = this.marshal.object;
    const tx = wps[this.wp % wps.length][0], tz = wps[this.wp % wps.length][1];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.wp++; return; }
    o.position.x += (dx / dist) * 3.2 * dt;
    o.position.z += (dz / dist) * 3.2 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { if (this.marshal.ready) this.marshal.play('walk', 0.15); } catch { /* anim optional */ }
    this.marshal.update(dt);
  }

  private syncFloats(dt: number) {
    for (let i = 0; i < 4; i++) {
      const m = this.floatMeshes[i];
      if (!m) continue;
      if (this.useParade && this.active) {
        m.visible = false;
        continue;
      }
      m.visible = this.visible && this.active;
      if (!m.visible) continue;
      if (this.active && this.done[i]) { /* blocked float stays put */ }
      else if (this.active && this.regroupLeft > 0) { /* regroup pause */ }
      else if (this.active && i === this.idx && (this.game.player.position.x - this.fx[i]) ** 2 + (this.game.player.position.z - this.fz[i]) ** 2 < 49) { /* hold still for the player */ }
      else if (this.active && i > 0 && this.done.some((d, j) => j < i && d)) { /* queue behind a blocked float */ }
      else {
        this.fx[i] += FLOAT_SPEED * dt;
        if (!this.active && this.fx[i] > 30) { this.fx[i] = -30 - i * SPACING; }
      }
      m.position.set(this.fx[i], 0, this.fz[i]);
      m.rotation.y = 0;
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    this.runGroup.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.regroupLeft > 0) this.regroupLeft -= dt;

    if (!this.active) {
      this.useParade = false;
      this.syncFloats(dt);
      for (const b of this.barriers) b.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? COLOUR : 0x5a6a72);
      this.ring.setVisible(true);
      this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'parade-sabotage-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
          label: this.open() ? `Start parade sabotage - 4 floats, then get away, finish pays ${PAY.big} dollars` : `Parade Sabotage (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `PARADE SABOTAGE - block 4 floats in 4 minutes, each ${PAY.petty} dollars (fast under ${FAST_S}s: double), finish ${PAY.big} dollars${this.wins ? ` - shows stopped ${this.wins}` : ''}`
        : `PARADE SABOTAGE - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 150) this.updateMarshal(dt);
      return;
    }

    this.left -= dt; this.sinceBlock += dt;
    if (this.left <= 0) { this.end(false, `Out of time on float ${this.idx + 1} of 4`); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.syncParadeFlag();
      this.regroupIn -= 1;
      if (this.regroupIn <= 0) {
        this.regroup();
        this.game.hud.toast('PARADE REGROUPING!', `Floats re-forming - ${REGROUP_WIN}s window, blocks cost ${PENALTY_S}s`);
      }
    }
    this.syncFloats(dt);
    const pos = { x: this.fx[this.idx], z: this.fz[this.idx] };
    this.paradeFloat(this.idx, pos);
    this.ring.set(pos.x, 0.08, pos.z, 3 + Math.sin(this.game.time * 4) * 0.35);
    this.ring.setColor(this.regroupLeft > 0 ? 0xff3b3b : COLOUR);
    this.ring.setVisible(true);
    this.beam.setTRS(pos.x, 0, pos.z, 1.4, 14, 1.4, 0);
    this.beam.setColor(this.regroupLeft > 0 ? 0xff3b3b : COLOUR);
    this.beam.setVisible(true);
    this.blip.x = pos.x; this.blip.z = pos.z; this.blip.color = '#ff3b3b'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'parade-sabotage-block', x: pos.x, y: 1.2, z: pos.z, r: 4.5, priority: 5, hold: HOLD_T, vehicleOk: true,
        label: `Block float ${this.idx + 1}/4 - hold to drop barrier, +${this.sinceBlock < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.sinceBlock < FAST_S ? ' (fast double)' : ''}`,
        act: () => this.blockFloat(),
      });
    }
    this.updateMarshal(dt);
    if (this.catchCd <= 0 && this.marshal) {
      const o = this.marshal.object.position;
      if ((p.x - o.x) ** 2 + (p.z - o.z) ** 2 < 9) {
        this.catchCd = 3;
        this.left = Math.max(0, this.left - PENALTY_S);
        try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
        this.game.hud.toast('MARSHAL CAUGHT YOU!', `Marshal - -${PENALTY_S}s and +25 heat`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`FLOAT ${this.idx + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - pos.x, p.z - pos.z))}m - regroup in ${Math.max(0, this.regroupIn)}s - finish pays ${PAY.big} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, blocked: this.blocked,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), sinceBlock: +this.sinceBlock.toFixed(1),
      regroupIn: this.regroupIn, regroupLeft: Math.max(0, +this.regroupLeft.toFixed(1)),
      useParade: this.useParade, open: this.open(), wins: this.wins,
      marshal: !!this.marshal, floats: this.floatMeshes.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring.remove(); this.beam.remove(); for (const b of this.barriers) b.remove(); } catch { /* already gone */ }
    this.barriers.length = 0;
    this.floatMeshes.length = 0;
    this.marshal = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    try { this.floatMat.dispose(); } catch { /* shared dispose is safe */ }
    delete (this.game as any).paradeRouteSabotage;
  }
}
