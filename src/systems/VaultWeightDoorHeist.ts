import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// Vault Weight Door Heist at (-800, -1600): a gentle west slope, ground about 71 m.
// The fun is a door with a balance: the vault door swings toward the side you
// load, so you shift a counterweight, push, shift back and open it a crack at
// a time. A door opened too wide trips the beam (+10 heat, -10 s). Four doors
// cracked in 5 minutes pays PAY.heist. Hours 21:00-02:00, on foot.
const CX = -800, CZ = -1600;
const DX = -788, DZ = -1600; // door face, 12 m east of the ridge track / Show spot
const NEAR = 300;
const DURATION = 300;
const GOAL = 4;
const CRACK = 0.30; // |angle| needed to latch a door
const BEAM = 0.55; // |angle| past this trips the beam
const PUSH = 0.20; // angle gained per push while the weight is loaded
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _cSteel = new THREE.Color(0x9fb4c8);

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; speed: number; phase: number; }

export class VaultWeightDoorHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private doorPivot = new THREE.Group();
  private doorMat = mats.unique({ color: 0x8a93a0, roughness: 0.35, metalness: 0.85 });
  private hubMat = mats.uniqueBasic({ color: 0xffd23f });
  private beamMat = mats.uniqueBasic({ color: 0x3cdc5a, transparent: true, opacity: 0.35, depthWrite: false });
  private weightBatch!: InstBatch;
  private beam!: InstHandle;
  private doorRing!: InstHandle;
  private guards: Guard[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DX, z: DZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private gy = 71.2;
  private timeLeft = 0;
  private doors = 0;
  private weight = 0; // -1 left, 0 centred, +1 right
  private angle = 0; // door swing, -1..1
  private beamT = 0; // beam flash timer
  private checkAcc = 0; // 10 Hz balance check
  private best = 0;
  private clean = true;

  constructor(private game: Game) {
    (game as any).vaultWeightDoorHeist = this;
    this.group.name = 'vault-weight-door-heist';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.gy = this.yAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-vault-weight-door') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 71.2;
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ - 2, rotY: Math.PI / 2, text: 'VAULT', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 3.4, y: this.gy, z: CZ + 4.4, rotY: 0.4 });
    props.add(this.group, 'neon', { x: DX, y: this.gy + 4.4, z: DZ - 3.4, rotY: Math.PI / 2, text: 'VAULT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 2.4, y: this.gy, z: CZ - 4.2 });
    props.add(this.group, 'barrels', { x: CX - 5.5, y: this.gy, z: CZ - 2.4, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX + 1, y: this.gy, z: CZ + 6.5, rotY: Math.PI / 2 });

    // Vault chamber: merged steel walls + floor slab (one draw call).
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const mm = new THREE.Matrix4().makeRotationY(ry);
      g.applyMatrix4(mm); g.translate(x, y, z); parts.push(g);
    };
    const wy = this.yAt(DX, DZ);
    add(0.5, 4.2, 7, DX - 2.2, wy + 2.1, DZ); // back wall
    add(7, 4.2, 0.5, DX, wy + 2.1, DZ - 3.4); // north wall
    add(7, 4.2, 0.5, DX, wy + 2.1, DZ + 3.4); // south wall
    add(7.6, 0.25, 7.6, DX, wy + 0.12, DZ); // floor slab
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const walls = new THREE.Mesh(geo, mats.std({ color: 0x596270, roughness: 0.6, metalness: 0.6 }));
      walls.castShadow = false; walls.receiveShadow = true;
      walls.matrixAutoUpdate = false; walls.updateMatrix();
      this.group.add(walls);
    }

    // The one door: pivot at the hinge on the north jamb, slab + wheel.
    this.doorPivot.position.set(DX - 1.6, wy, DZ - 3.0);
    const slab = new THREE.BoxGeometry(3.2, 3.1, 0.35).toNonIndexed(); slab.translate(1.6, 1.55, 0);
    const rim = new THREE.BoxGeometry(3.4, 0.3, 0.45).toNonIndexed(); rim.translate(1.6, 3.2, 0);
    const doorGeo = mergeGeometries([slab, rim], false); slab.dispose(); rim.dispose();
    if (doorGeo) {
      this.myGeos.push(doorGeo);
      const door = new THREE.Mesh(doorGeo, this.doorMat);
      door.castShadow = false; this.doorPivot.add(door);
    }
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.18, 10).toNonIndexed(), this.hubMat);
    wheel.rotation.x = Math.PI / 2; wheel.position.set(2.2, 1.55, 0.3); wheel.castShadow = false;
    this.myGeos.push(wheel.geometry as THREE.BufferGeometry);
    this.doorPivot.add(wheel);
    this.group.add(this.doorPivot);

    // Laser beam across the doorway (lit plane, yours to flash).
    const beamGeo = new THREE.BoxGeometry(3.2, 0.06, 0.06).toNonIndexed();
    this.myGeos.push(beamGeo);
    const beamMesh = new THREE.Mesh(beamGeo, this.beamMat);
    beamMesh.position.set(DX, wy + 2.4, DZ - 2.9); beamMesh.castShadow = false;
    this.group.add(beamMesh);

    // Counterweight rail + one batch of 5 weight blocks sliding along z.
    const rail = new THREE.BoxGeometry(0.3, 0.25, 7).toNonIndexed(); rail.translate(DX + 2.6, wy + 0.14, DZ);
    const railGeo = rail; this.myGeos.push(railGeo);
    const railMesh = new THREE.Mesh(railGeo, mats.std({ color: 0x3a4149, roughness: 0.5, metalness: 0.7 }));
    railMesh.castShadow = false; railMesh.matrixAutoUpdate = false; railMesh.updateMatrix();
    this.group.add(railMesh);
    this.weightBatch = inst.batch('box', 5, { owner: this.group });
    this.placeWeights();

    this.doorRing = inst.add('ring', { x: DX, y: wy + 0.1, z: DZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: DX, y: wy + 1.2, z: DZ, sy: 3, color: 0xffd23f, owner: this.group });

    // At most 4 guard peds patrolling the slope around the vault.
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const gx = CX - 9 + i * 6, gz = CZ - 6 + (i % 2) * 12;
      m.object.position.set(gx, this.yAt(gx, gz), gz);
      this.group.add(m.object);
      this.guards.push({ model: m, x: gx, z: gz, yaw: i * 1.6, speed: 1.1 + i * 0.2, phase: i * 1.7 });
    }
  }

  private placeWeights() {
    // Weight blocks sit on the rail: centred at weight 0, shifted +-1.2 m.
    const zc = DZ + this.weight * 1.2;
    for (let i = 0; i < 5; i++) {
      _p.set(DX + 2.6, this.yAt(DX + 2.6, DZ) + 0.55, zc - 1.2 + i * 0.6);
      _q.setFromAxisAngle(_up, 0); _s.set(0.55, 0.8, 0.5);
      _m.compose(_p, _q, _s);
      this.weightBatch.setMatrixAt(i, _m);
      this.weightBatch.setColorAt(i, _cSteel);
    }
    this.weightBatch.instanceMatrix.needsUpdate = true;
    if (this.weightBatch.instanceColor) this.weightBatch.instanceColor.needsUpdate = true;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = DURATION; this.doors = 0; this.weight = 0; this.angle = 0;
    this.beamT = 0; this.checkAcc = 1; this.clean = true;
    this.doorPivot.rotation.y = 0;
    this.placeWeights();
    this.game.hud.toast('VAULT DOOR', `Shift the weight, push, shift back - crack ${GOAL} doors`);
    this.game.bus.emit('mission', { kind: 'start', id: 'vault-weight-door-heist', text: 'Crack 4 vault doors a crack at a time' });
    // Flavour line only: start() itself never waits on dialogue.
    (this.game as any).dialogue?.play?.([{ who: 'Vex', text: 'Weight left, push, weight back. Too wide and the beam sings.' }]).catch?.(() => {});
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.beamT = 0;
    this.setHud('');
    if (win) {
      if (this.clean) this.best = Math.max(this.best, GOAL);
      try { localStorage.setItem('havocbay-vault-weight-door', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'vault weight door heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'vault-weight-door-heist' });
      this.game.hud.toast('VAULT CRACKED', `+${PAY.heist} dollars - ${GOAL} doors, beam ${this.clean ? 'never tripped' : 'tripped'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vault-weight-door-heist' });
      this.game.hud.toast('HEIST FAILED', `${this.doors} of ${GOAL} doors cracked`);
    }
    this.angle = 0; this.weight = 0; this.doorPivot.rotation.y = 0; this.placeWeights();
  }

  private shift(dir: number) {
    if (!this.active) return;
    const nw = Math.max(-1, Math.min(1, this.weight + dir));
    if (nw === this.weight) { this.game.hud.toast('WEIGHT AT LIMIT', dir > 0 ? 'Already shifted right' : 'Already shifted left'); return; }
    this.weight = nw;
    this.placeWeights();
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.35, position: _p.set(DX, this.gy + 1, DZ) });
    this.setHud(this.hudLine());
  }

  private push() {
    if (!this.active) return;
    if (this.weight === 0) {
      this.game.hud.toast('DOOR HOLDS SHUT', 'Shift the weight first, then push');
      return;
    }
    this.angle += PUSH * this.weight;
    if (Math.abs(this.angle) > BEAM) { this.tripBeam(); return; }
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.4, position: _p.set(DX, this.gy + 1, DZ) });
    this.game.hud.toast(Math.abs(this.angle) >= CRACK && this.weight !== 0 ? 'A CRACK OPENS' : 'DOOR MOVES', 'Shift the weight back, then latch the crack');
    this.setHud(this.hudLine());
  }

  private tripBeam() {
    this.clean = false;
    this.beamT = 1.2;
    this.timeLeft -= 10;
    this.game.wanted.addHeat(10);
    this.game.hud.toast('BEAM TRIPPED', '+10 heat - door slams back - 10 seconds lost');
    this.angle = 0.25 * Math.sign(this.angle || 1);
    if (this.timeLeft <= 0) { this.stop(false); return; }
    this.setHud(this.hudLine());
  }

  private latch() {
    if (!this.active) return;
    if (this.weight !== 0) { this.game.hud.toast('WEIGHT NOT CENTRED', 'Shift the weight back before latching'); return; }
    if (Math.abs(this.angle) < CRACK) { this.game.hud.toast('NOT A CRACK YET', 'Shift, push, then shift back - twice'); return; }
    this.doors++;
    this.angle = 0; this.doorPivot.rotation.y = 0;
    this.game.hud.toast(`DOOR ${this.doors} LATCHED`, this.doors < GOAL ? 'Next door: shift, push, shift back' : 'Vault open - haul it in');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'vault-weight-door-heist', text: `Door ${this.doors} of ${GOAL} latched` });
    if (this.doors >= GOAL) { this.stop(true); return; }
    this.setHud(this.hudLine());
  }

  private hudLine(): string {
    const side = this.weight > 0 ? 'WEIGHT RIGHT' : this.weight < 0 ? 'WEIGHT LEFT' : 'WEIGHT CENTRED';
    const pct = Math.round(Math.abs(this.angle) * 100);
    return `VAULT ${this.doors}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${side} - DOOR ${pct}%`;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.open() || this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(this.active ? 'VAULT - player down' : ''); return; }

    // Door follows angle (signed swing about the hinge).
    this.doorPivot.rotation.y = -this.angle * 0.9;
    if (this.beamT > 0) {
      this.beamT -= d;
      this.beamMat.color.setHex(this.beamT > 0 ? 0xff4433 : 0x3cdc5a);
      if (this.beamT <= 0) this.beamMat.color.setHex(0x3cdc5a);
    }
    this.beam.setColor(this.angle !== 0 && Math.abs(this.angle) > 0.45 ? 0xff4433 : 0xffd23f);

    // Guards patrol only when the camera is close.
    if (dx * dx + dz * dz < 120 * 120) {
      for (const g of this.guards) {
        const t = this.game.time * g.speed * 0.35 + g.phase;
        g.x = CX - 9 + Math.sin(t) * 7;
        g.z = CZ - 4 + Math.cos(t * 0.8) * 7;
        g.model.object.position.set(g.x, this.yAt(g.x, g.z), g.z);
        g.model.object.rotation.y = Math.atan2(Math.cos(t) * 7 * 0.35, -Math.sin(t * 0.8) * 7 * 0.8);
        g.model.locomote(g.speed, 0.2);
        g.model.update(d);
      }
    }

    if (!this.active) {
      const atDoor = !this.game.player?.vehicle && Math.hypot(p.x - DX, p.z - DZ) < 7;
      this.setHud(atDoor ? (this.open() ? 'Vault door open 21:00-02:00 - tap to start' : 'Vault heist runs 21:00-02:00') : '');
      if (atDoor && this.open()) {
        (this.game as any).interact?.offer({
          id: 'vault-weight-door-start', x: DX, y: this.gy + 1, z: DZ, r: 7, priority: 3,
          label: `Start vault heist - crack ${GOAL} doors for ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }

    // Balance check 10 Hz, only in a heist: a wide swing holds the beam tripped.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (Math.abs(this.angle) > BEAM && this.beamT <= 0) this.tripBeam();
    }

    this.setHud(this.hudLine());
    if (this.game.player?.vehicle) return;
    // One context action at a time, nearest station wins (door / weight rail).
    const atDoor = Math.hypot(p.x - DX, p.z - DZ) < 6;
    const atWeight = Math.hypot(p.x - (DX + 2.6), p.z - DZ) < 4;
    if (atDoor && Math.abs(this.angle) >= CRACK && this.weight === 0) {
      (this.game as any).interact?.offer({ id: 'vault-weight-door-latch', x: DX, y: this.gy + 1, z: DZ, r: 6, priority: 5, label: 'Latch the crack - door sealed', act: () => this.latch() });
    } else if (atDoor) {
      (this.game as any).interact?.offer({ id: 'vault-weight-door-push', x: DX, y: this.gy + 1, z: DZ, r: 6, priority: 5, label: this.weight === 0 ? 'Push door (shift the weight first)' : `Push door - weight ${this.weight > 0 ? 'right' : 'left'}`, act: () => this.push() });
    } else if (atWeight) {
      (this.game as any).interact?.offer({ id: 'vault-weight-door-shift', x: DX + 2.6, y: this.gy + 1, z: DZ, r: 4, priority: 5, label: this.weight < 1 ? 'Shift weight right' : 'Shift weight left', act: () => this.shift(this.weight < 1 ? 1 : -1) });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      doors: this.doors, weight: this.weight, angle: Math.round(this.angle * 100) / 100,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), clean: this.clean, best: this.best,
      open: this.open(), gy: this.gy, guards: this.guards.length,
      hasPlayer: !!this.game.player, hasWanted: !!(this.game as any).wanted, hasHud: !!this.game.hud,
      hasPedestrians: !!(this.game as any).pedestrians, hasDialogue: !!(this.game as any).dialogue,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.weightBatch?.dispose();
    this.beam?.remove();
    this.doorRing?.remove();
    for (const g of this.guards) { this.group.remove(g.model.object); }
    this.guards.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.doorMat.dispose(); this.hubMat.dispose(); this.beamMat.dispose();
    delete (this.game as any).vaultWeightDoorHeist;
  }
}
