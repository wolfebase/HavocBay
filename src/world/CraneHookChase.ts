/**
 * S1059 Crane Hook Chase - swing the load, drop it on the rival.
 * The quay crane at (-631, 380) (QuayCrane, when streamed in; otherwise a
 * merged fallback crane built here) becomes a weapon: on foot at the mast,
 * 08:00-18:00, start a 4-minute chase. Four rival cars drive the ring
 * around the mast in order. A/D swings the hook, hold 1 s to lift a
 * container, then hold to release it onto the blipped rival - PAY.petty
 * each, double within 3 m, +25% while wanted, PAY.big for all four. The
 * load sways wider every 20 s (dropping mid-sway costs 10 s) and each
 * scored drop makes the next rival 0.5 m/s faster.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -631, CZ = 380;
const R = 14;                 // hook orbit radius (matches QuayCrane)
const RING_R = 15;           // rival ring radius
const DURATION = 240, HOLD = 1, DROP_HOLD = 0.5;
const FAR = 300;               // update() returns on its first line past this; nothing is hidden
const OPEN_H = 8, CLOSE_H = 18;
const JIB_H = 16, CABLE_MIN = 4, CABLE_MAX = 13.5;
const CON_W = 6, CON_H = 2.6, CON_D = 2.4;
const PICK = [-0.9, -0.3, 0.3, 0.9];
const CAR_COLS = [0xa8382a, 0x1e5a9a, 0xd8b02a, 0x6a3a7a]; // Docks.ts container colours
const BASE_SPEED = 5;        // m/s, +0.5 per scored drop

export class CraneHookChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private fallback = new THREE.Group(); // merged crane, hidden when QuayCrane is live
  private dyn = new THREE.Group();      // hook, cable, container
  private ring!: InstHandle;
  private cable!: THREE.Mesh;
  private hook!: THREE.Mesh;
  private container!: THREE.Mesh;
  private containerMat!: THREE.MeshStandardMaterial;
  private staticMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }); // all standing parts, one mesh
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4040', size: 10 };
  private disposed = false;
  private visible = false;
  // change-only write caches (NaN = not written yet)
  private lastCableLen = NaN; private lastHookX = NaN; private lastHookZ = NaN;
  private contX = NaN; private contY = NaN; private contZ = NaN; private contRot = NaN;
  private ringShown: boolean | null = null; private ringColor = -1;

  private active = false;
  private phase: 'lift' | 'carry' | 'fall' = 'lift';
  private idx = 0;            // next target, 0..4
  private timeLeft = 0;
  private elapsed = 0;
  private angle = PICK[0];    // player-controlled hook angle
  private cableLen = CABLE_MAX;
  private swayPhase = 0;
  private swayTier = 0;
  private rival: Vehicle | null = null;
  private rivalAng = 0;
  private rivalSpeed = BASE_SPEED;
  private fallX = 0; private fallZ = 0; private fallY = 0; private fallVy = 0;
  private pendingDist = 99;   // drop-to-rival distance captured at release
  private pendingMidSwing = false;
  private restageT = 0;

  constructor(private game: Game) {
    (game as any).craneHookChase = this;
    this.group.name = 'crane-hook-chase';
    this.fallback.name = 'crane-hook-chase-fallback';
    this.dyn.name = 'crane-hook-chase-dyn';
    this.group.add(this.fallback);
    this.group.add(this.dyn);
    this.dyn.visible = false; // hook, cable and container: run only
    game.gfx.scene.add(this.group);
    this.buildFallbackCrane();
    this.buildHookKit();
    const hp = this.orbit(0);
    this.ring = inst.add('ring', { x: hp.x, y: 0.06, z: hp.z, scale: 4, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, phase: this.phase, dropped: this.idx,
      timeLeft: this.active ? Math.ceil(this.timeLeft) : 0, hoursOpen: this.hoursOpen(),
      swayTier: this.swayTier, hasRival: !!this.rival,
      angle: +this.angle.toFixed(2), rivalSpeed: +this.rivalSpeed.toFixed(1),
    };
  }

  // ---- helpers ------------------------------------------------------------
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private orbit(a: number) { const w = a - Math.PI / 2; return { x: CX + Math.sin(w) * R, z: CZ + Math.cos(w) * R }; } // angle 0 = west, over the water
  private effAngle() { return this.angle + Math.sin(this.swayPhase) * (0.12 + this.swayTier * 0.13); }
  private atCab() {
    const p = this.game.player;
    return !p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) });
  }
  private wantedBonus() { return (this.game.wanted?.level ?? 0) > 0; }

  // ---- build --------------------------------------------------------------
  private tintedBox(list: THREE.BufferGeometry[], w: number, h: number, d: number,
    x: number, y: number, z: number, yaw: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    this.paint(g, hex);
    list.push(g.toNonIndexed());
  }
  // Crane parts are authored in jib-local coords (jib along +z, angle 0 west
  // like QuayCrane); rotate -90 deg about the mast, then shift to world.
  private craneBox(list: THREE.BufferGeometry[], w: number, h: number, d: number,
    lx: number, ly: number, lz: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(lx, ly, lz);
    g.rotateY(-Math.PI / 2);
    g.translate(CX, 0, CZ);
    this.paint(g, hex);
    list.push(g.toNonIndexed());
  }
  private paint(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  private buildFallbackCrane() {
    // One merged mesh, one shared vertex-colour material: quay strip, hook
    // frame (mast + jib + counter-jib) and every standing container / crate.
    // Hidden only when QuayCrane is live; hook and cable stay separate.
    const p: THREE.BufferGeometry[] = [];
    this.tintedBox(p, 20, 0.25, 44, CX - 3, 0.12, CZ, 0, 0x7d7a72); // quay strip only, as QuayCrane
    for (const s of [-8, 8]) this.tintedBox(p, 20, 0.04, 0.35, CX - 3, 0.28, CZ + s, 0, 0x8a7a3a);
    for (const [dx, dz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]] as const)
      this.craneBox(p, 0.55, JIB_H, 0.55, dx, JIB_H / 2, dz, 0xb8622a);
    for (let y = 2.4; y < JIB_H; y += 2.8) {
      this.craneBox(p, 3.3, 0.3, 0.3, 0, y, -1.4, 0x9a4f1e);
      this.craneBox(p, 3.3, 0.3, 0.3, 0, y, 1.4, 0x9a4f1e);
      this.craneBox(p, 0.3, 0.3, 3.3, -1.4, y, 0, 0x9a4f1e);
      this.craneBox(p, 0.3, 0.3, 3.3, 1.4, y, 0, 0x9a4f1e);
    }
    this.craneBox(p, 4.2, 0.5, 4.2, 0, 0.45, 0, 0x39424a);
    // jib along local +z (angle 0, west), counter-jib behind
    for (const dx of [-0.7, 0.7]) this.craneBox(p, 0.35, 0.35, 18, dx, JIB_H + 0.6, 9, 0xb8622a);
    for (let z = 1; z <= 17; z += 2.6) this.craneBox(p, 1.75, 0.25, 0.25, 0, JIB_H, z, 0x9a4f1e);
    this.craneBox(p, 1.2, 0.5, 2.2, 0, JIB_H + 1.4, 18, 0x39424a);
    this.craneBox(p, 1.6, 1.4, 7, 0, JIB_H - 0.3, -3.5, 0xb8622a);
    this.craneBox(p, 3.4, 2.4, 1.2, 0, JIB_H - 0.8, -6.8, 0x39424a);
    this.craneBox(p, 2.2, 2.0, 2.2, 0, JIB_H - 1.6, 1.2, 0x2a6ab0);
    // Standing containers: long axis along z, on both strip edges outside the
    // 15 m rival ring (nearest corner > 15.5 m), one second layer each side.
    const cols = [0xa8382a, 0x1e5a9a, 0x2f7a4a, 0xd8742a];
    let ci = 0;
    for (const sx of [-8.5, 8.5]) for (const dz of [-17, 17]) {
      this.tintedBox(p, 2.4, CON_H, CON_W, CX + sx, 0.25 + CON_H / 2, CZ + dz, 0, cols[ci++ % 4]);
      if (dz > 0) this.tintedBox(p, 2.4, CON_H, CON_W, CX + sx, 0.25 + CON_H * 1.5, CZ + dz, 0, cols[ci++ % 4]);
    }
    // crates and barrels at the strip corners, clear of the ring
    this.tintedBox(p, 1.6, 1.3, 1.6, CX - 9, 0.9, CZ - 20.5, 0.4, 0x8a6a40);
    this.tintedBox(p, 1.6, 1.3, 1.6, CX - 9, 2.15, CZ - 20.5, 0.2, 0x6a5636);
    this.tintedBox(p, 1.1, 1.1, 1.1, CX + 9, 0.8, CZ - 20.5, 0.7, 0x9a5a2a);
    this.tintedBox(p, 0.9, 1.4, 0.9, CX + 9, 0.95, CZ + 20.5, 0.3, 0x3a5a8a);
    this.tintedBox(p, 0.9, 1.4, 0.9, CX - 9, 0.95, CZ + 20.5, -0.2, 0x6a4a2a);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.name = 'crane-hook-chase-static-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.fallback.add(mesh);
  }
  private buildHookKit() {
    // Hook and cable stay separate (they move); 4 materials in the whole
    // file: staticMat (above), this cable spare, the glow hook, container.
    this.cable = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1, 0.12), mats.std({ color: 0x222222, roughness: 0.5, metalness: 0.7 }));
    this.cable.name = 'crane-hook-chase-cable'; this.cable.castShadow = false;
    this.hook = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.1, 0.9), mats.basic({ color: 0xffd23f }));
    this.hook.name = 'crane-hook-chase-hook'; this.hook.castShadow = false;
    this.containerMat = mats.unique({ color: 0xa8382a, roughness: 0.55, metalness: 0.35 });
    this.container = new THREE.Mesh(new THREE.BoxGeometry(CON_W, CON_H, CON_D), this.containerMat);
    this.container.name = 'crane-hook-chase-container'; this.container.castShadow = false; this.container.receiveShadow = true;
    this.dyn.add(this.cable, this.hook, this.container);
    this.placeContainer(PICK[0], 0.25 + CON_H / 2);
  }
  private placeContainer(a: number, y: number) {
    const p = this.orbit(a);
    this.setContainer(p.x, y, p.z, a);
  }
  // Writes position/rotation only when they actually changed.
  private setContainer(x: number, y: number, z: number, rot: number) {
    if (Math.abs(x - this.contX) < 0.001 && Math.abs(y - this.contY) < 0.001 &&
        Math.abs(z - this.contZ) < 0.001 && Math.abs(rot - this.contRot) < 0.001) return;
    this.contX = x; this.contY = y; this.contZ = z; this.contRot = rot;
    this.container.position.set(x, y, z);
    this.container.rotation.y = rot;
  }
  private setRingVisible(want: boolean) {
    if (want === this.ringShown) return;
    this.ringShown = want;
    this.ring.setVisible(want);
  }
  private setRingColor(hex: number) {
    if (hex === this.ringColor) return;
    this.ringColor = hex;
    this.ring.setColor(hex);
  }

  // ---- chase flow ----------------------------------------------------------
  private spawnRival() {
    this.clearRival();
    const kind = VEHICLE_SPECS['sports'] ? 'sports' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + Math.sin(this.rivalAng) * RING_R, 0.9, CZ + Math.cos(this.rivalAng) * RING_R), this.rivalAng, CAR_COLS[this.idx % CAR_COLS.length]);
      v.driver = null; v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      (v as any)._noSleep = true;
      this.rival = v;
    } catch { this.rival = null; }
  }
  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
  }
  private start() {
    if (this.active || !this.hoursOpen()) return;
    this.active = true; this.phase = 'lift'; this.idx = 0;
    this.timeLeft = DURATION; this.elapsed = 0; this.swayTier = 0; this.swayPhase = 0;
    this.rivalSpeed = BASE_SPEED; this.rivalAng = PICK[0] + 1.2; this.cableLen = CABLE_MAX;
    this.angle = PICK[0]; this.restageT = 0;
    this.containerMat.color.set(0xa8382a);
    this.placeContainer(PICK[0], 0.25 + CON_H / 2);
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-hook-chase', text: 'Drop 4 containers on the rival cars' });
    this.game.hud.toast('CRANE HOOK CHASE', `4 rivals · ${Math.round(DURATION / 60)} minutes · all 4 pays ${PAY.big} dollars`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }
  private end(success: boolean) {
    if (!this.active) return;
    this.active = false; this.phase = 'lift'; this.clearRival();
    if (!this.container.visible) this.container.visible = true;
    this.placeContainer(PICK[0], 0.25 + CON_H / 2);
    this.setHud('');
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'crane hook chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-hook-chase' });
      this.game.hud.toast('CHASE COMPLETE', `All 4 dropped - bonus +${PAY.big} dollars`, 5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-hook-chase' });
      this.game.hud.toast('CHASE OVER', `${this.idx} / 4 dropped before the clock ran out`, 4);
    }
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
  }
  private lift() {
    if (!this.active || this.phase !== 'lift' || this.idx >= 4) return;
    this.phase = 'carry'; this.cableLen = CABLE_MIN;
    this.game.hud.toast('CONTAINER HOOKED', 'Swing to the red blip and release it', 2);
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.5);
  }
  private drop() {
    if (!this.active || this.phase !== 'carry' || !this.rival) return;
    const p = this.orbit(this.effAngle());
    this.fallX = p.x; this.fallZ = p.z;
    this.fallY = JIB_H - this.cableLen - 1.1 - CON_H / 2; this.fallVy = 0;
    const rp = this.rival.position;
    this.pendingDist = Math.hypot(p.x - rp.x, p.z - rp.z);
    this.pendingMidSwing = this.swayTier >= 1;
    this.phase = 'fall';
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
  }
  private land() {
    if (!this.active) return;
    const d = this.pendingDist;
    if (this.pendingMidSwing) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('MID-SWING DROP', '-10 seconds - the load was swinging wide', 3);
    }
    if (d <= 3) {
      let pay: number = PAY.petty * 2;
      if (this.wantedBonus()) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'direct container hit' });
      this.game.bus.emit('crime', { kind: 'crane-drop', heat: 15, position: this.game.player.position.clone() });
      this.game.hud.toast('DIRECT HIT', `${Math.round(d)} m - double pay +${pay} dollars`, 3);
      this.advance();
    } else if (d <= 8) {
      let pay: number = PAY.petty;
      if (this.wantedBonus()) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'container near miss' });
      this.game.hud.toast('CLOSE HIT', `${Math.round(d)} m - +${pay} dollars`, 3);
      this.advance();
    } else {
      this.game.hud.toast('WIDE OF THE MARK', `${Math.round(d)} m away - lift again`, 3);
      this.phase = 'lift'; this.restageT = 0.6;
      this.containerMat.color.set(0xa8382a);
    }
    this.play('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', 0.5);
  }
  private advance() {
    this.idx++;
    this.rivalSpeed += 0.5;
    if (this.idx >= 4) { this.end(true); return; }
    this.phase = 'lift'; this.restageT = 0.6;
    this.rivalAng += 1.6;
    this.containerMat.color.set([0xa8382a, 0x1e5a9a, 0x2f7a4a, 0xd8742a][this.idx]);
    this.spawnRival();
  }

  // ---- per frame -----------------------------------------------------------
  private updateHookVisual() {
    const a = this.effAngle();
    const p = this.orbit(a);
    // Cable and hook move together: write only when angle or length changed.
    if (Math.abs(this.cableLen - this.lastCableLen) > 0.001 ||
        Math.abs(p.x - this.lastHookX) > 0.001 || Math.abs(p.z - this.lastHookZ) > 0.001) {
      this.lastCableLen = this.cableLen; this.lastHookX = p.x; this.lastHookZ = p.z;
      this.cable.scale.y = this.cableLen;
      this.cable.position.set(p.x, JIB_H - this.cableLen / 2, p.z);
      this.hook.position.set(p.x, JIB_H - this.cableLen - 0.5, p.z);
    }
    if (this.phase === 'carry') this.placeContainer(a, JIB_H - this.cableLen - 1.1 - CON_H / 2);
    else if (this.phase === 'lift' && this.restageT <= 0) this.placeContainer(PICK[this.idx % 4], 0.25 + CON_H / 2);
  }
  private driveRival(dt: number) {
    const v = this.rival;
    if (!v || v.destroyed) return;
    try {
      if (!v.body.isValid()) { this.rival = null; return; }
      this.rivalAng += (this.rivalSpeed / RING_R) * dt;
      const x = CX + Math.sin(this.rivalAng) * RING_R, z = CZ + Math.cos(this.rivalAng) * RING_R;
      // tangent: d/da (sin, cos) = (cos, -sin); yaw from forward (fx, fz)
      const yaw = Math.atan2(Math.cos(this.rivalAng), -Math.sin(this.rivalAng));
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { this.rival = null; }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR) return; // idle: no work past 300 m, nothing hidden
    if (this.disposed) return;
    // Within range nothing is ever hidden (in particular never within 60 m);
    // visibility writes happen only when the wanted state changes.
    if (!this.group.visible) this.group.visible = true;
    this.visible = true;
    const showFallback = !this.game.feature('QuayCrane');
    if (this.fallback.visible !== showFallback) this.fallback.visible = showFallback;
    if (this.dyn.visible !== this.active) this.dyn.visible = this.active;

    const cab = this.atCab();
    if (!this.active) {
      this.cableLen += (CABLE_MAX - this.cableLen) * Math.min(1, dt * 2);
      this.setRingVisible(false);
      if (this.hoursOpen() && cab) {
        (this.game as any).interact?.offer({
          id: 'crane-hook-chase-start', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: `Start crane hook chase - 4 rivals · ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud('CRANE HOOK CHASE - start a chase at the mast');
      } else {
        this.setHud(this.hoursOpen() ? 'CRANE HOOK CHASE - head to the mast cab' : 'CRANE HOOK CHASE - runs 08:00-18:00');
      }
      return;
    }

    this.timeLeft -= dt; this.elapsed += dt;
    if (this.timeLeft <= 0) { this.end(false); return; }
    const tier = Math.min(3, Math.floor(this.elapsed / 20));
    if (tier !== this.swayTier) {
      this.swayTier = tier;
      this.game.hud.toast('SWING WIDENS', `Load sway tier ${tier + 1} - dropping mid-sway costs 10 seconds`, 3);
    }
    this.swayPhase += dt * (1.3 + this.swayTier * 0.55);
    this.driveRival(dt);
    if (this.restageT > 0) this.restageT -= dt;

    // swing: A/D or arrows (phone stick feeds KeyA / KeyD)
    const swing = (this.game.input.down('KeyA') || this.game.input.down('ArrowLeft') ? -1 : 0) +
      (this.game.input.down('KeyD') || this.game.input.down('ArrowRight') ? 1 : 0);
    if (swing !== 0 && this.phase !== 'fall') this.angle += swing * 1.15 * dt;
    this.angle = Math.max(-1.35, Math.min(1.35, this.angle));
    const want = this.phase === 'carry' ? CABLE_MIN : CABLE_MAX;
    this.cableLen += (want - this.cableLen) * Math.min(1, dt * 3);

    // falling container
    if (this.phase === 'fall') {
      this.fallVy -= 22 * dt; this.fallY += this.fallVy * dt;
      const ground = 0.25 + CON_H / 2;
      this.setContainer(this.fallX, Math.max(ground, this.fallY), this.fallZ, this.effAngle());
      if (this.fallY <= ground) {
        this.setContainer(this.fallX, ground, this.fallZ, this.effAngle());
        this.land();
      }
    } else {
      this.updateHookVisual();
    }

    // offers + blip + ring
    if (this.rival && !this.rival.destroyed) {
      const rp = this.rival.position;
      this.blip.x = rp.x; this.blip.z = rp.z;
      this.game.frameBlips.push(this.blip);
    }
    const swingTag = this.swayTier >= 1 ? ' (swinging wide!)' : '';
    if (this.phase === 'lift' && this.idx < 4 && this.restageT <= 0) {
      const pp = this.orbit(PICK[this.idx]);
      this.ring.set(pp.x, 0.06, pp.z, 4 + Math.sin(this.game.time * 5) * 0.4); // pulse: scale changes every frame
      this.setRingColor(0xffd23f); this.setRingVisible(true);
      if (cab && Math.abs(this.angle - PICK[this.idx]) < 0.14) {
        (this.game as any).interact?.offer({
          id: 'crane-hook-chase-lift', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: HOLD,
          label: `Hold to lift container ${this.idx + 1} / 4`,
          act: () => this.lift(),
        });
      }
      this.setHud(`CHASE ${Math.ceil(this.timeLeft)}s · dropped ${this.idx}/4 · swing to the lit container${swingTag} · rival ${Math.round(this.rivalSpeed * 10) / 10} m/s`);
    } else if (this.phase === 'carry') {
      this.setRingVisible(false);
      if (cab) {
        const p = this.orbit(this.effAngle());
        const d = this.rival ? Math.hypot(p.x - this.rival.position.x, p.z - this.rival.position.z) : 99;
        (this.game as any).interact?.offer({
          id: 'crane-hook-chase-drop', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: DROP_HOLD,
          label: `Release container ${this.idx + 1} / 4 - ${Math.round(d)} m from rival${d <= 3 ? ' - double pay' : ''}${swingTag}`,
          act: () => this.drop(),
        });
      }
      this.setHud(`CARRYING ${this.idx + 1}/4 · ${Math.ceil(this.timeLeft)}s · swing the load onto the red blip${swingTag}`);
    } else {
      this.setRingVisible(false);
      this.setHud(`DROPPED! · ${Math.ceil(this.timeLeft)}s · dropped ${this.idx}/4`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.containerMat?.dispose();
    delete (this.game as any).craneHookChase;
  }
}
