import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = -71;
const NEAR = 300;
const RUN_S = 240;
const DARK_CAP_KMH = 25;
const VIEW = 30, HALF = 0.5;
const START = { x: -41, z: -82 };
const TURNS: { x: number; z: number }[] = [
  { x: -82, z: -82 }, { x: -82, z: 0 }, { x: 0, z: 0 }, { x: 82, z: 0 }, { x: 82, z: -82 },
];
const COP_SPOTS: { x: number; z: number; yaw: number }[] = [
  { x: -30, z: -82, yaw: -Math.PI / 2 },
  { x: -70, z: -82, yaw: Math.PI / 2 },
  { x: 0, z: -93, yaw: 0 },
];

interface Cop { car: Vehicle | null; x: number; z: number; yaw: number; cone: THREE.Mesh; mat: THREE.MeshBasicMaterial; lock: number; cool: number }

export class HeadlightsOff implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private lightsOn = true;
  private idx = 0;
  private timeLeft = 0;
  private darkArrivals = 0;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#ffd23f', size: 9 };
  private startRing: InstHandle;
  private startBeam: InstHandle;
  private turnRing: InstHandle;
  private cops: Cop[] = [];
  private beam: THREE.Mesh;
  private beamGeo: THREE.BufferGeometry;

  constructor(private game: Game) {
    (game as any).headlightsOff = this;
    this.group.name = 'headlights-off';
    this.game.gfx.scene.add(this.group);
    this.buildKiosk();
    // Run only: start ring / beam sit on street z=-82, so they stay hidden until a run starts.
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3.2, color: 0xffd23f, owner: this.group, visible: false });
    this.startBeam = inst.add('beam', { x: START.x, y: 0, z: START.z, sx: 1.2, sy: 22, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.turnRing = inst.add('ring', { x: TURNS[0].x, y: 0.06, z: TURNS[0].z, scale: 4, color: 0x3cdcff, owner: this.group, visible: false });
    this.beamGeo = new THREE.BoxGeometry(2.2, 0.5, 26);
    this.beam = new THREE.Mesh(this.beamGeo, mats.uniqueBasic({ color: 0xfff2cc, transparent: true, opacity: 0.16, depthWrite: false }));
    this.beam.position.set(START.x, 1, START.z + 13);
    this.beam.visible = false;
    this.beam.castShadow = false;
    this.group.add(this.beam);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildKiosk() {
    // Idle finder only: a thin, dark post on the pavement at (-41, -71), 11 m off the road.
    const parts: THREE.BufferGeometry[] = [];
    const post = new THREE.BoxGeometry(0.16, 3.0, 0.16); post.translate(START.x, 1.5, START.z + 11); parts.push(post.toNonIndexed());
    const head = new THREE.BoxGeometry(1.8, 0.32, 0.28); head.translate(START.x, 3.1, START.z + 11); parts.push(head.toNonIndexed());
    const lamp = new THREE.BoxGeometry(0.38, 0.24, 0.22); lamp.translate(START.x - 0.5, 2.92, START.z + 11);
    const lamp2 = lamp.clone(); lamp2.translate(1.0, 0, 0);
    parts.push(lamp.toNonIndexed(), lamp2.toNonIndexed());
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x22252a, roughness: 0.7, metalness: 0.5 }));
    mesh.castShadow = false;
    this.group.add(mesh);
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 2;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.idx = 0;
    this.timeLeft = RUN_S;
    this.darkArrivals = 0;
    this.lightsOn = true;
    this.acc = 0;
    this.spawnCops();
    this.startRing.setVisible(true); this.startBeam.setVisible(true);
    this.turnRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'headlights-off', text: 'Five turns - stay dark' });
    this.game.hud.toast('HEADLIGHTS OFF', 'Dark turns pay more. Cops watch the beam.');
  }

  stop() { this.endRun(false); }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.startRing.setVisible(false); this.startBeam.setVisible(false);
    this.turnRing.setVisible(false);
    this.beam.visible = false;
    this.clearCops();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'headlights-off' });
  }

  private spawnCops() {
    this.clearCops();
    for (const s of COP_SPOTS) {
      const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const mat = mats.uniqueBasic({ color: 0xffc833, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(coneGeo, mat);
      cone.position.set(s.x, 0.09, s.z);
      cone.rotation.y = s.yaw;
      cone.castShadow = false;
      this.group.add(cone);
      let car: Vehicle | null = null;
      try {
        if (typeof this.game.spawnVehicle === 'function') car = this.game.spawnVehicle('police', new THREE.Vector3(s.x, 0.9, s.z), s.yaw, 0x1a2a4a);
      } catch { car = null; }
      if (car) { car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0; }
      this.cops.push({ car, x: s.x, z: s.z, yaw: s.yaw, cone, mat, lock: 0, cool: 0 });
    }
  }

  private clearCops() {
    for (const c of this.cops) {
      this.group.remove(c.cone);
      c.cone.geometry.dispose();
      c.mat.dispose();
      if (c.car && !c.car.destroyed && this.game.player.vehicle !== c.car) {
        try { this.game.removeVehicle(c.car); } catch { /* already gone */ }
      }
    }
    this.cops.length = 0;
  }

  private toggleLights() {
    this.lightsOn = !this.lightsOn;
    this.game.hud.toast(this.lightsOn ? 'LIGHTS ON' : 'LIGHTS OFF', this.lightsOn ? 'Fast, but every cop sees the beam' : 'Hidden - capped at 25 km/h');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: this.game.player.position }); } catch { /* sound optional */ }
  }

  private arrive() {
    const dark = !this.lightsOn;
    if (dark) this.darkArrivals++;
    const pay = dark ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: dark ? 'dark turn' : 'lit turn' });
    this.game.hud.toast(dark ? 'DARK TURN' : 'LIT TURN', `+${pay} dollars - ${this.idx + 1} of 5`);
    this.idx++;
    if (this.idx >= TURNS.length) {
      const allDark = this.darkArrivals === TURNS.length;
      if (allDark) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all five dark' });
        this.game.hud.toast('ALL FIVE DARK', `+${PAY.gig} dollars gig bonus`);
      }
      this.endRun(true);
    } else {
      const t = TURNS[this.idx];
      this.turnRing.set(t.x, 0.06, t.z, 4);
      this.turnRing.setColor(dark ? 0x3cdc5a : 0xffd23f);
    }
  }

  private checkCops(dt: number) {
    const p = this.game.player.position;
    for (const c of this.cops) {
      c.cool -= dt;
      if (c.cool > 0 || !this.lightsOn) { c.lock = Math.max(0, c.lock - dt); continue; }
      const dx = p.x - c.x, dz = p.z - c.z;
      const dist = Math.hypot(dx, dz);
      let seen = false;
      if (dist < VIEW && dist > 1) {
        const off = Math.atan2(dx, dz) - c.yaw;
        seen = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      }
      if (seen) {
        c.lock += dt;
        if (c.lock >= 3) {
          c.lock = 0;
          c.cool = 6;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
          this.game.hud.toast('COP LOCKED ON', '+25 heat - 10 seconds lost');
        }
      } else c.lock = Math.max(0, c.lock - dt * 2);
    }
  }

  fixedUpdate(_dt: number) {
    if (!this.active || this.lightsOn) return;
    const v = this.game.player.vehicle;
    if (v && Math.abs(v.speed) > DARK_CAP_KMH / 3.6 && v.input.throttle !== 0) v.input.throttle = 0;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const inter = (this.game as any).interact;

    if (!this.active) {
      if (inter && this.game.player.vehicle && !this.game.dead && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 64) {
        if (this.open()) {
          inter.offer({ id: 'headlights-off-start', x: START.x, y: 1, z: START.z, r: 8, priority: 5, vehicleOk: true, label: `Headlights Off run - 5 turns, dark pays ${PAY.job}`, act: () => this.start() });
        } else {
          inter.offer({ id: 'headlights-off-closed', x: START.x, y: 1, z: START.z, r: 8, priority: 3, vehicleOk: true, label: 'Headlights Off runs 21:00-02:00', act: () => this.game.hud.toast('NIGHT ONLY', 'Runs start at 21:00') });
        }
      }
      return;
    }

    // toggle is always one tap while driving
    if (inter && this.game.player.vehicle && !this.game.dead) {
      const v = this.game.player.vehicle;
      inter.offer({ id: 'headlights-off-toggle', x: v.position.x, y: 1, z: v.position.z, r: 3, priority: 9, vehicleOk: true, label: this.lightsOn ? 'Lights OFF - go dark' : 'Lights ON - see the turns', act: () => this.toggleLights() });
    }

    const v = this.game.player.vehicle;
    if (!v && this.game.time > 0) { /* on foot: still count down, turns need the car */ }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', 'The night patrols moved on'); this.endRun(false); return; }

    const t = TURNS[this.idx];
    if (t) {
      const dx = p.x - t.x, dz = p.z - t.z;
      if (dx * dx + dz * dz < 49) this.arrive();
    }
    if (!this.active) return;

    // 1 Hz cop lock check
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.checkCops(1); }

    // beam visual follows the player's car
    if (v && !v.destroyed) {
      const pp = v.position;
      this.beam.visible = this.lightsOn;
      this.beam.position.set(pp.x, 1, pp.z);
      this.beam.rotation.y = v.yaw;
      this.beam.position.x += Math.sin(v.yaw) * 13;
      this.beam.position.z += Math.cos(v.yaw) * 13;
    } else this.beam.visible = false;

    const cur = TURNS[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.blip.color = this.lightsOn ? '#ffd23f' : '#3cdc5a';
      this.game.frameBlips.push(this.blip);
    }
    const spd = v ? Math.round(v.speedKmh) : 0;
    this.setHud(`TURN ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s - ${this.lightsOn ? 'LIGHTS ON' : 'DARK'} ${v ? spd + ' km/h' : ''} - dark ${this.darkArrivals}/5`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, lightsOn: this.lightsOn, turn: this.idx, timeLeft: Math.ceil(this.timeLeft), darkArrivals: this.darkArrivals, cops: this.cops.length }; }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearCops();
    this.beamGeo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.beam) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.startRing.remove(); this.startBeam.remove(); this.turnRing.remove();
    this.hud?.remove();
    delete (this.game as any).headlightsOff;
  }
}
