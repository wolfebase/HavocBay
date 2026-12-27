/**
 * S993 - Diamond Exchange Hijack. 14:00-20:00 at the exchange (64, -124)
 * in the downtown plaza around (41, -123):
 * steal the exchange van, then lift 4 blipped stone cases in order
 * (hold 1.5 s, PAY.petty each, +25% while wanted) before 4 minutes run
 * out. A dealer ped guards one case per minute and hunts the player;
 * getting caught within 3 m costs 10 s. Finishing all 4 pays PAY.heist.
 * One van, one ped, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { chamferBox } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 64, CZ = -124;
const OPEN_H = 14, CLOSE_H = 20;
const HIJACK_S = 240, HOLD_S = 1.5, NEAR = 400, COOLDOWN_S = 20, CATCH_R = 3, CATCH_S = 10;
const CASES: readonly (readonly [number, number])[] = [[58, -118], [70, -118], [58, -130], [70, -130]];

export class DiamondExchangeHijack implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private targetRing: InstHandle;
  private cases: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CASES[0][0], z: CASES[0][1], color: '#7fe7ff', size: 10 };
  private phase: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private cooldown = 0;
  private catchCd = 0;
  private guardCase = 0;
  private visible = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private van: Vehicle | null = null;
  private diamond: THREE.Mesh | null = null;
  private diamondMat: THREE.MeshStandardMaterial | null = null;
  private caseGlass: THREE.MeshStandardMaterial | null = null;
  private rayMat: THREE.MeshBasicMaterial | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private dealer: CharacterModel | null = null;
  private dealerPos = new THREE.Vector3(CX + 4, 0, CZ + 4);
  private dealerTarget = new THREE.Vector3(CX + 4, 0, CZ + 4);

  constructor(private game: Game) {
    (game as any).diamondExchangeHijack = this;
    this.group.name = 'diamond-exchange-hijack';
    game.gfx.scene.add(this.group);
    this.buildExchange();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x7fe7ff, owner: this.group });
    this.targetRing = inst.add('ring', { x: CASES[0][0], y: 0.06, z: CASES[0][1], scale: 2.4, color: 0x7fe7ff, owner: this.group });
    this.targetRing.setVisible(false);
    this.cases = inst.batch('box', CASES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 0.95, 1.05) });
    this.cases.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down at the exchange'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'diamond', name: 'DIAMONDS', glyph: 'D', bg: '#0e5a6b',
        rows: () => [
          { t: 'Diamond exchange hijack', s: this.phase === 'active' ? `Case ${this.idx + 1} of 4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.openHours() ? `14:00-20:00 - steal the van at ${CX}, ${CZ}` : 'Closed - 14:00-20:00', c: '#7fe7ff' },
          { t: 'Steal the exchange van', s: `${PAY.petty} per case, ${PAY.heist} on the finish`, act: () => this.startHijack() },
        ],
      });
    }
  }

  debug() {
    return {
      active: this.phase === 'active', visible: this.visible, phase: this.phase, idx: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), van: !!this.van,
      dealer: !!this.dealer, guardCase: this.guardCase, auction: this.auctionActive(),
      wanted: this.game.wanted?.level ?? -1,
    };
  }

  busy(): boolean { return this.phase === 'active'; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private auctionActive(): boolean {
    try { return this.game.feature<{ debug?: () => { active?: boolean } }>('UndergroundCarAuction')?.debug?.()?.active === true; }
    catch { return false; }
  }

  private vanKind(): string {
    if ('van' in VEHICLE_SPECS) return 'van';
    if ('delivery' in VEHICLE_SPECS) return 'delivery';
    return 'sedan';
  }

  private buildExchange() {
    // Stone portal 5.8 m wide, brass sign, three planted stone boxes, and the
    // show diamond in a tall glass case at (64, -127). Rings stay run only.
    const stone = mats.std({ color: 0x9a9384, roughness: 0.9 });
    const brass = mats.std({ color: 0xb08d3e, roughness: 0.35, metalness: 0.85 });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = false; m.receiveShadow = true;
      this.group.add(m); return m;
    };
    mk(new THREE.BoxGeometry(0.6, 3.2, 0.6), stone, CX - 2.5, 1.6, CZ - 4);
    mk(new THREE.BoxGeometry(0.6, 3.2, 0.6), stone, CX + 2.5, 1.6, CZ - 4);
    mk(new THREE.BoxGeometry(5.8, 0.55, 0.8), stone, CX, 3.45, CZ - 4);
    mk(new THREE.BoxGeometry(2.4, 0.7, 0.15), brass, CX, 3.45, CZ - 3.55);
    mk(new THREE.BoxGeometry(0.35, 0.35, 0.35), brass, CX - 2.5, 3.45, CZ - 4);
    mk(new THREE.BoxGeometry(0.35, 0.35, 0.35), brass, CX + 2.5, 3.45, CZ - 4);
    // three stone boxes at z -121: rounded edge, planted top
    for (const dx of [-4, 0, 4]) {
      mk(chamferBox(1.5, 0.95, 1.05, 0.12), stone, CX + dx, 0.48, CZ + 3);
      mk(new THREE.BoxGeometry(1.6, 0.1, 1.15), mats.std({ color: 0x4f7a32, roughness: 0.95 }), CX + dx, 1.0, CZ + 3);
      mk(new THREE.SphereGeometry(0.22, 8, 6), mats.std({ color: 0x5a8a3a, roughness: 0.95 }), CX + dx - 0.35, 1.2, CZ + 3);
      mk(new THREE.SphereGeometry(0.18, 8, 6), mats.std({ color: 0x6a9a44, roughness: 0.95 }), CX + dx + 0.3, 1.16, CZ + 2.9);
    }
    // glass case on a dark marble foot
    const foot = new THREE.BoxGeometry(1.5, 0.35, 1.5);
    mk(foot, mats.std({ color: 0x2a2c30, roughness: 0.25, metalness: 0.3 }), CX, 0.18, CZ - 3);
    this.caseGlass = mats.unique({ color: 0xcfeef5, transparent: true, opacity: 0.16, roughness: 0.08, metalness: 0.2, side: THREE.DoubleSide, depthWrite: false });
    mk(new THREE.BoxGeometry(1.3, 2.1, 1.3), this.caseGlass, CX, 1.4, CZ - 3);
    for (const [ex, ez, sx, sz] of [[-0.65, 0, 0.08, 2.1], [0.65, 0, 0.08, 2.1], [0, -0.65, 1.3, 0.08], [0, 0.65, 1.3, 0.08]] as const) {
      mk(new THREE.BoxGeometry(sx, 0.08, sz), brass, CX + ex, 2.48, CZ - 3 + ez);
    }
    mk(new THREE.BoxGeometry(1.4, 0.08, 1.4), brass, CX, 2.48, CZ - 3);
    mk(new THREE.BoxGeometry(1.4, 0.08, 1.4), brass, CX, 0.38, CZ - 3);
    // pale blue-white glow inside the case
    const glowGeo = new THREE.BoxGeometry(0.9, 1.5, 0.9);
    this.geos.push(glowGeo);
    this.glowMat = mats.uniqueBasic({ color: 0xbfe8ff, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false });
    const glow = new THREE.Mesh(glowGeo, this.glowMat);
    glow.position.set(CX, 1.35, CZ - 3); glow.castShadow = false; this.group.add(glow);
    // the cut diamond: flat crown, 16 sides, point down, flat shaded
    this.diamondMat = mats.unique({ color: 0xbfe8ff, emissive: 0x6fc8e8, emissiveIntensity: 0.7, roughness: 0.1, metalness: 0.2, flatShading: true });
    const dGeo = new THREE.CylinderGeometry(0.55, 0.02, 1.1, 16, 1);
    this.geos.push(dGeo);
    this.diamond = new THREE.Mesh(dGeo, this.diamondMat);
    this.diamond.position.set(CX, 1.5, CZ - 3); this.diamond.castShadow = false; this.group.add(this.diamond);
    // three thin rays on the ground
    this.rayMat = mats.uniqueBasic({ color: 0xbfe8ff, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    for (let i = 0; i < 3; i++) {
      const a = -0.5 + i * 0.5;
      const rg = new THREE.BoxGeometry(0.07, 0.02, 2.4);
      this.geos.push(rg);
      const ray = new THREE.Mesh(rg, this.rayMat);
      ray.position.set(CX + Math.sin(a) * 1.4, 0.03, CZ - 3 + Math.cos(a) * 1.4);
      ray.rotation.y = a; ray.castShadow = false; this.group.add(ray);
    }
    // stool beside the case, with the guard's cap left on it
    mk(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 12), mats.std({ color: 0x6b4a33, roughness: 0.8 }), CX + 1.6, 0.62, CZ - 3);
    for (const [lx, lz] of [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]] as const) mk(new THREE.BoxGeometry(0.07, 0.62, 0.07), mats.std({ color: 0x3b2a1c, roughness: 0.8 }), CX + 1.6 + lx, 0.31, CZ - 3 + lz);
    mk(new THREE.CylinderGeometry(0.2, 0.2, 0.14, 12), mats.std({ color: 0x2e3136, roughness: 0.9 }), CX + 1.6, 0.74, CZ - 3);
    mk(new THREE.CylinderGeometry(0.3, 0.3, 0.03, 12), mats.std({ color: 0x1c1e22, roughness: 0.9 }), CX + 1.6, 0.66, CZ - 3);
  }

  private refreshCases() {
    for (let i = 0; i < CASES.length; i++) {
      if (this.phase === 'active' && i < this.idx) this._m.makeScale(0.001, 0.001, 0.001);
      else this._m.makeTranslation(CASES[i][0], 0.5, CASES[i][1]);
      this.cases.setMatrixAt(i, this._m);
      this.cases.setColorAt(i, new THREE.Color(i === this.idx ? 0x7fe7ff : 0xd8dee2));
    }
  }

  private startHijack() {
    if (this.phase !== 'idle' || this.disposed || this.game.dead || !this.openHours() || this.cooldown > 0) return;
    const kind = this.vanKind();
    void this.game.feature('UndergroundCarAuction'); // auction may be streamed out; the van is always ours
    try {
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ - 2), Math.PI / 2, 0x9fd8e8);
      this.van.input.handbrake = true;
      const stripeGeo = new THREE.BoxGeometry(2.05, 0.4, 5.4);
      this.geos.push(stripeGeo);
      const stripe = new THREE.Mesh(stripeGeo, mats.std({ color: 0x7fe7ff, roughness: 0.25, metalness: 0.4, emissive: 0x1a9ec2, emissiveIntensity: 0.6 }));
      stripe.position.set(0, 1.15, 0); stripe.castShadow = false; this.van.mesh.add(stripe);
    } catch { this.van = null; return; }
    this.dealer = new CharacterModel(MODELS['man'] ?? MODELS[Object.keys(MODELS)[0]]);
    this.dealer.applyLook(randomLook('business', false, () => 0.31));
    this.dealer.object.position.copy(this.dealerPos);
    this.dealer.whenReady.then(() => this.dealer?.play('idle', 0)).catch(() => {});
    this.group.add(this.dealer.object);
    this.phase = 'active'; this.idx = 0; this.timeLeft = HIJACK_S; this.elapsed = 0; this.catchCd = 0; this.guardCase = 0;
    this.dealerTarget.set(CASES[0][0], 0, CASES[0][1]);
    this.cases.visible = true; this.refreshCases(); this.targetRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'diamond-exchange-hijack', text: 'Steal the van - lift 4 stone cases in 4 minutes' });
    this.game.bus.emit('crime', { kind: 'diamond-exchange', heat: 60, position: new THREE.Vector3(CX, 0, CZ) });
    this.game.hud.toast('VAN STOLEN', 'Lift 4 stone cases in order - watch the dealer');
    this.game.bus.emit('mission', { kind: 'objective', id: 'diamond-exchange-hijack', text: `Stone case 1 of 4 at ${CASES[0][0]}, ${CASES[0][1]}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private liftCase(i: number) {
    if (this.phase !== 'active' || i !== this.idx) return;
    const wanted = this.game.wanted?.level ?? 0;
    let pay: number = PAY.petty;
    if (wanted > 0) pay = Math.round(PAY.petty * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'stone case lifted' });
    this.game.bus.emit('crime', { kind: 'stone-case', heat: 15, position: new THREE.Vector3(CASES[i][0], 0, CASES[i][1]) });
    this.game.hud.toast(`STONE CASE ${i + 1} LIFTED`, wanted > 0 ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CASES[i][0], 1, CASES[i][1]) });
    this.idx++; this.refreshCases();
    if (this.idx >= CASES.length) { this.endRun(true); return; }
    this.game.bus.emit('mission', { kind: 'objective', id: 'diamond-exchange-hijack', text: `Stone case ${this.idx + 1} of 4 at ${CASES[this.idx][0]}, ${CASES[this.idx][1]}` });
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle'; this.cooldown = COOLDOWN_S; this.setHud('');
    this.cases.visible = false; this.targetRing.setVisible(false);
    if (this.dealer) { this.group.remove(this.dealer.object); this.dealer = null; }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && this.game.vehicles.includes(this.van)) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'diamond exchange heist' });
      try { this.game.wanted.addHeat(150); } catch { /* wanted not ready */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'diamond-exchange-hijack', text: `Heist banked - +${PAY.heist} dollars` });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - cut the stones, keep the cash`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'diamond-exchange-hijack', text: why || 'Out of time - the exchange closed the shutters' });
      this.game.hud.toast('HIJACK FAILED', why || 'Out of time - the exchange closed the shutters');
    }
  }

  private updateDealer(dt: number, camDist: number) {
    if (!this.dealer || camDist > 160) return;
    const p = this.game.player?.position;
    const chase = p && Math.hypot(p.x - this.dealerPos.x, p.z - this.dealerPos.z) < 9;
    if (chase && p) this.dealerTarget.set(p.x, 0, p.z);
    else {
      const gc = CASES[this.guardCase % CASES.length];
      this.dealerTarget.set(gc[0] + 2.5, 0, gc[1] + 2.5);
    }
    const dx = this.dealerTarget.x - this.dealerPos.x, dz = this.dealerTarget.z - this.dealerPos.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.4) {
      const sp = (chase ? 3.1 : 2.1) * dt;
      this.dealerPos.x += (dx / d) * Math.min(sp, d);
      this.dealerPos.z += (dz / d) * Math.min(sp, d);
      this.dealer.object.rotation.y = Math.atan2(dx, dz);
      if (this.dealer.current !== 'walk') this.dealer.play('walk', 0.15);
    } else if (this.dealer.current !== 'idle') this.dealer.play('idle', 0.15);
    this.dealer.object.position.set(this.dealerPos.x, 0, this.dealerPos.z);
    this.dealer.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= NEAR;
    this.group.visible = this.visible;
    if (this.diamond && camDist < 120) this.diamond.rotation.y += dt * (Math.PI * 2 / 20);
    if (this.phase === 'idle' && !this.visible) { this.setHud(''); return; }
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }
    const interact = (this.game as any).interact;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      const nearLot = camDist < 90;
      this.startRing.setVisible(false); // rings run only
      this.setHud(!this.openHours() ? (nearLot ? 'DIAMOND EXCHANGE - hijacks run 14:00-20:00' : '')
        : this.cooldown > 0 ? (nearLot ? `DIAMOND EXCHANGE - next hijack in ${Math.ceil(this.cooldown)}s` : '')
        : nearLot ? 'DIAMOND EXCHANGE - steal the van, lift 4 stone cases' : '');
      if (this.openHours() && this.cooldown <= 0 && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 9 && interact?.offer) {
        interact.offer({
          id: 'diamond-exchange-steal', x: CX, y: 1, z: CZ, r: 9, priority: 7, vehicleOk: true,
          label: `Steal the exchange van - 4 stone cases, ${PAY.heist} dollars`,
          act: () => this.startHijack(),
        });
      }
      return;
    }

    // Active hijack: timer and guard rotation run even far away.
    this.timeLeft -= dt; this.elapsed += dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const newGuard = Math.floor(this.elapsed / 60) % CASES.length;
    if (newGuard !== this.guardCase) { this.guardCase = newGuard; this.game.hud.toast('DEALER MOVED', `Dealer now guards case ${this.guardCase + 1}`); }
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    this.updateDealer(dt, camDist);
    if (this.dealer && this.catchCd <= 0 && Math.hypot(p.x - this.dealerPos.x, p.z - this.dealerPos.z) < CATCH_R) {
      this.timeLeft -= CATCH_S; this.catchCd = 5;
      this.game.hud.toast('CAUGHT BY THE DEALER', `-${CATCH_S} seconds - break line of sight`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
      if (this.timeLeft <= 0) { this.endRun(false, 'The dealer caught you out of time'); return; }
    }
    if (!this.visible) return;
    const [sx, sz] = CASES[this.idx];
    this.startRing.setVisible(false);
    this.targetRing.set(sx, 0.06, sz, 2.4 + Math.sin(this.game.time * 5) * 0.3);
    this.targetRing.setColor(this.guardCase === this.idx ? 0xff5a3c : 0x7fe7ff);
    this.targetRing.setVisible(true);
    this.blip.x = sx; this.blip.z = sz;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && Math.hypot(p.x - sx, p.z - sz) < 4 && interact?.offer) {
      const i = this.idx;
      interact.offer({
        id: `diamond-case-${i}`, x: sx, y: 1, z: sz, r: 4, priority: 8, hold: HOLD_S, vehicleOk: true,
        label: `Lift stone case ${i + 1} of 4 - +${PAY.petty} dollars${(this.game.wanted?.level ?? 0) > 0 ? ' (+25% wanted)' : ''}`,
        act: () => this.liftCase(i),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    const dealerD = this.dealer ? Math.round(Math.hypot(p.x - this.dealerPos.x, p.z - this.dealerPos.z)) : -1;
    this.setHud(`STONE CASE ${this.idx + 1}/4   ${mins}:${String(secs).padStart(2, '0')} left   dealer ${dealerD >= 0 ? dealerD + 'm' : 'gone'} - guarding case ${this.guardCase + 1}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') { this.phase = 'idle'; this.endRunQuiet(); }
    this.startRing.remove(); this.targetRing.remove(); this.cases.dispose();
    this.game.gfx.scene.remove(this.group);
    this.diamondMat?.dispose(); this.caseGlass?.dispose(); this.rayMat?.dispose(); this.glowMat?.dispose();
    for (const g of this.geos) g.dispose();
    this.geos = [];
    this.hud?.remove();
    delete (this.game as any).diamondExchangeHijack;
  }

  private endRunQuiet() {
    if (this.dealer) { this.group.remove(this.dealer.object); this.dealer = null; }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && this.game.vehicles.includes(this.van)) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null; this.cases.visible = false; this.targetRing.setVisible(false); this.setHud('');
  }
}
