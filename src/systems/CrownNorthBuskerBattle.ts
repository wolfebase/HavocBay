/**
 * S3581 - Crown Heights north row: a busker battle on the z = -492 kerb.
 * The crowd is the score: a busker only wins while the crowd leans his way,
 * so the player leans the crowd, not the song. Two buskers (brass bell and
 * guitar case) play inside a chalk ring; four crowd peds shift left or right
 * with the lean. A battle auto-starts every 5 real minutes (first in 5 s) and
 * lasts 60-90 s. Holding the lean offer while the crowd is firmly leaning
 * pays PAY.petty; leaning while it is undecided costs 10 s. Six good leans
 * also pay PAY.job. Everything sits north of the street (z >= -482.5), on
 * the pavement, never in the driving lanes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 316, CZ = -480;
const NEAR = 300, JOIN_R = 6, HOLD_S = 1, GOAL = 6, REPEAT = 300;
const ACCENT_A = 0xffb02e, ACCENT_B = 0x35e0ff;
const LEFT = { x: 313.2, z: -481.2 }, RIGHT = { x: 318.8, z: -481.2 };
const CROWD_X = [312.6, 314.9, 317.1, 319.4], CROWD_Z = -477.6;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CrownNorthBuskerBattle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: ACCENT_A, emissiveIntensity: 1, roughness: 0.4 });
  private lampGeo: THREE.BufferGeometry | null = null;
  private propsGeo: THREE.BufferGeometry | null = null;
  private buskers: CharacterModel[] = [];
  private crowd: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private live = false;
  private startT = 0;
  private duration = 75;
  private nextAt = 0;
  private lean = 0;          // -1 = crowd leans to the bell, +1 = to the guitar
  private leanTarget = -1;
  private leanFlipIn = 4;    // seconds until the crowd starts leaning the other way
  private leans = 0;
  private hzAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crownNorthBuskerBattle = this;
    this.group.name = 'crown-north-busker-battle';
    this.liveGroup.name = 'crown-north-busker-battle-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.nextAt = this.game.time + 5;
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: -481, rotY: Math.PI, text: 'BUSK', color: ACCENT_A });
    props.add(this.liveGroup, 'lamp', { x: 310.5, z: -482.5, color: 0xffd27a });
    props.add(this.liveGroup, 'stall', { x: 309, z: -481, rotY: Math.PI / 2, text: 'HATS\nAND TIPS', color: ACCENT_B });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xf2ede2, owner: this.group });
    this.buildGear();
    this.buildLamp();
    this.makePerson(LEFT.x, LEFT.z, 0, 'man', 0.11, this.buskers);
    this.makePerson(RIGHT.x, RIGHT.z, 0, 'woman', 0.47, this.buskers);
    for (let i = 0; i < 4; i++) {
      const m = this.makePerson(CROWD_X[i], CROWD_Z, Math.PI, i % 2 ? 'woman' : 'man', 0.71 + i * 0.13, this.crowd);
      m.object.visible = false;
    }
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: battle still works */ }
  }

  private makePerson(x: number, z: number, yaw: number, kind: 'man' | 'woman', seed: number, list: CharacterModel[]): CharacterModel {
    const m = new CharacterModel(MODELS[kind]);
    try { m.applyLook(randomLook('casual', kind === 'woman', () => seed)); } catch { /* queued until ready */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = yaw;
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(m.object);
    list.push(m);
    return m;
  }

  private buildGear() {
    // Brass bell on a stand (left busker), guitar case (right busker), and a hat in the ring.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.85, 6), LEFT.x + 0.45, 0.43, LEFT.z + 0.25, 0x3a3f47);
    add(new THREE.CylinderGeometry(0.16, 0.22, 0.3, 12), LEFT.x + 0.45, 0.95, LEFT.z + 0.25, 0xd8a437);
    add(new THREE.SphereGeometry(0.12, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), LEFT.x + 0.45, 1.1, LEFT.z + 0.25, 0xd8a437);
    add(new THREE.BoxGeometry(1.25, 0.28, 0.45), RIGHT.x + 0.5, 0.14, RIGHT.z + 0.3, 0x23262e);
    add(new THREE.BoxGeometry(1.3, 0.05, 0.5), RIGHT.x + 0.5, 0.3, RIGHT.z + 0.3, 0x3a4150);
    add(new THREE.BoxGeometry(0.5, 0.04, 0.46), RIGHT.x + 0.35, 0.32, RIGHT.z + 0.3, ACCENT_B);
    add(new THREE.CylinderGeometry(0.34, 0.34, 0.07, 14), CX, 0.04, -479.4, 0x2f6fb3);
    add(new THREE.CylinderGeometry(0.13, 0.15, 0.12, 14), CX, 0.12, -479.4, 0x2f6fb3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.propsGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildLamp() {
    // One breathing ring lamp above the ring: its unique emissive material
    // takes the colour of whichever busker the crowd is leaning to.
    const geo = new THREE.CylinderGeometry(0.35, 0.42, 0.22, 12);
    this.lampGeo = geo;
    const lamp = new THREE.Mesh(geo, this.lampMat);
    lamp.position.set(CX, 2.6, -480.6);
    lamp.castShadow = false;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.5, 6), mats.std({ color: 0x3a3f47, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX, 1.25, -480.6);
    pole.geometry.translate(0, 0, 0);
    this.liveGroup.add(lamp, pole);
  }

  busy(): boolean { return this.live; }

  start(): boolean {
    if (this.live || this.disposed) return this.live;
    this.live = true;
    this.liveGroup.visible = true;
    this.startT = this.game.time;
    this.duration = 60 + Math.random() * 30;
    this.lean = 0; this.leanTarget = -1; this.leanFlipIn = 4; this.leans = 0; this.hzAcc = 0;
    for (const m of this.crowd) m.object.visible = true;
    for (const m of this.buskers) { try { m.dance(2, 118); } catch { /* loading */ } }
    this.ring.setColor(ACCENT_A);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-busker-battle', text: 'Lean the crowd to the winning busker' });
    this.game.hud.toast('BUSKER BATTLE', 'Two buskers, one crowd - lean it to the winner');
    return true;
  }

  stop(): void { if (this.live) this.endBattle(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private endBattle(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.nextAt = this.game.time + REPEAT;
    for (const m of this.crowd) m.object.visible = false;
    for (const m of this.buskers) { try { m.dance(0); } catch { /* recycled */ } }
    this.ring.setColor(0xf2ede2);
    this.lampMat.emissiveIntensity = 0.4;
    this.setHud('');
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-busker-battle' });
  }

  private leader(): { name: string; color: number } {
    return this.lean >= 0 ? { name: 'Guitar Gus', color: ACCENT_B } : { name: 'Bell Babs', color: ACCENT_A };
  }

  private leanCrowd() {
    if (!this.live || this.disposed) return;
    if (Math.abs(this.lean) > 0.4) {
      this.leans++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'busker crowd lean' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.leans >= GOAL) {
        this.leans = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'busker battle six leans' });
        this.game.hud.toast('SIX LEANS', `+${PAY.job} dollars bonus - the crowd is yours`);
      } else {
        this.game.hud.toast('CROWD LEANS', `${this.leader().name} wins the round - +${PAY.petty} dollars (${this.leans}/${GOAL})`);
      }
    } else {
      this.duration = Math.max(20, this.duration - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('CROWD UNDECIDED', 'Wait for a lean - 10s off the battle');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.live && this.game.time >= this.nextAt) this.start();
    if (this.live && this.game.time - this.startT >= this.duration) {
      this.endBattle(false);
      this.game.hud.toast('BATTLE OVER', 'Next busker battle in 5 minutes');
    }
    if (far) { this.group.visible = false; return; }
    this.group.visible = true;
    this.liveGroup.visible = this.live;
    if (!this.live) { this.setHud(''); return; }
    // Crowd drifts toward whoever it is leaning to; a 1 Hz tick flips the lean.
    this.lean += (this.leanTarget - this.lean) * Math.min(1, d * 1.6);
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.leanFlipIn -= 1;
      if (this.leanFlipIn <= 0) {
        this.leanTarget = -this.leanTarget;
        this.leanFlipIn = 3 + Math.floor(Math.random() * 3);
        for (const m of this.crowd) { try { m.dance(3, 118); } catch { /* loading */ } }
      }
      const left = Math.max(0, Math.ceil(this.duration - (this.game.time - this.startT)));
      const nearPlayer = (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < JOIN_R * JOIN_R;
      this.setHud(nearPlayer
        ? `${Math.abs(this.lean) > 0.4 ? `${this.leader().name} is winning` : 'Crowd undecided'} - hold to lean - ${this.leans}/${GOAL} - ${left}s`
        : `BUSKER BATTLE - ${this.leader().name} leading - ${left}s left`);
    }
    // The crowd physically shifts toward the winner; the lamp breathes in his colour.
    for (let i = 0; i < this.crowd.length; i++) {
      const m = this.crowd[i];
      m.object.position.set(CROWD_X[i] + this.lean * 1.1, 0, CROWD_Z);
      m.object.rotation.y = Math.atan2(CX + this.lean * 3 - m.object.position.x, -480.6 - CROWD_Z);
    }
    this.lampMat.emissive.setHex(this.leader().color);
    this.lampMat.emissiveIntensity = 0.7 + Math.abs(this.lean) * 0.9 + Math.sin(this.game.time * 3.2) * 0.25;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const m of this.buskers) m.update(d);
      for (const m of this.crowd) m.update(d);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= JOIN_R * JOIN_R || this.game.player.vehicle || this.game.dead) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    inter.offer({
      id: 'crown-north-busker-battle', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 4, hold: HOLD_S,
      label: Math.abs(this.lean) > 0.4 ? `Hold - lean with ${this.leader().name} - +${PAY.petty} dollars` : 'Hold - lean the crowd (undecided - 10s risk)',
      act: () => this.leanCrowd(),
    });
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, leans: this.leans, goal: GOAL,
      lean: Math.round(this.lean * 100) / 100, leader: this.live ? this.leader().name : '',
      timeLeft: this.live ? Math.max(0, Math.round(this.duration - (this.game.time - this.startT))) : 0,
      peds: this.buskers.length + this.crowd.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.live = false;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.propsGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownNorthBuskerBattle;
  }
}
