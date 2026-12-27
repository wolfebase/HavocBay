/**
 * S684 - Dog Walking Round: leashes, loops and lunch money.
 * At the dog park (316, -96, on the x=328 pavement) an interact.offer starts a 4-minute round.
 * The park is a thin strip along the street: owners and loops run in z at
 * x=316, north of the z=-82 road, so nothing stands in a building or a lane.
 * 4 dog owners (pool of 4, at most 6) each want a blipped loop: hold to
 * work 1 s to leash up, then walk the dog around a 4-corner loop and hold
 * 1 s to hand it back - each completed dog pays PAY.petty, all 4 pay
 * PAY.job. Per dog there is a 40% dash event: the dog bolts for 10 s -
 * hold to work 1 s to call it back or lose that loop. Builds on
 * game.dog (DogCompanion) with ?. : an adopted companion that is following
 * shortens a bolt to 7 s, and bolts / call-backs bark through the bus.
 * One blip, one ped pool, idle when no round is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 316, CZ = -96;
const ROUND_SECONDS = 240, DOG_COUNT = 4, BOLT_SECONDS = 10;
const NEAR = 300;
const NAMES = ['Biscuit', 'Pepper', 'Mango', 'Rocky'];
const COATS = [0xd9a05a, 0x2b2b30, 0xe8b13a, 0x9a8a76];
const OWNER_OFF: [number, number][] = [[0, -14], [0, -10], [0, -6], [0, -2]]; // all at x=CX, spaced along the street

type DogState = 'leash' | 'walking' | 'bolting' | 'return';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  flat.deleteAttribute('uv');
  const n = flat.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  flat.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return flat;
}
function dogGeo(coat: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.34, 12, 9); body.scale(0.92, 0.88, 1.5); body.translate(0, 0.44, 0);
  parts.push(tint(body, coat));
  const head = new THREE.SphereGeometry(0.23, 12, 9); head.translate(0, 0.66, 0.48);
  parts.push(tint(head, coat));
  const snout = new THREE.BoxGeometry(0.19, 0.13, 0.24); snout.translate(0, 0.6, 0.72);
  parts.push(tint(snout, 0x5a3a28));
  const nose = new THREE.SphereGeometry(0.05, 8, 6); nose.translate(0, 0.63, 0.85);
  parts.push(tint(nose, 0x111111));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.035, 6, 5); eye.translate(s * 0.11, 0.72, 0.66);
    parts.push(tint(eye, 0x111111));
    const ear = new THREE.ConeGeometry(0.09, 0.26, 8); ear.translate(s * 0.16, 0.86, 0.44);
    parts.push(tint(ear, 0x5a3a28));
    for (const zz of [0.32, -0.32]) { const leg = new THREE.CylinderGeometry(0.055, 0.045, 0.44, 7); leg.translate(s * 0.17, 0.22, zz); parts.push(tint(leg, coat)); }
  }
  const collar = new THREE.BoxGeometry(0.36, 0.09, 0.14); collar.translate(0, 0.62, 0.3);
  parts.push(tint(collar, 0xd82e2e));
  const tail = new THREE.CylinderGeometry(0.035, 0.02, 0.3, 6); tail.rotateX(-0.7); tail.translate(0, 0.56, -0.52);
  parts.push(tint(tail, coat));
  return mergeGeometries(parts, false)!;
}

export class DogWalkingRound implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private target!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private state: DogState = 'leash';
  private idx = 0;
  private done = 0;
  private lost = 0;
  private timeLeft = 0;
  private rounds = 0;
  private wp = 0;
  private waypoints: { x: number; z: number }[] = [];
  private dogPos = new THREE.Vector3();
  private dogYaw = 0;
  private walkT = 0;
  private willBolt = false;
  private boltAt = 10;
  private bolted = false;
  private boltLeft = 0;
  private boltDx = 1;
  private boltDz = 0;
  private peds: CharacterModel[] = [];
  private dogs: THREE.Group[] = [];
  private leashGeo = new THREE.BufferGeometry();
  private leashPos = new Float32Array(6);
  private leash: THREE.Line;

  constructor(private game: Game) {
    (game as any).dogWalkingRound = this;
    this.group.name = 'dog-walking-round';
    this.game.gfx.scene.add(this.group);
    this.buildPark();
    this.spawnPool();
    this.leashGeo.setAttribute('position', new THREE.BufferAttribute(this.leashPos, 3));
    this.leash = new THREE.Line(this.leashGeo, new THREE.LineBasicMaterial({ color: 0xff4a3a }));
    this.leash.visible = false;
    this.leash.frustumCulled = false;
    this.group.add(this.leash);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.target = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'You went down mid-round'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dog-walk', name: 'DOG WALK', glyph: 'D', bg: '#7a5a2a',
        rows: () => [
          { t: 'Dog Walking Round', s: this.active ? `Dog ${this.idx + 1}/${DOG_COUNT} - ${this.state} - ${Math.ceil(this.timeLeft)}s left` : '4 dogs, 4 loops, 4 minutes', c: '#ffd23f' },
          { t: 'Start a round', s: this.active ? 'Round live' : `Finish pays ${PAY.job} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private companion(): { adopted: boolean; following: boolean } | null {
    try { const d = (this.game as any).dog?.debug?.() as { adopted?: boolean; following?: boolean } | undefined; return d ? { adopted: !!d.adopted, following: !!d.following } : null; } catch { return null; }
  }
  private bark(text: string) {
    try { this.game.bus.emit('bark', { text, position: this.dogPos.clone(), kind: 'dog' }); } catch { /* bus optional */ }
  }

  private buildPark() {
    // Pavement strip only: hydrant + water bowl merged, plus 4 PropKit props.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      g.translate(x, y, z); parts.push(tint(g, hex));
    };
    add(new THREE.CylinderGeometry(0.18, 0.22, 0.8, 10), 0xd83a2e, CX, 0.4, CZ - 12);
    add(new THREE.CylinderGeometry(0.3, 0.3, 0.15, 12), 0x2a7ac0, CX, 0.08, CZ - 9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'dog-park-set'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'bench', { x: CX, z: CZ - 13, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 8 });
    props.add(this.group, 'sign', { x: CX, z: CZ - 5, rotY: Math.PI / 2, text: 'DOG\nWALK', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX, z: CZ - 1, rotY: 0.3 });
  }

  private spawnPool() {
    const mat = mats.std({ vertexColors: true, roughness: 0.85 });
    for (let i = 0; i < DOG_COUNT; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(CX + OWNER_OFF[i][0], this.ground(CX + OWNER_OFF[i][0], CZ + OWNER_OFF[i][1]), CZ + OWNER_OFF[i][1]);
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(dogGeo(COATS[i]), mat);
      mesh.castShadow = false; mesh.scale.setScalar(1.05);
      g.add(mesh);
      g.visible = false;
      g.name = `walk-dog-${NAMES[i]}`;
      this.group.add(g);
      this.dogs.push(g);
      if (this.dogs.length === DOG_COUNT) this.realHerd = dress(this.dogs, 'dog', { trial: true, owner: this.group });
    }
  }

  private ownerPos(i: number) { return { x: CX + OWNER_OFF[i][0], z: CZ + OWNER_OFF[i][1] }; }
  private makeLoop(_i: number) {
    // Rectangle along the pavement: x 314.5..317.5, z -111..-99 (north of z=-82).
    this.waypoints = [
      { x: CX - 1.5, z: CZ - 15 },
      { x: CX + 1.5, z: CZ - 15 },
      { x: CX + 1.5, z: CZ - 3 },
      { x: CX - 1.5, z: CZ - 3 },
    ];
    this.wp = 0;
  }
  private targetPos(): { x: number; z: number } {
    if (this.state === 'bolting') return { x: this.dogPos.x, z: this.dogPos.z };
    if (this.state === 'return' || this.state === 'leash') return this.ownerPos(this.idx);
    return this.waypoints[this.wp] ?? this.ownerPos(this.idx);
  }
  private setDogVisible(i: number, v: boolean) {
    const d = this.dogs[i]; if (d) d.visible = v;
    const p = this.peds[i]; if (p) p.object.visible = v;
  }

  private startRound() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('DOG WALKING', 'Go to the dog park first'); return; }
    this.active = true; this.idx = 0; this.done = 0; this.lost = 0;
    this.timeLeft = ROUND_SECONDS;
    this.beginDog();
    this.game.bus.emit('mission', { kind: 'start', id: 'dog-walking-round', text: 'Walk 4 dogs around 4 loops' });
    this.game.hud.toast('DOG WALKING', `4 dogs in 4 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private beginDog() {
    this.state = 'leash'; this.walkT = 0; this.bolted = false;
    this.makeLoop(this.idx);
    const o = this.ownerPos(this.idx);
    this.dogPos.set(o.x + 1.2, this.ground(o.x, o.z), o.z + 1.2);
    this.dogs[this.idx]?.position.copy(this.dogPos);
    this.setDogVisible(this.idx, true);
    const p = this.peds[this.idx];
    if (p) { p.object.position.set(o.x, this.ground(o.x, o.z), o.z); p.object.rotation.y = Math.atan2(CX - o.x, CZ - o.z); }
    this.syncTarget();
  }
  private syncTarget() {
    const t = this.targetPos();
    this.blip.x = t.x; this.blip.z = t.z;
    this.blip.color = this.state === 'bolting' ? '#ff4a3a' : this.state === 'leash' ? '#ffd23f' : '#3cdc5a';
    this.blip.size = 9;
    this.target.set(t.x, 0.06, t.z, this.state === 'bolting' ? 2.2 : 1.8);
    this.target.setColor(this.state === 'bolting' ? 0xff4a3a : this.state === 'leash' ? 0xffd23f : 0x3cdc5a);
    this.target.setVisible(true);
    this.ring.set(t.x, 0.06, t.z, 2.2);
  }

  private leashUp() {
    if (!this.active || this.state !== 'leash') return;
    this.state = 'walking'; this.walkT = 0;
    const hasBolted = this.bolted || this.lost > 0;
    this.willBolt = !hasBolted && (this.idx >= 2 || Math.random() < 0.4);
    this.boltAt = 8 + Math.random() * 7;
    this.game.hud.toast('LEASHED!', `${NAMES[this.idx]} - walk the loop, follow the green ring`);
    this.syncTarget();
  }
  private startBolt() {
    this.state = 'bolting'; this.bolted = true;
    const a = Math.random() * Math.PI * 2;
    this.boltDx = Math.cos(a); this.boltDz = Math.sin(a);
    this.boltLeft = this.companion()?.following ? 7 : BOLT_SECONDS;
    this.bark('WOOF! WOOF!');
    this.game.hud.toast('BOLTER!', `${NAMES[this.idx]} is dashing - hold to call it back!`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    this.syncTarget();
  }
  private callBack() {
    if (!this.active || this.state !== 'bolting') return;
    const p = this.game.player.position;
    this.dogPos.set(p.x - Math.sin(this.game.player.facing) * 2, this.ground(p.x, p.z), p.z - Math.cos(this.game.player.facing) * 2);
    this.state = 'walking';
    this.bark('WOOF!');
    this.game.hud.toast('CALLED BACK!', `${NAMES[this.idx]} is back on the leash`);
    this.syncTarget();
  }
  private loseDog() {
    this.dogs[this.idx].visible = false;
    this.peds[this.idx].object.visible = false;
    this.lost++;
    this.leash.visible = false;
    this.game.hud.toast('DOG LOST!', `${NAMES[this.idx]} got away - next dog`);
    this.advance();
  }
  private handBack() {
    if (!this.active || this.state !== 'return') return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dog walking loop' });
    this.game.hud.toast(`${NAMES[this.idx]} HOME`, `Loop done - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++;
    this.leash.visible = false;
    this.setDogVisible(this.idx, false);
    this.advance();
  }
  private advance() {
    this.idx++;
    if (this.idx >= DOG_COUNT) { this.finishRound(this.done >= DOG_COUNT); return; }
    this.beginDog();
  }
  private finishRound(allDone: boolean) {
    if (!this.active) return;
    if (allDone) {
      this.rounds++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dog walking round complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dog-walking-round', text: `4 dogs walked - +${PAY.job} dollars` });
      this.game.hud.toast('ROUND BANKED!', `All 4 dogs walked - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dog-walking-round', text: `${this.done} of 4 dogs walked` });
      this.game.hud.toast('ROUND OVER', `${this.done}/4 dogs walked - no bonus payout`);
    }
    this.endRound(true);
  }
  private endRound(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.target.setVisible(false);
    this.leash.visible = false;
    for (let i = 0; i < DOG_COUNT; i++) this.setDogVisible(i, false);
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'dog-walking-round', text: why }); this.game.hud.toast('ROUND OVER', why); }
  }

  private updateDog(dt: number) {
    const p = this.game.player.position;
    const dog = this.dogs[this.idx];
    if (!dog) return;
    if (this.state === 'bolting') {
      this.boltLeft -= dt;
      this.dogPos.x += this.boltDx * 9 * dt;
      this.dogPos.z += this.boltDz * 9 * dt;
      if (Math.hypot(this.dogPos.x - CX, this.dogPos.z - CZ) > 12) { this.boltDx *= -1; this.boltDz *= -1; }
      this.dogYaw = Math.atan2(this.boltDx, this.boltDz);
      this.dogPos.y = this.ground(this.dogPos.x, this.dogPos.z);
      if (this.boltLeft <= 0) { this.loseDog(); return; }
      this.syncTarget();
      this.target.set(this.dogPos.x, 0.06, this.dogPos.z, 2.2 + Math.sin(this.game.time * 8) * 0.3);
    } else if (this.state === 'walking' || this.state === 'return') {
      this.walkT += dt;
      if (this.state === 'walking' && this.willBolt && !this.bolted && this.walkT >= this.boltAt) this.startBolt();
      const tx = p.x - Math.sin(this.game.player.facing) * 2.2, tz = p.z - Math.cos(this.game.player.facing) * 2.2;
      const dx = tx - this.dogPos.x, dz = tz - this.dogPos.z, d = Math.hypot(dx, dz);
      const speed = this.game.player.vehicle ? 14 : Math.max(5, Math.min(9, d * 1.6));
      if (d > 0.3) {
        this.dogPos.x += (dx / d) * Math.min(d, speed * dt);
        this.dogPos.z += (dz / d) * Math.min(d, speed * dt);
        this.dogYaw = Math.atan2(dx, dz);
      }
      this.dogPos.y = this.ground(this.dogPos.x, this.dogPos.z);
      // waypoint arrival
      if (this.state === 'walking' && this.wp < this.waypoints.length) {
        const w = this.waypoints[this.wp];
        if (Math.hypot(p.x - w.x, p.z - w.z) < 3.5) {
          this.wp++;
          if (this.wp >= this.waypoints.length) {
            this.state = 'return';
            this.game.hud.toast('LOOP DONE!', `${NAMES[this.idx]} - head back to the owner`);
          } else this.game.hud.toast('CHECKPOINT', `Corner ${this.wp}/4`);
          this.syncTarget();
        }
      }
    } else { // leash: dog sits beside owner
      const o = this.ownerPos(this.idx);
      this.dogPos.set(o.x + 1.2, this.ground(o.x, o.z), o.z + 1.2);
      this.dogYaw = Math.atan2(CX - o.x, CZ - o.z);
    }
    const bob = this.state === 'bolting' || (this.state !== 'leash' && Math.hypot(this.dogPos.x - p.x, this.dogPos.z - p.z) > 3)
      ? Math.abs(Math.sin(this.game.time * 10)) * 0.05 : 0;
    dog.position.set(this.dogPos.x, this.dogPos.y + bob, this.dogPos.z);
    dog.rotation.set(0, this.dogYaw, 0);
    // leash line player -> dog
    if (this.state !== 'leash') {
      this.leashPos[0] = p.x; this.leashPos[1] = p.y + 1.1; this.leashPos[2] = p.z;
      this.leashPos[3] = this.dogPos.x; this.leashPos[4] = this.dogPos.y + 0.6; this.leashPos[5] = this.dogPos.z;
      this.leashGeo.attributes.position.needsUpdate = true;
      this.leash.visible = true;
    } else this.leash.visible = false;
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'dog-walk-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Start dog walking round - 4 dogs, finish pays ${PAY.job} dollars`,
          act: () => this.startRound(),
        });
      }

      const near60 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 3600;
      for (const m of this.peds) m.object.visible = near60;
      this.breathePeople(this.peds, dt);
      const comp = this.companion();
      this.setHud(camNear ? `DOG WALKING - 4 dogs, 4 loops, each ${PAY.petty} dollars, finish ${PAY.job} dollars${comp?.adopted ? ` - ${NAMES[0]} companion: ${comp.following ? 'following' : 'away'}` : ''}${this.rounds ? ` - rounds banked ${this.rounds}` : ''}` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false, `Out of time - ${this.done} of 4 dogs walked`); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.blip.x, 0.06, this.blip.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.updateDog(dt);
    if (!this.active) return; // loseDog may have ended the round
    const t = this.targetPos();
    const nearT = (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25;
    if (!this.game.dead && !this.game.player.vehicle && this.state !== 'walking') {
      if (this.state === 'leash' && nearT) {
        (this.game as any).interact?.offer({
          id: 'dog-walk-leash', x: t.x, y: 1.2, z: t.z, r: 3.5, priority: 5, hold: 1,
          label: `Leash ${NAMES[this.idx]} - hold to work, then walk the loop`,
          act: () => this.leashUp(),
        });
      } else if (this.state === 'return' && nearT) {
        (this.game as any).interact?.offer({
          id: 'dog-walk-return', x: t.x, y: 1.2, z: t.z, r: 3.5, priority: 5, hold: 1,
          label: `Hand ${NAMES[this.idx]} back - hold to work, +${PAY.petty} dollars`,
          act: () => this.handBack(),
        });
      } else if (this.state === 'bolting' && (p.x - this.dogPos.x) ** 2 + (p.z - this.dogPos.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'dog-walk-call', x: this.dogPos.x, y: 1.2, z: this.dogPos.z, r: 4.5, priority: 6, hold: 1,
          label: `Call ${NAMES[this.idx]} back - hold to work - ${Math.ceil(this.boltLeft)}s left`,
          act: () => this.callBack(),
        });
      }
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      for (const m of this.peds) if (m.object.visible) { try { m.update(dt); } catch { /* not ready */ } }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const stateTxt = this.state === 'bolting' ? `BOLTING - ${Math.ceil(this.boltLeft)}s left` : this.state === 'leash' ? 'LEASH UP' : this.state === 'return' ? 'RETURN TO OWNER' : `LOOP CORNER ${this.wp}/4`;
    this.setHud(`${NAMES[this.idx].toUpperCase()} ${this.idx + 1}/${DOG_COUNT} - ${stateTxt} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.done} banked${this.lost ? `, ${this.lost} lost` : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, dog: this.active ? this.idx : -1,
      state: this.state, completed: this.done, lost: this.lost,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      waypoint: this.wp, rounds: this.rounds, peds: this.peds.length,
      companion: this.companion(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.active = false;
    try { this.ring.remove(); this.target.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.leash);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.leashGeo.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).dogWalkingRound;
  }
}
