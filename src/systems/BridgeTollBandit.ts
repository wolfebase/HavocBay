import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { BRIDGE } from '../world/IslandLayout';
import { los } from '../ai/Cover';

/**
 * S883/S2632 - Bridge Toll Bandit. Night (22:00-04:00) at the south toll plaza
 * just before the Fortuna Bridge, on the pavement at (-398, 476): rob the 3 booths in any
 * order. Each booth's sight cone sweeps the plaza; rob behind it (outside the
 * cone) for double, rob inside it and that booth alarms - the patrol rolls
 * early. The far exit blip only opens once the last booth is cleared, then
 * bank PAY.big and +200 heat on the getaway, or lose when the patrol hits.
 */
// Plaza on the pavement 12 m east of the x=-410 approach and 16 m north of the z=492 street.
// Booths run along z (not x) so no booth, post or barrier comes within 8 m of either street line.
const PLAZA_X = BRIDGE.x + 12; // -398
const PLAZA_Z = 476;
const BOOTHS: readonly (readonly [number, number])[] = [
  [PLAZA_X, PLAZA_Z - 6], [PLAZA_X, PLAZA_Z], [PLAZA_X, PLAZA_Z + 6],
];
const EXIT = { x: BRIDGE.x, z: BRIDGE.junction }; // 1752, island end of the deck
const ROB_TIME = 240;
const CHASE_TIME = 120;
const HOLD_S = 1.5;
const FAR_M = 400;
const VIEW = 13, HALF = 0.55; // sight length (m) and half-angle (rad), G4 stealth

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

