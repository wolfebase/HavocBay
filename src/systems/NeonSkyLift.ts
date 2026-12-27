/**
 * S3685 - The Neon Strip sky-lift: the gondola hums, you ride the hum.
 * The cable is the ride: a gondola only climbs a span while its cable hums
 * under load. Hold 1 s on the hum to bank PAY.petty per span; a slack cable
 * costs a 10 s hold and pays nothing. Six hum spans pay PAY.job and, on a
 * clean (all-hum) ride, clear 25 heat. Two towers on the pavement west of
 * street x = 0, gondola between them, one attendant.
 * S4019 cable merge: standing parts = one vertex-colour mesh, glow (cable +
 * lamps) = one mesh, sign = one material, gondola = its own merged mesh.
 * Only 3 materials are created in this file; all parts stay visible on
 * approach, and update() returns at once when the camera is over 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -12, Z0 = 262, Z1 = 298; // towers at z 262 / 298, cable along z
const SPANS = 6, RIDE_S = 180, HUM_CYCLE = 12, HUM_ON = 8;
const FAR = 300, KEEP = 60; // far: no work; never hide within KEEP of camera/player

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo.toNonIndexed();
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(coloured(g, color));
}

export class NeonSkyLift implements System {
  static anchor = { x: -12, z: 280, r: 50 };
  private group = new THREE.Group();
  private restRing: ReturnType<typeof inst.add> | null = null;
  private gondola: THREE.Mesh | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private humRing: ReturnType<typeof inst.add> | null = null;
  private attendant: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: 280, color: '#35e0ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private rideT = 0;
  private span = 0;
  private humSpans = 0;
  private slackSpans = 0;
  private hum = false;
  private humAcc = 0;
  private tween = 0; // >0 while the gondola glides to the next span
  private fromZ = Z0; private toZ = Z0; private fromY = 3; private toY = 3;
  private gz = Z0; private gy = 3;
  private lastGx = NaN; private lastGy = NaN; private lastRot = NaN; // last gondola write
  private lastGlow = -1; private lastHumRingVis = false; private lastHumRingScale = -1;

  constructor(private game: Game) {
    (game as any).neonSkyLift = this;
    this.group.name = 'neon-sky-lift';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'skylift', name: 'SKY LIFT', glyph: 'S', bg: '#0b3d4d',
      rows: () => [
        { t: 'Neon Strip sky-lift', s: this.active ? `Span ${this.span}/6 - ${this.hum ? 'cable humming' : 'cable slack'}` : 'Open - ride the hum', c: '#7ee9ff' },
        { t: this.active ? 'Climb a span' : 'Start a ride', s: this.active ? (this.hum ? 'Hold 1 s on the hum' : 'Slack: 10 s hold') : `${PAY.petty} dollars`, act: () => { if (this.active) this.climb(); else this.start(); } },
      ],
    });
  }

  private build() {
    // Material 1: one shared vertex-colour material for every standing part
    // and for the gondola's own merged mesh.
    const staticMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
    // Material 2: glow - cable runs, tower trim and cable lamps, one mesh.
    this.glowMat = mats.uniqueBasic({ vertexColors: true, transparent: true, opacity: 0.5 });
    // Material 3: the sign face (emissive; pulses are not needed, so it is static).
    this.signMat = mats.unique({ color: 0x06121a, emissive: 0x35e0ff, emissiveIntensity: 1.1, roughness: 0.5 });
    // Spare (4th) material: not needed - all standing parts share staticMat.

    const parts: THREE.BufferGeometry[] = [];
    for (const tz of [Z0, Z1]) {
      box(parts, 1.1, 14, 1.1, CX - 1.4, 7, tz - 1.4, 0x3a454e);
      box(parts, 1.1, 14, 1.1, CX + 1.4, 7, tz - 1.4, 0x3a454e);
      box(parts, 1.1, 14, 1.1, CX - 1.4, 7, tz + 1.4, 0x3a454e);
      box(parts, 1.1, 14, 1.1, CX + 1.4, 7, tz + 1.4, 0x3a454e);
      // cross-braces between the legs
      box(parts, 0.22, 0.22, 3.0, CX - 1.4, 4, tz, 0x565f66);
      box(parts, 0.22, 0.22, 3.0, CX + 1.4, 4, tz, 0x565f66);
      box(parts, 3.0, 0.22, 0.22, CX, 8, tz - 1.4, 0x565f66);
      box(parts, 3.0, 0.22, 0.22, CX, 8, tz + 1.4, 0x565f66);
      box(parts, 3.4, 0.7, 3.4, CX, 14.2, tz, 0x222a31);
      box(parts, 3.6, 0.5, 3.6, CX, 0.25, tz, 0x565f66);
      box(parts, 1.6, 1.0, 1.6, CX, 15.2, tz, 0x8a2be2);
      box(parts, 0.5, 0.5, 0.5, CX - 0.6, 15.2, tz, 0x8a2be2);
      box(parts, 0.5, 0.5, 0.5, CX + 0.6, 15.2, tz, 0x8a2be2);
    }
    const towerGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (towerGeo) {
      const mesh = new THREE.Mesh(towerGeo, staticMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Glow mesh: two cable runs along z plus lamps and trim. Static, so its
    // matrix is written once; only the material opacity pulses with the hum.
    const glow: THREE.BufferGeometry[] = [];
    for (const ox of [-0.35, 0.35]) box(glow, 0.16, 0.16, Z1 - Z0, CX + ox, 14, (Z0 + Z1) / 2, 0x35e0ff);
    for (let i = 1; i < 6; i++) box(glow, 0.35, 0.35, 0.35, CX, 13.9, Z0 + i * 6, 0xffd23f);
    for (const tz of [Z0, Z1]) {
      box(glow, 0.25, 0.25, 3.0, CX, 10.5, tz, 0x35e0ff, 0.6);
      box(glow, 0.25, 0.25, 3.0, CX, 10.5, tz, 0x35e0ff, -0.6);
      box(glow, 0.5, 0.5, 0.5, CX - 0.6, 15.2, tz, 0x35e0ff);
      box(glow, 0.5, 0.5, 0.5, CX + 0.6, 15.2, tz, 0x35e0ff);
    }
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      const mesh = new THREE.Mesh(glowGeo, this.glowMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Sign: dark backing in the standing mesh, emissive face in signMat.
    const signParts: THREE.BufferGeometry[] = [];
    box(signParts, 0.2, 3.6, 1.4, CX, 5.2, 255.5, 0x11181e, Math.PI / 2);
    const signGeo = mergeGeometries(signParts, false);
    signParts.forEach((g) => g.dispose());
    if (signGeo) {
      const backing = new THREE.Mesh(signGeo, staticMat);
      backing.matrixAutoUpdate = false; backing.updateMatrix();
      this.group.add(backing);
    }
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.24, 3.2, 1.1), this.signMat);
    face.position.set(CX, 5.2, 255.5); face.rotation.y = Math.PI / 2;
    face.matrixAutoUpdate = false; face.updateMatrix();
    this.group.add(face);

    // Gondola: its own merged mesh on the shared standing material, so it
    // can travel along the cable while everything else stays put.
    const gp: THREE.BufferGeometry[] = [];
    box(gp, 2.0, 1.7, 2.4, 0, 0.9, 0, 0x0e3a4d);
    box(gp, 2.2, 0.22, 2.6, 0, 1.85, 0, 0xff2266);
    box(gp, 1.8, 0.8, 0.1, 0, 1.15, 1.22, 0x9fe8ff);
    box(gp, 1.8, 0.8, 0.1, 0, 1.15, -1.22, 0x9fe8ff);
    box(gp, 0.1, 0.8, 2.2, 1.02, 1.15, 0, 0x9fe8ff);
    box(gp, 0.1, 0.8, 2.2, -1.02, 1.15, 0, 0x9fe8ff);
    box(gp, 0.18, 1.6, 0.18, -0.7, 2.7, 0, 0x2a343c);
    box(gp, 0.18, 1.6, 0.18, 0.7, 2.7, 0, 0x2a343c);
    box(gp, 1.6, 0.18, 0.4, 0, 3.55, 0, 0x2a343c);
    box(gp, 0.5, 0.5, 0.5, 0, 3.85, 0, 0xffd23f);
    const gondGeo = mergeGeometries(gp, false);
    gp.forEach((g) => g.dispose());
    if (gondGeo) {
      this.gondola = new THREE.Mesh(gondGeo, staticMat);
      this.gondola.castShadow = false;
      this.gondola.position.set(CX, 3, Z0);
      this.group.add(this.gondola);
    }
    this.humRing = inst.add('ring', { x: CX, y: 14.1, z: 280, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: 264, scale: 1.5, color: 0x35e0ff, owner: this.group });
    props.add(this.group, 'lamp', { x: -11, z: 270 });
    props.add(this.group, 'floodlight', { x: -13.5, z: 293, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: -10.5, z: 265, color: 0x8a5a3a });
    this.attendant = new CharacterModel(MODELS.man);
    this.attendant.applyLook(randomLook('worker', false, () => 0.31));
    this.attendant.object.position.set(CX - 1.5, 0, 264.5);
    this.attendant.object.rotation.y = Math.PI / 2;
    this.attendant.whenReady.then(() => this.attendant?.play('idle', 0)).catch(() => {});
    this.group.add(this.attendant.object);
  }

  private setVisible(v: boolean) {
    if (this.group.visible !== v) this.group.visible = v;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sky lift ride')) this.game.hud.toast('SKY LIFT', 'Ride started on credit - the hum is free');
    this.active = true; this.rideT = RIDE_S; this.span = 0; this.humSpans = 0; this.slackSpans = 0;
    this.tween = 0; this.gz = Z0; this.gy = 3; this.fromZ = this.toZ = Z0; this.fromY = this.toY = 3;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-sky-lift', text: 'Ride the hum' });
    this.game.hud.toast('SKY LIFT', 'Climb on the hum - hold the prompt');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'neon-sky-lift' });
  }

  private climb() {
    if (!this.active || this.tween > 0 || this.span >= SPANS) return;
    const onHum = this.hum;
    this.span++;
    this.fromZ = this.gz; this.fromY = this.gy;
    this.toZ = Z0 + this.span * 6; this.toY = 3 + (this.span / SPANS) * 8;
    this.tween = 1.15;
    if (onHum) {
      this.humSpans++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sky lift hum span' });
      this.game.hud.toast('HUM SPAN', `+${PAY.petty} dollars - ${this.humSpans} of ${SPANS}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 4, this.gz) });
    } else {
      this.slackSpans++;
      this.game.hud.toast('SLACK SPAN', 'No hum, no pay - wait for the hum');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 4, this.gz) });
    }
    if (this.span >= SPANS) this.finish();
  }

  private finish() {
    this.active = false;
    const clean = this.humSpans >= SPANS;
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean sky lift ride' });
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.hud.toast('CLEAN RIDE', `+${PAY.job} dollars - 25 heat cleared`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-sky-lift' });
    } else {
      this.game.hud.toast('RIDE DONE', `${this.humSpans} of ${SPANS} spans on the hum`);
      this.game.bus.emit('mission', { kind: clean ? 'pass' : 'fail', id: 'neon-sky-lift' });
    }
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - 280;
    const camSq = dcx * dcx + dcz * dcz;
    const p0 = this.game.player.position;
    const playerSq = (p0.x - CX) ** 2 + (p0.z - 280) ** 2;
    // First line of work: over 300 m from the camera, and the player is not
    // within KEEP of the lift (the player ride never counts as far), do nothing.
    if (camSq > FAR * FAR && playerSq > KEEP * KEEP) { this.setVisible(false); return; }
    this.setVisible(true);
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      if (this.attendant && camSq < 120 * 120) this.attendant.update(d);
      if (this.gondola) { // idle sway at the south tower, written only on change
        this.gy = 3 + Math.sin(this.game.time * 0.8) * 0.12;
        const rot = Math.sin(this.game.time * 0.9) * 0.02;
        if (this.gy !== this.lastGy || this.gz !== this.lastGx || rot !== this.lastRot) {
          this.gondola.position.set(CX, this.gy, this.gz);
          this.gondola.rotation.z = rot;
          this.lastGx = this.gz; this.lastGy = this.gy; this.lastRot = rot;
        }
      }
      if (this.glowMat && this.lastGlow !== 0.35) { this.glowMat.opacity = 0.35; this.lastGlow = 0.35; }
      if (this.humRing && this.lastHumRingVis) { this.humRing.setVisible(false); this.lastHumRingVis = false; }
      if (!this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - 264) ** 2 < 36) (this.game as any).interact?.offer({
        id: 'neon-sky-lift-ride', x: CX, y: 1, z: 264, r: 4.5, priority: 5,
        label: `Ride the SKY LIFT - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      return;
    }
    if (this.attendant && camSq < 120 * 120) this.attendant.update(d);
    if (this.gondola) {
      if (this.tween > 0) {
        this.tween -= d;
        const k = 1 - Math.max(0, this.tween) / 1.15;
        this.gz = this.fromZ + (this.toZ - this.fromZ) * k;
        this.gy = this.fromY + (this.toY - this.fromY) * k;
        if (this.tween <= 0) { this.gz = this.toZ; this.gy = this.toY; }
      }
      const rot = this.tween > 0 || this.gz !== this.lastGx ? Math.sin(this.game.time * 0.9) * 0.02 : this.lastRot;
      if (this.gz !== this.lastGx || this.gy !== this.lastGy || rot !== this.lastRot) {
        this.gondola.position.set(CX, this.gy, this.gz);
        this.gondola.rotation.z = rot;
        this.lastGx = this.gz; this.lastGy = this.gy; this.lastRot = rot;
      }
    }
    if (this.glowMat) {
      const want = this.hum ? 0.55 + Math.sin(this.game.time * 28) * 0.3 : 0.35;
      if (Math.abs(want - this.lastGlow) > 0.01) { this.glowMat.opacity = want; this.lastGlow = want; }
    }
    if (this.humRing) {
      const vis = this.hum;
      if (vis !== this.lastHumRingVis) { this.humRing.setVisible(vis); this.lastHumRingVis = vis; }
      if (vis) {
        const scale = 2.5 + Math.sin(this.game.time * 6) * 0.4;
        if (Math.abs(scale - this.lastHumRingScale) > 0.01) { this.humRing.set(CX, 14.1, this.gz, scale); this.lastHumRingScale = scale; }
      }
    }
    // Live ride: hum check 10 Hz only.
    this.humAcc += d;
    if (this.humAcc >= 0.1) {
      this.humAcc = 0;
      this.hum = (this.game.time % HUM_CYCLE) < HUM_ON;
    }
    this.rideT -= d;
    if (this.rideT <= 0) { this.stop(); return; }
    this.game.frameBlips.push(this.blip);
    const nearGondola = !this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - this.gz) ** 2 < 49;
    if (nearGondola && this.tween <= 0 && this.span < SPANS) {
      (this.game as any).interact?.offer({
        id: 'neon-sky-lift-span', x: CX, y: 1, z: this.gz, r: 6, priority: 6,
        hold: this.hum ? 1 : 10,
        label: this.hum ? `Hold - climb a span on the hum (+${PAY.petty})` : 'Slack cable - hold 10 s to climb',
        act: () => this.climb(),
      });
    }
    this.setHud(`SKY LIFT ${this.span}/${SPANS} spans - ${this.hum ? 'HUMMING' : 'SLACK'} - ${Math.ceil(this.rideT)}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, span: this.span, hum: this.hum, humSpans: this.humSpans, rideT: Math.ceil(this.rideT) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.humRing?.remove(); this.humRing = null;
    this.restRing?.remove(); this.restRing = null;
    this.game.gfx.scene.remove(this.group);
    this.glowMat?.dispose(); this.glowMat = null;
    this.signMat?.dispose(); this.signMat = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).neonSkyLift;
  }
}
