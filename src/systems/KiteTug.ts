/**
 * S2430 Kite Tug - the wind pulls, you choose to chase or cut.
 * A tall kite drags away downwind on a long string. Hold E to reel it in
 * against the wind; A braces against the drag, D gives way. Land it (dist
 * under 6 m) to bank petty each reel: 5 reels pays job, 5 with no cut
 * pays score. Let go while the kite is high and the string snaps - the
 * kite is gone for 20 s and it costs petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 2260, CZ = -800, NEAR = 300;
const SESSION_S = 240, REELS_GOAL = 5, LOST_S = 20;
const HOME_D = 6.5, MAX_D = 30, STAND_X = CX - 12, STAND_Z = CZ + 8;
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();

function ground(game: Game, x: number, z: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return 52.0;
}

export class KiteTug implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 52.0;
  private running = false;
  private timeLeft = 0;
  private dist = 26;
  private sway = 0;
  private wind = 0.8;
  private reels = 0;
  private noCut = true;
  private lostT = 0;
  private wasHolding = false;
  private graceT = 0;
  private kite!: THREE.Group;
  private stringMesh!: THREE.Mesh;
  private flag!: THREE.Mesh;
  private flagMat = mats.unique({ color: 0xff7a2a, emissive: 0xff5500, emissiveIntensity: 0.35, roughness: 0.7 });
  private ring!: InstHandle;
  private standRing!: InstHandle;
  private flyers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a2a', size: 9 };

  constructor(private game: Game) {
    (game as any).kiteTug = this;
    this.group.name = 'kite-tug';
    this.gy = ground(game, CX, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.buildFlyers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'kite-tug', name: 'KITE TUG', glyph: 'K', bg: '#c05a1a',
      rows: () => [
        { t: 'Kite Tug', s: this.running ? `${this.reels}/${REELS_GOAL} reels - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd98a' },
        { t: 'Fly a kite', s: this.running ? 'Reeling - hold the prompt' : `Reel it home 5 times - all 5 pays ${PAY.job}, no cut pays ${PAY.score}`, act: () => this.start() },
      ],
    });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private build() {
    const gy = (x: number, z: number) => ground(this.game, x, z);
    const trunk: THREE.BufferGeometry[] = [];
    const leaf: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + 0.3;
      const r = 26 + (i % 3) * 5;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const h = 3.6 + (i % 3) * 0.8;
      const t = new THREE.CylinderGeometry(0.24, 0.36, h, 6).toNonIndexed();
      t.translate(x, gy(x, z) + h / 2, z); trunk.push(t);
      const cone = new THREE.ConeGeometry(2.0, h * 1.5, 8).toNonIndexed();
      cone.translate(x, gy(x, z) + h + h * 0.65, z); leaf.push(cone);
    }
    const addMerged = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    addMerged(trunk, mats.std({ color: 0x5a4030, roughness: 0.9 }));
    addMerged(leaf, mats.std({ color: 0x2e5d33, roughness: 0.9 }));
    props.add(this.group, 'stall', { x: STAND_X, z: STAND_Z + 3.5, rotY: Math.PI, text: 'KITE\nTUG', color: 0xff7a2a });
    props.add(this.group, 'lamp', { x: CX - 18, z: CZ + 12, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX + 14, z: CZ + 12, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX + 16, z: CZ - 4, rotY: -0.9 });
    props.add(this.group, 'floodlight', { x: CX - 18, z: CZ - 4, rotY: 0.9 });
    props.add(this.group, 'crates', { x: STAND_X + 4, z: STAND_Z + 3, rotY: 0.25 });
    props.add(this.group, 'bench', { x: CX - 6, z: CZ + 13, rotY: 0.1 });
    // Wind flag on a pole at the stand: streams downwind, flutters with gusts.
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 4.2, 6), mats.std({ color: 0x6a5a44, roughness: 0.8 }));
    pole.position.set(STAND_X - 2.5, gy(STAND_X - 2.5, STAND_Z) + 2.1, STAND_Z);
    pole.castShadow = false;
    this.group.add(pole);
    this.flag = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.55, 0.04), this.flagMat);
    this.flag.position.set(STAND_X - 2.5 + 0.6, gy(STAND_X - 2.5, STAND_Z) + 3.9, STAND_Z);
    this.flag.castShadow = false;
    this.group.add(this.flag);
    // Kite: diamond sail + crossed sticks + ribbon tail, one group moved by matrix.
    this.kite = new THREE.Group();
    this.kite.name = 'kite-tug-kite';
    const sail = this.buildSail();
    if (sail) this.kite.add(sail);
    const sticks: THREE.BufferGeometry[] = [];
    const vert = new THREE.BoxGeometry(0.09, 5.0, 0.09).toNonIndexed();
    sticks.push(vert);
    const horiz = new THREE.BoxGeometry(3.4, 0.09, 0.09).toNonIndexed();
    horiz.translate(0, 0.55, 0); sticks.push(horiz);
    const stickGeo = mergeGeometries(sticks, false);
    sticks.forEach((s) => s.dispose());
    if (stickGeo) {
      const sm = new THREE.Mesh(stickGeo, mats.look('wood'));
      sm.castShadow = false;
      this.kite.add(sm);
    }
    const tail: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const seg = new THREE.BoxGeometry(0.28 - i * 0.03, 0.7, 0.03).toNonIndexed();
      seg.translate(0.15 * i, -2.9 - i * 0.62, 0);
      seg.rotateZ(0.25);
      tail.push(seg);
    }
    const tailGeo = mergeGeometries(tail, false);
    tail.forEach((s) => s.dispose());
    if (tailGeo) {
      const tm = new THREE.Mesh(tailGeo, mats.basic({ color: 0xffd23f }));
      tm.castShadow = false;
      this.kite.add(tm);
    }
    this.kite.userData.hero = true;
    this.group.add(this.kite);
    this.stringMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 5), mats.std({ color: 0xd8d8d8, roughness: 0.6 }));
    this.stringMesh.castShadow = false;
    this.stringMesh.userData.hero = true;
    this.group.add(this.stringMesh);
    this.ring = inst.add('ring', { x: STAND_X + this.dist, y: this.gy + 0.08, z: STAND_Z, scale: 2.2, color: 0xff7a2a, owner: this.group });
    this.standRing = inst.add('ring', { x: STAND_X, y: this.gy + 0.08, z: STAND_Z, scale: 1.6, color: 0xffd23f, owner: this.group });
  }

  private buildSail(): THREE.Mesh | null {
    const pos = new Float32Array([
      0, 2.4, 0, -1.7, 0.4, 0, 1.7, 0.4, 0,
      0, 2.4, 0, -1.7, 0.4, 0, 0, -2.7, 0,
      0, 2.4, 0, 1.7, 0.4, 0, 0, -2.7, 0,
    ]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const cols = new Float32Array(9 * 3);
    const top = new THREE.Color(0xffd23f), mid = new THREE.Color(0xff5a3c), low = new THREE.Color(0x2fd8ff);
    const colsArr = [top, mid, mid, top, mid, low, top, mid, low];
    for (let i = 0; i < 9; i++) { cols[i * 3] = colsArr[i].r; cols[i * 3 + 1] = colsArr[i].g; cols[i * 3 + 2] = colsArr[i].b; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
    mesh.castShadow = false;
    return mesh;
  }

  private buildFlyers() {
    const spots: Array<[number, number, number]> = [
      [CX - 4, CZ + 11, 0.4], [CX + 2, CZ + 12, -0.5], [CX + 9, CZ + 10, 1.2], [CX - 9, CZ + 4, 2.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, yaw] = spots[i];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('beach', i % 2 === 1, () => 0.3 + i * 0.11));
      model.object.position.set(x, ground(this.game, x, z), z);
      model.object.rotation.y = yaw;
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.flyers.push(model);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, rate = 1, vol = 0.55) {
    try { (this.game as any).audio?.play(path, { volume: vol, rate, position: _v.set(STAND_X, this.gy + 2, STAND_Z) }); } catch { /* optional */ }
  }

  start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'kite tug entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.running = true; this.timeLeft = SESSION_S;
    this.reels = 0; this.noCut = true; this.lostT = 0;
    this.dist = 26; this.sway = 0; this.graceT = 2; this.wasHolding = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-tug', text: 'Reel the kite home against the wind' });
    this.game.hud.toast('KITE TUG', `${keyHint('E', true)} to reel - A braces, D gives way`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 1);
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.wasHolding = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'abandon', id: 'kite-tug', text: ok ? 'Kite tamed' : 'Kite tug over' });
    this.setHud('');
  }

  private land() {
    this.reels++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'kite reeled home' });
    this.game.hud.toast('KITE LANDED', `+${PAY.petty} dollars - ${this.reels}/${REELS_GOAL} reels`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 1, 0.6);
    this.graceT = 1.2;
    if (this.reels >= REELS_GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite tug five reels' });
      this.game.hud.toast('FIVE REELS', `+${PAY.job} dollars`);
      if (this.noCut) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'kite tug no cut' });
        this.game.hud.toast('NO CUT', `Never cut - +${PAY.score} dollars`);
      }
      this.end(true);
      return;
    }
    this.dist = 26; this.sway = 0;
  }

  private cut() {
    this.noCut = false;
    this.lostT = LOST_S;
    this.wasHolding = false;
    const lost = takeUpTo(this.game, PAY.petty, 'kite string cut');
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 1, 0.6);
    this.game.hud.toast('STRING CUT', `Kite gone ${LOST_S} s - lost ${lost} dollars`);
  }

  private kitePos(out: THREE.Vector3) {
    const h = 9 + this.dist * 0.55 + Math.sin(this.game.time * 1.7) * 0.8;
    out.set(STAND_X + this.dist, ground(this.game, STAND_X + this.dist, STAND_Z + this.sway) + h, STAND_Z + this.sway);
    return out;
  }

  private refreshKite() {
    const p = this.game.player.position;
    const handX = this.running && this.lostT <= 0 ? p.x : STAND_X;
    const handZ = this.running && this.lostT <= 0 ? p.z : STAND_Z;
    const handY = this.running && this.lostT <= 0 ? p.y + 1.1 : this.gy + 1.2;
    if (this.lostT > 0 || !this.running) {
      // Idle demo: kite still flies a lazy loop off the stand so the Show spot reads.
      const t = this.game.time;
      const d = this.running ? this.dist : 20 + Math.sin(t * 0.35) * 4;
      const sw = this.running ? this.sway : Math.sin(t * 0.5) * 2.2;
      this.kite.position.set(STAND_X + d, ground(this.game, STAND_X + d, STAND_Z + sw) + 9 + d * 0.55 + Math.sin(t * 1.7) * 0.8, STAND_Z + sw);
    } else {
      this.kitePos(_v);
      this.kite.position.copy(_v);
    }
    this.kite.rotation.y = Math.PI / 2 + this.sway * 0.04;
    this.kite.rotation.z = Math.sin(this.game.time * 1.3) * 0.06 * this.wind;
    this.kite.visible = this.lostT <= 0;
    if (this.kite.visible) {
      _dir.set(this.kite.position.x - handX, this.kite.position.y - handY, this.kite.position.z - handZ);
      const len = Math.max(0.1, _dir.length());
      this.stringMesh.position.set((this.kite.position.x + handX) / 2, (this.kite.position.y + handY) / 2, (this.kite.position.z + handZ) / 2);
      this.stringMesh.scale.set(1, len, 1);
      _dir.divideScalar(len);
      _q.setFromUnitVectors(_up, _dir);
      this.stringMesh.quaternion.copy(_q);
      this.stringMesh.visible = true;
    } else this.stringMesh.visible = false;
    this.ring.set(this.kite.position.x, ground(this.game, this.kite.position.x, this.kite.position.z) + 0.08, this.kite.position.z, 1.6 + this.dist * 0.06);
    this.ring.setColor(this.wind > 1.1 ? 0xff4444 : this.wind > 0.8 ? 0xffd23f : 0x3cdc5a);
    this.flag.rotation.y = Math.PI / 2;
    this.flag.rotation.z = Math.sin(this.game.time * 6) * 0.18 * this.wind;
    this.standRing.set(STAND_X, this.gy + 0.08, STAND_Z, this.running ? 1.6 + Math.sin(this.game.time * 4) * 0.15 : 1.6);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.wind = Math.max(0.25, Math.min(1.4, 0.75 + 0.45 * Math.sin(this.game.time * 0.23) + 0.28 * Math.sin(this.game.time * 0.71)));
    const p = this.game.player.position;
    const nearStand = (p.x - STAND_X) ** 2 + (p.z - STAND_Z) ** 2 < 45 * 45;
    const interact = (this.game as any).interact;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0 || !this.open() || !nearStand || this.game.dead || this.game.player.vehicle) { this.end(false); return; }
      if (this.lostT > 0) {
        this.lostT -= d;
        if (this.lostT <= 0) { this.lostT = 0; this.dist = 26; this.sway = 0; this.graceT = 1.2; this.game.hud.toast('KITE BACK', 'Reel it in - hold E'); }
      } else {
        const holding = this.game.input?.down('KeyE') === true;
        const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
        // Sway drifts with the wind; A pulls upwind, D gives way downwind.
        this.sway += (Math.sin(this.game.time * 0.9) * 1.4 * this.wind - this.sway * 0.35) * d + ax * 3 * d;
        this.sway = Math.max(-4.5, Math.min(4.5, this.sway));
        const swayCost = 1 - 0.3 * Math.min(1, Math.abs(this.sway) / 4.5);
        if (holding) this.dist -= Math.max(1.2, 6.5 - this.wind * 2.4) * swayCost * d;
        else this.dist += this.wind * 3.4 * (1 + Math.abs(this.sway) * 0.08) * d;
        // Drag: the kite tugs the player downwind unless bracing with A.
        if (!this.game.player.vehicle && this.dist > 12) {
          const pull = this.wind * (this.dist - 12) * 0.022 * (ax < 0 ? 0.35 : 1);
          p.x += pull * d;
          p.z += (STAND_Z + this.sway - p.z) * 0.02 * pull * d * 10;
        }
        if (this.graceT > 0) this.graceT -= d;
        if (holding && !this.wasHolding) this.graceT = Math.max(this.graceT, 0.3);
        if (this.wasHolding && !holding && this.graceT <= 0 && this.dist > 14 && this.kite.position.y - this.gy > 18) this.cut();
        this.wasHolding = holding;
        if (this.dist <= HOME_D) this.land();
        else if (this.dist >= MAX_D) { this.game.hud.toast('KITE ESCAPED', 'The wind won this one'); this.end(false); return; }
      }
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`KITE TUG ${this.reels}/${REELS_GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${keyHint('E', true)} reel, A brace - wind ${Math.round(this.wind * 70)}%${this.lostT > 0 ? ` - kite back in ${Math.ceil(this.lostT)} s` : ''}`);
      if (interact && !this.game.dead) interact.offer({
        id: 'kite-tug-reel', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 6, hold: 9999,
        label: this.lostT > 0 ? `Kite lost - back in ${Math.ceil(this.lostT)} s` : `${keyHint('E', true)} to reel - A brace, D give way`,
        act: () => { /* hold only: reeling reads input.down('KeyE') */ },
      });
    } else {
      this.wasHolding = false;
      this.setHud('');
      if (this.open() && nearStand && !this.game.player.vehicle && !this.game.dead && interact) {
        interact.offer({
          id: 'kite-tug-entry', x: STAND_X, y: this.gy + 1, z: STAND_Z, r: 6, priority: 3,
          label: `Fly the kite - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
    }
    this.refreshKite();
    if (dx * dx + dz * dz < 120 * 120) for (const f of this.flyers) f.update(d);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), reels: this.reels, dist: Math.round(this.dist), wind: Math.round(this.wind * 100) / 100, lost: Math.max(0, Math.round(this.lostT)), timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.ring.remove();
    this.standRing.remove();
    this.flagMat.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteTug;
  }
}