type Phase = 'idle' | 'robbing' | 'chase' | 'done';

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BridgeTollBandit implements System {
  static anchor = { x: PLAZA_X, z: PLAZA_Z, r: 80 };

  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private cones: InstHandle[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private phase: Phase = 'idle';
  private robbed = [false, false, false];
  private cleared = 0;
  private yaws = [0, 0, 0];
  private seen = [false, false, false];
  private seeT = 0;
  private robT = 0;
  private chaseT = 0;
  private patrol: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: EXIT.x, z: EXIT.z, color: '#ff5a3c', size: 10 };
  private disposed = false;
  private wasOpen = false;

  constructor(private game: Game) {
    (game as any).bridgeTollBandit = this;
    this.group.name = 'bridge-toll-bandit';
    this.game.gfx.scene.add(this.group);
    this.buildPlaza();
    if (!inst.hasKind('toll-sight')) {
      // Wedge fan from the booth, centred on +z (yaw 0); instanced once, shared.
      inst.defineKind('toll-sight', new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2),
        mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }), 4);
    }
    for (let i = 0; i < 3; i++) {
      this.rings.push(inst.add('ring', { x: BOOTHS[i][0], y: 0.08, z: BOOTHS[i][1], scale: 2.3, color: 0xffd23f, owner: this.group }));
      this.cones.push(inst.add('toll-sight', { x: BOOTHS[i][0], y: 0.09, z: BOOTHS[i][1], color: 0x66ff99, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildPlaza() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    // canopy over the three booths (along z): underside at 8 m, posts 2.2 m either side of the booth line
    box(PLAZA_X, 8.2, PLAZA_Z, 5, 0.35, 14, 0x2e3a44);
    for (const dz of [-6, 6]) for (const dx of [-2.2, 2.2]) box(PLAZA_X + dx, 4.05, PLAZA_Z + dz, 0.4, 8.1, 0.4, 0x55606a);
    // booths: body + dark window + roof lip, facing +z
    for (const [bx, bz] of BOOTHS) {
      box(bx, 1.15, bz, 2.4, 2.3, 2.4, 0xd8cfae);
      box(bx, 1.75, bz + 1.22, 1.9, 0.7, 0.06, 0x18242e);
      box(bx, 2.5, bz, 2.7, 0.18, 2.7, 0xc0392b);
      // cash drawer slot glow strip
      box(bx, 0.95, bz + 1.22, 1.2, 0.12, 0.06, 0xffd23f);
    }
    // barriers east of the booths, cones west: both rows run along z, clear of the x=-410 and z=492 lanes
    for (let i = 0; i < 7; i++) box(PLAZA_X + 3.5, 0.45, PLAZA_Z - 6.5 + i * (13 / 6), 0.35, 0.9, 2.4, i % 2 ? 0xe8e2d4 : 0xc0392b);
    for (let i = 0; i < 5; i++) {
      const g = new THREE.ConeGeometry(0.32, 0.9, 8).toNonIndexed();
      g.translate(PLAZA_X - 3.5, 0.45, PLAZA_Z - 6.4 + i * 3.2);
      parts.push(paint(g, 0xe67e22));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.phase !== 'idle' || !this.openHours()) return;
    this.phase = 'robbing';
    this.robbed = [false, false, false];
    this.cleared = 0;
    this.seen = [false, false, false];
    this.seeT = 0;
    this.robT = ROB_TIME;
    this.chaseT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-toll-bandit', text: 'Rob the toll booths - slip behind a cone for double' });
    this.game.hud.toast('TOLL AMBUSH', 'Any order - rob behind a cone for double');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PLAZA_X, 1, PLAZA_Z) });
    this.refreshRings();
  }

  private robBooth(i: number) {
    if (this.phase !== 'robbing' || this.robbed[i]) return;
    this.robbed[i] = true;
    this.cleared++;
    const caught = this.seen[i];
    const pay = caught ? PAY.petty : PAY.petty * 2;
    this.game.bus.emit('cash', { amount: pay, reason: caught ? 'toll booth cash (spotted)' : 'toll booth cash (clean)' });
    this.game.hud.toast(caught ? 'BOOTH ALARMED' : 'CLEAN ROB', caught
      ? `+${pay} dollars - booth ${i + 1} saw you`
      : `+${pay} dollars double - booth ${i + 1} never saw you`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(BOOTHS[i][0], 1, BOOTHS[i][1]) });
    if (caught) this.spawnPatrol(true);
    if (this.cleared >= 3) this.beginChase();
    this.refreshRings();
  }

  /** 5 Hz sight check (G4): in range, inside the sweeping cone, line of sight. No allocations. */
  private checkSight() {
    const p = this.game.player.position;
    for (let i = 0; i < 3; i++) {
      if (this.robbed[i]) { this.seen[i] = false; continue; }
      const dx = p.x - BOOTHS[i][0], dz = p.z - BOOTHS[i][1];
      const dist = Math.hypot(dx, dz);
      const off = Math.atan2(dx, dz) - this.yaws[i];
      this.seen[i] = dist > 1.2 && dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF
        && los(this.game, _eye.set(BOOTHS[i][0], 1.6, BOOTHS[i][1]), _you.set(p.x, p.y + 0.6, p.z));
    }
  }

  private spawnPatrol(alarm = false) {
    if (this.patrol && !this.patrol.destroyed) return;
    const car = this.game.spawnVehicle('police', new THREE.Vector3(PLAZA_X, 1, PLAZA_Z - 22), 0);
    car.driver = 'ai';
    car.siren = true;
    car.input.handbrake = false;
    this.patrol = car;
    this.game.bus.emit('crime', { kind: 'toll-ambush', heat: 60, position: new THREE.Vector3(PLAZA_X, 1, PLAZA_Z) });
    this.game.hud.toast(alarm ? 'SPOTTED! PATROL PULLED EARLY' : 'BRIDGE PATROL!', alarm ? 'A booth saw you - cop car is rolling' : 'A cop car is rolling - get to the far end');
    (this.game as any).music?.setMood?.('chase');
  }

  private beginChase() {
    this.phase = 'chase';
    this.chaseT = CHASE_TIME;
    if (!this.patrol || this.patrol.destroyed) this.spawnPatrol();
    this.game.bus.emit('mission', { kind: 'objective', id: 'bridge-toll-bandit', text: 'Cross the bridge - reach the blipped far exit' });
    this.game.hud.toast('GETAWAY', 'Follow the red blip across the bridge');
  }

  private endRun(win: boolean) {
    this.phase = 'done';
    this.clearPatrol();
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'toll ambush getaway' });
      this.game.wanted.addHeat(200);
      this.game.bus.emit('mission', { kind: 'pass', id: 'bridge-toll-bandit' });
      this.game.hud.toast('CLEAN GETAWAY', `+${PAY.big} dollars - heat up 2 stars`);
      (this.game as any).music?.setMood?.('calm');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bridge-toll-bandit' });
      this.game.hud.toast('RUN FAILED', this.chaseT <= 0 ? 'Out of time on the bridge' : 'The patrol caught up with you');
      (this.game as any).music?.setMood?.('calm');
    }
    window.setTimeout(() => { if (!this.disposed && this.phase === 'done') this.phase = 'idle'; }, 4000);
  }

  private clearPatrol() {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      this.patrol.input.throttle = 0;
      this.patrol.input.steer = 0;
      this.game.removeVehicle(this.patrol);
    }
    this.patrol = null;
  }

  private refreshRings() {
    for (let i = 0; i < 3; i++) this.rings[i]?.setColor(this.robbed[i] ? 0x3cdc5a : 0xffd23f);
  }

  /** Steer the patrol along the bridge toward the player. Pure input-setting; Vehicle physics does the rest. */
  private steerPatrol() {
    const v = this.patrol;
    if (!v || v.destroyed) return;
    const p = this.game.player.position;
    const dx = p.x - v.position.x, dz = p.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.5) { this.endRun(false); return; }
    const f = v.forward();
    // crossY > 0 means the target is to the car's left; input.steer < 0 turns left (wheel angle is negated in Vehicle).
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = Math.abs(crossY) > dist * 0.85 ? 0.25 : 1;
    v.input.handbrake = false;
    if (this.phase === 'chase') {
      const pp = this.game.player.position;
      if (Math.abs(pp.x - EXIT.x) < 14 && Math.abs(pp.z - EXIT.z) < 14) this.endRun(true);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - PLAZA_X, cam.z - PLAZA_Z);
    if (this.phase === 'idle' && camDist > FAR_M) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // Sweep each cone (yaw 0 = +z, toward the bridge); robbed booths stop watching.
    for (let i = 0; i < 3; i++) {
      this.yaws[i] = Math.sin(this.game.time * 0.7 + i * 2.1) * 1.05;
      const c = this.cones[i];
      if (!c) continue;
      c.setVisible(!this.robbed[i]);
      c.setColor(this.seen[i] ? 0xff4433 : 0x66ff99);
      c.setTRS(BOOTHS[i][0], 0.09, BOOTHS[i][1], 1, 1, 1, this.yaws[i]);
    }
    const open = this.openHours();
    if (open !== this.wasOpen) {
      this.wasOpen = open;
      if (!open && this.phase === 'idle') this.setHud(camDist < 60 ? 'TOLL PLAZA - ambushes run 22:00-04:00' : '');
    }

    if (this.phase === 'idle') {
      const p = this.game.player.position;
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - PLAZA_X, p.z - PLAZA_Z) < 7) {
        (this.game as any).interact?.offer({
          id: 'bridge-toll-bandit-start', x: PLAZA_X, y: 1, z: PLAZA_Z, r: 7, priority: 5,
          label: 'Ambush the toll booths', hold: HOLD_S, act: () => this.start(),
        });
      }
      for (const r of this.rings) r?.setVisible(camDist < FAR_M);
      this.setHud(open && camDist < 60 ? '' : this.lastHud);
      return;
    }

    // active run: keep rings / blip fresh, count down, offer every uncleared booth
    if (this.phase === 'robbing') {
      this.robT -= dt;
      this.seeT -= dt;
      if (this.seeT <= 0) { this.seeT = 0.2; this.checkSight(); }
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead) {
        for (let i = 0; i < 3; i++) {
          if (this.robbed[i] || Math.hypot(p.x - BOOTHS[i][0], p.z - BOOTHS[i][1]) >= 3.5) continue;
          const idx = i;
          (this.game as any).interact?.offer({
            id: `bridge-toll-bandit-booth-${idx}`, x: BOOTHS[idx][0], y: 1, z: BOOTHS[idx][1], r: 3.5, priority: 6,
            label: this.seen[idx] ? `Crack booth ${idx + 1} - SPOTTED! +${PAY.petty} dollars` : `Crack booth ${idx + 1} behind the cone - +${PAY.petty * 2} dollars`,
            hold: HOLD_S, act: () => this.robBooth(idx),
          });
        }
      }
      const anySeen = this.seen[0] || this.seen[1] || this.seen[2];
      this.setHud(`TOLL AMBUSH  booths ${this.cleared}/3 - exit locked  ${Math.max(0, Math.ceil(this.robT))}s${anySeen ? ' - SPOTTED' : ''}`);
      if (this.robT <= 0) { this.endRun(false); return; }
    } else if (this.phase === 'chase') {
      this.chaseT -= dt;
      this.game.frameBlips.push(this.blip);
      this.setHud(`GETAWAY  reach the far exit - ${Math.max(0, Math.ceil(this.chaseT))}s`);
      if (this.chaseT <= 0) { this.endRun(false); return; }
      this.steerPatrol();
    }
    if (this.phase === 'robbing' && this.patrol) this.steerPatrol();
  }

  busy(): boolean { return this.phase === 'robbing' || this.phase === 'chase'; }

  debug() {
    return { active: this.phase !== 'idle', phase: this.phase, visible: this.group.visible, booths: this.cleared, seen: [...this.seen], patrol: !!this.patrol, open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.clearPatrol();
    this.hud?.remove();
    this.hud = null;
    for (const r of this.rings) r.remove();
    this.rings = [];
    for (const c of this.cones) c.remove();
    this.cones = [];
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    delete (this.game as any).bridgeTollBandit;
  }
}
