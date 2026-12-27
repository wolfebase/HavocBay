/**
 * S736 - Lighthouse Keeper Pro: beams, fog, ships.
 * A pro round at the lighthouse fallback post (260, -196), layered over the
 * existing LighthouseKeeper (beam swing / signal) and LighthouseFogSignal
 * (fog bank / fog horn) without rebuilding either tower or post. A 3-minute
 * round runs 5 ships in order: swing the single uniqueBasic beam onto a ship
 * and hold 1 s to guide her in, each paying PAY.petty; all 5 bank PAY.job.
 * 40% of ships arrive in a fog bank that hides the beam - hold 1 s to sound
 * the fog signal to save her, or lose the ship when she sails past.
 * Perf: one beam cone, one ship mesh, one ring, one blip; update() returns
 * when the camera is > 350 m and does nothing heavy when no round is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { softGlow } from '../fx/SoftGlow';
import { PAY } from './Bank';

const CX = 260, CZ = -196; // lighthouse fallback post from the brief
const ROUND_TIME = 180, TOTAL = 5, HOLD = 1;
const NEAR = 350, AT_POST = 8, LOCK_TOL = 0.16, BEAM_RANGE = 90;
const SPAWN_DIST = 210, SWEEP = 0.65, MANUAL = 1.8;

interface Lane { bearing: number; offset: number; speed: number; name: string }
const LANES: Lane[] = [
  { bearing: 0.85, offset: 38, speed: 14, name: 'TIDE RUNNER' },
  { bearing: -0.55, offset: -46, speed: 16, name: 'SALT PINE' },
  { bearing: 1.25, offset: 30, speed: 15, name: 'GULL WING' },
  { bearing: -1.15, offset: -42, speed: 17, name: 'HARBOUR LIGHT' },
  { bearing: 0.35, offset: 52, speed: 14, name: 'PELICAN STAR' },
];

function wrapAngle(a: number) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }

export class LighthouseKeeperPro implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private beamPivot = new THREE.Group();
  private beamMat!: THREE.MeshBasicMaterial;
  private ship!: THREE.Mesh;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 2.0;

  private round = false;
  private roundT = 0;
  private idx = 0;
  private signalled = 0;
  private missed = 0;
  private angle = 0;
  private lock = false;
  private shipActive = false;
  private shipT = 0;
  private spawnDelay = 0;
  private fog = false;
  private fogSeen = 0;
  private roundsDone = 0;
  private best = 0;
  private sx = 0; private sz = 0; private svx = 0; private svz = 0;

  constructor(private game: Game) {
    (game as any).lighthouseKeeperPro = this;
    this.group.name = 'lighthouse-keeper-pro';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* fallback deck */ }
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-keeper-pro') ?? '{}').best) || 0; } catch { /* first run */ }
    this.buildPost();
    this.buildBeam();
    this.buildShip();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 1.5, z: CZ, scale: 6, color: 0xffd98a, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.round) this.endRound(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'keeperpro', name: 'KEEPER PRO', glyph: 'K', bg: '#4a2f14',
      rows: () => [
        { t: 'Lighthouse Pro post', s: this.round ? `Round live - ${this.signalled}/${TOTAL} guided` : `5 ships - ${PAY.petty} each, finish ${PAY.job} dollars`, c: '#ffd98a' },
        { t: 'Start a keeper round', s: this.round ? 'Round already running' : `${Math.round(ROUND_TIME / 60)} minutes - beam and fog`, act: () => { if (!this.round) this.startRound(); } },
      ],
    });
  }

  debug() {
    return { active: this.round, visible: this.visible, round: this.round ? 'on' : 'off',
      signalled: this.signalled, missed: this.missed, ship: this.idx, fog: this.fog, lock: this.lock,
      beamAngle: +this.angle.toFixed(2), timeLeft: Math.max(0, Math.ceil(this.roundT)),
      roundsDone: this.roundsDone, best: this.best, peerBusy: this.peerBusy() };
  }

  busy() { return this.round; }

  /** Existing keeper / fog-signal systems report only via debug().active, never assumed present. */
  private peerBusy(): boolean {
    for (const name of ['LighthouseKeeper', 'LighthouseFogSignal']) {
      try { if ((this.game.feature<any>(name)?.debug?.() as { active?: boolean } | undefined)?.active === true) return true; } catch { /* streamed out */ }
    }
    return false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 3, CZ) });
  }
  private lane() { return LANES[(this.roundsDone + this.idx) % LANES.length]; }

  // ---- build -------------------------------------------------------------
  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  private buildPost() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); if (yaw) g.rotateY(yaw); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(9, 0.4, 9, CX, this.gy + 0.2, CZ, 0, 0x6e6658);                       // pro console deck
    for (const [dx, dz] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]] as const)
      box(0.32, 6.4, 0.32, CX + dx, this.gy + 3.6, CZ + dz, 0, 0xd8641e);   // lamp mast legs
    for (const y of [1.8, 3.6, 5.4]) {
      box(2.4, 0.26, 0.26, CX, this.gy + y, CZ - 1.1, 0, 0xb05018);
      box(2.4, 0.26, 0.26, CX, this.gy + y, CZ + 1.1, 0, 0xb05018);
      box(0.26, 0.26, 2.4, CX - 1.1, this.gy + y, CZ, 0, 0xb05018);
      box(0.26, 0.26, 2.4, CX + 1.1, this.gy + y, CZ, 0, 0xb05018);
    }
    box(1.7, 1.1, 1.7, CX, this.gy + 7.0, CZ, 0, 0x39424a);                   // lamp housing
    box(1.9, 0.3, 1.9, CX, this.gy + 7.7, CZ, 0, 0xc23b2a);
    box(1.5, 0.9, 0.5, CX + 2.8, this.gy + 0.95, CZ + 1.6, 0.3, 0x2a4a72);      // beam console
    box(0.2, 0.2, 0.2, CX + 2.8, this.gy + 1.7, CZ + 1.85, 0, 0xffd98a);
    const horn = new THREE.CylinderGeometry(0.22, 0.48, 1.6, 10);             // fog horn, aimed out
    horn.rotateZ(Math.PI / 2); horn.translate(CX - 1.2, this.gy + 5.6, CZ);
    p.push(this.tint(horn, 0x9aa3ad).toNonIndexed());
    box(1.4, 0.8, 0.5, CX - 3.0, this.gy + 0.8, CZ + 1.8, -0.25, 0x8a6a42);     // log crate
    const cyl = new THREE.CylinderGeometry(0.55, 0.55, 1.2, 10);
    cyl.translate(CX, this.gy + 7.0, CZ); p.push(this.tint(cyl, 0x9adfff).toNonIndexed());
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.name = 'lighthouse-keeper-pro-post'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    this.beamPivot.position.set(CX, this.gy + 7.0, CZ);
    this.group.add(this.beamPivot);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), mats.basic({ color: 0xfff2b0 }));
    lamp.name = 'lighthouse-keeper-pro-lamp'; lamp.castShadow = false;
    this.beamPivot.add(lamp);
  }

  private buildBeam() {
    // One cone only: apex at the lamp, widening along +Z, 95 m long.
    const geo = new THREE.ConeGeometry(4.5, 95, 16, 1, true);
    geo.translate(0, -47.5, 0); geo.rotateX(-Math.PI / 2);
    this.beamMat = softGlow(mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.12,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }), { rim: 1, along: true });
    const cone = new THREE.Mesh(geo, this.beamMat);
    cone.name = 'lighthouse-keeper-pro-beam'; cone.castShadow = false; cone.frustumCulled = false;
    this.beamPivot.add(cone);
  }

  private buildShip() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); p.push(this.tint(g, hex).toNonIndexed());
    };
    box(3.6, 2.0, 11, 0, 1.0, 0, 0x2a4a72);
    box(3.2, 0.4, 10.4, 0, 2.2, 0, 0x8a6a42);
    box(2.6, 1.8, 3.0, 0, 3.3, -1.5, 0xe8dfc8);
    box(1.2, 1.4, 1.2, 0, 3.1, 3.2, 0xc23b2a);
    const mast = new THREE.CylinderGeometry(0.12, 0.12, 4.5, 6); mast.translate(0, 4.8, 1.0);
    p.push(this.tint(mast, 0x39424a).toNonIndexed());
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.ship = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      this.ship.name = 'lighthouse-keeper-pro-ship'; this.ship.castShadow = false; this.ship.visible = false;
      this.group.add(this.ship);
    }
  }

  // ---- round flow --------------------------------------------------------
  private startShip() {
    if (!this.ship) return;
    const l = this.lane();
    const dx = Math.sin(l.bearing), dz = Math.cos(l.bearing);
    const px = Math.cos(l.bearing), pz = -Math.sin(l.bearing);
    this.sx = CX - dx * SPAWN_DIST + px * l.offset;
    this.sz = CZ - dz * SPAWN_DIST + pz * l.offset;
    this.svx = dx * l.speed; this.svz = dz * l.speed;
    this.shipT = 0; this.shipActive = true; this.lock = false;
    // 40% fog bank, with one guaranteed so the fog signal is always playable.
    this.fog = Math.random() < 0.4 || (this.idx === TOTAL - 1 && this.fogSeen === 0);
    if (this.fog) this.fogSeen++;
    this.ship.rotation.y = l.bearing;
    this.ship.visible = !this.fog;
    this.game.hud.toast(`SHIP ${this.idx + 1}/${TOTAL}`, this.fog
      ? `${l.name} inbound in a fog bank - sound the fog signal` : `${l.name} inbound - swing the beam onto her`, 3);
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
  }

  private resolveShip(ok: boolean, how: string) {
    const l = this.lane();
    if (ok) {
      this.signalled++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: how === 'fog' ? 'lighthouse fog signal (pro)' : 'lighthouse beam (pro)' });
      this.game.hud.toast(how === 'fog' ? 'FOG SIGNAL SOUNDED' : 'BEAM ON TARGET',
        `${l.name} guided in - +${PAY.petty} dollars - ${this.signalled}/${TOTAL}`, 3);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    } else {
      this.missed++;
      this.game.hud.toast('SHIP LOST', `${l.name} ${this.fog ? 'vanished in the fog' : 'sailed past unguided'} - one gone`, 3);
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
    }
    this.shipActive = false; this.fog = false; this.lock = false;
    if (this.ship) this.ship.visible = false;
    this.ring.setVisible(false);
    this.idx++; this.spawnDelay = 2.5;
    if (this.idx >= TOTAL) this.endRound(this.signalled >= TOTAL);
  }

  private startRound() {
    if (this.round || this.game.dead || this.game.player.vehicle) return;
    if (this.peerBusy()) {
      this.game.hud.toast('LIGHTHOUSE BUSY', 'The keeper shift or fog watch is already running', 3);
      return;
    }
    this.round = true; this.roundT = ROUND_TIME; this.idx = 0;
    this.signalled = 0; this.missed = 0; this.shipActive = false; this.fog = false; this.fogSeen = 0;
    this.spawnDelay = 1.2;
    this.game.bus.emit('mission', { kind: 'start', id: 'lighthouse-keeper-pro', text: 'Guide 5 ships: beam, or fog signal in a bank' });
    this.game.hud.toast('KEEPER PRO', `${TOTAL} ships - ${Math.round(ROUND_TIME / 60)} minutes - ${PAY.petty} each, finish ${PAY.job} dollars`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private endRound(all: boolean) {
    if (!this.round) return;
    this.round = false; this.shipActive = false; this.fog = false; this.lock = false;
    if (this.ship) this.ship.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.roundsDone++;
    if (this.signalled > this.best) {
      this.best = this.signalled;
      try { localStorage.setItem('havocbay-keeper-pro', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    }
    if (all && this.signalled >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lighthouse keeper pro round' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lighthouse-keeper-pro' });
      this.game.hud.toast('ROUND COMPLETE', `All ${TOTAL} ships guided - +${PAY.job} dollars bonus`, 5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-keeper-pro' });
      this.game.hud.toast('ROUND OVER', `${this.signalled}/${TOTAL} guided - per-ship pay banked, no job bonus`, 4);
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
    const atPost = !p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < AT_POST;

    if (!this.round) {
      this.angle += dt * 0.25; // idle sweep
      this.beamPivot.rotation.y = this.angle;
      this.beamMat.opacity = 0.08 + this.game.gfx.night * 0.1;
      if (atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-keeper-pro-start', x: CX, y: 2, z: CZ, r: 6, priority: 4,
        label: `Start a keeper round - 5 ships - ${PAY.petty} each, finish ${PAY.job} dollars`,
        act: () => this.startRound(),
      });
      this.setHud(`LIGHTHOUSE PRO - 5 ships, beam and fog, ${PAY.petty} each, finish ${PAY.job} dollars${this.best ? ` - best ${this.best}/${TOTAL}` : ''}`);
      return;
    }

    this.roundT -= dt;
    if (this.roundT <= 0 || this.game.dead || p.vehicle || Math.hypot(p.position.x - CX, p.position.z - CZ) > 140) {
      this.endRound(false); return;
    }

    // Beam: auto-sweep plus A/D or arrows (phone stick feeds the same keys).
    this.angle += SWEEP * dt;
    const swing = (this.game.input.down('KeyA') || this.game.input.down('ArrowLeft') ? -1 : 0) +
      (this.game.input.down('KeyD') || this.game.input.down('ArrowRight') ? 1 : 0);
    if (swing !== 0) this.angle += swing * MANUAL * dt;
    this.beamPivot.rotation.y = this.angle;

    if (!this.shipActive) {
      this.lock = false;
      this.beamMat.opacity = 0.18 + this.game.gfx.night * 0.08;
      this.spawnDelay -= dt;
      if (this.spawnDelay <= 0 && this.idx < TOTAL) this.startShip();
      this.setHud(`PRO ROUND ${Math.ceil(this.roundT)}s - next ship inbound - guided ${this.signalled}/${TOTAL} - lost ${this.missed}`);
      return;
    }

    const l = this.lane();
    this.shipT += dt;
    this.sx += this.svx * dt; this.sz += this.svz * dt;
    const dist = Math.hypot(this.sx - CX, this.sz - CZ);
    const bearing = Math.atan2(this.sx - CX, this.sz - CZ);
    this.lock = !this.fog && dist < BEAM_RANGE && Math.abs(wrapAngle(bearing - this.angle)) < LOCK_TOL;
    if (this.ship) { this.ship.position.set(this.sx, 0, this.sz); this.ship.visible = !this.fog || dist < 140; }
    this.blip.x = this.sx; this.blip.z = this.sz;
    this.game.frameBlips.push(this.blip);
    this.ring.set(this.sx, this.gy + 1.5, this.sz, 6 + Math.sin(this.game.time * 5) * 0.6);
    this.ring.setColor(this.lock ? 0x3cdc5a : this.fog ? 0x9aa3ad : 0xffd98a);
    this.ring.setVisible(true);
    this.beamMat.opacity = this.fog ? 0.06 : this.lock ? 0.32 : 0.22;
    if (this.fog) {
      // Beam hidden in the bank: only the fog horn can save her.
      if (atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-keeper-pro-fog', x: CX, y: 2, z: CZ, r: 6, priority: 5, hold: HOLD,
        label: `Hold to sound the fog signal - ${l.name} - +${PAY.petty} dollars`,
        act: () => this.resolveShip(true, 'fog'),
      });
      this.setHud(`PRO ROUND ${Math.ceil(this.roundT)}s - SHIP ${this.idx + 1}/${TOTAL} ${l.name} IN FOG ${Math.round(dist)}m - guided ${this.signalled} - lost ${this.missed} - hold to sound the fog signal`);
    } else if (this.lock) {
      if (atPost) (this.game as any).interact?.offer({
        id: 'lighthouse-keeper-pro-beam', x: CX, y: 2, z: CZ, r: 6, priority: 5, hold: HOLD,
        label: `Hold to swing the beam onto ${l.name} - +${PAY.petty} dollars`,
        act: () => this.resolveShip(true, 'beam'),
      });
      this.setHud(`PRO ROUND ${Math.ceil(this.roundT)}s - SHIP ${this.idx + 1}/${TOTAL} ${l.name} LOCKED - guided ${this.signalled} - lost ${this.missed} - hold to guide her in`);
    } else {
      this.setHud(`PRO ROUND ${Math.ceil(this.roundT)}s - SHIP ${this.idx + 1}/${TOTAL} ${l.name} ${Math.round(dist)}m - guided ${this.signalled} - lost ${this.missed} - swing the beam onto her`);
    }
    if (dist > 115 || this.shipT > 40) this.resolveShip(false, '');
  }

  dispose() {
    this.disposed = true;
    this.round = false;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.beamMat?.dispose();
    delete (this.game as any).lighthouseKeeperPro;
  }
}
