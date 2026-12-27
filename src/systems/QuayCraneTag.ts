import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

// Quay Crane Tag (S1409, S2059): a tagger rides the load hanging from the
// hook. The hook is a pendulum AND the hoist slowly pays cable out and
// hauls it back, so the load sweeps between quay and barge and only dips
// low for a window. Tag the rider while the load is low and close; a tag
// on the high swing costs 10 seconds - step out and wait for the dip.
// 5 tags, 3 minutes, PAY.petty per tag, PAY.gig for all five.
// At rest: only a TAG sign + one ring (1.5 m radius, 3 m across) at (-517, 60);
// the crane, hook, load, barge and dockers appear only while a round runs.
const CX = -517, CZ = 60;
const NEAR = 260;
const RUN_S = 180, MISS_S = 10, TAG_R = 3.5, TAGS_NEEDED = 5;
const OPEN_H = 9, CLOSE_H = 17;
const PIVOT = { x: -517, y: 21, z: 83 };
const SWING_AMP = 0.42, SWING_SPEED = 0.85;
const HOIST_MID = 15.5, HOIST_AMP = 2.5, HOIST_SPEED = 0.35;
const LOW_Y = 5.6, HIGH_Y = 7.8;
const START_X = CX, START_Z = CZ;
const DOCKERS = [
  { x: -523, z: 85 }, { x: -511, z: 79 }, { x: -517, z: 94 },
];

