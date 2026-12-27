import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

// The Crown Heights Rooftop Relay: the pennant is the baton. Only one of the
// six roof pads is flagged at a time and the pennant waves on that roof on
// its own, so you sprint to the flagged roof - not the nearest one. A hold
// reach on the flagged pad scores; a reach on any other pad costs 10 s.
// Six reaches in 180 s pay out. Runner ped shadows the flagged pad on foot.
const CX = 388, CZ = -340;
const NEAR = 300;
const SESSION = 180;
const GOAL = 6;
const PAD_H = 1.2;

const PADS: { x: number; z: number }[] = [
  { x: 374, z: -340 }, { x: 382, z: -340 }, { x: 394, z: -340 },
  { x: 402, z: -340 }, { x: 379, z: -347 }, { x: 397, z: -347 },
];

function part(hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

export class CrownRooftopRelay implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private flags!: InstBatch;
  private ring: InstHandle | null = null;
  private ped: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  // One batch, three materials total: standing parts share one vertex-colour
  // material, glow parts one shared unlit vertex-colour material, and the
  // RELAY sign its own emissive one.
  private standMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private glowMat = mats.basic({ vertexColors: true, color: 0xffffff });
  private signMat = mats.unique({ vertexColors: true, roughness: 0.6, emissive: 0x3cdc5a, emissiveIntensity: 0.9 });
  private shownLive: boolean | null = null;
  private lastFlagTick = -1;
  private lastPedX = NaN; private lastPedZ = NaN; private lastPedYaw = NaN;
  private disposed = false;
  private active = false;
  private sessionT = 0;
  private queue: number[] = [];
  private qi = 0;
  private reached = 0;
  private penalties = 0;
  private visited = [false, false, false, false, false, false];
  private checkAcc = 0;
  private nearCurrent = -1;
  private nearWrong = -1;
  private ringPad = -1;
  private pedX = CX; private pedZ = CZ - 3.5; private pedYaw = Math.PI;

  constructor(private game: Game) {
    (game as any).crownRooftopRelay = this;
    this.group.name = 'crown-rooftop-relay';
    this.liveGroup.name = 'crown-rooftop-relay-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.myMats.push(this.signMat);
    this.buildStanding();
    this.buildGlow();
    this.buildSign();
    this.buildFlags();
    // At rest the standing kit, glow, sign and pennants stay in `group` so the
    // relay reads on approach; only the runner lives in liveGroup.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffc93c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const ped = new CharacterModel(MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.61));
    ped.object.position.set(this.pedX, 0, this.pedZ);
    ped.object.rotation.y = this.pedYaw;
    ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
    this.ped = ped;
    this.liveGroup.add(ped.object);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  /** Every standing part - pads, hero pole and kerb props - in ONE merged mesh. */
  private buildStanding() {
    const p: THREE.BufferGeometry[] = [];
    for (const pad of PADS) {
      p.push(part(0x8a7f6e, new THREE.BoxGeometry(3.4, PAD_H, 3.4), pad.x, PAD_H / 2, pad.z));
      p.push(part(0x7a6e5e, new THREE.BoxGeometry(3.7, 0.18, 3.7), pad.x, 0.09, pad.z));
      p.push(part(0xffc93c, new THREE.BoxGeometry(3.5, 0.12, 3.5), pad.x, PAD_H + 0.06, pad.z));
      p.push(part(0x3cdc5a, new THREE.BoxGeometry(3.5, 0.14, 0.3), pad.x, PAD_H - 0.25, pad.z - 1.55));
      p.push(part(0x3cdc5a, new THREE.BoxGeometry(3.5, 0.14, 0.3), pad.x, PAD_H - 0.25, pad.z + 1.55));
      p.push(part(0x5a5348, new THREE.BoxGeometry(1.1, 0.5, 2.2), pad.x, 0.25, pad.z + 2.5));
      for (const sx of [-1.5, 1.5]) for (const sz of [-1.5, 1.5])
        p.push(part(0xffc93c, new THREE.BoxGeometry(0.28, 0.34, 0.28), pad.x + sx, PAD_H + 0.22, pad.z + sz));
    }
    // Hero flag pole at the start: base, pole, crossbar, stepped cloth.
    const hx = CX, hz = CZ - 3.5;
    p.push(part(0x8a7f6e, new THREE.BoxGeometry(1.1, 0.5, 1.1), hx, 0.25, hz));
    p.push(part(0x9aa3ad, new THREE.CylinderGeometry(0.07, 0.09, 4.6, 10), hx, 2.3, hz));
    p.push(part(0xffc93c, new THREE.BoxGeometry(2.4, 0.1, 0.1), hx, 4.1, hz));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.55, 0.55, 0.04), hx - 0.95, 3.82, hz));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.55, 0.55, 0.04), hx - 0.4, 3.82, hz));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.55, 0.55, 0.04), hx + 0.15, 3.82, hz));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.55, 0.55, 0.04), hx + 0.7, 3.82, hz));
    p.push(part(0x2f9e5b, new THREE.BoxGeometry(0.5, 0.5, 0.04), hx + 1.25, 3.82, hz));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.9, 0.12, 0.9), hx, 1.15, hz));
    // Kerb strip, lamp and floodlight poles, cone row - all on the pavement line.
    p.push(part(0x6e6a60, new THREE.BoxGeometry(32, 0.22, 0.8), CX, 0.11, CZ - 6.5));
    p.push(part(0x2e3136, new THREE.CylinderGeometry(0.06, 0.08, 4.2, 8), CX, 2.1, CZ - 6.5));
    p.push(part(0x2e3136, new THREE.BoxGeometry(0.7, 0.12, 0.12), CX, 4.2, CZ - 6.5));
    p.push(part(0x2e3136, new THREE.BoxGeometry(0.5, 0.4, 0.35), 376, 1.9, CZ - 6.5));
    p.push(part(0x9aa3ad, new THREE.CylinderGeometry(0.05, 0.07, 3.8, 8), 376, 1.9, CZ - 6.5));
    for (let i = 0; i < 3; i++) {
      const cx = 400 + i * 1.3;
      p.push(part(0xff7a2a, new THREE.ConeGeometry(0.32, 0.85, 10), cx, 0.43, CZ - 6.5 - (i % 2) * 0.5));
      p.push(part(0xffffff, new THREE.BoxGeometry(0.5, 0.08, 0.5), cx, 0.04, CZ - 6.5 - (i % 2) * 0.5));
    }
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.standMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Unlit glow heads: lamp orb, floodlight face, hero beacons. */
  private buildGlow() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0xfff2b0, new THREE.SphereGeometry(0.22, 10, 8), CX, 4.35, CZ - 6.5));
    p.push(part(0xe8f6ff, new THREE.BoxGeometry(0.42, 0.3, 0.06), 376, 1.95, CZ - 6.35));
    p.push(part(0xffd23f, new THREE.SphereGeometry(0.18, 10, 8), CX, 4.75, CZ - 3.5));
    p.push(part(0xffd23f, new THREE.SphereGeometry(0.11, 8, 6), CX - 1.2, 4.2, CZ - 3.5));
    p.push(part(0xffd23f, new THREE.SphereGeometry(0.11, 8, 6), CX + 1.2, 4.2, CZ - 3.5));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.glowMat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** RELAY sign: dark board with bright letter bars, on two posts. */
  private buildSign() {
    const ry = 0, x = CX, y = 4.2, z = CZ - 4;
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0x14181c, new THREE.BoxGeometry(4.4, 1.0, 0.12), x, y, z, 0, ry));
    p.push(part(0xffc93c, new THREE.BoxGeometry(4.6, 0.08, 0.16), x, y + 0.54, z, 0, ry));
    p.push(part(0xffc93c, new THREE.BoxGeometry(4.6, 0.08, 0.16), x, y - 0.54, z, 0, ry));
    // Letter bars for R E L A Y, varied heights so the word reads at a glance.
    const heights = [0.62, 0.62, 0.62, 0.62, 0.55];
    for (let i = 0; i < 5; i++) {
      const lx = x + (i - 2) * 0.78, h = heights[i];
      p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.14, h, 0.08), lx, y, z + 0.1, 0, ry));
      if (i === 1 || i === 3) p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.5, 0.12, 0.08), lx + 0.18, y, z + 0.1, 0, ry));
      if (i === 0 || i === 4) p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.12, h * 0.6, 0.08), lx + 0.34, y + (i === 0 ? -0.1 : 0.08), z + 0.1, 0, ry));
    }
    p.push(part(0x2e3136, new THREE.CylinderGeometry(0.05, 0.06, 3.6, 8), CX - 1.8, 1.8, CZ - 4));
    p.push(part(0x2e3136, new THREE.CylinderGeometry(0.05, 0.06, 3.6, 8), CX + 1.8, 1.8, CZ - 4));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.signMat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Six pennants in one batch: pole plus a stepped green/gold cloth. */
  private buildFlags() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0x9aa3ad, new THREE.CylinderGeometry(0.045, 0.055, 2.6, 8), 0, 1.3, 0));
    p.push(part(0xffc93c, new THREE.SphereGeometry(0.1, 8, 6), 0, 2.66, 0));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.95, 0.55, 0.04), 0.5, 2.42, 0));
    p.push(part(0xffc93c, new THREE.BoxGeometry(0.6, 0.4, 0.04), 1.1, 2.42, 0));
    p.push(part(0x3cdc5a, new THREE.BoxGeometry(0.3, 0.26, 0.04), 1.55, 2.42, 0));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    if (!inst.hasKind('crown-relay-pennant')) inst.defineKind('crown-relay-pennant', geo, this.glowMat);
    this.flags = inst.batch('crown-relay-pennant', GOAL, { owner: this.group, color: 0xffffff });
    this.refreshFlagColours();
  }

  private currentPad(): number { return this.qi < this.queue.length ? this.queue[this.qi] : -1; }

  private refreshFlagColours() {
    if (!this.flags) return;
    const cur = this.active ? this.currentPad() : 0;
    for (let i = 0; i < GOAL; i++) {
      if (this.visited[i]) this.flags.setColorAt(i, _c.setHex(0x9aa3ad));
      else if (i === cur) this.flags.setColorAt(i, _c.setHex(0xffd23f));
      else this.flags.setColorAt(i, _c.setHex(0x3cdc5a));
    }
  }

  private placeFlags() {
    const tick = Math.floor(this.game.time * 20);
    if (tick === this.lastFlagTick) return;
    this.lastFlagTick = tick;
    for (let i = 0; i < GOAL; i++) {
      const pad = PADS[i];
      const cur = this.active ? i === this.currentPad() : i === 0;
      const wave = cur ? Math.sin(this.game.time * 3.2 + i * 1.3) * 0.16 : Math.sin(this.game.time * 2 + i * 1.3) * 0.05;
      _e.set(0, Math.sin(this.game.time * 0.7 + i) * 0.15, wave);
      _q.setFromEuler(_e);
      _s.set(cur ? 1.25 : 0.9, cur ? 1.25 : 0.9, cur ? 1.25 : 0.9);
      _m.compose(_v.set(pad.x, PAD_H + 0.12, pad.z), _q, _s);
      this.flags.setMatrixAt(i, _m);
    }
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'crown heights rooftop relay')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the relay`);
      return;
    }
    this.active = true;
    this.sessionT = SESSION;
    this.reached = 0; this.penalties = 0; this.qi = 0;
    this.queue = [0, 1, 2, 3, 4, 5];
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.queue[i]; this.queue[i] = this.queue[j]; this.queue[j] = t;
    }
    this.visited = [false, false, false, false, false, false];
    this.checkAcc = 0; this.nearCurrent = -1; this.nearWrong = -1; this.ringPad = -1;
    this.refreshFlagColours();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-rooftop-relay', text: 'Reach the flagged roof - six pads' });
    this.game.hud.toast('ROOFTOP RELAY', `Follow the pennant. ${GOAL} reaches in ${SESSION} s pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.nearCurrent = -1; this.nearWrong = -1;
    if (this.ring) { this.ring.set(CX, 0.05, CZ, 2.2); this.ring.setColor(0xffc93c); this.ring.setVisible(true); }
    this.ringPad = -1;
    this.setHud('');
    if (this.ped) { this.pedX = CX; this.pedZ = CZ - 3.5; try { this.ped.play('idle', 0); } catch { /* optional */ } }
  }

  busy() { return this.active; }

  private reach() {
    const cur = this.currentPad();
    if (!this.active || cur < 0 || this.visited[cur]) return;
    this.visited[cur] = true;
    this.reached++; this.qi++;
    this.nearCurrent = -1;
    this.refreshFlagColours();
    const pad = PADS[cur];
    this.game.hud.toast(`ROOF ${this.reached}/${GOAL}`, this.reached < GOAL ? 'Pennant moved - find the next flagged roof' : 'All six roofs reached');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(pad.x, 2, pad.z) }); } catch { /* optional */ }
    if (this.reached >= GOAL) this.endRun(true);
  }

  private wrongRoof(i: number) {
    if (!this.active || this.visited[i] || i === this.currentPad()) return;
    this.penalties++;
    this.sessionT = Math.max(0, this.sessionT - 10);
    this.game.hud.toast('WRONG ROOF', 'The pennant picks the roof - 10 s gone');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private endRun(won: boolean) {
    if (!won) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-rooftop-relay' });
      this.game.hud.toast('RELAY OVER', `${this.reached} of ${GOAL} roofs - follow the pennant`);
    } else {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-rooftop-relay' });
      const clean = this.penalties === 0;
      const pay = clean ? PAY.job : PAY.petty;
      this.game.bus.emit('cash', { amount: pay, reason: clean ? 'crown heights rooftop relay - clean' : 'crown heights rooftop relay' });
      const w = this.game.wanted;
      if (w.heat > 0) w.heat = Math.max(0, w.heat - 25);
      this.game.hud.toast(clean ? 'CLEAN RELAY' : 'RELAY DONE', clean ? `${PAY.job} dollars - 25 heat cleared` : `${PAY.petty} dollars - ${this.penalties} wrong roof${this.penalties > 1 ? 's' : ''}`);
    }
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private moveRunner(d: number) {
    if (!this.ped) return;
    const cur = this.active ? this.currentPad() : -1;
    let tx = CX, tz = CZ - 3.5;
    if (cur >= 0) { tx = PADS[cur].x - 1.9; tz = PADS[cur].z + 1.9; }
    const dx = tx - this.pedX, dz = tz - this.pedZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.4) {
      const sp = Math.min(3.4, dist / Math.max(d, 0.001));
      this.pedX += (dx / dist) * Math.min(dist, sp * d);
      this.pedZ += (dz / dist) * Math.min(dist, sp * d);
      this.pedYaw = Math.atan2(dx, dz);
      try { this.ped.locomote(3.4); } catch { /* optional */ }
    } else {
      try { this.ped.play('idle', 0.2); } catch { /* optional */ }
    }
    if (this.pedX !== this.lastPedX || this.pedZ !== this.lastPedZ || this.pedYaw !== this.lastPedYaw) {
      this.lastPedX = this.pedX; this.lastPedZ = this.pedZ; this.lastPedYaw = this.pedYaw;
      this.ped.object.position.set(this.pedX, 0, this.pedZ);
      this.ped.object.rotation.y = this.pedYaw;
    }
    try { this.ped.update(d); } catch { /* optional */ }
  }

  update(dt: number) {
    if ((this.game.gfx.camera.position.x - CX) ** 2 + (this.game.gfx.camera.position.z - CZ) ** 2 > NEAR * NEAR) return;
    const wantLive = this.active;
    if (this.shownLive !== wantLive) { this.shownLive = wantLive; this.liveGroup.visible = wantLive; }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (this.flags) this.placeFlags();
    if (this.active && dx * dx + dz * dz < 14400) this.moveRunner(d);

    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'crown-rooftop-relay', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start the rooftop relay - ${PAY.petty} dollars, ${GOAL} flagged roofs`,
          act: () => this.start(),
          hold: 1.5,
        });
        this.setHud('RELAY - hold the prompt to start');
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.sessionT -= d;
    if (this.sessionT <= 0) { this.endRun(false); return; }
    // Flag check 10 Hz only while live: which pad is the player at?
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.nearCurrent = -1; this.nearWrong = -1;
      if (!this.game.dead && !this.game.player.vehicle) {
        const cur = this.currentPad();
        for (let i = 0; i < GOAL; i++) {
          if ((p.x - PADS[i].x) ** 2 + (p.z - PADS[i].z) ** 2 < 5.8) {
            if (i === cur) this.nearCurrent = i; else if (!this.visited[i]) this.nearWrong = i;
            break;
          }
        }
      }
    }
    const cur = this.currentPad();
    if (cur >= 0 && cur !== this.ringPad) {
      this.ringPad = cur;
      this.ring?.set(PADS[cur].x, PAD_H + 0.08, PADS[cur].z, 2.4);
      this.ring?.setColor(0xffc93c);
      this.ring?.setVisible(true);
      this.blip.x = PADS[cur].x; this.blip.z = PADS[cur].z;
    }
    this.game.frameBlips.push(this.blip);
    if (this.nearCurrent >= 0) {
      const pad = PADS[this.nearCurrent];
      (this.game as any).interact?.offer({
        id: 'crown-rooftop-relay-reach', x: pad.x, y: 1, z: pad.z, r: 3, priority: 5,
        label: `Reach the flagged roof - ${this.reached + 1}/${GOAL}`,
        act: () => this.reach(),
        hold: 1.2,
      });
    } else if (this.nearWrong >= 0) {
      const pad = PADS[this.nearWrong];
      (this.game as any).interact?.offer({
        id: 'crown-rooftop-relay-wrong', x: pad.x, y: 1, z: pad.z, r: 3, priority: 5,
        label: 'Wrong roof - reach costs 10 s',
        act: () => this.wrongRoof(this.nearWrong),
        hold: 0.8,
      });
    }
    this.setHud(`RELAY ${this.reached}/${GOAL} - ${Math.ceil(this.sessionT)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, reached: this.reached, penalties: this.penalties, current: this.currentPad(), sessionLeft: Math.max(0, Math.round(this.sessionT)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.flags?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).crownRooftopRelay;
  }
}
