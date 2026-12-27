/**
 * S802 [R1] BayTalk Live Newsroom - your city, on air.
 * At the BayTalk live studio (fallback -197, 67, open 06:00-22:00) an
 * interact.offer (or the phone tile 'baytalk-live') starts a 4-minute live
 * shift: 4 blipped bulletin stops in order - wanted report, mission pass,
 * weather, wanted level. Hold 1 s to broadcast each for PAY.petty; a dead
 * line (35% per stop, at least one) needs a hold 1 s re-dial first or the
 * stop is lost when patience runs out; a breaking story (20%) pays double.
 * Broadcast all 4 to bank PAY.job. Every broadcast fires a live break
 * through TalkRadio.force() (via game.feature, `?.`) and is checked against
 * TalkStation / BayTalkNewsroomShift (both `?.`). One blip, one tr HUD
 * line written only when changed, 1 Hz sign/HUD poll.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -197, CZ = 67; // 15 m south of street z=82: studio on the pavement, not in the lane
const NEAR = 300;
const SHIFT_SECONDS = 240;
const STOPS = 4;
const PATIENCE = 60;
const DEAD_PATIENCE = 35;
const STORE = 'havocbay-baytalk-live';

const SPOTS: readonly (readonly [number, number])[] = [[-18, 0], [18, 0], [0, -18], [-18, -18]]; // all z <= 67, so every stop desk stays >= 15 m from street z=82
const TOPICS = ['wanted report', 'mission pass', 'weather', 'wanted level'] as const;

interface Stop {
  x: number; z: number; topic: string; headline: string;
  dead: boolean; redialed: boolean; breaking: boolean; patience: number; done: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BayTalkLiveNewsroom implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d6d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private stops: Stop[] = [];
  private index = 0;
  private broadcast = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private shifts = 0;
  private broadcastTotal = 0;
  private lastHeadline = '';
  private lastMissionPass = '';
  private presenter: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x1a0a10, emissive: 0xff4d6d, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).bayTalkLiveNewsroom = this;
    this.group.name = 'baytalk-live-newsroom';
    game.gfx.scene.add(this.group);
    this.buildStudio();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff4d6d, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0xff4d6d, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('tr').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down on air'); });
    game.bus.on('mission', (e: { kind?: string; id?: string }) => {
      if (!this.disposed && e?.kind === 'pass' && e.id) this.lastMissionPass = e.id;
    });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'baytalk-live', name: 'LIVE NEWS', glyph: 'L', bg: '#8a1530',
        rows: () => [
          { t: 'BayTalk Live Newsroom', s: this.active ? `Stop ${this.index + 1}/${STOPS} - ${Math.ceil(this.timeLeft)}s left` : `4 bulletins, 4 minutes, finish pays ${PAY.job} dollars`, c: '#ff8aa0' },
          { t: this.active ? `On air: ${this.stops[this.index]?.headline ?? ''}` : 'Open 06:00-22:00 at -197, 67', c: '#ffe2a8' },
          { t: 'Start a live shift', s: this.active ? 'On air' : `Each bulletin +${PAY.petty} dollars`, act: () => this.startShift() },
          { t: 'Set GPS to the studio', s: '-197, 67', act: () => { (this.game as any).waypoint = { x: CX, z: CZ }; } },
          { t: 'Broadcast total', s: `${this.broadcastTotal} bulletins broadcast`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    try { this.broadcastTotal = Number(localStorage.getItem(STORE)) || 0; } catch { /* first run */ }
  }

  private buildStudio() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(15, 6, 13), 0x3a2430, CX, 3, CZ);
    part(parts, new THREE.BoxGeometry(16.2, 0.4, 14.2), 0x141014, CX, 6.2, CZ);
    part(parts, new THREE.BoxGeometry(15.2, 2.4, 0.3), 0xff4d6d, CX, 4.8, CZ + 6.6);
    part(parts, new THREE.BoxGeometry(15.2, 2.4, 0.3), 0xff4d6d, CX, 4.8, CZ - 6.6);
    part(parts, new THREE.BoxGeometry(5, 2.6, 0.3), 0xffe2a8, CX - 4.6, 1.3, CZ + 6.6);
    part(parts, new THREE.BoxGeometry(5, 2.6, 0.3), 0xffe2a8, CX + 4.6, 1.3, CZ + 6.6);
    for (let i = -2; i <= 2; i++) part(parts, new THREE.BoxGeometry(0.3, 4.6, 0.3), 0xd8dee6, CX + i * 3, 2.3, CZ + 6.8);
    part(parts, new THREE.BoxGeometry(4.6, 1.2, 1.8), 0x8a5a3a, CX, 0.6, CZ + 1.5);
    part(parts, new THREE.BoxGeometry(0.25, 2.6, 0.25), 0xc8d2dc, CX + 1.2, 2.5, CZ + 2.2);
    part(parts, new THREE.SphereGeometry(0.28, 8, 6), 0xff4444, CX + 1.2, 3.9, CZ + 2.2);
    part(parts, new THREE.BoxGeometry(0.2, 8, 0.2), 0xc8d2dc, CX - 5.5, 4, CZ - 4.5);
    part(parts, new THREE.BoxGeometry(1.2, 0.14, 0.14), 0xc8d2dc, CX - 5.5, 8, CZ - 4.5);
    part(parts, new THREE.SphereGeometry(0.35, 8, 6), 0xff4d6d, CX - 5.5, 8.2, CZ - 4.5);
    for (let i = 0; i < STOPS; i++) {
      const [dx, dz] = SPOTS[i];
      part(parts, new THREE.CylinderGeometry(0.9, 1.1, 0.5, 10), 0x4a2a38, CX + dx, 0.25, CZ + dz);
      part(parts, new THREE.BoxGeometry(1.6, 0.9, 0.5), 0x2a1a22, CX + dx, 0.45, CZ + dz);
      part(parts, new THREE.BoxGeometry(0.7, 1.3, 0.7), 0xff4d6d, CX + dx, 0.65, CZ + dz);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'baytalk-live-studio'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(11, 1.1, 0.12), this.signMat);
    sign.position.set(CX, 4.8, CZ + 6.8); sign.castShadow = false;
    this.group.add(sign);
    const presenter = new CharacterModel(MODELS.man);
    try { presenter.applyLook(randomLook('business', false, () => 0.47)); } catch { /* default look */ }
    presenter.object.position.set(CX, 0, CZ + 3.2);
    presenter.object.rotation.y = Math.PI;
    presenter.whenReady.then(() => { try { presenter.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.presenter = presenter;
    this.group.add(presenter.object);
  }

  private hour(): number { return Math.floor(this.game.gfx.timeOfDay % 24); }
  private openNow(): boolean { const h = this.hour(); return h >= 6 && h < 22; }
  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private district(): string {
    try { return this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).name; } catch { return 'Crown Heights'; }
  }
  private weatherName(): string {
    const w = (this.game as any).weather;
    if (w && typeof w.name === 'string' && w.name) return w.name;
    return w?.raining ? 'rain' : 'clear skies';
  }

  private headline(i: number): string {
    const stars = this.game.wanted.level;
    const d = this.district(), at = this.clock(), hour = this.hour();
    const phase = hour < 6 ? 'the small hours' : hour < 12 ? 'the morning' : hour < 18 ? 'the afternoon' : 'the evening';
    switch (i % 4) {
      case 0: return stars > 0
        ? `LIVE wanted report: a ${stars}-star pursuit through ${d} at ${at} - the desk is watching every move.`
        : `LIVE wanted report, ${phase}: calm streets in ${d} at ${at}, no pursuits, desk mildly disappointed.`;
      case 1: return this.lastMissionPass
        ? `LIVE mission pass: ${this.lastMissionPass} just went through clean - ${d} exhales at ${at}.`
        : `LIVE mission pass desk, ${d} at ${at}: the last job cleared without a single siren. Unusual.`;
      case 2: return `LIVE weather, ${d} at ${at}: ${this.weatherName()} over Havoc Bay. Drivers, test your brakes.`;
      default: return stars > 0
        ? `LIVE wanted level: ${stars} star${stars > 1 ? 's' : ''} at ${at} - ${d} is watching every car that rolls through.`
        : `LIVE wanted level: zero stars at ${at} in ${d}. The desk calls it a breathing room.`;
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.openNow()) { this.game.hud.toast('STUDIO CLOSED', 'BayTalk Live opens 06:00-22:00'); return; }
    try {
      const other = this.game.feature?.('BayTalkNewsroomShift') as { debug?: () => { active?: boolean } } | undefined;
      if (other?.debug?.().active) { this.game.hud.toast('DESK BUSY', 'The newsroom shift is already on air'); return; }
    } catch { /* other shift optional */ }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('LIVE STUDIO', 'Go to the studio at -197, 67 first'); return; }
    this.stops = [];
    for (let i = 0; i < STOPS; i++) {
      const [dx, dz] = SPOTS[i];
      this.stops.push({ x: CX + dx, z: CZ + dz, topic: TOPICS[i], headline: this.headline(i), dead: Math.random() < 0.35, redialed: false, breaking: Math.random() < 0.2, patience: PATIENCE, done: false });
    }
    if (!this.stops.some((s) => s.dead)) this.stops[Math.floor(Math.random() * STOPS)].dead = true;
    this.index = 0; this.broadcast = 0; this.lost = 0; this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'baytalk-live', text: 'Broadcast 4 live bulletins' });
    this.game.hud.toast('ON AIR', `4 bulletins in 4 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): Stop | null { return this.stops[this.index] ?? null; }

  private showCurrent() {
    const s = this.current(); if (!s) return;
    const dead = s.dead && !s.redialed;
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = dead ? '#ff4444' : s.breaking ? '#ffd23f' : '#ff4d6d';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.4);
    this.ring.setColor(dead ? 0xff4444 : s.breaking ? 0xffd23f : 0xff4d6d); this.ring.setVisible(true);
    this.beam.setTRS(s.x, 0, s.z, 0.35, 5, 0.35);
    this.beam.setColor(dead ? 0xff4444 : s.breaking ? 0xffd23f : 0xff4d6d); this.beam.setVisible(true);
  }

  private redial() {
    const s = this.current(); if (!s || !s.dead || s.redialed) return;
    s.redialed = true; s.patience = PATIENCE;
    this.game.hud.toast('LINE LIVE', 'Re-dialled - broadcast it now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private broadcastStop() {
    const s = this.current(); if (!s || (s.dead && !s.redialed)) return;
    s.done = true; this.broadcast++; this.lastHeadline = s.headline;
    const pay = s.breaking ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'baytalk live bulletin' });
    this.game.hud.toast(`BULLETIN ${this.broadcast}/${STOPS} ON AIR`, `+${pay} dollars${s.breaking ? ' - BREAKING, pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try {
      const tr = this.game.feature?.('TalkRadio') as { force?: () => string } | undefined;
      const radio = tr ?? (this.game as any).talkRadio;
      if (radio && typeof radio.force === 'function') radio.force();
    } catch { /* TalkRadio optional */ }
    try {
      const ts = this.game.feature?.('TalkStation') as { debug?: () => { active?: boolean } } | undefined;
      if (ts?.debug?.().active) this.game.hud.toast('BAYTALK 1290', 'Your bulletin is live on the dial');
    } catch { /* TalkStation optional */ }
    this.broadcastTotal++;
    try { localStorage.setItem(STORE, String(this.broadcastTotal)); } catch { /* private mode */ }
    this.advance();
  }

  private loseStop(why: string) {
    const s = this.current(); if (!s) return;
    s.done = true; this.lost++;
    this.game.hud.toast('STOP LOST', why);
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishShift(); return; }
    next.patience = next.dead && !next.redialed ? DEAD_PATIENCE : PATIENCE;
    this.showCurrent();
  }

  private finishShift() {
    if (this.broadcast >= STOPS) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'baytalk live shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'baytalk-live', text: `4 bulletins broadcast - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `4 bulletins broadcast - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'baytalk-live', text: `${this.broadcast}/${STOPS} bulletins broadcast` });
      this.game.hud.toast('SHIFT OVER', `${this.broadcast}/${STOPS} broadcast - no job payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.beam.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'baytalk-live', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    let hudTick = false;
    if (this.acc >= 1) { this.acc = 0; hudTick = true; this.signMat.emissiveIntensity = this.active ? 1.15 : 0.75; }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (camNear && this.presenter) { try { this.presenter.update(dt); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true); this.beam.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4d6d'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        if (this.openNow()) {
          (this.game as any).interact?.offer({
            id: 'baytalk-live-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
            label: `Go live - 4 bulletins, finish pays ${PAY.job} dollars`,
            act: () => this.startShift(),
          });
        } else if (hudTick) {
          this.setHud(`BAYTALK LIVE STUDIO - closed, opens 06:00 (${this.clock()})`);
        }
      } else if (hudTick) this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the show went to wrap'); return; }
    const s = this.current(); if (!s) return;
    s.patience -= dt;
    if (s.patience <= 0) { this.loseStop(s.dead && !s.redialed ? 'Dead line went cold - re-dial before it dies' : 'Stop went stale'); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(s.x, 0.06, s.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
    const dead = s.dead && !s.redialed;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
      if (dead) {
        (this.game as any).interact?.offer({
          id: 'baytalk-live-redial', x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 7, hold: 1,
          label: `Dead line: ${s.headline} - hold to work to re-dial, ${Math.ceil(s.patience)}s or it dies`,
          act: () => this.redial(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'baytalk-live-broadcast', x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 6, hold: 1,
          label: `Broadcast ${s.topic} ${this.index + 1}/${STOPS}${s.breaking ? ' - BREAKING, pays double' : ''} - hold to work, +${s.breaking ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.broadcastStop(),
        });
      }
    }
    if (hudTick) {
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${dead ? 'DEAD LINE - RE-DIAL' : 'ON AIR'} ${this.index + 1}/${STOPS} ${s.topic.toUpperCase()} - ${s.headline} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, broadcast: this.broadcast, lost: this.lost,
      stop: this.index + 1, topic: this.current()?.topic ?? null, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, broadcastTotal: this.broadcastTotal, lastHeadline: this.lastHeadline,
      headline: this.current()?.headline ?? null, dead: this.current()?.dead ?? false,
      breaking: this.current()?.breaking ?? false, open: this.openNow(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    if (this.presenter) { try { this.group.remove(this.presenter.object); } catch { /* gone */ } this.presenter = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bayTalkLiveNewsroom;
  }
}