const _col = new THREE.Color();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class QuayCraneTag implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private front = new THREE.Group(); // at rest: only the TAG sign + ring
  private run = new THREE.Group(); // crane, hook, load, barge, dockers: live runs only
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private phase = 0;
  private hzAcc = 0;
  private missCd = 0;
  private hoistPhase = -Math.PI / 2;
  private loadLow = false;
  private loadHigh = true;
  private hookX = PIVOT.x;
  private hookZ = PIVOT.z;
  private hookY = PIVOT.y - HOIST_MID;
  private tags = 0;
  private dockers: CharacterModel[] = [];
  private tagger: CharacterModel | null = null;
  private handles: InstHandle[] = [];
  private ring: InstHandle | null = null;
  private cable!: THREE.Mesh;
  private hook!: THREE.Mesh;
  private loadGroup!: THREE.Group;
  private blip: Blip = { x: PIVOT.x, z: PIVOT.z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).quayCraneTag = this;
    void (game as any).pedestrians?.peds; // city peds checked first; dockers below are always local (R9)
    this.group.name = 'quay-crane-tag';
    this.group.add(this.front);
    this.group.add(this.run);
    this.run.visible = false;
    game.gfx.scene.add(this.group);
    props.add(this.front, 'sign', { x: CX, z: CZ, rotY: 0, text: 'TAG', color: 0xffd23f });
    this.buildCrane();
    this.buildHook();
    this.buildLoad();
    this.buildBarge();
    this.buildTagger();
    this.buildDockers();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.front });
    this.handles.push(this.ring);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(paint(g, hex));
  }

  private buildCrane() {
    const parts: THREE.BufferGeometry[] = [];
    const X = PIVOT.x, Z = PIVOT.z;
    // feet and lattice legs
    for (const dx of [-2.6, 2.6]) for (const dz of [-2.6, 2.6]) {
      this.box(parts, 1.2, 1.2, 1.2, X + dx, 0.6, Z + dz, 0x3a3f45);
      this.box(parts, 0.55, PIVOT.y - 1, 0.55, X + dx * 0.75, (PIVOT.y - 1) / 2 + 1, Z + dz * 0.75, 0xd8a021);
    }
    this.box(parts, 6.4, 1, 6.4, X, 1.4, Z, 0x6e757e);
    this.box(parts, 5.2, 0.6, 5.2, X, 2.2, Z, 0xd8a021);
    // cross braces
    this.box(parts, 4.6, 0.35, 0.35, X, 7, Z - 2.2, 0x8a5a3a);
    this.box(parts, 4.6, 0.35, 0.35, X, 7, Z + 2.2, 0x8a5a3a);
    this.box(parts, 4.6, 0.35, 0.35, X, 14, Z - 2.2, 0x8a5a3a);
    this.box(parts, 4.6, 0.35, 0.35, X, 14, Z + 2.2, 0x8a5a3a);
    // jib along z: long boom towards the crates, counter-jib behind
    this.box(parts, 0.9, 0.9, 16, X, PIVOT.y, Z + 4, 0xd8a021);
    this.box(parts, 0.7, 0.7, 6, X, PIVOT.y - 0.4, Z - 5, 0xb87f1a);
    this.box(parts, 1.4, 1.4, 1.4, X, PIVOT.y + 0.8, Z - 8.6, 0x3a3f45);
    this.box(parts, 0.6, 3.4, 0.6, X, PIVOT.y + 1.7, Z - 8.6, 0x6e757e);
    this.box(parts, 0.5, 0.5, 10, X, PIVOT.y + 0.9, Z + 2, 0x6e757e);
    this.box(parts, 1.8, 1.6, 2.2, X + 2.4, PIVOT.y - 1.2, Z + 1, 0x2f7f9e); // cabin
    this.box(parts, 0.2, 0.9, 1.6, X + 3.3, PIVOT.y - 0.9, Z + 1, 0xbfe8f2);
    this.box(parts, 0.9, 0.9, 0.9, X, PIVOT.y - 0.7, Z + 11.6, 0x3a3f45); // trolley at the pivot end
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.run.add(mesh);
  }

  private buildHook() {
    // Unit-length cable: placeHook scales it to the current hoist length.
    const cableGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
    cableGeo.translate(0, -0.5, 0);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x2b2f34, roughness: 0.6, metalness: 0.6 }));
    this.cable.position.set(PIVOT.x, PIVOT.y, PIVOT.z);
    this.cable.castShadow = false;
    this.cable.userData.noBatch = true;
    this.run.add(this.cable);
    const hookGeo = new THREE.BoxGeometry(1.1, 1.3, 1.1);
    this.hook = new THREE.Mesh(hookGeo, mats.std({ color: 0xff8c1a, roughness: 0.5, metalness: 0.5, emissive: 0x662200 }));
    this.hook.castShadow = false;
    this.hook.userData.noBatch = true;
    this.run.add(this.hook);
    this.placeHook(0, HOIST_MID);
  }

  private placeHook(angle: number, cableLen: number) {
    this.cable.rotation.x = -angle; // Rx(-a) sends the cable tip (0,-L,0) to z +L*sin(a)
    this.cable.scale.set(1, cableLen, 1);
    this.hookX = PIVOT.x;
    this.hookZ = PIVOT.z + Math.sin(angle) * cableLen;
    this.hookY = PIVOT.y - Math.cos(angle) * cableLen;
    this.hook.position.set(this.hookX, this.hookY, this.hookZ);
    this.hook.rotation.x = -angle;
    if (this.loadGroup) {
      this.loadGroup.position.set(this.hookX, this.hookY, this.hookZ);
      this.loadGroup.rotation.x = -angle;
    }
    this.loadLow = this.hookY <= LOW_Y;
    this.loadHigh = this.hookY >= HIGH_Y;
  }

  // The hanging load: a pallet platform with crates, straps and a beacon.
  // The tagger stands on the platform and rides the swing with it.
  private buildLoad() {
    this.loadGroup = new THREE.Group();
    this.loadGroup.name = 'quay-crane-load';
    this.loadGroup.userData.noBatch = true;
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    add(3.2, 0.35, 3.2, 0, -0.9, 0, 0xd8a021);          // platform
    add(3.3, 0.12, 0.5, 0, -0.66, -1.35, 0x6e757e);     // foot rails
    add(3.3, 0.12, 0.5, 0, -0.66, 1.35, 0x6e757e);
    add(1.3, 1.1, 1.3, -0.75, -0.15, -0.55, 0xa8382a);  // crates, Docks.ts colours
    add(1.3, 1.1, 1.3, 0.85, -0.15, 0.45, 0x2f7a4a);
    add(1.1, 0.9, 1.1, -0.7, 0.85, 0.5, 0x1e5a9a);
    add(0.25, 1.3, 0.25, -0.75, -0.1, -0.55, 0x3a3f45); // straps
    add(0.25, 1.3, 0.25, 0.85, -0.1, 0.45, 0x3a3f45);
    add(0.5, 0.4, 0.5, 1.35, -0.62, -1.35, 0xffd23f);   // beacon block
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.loadGroup.add(mesh);
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mats.basic({ color: 0xffd23f }));
    beacon.position.set(1.35, -0.3, -1.35);
    beacon.userData.noBatch = true;
    this.loadGroup.add(beacon);
    this.run.add(this.loadGroup);
  }

  private buildTagger() {
    const model = new CharacterModel(MODELS.woman);
    model.applyLook(randomLook('gang', true, () => 0.31));
    model.object.position.set(0.5, -0.72, 0.55); // feet on the platform top
    model.object.rotation.y = Math.PI;
    model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
    this.loadGroup.add(model.object);
    this.tagger = model;
  }

  // A barge the load swings out over, plus quay dressing on the far side.
  private buildBarge() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    // Hull in repair: grey, raised on two wooden baulks, rust-red waterline.
    add(1.4, 1.4, 6, PIVOT.x - 4.5, 0.7, 83.5, 0x7a5a36); // wooden blocks
    add(1.4, 1.4, 6, PIVOT.x + 4.5, 0.7, 83.5, 0x7a5a36);
    add(16, 1.4, 5.5, PIVOT.x, 2.1, 83.5, 0x8a8e92);    // hull (grey)
    add(16.1, 0.35, 5.6, PIVOT.x, 1.55, 83.5, 0x9a3528); // rust-red stripe
    add(15.2, 0.4, 4.7, PIVOT.x, 2.9, 83.5, 0x6e757e); // deck
    add(2.2, 1.2, 2.2, PIVOT.x - 5.5, 3.6, 83.5, 0xa8382a); // Docks.ts colours
    add(2.2, 1.2, 2.2, PIVOT.x + 4.2, 3.6, 82.8, 0x1e5a9a);
    add(1.2, 0.9, 1.2, PIVOT.x + 5.6, 3.45, 84.4, 0x2f7a4a);
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.run.add(mesh);
    props.add(this.run, 'crates', { x: -523, z: 93, rotY: 0.15, color: 0xd8a021 });
    props.add(this.run, 'barrels', { x: -511.5, z: 92.8, rotY: -0.2, color: 0x2f7f9e });
    props.add(this.run, 'floodlight', { x: -523.5, z: 94.5, rotY: 0.5, color: 0xffd23f });
    props.add(this.run, 'lamp', { x: -510.5, z: 94.2, rotY: 0.3, color: 0xffd27a });
  }

  private buildDockers() {
    for (let i = 0; i < DOCKERS.length; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11));
      model.object.position.set(DOCKERS[i].x, 0, DOCKERS[i].z);
      model.object.rotation.y = Math.atan2(PIVOT.x - DOCKERS[i].x, PIVOT.z - DOCKERS[i].z);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.run.add(model.object);
      this.dockers.push(model);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  private loadDist(): number {
    const p = this.game.player.position;
    return Math.hypot(p.x - this.hookX, p.z - this.hookZ);
  }

  start() { this.startRound(true); }

  private startRound(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) {
      this.game.hud.toast('CRANE TAG CLOSED', `Dockers work ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.active = true;
    this.run.visible = true;
    this.timeLeft = RUN_S;
    this.hzAcc = 0;
    this.missCd = 0;
    this.tags = 0;
    this.phase = 0; // swing restarts from the pivot, not mid-arc from a previous run
    this.hoistPhase = -Math.PI / 2; // hoist starts hauled up: wait for the first dip
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-crane-tag', text: 'Quay Crane Tag: tag the rider when the load swings low' });
    this.game.hud.toast('QUAY CRANE TAG', `Tag the rider ${TAGS_NEEDED} times in ${RUN_S}s - wait for the low swing`);
    this.playSfx('bong_001.ogg');
  }

  private tag() {
    if (!this.active || this.missCd > 0) return;
    if (this.loadDist() <= TAG_R && this.loadLow) {
      this.tags++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'quay crane tag' });
      this.game.hud.toast('RIDER TAGGED', `+${PAY.petty} dollars - ${this.tags}/${TAGS_NEEDED}`);
      this.playSfx('jump_001.ogg');
      this.hoistPhase = -Math.PI / 2; // hoist back up for the next dip
      if (this.tags >= TAGS_NEEDED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'quay crane tag gig' });
        this.end(true, '');
      }
    } else {
      this.missCd = 1.2;
      this.timeLeft = Math.max(0, this.timeLeft - MISS_S);
      this.game.hud.toast(this.loadHigh ? 'LOAD TOO HIGH' : 'LOAD NOT LOW YET', `Wait for the dip - ${MISS_S} seconds gone`);
      this.playSfx('error_001.ogg');
    }
  }

  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.run.visible = false;
    if (this.ring) { this.ring.set(CX, 0.06, CZ, 1.5); this.ring.setColor(0xffd23f); } // rest: TAG sign + ring at the anchor only
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'quay-crane-tag' });
    if (win) this.game.hud.toast('GIG BANKED', `All ${TAGS_NEEDED} tagged - +${PAY.gig} dollars`);
    else if (reason) this.game.hud.toast('TAG ROUND FAILED', reason);
  }

  busy(): boolean { return this.active; }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    this.run.visible = this.active;
    if (!nearCam) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.active) {
      this.phase += d * SWING_SPEED;
      this.hoistPhase += d * HOIST_SPEED;
      this.placeHook(Math.sin(this.phase) * SWING_AMP, HOIST_MID + Math.sin(this.hoistPhase) * HOIST_AMP);
    }
    this.missCd = Math.max(0, this.missCd - d);

    // 1 Hz ring tint: green when taggable, red when the high load sweeps over you.
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (this.ring) this.ring.setColor(this.active && this.loadLow ? 0x3cdc5a : this.active && this.loadHigh && this.loadDist() < 2 ? 0xff4444 : 0xffd23f);
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      this.blip.x = this.hookX; this.blip.z = this.hookZ;
      this.game.frameBlips.push(this.blip);
      if (this.ring) this.ring.set(this.hookX, 0.06, this.hookZ, 1.5);
      this.setHud(`CRANE TAG ${this.tags}/${TAGS_NEEDED} - ${Math.ceil(this.timeLeft)}s - ${this.loadLow ? 'LOAD LOW - TAG NOW' : this.loadHigh ? 'LOAD HIGH - DODGE, WAIT' : 'SWINGING - WAIT FOR THE DIP'}`);
    } else {
    if (this.ring) this.ring.set(CX, 0.06, CZ, 1.5);
      this.setHud(onFoot && this.near(START_X, START_Z, 8) ? (this.isOpen() ? 'Quay Crane Tag - tag the rider on the low swing' : `Quay Crane Tag opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    }

    if (this.active && dx * dx + dz * dz < 120 * 120) {
      for (const m of this.dockers) { try { m.update(d); } catch { /* model optional */ } }
      if (this.tagger) { try { this.tagger.update(d); } catch { /* model optional */ } }
    }

    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(START_X, START_Z, 5)) {
        inter.offer({
          id: 'quay-crane-tag-start', x: START_X, y: 1, z: START_Z, r: 5, priority: 4,
          label: this.isOpen() ? `Start Quay Crane Tag - ${TAGS_NEEDED} tags, ${PAY.gig} dollars gig` : `Quay Crane Tag opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.startRound(false),
        });
      }
      return;
    }
    if (this.loadDist() <= TAG_R) {
      inter.offer({
        id: 'quay-crane-tag-rider', x: this.hookX, y: 1, z: this.hookZ, r: TAG_R, priority: 5,
        label: this.loadLow ? `TAG THE RIDER - load is low, +${PAY.petty} dollars` : this.loadHigh ? 'Load high - dodge, wait for the dip' : 'Tag the rider - wait for the low swing',
        act: () => this.tag(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, tags: this.tags,
      timeLeft: Math.ceil(this.timeLeft), open: this.isOpen(), loadLow: this.loadLow, loadHigh: this.loadHigh,
      hookY: +this.hookY.toFixed(2), loadDist: +this.loadDist().toFixed(2),
      pedestrians: Boolean((this.game as any).pedestrians?.peds), dockers: this.dockers.length, hasTagger: Boolean(this.tagger),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.handles) h.remove();
    this.handles.length = 0;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).quayCraneTag;
  }
}
