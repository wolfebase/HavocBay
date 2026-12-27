// clearing: 60
/**
 * S2509 Smoke Relay Run - light the next pot before the wind turns.
 * Lighting a pot starts a smoke column the wind bends downwind; the next
 * pot to light is the most downwind unlit pot from the last one lit.
 * Chase the plume, not a map: light it before the wind veers and the
 * target moves. 4 pots in wind order pays PAY.job, all 4 before any
 * wind shift pays PAY.score; a pot the wind has left costs PAY.petty.
 * Entry PAY.petty, 4 minutes, open 10:00-18:00. Perf: 4 inst pots,
 * 4 peds, plume of 16 inst orbs, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 1282, CZ = -1162;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const LIGHT_HOLD = 1.2;
const POT_R = 3.5;
const PUFFS = 16;
const PUFF_LIFE = 6;

const STALL: readonly [number, number] = [CX - 8, CZ + 7];
// Diamond of pots around the clearing.
const POTS: readonly (readonly [number, number])[] = [
  [-20, -14], [20, -14], [20, 14], [-20, 14],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();
const _s = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}
function compass(wx: number, wz: number): string {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return names[Math.round(((Math.atan2(wx, -wz) * 180 / Math.PI) + 360) % 360 / 45) % 8];
}

export class SmokeRelayRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private pots!: InstBatch;
  private flames!: InstBatch;
  private rings!: InstBatch;
  private plume!: InstBatch;
  private deckGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 8 };
  private disposed = false;
  private baseY = 27.6;
  private runners: CharacterModel[] = [];

  private running = false;
  private timeLeft = DURATION;
  private lit: boolean[] = [false, false, false, false];
  private litCount = 0;
  private target = -1; // pot the plume points to
  private source = 0; // pot the current plume rises from
  private windAngle = 0.6; // direction smoke drifts (sin, -cos style: wx=sin, wz=-cos)
  private windLeft = 18; // seconds until the wind veers
  private shifted = false; // a wind shift happened during this run
  private flawed = false; // a wrong pot was lit
  private puffAge: number[] = [];
  private nextWind = 18;

  constructor(private game: Game) {
    (game as any).smokeRelayRun = this;
    this.group.name = 'smoke-relay-run';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    for (let i = 0; i < PUFFS; i++) this.puffAge.push((i / PUFFS) * PUFF_LIFE);
    game.gfx.scene.add(this.group);
    this.build();
    this.pots = inst.batch('box', POTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 0.55, 1.1), color: 0x8a4a2e });
    this.flames = inst.batch('orb', POTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.9, 0.5), color: 0xff8a2e });
    this.rings = inst.batch('ring', POTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1, 2.4), color: 0xffd23f });
    this.plume = inst.batch('orb', PUFFS, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0xcfd4d8 });
    for (let i = 0; i < POTS.length; i++) {
      const x = CX + POTS[i][0], z = CZ + POTS[i][1];
      _m.makeTranslation(x, this.yAt(x, z) + 0.28, z);
      this.pots.setMatrixAt(i, _m);
      _m.makeTranslation(x, this.yAt(x, z) + 0.9, z);
      this.flames.setMatrixAt(i, _m);
      _m.makeTranslation(x, this.yAt(x, z) + 0.12, z);
      this.rings.setMatrixAt(i, _m);
      this.flames.handles[i].setVisible(false);
      this.rings.handles[i].setVisible(false);
    }
    this.pickTarget(0);
    this.updatePotVisuals();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'smoke-relay', name: 'SMOKE RELAY', glyph: 'S', bg: '#7a3d1a',
      rows: () => [
        { t: 'Smoke Relay Run', s: this.running ? `Pots ${this.litCount}/4 - wind to ${compass(Math.sin(this.windAngle), -Math.cos(this.windAngle))} ${Math.ceil(this.windLeft)}s` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - entry ${PAY.petty} dollars`, c: '#ff9a3d' },
        { t: 'Start a run', s: this.running ? 'Run live' : `4 pots in wind order pay ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Low wooden deck, iron fire-ring frames and sand berms - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(44, 0.4, 34), 0x7a5c3a, CX, this.baseY + 0.2, CZ));
    parts.push(part(new THREE.BoxGeometry(46, 0.3, 1.2), 0x8a6a44, CX, this.baseY + 0.55, CZ - 17, 0.05));
    parts.push(part(new THREE.BoxGeometry(46, 0.3, 1.2), 0x8a6a44, CX, this.baseY + 0.55, CZ + 17, -0.04));
    for (let i = 0; i < 4; i++) {
      const x = CX + POTS[i][0], z = CZ + POTS[i][1];
      const y = this.yAt(x, z);
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + i;
        parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 0.7, 6), 0x39424a, x + Math.sin(a) * 0.95, y + 0.35, z + Math.cos(a) * 0.95, a));
      }
      parts.push(part(new THREE.CylinderGeometry(0.8, 0.95, 0.25, 12), 0x5a6068, x, y + 0.5, z));
      parts.push(part(new THREE.BoxGeometry(0.6, 0.6, 0.6), 0xd8a24a, x + 1.6, y + 0.3, z + 1.2, i * 0.4));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.deckGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: Math.PI / 4, text: 'SMOKE RELAY', color: 0xd8542e });
    props.add(this.group, 'lamp', { x: STALL[0] + 4, z: STALL[1] + 2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 16, rotY: Math.PI, color: 0xff9a3d });
    props.add(this.group, 'gantry', { x: CX, z: CZ + 15, text: 'SMOKE RELAY', color: 0xff8a2e });
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 3, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'barrels', { x: CX + 7, z: CZ + 4, rotY: 0.2, color: 0xd8542e });
    try {
      for (let i = 0; i < 4; i++) {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.13 + i * 0.11));
        const x = CX + POTS[i][0] + 2.2, z = CZ + POTS[i][1];
        m.object.position.set(x, this.yAt(x, z), z);
        m.object.rotation.y = Math.atan2(CX - x, CZ - z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.runners.push(m);
        this.group.add(m.object);
      }
    } catch { this.runners.length = 0; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  // Most downwind unlit pot from `from`; ties broken by nearer first.
  private pickTarget(from: number) {
    const wx = Math.sin(this.windAngle), wz = -Math.cos(this.windAngle);
    const fx = CX + POTS[from][0], fz = CZ + POTS[from][1];
    let best = -1, bestScore = -1e9;
    for (let i = 0; i < POTS.length; i++) {
      if (this.lit[i]) continue;
      const dx = CX + POTS[i][0] - fx, dz = CZ + POTS[i][1] - fz;
      const score = dx * wx + dz * wz - Math.hypot(dx, dz) * 0.15;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    this.target = best;
  }

  private veerWind() {
    this.windAngle += (Math.random() < 0.5 ? -1 : 1) * (0.9 + Math.random() * 0.7);
    this.windLeft = 16 + Math.random() * 5;
    if (this.running) {
      this.shifted = true;
      this.pickTarget(this.source);
      this.game.hud.toast('WIND VEERED!', 'The plume turned - chase it to the new pot');
      _pos.set(CX, this.baseY + 2, CZ);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _pos });
    }
  }

  start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('SMOKE RELAY CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'smoke relay entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.lit = [false, false, false, false];
    this.litCount = 0;
    this.source = 0;
    this.windLeft = this.nextWind = 18;
    this.shifted = false; this.flawed = false;
    this.updatePotVisuals();
    this.pickTarget(this.source);
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-relay', text: 'Light the pots in wind order - chase the plume' });
    this.game.hud.toast('SMOKE RELAY', `${keyHintCap('E', true)} to light the pot the plume points to`);
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-relay' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'smoke relay complete' });
      this.game.hud.toast('RELAY COMPLETE!', `+${PAY.job} dollars`);
      if (!this.shifted && !this.flawed) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'smoke relay before the wind turned' });
        this.game.hud.toast('BEFORE THE WIND TURNED!', `+${PAY.score} dollars bonus`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'smoke-relay' });
    }
  }

  private updatePotVisuals() {
    for (let i = 0; i < POTS.length; i++) {
      this.flames.handles[i].setVisible(this.lit[i] || i === this.source);
      this.rings.handles[i].setVisible(i === this.target && (this.running || true));
      this.pots.setColorAt(i, _c.setHex(this.lit[i] ? 0x4a4e52 : i === this.target ? 0xc46a2e : 0x8a4a2e));
      this.rings.setColorAt(i, _c.setHex(i === this.target ? 0xffd23f : 0x9feaff));
    }
  }

  private lightPot(i: number) {
    if (!this.running || this.lit[i]) return;
    const good = i === this.target;
    this.lit[i] = true;
    this.litCount++;
    this.source = i;
    _pos.set(CX + POTS[i][0], this.yAt(CX + POTS[i][0], CZ + POTS[i][1]) + 1.5, CZ + POTS[i][1]);
    (this.game as any).audio?.play(good
      ? '/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg'
      : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55, position: _pos });
    if (good) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'smoke pot lit in wind order' });
      this.game.hud.toast(`POT ${this.litCount}/4 LIT`, `+${PAY.petty} dollars - follow the plume`);
    } else {
      this.flawed = true;
      const lost = takeUpTo(this.game, PAY.petty, 'smoke pot lit against the wind');
      this.game.hud.toast('WIND HAS LEFT IT', lost > 0 ? `-${lost} dollars - chase the plume` : 'Chase the plume, not the map');
    }
    this.updatePotVisuals();
    if (this.litCount >= POTS.length) { this.stop(true); return; }
    this.pickTarget(this.source);
    this.updatePotVisuals();
  }

  private stepPlume(d: number) {
    const sx = CX + POTS[this.source][0], sz = CZ + POTS[this.source][1];
    const sy = this.yAt(sx, sz);
    const wx = Math.sin(this.windAngle), wz = -Math.cos(this.windAngle);
    for (let i = 0; i < PUFFS; i++) {
      this.puffAge[i] += d;
      if (this.puffAge[i] > PUFF_LIFE) this.puffAge[i] -= PUFF_LIFE;
      const t = this.puffAge[i] / PUFF_LIFE;
      const rise = t * 10;
      const drift = t * t * 9 + t * 1.5;
      const wob = Math.sin(this.game.time * 1.7 + i * 1.3) * 0.6 * t;
      _m.makeTranslation(sx + wx * drift - wz * wob, sy + 1 + rise, sz + wz * drift + wx * wob);
      _m.scale(_s.setScalar(0.4 + t * 2.1));
      this.plume.setMatrixAt(i, _m);
      this.plume.setColorAt(i, _c.setHSL(0.08 + t * 0.03, 0.12 - t * 0.06, 0.62 - t * 0.18));
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (dx * dx + dz * dz < 120 * 120) for (const r of this.runners) r.update(d);

    this.windLeft -= d;
    if (this.windLeft <= 0) this.veerWind();
    // Idle plume from pot 0 so the place reads before a run starts.
    if (!this.running && this.source !== 0) { this.source = 0; this.pickTarget(0); this.updatePotVisuals(); }
    this.stepPlume(d);
    // Target ring pulses; flames flicker.
    if (this.target >= 0) {
      const x = CX + POTS[this.target][0], z = CZ + POTS[this.target][1];
      _m.makeTranslation(x, this.yAt(x, z) + 0.12, z);
      _m.scale(_s.set(0.92 + Math.sin(this.game.time * 4) * 0.12, 1, 0.92 + Math.sin(this.game.time * 4) * 0.12));
      this.rings.setMatrixAt(this.target, _m);
      this.rings.setColorAt(this.target, _c.setHex(this.running ? 0xffd23f : 0xff9a3d));
    }
    for (let i = 0; i < POTS.length; i++) {
      if (!this.lit[i] && i !== this.source) continue;
      const x = CX + POTS[i][0], z = CZ + POTS[i][1];
      _m.makeTranslation(x, this.yAt(x, z) + 0.9 + Math.sin(this.game.time * 9 + i * 2) * 0.08, z);
      _m.scale(_s.set(1, 1 + Math.sin(this.game.time * 11 + i) * 0.18, 1));
      this.flames.setMatrixAt(i, _m);
      this.flames.setColorAt(i, _c.setHex(i === this.source ? 0xff8a2e : 0xff5040));
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (!this.game.player.vehicle && (p.x - STALL[0]) ** 2 + (p.z - STALL[1]) ** 2 < 36) {
        if (this.open()) (this.game as any).interact?.offer({
          id: 'smoke-relay-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Smoke relay - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    // Hold E at any unlit pot to light it; the plume marks the right one.
    for (let i = 0; i < POTS.length; i++) {
      if (this.lit[i]) continue;
      const x = CX + POTS[i][0], z = CZ + POTS[i][1];
      if (this.game.player.vehicle) break;
      if ((p.x - x) ** 2 + (p.z - z) ** 2 < POT_R * POT_R) {
        (this.game as any).interact?.offer({
          id: `smoke-relay-pot-${i}`, x, y: this.yAt(x, z) + 1, z, r: POT_R + 1, priority: 9, hold: LIGHT_HOLD,
          label: i === this.target ? `Light pot ${this.litCount + 1}/4 - the plume points here` : `Light pot ${i + 1} - wind has left it`,
          act: () => this.lightPot(i),
        });
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const wx = Math.sin(this.windAngle), wz = -Math.cos(this.windAngle);
    this.setHud(`SMOKE RELAY ${this.litCount}/4  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60} left  wind to ${compass(wx, wz)} ${Math.ceil(Math.max(0, this.windLeft))}s`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      lit: this.litCount,
      target: this.target,
      source: this.source,
      windLeft: Math.round(this.windLeft * 10) / 10,
      windAngle: Math.round(this.windAngle * 100) / 100,
      shifted: this.shifted,
      flawed: this.flawed,
      timeLeft: Math.round(this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.deckGeo?.dispose();
    this.pots.dispose();
    this.flames.dispose();
    this.rings.dispose();
    this.plume.dispose();
    this.hud?.remove();
    delete (this.game as any).smokeRelayRun;
  }
}
