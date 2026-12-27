/**
 * S3595 - Mud Crown Brawl, Palm Flats rebuild.
 * The mud is the weapon: a brawler only slips while the pit is churned.
 * One stucco pit front (north, facing the Show spot) with coral rails, a
 * brass crown on a stand, a neon MUD CROWN sign, a parked car at the kerb
 * and two brawler peds. The pit surface churns in waves every 4 s on one
 * unique emissive material. The Churn Brawl: entry PAY.petty, 120 s, hold
 * 1 s on a brawler in the churn for PAY.petty; a dry-ground shove costs
 * 10 s. Six churn shoves pay PAY.job and bank the crown; a dirty finish
 * (any dry shove) adds 15 heat. At rest: only the front and one ring <= 3 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 466, CZ = 464;
const NEAR = 300;
const PIT_R = 7;
const DURATION = 120;
const GOAL = 6;
const CHURN_PERIOD = 4;
const CHURN_ON = 2;

const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (rz) g.rotateZ(rz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

interface Brawler {
  model: CharacterModel;
  angle: number; dir: number; cool: number; slip: number; home: { x: number; z: number };
}

export class MudCrownBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2dd8c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private brawlers: Brawler[] = [];
  private car: Vehicle | null = null;
  private shoves = 0;
  private dryShoves = 0;
  private timeLeft = 0;
  private churnEnv = 0;
  private wonT = 0;
  private crowns = 0;
  private mudMat = mats.unique({ color: 0x6b4423, roughness: 0.95, emissive: 0x2dd8c8, emissiveIntensity: 0.15 });
  private mudMesh!: THREE.Mesh;
  private mudBase: Float32Array | null = null;
  private crownMesh!: THREE.Mesh;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private propRoots: THREE.Object3D[] = [];

  constructor(private game: Game) {
    (game as any).mudCrownBrawl = this;
    this.group.name = 'mud-crown-brawl';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ - PIT_R - 1, scale: 2.8, color: 0xff6b5e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endBrawl(false, 'You went down in the mud'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mud-crown', name: 'MUD CROWN', glyph: 'M', bg: '#6b4423',
        rows: () => [
          { t: 'Mud Crown Brawl', s: this.active ? `${this.shoves}/${GOAL} churn shoves - ${Math.ceil(this.timeLeft)}s left` : `Entry ${PAY.petty} dollars, ${GOAL} churn shoves pay ${PAY.job} dollars`, c: '#ffd98a' },
          { t: 'Enter the Churn Brawl', s: this.active ? 'Brawl live' : 'Shove brawlers only while the mud churns', act: () => this.startBrawl() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand pad under the pit and front apron.
    part(parts, new THREE.CylinderGeometry(PIT_R + 2.2, PIT_R + 2.2, 0.18, 28), 0xe8d3a0, CX, 0.09, CZ);
    part(parts, new THREE.BoxGeometry(22, 0.18, 5), 0xe8d3a0, CX, 0.09, CZ - PIT_R - 2.2);
    // Stucco pit front (north wall, facing -z) with coral rail on top.
    part(parts, new THREE.BoxGeometry(18, 2.2, 1.1), 0xf2e3c8, CX, 1.1, CZ - PIT_R - 0.55);
    part(parts, new THREE.BoxGeometry(18.4, 0.35, 1.5), 0xe0c49a, CX, 2.32, CZ - PIT_R - 0.55);
    for (let i = 0; i < 9; i++) part(parts, new THREE.BoxGeometry(0.5, 0.7, 0.5), 0xff6b5e, CX - 8 + i * 2, 2.8, CZ - PIT_R - 0.55);
    part(parts, new THREE.CylinderGeometry(0.12, 0.12, 18.2, 8), 0xff6b5e, CX, 3.2, CZ - PIT_R - 0.55, 0, Math.PI / 2);
    // Turquoise posts flanking the front, with coral caps.
    for (const dx of [-9.6, 9.6]) {
      part(parts, new THREE.CylinderGeometry(0.22, 0.26, 3.6, 8), 0x2dd8c8, CX + dx, 1.8, CZ - PIT_R - 0.55);
      part(parts, new THREE.SphereGeometry(0.34, 10, 8), 0xff6b5e, CX + dx, 3.75, CZ - PIT_R - 0.55);
    }
    // Pit rim: log ring around the mud, gap at the north entry under the front.
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      if (Math.abs(Math.sin(a)) < 0.25 && Math.cos(a) < 0) continue; // north entry gap
      const x = CX + Math.cos(a) * (PIT_R + 0.5), z = CZ + Math.sin(a) * (PIT_R + 0.5);
      const g = new THREE.CylinderGeometry(0.3, 0.3, 2.6, 8);
      g.rotateZ(Math.PI / 2); g.rotateY(Math.PI / 2 - a); g.translate(x, 0.3, z);
      parts.push(tint(g.toNonIndexed(), 0x6e4e2c));
    }
    // Entry plank through the gap.
    part(parts, new THREE.BoxGeometry(1.7, 0.12, 3.2), 0x8a6a3a, CX, 0.2, CZ - PIT_R - 0.6);
    // Crown stand (east, on the apron): stone plinth + brass column.
    part(parts, new THREE.BoxGeometry(1.6, 0.7, 1.6), 0xcfc4b0, CX + 11, 0.35, CZ - 4);
    part(parts, new THREE.CylinderGeometry(0.18, 0.24, 1.6, 8), 0xb8862a, CX + 11, 1.5, CZ - 4);
    this.mergedGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (this.mergedGeo) {
      const mesh = new THREE.Mesh(this.mergedGeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
      mesh.name = 'mud-pit-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Brass crown on the stand (shared material, visibility/scale only).
    const crownGeo = new THREE.Group();
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.4, 0.42, 8), mats.std({ color: 0xd9a832, roughness: 0.3, metalness: 0.85 }));
    band.castShadow = false;
    crownGeo.add(band);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.32, 6), mats.std({ color: 0xf2c94c, roughness: 0.3, metalness: 0.85 }));
      spike.position.set(Math.cos(a) * 0.44, 0.36, Math.sin(a) * 0.44); spike.castShadow = false;
      crownGeo.add(spike);
    }
    this.crownMesh = band;
    crownGeo.position.set(CX + 11, 2.5, CZ - 4);
    crownGeo.name = 'mud-crown';
    this.group.add(crownGeo);
    // Mud surface: one disc, waves displaced in update() while churned.
    const mudGeo = new THREE.CylinderGeometry(PIT_R, PIT_R, 0.22, 28, 3);
    this.mudBase = Float32Array.from(mudGeo.attributes.position.array);
    this.mudMesh = new THREE.Mesh(mudGeo, this.mudMat);
    this.mudMesh.name = 'mud-surface';
    this.mudMesh.position.set(CX, 0.12, CZ);
    this.mudMesh.castShadow = false; this.mudMesh.receiveShadow = true;
    this.group.add(this.mudMesh);
    // Six PropKit props only.
    const addProp = (kind: any, o: any) => { try { const r = props.add(this.group, kind, o); if (r) this.propRoots.push(r); } catch { /* prop optional */ } };
    addProp('neon', { x: CX, y: 4.6, z: CZ - 11.8, rotY: Math.PI, text: 'MUD CROWN', color: 0x2dd8c8 });
    addProp('lamp', { x: CX - 11.5, z: CZ - 10 });
    addProp('desk', { x: CX + 12.5, z: CZ - 9, rotY: -0.5, text: 'CROWN' });
    addProp('stall', { x: CX - 12.5, z: CZ + 2, rotY: 0.3, text: 'MUD CROWN', color: 0xff6b5e });
    addProp('floodlight', { x: CX + 12.5, z: CZ + 6, rotY: Math.PI });
    addProp('barrel', { x: CX - 10, z: CZ + 8, rotY: 0.4 });
    // Two brawler peds, idling at the pit edge until a brawl starts.
    const homes: { x: number; z: number }[] = [{ x: CX - 3.5, z: CZ - 3.5 }, { x: CX + 3.5, z: CZ - 3.5 }];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i === 1, () => 0.31 + i * 0.17)); } catch { /* default */ }
      m.object.position.set(homes[i].x, 0, homes[i].z);
      m.object.rotation.y = Math.atan2(CX - homes[i].x, CZ - homes[i].z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.brawlers.push({ model: m, angle: i ? 2.4 : 0.4, dir: i ? -1 : 1, cool: 0, slip: 0, home: homes[i] });
    }
    // One real parked car at the kerb on the east road (x = 492 - 6.5).
    try {
      const v = this.game.spawnVehicle('sedan', _v.set(485.5, 0.9, CZ), Math.PI / 2, 0xff6b5e);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* no car this load */ }
  }

  private churnOn(): boolean { return (this.game.time % CHURN_PERIOD) < CHURN_ON; }

  private startBrawl() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('CHURN BRAWL', 'Go to the mud pit first'); return; }
    if (!charge(this.game, PAY.petty, 'mud crown entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    for (const b of this.brawlers) { b.cool = 0; b.slip = 0; }
    this.shoves = 0; this.dryShoves = 0; this.timeLeft = DURATION; this.wonT = 0;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-crown-brawl', text: `Shove ${GOAL} brawlers in the churn in ${DURATION} seconds` });
    this.game.hud.toast('CHURN BRAWL', `Entry ${PAY.petty} dollars - shove brawlers only while the mud churns`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private shove(b: Brawler) {
    if (!this.active || b.cool > 0) return;
    if (this.churnOn()) {
      this.shoves++; b.cool = 2.5; b.slip = 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'churn shove' });
      this.game.bus.emit('splash', { position: new THREE.Vector3(b.model.object.position.x, 1, b.model.object.position.z), speed: 4, kind: 'mud' });
      this.game.shake = Math.max(this.game.shake, 0.25);
      this.game.hud.toast(`CHURN SHOVE ${this.shoves}/${GOAL}!`, `+${PAY.petty} dollars - caught in the churn`);
      try { b.model.play('punch', 0); } catch { /* not ready */ }
      if (this.shoves >= GOAL) this.finishBrawl();
    } else {
      this.dryShoves++; b.cool = 1.5; this.timeLeft -= 10;
      this.game.hud.toast('DRY GROUND!', 'No churn, no slip - 10 seconds off the clock');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    }
  }

  private finishBrawl() {
    if (!this.active) return;
    this.crowns++; this.save(); this.wonT = 3;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mud crown brawl complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'mud-crown-brawl', text: `${GOAL} churn shoves - +${PAY.job} dollars and the Mud Crown` });
    if (this.dryShoves > 0) this.game.wanted.addHeat(15);
    this.game.hud.toast('MUD CROWN BANKED!', `+${PAY.job} dollars - the crown is yours${this.dryShoves > 0 ? ' - dirty finish: +15 heat' : ' - clean finish!'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endBrawl(true);
  }

  private endBrawl(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    for (const b of this.brawlers) { b.cool = 0; b.slip = 0; }
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'mud-crown-brawl', text: why }); this.game.hud.toast('BRAWL OVER', why); }
  }

  private stepChurn(d: number) {
    const target = this.churnOn() ? 1 : 0;
    const next = this.churnEnv + (target - this.churnEnv) * Math.min(1, d * 3.5);
    if (Math.abs(next - this.churnEnv) < 0.001 && this.churnEnv < 0.01) return;
    this.churnEnv = next;
    const pos = this.mudMesh.geometry.attributes.position as THREE.BufferAttribute;
    const base = this.mudBase; if (!base) return;
    const t = this.game.time;
    for (let i = 0; i < pos.count; i++) {
      const bx = base[i * 3], by = base[i * 3 + 1], bz = base[i * 3 + 2];
      if (by < 0.05) { pos.setY(i, by); continue; }
      const r = Math.hypot(bx, bz);
      pos.setY(i, by + this.churnEnv * 0.09 * Math.sin(t * 8 - r * 2.2 + bx * 1.3));
    }
    pos.needsUpdate = true;
    this.mudMat.emissiveIntensity = 0.15 + this.churnEnv * 0.9;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { this.setHud(''); return; }
    this.stepChurn(d);
    if (this.wonT > 0) {
      this.wonT -= d;
      const s = 1 + Math.max(0, this.wonT) * 0.08;
      this.crownMesh.parent!.scale.setScalar(s);
      if (this.wonT <= 0) this.crownMesh.parent!.scale.setScalar(1);
    }
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ - PIT_R - 1, 2.8 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2dd8c8'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      for (const b of this.brawlers) {
        try { b.model.update(d); } catch { /* not ready */ }
        const o = b.model.object;
        if (Math.hypot(o.position.x - b.home.x, o.position.z - b.home.z) > 0.1) {
          o.position.x += (b.home.x - o.position.x) * Math.min(1, d * 2);
          o.position.z += (b.home.z - o.position.z) * Math.min(1, d * 2);
        }
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'mud-crown-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Enter the Churn Brawl - entry ${PAY.petty} dollars, ${GOAL} shoves pay ${PAY.job} dollars`,
          act: () => this.startBrawl(),
        });
        this.setHud(`CHURN BRAWL - ${this.churnOn() ? 'THE MUD IS CHURNING!' : 'mud settling...'} entry ${PAY.petty} dollars, ${GOAL} shoves pay ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endBrawl(false, `Out of time - ${this.shoves}/${GOAL} churn shoves`); return; }
    let nearest: Brawler | null = null; let nearestD = 3.5;
    for (const b of this.brawlers) {
      b.cool = Math.max(0, b.cool - d);
      b.slip = Math.max(0, b.slip - d);
      const o = b.model.object;
      b.angle += b.dir * d * 0.55;
      const rr = 4 - b.slip * 1.2;
      const tx = CX + Math.cos(b.angle) * rr, tz = CZ + Math.sin(b.angle) * rr;
      o.position.x += (tx - o.position.x) * Math.min(1, d * 3);
      o.position.z += (tz - o.position.z) * Math.min(1, d * 3);
      o.position.y = 0;
      o.rotation.y = Math.atan2(p.x - o.position.x, p.z - o.position.z);
      try { b.model.update(d); } catch { /* not ready */ }
      const dist = Math.hypot(p.x - o.position.x, p.z - o.position.z);
      if (dist < nearestD) { nearestD = dist; nearest = b; }
    }
    if (nearest && !this.game.dead && !this.game.player.vehicle) {
      const o = nearest.model.object;
      this.ring.set(o.position.x, 0.06, o.position.z, 2.4);
      this.ring.setVisible(true);
      (this.game as any).interact?.offer({
        id: 'mud-crown-shove', x: o.position.x, y: 1.2, z: o.position.z, r: 3.5, priority: 6, hold: 1,
        label: this.churnOn() ? `Shove in the churn - hold, +${PAY.petty} dollars (${this.shoves}/${GOAL})` : `Shove on dry ground - costs 10 seconds (${this.shoves}/${GOAL})`,
        act: () => this.shove(nearest!),
      });
    } else {
      this.ring.set(CX, 0.06, CZ - PIT_R - 1, 2.8); this.ring.setVisible(true);
    }
    this.blip.x = nearest ? nearest.model.object.position.x : CX;
    this.blip.z = nearest ? nearest.model.object.position.z : CZ;
    this.blip.color = this.churnOn() ? '#2dd8c8' : '#ff8a3c'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.setHud(`CHURN BRAWL ${this.shoves}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.churnOn() ? 'CHURNING - SHOVE NOW!' : 'DRY - wait for the churn'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, churn: this.churnOn(), shoves: this.shoves, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), crowns: this.crowns, brawlers: this.brawlers.length, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.crowns = Number(JSON.parse(localStorage.getItem('havocbay-mud-crown') ?? '{}').crowns) || 0; } catch { this.crowns = 0; } }
  private save() { try { localStorage.setItem('havocbay-mud-crown', JSON.stringify({ crowns: this.crowns })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    for (const b of this.brawlers) { try { this.group.remove(b.model.object); } catch { /* gone */ } }
    this.brawlers = [];
    this.mergedGeo?.dispose(); this.mergedGeo = null;
    this.mudMesh.geometry.dispose(); this.mudMesh = undefined as unknown as THREE.Mesh;
    this.crownMesh.parent?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.mudMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).mudCrownBrawl;
  }
}
