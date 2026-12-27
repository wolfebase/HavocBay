/**
 * S4338 - Mirror Market: the reflection is the deal.
 * Front at (176, 41), pavement east of the x=164 street, ground y 0.
 * A painted stall, a mirror wall and a parked car. The reflection in the
 * mirror sways: a bargain only lands while it faces you. Face-on deals
 * count, an angled deal costs 10 s. Start for PAY.petty, 150 s, 6 clean
 * deals pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = 41;          // front of the stall
const OX = 174, OZ = 41;          // offer point, in front of the mirror wall
const NEAR = 300;
const RUN_T = 150, NEED = 6;
const FACE = 0.35;                // |swing| under this = face-on
const SWAY = 0.85;               // swing amplitude (rad)
const PINK = 0xff5a9e, CYAN = 0x35e0ff, CREAM = 0xfff2dd, DARK = 0x1a1620;

export class MirrorMarket implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: OX, z: OZ, color: '#ff5a9e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private deals = 0;
  private timeLeft = 0;
  private phase = 0;
  private wins = 0;
  private car: Vehicle | null = null;
  private vendor: CharacterModel;
  private refl: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private ownGeos: THREE.BufferGeometry[] = [];
  private _t = 0;

  constructor(private game: Game) {
    (game as any).mirrorMarket = this;
    this.group.name = 'mirror-market';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: 0xffc94d, emissiveIntensity: 1.4 });
    this.build();
    this.ring = inst.add('ring', { x: OX, y: 0.06, z: OZ, scale: 2.5, color: 0xff5a9e, owner: this.group });
    this.vendor = new CharacterModel(MODELS.man);
    this.vendor.applyLook(randomLook('casual', true, () => 0.42));
    this.vendor.object.position.set(177.6, 0, 42.6);
    this.vendor.object.rotation.y = -Math.PI / 2;
    this.vendor.whenReady.then(() => { try { this.vendor.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(this.vendor.object);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mirror-market', name: 'MIRROR', glyph: 'M', bg: '#7a2d55',
        rows: () => [
          { t: 'Mirror Market', s: this.active ? `${this.deals}/${NEED} deals - ${Math.ceil(this.timeLeft)}s left` : `Open - start pays ${PAY.job} dollars for ${NEED} face-on deals` },
          { t: 'Open the mirror', s: this.active ? 'Deal face-on only' : `Entry ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.5, 0.9, 33.5), Math.PI / 2, 0xe83a8a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX + 1.5, z: CZ, rotY: -Math.PI / 2, text: 'MIRROR MARKET', color: 0xd8549a });
    props.add(this.group, 'neon', { x: CX + 0.4, y: 3.6, z: CZ - 4.6, rotY: -Math.PI / 2, text: 'COPY', color: 0x35e0ff });
    props.add(this.group, 'sign', { x: CX + 2.2, y: 0, z: CZ + 5.4, rotY: -Math.PI / 2, text: 'FACE-ON\nDEALS', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 3.5, z: CZ + 6.5 });
    props.add(this.group, 'floodlight', { x: CX - 3.5, z: CZ - 6.5, rotY: Math.PI / 2 });
    props.add(this.group, 'barrels', { x: CX + 2.4, z: CZ - 5.2, color: 0x2a8fb0 });

    const frameParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const col = new THREE.Color();
    const paint = (parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number) => {
      const g = geo.toNonIndexed();
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3); col.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    const box = (parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); paint(parts, g, hex);
    };
    const flush = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.ownGeos.push(geo); this.group.add(m);
    };

    // Mirror wall: 5 panels facing west (-x), posts and lintel in dark pink-trimmed frames.
    const MX = 174.9;
    for (let i = 0; i < 5; i++) {
      const z = CZ - 4 + i * 2, y = 1.35;
      box(frameParts, 0.14, 2.8, 0.16, MX, y, z - 0.55, DARK);
      box(frameParts, 0.14, 2.8, 0.16, MX, y, z + 0.55, DARK);
      box(frameParts, 0.14, 0.16, 1.26, MX, 2.72, z, i % 2 ? CYAN : PINK);
      box(frameParts, 0.14, 0.16, 1.26, MX, 0.06, z, DARK);
      const gg = new THREE.PlaneGeometry(1.0, 2.55); gg.rotateY(-Math.PI / 2); gg.translate(MX - 0.04, y, z);
      paint(glassParts, gg, 0xcfeef5);
    }
    box(frameParts, 0.2, 0.2, 10.6, MX, 2.9, CZ, DARK);
    // Two muted awnings: striped, sloped over the mirror wall and over the stall.
    for (const [ax, az, w] of [[MX - 0.6, CZ, 9.6], [CX + 2.2, CZ, 4.4]] as const) {
      for (let s = 0; s < 5; s++) {
        const hex = s % 2 ? 0x8a5a74 : 0x5e7d8c;
        box(frameParts, 1.5, 0.07, w / 5, ax, 3.15 - s * 0.02, az - w / 2 + (s + 0.5) * (w / 5), hex, 0, 0.22);
      }
      box(frameParts, 0.08, 3.2, 0.08, ax - 0.7, 1.6, az - w / 2, DARK);
      box(frameParts, 0.08, 3.2, 0.08, ax - 0.7, 1.6, az + w / 2, DARK);
    }
    // Counter in front of the mirror wall, with two small stools.
    box(frameParts, 1.0, 0.9, 5.2, MX - 0.9, 0.45, CZ, 0x3a2a3d);
    box(frameParts, 1.1, 0.08, 5.3, MX - 0.9, 0.94, CZ, PINK);
    for (const z of [CZ - 2, CZ + 2]) box(frameParts, 0.5, 0.45, 0.5, MX - 1.6, 0.22, z, 0x5e7d8c);
    flush(frameParts, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    flush(glassParts, mats.std({ color: 0xcfeef5, roughness: 0.06, metalness: 1 }));

    // The reflection: a merged figure standing in the mirror, pivot at its feet.
    const rp: THREE.BufferGeometry[] = [];
    const rbox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); paint(rp, g, hex);
    };
    rbox(0.42, 0.9, 0.26, 0, 0.75, 0, 0x35b8d8);          // coat
    rbox(0.34, 0.55, 0.22, 0, 0.28, 0, DARK);             // legs
    rbox(0.13, 0.7, 0.13, -0.3, 1.05, 0, 0x35b8d8);       // left arm
    rbox(0.13, 0.7, 0.13, 0.3, 1.05, 0, 0x35b8d8);        // right arm
    const head = new THREE.SphereGeometry(0.17, 12, 9); head.translate(0, 1.52, 0); paint(rp, head, CREAM);
    const geo = mergeGeometries(rp, false); rp.forEach((g) => g.dispose());
    if (geo) {
      this.refl = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.6 }));
      this.refl.position.set(MX - 0.35, 0, CZ);
      this.refl.castShadow = false;
      this.ownGeos.push(geo);
      this.group.add(this.refl);
    }
    // Stall lamp: one hanging bulb on the unique emissive material.
    const bulbGeo = new THREE.SphereGeometry(0.14, 10, 8); bulbGeo.translate(CX, 3.0, CZ - 1.2);
    const bulb = new THREE.Mesh(bulbGeo, this.lampMat); this.ownGeos.push(bulbGeo);
    this.group.add(bulb);
    const cord = new THREE.CylinderGeometry(0.02, 0.02, 0.5, 6); cord.translate(CX, 3.3, CZ - 1.2);
    const cordMesh = new THREE.Mesh(cord, mats.std({ color: DARK, roughness: 0.8 })); this.ownGeos.push(cord);
    this.group.add(cordMesh);
  }

  private load() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-mirror-market') ?? '{}').wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-mirror-market', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private swing(): number { return Math.sin(this.phase) * SWAY; }
  private faceOn(): boolean { return Math.abs(this.swing()) < FACE; }

  busy(): boolean { return this.active; }
  start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'mirror market entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.deals = 0; this.timeLeft = RUN_T; this.phase = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-market', text: `Mirror Market - ${NEED} face-on deals` });
    this.game.hud.toast('MIRROR MARKET', `Deal only while the reflection faces you - ${NEED} deals, ${RUN_T} seconds`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(OX, 1, OZ) }); } catch { /* optional */ }
  }
  stop() { if (this.active) { this.active = false; this.setHud(''); this.game.bus.emit('mission', { kind: 'abandon', id: 'mirror-market' }); } }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private deal() {
    if (!this.active || this.disposed) return;
    if (this.faceOn()) {
      this.deals++;
      this.game.hud.toast(`DEAL ${this.deals}/${NEED}`, 'Face-on - bargain landed');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(OX, 1, OZ) }); } catch { /* optional */ }
      if (this.deals >= NEED) this.win();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('ANGLED DEAL', 'Reflection turned away - minus 10 seconds');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(OX, 1, OZ) }); } catch { /* optional */ }
    }
  }

  private win() {
    this.active = false; this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror market complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-market', text: `${NEED} face-on deals - +${PAY.job} dollars` });
    this.game.hud.toast('MARKET BANKED!', `${NEED} face-on deals - +${PAY.job} dollars`);
    this.setHud('');
  }
  private fail() {
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-market', text: `${this.deals}/${NEED} face-on deals` });
    this.game.hud.toast('MARKET CLOSED', `${this.deals}/${NEED} face-on deals - no payout`);
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this._t += d;
    // Reflection sways and the lamp breathes, always (at rest too).
    if (this.refl) this.refl.rotation.y = -Math.PI / 2 + this.swing();
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this._t * 2.4) * 0.35;
    if (dx * dx + dz * dz < 120 * 120) {
      try { this.vendor.update(d); } catch { /* clip optional */ }
      this.game.frameBlips.push(this.blip);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.dead && !this.game.player.vehicle;
    const nearOffer = (p.x - OX) ** 2 + (p.z - OZ) ** 2 < 36;
    if (this.active) {
      this.phase += d * 1.45;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail(); return; }
      this.setHud(`MIRROR ${this.deals}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.faceOn() ? 'FACE-ON - deal now!' : 'angled - wait...'}`);
      if (nearOffer && onFoot) {
        (this.game as any).interact?.offer({
          id: 'mirror-market-deal', x: OX, y: 1, z: OZ, r: 3.5, priority: 3,
          label: this.faceOn() ? `Deal face-on - ${this.deals + 1}/${NEED}` : `Deal angled - minus 10 seconds (${this.deals}/${NEED})`,
          act: () => this.deal(),
        });
      }
      return;
    }
    // Idle sway keeps the reflection alive even before a market starts.
    this.phase += d * 1.45;
    this.setHud(nearOffer && onFoot ? `MIRROR MARKET - face-on deals pay ${PAY.job} dollars` : '');
    if (nearOffer && onFoot) {
      (this.game as any).interact?.offer({
        id: 'mirror-market-start', x: OX, y: 1, z: OZ, r: 3.5, priority: 3,
        label: `Open the mirror - ${NEED} face-on deals, entry ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.busy(), deals: this.deals, timeLeft: Math.ceil(this.timeLeft), faceOn: this.faceOn(), wins: this.wins };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).mirrorMarket;
  }
}
