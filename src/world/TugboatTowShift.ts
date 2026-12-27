/**
 * S3712 - Tugboat Tow Shift, rebuilt as a bollard tow front on the quay
 * at (-629, -50; 07:00-15:00). The fun is: the current is the tow - a
 * barge only hooks while the current swings it sideways, so you hook on
 * the swing, not on the bell. A dead-water hook costs 10 s. Four hooks
 * pay PAY.job (each barge pays PAY.petty, a heavy barge double). The
 * tug is a real Boat ('tug-a') moored in the water at x < -650 and the
 * run stays in open water. At rest: the quay dressing, the TOW sign and
 * one ring (<= 3 m) - barges and the rope only exist during a run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { Boat, BOAT_DEFS } from '../entities/Boat';

const CX = -629, CZ = -50; // quay strip, ground y 0, flat
const HOME = { x: -672, z: -50 }; // tug mooring, open water x < -650
const NEAR = 300;
const ROUND = 90, TOTAL = 4;
const STOPS: { x: number; z: number }[] = [
  { x: -672, z: -110 }, { x: -705, z: -80 }, { x: -690, z: -20 }, { x: -720, z: 30 },
];
const HEAVY = [false, true, false, true];
const BARGE_COLOURS = [0xd84a3a, 0x3a7ad8, 0xd8a83a, 0x3ad88a];
const _seat = new THREE.Vector3();

type Phase = 'idle' | 'await' | 'carry';

export class TugboatTowShift implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private tug: Boat | null = null;
  private barges: THREE.Mesh[] = [];
  private rope: THREE.Mesh;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private phase: Phase = 'idle';
  private idx = 0;
  private hooked = 0;
  private timeLeft = 0;
  private carryT = 0;
  private hookCd = 0;
  private shifts = 0;
  private prevCamDist = 6.5;
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.8 });
  private lampMat = mats.unique({ color: 0x221100, emissive: 0xffb42a, emissiveIntensity: 1.4 });
  private sweep = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).tugboatTowShift = this;
    this.group.name = 'tugboat-tow-shift';
    game.gfx.scene.add(this.group);
    this.buildQuay();
    this.buildBarges();
    this.rope = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 1), mats.std({ color: 0x222222, roughness: 0.6 }));
    this.rope.name = 'tug-tow-rope'; this.rope.castShadow = false; this.rope.visible = false;
    this.myGeos.push(this.rope.geometry);
    this.group.add(this.rope);
    try {
      const def = BOAT_DEFS.find((d) => d.id === 'tug-a') ?? BOAT_DEFS[0];
      this.tug = new Boat(game, def, new THREE.Vector3(HOME.x, 0, HOME.z), Math.PI / 2);
      this.tug.moored = true;
    } catch (e) { console.warn('tugboat tow shift: tug spawn failed', e); }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'You went down mid-tow'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tug-tow', name: 'TUG TOW', glyph: 'T', bg: '#b05018',
        rows: () => [
          { t: 'Tugboat Tow Shift', s: this.active ? `Barge ${this.idx + 1}/${TOTAL} - ${Math.ceil(this.timeLeft)}s left` : '07:00-15:00, hook on the swing', c: '#ffd23f' },
          { t: 'Rent the tug', s: this.active ? 'Tow live' : `Rent ${PAY.petty} dollars, 4 hooks pay ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 15; }
  private play(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(HOME.x, 2, HOME.z) }); } catch { /* optional */ }
  }

  /** Barge i swings sideways with the current; hookable only mid-swing. */
  private swinging(i: number): boolean { return Math.abs(Math.sin(this.game.time * 0.9 + i * 1.7)) > 0.55; }
  private swingX(i: number): number { return Math.sin(this.game.time * 0.9 + i * 1.7) * 3.4; }

  private buildQuay() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) => {
      if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
      const n = geo.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
      geo.translate(x, y, z); parts.push(geo.toNonIndexed());
    };
    // Quay edge trim + faded paint strip along the front.
    part(new THREE.BoxGeometry(0.6, 0.3, 34), -647, 0.15, CZ, 0, 0, 0, 0x8d8f88);
    part(new THREE.BoxGeometry(16, 0.06, 1.2), -637, 0.03, CZ + 3, 0, 0, 0, 0xb89a3a);
    // Rusted bollard row along the quay edge.
    for (let i = 0; i < 5; i++) {
      const z = CZ - 12 + i * 6;
      part(new THREE.BoxGeometry(1.1, 0.25, 1.1), -647, 0.12, z, 0, 0, 0, 0x5a4632);
      part(new THREE.CylinderGeometry(0.34, 0.4, 0.9, 10), -647, 0.7, z, 0, 0, 0, 0x8a4a28);
      part(new THREE.CylinderGeometry(0.44, 0.44, 0.22, 10), -647, 1.25, z, 0, 0, 0, 0x3a2e22);
    }
    // Weathered tow post with crossarm.
    part(new THREE.BoxGeometry(0.5, 4.2, 0.5), -634, 2.1, -55, 0, 0, 0, 0x7a6a52);
    part(new THREE.BoxGeometry(2.4, 0.25, 0.25), -634, 4.1, -55, 0, 0, 0, 0x5e5240);
    part(new THREE.BoxGeometry(0.7, 0.5, 0.7), -634, 0.25, -55, 0, 0, 0, 0x4a4034);
    // Sodium beacon pole on the quay edge.
    part(new THREE.CylinderGeometry(0.12, 0.16, 5.5, 8), -646, 2.75, -58, 0, 0, 0, 0x6a6e74);
    part(new THREE.BoxGeometry(0.5, 0.4, 0.5), -646, 5.6, -58, 0, 0, 0, 0x3a3e44);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.mergedMat);
    mesh.name = 'tug-tow-quay'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // One unique emissive material: beacon lamp, tow lamp and the sweep arm.
    const lampGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.myGeos.push(lampGeo);
    const beacon = new THREE.Mesh(lampGeo, this.lampMat);
    beacon.position.set(-646, 5.9, -58); beacon.castShadow = false;
    const towLamp = new THREE.Mesh(lampGeo, this.lampMat);
    towLamp.position.set(-634, 4.35, -55); towLamp.castShadow = false;
    this.group.add(beacon, towLamp);
    this.sweep.position.set(-646, 5.75, -58);
    const armGeo = new THREE.BoxGeometry(4, 0.1, 0.3);
    this.myGeos.push(armGeo);
    const arm = new THREE.Mesh(armGeo, this.lampMat);
    arm.position.x = 2; arm.castShadow = false;
    this.sweep.add(arm);
    this.group.add(this.sweep);
    // PropKit dressing (6 max): sign, stall, lamp, floodlight, crates, cones.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'TUG TOW\n07:00-15:00', color: 0xffb42a });
    props.add(this.group, 'stall', { x: CX + 5, z: CZ - 4, rotY: Math.PI / 2, text: 'TOW DESK', color: 0xd8542a });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 4 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 5, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 5, rotY: 0.4 });
    props.add(this.group, 'cones', { x: -642, z: CZ, rotY: Math.PI / 2 });
  }

  private buildBarges() {
    for (let i = 0; i < TOTAL; i++) {
      const parts: THREE.BufferGeometry[] = [];
      const part = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
        const n = geo.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
        for (let j = 0; j < n; j++) a.set([c.r, c.g, c.b], j * 3);
        geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
        geo.translate(x, y, z); parts.push(geo.toNonIndexed());
      };
      part(new THREE.BoxGeometry(8, 1.4, 14), 0, 0.2, 0, 0x4a5058);
      part(new THREE.BoxGeometry(7.2, 0.4, 12.6), 0, 1.1, 0, 0x9aa2ad);
      if (HEAVY[i]) part(new THREE.BoxGeometry(6.4, 2.8, 7), 0, 2.5, -1.2, BARGE_COLOURS[i]);
      else part(new THREE.BoxGeometry(6.4, 1.6, 7), 0, 2.1, -1.2, BARGE_COLOURS[i]);
      part(new THREE.BoxGeometry(6.4, 1.1, 3.4), 0, 1.85, 4.6, BARGE_COLOURS[i]);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.mergedMat);
      mesh.name = `tug-tow-barge-${i}`; mesh.castShadow = false; mesh.visible = false; // run only, in the water
      mesh.position.set(STOPS[i].x, -0.5, STOPS[i].z);
      this.group.add(mesh);
      this.barges.push(mesh);
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle || !this.tug) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('TUG TOW', 'Go to the TOW sign first'); return; }
    if (!this.openHours()) { this.game.hud.toast('TOW DOCK CLOSED', 'Open 07:00-15:00'); return; }
    if (!charge(this.game, PAY.petty, 'tug rental')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.idx = 0; this.hooked = 0; this.timeLeft = ROUND; this.phase = 'await'; this.hookCd = 0; this.carryT = 0;
    this.tug.reset(); this.enter();
    this.game.bus.emit('mission', { kind: 'start', id: 'tugboat-tow-shift', text: `Hook 4 barges on the swing - finish pays ${PAY.job}` });
    this.game.hud.toast('TUGBOAT RENTED', `Hook on the swing - dead water costs 10 seconds`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private enter() {
    const g = this.game, b = this.tug!;
    this.active = true; b.driver = 'player'; b.moored = false; b.body.wakeUp();
    (g as any).flying = b; (g as any).boating = b;
    g.player.body.setEnabled(false);
    this.prevCamDist = g.camDist; g.camDist = 6;
    g.camYaw = b.yaw + Math.PI;
  }

  private exit() {
    const g = this.game, p = g.player, b = this.tug;
    if (!b) return;
    const y = Math.max(0.2, g.city.heightAt(CX, CZ));
    p.body.setEnabled(true);
    p.body.setTranslation({ x: CX, y: y + 0.9, z: CZ }, true);
    p.velocity.set(0, 0, 0); p.position.set(CX, y + 0.9, CZ); p.mesh.visible = true;
    b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.moored = true;
    (g as any).flying = null; (g as any).boating = null; (g as any).craftExitT = g.time;
    g.camDist = this.prevCamDist;
    this.active = false; this.phase = 'idle'; this.rope.visible = false;
    for (const m of this.barges) m.visible = false;
  }

  private endShift(ok: boolean, why: string) {
    if (!this.active) return;
    this.exit();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tugboat-tow-shift', text: `${this.hooked}/${TOTAL} barges hooked` });
    this.game.hud.toast(ok ? 'TOW COMPLETE' : 'TOW OVER', why, 4);
    this.setHud('');
  }

  /** Tap hook: counts only while the current swings the barge sideways. */
  private hookAttempt() {
    if (!this.active || this.phase !== 'await' || this.hookCd > 0 || this.idx >= TOTAL) return;
    this.hookCd = 0.5;
    if (!this.swinging(this.idx)) {
      this.timeLeft -= 10; this.hookCd = 2;
      this.game.hud.toast('DEAD WATER!', 'No swing - 10 seconds lost. Wait for the current.');
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.4);
      return;
    }
    const pay = HEAVY[this.idx] ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: HEAVY[this.idx] ? 'heavy barge tow' : 'barge tow' });
    this.game.hud.toast(HEAVY[this.idx] ? 'HEAVY BARGE HOOKED!' : `BARGE ${this.idx + 1} HOOKED`, `On the swing - +${pay} dollars`);
    this.hooked++;
    this.phase = 'carry'; this.carryT = 0;
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.4);
  }

  private advance() {
    this.idx++; this.rope.visible = false;
    if (this.idx >= TOTAL) {
      this.exit();
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tugboat tow shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tugboat-tow-shift', text: `4 barges hooked on the swing - +${PAY.job} dollars` });
      this.game.hud.toast('TOW BANKED!', `All 4 hooked - +${PAY.job} dollars`, 5);
      this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      this.setHud('');
      return;
    }
    this.phase = 'await';
  }

  fixedUpdate(dt: number) {
    const b = this.tug; if (!b) return;
    if (this.active && this.phase !== 'idle') {
      const inp = this.game.input;
      if (this.game.dead) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
      else {
        b.input.throttle = inp.axis('KeyS', 'KeyW');
        b.input.steer = inp.axis('KeyA', 'KeyD');
        b.input.brake = inp.down('Space');
        b.input.boost = inp.down('ShiftLeft');
      }
    } else { b.input.throttle = 0; b.input.steer = 0; }
    b.fixedUpdate(dt, this.game.time);
  }

  private followBarge(i: number, dist: number) {
    const b = this.tug, m = this.barges[i]; if (!b || !m) return;
    const back = b.yaw + Math.PI;
    m.position.set(b.position.x + Math.sin(back) * dist, -0.5 + Math.sin(this.game.time * 1.4 + i) * 0.08, b.position.z + Math.cos(back) * dist);
    m.rotation.set(0, b.yaw + Math.PI * 0.08 * Math.sin(this.game.time * 0.9 + i * 1.7), 0);
  }

  private updateRope() {
    const b = this.tug, m = this.barges[this.idx];
    if (!b || !m) return;
    const back = b.yaw + Math.PI;
    const sx = b.position.x + Math.sin(b.yaw) * (b.hl - 1), sz = b.position.z + Math.cos(b.yaw) * (b.hl - 1);
    const ex = m.position.x - Math.sin(back) * 6, ez = m.position.z - Math.cos(back) * 6;
    this.rope.position.set((sx + ex) / 2, 0.4, (sz + ez) / 2);
    this.rope.scale.set(1, 1, Math.max(1, Math.hypot(ex - sx, ez - sz)));
    this.rope.rotation.y = Math.atan2(ex - sx, ez - sz);
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud(''); return;
    }
    this.visible = true; this.group.visible = true;
    // One moving thing at rest: beacon sweep + lamp pulse (one unique material).
    this.sweep.rotation.y = g.time * 1.2;
    const raining = (g as any).weather?.raining === true;
    this.lampMat.emissiveIntensity = (raining ? 2.2 : 1.2) + Math.sin(g.time * 3) * 0.5;
    if (this.tug) this.tug.syncMesh(dt);
    for (const m of this.barges) m.visible = this.active;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(g.time * 3) * 0.3);
      this.ring.setColor(this.openHours() ? 0xffd23f : 0x888888);
      this.ring.setVisible(true);
      if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8; g.frameBlips.push(this.blip); }
      const p = g.player.position;
      if (!g.dead && !g.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 8) {
        (g as any).interact?.offer({
          id: 'tugboat-tow-rent', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: this.openHours() ? `Rent the tug - hook 4 on the swing, finish pays ${PAY.job} dollars` : 'Tow dock closed - open 07:00-15:00',
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    const b = this.tug!, p = g.player;
    const seat = b.local(0, b.def.seatY, -b.hl * 0.1, _seat);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true; p.facing = b.yaw;
    p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = b.yaw;
    this.timeLeft -= dt; this.hookCd = Math.max(0, this.hookCd - dt);
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the tide came in'); return; }
    if (g.input.pressed('KeyF') || g.dead) { this.endShift(false, g.dead ? 'You went down mid-tow' : 'You left the tug'); return; }
    if (this.phase === 'await') {
      const m = this.barges[this.idx], stop = STOPS[this.idx];
      if (!m || !stop) { this.endShift(false, 'No more stops'); return; }
      const swing = this.swinging(this.idx);
      m.position.set(stop.x + this.swingX(this.idx), -0.5 + Math.sin(g.time * 1.3 + this.idx) * 0.08, stop.z);
      m.rotation.set(0, Math.sin(g.time * 0.9 + this.idx * 1.7) * 0.16, Math.sin(g.time * 0.9 + this.idx * 1.7) * 0.05);
      this.ring.set(m.position.x, 0.06, m.position.z, 3);
      this.ring.setColor(swing ? 0x3cdc5a : HEAVY[this.idx] ? 0x39c8ff : 0xffd23f);
      this.ring.setVisible(true);
      this.blip.x = m.position.x; this.blip.z = m.position.z; this.blip.color = swing ? '#3cdc5a' : '#ffd23f'; this.blip.size = 10;
      g.frameBlips.push(this.blip);
      if (!g.dead && Math.hypot(b.position.x - m.position.x, b.position.z - m.position.z) < 18) {
        (g as any).interact?.offer({
          id: 'tugboat-tow-hook', x: m.position.x, y: 1, z: m.position.z, r: 18, priority: 6, vehicleOk: true,
          label: swing ? `Hook barge ${this.idx + 1}/${TOTAL} - SWINGING!${HEAVY[this.idx] ? ' HEAVY, double pay' : ''}` : `Wait for the swing - barge ${this.idx + 1}/${TOTAL} (dead water costs 10 s)`,
          act: () => this.hookAttempt(),
        });
      }
      const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
      this.setHud(`BARGE ${this.idx + 1}/${TOTAL} - ${this.hooked} hooked - ${mm}:${String(ss).padStart(2, '0')} left${swing ? ' - SWINGING, hook now!' : ' - wait for the swing'}`);
      return;
    }
    // carry: tow the hooked barge for a beat, then the next one swings in.
    this.carryT += dt;
    this.followBarge(this.idx, 14);
    this.rope.visible = true; this.updateRope();
    this.ring.set(this.barges[this.idx].position.x, 0.06, this.barges[this.idx].position.z, 3);
    this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
    this.blip.x = this.barges[this.idx].position.x; this.blip.z = this.barges[this.idx].position.z; this.blip.color = '#3cdc5a'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    this.setHud(`TOWING BARGE ${this.idx + 1} - ${Math.ceil(this.timeLeft)}s left`);
    if (this.carryT >= 1.6) this.advance();
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, phase: this.phase, idx: this.idx,
      hooked: this.hooked, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.openHours(), shifts: this.shifts, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.tug && (this.game as any).boating === this.tug) {
      try { this.game.player.body.setEnabled(true); } catch { /* already free */ }
      (this.game as any).flying = null; (this.game as any).boating = null;
    }
    try { this.tug?.dispose(); } catch { /* already gone */ }
    this.tug = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    for (const geo of this.myGeos) geo.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tugboatTowShift;
  }
}
