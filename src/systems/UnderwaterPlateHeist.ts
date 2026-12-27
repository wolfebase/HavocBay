/**
 * S1057 - Underwater Plate Heist. The Kelp Cellar dome at (320, 820) is
 * already built by RoomUnderwaterRestaurant; this is its theft. Swim to the
 * surface hatch ring (10:00-19:00) and hold to dive: a 4-minute seabed heist
 * to lift 4 chef's plates in order off the dome tables (hold 1.5 s each,
 * PAY.petty each, +25% while wanted), finishing pays PAY.big. Breath runs
 * out in 80 s unless you surface at the hatch (-10 s of the clock); the
 * chef ped guards the pass and a catch within 3 m costs 10 s. One merged
 * dome kit, one plate batch, one ped, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { Player } from '../entities/Player';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { mergeGeos, tint, xf } from '../world/Materials';
import { PAY } from './Bank';

const CX = 320, CZ = 820, SEA = -0.6;
const OPEN_FROM = 10, OPEN_TO = 19;
const HIJACK_S = 240, HOLD_S = 1.5, AIR_MAX = 80, CATCH_R = 3, CATCH_S = 10, COOLDOWN_S = 20, NEAR = 400;
const TABLES: readonly (readonly [number, number])[] = [[-4, -2.5], [4, -2.5], [-4, 2.5], [4, 2.5]];
const PASS: readonly [number, number] = [0, -3.4];
const PLATE_COLS = [0xffd23f, 0x3ee06a, 0xff7a1a, 0x9fe8ff];

export class UnderwaterPlateHeist implements System {
  static anchor = { x: CX, z: 820, r: 90 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private startRing: InstHandle;
  private targetRing: InstHandle;
  private plates: InstBatch;
  private dome: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX - 4, z: CZ - 2.5, color: '#ffd23f', size: 10 };
  private phase: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private air = AIR_MAX;
  private cooldown = 0;
  private catchCd = 0;
  private fy = -12;
  private ix = CX; private iz = CZ; private facing = Math.PI;
  private visible = false;
  private disposed = false;
  private chef: CharacterModel | null = null;
  private chefPos = new THREE.Vector3(CX, -12, CZ - 3.4);
  private chefTarget = new THREE.Vector3(CX, -12, CZ - 3.4);
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).underwaterPlateHeist = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.fy = THREE.MathUtils.clamp(y + 0.4, -13, -11); } catch { /* seabed fallback */ }
    this.group.name = 'underwater-plate-heist';
    game.gfx.scene.add(this.group);
    this.buildDomeKit();
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(8.2, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      mats.std({ color: 0x9fd8e8, transparent: true, opacity: 0.16, roughness: 0.08, metalness: 0.4, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.dome.position.set(CX, this.fy, CZ);
    this.dome.name = 'plate-heist-dome';
    this.dome.renderOrder = 3;
    this.dome.castShadow = false;
    this.group.add(this.dome);
    this.geos.push(this.dome.geometry);
    this.startRing = inst.add('ring', { x: CX, y: SEA + 0.15, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX - 4, y: this.fy + 0.06, z: CZ - 2.5, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.targetRing.setVisible(false);
    this.plates = inst.batch('disc', TABLES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 1, 0.42) });
    this.refreshPlates();
    this.plates.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down under the waves'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'plateheist', name: 'PLATE HEIST', glyph: 'P', bg: '#0e4a5a',
        rows: () => [
          { t: 'Underwater plate heist', s: this.phase === 'active' ? `Plate ${this.idx + 1} of 4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.openHours() ? '10:00-19:00 - swim to the hatch at 320, 820' : 'Closed - 10:00-19:00', c: '#ffd23f' },
          { t: 'Dive the Kelp Cellar', s: `${PAY.petty} per plate, ${PAY.big} on the finish`, act: () => this.startDive() },
        ],
      });
    }
  }

  debug() {
    return {
      active: this.phase === 'active', visible: this.visible, phase: this.phase, idx: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), air: Math.max(0, Math.ceil(this.air)),
      open: this.openHours(), chef: !!this.chef, fy: +this.fy.toFixed(1), wanted: (this.game.wanted as any)?.level ?? -1,
    };
  }

  busy(): boolean { return this.phase === 'active'; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private kelpInside(): boolean {
    try { return (this.game as any).kelpcellar?.debug?.()?.inside === true; } catch { return false; }
  }

  private buildDomeKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, color: number) => { parts.push(tint(xf(g), color)); };
    // seabed apron + checker floor (merged, one mesh for the whole kit)
    add(new THREE.BoxGeometry(22, 0.5, 16), 0x8a7a5c);
    for (let i = 0; i < 16; i++) for (let j = 0; j < 10; j++)
      add(new THREE.BoxGeometry(1, 0.06, 1), (i + j) % 2 ? 0x3a5a52 : 0x456a5e);
    // perimeter walls + brass caps
    for (const [u, v, w, d] of [[0, -5, 16, 0.3], [0, 5, 16, 0.3], [-8, 0, 0.3, 10], [8, 0, 0.3, 10]] as [number, number, number, number][]) {
      const wall = new THREE.BoxGeometry(w, 2.4, d); wall.translate(CX + u, this.fy + 1.2, CZ + v); parts.push(tint(wall, 0x2e4a44));
      const cap = new THREE.BoxGeometry(w, 0.15, d + 0.1); cap.translate(CX + u, this.fy + 2.45, CZ + v); parts.push(tint(cap, 0xc99a3f));
    }
    // chef's pass counter (north wall)
    const pass = new THREE.BoxGeometry(7, 1, 0.8); pass.translate(CX, this.fy + 0.5, CZ - 4.1); parts.push(tint(pass, 0x8a6238));
    const passTop = new THREE.BoxGeometry(7.4, 0.07, 1); passTop.translate(CX, this.fy + 1.03, CZ - 4.1); parts.push(tint(passTop, 0xe8ddc8));
    for (let i = 0; i < 6; i++) {
      const dish = new THREE.BoxGeometry(0.4, 0.06, 0.4); dish.translate(CX - 2.8 + i * 1.12, this.fy + 1.1, CZ - 4.1);
      parts.push(tint(dish, PLATE_COLS[i % 4]));
    }
    // hatch shaft + rim bulbs
    const shaft = new THREE.CylinderGeometry(0.9, 0.9, 5, 12); shaft.translate(CX, this.fy + 2.5, CZ); parts.push(tint(shaft, 0x39434e));
    const cap = new THREE.CylinderGeometry(1.15, 1.15, 0.35, 12); cap.translate(CX, this.fy + 5.1, CZ); parts.push(tint(cap, 0xc9d2da));
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const bulb = new THREE.SphereGeometry(0.1, 8, 6); bulb.translate(CX + Math.cos(a) * 8.15, this.fy + 0.25, CZ + Math.sin(a) * 8.15);
      parts.push(tint(bulb, 0xffe9a0));
    }
    // 4 seabed tables: leg, top, stool
    for (const [u, v] of TABLES) {
      const leg = new THREE.CylinderGeometry(0.55, 0.55, 0.75, 10); leg.translate(CX + u, this.fy + 0.38, CZ + v); parts.push(tint(leg, 0x5a4020));
      const top = new THREE.CylinderGeometry(0.75, 0.75, 0.06, 10); top.translate(CX + u, this.fy + 0.78, CZ + v); parts.push(tint(top, 0xfff2d8));
      for (const s of [-1, 1]) {
        const stool = new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8); stool.translate(CX + u + s * 1.15, this.fy + 0.25, CZ + v); parts.push(tint(stool, 0xc99a3f));
      }
    }
    const merged = mergeGeos(parts, true);
    parts.forEach((g) => { if (g !== merged) g.dispose(); });
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'plate-heist-dome-kit';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private refreshPlates() {
    for (let i = 0; i < TABLES.length; i++) {
      if (this.phase === 'active' && i < this.idx) this._m.makeScale(0.001, 0.001, 0.001);
      else this._m.makeTranslation(CX + TABLES[i][0], this.fy + 0.85, CZ + TABLES[i][1]);
      this.plates.setMatrixAt(i, this._m);
      this.plates.setColorAt(i, this._c.setHex(i === this.idx ? 0xffd23f : PLATE_COLS[i]));
    }
  }

  private startDive() {
    if (this.phase !== 'idle' || this.disposed || this.game.dead || !this.openHours() || this.cooldown > 0 || this.kelpInside()) return;
    this.phase = 'active'; this.idx = 0; this.timeLeft = HIJACK_S; this.air = AIR_MAX; this.catchCd = 0;
    this.ix = CX; this.iz = CZ; this.facing = Math.PI;
    this.chef = new CharacterModel(MODELS['man'] ?? MODELS[Object.keys(MODELS)[0]]);
    this.chef.applyLook(randomLook('worker', false, () => 0.31));
    this.chefPos.set(CX, this.fy, CZ + PASS[1]);
    this.chefTarget.copy(this.chefPos);
    this.chef.object.position.copy(this.chefPos);
    this.chef.whenReady.then(() => { if (!this.disposed && this.chef) this.chef.play('idle', 0); }).catch(() => {});
    this.group.add(this.chef.object);
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    (this.game as any).swimming && ((this.game as any).swimming.swimming = false);
    this.plates.visible = true;
    this.refreshPlates();
    this.targetRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'underwater-plate-heist', text: 'Lift 4 chef plates in 4 minutes' });
    this.game.bus.emit('crime', { kind: 'plate-heist', heat: 40, position: new THREE.Vector3(CX, this.fy, CZ) });
    this.game.hud.toast('DIVE HEIST', 'Lift 4 plates in order - watch your air and the chef');
    this.game.bus.emit('mission', { kind: 'objective', id: 'underwater-plate-heist', text: `Plate 1 of 4 at ${CX + TABLES[0][0]}, ${CZ + TABLES[0][1]}` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private liftPlate(i: number) {
    if (this.phase !== 'active' || i !== this.idx) return;
    const wanted = (this.game.wanted as any)?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'chef plate lifted' });
    this.game.bus.emit('crime', { kind: 'plate-lift', heat: 15, position: new THREE.Vector3(CX + TABLES[i][0], this.fy, CZ + TABLES[i][1]) });
    this.game.hud.toast(`PLATE ${i + 1} LIFTED`, wanted > 0 ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + TABLES[i][0], this.fy + 1, CZ + TABLES[i][1]) });
    this.idx++;
    this.refreshPlates();
    if (this.idx >= TABLES.length) { this.endRun(true); return; }
    const t = TABLES[this.idx];
    this.targetRing.set(CX + t[0], this.fy + 0.06, CZ + t[1], 1.6);
    this.game.bus.emit('mission', { kind: 'objective', id: 'underwater-plate-heist', text: `Plate ${this.idx + 1} of 4 at ${CX + t[0]}, ${CZ + t[1]}` });
  }

  private surface() {
    if (this.phase !== 'active') return;
    this.air = AIR_MAX;
    this.timeLeft -= 10;
    this.game.hud.toast('SURFACED', '-10 seconds - breath restored, keep diving');
    if (this.timeLeft <= 0) this.endRun(false, 'Out of time after surfacing');
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle'; this.cooldown = COOLDOWN_S; this.setHud('');
    if (this.chef) { this.group.remove(this.chef.object); this.chef = null; }
    this.plates.visible = false;
    this.targetRing.setVisible(false);
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    (this.game as any).swimming && ((this.game as any).swimming.swimming = false);
    this.game.player.teleport(new THREE.Vector3(CX, SEA + 0.2, CZ + 8));
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'underwater plate heist' });
      try { (this.game.wanted as any)?.addHeat?.(150); } catch { /* wanted not ready */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'underwater-plate-heist', text: `Heist banked - +${PAY.big} dollars` });
      this.game.hud.toast('HEIST BANKED', `+${PAY.big} dollars - the chef never saw a thing`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underwater-plate-heist', text: why || 'Out of time under the waves' });
      this.game.hud.toast('DIVE FAILED', why || 'Out of time under the waves');
    }
  }

  private updateChef(dt: number) {
    if (!this.chef) return;
    const p = this.game.player.position;
    const chase = Math.hypot(p.x - this.chefPos.x, p.z - this.chefPos.z) < 9;
    if (chase) this.chefTarget.set(p.x, this.fy, p.z);
    else {
      const t = TABLES[this.idx] ?? PASS;
      this.chefTarget.set(CX + t[0] + 2, this.fy, CZ + t[1] + 2);
    }
    const dx = this.chefTarget.x - this.chefPos.x, dz = this.chefTarget.z - this.chefPos.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.4) {
      const sp = (chase ? 3.1 : 2.1) * dt;
      this.chefPos.x += (dx / d) * Math.min(sp, d);
      this.chefPos.z += (dz / d) * Math.min(sp, d);
      this.chef.object.rotation.y = Math.atan2(dx, dz);
      if (this.chef.current !== 'walk') this.chef.play('walk', 0.15);
    } else if (this.chef.current !== 'idle') this.chef.play('idle', 0.15);
    this.chef.object.position.set(this.chefPos.x, this.fy, this.chefPos.z);
    this.chef.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= NEAR;
    this.group.visible = this.visible;
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      const nearSite = Math.hypot(p.x - CX, p.z - CZ) < 30;
      this.startRing.setVisible(this.openHours() && this.cooldown <= 0 && nearSite);
      if (nearSite) this.startRing.set(CX, SEA + 0.15, CZ, 3 + Math.sin(this.game.time * 2.4) * 0.3);
      this.setHud(!this.openHours() ? (nearSite ? 'PLATE HEIST - DIVE 10:00-19:00' : '')
        : this.cooldown > 0 ? (nearSite ? `PLATE HEIST - next dive in ${Math.ceil(this.cooldown)}s` : '')
        : nearSite ? 'PLATE HEIST - swim to the hatch, hold to dive' : '');
      if (this.visible && camDist < 150) this.game.frameBlips.push(this.blip);
      // Start ring sits just outside the Kelp Cellar entry radius (4.5 m) so
      // holding E here starts the heist instead of walking into dinner.
      const swimming = (this.game as any).swimming?.swimming === true;
      const dist = Math.hypot(p.x - CX, p.z - CZ);
      if (this.openHours() && this.cooldown <= 0 && !this.game.dead && !this.game.player.vehicle && swimming && dist > 4.6 && dist < 9.5 && interact?.offer && !this.kelpInside()) {
        interact.offer({
          id: 'underwater-plate-heist-start', x: CX, y: 0, z: CZ, r: 9.5, priority: 9, hold: 1,
          label: `Dive the plate heist - 4 plates, ${PAY.big} dollars`,
          act: () => this.startDive(),
        });
      }
      return;
    }
    // Active dive: the clock and air run even if the camera wanders off.
    this.timeLeft -= dt;
    this.air -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.air <= 0) { this.endRun(false, 'Air ran out - surface next time'); return; }
    if (this.game.dead) { this.endRun(false, 'You went down under the waves'); return; }
    // Manual seabed walk while frozen (same contract as the Kelp Cellar).
    const inp = this.game.input;
    if (inp.down('KeyA')) this.facing += 2.2 * dt;
    if (inp.down('KeyD')) this.facing -= 2.2 * dt;
    const fwd = (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0);
    if (fwd) {
      this.ix = THREE.MathUtils.clamp(this.ix + Math.sin(this.facing) * fwd * 2.6 * dt, CX - 7.2, CX + 7.2);
      this.iz = THREE.MathUtils.clamp(this.iz + Math.cos(this.facing) * fwd * 2.6 * dt, CZ - 4.2, CZ + 4.2);
    }
    this.game.player.body.setTranslation({ x: this.ix, y: this.fy + Player.HALF_H + Player.RADIUS, z: this.iz }, true);
    this.game.player.position.set(this.ix, this.fy, this.iz);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.facing = this.facing;
    if (this.visible) {
      this.updateChef(dt);
      if (this.catchCd <= 0 && Math.hypot(p.x - this.chefPos.x, p.z - this.chefPos.z) < CATCH_R) {
        this.timeLeft -= CATCH_S; this.catchCd = 5;
        this.game.hud.toast('CAUGHT BY THE CHEF', `-${CATCH_S} seconds - lose the chef`);
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, this.fy + 1, p.z) });
        if (this.timeLeft <= 0) { this.endRun(false, 'The chef caught you out of time'); return; }
      }
      const t = TABLES[this.idx];
      const tx = CX + t[0], tz = CZ + t[1];
      this.blip.x = tx; this.blip.z = tz;
      this.game.frameBlips.push(this.blip);
      this.targetRing.set(tx, this.fy + 0.06, tz, 1.6 + Math.sin(this.game.time * 5) * 0.25);
      this.targetRing.setVisible(true);
      this.startRing.setVisible(false);
      if (Math.hypot(this.ix - tx, this.iz - tz) < 2.2 && interact?.offer) {
        const i = this.idx;
        interact.offer({
          id: `plate-heist-${i}`, x: tx, y: this.fy + 1, z: tz, r: 2.2, priority: 8, hold: HOLD_S,
          label: `Lift chef plate ${i + 1} of 4 - +${PAY.petty} dollars${(this.game.wanted as any)?.level > 0 ? ' (+25% wanted)' : ''}`,
          act: () => this.liftPlate(i),
        });
      } else if (Math.hypot(this.ix - CX, this.iz - CZ) < 2.2 && interact?.offer) {
        interact.offer({
          id: 'plate-heist-surface', x: CX, y: this.fy + 1, z: CZ, r: 2.2, priority: 7, hold: 1,
          label: 'Surface at the hatch - refill breath (-10 seconds)',
          act: () => this.surface(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.ceil(Math.max(0, this.timeLeft) % 60);
      this.setHud(`PLATE ${this.idx + 1}/4   ${mins}:${String(secs).padStart(2, '0')} left   AIR ${Math.max(0, Math.ceil(this.air / 20))}/4 - hold to lift`);
    } else {
      this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') { this.phase = 'idle'; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); }
    if (this.chef) { this.group.remove(this.chef.object); this.chef = null; }
    this.startRing.remove(); this.targetRing.remove(); this.plates.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    this.hud?.remove();
    delete (this.game as any).underwaterPlateHeist;
  }
}
