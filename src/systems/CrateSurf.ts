import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -123, START_Z = 842, HOME_Z = 831;
const Z_LO = 754, Z_HI = 850, DURATION = 240, NEAR = 300;
const BUOYS: { x: number; z: number }[] = [
  { x: -129, z: 830 }, { x: -117, z: 815 }, { x: -128, z: 800 }, { x: -118, z: 785 }, { x: -123, z: 770 },
];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _pos = new THREE.Vector3();

function clamp(v: number, lo: number, hi: number) { return v < lo ? lo : v > hi ? hi : v; }

export class CrateSurf implements System {
  static anchor = { x: -123, z: 831, r: 140 };
  private group = new THREE.Group();
  private raft = new THREE.Group();
  private flagMat = mats.unique({ color: 0x35e0ff, emissive: 0x35e0ff, emissiveIntensity: 0.9 });
  private greenMat = mats.unique({ color: 0x2a7a4a, emissive: 0x3cdc5a, emissiveIntensity: 0.6 });
  private runGroup = new THREE.Group();
  private marker!: THREE.Group;
  private buoys!: InstBatch;
  private nextRing!: InstHandle;
  private blip: Blip = { x: BUOYS[0].x, z: BUOYS[0].z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ownGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private visible = false;
  private timeLeft = DURATION;
  private got: boolean[] = BUOYS.map(() => false);
  private cx = CX; private cz = HOME_Z; private dir = -1; private yaw = Math.PI;
  private lean = 0; private leanV = 0; private pitch = 0; private pitchV = 0;
  private capsizes = 0; private capsizeT = 0; private tiltWarnCd = 0;

  constructor(private game: Game) {
    (game as any).crateSurf = this;
    this.group.name = 'crate-surf';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7deaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private wy(x: number, z: number): number { try { return this.game.city.waterLevel(x, z) ?? -0.6; } catch { return -0.6; } }

  private build() {
    const dock = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.3, 3.2), mats.look('wood'));
    dock.position.set(CX, 0.15, START_Z); dock.receiveShadow = true;
    this.ownGeos.push(dock.geometry as THREE.BufferGeometry);
    this.group.add(dock);
    this.buildMarker();
    // Run-only dressing: hidden until a surf starts, dock and marker stay.
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.runGroup, 'gantry', { x: CX, z: 836, text: 'CRATE SURF', color: 0x5f9a94 });
    props.add(this.runGroup, 'neon', { x: -136, y: 4.2, z: 831, rotY: Math.PI / 2, text: 'SURF', color: 0x5f9a94 });
    props.add(this.runGroup, 'barrels', { x: -135, z: 843, rotY: 0.3, color: 0xff7a2a });
    props.add(this.runGroup, 'crates', { x: -111, z: 843, rotY: -0.2, color: 0xc98a2e });
    props.add(this.runGroup, 'floodlight', { x: CX - 9, z: 845, rotY: 0.6 });
    props.add(this.runGroup, 'lamp', { x: -111, z: 831 });
    props.add(this.runGroup, 'cones', { x: -140, z: 831, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.runGroup, 'cones', { x: -106, z: 831, rotY: Math.PI / 2, color: 0xff5533 });

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z); mesh.castShadow = false;
      this.ownGeos.push(geo); this.raft.add(mesh); return mesh;
    };
    add(new THREE.BoxGeometry(3.2, 0.9, 3.2), mats.look('wood'), 0, 0.45, 0);
    const trimMat = mats.basic({ color: 0xffd23f });
    add(new THREE.BoxGeometry(3.4, 0.14, 3.4), trimMat, 0, 0.95, 0);
    add(new THREE.BoxGeometry(3.4, 0.14, 0.14), trimMat, 0, 0.95, 1.55);
    add(new THREE.BoxGeometry(3.4, 0.14, 0.14), trimMat, 0, 0.95, -1.55);
    add(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), mats.std({ color: 0x333333, roughness: 0.5, metalness: 0.7 }), 0, 2.3, 0);
    const flag = add(new THREE.BoxGeometry(1.2, 0.65, 0.05), this.flagMat, 0.65, 3.4, 0);
    flag.name = 'crate-surf-flag';
    this.raft.position.set(CX, 0, HOME_Z);
    this.group.add(this.raft);

    this.buoys = inst.batch('orb', BUOYS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xff5533 });
    this.nextRing = inst.add('ring', { x: BUOYS[0].x, y: 0.12, z: BUOYS[0].z, scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.refreshBuoys(0);
  }

  private buildMarker() {
    const MX = CX - 8, MZ = START_Z + 4; // off the raft lane (x <= -136), tied to the dock
    const red: THREE.BufferGeometry[] = [], white: THREE.BufferGeometry[] = [], rust: THREE.BufferGeometry[] = [];
    const put = (list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed(); if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); list.push(g);
    };
    put(white, new THREE.CylinderGeometry(2.2, 2.35, 0.65, 14), 0, 0.32, 0); // round float
    put(red, new THREE.CylinderGeometry(2.26, 2.26, 0.18, 14), 0, 0.32, 0);
    for (let i = 0; i < 6; i++) { // 7 m tilted iron tower, red / white bands
      put(i % 2 ? white : red, new THREE.CylinderGeometry(0.42 - i * 0.018, 0.46 - i * 0.018, 1.15, 10), 0, 0.8 + i * 1.15, 0);
      if (i % 2 === 0) put(rust, new THREE.BoxGeometry(0.08, 0.9, 0.08), 0.42, 0.8 + i * 1.15 - 0.4, 0.3); // rust run
    }
    const mk = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) return;
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; this.marker.add(mesh);
    };
    this.marker = new THREE.Group();
    mk(red, mats.std({ color: 0xb03a2e, roughness: 0.55, metalness: 0.6 }));
    mk(white, mats.std({ color: 0xe8e2d4, roughness: 0.55, metalness: 0.6 }));
    mk(rust, mats.std({ color: 0x7a4a2a, roughness: 0.95 }));
    const bellGeo = new THREE.CylinderGeometry(0.16, 0.24, 0.3, 10); this.ownGeos.push(bellGeo);
    const bell = new THREE.Mesh(bellGeo, mats.std({ color: 0xc9972e, roughness: 0.3, metalness: 0.9 }));
    bell.position.set(0.45, 7.35, 0); this.marker.add(bell);
    const lampGeo = new THREE.SphereGeometry(0.2, 10, 8); this.ownGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.greenMat);
    lamp.position.set(0, 7.6, 0); this.marker.add(lamp);
    // Three gulls on top, one InstancedMesh.
    const gullParts: THREE.BufferGeometry[] = [];
    put(gullParts, new THREE.SphereGeometry(0.28, 8, 6), 0, 0, 0);
    put(gullParts, new THREE.BoxGeometry(0.9, 0.06, 0.25), -0.5, 0.08, 0);
    put(gullParts, new THREE.BoxGeometry(0.9, 0.06, 0.25), 0.5, 0.08, 0);
    const gullGeo = mergeGeometries(gullParts, false); gullParts.forEach((g) => g.dispose());
    if (gullGeo) {
      this.ownGeos.push(gullGeo);
      const gulls = new THREE.InstancedMesh(gullGeo, mats.std({ color: 0xf2ece0, roughness: 0.85 }), 3);
      const spots: [number, number, number][] = [[-0.4, 7.95, 0.3], [0.45, 7.9, -0.2], [0, 8.15, 0]];
      for (let i = 0; i < 3; i++) {
        _m.compose(_pos.set(spots[i][0], spots[i][1], spots[i][2]), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, i * 2.1, 0)), new THREE.Vector3(1, 1, 1));
        gulls.setMatrixAt(i, _m);
      }
      gulls.castShadow = false; this.marker.add(gulls);
    }
    this.marker.position.set(MX, this.wy(MX, MZ) + 0.1, MZ);
    this.marker.rotation.z = 0.06; this.marker.rotation.x = -0.03;
    this.group.add(this.marker);
    // Rope tying the dock to the float.
    const ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6); this.ownGeos.push(ropeGeo);
    const rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0xb09a6a, roughness: 0.95 }));
    const dx = MX - CX, dz = MZ - START_Z, len = Math.hypot(dx, dz);
    rope.scale.y = len; rope.position.set(CX + dx / 2, 0.25, START_Z + dz / 2);
    rope.rotation.set(0, Math.atan2(dx, dz), Math.PI / 2);
    this.group.add(rope);
  }

  private refreshBuoys(t: number) {
    if (!this.active) { this.buoys.visible = false; this.nextRing.setVisible(false); return; }
    this.buoys.visible = true;
    for (let i = 0; i < BUOYS.length; i++) {
      const b = BUOYS[i];
      _m.makeTranslation(b.x, 0.55 + Math.sin(t * 1.6 + i * 1.7) * 0.08, b.z);
      this.buoys.setMatrixAt(i, _m);
      this.buoys.setColorAt(i, _col.setHex(this.got[i] ? 0x3cdc5a : 0xff5533));
    }
    const next = this.got.indexOf(false);
    if (next >= 0) { this.nextRing.set(BUOYS[next].x, 0.12, BUOYS[next].z, 2.2 + Math.sin(t * 3) * 0.3); this.nextRing.setVisible(true); }
    else this.nextRing.setVisible(false);
  }

  private start() {
    if (this.active || !this.inHours()) return;
    const boats = this.game.feature<any>('CanalBoats');
    const b = boats?.active ?? boats?.boats?.[0];
    const bp = b?.position ?? b?.mesh?.position ?? b?.group?.position;
    if (bp && Math.abs(bp.x - CX) < 40 && Math.abs(bp.z - HOME_Z) < 40) { this.cx = clamp(bp.x, CX - 8, CX + 8); this.cz = HOME_Z; }
    else { this.cx = CX; this.cz = HOME_Z; }
    this.dir = -1; this.yaw = Math.PI;
    this.timeLeft = DURATION; this.got = BUOYS.map(() => false);
    this.lean = 0; this.leanV = 0; this.pitch = 0; this.pitchV = 0;
    this.capsizes = 0; this.capsizeT = 0; this.tiltWarnCd = 0;
    this.active = true;
    this.runGroup.visible = true;
    this.game.player.body.setEnabled(false);
    (this.game as any).flying = this.raft;
    this.game.bus.emit('mission', { kind: 'start', id: 'crate-surf', text: 'Ride the crate - collect 5 buoys upright' });
    this.game.hud.toast('CRATE SURF', 'Lean with the stick - A/D roll, W/S pitch - stay upright for the buoys', 5);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, HOME_Z) });
    this.refreshBuoys(this.game.time);
  }

  private stop(success: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false; this.buoys.visible = false; this.nextRing.setVisible(false);
    const p = this.game.player;
    p.body.setEnabled(true);
    const y = Math.max(0.2, this.game.city.heightAt(CX, START_Z));
    p.body.setTranslation({ x: CX, y: y + 0.9, z: START_Z }, true);
    p.velocity.set(0, 0, 0); p.position.set(CX, y + 0.9, START_Z);
    (this.game as any).flying = null;
    this.cx = CX; this.cz = HOME_Z; this.lean = 0; this.pitch = 0;
    this.setHud('');
    if (success) this.game.bus.emit('mission', { kind: 'pass', id: 'crate-surf' });
    else { this.game.bus.emit('mission', { kind: 'fail', id: 'crate-surf' }); this.game.hud.toast('SURF OVER', `Buoys ${this.got.filter(Boolean).length}/5 in ${DURATION / 60} minutes`, 3); }
  }

  private capsize() {
    this.capsizes++; this.capsizeT = 1.6;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.lean = 0; this.leanV = 0; this.pitch = 0; this.pitchV = 0;
    this.game.hud.toast('CAPSIZED', '-10 seconds - the current rocks you back', 3);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: _pos.set(this.cx, 1, this.cz) });
  }

  private collect(i: number) {
    this.got[i] = true;
    const n = this.got.filter(Boolean).length;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate surf buoy' });
    this.game.hud.toast(`BUOY ${n}/5`, `+${PAY.job} dollars - upright and rolling`, 3);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _pos.set(BUOYS[i].x, 1, BUOYS[i].z) });
    if (n >= BUOYS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crate surf - all five buoys' });
      this.game.hud.toast('ALL FIVE BUOYS', `+${PAY.gig} dollars clean-surf bonus`, 5);
      this.stop(true);
    }
  }

  private pinPlayer() {
    const p = this.game.player;
    const y = 0.95 + Math.sin(this.game.time * 1.4) * 0.06;
    p.body.setTranslation({ x: this.cx, y, z: this.cz }, false);
    p.position.set(this.cx, y, this.cz);
    p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true; p.facing = this.yaw;
    p.mesh.visible = true; p.mesh.position.set(this.cx, y, this.cz); p.mesh.rotation.y = this.yaw;
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - HOME_Z) ** 2 > NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); return; }
    this.capsizeT = Math.max(0, this.capsizeT - d);
    this.tiltWarnCd = Math.max(0, this.tiltWarnCd - d);
    const inpX = this.game.input.axis('KeyA', 'KeyD');
    const inpY = this.game.input.axis('KeyS', 'KeyW');
    const ramp = 0.55 + 0.45 * (this.got.filter(Boolean).length / BUOYS.length);
    const rockX = (Math.sin(this.game.time * 1.15) * 0.65 + Math.sin(this.game.time * 2.4 + 1.3) * 0.35) * ramp;
    const rockY = (Math.sin(this.game.time * 0.9 + 2.1) * 0.6 + Math.sin(this.game.time * 2.1) * 0.35) * ramp;
    this.leanV += (this.lean * 3.1 + rockX * 1.5 - inpX * 4.6 - this.leanV * 1.15) * d;
    this.lean += this.leanV * d;
    this.pitchV += (this.pitch * 3.1 + rockY * 1.5 - inpY * 4.6 - this.pitchV * 1.15) * d;
    this.pitch += this.pitchV * d;
    if (Math.abs(this.lean) > 1 || Math.abs(this.pitch) > 1) { this.capsize(); return; }
    this.cz += this.dir * 1.5 * d;
    if (this.cz <= Z_LO) { this.cz = Z_LO; this.dir = 1; this.yaw = 0; }
    else if (this.cz >= Z_HI) { this.cz = Z_HI; this.dir = -1; this.yaw = Math.PI; }
    this.cx += (inpX * 2.4 + Math.sin(this.game.time * 0.6) * 0.9 + (CX - this.cx) * 0.12) * d;
    this.cx = clamp(this.cx, CX - 13, CX + 13);
    const next = this.got.indexOf(false);
    if (next >= 0) {
      const b = BUOYS[next];
      if ((b.x - this.cx) ** 2 + (b.z - this.cz) ** 2 < 12.25) {
        if (Math.abs(this.lean) < 0.65 && Math.abs(this.pitch) < 0.65) this.collect(next);
        else if (this.tiltWarnCd <= 0) { this.tiltWarnCd = 2; this.game.hud.toast('TOO TILTED', 'Straighten up before the buoy', 2); }
      }
    }
    const bob = Math.sin(this.game.time * 1.4) * 0.06;
    this.raft.position.set(this.cx, bob, this.cz);
    this.raft.rotation.set(this.capsizeT > 0 ? 1.2 * (this.capsizeT / 1.6) : -this.pitch * 0.55, this.yaw, -this.lean * 0.55);
  }

  update(dt: number) {
    void dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - HOME_Z;
    this.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    this.runGroup.visible = this.active;
    this.greenMat.emissiveIntensity = 0.45 + 0.45 * Math.sin(this.game.time * 1.4); // slow green light
    this.refreshBuoys(this.game.time);
    if (this.active) {
      this.pinPlayer();
      const next = this.got.indexOf(false);
      const n = this.got.filter(Boolean).length;
      if (next >= 0) {
        this.blip.x = BUOYS[next].x; this.blip.z = BUOYS[next].z;
        this.game.frameBlips.push(this.blip);
      } else this.blip.x = this.cx, this.blip.z = this.cz, this.game.frameBlips.push(this.blip);
      const tilt = Math.max(Math.abs(this.lean), Math.abs(this.pitch));
      this.setHud(`CRATE SURF ${n}/5 buoys  ${Math.ceil(this.timeLeft)}s  lean ${tilt < 0.4 ? 'steady' : tilt < 0.75 ? 'leaning' : 'DANGER'} - capsizes ${this.capsizes}`);
      return;
    }
    this.setHud('');
    const p = this.game.player;
    if (this.inHours() && !p.vehicle && !(this.game as any).flying && !this.game.dead
      && (p.position.x - CX) ** 2 + (p.position.z - START_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'crate-surf-start', x: CX, y: 1, z: START_Z, r: 6, priority: 3,
        label: `Start crate surf - ${PAY.job} dollars per buoy, ${PAY.gig} for all five`,
        act: () => this.start(),
      });
    }
    if (this.inHours()) this.game.frameBlips.push(this.blip);
    if (!this.active) {
      this.raft.position.set(CX, Math.sin(this.game.time * 1.4) * 0.05, HOME_Z);
      this.raft.rotation.set(Math.sin(this.game.time * 1.1) * 0.03, 0, Math.cos(this.game.time * 1.3) * 0.03);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, buoys: this.got.filter(Boolean).length, timeLeft: Math.round(this.timeLeft), capsizes: this.capsizes, lean: Math.round(this.lean * 100) / 100, crateX: Math.round(this.cx), crateZ: Math.round(this.cz) };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stop(false);
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.flagMat.dispose();
    this.greenMat.dispose();
    this.buoys.dispose();
    this.nextRing.remove();
    this.hud?.remove();
    delete (this.game as any).crateSurf;
  }
}
