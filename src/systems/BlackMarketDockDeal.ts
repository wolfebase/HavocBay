import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -464, CZ = -124;
const NEAR = 300;
const DEAL_SECS = 120;
const NEED = 6;
const TEAL = 0x1f8a7d;
const RUST = 0xa8512e;
const BRASS = 0xd9a441;
const SODIUM = 0xff9a2a;
const SODIUM_CSS = '#ff9a2a';
const TABLE_X = CX, TABLE_Z = CZ;
const BLIND_X = CX - 4.5, BLIND_Z = CZ + 3.5;
const LOOK_X = CX + 6, LOOK_Z = CZ - 5;
const VIEW_R = 15, VIEW_HALF = 0.55;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
// colour first, then position, then rotations: a size/rotation mix-up can never twist a part
function part(hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return paint(g, hex);
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geos = parts.map((p) => p.toNonIndexed());
  const m = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  parts.forEach((p) => p.dispose());
  return m;
}

export class BlackMarketDockDeal implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private closed = 0;
  private seen = false;
  private wins = 0;
  private lookoutYaw = 0.4;
  private lampState = '';
  private lookout: CharacterModel | null = null;
  private lampHead: THREE.Group | null = null;
  private car: Vehicle | null = null;
  private cone!: THREE.Mesh;
  private coneMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private ring!: InstHandle;
  private blip: Blip = { x: BLIND_X, z: BLIND_Z, color: SODIUM_CSS, size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).blackMarketDockDeal = this;
    this.group.name = 'black-market-dock-deal';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: BLIND_X, y: 0.06, z: BLIND_Z, scale: 3, color: SODIUM, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'You were caught in the crossfire'); });
    this.registerPhone();
    this.load();
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-black-market-dock-deal') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-black-market-dock-deal', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'dockdeal', name: 'DOCK DEAL', glyph: 'D', bg: '#b8860b',
      rows: () => this.disposed ? [] : [
        { t: 'Blind dock deal', s: this.running ? `${this.closed}/${NEED} deals - ${Math.ceil(this.timeLeft)}s left` : `6 deals in 120s - ${PAY.petty} each, ${PAY.job} to bank`, c: SODIUM_CSS },
        { t: this.running ? (this.seen ? 'Lookout sees you - wait' : 'Close a deal in the blind corner') : 'Start at the tarpaulin table', s: this.running ? (this.seen ? 'A seen deal costs 10s and heat' : 'Wait for his back, then tap the prompt') : `${PAY.petty} dollars a deal`, act: () => { if (!this.running) this.start(); } },
      ],
    });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // concrete apron under the lean-to
    parts.push(part(0x4a4e54, CX, 0.06, CZ, 13, 0.12, 10));
    // crate table: top, legs, cross brace, crates on top
    parts.push(part(0x8a5a2a, TABLE_X, 0.95, TABLE_Z, 4.6, 0.18, 2.0));
    for (const [lx, lz] of [[-2.1, -0.85], [2.1, -0.85], [-2.1, 0.85], [2.1, 0.85]] as const)
      parts.push(part(0x5c4630, TABLE_X + lx, 0.47, TABLE_Z + lz, 0.18, 0.94, 0.18));
    parts.push(part(0x5c4630, TABLE_X, 0.45, TABLE_Z, 4.2, 0.14, 0.14));
    parts.push(part(0x9c6a30, TABLE_X - 1.3, 1.25, TABLE_Z - 0.3, 1.0, 0.6, 0.9, 0, 0.2));
    parts.push(part(0x7a5a34, TABLE_X + 0.6, 1.22, TABLE_Z + 0.4, 0.85, 0.55, 0.8, 0, -0.3));
    // brass scales box on the table: case, column, dial, beam
    parts.push(part(BRASS, TABLE_X + 1.7, 1.14, TABLE_Z - 0.5, 0.62, 0.18, 0.5));
    parts.push(part(BRASS, TABLE_X + 1.7, 1.36, TABLE_Z - 0.5, 0.12, 0.36, 0.12));
    parts.push(part(0xb8862e, TABLE_X + 1.7, 1.62, TABLE_Z - 0.5, 0.5, 0.5, 0.14));
    parts.push(part(BRASS, TABLE_X + 1.7, 1.66, TABLE_Z - 0.5, 0.9, 0.05, 0.05));
    // lean-to posts: low west, high east; tarpaulin roof sloped between them
    parts.push(part(0x6b6f76, TABLE_X - 2.9, 1.1, TABLE_Z - 1.2, 0.22, 2.2, 0.22));
    parts.push(part(0x6b6f76, TABLE_X - 2.9, 1.1, TABLE_Z + 1.2, 0.22, 2.2, 0.22));
    parts.push(part(0x6b6f76, TABLE_X + 2.9, 1.6, TABLE_Z - 1.2, 0.22, 3.2, 0.22));
    parts.push(part(0x6b6f76, TABLE_X + 2.9, 1.6, TABLE_Z + 1.2, 0.22, 3.2, 0.22));
    parts.push(part(TEAL, TABLE_X, 2.75, TABLE_Z, 7.2, 0.12, 3.4, 0, 0, -0.16));
    parts.push(part(RUST, TABLE_X, 2.62, TABLE_Z, 7.2, 0.08, 0.18, 0, 0, -0.16)); // rust drip edge
    parts.push(part(RUST, TABLE_X - 3.6, 2.42, TABLE_Z, 0.16, 0.5, 0.16)); // west tie post stub
    // rust dock crates and barrels around, kept off the lanes
    parts.push(part(0x8a5a2a, CX - 5.2, 0.55, CZ - 2.2, 1.3, 1.1, 1.3, 0, 0.35));
    parts.push(part(0x5c4630, CX - 5.2, 1.4, CZ - 2.2, 1.1, 0.6, 1.1, 0, -0.15));
    parts.push(part(0x36554a, CX + 4.8, 0.5, CZ + 3.2, 0.9, 1.0, 0.9));
    parts.push(part(0x36554a, CX + 5.7, 0.5, CZ + 3.2, 0.9, 1.0, 0.9, 0, 0.2));
    // lookout post: pole, crossarm, lamp head mount
    parts.push(part(0x3a3d42, LOOK_X, 1.9, LOOK_Z, 0.22, 3.8, 0.22));
    parts.push(part(0x3a3d42, LOOK_X, 3.75, LOOK_Z, 1.2, 0.16, 0.16));
    parts.push(part(0x3a3d42, LOOK_X, 0.15, LOOK_Z, 0.7, 0.3, 0.7));
    const geo = merged(parts);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // one unique emissive material: tarpaulin lamp breathes, lookout lamp head shares it
    this.lampMat = mats.unique({ color: 0x332211, emissive: SODIUM, emissiveIntensity: 1.4, roughness: 0.5 });
    this.myMats.push(this.lampMat);
    const tarpLamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.16, 0.3), this.lampMat);
    tarpLamp.position.set(TABLE_X, 2.55, TABLE_Z - 1.2); tarpLamp.rotation.z = -0.16;
    tarpLamp.castShadow = false; tarpLamp.userData.noBatch = true;
    this.group.add(tarpLamp); this.myGeos.push(tarpLamp.geometry);
    this.lampHead = new THREE.Group();
    this.lampHead.position.set(LOOK_X, 3.85, LOOK_Z);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.7), this.lampMat);
    head.userData.noBatch = true;
    this.lampHead.add(head); this.myGeos.push(head.geometry);
    this.group.add(this.lampHead);
    // PropKit dressing: 6 props, DEAL sign on the tarpaulin front
    props.add(this.group, 'neon', { x: TABLE_X, y: 3.5, z: TABLE_Z - 1.85, rotY: -Math.PI / 2, text: 'DEAL', color: TEAL });
    props.add(this.group, 'lamp', { x: CX - 4.5, z: CZ - 6.4, color: SODIUM });
    props.add(this.group, 'stall', { x: CX + 3.6, z: CZ + 1.6, rotY: -Math.PI / 2, text: 'DEALS', color: RUST });
    props.add(this.group, 'sign', { x: CX - 6.4, z: CZ + 1.2, rotY: Math.PI / 2, text: 'DOCK DEAL', color: TEAL });
    props.add(this.group, 'crates', { x: CX - 6.8, z: CZ - 2.6, rotY: 0.4, color: 0x8a5a2a });
    props.add(this.group, 'floodlight', { x: CX + 5.8, z: CZ - 6.2, rotY: Math.PI, color: SODIUM });
    // one real parked car at the kerb edge of the yard
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9, 0.9, CZ + 4.5), Math.PI / 2, 0x37424e);
    if (this.car) this.car.input.handbrake = true;
    // lookout standing at his post
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.31));
    m.object.position.set(LOOK_X + 0.8, 0, LOOK_Z + 0.8);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.lookout = m;
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.myMats.push(this.coneMat);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW_R, 14, -Math.PI / 2 - VIEW_HALF, VIEW_HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(LOOK_X, 0.08, LOOK_Z);
    this.cone.visible = false; this.cone.castShadow = false;
    this.group.add(this.cone); this.myGeos.push(this.cone.geometry);
  }

  private start() {
    if (this.running || this.disposed) return;
    this.running = true; this.timeLeft = DEAL_SECS; this.closed = 0; this.seen = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'black-market-dock-deal', text: 'Close 6 deals in the blind corner before the lookout sees you' });
    this.game.hud.toast('BLIND DOCK DEAL', `6 deals in ${DEAL_SECS}s - ${PAY.petty} each, ${PAY.job} to bank`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(TABLE_X, 1, TABLE_Z) });
  }

  private closeDeal() {
    if (!this.running) return;
    if (this.seen) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(30);
      this.game.hud.toast('SEEN BY THE LOOKOUT', '-10 seconds and heat - wait for his back');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(BLIND_X, 1, BLIND_Z) });
      if (this.timeLeft <= 0) this.end(false, 'The buyer walked away - out of time');
      return;
    }
    this.closed++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'blind dock deal' });
    this.game.hud.toast('BLIND DEAL CLOSED', `+${PAY.petty} dollars - ${this.closed}/${NEED}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(BLIND_X, 1, BLIND_Z) });
    if (this.closed >= NEED) {
      this.running = false; this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dock deal banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'black-market-dock-deal', text: 'Dock deal banked' });
      this.game.wanted.addHeat(20);
      this.game.hud.toast('DEAL BANKED', `+${PAY.job} dollars for 6 clean deals`);
      this.setHud('');
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'black-market-dock-deal', text: why });
      this.game.hud.toast('DEAL BUSTED', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isSeen(p: THREE.Vector3): boolean {
    if (this.game.player.vehicle) return false;
    const dx = p.x - LOOK_X, dz = p.z - LOOK_Z;
    if (Math.hypot(dx, dz) > VIEW_R) return false;
    const off = Math.atan2(dx, dz) - this.lookoutYaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < VIEW_HALF;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // the lookout is the clock: his lamp and body sweep the corners, always
    this.lookoutYaw = 0.4 + Math.sin(this.game.time * 0.32) * 1.5;
    if (this.lampHead) this.lampHead.rotation.y = this.lookoutYaw;
    if (this.lookout) {
      this.lookout.object.rotation.y = this.lookoutYaw;
      if ((cam.x - LOOK_X) ** 2 + (cam.z - LOOK_Z) ** 2 < 120 * 120) this.lookout.update(dt);
    }
    this.cone.rotation.y = this.lookoutYaw;
    // the tarpaulin lamp breathes on the one shared emissive material
    this.lampMat.emissiveIntensity = 1.25 + Math.sin(this.game.time * 2.2) * 0.5;
    if (this.running) {
      this.seen = this.isSeen(p);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, 'The buyer walked away - out of time'); return; }
      const key = this.seen ? 'seen' : 'blind';
      if (key !== this.lampState) {
        this.lampState = key;
        this.lampMat.emissive.setHex(this.seen ? 0xff4433 : 0x3cdc5a);
        this.coneMat.color.setHex(this.seen ? 0xff4433 : 0x66ff99);
        this.ring.setColor(this.seen ? 0xff4433 : 0x3cdc5a);
      }
      this.cone.visible = true;
      this.ring.setVisible(true);
      this.game.frameBlips.push(this.blip);
      this.setHud(`BLIND DEAL ${this.closed}/${NEED} - ${Math.ceil(this.timeLeft)}s left - ${this.seen ? 'LOOKOUT SEES YOU' : 'lookout blind, close one'}`);
      if (onFoot && (p.x - BLIND_X) ** 2 + (p.z - BLIND_Z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'black-market-dock-deal-blind', x: BLIND_X, y: 1, z: BLIND_Z, r: 4.5, priority: 6, hold: 1,
          label: this.seen ? `Close deal ${this.closed + 1}/${NEED} - SEEN! -10s` : `Close deal ${this.closed + 1}/${NEED} - +${PAY.petty} dollars, lookout blind`,
          act: () => this.closeDeal(),
        });
      }
      return;
    }
    if (this.lampState !== 'rest') {
      this.lampState = 'rest';
      this.lampMat.emissive.setHex(SODIUM);
      this.coneMat.color.setHex(0x66ff99);
      this.ring.setColor(SODIUM);
    }
    this.cone.visible = false;
    this.ring.setVisible(true);
    this.setHud('');
    if (onFoot && (p.x - TABLE_X) ** 2 + (p.z - TABLE_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'black-market-dock-deal-start', x: TABLE_X, y: 1, z: TABLE_Z, r: 5, priority: 5,
        label: `Blind dock deal - 6 deals, ${DEAL_SECS}s - ${PAY.petty} each, ${PAY.job} to bank${this.wins ? ` (done ${this.wins}x)` : ''}`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, closed: this.closed, seen: this.seen, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins, lookoutYaw: this.lookoutYaw };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).blackMarketDockDeal;
  }
}
