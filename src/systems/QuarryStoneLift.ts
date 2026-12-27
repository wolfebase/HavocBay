import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 1410, CZ = -679;
const NEAR = 300;
const RUN_S = 150;
const NEED = 6;
const PERIOD = 4.2; // counterweight up-down cycle, seconds
const DROP_X = 1418;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class QuarryStoneLift implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 34.6;
  private ring!: InstHandle;
  private stones!: InstBatch;
  private glowMat!: THREE.MeshStandardMaterial;
  private counter!: THREE.Mesh;
  private counterGeo!: THREE.BufferGeometry;
  private lampGeo!: THREE.BufferGeometry;
  private builtGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private mode: 'idle' | 'lift' = 'idle';
  private placed = 0;
  private left = RUN_S;
  private lastRising: boolean | null = null;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).quarryStoneLift = this;
    this.group.name = 'quarry-stone-lift';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city?.heightAt?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.gy = y; } catch { /* fallback 34.6 */ }
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.8, color: 0xffd23f, owner: this.group });
    this.stones = inst.batch('box', NEED + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.0, 1.6) });
    for (let i = 0; i <= NEED; i++) this.stones.setColorAt(i, _c.setHex(i === NEED ? 0xb5ad9e : 0x8f8a80));
    this.syncStones();
    try {
      const carY = this.groundY(1427, CZ + 4);
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(1427, carY + 0.9, CZ + 4), Math.PI / 2, 0x8a5a3a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    const put = (w: number, h: number, d: number, x: number, y: number, z: number, col: number, rx = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx);
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, col));
    };
    // ground pad, quarry face east, stone pile west
    put(26, 0.4, 16, CX + 2, gy + 0.2, CZ, 0x8d8478);
    put(2, 13, 26, 1425.5, gy + 6.5, CZ, 0x6f6c66);
    put(2.2, 13.6, 1, 1425.5, gy + 6.8, CZ - 13, 0x7d7a72);
    put(2.2, 13.6, 1, 1425.5, gy + 6.8, CZ + 13, 0x7d7a72);
    put(2.4, 1.1, 2.4, 1404.5, gy + 0.55, CZ + 5.5, 0x9a9488);
    put(2.2, 1.1, 2.2, 1404.5, gy + 1.65, CZ + 5.5, 0x8f8a80);
    put(2.2, 1.1, 2.2, 1406.8, gy + 0.55, CZ + 5.5, 0x87827a);
    // mast: two legs, braces, feet, jib east, counterweight rail at west end
    put(0.7, 11, 0.7, 1408, gy + 5.5, CZ - 2.2, 0x5a6068);
    put(0.7, 11, 0.7, 1408, gy + 5.5, CZ + 2.2, 0x5a6068);
    put(1.6, 1.2, 5.4, 1408, gy + 0.6, CZ, 0x8a5a3a);
    put(0.4, 5.6, 0.4, 1408, gy + 4.2, CZ, 0x2f8f5b, Math.PI / 3.2);
    put(0.4, 5.6, 0.4, 1408, gy + 4.2, CZ, 0x2f8f5b, -Math.PI / 3.2);
    put(19.5, 0.9, 1.2, 1413.5, gy + 11, CZ, 0xd8322a);
    put(19.5, 0.4, 0.4, 1413.5, gy + 10.2, CZ, 0x8a5a3a);
    put(0.5, 10.4, 0.5, 1404.2, gy + 5.2, CZ - 0.8, 0x9aa0a8);
    put(0.5, 10.4, 0.5, 1404.2, gy + 5.2, CZ + 0.8, 0x9aa0a8);
    put(1.2, 0.5, 2.2, 1404.2, gy + 10.6, CZ, 0x8a5a3a);
    put(0.12, 2.6, 0.12, 1404.2, gy + 9.1, CZ, 0xc9a44a); // chain to the counterweight
    put(0.14, 6.6, 0.14, DROP_X, gy + 7.7, CZ, 0xc9a44a); // static hoist line to the hanging stone
    put(1.5, 0.6, 1.5, DROP_X, gy + 11.2, CZ, 0x3a3a3a); // trolley over the drop
    // steel crane front facing the show camera (-z): cab, gold face, window, roof
    put(4.6, 3.4, 2.4, 1409.5, gy + 9.8, CZ - 2.2, 0x9aa0a8);
    put(4.8, 3.6, 0.3, 1409.5, gy + 9.8, CZ - 3.45, 0xc9a44a);
    put(3.4, 1.3, 0.15, 1409.5, gy + 10.5, CZ - 3.62, 0x18222c);
    put(5, 0.4, 2.8, 1409.5, gy + 11.7, CZ - 2.2, 0x8a5a3a);
    put(0.5, 2.2, 0.5, 1409.5, gy + 1.1, CZ - 3.3, 0x5a6068);
    put(0.5, 2.2, 0.5, 1413.6, gy + 1.1, CZ - 3.3, 0x5a6068);
    put(0.4, 0.5, 2.8, 1411.5, gy + 2.4, CZ - 3.3, 0xb04030);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.builtGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // the one moving thing: counterweight on its rail, front lamp sharing its material
    this.glowMat = mats.unique({ color: 0x8a5a1a, roughness: 0.5, metalness: 0.5, emissive: 0xffd23f, emissiveIntensity: 0.7 });
    this.counterGeo = new THREE.BoxGeometry(1.9, 2.2, 1.5);
    this.counter = new THREE.Mesh(this.counterGeo, this.glowMat);
    this.counter.position.set(1404.2, gy + 4.6, CZ);
    this.counter.castShadow = false;
    this.group.add(this.counter);
    this.lampGeo = new THREE.BoxGeometry(0.7, 0.45, 0.3);
    const lamp = new THREE.Mesh(this.lampGeo, this.glowMat);
    lamp.position.set(1409.5, gy + 9.15, CZ - 3.7);
    this.group.add(lamp);
    // at most 6 PropKit props, all east of the Quarry Track (1385, -680)
    props.add(this.group, 'neon', { x: 1409.5, y: gy, z: CZ - 5.2, rotY: Math.PI, text: 'LIFT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 1402, y: gy, z: CZ - 4, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 1423, y: gy, z: CZ - 4, rotY: Math.PI, color: 0xffd23f });
    props.add(this.group, 'crates', { x: 1403, y: gy, z: CZ + 6.5, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: 1415, y: gy, z: CZ + 7, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: 1422, y: gy, z: CZ + 5.5, rotY: -0.2, color: 0xd8322a });
  }

  private rising(): boolean { return Math.cos(this.game.time * (Math.PI * 2 / PERIOD)) > 0.05; }

  private syncStones() {
    for (let i = 0; i < NEED; i++) {
      if (i < this.placed) _m.makeTranslation(DROP_X, this.gy + 0.5 + i * 1.0, CZ);
      else _m.makeTranslation(DROP_X, this.gy - 10, CZ);
      this.stones.setMatrixAt(i, _m);
    }
    if (this.mode === 'lift') _m.makeTranslation(DROP_X, this.gy + 3.4, CZ);
    else _m.makeTranslation(DROP_X, this.gy - 10, CZ);
    this.stones.setMatrixAt(NEED, _m);
    this.stones.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.mode !== 'idle'; }
  start() { this.begin(); }
  stop() { this.endRun(false, 'Lift stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private begin() {
    if (this.mode !== 'idle' || this.disposed || this.game.player?.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'quarry stone lift shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the lift`);
      return;
    }
    this.mode = 'lift'; this.placed = 0; this.left = RUN_S; this.lastRising = null;
    this.syncStones();
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-stone-lift', text: 'Land stones only while the counterweight rises' });
    this.game.hud.toast('QUARRY STONE LIFT', `${NEED} clean lands, ${RUN_S} s - land on the rise`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private endRun(ok: boolean, why: string) {
    if (this.mode === 'idle') return;
    this.mode = 'idle'; this.placed = 0; this.syncStones(); this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'quarry-stone-lift' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quarry stone lift' });
      this.game.hud.toast('LIFT BANKED', `${PAY.job} dollars - six stones on the rise`);
    } else this.game.hud.toast('LIFT OVER', why);
  }

  private land() {
    if (this.mode !== 'lift' || this.disposed) return;
    if (this.rising()) {
      this.placed++; this.syncStones();
      this.game.hud.toast(`CLEAN LAND ${this.placed}/${NEED}`, this.placed >= NEED ? 'All six on the rise' : 'Counterweight rising - land again');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/drop_002.ogg', { volume: 0.5 });
      if (this.placed >= NEED) this.endRun(true, '');
    } else {
      this.left -= 10;
      this.game.hud.toast('FALLING WEIGHT', 'Landed on the drop - 10 s off');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.mode !== 'idle') this.endRun(false, 'Left the quarry'); this.setHud(''); return; }
    // the one moving thing: counterweight on the rail, lamp in the same material
    const phase = this.game.time * (Math.PI * 2 / PERIOD);
    this.counter.position.y = this.gy + 4.6 + Math.sin(phase) * 1.5;
    const up = this.rising();
    if (up !== this.lastRising) {
      this.lastRising = up;
      this.glowMat.emissive.setHex(up ? 0xffd23f : 0xff5a2a);
      this.glowMat.emissiveIntensity = up ? 1.5 : 0.3;
    }
    if (this.mode === 'idle') {
      this.setHud('');
      if (!this.game.player?.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'quarry-stone-lift', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
            label: `Start stone lift - ${PAY.petty} dollars, ${NEED} clean lands`,
            act: () => this.begin(),
          });
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    const d = Math.min(dt, 0.05);
    this.left -= d;
    if (this.left <= 0) { this.endRun(false, `Time up - ${this.placed}/${NEED} clean lands`); return; }
    if (!this.game.player?.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'quarry-stone-lift-land', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 6,
          label: up ? 'LAND STONE - weight rising' : 'Wait - weight falling',
          act: () => this.land(),
        });
      }
    }
    this.setHud(`LAND ${this.placed}/${NEED} - ${Math.ceil(this.left)}s - ${up ? 'RISE: LAND NOW' : 'FALLING: WAIT'}`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, mode: this.mode, placed: this.placed, left: Math.max(0, Math.ceil(this.left)), rising: this.lastRising };
  }

  dispose() {
    this.disposed = true;
    this.mode = 'idle';
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) { this.game.removeVehicle(this.car); this.car = null; }
    this.game.gfx.scene.remove(this.group);
    this.builtGeo?.dispose();
    this.counterGeo?.dispose();
    this.lampGeo?.dispose();
    this.glowMat?.dispose();
    this.ring?.remove();
    this.stones?.dispose();
    this.hud?.remove();
    delete (this.game as any).quarryStoneLift;
  }
}
