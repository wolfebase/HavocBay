/**
 * Scanner Voice Pro - voice shift (backlog S803).
 * At the dispatch desk (pavement -94,45, 12 m off street x=-82) an interact.offer starts a 4-minute
 * voice shift: 4 blipped callouts in order, each read from live state - the
 * district, and the colour and kind of the live vehicle nearest the callout
 * spot (wanted units first when stars are up). Hold to work 1 s to read each
 * for PAY.petty; a garbled call (35% per callout, one guaranteed) must be
 * repeated with a hold to work 1 s first or it is lost, and a priority call
 * (20%) pays double. Read all 4 to bank PAY.job.
 * ScannerPro exposes no dispatch call - only debug() - so its captions /
 * nearest-unit snapshot is polled at 1 Hz with ?. and shown in the phone app
 * (key 'scannervoice') and the HUD. Voice is optional speechSynthesis, off by
 * default (localStorage havocbay-scanner-voice). One blip, one tr HUD line,
 * 1 Hz poll. Distinct from ScannerDispatchShift: that dispatches codes;
 * this reads the call aloud, colour and kind included.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = -94, CZ = 45; // pavement, 12 m west of street x=-82
const NEAR = 300;
const SHIFT_SECONDS = 240;
const CALLOUTS = 4;
const PATIENCE = 55;
const GARBLED_PATIENCE = 45;
const VOICE_STORE = 'havocbay-scanner-voice';
const SPOTS: readonly (readonly [number, number])[] = [[-14, -20], [18, -10], [24, 18], [-18, 24]];

const COLOURS: readonly (readonly [string, number, number, number])[] = [
  ['black', 0x10, 0x10, 0x10], ['white', 0xe8, 0xe8, 0xe8], ['grey', 0x8a, 0x8a, 0x8a],
  ['silver', 0xc8, 0xc8, 0xd0], ['red', 0xc0, 0x20, 0x20], ['orange', 0xe0, 0x70, 0x10],
  ['yellow', 0xe8, 0xc8, 0x20], ['green', 0x20, 0x90, 0x30], ['teal', 0x10, 0x90, 0x90],
  ['blue', 0x20, 0x40, 0xd0], ['purple', 0x70, 0x30, 0xb0],
];

function colourName(hex: number): string {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  let best = COLOURS[0][0], bd = Infinity;
  for (const c of COLOURS) {
    const d = (r - c[1]) ** 2 + (g - c[2]) ** 2 + (b - c[3]) ** 2;
    if (d < bd) { bd = d; best = c[0]; }
  }
  return best;
}

interface Callout {
  x: number; z: number; text: string; garbledText: string;
  district: string; color: string; kind: string;
  garbled: boolean; priority: boolean; repeated: boolean;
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

export class ScannerVoicePro implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2ec4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private calls: Callout[] = [];
  private index = 0;
  private read = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private shifts = 0;
  private voiceOn = false;
  private lastCall = '';
  private signMat = mats.unique({ color: 0x06222b, emissive: 0x2ec4ff, emissiveIntensity: 0.9, roughness: 0.4 });
  private wantedLevel = 0;
  private proCaptions = 0;
  private proNearest = '';
  private proLevel = 0;

  constructor(private game: Game) {
    (game as any).scannerVoicePro = this;
    this.group.name = 'scanner-voice-pro';
    game.gfx.scene.add(this.group);
    this.buildBooth();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x2ec4ff, owner: this.group, visible: false });
    this.marker = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0x2ec4ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.id = 'scanner-voice-pro';
    this.hud.style.cssText = 'font:700 14px ui-monospace,Menlo,Consolas,monospace;color:#bfefff;text-shadow:0 0 6px rgba(46,196,255,.5),0 2px 4px #000;pointer-events:none;text-align:right;max-width:44vw;';
    try { game.hud.region('tr').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    try { this.voiceOn = localStorage.getItem(VOICE_STORE) === 'on'; } catch { /* first run */ }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'scannervoice', name: 'SCANNER VOICE', glyph: '🎙️', bg: '#0b4f5e',
        rows: () => [
          { t: 'Scanner Voice Shift', s: this.active ? `Call ${this.index + 1}/${CALLOUTS} - ${Math.ceil(this.timeLeft)}s left` : `4 callouts, 4 minutes, finish pays ${PAY.job} dollars`, c: '#2ec4ff' },
          { t: this.active ? (this.current()?.text ?? '') : 'Idle - go to the dispatch desk at -94,45', c: '#ffe2a8' },
          { t: 'Start a voice shift', s: this.active ? 'Shift live' : `Each call read +${PAY.petty} dollars`, act: () => this.startShift() },
          { t: this.voiceOn ? 'Voice: ON' : 'Voice: OFF', s: this.voiceOn ? 'Calls are spoken aloud' : 'Tap to speak the calls aloud', c: this.voiceOn ? '#5dff8a' : '#8a94a8', act: () => this.toggleVoice() },
          { t: 'Scanner Pro feed', s: `${this.proCaptions} captions · ${this.proLevel} stars${this.proNearest ? ` · nearest ${this.proNearest}` : ''}`, dim: true },
          { t: 'Voice shifts banked', s: `${this.shifts} shifts · ${this.lost} calls lost`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
  }

  private buildBooth() {
    const parts: THREE.BufferGeometry[] = [];
    // Voice booth on the pavement, compact around CX,CZ: cabinet, mic, console.
    // Eastmost edge is CX+2.2 (x -91.8, 9.8 m off street x=-82).
    part(parts, new THREE.BoxGeometry(2.6, 3.4, 1.4), 0x18242e, CX - 1.4, 1.7, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(2.2, 1.2, 0.2), 0x2ec4ff, CX - 1.4, 2.2, CZ + 1.95);
    part(parts, new THREE.BoxGeometry(2.0, 0.5, 0.9), 0x0f2a33, CX - 1.4, 0.25, CZ + 1.2);
    part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8), 0xc8d2dc, CX + 0.6, 1.3, CZ + 1.0);
    part(parts, new THREE.SphereGeometry(0.22, 8, 6), 0x2ec4ff, CX + 0.6, 2.65, CZ + 1.0);
    part(parts, new THREE.BoxGeometry(2.8, 1.1, 1.4), 0x24333f, CX + 1.8, 0.55, CZ + 1.0);
    part(parts, new THREE.BoxGeometry(2.4, 0.12, 1.0), 0x2ec4ff, CX + 1.8, 1.16, CZ + 1.0);
    part(parts, new THREE.BoxGeometry(0.2, 4.6, 0.2), 0xc8d2dc, CX - 1.4, 2.3, CZ + 0.2);
    part(parts, new THREE.BoxGeometry(1.4, 0.16, 0.16), 0xc8d2dc, CX - 1.4, 4.55, CZ + 0.2);
    part(parts, new THREE.SphereGeometry(0.3, 8, 6), 0x2ec4ff, CX - 1.4, 4.75, CZ + 0.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'voice-booth'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.2, 0.12), this.signMat);
    sign.position.set(CX - 1.4, 2.2, CZ + 2.08); sign.castShadow = false;
    this.group.add(sign);
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private district(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }
  private liveVehicle(x: number, z: number): { color: string; kind: string } {
    // Wanted units first, then any live vehicle nearest the spot, then a spec fallback.
    const wanted: any = (this.game as any).wanted;
    const units: any[] = Array.isArray(wanted?.units) ? wanted.units : [];
    let best: any = null, bd = Infinity;
    for (const u of units) {
      const car = u?.car;
      if (!car || car.destroyed || !car.position) continue;
      const d = (car.position.x - x) ** 2 + (car.position.z - z) ** 2;
      if (d < bd) { bd = d; best = car; }
    }
    if (!best) {
      for (const v of this.game.vehicles) {
        if (v.destroyed || !v.position) continue;
        const d = (v.position.x - x) ** 2 + (v.position.z - z) ** 2;
        if (d < bd) { bd = d; best = v; }
      }
    }
    if (best) {
      let hex = 0x888888;
      try { hex = (best.bodyMat?.color?.getHex?.() ?? best.spec?.color ?? 0x888888) as number; } catch { /* keep grey */ }
      return { color: colourName(hex), kind: best.spec?.name ?? best.kind ?? 'car' };
    }
    const keys = Object.keys(VEHICLE_SPECS);
    const kind = keys[Math.floor(Math.random() * keys.length)] ?? 'sedan';
    return { color: 'grey', kind: VEHICLE_SPECS[kind]?.name ?? kind };
  }
  private calloutText(i: number, x: number, z: number, color: string, kind: string, dist: string): string {
    const stars = Number((this.game as any).wanted?.level) || 0;
    const at = this.clock();
    const hour = Math.floor(this.game.gfx.timeOfDay % 24);
    const phase = hour < 6 ? 'the small hours' : hour < 12 ? 'the morning' : hour < 18 ? 'the afternoon' : 'the evening';
    switch (i % 4) {
      case 0: return stars > 0
        ? `Dispatch, voice check ${at}: ${dist} - ${stars}-star pursuit, a ${color} ${kind} on the run. Read it back clear.`
        : `Dispatch, voice check ${at}: ${dist} - a ${color} ${kind} in ${phase}, caller says it is blocking the lane.`;
      case 1: return `Dispatch, voice check ${at}: ${dist} - caller reports a ${color} ${kind} with its lights on, crowd gathering.`;
      case 2: return stars > 0
        ? `Dispatch, voice check ${at}: ${dist} - ${stars} stars, a ${color} ${kind} sighted, all units stay on channel.`
        : `Dispatch, voice check ${at}: ${dist} - quiet ${phase}, one ${color} ${kind} and no drama so far.`;
      default: return `Dispatch, voice check ${at}: ${dist} - a ${color} ${kind} doing donuts near the corner, log it and keep the line clear.`;
    }
  }
  private garble(text: string, color: string, kind: string): string {
    return `▓▓ static … ${color.slice(0, 1)}… ${kind.slice(0, 1)}… ▓▓ ${text.split(' ').slice(0, 3).join(' ')} …`;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('VOICE BOOTH', 'Go to the dispatch desk at -94,45 first'); return; }
    this.calls = [];
    for (let i = 0; i < CALLOUTS; i++) {
      const [dx, dz] = SPOTS[i];
      const x = CX + dx, z = CZ + dz;
      const v = this.liveVehicle(x, z);
      const dist = this.district(x, z);
      const text = this.calloutText(i, x, z, v.color, v.kind, dist);
      this.calls.push({
        x, z, text, garbledText: this.garble(text, v.color, v.kind),
        district: dist, color: v.color, kind: v.kind,
        garbled: Math.random() < 0.35, priority: Math.random() < 0.2,
        repeated: false, patience: PATIENCE, done: false,
      });
    }
    if (!this.calls.some((c) => c.garbled)) this.calls[Math.floor(Math.random() * CALLOUTS)].garbled = true;
    this.index = 0; this.read = 0; this.lost = 0; this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.calls.forEach((c) => { c.patience = c.garbled ? GARBLED_PATIENCE : PATIENCE; });
    this.game.bus.emit('mission', { kind: 'start', id: 'scanner-voice', text: 'Read 4 callouts' });
    this.game.hud.toast('VOICE SHIFT', `4 callouts in 4 minutes - finish pays ${PAY.job} dollars`);
    this.blipSound();
    this.showCurrent();
  }

  private current(): Callout | null { return this.calls[this.index] ?? null; }
  private showCurrent() {
    const c = this.current(); if (!c) return;
    const garbled = c.garbled && !c.repeated;
    this.blip.x = c.x; this.blip.z = c.z;
    this.blip.color = garbled ? '#ff4444' : c.priority ? '#ffd23f' : '#2ec4ff';
    this.blip.size = 10;
    this.ring.set(c.x, 0.06, c.z, 2.4);
    this.ring.setColor(garbled ? 0xff4444 : c.priority ? 0xffd23f : 0x2ec4ff); this.ring.setVisible(true);
    this.marker.setTRS(c.x, 0, c.z, 0.35, 5, 0.35);
    this.marker.setColor(garbled ? 0xff4444 : c.priority ? 0xffd23f : 0x2ec4ff); this.marker.setVisible(true);
    if (garbled) this.speak('Garbled call. Please repeat.');
  }

  private repeat() {
    const c = this.current(); if (!c || !c.garbled || c.repeated) return;
    c.repeated = true; c.patience = PATIENCE;
    this.game.hud.toast('REPEATED - CLEAR', `${c.district}: a ${c.color} ${c.kind}`);
    this.blipSound(); this.speak(c.text);
    this.showCurrent();
  }

  private readCall() {
    const c = this.current(); if (!c || (c.garbled && !c.repeated)) return;
    c.done = true; this.read++; this.lastCall = `${c.district} - ${c.color} ${c.kind}`;
    const pay = c.priority ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'voice callout read' });
    this.game.hud.toast(`CALLOUT ${this.read}/${CALLOUTS} READ`, `+${pay} dollars${c.priority ? ' - PRIORITY, pays double' : ''} - ${c.district}: ${c.color} ${c.kind}`);
    this.blipSound(); this.speak(c.text);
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
    if (!this.current()) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    if (this.read >= CALLOUTS) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'voice shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'scanner-voice', text: `4 callouts read - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `4 callouts read - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-voice', text: `${this.read}/${CALLOUTS} callouts read` });
      this.game.hud.toast('SHIFT OVER', `${this.read}/${CALLOUTS} read - no job payout`);
    }
    this.endShift(true);
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.marker.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-voice', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  private poll() {
    this.wantedLevel = Number((this.game as any).wanted?.level) || 0;
    try {
      const d: any = this.game.feature?.('ScannerPro')?.debug?.();
      if (d) { this.proCaptions = Number(d.captions) || this.proCaptions; this.proLevel = Number(d.level) || 0; this.proNearest = typeof d.nearest === 'string' ? d.nearest : ''; }
    } catch { /* ScannerPro gone */ }
    this.signMat.emissiveIntensity = this.active ? 1.2 : 0.75;
  }

  private blipSound() {
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.5 }); } catch { /* audio locked */ }
  }
  private speak(text: string) {
    if (!this.voiceOn) return;
    try {
      if (typeof speechSynthesis === 'undefined') return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05; speechSynthesis.speak(u);
    } catch { /* voice is a bonus, never a blocker */ }
  }
  private toggleVoice() {
    this.voiceOn = !this.voiceOn;
    try { localStorage.setItem(VOICE_STORE, this.voiceOn ? 'on' : 'off'); } catch { /* private mode */ }
    if (this.voiceOn) this.speak('Scanner Voice on. Calls will be spoken aloud.');
    this.game.hud.toast('SCANNER VOICE', this.voiceOn ? 'Voice on - calls spoken aloud' : 'Voice off - captions only');
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.poll(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0x2ec4ff); this.ring.setVisible(true);
        this.marker.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2ec4ff'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'scanner-voice-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start voice shift - 4 callouts, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the booth went quiet'); return; }
    const c = this.current(); if (!c) return;
    c.patience -= dt;
    if (c.patience <= 0) {
      this.loseCallout(c.garbled && !c.repeated ? 'Garbled call went unanswered - callout lost' : 'Callout went cold');
      if (!this.active) return;
    } else {
      this.game.frameBlips.push(this.blip);
      this.ring.set(c.x, 0.06, c.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      const garbled = c.garbled && !c.repeated;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
        if (garbled) {
          (this.game as any).interact?.offer({
            id: 'scanner-voice-repeat', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 7, hold: 1,
            label: `Garbled call ${this.index + 1}/${CALLOUTS} - hold to work to repeat it, ${Math.ceil(c.patience)}s or it is lost`,
            act: () => this.repeat(),
          });
        } else {
          const pay = c.priority ? PAY.petty * 2 : PAY.petty;
          (this.game as any).interact?.offer({
            id: 'scanner-voice-read', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 6, hold: 1,
            label: `Read call ${this.index + 1}/${CALLOUTS} - ${c.district}: ${c.color} ${c.kind}${c.priority ? ' - PRIORITY, pays double' : ''} - hold to work, +${pay} dollars`,
            act: () => this.readCall(),
          });
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      const line = garbled ? c.garbledText : c.text;
      this.setHud(`${garbled ? 'GARBLED - REPEAT' : 'READ'} ${this.index + 1}/${CALLOUTS} - ${line} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - c.x, p.z - c.z))}m${this.wantedLevel ? ` - ${this.wantedLevel} stars` : ''}${this.proNearest ? ` - Pro: ${this.proNearest}` : ''}`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, read: this.read, lost: this.lost,
      call: this.index + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, voiceOn: this.voiceOn, lastCall: this.lastCall,
      callout: this.current()?.text ?? null, garbled: this.current()?.garbled ?? false,
      repeated: this.current()?.repeated ?? false, priority: this.current()?.priority ?? false,
      wantedLevel: this.wantedLevel, proCaptions: this.proCaptions, proLevel: this.proLevel, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* ignore */ }
    try { this.ring.remove(); this.marker.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).scannerVoicePro;
  }
}
