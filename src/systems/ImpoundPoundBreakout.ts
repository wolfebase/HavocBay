import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';

const CX = -380, CZ = -640; // relocated S3178 off the produce terminal (-463, -533); checked `node tools/near.mjs -380 -640 60`: free
const GATE_X = -380, GATE_Z = CZ - 19; // gate in the north yard fence
const FAR = 350;
const DURATION = 240;
const HOTWIRE_S = 2;
const SWEEP_PERIOD = 20, SWEEP_ON = 6;
const OPEN_H = 9, CLOSE_H = 21;

interface Slot { x: number; z: number; yaw: number; kind: string; color: number; done: boolean }

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class ImpoundPoundBreakout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [-377, 3, -676, -380, 2, -640];
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;
  private index = 0;
  private sweepT = 0;
  private sweepPenalised = false;
  private guardCd = 0;
  private best = 0;
  private slots: Slot[] = [];
  private shells: THREE.Mesh[] = [];
  private cars: Vehicle[] = [];
  private rings: InstHandle[] = [];
  private beam: InstHandle;
  private gateRing: InstHandle;
  private blip: Blip = { x: GATE_X, z: GATE_Z, color: '#ffd23f', size: 10 };
  private guard: CharacterModel | null = null;
  private guardPos = new THREE.Vector3(CX - 18, 0, CZ - 16);
  private guardWp = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private belt: BeltGround | null = null;

  constructor(private game: Game) {
    (game as any).impoundPoundBreakout = this;
    this.group.name = 'impound-pound-breakout';
    game.gfx.scene.add(this.group);
    this.load();
    const kinds = ['sedan', 'suv', 'muscle', 'van'].filter((k) => k in VEHICLE_SPECS);
    const defs: [number, number, number, number][] = [
      [-397, -654, 0, 0x2a6fd8], [-389, -654, 0, 0xd8452a],
      [-397, -626, 0, 0x3da35a], [-389, -626, 0, 0xd8b42a],
    ];
    for (let i = 0; i < 4; i++) {
      const d = defs[i];
      this.slots.push({ x: d[0], z: d[1], yaw: d[2], kind: kinds[i % Math.max(1, kinds.length)] || 'sedan', color: d[3], done: false });
      this.rings.push(inst.add('ring', { x: d[0], y: 0.06, z: d[1], scale: 3.4, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.buildYard();
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ - 19, sx: 3, sy: 7, sz: 3, color: 0x88ccff, owner: this.group, visible: false });
    this.gateRing = inst.add('ring', { x: GATE_X, y: 0.06, z: GATE_Z, scale: 4.5, color: 0xffd23f, owner: this.group, visible: false });
    try {
      const g = new CharacterModel(MODELS.man);
      g.applyLook(randomLook('police', false, () => 0.42));
      g.object.position.copy(this.guardPos);
      g.object.visible = false;
      g.whenReady.then(() => g.play('idle', 0)).catch(() => {});
      this.group.add(g.object);
      this.guard = g;
    } catch { this.guard = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('WIPED OUT'); });
    this.belt = new BeltGround(game.gfx.scene, { name: 'IMPOUND', x0: -407, x1: -353, z0: -665, z1: -616, gate: ['n', -380], path: [[-380, -715]], floor: 'gravel', edge: 'fence', trees: [[-411, -663], [-349, -663], [-411, -618], [-349, -618]], tree: 'round', people: [[-382, -664, 0.1], [-381, -663, -2.4], [-375, -664, -0.2], [-385, -663, 1.7]] });
    this.buildMeter();
  }

  private buildMeter() {
    const x = -373, z = -662;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    add(new THREE.CylinderGeometry(0.32, 0.38, 0.18, 12), x, gy + 0.09, z, 0x4b5563);
    add(new THREE.CylinderGeometry(0.09, 0.11, 2, 10), x, gy + 1.09, z, 0x8a8d90);
    add(new THREE.CylinderGeometry(0.32, 0.32, 0.18, 16), x, gy + 2.18, z, 0x2c3134);
    add(new THREE.SphereGeometry(0.34, 16, 12).scale(1, 1.1, 0.7), x, gy + 2.4, z, 0xd8b42a);
    const dial = new THREE.CylinderGeometry(0.2, 0.2, 0.05, 18); dial.rotateX(Math.PI / 2); add(dial, x, gy + 2.45, z - 0.23, 0xf4f1e6); // looks north, to the entrance
    add(new THREE.BoxGeometry(0.03, 0.17, 0.03), x, gy + 2.5, z - 0.27, 0xb3402e);
    const arm = new THREE.CylinderGeometry(0.06, 0.07, 1.5, 10); arm.rotateZ(-1.2); add(arm, x + 0.8, gy + 1.95, z, 0x7a828c); // the long arm
    add(new THREE.SphereGeometry(0.09, 10, 8), x + 1.5, gy + 2.22, z, 0x7a828c);
    const palm = new THREE.SphereGeometry(0.17, 12, 8).scale(1, 0.45, 0.9); add(palm, x + 1.66, gy + 2.28, z, 0x9aa0a6);
    for (const dz of [-0.1, 0, 0.1]) { const fin = new THREE.CylinderGeometry(0.03, 0.03, 0.24, 8); fin.rotateZ(-0.6); add(fin, x + 1.86, gy + 2.36, z + dz, 0x9aa0a6); }
    const ticket = new THREE.BoxGeometry(0.3, 0.44, 0.02); ticket.rotateZ(-0.15); add(ticket, x + 1.78, gy + 2.6, z, 0xf4f1e6);
    add(new THREE.BoxGeometry(0.2, 0.05, 0.03), x + 1.8, gy + 2.7, z, 0x2a6fd8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      m.name = 'impound-parking-meter'; m.userData.noBatch = true;
      this.group.add(m);
    }
  }

  private buildYard() {
    const parts: THREE.BufferGeometry[] = [];
    const fence = (x: number, z: number, w: number, d: number, rotY: number) => {
      const g = new THREE.BoxGeometry(w, 2.2, d).toNonIndexed();
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(rotY));
      g.translate(x, 1.1, z);
      parts.push(tinted(g, 0x6b7280));
    };
    fence(CX, CZ - 19, 44, 0.4, 0);
    fence(CX, CZ + 19, 44, 0.4, 0);
    fence(CX - 22, CZ, 0.4, 38, 0);
    fence(CX + 22, CZ, 0.4, 38, 0);
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(0.35, 3.4, 0.35).toNonIndexed();
      g.translate(CX - 20 + i * 8, 1.7, CZ - 19);
      parts.push(tinted(g, 0x4b5563));
    }
    const tower = new THREE.BoxGeometry(1.2, 6, 1.2).toNonIndexed();
    tower.translate(CX, 3, CZ - 19); parts.push(tinted(tower, 0x334155));
    const head = new THREE.BoxGeometry(2, 1, 2).toNonIndexed();
    head.translate(CX, 6.4, CZ - 19); parts.push(tinted(head, 0x111827));
    const sign = new THREE.BoxGeometry(10, 1.6, 0.3).toNonIndexed();
    sign.translate(GATE_X, 3.2, GATE_Z + 3); parts.push(tinted(sign, 0xd8452a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const s of this.slots) {
      const p: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(2.1, 0.7, 4.6).toNonIndexed(); body.translate(s.x, 0.55, s.z); p.push(tinted(body, s.color));
      const cab = new THREE.BoxGeometry(1.9, 0.6, 2.2).toNonIndexed(); cab.translate(s.x, 1.15, s.z); p.push(tinted(cab, 0x1e293b));
      const g2 = mergeGeometries(p, false); p.forEach((x) => x.dispose());
      if (!g2) continue;
      const m = new THREE.Mesh(g2, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m); this.shells.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wantedLevel(): number { try { return (this.game as any).wanted?.level ?? 0; } catch { return 0; } }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true; this.left = DURATION; this.index = 0;
    this.sweepT = 0; this.sweepPenalised = false; this.guardCd = 0;
    for (const s of this.slots) s.done = false;
    this.cars.length = 0;
    if (typeof this.game.spawnVehicle === 'function' && Array.isArray((this.game as any).vehicles)) {
      for (let i = 0; i < this.slots.length; i++) {
        try {
          const v = this.game.spawnVehicle(this.slots[i].kind, new THREE.Vector3(this.slots[i].x, 0.9, this.slots[i].z), this.slots[i].yaw, this.slots[i].color);
          v.input.handbrake = true;
          this.cars.push(v);
          if (this.shells[i]) this.shells[i].visible = false;
        } catch { /* shell stays */ }
      }
    }
    if (this.guard) { this.guard.object.visible = true; this.guardPos.set(CX - 18, 0, CZ - 16); this.guard.object.position.copy(this.guardPos); try { this.guard.play('walk', 0.1); } catch {} }
    this.game.bus.emit('mission', { kind: 'start', id: 'impound-pound-breakout', text: 'Hotwire 4 impounded cars' });
    this.game.hud.toast('BREAKOUT START', 'Hotwire 4 cars before the clock dies');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(GATE_X, 1, GATE_Z) });
  }

  private hotwire(i: number) {
    if (!this.active || this.disposed || i !== this.index || this.slots[i].done) return;
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.slots[i].done = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'impound hotwire' });
    this.game.hud.toast('HOTWIRED', `+${pay} dollars${wanted ? ' - wanted bonus' : ''}`);
    this.rings[i].setColor(0x3cdc5a);
    const idx = i + 1;
    if (idx >= this.slots.length) this.finish();
    else { this.index = idx; this.rings[idx].setColor(0xffd23f); }
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'impound pound breakout' });
    try { this.game.wanted?.addHeat?.(100); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'impound-pound-breakout' });
    this.game.hud.toast('POUND CLEARED', `+${PAY.big} dollars - the yard is awake`);
    if (!this.best || this.left > this.best) { this.best = this.left; this.save(); }
    this.stopRun();
  }

  private fail(why: string) {
    if (!this.active) return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'impound-pound-breakout' });
    this.game.hud.toast('BREAKOUT FAILED', why);
    this.stopRun();
  }

  private penalise(sec: number, why: string) {
    if (!this.active) return;
    this.left = Math.max(0, this.left - sec);
    this.game.hud.toast('CAUGHT ON CAMERA', `${why} -10 seconds`);
    if (this.left <= 0) this.fail('OUT OF TIME');
  }

  private stopRun() {
    this.active = false;
    for (const c of this.cars) { try { if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c); } catch {} }
    this.cars.length = 0;
    for (const m of this.shells) m.visible = true;
    if (this.guard) { this.guard.object.visible = false; try { this.guard.play('idle', 0.1); } catch {} }
    this.beam.setVisible(false);
    this.setHud('');
  }

  private guardWaypoints(): [number, number][] {
    return [[CX - 18, CZ - 16], [CX + 18, CZ - 16], [CX + 18, CZ + 16], [CX - 18, CZ + 16]];
  }

  private updateGuard(dt: number) {
    if (!this.guard) return;
    const wps = this.guardWaypoints();
    const wp = wps[this.guardWp % wps.length];
    const dx = wp[0] - this.guardPos.x, dz = wp[1] - this.guardPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp++; return; }
    const sp = 2.4;
    this.guardPos.x += (dx / dist) * sp * dt;
    this.guardPos.z += (dz / dist) * sp * dt;
    this.guard.object.position.copy(this.guardPos);
    this.guard.object.rotation.y = Math.atan2(dx, dz);
    try { this.guard.update(dt); } catch {}
    const p = this.game.player.position;
    if (!this.game.player.vehicle && this.guardCd <= 0 && Math.hypot(p.x - this.guardPos.x, p.z - this.guardPos.z) < 3) {
      this.guardCd = 3;
      this.penalise(10, 'Guard spotted you');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-impound-breakout') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private save() { try { localStorage.setItem('havocbay-impound-breakout', JSON.stringify({ best: this.best })); } catch {} }

  busy(): boolean { return this.active; }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();

    if (!this.active) {
      this.gateRing.setVisible(open && onFoot && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 100);
      this.beam.setVisible(false);
      for (const r of this.rings) r.setVisible(false);
      if (onFoot && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'impound-breakout-start', x: GATE_X, y: 1, z: GATE_Z, r: 5, priority: 4,
          label: open ? `Break out of the pound - 4 cars, ${DURATION}s` : `Impound closed - opens ${String(OPEN_H).padStart(2, '0')}:00`,
          act: () => { if (open) this.start(); else this.game.hud.toast('POUND CLOSED', `Open ${String(OPEN_H).padStart(2, '0')}:00-${String(CLOSE_H).padStart(2, '0')}:00`); },
        });
      }
      this.setHud(open ? '' : 'Impound pound: closed - open 09:00-21:00');
      if (open) { this.blip.x = GATE_X; this.blip.z = GATE_Z; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      return;
    }

    this.left -= dt;
    this.guardCd = Math.max(0, this.guardCd - dt);
    if (this.left <= 0) { this.left = 0; this.fail('OUT OF TIME'); return; }

    const target = this.slots[this.index];
    const nearest = (() => { try { return this.game.nearestVehicle?.(6) ?? null; } catch { return null; } })();
    const nearTarget = (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 16 || (nearest && this.cars.includes(nearest));
    if (onFoot && nearTarget) {
      (this.game as any).interact?.offer({
        id: `impound-hotwire-${this.index}`, x: target.x, y: 1, z: target.z, r: 4, priority: 6, hold: HOTWIRE_S,
        label: `Hotwire car ${this.index + 1}/4 - hold to work - +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.hotwire(this.index),
      });
    }
    this.rings.forEach((r, i) => { r.setVisible(!this.slots[i].done); if (!this.slots[i].done) r.set(target.x === this.slots[i].x ? this.slots[i].x : this.slots[i].x, 0.06, this.slots[i].z, 3.4); });
    this.gateRing.setVisible(false);

    this.sweepT += dt;
    const sweeping = (this.sweepT % SWEEP_PERIOD) < SWEEP_ON;
    if (sweeping && !this.sweepPenalised && onFoot && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 36) {
      this.sweepPenalised = true;
      this.penalise(10, 'Camera caught the hotwire');
      if (!this.active) return;
    }
    if (!sweeping && this.sweepT >= SWEEP_PERIOD) { this.sweepT %= SWEEP_PERIOD; this.sweepPenalised = false; }
    if (sweeping) {
      const phase = (this.sweepT % SWEEP_PERIOD) / SWEEP_ON;
      const ang = -Math.PI / 2 + phase * Math.PI;
      this.beam.set(CX + Math.cos(ang) * 14, 0, CZ - 19 + Math.sin(ang) * 14, 3.2);
      this.beam.setColor(0xff4444);
      this.beam.setVisible(true);
    } else {
      this.beam.set(CX, 0, CZ - 19, 2);
      this.beam.setColor(0x88ccff);
      this.beam.setVisible(true);
    }

    this.updateGuard(dt);
    this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#ff4444'; this.game.frameBlips.push(this.blip);
    this.setHud(`BREAKOUT ${this.index + 1}/4 - ${Math.ceil(this.left)}s - ${sweeping ? 'CAMERA SWEEP!' : 'camera idle'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, left: Math.ceil(this.left), open: this.open(), best: this.best };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.stopRun();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const r of this.rings) r.remove();
    this.beam.remove(); this.gateRing.remove();
    this.hud?.remove();
    delete (this.game as any).impoundPoundBreakout;
  }
}
