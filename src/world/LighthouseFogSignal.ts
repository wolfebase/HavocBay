/**
 * S663 — Lighthouse Fog Signal: keep the ships honest.
 * A night-only fog watch at the lamp kiosk on the breakwater crest
 * (262, 790), over the existing harbour only — the RoomLighthouse tower
 * and the LighthouseKeeper post are never rebuilt. The beam shows only in
 * fog or during a watch. At 18:00-06:00,
 * hold the post for a 3-minute watch: 4 ships approach out of the fog, the
 * single fog-signal beam sweeps on its own, and holding 2 s while the beam
 * is locked on a ship fires the signal. Each ship pays PAY.petty; all 4
 * banks PAY.gig. Ships only materialise inside ~140 m (fog), and the beam
 * range grows with the real weather fog factor. Perf: one blip, one beam,
 * one ship mesh, one ring; update() returns when the camera is > 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 262, CZ = 790;            // lamp kiosk, crest of the breakwater
const WATCH_TIME = 180, TOTAL = 4, HOLD = 2;
const NEAR = 600, AT_POST = 9, LOCK_TOL = 0.16;
const SWEEP_SPEED = 0.55;             // rad/s, beam sweeps itself — thumbs first

interface Lane { bearing: number; offset: number; speed: number; name: string }
const LANES: Lane[] = [
  { bearing: 0.9, offset: 34, speed: 15, name: 'TIDE RUNNER' },
  { bearing: -0.6, offset: -44, speed: 17, name: 'SALT PINE' },
  { bearing: 1.3, offset: 28, speed: 16, name: 'GULL WING' },
  { bearing: -1.1, offset: -38, speed: 14, name: 'HARBOUR LIGHT' },
];

function wrapAngle(a: number) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

export class LighthouseFogSignal implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private beamPivot = new THREE.Group();
  private beamMat!: THREE.MeshBasicMaterial;
  private beamCone!: THREE.Mesh;
  private ship!: THREE.Mesh;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#aee9ff', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 2.3;

  private watch = false;
  private watchT = 0;
  private idx = 0;
  private signalled = 0;
  private missed = 0;
  private angle = 0;
  private lock = false;
  private shipActive = false;
  private shipT = 0;
  private spawnDelay = 0;
  private sx = 0; private sz = 0; private svx = 0; private svz = 0;
  private keeperBusy = false;

  constructor(private game: Game) {
    (game as any).lighthouseFogSignal = this;
    this.group.name = 'lighthouse-fog-signal';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y) && y > 0.4) this.gy = y; } catch { /* breakwater crest fallback */ }
    this.buildKiosk();
    this.buildBeam();
    this.buildShip();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 1.5, z: CZ, scale: 6, color: 0xaee9ff, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.watch) this.endWatch(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fogsignal', name: 'FOG SIGNAL', glyph: 'F', bg: '#173a4a',
      rows: () => [
        { t: 'Lamp kiosk, breakwater', s: this.watch ? `Fog watch - ${this.signalled}/${TOTAL} signalled` : '18:00-06:00 - 4 ships, fog beam', c: '#aee9ff' },
        { t: 'Start a fog watch', s: `${TOTAL} x ${PAY.petty} dollars + ${PAY.gig} dollars`, act: () => { if (!this.watch) this.startWatch(); } },
      ],
    });
  }

  debug() {
    return { active: this.watch, visible: this.visible, watch: this.watch ? 'on' : 'off',
      signalled: this.signalled, missed: this.missed, ship: this.idx, lock: this.lock,
      beamAngle: +this.angle.toFixed(2), timeLeft: Math.max(0, Math.ceil(this.watchT)),
      keeperBusy: this.keeperBusy };
  }
  busy() { return this.watch; }

  private night() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 6; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 3, CZ) });
  }
  /** Real fog factor (0..1) from Weather, if it is streamed in. */
  private fogFactor() { return (this.game as any).weather?.cur?.fog ?? (this.game as any).gfx?.wx?.fog ?? 0; }
  /** Keeper / tower state via their public debug(), never assumed present. */
  private refreshPeers() {
    try { this.keeperBusy = (this.game as any).lighthouseKeeper?.debug?.().active === true; } catch { this.keeperBusy = false; }
    return (this.game as any).lighthouse?.debug?.() as { deckY?: number; active?: boolean } | undefined;
  }

  // ---- build -------------------------------------------------------------
  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  private buildKiosk() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); if (yaw) g.rotateY(yaw); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(8, 0.4, 8, CX, this.gy + 0.2, CZ, 0, 0x6e6a60);                          // platform
    for (const [dx, dz] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]] as const)
      box(0.3, 5.4, 0.3, CX + dx, this.gy + 3.1, CZ + dz, 0, 0xc23b2a);          // lamp frame
    for (const y of [2.0, 3.8]) {
      box(2.5, 0.24, 0.24, CX, this.gy + y, CZ - 1.1, 0, 0x8a3b2a);
      box(2.5, 0.24, 0.24, CX, this.gy + y, CZ + 1.1, 0, 0x8a3b2a);
      box(0.24, 0.24, 2.5, CX - 1.1, this.gy + y, CZ, 0, 0x8a3b2a);
      box(0.24, 0.24, 2.5, CX + 1.1, this.gy + y, CZ, 0, 0x8a3b2a);
    }
    box(1.7, 1.0, 1.7, CX, this.gy + 6.1, CZ, 0, 0x39424a);                     // lamp housing
    box(1.9, 0.28, 1.9, CX, this.gy + 6.75, CZ, 0, 0xaee9ff);                   // housing cap
    box(1.5, 0.8, 0.5, CX - 3.0, this.gy + 0.8, CZ + 1.6, 0.35, 0x2a4a72);      // signal panel
    box(0.18, 0.18, 0.18, CX - 3.0, this.gy + 1.5, CZ + 1.85, 0, 0x7dff9a);     // panel light
    box(1.4, 0.9, 0.6, CX + 3.0, this.gy + 0.85, CZ + 1.8, -0.25, 0x8a6a42);    // log crate
    box(0.9, 1.1, 0.9, CX + 3.1, this.gy + 0.95, CZ - 2.2, 0.2, 0x6a4a2a);      // fuel drum
    const horn = new THREE.CylinderGeometry(0.22, 0.45, 1.4, 10);               // fog horn
    horn.rotateZ(Math.PI / 2); horn.translate(CX + 0.9, this.gy + 5.4, CZ);
    p.push(this.tint(horn, 0x9aa3ad).toNonIndexed());
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.name = 'lighthouse-fog-kiosk'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.beamPivot.position.set(CX, this.gy + 6.1, CZ);
    this.group.add(this.beamPivot);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), mats.basic({ color: 0xd8f4ff }));
    lamp.name = 'lighthouse-fog-lamp'; lamp.castShadow = false;
    this.beamPivot.add(lamp);
  }

  private buildBeam() {
    // One wide, low fog beam: apex at the lamp, widening along +Z, 95 m long.
    const geo = new THREE.ConeGeometry(5.5, 95, 16, 1, true);
    geo.translate(0, -47.5, 0); geo.rotateX(-Math.PI / 2);
    this.beamMat = mats.uniqueBasic({ color: 0xbfe9ff, transparent: true, opacity: 0.12,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const cone = new THREE.Mesh(geo, this.beamMat);
    cone.name = 'lighthouse-fog-beam'; cone.castShadow = false; cone.frustumCulled = false;
    this.beamCone = cone;
    this.beamPivot.add(cone);
  }

  private buildShip() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(3.6, 2.0, 11, 0, 1.0, 0, 0x243d52);        // hull
    box(3.2, 0.4, 10.4, 0, 2.2, 0, 0x8a6a42);      // deck
    box(2.6, 1.8, 3.0, 0, 3.3, -1.5, 0xd8cfbc);    // cabin
    box(1.2, 1.4, 1.2, 0, 3.1, 3.2, 0xc23b2a);     // funnel
    const mast = new THREE.CylinderGeometry(0.12, 0.12, 4.5, 6); mast.translate(0, 4.8, 1.0);
    p.push(this.tint(mast, 0x39424a).toNonIndexed());
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.ship = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      this.ship.name = 'lighthouse-fog-ship'; this.ship.castShadow = false; this.ship.visible = false;
      this.group.add(this.ship);
    }
  }

  // ---- watch flow --------------------------------------------------------
  private startShip() {
    if (!this.ship) return;
    const l = LANES[this.idx];
    const dx = Math.sin(l.bearing), dz = Math.cos(l.bearing);
    const px = Math.cos(l.bearing), pz = -Math.sin(l.bearing);
    this.sx = CX - dx * 260 + px * l.offset;
    this.sz = CZ - dz * 260 + pz * l.offset;
    this.svx = dx * l.speed; this.svz = dz * l.speed;
    this.shipT = 0; this.shipActive = true;
    this.ship.rotation.y = l.bearing; this.ship.visible = false; // fog: hidden until close
    this.game.hud.toast(`FOG SHIP ${this.idx + 1}/${TOTAL}`, `${l.name} approaching in the fog - wait for the beam lock`, 3);
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
  }

  private resolveShip(ok: boolean) {
    const l = LANES[this.idx];
    if (ok) {
      this.signalled++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lighthouse fog signal' });
      this.game.hud.toast('SIGNAL FIRED', `${l.name} - +${PAY.petty} dollars - ${this.signalled}/${TOTAL}`, 3);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    } else {
      this.missed++;
      this.game.hud.toast('SHIP LOST IN FOG', `${l.name} slipped past un-signalled`, 3);
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
    }
    this.shipActive = false; if (this.ship) this.ship.visible = false; this.ring.setVisible(false);
    this.idx++; this.spawnDelay = 6;
    if (this.idx >= TOTAL) this.endWatch(this.signalled >= TOTAL);
  }

  private startWatch() {
    if (this.watch || this.game.dead || this.game.player.vehicle) return;
    if (!this.night()) { this.game.hud.toast('FOG SIGNAL', 'Night only - 18:00 to 06:00', 3); return; }
    this.refreshPeers();
    this.watch = true; this.watchT = WATCH_TIME; this.idx = 0;
    this.signalled = 0; this.missed = 0; this.shipActive = false; this.spawnDelay = 1.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'lighthouse-fog-signal', text: 'Signal 4 ships in the fog' });
    this.game.hud.toast('FOG WATCH', `${TOTAL} ships - ${Math.round(WATCH_TIME / 60)} minutes - hold the lamp when the beam locks`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private endWatch(all: boolean) {
    if (!this.watch) return;
    this.watch = false; this.shipActive = false; if (this.ship) this.ship.visible = false; this.ring.setVisible(false);
    this.setHud('');
    if (all && this.signalled >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lighthouse fog watch complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lighthouse-fog-signal' });
      this.game.hud.toast('FOG WATCH COMPLETE', `All ${TOTAL} ships signalled - +${PAY.gig} dollars`, 5);
    } else if (this.signalled > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-fog-signal' });
      this.game.hud.toast('FOG WATCH OVER', `${this.signalled}/${TOTAL} signalled - per-ship pay banked, no gig bonus`, 4);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-fog-signal' });
      this.game.hud.toast('FOG WATCH OVER', 'No ships signalled - no pay this watch', 4);
    }
  }

  // ---- per frame ---------------------------------------------------------
  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); this.lock = false; return; }

    const p = this.game.player;
    const atPost = !p.vehicle && !this.game.dead &&
      Math.hypot(p.position.x - CX, p.position.z - CZ) < AT_POST;

    if (!this.watch) {
      this.angle += dt * 0.3; // idle sweep, beam breathes with the night
      this.beamPivot.rotation.y = this.angle;
      this.beamCone.visible = this.fogFactor() > 0.02; // fog only, no run
      this.beamMat.opacity = 0.07 + this.game.gfx.night * 0.1 + this.fogFactor() * 0.04;
      if (atPost && !this.game.dead && !p.vehicle) {
        if (this.night()) {
          (this.game as any).interact?.offer({
            id: 'lighthouse-fog-start', x: CX, y: this.gy, z: CZ, r: 6, priority: 4,
            label: `Start a fog watch - 4 ships - ${PAY.gig} dollars if all signalled`,
            act: () => this.startWatch(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'lighthouse-fog-closed', x: CX, y: this.gy, z: CZ, r: 6, priority: 2,
            label: 'Fog signal - night only, 18:00-06:00',
            act: () => this.game.hud.toast('FOG SIGNAL', 'Night only - 18:00 to 06:00', 3),
          });
        }
      }
      this.setHud(`FOG SIGNAL - lamp kiosk on the breakwater - ${this.night() ? 'night watch open: 4 ships, hold the beam lock' : 'night only 18:00-06:00'}`);
      return;
    }

    this.beamCone.visible = true; // a run always shows the beam
    this.watchT -= dt;
    if (this.watchT <= 0 || this.game.dead || p.vehicle || !this.night() ||
        Math.hypot(p.position.x - CX, p.position.z - CZ) > 140) { this.endWatch(false); return; }

    this.angle += SWEEP_SPEED * dt; // beam sweeps itself, no steering needed
    this.beamPivot.rotation.y = this.angle;
    const fog = this.fogFactor();
    const range = 75 + fog * 30;    // thicker fog, longer reach needed

    if (!this.shipActive) {
      this.lock = false;
      this.beamMat.opacity = 0.14 + fog * 0.06;
      this.spawnDelay -= dt;
      if (this.spawnDelay <= 0 && this.idx < TOTAL) this.startShip();
      this.setHud(`FOG WATCH ${Math.ceil(this.watchT)}s - next ship inbound in the fog - signalled ${this.signalled}/${TOTAL} - missed ${this.missed}`);
    } else {
      this.shipT += dt;
      this.sx += this.svx * dt; this.sz += this.svz * dt;
      const dist = Math.hypot(this.sx - CX, this.sz - CZ);
      const bearing = Math.atan2(this.sx - CX, this.sz - CZ);
      this.lock = dist < range && Math.abs(wrapAngle(bearing - this.angle)) < LOCK_TOL;
      if (this.ship) { this.ship.position.set(this.sx, 0, this.sz); this.ship.visible = dist < 140; }
      this.blip.x = this.sx; this.blip.z = this.sz;
      this.game.frameBlips.push(this.blip);
      this.ring.set(this.sx, this.gy + 1.5, this.sz, 6 + Math.sin(this.game.time * 5) * 0.6);
      this.ring.setColor(this.lock ? 0x7dff9a : 0xaee9ff);
      this.ring.setVisible(true);
      this.beamMat.opacity = this.lock ? 0.32 : 0.2 + fog * 0.05;
      if (this.lock && atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-fog-signal', x: CX, y: this.gy, z: CZ, r: 6, priority: 5, hold: HOLD,
        label: `Hold to fire the fog signal - ${LANES[this.idx].name} - ${this.signalled + 1}/${TOTAL}`,
        act: () => this.resolveShip(true),
      });
      this.setHud(`FOG WATCH ${Math.ceil(this.watchT)}s - SHIP ${this.idx + 1}/${TOTAL} ${LANES[this.idx].name} ${Math.round(dist)}m - signalled ${this.signalled} - missed ${this.missed} - ${this.lock ? 'LOCKED - hold to fire' : 'wait for the beam to sweep onto her'}`);
      if (dist > 115 || this.shipT > 45) this.resolveShip(false);
    }
  }

  dispose() {
    this.disposed = true;
    this.watch = false;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beamMat?.dispose();
    delete (this.game as any).lighthouseFogSignal;
  }
}
