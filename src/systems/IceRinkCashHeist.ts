import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = 287, CZ = -41;
const FY = 0.21;
const NEAR = 300;
const RUN_S = 240;
const CHIP_S = 1.5;
const ICE = { x0: -12, x1: 12, z0: -5, z1: 7 };
const DOOR = { x: CX, z: CZ + 12 }; // safe + sign outside the south wall (287, -29); seams stay on the rink
const SEAMS: { u: number; v: number }[] = [
  { u: -9, v: -3.5 }, { u: -3, v: 4.5 }, { u: 4, v: -3.5 }, { u: 9, v: 4.5 },
];
const WAYPOINTS: { u: number; v: number }[] = [
  { u: -10, v: -3.5 }, { u: 10, v: -3.5 }, { u: 10, v: 5.5 }, { u: -10, v: 5.5 },
];

function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = (g.getAttribute('position')?.count ?? 0);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class IceRinkCashHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // seam lines: visible only while running
  private ring: InstHandle;
  private seamMarks: InstHandle[] = [];
  private zamboni: THREE.Mesh | null = null;
  private zamboniGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private idx = 0;
  private timeLeft = 0;
  private hitCd = 0;
  private wp = 0;
  private zx = CX - 10; private zz = CZ - 3.5;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[218, -93, 'the coal hatch'], [136, -93, 'the laundry door']], 90, 'cash boxes');
    (game as any).iceRinkCashHeist = this;
    this.group.name = 'ice-rink-cash-heist';
    this.runGroup.name = 'ice-rink-cash-heist-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.runGroup);
    this.buildSafeAndSign();
    this.ring = inst.add('ring', { x: DOOR.x, y: FY + 0.04, z: DOOR.z, scale: 2, color: 0xffd23f, owner: this.group });
    for (const s of SEAMS) {
      const h = inst.add('disc', { x: CX + s.u, y: FY + 0.03, z: CZ + s.v, scale: 1.1, color: 0x888888, owner: this.group, visible: false });
      this.seamMarks.push(h);
    }
    this.buildProps();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'Busted - you went down'); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private buildSafeAndSign() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.3, 1.5, 1.0).translate(DOOR.x - 1.6, 0.75, DOOR.z);
    parts.push(tint(body.toNonIndexed(), 0x3a4149));
    const door = new THREE.BoxGeometry(0.95, 1.1, 0.08).translate(DOOR.x - 1.6, 0.75, DOOR.z + 0.54);
    parts.push(tint(door.toNonIndexed(), 0x5a6672));
    const dial = new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12).rotateX(Math.PI / 2).translate(DOOR.x - 1.6, 0.95, DOOR.z + 0.62);
    parts.push(tint(dial.toNonIndexed(), 0xc9a227));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.7 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: DOOR.x + 1.6, z: DOOR.z, rotY: Math.PI, text: 'ICE\nRINK', color: 0x8ec8e8 });
  }

  private buildProps() {
    const parts: THREE.BufferGeometry[] = [];
    // One merged sheet overlay: seam plates + centre gold crack, vertex-coloured.
    for (const s of SEAMS) {
      const plate = new THREE.BoxGeometry(2.2, 0.02, 1.1).translate(CX + s.u, FY + 0.015, CZ + s.v);
      parts.push(tint(plate.toNonIndexed(), 0xd9a83a));
      const crack = new THREE.BoxGeometry(2.4, 0.012, 0.12).translate(CX + s.u, FY + 0.03, CZ + s.v);
      parts.push(tint(crack.toNonIndexed(), 0xfff2b0));
    }
    const centre = new THREE.BoxGeometry(24, 0.012, 0.3).translate(CX, FY + 0.012, CZ + 1);
    parts.push(tint(centre.toNonIndexed(), 0x35e0e8));
    const sheet = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (sheet) {
      const mesh = new THREE.Mesh(sheet, mats.std({ vertexColors: true, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.85 }));
      mesh.name = 'ice-rink-heist-sheet';
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // One merged Zamboni chaser (kinematic marker-style chaser: a physics body
    // inside the boards would sink/roll, so it sweeps the sheet as a mesh).
    const z: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2.4, 0.55, 1.3).translate(0, 0.55, 0);
    z.push(tint(body.toNonIndexed(), 0xe8eef4));
    const cab = new THREE.BoxGeometry(1.1, 0.8, 1.2).translate(0.55, 1.15, 0);
    z.push(tint(cab.toNonIndexed(), 0x2c5a7a));
    const roof = new THREE.BoxGeometry(1.3, 0.1, 1.4).translate(0.55, 1.6, 0);
    z.push(tint(roof.toNonIndexed(), 0xd93a3a));
    const brush = new THREE.BoxGeometry(0.5, 0.45, 1.5).translate(-1.35, 0.35, 0);
    z.push(tint(brush.toNonIndexed(), 0xe86a1a));
    const blade = new THREE.BoxGeometry(0.12, 0.12, 1.7).translate(-1.55, 0.08, 0);
    z.push(tint(blade.toNonIndexed(), 0x9fb8c8));
    const beacon = new THREE.SphereGeometry(0.14, 10, 8).translate(0.55, 1.78, 0);
    z.push(tint(beacon.toNonIndexed(), 0xff4444));
    const geo = mergeGeometries(z, false);
    z.forEach((g) => g.dispose());
    if (geo) {
      this.zamboniGeo = geo;
      this.zamboni = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
      this.zamboni.name = 'ice-rink-zamboni';
      this.zamboni.castShadow = false;
      this.zamboni.visible = false;
      this.zamboni.userData.noBatch = true;
      this.group.add(this.zamboni);
    }
  }

  private start() {
    if (this.running) return;
    if (!this.inHours()) { this.game.hud.toast('ICE RINK HEIST', 'Only 20:00-02:00 - the rink closes its doors'); return; }
    // The real rink (RoomIceRink) owns the sheet; if it is streamed out, the
    // merged sheet above still gives a playable ice surface to chip.
    void this.game.feature('RoomIceRink');
    this.running = true;
    this.runGroup.visible = true;
    this.idx = 0;
    this.timeLeft = RUN_S;
    this.hitCd = 0;
    this.wp = 0;
    this.zx = CX + WAYPOINTS[0].u; this.zz = CZ + WAYPOINTS[0].v;
    for (const h of this.seamMarks) { h.setVisible(true); h.setColor(0xffd23f); }
    if (this.zamboni) this.zamboni.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-rink-cash-heist', text: 'Chip 4 cash seams off the ice, then get away' });
    this.game.bus.emit('crime', { kind: 'ice-rink-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.hud.toast('ICE RINK HEIST', `4 seams, ${RUN_S} s, then get away - hold to chip, dodge the Zamboni`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private chip(i: number) {
    if (!this.running || i !== this.idx || this.disposed) return;
    const s = SEAMS[i];
    const p = this.game.player.position;
    if (this.game.player.vehicle || (p.x - (CX + s.u)) ** 2 + (p.z - (CZ + s.v)) ** 2 > 12.25) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'ice rink cash seam' });
    this.seamMarks[i].setColor(0x3ad96a);
    this.game.hud.toast(`SEAM ${i + 1} CHIPPED`, `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''}`);
    this.game.shake += 0.008;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.idx++;
    if (this.idx >= SEAMS.length) { if (!this.getaway.on) { if (this.zamboni) this.zamboni.visible = false; this.runGroup.visible = false; for (const h of this.seamMarks) h.setVisible(false); this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.end(true, ''), () => this.end(false, 'The getaway failed')); } return; }
  }

  private end(ok: boolean, why: string) {
    if (!this.running) return;
    this.getaway.stop();
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ice-rink-cash-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'ice rink heist' });
      this.game.hud.toast('ICE HEIST BANKED', `All 4 seams chipped - +${PAY.score} dollars score payout`);
    } else {
      this.game.hud.toast('ICE HEIST FAILED', why || 'Heist over');
    }
    if (this.zamboni) this.zamboni.visible = false;
    this.runGroup.visible = false;
    for (const h of this.seamMarks) h.setVisible(false);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running || this.getaway.on; }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = near && this.running;
    if (!near) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const p = this.game.player.position;

    if (!this.running) {
      for (const h of this.seamMarks) h.setVisible(false);
      if (onFoot && this.inHours() && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 <= 20.25) {
        (this.game as any).interact?.offer({
          id: 'ice-rink-heist-start', x: DOOR.x, y: 1, z: DOOR.z, r: 4.5, priority: 8,
          label: `Start Ice Rink Cash Heist - 4 seams in ${RUN_S} s, then get away`,
          act: () => this.start(),
        });
      }
      this.ring.set(DOOR.x, 0.06, DOOR.z, 2 + Math.sin(this.game.time * 2) * 0.15);
      this.ring.setColor(this.inHours() ? 0xffd23f : 0x888888);
      this.ring.setVisible(true);
      this.setHud(this.inHours() ? '' : 'ICE RINK HEIST - 20:00-02:00 only');
      return;
    }

    this.timeLeft -= dt;
    this.hitCd -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time up - the seams froze over'); return; }
    if (this.game.dead) { this.end(false, 'Busted - you went down'); return; }

    const cur = SEAMS[this.idx];
    if (cur) {
      const sx = CX + cur.u, sz = CZ + cur.v;
      this.blip.x = sx; this.blip.z = sz;
      this.game.frameBlips.push(this.blip);
      this.ring.set(sx, FY + 0.04, sz, 1.6 + Math.sin(this.game.time * 4) * 0.15);
      this.ring.setColor(0xffd23f);
      this.ring.setVisible(true);
      if (onFoot) {
        (this.game as any).interact?.offer({
          id: 'ice-rink-heist-chip', x: sx, y: 1, z: sz, r: 3.5, priority: 9, hold: CHIP_S,
          label: `Chip cash seam ${this.idx + 1}/4 - +${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (wanted +25%)' : ''}`,
          act: () => this.chip(this.idx),
        });
      }
    }

    // Zamboni sweep: straight legs around the sheet, facing travel direction.
    const target = WAYPOINTS[this.wp];
    const tx = CX + target.u, tz = CZ + target.v;
    const dx = tx - this.zx, dz = tz - this.zz;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.4) {
      this.wp = (this.wp + 1) % WAYPOINTS.length;
    } else {
      const step = Math.min(dist, 4.2 * dt);
      const px = this.zx, pz = this.zz;
      this.zx += (dx / dist) * step;
      this.zz += (dz / dist) * step;
      if (this.zamboni) {
        this.zamboni.position.set(this.zx, FY, this.zz);
        this.zamboni.rotation.y = Math.atan2(this.zx - px, this.zz - pz) + Math.PI / 2;
      }
    }
    if (this.zamboni) this.zamboni.position.y = FY + Math.abs(Math.sin(this.game.time * 6)) * 0.02;
    // Touch within 3 m costs 10 s.
    if (this.hitCd <= 0 && (p.x - this.zx) ** 2 + (p.z - this.zz) ** 2 <= 9) {
      this.hitCd = 2;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.shake += 0.02;
      this.game.hud.toast('ZAMBONI HIT!', '-10 s - skate clear of the blade!');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      if (this.timeLeft <= 0) { this.end(false, 'Squashed by the Zamboni - time up'); return; }
    }

    const left = Math.ceil(this.timeLeft);
    this.setHud(`ICE HEIST ${this.idx + 1}/4 SEAMS - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left - dodge the Zamboni`);
  }

  debug(): Record<string, unknown> {
    return {
      active: this.running,
      visible: this.group.visible,
      seams: this.idx,
      timeLeft: Math.round(this.timeLeft),
      inHours: this.inHours(),
      zamboni: !!this.zamboni?.visible,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.runGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.zamboniGeo = null;
    this.ring.remove();
    for (const h of this.seamMarks) h.remove();
    this.seamMarks.length = 0;
    this.hud?.remove();
    delete (this.game as any).iceRinkCashHeist;
  }
}
