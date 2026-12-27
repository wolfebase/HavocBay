/**
 * S778 [R1] Scanner Dispatch Shift - calls, codes, airtime.
 * At the dispatch desk (fallback -82,41) an interact.offer starts a 4-minute
 * shift: 4 blipped callouts in order, each dispatched with a hold-1s offer
 * for PAY.petty (priority 20% pays double). A dead radio (35% per callout,
 * one guaranteed) must be re-keyed with a hold-1s offer first or the callout
 * is lost when patience runs out. Dispatch all 4 to bank PAY.job.
 * Callouts are written from live state: game.wanted.level, game.gfx.timeOfDay,
 * the nearest live vehicle kind and the district. Scanner / ScannerPro expose
 * no dispatch API (only debug(): lines / captions), so those counts are read
 * with ?. and shown in the phone app and HUD snapshot. Phone app
 * 'scannerdispatch' mirrors status. One blip, one tr HUD line, 1 Hz poll.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -68, CZ = 41; // desk rotated 90 deg, 14 m east of the x = -82 street
const NEAR = 300;
const SHIFT_SECONDS = 240;
const CALLOUTS = 4;
const PATIENCE = 50;
const DEAD_PATIENCE = 40;
const STORE = 'havocbay-scanner-dispatch';

const SPOTS: readonly (readonly [number, number])[] = [[0, -24], [26, 10], [14, 26], [-24, 14]];
const CODES = ['10-20', '10-31', '10-34', '10-38', '10-41', '10-50', '10-90'];

interface Callout {
  x: number; z: number; text: string; code: string;
  dead: boolean; priority: boolean; rekeyed: boolean;
  patience: number; done: boolean;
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

export class ScannerDispatchShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4444', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private calls: Callout[] = [];
  private index = 0;
  private dispatched = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private shifts = 0;
  private dispatchedTotal = 0;
  private lastCall = '';
  private dispatcher: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x220a0a, emissive: 0xff4444, emissiveIntensity: 0.9, roughness: 0.4 });
  private scannerLines = 0;
  private proCaptions = 0;
  private wantedLevel = 0;

  constructor(private game: Game) {
    (game as any).scannerDispatchShift = this;
    this.group.name = 'scanner-dispatch-shift';
    game.gfx.scene.add(this.group);
    this.buildDesk();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff4444, owner: this.group, visible: false });
    this.marker = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0xff4444, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 14px ui-monospace,Menlo,Consolas,monospace;color:#ffb3b3;text-shadow:0 0 6px rgba(255,60,60,.5),0 2px 4px #000;pointer-events:none;text-align:right;max-width:44vw;';
    try { game.hud.region('tr').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'scannerdispatch', name: 'DISPATCH', glyph: '📻', bg: '#7a1414',
        rows: () => [
          { t: 'Scanner Dispatch Shift', s: this.active ? `Call ${this.index + 1}/${CALLOUTS} - ${Math.ceil(this.timeLeft)}s left` : `4 callouts, 4 minutes, finish pays ${PAY.job} dollars`, c: '#ff8a8a' },
          { t: this.active ? (this.current()?.text ?? '') : `Idle - go to the dispatch desk at ${CX},${CZ}`, c: '#ffe2a8' },
          { t: 'Start a dispatch shift', s: this.active ? 'Shift live' : `Each callout +${PAY.petty} dollars`, act: () => this.startShift() },
          { t: 'Scanner feed', s: `${this.scannerLines} dispatch lines heard · Pro: ${this.proCaptions} captions`, dim: true },
          { t: 'Dispatched total', s: `${this.dispatchedTotal} callouts dispatched`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    try { this.dispatchedTotal = Number(localStorage.getItem(STORE)) || 0; } catch { /* first run */ }
  }

  private buildDesk() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(8, 3.6, 12), 0x232a33, CX, 1.8, CZ);
    part(parts, new THREE.BoxGeometry(9.2, 0.35, 13.2), 0x11161d, CX, 3.75, CZ);
    part(parts, new THREE.BoxGeometry(0.3, 1.1, 12.2), 0xff4444, CX + 4.05, 3.1, CZ);
    part(parts, new THREE.BoxGeometry(0.3, 1.1, 12.2), 0xff4444, CX - 4.05, 3.1, CZ);
    part(parts, new THREE.BoxGeometry(1.6, 1.1, 6.4), 0x8a5a3a, CX + 2.4, 0.55, CZ);
    part(parts, new THREE.BoxGeometry(0.8, 0.9, 2.2), 0x111111, CX + 2.4, 1.35, CZ - 1.6);
    part(parts, new THREE.BoxGeometry(0.5, 0.8, 1.4), 0x2ec4ff, CX + 2.4, 1.35, CZ + 1.4);
    part(parts, new THREE.BoxGeometry(0.18, 5.5, 0.18), 0xc8d2dc, CX - 2.6, 2.75, CZ + 4.6);
    part(parts, new THREE.BoxGeometry(0.15, 0.15, 1.1), 0xc8d2dc, CX - 2.6, 5.4, CZ + 4.6);
    part(parts, new THREE.SphereGeometry(0.32, 8, 6), 0xff4444, CX - 2.6, 5.6, CZ + 4.6);
    part(parts, new THREE.CylinderGeometry(0.7, 0.9, 0.4, 10), 0x3a4656, CX + 5.2, 0.2, CZ - 3.2);
    part(parts, new THREE.CylinderGeometry(0.7, 0.9, 0.4, 10), 0x3a4656, CX + 5.2, 0.2, CZ + 3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'dispatch-desk'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.1, 10), this.signMat);
    sign.position.set(CX + 4.25, 3.1, CZ); sign.castShadow = false;
    this.group.add(sign);
    const d = new CharacterModel(MODELS.man);
    try { d.applyLook(randomLook('police', false, () => 0.43)); } catch { /* default look */ }
    d.object.position.set(CX + 3.2, 0, CZ - 1.8);
    d.object.rotation.y = -Math.PI / 2;
    d.whenReady.then(() => { try { d.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.dispatcher = d;
    this.group.add(d.object);
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private district(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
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
  private calloutText(i: number, x: number, z: number): string {
    const stars = this.game.wanted.level;
    const kind = VEHICLE_SPECS[this.liveVehicleKind()]?.name ?? this.liveVehicleKind();
    const at = this.clock(), d = this.district(x, z);
    const hour = Math.floor(this.game.gfx.timeOfDay % 24);
    const phase = hour < 6 ? 'the small hours' : hour < 12 ? 'the morning' : hour < 18 ? 'the afternoon' : 'the evening';
    switch (i % 4) {
      case 0: return stars > 0
        ? `${d}, ${at}: ${stars}-star pursuit, ${kind} on the run - send the nearest unit.`
        : `${d}, ${at}: ${phase}, ${kind} doing donuts near the corner - log it and send a unit.`;
      case 1: return `${d}, ${at}: caller reports a ${kind} blocking the lane, crowd gathering.`;
      case 2: return stars > 0
        ? `${d}, ${at}: wanted level ${stars} - ${kind} sighted, all units stay on channel.`
        : `${d}, ${at}: quiet shift so far, one ${kind} and no drama - keep the channel clear.`;
      default: return `${d}, ${at}, ${phase}: disturbance call, ${kind} parked with its lights on.`;
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('DISPATCH DESK', `Go to the dispatch desk at ${CX},${CZ} first`); return; }
    this.calls = [];
    for (let i = 0; i < CALLOUTS; i++) {
      const [dx, dz] = SPOTS[i];
      this.calls.push({ x: CX + dx, z: CZ + dz, text: this.calloutText(i, CX + dx, CZ + dz),
        code: CODES[Math.floor(Math.random() * CODES.length)],
        dead: Math.random() < 0.35, priority: Math.random() < 0.2, rekeyed: false, patience: PATIENCE, done: false });
    }
    if (!this.calls.some((c) => c.dead)) this.calls[Math.floor(Math.random() * CALLOUTS)].dead = true;
    this.index = 0; this.dispatched = 0; this.lost = 0; this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'scanner-dispatch', text: 'Dispatch 4 callouts' });
    this.game.hud.toast('DISPATCH SHIFT', `4 callouts in 4 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): Callout | null { return this.calls[this.index] ?? null; }

  private showCurrent() {
    const c = this.current(); if (!c) return;
    this.blip.x = c.x; this.blip.z = c.z;
    this.blip.color = c.dead && !c.rekeyed ? '#ff4444' : c.priority ? '#ffd23f' : '#5dff8a';
    this.blip.size = 10;
    this.ring.set(c.x, 0.06, c.z, 2.4); this.ring.setColor(c.dead && !c.rekeyed ? 0xff4444 : c.priority ? 0xffd23f : 0x5dff8a); this.ring.setVisible(true);
    this.marker.setTRS(c.x, 0, c.z, 0.35, 5, 0.35); this.marker.setColor(c.dead && !c.rekeyed ? 0xff4444 : c.priority ? 0xffd23f : 0x5dff8a); this.marker.setVisible(true);
  }

  private rekey() {
    const c = this.current(); if (!c || !c.dead || c.rekeyed) return;
    c.rekeyed = true; c.patience = PATIENCE;
    this.game.hud.toast('RADIO RE-KEYED', 'Channel restored - dispatch the callout');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private dispatch() {
    const c = this.current(); if (!c || (c.dead && !c.rekeyed)) return;
    c.done = true; this.dispatched++; this.lastCall = `${c.code} - ${c.text}`;
    const pay = c.priority ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'dispatch callout' });
    this.game.hud.toast(`CALLOUT ${this.dispatched}/${CALLOUTS} DISPATCHED`, `+${pay} dollars${c.priority ? ' - PRIORITY, pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.dispatchedTotal++;
    try { localStorage.setItem(STORE, String(this.dispatchedTotal)); } catch { /* private mode */ }
    this.advance();
  }

  private loseCallout(why: string) {
    const c = this.current(); if (!c) return;
    c.done = true; this.lost++;
    this.game.hud.toast('CALLOUT LOST', why);
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishShift(); return; }
    next.patience = next.dead && !next.rekeyed ? DEAD_PATIENCE : PATIENCE;
    this.showCurrent();
  }

  private finishShift() {
    if (this.dispatched >= CALLOUTS) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dispatch shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'scanner-dispatch', text: `4 callouts dispatched - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `4 callouts dispatched - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-dispatch', text: `${this.dispatched}/${CALLOUTS} callouts dispatched` });
      this.game.hud.toast('SHIFT OVER', `${this.dispatched}/${CALLOUTS} dispatched - no job payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.marker.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-dispatch', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  private poll() {
    this.wantedLevel = Number((this.game as any).wanted?.level) || 0;
    try { this.scannerLines = Number(this.game.feature?.('Scanner')?.debug?.()?.lines) || this.scannerLines; } catch { /* Scanner gone */ }
    try { this.proCaptions = Number(this.game.feature?.('ScannerPro')?.debug?.()?.captions) || this.proCaptions; } catch { /* ScannerPro gone */ }
    this.signMat.emissiveIntensity = this.active ? 1.1 : 0.75;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.poll(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (camNear && this.dispatcher) { try { this.dispatcher.update(dt); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        this.marker.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff4444'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'scanner-dispatch-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start dispatch shift - 4 callouts, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the desk went home'); return; }
    const c = this.current(); if (!c) return;
    c.patience -= dt;
    if (c.patience <= 0) {
      this.loseCallout(c.dead && !c.rekeyed ? 'Dead radio went unanswered - callout lost' : 'Callout went cold');
      if (!this.active) return;
    } else {
      this.game.frameBlips.push(this.blip);
      const dead = c.dead && !c.rekeyed;
      this.ring.set(c.x, 0.06, c.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
        if (dead) {
          (this.game as any).interact?.offer({
            id: 'scanner-dispatch-rekey', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 7, hold: 1,
            label: `Dead radio (${c.code}) - hold to work to re-key, ${Math.ceil(c.patience)}s or it is lost`,
            act: () => this.rekey(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'scanner-dispatch-call', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 6, hold: 1,
            label: `Dispatch ${c.code} ${this.index + 1}/${CALLOUTS}${c.priority ? ' - PRIORITY, pays double' : ''} - hold to work, +${c.priority ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.dispatch(),
          });
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${dead ? 'DEAD RADIO - RE-KEY' : 'DISPATCH'} ${this.index + 1}/${CALLOUTS} ${c.code} - ${c.text} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - c.x, p.z - c.z))}m${this.wantedLevel ? ` - ${this.wantedLevel} stars` : ''}`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, dispatched: this.dispatched, lost: this.lost,
      call: this.index + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, dispatchedTotal: this.dispatchedTotal, lastCall: this.lastCall,
      callout: this.current()?.text ?? null, dead: this.current()?.dead ?? false,
      priority: this.current()?.priority ?? false, rekeyed: this.current()?.rekeyed ?? false,
      scannerLines: this.scannerLines, proCaptions: this.proCaptions, wantedLevel: this.wantedLevel, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.marker.remove(); } catch { /* already gone */ }
    if (this.dispatcher) { try { this.group.remove(this.dispatcher.object); } catch { /* gone */ } this.dispatcher = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).scannerDispatchShift;
  }
}
