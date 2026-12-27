/**
 * S2531 - Orchid Conservatory Heist: steal the orchids before they wilt.
 * Stealth with a wilting clock (G4): slip past two guard sight cones, lift
 * orchids (hold E) and bank them at the door crate before each one's own
 * 50 s wilt timer browns it. 4 banked pays PAY.heist if never spotted,
 * PAY.score if spotted; a sighting adds 40 heat, a wilt costs PAY.petty.
 * Flat lot at (1436, -342), ground y 10.6, open 18:00-23:00, 4 minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { los } from '../ai/Cover';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1436, CZ = -342, GY = 10.6;
const NEAR = 300;
const HEIST_SECONDS = 240;
const WILT_SECONDS = 50;
const VIEW = 13, HALF = 0.55;
const DOOR_X = CX, DOOR_Z = CZ + 6.5, BANK_Z = CZ + 8;
const SPOTS: readonly [number, number][] = [[-6, -3], [6, -3], [-6, 3], [6, 3]];
const FLOWERS = [0xff7ad9, 0xff9a3d, 0xc98aff, 0xff5d6c];

interface Carried { spot: number; left: number }
interface Guard {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  way: [number, number][]; wi: number;
  alert: number; seeT: number; sees: boolean; cool: number;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial;
}

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();
const _m = new THREE.Matrix4();

export class OrchidConservatoryHeist implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private banked = 0;
  private spotted = false;
  private wilts = 0;
  private carried: Carried[] = [];
  private lifted: boolean[] = [false, false, false, false];
  private guards: Guard[] = [];
  private rings!: InstBatch;
  private plants: THREE.Group[] = [];
  private flowerMats: THREE.MeshBasicMaterial[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private glassMat: THREE.MeshBasicMaterial | null = null;
  private blip: Blip = { x: DOOR_X, z: DOOR_Z, color: '#ff7ad9', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastWiltBucket = -1;
  private heists = 0;

  constructor(private game: Game) {
    (game as any).orchidConservatoryHeist = this;
    this.group.name = 'orchid-conservatory-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb7e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endHeist(false, 'Caught in the night - heist over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'orchid-heist', name: 'ORCHIDS', glyph: 'O', bg: '#4a1040',
        rows: () => [
          { t: 'Orchid Conservatory', s: this.active ? `${this.banked}/4 banked - ${Math.ceil(this.timeLeft)}s left` : 'Open 18:00-23:00 - entry pays the way in', c: '#ff7ad9' },
          { t: this.active ? 'Heist live' : 'Start heist', s: this.active ? 'Bank 4 orchids unseen' : `Entry ${PAY.petty} dollars - 4 banked pays ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const list = parts.map((g) => g.toNonIndexed());
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private box(list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private build() {
    // Glasshouse: frame posts + ridge, glass walls (door gap on the south), pad, path.
    const frame: THREE.BufferGeometry[] = [];
    const W = 18, D = 11, H = 3.6;
    for (let i = 0; i <= 6; i++) { this.box(frame, CX - W / 2 + i * 3, GY + H / 2, CZ - D / 2, 0.28, H, 0.28); this.box(frame, CX - W / 2 + i * 3, GY + H / 2, CZ + D / 2, 0.28, H, 0.28); }
    for (const sx of [-W / 2, W / 2]) for (let i = 0; i <= 3; i++) this.box(frame, sx + CX, GY + H / 2, CZ - D / 2 + i * (D / 3), 0.28, H, 0.28);
    this.box(frame, CX, GY + H + 0.15, CZ - D / 2, W + 0.4, 0.3, 0.3);
    this.box(frame, CX, GY + H + 0.15, CZ + D / 2, W + 0.4, 0.3, 0.3);
    this.box(frame, CX - W / 2, GY + H + 0.15, CZ, 0.3, 0.3, D + 0.4);
    this.box(frame, CX + W / 2, GY + H + 0.15, CZ, 0.3, 0.3, D + 0.4);
    const roofL = new THREE.BoxGeometry(W + 0.6, 0.18, D / 2 + 0.5); roofL.rotateX(-0.32); roofL.translate(CX, GY + H + 1.05, CZ - D / 4);
    const roofR = new THREE.BoxGeometry(W + 0.6, 0.18, D / 2 + 0.5); roofR.rotateX(0.32); roofR.translate(CX, GY + H + 1.05, CZ + D / 4);
    frame.push(roofL, roofR);
    this.box(frame, CX, GY + H + 2.15, CZ, W + 0.4, 0.25, 0.3);
    this.merged(frame, mats.std({ color: 0x5a7a6a, roughness: 0.5, metalness: 0.6 }), 'glasshouse-frame');
    // Glass walls: north + east + west, south split around the door.
    this.glassMat = mats.uniqueBasic({ color: 0x9fd8e8, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
    this.myMats.push(this.glassMat);
    const glass = (w: number, h: number, x: number, y: number, z: number, ry: number) => {
      const g = new THREE.PlaneGeometry(w, h); g.rotateY(ry); g.translate(x, y, z); this.myGeos.push(g);
      const mesh = new THREE.Mesh(g, this.glassMat!); mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    glass(W, H, CX, GY + H / 2, CZ - D / 2, 0);
    glass(D, H, CX - W / 2, GY + H / 2, CZ, Math.PI / 2);
    glass(D, H, CX + W / 2, GY + H / 2, CZ, Math.PI / 2);
    glass(6.5, H, CX - 5.75, GY + H / 2, CZ + D / 2, 0);
    glass(6.5, H, CX + 5.75, GY + H / 2, CZ + D / 2, 0);
    const pad: THREE.BufferGeometry[] = [];
    this.box(pad, CX, GY + 0.06, CZ, W + 4, 0.12, D + 4);
    this.box(pad, CX, GY + 0.05, CZ + D / 2 + 3.5, 4, 0.1, 7);
    this.merged(pad, mats.std({ color: 0x8d8f88, roughness: 0.9 }), 'conservatory-pad');
    // Dressing: planters, crates, beds inside.
    const dress: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) { const s = SPOTS[i]; this.box(dress, CX + s[0], GY + 0.35, CZ + s[1], 2.4, 0.7, 2.4, 0.12); }
    this.box(dress, CX - 11, GY + 0.55, CZ + 2, 2.2, 1.1, 2.2, 0.2);
    this.box(dress, CX - 10.6, GY + 1.65, CZ + 2.1, 1.6, 1.1, 1.6, -0.1);
    this.box(dress, CX + 11.5, GY + 0.55, CZ - 3, 2.2, 1.1, 2.2, -0.25);
    this.box(dress, CX + 11, GY + 1.6, CZ - 3.2, 1.5, 1.05, 1.5, 0.15);
    this.merged(dress, mats.std({ color: 0x6a5136, roughness: 0.85 }), 'conservatory-dressing');
    // PropKit: stall, lamp, floodlight, neon (explicit y = ground).
    props.add(this.group, 'stall', { x: CX - 11, y: GY, z: CZ + 9, text: 'ORCHIDS', color: 0xff7ad9 });
    props.add(this.group, 'lamp', { x: CX + 10, y: GY, z: CZ + 8, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 12, y: GY, z: CZ - 6, color: 0xfff2c0 });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: CZ - 5.8, text: 'ORCHID', color: 0xff5db1 });
    // Orchid plants: pot + stem + flower, one unique flower material each.
    for (let i = 0; i < 4; i++) {
      const s = SPOTS[i];
      const g = new THREE.Group(); g.name = `orchid-${i}`;
      const potGeo = new THREE.CylinderGeometry(0.42, 0.34, 0.55, 10); potGeo.translate(CX + s[0], GY + 0.28, CZ + s[1]); this.myGeos.push(potGeo);
      const pot = new THREE.Mesh(potGeo, mats.std({ color: 0x9a4a3a, roughness: 0.8 })); pot.castShadow = false; g.add(pot);
      const stemGeo = new THREE.CylinderGeometry(0.05, 0.06, 1.1, 6); stemGeo.translate(CX + s[0], GY + 1.1, CZ + s[1]); this.myGeos.push(stemGeo);
      const stem = new THREE.Mesh(stemGeo, mats.std({ color: 0x3f8a4a, roughness: 0.8 })); stem.castShadow = false; g.add(stem);
      const flGeo = new THREE.SphereGeometry(0.38, 10, 8); flGeo.translate(CX + s[0], GY + 1.75, CZ + s[1]); this.myGeos.push(flGeo);
      const flMat = mats.uniqueBasic({ color: FLOWERS[i] }); this.myMats.push(flMat); this.flowerMats.push(flMat);
      const flower = new THREE.Mesh(flGeo, flMat); flower.castShadow = false; g.add(flower);
      this.group.add(g); this.plants.push(g);
    }
    // One inst batch for the 4 orchid rings.
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1, 1.7), color: 0xff7ad9 });
    for (let i = 0; i < 4; i++) { _m.makeTranslation(CX + SPOTS[i][0], GY + 0.07, CZ + SPOTS[i][1]); this.rings.setMatrixAt(i, _m); this.rings.handles[i].setColor(FLOWERS[i]); }
    // Two guards: one sweeps the glasshouse, one loops the front lot.
    this.spawnGuard(0, [[CX - 6, CZ - 4], [CX + 6, CZ - 4], [CX + 6, CZ + 4], [CX - 6, CZ + 4]], CX - 6, CZ - 4);
    this.spawnGuard(1, [[CX - 10, CZ + 10], [CX + 10, CZ + 10], [CX + 10, CZ - 9], [CX - 10, CZ - 9]], CX - 10, CZ + 10);
  }

  private spawnGuard(i: number, way: [number, number][], x: number, z: number) {
    const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
    try { model.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.17)); } catch { /* default look */ }
    model.object.position.set(x, GY, z);
    this.group.add(model.object);
    model.whenReady.then(() => { try { model.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
    this.myMats.push(coneMat);
    const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(coneGeo);
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.set(x, GY + 0.09, z); cone.renderOrder = 2; cone.castShadow = false;
    this.group.add(cone);
    this.guards.push({ model, x, z, yaw: 0, way, wi: 0, alert: 0, seeT: 0, sees: false, cool: 0, cone, coneMat });
  }

  start() { this.startHeist(true); }

  private startHeist(force: boolean) {
    if (this.disposed || this.active) return;
    if (!force) {
      const h = this.game.gfx.timeOfDay;
      if (h < 18 || h >= 23) { this.game.hud.toast('ORCHID CONSERVATORY', 'Closed - opens 18:00'); return; }
      if (this.game.dead || this.game.player.vehicle) return;
      if (!charge(this.game, PAY.petty, 'orchid conservatory entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for entry`); return; }
    }
    this.active = true; this.timeLeft = HEIST_SECONDS; this.banked = 0; this.spotted = false; this.wilts = 0;
    this.carried.length = 0; this.lifted = [false, false, false, false]; this.lastWiltBucket = -1;
    for (let i = 0; i < 4; i++) { this.plants[i].visible = true; this.rings.handles[i].setColor(FLOWERS[i]); }
    this.heists++;
    this.game.bus.emit('mission', { kind: 'start', id: 'orchid-conservatory-heist', text: 'Lift 4 orchids and bank them unseen' });
    this.game.hud.toast('ORCHID HEIST', `Bank 4 orchids in 4 minutes - each wilts in ${WILT_SECONDS} seconds`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.endHeist(false, 'Heist stopped'); }

  private endHeist(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.carried.length = 0;
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'orchid-conservatory-heist', text: 'Orchid heist complete' });
    else { this.game.bus.emit('mission', { kind: 'fail', id: 'orchid-conservatory-heist', text: why }); this.game.hud.toast('HEIST OVER', why); }
  }

  private finishWin() {
    const bonus = this.spotted ? PAY.score : PAY.heist;
    this.game.bus.emit('cash', { amount: bonus, reason: 'orchid conservatory heist' });
    this.game.hud.toast(this.spotted ? 'HEIST BANKED' : 'CLEAN HEIST!', `4 orchids - +${bonus} dollars${this.spotted ? ' (seen)' : ' (unseen bonus)'}`);
    this.endHeist(true, '');
  }

  private lift(i: number) {
    if (!this.active || this.lifted[i]) return;
    this.lifted[i] = true; this.plants[i].visible = false;
    this.carried.push({ spot: i, left: WILT_SECONDS });
    this.rings.handles[i].setColor(0xffc833);
    this.game.hud.toast('ORCHID LIFTED', `Wilts in ${WILT_SECONDS} seconds - bank it at the door crate`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private bankAll() {
    if (!this.active || this.carried.length === 0) return;
    const n = this.carried.length;
    for (const c of this.carried) this.rings.handles[c.spot].setColor(0x3cdc5a);
    this.carried.length = 0; this.banked += n;
    this.game.bus.emit('cash', { amount: n * PAY.job, reason: 'banked orchids' });
    this.game.hud.toast('ORCHIDS BANKED', `${n} banked - +${n * PAY.job} dollars (${this.banked}/4)`);
    if (this.banked >= 4) this.finishWin();
  }

  private stepGuard(g: Guard, d: number, camNear: boolean) {
    const wp = g.way[g.wi % g.way.length];
    const dx = wp[0] - g.x, dz = wp[1] - g.z, dist = Math.hypot(dx, dz);
    if (dist < 0.6) { g.wi++; return; }
    const step = Math.min(dist, 2.2 * d);
    g.x += (dx / dist) * step; g.z += (dz / dist) * step;
    const want = Math.atan2(dx, dz);
    let off = want - g.yaw; off = Math.atan2(Math.sin(off), Math.cos(off));
    g.yaw += off * Math.min(1, d * 6);
    g.model.object.position.set(g.x, GY, g.z);
    g.model.object.rotation.y = g.yaw;
    if (camNear) { try { g.model.update(d); } catch { /* not ready */ } }
    g.cone.position.set(g.x, GY + 0.09, g.z);
    g.cone.rotation.y = g.yaw;
    // Sight check, 5 times a second (G4).
    g.seeT -= d;
    if (g.seeT <= 0 && this.active) {
      g.seeT = 0.2;
      const p = this.game.player.position;
      const px = p.x - g.x, pz = p.z - g.z, pd = Math.hypot(px, pz);
      const a = Math.atan2(px, pz) - g.yaw;
      const inCone = pd < VIEW && Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) < HALF;
      g.sees = inCone && !this.game.player.vehicle && los(this.game, _eye.set(g.x, GY + 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z));
    } else if (!this.active) g.sees = false;
    const rate = g.sees ? (this.game.player.crouch ? 0.6 : 1.5) * (1.3 - Math.hypot(this.game.player.position.x - g.x, this.game.player.position.z - g.z) / VIEW) : -0.4;
    g.alert = Math.max(0, Math.min(1, g.alert + rate * d));
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    g.cool -= d;
    if (this.active && g.alert >= 1 && g.cool <= 0) {
      g.cool = 8; this.spotted = true;
      try { this.game.wanted.addHeat(40); } catch { /* wanted optional */ }
      this.game.hud.toast('SPOTTED!', 'A guard saw you - +40 heat, clean bonus lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDist2 < NEAR * NEAR;
    if (!this.group.visible) { if (this.active) { /* keep heist logic running below */ } else return; }
    for (const g of this.guards) this.stepGuard(g, d, camDist2 < 14400);
    const p = this.game.player.position;
    const nearDoor = (p.x - DOOR_X) ** 2 + (p.z - DOOR_Z) ** 2 < 25;
    if (!this.active) {
      if (nearDoor && !this.game.dead && !this.game.player.vehicle) {
        const h = this.game.gfx.timeOfDay;
        const open = h >= 18 && h < 23;
        (this.game as any).interact?.offer({
          id: 'orchid-conservatory-door', x: DOOR_X, y: GY + 1, z: DOOR_Z, r: 5, priority: 4,
          label: open ? `Enter the conservatory - ${PAY.petty} dollars, 4 orchids in 4 minutes` : 'Orchid Conservatory - opens 18:00',
          act: () => this.startHeist(false),
        });
        this.setHud(open ? 'ORCHID CONSERVATORY - 4 orchids, 4 minutes, bank them unseen' : 'ORCHID CONSERVATORY - opens 18:00');
        if (camDist2 < 40000) { this.blip.x = DOOR_X; this.blip.z = DOOR_Z; this.game.frameBlips.push(this.blip); }
      } else this.setHud('');
      return;
    }
    // Live heist.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endHeist(false, 'Time up - the guards locked the lot'); return; }
    // Wilting: each carried orchid browns on its own timer.
    for (let i = this.carried.length - 1; i >= 0; i--) {
      const c = this.carried[i];
      c.left -= d;
      if (c.left <= 0) {
        this.carried.splice(i, 1); this.wilts++;
        this.rings.handles[c.spot].setColor(0x6a5a4a);
        const lost = takeUpTo(this.game, PAY.petty, 'wilted orchid');
        this.game.hud.toast('ORCHID WILTED', `Browned before banking - ${lost} dollars lost`);
      }
    }
    if (this.carried.length) {
      let worst = this.carried[0].left;
      for (const c of this.carried) if (c.left < worst) worst = c.left;
      const bucket = Math.ceil(worst / 5);
      if (bucket !== this.lastWiltBucket) { this.lastWiltBucket = bucket; this.rings.handles[this.carried[0].spot].setColor(bucket <= 1 ? 0xff4433 : 0xffc833); }
    }
    // Lift offers at available orchid rings.
    if (!this.game.dead && !this.game.player.vehicle) {
      for (let i = 0; i < 4; i++) {
        if (this.lifted[i]) continue;
        const x = CX + SPOTS[i][0], z = CZ + SPOTS[i][1];
        if ((p.x - x) ** 2 + (p.z - z) ** 2 < 9) {
          (this.game as any).interact?.offer({
            id: `orchid-lift-${i}`, x, y: GY + 1, z, r: 3, priority: 5, hold: 1.2,
            label: `Lift orchid ${i + 1} - hold to work, wilts in ${WILT_SECONDS} seconds`,
            act: () => this.lift(i),
          });
        }
      }
      // Bank at the door crate.
      if (this.carried.length && (p.x - DOOR_X) ** 2 + (p.z - BANK_Z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'orchid-bank', x: DOOR_X, y: GY + 1, z: BANK_Z, r: 4, priority: 6, hold: 1,
          label: `Bank ${this.carried.length} orchid${this.carried.length > 1 ? 's' : ''} - hold to work`,
          act: () => this.bankAll(),
        });
      }
    }
    // Blip: next orchid, or the door while carrying.
    if (this.carried.length) { this.blip.x = DOOR_X; this.blip.z = BANK_Z; }
    else { const nxt = this.lifted.findIndex((v) => !v); this.blip.x = CX + SPOTS[nxt < 0 ? 0 : nxt][0]; this.blip.z = CZ + SPOTS[nxt < 0 ? 0 : nxt][1]; }
    if (camDist2 < 40000) this.game.frameBlips.push(this.blip);
    let worst = 0;
    for (const c of this.carried) if (!worst || c.left < worst) worst = c.left;
    worst = Math.ceil(worst);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`ORCHIDS ${this.banked}/4 banked${this.carried.length ? ` - ${this.carried.length} carried, ${worst}s to wilt` : ''} - ${mins}:${String(secs).padStart(2, '0')}${this.spotted ? ' - SPOTTED' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      carried: this.carried.length, banked: this.banked, spotted: this.spotted,
      wilts: this.wilts, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      guards: this.guards.length, heists: this.heists,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const g of this.guards) { this.group.remove(g.model.object); this.group.remove(g.cone); }
    this.guards.length = 0;
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.plants.length = 0; this.flowerMats.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).orchidConservatoryHeist;
  }
}
