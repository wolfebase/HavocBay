import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

// Moved from the crossing (-82, 164) to the pavement north of z = 164:
// 55 m away, 12 m off the street, 18 m from the next feature.
// Show spot (from `node tools/near.mjs spot -136 152`): x -121, y 2, z 152.
const CX = -136, CZ = 152;
const NEAR = 300;
const RESCUE_SECS = 240;
const SCENT_SECS = 25;
const HOLD_S = 1.5;
const FAST_SECS = 40;
const OPEN_H = 8, CLOSE_H = 18;
const DOG_HOME: [number, number] = [CX + 4.5, CZ + 2]; // pavement, 10 m off z = 164
const SPOTS: { dx: number; dz: number }[] = [
  // run-only victims along the same pavement strip (z 151-154, 10-13 m off z = 164,
  // x 9-21 m off the x = -164 / -82 streets): never in a lane or a building
  { dx: -17, dz: -1 },
  { dx: -8, dz: 2 },
  { dx: 4, dz: -1 },
  { dx: 14, dz: 2 },
];

interface Victim {
  model: CharacterModel;
  x: number; y: number; z: number;
  freed: boolean;
  fleeT: number;
  fleeX: number; fleeZ: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number, rotX = 0, rotZ = 0) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotX) g.rotateX(rotX);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
};

function dogGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.34, 12, 9); body.scale(0.92, 0.88, 1.5); body.translate(0, 0.44, 0); p.push(tint(flat(body), 0x2b2f36));
  const head = new THREE.SphereGeometry(0.23, 12, 9); head.translate(0, 0.66, 0.48); p.push(tint(flat(head), 0x2b2f36));
  const snout = new THREE.BoxGeometry(0.19, 0.13, 0.24); snout.translate(0, 0.6, 0.72); p.push(tint(flat(snout), 0x9aa3ad));
  const nose = new THREE.SphereGeometry(0.05, 8, 6); nose.translate(0, 0.63, 0.85); p.push(tint(flat(nose), 0x111111));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.035, 6, 5); eye.translate(s * 0.11, 0.72, 0.66); p.push(tint(flat(eye), 0x111111));
    const ear = new THREE.ConeGeometry(0.09, 0.26, 8); ear.translate(s * 0.16, 0.86, 0.44); p.push(tint(flat(ear), 0x14171c));
    for (const zz of [0.32, -0.32]) { const leg = new THREE.CylinderGeometry(0.055, 0.045, 0.44, 7); leg.translate(s * 0.17, 0.22, zz); p.push(tint(flat(leg), 0x2b2f36)); }
  }
  const collar = new THREE.BoxGeometry(0.38, 0.1, 0.16); collar.translate(0, 0.62, 0.28); p.push(tint(flat(collar), 0xff6a1a));
  const tail = new THREE.CylinderGeometry(0.035, 0.02, 0.34, 6); tail.rotateX(-0.7); tail.translate(0, 0.56, -0.52); p.push(tint(flat(tail), 0x9aa3ad));
  return mergeGeometries(p, false)!;
}

