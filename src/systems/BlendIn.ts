import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props, type PropOpts } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 205, CZ = -69, NEAR = 300; // start pavement (13 m off street z=-82); old centre 205,-41 was inside a building
const ROAD_Z = -82, START_X = 205, START_Z = -69; // start dressing on the pavement, 13 m from street z=-82
const DURATION = 240, RADIUS = 10, TOL = 5;
const CHECKPOINTS: readonly (readonly [number, number])[] = [[246, ROAD_Z], [293, ROAD_Z], [340, ROAD_Z], [387, ROAD_Z]];
const KINDS = ['sedan', 'sports', 'muscle', 'hatchback-sports', 'suv', 'taxi'];
const COLORS = [0xd8322a, 0x2f7de0, 0xffc21a, 0x35c46a, 0x8a5a3a, 0x7a4fd0];
const _m = new THREE.Matrix4();

interface TrafficCar { v: Vehicle | null; mesh: THREE.Group | null; dir: number; laneZ: number; speed: number }

export class BlendIn implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // road gantries: only while a run is on
  private ring = inst.add('ring', { x: CHECKPOINTS[0][0], y: 0.06, z: ROAD_Z, scale: 3, color: 0xffd23f, owner: this.group });
  private startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2.5, color: 0x2fd8ff, owner: this.group });
  private cones: ReturnType<typeof inst.batch>;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CHECKPOINTS[0][0], z: ROAD_Z, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private blendedHits = 0;
  private flow = 40;
  private targetFlow = 40; private elapsed = 0;
  private suspicion = 0;
  private blended = false;
  private playerKmh = 0;
  private hzAcc = 0;
  private pulse = 0;
  private hourOpen = false;
  private cars: TrafficCar[] = [];

  constructor(private game: Game) {
    (game as any).blendIn = this;
    this.group.name = 'blend-in';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'blend-in-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.ring.setVisible(false);
    const base = new THREE.Matrix4().makeScale(0.32, 0.7, 0.32);
    this.cones = inst.batch(prop('coneUnit'), CHECKPOINTS.length * 5, { owner: this.group, base });
    this.cones.visible = false;
    for (let c = 0; c < CHECKPOINTS.length; c++) {
      for (let i = 0; i < 5; i++) {
        _m.makeTranslation(CHECKPOINTS[c][0] - 3 + i * 1.5, 0, ROAD_Z + (c % 2 === 0 ? 8.6 : -8.6));
        this.cones.setMatrixAt(c * 5 + i, _m);
      }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'WIPED OUT'); });
  }

  private build() {
    // At rest: one BLEND sign and one ring only. Neon, lamps, crates and
    // barriers join the run-only gantries below.
    this.mergeProps(this.group, [
      { x: START_X, z: START_Z, rotY: 0, text: 'BLEND\nIN', color: 0x2fd8ff, kind: 'sign' as const },
    ]);
    const runDefs: (PropOpts & { kind: import('../render/PropKit').PropKind })[] = [
      { x: START_X + 6, y: 3.4, z: START_Z + 2, text: 'FLOW', color: 0x2fd8ff, kind: 'neon' as const },
      { x: START_X - 7, z: START_Z + 1, rotY: 0, kind: 'lamp' as const },
      { x: START_X + 7, z: START_Z + 1, rotY: 0, kind: 'lamp' as const },
      { x: START_X - 10, z: START_Z + 1, rotY: 0.3, kind: 'crates' as const },
      { x: START_X + 10, z: START_Z + 1, rotY: -0.25, kind: 'crates' as const },
      { x: START_X - 4, z: START_Z + 2.4, rotY: Math.PI / 2, color: 0x2fd8ff, kind: 'barrier' as const },
      { x: START_X + 4, z: START_Z + 2.4, rotY: Math.PI / 2, color: 0x2fd8ff, kind: 'barrier' as const },
    ];
    this.mergeProps(this.runGroup, runDefs);
    // Start arch and checkpoint gantries stand over the road: run only.
    const road: (PropOpts & { kind: import('../render/PropKit').PropKind })[] = [
      { x: START_X, z: ROAD_Z, rotY: Math.PI / 2, text: 'BLEND IN', color: 0x2fd8ff, kind: 'gantry' as const },
    ];
    for (let i = 0; i < CHECKPOINTS.length; i++) road.push({ x: CHECKPOINTS[i][0], z: ROAD_Z, rotY: Math.PI / 2, text: 'FLOW ' + (i + 1), color: 0xffd23f, kind: 'gantry' as const });
    this.mergeProps(this.runGroup, road);
  }

  private mergeProps(parent: THREE.Object3D, defs: (PropOpts & { kind: import('../render/PropKit').PropKind })[]) {
    const tmp = new THREE.Group();
    for (const d of defs) props.add(tmp, d.kind, d);
    tmp.updateMatrixWorld(true);
    const body: THREE.BufferGeometry[] = [];
    let cast = false;
    const panels: { g: THREE.BufferGeometry; mat: THREE.Material }[] = [];
    tmp.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = mesh.geometry.clone();
      g.applyMatrix4(mesh.matrixWorld);
      if (mesh.geometry.type === 'PlaneGeometry') panels.push({ g, mat: mesh.material as THREE.Material });
      else { body.push(g); cast = cast || mesh.castShadow; }
    });
    const merged = mergeGeometries(body, false);
    body.forEach((g) => g.dispose());
    if (merged) {
      const m = new THREE.Mesh(merged, props.material);
      m.castShadow = cast; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      parent.add(m);
    }
    for (const p of panels) {
      const m = new THREE.Mesh(p.g, p.mat);
      m.matrixAutoUpdate = false; m.updateMatrix();
      parent.add(m);
    }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('BRING A CAR', 'Any car will do - then match the flow'); return; }
    this.active = true; this.timeLeft = DURATION; this.idx = 0; this.blendedHits = 0;
    this.suspicion = 0; this.hzAcc = 0; this.elapsed = 0; this.flow = this.targetFlow;
    this.runGroup.visible = true; this.cones.visible = true; this.ring.setVisible(true); this.startRing.setVisible(false);
    if (!this.cars.length) this.spawnTraffic();
    this.game.bus.emit('mission', { kind: 'start', id: 'blend-in', text: 'Blend In: match the flow through 4 checkpoints' });
    this.game.hud.toast('BLEND IN', 'Drive within 5 km/h of the flow. Do not stand out.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  cancel() { this.stop(false, 'Run cancelled'); }
  abort() { this.cancel(); }

  stop(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false; this.cones.visible = false; this.ring.setVisible(false); this.startRing.setVisible(true);
    this.clearTraffic();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'blend-in' });
    if (why) this.game.hud.toast(ok ? 'BLEND IN DONE' : 'BLEND IN OVER', why);
    this.setHud('');
  }

  private spawnTraffic() {
    this.clearTraffic();
    for (let i = 0; i < 6; i++) {
      const dir = i % 2 === 0 ? 1 : -1;
      const laneZ = ROAD_Z + dir * 2.2; // right-hand traffic
      const pp = this.game.player.position; let x = 110 + i * 52;
      if (Math.abs(x - pp.x) < 14) x += x < pp.x ? -16 : 16; // never on top of the player
      let v: Vehicle | null = null;
      const kind = KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
      try {
        if (typeof this.game.spawnVehicle === 'function') v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, laneZ), dir > 0 ? Math.PI / 2 : -Math.PI / 2, COLORS[i % COLORS.length]);
      } catch { v = null; }
      let mesh: THREE.Group | null = null;
      if (v) { // ordinary drivers: they keep their distance, stop at lights and turn round at the ends (blind full-throttle cars used to pile up in the crossings)
        const q = this.game.traffic.adopt(v, 0); q.civilian = false; q.fleet = true; q.obeySignals = false; // a green wave: the flow never stops at a light
        q.goal = new THREE.Vector3(dir > 0 ? 451 : 123, 0, laneZ); q.goalWay = { axis: 'x', dir: dir as 1 | -1 };
      }
      else {
        mesh = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.7, 1.8), mats.std({ color: COLORS[i % COLORS.length], roughness: 0.35, metalness: 0.5 }));
        body.position.y = 0.7; body.castShadow = false;
        const top = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 1.6), mats.std({ color: 0x1c2a3a, roughness: 0.2, metalness: 0.4 }));
        top.position.set(-0.2, 1.35, 0); top.castShadow = false;
        mesh.add(body, top);
        mesh.position.set(x, 0, laneZ); mesh.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        this.group.add(mesh);
      }
      this.cars.push({ v, mesh, dir, laneZ, speed: this.flow / 3.6 });
    }
  }

  private clearTraffic() {
    for (const c of this.cars) {
      if (c.v && !c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
      if (c.mesh) { this.group.remove(c.mesh); c.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    }
    this.cars.length = 0;
  }

  private updateTraffic(d: number) {
    for (const c of this.cars) {
      if (c.v) {
        const q = this.game.traffic.drivers.get(c.v);
        if (!q) continue;
        q.cruise = this.flow / 3.6;
        if (q.goal && Math.hypot(c.v.position.x - q.goal.x, c.v.position.z - q.goal.z) < 14) { // end of the stretch: back on the other side
          c.dir = -c.dir; c.laneZ = ROAD_Z + c.dir * 2.2;
          q.goal.set(c.dir > 0 ? 451 : 123, 0, c.laneZ); q.goalWay = { axis: 'x', dir: c.dir as 1 | -1 }; q.replan();
        }
      } else if (c.mesh) {
        c.mesh.position.x += c.dir * (this.flow / 3.6) * d;
        if ((c.dir > 0 && c.mesh.position.x > 470) || (c.dir < 0 && c.mesh.position.x < 92)) {
          c.mesh.position.x = c.dir > 0 ? 92 : 470;
        }
      }
    }
  }

  private refreshFlow() {
    this.targetFlow = Math.min(50, Math.max(34, this.targetFlow + (Math.random() - 0.5) * 2));
    this.flow += Math.max(-2, Math.min(2, this.targetFlow - this.flow)); // (a median of the cars around fell to a crawl behind one red light)
    this.playerKmh = this.game.player.vehicle ? this.game.player.vehicle.speedKmh : 0;
    this.blended = !!this.game.player.vehicle && Math.abs(this.playerKmh - this.flow) <= TOL;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; if (!this.active && this.cars.length) this.clearTraffic(); return; } // the flow only exists for a run
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.pulse += d;
    const h = this.game.gfx.timeOfDay;
    this.hourOpen = h >= 11 && h < 19;
    const p = this.game.player.position;

    if (!this.active) {
      this.updateTraffic(d);
      if (!this.game.dead) {
        const nearStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 64;
        if (nearStart) {
          (this.game as any).interact?.offer({ id: 'blend-in-start', x: START_X, y: 1, z: START_Z, r: 8, priority: 3, vehicleOk: true,
            label: this.hourOpen ? `Blend In - ${PAY.job} dollars a checkpoint, ${PAY.gig} for all 4` : 'Blend In - runs 11:00-19:00',
            act: () => { if (this.hourOpen) this.start(); else this.game.hud.toast('CLOSED', 'Blend In runs 11:00-19:00'); } });
          this.setHud(this.hourOpen ? 'BLEND IN - get in a car and match the flow' : 'BLEND IN - opens 11:00-19:00');
        } else this.setHud('');
      } else this.setHud('');
      this.ring.setVisible(false); // flat paint only while a run is on
      this.startRing.set(START_X, 0.06, START_Z, 2.5 + Math.sin(this.pulse * 3) * 0.15);
      return;
    }

    this.timeLeft -= d; this.elapsed += d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up - the crowd moved on'); return; }
    this.updateTraffic(d);
    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.refreshFlow(); }

    if (this.game.player.vehicle) {
      this.playerKmh = this.game.player.vehicle.speedKmh;
      const diff = Math.abs(this.playerKmh - this.flow);
      this.blended = diff <= TOL;
      if (this.blended) this.suspicion = Math.max(0, this.suspicion - 0.18 * d);
      else {
        if (this.elapsed < 8) this.suspicion = 0; // time to pull away and get up to speed
        else this.suspicion += (0.12 + Math.min(12, diff - TOL) * 0.02) * d;
        if (this.suspicion >= 1) {
          this.suspicion = 0.45;
          this.timeLeft = Math.max(1, this.timeLeft - 10);
          try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
          this.game.hud.toast('SPOTTED!', '+25 heat - 10 seconds lost');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
        }
      }
    } else {
      this.playerKmh = 0; this.blended = false;
      this.suspicion = Math.min(1, this.suspicion + 0.1 * d);
      if (this.suspicion >= 1) { this.suspicion = 0.45; this.timeLeft = Math.max(1, this.timeLeft - 10); this.game.hud.toast('LEFT THE FLOW', '-10 seconds'); }
    }

    const cp = CHECKPOINTS[this.idx];
    if (this.game.player.vehicle && (p.x - cp[0]) ** 2 + (p.z - cp[1]) ** 2 < RADIUS * RADIUS) {
      if (this.blended) {
        this.blendedHits++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'blend in checkpoint' });
        this.game.hud.toast('BLENDED', `Checkpoint ${this.idx + 1} - +${PAY.job} dollars`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
      } else {
        this.game.hud.toast('OFF FLOW', `Checkpoint ${this.idx + 1} - no pay`);
      }
      this.idx++;
      if (this.idx >= CHECKPOINTS.length) this.finish();
      return;
    }

    if (!this.active) return;
    this.blip.x = cp[0]; this.blip.z = cp[1];
    this.game.frameBlips.push(this.blip);
    this.ring.set(cp[0], 0.06, cp[1], 3.2 + Math.sin(this.pulse * 3) * 0.4);
    this.ring.setColor(this.blended ? 0x3cdc5a : this.suspicion > 0.6 ? 0xff4444 : 0xffd23f);
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60).toString().padStart(2, '0');
    const susp = '█'.repeat(Math.round(this.suspicion * 10)).padEnd(10, '░');
    this.setHud(`BLEND IN ${this.idx + 1}/4 - ${mm}:${ss} - FLOW ${Math.round(this.flow)} YOU ${Math.round(this.playerKmh)} ${this.blended ? 'BLENDED' : 'OFF FLOW'} SUSP ${susp}`);
  }

  private finish() {
    const allBlended = this.blendedHits >= CHECKPOINTS.length;
    this.active = false;
    this.runGroup.visible = false; this.cones.visible = false; this.ring.setVisible(false); this.startRing.setVisible(true);
    this.clearTraffic();
    if (allBlended) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blend in gig' });
      this.game.hud.toast('GIG BANKED', `All 4 blended - +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'blend-in' });
    } else {
      this.game.hud.toast('RUN DONE', `${this.blendedHits}/4 blended - the gig needs all 4`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'blend-in' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, checkpoint: this.idx, blendedHits: this.blendedHits,
      flow: Math.round(this.flow), playerKmh: Math.round(this.playerKmh), blended: this.blended,
      suspicion: +this.suspicion.toFixed(2), timeLeft: Math.round(this.timeLeft), cars: this.cars.length, hourOpen: this.hourOpen };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearTraffic();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.startRing.remove();
    this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).blendIn;
  }
}
