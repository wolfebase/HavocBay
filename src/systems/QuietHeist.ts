import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -107, CZ = 24;             // back yard between the houses (it stood in the set of ClockTowerBellHeist)
const NEAR = 300;
const RUN_S = 240;
const WALK_NOISE = 3.2;
const SPRINT_NOISE = 4.5;
const NOISE_RADIUS = 13;
const LANE_Z = CZ;                    // quiet lane through the yard, along x
const CRATES: { x: number; z: number }[] = [
  { x: CX - 6, z: LANE_Z }, { x: CX - 2, z: LANE_Z }, { x: CX + 2, z: LANE_Z }, { x: CX + 6, z: LANE_Z },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Guard {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  state: 'patrol' | 'investigate' | 'look' | 'return';
  wp: number;
  tx: number; tz: number;
  lookT: number;
  punished: boolean;
  speed: number;
}

export class QuietHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7dffa8', size: 9 };
  private rings!: ReturnType<typeof inst.batch>;
  private restRing: ReturnType<typeof inst.add> | null = null;
  private crateMeshes: THREE.Group[] = [];
  private crateGeos: THREE.BufferGeometry[] = [];
  private guards: Guard[] = [];

  private running = false;
  private timeLeft = 0;
  private idx = 0;
  private silentTaken = 0;
  private taken = 0;
  private loudUntil = -1;
  private noiseAcc = 0;
  private lastNoiseX = 0; private lastNoiseZ = 0;
  private noiseSeen = false;
  private lastNoiseRing = { x: 0, z: 0, loud: false };
  private briefing = false;

  constructor(private game: Game) {
    (game as any).quietHeist = this;
    this.group.name = 'quiet-heist';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'quiet-heist-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.rings = inst.batch('ring', 2, { owner: this.runGroup, color: 0x7dffa8 });
    this.build();
    this.makeGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'QUIET', color: 0x2f9e6e });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xe8a33d, owner: this.group });
    CRATES.forEach((c, i) => {
      this.crateMeshes.push(this.makeCrate(c.x, c.z, i));
    });
    this.rings.handles[0].setVisible(false);
    this.rings.handles[1].setVisible(false);
  }

  private makeCrate(x: number, z: number, i: number): THREE.Group {
    const g = new THREE.Group();
    const mk = (geo: THREE.BufferGeometry) => { this.crateGeos.push(geo); return geo; };
    const body = new THREE.Mesh(mk(new THREE.BoxGeometry(1.2, 1, 1.2)), mats.look('wood'));
    body.position.y = 0.5;
    const trim = new THREE.Mesh(mk(new THREE.BoxGeometry(1.28, 0.1, 1.28)), mats.std({ color: 0x1d5c33, roughness: 0.7 }));
    trim.position.y = 1.02;
    const glow = new THREE.Mesh(mk(new THREE.BoxGeometry(0.2, 0.16, 0.2)), mats.basic({ color: 0x35e07a }));
    glow.position.y = 1.16;
    g.add(body, trim, glow);
    g.position.set(x, 0, z);
    g.rotation.y = i * 0.4 - 0.4;
    g.userData.noBatch = true;
    this.runGroup.add(g);
    return g;
  }

  private makeGuards() {
    const spots = [
      { x: CX - 20, z: LANE_Z - 2 }, { x: CX - 12, z: LANE_Z + 2 },
      { x: CX - 4, z: LANE_Z - 2 }, { x: CX + 4, z: LANE_Z + 2 },
    ];
    spots.forEach((s, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.15 + i * 0.17));
      m.object.position.set(s.x, 0, s.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.guards.push({ model: m, x: s.x, z: s.z, yaw: i % 2 ? Math.PI : 0, state: 'patrol', wp: i % 2, tx: s.x, tz: s.z, lookT: 0, punished: false, speed: 1.6 });
    });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }

  start() { this.startHeist(); }
  busy() { return this.running; }

  private async startViaDialogue() {
    if (this.running || this.briefing) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startHeist(); return; }
    this.briefing = true;
    try {
      const pick = await dlg.play([
        { who: 'Wren', text: 'Four crates on the quiet road. Walk, do not run. Sound pulls the guards to you.' },
        { who: 'player', text: 'And if they find the noise?', choice: [{ label: 'Take it slow', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (!this.disposed && pick !== 'no') this.startHeist();
    } catch { if (!this.disposed) this.startHeist(); }
    this.briefing = false;
  }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.idx = 0; this.silentTaken = 0; this.taken = 0;
    this.loudUntil = -1; this.noiseAcc = 0; this.noiseSeen = false;
    this.runGroup.visible = true;
    this.crateMeshes.forEach((c) => { c.visible = true; });
    this.guards.forEach((g) => { g.state = 'patrol'; g.punished = false; });
    this.showCrateRing();
    this.blip.x = CRATES[0].x; this.blip.z = CRATES[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'quiet-heist', text: 'Take 4 crates in silence' });
    this.game.hud.toast('QUIET HEIST', 'Walk between the guards. Sprinting and jumping ring out');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.crateMeshes.forEach((c) => { c.visible = false; });
    this.rings.handles[0].setVisible(false);
    this.rings.handles[1].setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'quiet-heist' });
  }

  private showCrateRing() {
    const c = CRATES[this.idx];
    if (!c) { this.rings.handles[1].setVisible(false); return; }
    _m.makeScale(2.2, 1, 2.2); _m.setPosition(c.x, 0.06, c.z);
    this.rings.setMatrixAt(1, _m);
    this.rings.setColorAt(1, _c.setHex(0x35e07a));
    this.rings.handles[1].setVisible(true);
  }

  private takeCrate() {
    if (!this.running || this.idx >= CRATES.length) return;
    const silent = this.game.time > this.loudUntil;
    const mesh = this.crateMeshes[this.idx];
    if (mesh) mesh.visible = false;
    this.taken++;
    if (silent) {
      this.silentTaken++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quiet crate' });
      this.game.hud.toast(`CRATE ${this.taken}/4 SILENT`, `+${PAY.job} dollars - stay quiet`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'loud crate' });
      this.game.hud.toast(`CRATE ${this.taken}/4 LOUD`, `Only +${PAY.petty} dollars - noise costs`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.idx++;
    if (this.idx >= CRATES.length) {
      if (this.silentTaken === 4) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'quiet heist' });
        this.game.hud.toast('QUIET HEIST COMPLETE', `All 4 silent - bonus +${PAY.heist} dollars`);
      } else {
        this.game.hud.toast('HEIST DONE', `${this.silentTaken} of 4 silent - no heist bonus`);
      }
      this.stop(true);
      return;
    }
    this.showCrateRing();
    this.blip.x = CRATES[this.idx].x; this.blip.z = CRATES[this.idx].z;
  }

  private punishNoise(g: Guard) {
    if (g.punished) return;
    g.punished = true;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
    this.game.hud.toast('GUARD FOUND THE NOISE', '+25 heat and -10 seconds');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'quiet-heist', text: 'Guard found the noise' });
  }

  private stepNoise() {
    const p = this.game.player;
    if (p.vehicle) return;
    const air = !p.grounded || Math.abs(p.velocity.y) > 1.2;
    const loud = air || p.moveSpeed > SPRINT_NOISE;
    if (!loud) return;
    this.loudUntil = this.game.time + 2.5;
    this.lastNoiseX = p.position.x; this.lastNoiseZ = p.position.z;
    this.noiseSeen = true;
    for (const g of this.guards) {
      const d = Math.hypot(p.position.x - g.x, p.position.z - g.z);
      if (d <= NOISE_RADIUS && g.state !== 'investigate') {
        g.state = 'investigate'; g.tx = p.position.x; g.tz = p.position.z; g.lookT = 0; g.punished = false;
      }
    }
  }

  private moveGuard(g: Guard, dt: number, cx: number, cz: number, distToCam: number) {
    let speed = 0;
    if (g.state === 'patrol') {
      const endX = g.wp === 0 ? CRATES[0].x - 2 : CRATES[CRATES.length - 1].x - 2;
      const endZ = g.wp === 0 ? LANE_Z - 2 : LANE_Z + 2;
      speed = 1.6;
      if (Math.hypot(endX - g.x, endZ - g.z) < 1) { g.wp = 1 - g.wp; }
      else this.walkToward(g, endX, endZ, speed, dt);
    } else if (g.state === 'investigate') {
      speed = 3.9;
      if (Math.hypot(g.tx - g.x, g.tz - g.z) < 1.4) {
        g.state = 'look'; g.lookT = 3;
        const p = this.game.player.position;
        if (Math.hypot(p.x - g.tx, p.z - g.tz) < 7) this.punishNoise(g);
      } else this.walkToward(g, g.tx, g.tz, speed, dt);
    } else if (g.state === 'look') {
      g.lookT -= dt;
      g.yaw += Math.sin(this.game.time * 1.4 + g.x) * dt * 0.8;
      if (g.lookT <= 0) g.state = 'return';
    } else {
      speed = 2.2;
      if (Math.hypot(cx - g.x, cz - g.z) < 1) g.state = 'patrol';
      else this.walkToward(g, cx, cz, speed, dt);
    }
    if (g.state === 'investigate') {
      const p = this.game.player.position;
      if (Math.hypot(p.x - g.x, p.z - g.z) < 1.7) this.punishNoise(g);
    }
    if (distToCam < 120) {
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.locomote(speed);
      g.model.update(dt);
    }
  }

  private walkToward(g: Guard, tx: number, tz: number, speed: number, dt: number) {
    const dx = tx - g.x, dz = tz - g.z, d = Math.hypot(dx, dz);
    if (d < 0.05) return;
    const want = Math.atan2(dx, dz);
    let off = want - g.yaw;
    while (off > Math.PI) off -= Math.PI * 2;
    while (off < -Math.PI) off += Math.PI * 2;
    g.yaw += off * Math.min(1, dt * 6);
    g.x += Math.sin(g.yaw) * speed * dt;
    g.z += Math.cos(g.yaw) * speed * dt;
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (this.running) {
      const c = CRATES[this.idx];
      if (c && near(c.x, c.z, 3.5)) {
        (this.game as any).interact?.offer({
          id: 'quiet-heist-crate', x: c.x, y: 1, z: c.z, r: 3.5, priority: 5,
          label: 'Take crate quietly',
          act: () => this.takeCrate(),
        });
      }
      return;
    }
    if (!near(CX, CZ, 9) && !near(CX, CZ, 9)) return;
    if (!this.openNow()) {
      this.setHud('QUIET HEIST  20:00-01:00');
      (this.game as any).interact?.offer({
        id: 'quiet-heist-closed', x: CX, y: 1, z: CZ, r: 8, priority: 3,
        label: 'Quiet Heist - closed, opens 20:00',
        act: () => this.game.hud.toast('CLOSED', 'Quiet Heist runs 20:00-01:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'quiet-heist-start', x: CX, y: 1, z: CZ, r: 8, priority: 5,
      label: `Quiet Heist - 4 crates, up to ${PAY.heist} dollars`,
      act: () => this.startViaDialogue(),
    });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(dx * dx + dz * dz);
    if (this.running) this.game.frameBlips.push(this.blip);
    this.offer();
    if (!this.running) {
      if (!this.nearStart()) this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.taken} of 4 crates taken`); this.stop(false); return; }
    this.noiseAcc += dt;
    if (this.noiseAcc >= 1) { this.noiseAcc = 0; this.stepNoise(); }
    const p = this.game.player.position;
    const loud = this.game.time <= this.loudUntil;
    if (loud !== this.lastNoiseRing.loud || Math.hypot(p.x - this.lastNoiseRing.x, p.z - this.lastNoiseRing.z) > 0.6) {
      this.lastNoiseRing = { x: p.x, z: p.z, loud };
      if (loud) {
        _m.makeScale(NOISE_RADIUS, 1, NOISE_RADIUS); _m.setPosition(p.x, 0.06, p.z);
        this.rings.setMatrixAt(0, _m);
        this.rings.setColorAt(0, _c.setHex(0xff5533));
        this.rings.handles[0].setVisible(true);
      } else this.rings.handles[0].setVisible(false);
    }
    for (const g of this.guards) this.moveGuard(g, dt, CX, CZ, camDist);
    this.setHud(`QUIET HEIST  Crate ${Math.min(this.idx + 1, 4)}/4  ${Math.ceil(this.timeLeft)}s  ${loud ? 'NOISE!' : 'Silent'}  Silent ${this.silentTaken}`);
  }

  private nearStart(): boolean {
    const p = this.game.player.position;
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100 || (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, idx: this.idx,
      silent: this.silentTaken, taken: this.taken, timeLeft: this.timeLeft,
      noiseSeen: this.noiseSeen, guards: this.guards.length,
      guardStates: this.guards.map((g) => g.state), open: this.openNow(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.crateGeos) g.dispose();
    this.restRing?.remove();
    this.rings.dispose();
    this.guards.length = 0;
    this.hud?.remove();
    delete (this.game as any).quietHeist;
  }
}
