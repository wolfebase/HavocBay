import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -760, CZ = -1424;
const NEAR = 300;
const OPEN = 19, CLOSE = 24;
const TIME_LIMIT = 360;
const NEED = 5;
const BAT_N = 12;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _sv = new THREE.Vector3();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}
function addCone(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, r: number, h: number) {
  const g = new THREE.ConeGeometry(r, h, 6).toNonIndexed();
  g.translate(x, y + h / 2, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

interface Bat { x: number; y: number; z: number; ph: number; spd: number; wing: THREE.Mesh; body: THREE.Group }

export class BatCaveEcho implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#b39dff', size: 9 };
  private active = false;
  private passed = 0;
  private wakes = 0;
  private timeLeft = 0;
  private chambers: { x: number; z: number; y: number }[] = [];
  private bats: Bat[] = [];
  private batGeo: THREE.BufferGeometry | null = null;
  private echoAcc = 0;
  private pingAge = 99;
  private loud = false;
  private loudT = 0;
  private agitation = 0;
  private swarmT = 0;
  private lastX = 0; private lastZ = 0;
  private echoCount = 0;

  constructor(private game: Game) {
    (game as any).batCaveEcho = this;
    this.group.name = 'bat-cave-echo';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < NEED; i++) {
      const x = CX + 8 - i * 13;
      const z = CZ + Math.sin(i * 1.1) * 3;
      this.chambers.push({ x, z, y: this.gy(x, z) });
    }
    this.build();
    this.makeBats();
    this.rings = inst.batch('ring', NEED + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2), color: 0xb39dff });
    for (let i = 0; i < NEED; i++) this.setRing(i);
    this.rings.count = NEED + 1;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cdbcf7;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 108;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  busy(): boolean { return this.active; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const base = this.gy(CX, CZ);
    // Cave mouth: rock arch slabs over the start, stalagmites along the slope.
    for (let i = 0; i < NEED; i++) {
      const c = this.chambers[i];
      addBox(parts, 0x5a5248, c.x - 3.4, c.y + 1.6, c.z - 2.6, 1.4, 3.2, 1.2);
      addBox(parts, 0x6b6154, c.x + 3.4, c.y + 1.6, c.z - 2.6, 1.4, 3.2, 1.2);
      addBox(parts, 0x524a3e, c.x, c.y + 3.3, c.z - 2.6, 8.4, 1.0, 1.4);
      addCone(parts, 0x776b5c, c.x - 5, c.y, c.z + 1.5, 0.7, 2.2);
      addCone(parts, 0x63584a, c.x + 5, c.y, c.z + 2, 0.55, 1.6);
    }
    addBox(parts, 0x8a7a5a, CX + 12, this.gy(CX + 12, CZ) + 0.12, CZ + 2.4, 5.4, 0.24, 3.2);
    addCone(parts, 0x4a4038, CX - 16, this.gy(CX - 16, CZ - 8), CZ - 8, 1.1, 3.4);
    addCone(parts, 0x4a4038, CX - 24, this.gy(CX - 24, CZ + 6), CZ + 6, 0.9, 2.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sy = this.gy(CX + 12, CZ);
    props.add(this.group, 'stall', { x: CX + 12, y: sy, z: CZ, text: 'ECHO CAVE', color: 0xb39dff });
    props.add(this.group, 'lamp', { x: CX + 9, y: sy, z: CZ + 2 });
    props.add(this.group, 'neon', { x: CX + 12, y: sy + 4.2, z: CZ - 2.4, text: 'ECHO', color: 0xb39dff });
    props.add(this.group, 'crates', { x: CX + 15.5, y: sy, z: CZ + 1.5, rotY: 0.35, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 8.5, y: sy, z: CZ - 2.5, color: 0x6b4a8a });
  }

  private makeBats() {
    const bodyParts: THREE.BufferGeometry[] = [];
    const bg = new THREE.SphereGeometry(0.22, 8, 6).toNonIndexed(); bg.scale(1, 0.8, 1.6); bodyParts.push(bg);
    const geo = mergeGeometries(bodyParts, false);
    if (!geo) return;
    this.batGeo = geo; this.myGeos.push(geo);
    const mat = mats.std({ color: 0x2a2430, roughness: 0.9 });
    const wingGeo = new THREE.PlaneGeometry(0.85, 0.34).toNonIndexed(); wingGeo.rotateX(-Math.PI / 2);
    this.myGeos.push(wingGeo);
    const roostY = this.gy(CX - 12, CZ - 2.6) + 3.2;
    for (let i = 0; i < BAT_N; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(geo, mat); body.castShadow = false; g.add(body);
      const wl = new THREE.Mesh(wingGeo, mat); wl.position.x = -0.45; wl.castShadow = false; g.add(wl);
      const wr = new THREE.Mesh(wingGeo, mat); wr.position.x = 0.45; wr.castShadow = false; g.add(wr);
      this.group.add(g);
      this.bats.push({ x: CX - 12 + (i % 4) * 1.2, y: roostY + (i % 3) * 0.3, z: CZ - 2.6 + Math.floor(i / 4) * 1.1, ph: i * 1.7, spd: 1.4 + (i % 3) * 0.5, wing: wl, body: g });
      // store both wings via userData trick: keep left wing ref, right wing mirrors by index in group
      g.userData.bat = i;
    }
  }

  private setRing(i: number) {
    const c = this.chambers[i];
    _m.makeTranslation(c.x, c.y + 0.12, c.z);
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.setHex(i < this.passed ? 0x35e0a0 : i === this.passed ? 0xffd23f : 0xb39dff));
  }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle) { this.game.hud.toast('ON FOOT', 'Leave the vehicle to listen for echoes'); return; }
    if (!this.open()) { this.game.hud.toast('CAVE CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.active = true;
    this.passed = 0; this.wakes = 0; this.timeLeft = TIME_LIMIT;
    this.echoAcc = 0; this.pingAge = 99; this.loud = false; this.loudT = 0;
    this.agitation = 0; this.swarmT = 0; this.echoCount = 0;
    this.lastX = p.position.x; this.lastZ = p.position.z;
    for (let i = 0; i < NEED; i++) this.setRing(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'bat-cave-echo', text: 'Pass 5 chambers - move only on a clear echo' });
    this.game.hud.toast('ECHO CAVE', 'Wait for a clear echo, then walk into the gold ring');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 2, CZ) });
  }

  stop(ok = true) {
    if (!this.active) return;
    this.active = false;
    this.swarmT = 0;
    this.rings.visible = false;
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'abandon', id: 'bat-cave-echo' });
  }

  private finish() {
    const silent = this.wakes === 0;
    const pay = silent ? PAY.gig * 2 : PAY.gig;
    this.game.bus.emit('cash', { amount: pay, reason: silent ? 'bat cave - silent pass, double pay' : 'bat cave echo gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bat-cave-echo' });
    this.game.hud.toast(silent ? 'SILENT PASS!' : 'CAVE CLEARED!', silent ? `No bats woken - double pay: +${pay} dollars` : `5 chambers - +${pay} dollars`);
    this.stop(false);
  }

  private penalty10(big: string, small: string) {
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.game.hud.toast(big, small);
  }

  private wakeSwarm() {
    this.wakes++;
    this.swarmT = 8;
    this.agitation = 1;
    this.penalty10('SWARM WOKEN!', 'Bats are coming for you - 10 seconds lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/switch_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 2, CZ) });
  }

  private echoCheck() {
    this.echoCount++;
    const p = this.game.player;
    if (!p) return;
    const moved = Math.hypot(p.position.x - this.lastX, p.position.z - this.lastZ);
    const nearRoost = Math.hypot(p.position.x - (CX - 12), p.position.z - (CZ - 2.6)) < 3;
    this.loud = this.agitation > 0.45 || nearRoost || p.vehicle !== null;
    if (this.loud) {
      if (moved > 3) {
        this.penalty10('LOUD ECHO!', 'You moved on a loud echo - 10 seconds lost');
        this.agitation = Math.min(1, this.agitation + 0.35);
      }
    } else if (moved > 6) {
      this.agitation = Math.max(0, this.agitation - 0.2);
    }
    this.lastX = p.position.x; this.lastZ = p.position.z;
    this.loudT = this.loud ? 2.5 : 0;
    this.setHud(this.loud ? `ECHO ${this.passed}/${NEED} - LOUD, wait...` : `ECHO ${this.passed}/${NEED} - clear, go!`);
  }

  private updateBats(dt: number, t: number) {
    const p = this.game.player;
    for (let i = 0; i < this.bats.length; i++) {
      const b = this.bats[i];
      const g = b.body as unknown as THREE.Group;
      if (this.swarmT > 0 && p) {
        const dx = p.position.x - b.x, dz = p.position.z - b.z;
        const d = Math.hypot(dx, dz) || 1;
        b.x += (dx / d) * 6.5 * dt; b.z += (dz / d) * 6.5 * dt;
        b.y = Math.max(p.position.y + 1.4, b.y + (p.position.y + 1.4 - b.y) * dt * 2);
        g.rotation.y = Math.atan2(dx, dz);
      } else {
        const a = t * b.spd * 0.35 + b.ph;
        b.x = CX - 12 + Math.cos(a) * (3 + (i % 3));
        b.z = CZ - 2.6 + Math.sin(a) * 2.4;
        b.y = this.gy(CX - 12, CZ - 2.6) + 3.1 + Math.sin(t * 1.6 + b.ph) * 0.4;
        g.rotation.y = -a;
      }
      g.position.set(b.x, b.y, b.z);
      const flap = Math.sin(t * 14 + b.ph) * 0.55;
      b.wing.rotation.z = flap;
      const rw = g.children[2] as THREE.Mesh | undefined;
      if (rw) rw.rotation.z = -flap;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    this.updateBats(d, t);
    if (!this.active) {
      this.rings.visible = false;
      const p = this.game.player;
      if (p && !this.game.dead && !p.vehicle && this.open() &&
        (p.position.x - (CX + 12)) ** 2 + (p.position.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'bat-cave-start', x: CX + 12, y: this.gy(CX + 12, CZ) + 1, z: CZ, r: 14, priority: 4,
          label: `Echo cave - 5 chambers pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) { this.stop(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bat-cave-echo' });
      this.game.hud.toast('OUT OF TIME', `${this.passed} of ${NEED} chambers passed`);
      this.stop(false);
      return;
    }
    if (this.swarmT > 0) this.swarmT -= d;
    if (this.loudT > 0) this.loudT -= d;
    this.agitation = Math.max(0, this.agitation - d * 0.06);
    // 1 Hz echo check only in a run
    this.echoAcc += d;
    if (this.echoAcc >= 1) { this.echoAcc = 0; this.pingAge = 0; this.echoCheck(); }
    this.pingAge += d;
    this.rings.visible = true;
    // Ping echo ring expands from the player while fresh.
    if (this.pingAge < 1.2) {
      _q.identity(); _v.set(p.position.x, p.position.y + 0.15, p.position.z);
      const s = 0.6 + this.pingAge * 3; _m.compose(_v, _q, _sv.set(s, 1, s));
      this.rings.setMatrixAt(NEED, _m);
      this.rings.setColorAt(NEED, _c.setHex(this.loud ? 0xff5544 : 0x35e0ff));
      this.rings.count = NEED + 1;
      this.rings.visible = true;
    } else if (this.rings.count === NEED + 1) {
      this.rings.count = NEED;
    }
    // Chamber entry: only the next chamber counts.
    const c = this.chambers[this.passed];
    if (c && (p.position.x - c.x) ** 2 + (p.position.z - c.z) ** 2 < 9) {
      if (this.loud || this.loudT > 0) {
        this.wakeSwarm();
        this.passed++;
      } else {
        this.passed++;
        this.game.hud.toast(`CHAMBER ${this.passed}/${NEED}`, this.loud ? 'loud' : 'clear echo - clean pass');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(c.x, c.y + 2, c.z) });
      }
      if (this.passed >= NEED) { this.finish(); return; }
      for (let i = 0; i < NEED; i++) this.setRing(i);
    }
    this.blip.x = c ? c.x : CX; this.blip.z = c ? c.z : CZ;
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    if (this.pingAge >= 1) this.setHud(`${this.passed}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - wait for a clear echo`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.active, passed: this.passed, wakes: this.wakes, loud: this.loud, swarm: this.swarmT > 0, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), bats: this.bats.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings?.dispose();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.bats.length = 0;
    delete (this.game as any).batCaveEcho;
  }
}
