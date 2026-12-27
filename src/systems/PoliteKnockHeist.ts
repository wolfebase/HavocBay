import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 304, CZ = 82, SIDE_Z = 93, NEAR = 300;
const DOOR_X = [292, 304, 316];
const OPEN_S = 1.5, COOL_S = 10;

type DoorState = 'idle' | 'waiting' | 'open' | 'done' | 'cool';
interface Door { state: DoorState; timer: number; }
interface Guard { m: CharacterModel; x: number; z: number; dir: number; speed: number; yaw: number; pauseT: number; nextPause: number; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

export class PoliteKnockHeist implements System {
  static anchor = { x: CX, z: SIDE_Z, r: 140 };
  private group = new THREE.Group();
  private doors: Door[] = [];
  private guards: Guard[] = [];
  private doorBatch: InstBatch | null = null;
  private ringBatch: InstBatch | null = null;
  private blip: Blip = { x: CX, z: SIDE_Z, color: '#ff3d8a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private clean = 0;
  private alarms = 0;
  private checkAcc = 0;
  private lastPainted = '';

  constructor(private game: Game) {
    (game as any).politeKnockHeist = this;
    this.group.name = 'polite-knock-heist';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < 3; i++) this.doors.push({ state: 'idle', timer: 0 });
    this.build();
    this.buildGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    this.paintDoors(true);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private build() {
    props.add(this.group, 'desk', { x: CX, z: SIDE_Z + 1.5, rotY: Math.PI, text: 'KNOCK', color: 0xff3d8a });
    props.add(this.group, 'lamp', { x: CX - 6, z: SIDE_Z + 2.5 });
    props.add(this.group, 'lamp', { x: CX + 6, z: SIDE_Z + 2.5 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: SIDE_Z + 0.4, rotY: Math.PI, text: 'KNOCK', color: 0xff3d8a });
    props.add(this.group, 'crates', { x: CX - 11, z: SIDE_Z + 2, rotY: 0.25 });
    props.add(this.group, 'barrels', { x: CX + 11, z: SIDE_Z + 2, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX + 11, z: SIDE_Z + 4.5, rotY: Math.PI });
    const dark: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    for (const x of DOOR_X) {
      for (const dx of [-0.85, 0.85]) {
        const p = new THREE.BoxGeometry(0.18, 2.6, 0.18).toNonIndexed(); p.translate(x + dx, 1.3, SIDE_Z); dark.push(p);
      }
      const lintel = new THREE.BoxGeometry(1.95, 0.3, 0.22).toNonIndexed(); lintel.translate(x, 2.72, SIDE_Z); dark.push(lintel);
      const back = new THREE.BoxGeometry(1.7, 2.5, 0.1).toNonIndexed(); back.translate(x, 1.25, SIDE_Z + 0.28); dark.push(back);
      const t = new THREE.BoxGeometry(1.95, 0.08, 0.24).toNonIndexed(); t.translate(x, 2.52, SIDE_Z); trim.push(t);
    }
    const dg = mergeGeometries(dark, false); dark.forEach((g) => g.dispose());
    if (dg) {
      const mesh = new THREE.Mesh(dg, mats.std({ color: 0x23242e, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const tg = mergeGeometries(trim, false); trim.forEach((g) => g.dispose());
    if (tg) {
      const mesh = new THREE.Mesh(tg, mats.basic({ color: 0xff3d8a }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.doorBatch = inst.batch('box', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(1.2, 2.2, 0.12) });
    this.ringBatch = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
  }

  private buildGuards() {
    for (let i = 0; i < 4; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.31 + i * 0.13));
      const x = 296 + i * 6;
      m.object.position.set(x, 0, SIDE_Z + 4.5);
      m.object.rotation.y = 0;
      this.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.guards.push({ m, x, z: SIDE_Z + 4.5, dir: i % 2 ? -1 : 1, speed: 1.1 + i * 0.12, yaw: i % 2 ? -Math.PI / 2 : Math.PI / 2, pauseT: 0, nextPause: 4 + i * 2 });
    }
  }

  private paintDoors(force = false) {
    if (!this.doorBatch || !this.ringBatch) return;
    const key = this.doors.map((d) => d.state).join(',');
    if (!force && key === this.lastPainted) return;
    this.lastPainted = key;
    for (let i = 0; i < 3; i++) {
      const d = this.doors[i];
      const col = d.state === 'open' ? 0x3cdc5a : d.state === 'waiting' ? 0xffc833 : d.state === 'done' ? 0x2f8f5b : d.state === 'cool' ? 0xff4433 : 0x8a8f96;
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(DOOR_X[i] + (d.state === 'open' ? 0.45 : 0), 1.1, SIDE_Z), _q, new THREE.Vector3(1, 1, 1));
      this.doorBatch.setMatrixAt(i, _m);
      this.doorBatch.setColorAt(i, _c.setHex(col));
      _m.makeTranslation(DOOR_X[i], 0.06, SIDE_Z - 1.2);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _c.setHex(col));
    }
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play?.(path, { volume: 0.55, position: _v.set(x, 1.4, z) }); } catch { /* audio locked */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  async start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('TOO EARLY', 'The knock works 20:00 to 02:00'); return; }
    try {
      const pick = await (this.game as any).dialogue?.play([
        { who: 'Hollis', text: 'Three doors on this sidewalk. Knock once, wait for the door to answer, walk in while the guard looks away.' },
        { who: 'player', text: 'What if I rush it?', choice: [{ label: 'Take the heist', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick === 'no') return;
    } catch { /* dialogue optional */ }
    if (this.disposed) return;
    this.active = true; this.clean = 0; this.alarms = 0; this.checkAcc = 0;
    for (const d of this.doors) { d.state = 'idle'; d.timer = 0; }
    this.paintDoors(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'polite-knock-heist', text: 'Knock three doors cleanly' });
    this.game.hud.toast('THE POLITE KNOCK', 'Knock once. Wait 2-4 seconds. Walk in when it opens.');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const d of this.doors) { d.state = 'idle'; d.timer = 0; }
    this.paintDoors(true);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'polite-knock-heist' });
  }

  private knock(i: number) {
    const d = this.doors[i];
    if (!this.active || (d.state !== 'idle' && d.state !== 'waiting')) return;
    d.state = 'waiting';
    d.timer = 2 + Math.random() * 2;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', DOOR_X[i], SIDE_Z);
    this.game.hud.toast(d.timer > 0 ? 'KNOCK KNOCK' : 'KNOCK', d.state === 'waiting' ? 'Listening... wait for the door' : '');
    this.paintDoors();
  }

  private guardLooksAt(dx: number, dz: number): boolean {
    let nearest: Guard | null = null, best = 22 * 22;
    for (const g of this.guards) {
      const d2 = (g.x - dx) * (g.x - dx) + (g.z - dz) * (g.z - dz);
      if (d2 < best) { best = d2; nearest = g; }
    }
    if (!nearest || best > 22 * 22) return false;
    const fx = Math.sin(nearest.yaw), fz = Math.cos(nearest.yaw);
    const vx = dx - nearest.x, vz = dz - nearest.z, len = Math.hypot(vx, vz) || 1;
    return (fx * vx + fz * vz) / len > 0.35;
  }

  private cleanEntry(i: number) {
    const d = this.doors[i];
    if (d.state !== 'open') return;
    d.state = 'done'; d.timer = 0; this.clean++;
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', DOOR_X[i], SIDE_Z);
    this.paintDoors();
    if (this.clean >= 3) {
      this.active = false;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'polite knock heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'polite-knock-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - three polite doors`);
      this.setHud('');
    } else {
      this.game.hud.toast('CLEAN ENTRY', `${this.clean}/3 doors - next door, same manners`);
    }
  }

  private alarm(i: number, why: string) {
    const d = this.doors[i];
    if (d.state === 'done' || d.state === 'cool') return;
    d.state = 'cool'; d.timer = COOL_S; this.alarms++;
    try { this.game.wanted?.addHeat(20); } catch { /* wanted not ready */ }
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', DOOR_X[i], SIDE_Z);
    this.paintDoors();
    this.game.hud.toast('GUARD ALARMED', `${why} - 10 seconds, +20 heat`);
    if (this.alarms >= 3) {
      this.stop();
      this.game.bus.emit('mission', { kind: 'fail', id: 'polite-knock-heist' });
      this.game.hud.toast('HEIST BLOWN', 'Three alarms. The street knows your knock now.');
    }
  }

  private tryEnter(i: number) {
    const d = this.doors[i];
    if (!this.active || d.state === 'done' || d.state === 'cool') return;
    if (d.state === 'open') {
      if (this.guardLooksAt(DOOR_X[i], SIDE_Z)) this.alarm(i, 'The guard was watching');
      else this.cleanEntry(i);
    } else if (d.state === 'waiting') {
      this.alarm(i, 'Too early - the door was not open');
    }
  }

  private stepDoors(dt: number) {
    for (let i = 0; i < 3; i++) {
      const d = this.doors[i];
      if (d.state === 'waiting') {
        d.timer -= dt;
        if (d.timer <= 0) { d.state = 'open'; d.timer = OPEN_S; this.paintDoors(); this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', DOOR_X[i], SIDE_Z); }
      } else if (d.state === 'open') {
        d.timer -= dt;
        if (d.timer <= 0) { d.state = 'idle'; this.paintDoors(); }
      } else if (d.state === 'cool') {
        d.timer -= dt;
        if (d.timer <= 0) { d.state = 'idle'; this.paintDoors(); }
      }
    }
  }

  private stepGuards(dt: number) {
    for (const g of this.guards) {
      if (g.pauseT > 0) {
        g.pauseT -= dt;
        const target = -Math.PI / 2;
        g.yaw += (target - g.yaw) * Math.min(1, dt * 4);
        g.m.locomote(0);
      } else {
        g.x += g.dir * g.speed * dt;
        if (g.x > 316) { g.x = 316; g.dir = -1; }
        if (g.x < 292) { g.x = 292; g.dir = 1; }
        g.yaw = g.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        g.nextPause -= dt;
        if (g.nextPause <= 0) { g.pauseT = 1.4 + Math.random() * 0.8; g.nextPause = 5 + Math.random() * 5; }
        g.m.locomote(g.speed);
      }
      g.m.object.position.set(g.x, 0, g.z);
      g.m.object.rotation.y = g.yaw;
      g.m.update(dt);
    }
  }

  private doorCheck() {
    if (!this.active || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    for (let i = 0; i < 3; i++) {
      const dx = p.x - DOOR_X[i], dz = p.z - SIDE_Z;
      if (dx * dx + dz * dz > 1.6 * 1.6) continue;
      const st = this.doors[i].state;
      if (st === 'waiting') this.alarm(i, 'Too early - the door was not open');
      else if (st === 'open' && this.guardLooksAt(DOOR_X[i], SIDE_Z)) this.alarm(i, 'The guard was watching');
      else if (st === 'open') this.cleanEntry(i);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - SIDE_Z) * (cam.z - SIDE_Z) > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - SIDE_Z) ** 2 < 25;
    const open = this.openHours();
    if (this.active) {
      this.stepDoors(d);
      this.checkAcc += d;
      if (this.checkAcc >= 0.2) { this.checkAcc = 0; this.doorCheck(); }
    }
    if ((cam.x - CX) ** 2 + (cam.z - SIDE_Z) ** 2 < 120 * 120) this.stepGuards(d);
    if (this.active || (open && (p.x - CX) ** 2 + (p.z - SIDE_Z) ** 2 < 80 * 80)) this.game.frameBlips.push(this.blip);
    if (this.game.player.vehicle || this.game.dead) { this.setHud(this.active ? this.lastHud : ''); return; }
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function') {
      if (!this.active && open && nearStart) {
        interact.offer({ id: 'polite-knock-start', x: CX, y: 1, z: SIDE_Z, r: 5, priority: 3, label: `Start the polite knock - ${PAY.heist} dollars`, act: () => { void this.start(); } });
      } else if (this.active) {
        let best = -1, bestD = 16;
        for (let i = 0; i < 3; i++) {
          const dd = (p.x - DOOR_X[i]) ** 2 + (p.z - SIDE_Z) ** 2;
          if (dd < bestD) { bestD = dd; best = i; }
        }
        if (best >= 0) {
          const st = this.doors[best].state;
          if (st === 'idle') interact.offer({ id: `polite-knock-${best}`, x: DOOR_X[best], y: 1, z: SIDE_Z, r: 4, priority: 4, label: `Knock on door ${best + 1}`, act: () => this.knock(best) });
          else if (st === 'waiting') interact.offer({ id: `polite-knock-${best}`, x: DOOR_X[best], y: 1, z: SIDE_Z, r: 4, priority: 4, label: `Knock again on door ${best + 1} (resets the wait)`, act: () => this.knock(best) });
          else if (st === 'open') interact.offer({ id: `polite-knock-${best}`, x: DOOR_X[best], y: 1, z: SIDE_Z, r: 4, priority: 4, label: `Step inside door ${best + 1} - now!`, act: () => this.tryEnter(best) });
        }
      }
    }
    if (this.active) {
      const anyOpen = this.doors.some((dd) => dd.state === 'open');
      const anyWaiting = this.doors.some((dd) => dd.state === 'waiting');
      this.setHud(anyOpen ? `KNOCK ${this.clean}/3 - DOOR OPEN: go!` : anyWaiting ? `KNOCK ${this.clean}/3 - listening... wait for the door` : `KNOCK ${this.clean}/3 doors - knock, wait, walk in`);
    } else if (open && nearStart) {
      this.setHud(`Knock three doors cleanly - ${PAY.heist} dollars`);
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, clean: this.clean, alarms: this.alarms,
      doors: this.doors.map((d) => d.state), open: this.openHours(), guards: this.guards.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const g of this.guards) this.group.remove(g.m.object);
    this.guards.length = 0;
    this.doorBatch?.dispose(); this.doorBatch = null;
    this.ringBatch?.dispose(); this.ringBatch = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) { /* prop geometries are shared/cached; leave them */ } });
    delete (this.game as any).politeKnockHeist;
  }
}
