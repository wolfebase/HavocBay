import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -63, CZ = 59;
const SAFE_X = CX, SAFE_Z = CZ - 8;
const NEAR = 300;
const HEIST_TIME = 240;
const BARK_EVERY = 20;
const SPOT_DIST = 3;

export class DinerSafeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private openDoor = false;
  private digits = [0, 0, 0];
  private locked = [false, false, false];
  private slot = 0;
  private dial = 0;
  private turns = 0;
  private barks = 0;
  private timeLeft = HEIST_TIME;
  private barkIn = BARK_EVERY;
  private spotCd = 0;
  private hzAcc = 0;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private dialPivot: THREE.Group | null = null;
  private doorPivot: THREE.Group | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private ringMat: THREE.MeshBasicMaterial | null = null;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: SAFE_X, z: SAFE_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBarkSlot = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private wins = 0;

  private static WAYPOINTS: readonly (readonly [number, number])[] = [
    [CX - 7, CZ - 4.5], [CX + 7, CZ - 4.5], [CX + 7, CZ - 12.5], [CX - 7, CZ - 12.5],
  ];

  constructor(private game: Game) {
    (game as any).dinerSafeHeist = this;
    this.group.name = 'diner-safe-heist';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-diner-safe') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    this.buildDiner();
    this.buildSafe();
    this.buildGuard();
    this.ring = inst.add('ring', { x: SAFE_X, y: 0.06, z: SAFE_Z + 1.2, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Busted - the safe stayed shut'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  private buildDiner() {
    const FZ = CZ - 0.2, BZ = CZ - 12.5; // front / back walls (same footprint as before)
    const cream: THREE.BufferGeometry[] = [];
    this.box(cream, 20, 0.3, 12, CX, -0.15, CZ - 4.5); // floor pad
    this.box(cream, 20, 5.5, 0.6, CX, 2.75, BZ);
    this.box(cream, 0.6, 5.5, 12, CX - 9.7, 2.75, CZ - 4.5);
    this.box(cream, 0.6, 5.5, 12, CX + 9.7, 2.75, CZ - 4.5);
    this.box(cream, 8.5, 5.5, 0.6, CX - 5.45, 2.75, FZ); // front, left of the door gap
    this.box(cream, 8.5, 5.5, 0.6, CX + 5.45, 2.75, FZ); // front, right of the door gap
    this.box(cream, 12.4, 1.8, 0.9, CX, 0.9, CZ - 10.3); // counter along the back wall
    this.box(cream, 12.4, 0.15, 1.1, CX, 1.88, CZ - 10.3); // counter top
    this.mergedMesh(cream, mats.std({ color: 0xefe4cc, roughness: 0.6 }));
    const red: THREE.BufferGeometry[] = [];
    this.box(red, 20.8, 0.4, 12.8, CX, 5.7, CZ - 4.5); // roof
    this.box(red, 20, 1.3, 0.4, CX, 4.9, BZ - 0.1); // upper bands
    this.box(red, 0.4, 1.3, 12, CX - 9.7, 4.9, CZ - 4.5);
    this.box(red, 0.4, 1.3, 12, CX + 9.7, 4.9, CZ - 4.5);
    this.box(red, 8.5, 1.3, 0.4, CX - 5.45, 4.9, FZ + 0.1);
    this.box(red, 8.5, 1.3, 0.4, CX + 5.45, 4.9, FZ + 0.1);
    this.box(red, 20, 0.35, 0.4, CX, 0.18, BZ - 0.1); // lower trim
    this.box(red, 0.4, 0.35, 12, CX - 9.7, 0.18, CZ - 4.5);
    this.box(red, 0.4, 0.35, 12, CX + 9.7, 0.18, CZ - 4.5);
    this.box(red, 8.5, 0.35, 0.4, CX - 5.45, 0.18, FZ + 0.1);
    this.box(red, 8.5, 0.35, 0.4, CX + 5.45, 0.18, FZ + 0.1);
    this.box(red, 20.6, 0.35, 2.4, CX, 4.35, FZ + 1.0); // front awning
    this.box(red, 0.5, 3.4, 0.5, CX - 8.5, 1.7, FZ); // canopy posts
    this.box(red, 0.5, 3.4, 0.5, CX + 8.5, 1.7, FZ);
    this.box(red, 0.28, 3.3, 0.28, CX - 1.25, 1.65, FZ); // door frame
    this.box(red, 0.28, 3.3, 0.28, CX + 1.25, 1.65, FZ);
    this.box(red, 2.8, 0.3, 0.3, CX, 3.35, FZ);
    this.box(red, 3.4, 0.18, 1.1, CX, 0.09, FZ + 0.7); // entrance step
    this.box(red, 2.6, 0.18, 0.7, CX, 0.18, FZ + 0.35);
    for (const dx of [-6, -2, 2, 6]) { // window frames on the back row
      this.box(red, 2.8, 0.18, 0.3, CX + dx, 3.55, BZ + 0.35);
      this.box(red, 2.8, 0.18, 0.3, CX + dx, 1.05, BZ + 0.35);
      this.box(red, 0.18, 2.7, 0.3, CX + dx - 1.3, 2.3, BZ + 0.35);
      this.box(red, 0.18, 2.7, 0.3, CX + dx + 1.3, 2.3, BZ + 0.35);
    }
    for (const dx of [-5.45, 5.45]) { // window frames on the front segments
      this.box(red, 2.8, 0.18, 0.3, CX + dx, 3.55, FZ - 0.35);
      this.box(red, 2.8, 0.18, 0.3, CX + dx, 1.05, FZ - 0.35);
      this.box(red, 0.18, 2.7, 0.3, CX + dx - 1.3, 2.3, FZ - 0.35);
      this.box(red, 0.18, 2.7, 0.3, CX + dx + 1.3, 2.3, FZ - 0.35);
    }
    this.mergedMesh(red, mats.std({ color: 0x7a1f1f, roughness: 0.45, metalness: 0.25 }));
    // Rounded enamel corner piers.
    const piers: THREE.BufferGeometry[] = [];
    for (const dx of [-9.7, 9.7]) for (const dz of [-12.5, -0.2]) {
      const c = new THREE.CylinderGeometry(0.55, 0.55, 5.5, 12);
      c.translate(CX + dx, 2.75, CZ + dz);
      piers.push(c.toNonIndexed());
    }
    this.mergedMesh(piers, mats.std({ color: 0x7a1f1f, roughness: 0.45, metalness: 0.25 }));
    // Warm window panes, both faces of each row.
    const warm: THREE.BufferGeometry[] = [];
    for (const dx of [-6, -2, 2, 6]) this.box(warm, 2.5, 2.4, 0.12, CX + dx, 2.3, BZ + 0.36);
    for (const dx of [-5.45, 5.45]) this.box(warm, 2.5, 2.4, 0.12, CX + dx, 2.3, FZ - 0.36);
    this.mergedMesh(warm, mats.basic({ color: 0xffc27a }));
    // Stools, tables and a jukebox inside (clear of the guard patrol lines).
    const steel: THREE.BufferGeometry[] = [];
    for (const dx of [-4.5, -1.5, 1.5, 4.5]) {
      const s = new THREE.CylinderGeometry(0.35, 0.35, 0.12, 12); s.translate(CX + dx, 0.72, CZ - 8.6); steel.push(s.toNonIndexed());
      const leg = new THREE.CylinderGeometry(0.05, 0.05, 0.7, 8); leg.translate(CX + dx, 0.35, CZ - 8.6); steel.push(leg.toNonIndexed());
    }
    for (const dx of [-5, 5]) {
      const top = new THREE.CylinderGeometry(0.8, 0.8, 0.08, 14); top.translate(CX + dx, 0.78, CZ - 6); steel.push(top.toNonIndexed());
      const leg = new THREE.CylinderGeometry(0.06, 0.06, 0.78, 8); leg.translate(CX + dx, 0.39, CZ - 6); steel.push(leg.toNonIndexed());
    }
    this.mergedMesh(steel, mats.std({ color: 0x9aa3ad, roughness: 0.4, metalness: 0.7 }));
    const juke: THREE.BufferGeometry[] = [];
    this.box(juke, 1.6, 2.6, 0.9, CX + 8.3, 1.3, CZ - 10.8);
    this.box(juke, 1.2, 1.2, 0.12, CX + 8.3, 1.9, CZ - 10.33);
    this.mergedMesh(juke, mats.std({ color: 0x7a1f1f, roughness: 0.4, metalness: 0.3 }));
    // Ajar enamel door, hinged on the west frame post.
    const doorGeo = new THREE.BoxGeometry(1.2, 2.9, 0.1);
    this.myGeos.push(doorGeo);
    const doorPivot = new THREE.Group();
    doorPivot.position.set(CX - 1.25, 0, FZ);
    doorPivot.rotation.y = 0.65;
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x7a1f1f, roughness: 0.45, metalness: 0.25 }));
    door.position.set(0.6, 1.45, 0);
    doorPivot.add(door);
    this.group.add(doorPivot);

    const signGeo = new THREE.BoxGeometry(7, 1.3, 0.3);
    this.myGeos.push(signGeo);
    this.signMat = mats.uniqueBasic({ color: 0xff5a3c });
    this.myMats.push(this.signMat);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 4.1, CZ - 0.3);
    sign.matrixAutoUpdate = false;
    sign.updateMatrix();
    this.group.add(sign);
    this.ringMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.4, depthWrite: false });
    this.myMats.push(this.ringMat);
    const ringGeo = new THREE.CircleGeometry(1.6, 24);
    ringGeo.rotateX(-Math.PI / 2);
    this.myGeos.push(ringGeo);
    const ringMesh = new THREE.Mesh(ringGeo, this.ringMat);
    ringMesh.position.set(SAFE_X, 0.08, SAFE_Z + 1.2);
    ringMesh.matrixAutoUpdate = false;
    ringMesh.updateMatrix();
    this.group.add(ringMesh);
  }

  private buildSafe() {
    const bodyGeo = new THREE.BoxGeometry(2.6, 2.2, 1.4);
    this.myGeos.push(bodyGeo);
    const body = new THREE.Mesh(bodyGeo, mats.std({ color: 0x3d454d, roughness: 0.35, metalness: 0.85 }));
    body.position.set(SAFE_X, 1.1, SAFE_Z);
    body.castShadow = false;
    body.userData.noBatch = true;
    this.group.add(body);
    const doorGeo = new THREE.BoxGeometry(2.1, 1.8, 0.22);
    this.myGeos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x22292f, roughness: 0.3, metalness: 0.9 }));
    door.position.set(1.05, 0, 0);
    door.castShadow = false;
    this.doorPivot = new THREE.Group();
    this.doorPivot.position.set(SAFE_X - 1.05, 1.1, SAFE_Z + 0.72);
    this.doorPivot.userData.noBatch = true;
    this.doorPivot.add(door);
    this.group.add(this.doorPivot);
    const dialGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.18, 16);
    dialGeo.rotateX(Math.PI / 2);
    this.myGeos.push(dialGeo);
    const dial = new THREE.Mesh(dialGeo, mats.std({ color: 0xc9a227, roughness: 0.3, metalness: 0.8 }));
    dial.castShadow = false;
    this.dialPivot = new THREE.Group();
    this.dialPivot.position.set(SAFE_X - 0.7, 1.45, SAFE_Z + 0.92);
    this.dialPivot.add(dial);
    this.dialPivot.userData.noBatch = true;
    this.group.add(this.dialPivot);
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.37));
    const wp = DinerSafeHeist.WAYPOINTS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  start() {
    if (this.active || !this.open() || this.game.player.vehicle) return;
    this.active = true;
    this.openDoor = false;
    this.digits = [0, 1, 2].map(() => Math.floor(Math.random() * 10));
    this.locked = [false, false, false];
    this.slot = 0;
    this.dial = 0;
    this.turns = 0;
    this.barks = 0;
    this.timeLeft = HEIST_TIME;
    this.barkIn = BARK_EVERY;
    this.spotCd = 0;
    this.lastBarkSlot = -1;
    if (this.doorPivot) this.doorPivot.rotation.y = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'diner-safe-heist', text: 'Turn the dial to the shown digits - barks change a digit' });
    this.game.hud.toast('DINER SAFE HEIST', `Combo ${this.digits.join(' ')} - hold the dial to turn`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() {
    if (this.active) this.fail('Heist cancelled');
  }

  private turnDial() {
    if (!this.active) return;
    this.dial = (this.dial + 1) % 10;
    this.turns++;
    if (this.dialPivot) this.dialPivot.rotation.z -= 0.35;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45 });
    if (this.dial === this.digits[this.slot]) {
      this.locked[this.slot] = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'diner safe digit' });
      this.game.hud.toast(`DIGIT ${this.slot + 1} LOCKED`, `+${PAY.petty} dollars - dial shows ${this.digits.join(' ')}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      this.slot++;
      this.dial = 0;
      if (this.slot >= 3) this.finish(true);
    }
  }

  private bark() {
    this.barks++;
    let pick = Math.floor(Math.random() * 3);
    if (pick === this.lastBarkSlot) pick = (pick + 1) % 3;
    this.lastBarkSlot = pick;
    let nd = Math.floor(Math.random() * 10);
    if (nd === this.digits[pick]) nd = (nd + 1) % 10;
    this.digits[pick] = nd;
    this.locked[pick] = false;
    if (this.slot > pick) {
      this.slot = pick;
      this.dial = 0;
    }
    this.barkIn = BARK_EVERY;
    this.game.hud.toast(`GUARD BARKS - DIGIT ${pick + 1} CHANGED`, `Combo is now ${this.digits.join(' ')} - re-enter digit ${pick + 1}`);
    this.game.bus.emit('bark', { text: 'Hey! What are you doing in there?', position: this.guard?.object.position ?? new THREE.Vector3(SAFE_X, 1, SAFE_Z) });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.6, position: this.guard?.object.position });
    if (this.guard) this.guard.play('idle', 0.1);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.openDoor = true;
      if (this.doorPivot) this.doorPivot.rotation.y = -Math.PI * 0.72;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'diner safe heist' });
      this.game.wanted?.addHeat(-100);
      this.game.bus.emit('mission', { kind: 'pass', id: 'diner-safe-heist' });
      this.game.hud.toast('SAFE OPEN', `+${PAY.heist} dollars - one star cleared`);
      this.wins++;
      try { localStorage.setItem('havocbay-diner-safe', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'diner-safe-heist' });
    }
  }

  private fail(why: string) {
    this.finish(false);
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const wp = DinerSafeHeist.WAYPOINTS[this.guardWp];
    const dx = wp[0] - g.object.position.x, dz = wp[1] - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % DinerSafeHeist.WAYPOINTS.length;
      g.play('idle', 0.2);
      return;
    }
    const speed = this.active ? 2.8 : 1.5;
    g.object.position.x += (dx / dist) * speed * dt;
    g.object.position.z += (dz / dist) * speed * dt;
    g.object.rotation.y = Math.atan2(dx, dz);
    g.play('walk', 0.15);
    g.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120 * 120;
    if (playerNear) this.updateGuard(dt);
    if (this.signMat) this.signMat.color.setHSL(0.02 + Math.sin(this.game.time * 2) * 0.01, 0.9, 0.55);
    if (this.ringMat) this.ringMat.opacity = this.active ? 0.35 + Math.sin(this.game.time * 5) * 0.2 : 0.25;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.fail('Out of time - the guard locked the diner down'); return; }
      this.hzAcc += dt;
      if (this.hzAcc >= 1) {
        this.hzAcc = 0;
        this.barkIn--;
        if (this.barkIn <= 0) this.bark();
        if (this.spotCd <= 0 && this.guard) {
          const gd = Math.hypot(p.x - this.guard.object.position.x, p.z - this.guard.object.position.z);
          if (gd < SPOT_DIST) {
            this.spotCd = 6;
            this.game.wanted?.addHeat(50);
            this.game.hud.toast('GUARD SPOTTED YOU', '+50 heat - keep 3 m clear');
          }
        }
      }
      const lockedTxt = this.digits.map((d, i) => `${this.locked[i] ? d : '?'}`).join(' ');
      this.setHud(`SAFE ${lockedTxt} - slot ${Math.min(3, this.slot + 1)}/3 dial ${this.dial} need ${this.slot < 3 ? this.digits[this.slot] : '-'} - bark in ${Math.max(0, this.barkIn)}s - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
      this.game.frameBlips.push(this.blip);
      if (this.ring) { this.ring.setVisible(true); this.ring.setColor(this.locked[this.slot] ? 0x3cdc5a : 0xffd23f); }
      if (onFoot && interact && (p.x - SAFE_X) ** 2 + (p.z - SAFE_Z) ** 2 < 16) {
        interact.offer({
          id: 'diner-safe-dial', x: SAFE_X, y: 1, z: SAFE_Z + 1, r: 4, priority: 6, hold: 0.5,
          label: this.slot < 3 ? `Hold dial - slot ${this.slot + 1}/3 dial ${this.dial} need ${this.digits[this.slot]}` : 'Safe open',
          act: () => this.turnDial(),
        });
      }
      return;
    }
    if (this.openDoor) {
      this.setHud(playerNear ? 'SAFE OPEN - come back after 22:00 for another run' : '');
      return;
    }
    if (this.open()) {
      this.game.frameBlips.push(this.blip);
      this.setHud(playerNear ? (this.wins > 0 ? `DINER SAFE HEIST - 22:00 to 04:00 - opened ${this.wins}x` : 'DINER SAFE HEIST - 22:00 to 04:00') : '');
      if (onFoot && interact && (p.x - SAFE_X) ** 2 + (p.z - SAFE_Z) ** 2 < 36) {
        interact.offer({
          id: 'diner-safe-start', x: SAFE_X, y: 1, z: SAFE_Z + 1, r: 4, priority: 5, hold: 1,
          label: `Start diner safe heist - bank ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
    } else {
      this.setHud(playerNear ? 'DINER SAFE HEIST - opens 22:00 to 04:00' : '');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      digits: this.digits.join(''),
      locked: this.locked.join(''),
      slot: this.slot,
      dial: this.dial,
      turns: this.turns,
      barks: this.barks,
      barkIn: Math.max(0, this.barkIn),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      hasGuard: !!this.guard,
      hasWanted: !!(this.game as any).wanted,
      hasPeds: !!(this.game as any).pedestrians,
      wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).dinerSafeHeist;
  }
}
