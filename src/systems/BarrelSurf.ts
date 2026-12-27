import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Barrel Surf: ride the barrel, not the wave. Walk to any barrel, dive in,
// then the barrel rolls on its own - shift your weight WITH the roll
// (A / D, or the stick) to keep it turning: that holds the lip back, builds
// the pot, and fills a ride-out meter that ends the wave clean on the
// barrel. Shift AGAINST the roll and stability drains to a capsize.
// Every second inside the barrel also pays more, but the lip closes; bail
// clean (tap the prompt) before it shuts for PAY.petty + the pot you built,
// or stay too long and wipe out: -10 s and the wave is lost. Five clean
// bails bank PAY.petty on top. The barrel remembers your line: every barrel
// is open from the start, a fresh barrel in the same direction as your last
// leg pays double, surfing a barrel twice in one run pays half, and a bail
// against the flow costs 10 s - so plan a route, do not chase the next blip.
// On foot, 10:00-17:00, 3 minutes, 5 bails.
const CX = 234, CZ = 124; // start ring on the pavement of street x = 246; waves run down that pavement
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 17;
const RUN_TIME = 180;
const ACCENT = 0x35e0ff;
const WAVES: { x: number; z: number }[] = [
  { x: 234, z: 124 }, { x: 234, z: 116 }, { x: 234, z: 132 }, { x: 234, z: 140 }, { x: 234, z: 148 },
];

