import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -1800, CZ = -1200;
const START_X = -1792, DEST_X = -1852; // 60 m west along the track
const TRACK_Z = -1200;
const STALL_X = -1792, STALL_Z = -1212; // 12 m off the track
const NEAR = 300;
const BEAT = 0.9; // seconds between whistles
const WALK_SPEED = 2.2;
const MAX_MULES = 4;
const CRATE_COLORS = [new THREE.Color(0xc98a3a), new THREE.Color(0x9ab84a), new THREE.Color(0xd8543a), new THREE.Color(0x3aa0c9)];

interface Part { geo: THREE.BufferGeometry; color: number; x: number; y: number; z: number; rx?: number; ry?: number; rz?: number }

function tinted(part: Part): THREE.BufferGeometry {
  const g = part.geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(part.color);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (part.rx) g.rotateX(part.rx);
  if (part.ry) g.rotateY(part.ry);
  if (part.rz) g.rotateZ(part.rz);
  g.translate(part.x, part.y, part.z);
  return g;
}

function muleGeometry(tone: number, pack: number): THREE.BufferGeometry | null {
  const dark = new THREE.Color(tone).multiplyScalar(0.62).getHex();
  const parts: Part[] = [
    { geo: new THREE.BoxGeometry(1.5, 0.72, 0.62), color: tone, x: 0, y: 1.18, z: 0 },
    { geo: new THREE.BoxGeometry(0.5, 0.55, 0.5), color: tone, x: 0.72, y: 1.62, z: 0, rz: -0.5 },
    { geo: new THREE.BoxGeometry(0.55, 0.26, 0.26), color: dark, x: 1.05, y: 1.92, z: 0, rz: -0.15 },
    { geo: new THREE.BoxGeometry(0.08, 0.28, 0.1), color: dark, x: 0.92, y: 2.18, z: 0.12 },
    { geo: new THREE.BoxGeometry(0.08, 0.28, 0.1), color: dark, x: 0.92, y: 2.18, z: -0.12 },
    { geo: new THREE.BoxGeometry(0.4, 0.5, 0.4), color: dark, x: -0.82, y: 1.3, z: 0 },
    { geo: new THREE.BoxGeometry(0.14, 0.78, 0.14), color: dark, x: 0.55, y: 0.39, z: 0.22 },
    { geo: new THREE.BoxGeometry(0.14, 0.78, 0.14), color: dark, x: 0.55, y: 0.39, z: -0.22 },
    { geo: new THREE.BoxGeometry(0.14, 0.78, 0.14), color: dark, x: -0.55, y: 0.39, z: 0.22 },
    { geo: new THREE.BoxGeometry(0.14, 0.78, 0.14), color: dark, x: -0.55, y: 0.39, z: -0.22 },
    { geo: new THREE.BoxGeometry(0.7, 0.34, 0.52), color: pack, x: -0.1, y: 1.72, z: 0 },
    { geo: new THREE.BoxGeometry(0.74, 0.08, 0.56), color: 0x6b4a28, x: -0.1, y: 1.9, z: 0 },
  ];
  const geos = parts.map(tinted);
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return merged;
}

