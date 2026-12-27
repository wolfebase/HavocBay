/**
 * S750 [R1] BayTalk Newsroom Shift - bulletins from the street.
 * At the BayTalk newsroom (fallback -205,-205) an interact.offer starts a
 * 4-minute shift: 4 story beats in order, each blipped, each filed with a
 * hold-1s offer for PAY.petty (breaking 20% pays double). A bad lead (35%,
 * one guaranteed) must be re-reported with a hold-1s offer first, or it is
 * lost when patience runs out. File all 4 to bank PAY.job. Beats are written
 * from live state: wanted level, the nearest live vehicle kind (R10) and the
 * hour; filed beats push a live break through TalkRadio.force() when present.
 * Phone app 'baytalknews' mirrors status. One blip, one tr HUD line, 1 Hz poll.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -205, CZ = -205;
const NEAR = 300;
const SHIFT_SECONDS = 240;
const BEATS = 4;
const PATIENCE = 50;
const BAD_PATIENCE = 40;
const STORE = 'havocbay-baytalk-newsroom';

const SPOTS: readonly (readonly [number, number])[] = [[0, -18], [18, 0], [0, 18], [-18, 0]];

interface Beat {
  x: number; z: number; headline: string; badLead: boolean; breaking: boolean;
  reReported: boolean; patience: number; done: boolean;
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

export class BayTalkNewsroomShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7df0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private beats: Beat[] = [];
  private index = 0;
  private filed = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private shifts = 0;
  private filedTotal = 0;
  private lastHeadline = '';
  private reporter: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x0a2233, emissive: 0x7df0ff, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).bayTalkNewsroom = this;
    this.group.name = 'baytalk-newsroom';
    game.gfx.scene.add(this.group);
    this.buildNewsroom();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x7df0ff, owner: this.group, visible: false });
    this.marker = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0x7df0ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('tr').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'baytalknews', name: 'NEWSROOM', glyph: 'N', bg: '#0a5a78',
        rows: () => [
          { t: 'BayTalk Newsroom Shift', s: this.active ? `Beat ${this.index + 1}/${BEATS} - ${Math.ceil(this.timeLeft)}s left` : `4 beats, 4 minutes, finish pays ${PAY.job} dollars`, c: '#7df0ff' },
          { t: this.active ? `Filing: ${this.beats[this.index]?.headline ?? ''}` : 'Idle - go to the newsroom at -205,-205', c: '#ffe2a8' },
          { t: 'Start a newsroom shift', s: this.active ? 'Shift live' : `Each beat +${PAY.petty} dollars`, act: () => this.startShift() },
          { t: 'Filed total', s: `${this.filedTotal} bulletins filed`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    try { this.filedTotal = Number(localStorage.getItem(STORE)) || 0; } catch { /* first run */ }
  }

  private buildNewsroom() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(16, 7, 14), 0x2a3442, CX, 3.5, CZ);
    part(parts, new THREE.BoxGeometry(17.2, 0.4, 15.2), 0x12181f, CX, 7.2, CZ);
    part(parts, new THREE.BoxGeometry(16.2, 2.2, 0.3), 0x7df0ff, CX, 5.6, CZ + 7.1);
    part(parts, new THREE.BoxGeometry(16.2, 2.2, 0.3), 0x7df0ff, CX, 5.6, CZ - 7.1);
    part(parts, new THREE.BoxGeometry(4.4, 2.8, 0.3), 0xffd23f, CX - 4.5, 1.4, CZ + 7.1);
    part(parts, new THREE.BoxGeometry(4.4, 2.8, 0.3), 0xffd23f, CX + 4.5, 1.4, CZ + 7.1);
    for (let i = -2; i <= 2; i++) part(parts, new THREE.BoxGeometry(0.3, 4.4, 0.3), 0xd8dee6, CX + i * 3, 2.2, CZ + 7.3);
    part(parts, new THREE.BoxGeometry(3.4, 1.1, 1.6), 0x8a5a3a, CX - 3.2, 0.55, CZ + 2);
    part(parts, new THREE.BoxGeometry(3.4, 1.1, 1.6), 0x8a5a3a, CX + 3.2, 0.55, CZ + 2);
    part(parts, new THREE.BoxGeometry(0.25, 9, 0.25), 0xc8d2dc, CX + 6, 4.5, CZ - 5);
    part(parts, new THREE.BoxGeometry(1.4, 0.18, 0.18), 0xc8d2dc, CX + 6, 9, CZ - 5);
    part(parts, new THREE.SphereGeometry(0.35, 8, 6), 0xff4444, CX + 6, 9.2, CZ - 5);
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = SPOTS[i];
      part(parts, new THREE.CylinderGeometry(0.9, 1.1, 0.5, 10), 0x3a4656, CX + dx, 0.25, CZ + dz);
      part(parts, new THREE.BoxGeometry(1.6, 0.9, 0.5), 0x2a3442, CX + dx, 0.45, CZ + dz);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'baytalk-newsroom'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(12, 1.2, 0.12), this.signMat);
    sign.position.set(CX, 5.6, CZ + 7.3); sign.castShadow = false;
    this.group.add(sign);
    const reporter = new CharacterModel(MODELS.man);
    try { reporter.applyLook(randomLook('business', false, () => 0.31)); } catch { /* default look */ }
    reporter.object.position.set(CX - 3.2, 0, CZ + 3.6);
    reporter.object.rotation.y = Math.PI;
    reporter.whenReady.then(() => { try { reporter.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.reporter = reporter;
    this.group.add(reporter.object);
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private district(): string {
    try { return this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).name; } catch { return 'Crown Heights'; }
  }
  private liveVehicleKind(): string {
    let best: string | null = null, bd = Infinity;
    for (const v of this.game.vehicles) {
      if (v.destroyed || !v.position) continue;
      const d = v.position.distanceToSquared(this.game.player.position);
      if (d < bd) { bd = d; best = v.kind; }
    }
    if (best && VEHICLE_SPECS[best]) return best;
    const keys = Object.keys(VEHICLE_SPECS);
    return keys[Math.floor(Math.random() * keys.length)] ?? 'sedan';
  }
  private headline(i: number): string {
    const stars = this.game.wanted.level;
    const kind = VEHICLE_SPECS[this.liveVehicleKind()]?.name ?? this.liveVehicleKind();
    const at = this.clock(), d = this.district();
    const hour = Math.floor(this.game.gfx.timeOfDay % 24);
    const phase = hour < 6 ? 'the small hours' : hour < 12 ? 'the morning' : hour < 18 ? 'the afternoon' : 'the evening';
    switch (i % 4) {
      case 0: return stars > 0
        ? `BAYTALK: a ${stars}-star pursuit through ${d} at ${at} - ${kind} spotted near the newsroom.`
        : `BAYTALK traffic desk, ${phase}: ${kind} cruising ${d} at ${at}, nobody in a hurry.`;
      case 1: return `Street report, ${d} at ${at}: a ${kind} drew a crowd outside the newsroom. Witnesses say "unusual".`;
      case 2: return stars > 0
        ? `BAYTALK: wanted level ${stars} at ${at} - ${d} is watching every ${kind} that rolls through.`
        : `BAYTALK, ${at}: calm streets in ${d}, one ${kind}, zero drama, desk mildly disappointed.`;
      default: return `Breaking desk, ${phase}: ${kind} sighting in ${d} at ${at} - filing live from the newsroom steps.`;
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('NEWSROOM', 'Go to the newsroom at -205,-205 first'); return; }
    this.beats = [];
    for (let i = 0; i < BEATS; i++) {
      const [dx, dz] = SPOTS[i];
      this.beats.push({ x: CX + dx, z: CZ + dz, headline: this.headline(i), badLead: Math.random() < 0.35, breaking: Math.random() < 0.2, reReported: false, patience: PATIENCE, done: false });
    }
    if (!this.beats.some((b) => b.badLead)) { this.beats[Math.floor(Math.random() * BEATS)].badLead = true; }
    this.index = 0; this.filed = 0; this.lost = 0; this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'baytalk-newsroom', text: 'File 4 bulletins from the street' });
    this.game.hud.toast('NEWS SHIFT', `4 beats in 4 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): Beat | null { return this.beats[this.index] ?? null; }

  private showCurrent() {
    const b = this.current(); if (!b) return;
    this.blip.x = b.x; this.blip.z = b.z;
    this.blip.color = b.badLead && !b.reReported ? '#ff4444' : b.breaking ? '#ffd23f' : '#7df0ff';
    this.blip.size = 10;
    this.ring.set(b.x, 0.06, b.z, 2.4); this.ring.setColor(b.badLead && !b.reReported ? 0xff4444 : b.breaking ? 0xffd23f : 0x7df0ff); this.ring.setVisible(true);
    this.marker.setTRS(b.x, 0, b.z, 0.35, 5, 0.35); this.marker.setColor(b.badLead && !b.reReported ? 0xff4444 : b.breaking ? 0xffd23f : 0x7df0ff); this.marker.setVisible(true);
  }

  private reReport() {
    const b = this.current(); if (!b || !b.badLead || b.reReported) return;
    b.reReported = true; b.patience = PATIENCE;
    this.game.hud.toast('LEAD FIXED', 'Second source checked - file it now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private file() {
    const b = this.current(); if (!b || (b.badLead && !b.reReported)) return;
    b.done = true; this.filed++; this.lastHeadline = b.headline;
    const pay = b.breaking ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'baytalk bulletin filed' });
    this.game.hud.toast(`BULLETIN ${this.filed}/${BEATS} FILED`, `+${pay} dollars${b.breaking ? ' - BREAKING, pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try {
      const tr = this.game.feature?.('TalkRadio') as { force?: () => string } | undefined;
      const radio = tr ?? (this.game as any).talkRadio;
      if (radio && typeof radio.force === 'function') radio.force();
    } catch { /* TalkRadio optional */ }
    try { const s = (this.game as any).stats; if (s && typeof s === 'object') (s as any).newsFiled = ((s as any).newsFiled ?? 0) + 1; } catch { /* stats optional */ }
    this.filedTotal++;
    try { localStorage.setItem(STORE, String(this.filedTotal)); } catch { /* private mode */ }
    this.advance();
  }

  private loseBeat(why: string) {
    const b = this.current(); if (!b) return;
    b.done = true; this.lost++;
    this.game.hud.toast('LEAD LOST', why);
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishShift(); return; }
    next.patience = next.badLead && !next.reReported ? BAD_PATIENCE : PATIENCE;
    this.showCurrent();
  }

  private finishShift() {
    if (this.filed >= BEATS) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'baytalk newsroom shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'baytalk-newsroom', text: `4 bulletins filed - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `4 bulletins filed - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'baytalk-newsroom', text: `${this.filed}/${BEATS} bulletins filed` });
      this.game.hud.toast('SHIFT OVER', `${this.filed}/${BEATS} filed - no job payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.marker.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'baytalk-newsroom', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.signMat.emissiveIntensity = this.active ? 1.1 : 0.75; }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (camNear && this.reporter) { try { this.reporter.update(dt); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        this.marker.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7df0ff'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'baytalk-newsroom-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start newsroom shift - 4 beats, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the desk went home'); return; }
    const b = this.current(); if (!b) return;
    b.patience -= dt;
    if (b.patience <= 0) { this.loseBeat(b.badLead && !b.reReported ? 'Bad lead went cold - re-report before it dies' : 'Beat went stale'); if (!this.active) return; }
    else {
      this.game.frameBlips.push(this.blip);
      this.ring.set(b.x, 0.06, b.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      const bad = b.badLead && !b.reReported;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 12.25) {
        if (bad) {
          (this.game as any).interact?.offer({
            id: 'baytalk-re-report', x: b.x, y: 1.2, z: b.z, r: 3.5, priority: 7, hold: 1,
            label: `Bad lead: ${b.headline} - hold to work to re-report, ${Math.ceil(b.patience)}s or it dies`,
            act: () => this.reReport(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'baytalk-file', x: b.x, y: 1.2, z: b.z, r: 3.5, priority: 6, hold: 1,
            label: `File beat ${this.index + 1}/${BEATS}${b.breaking ? ' - BREAKING, pays double' : ''} - hold to work, +${b.breaking ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.file(),
          });
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${bad ? 'BAD LEAD - RE-REPORT' : 'FILE BEAT'} ${this.index + 1}/${BEATS} - ${b.headline} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - b.x, p.z - b.z))}m`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, filed: this.filed, lost: this.lost,
      beat: this.index + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, filedTotal: this.filedTotal, lastHeadline: this.lastHeadline,
      headline: this.current()?.headline ?? null, badLead: this.current()?.badLead ?? false,
      breaking: this.current()?.breaking ?? false, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.marker.remove(); } catch { /* already gone */ }
    if (this.reporter) { try { this.group.remove(this.reporter.object); } catch { /* gone */ } this.reporter = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bayTalkNewsroom;
  }
}
