/**
 * Neon Gate Dance - Neon Strip crew on the pavement east of street x = 164
 * (176, 305), ground y 0. The call is the move: the leader calls a move and
 * the crew only hits it once he does. A set is 120 s for PAY.petty. Tap the
 * offer for the move just called to copy it clean (+PAY.petty each); a wrong
 * move costs 10 s off the set. Six clean copies also bank PAY.job.
 * At rest only the DANCE neon and one ring (diameter 3 m) show; the gate
 * front, speaker stack, dancers and kerb car appear only while a set is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = 305; // pavement east of street x = 164, ground y 0
const SET_S = 120;
const CALL_EVERY = 4;
const NEED = 6;
const NEAR = 300;
const ACCENT = 0x35e0ff;
const MOVES = ['SPIN', 'GROOVE', 'HANDS UP'] as const;
const MOVE_K = [1, 2, 3]; // CharacterModel.dance() kinds for the three moves
const MOVE_POS: ReadonlyArray<readonly [number, number]> = [
  [CX, CZ - 2.2], [CX + 2.2, CZ], [CX - 2.2, CZ],
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NeonGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: ACCENT, owner: this.group });
  private dancers: CharacterModel[] = [];
  private folk: Crowd;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampGeo = new THREE.BoxGeometry(0.5, 0.28, 0.5);
  private lampMat = mats.unique({ color: 0x10151c, emissive: ACCENT, emissiveIntensity: 1.2, roughness: 0.4 });
  private lamp: THREE.Mesh;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private live = false;
  private setEnd = 0;
  private nextCallAt = 0;
  private callIdx = -1;
  private answered = true;
  private crewCopyAt = -1;
  private crewCopied = true;
  private clean = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonGateDance = this;
    this.group.name = 'neon-gate-dance';
    this.group.add(this.liveGroup);
    // At rest: only the DANCE sign and the ring. Everything else is set-dressing for a live set.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: ACCENT });
    this.buildLiveProps();
    this.buildGate();
    this.buildDancers();
    this.folk = crowd('casual', 6, { owner: this.liveGroup, act: 'cheer', still: () => true });
    for (let i = 0; i < 6; i++) this.folk.setVisible(i, false);
    this.lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lamp.position.set(CX - 2.6, 3.75, CZ);
    this.lamp.visible = false;
    this.liveGroup.add(this.lamp);
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8f1ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  private buildLiveProps() {
    props.add(this.liveGroup, 'lamp', { x: CX + 5, z: CZ + 4.5, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5, z: CZ - 4.5, rotY: -Math.PI / 2, color: 0xffd9a0 });
    props.add(this.liveGroup, 'stall', { x: CX + 4.5, z: CZ + 5.5, rotY: -Math.PI / 2, text: 'GATE CREW', color: ACCENT });
    props.add(this.liveGroup, 'sign', { x: CX + 4.5, z: CZ - 5.5, rotY: -Math.PI / 2, text: 'CALL\nCOPY', color: 0xff3b8d });
  }

  /** One merged mesh: cyan gate front, speaker stack and chalk ring. */
  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    // Gate front, west edge of the pavement, facing the road.
    const gx = CX - 2.6;
    add(new THREE.BoxGeometry(0.28, 3.5, 0.28), gx, 1.75, CZ - 2.3, 0x2b323d);
    add(new THREE.BoxGeometry(0.28, 3.5, 0.28), gx, 1.75, CZ + 2.3, 0x2b323d);
    add(new THREE.BoxGeometry(0.34, 0.42, 5.0), gx, 3.5, CZ, 0x1c222c);
    add(new THREE.BoxGeometry(0.12, 0.12, 4.7), gx - 0.2, 3.5, CZ, ACCENT);
    add(new THREE.BoxGeometry(0.34, 0.12, 4.7), gx, 3.12, CZ, 0xff3b8d);
    add(new THREE.BoxGeometry(0.12, 3.3, 0.12), gx - 0.2, 1.75, CZ - 2.3, ACCENT);
    add(new THREE.BoxGeometry(0.12, 3.3, 0.12), gx - 0.2, 1.75, CZ + 2.3, ACCENT);
    add(new THREE.BoxGeometry(0.2, 0.2, 0.2), gx - 0.2, 2.4, CZ - 1.1, 0xf5ead0);
    add(new THREE.BoxGeometry(0.2, 0.2, 0.2), gx - 0.2, 2.4, CZ + 1.1, 0xf5ead0);
    // Speaker stack.
    const sx = CX + 4, sz = CZ - 4.6;
    add(new THREE.BoxGeometry(1.15, 1.5, 0.85), sx, 0.75, sz, 0x23262e);
    add(new THREE.BoxGeometry(1.15, 1.5, 0.85), sx, 2.25, sz, 0x2e333d);
    add(new THREE.BoxGeometry(1.35, 0.14, 1.05), sx, 0.07, sz, 0x17191f);
    add(new THREE.BoxGeometry(1.3, 0.1, 0.95), sx, 1.52, sz, 0x17191f);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), sx - 0.1, 0.75, sz, 0x3a4150);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), sx - 0.1, 2.25, sz, 0x3a4150);
    const disc = (y: number, r: number, hex: number) => {
      const c = new THREE.CylinderGeometry(r, r, 0.08, 18);
      c.rotateZ(Math.PI / 2);
      const t = c.toNonIndexed(); t.translate(sx - 0.16, y, sz); parts.push(tint(t, hex));
    };
    disc(0.9, 0.34, 0x0d0f14); disc(2.35, 0.22, 0x0d0f14); disc(2.85, 0.14, ACCENT);
    // Chalk ring under the dancers.
    const ringGeo = new THREE.TorusGeometry(2.35, 0.07, 8, 36);
    ringGeo.rotateX(Math.PI / 2);
    const rt = ringGeo.toNonIndexed(); rt.translate(CX, 0.06, CZ); parts.push(tint(rt, 0xf5ead0));
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      add(new THREE.BoxGeometry(0.5, 0.03, 0.5), CX + Math.sin(a) * 2.1, 0.05, CZ + Math.cos(a) * 2.1, 0xf5ead0);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildDancers() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.31 + i * 0.19)); } catch { /* queued until ready */ }
      const a = Math.PI / 4 + i * (Math.PI / 2);
      m.object.position.set(CX + Math.sin(a) * 2.1, 0, CZ + Math.cos(a) * 2.1);
      m.object.rotation.y = Math.atan2(-Math.sin(a), -Math.cos(a));
      m.object.visible = false;
      this.group.add(m.object);
      this.dancers.push(m);
    }
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setEnd = this.game.time + SET_S;
    this.nextCallAt = this.game.time + 1;
    this.callIdx = -1;
    this.answered = true;
    this.crewCopyAt = -1;
    this.crewCopied = true;
    this.clean = 0;
    this.liveGroup.visible = true;
    this.lamp.visible = true;
    for (const d of this.dancers) { try { d.dance(0); } catch { /* loading */ } d.object.visible = true; }
    for (let i = 0; i < 6; i++) {
      const a = 0.5 + i * (Math.PI / 3);
      this.folk.setAt(i, CX + Math.sin(a) * 4.4, 0, CZ + Math.cos(a) * 4.4, Math.atan2(-Math.sin(a), -Math.cos(a)));
      this.folk.setVisible(i, true);
      this.folk.act(i, 'cheer');
    }
    this.spawnCar();
    this.ring.setColor(ACCENT);
    this.game.hud.toast('DANCE SET', `Copy the leader's calls - ${SET_S}s, ${NEED} clean copies bank ${PAY.job} dollars`);
  }

  private endSet() {
    this.live = false;
    this.liveGroup.visible = false;
    this.lamp.visible = false;
    for (const d of this.dancers) { try { d.dance(0); } catch { /* recycled */ } d.object.visible = false; }
    for (let i = 0; i < 6; i++) this.folk.setVisible(i, false);
    this.removeCar();
    this.ring.setColor(ACCENT);
    this.setHud('');
  }

  private spawnCar() {
    this.removeCar();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(171.75, 0.9, CZ + 8), 0, 0xff3b8d);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private callMove() {
    let idx = this.callIdx;
    while (idx === this.callIdx) idx = Math.floor(Math.random() * MOVES.length);
    this.callIdx = idx;
    this.answered = false;
    this.crewCopied = false;
    this.crewCopyAt = this.game.time + 0.35;
    this.nextCallAt = this.game.time + CALL_EVERY;
    if (this.dancers[0]) { try { this.dancers[0].dance(MOVE_K[idx], 118); } catch { /* loading */ } }
    this.game.hud.toast('LEADER CALLS', MOVES[idx]);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4 });
  }

  private copyMove(idx: number) {
    if (!this.live || this.disposed || this.answered || this.callIdx < 0) return;
    this.answered = true;
    if (idx === this.callIdx) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'neon gate dance clean copy' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.clean >= NEED) {
        this.clean = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon gate dance six clean copies' });
        this.game.hud.toast('SIX CLEAN', `+${PAY.job} dollars bonus`);
      } else {
        this.game.hud.toast('CLEAN COPY', `${MOVES[idx]} - ${this.clean}/${NEED} - +${PAY.petty} dollars`);
      }
    } else {
      this.setEnd -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('WRONG MOVE', `That was ${MOVES[this.callIdx]} - 10 seconds off the set`);
      if (this.game.time >= this.setEnd) this.endSet();
    }
  }

  private startOffer() {
    if (charge(this.game, PAY.petty, 'neon gate dance set')) this.beginSet();
    else this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to join the set`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time >= this.setEnd) { this.endSet(); return; }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = dist2 < 625;
    const inter = (this.game as any).interact;
    if (this.live) {
      if (this.game.time >= this.nextCallAt) this.callMove();
      if (!this.crewCopied && this.game.time >= this.crewCopyAt) {
        this.crewCopied = true;
        for (let i = 1; i < this.dancers.length; i++) { try { this.dancers[i].dance(MOVE_K[this.callIdx], 118); } catch { /* loading */ } }
      }
      // Front lamp pulses on its one unique emissive material.
      this.lampMat.emissiveIntensity = 1 + Math.sin(this.game.time * 6) * 0.7;
      const phase = (this.game.time % 1);
      for (const d of this.dancers) d.update(dt);
      for (let i = 0; i < 6; i++) this.folk.beat(i, phase);
      this.game.frameBlips.push(this.blip);
      if (nearPlayer) {
        const left = Math.max(0, Math.ceil(this.setEnd - this.game.time));
        this.setHud(this.callIdx >= 0 && !this.answered
          ? `CALL: ${MOVES[this.callIdx]} - copy in ${Math.max(0, Math.ceil(this.nextCallAt - this.game.time))}s - ${this.clean}/${NEED} - ${left}s`
          : `DANCE SET - next call in ${Math.max(0, Math.ceil(this.nextCallAt - this.game.time))}s - ${this.clean}/${NEED} - ${left}s`);
        if (inter && typeof inter.offer === 'function' && !this.game.player.vehicle && !this.game.dead && !this.answered && this.callIdx >= 0) {
          for (let i = 0; i < MOVES.length; i++) {
            inter.offer({
              id: `neon-gate-copy-${i}`, x: MOVE_POS[i][0], y: 1, z: MOVE_POS[i][1], r: 2.4, priority: 4,
              label: `Copy ${MOVES[i]} - +${PAY.petty} dollars`,
              act: () => this.copyMove(i),
            });
          }
        }
      } else this.setHud('');
    } else {
      this.setHud(nearPlayer && !this.game.player.vehicle && !this.game.dead ? `DANCE - join the set, ${PAY.petty} dollars` : '');
      if (inter && typeof inter.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
        inter.offer({
          id: 'neon-gate-dance-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start the dance set - ${PAY.petty} dollars`,
          act: () => this.startOffer(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      clean: this.clean,
      call: this.callIdx >= 0 ? MOVES[this.callIdx] : '',
      setLeft: this.live ? Math.max(0, Math.round(this.setEnd - this.game.time)) : 0,
      dancers: this.dancers.length,
      car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.live = false;
    this.removeCar();
    this.folk.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).neonGateDance;
  }
}
