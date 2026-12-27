/**
 * S4391 - Rust Docks kerb dancers, the toll rebuild: a pose only holds while
 * the tide bell tolls. Front at -480, 140 on the pavement east of street
 * x = -492, ground y 0. One rust kerb front (merged mesh: kerb wall, toll
 * rail, braces) with a TIDE neon and four dancer peds behind it. The bell
 * swings and the front lamp pulses on one unique emissive material, only
 * while the bell tolls. One offer starts a 150 s set for PAY.petty; a tap
 * hold completed on the toll is a clean hold (PAY.petty, six clean holds
 * pay PAY.job on top), a hold completed in the pause cuts 10 s off the set.
 * At rest only the TIDE sign and one ring (scale 3) show. Two own materials,
 * 10 Hz toll check while live, update() skips work beyond 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -480, CZ = 140;
const NEAR = 300;
const SET_LEN = 150;
const HOLD_SECS = 0.9;
const TOLL = 1.7;          // seconds of each cycle the bell tolls
const CYCLE = 3.0;         // toll + pause
const RUST = 0x7a3a26, TEAL = 0x1fa8a0, SODIUM = 0xffb545, STEEL = 0x39424e;
const _p = new THREE.Vector3();
const _c = new THREE.Color();
const DANCER_OFF: [number, number][] = [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]];

export class RustDocksKerbDancers implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private folk: Crowd;
  private restRing: InstHandle;
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x332211, emissive: SODIUM, emissiveIntensity: 0.55, roughness: 0.4 });
  private bellPivot = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#1fa8a0', size: 9 };
  private disposed = false;
  private live = false;
  private setEnd = 0;
  private holds = 0;
  private readyAt = 0;
  private tickAcc = 0;
  private lastCycle = -1;
  private tolling = false;

  constructor(private game: Game) {
    (game as any).rustDocksKerbDancers = this;
    this.group.name = 'rust-docks-kerb-dancers';
    this.group.add(this.liveGroup);
    this.liveGroup.name = 'rust-docks-kerb-dancers-live';
    this.liveGroup.visible = false;

    // Rest: only the TIDE sign and one ring.
    props.add(this.group, 'neon', { x: CX + 1.2, y: 4.2, z: CZ - 2.2, rotY: -Math.PI / 2, text: 'TIDE', color: TEAL });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: TEAL, owner: this.group });

    // Live: one rust kerb front with a toll rail, then PropKit dressing.
    this.buildFront();
    props.add(this.liveGroup, 'stall', { x: CX + 3.2, z: CZ - 5.4, rotY: -Math.PI / 2, text: 'TIDE', color: TEAL });
    props.add(this.liveGroup, 'lamp', { x: CX + 3.2, z: CZ + 5.2 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 1.2, z: CZ + 5.6, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'crates', { x: CX + 3.4, z: CZ + 3.4, rotY: 0.4 });
    props.add(this.liveGroup, 'cones', { x: CX + 1.4, z: CZ + 5.4, rotY: Math.PI / 2 });

    this.folk = crowd('casual', 4, { owner: this.liveGroup, act: 'dance' });
    for (let i = 0; i < 4; i++) { this.folk.setAt(i, CX, 0, CZ, -Math.PI / 2); this.folk.setVisible(i, false); }

    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ff5ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  /** One merged mesh for the kerb front: platform, wall, rail, posts, braces, trim. */
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = RUST) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z);
      const n = geo.attributes.position.count, arr = new Float32Array(n * 3);
      _c.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(geo.toNonIndexed());
    };
    part(new THREE.BoxGeometry(2.4, 0.35, 11), CX, 0.18, CZ, 0, 0, 0, STEEL);           // kerb platform
    part(new THREE.BoxGeometry(0.28, 1.15, 10), CX - 1.0, 0.93, CZ, 0, 0, 0, RUST);      // front wall
    part(new THREE.BoxGeometry(0.34, 0.14, 10), CX - 1.0, 1.55, CZ, 0, 0, 0, TEAL);     // teal cap
    part(new THREE.BoxGeometry(0.18, 0.1, 10), CX - 1.0, 0.45, CZ, 0, 0, 0, SODIUM);    // sodium foot strip
    for (const dz of [-4.6, 4.6]) part(new THREE.BoxGeometry(0.2, 3.1, 0.2), CX - 0.6, 1.9, CZ + dz, 0, 0, 0, STEEL);
    part(new THREE.BoxGeometry(0.16, 0.16, 9.6), CX - 0.6, 3.42, CZ, 0, 0, 0, STEEL);   // toll rail
    part(new THREE.BoxGeometry(0.2, 0.12, 9.6), CX - 0.6, 3.28, CZ, 0, 0, 0, TEAL);    // rail trim
    for (const dz of [-3.2, -1.1, 1.1, 3.2]) part(new THREE.BoxGeometry(0.1, 2.6, 0.1), CX - 0.6, 2.1, CZ + dz, 0.5, 0, 0, RUST);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.mergedMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Bell: hangs from the rail on its own pivot so it can swing on the toll.
    this.bellPivot.position.set(CX - 0.6, 3.42, CZ);
    const bellGeo = new THREE.CylinderGeometry(0.2, 0.38, 0.55, 12);
    const bn = bellGeo.attributes.position.count, barr = new Float32Array(bn * 3);
    _c.setHex(SODIUM);
    for (let i = 0; i < bn; i++) { barr[i * 3] = _c.r; barr[i * 3 + 1] = _c.g; barr[i * 3 + 2] = _c.b; }
    bellGeo.setAttribute('color', new THREE.BufferAttribute(barr, 3));
    this.geos.push(bellGeo);
    const bell = new THREE.Mesh(bellGeo, this.mergedMat);
    bell.position.y = -0.45; bell.castShadow = false;
    this.bellPivot.add(bell);
    this.liveGroup.add(this.bellPivot);
    // Front lamp head on the unique emissive material: pulses with the toll.
    const lampGeo = new THREE.SphereGeometry(0.26, 12, 10);
    this.geos.push(lampGeo);
    const head = new THREE.Mesh(lampGeo, this.lampMat);
    head.position.set(CX - 1.25, 2.7, CZ - 4.2); head.castShadow = false;
    this.liveGroup.add(head);
  }

  start() { if (!this.disposed && !this.live) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setEnd = this.game.time + SET_LEN;
    this.holds = 0; this.readyAt = 0; this.tickAcc = 0; this.lastCycle = -1; this.tolling = false;
    this.liveGroup.visible = true;
    this.restRing.setVisible(false);
    for (let i = 0; i < 4; i++) this.folk.setVisible(i, true);
    this.game.hud.toast('TIDE BELL SET', 'Hold only while the bell tolls - 150 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: _p.set(CX, 2, CZ) });
  }

  private startSet() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'tide bell set')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the set`); return; }
    this.beginSet();
  }

  private endSet() {
    if (!this.live) return;
    this.live = false; this.tolling = false;
    this.liveGroup.visible = false;
    this.restRing.setVisible(true);
    this.bellPivot.rotation.z = 0;
    this.lampMat.emissiveIntensity = 0.55;
    for (let i = 0; i < 4; i++) this.folk.setVisible(i, false);
    this.setHud('');
    this.game.hud.toast('SET BANKED', `${this.holds} clean holds on the toll`);
  }

  private isTolling(elapsed: number) { return ((elapsed % CYCLE) + CYCLE) % CYCLE < TOLL; }

  private attempt() {
    if (!this.live || this.disposed || this.game.time < this.readyAt) return;
    if (this.tolling) {
      this.holds++;
      this.readyAt = this.game.time + 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tide bell clean hold' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
      if (this.holds >= 6) {
        this.holds = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide bell six clean holds' });
        this.game.hud.toast('SIX CLEAN HOLDS', `+${PAY.job} dollars bonus`);
      } else {
        this.game.hud.toast('HOLD ON THE TOLL', `${this.holds}/6 clean - +${PAY.petty} dollars`);
      }
    } else {
      this.setEnd -= 10;
      this.readyAt = this.game.time + 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
      this.game.hud.toast('HELD IN THE PAUSE', 'Bell was not tolling - 10 seconds off the set');
      if (this.game.time >= this.setEnd) this.endSet();
    }
  }

  /** 10 Hz while live: bell strike on each new cycle, lamp and dancers follow the toll. */
  private tollTick(elapsed: number) {
    const cycle = Math.floor(elapsed / CYCLE);
    if (cycle !== this.lastCycle) {
      this.lastCycle = cycle;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: _p.set(CX, 2, CZ) });
    }
    const phase = ((elapsed % CYCLE) + CYCLE) % CYCLE / CYCLE;
    for (let i = 0; i < 4; i++) {
      this.folk.setAt(i, CX + 0.4 + DANCER_OFF[i][0], 0, CZ + DANCER_OFF[i][1], -Math.PI / 2);
      this.folk.beat(i, phase);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.live) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'rust-docks-tide-set', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start TIDE set - ${PAY.petty} dollars, 150 s`,
            act: () => this.startSet(),
          });
        }
      }
      return;
    }

    const elapsed = SET_LEN - (this.setEnd - this.game.time);
    this.tolling = this.isTolling(elapsed);
    if (this.game.time >= this.setEnd) { this.endSet(); return; }

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tollTick(elapsed); }
    // One moving thing: bell swings and lamp pulses on the toll, settles in the pause.
    this.bellPivot.rotation.z = this.tolling ? Math.sin(elapsed * 9) * 0.26 : 0;
    this.lampMat.emissiveIntensity = this.tolling ? 2.4 + Math.sin(elapsed * 9) * 0.5 : 0.55;

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 900) { this.setHud(''); return; }
    const left = Math.max(0, Math.round(this.setEnd - this.game.time));
    this.setHud(this.tolling
      ? `TIDE BELL TOLLING - hold now, ${this.holds}/6, ${left}s`
      : `Bell paused - wait for the toll, ${this.holds}/6, ${left}s`);
    if (this.game.player.vehicle || this.game.dead || this.game.time < this.readyAt) return;
    (this.game as any).interact?.offer({
      id: 'rust-docks-tide-hold', x: CX, y: 1, z: CZ, r: 5, priority: 5, hold: HOLD_SECS,
      label: this.tolling ? `HOLD ON THE TOLL - ${this.holds}/6, +${PAY.petty} dollars` : `Hold on the toll - ${this.holds}/6`,
      act: () => this.attempt(),
    });
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      tolling: this.tolling,
      holds: this.holds,
      setLeft: this.live ? Math.max(0, Math.round(this.setEnd - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.folk.dispose();
    this.restRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose(); // mergedMat is shared via mats.std - never dispose it
    this.hud?.remove();
    delete (this.game as any).rustDocksKerbDancers;
  }
}
