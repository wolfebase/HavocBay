import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const SX = -109, SZ = -235; // pavement north of street z = -246, 11 m off the line
const DESK_Z = -237.2;
const FAN_X = -111.2, FAN_Z = -237.6;
const NEAR = 300;
const TRADE_S = 120;
const NEED = 6;
const CYCLE = 4, BLOW_S = 3; // fan blows 3 s, then calm for 1 s

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

/**
 * Heat Merchant - a fan-front stall on the z = -246 kerb. The fan is the
 * window: a heat trade only closes while the fan blows. Hold to work 1 s
 * in the breeze to sell a point for PAY.petty; in the calm the same hold
 * costs 10 s. Six breeze sales bank PAY.job and clear 25 heat.
 */
export class HeatMerchant implements System {
  static anchor = { x: -109, z: -235, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private merchant: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#d4a017', size: 9 };
  private cars: any[] = [];
  private ownGeos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private fanRotor: THREE.Group | null = null;
  private trading = false;
  private timeLeft = 0;
  private sold = 0;
  private fanSpeed = 0;
  private ringColor = -1;
  private tradesDone = 0;

  constructor(private game: Game) {
    (game as any).heatMerchant = this;
    this.group.name = 'heat-merchant';
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xffc23f, emissiveIntensity: 1.2, roughness: 0.4 });
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: DESK_Z, scale: 2.2, color: 0x2f8f5b, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endTrade(); });
    this.load();
    this.registerPhone();
  }

  private blowing(): boolean { return (this.game.time % CYCLE) < BLOW_S; }

  private build() {
    // 6 PropKit props, green and gold, front facing the street (-z).
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: Math.PI, text: 'HEAT TRADE', color: 0x2f8f5b });
    props.add(this.group, 'neon', { x: SX, y: 3.5, z: SZ - 0.6, rotY: Math.PI, text: 'HEAT', color: 0xd4a017 });
    props.add(this.group, 'lamp', { x: SX + 3.6, z: SZ - 1.2, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: SX - 4, z: SZ - 1.2, rotY: Math.PI, color: 0xd4a017 });
    props.add(this.group, 'sign', { x: SX - 3, z: SZ + 2, rotY: Math.PI, text: 'HEAT\nTRADE', color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: SX + 3.4, z: SZ - 2.4, rotY: Math.PI / 2, color: 0xff7722 });
    this.buildLedgerAndFan();
    this.buildLamp();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.37));
      m.object.position.set(SX, 0, SZ + 1.4);
      m.object.rotation.y = Math.PI; // faces the street and the desk
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.merchant = m;
      this.group.add(m.object);
    } catch { this.merchant = null; }
    this.spawnParkedCar();
  }

  private buildLedgerAndFan() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(8, 0.12, 5.4), SX, 0.06, -236.4, 0x8f8a80)); // Crown Heights stone pad
    p.push(part(new THREE.BoxGeometry(3.4, 0.1, 1.5), SX, 1.02, DESK_Z, 0x7a4a26)); // ledger desk top
    for (const dx of [-1.5, 1.5]) for (const dz of [-0.6, 0.6])
      p.push(part(new THREE.BoxGeometry(0.14, 1, 0.14), SX + dx, 0.5, DESK_Z + dz, 0x4a2c14));
    p.push(part(new THREE.BoxGeometry(3.4, 0.08, 0.12), SX, 1.1, DESK_Z - 0.72, 0xd4a017)); // gold trim
    p.push(part(new THREE.BoxGeometry(1.1, 0.06, 0.8), SX + 0.6, 1.1, DESK_Z, 0xe8e2cc)); // open ledger
    p.push(part(new THREE.BoxGeometry(0.5, 0.18, 0.35), SX - 1.1, 1.16, DESK_Z + 0.2, 0x2f8f5b)); // cash tin
    p.push(part(new THREE.CylinderGeometry(0.28, 0.34, 0.5, 10), FAN_X, 0.25, FAN_Z, 0xb08d3a)); // fan foot
    const geo = mergeGeometries(p.map((g) => g.index ? g.toNonIndexed() : g), false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh); this.ownGeos.push(geo);
    }
    // Brass fan on a post, facing the street; only the rotor moves.
    const brass = mats.std({ color: 0xb08d3a, roughness: 0.35, metalness: 0.8 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.35, 8), brass);
    post.position.set(FAN_X, 0.95, FAN_Z); post.castShadow = false; this.group.add(post); this.ownGeos.push(post.geometry);
    const cage = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.035, 8, 24), brass);
    cage.position.set(FAN_X, 1.75, FAN_Z - 0.05); cage.castShadow = false; this.group.add(cage); this.ownGeos.push(cage.geometry);
    const rotor = new THREE.Group(); rotor.position.set(FAN_X, 1.75, FAN_Z - 0.1);
    for (let i = 0; i < 3; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.03), brass);
      blade.position.set(Math.cos(i * Math.PI * 2 / 3) * 0.32, Math.sin(i * Math.PI * 2 / 3) * 0.32, 0);
      blade.rotation.z = i * Math.PI * 2 / 3 + 0.5; blade.castShadow = false;
      rotor.add(blade); this.ownGeos.push(blade.geometry);
    }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), brass);
    rotor.add(hub); this.ownGeos.push(hub.geometry);
    this.group.add(rotor); this.fanRotor = rotor;
  }

  private buildLamp() {
    const brass = mats.std({ color: 0xb08d3a, roughness: 0.35, metalness: 0.8 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.2, 8), brass);
    pole.position.set(SX + 3.4, 1.1, DESK_Z - 0.4); pole.castShadow = false; this.group.add(pole); this.ownGeos.push(pole.geometry);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), this.lampMat);
    bulb.position.set(SX + 3.4, 2.35, DESK_Z - 0.4); bulb.castShadow = false; this.group.add(bulb); this.ownGeos.push(bulb.geometry);
  }

  private spawnParkedCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(SX, 0.9, -239.5), Math.PI / 2, 0xd4a017);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* car is dressing, not gameplay */ }
  }

  private registerPhone() {
    try {
      const phone = (this.game as any).phone;
      if (!phone || typeof phone.registerApp !== 'function') return;
      phone.registerApp({
        key: 'heatmerchant', name: 'HEAT', glyph: 'H', bg: '#2f8f5b',
        rows: () => [
          { t: 'Fan Trade', s: this.trading ? `${this.sold}/${NEED} breeze sales - ${Math.ceil(this.timeLeft)}s left` : `Start - ${PAY.petty} entry, 6 breeze sales pay ${PAY.job}`, c: '#ffd98a' },
          { t: 'Your heat', s: `${this.game.wanted?.heat ?? 0} heat`, c: '#ffd23f' },
          { t: this.trading ? 'Trade at the fan' : 'Start a fan trade', s: this.trading ? 'Hold at the stall while the fan blows' : `${PAY.petty} dollars`, act: () => { if (!this.trading) this.startTrade(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private startTrade() {
    if (this.trading || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'heat merchant fan trade')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.trading = true; this.timeLeft = TRADE_S; this.sold = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'heat-merchant-trade', text: 'Fan trade - sell 6 points in the breeze' });
    this.game.hud.toast('FAN TRADE', `6 breeze sales - ${PAY.job} dollars, 25 heat cleared`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
  }

  private sell() {
    if (!this.trading || this.disposed) return;
    if (this.blowing()) {
      this.sold++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'heat merchant breeze sale' });
      this.game.hud.toast('BREEZE SALE', `${this.sold} of ${NEED} - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
      if (this.sold >= NEED) this.bank();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CALM - NO SALE', 'The fan is still - 10s lost, wait for the breeze');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
    }
  }

  private bank() {
    this.trading = false; this.timeLeft = 0;
    this.tradesDone++; this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'heat merchant banked trade' });
    try { if (this.game.wanted) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'heat-merchant-trade' });
    this.game.hud.toast('TRADE BANKED', `+${PAY.job} dollars, 25 heat cleared`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(SX, 1, SZ) }); } catch { /* optional */ }
  }

  private endTrade(reason?: string) {
    if (!this.trading) return;
    this.trading = false; this.timeLeft = 0;
    if (reason === 'expired') this.game.hud.toast('TRADE EXPIRED', 'The fan stops - no bank');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'heat-merchant-trade' });
  }

  start() { this.startTrade(); }
  stop() { this.endTrade(); }
  cancel() { this.endTrade(); }
  abort() { this.endTrade(); }
  busy(): boolean { return this.trading; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { this.tradesDone = Number(JSON.parse(localStorage.getItem('havocbay-heat-merchant') ?? '{}').tradesDone) || 0; } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-heat-merchant', JSON.stringify({ tradesDone: this.tradesDone })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    // Fan and lamp move at rest too: the breeze is the window.
    const blow = this.blowing();
    const target = blow ? 18 : 2.5;
    this.fanSpeed += (target - this.fanSpeed) * Math.min(1, d * 3);
    if (this.fanRotor) this.fanRotor.rotation.z -= this.fanSpeed * d;
    this.lampMat.emissiveIntensity = 1.15 + Math.sin(this.game.time * 2.4) * 0.45;
    const rc = blow ? 0xd4a017 : 0x2f8f5b;
    if (rc !== this.ringColor) { this.ringColor = rc; this.ring.setColor(rc); }
    if (this.merchant && dx * dx + dz * dz < 120 * 120) { try { this.merchant.update(d); } catch { /* model not ready */ } }
    if (this.trading) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endTrade('expired'); return; }
    }
    const p = this.game.player.position;
    const nearStall = (p.x - SX) ** 2 + (p.z - DESK_Z) ** 2 < 42.25;
    if (nearStall && !this.game.player.vehicle && !this.game.dead) {
      const interact = (this.game as any).interact;
      if (interact) {
        if (this.trading) interact.offer({ id: 'heat-merchant-sell', x: SX, y: 1, z: DESK_Z, r: 6.5, priority: 8, hold: 1,
          label: blow ? `Hold - sell heat in the breeze (${this.sold}/${NEED})` : `Hold - calm now, wait for the fan (${this.sold}/${NEED})`, act: () => this.sell() });
        else interact.offer({ id: 'heat-merchant-start', x: SX, y: 1, z: DESK_Z, r: 6.5, priority: 3, hold: 1,
          label: `Start fan trade - ${PAY.petty} entry, ${NEED} breeze sales pay ${PAY.job}`, act: () => this.startTrade() });
      }
    }
    if (this.trading) this.setHud(`FAN TRADE ${this.sold}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${blow ? 'BREEZE - hold to sell' : 'CALM - wait for the fan'}`);
    else this.setHud(nearStall ? 'HEAT - start a fan trade, sell in the breeze' : '');
  }

  debug() {
    return { active: this.trading, visible: this.group.visible, sold: this.sold, timeLeft: Math.ceil(this.timeLeft), blowing: this.blowing(), tradesDone: this.tradesDone };
  }

  dispose() {
    this.disposed = true;
    this.trading = false;
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const c of this.cars) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).heatMerchant;
  }
}
