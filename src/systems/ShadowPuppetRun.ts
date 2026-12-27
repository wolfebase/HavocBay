import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 340, CZ = 369; // front: pavement east of street x = 328, ground y 0
const NEAR = 300;
const SHOW_S = 120, NEED = 6, POSE_HOLD = 1, OFF_PENALTY = 10;
const DING = '/assets/audio/kenney-interface-sounds/confirmation_001.ogg';
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

interface Puppet { mesh: THREE.Mesh; phase: number; amp: number; speed: number }

export class ShadowPuppetRun implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private poses = 0;
  private timeLeft = SHOW_S;
  private t = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip = { x: CX, z: CZ, color: '#ff4d9d', size: 9 };
  private ring: InstHandle | null = null;
  private marker: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private screenMat: THREE.MeshStandardMaterial;
  private shadows: Puppet[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private featuredU = 0; private featuredV = 0; private featuredOn = true;

  constructor(private game: Game) {
    (game as any).shadowPuppetRun = this;
    this.group.name = 'shadow-puppet-theatre';
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x554433, emissive: 0xffc37a, emissiveIntensity: 1.2, roughness: 0.5 });
    this.screenMat = mats.unique({ color: 0xfff2d8, emissive: 0xffd9a0, emissiveIntensity: 0.55, roughness: 0.9 });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'shadow', name: 'SHADOW', glyph: 'S', bg: '#4a1030',
      rows: () => [{ t: 'Shadow Puppet Theatre', s: this.running ? `${this.poses}/${NEED} poses - ${Math.max(0, Math.ceil(this.timeLeft))}s` : `Show pays ${PAY.job} dollars for ${NEED} poses`, c: '#ff8ac2' },
        { t: 'Start the show', s: `${PAY.petty} dollars a pose`, act: () => this.start() }],
    });
  }

  busy() { return this.running; }
  stop() { this.stopShow(false); }
  start() { this.startShow(); }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.applyMatrix4(_m.makeRotationFromEuler(_e.set(rx, ry, rz)));
    g.translate(x, y, z);
    this.myGeos.push(g);
    return g;
  }

  private build() {
    // Wooden theatre: posts, top beam, feet, bracing, lamp house and three puppet rods (one merged mesh).
    const wood: THREE.BufferGeometry[] = [];
    wood.push(this.box(0.22, 3.8, 0.22, CX, 1.9, CZ - 2.9));
    wood.push(this.box(0.22, 3.8, 0.22, CX, 1.9, CZ + 2.9));
    wood.push(this.box(0.24, 0.3, 6.2, CX, 3.95, CZ));
    wood.push(this.box(0.24, 0.24, 6.2, CX, 0.18, CZ));
    wood.push(this.box(0.7, 0.16, 0.7, CX, 0.08, CZ - 2.9));
    wood.push(this.box(0.7, 0.16, 0.7, CX, 0.08, CZ + 2.9));
    wood.push(this.box(0.16, 0.16, 0.5, CX - 0.14, 1.4, CZ - 2.9, 0, 0, 0.5));
    wood.push(this.box(0.16, 0.16, 0.5, CX - 0.14, 1.4, CZ + 2.9, 0, 0, -0.5));
    // Lamp house behind the screen (east side), lamp head pointing west.
    wood.push(this.box(1.1, 2.0, 3.4, CX + 1.3, 1.0, CZ));
    wood.push(this.box(1.3, 0.18, 3.7, CX + 1.3, 2.1, CZ));
    wood.push(this.box(0.5, 0.5, 0.5, CX + 0.55, 1.9, CZ));
    // Three puppet rods reaching from the lamp house over the screen.
    for (let i = 0; i < 3; i++) {
      const z = CZ - 1.6 + i * 1.6;
      wood.push(this.box(1.6, 0.07, 0.07, CX + 0.35, 2.35 + i * 0.12, z));
      wood.push(this.box(0.07, 0.55, 0.07, CX - 0.35, 2.1 + i * 0.12, z));
    }
    const woodGeo = mergeGeometries(wood, false);
    if (woodGeo) {
      const mesh = new THREE.Mesh(woodGeo, mats.std({ color: 0x7a4a26, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Screen: warm-white cloth facing west (-x), slightly in front of the posts.
    const screenGeo = new THREE.PlaneGeometry(5.6, 3.4);
    screenGeo.rotateY(-Math.PI / 2);
    this.myGeos.push(screenGeo);
    const screen = new THREE.Mesh(screenGeo, this.screenMat);
    screen.position.set(CX - 0.14, 1.95, CZ);
    screen.matrixAutoUpdate = false; screen.updateMatrix();
    this.group.add(screen);
    // Lamp head: one unique emissive material, pulsed in update().
    const lampGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.6, 10).toNonIndexed();
    lampGeo.rotateZ(Math.PI / 2);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 0.3, 1.9, CZ);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
    // Three puppet silhouettes dancing on the screen (flat, facing west).
    for (let i = 0; i < 3; i++) {
      const parts: THREE.BufferGeometry[] = [];
      const y = 1.95, z = CZ;
      const body = new THREE.BoxGeometry(0.08, 0.85, 0.42).toNonIndexed(); body.translate(0, y, z);
      const head = new THREE.BoxGeometry(0.08, 0.3, 0.3).toNonIndexed(); head.translate(0, y + 0.58, z);
      const armL = new THREE.BoxGeometry(0.08, 0.1, 0.55).toNonIndexed(); armL.translate(0, y + 0.32, z - 0.32);
      const armR = new THREE.BoxGeometry(0.08, 0.1, 0.55).toNonIndexed(); armR.translate(0, y + 0.32, z + 0.32);
      parts.push(body, head, armL, armR);
      for (const p of parts) this.myGeos.push(p);
      const geo = mergeGeometries(parts, false);
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1a0f18, roughness: 0.9 }));
      this.group.add(mesh);
      this.shadows.push({ mesh, phase: i * 2.1, amp: 1.5 + i * 0.35, speed: 0.7 + i * 0.28 });
    }
    // PropKit dressing: at most 6, all on the pavement (x >= 338, 10 m off the 328 road).
    props.add(this.group, 'neon', { x: CX, y: 4.7, z: CZ, rotY: -Math.PI / 2, text: 'PUPPET', color: 0xff4d9d });
    props.add(this.group, 'lamp', { x: 338.2, z: CZ + 3.6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 341.6, z: CZ - 4.2, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'stall', { x: 340.6, z: CZ + 4.6, rotY: -Math.PI / 2, text: 'PUPPET', color: 0xff4d9d });
    props.add(this.group, 'sign', { x: 338.4, z: CZ - 3.8, rotY: -Math.PI / 2, text: 'PUPPET\nSHOW', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: 341.8, z: CZ + 4.4, rotY: 0.15 });
    this.ring = inst.add('ring', { x: CX - 2.2, y: 0.05, z: CZ, scale: 2.5, color: 0xff8ac2, owner: this.group });
    this.marker = inst.add('sphere', { x: CX - 0.3, y: 1.95, z: CZ, scale: 0.18, color: 0x35e0ff, owner: this.group });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startShow() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.poses = 0; this.timeLeft = SHOW_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-puppet-show', text: `Pose ${NEED} times on the screen` });
    this.game.hud.toast('PUPPET SHOW', `${NEED} on-screen poses pay ${PAY.job} dollars`);
    (this.game as any).audio?.play(DING, { volume: 0.5 });
  }

  private stopShow(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'shadow-puppet-show' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow puppet show' });
      this.game.hud.toast('SHOW BANKED', `+${PAY.job} dollars`);
    } else if (this.poses > 0) {
      this.game.hud.toast('SHOW OVER', `${this.poses}/${NEED} poses - petty pay kept`);
    }
    this.setHud('');
  }

  private pose() {
    if (!this.running || this.disposed) return;
    if (this.featuredOn) {
      this.poses++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shadow puppet pose' });
      this.game.hud.toast(`POSE ${this.poses}/${NEED}`, `+${PAY.petty} dollars - shadow on screen`);
      (this.game as any).audio?.play(DING, { volume: 0.5 });
      if (this.poses >= NEED) this.stopShow(true);
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - OFF_PENALTY);
      this.game.hud.toast('OFF SCREEN', `-${OFF_PENALTY}s - move the puppet back onto the screen`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.t += d;
    const p = this.game.player.position;
    // Shadows dance: each silhouette drifts on the screen, the featured one also
    // follows the player stepping east/west and along the pavement.
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900;
    const steerX = playerNear ? Math.max(-1, Math.min(1, (p.z - CZ) / 6)) : 0;
    const steerY = playerNear ? Math.max(-1, Math.min(1, (CX - p.x) / 6)) : 0;
    for (let i = 0; i < this.shadows.length; i++) {
      const s = this.shadows[i];
      const u = Math.sin(this.t * s.speed + s.phase) * 0.85 + (i === 0 ? steerX * 0.35 : 0);
      const v = Math.cos(this.t * s.speed * 0.83 + s.phase * 1.3) * 0.7 + (i === 0 ? steerY * 0.3 : 0);
      if (i === 0) {
        this.featuredU = u; this.featuredV = v;
        this.featuredOn = Math.abs(u) < 0.95 && Math.abs(v) < 0.95;
      }
      s.mesh.position.set(-0.3, v * 1.4, u * 2.5);
      s.mesh.rotation.y = Math.sin(this.t * s.speed * 1.7 + s.phase) * 0.35;
    }
    if (this.marker) {
      this.marker.set(CX - 0.3, 1.95 + this.featuredV * 1.4, CZ + this.featuredU * 2.5, this.featuredOn ? 0.2 : 0.13);
      this.marker.setColor(this.featuredOn ? 0x35e0ff : 0xff4433);
    }
    // Lamp pulse on the one unique emissive material; warmer/brighter at night.
    const h = (this.game.gfx as any)?.timeOfDay;
    const night = typeof h === 'number' && (h < 6 || h >= 18);
    const pulse = 0.9 + Math.sin(this.t * 3.1) * 0.35 + (night ? 0.5 : 0);
    this.lampMat.emissiveIntensity = pulse;
    this.screenMat.emissiveIntensity = (night ? 0.85 : 0.45) + Math.sin(this.t * 3.1) * 0.06;
    if (this.ring) this.ring.setColor(this.running ? 0x35e0ff : 0xff8ac2);
    if (this.running || (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead) {
      if (!this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 26) {
        (this.game as any).interact?.offer({
          id: 'shadow-puppet-show', x: CX - 2, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Start puppet show - ${NEED} poses, ${PAY.job} dollars`,
          act: () => this.startShow(),
        });
      } else if (this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 26) {
        (this.game as any).interact?.offer({
          id: 'shadow-puppet-pose', x: CX - 2, y: 1, z: CZ, r: 4.5, priority: 5, hold: POSE_HOLD,
          label: this.featuredOn ? `Pose on screen - +${PAY.petty} dollars` : `Pose off screen - costs ${OFF_PENALTY}s`,
          act: () => this.pose(),
        });
      }
    }
    if (!this.running) { this.setHud(''); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stopShow(false); return; }
    this.setHud(`PUPPET ${this.poses}/${NEED} - ${Math.ceil(this.timeLeft)}s - shadow ${this.featuredOn ? 'ON' : 'OFF'} screen`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, poses: this.poses, need: NEED, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), featuredOn: this.featuredOn, featuredU: +this.featuredU.toFixed(2), featuredV: +this.featuredV.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.ring = null;
    this.marker?.remove(); this.marker = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose(); this.screenMat.dispose();
    this.hud?.remove();
    delete (this.game as any).shadowPuppetRun;
  }
}
