/**
 * S3910 - Crown Heights Fountain Duel, reacting-jet rebuild. The rival jet
 * turns toward any splash you make, so a loud splash brings the duel to you
 * and a quiet one buys time. Pavement north of street z = -492 at
 * (440, -480), ground y 0. Entry PAY.petty, 3-minute duel: splash only
 * while the rival jet looks away, a splash inside his cone costs 10 s and
 * raises heat, 6 quiet splashes pay PAY.gig (clean duels clear 25 heat).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 440, CZ = -480;
const NEAR = 300, GOAL = 6, DUR = 180, SPLASH_CD = 1.2;
const SPAN = 4.5; // fountains at CX +/- SPAN; rival jet on the east (+SPAN) fountain
const RIVAL_X = CX + SPAN;
const CONE_HALF = 0.6, CONE_RANGE = 13; // rival sight cone, radians / metres
const CAR_X = 450, CAR_Z = -477;
const _pos = new THREE.Vector3();
const _jm = new THREE.Matrix4();
const _jq = new THREE.Quaternion();
const _je = new THREE.Euler();
const _jv = new THREE.Vector3();
const _js = new THREE.Vector3();

function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownNorthFountainDuel implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private ownTex: THREE.Texture[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
  private glowMat = mats.unique({ color: 0x2a2a22, emissive: 0xffc94d, emissiveIntensity: 1.4, roughness: 0.4 });
  private signMat: THREE.MeshBasicMaterial | null = null;
  private jets: InstBatch | null = null;
  private lastJetH = [-1, -1];
  private lastJetYaw = [-999, -999];
  private lastJetTilt = [-999, -999];
  private lastPedYaw = -999;
  private ring: InstHandle | null = null;
  private peds: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = DUR;
  private feeds = 0; // quiet splashes
  private faults = 0; // splashes inside the rival cone
  private rivalYaw = Math.PI; // scans, then turns toward splashes
  private targetYaw = Math.PI;
  private turnSpeed = 0.35;
  private scanT = 0;
  private splashCd = 0;
  private inCone = false;
  private lastRingColor = -1;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownNorthFountainDuel = this;
    this.group.name = 'crown-north-fountain-duel';
    game.gfx.scene.add(this.group);
    this.buildStanding();
    this.buildJets();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.spawnPeds();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-duel'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fountainduel', name: 'FOUNTAIN DUEL', glyph: 'F', bg: '#1f6fb5',
      rows: () => [
        { t: 'Fountain Duel', s: this.active ? `${this.feeds}/${GOAL} quiet splashes - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 quiet splashes pays ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Duel called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fountain duel entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to duel the fountains`); return; }
    this.active = true;
    this.left = DUR; this.feeds = 0; this.faults = 0; this.splashCd = 0;
    this.rivalYaw = Math.PI; this.targetYaw = Math.PI; this.turnSpeed = 0.35; this.scanT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-fountain-duel', text: `Make ${GOAL} quiet splashes` });
    this.game.hud.toast('FOUNTAIN DUEL LIVE', `Splash only while the rival jet looks away - ${GOAL} quiet splashes pays ${PAY.gig} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private buildStanding() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    const putGlow = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      glow.push(geo.toNonIndexed().translate(x, y, z));
    };
    for (const sx of [-1, 1]) {
      const fx = CX + sx * SPAN;
      put(new THREE.BoxGeometry(3.4, 0.35, 3.4), 0x8d8578, fx, 0.18, CZ); // plinth
      put(new THREE.CylinderGeometry(1.7, 1.85, 0.55, 18), 0xb8b0a0, fx, 0.6, CZ); // basin foot
      put(new THREE.CylinderGeometry(1.75, 1.45, 0.7, 18), 0x2b6e8f, fx, 1.05, CZ); // bowl
      put(new THREE.TorusGeometry(1.7, 0.12, 8, 24), 0xd4a017, fx, 1.38, CZ, Math.PI / 2); // brass rim
      put(new THREE.CylinderGeometry(0.32, 0.45, 1.1, 12), 0x9aa3ad, fx, 1.7, CZ); // pedestal
      put(new THREE.SphereGeometry(0.34, 12, 8), 0xd4a017, fx, 2.35, CZ); // brass orb
      put(new THREE.CylinderGeometry(0.09, 0.13, 0.5, 8), 0xd4a017, fx, 2.6, CZ); // jet nozzle
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        put(new THREE.BoxGeometry(0.14, 0.5, 0.14), 0xd4a017, fx + Math.cos(a) * 1.55, 0.5, CZ + Math.sin(a) * 1.55, 0, 0, Math.cos(a) * 0.18);
      }
      put(new THREE.CircleGeometry(1.5, 20), 0x2f9ec9, fx, 1.32, CZ, -Math.PI / 2);
    }
    put(new THREE.CylinderGeometry(0.22, 0.32, 0.25, 10), 0x6e675c, CX, 0.13, CZ - 3.1);
    put(new THREE.CylinderGeometry(0.09, 0.12, 2.2, 10), 0x8d8578, CX, 1.35, CZ - 3.1);
    put(new THREE.CylinderGeometry(0.2, 0.12, 0.16, 10), 0xd4a017, CX, 2.5, CZ - 3.1);
    putGlow(new THREE.SphereGeometry(0.22, 12, 8), CX, 2.68, CZ - 3.1);
    put(new THREE.CylinderGeometry(0.16, 0.22, 0.3, 10), 0x6e675c, CX - 6.5, 0.15, CZ + 4);
    put(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 10), 0x8d8578, CX - 6.5, 1.7, CZ + 4);
    putGlow(new THREE.SphereGeometry(0.18, 10, 8), CX - 6.5, 3.45, CZ + 4);
    put(new THREE.CylinderGeometry(0.16, 0.22, 0.3, 10), 0x6e675c, CX + 6.5, 0.15, CZ + 4);
    put(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 10), 0x8d8578, CX + 6.5, 1.7, CZ + 4);
    put(new THREE.BoxGeometry(0.9, 0.45, 0.35), 0x3a3f45, CX + 6.5, 3.5, CZ + 4, 0, -Math.PI / 2);
    putGlow(new THREE.BoxGeometry(0.7, 0.3, 0.06), CX + 6.5, 3.5, CZ + 4.2, 0, -Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const bx = CX + 8.2 + i * 0.85, bz = CZ - 1.2 + (i % 2) * 0.7;
      put(new THREE.CylinderGeometry(0.38, 0.38, 0.9, 12), i === 1 ? 0x2b6e8f : 0xb0522f, bx, 0.45, bz);
      put(new THREE.CylinderGeometry(0.4, 0.4, 0.08, 12), 0x8d8578, bx, 0.92, bz);
    }
    for (let i = 0; i < 4; i++) {
      const cx2 = CX + 7 + i * 0.9, cz2 = CZ + 5.2 + (i % 2) * 0.6;
      put(new THREE.BoxGeometry(0.55, 0.08, 0.55), 0xcc5522, cx2, 0.04, cz2);
      put(new THREE.ConeGeometry(0.28, 0.7, 12), 0xff6a22, cx2, 0.43, cz2);
    }
    put(new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x8d8578, CX - 8.5, 1.1, CZ + 0.9);
    put(new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x8d8578, CX - 8.5, 1.1, CZ + 2.1);
    put(new THREE.BoxGeometry(0.18, 1.7, 2.6), 0x2b3a4a, CX - 8.5, 2.2, CZ + 1.5);
    putGlow(new THREE.BoxGeometry(2.4, 0.16, 0.1), CX, 4.4, CZ - 3.6);
    putGlow(new THREE.BoxGeometry(1.5, 0.16, 0.1), CX, 4.15, CZ - 3.6);
    putGlow(new THREE.BoxGeometry(0.16, 0.5, 0.1), CX - 1.1, 4.28, CZ - 3.6);
    putGlow(new THREE.BoxGeometry(0.16, 0.5, 0.1), CX + 1.1, 4.28, CZ - 3.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.hullMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const mergedGlow = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (mergedGlow) {
      this.ownGeos.push(mergedGlow);
      const mesh = new THREE.Mesh(mergedGlow, this.glowMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 160;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#16222e'; ctx.fillRect(0, 0, 256, 160);
      ctx.fillStyle = '#ffd23f'; ctx.textAlign = 'center'; ctx.font = 'bold 38px Rajdhani,sans-serif';
      ctx.fillText('QUIET', 128, 62); ctx.fillText('SPLASH', 128, 112);
      ctx.strokeStyle = '#35a8ff'; ctx.lineWidth = 8; ctx.strokeRect(6, 6, 244, 148);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.ownTex.push(tex);
    this.signMat = mats.uniqueBasic({ map: tex });
    const face = new THREE.PlaneGeometry(2.4, 1.5);
    this.ownGeos.push(face);
    const sign = new THREE.Mesh(face, this.signMat);
    sign.position.set(CX - 8.4, 2.2, CZ + 1.5); sign.rotation.y = Math.PI / 2;
    sign.castShadow = false; sign.userData.noBatch = true;
    this.group.add(sign);
  }

  private buildJets() {
    this.jets = inst.batch('pole', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.17, 1, 0.17) });
    this.jets.setColorAt(0, new THREE.Color(0x7fd4ff));
    this.jets.setColorAt(1, new THREE.Color(0xffd98a));
  }

  private writeJet(i: number, x: number, y: number, z: number, yaw: number, tilt: number, h: number) {
    if (!this.jets) return;
    if (Math.abs(h - this.lastJetH[i]) < 0.005 && Math.abs(yaw - this.lastJetYaw[i]) < 0.005 && Math.abs(tilt - this.lastJetTilt[i]) < 0.005) return;
    this.lastJetH[i] = h; this.lastJetYaw[i] = yaw; this.lastJetTilt[i] = tilt;
    _je.set(tilt, yaw, 0, 'YXZ'); _jq.setFromEuler(_je);
    _jm.compose(_jv.set(x, y, z), _jq, _js.set(1, h, 1));
    this.jets.setMatrixAt(i, _jm);
  }

  private spawnPeds() {
    // Player-side duellist at the start offer, rival duellist by his jet.
    const spots: [number, number, number, boolean][] = [
      [CX, CZ + 3.2, Math.PI, true],
      [RIVAL_X, CZ + 2.6, Math.PI, false],
    ];
    for (const [x, z, yaw, female] of spots) {
      try {
        const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('worker', female, () => 0.71));
        m.object.position.set(x, 0, z);
        m.object.rotation.y = yaw;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* a duelist is dress, not the duel */ }
    }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x2b6e8f);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private playerInCone(): boolean {
    const p = this.game.player.position;
    const dx = p.x - RIVAL_X, dz = p.z - CZ;
    if (dx * dx + dz * dz > CONE_RANGE * CONE_RANGE) return false;
    return Math.abs(angDiff(Math.atan2(dx, dz), this.rivalYaw)) < CONE_HALF;
  }

  /** One splash. Quiet (rival looks away) counts; inside his cone costs 10 s and heat. Either way he turns toward it. */
  private splash() {
    if (!this.active || this.disposed || this.splashCd > 0) return;
    this.splashCd = SPLASH_CD;
    const p = this.game.player.position;
    const bearing = Math.atan2(p.x - RIVAL_X, p.z - CZ);
    if (this.inCone) {
      this.faults++;
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted.addHeat(40); } catch { /* heat optional */ }
      this.targetYaw = bearing; this.turnSpeed = 2.6; // loud: the duel comes to you
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      this.game.hud.toast('CAUGHT IN HIS CONE!', '-10 s and the heat rises. He is turning - get out of his line.');
      if (this.left <= 0) this.end(false, 'The duel window closed');
    } else {
      this.feeds++;
      this.targetYaw = bearing; this.turnSpeed = 1.1; // quiet: he still notices, but slowly
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'quiet fountain splash' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.8, position: _pos.set(RIVAL_X, 1, CZ) });
      this.game.hud.toast(`QUIET SPLASH ${this.feeds}/${GOAL}`, `+${PAY.petty} dollars - move on, his jet is turning`);
      if (this.feeds >= GOAL) this.end(true, `${GOAL} quiet splashes banked`);
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fountain duel banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-fountain-duel', text: 'Fountain Duel banked' });
      if (this.faults === 0) {
        try { this.game.wanted?.addHeat?.(-25); } catch { /* heat optional */ }
        this.game.hud.toast('DUEL BANKED - CLEAN!', `${why} - +${PAY.gig} dollars, 25 heat cleared`);
      } else {
        this.game.hud.toast('DUEL BANKED!', `${why} - +${PAY.gig} dollars`);
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-fountain-duel', text: why });
      this.game.hud.toast('DUEL OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    const pp = this.game.player.position;
    const playerSq = (pp.x - CX) ** 2 + (pp.z - CZ) ** 2;
    let rideSq = Infinity;
    const ride: any = this.game.player.vehicle ?? (this.game as any).flying;
    if (ride) {
      const rp = ride.position ?? ride.mesh?.position ?? ride.root?.position ?? ride.model?.group?.position;
      if (rp) rideSq = (rp.x - CX) ** 2 + (rp.z - CZ) ** 2;
    }
    if (distSq > NEAR * NEAR && playerSq > 3600 && rideSq > 3600) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const lampGlow = 1.15 + Math.sin(t * 2.2) * 0.6;
    if (Math.abs(this.glowMat.emissiveIntensity - lampGlow) > 0.02) this.glowMat.emissiveIntensity = lampGlow;
    this.writeJet(0, CX - SPAN, 2.85, CZ, 0, 0, this.active ? 2.6 + Math.sin(t * 3.1) * 0.35 : 1.8 + Math.sin(t * 1.4) * 0.2);
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The duel window closed'); return; }
      if (this.splashCd > 0) this.splashCd = Math.max(0, this.splashCd - d);
      this.scanT -= d;
      if (this.scanT <= 0) { this.scanT = 2.5 + (this.feeds % 3); this.targetYaw = Math.PI + (this.feeds % 2 === 0 ? -1.9 : 1.9); this.turnSpeed = 0.4; }
      const p0 = this.game.player.position;
      const nearRival = (p0.x - RIVAL_X) ** 2 + (p0.z - CZ) ** 2 < 81;
      if (nearRival) { this.targetYaw = Math.atan2(p0.x - RIVAL_X, p0.z - CZ); this.turnSpeed = Math.max(this.turnSpeed, 0.9); }
      this.inCone = this.playerInCone();
    } else {
      this.rivalYaw = Math.PI + Math.sin(t * 0.35) * 1.1; // idle scan, like a fountain watching the pavement
      this.targetYaw = this.rivalYaw; this.inCone = false;
    }
    const off = angDiff(this.targetYaw, this.rivalYaw);
    if (Math.abs(off) > 0.001) {
      const step = Math.max(-this.turnSpeed * d, Math.min(this.turnSpeed * d, off));
      this.rivalYaw += step;
      if (this.active && Math.abs(off) < 0.1) this.turnSpeed = 0.4; // arrived: ease back to a scan
    }
    this.writeJet(1, RIVAL_X, 2.85, CZ, this.rivalYaw, this.active ? 0.42 : 0.18, this.active ? 2.4 + Math.sin(t * 4.3) * 0.3 : 1.6);
    const ringColor = this.active ? (this.inCone ? 0xff4433 : 0x3cdc5a) : 0xffd23f;
    if (ringColor !== this.lastRingColor) { this.lastRingColor = ringColor; this.ring?.setColor(ringColor); }
    if (distSq < 120 * 120) {
      for (const ped of this.peds) ped.update(dt);
      if (this.peds[1] && Math.abs(this.rivalYaw - this.lastPedYaw) > 0.005) { this.lastPedYaw = this.rivalYaw; this.peds[1].object.rotation.y = this.rivalYaw; }
    }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.setHud(this.active ? `FOUNTAIN DUEL ${this.feeds}/${GOAL} - ${Math.ceil(this.left)}s` : ''); return; }
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - (CZ + 3.2)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-north-fountain-duel-start', x: CX, y: 1.2, z: CZ + 3.2, r: 6, priority: 4,
          label: `Start the fountain duel - ${PAY.petty} dollars, ${GOAL} quiet splashes pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('FOUNTAIN DUEL - tap the prompt to start');
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (this.splashCd <= 0 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'crown-north-fountain-duel-splash', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
        label: this.inCone ? `Splash - HE IS WATCHING (-10 s!)` : `Splash - quiet, he looks away ${this.feeds + 1}/${GOAL}`,
        act: () => this.splash(),
      });
    }
    this.setHud(`FOUNTAIN DUEL ${this.feeds}/${GOAL} - ${Math.ceil(this.left)}s - ${this.inCone ? 'RIVAL ON YOU!' : 'he looks away'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, quiet: this.feeds, faults: this.faults, left: Math.ceil(this.left), rivalYaw: Number(this.rivalYaw.toFixed(2)), inCone: this.inCone, peds: this.peds.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    for (const ped of this.peds) this.group.remove(ped.object);
    this.peds.length = 0;
    this.ring?.remove(); this.ring = null;
    this.jets?.dispose(); this.jets = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    for (const t of this.ownTex) t.dispose();
    this.glowMat.dispose();
    if (this.signMat) { this.signMat.dispose(); this.signMat = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthFountainDuel;
  }
}
