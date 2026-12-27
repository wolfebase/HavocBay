import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { takeUpTo, pay } from '../core/Wallet';

/**
 * Bill Fight Duel - a rope bill-ring on the east strip at (-517, 262).
 * The bill is the pot: every punch you land grows the pot by PAY.petty.
 * Walk away early and bank the small pot, stay for 4 hits and take PAY.gig,
 * take 3 hits and you pay PAY.petty and gain 20 heat. Punches are tap offers.
 */
const CX = -517, CZ = 262;
const RX = -512, RZ = 262;          // ring centre
const RING_R = 3;                   // rope ring radius (rest marker <= 3 m)
const ARENA_R = 2.4;                // rival stays inside the ropes
const HOME_X = -512, HOME_Z = 258;
const DURATION = 180;
const HITS_TO_WIN = 4;
const HITS_TO_LOSE = 3;
const PUNCH_RANGE = 2.2;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function bar(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number): THREE.BufferGeometry {
  const len = Math.hypot(x2 - x1, y2 - y1, z2 - z1) || 0.001;
  const g = new THREE.CylinderGeometry(r, r, len, 7).toNonIndexed();
  _q.setFromUnitVectors(_up, _v.set(x2 - x1, y2 - y1, z2 - z1).normalize());
  g.applyQuaternion(_q);
  g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(g, hex);
}