export class BarrelSurf implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // wave, lip, neon, cones: run only
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: WAVES[0].x, z: WAVES[0].z, color: '#35e0ff', size: 9 };
  private ring: InstHandle | null = null;
  private foam: InstHandle | null = null;
  private barrelRings: InstHandle[] = [];
  private wave: THREE.Group;
  private lip!: THREE.Mesh;
  private lipMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false });
  private surfer: THREE.Group;
  private geos: THREE.BufferGeometry[] = [];
  private boatsLinked = false;
  // run state
  private active = false;
  private inBarrel = false;
  private curIdx = 0;   // barrel the wave mesh / foam is showing
  private rideIdx = 0;  // barrel being surfed right now
  private runT = 0;
  private clean = 0;
  private resolved = 0;
  private stay = 0;
  private pot = 0;
  private lipT = 0;
  private lipAcc = 0;
  private idleWave = 0;
  // the barrel's own roll: it turns on its own, the player shifts with it
  private roll = 0; private rollV = 0; private shift = 0;
  private stability = 1; private rideOut = 0; private goodSec = 0;
  private rollDir = 0; private rodeOut = false;
  private static readonly RIDE_OUT_NEED = 3.5;
  // line memory: which barrels were cleanly bailed, and the direction of the last leg
  private visited: boolean[] = [false, false, false, false, false];
  private lastIdx = -1;
  private lastDirX = 0;
  private lastDirZ = 1;
  private hasDir = false;
  // scratch for the predicted bail for the barrel being ridden
  private pvMult = 1;
  private pvAgainst = false;
  private pvRepeat = false;

  constructor(private game: Game) {
    (game as any).barrelSurf = this;
    this.group.name = 'barrel-surf';
    this.runGroup.name = 'barrel-surf-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    try { this.boatsLinked = this.game.feature<any>('Boats') != null; } catch { this.boatsLinked = false; }
    try { void (game as any).weather?.raining; } catch { /* local wave mesh is the fallback */ }
    this.buildDressing();
    this.wave = this.buildWave();
    this.surfer = this.buildSurfer();
    this.surfer.visible = false;
    this.runGroup.add(this.wave);
    this.group.add(this.surfer);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: ACCENT, owner: this.group });
    this.foam = inst.add('ringThin', { x: WAVES[0].x, y: 0.06, z: WAVES[0].z, scale: 5, color: 0xffffff, owner: this.group });
    for (let i = 0; i < WAVES.length; i++) {
      this.barrelRings.push(inst.add('ring', { x: WAVES[i].x, y: 0.07, z: WAVES[i].z, scale: 4.2, color: ACCENT, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    this.placeWave(WAVES[0].x, WAVES[0].z);
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    return mesh;
  }

  private buildDressing() {
    // Stay while idle: stall, lamp, crates and barrels stay on the pavement
    // west of the waves (x 233, street x = 246). Waves run down x = 234.
    props.add(this.group, 'stall', { x: 233, z: 119, rotY: Math.PI / 2, text: 'BARREL CLUB', color: 0x6b7d8a });
    props.add(this.group, 'lamp', { x: 233, z: 123 });
    props.add(this.group, 'crates', { x: 233, z: 115.5, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: 233, z: 126.5, rotY: -0.3 });
    // Run only: neon and cones appear with a wave.
    props.add(this.runGroup, 'neon', { x: 234, y: 4.2, z: 136, text: 'BARREL', color: ACCENT });
    props.add(this.runGroup, 'cones', { x: 232, z: 136.5, rotY: 0.2 });
  }

  // One wave mesh: a curling shell (open cylinder) plus a lip that closes in.
  private buildWave(): THREE.Group {
    const g = new THREE.Group(); g.name = 'barrel-wave';
    const shellGeo = new THREE.CylinderGeometry(4.2, 4.2, 7, 14, 1, true, Math.PI * 0.15, Math.PI * 1.15);
    shellGeo.rotateZ(Math.PI / 2); // axis along x (width of the wave)
    shellGeo.rotateX(Math.PI / 2); // open side up, curl facing +z
    this.geos.push(shellGeo);
    const shell = new THREE.Mesh(shellGeo, mats.std({ color: 0x1d7fa8, roughness: 0.35, metalness: 0.1, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
    shell.castShadow = false; shell.position.y = 0.6;
    const base = new THREE.PlaneGeometry(7.4, 6.4).rotateX(-Math.PI / 2);
    this.geos.push(base);
    const face = new THREE.Mesh(base, mats.std({ color: 0x2fa8c9, roughness: 0.5, metalness: 0.05 }));
    face.castShadow = false; face.position.y = -0.4;
    const lipGeo = new THREE.TorusGeometry(4.2, 0.28, 8, 16, Math.PI * 0.7);
    this.geos.push(lipGeo);
    this.lip = new THREE.Mesh(lipGeo, this.lipMat);
    this.lip.castShadow = false;
    this.lip.position.set(0, 0.6, 0); this.lip.rotation.set(0, Math.PI / 2, Math.PI * 0.15);
    g.add(shell, face, this.lip);
    return g;
  }

  private buildSurfer(): THREE.Group {
    const g = new THREE.Group(); g.name = 'barrel-surfer';
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(0.55, 0.14, 2.1); board.translate(0, 0.1, 0); parts.push(board);
    const body = new THREE.BoxGeometry(0.5, 1.0, 0.45); body.translate(0, 0.7, -0.2); parts.push(body);
    const head = new THREE.BoxGeometry(0.4, 0.4, 0.4); head.translate(0, 1.45, -0.2); parts.push(head);
    const arm = new THREE.BoxGeometry(0.14, 0.14, 1.1); arm.translate(0, 1.15, 0.4); parts.push(arm);
    g.add(this.merged(parts, mats.std({ color: 0xffd23f, roughness: 0.4, metalness: 0.3, emissive: 0xffd23f, emissiveIntensity: 0.2 })));
    return g;
  }

  private placeWave(x: number, z: number) {
    this.wave.position.set(x, 0, z);
    this.surfer.position.set(x, 0.2, z - 1.2);
  }

  // Rings show the line at a glance: fresh barrels glow cyan, bailed ones turn
  // amber (surfing one again pays half), the ridden barrel pulses red.
  private refreshRings() {
    for (let i = 0; i < this.barrelRings.length; i++) {
      const h = this.barrelRings[i]; if (!h) continue;
      h.setVisible(true);
      if (this.inBarrel && i === this.rideIdx) h.setColor(0xff4444);
      else if (this.active && this.visited[i]) h.setColor(0xff9f2a);
      else h.setColor(ACCENT);
    }
  }

  // Predict what bailing barrel idx now would pay, from the line memory.
  // Fills pvMult / pvAgainst / pvRepeat and returns the payout.
  private calcLine(idx: number): number {
    this.pvRepeat = this.active && this.visited[idx];
    this.pvAgainst = false;
    this.pvMult = this.pvRepeat ? 0.5 : 1;
    if (this.lastIdx >= 0 && idx !== this.lastIdx) {
      const dx = WAVES[idx].x - WAVES[this.lastIdx].x;
      const dz = WAVES[idx].z - WAVES[this.lastIdx].z;
      const len = Math.hypot(dx, dz);
      if (len > 0.01 && this.hasDir) {
        const dot = (dx / len) * this.lastDirX + (dz / len) * this.lastDirZ;
        if (!this.pvRepeat && dot > 0.5) this.pvMult = 2;
        if (dot < -0.5) this.pvAgainst = true;
      }
    }
    return Math.round((PAY.petty + this.pot) * this.pvMult);
  }

  private flowName(): string {
    if (!this.hasDir) return 'no flow yet';
    if (Math.abs(this.lastDirX) > Math.abs(this.lastDirZ)) return this.lastDirX > 0 ? 'east' : 'west';
    return this.lastDirZ > 0 ? 'south' : 'north';
  }

  private hour() { return this.game.gfx.timeOfDay; }
  private open() { const h = this.hour(); return h >= OPEN_H && h < CLOSE_H; }
  private raining() { try { return (this.game as any).weather?.raining === true; } catch { return false; } }
  busy(): boolean { return this.active; }

  private lipLimit(): number {
    // Later barrels close faster; rain roughens every lip.
    return (14 - this.rideIdx) * (this.raining() ? 0.85 : 1);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('BARREL SURF CLOSED', `Opens ${OPEN_H}:00`); return; }
    this.active = true; this.inBarrel = false; this.curIdx = 0; this.rideIdx = 0; this.resolved = 0; this.clean = 0;
    this.runT = RUN_TIME; this.stay = 0; this.pot = 0; this.lipT = 0; this.lipAcc = 0;
    this.roll = 0; this.rollV = 0; this.shift = 0; this.stability = 1; this.rideOut = 0; this.goodSec = 0; this.rollDir = 0; this.rodeOut = false;
    for (let i = 0; i < this.visited.length; i++) this.visited[i] = false;
    this.lastIdx = -1; this.hasDir = false; this.pvMult = 1; this.pvAgainst = false; this.pvRepeat = false;
    this.placeWave(WAVES[0].x, WAVES[0].z);
    this.surfer.visible = false;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'barrel-surf', text: 'Ride 5 barrels in a flowing line - bail before the lip shuts' });
    this.game.hud.toast('BARREL SURF', 'Any barrel, any order - keep flowing for double, repeats pay half');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.inBarrel = false; this.surfer.visible = false;
    this.refreshRings();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'barrel-surf' });
    if (!ok) this.game.hud.toast('SURF OVER', `${this.clean} of 5 clean bails`);
  }

  private dive(idx: number) {
    if (!this.active || this.inBarrel || idx < 0 || idx >= WAVES.length) return;
    this.inBarrel = true; this.rideIdx = idx; this.curIdx = idx; this.stay = 0; this.pot = 0; this.lipT = 0; this.lipAcc = 0;
    this.roll = 0; this.rollV = 0; this.shift = 0; this.stability = 1; this.rideOut = 0; this.goodSec = 0; this.rollDir = 0; this.rodeOut = false;
    this.placeWave(WAVES[idx].x, WAVES[idx].z);
    this.surfer.visible = true;
    this.refreshRings();
    this.calcLine(idx);
    const line = this.pvRepeat ? 'Again - half pay' : this.pvAgainst ? 'Against the flow - 10s on bail' : this.pvMult === 2 ? 'Flowing - double on bail' : 'Shift with the roll - against it capsizes you';
    this.game.hud.toast(`IN BARREL ${idx + 1}`, line);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private bail() {
    if (!this.active || !this.inBarrel) return;
    const idx = this.rideIdx;
    const pay = this.calcLine(idx);
    const repeat = this.pvRepeat, against = this.pvAgainst, mult = this.pvMult;
    // Remember the leg for the next bail: direction from the last clean barrel.
    if (this.lastIdx >= 0 && idx !== this.lastIdx) {
      const dx = WAVES[idx].x - WAVES[this.lastIdx].x;
      const dz = WAVES[idx].z - WAVES[this.lastIdx].z;
      const len = Math.hypot(dx, dz);
      if (len > 0.01) { this.lastDirX = dx / len; this.lastDirZ = dz / len; this.hasDir = true; }
    }
    this.visited[idx] = true;
    this.lastIdx = idx;
    this.inBarrel = false; this.surfer.visible = false;
    this.clean++; this.resolved++;
    if (against) this.runT -= 10;
    this.game.bus.emit('cash', { amount: pay, reason: 'barrel bail' });
    const note = this.rodeOut ? 'rode out the wave on the barrel' : repeat ? 'repeat - half pay' : against ? 'against the flow - 10s lost' : mult === 2 ? 'flowing - double pay' : 'clean';
    this.rodeOut = false;
    this.game.hud.toast('CLEAN BAIL', `+${pay} dollars (${note}) - ${this.clean} of 5 clean`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.refreshRings();
    if (this.resolved >= 5) {
      if (this.clean >= 5) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'barrel gig' });
        this.game.hud.toast('BARREL GIG', `+${PAY.petty} dollars - all five clean`);
      }
      this.stop(this.clean >= 5);
    } else if (this.runT <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `${this.clean} of 5 clean bails`); }
  }

  private wipeout(capsize = false) {
    this.inBarrel = false; this.surfer.visible = false; this.resolved++;
    this.runT -= 10;
    // A wipeout does not move the line: the next bail still compares to the last clean one.
    this.game.hud.toast(capsize ? 'CAPSIZE' : 'WIPEOUT', capsize ? 'Shifted against the roll - 10 seconds lost, line unchanged' : 'The lip shut - 10 seconds lost, line unchanged');
    this.audio('/assets/audio/kenney-impact-sounds/splash_001.ogg');
    this.refreshRings();
    if (this.resolved >= 5 || this.runT <= 0) this.stop(false);
  }

  private audio(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: { x: CX, y: 1, z: CZ } }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // The barrel rolls on its own. Shifting with the roll keeps it turning,
  // holds the lip back and fills the ride-out meter; shifting against it
  // drains stability to a capsize. Returns false when the ride ends here.
  private stepRoll(d: number): boolean {
    const raw = this.game.input.axis('KeyA', 'KeyD');
    this.shift += (raw - this.shift) * Math.min(1, d * 10);
    const drive = Math.sin(this.game.time * 1.9 + this.rideIdx * 1.3) * 2 + Math.sin(this.game.time * 3.7) * 0.6;
    this.rollV += (drive * 1.4 - this.roll * 8 - this.rollV * 1.6 + this.shift * 2.2) * d;
    this.roll += this.rollV * d;
    if (this.roll > 1.2) { this.roll = 1.2; this.rollV = Math.min(0, this.rollV); }
    if (this.roll < -1.2) { this.roll = -1.2; this.rollV = Math.max(0, this.rollV); }
    const src = Math.abs(this.rollV) > 0.35 ? this.rollV : drive;
    this.rollDir = Math.abs(src) < 0.2 ? 0 : src > 0 ? 1 : -1;
    const align = this.shift * this.rollDir;
    if (this.rollDir !== 0 && align > 0.15) {           // with the roll
      this.stability = Math.min(1, this.stability + 0.35 * d);
      this.rideOut += d; this.pot += d * 9; this.goodSec += d;
    } else if (this.rollDir !== 0 && align < -0.15) {  // against the roll
      this.stability -= d * (0.3 + Math.abs(this.shift) * 0.35);
      this.rideOut = Math.max(0, this.rideOut - d * 1.5);
    } else {                                            // hands off: slowly unsettles
      this.stability -= 0.03 * d;
    }
    if (this.stability <= 0) { this.stability = 0; this.wipeout(true); return false; }
    if (this.rideOut >= BarrelSurf.RIDE_OUT_NEED) { this.rodeOut = true; this.bail(); return false; }
    return true;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      // Idle: only the start ring and the stall/crates mark the spot.
      for (const h of this.barrelRings) h.setVisible(false);
      this.ring?.set(CX, 0.1, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring?.setVisible(true);
      this.foam?.setVisible(false);
      this.setHud('');
      this.offerStart();
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `${this.clean} of 5 clean bails`); return; }
    // Between bails the wave follows the nearest barrel, so any barrel is a
    // live target and the player plans the next leg instead of a fixed blip.
    if (!this.inBarrel) {
      const p = this.game.player.position;
      let best = 0, bestD = Infinity;
      for (let i = 0; i < WAVES.length; i++) {
        const d2 = (p.x - WAVES[i].x) ** 2 + (p.z - WAVES[i].z) ** 2;
        if (d2 < bestD) { bestD = d2; best = i; }
      }
      this.curIdx = best;
    }
    const w = WAVES[this.curIdx];
    this.placeWave(w.x, w.z);
    this.wave.rotation.y = Math.sin(this.game.time * 0.9 + this.curIdx) * 0.12;
    this.foam?.set(w.x, 0.06, w.z, 5.5 + Math.sin(this.game.time * 4) * 0.4);
    this.foam?.setVisible(true);
    this.ring?.set(w.x, 0.1, w.z, this.inBarrel ? 3 : 4.2);
    this.ring?.setColor(this.inBarrel ? 0xff4444 : ACCENT);
    this.blip.x = w.x; this.blip.z = w.z;
    this.game.frameBlips.push(this.blip);
    if (this.inBarrel) {
      if (!this.stepRoll(d)) return;   // capsize or rode out: stepRoll ended the ride
      // 1 Hz lip check: each second pays more, the lip closes a little more.
      // Shifting with the roll most of the last second holds the lip back.
      this.lipAcc += d;
      if (this.lipAcc >= 1) {
        this.lipAcc = 0;
        if (this.goodSec < 0.5) {
          this.stay++;
          this.pot += 10 + this.stay * 4;
          this.lipT = this.stay / this.lipLimit();
          if (this.lipT >= 1) { this.wipeout(); return; }
        }
        this.goodSec = 0;
      }
      this.wave.rotation.z = this.roll * 0.35;
      this.surfer.position.set(w.x + this.shift * 0.7, 0.2 + Math.sin(this.game.time * 6) * 0.12, w.z - 1.2);
      this.surfer.rotation.z = this.roll * 0.55 + this.shift * 0.15 + this.lipT * 0.3;
      this.lip.rotation.x = Math.PI * 0.15 + this.lipT * 0.85 + this.roll * 0.1;
      this.lipMat.opacity = 0.55 + this.lipT * 0.45;
      const pay = this.calcLine(this.rideIdx);
      const warn = this.pvRepeat ? 'REPEAT x0.5' : this.pvAgainst ? 'AGAINST FLOW -10s' : this.pvMult === 2 ? 'FLOW x2' : 'FLOW x1';
      const rollTxt = this.rollDir > 0 ? 'ROLL RIGHT - shift right' : this.rollDir < 0 ? 'ROLL LEFT - shift left' : 'ROLL CALM';
      this.setHud(`BARREL ${this.rideIdx + 1} BANK ${pay} ${warn} ${rollTxt} STAB ${Math.round(this.stability * 100)}% OUT ${this.rideOut.toFixed(1)}/${BarrelSurf.RIDE_OUT_NEED} LIP ${Math.round(this.lipT * 100)}% ${Math.ceil(this.runT)}s`);
      this.offerBail(w.x, w.z);
    } else {
      this.wave.rotation.z = 0;
      this.lip.rotation.x = Math.PI * 0.15 + Math.sin(this.game.time * 1.4) * 0.1;
      this.lipMat.opacity = 0.7;
      const flow = this.hasDir ? `FLOW ${this.flowName().toUpperCase()}` : 'PICK ANY BARREL - FIRST LEG SETS THE FLOW';
      this.setHud(`BAILS ${this.resolved}/5  CLEAN ${this.clean}  ${flow}  ${Math.ceil(this.runT)}s`);
      for (let i = 0; i < WAVES.length; i++) this.offerDive(i, WAVES[i].x, WAVES[i].z);
    }
  }

  private offerStart() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49) return;
    (this.game as any).interact?.offer({
      id: 'barrel-surf-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
      label: this.open() ? `Surf 5 barrels - ${PAY.petty} dollars a clean bail` : `Barrel Surf opens ${OPEN_H}:00`,
      act: () => this.start(),
    });
  }

  private offerDive(idx: number, x: number, z: number) {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 > 16) return;
    const label = this.visited[idx] ? `Dive barrel ${idx + 1} again - half pay` : `Dive barrel ${idx + 1}`;
    (this.game as any).interact?.offer({
      id: `barrel-surf-dive-${idx}`, x, y: 1, z, r: 4, priority: 4,
      label, act: () => this.dive(idx),
    });
  }

  private offerBail(x: number, z: number) {
    const p = this.game.player.position;
    if ((p.x - x) ** 2 + (p.z - z) ** 2 > 36) return;
    const pay = this.calcLine(this.rideIdx);
    const tag = this.pvRepeat ? ' - repeat, half pay' : this.pvAgainst ? ' - against the flow, -10s' : this.pvMult === 2 ? ' - flowing, double' : '';
    (this.game as any).interact?.offer({
      id: 'barrel-surf-bail', x, y: 1, z, r: 6, priority: 5,
      label: `BAIL CLEAN - bank ${pay} dollars${tag}`,
      act: () => this.bail(),
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, inBarrel: this.inBarrel,
      barrel: this.curIdx + 1, riding: this.rideIdx + 1, clean: this.clean, resolved: this.resolved,
      stay: this.stay, pot: this.pot, visited: this.visited.filter(Boolean).length,
      lastBarrel: this.lastIdx + 1, hasDir: this.hasDir, flow: this.flowName(),
      lip: Math.round(this.lipT * 100) / 100, roll: Math.round(this.roll * 100) / 100, shift: Math.round(this.shift * 100) / 100,
      stability: Math.round(this.stability * 100) / 100, rideOut: Math.round(this.rideOut * 100) / 100, rollDir: this.rollDir,
      timeLeft: Math.max(0, Math.round(this.runT)),
      open: this.open(), boatsLinked: this.boatsLinked,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    this.lipMat.dispose();
    this.ring?.remove(); this.foam?.remove();
    for (const h of this.barrelRings) h.remove();
    this.barrelRings.length = 0;
    this.hud?.remove();
    delete (this.game as any).barrelSurf;
  }
}