export class K9RescueUnit implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private arrow!: InstHandle;
  private slab!: InstHandle;
  private dog = new THREE.Group();
  private dogX = DOG_HOME[0]; private dogZ = DOG_HOME[1]; private dogYaw = 0;
  private victims: Victim[] = [];
  private slabPed: Victim | null = null;
  private slabX = 0; private slabZ = 0; private slabHit = false;
  private rubble: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private idx = 0;
  private startTime = 0;
  private deadline = 0;
  private scentSince = 0;
  private faded = false;
  private fadeAnnounced = false;
  private acc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private col: RAPIER.Collider | null = null;
  private companion = false;

  constructor(private game: Game) {
    (game as any).k9RescueUnit = this;
    this.group.name = 'k9-rescue-unit';
    this.game.gfx.scene.add(this.group);
    this.buildStation();
    const geo = dogGeo();
    this.myGeos.push(geo);
    const dogMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    dogMesh.castShadow = false;
    dogMesh.scale.setScalar(1.15);
    this.dog.add(dogMesh);
    this.dog.name = 'k9-dog-rex';
    this.group.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group, colors: [0x3a3f48] });
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sy: 14, color: 0x3cdc5a, owner: this.group });
    this.arrow = inst.add('arrow', { x: CX, y: 3, z: CZ, scale: 1.2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.slab = inst.add('box', { x: 0, y: 0.4, z: 0, sx: 3, sy: 0.35, sz: 2, color: 0x8a8f96, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'k9', name: 'K9 RESCUE', glyph: 'K', bg: '#1c5c2e',
        rows: () => [
          { t: 'K9 Rescue Unit', s: this.active ? `Ped ${this.idx + 1}/4 - ${Math.max(0, Math.ceil(this.deadline - this.game.time))}s left` : '08:00-18:00, follow Rex', c: '#3cdc5a' },
          { t: 'Start at the tent', s: `${CX}, ${CZ} on foot - ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private scentAge(): number { return this.game.time - this.scentSince; }
  private elapsed(): number { return this.game.time - this.startTime; }
  private current(): Victim | null { return this.active && this.idx < this.victims.length ? this.victims[this.idx] : null; }

  private buildStation() {
    const p: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    for (const [dx, dz] of [[-4, -2.5], [4, -2.5], [-4, 2.5], [4, 2.5]] as const) box(p, CX + dx, gy + 1.5, CZ + dz, 0.18, 3, 0.18, 0x6a4a28);
    box(p, CX, gy + 3.15, CZ, 9.5, 0.22, 5.5, 0xff6a1a, 0.08);
    box(p, CX - 2.2, gy + 0.6, CZ + 2.4, 4.4, 1.2, 1.0, 0x7a5a34);
    box(p, CX + 2.6, gy + 0.45, CZ - 2.4, 1.2, 0.9, 1.2, 0x8a6a40);
    box(p, CX + 2.6, gy + 1.35, CZ - 2.4, 1.2, 0.9, 1.2, 0x9a7a4a, 0.1);
    // red barrel: real prop barrel below, at (CX - 5, CZ + 1)
    box(p, CX - 5.5, gy + 0.05, CZ - 2.5, 2.2, 0.1, 1.8, 0xb0b6ba);
    box(p, CX - 5.5, gy + 1.2, CZ - 2.5, 2.6, 0.18, 0.3, 0x3a7ac0);
    box(p, CX - 5.5, gy + 1.75, CZ - 2.5, 2.6, 0.18, 0.3, 0x3a7ac0);
    box(p, CX, gy + 2.6, CZ - 2.9, 3.4, 0.9, 0.12, 0xffe9a8);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    inst.add(prop('barrel'), { x: CX - 5, y: gy, z: CZ + 1, scale: 1.2, color: 0xd83a2a, owner: this.group });
    try { this.col = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(4.75, 1.6, 2.75).setTranslation(CX, gy + 1.6, CZ)); } catch { /* world optional */ }
  }

  private spawnVictim(x: number, z: number, i: number): Victim {
    const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', i % 2 === 1, () => 0.11 + i * 0.17));
    const y = this.ground(x, z);
    m.object.position.set(x, y, z);
    m.object.rotation.y = Math.atan2(CX - x, CZ - z);
    m.whenReady.then(() => m.play('sit', 0)).catch(() => {});
    this.group.add(m.object);
    return { model: m, x, y, z, freed: false, fleeT: 0, fleeX: 0, fleeZ: 0 };
  }

  private buildRubble() {
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < SPOTS.length; i++) {
      const x = CX + SPOTS[i].dx, z = CZ + SPOTS[i].dz, y = this.ground(x, z);
      box(p, x + 1.4, y + 0.35, z + 0.3, 1.6, 0.7, 1.1, 0x9a9ea2, 0.12, 0.15);
      box(p, x - 1.3, y + 0.3, z - 0.8, 1.4, 0.6, 1, 0x7e848a, -0.1, 0.2);
      box(p, x + 0.2, y + 0.2, z + 0.6, 1.1, 0.4, 0.8, 0xb0b6ba, 0.05, -0.12);
      box(p, x - 0.5, y + 0.85, z - 0.3, 0.9, 0.35, 0.7, 0xff6a1a, 0.2);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.receiveShadow = true;
    this.rubble = mesh;
    this.group.add(mesh);
  }

  private clearPeople() {
    for (const v of this.victims) this.group.remove(v.model.object);
    this.victims.length = 0;
    if (this.slabPed) { this.group.remove(this.slabPed.model.object); this.slabPed = null; }
    if (this.rubble) { this.group.remove(this.rubble); this.myGeos = this.myGeos.filter((g) => g !== this.rubble!.geometry); this.rubble.geometry.dispose(); this.rubble = null; }
    this.slab.setVisible(false);
    this.arrow.setVisible(false);
  }

  private start() {
    if (this.active || !this.open() || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.clearPeople();
    const d = this.game.feature<{ debug?: () => { active?: boolean } }>('DogCompanion');
    this.companion = !!d?.debug?.()?.active;
    this.victims = SPOTS.map((s, i) => this.spawnVictim(CX + s.dx, CZ + s.dz, i));
    this.buildRubble();
    this.slabX = (CX + SPOTS[0].dx + CX + SPOTS[1].dx) / 2;
    this.slabZ = CZ + 1; // on the pavement strip, between the first two victims
    this.slabPed = this.spawnVictim(this.slabX, this.slabZ, 5);
    this.slab.setTRS(this.slabX, this.ground(this.slabX, this.slabZ) + 0.55, this.slabZ, 3, 0.35, 2);
    this.slab.setColor(0x8a8f96);
    this.slab.setVisible(true);
    this.slabHit = false;
    this.active = true;
    this.idx = 0;
    this.startTime = this.game.time;
    this.deadline = this.game.time + RESCUE_SECS;
    this.scentSince = this.game.time;
    this.faded = false; this.fadeAnnounced = false; this.acc = 0;
    this.dogX = this.game.player.position.x; this.dogZ = this.game.player.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'k9-rescue-unit', text: 'Follow Rex to 4 trapped peds' });
    this.game.hud.toast('K9 RESCUE!', `Rex is on the scent${this.companion ? ' - your dog tags along' : ''} - 4 peds, 4 minutes`);
    this.game.bus.emit('bark', { text: 'WOOF! WOOF!', kind: 'dog', position: new THREE.Vector3(this.dogX, 1, this.dogZ) });
  }

  private free(v: Victim) {
    if (!this.active || v.freed || this.disposed) return;
    const wasFaded = this.faded;
    v.freed = true; v.fleeT = 0;
    const away = Math.atan2(v.x - CX, v.z - CZ);
    v.fleeX = Math.sin(away) * 3.2; v.fleeZ = Math.cos(away) * 3.2;
    v.model.whenReady.then(() => v.model.play('run', 0)).catch(() => {});
    const pay = this.elapsed() < FAST_SECS ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'k9 ped freed' });
    this.game.hud.toast('PED FREED!', `+${pay} dollars${this.elapsed() < FAST_SECS ? ' - speed double' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(v.x, 1, v.z) });
    if (wasFaded) {
      this.deadline -= 10;
      this.game.hud.toast('SCENT FADED!', 'Freeing mid-fade cost 10 seconds');
    }
    this.scentSince = this.game.time;
    this.faded = false; this.fadeAnnounced = false;
    this.idx++;
    if (this.idx >= this.victims.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'k9 rescue complete' });
      try { this.game.wanted?.addHeat?.(-50); } catch { /* heat optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'k9-rescue-unit' });
      this.game.hud.toast('ALL FOUR FREED!', `+${PAY.big} dollars in ${Math.round(this.elapsed())} seconds`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'k9-rescue-unit' });
      this.game.hud.toast('RESCUE FAILED', 'The clock ran out - Rex is waiting at the station');
    }
    this.clearPeople();
    this.ring.setVisible(false); this.beam.setVisible(true); this.beam.setTRS(CX, 0, CZ, 1, 14, 1);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private moveDog(tx: number, tz: number, speed: number, dt: number) {
    const dx = tx - this.dogX, dz = tz - this.dogZ;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) return;
    const step = Math.min(d, speed * dt);
    this.dogX += (dx / d) * step;
    this.dogZ += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - this.dogYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.dogYaw += dy * Math.min(1, 10 * dt);
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.beam.setVisible(this.open());
      this.beam.setTRS(CX, 0, CZ, 1, 14, 1);
      this.ring.set(CX, this.ground(CX, CZ) + 0.1, CZ, 3 + Math.sin(this.game.time * 3) * 0.25);
      this.ring.setVisible(true);
      this.moveDog(DOG_HOME[0], DOG_HOME[1], 6, dt);
      this.syncDog(dt);
      this.setHud(this.open() ? 'K9 RESCUE UNIT - start at the orange tent' : 'K9 RESCUE UNIT - open 08:00 to 18:00');
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'k9-rescue-start', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1,
          label: `Start K9 rescue - 4 trapped peds - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // 1 Hz scent-fade check
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!this.faded && this.scentAge() >= SCENT_SECS) {
        this.faded = true;
        if (!this.fadeAnnounced) {
          this.fadeAnnounced = true;
          this.game.hud.toast('SCENT FADING!', 'Rex is losing the trail - free the next ped fast');
        }
      }
    }
    const left = this.deadline - this.game.time;
    if (left <= 0) { this.finish(false); return; }
    const cur = this.current();
    if (!cur) { this.finish(true); return; }
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.blip.color = this.faded ? '#8a8f96' : '#3cdc5a';
    this.game.frameBlips.push(this.blip);
    const gy = this.ground(cur.x, cur.z);
    this.ring.set(cur.x, gy + 0.1, cur.z, 2.4 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.faded ? 0x8a8f96 : 0x3cdc5a);
    this.ring.setVisible(true);
    this.arrow.set(cur.x, gy + 3.4, cur.z, 1.1);
    this.arrow.setVisible(true);
    // dog leads to the current victim and waits beside it (hands-free)
    this.moveDog(cur.x + 1.4, cur.z + 1.4, this.faded ? 4 : 7.5, dt);
    this.syncDog(dt);
    // trapped peds shiver in place; freed peds run off
    for (const v of this.victims) {
      if (!v.freed) {
        v.model.object.position.set(v.x, v.y + Math.abs(Math.sin(this.game.time * 6 + v.x)) * 0.02, v.z);
        v.model.update(dt);
      } else if (v.fleeT < 4) {
        v.fleeT += dt;
        v.model.object.position.x += v.fleeX * dt;
        v.model.object.position.z += v.fleeZ * dt;
        v.model.object.position.y = this.ground(v.model.object.position.x, v.model.object.position.z);
        v.model.object.rotation.y = Math.atan2(v.fleeX, v.fleeZ);
        v.model.update(dt);
      } else if (v.fleeT >= 4) this.group.remove(v.model.object);
    }
    // collapsed slab ped: one bite within 3 m costs 10 s
    if (this.slabPed) {
      const sp = this.slabPed;
      if (!sp.freed && !this.slabHit && (p.x - sp.x) ** 2 + (p.z - sp.z) ** 2 < 9) {
        this.slabHit = true;
        this.deadline -= 10;
        this.game.hud.toast('SLAB PED!', 'A collapsed ped blocked the route - 10 seconds lost');
        sp.freed = true; sp.fleeT = 0;
        const away = Math.atan2(sp.x - CX, sp.z - CZ);
        sp.fleeX = Math.sin(away) * 3; sp.fleeZ = Math.cos(away) * 3;
        sp.model.whenReady.then(() => sp.model.play('run', 0)).catch(() => {});
        this.slab.setVisible(false);
      }
      if (sp.freed && sp.fleeT < 4) {
        sp.fleeT += dt;
        sp.model.object.position.x += sp.fleeX * dt;
        sp.model.object.position.z += sp.fleeZ * dt;
        sp.model.object.position.y = this.ground(sp.model.object.position.x, sp.model.object.position.z);
        sp.model.update(dt);
      } else if (sp.freed && sp.fleeT >= 4) this.group.remove(sp.model.object);
      else if (!sp.freed) {
        sp.model.object.position.set(sp.x, sp.y + Math.abs(Math.sin(this.game.time * 5)) * 0.02, sp.z);
        sp.model.object.rotation.z = 0.25 * Math.sin(this.game.time * 2);
        sp.model.update(dt);
      }
    }
    if (!this.game.dead && !this.game.player.vehicle && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
      const pay = this.elapsed() < FAST_SECS ? PAY.petty * 2 : PAY.petty;
      (this.game as any).interact?.offer({
        id: `k9-free-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 4, priority: 7, hold: HOLD_S,
        label: `Hold to free ped ${this.idx + 1}/4 - ${pay} dollars${this.faded ? ' - scent fading' : ''}`,
        act: () => this.free(cur),
      });
    }
    this.setHud(`K9 RESCUE ${this.idx}/4 FREED - ${Math.max(0, Math.ceil(left))}s left - ${this.faded ? 'SCENT FADING!' : 'follow Rex'}${this.game.player.vehicle ? ' - get out on foot' : ''}`);
  }

  private syncDog(dt: number) {
    void dt;
    const moving = Math.hypot(this.dogX - this.dog.position.x, this.dogZ - this.dog.position.z) > 0.01;
    this.dog.position.set(this.dogX, this.ground(this.dogX, this.dogZ) + (moving ? Math.abs(Math.sin(this.game.time * 9)) * 0.04 : 0), this.dogZ);
    this.dog.rotation.set(0, this.dogYaw, moving ? Math.sin(this.game.time * 9) * 0.05 : Math.sin(this.game.time * 2.2) * 0.04);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      freed: this.idx,
      victims: this.victims.length,
      faded: this.faded,
      scentAge: +this.scentAge().toFixed(1),
      timeLeft: this.active ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
      dogX: +this.dogX.toFixed(1),
      dogZ: +this.dogZ.toFixed(1),
      companion: this.companion,
      open: this.open(),
      slabHit: this.slabHit,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* already gone */ } this.col = null; }
    this.realHerd?.dispose();
    this.clearPeople();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ring?.remove(); this.beam?.remove(); this.arrow?.remove(); this.slab?.remove();
    this.hud?.remove();
    delete (this.game as any).k9RescueUnit;
  }
}
