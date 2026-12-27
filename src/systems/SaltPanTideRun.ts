import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 780, CZ = 580;
const NEAR = 260;
const RUN_LEN = 240;
const RAKE_HOLD = 1.5;
// Dry side of the shore at (780, 580): open water lies to the south (+z, past ~605).
const PANS: ReadonlyArray<readonly [number, number]> = [[764, 576], [778, 588], [786, 573], [799, 586]];

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class SaltPanTideRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private crust!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: PANS[0][0], z: PANS[0][1], color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0;
  private elapsed = 0;
  private idx = 0;
  private flooded: boolean[] = [false, false, false, false];
  private raked: boolean[] = [false, false, false, false];
  private floodAcc = 0;
  private floodNext = 30;
  private acc1 = 0;
  private rival: CharacterModel | null = null;
  private rivalX = CX; private rivalZ = CZ;
  private rivalCaught = false;
  private rivalWorkT = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).saltPanTideRun = this;
    this.group.name = 'salt-pan-tide-run';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.crust = inst.batch('disc', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2), color: 0xf4f0e0 });
    this.ring = inst.add('ring', { x: PANS[0][0], y: this.gy(PANS[0][0], PANS[0][1]) + 0.06, z: PANS[0][1], scale: 4.4, color: 0x7fe8ff, owner: this.group });
    for (let i = 0; i < 4; i++) {
      this._m.makeTranslation(PANS[i][0], this.gy(PANS[i][0], PANS[i][1]) + 0.08, PANS[i][1]);
      this.crust.setMatrixAt(i, this._m);
      this.crust.setColorAt(i, this._c.setHex(0xf4f0e0));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bdeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stopRun(false); });
    this.spawnRival();
  }

  busy(): boolean { return this.active; }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 6 && h < 14;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, color: number) => {
      const g = tinted(geo, color);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const [px, pz] of PANS) {
      const base = this.gy(px, pz);
      add(new THREE.BoxGeometry(7.6, 0.35, 7.6), px, base + 0.18, pz, 0, 0x9aa3a8);
      add(new THREE.BoxGeometry(7.2, 0.12, 7.2), px, base + 0.4, pz, 0, 0x5f7d8a);
      add(new THREE.BoxGeometry(8.2, 0.5, 0.3), px, base + 0.45, pz - 3.85, 0, 0x8a6a40);
      add(new THREE.BoxGeometry(8.2, 0.5, 0.3), px, base + 0.45, pz + 3.85, 0, 0x8a6a40);
      add(new THREE.BoxGeometry(0.3, 0.5, 8.2), px - 3.85, base + 0.45, pz, 0, 0x8a6a40);
      add(new THREE.BoxGeometry(0.3, 0.5, 8.2), px + 3.85, base + 0.45, pz, 0, 0x8a6a40);
      add(new THREE.BoxGeometry(0.25, 1.6, 0.25), px - 3.6, base + 1.0, pz - 3.6, 0, 0x6b5638);
      add(new THREE.BoxGeometry(0.25, 1.6, 0.25), px + 3.6, base + 1.0, pz + 3.6, 0, 0x6b5638);
    }
    const hb = this.gy(CX, CZ - 6);
    add(new THREE.BoxGeometry(4.4, 2.6, 3.4), CX, hb + 1.3, CZ - 6, 0, 0xb8a888);
    add(new THREE.BoxGeometry(5, 0.25, 3.8), CX, hb + 2.75, CZ - 6, 0, 0x6b5638);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.15), CX, hb + 1.3, CZ - 4.25, 0, 0x3a2f22);
    add(new THREE.BoxGeometry(1.4, 0.9, 0.15), CX + 1.2, hb + 1.9, CZ - 4.25, 0, 0xf4d47a);
    add(new THREE.BoxGeometry(2.2, 1.1, 1.2), CX - 4, this.gy(CX - 4, CZ - 3) + 0.55, CZ - 3, 0.4, 0xe8e4d8);
    add(new THREE.BoxGeometry(2.2, 1.1, 1.2), CX - 4, this.gy(CX - 4, CZ - 1.4) + 0.55, CZ - 1.4, 0.4, 0xe8e4d8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnRival() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.35));
    m.object.position.set(CX, this.gy(CX, CZ), CZ);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
  }

  private startRun() {
    if (this.active || !this.inHours() || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.runT = RUN_LEN; this.elapsed = 0; this.idx = 0;
    this.floodAcc = 0; this.floodNext = 30;
    this.flooded = [false, false, false, false];
    this.raked = [false, false, false, false];
    this.rivalCaught = false; this.rivalWorkT = 0;
    this.rivalX = CX; this.rivalZ = CZ - 2;
    for (let i = 0; i < 4; i++) this.crust.setColorAt(i, this._c.setHex(0xf4f0e0));
    this.game.bus.emit('mission', { kind: 'start', id: 'salt-pan-tide-run', text: 'Rake 4 salt pans before the tide' });
    this.game.hud.toast('SALT PAN TIDE RUN', 'Rake 4 pans - hold at the blue ring');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 1, CZ) });
  }

  private rakePan() {
    if (!this.active || this.idx >= 4) return;
    const i = this.idx;
    const wasFlooded = this.flooded[i];
    if (wasFlooded) {
      this.runT -= 10;
      this.game.hud.toast('MID-FLOOD RAKE', '-10 seconds - the tide swamped that pan');
    }
    const fast = this.elapsed < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'salt pan raking' });
    this.game.hud.toast(fast ? 'FAST RAKE' : 'PAN RAKED', `+${pay} dollars${fast ? ' - under 40 seconds, double pay' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(PANS[i][0], this.gy(PANS[i][0], PANS[i][1]) + 1, PANS[i][1]) });
    this.raked[i] = true;
    this.crust.setColorAt(i, this._c.setHex(0xffffff));
    this.idx++;
    if (this.idx >= 4) { this.finishRun(); return; }
    this.rivalCaught = false;
  }

  private finishRun() {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'salt pan tide run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'salt-pan-tide-run' });
    this.game.hud.toast('TIDE BEATEN', `+${PAY.score} dollars - all 4 pans raked`);
  }

  private stopRun(pass: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'salt-pan-tide-run' });
    if (!pass) this.game.hud.toast('TIDE WON', 'The pans flooded before you finished');
    this.setHud('');
  }

  private floodOne() {
    let best = -1;
    for (let i = 0; i < 4; i++) if (!this.raked[i] && !this.flooded[i]) { best = i; break; }
    if (best < 0) return;
    this.flooded[best] = true;
    this.crust.setColorAt(best, this._c.setHex(0x2f7fa8));
    this.game.hud.toast('TIDE FLOODS A PAN', best === this.idx ? 'The next pan is under water' : `Pan ${best + 1} flooded`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }

    const p = this.game.player.position;
    const pdx = p.x - CX, pdz = p.z - CZ;
    const playerNear = !this.game.player.vehicle && !this.game.dead && pdx * pdx + pdz * pdz < 36;

    if (!this.active) {
      if (playerNear && this.inHours()) {
        (this.game as any).interact?.offer({
          id: 'salt-pan-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 6, priority: 4,
          label: `Start the tide run - 4 pans, ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      } else if (playerNear) {
        this.setHud(`Salt pans closed - open 06:00 to 14:00 (now ${String(Math.floor(this.game.gfx.timeOfDay)).padStart(2, '0')}:00)`);
      } else this.setHud('');
      this.ring.setVisible(false);
      this.rival?.update(dt);
      return;
    }

    this.runT -= dt;
    this.elapsed += dt;
    if (this.runT <= 0) { this.stopRun(false); return; }

    const tx = PANS[this.idx][0], tz = PANS[this.idx][1];
    this.blip.x = tx; this.blip.z = tz;
    this.game.frameBlips.push(this.blip);
    this.ring.set(tx, this.gy(tx, tz) + 0.06, tz, 4.4);
    this.ring.setColor(this.flooded[this.idx] ? 0xff5555 : 0x7fe8ff);

    const ndx = p.x - tx, ndz = p.z - tz;
    if (!this.game.player.vehicle && !this.game.dead && ndx * ndx + ndz * ndz < 16) {
      (this.game as any).interact?.offer({
        id: 'salt-pan-rake', x: tx, y: this.gy(tx, tz) + 1, z: tz, r: 4, priority: 6, hold: RAKE_HOLD,
        label: this.flooded[this.idx]
          ? `Rake flooded pan ${this.idx + 1}/4 - hold (-10 seconds)`
          : `Rake pan ${this.idx + 1}/4 - hold, +${PAY.petty} dollars`,
        act: () => this.rakePan(),
      });
    }

    this.acc1 += dt;
    if (this.acc1 >= 1) {
      this.acc1 = 0;
      this.floodAcc += 1;
      if (this.floodAcc >= this.floodNext) { this.floodAcc = 0; this.floodNext = 25 + Math.floor(Math.random() * 11); this.floodOne(); }
    }

    this.setHud(`TIDE RUN  Pan ${Math.min(this.idx + 1, 4)}/4  -  ${Math.ceil(this.runT)}s left${this.flooded[this.idx] ? '  -  NEXT PAN FLOODED' : ''}`);

    this.updateRival(dt, p.x, p.z);
  }

  private updateRival(dt: number, px: number, pz: number) {
    const r = this.rival;
    if (!r) return;
    const target = this.idx < 4 ? PANS[this.idx] : PANS[3];
    const gx = target[0] + 2.2, gz = target[1] + 2.2;
    const dx = gx - this.rivalX, dz = gz - this.rivalZ;
    const d = Math.hypot(dx, dz);
    if (d > 0.6) {
      const sp = 2.3;
      this.rivalX += (dx / d) * sp * dt;
      this.rivalZ += (dz / d) * sp * dt;
      r.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
      r.object.rotation.y = Math.atan2(dx, dz);
      r.play('walk', 0.1);
      this.rivalWorkT = 0;
    } else {
      r.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
      r.play('idle', 0.1);
      this.rivalWorkT += dt;
      if (this.rivalWorkT > 6 && !this.raked[this.idx]) {
        this.rivalWorkT = 0;
        if (this.flooded[this.idx]) return;
        this.game.hud.toast('RIVAL SALT-MAKER', 'He is working the next pan - catch him');
      }
    }
    r.update(dt);
    const cdx = px - this.rivalX, cdz = pz - this.rivalZ;
    if (!this.rivalCaught && cdx * cdx + cdz * cdz < 9) {
      this.rivalCaught = true;
      this.runT -= 10;
      this.game.hud.toast('RIVAL CAUGHT', '-10 seconds - he startles and drops his rake');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.rivalX, this.gy(this.rivalX, this.rivalZ) + 1, this.rivalZ) });
      this.rivalX = CX; this.rivalZ = CZ - 4;
    }
  }

  debug() { return { active: this.active, visible: this.group.visible }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.crust.dispose();
    this.rival = null;
    delete (this.game as any).saltPanTideRun;
  }
}
