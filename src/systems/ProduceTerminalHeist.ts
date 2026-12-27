/**
 * S1192 - Produce Terminal Heist: lift the crates, dodge the weighbridge.
 * At (-277, -533), north of the city (flat and free), 05:00-11:00. On foot at the weighbridge hut, start a
 * 4-minute heist: crack 4 blipped produce crates in order, holding 1.5 s
 * at each for PAY.petty (+25% while wanted). The weighbridge resets every
 * 25 s - a crate cracked mid-reset costs 10 s. A dock guard patrols the
 * yard: caught within 3 m costs 10 s and +50 heat. Finish pays PAY.heist.
 * The real ProduceTerminal lives at (-463, -533); this is its own
 * merged terminal + weighbridge kit at the anchor/show spot, so the
 * heist streams in independently.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -277, CZ = -533;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const CRATE_R = 4;
const START_R = 4.5;
const OPEN_H = 5, CLOSE_H = 11;
const RESET_CYCLE = 25;
const RESET_WINDOW = 4; // last 4 s of each cycle: bridge is resetting
const PENALTY_S = 10;
const GUARD_R = 3;
const GUARD_CD = 3;
const COOLDOWN = 20;
const START: readonly [number, number] = [CX, CZ + 16];
const BRIDGE: readonly [number, number] = [CX + 14, CZ + 4];

const CRATES: readonly (readonly [number, number])[] = [
  [CX - 23, CZ - 13], [CX + 23, CZ - 13], [CX - 23, CZ + 13], [CX + 23, CZ + 13],
];
const GUARD_WP: readonly (readonly [number, number])[] = [
  [CX - 27, CZ - 17], [CX + 27, CZ - 17], [CX + 27, CZ + 17], [CX - 27, CZ + 17],
];
const CRATE_COL = [0xd86a3a, 0x2fa84f, 0xe23b2e, 0x3ab8d6];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class ProduceTerminalHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private bridgeRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb400', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private crateMeshes: THREE.Mesh[] = [];
  private bridgeLight: THREE.Mesh | null = null;
  private bridgeMat: THREE.MeshStandardMaterial | null = null;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardCd = 0;
  private order: number[] = [0, 1, 2, 3];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private cooldown = 0;
  private terminalSeen = false;
  private pollT = 0;
  private disposed = false;
  private base = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-235, -464, 'the coal hatch'], [-175, -520, 'the laundry door'], [-175, -438, 'the ice cellar']], 120, 'fruit crates');
    (game as any).produceTerminalHeist = this;
    this.group.name = 'produce-terminal-heist';
    this.dynGroup.name = 'produce-terminal-heist-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CRATES[0][0], y: this.base + 0.1, z: CRATES[0][1], scale: 3, color: 0xffb400, owner: this.dynGroup, visible: false });
    this.bridgeRing = inst.add('ring', { x: BRIDGE[0], y: this.base + 0.26, z: BRIDGE[1], scale: 4, color: 0x3cdc5a, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      state: this.state, cracked: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), terminalSeen: this.terminalSeen,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private resetting() { return this.state === 'active' && ((this.elapsed % RESET_CYCLE) + RESET_CYCLE) % RESET_CYCLE >= RESET_CYCLE - RESET_WINDOW; }
  private resetIn() { return Math.ceil(RESET_CYCLE - (((this.elapsed % RESET_CYCLE) + RESET_CYCLE) % RESET_CYCLE)); }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base = this.game.city.heightAt(CX, CZ);
    // Worn grey-brown patch 30 x 20 m with an uneven edge; the rest is meadow.
    for (const [w, d, dx, dz, hex] of [[30, 20, 0, 0, 0x8a7d6a], [22, 14, -2, 1, 0x7d6f5e]] as const) {
      const shape = new THREE.Shape();
      const pts = 14;
      for (let i = 0; i <= pts; i++) {
        const a = (i / pts) * Math.PI * 2;
        const j = 1 + 0.09 * Math.sin(a * 3 + w) + 0.06 * Math.cos(a * 5 + d);
        const x = Math.cos(a) * (w / 2) * j, y = Math.sin(a) * (d / 2) * j;
        if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
      }
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2); geo.translate(CX + dx, b + 0.06, CZ + dz);
      this.geos.push(geo);
      const patch = new THREE.Mesh(geo, mats.std({ color: hex, roughness: 0.97 }));
      patch.receiveShadow = true; patch.castShadow = false;
      this.group.add(patch);
    }
    // Shed (north)
    const sx = CX - 10, sz = CZ - 16;
    parts.push(part(new THREE.BoxGeometry(12, 3.4, 0.16), sx, b + 1.7, sz + 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(4.2, 3.4, 0.16), sx - 3.9, b + 1.7, sz - 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(4.2, 3.4, 0.16), sx + 3.9, b + 1.7, sz - 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(0.16, 3.4, 8), sx - 6, b + 1.7, sz, 0, 0, 0, 0x6a5a44));
    parts.push(part(new THREE.BoxGeometry(0.16, 3.4, 8), sx + 6, b + 1.7, sz, 0, 0, 0, 0x6a5a44));
    parts.push(part(new THREE.BoxGeometry(12.8, 0.18, 8.8), sx, b + 3.55, sz, 0, 0, 0, 0x4a4038));
    parts.push(part(new THREE.BoxGeometry(1.6, 2.2, 0.1), sx, b + 1.1, sz - 3.92, 0, 0, 0, 0x3a2c18));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.8), sx, b + 0.55, sz + 1, 0, 0, 0, 0x5a4022));
    // Weighbridge platform + hut (east)
    parts.push(part(new THREE.BoxGeometry(7, 0.22, 11), BRIDGE[0], b + 0.11, BRIDGE[1], 0, 0, 0, 0x6a7076));
    parts.push(part(new THREE.BoxGeometry(1.8, 2.6, 1.4), BRIDGE[0] + 4.6, b + 1.3, BRIDGE[1], 0, 0, 0, 0x8a4a2a));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.12, 1.8), BRIDGE[0] + 4.6, b + 2.68, BRIDGE[1], 0, 0, 0, 0x4a4038));
    parts.push(part(new THREE.BoxGeometry(2.4, 1.0, 0.9), START[0], b + 0.5, START[1], 0, 0, 0, 0x5a4022));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.08, 1.1), START[0], b + 1.04, START[1], 0, 0, 0, 0x8a6a42));
    // Crate stacks + stalls
    for (const [x, z] of CRATES) {
      parts.push(part(new THREE.BoxGeometry(1.4, 0.7, 1.4), x - 2.2, b + 0.35, z, 0, 0.3, 0, 0xb07a3a));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.7, 1.4), x - 2.2, b + 1.05, z, 0, 0.1, 0, 0x8a5a2a));
      parts.push(part(new THREE.BoxGeometry(4.4, 0.12, 1.4), x, b + 0.95, z + 3.2, 0, 0, 0, 0x8a6a42));
      parts.push(part(new THREE.BoxGeometry(0.12, 2.3, 0.12), x - 2, b + 1.15, z + 2.7, 0, 0, 0, 0x5a4022));
      parts.push(part(new THREE.BoxGeometry(0.12, 2.3, 0.12), x + 2, b + 1.15, z + 2.7, 0, 0, 0, 0x5a4022));
      parts.push(part(new THREE.BoxGeometry(5, 0.08, 2.4), x, b + 2.35, z + 2.8, -0.18, 0, 0, 0xd8cfb8));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide }));
      mesh.name = 'produce-terminal-heist-kit';
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Pulsing weighbridge status light (own material, animated in update).
    this.bridgeMat = mats.unique({ color: 0x222222, emissive: 0x3cdc5a, emissiveIntensity: 1.2 });
    this.myMats.push(this.bridgeMat);
    const lg = new THREE.BoxGeometry(0.7, 0.7, 0.7);
    this.geos.push(lg);
    this.bridgeLight = new THREE.Mesh(lg, this.bridgeMat);
    this.bridgeLight.position.set(BRIDGE[0] + 4.6, b + 3.1, BRIDGE[1]);
    this.bridgeLight.castShadow = false;
    this.group.add(this.bridgeLight);
  }

  private buildCrates() {
    for (let i = 0; i < CRATES.length; i++) {
      const geo = new THREE.BoxGeometry(1.5, 1.0, 1.5);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: CRATE_COL[i], roughness: 0.85 }));
      m.position.set(CRATES[i][0], this.base + 0.56, CRATES[i][1]);
      m.rotation.y = i * 0.35;
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.crateMeshes.push(m);
      const lidGeo = new THREE.BoxGeometry(1.6, 0.18, 1.6);
      this.geos.push(lidGeo);
      const lid = new THREE.Mesh(lidGeo, mats.std({ color: 0x4a3420, roughness: 0.8 }));
      lid.position.y = 0.55; lid.castShadow = false;
      m.add(lid);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TERMINAL CLOSED', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.elapsed = 0; this.guardCd = 0; this.guardWp = 0;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t; }
    this.crateMeshes.forEach((m) => { m.visible = true; });
    this.dynGroup.visible = true;
    this.markCrate();
    this.spawnGuard();
    this.game.bus.emit('crime', { kind: 'produce-terminal-heist', heat: 30, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'produce-terminal-heist', text: 'Crack 4 produce crates in 4 minutes - dodge the weighbridge reset, then get away' });
    this.game.hud.toast('HEIST LIVE', 'Crack 4 crates in order, then get away - mind the weighbridge reset');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markCrate() {
    const [x, z] = CRATES[this.order[this.idx]];
    this.ring.set(x, this.base + 0.1, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.63));
      m.object.position.set(GUARD_WP[0][0], this.base + 0.06, GUARD_WP[0][1]);
      m.whenReady.then(() => { if (!this.disposed && this.guard === m) m.play('idle', 0); }).catch(() => {});
      this.dynGroup.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private crack() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.crateMeshes[this.order[this.idx]].visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'produce crate seal cracked' });
    this.game.hud.toast(`CRATE ${this.idx}/4 CRACKED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.resetting()) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      this.game.hud.toast('WEIGHBRIDGE RESET!', `Cracked mid-reset - -${PENALTY_S} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) { this.finish(false, 'Reset penalty ate the clock'); return; }
    }
    if (this.idx >= CRATES.length) {
      if (!this.getaway.on) {
        this.clearRun();
        this.bridgeRing.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
      }
    } else this.markCrate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'produce terminal heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'produce-terminal-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 crates - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'produce-terminal-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.crateMeshes.forEach((m) => { m.visible = false; });
    this.ring.setVisible(false);
    if (this.guard) { this.dynGroup.remove(this.guard.object); this.guard = null; }
  }

  private updateGuard(dt: number, camNear: boolean) {
    const g = this.guard;
    if (!g) return;
    if (this.guardCd > 0) this.guardCd -= dt;
    const [tx, tz] = GUARD_WP[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WP.length; }
    else {
      const speed = 2.2;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      if (camNear) { try { g.play('walk', 0); } catch { /* clip loading */ } }
    }
    if (camNear) { try { g.update(dt); } catch { /* model not ready */ } }
    if (this.guardCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < GUARD_R) {
      this.guardCd = GUARD_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('GUARD SPOTTED YOU', `-${PENALTY_S} seconds, +50 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false, 'Guard caught you with no time left');
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    this.pollT -= dt;
    if (this.pollT <= 0) { this.pollT = 1; this.terminalSeen = !!(this.game as any).produceTerminal; }
    const p = this.game.player?.position;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR;
    this.group.visible = camNear;
    this.bridgeRing.setVisible(camNear && this.hoursOpen());
    if (this.bridgeMat && camNear) {
      const hot = this.state === 'active' && this.resetting();
      this.bridgeMat.emissive.setHex(hot ? 0xff3333 : 0x3cdc5a);
      this.bridgeMat.emissiveIntensity = hot ? 2.2 + Math.sin(this.game.time * 10) * 0.8 : 1.1;
      this.bridgeRing.setColor(hot ? 0xff3333 : 0x3cdc5a);
    }
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.elapsed += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      const [cx, cz] = CRATES[this.order[this.idx]];
      const wanted = this.game.wanted.level > 0;
      this.setHud(this.resetting()
        ? `CRATE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - WEIGHBRIDGE RESET - wait!`
        : `CRATE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - reset in ${this.resetIn()}s${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = cx; this.blip.z = cz;
      this.game.frameBlips.push(this.blip);
      if (camNear) {
        this.updateGuard(dt, Math.hypot(cam.x - CX, cam.z - CZ) < 120);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - cx, p.z - cz) < CRATE_R) {
          inter.offer({
            id: 'produce-heist-crate', x: cx, y: 1, z: cz, r: CRATE_R, priority: 8, hold: HOLD_S,
            label: `Hold to crack crate seal ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.resetting() ? ' (RESET - wait!)' : ''}`,
            act: () => this.crack(),
          });
        }
      }
      return;
    }
    if (!camNear) { this.setHud(''); return; }
    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `HEIST RESTING - ${Math.ceil(this.cooldown)}s` : `PRODUCE HEIST - 4 crates, bank ${PAY.heist} dollars`)
      : `PRODUCE HEISTS ${OPEN_H}:00-${CLOSE_H}:00`);
    if (this.game.player.vehicle || this.cooldown > 0) return;
    this.blip.x = START[0]; this.blip.z = START[1];
    this.game.frameBlips.push(this.blip);
    const inter = (this.game as any).interact;
    if (inter && Math.hypot(p.x - START[0], p.z - START[1]) < START_R) {
      inter.offer({
        id: 'produce-heist-start', x: START[0], y: 1, z: START[1], r: START_R, priority: 6,
        label: this.hoursOpen() ? `Start produce heist - 4 crates, bank ${PAY.heist} dollars` : `Heists ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove(); this.bridgeRing.remove();
    this.hud?.remove();
    delete (this.game as any).produceTerminalHeist;
  }
}
