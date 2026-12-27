import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 369, CZ = -1234;
const NEAR = 300;
const RUN_S = 240;
const GOAL = 12;
const PAD_Y = 0.55;
const CATCH_Y = 1.15;
const DROP_Y = 0.42;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  geo = geo.toNonIndexed();
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
  geo.applyMatrix4(m);
  parts.push(tint(geo, color));
}
interface Crate { mesh: THREE.Mesh; state: 'rack' | 'ready' | 'flying' | 'down' | 'retired'; x: number; y: number; z: number; vx: number; vy: number; tx: number; spin: number; judged: boolean; }

export class JugglingCrates implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 47.7;
  private running = false;
  private timeLeft = 0;
  private catches = 0;
  private noDrop = true;
  private retired = 0;
  private nextIdx = 0;
  private catchX = 0;
  private charging = false;
  private chargeT = 0;
  private wasE = false;
  private padDip = 0;
  private crates: Crate[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private padMesh: THREE.Mesh | null = null;
  private catchRing: InstHandle;
  private targetRing: InstHandle;
  private watchers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private open = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).jugglingCrates = this;
    this.group.name = 'juggling-crates';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.catchRing = inst.add('ring', { x: CX, y: this.gy + 0.07, z: CZ, scale: 1.1, color: 0x35e0ff, owner: this.group });
    this.targetRing = inst.add('ringThin', { x: CX, y: this.gy + 0.07, z: CZ, scale: 0.8, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-juggling-crates') ?? '{}').best) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'juggling', name: 'CRATES', glyph: 'J', bg: '#2f8f5b',
      rows: () => [{ t: 'Juggling Crates', s: this.running ? `Catches ${this.catches}/${GOAL} - ${Math.ceil(this.timeLeft)}s left` : this.open ? `${PAY.petty} dollars entry - 12 catches pays ${PAY.job}` : 'Open 10:00-20:00', c: '#ffd23f' }, { t: 'Start a show', s: this.running ? 'Show live' : `${PAY.petty} dollars entry`, act: () => this.startPaid() }],
    });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(4, 0.18, 4), 0x3a3f46, CX, this.gy + PAD_Y, CZ);
    part(parts, new THREE.CylinderGeometry(1.85, 1.85, 0.12, 24), 0x14161c, CX, this.gy + PAD_Y + 0.13, CZ);
    part(parts, new THREE.CylinderGeometry(1.95, 1.95, 0.08, 24), 0xffd23f, CX, this.gy + PAD_Y + 0.06, CZ);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      part(parts, new THREE.BoxGeometry(0.14, PAD_Y, 0.14), 0x8a5a3a, CX + Math.cos(a) * 1.85, this.gy + PAD_Y / 2, CZ + Math.sin(a) * 1.85);
      part(parts, new THREE.BoxGeometry(0.34, 0.1, 0.34), 0x6b4426, CX + Math.cos(a) * 1.85, this.gy + 0.05, CZ + Math.sin(a) * 1.85);
    }
    part(parts, new THREE.BoxGeometry(5.4, 0.14, 0.14), 0xb8bec6, CX, this.gy + 0.07, CZ + 2.9);
    part(parts, new THREE.BoxGeometry(5.4, 0.14, 0.14), 0xb8bec6, CX, this.gy + 0.07, CZ - 2.9);
    part(parts, new THREE.BoxGeometry(0.14, 0.14, 5.4), 0xb8bec6, CX + 2.7, this.gy + 0.07, CZ);
    part(parts, new THREE.BoxGeometry(0.14, 0.14, 5.4), 0xb8bec6, CX - 2.7, this.gy + 0.07, CZ);
    part(parts, new THREE.BoxGeometry(1.6, 1.1, 1.6), 0x8a5a3a, CX - 4.6, this.gy + 0.55, CZ + 3.2);
    part(parts, new THREE.BoxGeometry(1.76, 0.12, 1.76), 0x6b4426, CX - 4.6, this.gy + 1.16, CZ + 3.2);
    part(parts, new THREE.BoxGeometry(1.1, 0.8, 1.1), 0x2f8f5b, CX + 4.6, this.gy + 0.4, CZ - 3.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      this.padMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      this.padMesh.receiveShadow = true;
      this.group.add(this.padMesh);
    }
    const crateParts: THREE.BufferGeometry[] = [];
    part(crateParts, new THREE.BoxGeometry(0.72, 0.72, 0.72), 0xa67c4f, 0, 0, 0);
    part(crateParts, new THREE.BoxGeometry(0.76, 0.1, 0.76), 0x7a5636, 0, 0.34, 0);
    part(crateParts, new THREE.BoxGeometry(0.76, 0.1, 0.76), 0x7a5636, 0, -0.34, 0);
    part(crateParts, new THREE.BoxGeometry(0.12, 0.72, 0.76), 0x8a5a3a, 0, 0, 0);
    part(crateParts, new THREE.BoxGeometry(0.72, 0.12, 0.72), 0xd8322a, 0, 0.22, 0);
    const cgeo = mergeGeometries(crateParts, false);
    crateParts.forEach((g) => g.dispose());
    const cmat = mats.std({ vertexColors: true, roughness: 0.85 });
    if (cgeo) {
      this.myGeos.push(cgeo);
      const rack: [number, number, number][] = [[CX - 4.6, this.gy + 0.42, CZ - 1.4], [CX - 4.6, this.gy + 1.56, CZ - 1.4], [CX + 3.4, this.gy + 0.42, CZ + 3.6], [CX + 4.5, this.gy + 0.42, CZ + 3.6]];
      for (let i = 0; i < 4; i++) {
        const mesh = new THREE.Mesh(cgeo, cmat);
        mesh.castShadow = false;
        mesh.position.set(rack[i][0], rack[i][1], rack[i][2]);
        mesh.rotation.y = i * 0.35;
        this.group.add(mesh);
        this.crates.push({ mesh, state: 'rack', x: rack[i][0] - CX, y: rack[i][1] - this.gy, z: rack[i][2] - CZ, vx: 0, vy: 0, tx: 0, spin: 0, judged: false });
      }
    }
    props.add(this.group, 'stall', { x: CX - 7.5, y: this.ground(CX - 7.5, CZ + 4), z: CZ + 4, rotY: 0.5, text: 'CRATE SHOW\n12 CATCHES!', color: 0xffd23f });
    props.add(this.group, 'tent', { x: CX + 7.5, y: this.ground(CX + 7.5, CZ - 4.5), z: CZ - 4.5, rotY: -0.4, color: 0x2d6fb5 });
    props.add(this.group, 'lamp', { x: CX - 3.4, y: this.ground(CX - 3.4, CZ - 4.2), z: CZ - 4.2 });
    props.add(this.group, 'floodlight', { x: CX + 4.2, y: this.ground(CX + 4.2, CZ + 4.4), z: CZ + 4.4, rotY: Math.PI, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 6.4, y: this.ground(CX + 6.4, CZ + 2), z: CZ + 2, rotY: 0.3 });
    const spots: [number, number, number][] = [[CX - 5.2, CZ - 2.4, 0.7], [CX - 4.2, CZ + 5.4, 2.8], [CX + 5.4, CZ + 5.2, -0.6], [CX + 6.2, CZ - 2.2, 2.4], [CX - 6.4, CZ - 1.2, 1.2]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.watchers.push(m);
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  private resetCrates() {
    const rack: [number, number][] = [[-4.6, -1.4], [-4.6, -1.4], [3.4, 3.6], [4.5, 3.6]];
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      c.state = 'rack'; c.vx = 0; c.vy = 0; c.judged = false; c.spin = 0;
      c.x = rack[i][0]; c.z = rack[i][1]; c.y = i === 1 ? 1.56 : 0.42;
      c.mesh.position.set(CX + c.x, this.gy + c.y, CZ + c.z);
      c.mesh.rotation.set(0, i * 0.35, 0);
      c.mesh.visible = true;
    }
    this.nextIdx = 0;
    this.readyNext();
  }

  private readyNext() {
    for (let n = 0; n < this.crates.length; n++) {
      const c = this.crates[(this.nextIdx + n) % this.crates.length];
      if (c.state === 'rack') {
        this.nextIdx = (this.crates.indexOf(c) + 1) % this.crates.length;
        c.state = 'ready'; c.x = 0; c.z = 0; c.y = PAD_Y + 0.45; c.vx = 0; c.vy = 0; c.judged = false;
        c.mesh.position.set(CX, this.gy + c.y, CZ);
        c.mesh.rotation.set(0, 0, 0);
        return;
      }
    }
  }

  start() { this.begin(false); }
  private startPaid() { this.begin(true); }

  private begin(paid: boolean) {
    if (this.disposed || this.running) return;
    if (paid && !charge(this.game, PAY.petty, 'juggling crates entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.running = true; this.timeLeft = RUN_S; this.catches = 0; this.noDrop = true; this.retired = 0; this.catchX = 0;
    this.charging = false; this.chargeT = 0;
    this.resetCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'juggling-crates', text: 'Juggling Crates' });
    this.game.hud.toast('JUGGLING CRATES', `${keyHint('E', true)} to bounce - ${keyHint('A', true)} / ${keyHint('D', true)} to line up the catch`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: this.padPos() });
  }

  private padPos(): THREE.Vector3 { return new THREE.Vector3(CX, this.gy + 1, CZ); }

  private launch() {
    const c = this.crates.find((k) => k.state === 'ready');
    if (!c || !this.running) return;
    const power = Math.min(1, this.chargeT / 0.8);
    c.state = 'flying'; c.vy = 6.8 + power * 2.4; c.vx = 0; c.judged = false; c.spin = 2 + power * 2;
    c.tx = -1.4 + Math.random() * 2.8;
    this.padDip = 1;
    this.charging = false; this.chargeT = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: this.padPos() });
  }

  private onCatch(c: Crate) {
    c.state = 'rack';
    this.catches++;
    this.best = Math.max(this.best, this.catches);
    try { localStorage.setItem('havocbay-juggling-crates', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'juggling catch' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.padPos() });
    if (this.catches >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'juggling 12 catches' });
      let extra = `+${PAY.job} dollars - 12 catches`;
      if (this.noDrop) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'juggling flawless show' }); extra += `, flawless +${PAY.score} dollars`; }
      this.game.hud.toast('SHOW STOLEN!', extra);
      this.game.bus.emit('mission', { kind: 'pass', id: 'juggling-crates' });
      this.stop(true);
      return;
    }
    this.game.hud.toast(`CAUGHT x${this.catches}`, `+${PAY.petty} dollars - bounce the next crate`);
    this.readyNext();
  }

  private onDrop(c: Crate) {
    c.state = 'retired'; this.retired++;
    c.mesh.rotation.set(c.mesh.rotation.x, c.mesh.rotation.y, 0);
    this.noDrop = false;
    this.catches = 0;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'juggling dropped crate' });
    this.game.hud.toast('CRATE DROPPED!', `-${PAY.petty} dollars - show restarts with ${Math.max(1, 4 - this.retired)} crates`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.6, position: this.padPos() });
    if (this.crates.some((k) => k.state === 'rack')) this.readyNext();
    else if (!this.crates.some((k) => k.state === 'flying' || k.state === 'ready')) this.stop(false);
  }

  stop(done = false) {
    if (!this.running) return;
    this.running = false; this.charging = false; this.chargeT = 0;
    this.targetRing.setVisible(false);
    if (!done) this.game.bus.emit('mission', { kind: 'fail', id: 'juggling-crates' });
    this.resetCrates();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.open = this.isOpen();
    const p = this.game.player.position;
    const atPad = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.running) {
      if (this.open && atPad) {
        (this.game as any).interact?.offer({ id: 'juggling-crates', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 4, label: `Juggling Crates - ${PAY.petty} dollars entry, 12 catches pays ${PAY.job}`, act: () => this.startPaid() });
        this.setHud(`JUGGLING CRATES - ${PAY.petty} dollars in, 12 catches pays ${PAY.job}, no drop pays ${PAY.score}`);
      } else this.setHud('');
      for (const c of this.crates) if (c.state === 'ready' || c.state === 'flying') c.mesh.visible = true;
    } else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME!', `Show over - ${this.catches} catches`); this.stop(false); return; }
      if (atPad) {
        this.catchX = Math.max(-1.8, Math.min(1.8, this.catchX + this.game.input.axis('KeyA', 'KeyD') * d * 3.2));
        const ready = this.crates.some((k) => k.state === 'ready');
        if (ready) {
          (this.game as any).interact?.offer({ id: 'juggling-bounce', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 5, hold: 0.6, label: 'Bounce crate - hold to charge', act: () => { this.chargeT = 0.8; this.launch(); } });
          const e = this.game.input.down('KeyE');
          if (e && !this.wasE) { this.charging = true; this.chargeT = 0; }
          if (this.charging) this.chargeT += d;
          if (this.charging && !e) this.launch();
        }
        this.wasE = this.game.input.down('KeyE');
      } else {
        this.charging = false; this.wasE = false;
        this.catchX *= 1 - Math.min(1, d * 2);
      }
      const secs = Math.ceil(this.timeLeft);
      const readyC = this.crates.find((k) => k.state === 'ready');
      this.setHud(readyC ? `BOUNCE - hold ${keyHint('E', true)} (${Math.round(Math.min(1, this.chargeT / 0.8) * 100)}%)  CATCHES ${this.catches}/${GOAL}  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : `CATCH! ${keyHint('A', true)} / ${keyHint('D', true)} line up  CATCHES ${this.catches}/${GOAL}  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    }
    for (const c of this.crates) {
      if (c.state !== 'flying') continue;
      c.vy -= 12 * d;
      c.y += c.vy * d;
      c.x += (c.tx - c.x) * Math.min(1, d * 2.2);
      c.mesh.position.set(CX + c.x, this.gy + c.y, CZ);
      c.mesh.rotation.x += c.spin * d; c.mesh.rotation.z += c.spin * 0.7 * d;
      if (!c.judged && c.vy < 0 && c.y <= CATCH_Y) {
        c.judged = true;
        if (Math.abs(this.catchX - c.x) <= 0.8) { this.onCatch(c); continue; }
      }
      if (c.y <= DROP_Y) { c.y = DROP_Y; c.mesh.position.set(CX + c.x, this.gy + c.y, CZ); this.onDrop(c); }
    }
    if (this.padDip > 0) {
      this.padDip = Math.max(0, this.padDip - d * 4);
      if (this.padMesh) this.padMesh.position.y = -this.padDip * 0.06;
    }
    const flying = this.crates.find((k) => k.state === 'flying');
    if (flying) {
      this.targetRing.set(CX + flying.tx, this.gy + 0.07, CZ, 0.8);
      this.targetRing.setColor(Math.abs(this.catchX - flying.x) <= 0.8 ? 0x3cdc5a : 0xffd23f);
      this.targetRing.setVisible(true);
    } else this.targetRing.setVisible(false);
    this.catchRing.set(CX + this.catchX, this.gy + 0.07, CZ, 1.1);
    this.catchRing.setColor(flying ? (Math.abs(this.catchX - flying.x) <= 0.8 ? 0x3cdc5a : 0xff4444) : 0x35e0ff);
    if (dx * dx + dz * dz < 14400) for (const w of this.watchers) w.update(d);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, catches: this.catches, noDrop: this.noDrop, retired: this.retired, timeLeft: Math.ceil(this.timeLeft), open: this.open, best: this.best, crates: this.crates.map((c) => c.state) };
  }

  busy() { return this.running; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.catchRing.remove();
    this.targetRing.remove();
    for (const w of this.watchers) this.group.remove(w.object);
    this.watchers.length = 0;
    this.crates.length = 0;
    this.padMesh = null;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).jugglingCrates;
  }
}
