/**
 * S3311 - Summit Cable Drop, now the cable swings the load. Mount Havoc.
 * The swing is the clock: a coral mast carries a cable load on its own
 * pendulum, so you catch the load at the bottom of the swing, not at a
 * fixed post. The old switchback drop (feather the brake, land slow on
 * the pad for PAY.big) stays beside it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -820, CZ = -1060;
const SX = CX + 12, SZ = CZ; // drop gantry, 12 m off the mast
const MX = CX, MZ = CZ; // coral mast / swing pivot
const OPEN = 9, CLOSE = 19;
const ROUND_T = 180, NEAR2 = 600 * 600;
const MAX_SPEED = 16, PAD_MAX_SPEED = 6.5;
const SWING_T = 120, SWING_GOAL = 5, BOTTOM = 0.2, TOP = 0.42;
const SWING_LEN = 13, SWING_AMP = 0.55, SWING_OMEGA = 2.3;

const TRACK: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 16], [34, -10, 13.2], [44, 10, 10.8], [14, 32, 8.4],
  [46, 54, 6.2], [14, 76, 4.0], [40, 98, 1.4],
];
const BENDS = [2, 4, 6];
const BEND_SAFE = [7, 6, 5];

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SummitCableDrop implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private cart!: THREE.Mesh;
  private swing!: THREE.Group;
  private padRing!: InstHandle;
  private bendRings: InstHandle[] = [];
  private cable!: THREE.Line;
  private gy = 257;
  private disposed = false;
  private matStatic = mats.std({ vertexColors: true, roughness: 0.85 });
  private matGlow = mats.unique({ color: 0x2b0e08, emissive: 0xff6a4a, emissiveIntensity: 1.4, roughness: 0.4 });
  private matCable = mats.basic({ color: 0x2b2f36 });

  private mode: 'idle' | 'drop' | 'swing' = 'idle';
  private timeLeft = 0;
  private s = 0;
  private v = 0;
  private brake = 0;
  private segLens: number[] = [];
  private totalLen = 0;
  private bendHit: boolean[] = [false, false, false];
  private bendIdx = 0;
  private slowT = 0;
  private brakeAcc = 0;
  private swingPhase = 0;
  private theta = 0;
  private catches = 0;
  private catchCool = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ff9a2e', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).summitCableDrop = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'summit-cable-drop';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildTrack();
    this.build();
    this.makeCart();
    this.makeSwing();
    this.placeCart();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffc26e;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-summit-cable-drop') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 257;
  }

  private pt(i: number, out: THREE.Vector3): THREE.Vector3 {
    const t = TRACK[i];
    return out.set(SX + t[0], this.gy + t[2], SZ + t[1]);
  }

  private buildTrack() {
    this.segLens = [];
    this.totalLen = 0;
    for (let i = 0; i < TRACK.length - 1; i++) {
      const a = TRACK[i], b = TRACK[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      this.segLens.push(len); this.totalLen += len;
    }
  }

  private build() {
    // Six PropKit props: neon CABLE over the mast, lamp, floodlight, sign, crates, cones.
    props.add(this.group, 'neon', { x: MX, y: this.gy + 18.4, z: MZ, rotY: Math.PI / 2, text: 'CABLE', color: 0xff6a4a });
    props.add(this.group, 'lamp', { x: MX + 4, y: this.gy, z: MZ + 5, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: SX + 6, y: this.gy, z: SZ + 9, rotY: -0.5, color: 0xff9a2e });
    props.add(this.group, 'sign', { x: SX, y: this.gy, z: SZ + 3, rotY: Math.PI / 2, text: 'DROP\nSUMMIT', color: 0xff9a2e });
    props.add(this.group, 'crates', { x: SX + 7, y: this.gy, z: SZ - 7, rotY: 0.3 });
    props.add(this.group, 'cones', { x: SX - 4, y: this.gy, z: SZ + 11, rotY: 0.2, color: 0xff9a2e });

    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < TRACK.length; i++) pts.push(this.pt(i, new THREE.Vector3()));
    this.cable = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.matCable);
    this.cable.frustumCulled = false;
    this.group.add(this.cable);

    // Coral mast + track towers + pad, merged into one vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const topY = this.gy + 17;
    parts.push(part(new THREE.CylinderGeometry(0.32, 0.62, 17, 8), MX, this.gy + 8.5, MZ, 0, 0xff6a5e));
    parts.push(part(new THREE.CylinderGeometry(1.5, 1.8, 0.7, 10), MX, this.gy + 0.35, MZ, 0, 0x8a4a3f));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.45, 0.45), MX, topY - 1.1, MZ, 0, 0xff8a6a));
    parts.push(part(new THREE.BoxGeometry(0.45, 0.45, 3.2), MX, topY - 2.2, MZ, 0, 0xd85a4a));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      parts.push(part(new THREE.BoxGeometry(0.18, 4.2, 0.18), MX + Math.cos(a) * 1.1, this.gy + 3, MZ + Math.sin(a) * 1.1, -a, 0xc44a3e));
    }
    parts.push(part(new THREE.SphereGeometry(0.42, 8, 6), MX, topY + 0.3, MZ, 0, 0xffd27a));
    for (let i = 0; i < TRACK.length; i++) {
      const p = this.pt(i, new THREE.Vector3());
      const gx = this.ground(p.x, p.z);
      const h = Math.max(3, p.y - gx);
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.3, h, 6), p.x, gx + h / 2, p.z, 0, 0x5a6068));
      parts.push(part(new THREE.BoxGeometry(2.4, 0.3, 0.6), p.x, p.y + 0.25, p.z, 0, 0x8a6a40));
    }
    const pad = this.pt(TRACK.length - 1, new THREE.Vector3());
    parts.push(part(new THREE.CylinderGeometry(4.4, 4.9, 0.7, 14), pad.x, this.gy + 0.35, pad.z, 0, 0x7d838c));
    parts.push(part(new THREE.CylinderGeometry(3.4, 3.8, 0.4, 14), pad.x, this.gy + 0.9, pad.z, 0, 0x9aa0a8));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(0.5, 1.1, 0.5), pad.x + Math.cos(a) * 5.2, this.gy + 0.55, pad.z + Math.sin(a) * 5.2, a, 0xff9a2e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, this.matStatic);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.padRing = inst.add('ring', { x: pad.x, y: this.gy + 1.25, z: pad.z, scale: 4, color: 0xff9a2e, owner: this.group });
    for (const bi of BENDS) {
      const p = this.pt(bi, new THREE.Vector3());
      this.bendRings.push(inst.add('ring', { x: p.x, y: p.y - 1.6, z: p.z, scale: 2.4, color: 0x7fe8ff, owner: this.group }));
    }
  }

  private mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    return mesh;
  }

  private makeCart() {
    const parts = [
      part(new THREE.BoxGeometry(2.6, 1.4, 1.8), 0, -1.1, 0, 0, 0xd8322a),
      part(new THREE.BoxGeometry(2.7, 0.25, 1.9), 0, -0.28, 0, 0, 0x22262c),
      part(new THREE.BoxGeometry(2.2, 0.55, 1.82), 0, -0.62, 0, 0, 0x9adfff),
      part(new THREE.CylinderGeometry(0.28, 0.28, 0.2, 10), -0.8, -0.1, 0, 0, 0x111111),
      part(new THREE.CylinderGeometry(0.28, 0.28, 0.2, 10), 0.8, -0.1, 0, 0, 0x111111),
    ];
    this.cart = this.mergedMesh(parts, this.matStatic);
    this.group.add(this.cart);
  }

  private makeSwing() {
    // One pivot at the mast top: steel cable, load and lamp all swing together.
    this.swing = new THREE.Group();
    this.swing.position.set(MX, this.gy + 16.8, MZ);
    const cable = new THREE.Mesh(new THREE.BoxGeometry(0.09, SWING_LEN, 0.09), this.matCable);
    cable.position.y = -SWING_LEN / 2;
    this.swing.add(cable);
    const parts = [
      part(new THREE.BoxGeometry(1.7, 1.3, 1.3), 0, -SWING_LEN, 0, 0, 0xff6a4a),
      part(new THREE.BoxGeometry(1.9, 0.28, 1.5), 0, -SWING_LEN + 0.78, 0, 0, 0x8a4a3f),
      part(new THREE.BoxGeometry(1.3, 0.5, 1.35), 0, -SWING_LEN - 0.4, 0, 0, 0x5a6068),
    ];
    this.swing.add(this.mergedMesh(parts, this.matStatic));
    const glow = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.55), this.matGlow);
    glow.position.set(0, -SWING_LEN + 1.05, 0);
    this.swing.add(glow);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.38, 0.38), this.matGlow);
    lamp.position.set(1.15, -SWING_LEN + 0.55, 0);
    this.swing.add(lamp);
    this.group.add(this.swing);
  }

  private posAt(s: number, out: THREE.Vector3): THREE.Vector3 {
    let d = Math.max(0, Math.min(this.totalLen, s));
    for (let i = 0; i < this.segLens.length; i++) {
      if (d <= this.segLens[i]) {
        const t = d / this.segLens[i];
        const a = this.pt(i, _a);
        const b = this.pt(i + 1, _b);
        return out.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      }
      d -= this.segLens[i];
    }
    return this.pt(TRACK.length - 1, out);
  }

  private placeCart() {
    this.posAt(this.s, _v);
    this.cart.position.copy(_v);
    const ahead = this.posAt(Math.min(this.totalLen, this.s + 2), _b);
    this.cart.rotation.y = Math.atan2(ahead.x - _v.x, ahead.z - _v.z);
    this.cart.rotation.x = Math.atan2(ahead.y - _v.y, Math.hypot(ahead.x - _v.x, ahead.z - _v.z)) * 0.4;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private raining(): boolean { try { return (this.game as any).weather?.raining === true; } catch { return false; } }
  busy(): boolean { return this.mode !== 'idle'; }
  start() { if (this.mode === 'idle') this.startDrop(); }
  stop() { if (this.mode === 'drop') this.endDrop(false); else if (this.mode === 'swing') this.endSwing(false); }

  private startDrop() {
    if (this.mode !== 'idle') return;
    if (!this.open()) { this.game.hud.toast('SUMMIT CABLE DROP', `Opens ${OPEN}:00 - ${CLOSE}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.mode = 'drop'; this.timeLeft = ROUND_T;
    this.s = 0; this.v = 2; this.brake = 0; this.bendIdx = 0; this.slowT = 0; this.brakeAcc = 0;
    this.bendHit = [false, false, false];
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-cable-drop', text: 'Feather the brake through 3 switchbacks, land on the pad' });
    this.game.hud.toast('CABLE DROP', `Feather the brake - ${ROUND_T / 60} minutes, land slow on the pad`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private endDrop(ok: boolean) {
    if (this.mode !== 'drop') return;
    this.mode = 'idle'; this.brake = 0; this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-cable-drop' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'summit cable drop' });
      this.game.hud.toast('LANDED ON THE PAD', `+${PAY.big} dollars - smooth hands`);
      if (this.best < ROUND_T) { this.best = Math.max(1, Math.round(this.timeLeft)); try { localStorage.setItem('havocbay-summit-cable-drop', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-cable-drop' });
      this.game.hud.toast('DROP OVER', 'The cable returns to the gantry');
    }
    this.s = 0; this.v = 0; this.placeCart();
  }

  private startSwing() {
    if (this.mode !== 'idle') return;
    if (!this.open()) { this.game.hud.toast('SWING CATCH', `Opens ${OPEN}:00 - ${CLOSE}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'swing catch')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the swing catch`); return; }
    this.mode = 'swing'; this.timeLeft = SWING_T; this.catches = 0; this.catchCool = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-swing-catch', text: 'Catch the load at the bottom of the swing - 5 clean catches' });
    this.game.hud.toast('SWING CATCH', `Catch at the bottom - ${SWING_T} seconds, ${SWING_GOAL} clean catches pay ${PAY.job} dollars`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private catchLoad() {
    if (this.mode !== 'swing' || this.catchCool > 0) return;
    this.catchCool = 0.5;
    if (Math.abs(this.theta) <= BOTTOM) {
      this.catches++;
      this.matGlow.emissiveIntensity = 3;
      this.say('/assets/audio/kenney-interface-sounds/drop_002.ogg');
      if (this.catches >= SWING_GOAL) { this.endSwing(true); return; }
      this.game.hud.toast('CLEAN CATCH', `${this.catches}/${SWING_GOAL} - caught at the bottom`);
    } else if (Math.abs(this.theta) >= TOP) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('TOP CATCH', 'Caught at the top of the swing - 10 s lost');
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
    } else {
      this.game.hud.toast('OFF THE BOTTOM', 'Wait for the load to drop low, then catch');
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
  }

  private endSwing(ok: boolean) {
    if (this.mode !== 'swing') return;
    this.mode = 'idle'; this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-swing-catch' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'swing catch' });
      this.game.hud.toast('SWING BANKED', `+${PAY.job} dollars - five clean catches`);
      this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-swing-catch' });
      this.game.hud.toast('SWING OVER', `${this.catches}/${SWING_GOAL} clean catches - the load keeps swinging`);
    }
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(big, small);
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private brakeTap() { if (this.mode === 'drop') this.brake = Math.min(1, this.brake + 0.45); }

  private say(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ }
  }

  private segStart(i: number): number {
    let d = 0; for (let k = 0; k < i; k++) d += this.segLens[k]; return d;
  }

  private checkBrake() {
    if (this.bendIdx < BENDS.length) {
      const bi = BENDS[this.bendIdx];
      const at = this.segStart(bi - 1) + this.segLens[bi - 1] * 0.5;
      if (this.s >= at) {
        if (this.v > BEND_SAFE[this.bendIdx] + 2) {
          this.penalty('BEND TOO FAST', `Switchback ${this.bendIdx + 1} - 10 s lost, brake earlier`);
          this.brake = Math.max(this.brake, 0.7);
        } else if (this.v < 1.2 && this.brake > 0.65) {
          this.penalty('STALLED ON THE BEND', `Switchback ${this.bendIdx + 1} - 10 s lost, ease off`);
          this.v = 3.5; this.brake = 0.15;
        }
        this.bendHit[this.bendIdx] = true; this.bendIdx++;
      }
    }
    if (this.v < 0.8 && this.s > 4 && this.s < this.totalLen - 4) {
      this.slowT += 0.1;
      if (this.slowT > 2.5) {
        this.penalty('CABLE STALLED', 'Winch nudges you on - 10 s lost');
        this.v = 4; this.brake = 0.1; this.slowT = 0;
      }
    } else this.slowT = 0;
  }

  private stepDrop(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endDrop(false); return; }
    const held = this.game.input?.down('Space') || this.game.input?.down('KeyS');
    if (held) this.brake = Math.min(1, this.brake + 2.6 * d);
    else this.brake = Math.max(0, this.brake - 2.2 * d);
    this.v += (1.15 - this.brake * 8.5) * d;
    if (this.v < 0) this.v = 0;
    if (this.v > MAX_SPEED) this.v = MAX_SPEED;
    this.s += this.v * d;
    this.brakeAcc += d;
    if (this.brakeAcc >= 0.1) { this.brakeAcc = 0; this.checkBrake(); }
    this.placeCart();
    this.posAt(this.s, _v);
    this.game.player.position.set(_v.x, _v.y + 0.1, _v.z);
    this.game.player.facing = this.cart.rotation.y;
    if (this.s >= this.totalLen) {
      if (this.v > PAD_MAX_SPEED) {
        this.penalty('OVERSHOT THE PAD', 'Too hot on arrival - 10 s lost, rolling back');
        this.s = Math.max(0, this.totalLen - 10); this.v = 3; this.brake = 0.2;
      } else {
        this.posAt(this.totalLen, _v);
        this.game.player.position.set(_v.x, this.ground(_v.x, _v.z) + 0.1, _v.z);
        this.endDrop(true); return;
      }
    }
    const done = this.bendHit.filter(Boolean).length;
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`DROP ${done}/3 bends - ${mins}:${String(secs).padStart(2, '0')} - BRAKE ${Math.round(this.brake * 100)}% - ${Math.round(this.v)} m/s`);
    this.blip.x = _v.x; this.blip.z = _v.z;
    this.game.frameBlips.push(this.blip);
  }

  private stepSwing(d: number) {
    this.timeLeft -= d;
    this.catchCool = Math.max(0, this.catchCool - d);
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endSwing(false); return; }
    const bottom = Math.abs(this.theta) <= BOTTOM;
    this.setHud(`SWING ${this.catches}/${SWING_GOAL} clean - ${Math.ceil(this.timeLeft)}s${bottom ? ' - BOTTOM! CATCH' : this.raining() ? ' - WINDY' : ''}`);
    this.game.frameBlips.push(this.blip);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR2;
    if (!this.group.visible) return;

    // The pendulum always swings: idle for the show, faster in rain.
    this.swingPhase += d * (this.raining() ? SWING_OMEGA * 1.15 : SWING_OMEGA);
    this.theta = SWING_AMP * Math.sin(this.swingPhase);
    this.swing.rotation.z = -this.theta;
    this.matGlow.emissiveIntensity = 1.3 + (1 - Math.abs(this.theta) / SWING_AMP) * 1.4;

    if (this.mode === 'idle') {
      const pulse = 3.6 + Math.sin(this.game.time * 2.2) * 0.4;
      this.padRing.set(this.pt(TRACK.length - 1, _v).x, this.gy + 1.25, _v.z, pulse);
      this.padRing.setColor(0xff9a2e);
      this.cart.rotation.z = Math.sin(this.game.time * 1.1) * 0.02;
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStart = onFoot && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    const nearMast = onFoot && (p.x - MX) ** 2 + (p.z - MZ) ** 2 < 49;
    const nearLookout = onFoot && (p.x - (MX + 7)) ** 2 + (p.z - (MZ + 7)) ** 2 < 16;

    if (this.mode === 'idle') {
      this.setHud(nearMast && this.open() ? `SWING CATCH - ${SWING_GOAL} at the bottom, ${PAY.job} dollars` : nearStart && this.open() ? 'CABLE DROP - land slow on the pad' : '');
      if (nearStart) this.game.frameBlips.push(this.blip);
    } else if (this.mode === 'drop') this.stepDrop(d);
    else { this.blip.x = MX; this.blip.z = MZ; this.stepSwing(d); }

    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function') return;
    if (this.mode === 'idle') {
      if (nearStart) {
        if (this.open()) it.offer({
          id: 'summit-cable-drop-start', x: SX, y: this.gy + 1, z: SZ, r: 6, priority: 3,
          label: `Ride the cable drop - land in ${ROUND_T / 60} min, ${PAY.big} dollars`,
          act: () => this.startDrop(),
        });
        else it.offer({
          id: 'summit-cable-drop-closed', x: SX, y: this.gy + 1, z: SZ, r: 6, priority: 3,
          label: `Cable Drop opens ${OPEN}:00`, act: () => this.game.hud.toast('CABLE DROP', `Opens ${OPEN}:00 - ${CLOSE}:00`),
        });
      }
      if (nearMast) {
        if (this.open()) it.offer({
          id: 'summit-swing-catch-start', x: MX, y: this.gy + 1, z: MZ, r: 6, priority: 3,
          label: `Swing Catch - ${PAY.petty} dollars, ${SWING_GOAL} bottom catches pay ${PAY.job} dollars`,
          act: () => this.startSwing(),
        });
        else it.offer({
          id: 'summit-swing-catch-closed', x: MX, y: this.gy + 1, z: MZ, r: 6, priority: 3,
          label: `Swing Catch opens ${OPEN}:00`, act: () => this.game.hud.toast('SWING CATCH', `Opens ${OPEN}:00 - ${CLOSE}:00`),
        });
      }
      if (nearLookout) it.offer({
        id: 'summit-lookout', x: MX + 7, y: this.gy + 1, z: MZ + 7, r: 4, priority: 1,
        label: 'Summit lookout - Mount Havoc',
        act: () => this.game.hud.toast('MOUNT HAVOC SUMMIT', this.best ? `Best drop with ${this.best} s left - catch the swing below` : 'Drop down the switchbacks, or catch the swinging load'),
      });
    } else if (this.mode === 'drop') {
      this.posAt(this.s, _v);
      it.offer({
        id: 'summit-cable-drop-brake', x: _v.x, y: _v.y + 1, z: _v.z, r: 8, priority: 5,
        label: 'Brake tap - feather it through the bends', act: () => this.brakeTap(),
      });
    } else if (nearMast) {
      it.offer({
        id: 'summit-swing-catch', x: MX, y: this.gy + 1, z: MZ, r: 7, priority: 5,
        label: Math.abs(this.theta) <= BOTTOM ? 'Catch the load - BOTTOM of the swing!' : 'Catch the load - wait for the bottom',
        act: () => this.catchLoad(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.mode !== 'idle', visible: this.group.visible, mode: this.mode,
      timeLeft: Math.round(this.timeLeft), s: Math.round(this.s), v: Math.round(this.v * 10) / 10,
      brake: Math.round(this.brake * 100) / 100, bends: this.bendHit.filter(Boolean).length,
      catches: this.catches, theta: Math.round(this.theta * 100) / 100,
      open: this.open(), raining: this.raining(), gy: this.gy, totalLen: Math.round(this.totalLen), best: this.best,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mode = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.cable) this.cable.geometry.dispose();
    this.matGlow.dispose();
    this.padRing?.remove();
    for (const h of this.bendRings) h.remove();
    this.hud?.remove();
    delete (this.game as any).summitCableDrop;
  }
}
