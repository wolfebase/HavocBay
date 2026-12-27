/**
 * S936 - Bail Bonds Bounty: bust the runners, keep the bond.
 * At the bail office (fallback -288, 480; 08:00-20:00) an interact.offer
 * starts a 4-minute bounty round: 3 runner peds in order, one blipped at a
 * time, fleeing on foot. Hold 1 s next to the current runner to cuff them
 * (PAY.petty each, +25% while wanted). A runner can slip away once per round
 * (costs 10 s). Cuff all 3 in time for PAY.gig. At most 3 peds, one blip,
 * idle outside hours / with no round live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -288, CZ = 480; // bail office
const NEAR = 300;
const ROUND_SECONDS = 240;
const COUNT = 3;
const CUFF_RANGE = 3.5;
const FLEE_SPEED = 4.1;
const ARENA_R = 60;
const ESCAPE_DIST = 28;
const ESCAPE_TIME = 3;

const SPOTS: { x: number; z: number }[] = [
  { x: CX + 18, z: CZ - 14 },
  { x: CX - 20, z: CZ + 12 },
  { x: CX + 10, z: CZ + 26 },
];
const NAMES = ['DODGER', 'SLIPPER', 'GHOST'];

interface Runner {
  model: CharacterModel;
  spot: { x: number; z: number };
  live: boolean; // current target: fleeing + blipped
  done: boolean;
  dx: number; dz: number; // last flee direction
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BailBondsBounty implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runners: Runner[] = [];
  private index = 0;
  private cuffed = 0;
  private timeLeft = 0;
  private farTimer = 0;
  private escaped = false;
  private wins = 0;
  private signMat = mats.unique({ color: 0x160b08, emissive: 0xff5a3c, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).bailBondsBounty = this;
    this.group.name = 'bail-bonds-bounty';
    game.gfx.scene.add(this.group);
    this.buildOffice();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xff5a3c, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xff5a3c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'You went down mid-round'); });
    this.spawnWaiting();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bail-bonds', name: 'BAIL BONDS', glyph: 'B', bg: '#8a2a1f',
        rows: () => [
          { t: 'Bail Bonds Bounty', s: this.active ? `Runner ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '08:00-20:00, 3 runners, finish pays gig', c: '#ff8a6a' },
          { t: 'Take a bounty round', s: this.active ? 'Round live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildOffice() {
    const parts: THREE.BufferGeometry[] = [];
    // Booth: counter, back wall, roof posts, door frame, bench, crates, sign board.
    part(parts, new THREE.BoxGeometry(6, 1.1, 1.1), 0x6b4a2e, CX, 0.55, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(6.4, 0.12, 1.3), 0x3a2a1c, CX, 1.16, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(6.4, 2.8, 0.25), 0x8a939c, CX, 1.4, CZ - 3.1);
    part(parts, new THREE.BoxGeometry(1.2, 2.1, 0.2), 0x2a3a4a, CX - 2, 1.05, CZ - 2.95);
    part(parts, new THREE.BoxGeometry(1.2, 2.1, 0.2), 0x2a3a4a, CX + 2, 1.05, CZ - 2.95);
    for (const dx of [-3, 3]) part(parts, new THREE.BoxGeometry(0.22, 3.4, 0.22), 0x8a939c, CX + dx, 1.7, CZ - 1.6);
    part(parts, new THREE.BoxGeometry(6.6, 0.22, 2.6), 0x3d2b1a, CX, 3.5, CZ - 2.4);
    part(parts, new THREE.BoxGeometry(3.4, 0.5, 0.6), 0x5a6b7a, CX + 4.6, 0.25, CZ + 0.5);
    part(parts, new THREE.BoxGeometry(1.1, 1.1, 1.1), 0xb89a5a, CX - 4.6, 0.55, CZ + 0.6);
    part(parts, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x9a7a42, CX - 4.6, 1.55, CZ + 0.6);
    part(parts, new THREE.BoxGeometry(1.0, 1.4, 0.7), 0xff5a3c, CX, 2.3, CZ - 2.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.name = 'bail-office'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 5.6), this.signMat);
    sign.position.set(CX - 3.2, 4.15, CZ - 2.4); sign.castShadow = false;
    this.group.add(sign);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private current(): Runner | null { return this.runners[this.index] ?? null; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }

  private spawnWaiting() {
    for (let i = 0; i < COUNT; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.13)); } catch { /* default look */ }
      const spot = SPOTS[i];
      m.object.position.set(spot.x, 0, spot.z);
      m.object.rotation.y = Math.atan2(CX - spot.x, CZ - spot.z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.runners.push({ model: m, spot, live: false, done: false, dx: 0, dz: -1 });
    }
  }

  private startRound() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('BAIL BONDS', 'Go to the bail office first'); return; }
    if (!this.openHours()) { this.game.hud.toast('BAIL OFFICE CLOSED', 'Open 08:00-20:00'); return; }
    for (const r of this.runners) { try { this.group.remove(r.model.object); } catch { /* gone */ } }
    this.runners = [];
    for (let i = 0; i < COUNT; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.13)); } catch { /* default look */ }
      const spot = SPOTS[i];
      m.object.position.set(spot.x, 0, spot.z);
      m.object.rotation.y = Math.atan2(CX - spot.x, CZ - spot.z);
      m.whenReady.then(() => { try { m.play(i === 0 ? 'run' : 'idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.runners.push({ model: m, spot, live: i === 0, done: false, dx: 0, dz: -1 });
    }
    this.index = 0; this.cuffed = 0; this.timeLeft = ROUND_SECONDS; this.farTimer = 0; this.escaped = false; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bail-bonds-bounty', text: 'Cuff 3 bail runners before they vanish' });
    this.game.hud.toast('BOUNTY ROUND', `Cuff 3 runners in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishRound(); return; }
    next.live = true;
    const spot = next.spot;
    try { next.model.play('run', 0.1); } catch { /* not ready */ }
    this.game.hud.toast(`RUNNER ${this.index + 1}/${COUNT}`, `${NAMES[this.index]} is on the run - follow the blip`);
  }

  private cuff() {
    const r = this.current(); if (!r || r.done) return;
    r.done = true; r.live = false; this.cuffed++;
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `bail runner ${this.index + 1} cuffed` });
    this.game.hud.toast(wanted ? `CUFFED +25% WANTED BONUS - ${this.cuffed}/${COUNT}` : `RUNNER CUFFED - ${this.cuffed}/${COUNT}`,
      `+${pay} dollars - bond kept`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try { this.group.remove(r.model.object); } catch { /* gone */ }
    this.advance();
  }

  private finishRound() {
    if (this.cuffed >= COUNT) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bail bonds bounty complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bail-bonds-bounty', text: `3 runners cuffed - +${PAY.gig} dollars` });
      this.game.hud.toast('BONDS KEPT!', `All 3 runners cuffed - +${PAY.gig} dollars`);
      try { this.game.wanted?.addHeat?.(-25); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bail-bonds-bounty', text: `${this.cuffed}/${COUNT} runners cuffed` });
      this.game.hud.toast('ROUND OVER', `${this.cuffed}/${COUNT} runners cuffed - no gig payout`);
    }
    this.endRound(true);
  }

  private endRound(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.beacon.setVisible(false);
    for (const r of this.runners) { try { this.group.remove(r.model.object); } catch { /* gone */ } }
    this.runners = []; this.index = 0;
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'bail-bonds-bounty', text: why }); this.game.hud.toast('ROUND OVER', why); }
  }

  private updateRunner(r: Runner, dt: number) {
    const p = this.game.player.position;
    const o = r.model.object;
    let dx = o.position.x - p.x, dz = o.position.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) { r.dx = dx / dist; r.dz = dz / dist; }
    // Keep runners inside the arena around the office.
    const fromOffice = Math.hypot(o.position.x - CX, o.position.z - CZ);
    if (fromOffice > ARENA_R) { r.dx = (CX - o.position.x) / Math.max(1, fromOffice); r.dz = (CZ - o.position.z) / Math.max(1, fromOffice); }
    const wander = Math.sin(this.game.time * 1.7 + this.index * 2.1) * 0.35;
    const wx = r.dx + -r.dz * wander, wz = r.dz + r.dx * wander;
    const wl = Math.hypot(wx, wz) || 1;
    o.position.x += (wx / wl) * FLEE_SPEED * dt;
    o.position.z += (wz / wl) * FLEE_SPEED * dt;
    o.rotation.y = Math.atan2(wx, wz);
    // Slip-away: once per round, if the player lets the runner get far.
    if (dist > ESCAPE_DIST) {
      this.farTimer += dt;
      if (this.farTimer >= ESCAPE_TIME && !this.escaped) {
        this.escaped = true; this.farTimer = 0;
        this.timeLeft -= 10;
        o.position.x += r.dx * 16; o.position.z += r.dz * 16;
        if (Math.hypot(o.position.x - CX, o.position.z - CZ) > ARENA_R) { o.position.x = CX + r.dx * ARENA_R * 0.7; o.position.z = CZ + r.dz * ARENA_R * 0.7; }
        this.game.hud.toast('RUNNER SLIPPED AWAY!', 'Too far, too long - the clock cost 10 seconds');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    } else this.farTimer = Math.max(0, this.farTimer - dt * 2);
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ff5a3c' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bail-bonds-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Take a bounty round - 3 runners, finish pays ${PAY.gig} dollars` : 'Bail office closed - open 08:00-20:00',
          act: () => this.startRound(),
        });
      }
      this.setHud(camNear ? `BAIL BONDS - 3 runners, each ${PAY.petty} dollars${this.wantedLevel() > 0 ? ' (+25% while wanted)' : ''}, finish ${PAY.gig} dollars - rounds won ${this.wins}` : '');
      this.breathePeople(this.runners, dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false, 'Out of time - the runners vanished'); return; }
    const r = this.current();
    if (!r) return;
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 130) {
      for (const q of this.runners) if (!q.done) { try { q.model.update(dt); } catch { /* not ready */ } }
    }
    if (r.live) this.updateRunner(r, dt);
    const o = r.model.object;
    this.blip.x = o.position.x; this.blip.z = o.position.z;
    this.blip.color = this.wantedLevel() > 0 ? '#ffd23f' : '#ff5a3c'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(o.position.x, 0.06, o.position.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(this.wantedLevel() > 0 ? 0xffd23f : 0xff5a3c);
    this.beacon.setTRS(o.position.x, 0, o.position.z, 1.2, 16, 1.2);
    this.beacon.setVisible(true);
    const dist = Math.hypot(p.x - o.position.x, p.z - o.position.z);
    if (!this.game.dead && !this.game.player.vehicle && dist < CUFF_RANGE) {
      (this.game as any).interact?.offer({
        id: 'bail-bonds-cuff', x: o.position.x, y: 1.2, z: o.position.z, r: 3.5, priority: 6, hold: 1,
        label: `Cuff ${NAMES[this.index]} ${this.index + 1}/${COUNT} - hold to work, +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}`,
        act: () => this.cuff(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`CUFF ${NAMES[this.index]} ${this.index + 1}/${COUNT} - ${this.cuffed} cuffed - ${Math.round(dist)}m away - ${mins}:${String(secs).padStart(2, '0')} left${this.escaped ? ' - slip-away used' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, cuffed: this.cuffed, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, open: this.openHours(),
      escaped: this.escaped, runners: this.runners.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-bail-bonds') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-bail-bonds', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.beacon.remove(); } catch { /* already gone */ }
    for (const r of this.runners) { try { this.group.remove(r.model.object); } catch { /* gone */ } }
    this.runners = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bailBondsBounty;
  }
}
