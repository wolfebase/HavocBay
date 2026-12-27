/**
 * S820 [R1] Talk Radio Drive-Time - two hours, big talk.
 * At the radio studio (fallback -390, 188, 06:00-22:00) an interact.offer
 * starts a 4-minute drive-time show: 4 segments in order (headline,
 * listener call, ad read, weather), each blipped, each aired with a
 * hold-1s offer for PAY.petty. A dead mic (35% per segment, one
 * guaranteed) cuts you off - hold 1s to re-cue or lose that segment.
 * A hot listener call (20%) pays double. Air all 4 to bank PAY.job.
 * Headline / weather breaks push live text through TalkRadio.force()
 * when present; TalkStation / RadioDial state is read via game.feature()
 * with ?. so phones can stream this in or out safely.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -390, CZ = 188;
const NEAR = 300;
const SHOW_SECONDS = 240;
const SEGMENTS = 4;
const PATIENCE = 50;
const DEAD_PATIENCE = 40;
const STORE = 'havocbay-drivetime';
const KIND_NAMES = ['HEADLINE', 'LISTENER CALL', 'AD READ', 'WEATHER'] as const;
const SPOTS: readonly (readonly [number, number])[] = [[0, -10], [10, 0], [0, 10], [-10, 0]];
const CALLERS = ['Rosa from the docks', 'Marlin from Palm Flats', 'Tess, harbour side', 'Uncle Vee', 'Kiki from Midline', 'Sarge, retired-ish', 'Pip, pier crew', 'Dana from Crown Heights'];
const CALL_TOPICS = ['the gulls unionised again', 'traffic on the causeway', 'a boat that honks at sunrise', 'the pier parade float', 'rent money and tide money', 'the museum dinosaur incident', 'pigeons blocking the depot', 'the lighthouse keeper'];
const ADS = [
  'FIZZ BAY: taste the tide. Two for one, because one tide is never enough.',
  'VOLT RUSH: zero sleep, all go. Now in a flavour that hums.',
  'BAY MUTUAL: we cover the chaos. If it dents, we pay.',
  'TIDEWATER COFFEE: roasted on the pier. Free refill, free seagull supervision.',
  'KRAKEN KOLA: unleash the deep. Ice cold, tentacle approved.',
  'GOLDEN TACOS: three dollars, one napkin, zero apologies.',
];

interface Segment {
  x: number; z: number; title: string; deadMic: boolean; recued: boolean;
  hot: boolean; patience: number; done: boolean;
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

export class TalkRadioDriveTime implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d6d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private segs: Segment[] = [];
  private index = 0;
  private aired = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private shows = 0;
  private airedTotal = 0;
  private lastTitle = '';
  private host: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x2b0a12, emissive: 0xff3355, emissiveIntensity: 0.8, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).talkRadioDriveTime = this;
    this.group.name = 'talk-radio-drive-time';
    game.gfx.scene.add(this.group);
    this.buildStudio();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff4d6d, owner: this.group, visible: false });
    this.marker = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0xff4d6d, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3c1;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('tr').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShow(false, 'You went down on air'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'drivetime', name: 'DRIVETIME', glyph: 'D', bg: '#8e1030',
        rows: () => [
          { t: 'BAYTALK Drive-Time', s: this.active ? `Segment ${this.index + 1}/${SEGMENTS} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `06:00-22:00 - 4 segments, finish pays ${PAY.job} dollars` : 'Studio closed - opens 06:00', c: '#ff8aa5' },
          { t: this.active ? `${KIND_NAMES[this.index] ?? ''}: ${this.segs[this.index]?.title ?? ''}` : 'Headline, listener call, ad read, weather', c: '#ffe2a8' },
          { t: 'Start drive-time show', s: this.active ? 'Show live' : `Each segment +${PAY.petty} dollars, hot call double`, act: () => this.startShow() },
          { t: 'Shows banked', s: `${this.shows} shows - ${this.airedTotal} segments aired`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    try { this.airedTotal = Number(localStorage.getItem(STORE)) || 0; this.shows = Number(localStorage.getItem(STORE + ':shows')) || 0; } catch { /* first run */ }
  }

  private buildStudio() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(18, 8, 16), 0x232c38, CX, 4, CZ);
    part(parts, new THREE.BoxGeometry(19.2, 0.4, 17.2), 0x11161d, CX, 8.2, CZ);
    part(parts, new THREE.BoxGeometry(18.2, 2.4, 0.3), 0xff4d6d, CX, 6, CZ + 8.1);
    part(parts, new THREE.BoxGeometry(18.2, 2.4, 0.3), 0x7df0ff, CX, 6, CZ - 8.1);
    part(parts, new THREE.BoxGeometry(4.6, 2.8, 0.3), 0xffd23f, CX - 4.6, 1.4, CZ + 8.1);
    part(parts, new THREE.BoxGeometry(4.6, 2.8, 0.3), 0xffd23f, CX + 4.6, 1.4, CZ + 8.1);
    for (let i = -2; i <= 2; i++) part(parts, new THREE.BoxGeometry(0.3, 4.6, 0.3), 0xd8dee6, CX + i * 3.4, 2.3, CZ + 8.3);
    part(parts, new THREE.BoxGeometry(4, 1.1, 1.8), 0x2a3442, CX, 0.55, CZ + 1);
    part(parts, new THREE.BoxGeometry(1.8, 0.8, 0.5), 0x111111, CX, 1.35, CZ + 1.9);
    part(parts, new THREE.BoxGeometry(0.25, 10, 0.25), 0xc8d2dc, CX + 7, 5, CZ - 5);
    part(parts, new THREE.BoxGeometry(1.5, 0.18, 0.18), 0xc8d2dc, CX + 7, 10, CZ - 5);
    part(parts, new THREE.SphereGeometry(0.35, 8, 6), 0xff4444, CX + 7, 10.2, CZ - 5);
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = SPOTS[i];
      part(parts, new THREE.CylinderGeometry(0.9, 1.1, 0.5, 10), 0x3a4656, CX + dx, 0.25, CZ + dz);
      part(parts, new THREE.BoxGeometry(1.6, 0.9, 0.5), 0x2a3442, CX + dx, 0.45, CZ + dz);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'radio-studio'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(12, 1.2, 0.12), this.signMat);
    sign.position.set(CX, 6, CZ + 8.3); sign.castShadow = false;
    this.group.add(sign);
    const host = new CharacterModel(MODELS.man);
    try { host.applyLook(randomLook('business', false, () => 0.47)); } catch { /* default look */ }
    host.object.position.set(CX, 0, CZ + 3.4);
    host.object.rotation.y = Math.PI;
    host.whenReady.then(() => { try { host.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.host = host;
    this.group.add(host.object);
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay % 24; return h >= 6 && h < 22; }
  private district(): string {
    try { return this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).name; } catch { return 'Crown Heights'; }
  }
  private pick<T>(arr: readonly T[]): T { return arr[Math.floor(Math.random() * arr.length)]; }
  private titleFor(i: number): string {
    const at = this.clock(), d = this.district();
    const stars = this.game.wanted.level;
    switch (i) {
      case 0: return stars > 0 ? `Headline: a ${stars}-star pursuit through ${d} at ${at} - desk wants your version.` : `Headline: calm streets in ${d} at ${at}, which is already a story.`;
      case 1: return `${this.pick(CALLERS)} calls in about ${this.pick(CALL_TOPICS)}`;
      case 2: return `Ad read: ${this.pick(ADS)}`;
      default: return `Weather: ${(this.game as any).weather?.name ?? 'clear'} over Havoc Bay at ${at} - bring a jacket, a towel, low expectations.`;
    }
  }
  private dialInfo(): string {
    try {
      const d = this.game.feature<{ debug?: () => { station?: string | null } }>('RadioDial');
      const st = d?.debug?.().station;
      return st ? `Dial: ${st}` : 'Dial: off';
    } catch { return ''; }
  }

  private startShow() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('RADIO STUDIO', 'Go to the studio at -390, 188 first'); return; }
    if (!this.open()) { this.game.hud.toast('STUDIO CLOSED', 'Drive-time runs 06:00-22:00'); return; }
    this.segs = [];
    for (let i = 0; i < SEGMENTS; i++) {
      const [dx, dz] = SPOTS[i];
      this.segs.push({ x: CX + dx, z: CZ + dz, title: this.titleFor(i), deadMic: Math.random() < 0.35, recued: false, hot: i === 1 && Math.random() < 0.2, patience: PATIENCE, done: false });
    }
    if (!this.segs.some((s) => s.deadMic)) this.segs[Math.floor(Math.random() * SEGMENTS)].deadMic = true;
    this.index = 0; this.aired = 0; this.lost = 0; this.timeLeft = SHOW_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'talk-radio-drivetime', text: 'Air 4 drive-time segments' });
    this.game.hud.toast('ON AIR', `4 segments in 4 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): Segment | null { return this.segs[this.index] ?? null; }
  private showCurrent() {
    const s = this.current(); if (!s) return;
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.deadMic && !s.recued ? '#ff4444' : s.hot ? '#ffd23f' : '#ff4d6d';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.4); this.ring.setColor(s.deadMic && !s.recued ? 0xff4444 : s.hot ? 0xffd23f : 0xff4d6d); this.ring.setVisible(true);
    this.marker.setTRS(s.x, 0, s.z, 0.35, 5, 0.35); this.marker.setColor(s.deadMic && !s.recued ? 0xff4444 : s.hot ? 0xffd23f : 0xff4d6d); this.marker.setVisible(true);
  }

  private recue() {
    const s = this.current(); if (!s || !s.deadMic || s.recued) return;
    s.recued = true; s.patience = PATIENCE;
    this.game.hud.toast('MIC RE-CUED', 'Signal back - air the segment now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private air() {
    const s = this.current(); if (!s || (s.deadMic && !s.recued)) return;
    s.done = true; this.aired++; this.lastTitle = s.title;
    const pay = s.hot ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'drivetime segment aired' });
    this.game.hud.toast(`${KIND_NAMES[this.index]} AIRED ${this.aired}/${SEGMENTS}`, `+${pay} dollars${s.hot ? ' - HOT CALL, pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.index === 0 || this.index === 3) {
      try { const tr = this.game.feature<{ force?: () => string }>('TalkRadio'); if (tr && typeof tr.force === 'function') tr.force(); } catch { /* optional */ }
    }
    try { const ts = this.game.feature<{ debug?: () => { on?: boolean } }>('TalkStation'); void ts?.debug?.().on; } catch { /* optional */ }
    this.airedTotal++;
    try { localStorage.setItem(STORE, String(this.airedTotal)); } catch { /* private mode */ }
    this.advance();
  }

  private loseSegment(why: string) {
    const s = this.current(); if (!s) return;
    s.done = true; this.lost++;
    this.game.hud.toast('SEGMENT LOST', why);
    this.advance();
  }
  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishShow(); return; }
    next.patience = next.deadMic && !next.recued ? DEAD_PATIENCE : PATIENCE;
    this.showCurrent();
  }
  private finishShow() {
    if (this.aired >= SEGMENTS) {
      this.shows++;
      try { localStorage.setItem(STORE + ':shows', String(this.shows)); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'drivetime show complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'talk-radio-drivetime', text: `4 segments aired - +${PAY.job} dollars` });
      this.game.hud.toast('SHOW BANKED!', `All 4 segments aired - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'talk-radio-drivetime', text: `${this.aired}/${SEGMENTS} segments aired` });
      this.game.hud.toast('SHOW OVER', `${this.aired}/${SEGMENTS} aired - no job payout`);
    }
    this.endShow(true);
  }
  private endShow(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.marker.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'talk-radio-drivetime', text: why }); this.game.hud.toast('SHOW OVER', why); }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.signMat.emissiveIntensity = this.active ? 1.15 : this.open() ? 0.85 : 0.3; }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (camNear && this.host) { try { this.host.update(dt); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        this.marker.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4d6d'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.setHud(this.open() ? `DRIVETIME 06:00-22:00 - 4 segments, each ${PAY.petty} dollars, finish ${PAY.job} dollars - shows ${this.shows} - ${this.dialInfo()}` : 'DRIVETIME CLOSED - opens 06:00');
      } else this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'drivetime-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.open() ? `Start drive-time show - 4 segments, finish pays ${PAY.job} dollars` : 'Drive-time studio - closed until 06:00',
          act: () => this.startShow(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShow(false, 'Out of time - the station pulled the plug'); return; }
    const s = this.current(); if (!s) return;
    s.patience -= dt;
    if (s.patience <= 0) { this.loseSegment(s.deadMic && !s.recued ? 'Dead mic never recovered - segment lost' : 'Segment went stale'); if (!this.active) return; }
    else {
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, 0.06, s.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      const dead = s.deadMic && !s.recued;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
        if (dead) {
          (this.game as any).interact?.offer({
            id: 'drivetime-recue', x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 7, hold: 1,
            label: `DEAD MIC - ${KIND_NAMES[this.index]}: hold to work to re-cue, ${Math.ceil(s.patience)}s or lose it`,
            act: () => this.recue(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'drivetime-air', x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 6, hold: 1,
            label: `Air ${KIND_NAMES[this.index]} ${this.index + 1}/${SEGMENTS} - ${s.title} - hold to work, +${s.hot ? PAY.petty * 2 : PAY.petty} dollars${s.hot ? ' (HOT CALL)' : ''}`,
            act: () => this.air(),
          });
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${dead ? 'DEAD MIC - RE-CUE' : 'ON AIR'} ${this.index + 1}/${SEGMENTS} ${KIND_NAMES[this.index]} - ${s.title} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m`);
    }
  }

  busy(): boolean { return this.active; }
  debug() {
    return {
      active: this.active, visible: this.group.visible, aired: this.aired, lost: this.lost,
      segment: this.index + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shows: this.shows, airedTotal: this.airedTotal, lastTitle: this.lastTitle,
      title: this.current()?.title ?? null, deadMic: this.current()?.deadMic ?? false,
      hot: this.current()?.hot ?? false, open: this.open(), x: CX, z: CZ,
    };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.marker.remove(); } catch { /* already gone */ }
    if (this.host) { try { this.group.remove(this.host.object); } catch { /* gone */ } this.host = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).talkRadioDriveTime;
  }
}
