// clearing: 24
/**
 * S2540 - Seaplane Crate Run: fly the crate, land soft.
 * A soft landing that pays - you fly a crate to a water marker and the slower
 * and flatter the touchdown, the bigger the pay. A hard splash costs the
 * crate (and 20 heat); a gentle one doubles it. Forest clearing at
 * (1396, -502), open 11:00-18:00, 4-minute run, 4 rings.
 * Own arcade seaplane (game.flying): W/S throttle, A/D steer, arrows pitch.
 * Throttle also sets climb/descent: full climbs, idle sinks, mid holds level.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { Player } from '../entities/Player';

const CX = 1396, CZ = -502, GY = 41.1;
const NEAR = 300, RUN_S = 240, RING_R = 5, SOFT_SINK = 3.5, SOFT_SPEED = 18, HARD_SINK = 6, HARD_SPEED = 24;
const START_X = CX - 10, START_Z = CZ + 10;
const OFFSETS: [number, number][] = [[-18, 16], [-20, -8], [16, 18], [18, -14]];

interface Ring { x: number; z: number; y: number; done: boolean; }
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  geo.deleteAttribute('uv');
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = tint(new THREE.BoxGeometry(w, h, d), hex); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(g);
}
function cyl(parts: THREE.BufferGeometry[], rT: number, rB: number, h: number, seg: number, x: number, y: number, z: number, hex: number) {
  const g = tint(new THREE.CylinderGeometry(rT, rB, h, seg), hex); g.translate(x, y, z); parts.push(g);
}

export class SeaplaneCrateRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private planeGroup = new THREE.Group();
  private propMesh: THREE.Mesh | null = null;
  private crateMesh: THREE.Mesh | null = null;
  private rings: InstBatch;
  private ringList: Ring[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private target = 0;
  private landings = 0;
  private softs = 0;
  private wasAir = false;
  private pulseT = 0;
  private pulseOn = true;
  // plane state
  private px = START_X;
  private py = GY + 1.1;
  private pz = START_Z;
  private heading = 0;
  private speed = 0;
  private throttle = 0;
  private vy = 0;
  private roll = 0;
  private grounded = true;

  constructor(private game: Game) {
    (game as any).seaplaneCrateRun = this;
    this.group.name = 'seaplane-crate-run';
    this.game.gfx.scene.add(this.group);
    this.gy();
    this.buildStatic();
    this.buildPlane();
    this.ringList = OFFSETS
      .map(([dx, dz]) => ({ x: CX + dx, z: CZ + dz, y: this.groundY(CX + dx, CZ + dz), done: false }))
      .sort((a, b) => (a.x - START_X) ** 2 + (a.z - START_Z) ** 2 - ((b.x - START_X) ** 2 + (b.z - START_Z) ** 2));
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R), color: 0xffd23f });
    for (let i = 0; i < this.ringList.length; i++) {
      const r = this.ringList[i];
      _m.makeTranslation(r.x, r.y + 0.12, r.z);
      this.rings.setMatrixAt(i, _m);
    }
    this.heading = Math.atan2(this.ringList[0].x - START_X, this.ringList[0].z - START_Z);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(true); });
  }

  busy(): boolean { return this.running; }
  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, landings: this.landings, softs: this.softs, target: this.target, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), speed: Math.round(this.speed), throttle: Math.round(this.throttle * 100), x: CX, z: CZ };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }
  private gy(): number { return this.groundY(CX, CZ); }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 18; }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.groundY(CX, CZ);
    box(parts, 12, 0.35, 7, CX - 6, gy + 0.18, CZ + 6, 0x8d93a0);
    box(parts, 12.4, 0.16, 7.4, CX - 6, gy + 0.42, CZ + 6, 0x4e5a66);
    box(parts, 3.2, 0.5, 0.14, CX - 6, gy + 0.55, CZ + 9.5, 0xffd23f);
    // water pools under the rings (flat discs, own feature)
    for (const [dx, dz] of OFFSETS) {
      const g = tint(new THREE.CircleGeometry(4.6, 20).rotateX(-Math.PI / 2), 0x1d7fa8);
      g.translate(CX + dx, this.groundY(CX + dx, CZ + dz) + 0.08, CZ + dz); parts.push(g);
    }
    // crate stacks + beacon pole
    box(parts, 1.1, 1.1, 1.1, CX + 7, gy + 0.55, CZ - 9, 0xb07a3a, 0.3);
    box(parts, 0.9, 0.9, 0.9, CX + 7, gy + 1.55, CZ - 9, 0x9a6a30, -0.2);
    box(parts, 1.1, 1.1, 1.1, CX + 8.6, gy + 0.55, CZ - 8.6, 0xc09a4a, 0.5);
    cyl(parts, 0.09, 0.11, 4.6, 8, CX - 11, gy + 2.3, CZ - 7, 0x39434e);
    box(parts, 0.55, 0.45, 0.55, CX - 11, gy + 4.8, CZ - 7, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
    mesh.name = 'seaplane-crate-run-pad'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'gantry', { x: CX - 4, y: this.groundY(CX - 4, CZ - 11), z: CZ - 11, text: 'SEAPLANE CRATE', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: CX + 11, y: this.groundY(CX + 11, CZ + 3), z: CZ + 3, rotY: -0.5, text: 'CRATES', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 9, y: this.groundY(CX + 9, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX - 13, y: this.groundY(CX - 13, CZ + 2), z: CZ + 2, rotY: 0.6, color: 0x9adfff });
    props.add(this.group, 'crates', { x: CX + 12, y: this.groundY(CX + 12, CZ - 6), z: CZ - 6, rotY: 0.4 });
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.1, 1.1, 6.4, 0, 0, 0, 0xd8dde2); // fuselage
    box(parts, 1.3, 0.5, 1.4, 0, 0.45, 1.6, 0x35a8d8); // cockpit
    box(parts, 7.6, 0.14, 1.5, 0, 0.35, 0.6, 0xc23a30); // main wing
    box(parts, 3.4, 0.12, 1.1, 0, 0.3, -2.9, 0xc23a30); // tail wing
    box(parts, 0.14, 1.1, 1.1, 0, 0.7, -2.9, 0x8a8f96); // fin
    box(parts, 0.5, 0.5, 2.6, 0, -0.55, -1.4, 0x2f6f8a); // keel float
    box(parts, 0.5, 0.45, 2.2, -1.6, -0.5, -0.6, 0x2f6f8a); // port float
    box(parts, 0.5, 0.45, 2.2, 1.6, -0.5, -0.6, 0x2f6f8a); // starboard float
    box(parts, 0.9, 0.9, 0.9, 0, 0.85, 2.9, 0x39434e); // engine cowling
    box(parts, 0.7, 0.12, 0.7, 0, 0.55, -2.2, 0xffd23f); // stripe
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      mesh.name = 'seaplane-body'; mesh.castShadow = false;
      this.planeGroup.add(mesh);
    }
    // spinning prop (separate mesh so it can turn)
    const propGeo = tint(new THREE.BoxGeometry(0.16, 2.1, 0.08), 0x22262b);
    this.propMesh = new THREE.Mesh(propGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.5 }));
    this.propMesh.position.set(0, 0.85, 3.45);
    this.planeGroup.add(this.propMesh);
    // slung crate
    const crateGeo = tint(new THREE.BoxGeometry(1.2, 1.2, 1.2), 0xb07a3a);
    this.crateMesh = new THREE.Mesh(crateGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.crateMesh.position.set(0, -1.35, 0.2);
    this.planeGroup.add(this.crateMesh);
    this.planeGroup.name = 'seaplane-crate-run-plane';
    this.planeGroup.userData.hero = true;
    this.game.gfx.scene.add(this.planeGroup);
    this.syncPlaneMesh(0);
  }

  private syncPlaneMesh(dt: number) {
    const g = this.planeGroup;
    g.position.set(this.px, this.py, this.pz);
    g.rotation.set(Math.max(-0.35, Math.min(0.35, this.vy * 0.045)), this.heading, -this.roll, 'YXZ');
    if (this.propMesh) this.propMesh.rotation.z -= (this.running || this.speed > 1 ? 22 : 2) * dt;
    if (this.crateMesh && this.running) this.crateMesh.position.y = -1.35 + Math.sin(this.game.time * 2.4) * 0.05;
  }

  start() { this.startRun(); }
  stop(quiet = false) { this.endRun(false, quiet); }

  private startRun() {
    if (this.running || this.disposed || this.game.dead) return;
    const g = this.game;
    if (g.player.vehicle || (g as any).flying) { g.hud.toast('SEAPLANE BUSY', 'Get out of the other ride first'); return; }
    if (!charge(g, PAY.petty, 'seaplane crate entry')) { g.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.px = START_X; this.pz = START_Z; this.py = this.groundY(START_X, START_Z) + 1.1;
    this.heading = Math.atan2(this.ringList[0].x - START_X, this.ringList[0].z - START_Z);
    this.speed = 0; this.throttle = 0; this.vy = 0; this.roll = 0; this.grounded = true; this.wasAir = false;
    for (const r of this.ringList) r.done = false;
    this.target = 0; this.landings = 0; this.softs = 0; this.timeLeft = RUN_S;
    if (this.crateMesh) this.crateMesh.visible = true;
    const p = g.player;
    try { p.body.setEnabled(false); } catch { /* body optional */ }
    p.mesh.visible = false;
    this.planeGroup.position.set(this.px, this.py, this.pz);
    (g as any).flying = { position: this.planeGroup.position, mesh: this.planeGroup, root: this.planeGroup, speed: 0 };
    (g as any).flying.position = this.planeGroup.position;
    this.running = true;
    this.recolorRings();
    g.bus.emit('mission', { kind: 'start', id: 'seaplane-crate-run', text: 'Fly the crate - land soft in the gold ring' });
    g.hud.toast('SEAPLANE CRATE RUN', `W/S throttle, A/D steer - land soft in ring 1 of 4, ${RUN_S / 60} minutes`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private recolorRings() {
    for (let i = 0; i < this.ringList.length; i++) {
      _c.setHex(this.ringList[i].done ? 0x3cdc5a : i === this.target ? 0xffd23f : 0x5a7a8a);
      this.rings.setColorAt(i, _c);
    }
  }

  private endRun(pass: boolean, quiet = false) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    const g = this.game, p = g.player;
    if ((g as any).flying && (g as any).flying.mesh === this.planeGroup) (g as any).flying = null;
    if (!quiet) {
      g.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'seaplane-crate-run', text: pass ? 'Crate run banked' : 'Crate run over' });
    }
    // put the player back beside the plane
    const sx = this.px + Math.cos(this.heading) * 3, sz = this.pz - Math.sin(this.heading) * 3;
    const gy = this.groundY(sx, sz);
    try {
      p.body.setEnabled(true);
      p.body.setTranslation({ x: sx, y: gy + Player.HALF_H + Player.RADIUS + 0.05, z: sz }, true);
    } catch { /* body optional */ }
    p.position.set(sx, gy, sz); p.velocity.set(0, 0, 0); p.mesh.visible = true;
    this.planeGroup.position.set(this.px, this.groundY(this.px, this.pz) + 1.1, this.pz);
    this.grounded = true; this.speed = 0; this.throttle = 0;
    if (!quiet && !pass && this.landings < 4) g.hud.toast('CRATE RUN OVER', `${this.landings} of 4 rings banked`);
  }

  private finishRun() {
    const allSoft = this.softs === 4;
    const pay = allSoft ? PAY.score : PAY.gig;
    this.game.bus.emit('cash', { amount: pay, reason: 'seaplane crate run complete' });
    this.game.hud.toast(allSoft ? 'PERFECT CRATE RUN!' : 'CRATE RUN BANKED!', `4 rings - +${pay} dollars${allSoft ? ' - all soft!' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endRun(true);
  }

  private hardSplash() {
    const lost = takeUpTo(this.game, PAY.petty, 'crate lost in hard splash');
    try { this.game.wanted?.addHeat(20); } catch { /* heat optional */ }
    this.game.shake = Math.max(this.game.shake, 0.08);
    this.game.hud.toast('HARD SPLASH!', `Crate lost - ${lost ? '-' + lost + ' dollars' : 'no cash to take'} - heat up`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    if (this.crateMesh) this.crateMesh.visible = false;
    this.endRun(false);
  }

  private onTouchdown() {
    const r = this.ringList[this.target];
    const sink = Math.max(0, -this.vy);
    const flat = Math.abs(this.roll) < 0.35 && Math.abs(this.vy * 0.045) < 0.2;
    const hard = sink > HARD_SINK || this.speed > HARD_SPEED || Math.abs(this.roll) >= 0.5;
    const inRing = r && Math.hypot(this.px - r.x, this.pz - r.z) < RING_R;
    if (hard) { this.hardSplash(); return; }
    if (!inRing) {
      this.game.hud.toast('OFF THE MARK', 'Landed outside the ring - fly the crate back on');
      this.vy = 5; this.wasAir = false; return; // bounce back up, same target
    }
    const soft = sink <= SOFT_SINK && this.speed <= SOFT_SPEED && flat;
    const gentle = sink <= 2 && this.speed <= 14 && flat;
    const pay = gentle ? PAY.petty * 2 : PAY.petty;
    this.landings++;
    if (soft) this.softs++;
    r.done = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'seaplane soft landing' });
    this.game.hud.toast(soft ? 'SOFT LANDING!' : 'LANDED', `Ring ${this.landings}/4 - +${pay} dollars${gentle ? ' (gentle - double!)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.vy = 5; this.wasAir = false;
    if (this.landings >= 4) { this.finishRun(); return; }
    this.target++;
    this.recolorRings();
    const nr = this.ringList[this.target];
    this.game.bus.emit('mission', { kind: 'objective', id: 'seaplane-crate-run', text: `Ring ${this.target + 1} of 4` });
    this.game.hud.toast('NEXT RING', `Fly to ring ${this.target + 1} - ${Math.round(Math.hypot(nr.x - this.px, nr.z - this.pz))}m away`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear || this.running;
    this.planeGroup.visible = camNear || this.running;
    if (!camNear && !this.running) { this.setHud(''); return; }
    if (!this.running) {
      const nearPlayer = Math.hypot(p.position.x - CX, p.position.z - CZ) < 10;
      if (!this.openHours()) {
        if (nearPlayer) this.setHud('SEAPLANE CRATE RUN - opens 11:00-18:00');
        else this.setHud('');
        return;
      }
      if (nearPlayer && !g.dead && !p.vehicle && !(g as any).flying) {
        (g as any).interact?.offer({
          id: 'seaplane-crate-run-start', x: CX - 4, y: 1, z: CZ - 11, r: 7, priority: 5, vehicleOk: true,
          label: `Fly the crate - ${PAY.petty} dollars entry, 4 soft landings pay ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      if (nearPlayer) this.setHud(`SEAPLANE CRATE RUN - W/S throttle, A/D steer, land soft - entry ${PAY.petty} dollars`);
      else this.setHud('');
      this.syncPlaneMesh(dt);
      return;
    }
    // --- run live ---
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', `${this.landings} of 4 rings banked`); this.endRun(false); return; }
    if (g.dead) { this.endRun(false, true); return; }
    if (g.input.pressed('KeyF')) { this.endRun(false); return; }
    const d = Math.min(dt, 0.05);
    const inp = g.input;
    if (inp.down('KeyW')) this.throttle = Math.min(1, this.throttle + 0.55 * d);
    if (inp.down('KeyS')) this.throttle = Math.max(0, this.throttle - 0.75 * d);
    const steer = inp.axis('KeyA', 'KeyD');
    const pitchIn = inp.axis('ArrowDown', 'ArrowUp');
    const spdTarget = 4 + this.throttle * 28;
    this.speed += (spdTarget - this.speed) * Math.min(1, 1.4 * d);
    this.heading += steer * 1.5 * d * Math.min(1, this.speed / 10);
    this.roll += (-steer * 0.5 - this.roll) * Math.min(1, 6 * d);
    const vyTarget = this.grounded ? 0 : (this.throttle - 0.5) * 13 + pitchIn * 9;
    this.vy += (vyTarget - this.vy) * Math.min(1, 3.5 * d);
    // keep the run in the clearing area: gently turn back toward home
    const homeD = Math.hypot(this.px - CX, this.pz - CZ);
    if (homeD > 240) {
      const want = Math.atan2(CX - this.px, CZ - this.pz);
      let off = want - this.heading; off = Math.atan2(Math.sin(off), Math.cos(off));
      this.heading += Math.max(-1, Math.min(1, off)) * 0.9 * d;
    }
    this.px += Math.sin(this.heading) * this.speed * d;
    this.pz += Math.cos(this.heading) * this.speed * d;
    if (!this.grounded) this.py += this.vy * d;
    const surf = this.groundY(this.px, this.pz) + 1.1;
    if (!this.grounded && this.py <= surf) {
      this.py = surf;
      this.grounded = true;
      if (this.wasAir) this.onTouchdown();
      if (!this.running) return;
    } else if (this.grounded) {
      this.py = surf;
      if (this.speed > 15) { this.grounded = false; this.vy = 2; this.wasAir = true; }
    }
    if (!this.grounded) this.wasAir = true;
    this.syncPlaneMesh(d);
    // player rides with the plane
    p.position.copy(this.planeGroup.position);
    p.mesh.visible = false;
    try { p.body.setTranslation({ x: this.px, y: this.py + Player.HALF_H + Player.RADIUS, z: this.pz }, false); } catch { /* body optional */ }
    // pulse the target ring colour
    this.pulseT -= d;
    if (this.pulseT <= 0) {
      this.pulseT = 0.3; this.pulseOn = !this.pulseOn;
      _c.setHex(this.pulseOn ? 0xffd23f : 0xffffff);
      this.rings.setColorAt(this.target, _c);
    }
    const r = this.ringList[this.target];
    if (r) {
      this.blip.x = r.x; this.blip.z = r.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
    }
    this.setHud(`CRATE RUN ${this.landings}/4 - RING ${this.target + 1} ${r ? Math.round(Math.hypot(r.x - this.px, r.z - this.pz)) + 'm' : ''} - ${Math.ceil(this.timeLeft)}s - THR ${Math.round(this.throttle * 100)}%`);
  }

  dispose() {
    this.disposed = true;
    if (this.running) this.endRun(false, true);
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.planeGroup);
    this.planeGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).seaplaneCrateRun;
  }
}