export class MuleWhistleTrain implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private muleMeshes: THREE.Mesh[] = [];
  private muleGeos: THREE.BufferGeometry[] = [];
  private muleX: number[] = [];
  private muleOff: number[] = []; // scatter offset across track (z)
  private delivered: boolean[] = [false, false, false, false];
  private crates!: InstBatch;
  private startRing!: InstHandle;
  private destRing!: InstHandle;
  private beatT = 0;
  private lastWhistle = -10;
  private penalty = 0;
  private walkPhase = 0;
  private walking = false;
  private acc1 = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DEST_X, z: TRACK_Z, color: '#ffb340', size: 9 };
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).muleWhistleTrain = this;
    this.group.name = 'mule-whistle-train';
    this.game.gfx.scene.add(this.group);
    const gy = this.ground(START_X, TRACK_Z);
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, STALL_Z), z: STALL_Z, rotY: Math.PI, text: 'MULES', color: 0xd8922a });
    props.add(this.group, 'neon', { x: STALL_X, y: this.ground(STALL_X, STALL_Z) + 4.2, z: STALL_Z + 1.3, rotY: Math.PI, text: 'MULES', color: 0xffb340 });
    props.add(this.group, 'crates', { x: STALL_X + 3.2, y: this.ground(STALL_X + 3.2, STALL_Z), z: STALL_Z, rotY: 0.3, color: 0xc98a3a });
    props.add(this.group, 'lamp', { x: START_X + 2, y: this.ground(START_X + 2, TRACK_Z - 2.5), z: TRACK_Z - 2.5 });
    props.add(this.group, 'lamp', { x: DEST_X - 2, y: this.ground(DEST_X - 2, TRACK_Z - 2.5), z: TRACK_Z - 2.5 });
    this.startRing = inst.add('ring', { x: START_X, y: gy + 0.06, z: TRACK_Z, scale: 3, color: 0xffb340, owner: this.group });
    this.destRing = inst.add('ring', { x: DEST_X, y: this.ground(DEST_X, TRACK_Z) + 0.06, z: TRACK_Z, scale: 3, color: 0x4ddc6a, owner: this.group });
    const tones = [0x9a6b42, 0x7d5a38, 0xa87c52, 0x8a5f3c];
    const packs = [0x2f8f5b, 0x2a6fd8, 0xc0392b, 0xd8922a];
    for (let i = 0; i < MAX_MULES; i++) {
      const geo = muleGeometry(tones[i], packs[i]);
      if (!geo) continue;
      this.muleGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'mule';
      this.group.add(mesh);
      this.muleMeshes.push(mesh);
      this.muleX.push(START_X - i * 6);
      this.muleOff.push(0);
    }
    this.crates = inst.batch('box', MAX_MULES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.85, 0.85, 0.85) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.placeAll();
  }

  private ground(x: number, z: number): number {
    const city = (this.game as any).city;
    return typeof city?.heightAt === 'function' ? city.heightAt(x, z) : 0;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private placeAll() {
    for (let i = 0; i < this.muleMeshes.length; i++) this.placeMule(i);
  }

  private placeMule(i: number) {
    const mesh = this.muleMeshes[i]; if (!mesh) return;
    const x = this.muleX[i], z = TRACK_Z + this.muleOff[i];
    const y = this.ground(x, z) + (this.walking ? Math.abs(Math.sin(this.walkPhase + i * 1.7)) * 0.06 : 0);
    mesh.position.set(x, y, z);
    mesh.rotation.y = Math.PI / 2; // head towards -x (west)
    if (this.crates && this.crates.handles[i]) {
      this._e.set(0, Math.PI / 2, 0); this._q.setFromEuler(this._e);
      this._v.set(x, y + 2.12, z); this._s.set(1, 1, 1);
      this._m.compose(this._v, this._q, this._s);
      this.crates.setMatrixAt(i, this._m);
      this.crates.setColorAt(i, CRATE_COLORS[i]);
      this.crates.handles[i].setVisible(!this.delivered[i]);
    }
  }

  private async start() {
    if (this.running) return;
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      const pick = await dlg.play([
        { who: 'Mule Wrangler', text: `Four loads, sixty metres west. Whistle on the beat and they walk. Miss or double up and they stop.` },
        { who: 'player', text: 'What pays?', choice: [{ label: `Take it - ${PAY.gig} dollars`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || pick === 'no') return;
    }
    this.running = true;
    this.muleX = [START_X, START_X - 6, START_X - 12, START_X - 18];
    this.muleOff = [0, 0, 0, 0];
    this.delivered = [false, false, false, false];
    this.beatT = BEAT; this.lastWhistle = -10; this.penalty = 0; this.walking = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'mule-whistle-train', text: 'Move 4 loads west on the whistle beat' });
    this.game.hud.toast('MULE TRAIN', 'Whistle on the beat - not twice!');
    this.placeAll();
  }

  private whistle() {
    if (!this.running || this.penalty > 0) return;
    const now = this.game.time;
    if (now - this.lastWhistle < BEAT * 0.5) { this.balk(); return; }
    this.lastWhistle = now;
    this.beatT = BEAT;
    this.walking = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.muleX[0] ?? START_X, this.ground(START_X, TRACK_Z) + 1, TRACK_Z) });
  }

  private balk() {
    this.walking = false; this.penalty = 10; this.beatT = BEAT;
    for (let i = 0; i < this.muleOff.length; i++) this.muleOff[i] = (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 2.5);
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(this.muleX[0] ?? START_X, 1, TRACK_Z), 12);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.muleX[0] ?? START_X, 1, TRACK_Z) });
    this.game.hud.toast('LEAD MULE BALKS!', 'Pack scattered - 10 seconds lost');
  }

  private missBeat() {
    this.walking = false; this.penalty = 10; this.beatT = BEAT;
    this.game.hud.toast('MISSED BEAT', 'Train stopped - 10 seconds lost');
  }

  private finish() {
    this.running = false; this.walking = false;
    this.game.bus.emit('mission', { kind: 'pass', id: 'mule-whistle-train' });
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mule whistle train' });
    this.game.hud.toast('ALL 4 LOADS DELIVERED', `+${PAY.gig} dollars`);
    this.setHud('');
    this.muleX = [START_X, START_X - 6, START_X - 12, START_X - 18];
    this.muleOff = [0, 0, 0, 0];
    this.delivered = [false, false, false, false];
    this.placeAll();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
    if (!this.running && this.open() && !this.game.player.vehicle && !this.game.dead && nearStall) {
      (this.game as any).interact?.offer({ id: 'mule-whistle-start', x: STALL_X, y: this.ground(STALL_X, STALL_Z) + 1, z: STALL_Z, r: 4, priority: 3, label: `Whistle the mules west - ${PAY.gig} dollars`, act: () => { void this.start(); } });
    }
    if (!this.running) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const leadX = this.muleX[0] ?? START_X;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - leadX) ** 2 + (p.z - TRACK_Z) ** 2 < 81) {
      (this.game as any).interact?.offer({ id: 'mule-whistle-beat', x: leadX, y: this.ground(leadX, TRACK_Z) + 1, z: TRACK_Z, r: 6, priority: 4, label: 'Whistle - on the beat!', act: () => this.whistle() });
    }
    if (this.penalty > 0) { this.penalty -= d; this.walking = false; if (this.penalty <= 0) this.penalty = 0; }
    else {
      this.beatT -= d;
      if (this.beatT <= 0) { this.missBeat(); }
      else if (this.walking) {
        this.walkPhase += d * 7;
        for (let i = 0; i < this.muleX.length; i++) if (!this.delivered[i]) this.muleX[i] -= WALK_SPEED * d;
        for (let i = 0; i < this.muleX.length; i++) {
          if (!this.delivered[i] && this.muleX[i] <= DEST_X - i * 6) { this.delivered[i] = true; if (i === 0) this.game.hud.toast('LOAD 1 DELIVERED', '3 to go'); }
        }
      }
    }
    this.acc1 += d;
    if (this.acc1 >= 1) { this.acc1 = 0; if (this.running && !this.walking && this.penalty <= 0) this.setHud('Train stopped - whistle!'); }
    if (this.delivered.every(Boolean)) { this.finish(); return; }
    const loads = this.delivered.filter(Boolean).length;
    const remain = Math.max(0, Math.round((this.muleX[0] ?? START_X) - DEST_X));
    this.setHud(this.penalty > 0 ? `Balked! ${Math.ceil(this.penalty)}s - ${loads}/4 loads` : `Whistle on the beat - ${loads}/4 loads, ${remain} m to go`);
    for (let i = 0; i < this.muleMeshes.length; i++) this.placeMule(i);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, mules: this.muleMeshes.length, delivered: this.delivered.filter(Boolean).length, penalty: this.penalty };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.crates?.dispose();
    this.startRing?.remove();
    this.destRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.muleGeos) g.dispose();
    this.muleGeos.length = 0;
    delete (this.game as any).muleWhistleTrain;
  }
}
