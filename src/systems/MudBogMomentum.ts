/**
 * S2114 - Mud Bog Momentum. Mount Havoc west quarry flat at (-676, -761),
 * open 09:00-18:00. The fun is mud that only loses: a pit drags you down,
 * but your own momentum carries you out if you never stop, so you charge
 * the pit wide and brake only after the far edge. A stopped truck digs
 * in and needs a 10 s tow. Cross 4 pits in 5 minutes pays PAY.gig; a
 * slow exit or a bypass costs 10 s. One truck, one pit batch, 10 Hz
 * pit checks only while driving.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -676, CZ = -761;
const NEAR = 300, LIMIT = 300, OPEN_H = 9, CLOSE_H = 18;
const START_X = -676, FINISH_X = -610;
const PIT_HALF = 5.5, PIT_Z0 = -766.5, PIT_Z1 = -755.5;
const CLEAR_SPEED = 8.5, DIG_SPEED = 2.5;
const PITS = [-662, -648, -634, -620];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class MudBogMomentum implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private pit = 0; private elapsed = 0;
  private truck: import('../entities/Vehicle').Vehicle | null = null;
  private fallback = false;
  private fallbackMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private pitBatch: InstBatch | null = null;
  private ringBatch: InstBatch | null = null;
  private blip: Blip = { x: START_X, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tickAcc = 0;
  private inPit = false; private entered = false;
  private slowT = 0; private towT = 0; private outGrace = 0;
  private lastPitCol = -1;

  constructor(private game: Game) {
    (game as any).mudBogMomentum = this;
    this.group.name = 'mud-bog-momentum';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildGround();
    this.buildDressing();
    this.buildPits();
    this.spawnTruck();
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'You went down'); });
  }

  debug() {
    return { active: this.running, visible: this.group.visible, pit: this.pit + 1, inPit: this.inPit, dugIn: this.towT > 0, timeLeft: this.running ? Math.max(0, Math.ceil(LIMIT - this.elapsed)) : LIMIT, open: this.open(), truck: !!this.truck, fallback: this.fallback };
  }

  busy() { return this.running; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private gy(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0; }

  private buildGround() {
    const geo = new THREE.PlaneGeometry(90, 24, 36, 10);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position');
    const cols = new Float32Array(pos.count * 3);
    const dry = new THREE.Color(0xa68a5e), wet = new THREE.Color(0x6b4f2e), dark = new THREE.Color(0x4a341d);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + START_X + 33, z = pos.getZ(i) + CZ;
      pos.setY(i, this.gy(x, z) + 0.06);
      const n = Math.sin(x * 0.35) * 0.5 + Math.sin(z * 0.51 + x * 0.07) * 0.5 + 0.5;
      c.lerpColors(dry, wet, n * 0.7).lerp(dark, Math.max(0, n - 0.75) * 1.5);
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    geo.translate(START_X + 33, 0, CZ);
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
    mesh.name = 'mud-bog-flat'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const dy = (x: number, z: number) => this.gy(x, z);
    // 12 m off the quarry track (z -761 -> -749), never on the driving line.
    props.add(this.group, 'gantry', { x: CX, y: dy(CX, -749), z: -749, rotY: 0.1, text: 'MUD BOG', color: 0xff9f2e });
    props.add(this.group, 'neon', { x: CX, y: dy(CX, -749) + 3.6, z: -749, rotY: Math.PI, text: 'BOG', color: 0xff9f2e });
    props.add(this.group, 'crates', { x: CX - 7, y: dy(CX - 7, -750), z: -750, rotY: -0.3, color: 0xc9a86a });
    props.add(this.group, 'crates', { x: CX + 7, y: dy(CX + 7, -750), z: -750, rotY: 0.25, color: 0x8a6a40 });
    props.add(this.group, 'cones', { x: CX - 4, y: dy(CX - 4, -753), z: -753, rotY: 0.9, color: 0xf0621c });
    props.add(this.group, 'floodlight', { x: CX - 12, y: dy(CX - 12, -750), z: -750, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 12, y: dy(CX + 12, -750), z: -750, rotY: 0.2 });
    props.add(this.group, 'tyres', { x: FINISH_X + 3, y: dy(FINISH_X + 3, -749), z: -749, rotY: 0.4, color: 0xd8322a });
  }

  private buildPits() {
    this.pitBatch = inst.batch('disc', PITS.length, { owner: this.group, color: 0x5a3d20 });
    this.ringBatch = inst.batch('ring', PITS.length, { owner: this.group, color: 0xffd23f });
    for (let i = 0; i < PITS.length; i++) {
      const x = PITS[i], y = this.gy(x, CZ);
      _p.set(x, y + 0.12, CZ); _s.set(PIT_HALF + 1.2, 1, PIT_HALF + 1.2);
      _m.compose(_p, _q.identity(), _s);
      this.pitBatch.setMatrixAt(i, _m);
      _s.set(PIT_HALF + 1.6, 1, PIT_HALF + 1.6);
      _m.compose(_p, _q.identity(), _s);
      this.ringBatch.setMatrixAt(i, _m);
      this.pitBatch.setColorAt(i, _c.setHex(0x5a3d20));
      this.ringBatch.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.pitBatch.count = PITS.length;
    this.ringBatch.count = PITS.length;
  }

  private refreshPits() {
    for (let i = 0; i < PITS.length; i++) {
      const done = this.running ? i < this.pit : false;
      const col = done ? 0x3cdc5a : i === this.pit && this.running ? 0xffd23f : 0x8a6a3a;
      this.ringBatch?.setColorAt(i, _c.setHex(col));
      if (i === this.pit) this.pitBatch?.setColorAt(i, _c.setHex(this.towT > 0 ? 0xd8322a : this.running ? 0x7a4f22 : 0x5a3d20));
      else if (done) this.pitBatch?.setColorAt(i, _c.setHex(0x4a5a3a));
      else this.pitBatch?.setColorAt(i, _c.setHex(0x5a3d20));
    }
    this.lastPitCol = this.pit;
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(START_X, this.gy(START_X, CZ) + 0.9, CZ), Math.PI / 2, 0x8a5a2a);
      v.input.handbrake = true;
      this.truck = v; this.fallback = false;
    } catch {
      this.fallback = true; this.buildFallback();
    }
  }

  private buildFallback() {
    if (this.fallbackMesh) return;
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      g.toNonIndexed(); const n = g.getAttribute('position').count;
      const c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(2.2, 1, 4.6), 0, 0.9, 0, 0x8a5a2a);
    add(new THREE.BoxGeometry(2, 0.9, 1.6), 0, 1.8, 1.6, 0x2b3a55);
    add(new THREE.BoxGeometry(2.2, 0.5, 2.4), 0, 0.7, -1.2, 0x6b4420);
    for (const [sx, sz] of [[-1.15, 1.5], [1.15, 1.5], [-1.15, -1.5], [1.15, -1.5]])
      add(new THREE.CylinderGeometry(0.5, 0.5, 0.35, 10), sx, 0.5, sz, 0x1c1c1c);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.fallbackMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.fallbackMesh.position.set(START_X, this.gy(START_X, CZ), CZ);
    this.fallbackMesh.rotation.y = Math.PI / 2;
    this.fallbackMesh.name = 'mud-bog-truck-fallback';
    this.group.add(this.fallbackMesh);
  }

  private start() {
    if (this.running || !this.open()) return;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
      this.truck = null;
    }
    this.spawnTruck();
    if (!this.truck && !this.fallback) return;
    this.running = true; this.pit = 0; this.elapsed = 0;
    this.inPit = false; this.entered = false; this.slowT = 0; this.towT = 0; this.outGrace = 0; this.tickAcc = 0;
    this.lastHud = ''; this.lastPitCol = -1;
    this.refreshPits();
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-bog-momentum', text: 'Cross 4 mud pits - never stop' });
    this.game.hud.toast('MUD BOG', `4 pits in ${LIMIT / 60} minutes - charge wide, brake only past the edge`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START_X, 1, CZ) });
  }

  private stop(finished: boolean, reason: string) {
    if (!this.running) return;
    this.running = false; this.towT = 0; this.inPit = false;
    this.setHud('');
    this.refreshPits();
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'mud-bog-momentum', text: reason });
    if (finished) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mud bog momentum' });
      this.game.hud.toast('BOG CLEANSED!', `4 pits in ${Math.round(this.elapsed)}s - +${PAY.gig} dollars`);
      this.game.wanted?.addHeat(10);
    } else this.game.hud.toast('BOG RUN OVER', reason);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 10 Hz: drag the truck in mud, dig-ins, exits and bypasses. Only while in the truck. */
  private pitTick(dt: number) {
    const v = this.truck;
    const inTruck = !!v && !v.destroyed && this.game.player.vehicle === v;
    if (!inTruck) {
      if (this.fallback) { /* on-foot fallback: judge from the player below */ }
      else {
        this.outGrace += dt;
        if (this.outGrace > 8) this.stop(false, 'You left the truck');
        return;
      }
    }
    this.outGrace = 0;
    const pos = inTruck ? v!.position : this.game.player.position;
    const speed = inTruck ? Math.abs(v!.speed) : (this.game.player as any).velocity?.length() ?? 0;
    const cx = PITS[this.pit];
    const inside = pos.x > cx - PIT_HALF && pos.x < cx + PIT_HALF && pos.z > PIT_Z0 && pos.z < PIT_Z1;
    if (this.towT > 0) {
      this.towT -= dt;
      if (inTruck) { v!.input.throttle = 0; v!.input.handbrake = true; }
      if (this.towT <= 0) {
        this.towT = 0; this.slowT = 0;
        if (inTruck) v!.input.handbrake = false;
        this.game.hud.toast('TOWED OUT', 'Go again - and keep your foot down');
        this.refreshPits();
      }
      return;
    }
    if (inside) {
      if (!this.inPit) { this.inPit = true; this.entered = true; this.slowT = 0; }
      if (inTruck && !v!.destroyed) {
        // Momentum is the only way out: fast trucks lose a little, slow ones sink.
        const k = speed > 12 ? 0.95 : speed > 7 ? 0.91 : 0.83;
        const lv = v!.body.linvel();
        v!.body.setLinvel({ x: lv.x * k, y: lv.y, z: lv.z * k }, true);
        if (speed < DIG_SPEED) {
          this.slowT += dt;
          if (this.slowT > 0.7) {
            this.towT = 10; this.slowT = 0; this.inPit = false;
            v!.input.throttle = 0; v!.input.handbrake = true;
            this.game.hud.toast('Dug in!', '10s tow - never stop in the mud');
            this.refreshPits();
            return;
          }
        } else this.slowT = Math.max(0, this.slowT - dt * 2);
      } else if (speed < DIG_SPEED) this.slowT += dt;
    } else if (this.inPit) {
      this.inPit = false;
      if (speed >= CLEAR_SPEED) {
        this.pit++; this.entered = false; this.slowT = 0;
        this.game.hud.toast(`PIT ${this.pit}/4 CLEAR`, speed > 12 ? 'Momentum did it' : 'Just past the edge');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(pos.x, 1, pos.z) });
        if (this.pit >= PITS.length) { this.stop(true, `4 pits in ${Math.round(this.elapsed)}s`); return; }
        this.refreshPits();
      } else {
        this.entered = false; this.elapsed += 10;
        this.game.hud.toast('TOO SLOW OUT', `+10s - carry speed through pit ${this.pit + 1}`);
      }
    } else if (pos.x > cx + PIT_HALF + 1 && !this.entered) {
      // Drove past the pit without entering it: a miss, then on to the next.
      this.pit++; this.entered = false;
      this.elapsed += 10;
      this.game.hud.toast('PIT MISSED', '+10s - charge through the mud, not around it');
      if (this.pit >= PITS.length) { this.stop(true, `4 pits in ${Math.round(this.elapsed)}s`); return; }
      this.refreshPits();
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near && !this.running) return;
    const p = this.game.player.position;
    if (!this.running) {
      if (near && this.open() && !this.game.dead && Math.hypot(p.x - START_X, p.z - CZ) < 8) {
        this.setHud(`MUD BOG - 4 pits, finish pays ${PAY.gig} dollars`);
        (this.game as any).interact?.offer({
          id: 'mud-bog-start', x: START_X, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
          label: `Mud bog run - 4 pits in ${LIMIT / 60} min, pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      if (near) this.game.frameBlips.push(this.blip);
      return;
    }
    this.elapsed += dt;
    if (this.elapsed >= LIMIT) { this.stop(false, '5 minutes up'); return; }
    if (this.pit >= PITS.length) { this.stop(true, `4 pits in ${Math.round(this.elapsed)}s`); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) { const d = this.tickAcc; this.tickAcc = 0; this.pitTick(d); if (!this.running) return; }
    this.blip.x = PITS[Math.min(this.pit, PITS.length - 1)]; this.blip.z = CZ;
    this.blip.color = this.towT > 0 ? '#ff5555' : this.inPit ? '#ff9f2e' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    const left = Math.max(0, Math.ceil(LIMIT - this.elapsed));
    const state = this.towT > 0 ? `TOWED ${Math.ceil(this.towT)}s` : this.inPit ? 'KEEP GOING - DO NOT STOP' : 'CHARGE THE PIT WIDE';
    this.setHud(`BOG ${Math.min(this.pit, 4)}/4 - ${left}s left - ${state}`);
  }

  dispose() {
    this.disposed = true;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.pitBatch?.dispose(); this.pitBatch = null;
    this.ringBatch?.dispose(); this.ringBatch = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).mudBogMomentum;
  }
}
