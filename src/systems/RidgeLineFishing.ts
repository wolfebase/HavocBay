import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -675, CZ = 1852;            // stall on the gentle north slope
const HOLE_X = -663, HOLE_Z = 1852;    // 12 m east of the stall: the fishing hole
const NEAR = 300, NEED = 6, RUN_S = 360, OPEN_H = 7, CLOSE_H = 16;
const HOLE_R = 2.5, STILL_R = 1.3, ESCAPE_R = 4.5;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function ground(game: Game, x: number, z: number, fb: number): number {
  try { const y = game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return fb;
}
function isWater(game: Game, x: number, z: number): boolean {
  try { return game.city?.isWater?.(x, z) === true; } catch { return false; }
}
function waterLevel(game: Game, x: number, z: number): number | null {
  try { const y = game.city?.waterLevel?.(x, z); return typeof y === 'number' && Number.isFinite(y) ? y : null; } catch { return null; }
}

/** Ridge Line Fishing - the float drifts with the wind off the hole, so you reel only while it is
 *  still over the hole and let it drift back. Reeling a drifting float spools the line and loses
 *  the fish. Land 6 fish in 6 minutes (07:00-16:00) for PAY.gig. */
export class RidgeLineFishing implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private caught!: InstBatch;
  private blip: Blip = { x: HOLE_X, z: HOLE_Z, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRing = -1;
  private disposed = false;
  private gy = 8.7; private holeX = HOLE_X; private holeZ = HOLE_Z; private holeY = 9.2;
  private rodTip = new THREE.Vector3();
  private floatMesh = new THREE.Group();
  private fishMesh!: THREE.Mesh;
  private lineGeo!: THREE.BufferGeometry;
  private line!: THREE.Line;
  private linePos = new Float32Array(6);
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private active = false;
  private state: 'idle' | 'wait' | 'bite' = 'idle';
  private landed = 0;
  private timeLeft = 0;
  private waitT = 0;
  private biteT = 0;
  private reels = 0;
  private fx = HOLE_X;
  private fz = HOLE_Z;
  private checkAcc = 0;
  private shown = false;

  constructor(private game: Game) {
    (game as any).ridgeLineFishing = this;
    this.group.name = 'ridge-line-fishing';
    game.gfx.scene.add(this.group);
    this.gy = ground(game, CX, CZ, 8.7);
    this.findWater();
    this.caught = inst.batch('sphere', NEED, { owner: this.group, base: _m.clone().makeScale(0.55, 0.35, 0.9) });
    this.caught.count = 0;
    this.build();
    this.ring = inst.add('ring', { x: this.holeX, y: this.holeY + 0.08, z: this.holeZ, scale: HOLE_R, color: 0x3cdc5a, owner: this.group });
    for (let i = 0; i < NEED; i++) this.caught.setColorAt(i, _c.setHSL(0.55 - i * 0.06, 0.55, 0.45));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ridgeline', name: 'FISHING', glyph: 'F', bg: '#1d7a4a',
      rows: () => [{ t: 'Ridge Line Fishing', s: this.active ? `${this.landed}/${NEED} fish - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - reel only when still, ${PAY.gig} dollars`, c: '#a8ffb0' },
        { t: 'Start a session', s: `${NEED} fish in ${RUN_S / 60} minutes`, act: () => this.start() }],
    });
  }

  /** Nearest real water within 36 m of the hole spot, else the prop fallback at HOLE_X/HOLE_Z. */
  private findWater() {
    for (let r = 4; r <= 36; r += 4) {
      for (let a = 0; a < 8; a++) {
        const x = HOLE_X + Math.cos(a * Math.PI / 4) * r, z = HOLE_Z + Math.sin(a * Math.PI / 4) * r;
        if (isWater(this.game, x, z)) { this.holeX = x; this.holeZ = z; this.holeY = waterLevel(this.game, x, z) ?? ground(this.game, x, z, 9) + 0.35; return; }
      }
    }
    this.holeX = HOLE_X; this.holeZ = HOLE_Z;
    this.holeY = ground(this.game, this.holeX, this.holeZ, 8.7) + 0.35;
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: Math.PI / 2, text: 'RIDGE LINE FISH', color: 0x2f9e5b });
    props.add(this.group, 'neon', { x: CX + 2.2, y: gy + 4.2, z: CZ, rotY: Math.PI / 2, text: 'FISH', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: CX, y: gy, z: CZ + 4, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX - 3.5, y: gy, z: CZ + 3.2, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 3.5, y: gy, z: CZ - 3.4, rotY: -0.2, color: 0x2f6fd8 });
    props.add(this.group, 'bench', { x: CX + 3.2, y: gy, z: CZ + 3.4, rotY: -Math.PI / 2 });
    // Rod leaning on the stall, tip toward the hole.
    const rodGroup = new THREE.Group();
    rodGroup.position.set(CX + 3, gy, CZ);
    rodGroup.rotation.z = 1.05;
    const rodGeo = new THREE.CylinderGeometry(0.02, 0.04, 3.4, 7);
    this.myGeos.push(rodGeo);
    const rod = new THREE.Mesh(rodGeo, mats.std({ color: 0x6a4a26, roughness: 0.7 }));
    rod.position.y = 1.7; rod.castShadow = false;
    rodGroup.add(rod);
    const reelGeo = new THREE.BoxGeometry(0.16, 0.22, 0.12);
    this.myGeos.push(reelGeo);
    const reel = new THREE.Mesh(reelGeo, mats.std({ color: 0xd8c83a, metalness: 0.6, roughness: 0.35 }));
    reel.position.set(0.09, 0.7, 0); reel.castShadow = false;
    rodGroup.add(reel);
    this.group.add(rodGroup);
    this.rodTip.set(CX + 5.0, gy + 2.4, CZ + 0.3);
    // Float: red-and-white bobber (two small meshes, animated by position only).
    const floatBody = new THREE.CylinderGeometry(0.13, 0.13, 0.26, 10);
    this.myGeos.push(floatBody);
    const body = new THREE.Mesh(floatBody, mats.std({ color: 0xf2f2f2, roughness: 0.4 }));
    const tipGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.2, 6);
    this.myGeos.push(tipGeo);
    const tip = new THREE.Mesh(tipGeo, mats.basic({ color: 0xff3838 }));
    tip.position.y = 0.22;
    this.floatMesh.add(body, tip);
    this.floatMesh.position.set(this.holeX, this.holeY + 0.1, this.holeZ);
    this.floatMesh.visible = false;
    this.group.add(this.floatMesh);
    // Live fish under the float during a bite: merged body + tail.
    const bodyGeo = new THREE.SphereGeometry(0.22, 8, 6).scale(1.6, 0.7, 0.55);
    const tailGeo = new THREE.ConeGeometry(0.14, 0.3, 6).rotateZ(Math.PI / 2).translate(-0.45, 0, 0);
    const fishGeo = mergeGeometries([bodyGeo, tailGeo], false);
    bodyGeo.dispose(); tailGeo.dispose();
    if (fishGeo) {
      this.myGeos.push(fishGeo);
      this.fishMesh = new THREE.Mesh(fishGeo, mats.std({ color: 0x4a9ec2, roughness: 0.5, metalness: 0.4 }));
      this.fishMesh.castShadow = false; this.fishMesh.visible = false;
      this.group.add(this.fishMesh);
    }
    // Fishing line: rod tip to float.
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    this.myGeos.push(this.lineGeo);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf0f0e0, transparent: true, opacity: 0.65 });
    this.myMats.push(lineMat);
    this.line = new THREE.Line(this.lineGeo, lineMat);
    this.line.frustumCulled = false; this.line.visible = false;
    this.group.add(this.line);
    // Caught fish row on the crates, revealed one per landed fish.
    if (this.caught) for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(CX - 3.5 + i * 0.85, gy + 0.55, CZ + 3.2);
      this.caught.setMatrixAt(i, _m);
    }
  }

  private open(): boolean { const h = this.game.gfx?.timeOfDay ?? 10; return h >= OPEN_H && h < CLOSE_H; }
  private distHole(): number { return Math.hypot(this.fx - this.holeX, this.fz - this.holeZ); }
  private still(): boolean { return this.distHole() < STILL_R; }

  start() {
    if (this.active) return;
    if (!this.open()) { this.game.hud?.toast?.('FISHING CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player?.vehicle) return;
    this.active = true; this.landed = 0; this.timeLeft = RUN_S; if (this.caught) this.caught.count = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-line-fishing', text: `Land ${NEED} fish - reel only when still` });
    this.game.hud?.toast?.('RIDGE LINE FISHING', `${NEED} fish in ${RUN_S / 60} minutes - watch the float`);
    this.cast();
  }

  private cast() {
    this.state = 'wait';
    this.fx = this.holeX + (Math.random() - 0.5); this.fz = this.holeZ + (Math.random() - 0.5);
    this.waitT = 3 + Math.random() * 6;
    this.floatMesh.visible = true; this.line.visible = true;
    this.checkAcc = 0;
  }

  private windVec(): { x: number; z: number; speed: number } {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && Number.isFinite(w.x) && Number.isFinite(w.z)) return { x: w.x, z: w.z, speed: Math.hypot(w.x, w.z) };
    return { x: 1.5, z: 0.8, speed: 1.7 };   // calm fallback: gentle drift, still playable
  }

  private endBite(spooled: boolean) {
    this.state = 'idle';
    this.floatMesh.visible = false; this.line.visible = false;
    if (this.fishMesh) this.fishMesh.visible = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    if (spooled) this.game.hud?.toast?.('SPOOLED!', 'Reeling a drifting float loses the fish - 10 seconds');
    else this.game.hud?.toast?.('DRIFT MISS', 'The float drifted off the hole - 10 seconds');
  }

  private land() {
    this.landed++; if (this.caught) this.caught.count = this.landed;
    this.state = 'idle';
    this.floatMesh.visible = false; this.line.visible = false;
    if (this.fishMesh) this.fishMesh.visible = false;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ridge line fish' });
    this.game.hud?.toast?.('FISH LANDED', `${this.landed}/${NEED} - +${PAY.petty} dollars`);
    if (this.landed >= NEED) this.finish(true);
  }

  private finish(win: boolean) {
    this.active = false; this.state = 'idle';
    this.floatMesh.visible = false; this.line.visible = false;
    if (this.fishMesh) this.fishMesh.visible = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ridge line fishing gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ridge-line-fishing', text: `${NEED} fish landed - +${PAY.gig} dollars` });
      this.game.hud?.toast?.('FULL STRINGER!', `${NEED} fish - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ridge-line-fishing', text: `${this.landed}/${NEED} fish - time up` });
      this.game.hud?.toast?.('TIME UP', `${this.landed}/${NEED} fish - no gig payout`);
    }
  }

  stop() { this.active = false; this.state = 'idle'; this.floatMesh.visible = false; this.line.visible = false; if (this.fishMesh) this.fishMesh.visible = false; this.setHud(''); }
  busy(): boolean { return this.active; }

  private reel() {
    if (!this.active || this.state !== 'bite') return;
    if (!this.still()) { this.endBite(true); return; }
    this.reels++;
    this.game.hud?.toast?.('REELING', `${this.reels}/3 - keep it still`);
    if (this.reels >= 3) this.land();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const shown = this.active || (this.open() && this.game.player && !this.game.player.vehicle && Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 12);
    if (shown && !this.shown) { /* blip handled below */ }
    this.shown = shown;
    if (shown) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    // Drift: wind pushes, a gentle current returns the float toward the hole.
    if (this.active && this.state !== 'idle') {
      const w = this.windVec();
      const push = Math.min(0.9, w.speed * 0.18);
      const dxh = this.holeX - this.fx, dzh = this.holeZ - this.fz, dh = Math.hypot(dxh, dzh) || 1;
      const back = Math.min(0.9, 0.2 + dh * 0.22);   // current wins once the float leaves the hole: it drifts back
      this.fx += (w.x / (w.speed || 1) * push + dxh / dh * back) * d;
      this.fz += (w.z / (w.speed || 1) * push + dzh / dh * back) * d;
      this.floatMesh.position.set(this.fx, this.holeY + 0.1 + Math.sin(this.game.time * 2.2) * 0.05, this.fz);
      this.linePos[0] = this.rodTip.x; this.linePos[1] = this.rodTip.y; this.linePos[2] = this.rodTip.z;
      this.linePos[3] = this.fx; this.linePos[4] = this.floatMesh.position.y; this.linePos[5] = this.fz;
      (this.lineGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      if (this.state === 'wait') {
        this.waitT -= d;
        if (this.distHole() > 5) { this.game.hud?.toast?.('FLOAT BLOWN OUT', 'The wind took the float - cast again'); this.state = 'idle'; this.floatMesh.visible = false; this.line.visible = false; }
        else if (this.waitT <= 0) {
          if (this.distHole() <= HOLE_R) { this.state = 'bite'; this.biteT = 12; this.reels = 0; if (this.fishMesh) { this.fishMesh.visible = true; this.fishMesh.position.set(this.fx, this.holeY - 0.15, this.fz); } this.game.hud?.toast?.('BITE!', 'Reel only while the float is still over the hole'); this.checkAcc = 0; }
          else this.waitT = 3;   // fish only bite over the hole: let the float drift back
        }
      } else {
        if (this.fishMesh) { this.fishMesh.position.set(this.fx, this.holeY - 0.15 + Math.sin(this.game.time * 7) * 0.05, this.fz); this.fishMesh.rotation.y += d * 4; }
        this.biteT -= d;
        if (this.biteT <= 0) { this.endBite(false); }
        else {
          this.checkAcc += d;    // 1 Hz drift check, only while a fish is live
          if (this.checkAcc >= 1) { this.checkAcc = 0; if (this.distHole() > ESCAPE_R) this.endBite(false); }
        }
      }
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      const mid = this.state === 'bite' ? (this.still() ? 'STILL - REEL!' : 'DRIFTING - WAIT') : this.state === 'wait' ? 'FLOAT DRIFTING...' : 'CAST AGAIN';
      this.setHud(`FISH ${this.landed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${mid}`);
    } else {
      const p = this.game.player?.position;
      this.setHud(p && !this.game.player?.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 12 && this.open() ? `RIDGE LINE FISHING - ${NEED} fish, ${PAY.gig} dollars` : '');
    }
    // One offer per frame, on foot only.
    const p = this.game.player?.position;
    if (!p || this.game.player?.vehicle || this.game.dead) return;
    const nearStall = Math.hypot(p.x - CX, p.z - CZ) < 9;
    const offer = (this.game as any).interact?.offer;
    if (typeof offer !== 'function') return;
    if (this.active && this.state === 'bite') {
      offer({ id: 'ridge-line-fishing', x: this.holeX, y: this.holeY + 1, z: this.holeZ, r: 14, priority: 4,
        label: this.still() ? 'Reel - float is still!' : 'Reel - DRIFTING, wait!', act: () => this.reel() });
    } else if (this.active && nearStall) {
      offer({ id: 'ridge-line-fishing', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 3,
        label: this.state === 'wait' ? 'Float is out' : 'Cast - reel only when still', act: () => { if (this.state === 'idle') this.cast(); } });
    } else if (!this.active && nearStall) {
      offer({ id: 'ridge-line-fishing', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 3,
        label: this.open() ? `Start fishing - ${NEED} fish, ${PAY.gig} dollars` : `Fishing opens ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.start() });
    }
    // Hole ring: green still, amber drifting, red while a fish is live and drifting.
    const want = this.state === 'bite' && !this.still() ? 0xff3838 : this.state === 'bite' ? 0x3cdc5a : this.still() ? 0x3cdc5a : 0xffc833;
    if (want !== this.lastRing) { this.lastRing = want; this.ring.setColor(want); }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, landed: this.landed, state: this.state, still: this.still(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)), hole: { x: this.holeX, z: this.holeZ } };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myMats.length = 0;
    this.ring?.remove();
    this.caught?.dispose();
    this.hud?.remove();
    delete (this.game as any).ridgeLineFishing;
  }
}
