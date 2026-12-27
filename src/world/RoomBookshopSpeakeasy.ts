/**
 * S3432 - Bookshop Speakeasy, Palm Flats: the knock picks the door.
 * A stucco bookshop front at (451, -205) facing the street to the south, with a
 * coral door canopy and a lettered BOOKS neon. The knock is the code: three
 * knocks come on their own rhythm, so you answer only on the third knock, not
 * at the first tap. Start a 120-second service for PAY.petty at the door, then
 * admit 6 guests - an admit on the third knock is clean, an early admit costs
 * 10 seconds. Six clean admits pay PAY.job. At rest: only the front, one ring
 * and one parked car at the kerb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 451, CZ = -205;
const FRONT = CZ + 6.5; // stucco wall face, south side
const DOOR = { x: CX, y: 1, z: FRONT + 1.1 };
const NEAR = 300;
const SERVICE_S = 120, GOAL = 6, EARLY_COST = 10, WINDOW = 3.5;
const CORAL = 0xff6a5a, TURQ = 0x2ec4b6, STUCCO = 0xf2e3c4, SAND = 0xe8d49a, DARK = 0x24313a, WOOD = 0x8a5a34;
const BOOK_COLS = [0xb03030, 0x2a4a8a, 0x2a7a4a, 0xc8a02a, 0x6a3a8a, 0x2a7a82];

export class RoomBookshopSpeakeasy implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private glow = mats.unique({ color: 0x3a2a12, emissive: 0xffc23e, emissiveIntensity: 0.7, roughness: 0.45, metalness: 0.7 });
  private staticMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private geos: THREE.BufferGeometry[] = [];
  private shown = true;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRing = -1;
  private lastGlow = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private running = false;
  private left = 0;
  private admitted = 0;
  private clean = 0;
  private knockIn = 2; // seconds until the next knock
  private knockIdx = 0; // 0, 1, 2 within a triplet
  private window = 0; // seconds left to admit on the third knock
  private flash = 0; // knock flash, decays
  private knockPos = new THREE.Vector3(CX, 1.5, FRONT + 0.8);

  constructor(private game: Game) {
    (game as any).bookshop = this;
    this.group.name = 'bookshop-speakeasy';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: DOOR.x, y: 0.06, z: DOOR.z, scale: 3, color: TURQ, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 4, 0.9, -174), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private tint(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.tint(new THREE.BoxGeometry(14, 4.6, 0.6), STUCCO, CX, 2.3, FRONT)); // stucco front
    parts.push(this.tint(new THREE.BoxGeometry(14.8, 0.35, 1.9), CORAL, CX, 4.85, FRONT)); // roof slab + coral fascia
    parts.push(this.tint(new THREE.BoxGeometry(14.8, 0.14, 1.9), TURQ, CX, 4.62, FRONT)); // turquoise trim
    parts.push(this.tint(new THREE.BoxGeometry(0.6, 4.6, 1.6), STUCCO, CX - 7.3, 2.3, FRONT - 0.5));
    parts.push(this.tint(new THREE.BoxGeometry(0.6, 4.6, 1.6), STUCCO, CX + 7.3, 2.3, FRONT - 0.5));
    parts.push(this.tint(new THREE.BoxGeometry(15, 0.08, 3.2), SAND, CX, 0.05, FRONT + 1.4)); // sand apron
    parts.push(this.tint(new THREE.BoxGeometry(1.5, 2.5, 0.12), DARK, CX, 1.25, FRONT + 0.36)); // door
    parts.push(this.tint(new THREE.BoxGeometry(1.9, 0.16, 0.16), CORAL, CX, 2.62, FRONT + 0.36)); // lintel
    // coral door canopy, sloped out over the door
    parts.push(this.tint(new THREE.BoxGeometry(3.4, 0.12, 1.6), CORAL, CX, 3.15, FRONT + 0.85, 0.35));
    parts.push(this.tint(new THREE.BoxGeometry(3.4, 0.1, 0.14), TURQ, CX, 3.28, FRONT + 1.6, 0.35));
    for (const s of [-1, 1]) parts.push(this.tint(new THREE.BoxGeometry(0.12, 2.95, 0.12), WOOD, CX + s * 1.6, 1.5, FRONT + 1.6));
    // turquoise windows with book spines
    for (const s of [-1, 1]) {
      parts.push(this.tint(new THREE.BoxGeometry(2.4, 1.7, 0.1), TURQ, CX + s * 4.6, 2.2, FRONT + 0.34));
      parts.push(this.tint(new THREE.BoxGeometry(2.7, 0.14, 0.14), CORAL, CX + s * 4.6, 3.12, FRONT + 0.36));
      for (let i = 0; i < 5; i++)
        parts.push(this.tint(new THREE.BoxGeometry(0.3, 1.1, 0.08), BOOK_COLS[(i + (s > 0 ? 3 : 0)) % BOOK_COLS.length], CX + s * 4.6 - 0.85 + i * 0.42, 2.15, FRONT + 0.42));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // knock light on the door + canopy lamp: both spheres merged into one glow mesh
    const doorLight = new THREE.SphereGeometry(0.13, 10, 8).toNonIndexed();
    doorLight.translate(CX + 1.05, 1.5, FRONT + 0.5);
    const canopyLamp = new THREE.SphereGeometry(0.16, 10, 8).toNonIndexed();
    canopyLamp.translate(CX, 3.02, FRONT + 1.35);
    const glowGeo = mergeGeometries([doorLight, canopyLamp], false);
    doorLight.dispose(); canopyLamp.dispose();
    if (glowGeo) {
      this.geos.push(glowGeo);
      const glowMesh = new THREE.Mesh(glowGeo, this.glow);
      glowMesh.matrixAutoUpdate = false; glowMesh.updateMatrix();
      this.group.add(glowMesh);
    }
    // PropKit dressing (6 props): neon, lamp, desk, stall, floodlight, sign
    props.add(this.group, 'neon', { x: CX, y: 3.95, z: FRONT + 0.45, text: 'BOOKS', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 6.2, z: FRONT + 1.6, color: CORAL });
    props.add(this.group, 'desk', { x: CX + 4.8, z: FRONT + 1.6, rotY: 0.15, text: 'GUEST LIST', color: CORAL });
    props.add(this.group, 'stall', { x: CX - 5.4, z: FRONT + 2.2, rotY: 0.2, text: 'OLD BOOKS', color: TURQ });
    props.add(this.group, 'floodlight', { x: CX + 6.4, z: FRONT + 1.2, rotY: Math.PI, color: TURQ });
    props.add(this.group, 'sign', { x: CX - 6.4, z: FRONT + 1.2, text: 'KNOCK\nTHREE', color: CORAL });
  }

  private knock() {
    this.flash = this.knockIdx === 2 ? 1.4 : 0.8;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - FRONT) < 60)
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: this.knockIdx === 2 ? 0.8 : 0.45, position: this.knockPos });
    if (this.knockIdx < 2) {
      this.knockIdx++;
      this.knockIn = this.knockIdx === 1 ? 0.45 : 0.95; // own rhythm: tap - tap - pause - THUMP
    } else {
      this.knockIdx = 0;
      this.window = this.running ? WINDOW : 0;
      this.knockIn = this.running ? 6 + Math.random() * 3 : 18 + Math.random() * 10;
    }
  }

  private startService() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'bookshop third knock')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.left = SERVICE_S; this.admitted = 0; this.clean = 0;
    this.window = 0; this.knockIdx = 0; this.knockIn = 1.2;
    this.game.bus.emit('mission', { kind: 'start', id: 'bookshop-third-knock', text: 'Admit 6 guests on the third knock' });
    this.game.hud.toast('THE THIRD KNOCK', `Admit 6 on the third knock - ${SERVICE_S} seconds`);
  }

  private finish(paid: boolean) {
    this.running = false; this.window = 0;
    if (paid) {
      const gain = this.clean >= GOAL ? PAY.job : Math.round((PAY.job * this.clean) / GOAL);
      if (gain > 0) {
        this.game.bus.emit('cash', { amount: gain, reason: 'bookshop third knock' });
        this.game.bus.emit('toast', { big: this.clean >= GOAL ? 'ALL SIX ON THE THIRD' : 'SERVICE BANKED', small: `+${gain} dollars` });
      } else this.game.hud.toast('NO CLEAN ADMITS', 'The third knock paid nothing');
      this.game.bus.emit('mission', { kind: 'pass', id: 'bookshop-third-knock' });
    } else {
      this.game.hud.toast('THE DOOR GOES QUIET', `Only ${this.admitted} of ${GOAL} guests admitted`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'bookshop-third-knock' });
    }
    this.setHud('');
  }

  private admit() {
    if (!this.running || this.admitted >= GOAL) return;
    this.admitted++;
    if (this.window > 0) {
      this.clean++;
      this.game.hud.toast(`GUEST ${this.admitted} ON THE THIRD`, this.admitted < GOAL ? 'Wait for the next knock' : 'Service complete');
    } else {
      this.left = Math.max(0, this.left - EARLY_COST);
      this.game.hud.toast('TOO EARLY', `Guest ${this.admitted} admitted - ${EARLY_COST} seconds lost`);
    }
    // one admit per triplet: close the window and let the next guest knock
    this.window = 0; this.knockIdx = 0; this.knockIn = 5 + Math.random() * 4;
    if (this.admitted >= GOAL) this.finish(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, x: CX, z: CZ, admitted: this.admitted, clean: this.clean, left: Math.ceil(this.left), onThird: this.window > 0 }; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { if (this.shown) { this.shown = false; this.group.visible = false; this.setHud(''); } return; }
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - FRONT;
    if (dx * dx + dz * dz < 150 * 150) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    // the knock round runs on its own, service or not
    if (this.flash > 0) this.flash = Math.max(0, this.flash - d * 2.2);
    this.knockIn -= d;
    if (this.knockIn <= 0) this.knock();
    if (this.window > 0) this.window -= d;
    const glowV = 0.5 + this.game.gfx.night * 0.6 + this.flash * 1.6 + (this.window > 0 ? 1.1 : 0);
    if (Math.abs(glowV - this.lastGlow) > 0.03) { this.lastGlow = glowV; this.glow.emissiveIntensity = glowV; }
    const ringV = this.window > 0 ? 3.3 : 3.0;
    if (ringV !== this.lastRing) { this.lastRing = ringV; this.ring.set(DOOR.x, 0.06, DOOR.z, ringV); }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.finish(false); return; }
      this.setHud(`THIRD KNOCK ${this.admitted}/${GOAL} clean ${this.clean} - ${Math.ceil(this.left)}s - ${this.window > 0 ? 'THIRD KNOCK - ADMIT NOW' : `knock in ${Math.ceil(this.knockIn)}s`}`);
    } else if (dx * dx + dz * dz < 64) {
      this.setHud('Bookshop - start the Third Knock at the door');
    } else this.setHud('');
    if (!this.game.player.vehicle && !this.game.dead && dx * dx + dz * dz < 36) {
      (this.game as any).interact?.offer({
        id: 'bookshop-third-knock', x: DOOR.x, y: DOOR.y, z: DOOR.z, r: 4, priority: 3,
        label: this.running ? `Admit guest ${this.admitted + 1} of ${GOAL} - ${this.window > 0 ? 'THIRD KNOCK' : 'wait for the third knock'}` : `Open the Third Knock - ${PAY.petty} dollars`,
        act: () => (this.running ? this.admit() : this.startService()),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glow.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bookshop;
  }
}
