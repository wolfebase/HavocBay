/**
 * S4106 - Palm Flats kerb brawl bell.
 * The ring is the tell: the rival only ducks while the bell rings, so a
 * step only lands in the gap the ring opens. Step while he guards and it
 * costs 10 s and 15 heat. 6 clean steps pay PAY.job. Auto-starts every
 * 6 real minutes at 17:00-23:00, lasts 60-90 s. At rest only the BRAWL
 * neon and one 3 m ring show at 392, -176 (pavement north of z=-164).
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

const CX = 392, CZ = -176;
const NEAR = 300;
const GOAL = 6;
const PENALTY_S = 10;
const PENALTY_HEAT = 15;
const RING_ON = 0.9;
const RING_OFF_MIN = 1.5, RING_OFF_MAX = 2.4;
const AUTO_EVERY_S = 360;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmKerbBrawlBell implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x2fe8d8, owner: this.group });
  private bellMat = mats.unique({ color: 0x332211, emissive: 0xffd27a, emissiveIntensity: 1.2 });
  private blip = { x: CX, z: CZ, color: '#ff8c5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rival: CharacterModel;
  private partner: CharacterModel;
  private car: Vehicle | null = null;
  private live = false;
  private startAt = 0;
  private dur = 75;
  private steps = 0;
  private ringing = false;
  private bellT = 1.2;
  private duckAcc = 0;
  private nextAuto = -1e9;
  private disposed = false;
  private hudAcc = 0;
  private frontGeo: THREE.BufferGeometry | null = null;
  private bulbGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).palmKerbBrawlBell = this;
    this.group.name = 'palm-kerb-brawl-bell';
    this.liveGroup.name = 'palm-kerb-brawl-bell-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'BRAWL', color: 0x2fe8d8 });
    this.buildFront();
    props.add(this.liveGroup, 'lamp', { x: CX - 4.5, z: CZ - 2.5, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 4.5, z: CZ - 2.5, rotY: Math.PI, color: 0x2fe8d8 });
    props.add(this.liveGroup, 'barrier', { x: CX + 6.5, z: CZ + 1.2, rotY: Math.PI / 2, color: 0xff8c5a });
    this.rival = new CharacterModel(MODELS.man);
    try { this.rival.applyLook(randomLook('gang', false, () => 0.53)); } catch { /* queued */ }
    this.rival.object.position.set(CX, 0, CZ - 1.2);
    this.rival.object.rotation.y = Math.PI;
    this.rival.whenReady.then(() => { if (!this.disposed) { try { this.rival.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.rival.object);
    this.partner = new CharacterModel(MODELS.woman);
    try { this.partner.applyLook(randomLook('casual', true, () => 0.61)); } catch { /* queued */ }
    this.partner.object.position.set(CX - 3.4, 0, CZ - 1.4);
    this.partner.object.rotation.y = Math.PI;
    this.partner.whenReady.then(() => { if (!this.disposed) { try { this.partner.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.partner.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    const sph = (r: number, x: number, y: number, z: number, hex: number) => add(new THREE.SphereGeometry(r, 10, 8).toNonIndexed(), x, y, z, hex);
    // Coral / sand / turquoise front facing +z, with the bell on a post.
    box(9, 2.4, 0.35, CX, 1.2, CZ - 4.6, 0xe8563a);
    box(9.4, 0.35, 0.45, CX, 2.55, CZ - 4.6, 0x2fe8d8);
    box(9.4, 0.25, 0.5, CX, 0.12, CZ - 4.6, 0xe8c98a);
    box(0.5, 1.5, 0.4, CX - 4.1, 0.75, CZ - 4.6, 0x9c3a28);
    box(0.5, 1.5, 0.4, CX + 4.1, 0.75, CZ - 4.6, 0x9c3a28);
    box(2.4, 1.0, 0.12, CX - 2.6, 1.6, CZ - 4.4, 0x2fe8d8);
    box(2.4, 1.0, 0.12, CX + 2.6, 1.6, CZ - 4.4, 0x2fe8d8);
    // Bell post + bell body (the bulb below is the glowing lamp face).
    box(0.18, 2.2, 0.18, CX, 1.1, CZ - 3.4, 0x445060);
    sph(0.34, CX, 2.35, CZ - 3.4, 0xd8a72a);
    box(0.5, 0.12, 0.5, CX, 2.68, CZ - 3.4, 0x445060);
    // Rope ring: 8 posts + rope torus.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      box(0.14, 0.9, 0.14, CX + Math.sin(a) * 3, 0.45, CZ + Math.cos(a) * 3, 0x8a5a3a);
    }
    const rope = new THREE.TorusGeometry(3, 0.05, 6, 32).toNonIndexed();
    rope.rotateX(Math.PI / 2); add(rope, CX, 0.9, CZ, 0xff8c5a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    this.bulbGeo = new THREE.SphereGeometry(0.18, 10, 8);
    const bulb = new THREE.Mesh(this.bulbGeo, this.bellMat);
    bulb.position.set(CX, 2.35, CZ - 3.2);
    bulb.castShadow = false;
    this.liveGroup.add(bulb);
  }

  start() { if (!this.live && !this.disposed) this.begin(); }
  stop() { if (this.live) this.end(false); }
  busy() { return this.live; }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 8, 0.9, CZ + 1.0), Math.PI / 2, 0xff8c5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private begin() {
    this.live = true;
    this.liveGroup.visible = true;
    this.startAt = this.game.time;
    this.dur = 60 + Math.floor(Math.random() * 31);
    this.steps = 0;
    this.ringing = false; this.bellT = 1.2; this.duckAcc = 0;
    this.rival.object.position.set(CX, 0, CZ - 1.2);
    this.rival.object.rotation.y = Math.PI;
    try { this.rival.play('idle', 0); } catch { /* loading */ }
    try { this.partner.play('idle', 0); } catch { /* loading */ }
    this.ring.setColor(0xff8c5a);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kerb-brawl-bell', text: 'Step only while the bell rings and the rival ducks' });
    this.game.hud.toast('KERB BRAWL BELL', `The ring is the tell - ${GOAL} steps pay ${PAY.job}`);
  }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false; this.ringing = false;
    this.liveGroup.visible = false;
    this.ring.setColor(0x2fe8d8);
    this.removeCar();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-kerb-brawl-bell' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm kerb brawl bell' });
      this.game.hud.toast('BELL BRAWL BANKED', `+${PAY.job} dollars - six steps on the ring`);
    } else if (this.steps > 0) {
      this.game.hud.toast('BELL FADES', `${this.steps} of ${GOAL} steps on the ring - no pay`);
    }
    this.setHud('');
  }

  private step() {
    if (!this.live || this.disposed) return;
    if (!this.ringing) {
      this.startAt -= PENALTY_S;
      try { this.game.wanted.addHeat(PENALTY_HEAT); } catch { /* wanted optional */ }
      try { this.rival.play('punch', 0.05, true); } catch { /* loading */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('INTO HIS GUARD!', `${PENALTY_S} seconds off and ${PENALTY_HEAT} heat - wait for the ring`);
      return;
    }
    this.steps++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast(`RING STEP ${this.steps}/${GOAL}`, this.steps >= GOAL ? 'Banked!' : 'He ducked on the bell');
    if (this.steps >= GOAL) this.end(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ringTick() {
    if (this.ringing) {
      this.ringing = false; this.bellT = RING_OFF_MIN + Math.random() * (RING_OFF_MAX - RING_OFF_MIN);
      try { this.rival.play('idle', 0); } catch { /* loading */ }
      try { this.partner.play('idle', 0); } catch { /* loading */ }
      this.ring.setColor(0xff8c5a);
    } else {
      this.ringing = true; this.bellT = RING_ON;
      try { this.rival.play('crouch', 0.05, true); } catch { /* loading */ }
      try { this.partner.play('dance', 0.05); } catch { /* loading */ }
      this.ring.setColor(0x2fe8ff);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, CZ) });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (!this.live) {
      // Auto-start every 6 real minutes, 17:00-23:00, only when the player is close.
      const h = this.game.gfx.timeOfDay;
      if (h >= 17 && h < 23 && this.game.time >= this.nextAuto && pDist2 < 50 * 50) {
        this.nextAuto = this.game.time + AUTO_EVERY_S;
        this.begin();
      } else {
        this.setHud('');
        if (pDist2 < 36 && !this.game.player.vehicle && !this.game.dead) {
          const inter = (this.game as any).interact;
          if (inter && typeof inter.offer === 'function') {
            inter.offer({
              id: 'palm-kerb-brawl-bell', x: CX, y: 1, z: CZ, r: 6, priority: 3,
              label: `Join the brawl - ${GOAL} steps on the ring pay ${PAY.job}`,
              act: () => this.begin(),
            });
          }
        }
        return;
      }
    }
    const left = this.dur - (this.game.time - this.startAt);
    if (left <= 0) { this.end(false); return; }
    // Duck check at 10 Hz only while live.
    this.duckAcc += dt;
    if (this.duckAcc >= 0.1) {
      this.duckAcc = 0;
      this.bellT -= 0.1;
      if (this.bellT <= 0) this.ringTick();
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      this.rival.update(dt);
      this.partner.update(dt);
      this.rival.object.rotation.y = Math.atan2(-(p.x - CX), -(p.z - (CZ - 1.2)));
      this.partner.object.position.x = CX - 3.4 + (this.ringing ? Math.sin(this.game.time * 6) * 0.15 : 0);
    }
    this.bellMat.emissiveIntensity = this.ringing ? 2.4 + Math.sin(this.game.time * 12) * 0.8 : 1.1 + Math.sin(this.game.time * 3) * 0.4;
    this.hudAcc += dt;
    if (this.hudAcc >= 0.25) {
      this.hudAcc = 0;
      if (pDist2 < 625 && !this.game.player.vehicle && !this.game.dead) {
        this.setHud(`RING STEP ${this.steps}/${GOAL} - ${Math.ceil(left)}s - ${this.ringing ? 'DUCK! step now' : 'guard up - wait'}`);
      } else this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
    if (pDist2 < 36 && !this.game.player.vehicle && !this.game.dead) {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') {
        inter.offer({
          id: 'palm-kerb-brawl-step', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: this.ringing ? `Step on the ring - ${this.steps}/${GOAL}` : 'Step (guard up - he will hit you)',
          act: () => this.step(),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, steps: this.steps, ringing: this.ringing, left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring.remove();
    this.frontGeo?.dispose();
    this.bulbGeo?.dispose();
    this.bellMat.dispose();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmKerbBrawlBell;
  }
}
