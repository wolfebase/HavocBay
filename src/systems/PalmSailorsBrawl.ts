/**
 * S3935 - Palm Flats Sailors Brawl, ducking-rival rebuild.
 * The rival reads you: he telegraphs a loud swing, then ducks, so a
 * step into the duck whiffs. A quiet step only lands while he stands.
 * One offer starts a 150 s brawl for PAY.petty; 6 quiet steps bank
 * PAY.job. A step into his duck costs 10 s and raises heat.
 * At rest only the turquoise BRAWL neon and one 3 m ring show at
 * 360, -340; the coral front, rope ring, props and rival live in a
 * hidden group that appears only while a brawl runs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 360, CZ = -340;
const NEAR = 300;
const DUR_S = 150;
const GOAL = 6;
const DUCK_COST_S = 10;
const DUCK_HEAT = 20;

type Phase = 'stand' | 'telegraph' | 'duck';

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmSailorsBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x2fe8d8, owner: this.group });
  private rival: CharacterModel;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffd27a, emissiveIntensity: 1.2 });
  private blip = { x: CX, z: CZ, color: '#ff8c5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: Vehicle | null = null;
  private live = false;
  private startAt = 0;
  private steps = 0;
  private phase: Phase = 'stand';
  private phaseT = 0;
  private disposed = false;
  private hudAcc = 0;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).palmSailorsBrawl = this;
    this.group.name = 'palm-sailors-brawl';
    this.liveGroup.name = 'palm-sailors-brawl-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    // At rest: only the BRAWL sign (ring is the field initializer above).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.8, text: 'BRAWL', color: 0x2fe8d8 });
    this.buildFront();
    this.buildProps();
    this.buildLamp();
    this.rival = new CharacterModel(MODELS.man);
    try { this.rival.applyLook(randomLook('gang', false, () => 0.47)); } catch { /* queued until ready */ }
    this.rival.object.position.set(CX, 0, CZ - 1.2);
    this.rival.object.rotation.y = Math.PI;
    this.rival.whenReady.then(() => { if (!this.disposed) { try { this.rival.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.rival.object);
    game.gfx.scene.add(this.group);
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(368, 0.9, -321.5), Math.PI / 2, 0xff8c5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: brawl still works */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
      add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    const sph = (r: number, x: number, y: number, z: number, hex: number) =>
      add(new THREE.SphereGeometry(r, 10, 8).toNonIndexed(), x, y, z, hex);
    // Coral front facing +z (towards the street / Show camera).
    box(10, 2.6, 0.35, CX, 1.3, CZ - 4.6, 0xe8563a);
    box(10.4, 0.35, 0.45, CX, 2.75, CZ - 4.6, 0x2fe8d8);
    box(10.4, 0.25, 0.5, CX, 0.12, CZ - 4.6, 0x8a3a2a);
    box(0.5, 1.6, 0.4, CX - 4.6, 0.8, CZ - 4.6, 0x9c3a28);
    box(0.5, 1.6, 0.4, CX + 4.6, 0.8, CZ - 4.6, 0x9c3a28);
    box(2.2, 1.1, 0.12, CX - 3.1, 1.7, CZ - 4.4, 0x2fe8d8);
    box(2.2, 1.1, 0.12, CX + 3.1, 1.7, CZ - 4.4, 0x2fe8d8);
    // Rope ring: 8 posts + a flat rope torus.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      box(0.14, 0.9, 0.14, CX + Math.sin(a) * 3, 0.45, CZ + Math.cos(a) * 3, 0x8a5a3a);
    }
    const rope = new THREE.TorusGeometry(3, 0.05, 6, 32).toNonIndexed();
    rope.rotateX(Math.PI / 2); add(rope, CX, 0.9, CZ, 0xff8c5a);
    // 2 brawler peds flanking the ring, in the same merged mesh.
    const ped = (x: number, z: number, shirt: number, skin: number) => {
      box(0.55, 0.75, 0.3, x, 1.15, z, shirt);
      sph(0.22, x, 1.72, z, skin);
      box(0.2, 0.7, 0.22, x - 0.17, 0.35, z, 0x33404d);
      box(0.2, 0.7, 0.22, x + 0.17, 0.35, z, 0x33404d);
      box(0.16, 0.55, 0.18, x - 0.38, 1.25, z, skin);
      box(0.16, 0.55, 0.18, x + 0.38, 1.25, z, skin);
    };
    ped(CX - 4.2, CZ - 1.4, 0x2a9d8f, 0xc98a5e);
    ped(CX + 4.2, CZ - 1.4, 0xe8a13a, 0x8a5a3a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildProps() {
    props.add(this.liveGroup, 'lamp', { x: CX - 4, z: CZ - 2.5, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 4.5, z: CZ - 2.5, rotY: Math.PI, color: 0x2fe8d8 });
    props.add(this.liveGroup, 'stall', { x: CX + 6, z: CZ - 5.5, rotY: Math.PI, text: 'DOCKSIDE', color: 0xff8c5a });
    props.add(this.liveGroup, 'desk', { x: CX - 6, z: CZ - 5.5, rotY: Math.PI, text: 'BRAWL' });
    props.add(this.liveGroup, 'cones', { x: CX + 3.5, z: CZ + 3.5, rotY: Math.PI, color: 0xff8c2a });
  }

  private buildLamp() {
    const postGeo = new THREE.CylinderGeometry(0.06, 0.08, 2.4, 8);
    const bulbGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.lampGeos.push(postGeo, bulbGeo);
    const post = new THREE.Mesh(postGeo, mats.std({ color: 0x445060, roughness: 0.6, metalness: 0.6 }));
    post.position.set(CX - 3.4, 1.2, CZ + 2.2);
    post.castShadow = false;
    const bulb = new THREE.Mesh(bulbGeo, this.lampMat);
    bulb.position.set(CX - 3.4, 2.5, CZ + 2.2);
    bulb.castShadow = false;
    this.liveGroup.add(post, bulb);
  }

  start() { if (!this.live && !this.disposed) this.beginBrawl(); }
  stop() { if (this.live) this.endBrawl(false); }
  busy() { return this.live; }

  private tryStart() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm sailors brawl entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to enter`);
      return;
    }
    this.beginBrawl();
  }

  private beginBrawl() {
    this.live = true;
    this.liveGroup.visible = true;
    this.startAt = this.game.time;
    this.steps = 0;
    this.phase = 'stand'; this.phaseT = 1.2;
    this.rival.object.position.set(CX, 0, CZ - 1.2);
    try { this.rival.play('idle', 0); } catch { /* loading */ }
    this.ring.setColor(0xff8c5a);
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-sailors-brawl', text: 'Quiet steps: 6 while the rival stands' });
    this.game.hud.toast('SAILORS BRAWL', `Quiet steps only - ${PAY.petty} dollars in, 6 steps pay ${PAY.job}`);
  }

  private endBrawl(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.phase = 'stand';
    this.ring.setColor(0x2fe8d8);
    try { this.rival.play('idle', 0); } catch { /* loading */ }
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-sailors-brawl' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm sailors quiet steps' });
      this.game.hud.toast('BRAWL BANKED', `+${PAY.job} dollars - six quiet steps`);
    } else if (this.steps > 0) {
      this.game.hud.toast('TIME UP', `${this.steps} of ${GOAL} quiet steps - no pay`);
    }
    this.setHud('');
  }

  private step() {
    if (!this.live || this.disposed) return;
    if (this.phase === 'duck') {
      this.startAt -= DUCK_COST_S; // costs 10 s of brawl time
      try { this.game.wanted.addHeat(DUCK_HEAT); } catch { /* wanted optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('HE DUCKED!', `${DUCK_COST_S} seconds off - wait for him to stand`);
      return;
    }
    if (this.phase === 'telegraph') {
      // Loud step read by the rival: he ducks now, no step counted.
      this.phase = 'duck'; this.phaseT = 1.4;
      this.game.hud.toast('TOO LOUD', 'He read it and ducks - step while he stands');
      return;
    }
    this.steps++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast(`QUIET STEP ${this.steps}/${GOAL}`, this.steps >= GOAL ? 'Banked!' : 'He never saw it');
    if (this.steps >= GOAL) this.endBrawl(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far) { this.group.visible = false; return; }
    this.group.visible = true;
    const t = this.game.time;
    if (this.live) {
      const left = DUR_S - (t - this.startAt);
      if (left <= 0) { this.endBrawl(false); return; }
      this.phaseT -= dt;
      if (this.phaseT <= 0) {
        if (this.phase === 'stand') {
          this.phase = 'telegraph'; this.phaseT = 0.6;
          try { this.rival.play('punch', 0.05, true); } catch { /* loading */ }
        } else if (this.phase === 'telegraph') {
          this.phase = 'duck'; this.phaseT = 1.4;
          try { this.rival.play('crouch', 0.05, true); } catch { /* loading */ }
        } else {
          this.phase = 'stand'; this.phaseT = 1.6 + Math.random() * 0.9;
          try { this.rival.play('idle', 0); } catch { /* loading */ }
        }
      }
      const p = this.game.player.position;
      const dx = p.x - CX, dz = p.z - CZ;
      this.rival.object.rotation.y = Math.atan2(-dx, -dz + 1.2);
      if (this.phase === 'duck') this.rival.object.position.y = -0.12;
      else if (this.rival.object.position.y !== 0) this.rival.object.position.y = 0;
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.rival.update(dt);
      this.lampMat.emissiveIntensity = 1.2 + Math.sin(t * (this.phase === 'duck' ? 9 : 3)) * (this.phase === 'duck' ? 0.9 : 0.5);
      this.hudAcc += dt;
      if (this.hudAcc >= 0.25) {
        this.hudAcc = 0;
        if (dx * dx + dz * dz < 625 && !this.game.player.vehicle && !this.game.dead) {
          const state = this.phase === 'duck' ? 'DUCKING - wait' : this.phase === 'telegraph' ? 'TELEGRAPH - too loud!' : 'STANDS - step now';
          this.setHud(`QUIET STEP ${this.steps}/${GOAL} - ${Math.ceil(left)}s - ${state}`);
        } else this.setHud('');
      }
      this.game.frameBlips.push(this.blip);
      if (dx * dx + dz * dz < 36 && !this.game.player.vehicle && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({
            id: 'palm-sailors-step', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: this.phase === 'stand' ? `Quiet step - ${this.steps}/${GOAL}, +${PAY.job} at 6` : 'Quiet step (he ducks!)',
            act: () => this.step(),
          });
        }
      }
    } else {
      this.lampMat.emissiveIntensity = 1.1 + Math.sin(t * 3) * 0.4;
      this.setHud('');
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({
            id: 'palm-sailors-brawl', x: CX, y: 1, z: CZ, r: 6, priority: 3,
            label: `Start the brawl - ${PAY.petty} dollars, 6 quiet steps pay ${PAY.job}`,
            act: () => this.tryStart(),
          });
        }
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, steps: this.steps, phase: this.phase, left: this.live ? Math.max(0, Math.round(DUR_S - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring.remove();
    this.frontGeo?.dispose();
    for (const g of this.lampGeos) g.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    delete (this.game as any).palmSailorsBrawl;
  }
}