export class BillFightDuel implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings: InstBatch;
  private rival: CharacterModel;
  private billMat: THREE.MeshStandardMaterial;
  private lampMat: THREE.MeshBasicMaterial;
  private billTex: THREE.CanvasTexture;
  private billCv: HTMLCanvasElement;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPotShown = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 8 };

  private running = false;
  private left = DURATION;
  private landed = 0;
  private taken = 0;
  private pot = 0;
  private punchCd = 0;
  private rx = HOME_X;
  private rz = HOME_Z;
  private yaw = Math.PI;
  private attackCd = 1.5;
  private hitCheck = -1;
  private punchFlash = 0;
  private strafeDir = 1;
  private strafeT = 1.5;
  private animCd = 0;
  private breathe = 0;

  constructor(private game: Game) {
    (game as any).billFightDuel = this;
    this.group.name = 'bill-fight-duel';
    this.game.gfx.scene.add(this.group);
    this.billCv = document.createElement('canvas');
    this.billCv.width = 512; this.billCv.height = 256;
    this.billTex = new THREE.CanvasTexture(this.billCv);
    this.billTex.colorSpace = THREE.SRGBColorSpace;
    this.billMat = mats.unique({ color: 0xffffff, roughness: 0.55, emissive: 0xffffff, emissiveIntensity: 0.4 });
    this.billMat.map = this.billTex;
    this.billMat.emissiveMap = this.billTex;
    this.billMat.needsUpdate = true;
    this.lampMat = mats.uniqueBasic({ color: 0xffd98a });
    this.build();
    this.drawBill();
    this.rings = inst.batch('ring', 3, { owner: this.group });
    this.ringSet(0, RX, RZ, RING_R, 0xffb020);           // the one rest ring, <= 3 m
    this.ringSet(1, HOME_X, HOME_Z, 1.1, 0xff5555);
    this.rings.handles[1].setVisible(false);
    this.rings.handles[2].setVisible(false);
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.37));
    this.rival.object.position.set(HOME_X, 0, HOME_Z);
    this.rival.object.rotation.y = this.yaw;
    this.rival.whenReady.then(() => { if (!this.disposed) this.rival.play('idle', 0); }).catch(() => {});
    this.group.add(this.rival.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  busy(): boolean { return this.running; }

  private build() {
    // Six PropKit props: sign, stall, lamp, crates, cones, floodlight.
    props.add(this.group, 'sign', { x: -519, z: 266.5, rotY: Math.PI / 2, text: 'BILL', color: 0xb8862a });
    props.add(this.group, 'stall', { x: -520.5, z: 262, rotY: Math.PI / 2, text: 'BILL FIGHT\nPOT GROWS', color: 0x9a3a24 });
    props.add(this.group, 'lamp', { x: -508.5, z: 269 });
    props.add(this.group, 'crates', { x: -508.5, z: 255.5, rotY: 0.4, color: 0xb07a3a });
    props.add(this.group, 'cones', { x: -506.5, z: 266, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: -520, z: 268, rotY: Math.PI / 2 });

    // Rope ring: four weathered posts + ropes at two heights, one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const posts: [number, number][] = [];
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      posts.push([RX + Math.cos(a) * RING_R, RZ + Math.sin(a) * RING_R]);
    }
    for (const [x, z] of posts) {
      const g = new THREE.CylinderGeometry(0.07, 0.09, 1.6, 7).toNonIndexed();
      g.translate(x, 0.8, z);
      parts.push(tint(g, 0x6b4a2e));
      const cap = new THREE.SphereGeometry(0.1, 8, 5).toNonIndexed();
      cap.translate(x, 1.62, z);
      parts.push(tint(cap, 0x8a6a3a));
    }
    for (let i = 0; i < 4; i++) {
      const [x1, z1] = posts[i], [x2, z2] = posts[(i + 1) % 4];
      parts.push(bar(x1, 1.35, z1, x2, 1.35, z2, 0.035, 0xc8b088));
      parts.push(bar(x1, 0.85, z1, x2, 0.85, z2, 0.035, 0xa89060));
    }
    this.addMerged(parts);

    // Brass bill board facing the show spot (east, +x), lamp on top.
    const bx = RX - 3.6, bz = RZ;
    const frame: THREE.BufferGeometry[] = [];
    const leg = new THREE.BoxGeometry(0.14, 2.4, 0.14).toNonIndexed();
    leg.translate(bx - 0.9, 1.2, bz - 0.55); frame.push(tint(leg.clone(), 0x8a6a2a));
    const leg2 = new THREE.BoxGeometry(0.14, 2.4, 0.14).toNonIndexed();
    leg2.translate(bx - 0.9, 1.2, bz + 0.55); frame.push(tint(leg2, 0x8a6a2a));
    const rail = new THREE.BoxGeometry(0.1, 0.12, 1.5).toNonIndexed();
    rail.translate(bx - 0.9, 2.38, bz); frame.push(tint(rail, 0x9a7a30));
    const face = new THREE.BoxGeometry(0.08, 1.15, 2.3).toNonIndexed();
    face.translate(bx - 0.9, 1.75, bz); frame.push(tint(face, 0x5a3d14));
    this.addMerged(frame);
    const faceGeo = new THREE.PlaneGeometry(2.14, 1.0);
    this.myGeos.push(faceGeo);
    const faceMesh = new THREE.Mesh(faceGeo, this.billMat);
    faceMesh.position.set(bx - 0.84, 1.75, bz);
    faceMesh.rotation.y = Math.PI / 2;
    faceMesh.castShadow = false;
    faceMesh.matrixAutoUpdate = false;
    faceMesh.updateMatrix();
    this.group.add(faceMesh);
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(bx - 0.9, 2.58, bz);
    lamp.castShadow = false;
    lamp.matrixAutoUpdate = false;
    lamp.updateMatrix();
    this.group.add(lamp);
  }

  private addMerged(parts: THREE.BufferGeometry[]) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private ringSet(i: number, x: number, z: number, scale: number, color: number) {
    _m.makeTranslation(x, 0.05, z);
    this.rings.setMatrixAt(i, _m);
    _c.setHex(color);
    this.rings.setColorAt(i, _c);
  }

  private drawBill() {
    if (this.lastPotShown === this.pot) return;
    this.lastPotShown = this.pot;
    const c = this.billCv.getContext('2d');
    if (!c) return;
    c.fillStyle = '#1a1206'; c.fillRect(0, 0, 512, 256);
    c.strokeStyle = '#d8a63a'; c.lineWidth = 8; c.strokeRect(10, 10, 492, 236);
    c.fillStyle = '#ffd23f'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = '700 54px Rajdhani, sans-serif';
    c.fillText('BILL POT', 256, 66);
    c.font = '700 96px Rajdhani, sans-serif';
    c.fillText(`${this.pot}`, 256, 164);
    this.billTex.needsUpdate = true;
  }

  start() {
    if (this.disposed || this.running) return;
    this.landed = 0; this.taken = 0; this.pot = 0;
    this.left = DURATION; this.punchCd = 0; this.attackCd = 1.5;
    this.hitCheck = -1; this.punchFlash = 0;
    this.rx = HOME_X; this.rz = HOME_Z;
    this.lastPotShown = -1;
    this.running = true;
    this.rival.object.position.set(this.rx, 0, this.rz);
    this.drawBill();
    this.game.hud.toast('BILL FIGHT', 'Land 4 punches for the gig - walk away to bank the pot');
    this.game.bus.emit('mission', { kind: 'start', id: 'bill-fight-duel', text: 'Bill Fight Duel' });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.hitCheck = -1;
    this.rx = HOME_X; this.rz = HOME_Z;
    this.rival.object.position.set(this.rx, 0, this.rz);
    this.rival.object.rotation.y = Math.PI;
    this.rival.play('idle', 0.1);
    this.rings.handles[1].setVisible(false);
    this.rings.handles[2].setVisible(false);
    this.setHud('');
  }

  private walkAway() {
    if (!this.running) return;
    if (this.pot > 0) {
      pay(this.game, this.pot, 'bill fight - walked away');
      this.game.hud.toast('WALKED AWAY', `Banked ${this.pot} dollars`);
    } else {
      this.game.hud.toast('WALKED AWAY', 'No pot yet - punch first');
    }
    this.pot = 0;
    this.lastPotShown = -1;
    this.drawBill();
    this.stop();
  }

  private endWin() {
    pay(this.game, PAY.gig, 'bill fight won');
    this.game.hud.toast('BILL FIGHT WON', `+${PAY.gig} dollars - the rival settles the big bill`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'bill-fight-duel' });
    this.rival.play('hit', 0.05);
    this.pot = 0; this.lastPotShown = -1; this.drawBill();
    this.stop();
  }

  private endLose() {
    const owed = takeUpTo(this.game, PAY.petty, 'bill fight lost');
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.hud.toast('KNOCKED OUT', `Paid ${owed} dollars and 20 heat`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'bill-fight-duel' });
    this.pot = 0; this.lastPotShown = -1; this.drawBill();
    this.stop();
  }

  private tryPunch() {
    if (!this.running || this.punchCd > 0) return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    const dx = this.rx - p.position.x, dz = this.rz - p.position.z;
    this.punchCd = 0.45;
    p.notifyPunch();
    if (dx * dx + dz * dz <= PUNCH_RANGE * PUNCH_RANGE) {
      this.landed++;
      this.pot += PAY.petty;
      this.punchFlash = 0.35;
      this.rival.play('hit', 0.05);
      this.game.hud.toast('LANDED', `Pot ${this.pot} dollars - ${this.landed}/${HITS_TO_WIN} punches`);
      try { (this.game as any).pedestrians?.scare?.(p.position, 12); } catch { /* crowd optional */ }
      this.drawBill();
      if (this.landed >= HITS_TO_WIN) this.endWin();
    }
  }

  private playerHit() {
    this.taken++;
    this.game.player.notifyHit();
    this.game.hud.toast('YOU GOT HIT', `Anger up - ${this.taken}/${HITS_TO_LOSE} hits taken`);
    if (this.taken >= HITS_TO_LOSE) this.endLose();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    // The board lamp breathes, always - the one moving thing at rest.
    this.breathe += d;
    this.lampMat.color.setScalar(0.75 + Math.sin(this.breathe * 2.4) * 0.25);
    this.billMat.emissiveIntensity = 0.32 + Math.sin(this.breathe * 2.4) * 0.12;
    this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;
    if (!this.running) {
      if (onFoot && (p.position.x - RX) ** 2 + (p.position.z - RZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'bill-fight-start', x: RX, y: 1, z: RZ, r: 5, priority: 4,
          label: `Bill Fight - land 4 punches, bank the pot`,
          act: () => this.start(),
        });
      }
      if (dx * dx + dz * dz < 120 * 120) {
        const want = Math.atan2(p.position.x - this.rx, p.position.z - this.rz);
        this.yaw += Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw)) * Math.min(1, d * 3);
        this.rival.object.rotation.y = this.yaw;
        this.animCd -= d;
        if (this.animCd <= 0) { this.animCd = 2; this.rival.locomote(0); }
        this.rival.update(d);
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', this.pot > 0 ? `Banked ${this.pot} dollars` : 'Time up');
      if (this.pot > 0) pay(this.game, this.pot, 'bill fight - time up');
      this.pot = 0; this.lastPotShown = -1; this.drawBill();
      this.stop();
      return;
    }
    if (p.vehicle) { this.walkAway(); return; }
    this.punchCd = Math.max(0, this.punchCd - d);
    if (this.game.input.down('KeyE')) this.tryPunch();
    if (onFoot && (this.rx - p.position.x) ** 2 + (this.rz - p.position.z) ** 2 < 7.3) {
      (this.game as any).interact?.offer({
        id: 'bill-fight-punch', x: this.rx, y: 1, z: this.rz, r: 2.4, priority: 9,
        label: `Punch - pot ${this.pot} dollars`, act: () => this.tryPunch(),
      });
    }
    (this.game as any).interact?.offer({
      id: 'bill-fight-walk', x: p.position.x, y: 1, z: p.position.z, r: 3, priority: 8,
      label: `Walk away - bank ${this.pot} dollars`, act: () => this.walkAway(),
    });
    this.stepRival(d);
    this.setHud(`POT ${this.pot} - ${this.landed}/${HITS_TO_WIN} hits - took ${this.taken}/${HITS_TO_LOSE} - ${Math.ceil(this.left)}s`);
    if (dx * dx + dz * dz < 120 * 120) this.rival.update(d);
  }

  private stepRival(d: number) {
    const p = this.game.player.position;
    const dx = p.x - this.rx, dz = p.z - this.rz;
    const dist = Math.hypot(dx, dz) || 0.001;
    const anger = this.taken;
    this.strafeT -= d;
    if (this.strafeT <= 0) { this.strafeT = 1.1 + Math.random() * 1.1; this.strafeDir = Math.random() < 0.5 ? -1 : 1; }
    let mx = 0, mz = 0;
    if (dist > 2.5) { mx = dx / dist; mz = dz / dist; }
    else if (dist < 1.6) { mx = -dx / dist; mz = -dz / dist; }
    mx += (-dz / dist) * this.strafeDir * 0.7;
    mz += (dx / dist) * this.strafeDir * 0.7;
    const len = Math.hypot(mx, mz) || 1;
    const speed = 3.1 + anger * 0.9;
    this.rx += (mx / len) * speed * d;
    this.rz += (mz / len) * speed * d;
    const ox = this.rx - RX, oz = this.rz - RZ;
    const rr = Math.hypot(ox, oz);
    if (rr > ARENA_R) { this.rx = RX + (ox / rr) * ARENA_R; this.rz = RZ + (oz / rr) * ARENA_R; }
    this.rival.object.position.set(this.rx, 0, this.rz);
    const want = Math.atan2(dx, dz);
    this.yaw += Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw)) * Math.min(1, d * 8);
    this.rival.object.rotation.y = this.yaw;
    this.rival.locomote(speed);
    if (this.hitCheck >= 0) {
      this.hitCheck -= d;
      if (this.hitCheck < 0 && dist < 2.4) this.playerHit();
    } else {
      this.attackCd -= d;
      if (this.attackCd <= 0 && dist < 2.1) {
        this.attackCd = Math.max(0.8, 1.7 - anger * 0.3);
        this.hitCheck = 0.28;
        this.rival.play('punch', 0.05);
      }
    }
    this.ringSet(1, this.rx, this.rz, 1.1, this.taken > 0 ? 0xff2222 : 0xff5555);
    this.rings.handles[1].setVisible(true);
    if (this.punchFlash > 0) {
      this.punchFlash -= d;
      this.ringSet(2, this.rx, this.rz, 1.6 + (0.35 - Math.max(0, this.punchFlash)) * 4, 0xffd23f);
      this.rings.handles[2].setVisible(true);
    } else this.rings.handles[2].setVisible(false);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, pot: this.pot, landed: this.landed, taken: this.taken, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.billTex.dispose();
    this.billMat.dispose();
    this.lampMat.dispose();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).billFightDuel;
  }
}
