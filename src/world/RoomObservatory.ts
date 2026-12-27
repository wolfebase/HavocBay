/**
 * S3402 — The Bayline Observatory: a stone dome front at (-190, -520), south
 * face toward the street. The dome light is the night: the slit only opens
 * onto one lit star field at a time, so you slew only through the lit slit,
 * not to the brightest star. Open 19:00-02:00. One tap offer at the ring
 * (PAY.petty) starts a 120-second Slit Slew: 6 clean slews through the lit
 * slit pay PAY.job; a closed-slit slew costs 10 s. At rest only an OBSERVATORY
 * sign and a 2.5 m ring at (CX, CZ) show; building, dome and scope appear
 * only while a slew run is live, and disappear when it ends.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Game, System, Blip } from '../core/Game';

const CX = -190, CZ = -520;
const FRONT_Z = CZ + 3; // -517, south face
const SCOPE_X = CX, SCOPE_Z = CZ + 7; // -513, telescope on the terrace
const NEAR = 300;
const FIELDS = ['VENUS FIELD', 'PLEIADES FIELD', 'ORION FIELD', 'LYRA FIELD', 'CYGNUS FIELD', 'ANDROMEDA FIELD'];

export class RoomObservatory implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private activity = new THREE.Group();
  private dome = new THREE.Group();
  private scope = new THREE.Group();
  private domeYaw = 0;
  private targetYaw = 0;
  private slitMat!: THREE.MeshStandardMaterial;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private running = false;
  private left = 0;
  private clean = 0;
  private cycleT = 0;
  private field = 0;

  constructor(private game: Game) {
    (game as any).observatory = this;
    this.group.name = 'observatory';
    this.activity.name = 'observatory-night';
    this.activity.visible = false;
    this.group.add(this.activity);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, x: CX, z: CZ, clean: this.clean, left: Math.ceil(this.left), lit: this.lit() };
  }

  busy() { return this.running; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private lit() { return this.running && this.cycleT < 4; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    };
    const STONE = 0x8f8a7d, DARK = 0x6f6a5e, TRIM = 0xb08d3e, DOOR = 0x1a2430;
    part(new THREE.BoxGeometry(18, 5, 10), STONE, CX, 2.5, CZ - 2);
    part(new THREE.BoxGeometry(18.6, 0.5, 10.6), DARK, CX, 5.25, CZ - 2);
    part(new THREE.BoxGeometry(19, 0.4, 11), TRIM, CX, 0.2, CZ - 2);
    part(new THREE.BoxGeometry(6.4, 3.6, 0.6), DARK, CX, 1.8, FRONT_Z + 0.1);
    part(new THREE.BoxGeometry(2.2, 2.8, 0.3), DOOR, CX, 1.4, FRONT_Z + 0.45);
    part(new THREE.BoxGeometry(7.4, 0.5, 1.2), TRIM, CX, 3.85, FRONT_Z + 0.3);
    for (const s of [-1, 1]) {
      part(new THREE.BoxGeometry(0.8, 5, 0.8), DARK, CX + s * 7.6, 2.5, FRONT_Z + 0.3);
      part(new THREE.BoxGeometry(2.4, 1.8, 0.25), DOOR, CX + s * 4.6, 2.6, FRONT_Z + 0.12);
      part(new THREE.BoxGeometry(2.6, 0.25, 0.35), TRIM, CX + s * 4.6, 3.65, FRONT_Z + 0.15);
    }
    part(new THREE.BoxGeometry(7, 0.25, 2.4), DARK, CX, 0.55, SCOPE_Z - 0.5);
    part(new THREE.BoxGeometry(7, 0.25, 2.4), STONE, CX, 0.32, SCOPE_Z - 0.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.activity.add(mesh);
    }
    // Dome: drum + hemisphere, one slit on the unique emissive material.
    const domeMat = mats.std({ color: 0x3a4d63, metalness: 0.6, roughness: 0.4 });
    this.myMats.push(domeMat);
    this.dome.position.set(CX, 5.5, CZ - 2);
    this.dome.name = 'observatory-dome';
    const drumGeo = new THREE.CylinderGeometry(4.25, 4.35, 0.6, 24);
    const domeGeo = new THREE.SphereGeometry(4.2, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    this.myGeos.push(drumGeo, domeGeo);
    const drum = new THREE.Mesh(drumGeo, domeMat); drum.position.y = -0.1;
    const cap = new THREE.Mesh(domeGeo, domeMat);
    this.dome.add(drum, cap);
    this.slitMat = mats.unique({ color: 0x111111, emissive: 0xffc95a, emissiveIntensity: 0.3, roughness: 0.4 });
    this.myMats.push(this.slitMat);
    const slitGeo = new THREE.BoxGeometry(1.3, 3.4, 0.15);
    this.myGeos.push(slitGeo);
    const slit = new THREE.Mesh(slitGeo, this.slitMat);
    slit.position.set(0, 1.7, 3.55);
    this.dome.add(slit);
    this.activity.add(this.dome);
    // Rest front: one grounded lettered sign south of the ring, nothing else.
    props.add(this.group, 'sign', { x: CX, z: CZ + 3.4, text: 'OBSERVATORY', color: 0xffc95a });
    this.buildScope(domeMat);
    // Night-only dressing: 5 PropKit props, hidden at rest.
    props.add(this.activity, 'neon', { x: CX - 7.2, y: 3.4, z: FRONT_Z + 0.4, text: 'STAR FIELD', color: 0xffc95a });
    props.add(this.activity, 'lamp', { x: CX + 7.6, z: SCOPE_Z + 1.5, color: 0xffc95a });
    props.add(this.activity, 'floodlight', { x: CX - 8.2, z: SCOPE_Z + 2.2, rotY: Math.PI, color: 0x9ad8ff });
    props.add(this.activity, 'desk', { x: CX + 4.6, z: SCOPE_Z + 0.6, rotY: -0.4, text: 'SLIT LOG', color: 0xffc95a });
    props.add(this.activity, 'crates', { x: CX - 4.8, z: SCOPE_Z + 1.4, rotY: 0.3, color: 0x8a6a2a });
  }

  private buildScope(domeMat: THREE.MeshStandardMaterial) {
    this.scope.position.set(SCOPE_X, 0.8, SCOPE_Z);
    this.scope.name = 'observatory-scope';
    const pierGeo = new THREE.CylinderGeometry(0.4, 0.5, 0.9, 10);
    const tubeGeo = new THREE.CylinderGeometry(0.22, 0.3, 3.1, 14); tubeGeo.rotateX(Math.PI / 2);
    const yokeGeo = new THREE.BoxGeometry(0.14, 1.0, 0.5);
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    this.myGeos.push(pierGeo, tubeGeo, yokeGeo, lampGeo);
    const pier = new THREE.Mesh(pierGeo, domeMat); pier.position.y = -0.35;
    const yokeL = new THREE.Mesh(yokeGeo, domeMat); yokeL.position.set(-0.5, 0.4, 0);
    const yokeR = new THREE.Mesh(yokeGeo, domeMat); yokeR.position.set(0.5, 0.4, 0);
    const tube = new THREE.Mesh(tubeGeo, domeMat); tube.position.y = 1.15;
    const lamp = new THREE.Mesh(lampGeo, this.slitMat); lamp.position.set(0, 1.85, 1.45);
    this.scope.add(pier, yokeL, yokeR, tube, lamp);
    this.activity.add(this.scope);
  }

  private startNight() {
    if (this.running || !charge(this.game, PAY.petty, 'observatory slit slew')) {
      if (!this.running) this.game.hud.toast('SLIT SLEW', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.left = 120; this.clean = 0; this.field = 0; this.cycleT = 0;
    this.targetYaw = 0; this.domeYaw = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'observatory-slit-slew', text: 'Slew 6 star fields through the lit slit' });
    this.game.hud.toast('SLIT SLEW', `120 s — slew only when the slit is lit, 6 fields`);
  }

  private doSlew() {
    if (!this.running) return;
    if (this.lit()) {
      this.clean++;
      this.game.bus.emit('toast', { big: `CLEAN SLEW ${this.clean}/6`, small: FIELDS[this.field] });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(SCOPE_X, 1, SCOPE_Z) });
      if (this.clean >= 6) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'pass', id: 'observatory-slit-slew' });
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'observatory slit slew' });
        this.game.hud.toast('NIGHT BANKED', `6 clean slews — ${PAY.job} dollars`);
        this.setHud('');
        return;
      }
      this.field++;
      this.targetYaw += Math.PI / 3;
      this.cycleT = 0;
    } else {
      this.left -= 10;
      this.game.hud.toast('CLOSED SLIT', 'Slew wasted — 10 s lost. Wait for the light.');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(SCOPE_X, 1, SCOPE_Z) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    const night = this.open();
    if (this.running) {
      this.left -= dt;
      this.cycleT += dt;
      if (this.cycleT >= 7) this.cycleT -= 7;
      if (this.left <= 0) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'observatory-slit-slew' });
        this.game.hud.toast('NIGHT LOST', `${this.clean}/6 clean slews — the slit goes dark`);
        this.setHud('');
      } else {
        this.setHud(`SLIT SLEW ${this.clean}/6 — ${this.lit() ? 'LIT — SLEW NOW' : 'SLIT CLOSED'} — ${Math.ceil(this.left)} s`);
      }
      this.domeYaw += (this.targetYaw - this.domeYaw) * Math.min(1, 2.5 * dt);
      this.scope.rotation.y = this.domeYaw;
      this.slitMat.emissiveIntensity = this.lit() ? 2.4 : 0.15;
    } else {
      this.domeYaw += dt * 0.03;
      this.slitMat.emissiveIntensity = night ? 0.6 + this.game.gfx.night : 0.15;
    }
    this.dome.rotation.y = this.domeYaw;
    this.activity.visible = this.running;
    if (pd > 60 || this.game.player.vehicle || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (pd < 60) this.game.frameBlips.push(this.blip);
    if (this.running) {
      if (Math.hypot(p.x - SCOPE_X, p.z - SCOPE_Z) < 4.5) (this.game as any).interact?.offer({
        id: 'observatory-slew', x: SCOPE_X, y: 1, z: SCOPE_Z, r: 4.5, priority: 4,
        label: this.lit() ? `Slew through the lit slit — ${this.clean}/6` : 'Slew through closed slit — loses 10 s',
        act: () => this.doSlew(),
      });
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) >= 4.5) { this.setHud(''); return; }
    if (!night) {
      (this.game as any).interact?.offer({
        id: 'observatory-closed', x: CX, y: 1, z: CZ, r: 4.5, priority: 2,
        label: 'Observatory closed (19:00-02:00)', act: () => {},
      });
      return;
    }
    this.setHud(`SLIT SLEW — ${PAY.petty} dollars, 6 lit slews pay ${PAY.job}`);
    (this.game as any).interact?.offer({
      id: 'observatory-slit-slew', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
      label: `Slew the slit night — ${PAY.petty} dollars, 6 slews`,
      act: () => this.startNight(),
    });
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).observatory;
  }
}
