/**
 * S1123 - Rope Swing Race: swing the skyline, land the pads.
 * Hub at (94, 219), 16:00-21:00. A hold offer starts a 4-minute race over
 * 4 rope lines in order: hold to work 1 s to grab a line, then swing hands-free
 * to its landing pad for PAY.petty (double over 12 m/s). Finishing pays
 * PAY.score. A gust every 25 s drops a swinging player (grabbing mid-gust
 * costs 10 s) and a rival swinger ped races the same lines - beaten to a
 * pad costs 10 s. Tower lines are checked against CableCars (`?.`) for the
 * skyline height, else a merged local rope kit is used. One merged kit,
 * 4 rope Line meshes, one ped, one blip.
 * IDLE: only a 3 m wooden frame with a coiled ship's rope and a sign at the
 * hub (94, 219) on the pavement. The 22-28 m masts, ropes and landing pads
 * are run only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 94, CZ = 219; // pavement strip, 12 m east of the x=82 road (checked free)
const ROUND_T = 240, HOLD_T = 1, GUST_EVERY = 25, GUST_LEN = 4, PENALTY = 10;
const OPEN_H = 16, CLOSE_H = 21, NEAR = 350, FAST = 12;

interface LineDef { sx: number; sz: number; px: number; pz: number; speed: number; dur: number; dist: number }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class RopeSwingRace implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // masts, ropes, landing pads: run only
  private ring!: InstHandle;
  private padRing!: InstHandle;
  private beam!: InstHandle;
  private ropes: THREE.Line[] = [];
  private ropeMat = new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95 });
  private lines: LineDef[] = [];
  private towerH = 24;
  private usedCableCars = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private landed = 0;
  private left = 0;
  private swinging = false;
  private swingT = 0;
  private swingDur = 1;
  private swingSpeed = 0;
  private gustIn = GUST_EVERY;
  private gustLeft = 0;
  private gusting = false;
  private rival: CharacterModel | null = null;
  private rivalIdx = 0;
  private rivalU = 0;
  private rivalDur = 8;
  private rivalBeaten: boolean[] = [false, false, false, false];
  private races = 0;
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).ropeSwingRace = this;
    this.group.name = 'rope-swing-race';
    this.runGroup.name = 'rope-swing-race-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    // Verify CableCars tower lines first: if its loops exist, trust its skyline height.
    try {
      const cc: any = (game as any).cableCars;
      const loops = cc?.loops;
      if (Array.isArray(loops) && loops.length && typeof loops[0].ay === 'number') {
        this.usedCableCars = true;
        this.towerH = Math.min(28, Math.max(22, (loops[0].ay + loops[0].by) / 2 - 6));
      } else if (cc?.debug?.().built === true) this.usedCableCars = true;
    } catch { /* fallback kit below */ }
    this.makeLines();
    this.buildRunKit();
    this.buildDayFrame();
    this.buildRopes();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.padRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x3ee06a, owner: this.group });
    this.padRing.setVisible(false);
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffd23f, owner: this.group });
    this.beam.setVisible(false);
    this.spawnRival();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe066;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-race'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rope-swing', name: 'ROPE SWING', glyph: 'R', bg: '#8a5a1a',
        rows: () => [
          { t: 'Rope Swing Race', s: this.active ? `Line ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `4 lines, finish pays ${PAY.score} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a race', s: this.active ? 'Race live' : `Finish pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private makeLines() {
    // Every tower and pad sits on a pavement strip (11-13 m off a street
    // centre, >=11 m off the other axis), all checked free with near.mjs:
    // 70,191 -> 12,257 | 70,233 -> 152,233 | 94,233 -> 12,233 | 70,149 -> 152,149
    const defs: [number, number, number, number, number][] = [
      [-24, -28, -82, 38, 13.5],
      [-24, 14, 58, 14, 11],
      [0, 14, -82, 14, 13],
      [-24, -70, 58, -70, 14.5],
    ];
    this.lines = defs.map(([dx, dz, px, pz, speed]) => {
      const sx = CX + dx, sz = CZ + dz, wx = CX + px, wz = CZ + pz;
      const dist = Math.hypot(wx - sx, wz - sz);
      return { sx, sz, px: wx, pz: wz, speed, dur: dist / speed, dist };
    });
  }

  private buildRunKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10) =>
      parts.push(paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex));
    for (const l of this.lines) {
      const yaw = Math.atan2(l.px - l.sx, l.pz - l.sz);
      box(l.sx, this.towerH / 2, l.sz, 0.9, this.towerH, 0.9, 0x6b4a2e); // tower mast
      box(l.sx, this.towerH + 0.4, l.sz, 0.5, 0.8, 3.4, 0x8a939c, yaw); // crossbar
      box(l.sx, this.towerH + 0.9, l.sz, 0.15, 0.6, 0.15, 0xffd23f, yaw); // flag pole tip
      box(l.px, 0.3, l.pz, 4.6, 0.6, 4.6, 0x3a4149); // landing pad
      box(l.px, 0.66, l.pz, 4.0, 0.08, 4.0, 0x3ee06a);
      for (const [ox, oz] of [[-2.1, -2.1], [2.1, -2.1], [-2.1, 2.1], [2.1, 2.1]] as const)
        cyl(l.px + ox, 1.4, l.pz + oz, 0.09, 2.2, 0xffd23f, 6);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.name = 'rope-swing-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.runGroup.add(mesh);
  }

  private buildDayFrame() {
    // All-day start: a 3 m wooden frame on the pavement with a coiled
    // ship's rope and a sign, facing the x=82 road.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const torus = (x: number, y: number, z: number, r: number, hex: number) => {
      const g = new THREE.TorusGeometry(r, 0.09, 8, 20);
      g.rotateX(Math.PI / 2);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    box(CX - 1.2, 1.5, CZ, 0.18, 3, 0.18, 0x6b4a33);
    box(CX + 1.2, 1.5, CZ, 0.18, 3, 0.18, 0x6b4a33);
    box(CX, 2.95, CZ, 2.6, 0.18, 0.18, 0x8a5a2e);
    box(CX, 1.45, CZ, 2.6, 0.14, 0.14, 0x8a5a2e);
    box(CX - 1.2, 0.5, CZ, 0.5, 0.5, 0.5, 0x4a3a2a); // feet
    box(CX + 1.2, 0.5, CZ, 0.5, 0.5, 0.5, 0x4a3a2a);
    for (let i = 0; i < 3; i++) torus(CX + 2.2, 0.12 + i * 0.16, CZ + 0.6, 0.45 - i * 0.05, 0x9a7a4a); // coiled ship's rope
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0 }));
      mesh.name = 'rope-swing-day-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 2.2, rotY: Math.PI / 2, text: 'ROPE SWING', color: 0xffd23f });
  }

  private buildRopes() {
    for (const l of this.lines) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 12; i++) {
        const u = i / 12;
        pts.push(new THREE.Vector3(
          l.sx + (l.px - l.sx) * u,
          this.towerH + (3.2 - this.towerH) * u - 3.5 * Math.sin(Math.PI * u),
          l.sz + (l.pz - l.sz) * u));
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.ropeMat);
      line.name = 'rope-swing-line'; line.frustumCulled = false;
      this.ropes.push(line);
      this.runGroup.add(line);
    }
  }

  private spawnRival() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.name = 'rope-swing-rival';
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false;
      this.group.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('ROPE SWING RACE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('ROPE SWING RACE', 'Go to the hub ring first'); return; }
    this.active = true; this.idx = 0; this.landed = 0; this.left = ROUND_T;
    this.swinging = false; this.gusting = false; this.gustLeft = 0; this.gustIn = GUST_EVERY;
    this.rivalIdx = 0; this.rivalU = 0; this.rivalDur = 8;
    this.rivalBeaten = [false, false, false, false];
    this.races++;
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-swing-race', text: 'Swing 4 rope lines in 4 minutes' });
    this.game.hud.toast('ROPE SWING RACE', `4 lines - each ${PAY.petty} dollars, over ${FAST} m/s pays double, finish ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private grab() {
    if (!this.active || this.swinging) return;
    const l = this.lines[this.idx];
    if (!l) return;
    if (this.gusting) {
      this.left = Math.max(0, this.left - PENALTY);
      this.game.hud.toast('GUST GRAB', `Grabbing mid-gust costs ${PENALTY} s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
    }
    this.swinging = true; this.swingT = 0; this.swingDur = l.dur; this.swingSpeed = l.speed;
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private swingPos(l: LineDef, u: number, out: THREE.Vector3) {
    out.set(
      l.sx + (l.px - l.sx) * u,
      this.towerH + (0.4 - this.towerH) * u + Math.sin(Math.PI * u) * 5,
      l.sz + (l.pz - l.sz) * u);
    return out;
  }

  private land() {
    const l = this.lines[this.idx];
    if (!l) return;
    this.swinging = false;
    this.game.player.frozen = false;
    this.game.player.teleport(this._v.set(l.px, 0.3, l.pz));
    const fast = this.swingSpeed > FAST;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.landed++;
    this.game.bus.emit('cash', { amount: pay, reason: 'rope swing landed' });
    this.game.hud.toast(`LANDED ${this.landed}/4`, `+${pay} dollars${fast ? ' - fast swing, double!' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.idx >= this.lines.length - 1) { this.finish(); return; }
    this.idx++;
  }

  private gustDrop() {
    const l = this.lines[this.idx];
    if (!l) return;
    this.swinging = false;
    this.game.player.frozen = false;
    this.game.player.teleport(this._v.set(l.sx, 0.3, l.sz));
    this.left = Math.max(0, this.left - PENALTY);
    this.game.hud.toast('GUST!', `A gust swung you off the line - ${PENALTY} s lost`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private finish() {
    this.active = false; this.swinging = false; this.game.player.frozen = false;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'rope swing race complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'rope-swing-race', text: `All 4 lines - +${PAY.score} dollars` });
    this.game.hud.toast('RACE COMPLETE!', `All 4 lines swung - +${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.swinging = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rope-swing-race', text: why });
      this.game.hud.toast('RACE OVER', why);
    }
    this.game.player.frozen = false;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    this.runGroup.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const windy = wind ? Math.hypot(wind.x, wind.z) > 6 : ((this.game as any).weather?.cur?.wind ?? 0) > 0.6;

    if (!this.active) {
      if (this.rival?.object) this.rival.object.visible = false;
      this.padRing.setVisible(false); this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffd23f : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'rope-swing-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start rope swing race - finish pays ${PAY.score} dollars` : `Rope Swing Race (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `ROPE SWING - 4 lines in 4 minutes, each ${PAY.petty} dollars (double over ${FAST} m/s), finish ${PAY.score} dollars${this.usedCableCars ? ' - skyline towers live' : ''}${this.races ? ` - races ${this.races}` : ''}`
        : `ROPE SWING - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on line ${this.idx + 1} of 4`); return; }
    const l = this.lines[this.idx];
    if (!l) { this.end(false, 'No lines left'); return; }

    // Gusts every 25 s (20 s in strong wind): drop a swing, or punish a grab.
    if (!this.gusting) {
      this.gustIn -= dt;
      if (this.gustIn <= 0) {
        this.gusting = true; this.gustLeft = GUST_LEN;
        this.game.hud.toast('GUST INCOMING!', 'A gust is tearing across the skyline');
        if (this.swinging) this.gustDrop();
      }
    } else {
      this.gustLeft -= dt;
      if (this.gustLeft <= 0) { this.gusting = false; this.gustIn = windy ? 20 : GUST_EVERY; }
    }

    // Rival swinger ped: same lines, slower than a fast player.
    if (this.rival) {
      this.rival.object.visible = true;
      this.rivalU += dt / this.rivalDur;
      if (this.rivalU >= 1) {
        this.rivalU = 0;
        if (this.rivalIdx === this.idx && !this.rivalBeaten[this.idx]) {
          this.rivalBeaten[this.idx] = true;
          if (!this.swinging) {
            this.left = Math.max(0, this.left - PENALTY);
            this.game.hud.toast('BEATEN TO THE PAD!', `The rival landed line ${this.idx + 1} first - ${PENALTY} s`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
          }
        }
        this.rivalIdx++;
        if (this.rivalIdx >= this.lines.length) { this.rivalIdx = this.lines.length - 1; this.rival.object.visible = false; }
        this.rivalDur = 8 + this.rivalIdx * 1.5;
      }
      const rl = this.lines[this.rivalIdx];
      if (rl && this.rivalIdx < this.lines.length) {
        this.swingPos(rl, this.rivalU, this._v);
        this.rival.object.position.copy(this._v);
        this.rival.object.rotation.y = Math.atan2(rl.px - rl.sx, rl.pz - rl.sz);
        this.rival.update(dt);
      }
    }

    if (this.swinging) {
      this.swingT += dt;
      const u = Math.min(1, this.swingT / this.swingDur);
      this.swingPos(l, u, this._v);
      this.game.player.teleport(this._v);
      this.game.player.facing = Math.atan2(l.px - l.sx, l.pz - l.sz);
      if (u >= 1) this.land();
    } else if (!this.game.dead && !this.game.player.vehicle && (p.x - l.sx) ** 2 + (p.z - l.sz) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'rope-swing-grab', x: l.sx, y: 1, z: l.sz, r: 4.5, priority: 5, hold: HOLD_T,
        label: `Grab line ${this.idx + 1}/4 - hold to work, swing ${Math.round(l.dist)}m at ${l.speed} m/s${l.speed > FAST ? ' (double pay!)' : ''}${this.gusting ? ' - GUST: -10s!' : ''}`,
        act: () => this.grab(),
      });
    }

    this.ring.set(l.sx, 0.08, l.sz, 3 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.gusting ? 0xff5a3a : 0xffd23f);
    this.ring.setVisible(true);
    this.padRing.set(l.px, 0.08, l.pz, 2.8);
    this.padRing.setColor(0x3ee06a);
    this.padRing.setVisible(true);
    this.beam.setTRS(l.px, 0, l.pz, 1.5, 10, 1.5, 0);
    this.beam.setColor(0x3ee06a);
    this.beam.setVisible(true);
    this.blip.x = l.sx; this.blip.z = l.sz;
    this.blip.color = this.gusting ? '#ff5a3a' : '#ffd23f';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(this.swinging
      ? `SWINGING LINE ${this.idx + 1}/4 - ${this.swingSpeed.toFixed(1)} m/s${this.swingSpeed > FAST ? ' (double pay)' : ''} - ${mins}:${String(secs).padStart(2, '0')}`
      : `LINE ${this.idx + 1}/4 - go to the tower ring - ${mins}:${String(secs).padStart(2, '0')} left${this.gusting ? ` - GUST ${Math.ceil(this.gustLeft)}s` : ''}${this.rivalIdx > this.idx ? ' - rival ahead!' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, swinging: this.swinging, gusting: this.gusting,
      idx: this.idx, landed: this.landed, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      rivalIdx: this.rivalIdx, open: this.open(), usedCableCars: this.usedCableCars,
      races: this.races, lines: this.lines.length, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.swinging = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring.remove(); this.padRing.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.ropeMat.dispose();
    for (const r of this.ropes) r.geometry.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ropeSwingRace;
  }
}
