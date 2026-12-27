/**
 * S841 Scanner Dispatch Ladder - hear it first, answer it right.
 * At the police radio hut (178,-178, hours 07:00-23:00) an
 * interact.offer starts a 4-minute ladder: 5 blipped dispatch calls in
 * order (district, vehicle colour, crime, pursuit, clear), hold 1 s to
 * log each for PAY.petty; finishing all 5 pays PAY.job. A garbled call
 * (35% per call, at least one) cuts the audio - hold 1 s to re-tune or
 * lose it when patience runs out. A hot tip (20%) pays double plus an
 * extra PAY.petty. Call text is built from live state: game.wanted,
 * game.city.districtAt and the nearest vehicle's paint. ScannerPro and
 * ScannerDispatchShift expose only debug() counts, read with ?. and
 * shown in the HUD snapshot / phone app. One blip, one tr HUD line,
 * 1 Hz poll. Phone-friendly: every action is a hold offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 178, CZ = -178; // 14 m east of x=164 and 14 m south of z=-164: hut on the pavement, roof ends z -173.4, clear of the kerb
const NEAR = 300;
const LADDER_SECONDS = 240;
const CALLS_N = 5;
const PATIENCE = 50;
const GARBLED_PATIENCE = 40;
const OPEN_HOUR = 7, CLOSE_HOUR = 23;
const STORE = 'havocbay-scanner-dispatch-ladder';

const SPOTS: readonly (readonly [number, number])[] = [[0, -20], [24, 11], [13, 27], [-23, 15], [-11, -23]]; // offsets from CZ, +2 so spots stay put after the shift
const STAGES = ['DISTRICT', 'VEHICLE COLOUR', 'CRIME', 'PURSUIT', 'CLEAR'] as const;
const CRIMES = ['a window smashed on a parked car', 'a loud argument turning ugly', 'a scooter abandoned mid-street',
  'a shop alarm tripped at the corner', 'a crowd blocking the junction', 'a fence being climbed at dusk',
  'a noise complaint that will not stop', 'a bicycle locked to a sign, owner gone'] as const;
const COLOURS: readonly (readonly [string, number, number, number])[] = [
  ['black', 0x10, 0x10, 0x10], ['white', 0xe8, 0xe8, 0xe8], ['grey', 0x8a, 0x8a, 0x8a],
  ['silver', 0xc8, 0xc8, 0xd0], ['red', 0xc0, 0x20, 0x20], ['orange', 0xe0, 0x70, 0x10],
  ['yellow', 0xe8, 0xc8, 0x20], ['green', 0x20, 0x90, 0x30], ['teal', 0x10, 0x90, 0x90],
  ['blue', 0x20, 0x40, 0xd0], ['purple', 0x70, 0x30, 0xb0],
];

interface Call {
  x: number; z: number; stage: string; text: string;
  garbled: boolean; retuned: boolean; hotTip: boolean;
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
function colourName(hex: number): string {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  let best = COLOURS[0], bd = Infinity;
  for (const c of COLOURS) {
    const d = (r - c[1]) ** 2 + (g - c[2]) ** 2 + (b - c[3]) ** 2;
    if (d < bd) { bd = d; best = c; }
  }
  return best[0];
}

export class ScannerDispatchLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2ec4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private calls: Call[] = [];
  private index = 0;
  private logged = 0;
  private lost = 0;
  private timeLeft = 0;
  private acc = 0;
  private ladders = 0;
  private loggedTotal = 0;
  private lastCall = '';
  private operator: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x0a1a22, emissive: 0x2ec4ff, emissiveIntensity: 0.9, roughness: 0.4 });
  private proCaptions = 0;
  private shiftDispatched = 0;
  private wantedLevel = 0;

  constructor(private game: Game) {
    (game as any).scannerDispatchLadder = this;
    this.group.name = 'scanner-dispatch-ladder';
    game.gfx.scene.add(this.group);
    this.buildHut();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x2ec4ff, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.35, sy: 5, sz: 0.35, color: 0x2ec4ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 14px ui-monospace,Menlo,Consolas,monospace;color:#bfeaff;text-shadow:0 0 6px rgba(46,196,255,.5),0 2px 4px #000;pointer-events:none;text-align:right;max-width:44vw;';
    try { game.hud.region('tr').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    game.bus.on('playerDied', () => { if (!this.disposed) this.endLadder(false, 'You went down mid-ladder'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'scannerladder', name: 'DISPATCH LADDER', glyph: '📻', bg: '#0f4a66',
        rows: () => [
          { t: 'Scanner Dispatch Ladder', s: this.active ? `Call ${this.index + 1}/${CALLS_N} - ${Math.ceil(this.timeLeft)}s left` : `5 calls in 4 minutes, finish pays ${PAY.job} dollars`, c: '#7fd4ff' },
          { t: this.active ? (this.current()?.text ?? '') : `Radio hut at ${CX},${CZ} - open 07:00-23:00`, c: '#ffe2a8' },
          { t: 'Start the ladder', s: this.active ? 'Ladder live' : `Each call +${PAY.petty} dollars, hot tips pay more`, act: () => this.startLadder() },
          { t: 'Scanner Pro feed', s: `${this.proCaptions} captions heard`, dim: true },
          { t: 'Dispatch shift', s: `${this.shiftDispatched} callouts dispatched`, dim: true },
          { t: 'Calls logged total', s: `${this.loggedTotal} calls logged`, dim: true },
        ],
      });
    } catch { /* phone optional */ }
    try { this.loggedTotal = Number(localStorage.getItem(STORE)) || 0; } catch { /* first run */ }
  }

  private buildHut() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(11, 3.2, 8), 0x2b3540, CX, 1.6, CZ);
    part(parts, new THREE.BoxGeometry(12.2, 0.35, 9.2), 0x11161d, CX, 3.35, CZ);
    part(parts, new THREE.BoxGeometry(11.2, 1, 0.3), 0x2ec4ff, CX, 3, CZ + 3.8);
    part(parts, new THREE.BoxGeometry(6, 1.1, 1.6), 0x8a5a3a, CX, 0.55, CZ + 2.3);
    part(parts, new THREE.BoxGeometry(2, 0.9, 0.8), 0x111111, CX - 1.5, 1.3, CZ + 2.3);
    part(parts, new THREE.BoxGeometry(1.3, 0.8, 0.5), 0x2ec4ff, CX + 1.3, 1.3, CZ + 2.3);
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 6.5, 6), 0xc8d2dc, CX + 4.4, 3.25, CZ - 2.6);
    part(parts, new THREE.BoxGeometry(1.1, 0.12, 0.12), 0xc8d2dc, CX + 4.4, 6.3, CZ - 2.6);
    part(parts, new THREE.SphereGeometry(0.32, 8, 6), 0x2ec4ff, CX + 4.4, 6.6, CZ - 2.6);
    part(parts, new THREE.CylinderGeometry(0.7, 0.9, 0.4, 10), 0x3a4656, CX - 3.2, 0.2, CZ + 3.4);
    part(parts, new THREE.CylinderGeometry(0.7, 0.9, 0.4, 10), 0x3a4656, CX + 3.2, 0.2, CZ + 3.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'radio-hut'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(9, 1, 0.12), this.signMat);
    sign.position.set(CX, 3, CZ + 4.0); sign.castShadow = false;
    this.group.add(sign);
    const op = new CharacterModel(MODELS.man);
    try { op.applyLook(randomLook('police', false, () => 0.51)); } catch { /* default look */ }
    op.object.position.set(CX - 1.8, 0, CZ + 3.1);
    op.object.rotation.y = Math.PI;
    op.whenReady.then(() => { try { op.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.operator = op;
    this.group.add(op.object);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay % 24;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }
  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }
  private district(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }
  private nearestVehicle(): { kind: string; color: string } {
    let best: any = null, bd = Infinity;
    for (const v of this.game.vehicles) {
      if (v.destroyed || !v.position) continue;
      const d = v.position.distanceToSquared(this.game.player.position);
      if (d < bd) { bd = d; best = v; }
    }
    if (best) {
      let hex = 0x888888;
      try { hex = (best.bodyMat?.color?.getHex?.() ?? best.spec?.color ?? 0x888888) as number; } catch { /* grey */ }
      return { kind: best.spec?.name ?? best.kind ?? 'car', color: colourName(hex) };
    }
    const keys = Object.keys(VEHICLE_SPECS);
    return { kind: VEHICLE_SPECS[keys[Math.floor(Math.random() * keys.length)] ?? 'sedan']?.name ?? 'car', color: 'grey' };
  }
  private callText(i: number, x: number, z: number): string {
    const d = this.district(x, z), at = this.clock(), stars = this.game.wanted.level;
    const veh = this.nearestVehicle();
    switch (i % CALLS_N) {
      case 0: return `${d}, ${at}: new beat check - confirm the ${d} desk is awake and logging.`;
      case 1: return `${d}, ${at}: watch for a ${veh.color} ${veh.kind} - description matches the last report.`;
      case 2: return `${d}, ${at}: caller reports ${CRIMES[Math.floor(Math.random() * CRIMES.length)]}.`;
      case 3: return stars > 0
        ? `${d}, ${at}: ${stars}-star pursuit on a ${veh.color} ${veh.kind} - keep every unit on channel.`
        : `${d}, ${at}: pursuit drill - a ${veh.color} ${veh.kind} is weaving through traffic.`;
      default: return `${d}, ${at}: all units clear - the ${veh.color} ${veh.kind} is standing down, resume patrol.`;
    }
  }
  private payFor(c: Call): number { return c.hotTip ? PAY.petty * 2 + PAY.petty : PAY.petty; }

  private startLadder() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('RADIO HUT', `Go to the radio hut at ${CX},${CZ} first`); return; }
    if (!this.open()) { this.game.hud.toast('RADIO HUT CLOSED', `The hut opens 07:00-23:00 - it is ${this.clock()} now`); return; }
    this.calls = [];
    for (let i = 0; i < CALLS_N; i++) {
      const [dx, dz] = SPOTS[i];
      this.calls.push({ x: CX + dx, z: CZ + dz, stage: STAGES[i], text: this.callText(i, CX + dx, CZ + dz),
        garbled: Math.random() < 0.35, retuned: false, hotTip: Math.random() < 0.2,
        patience: PATIENCE, done: false });
    }
    if (!this.calls.some((c) => c.garbled)) this.calls[Math.floor(Math.random() * CALLS_N)].garbled = true;
    this.index = 0; this.logged = 0; this.lost = 0; this.timeLeft = LADDER_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'scanner-dispatch-ladder', text: 'Log 5 dispatch calls' });
    this.game.hud.toast('DISPATCH LADDER', `5 calls in 4 minutes - finish pays ${PAY.job} dollars`);
    this.blipSound();
    this.showCurrent();
  }

  private current(): Call | null { return this.calls[this.index] ?? null; }
  private showCurrent() {
    const c = this.current(); if (!c) return;
    this.blip.x = c.x; this.blip.z = c.z;
    this.blip.color = c.garbled && !c.retuned ? '#ff4444' : c.hotTip ? '#ffd23f' : '#5dff8a';
    this.blip.size = 10;
    const col = c.garbled && !c.retuned ? 0xff4444 : c.hotTip ? 0xffd23f : 0x5dff8a;
    this.ring.set(c.x, 0.06, c.z, 2.4); this.ring.setColor(col); this.ring.setVisible(true);
    this.beam.setTRS(c.x, 0, c.z, 0.35, 5, 0.35); this.beam.setColor(col); this.beam.setVisible(true);
  }

  private blipSound() {
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.5 }); } catch { /* audio locked */ }
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; noise?: () => AudioBuffer | null } | undefined;
      const ctx = eng?.ctx;
      if (!ctx || ctx.state !== 'running' || !eng?.bus || !eng.noise) return;
      const buf = eng.noise(); if (!buf) return;
      const t = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      src.connect(bp); bp.connect(g); g.connect(eng.bus('sfx'));
      src.start(t, Math.random() * 1.5, 0.14); src.stop(t + 0.15);
    } catch { /* audio unavailable */ }
  }

  private retune() {
    const c = this.current(); if (!c || !c.garbled || c.retuned) return;
    c.retuned = true; c.patience = PATIENCE;
    this.game.hud.toast('RE-TUNED', `Channel clear - log the ${c.stage.toLowerCase()} call`);
    this.blipSound();
    this.showCurrent();
  }

  private logCall() {
    const c = this.current(); if (!c || (c.garbled && !c.retuned)) return;
    c.done = true; this.logged++; this.lastCall = `${c.stage} - ${c.text}`;
    const pay = this.payFor(c);
    this.game.bus.emit('cash', { amount: pay, reason: 'dispatch ladder call' });
    if (this.index === CALLS_N - 1 && this.game.wanted.level > 0) { try { this.game.wanted.addHeat(-30); } catch { /* heat optional */ } }
    this.game.hud.toast(`CALL ${this.logged}/${CALLS_N} LOGGED`, `+${pay} dollars${c.hotTip ? ' - HOT TIP, double plus bonus' : ''}`);
    this.blipSound();
    this.loggedTotal++;
    try { localStorage.setItem(STORE, String(this.loggedTotal)); } catch { /* private mode */ }
    this.advance();
  }

  private loseCall(why: string) {
    const c = this.current(); if (!c) return;
    c.done = true; this.lost++;
    this.game.hud.toast('CALL LOST', why);
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishLadder(); return; }
    next.patience = next.garbled && !next.retuned ? GARBLED_PATIENCE : PATIENCE;
    this.showCurrent();
  }

  private finishLadder() {
    if (this.logged >= CALLS_N) {
      this.ladders++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dispatch ladder complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'scanner-dispatch-ladder', text: `5 calls logged - +${PAY.job} dollars` });
      this.game.hud.toast('LADDER BANKED!', `All 5 calls logged - +${PAY.job} dollars on top of call pay`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-dispatch-ladder', text: `${this.logged}/${CALLS_N} calls logged` });
      this.game.hud.toast('LADDER OVER', `${this.logged}/${CALLS_N} logged - no job payout`);
    }
    this.endLadder(true);
  }

  private endLadder(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.beam.setVisible(false); } catch { /* gone */ }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'scanner-dispatch-ladder', text: why }); this.game.hud.toast('LADDER OVER', why); }
  }

  private poll() {
    this.wantedLevel = Number(this.game.wanted?.level) || 0;
    try { this.proCaptions = Number(this.game.feature?.('ScannerPro')?.debug?.()?.captions) || this.proCaptions; } catch { /* Pro gone */ }
    try { this.shiftDispatched = Number(this.game.feature?.('ScannerDispatchShift')?.debug?.()?.dispatchedTotal) || this.shiftDispatched; } catch { /* Shift gone */ }
    this.signMat.emissiveIntensity = this.active ? 1.2 : 0.75;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.poll(); }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (camNear && this.operator) { try { this.operator.update(dt); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(this.open() ? 0x2ec4ff : 0x8a94a8);
        this.ring.setVisible(true);
        this.beam.setVisible(false);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#2ec4ff' : '#8a94a8'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'scanner-ladder-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start dispatch ladder - 5 calls, finish pays ${PAY.job} dollars`,
          act: () => this.startLadder(),
        });
      }
      this.setHud(camNear ? (this.open() ? `RADIO HUT - dispatch ladder: 5 calls, each ${PAY.petty} dollars, finish ${PAY.job} dollars` : `RADIO HUT CLOSED - opens 07:00-23:00 (now ${this.clock()})`) : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endLadder(false, 'Out of time - the hut went quiet'); return; }
    const c = this.current(); if (!c) return;
    c.patience -= dt;
    if (c.patience <= 0) {
      this.loseCall(c.garbled && !c.retuned ? 'Garbled call went unanswered - call lost' : 'Call went cold');
      if (!this.active) return;
    } else {
      this.game.frameBlips.push(this.blip);
      const garbled = c.garbled && !c.retuned;
      this.ring.set(c.x, 0.06, c.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
        if (garbled) {
          (this.game as any).interact?.offer({
            id: 'scanner-ladder-retune', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 7, hold: 1,
            label: `GARBLED ${c.stage} (${this.index + 1}/${CALLS_N}) - hold to work to re-tune, ${Math.ceil(c.patience)}s or it is lost`,
            act: () => this.retune(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'scanner-ladder-log', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 6, hold: 1,
            label: `Log ${c.stage} ${this.index + 1}/${CALLS_N}${c.hotTip ? ' - HOT TIP, pays double plus bonus' : ''} - hold to work, +${this.payFor(c)} dollars`,
            act: () => this.logCall(),
          });
        }
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${garbled ? 'GARBLED - RE-TUNE' : 'LADDER'} ${this.index + 1}/${CALLS_N} ${c.stage} - ${c.text} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - c.x, p.z - c.z))}m${this.wantedLevel ? ` - ${this.wantedLevel} stars` : ''}`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, logged: this.logged, lost: this.lost,
      callIndex: this.index + 1, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      ladders: this.ladders, loggedTotal: this.loggedTotal, lastCall: this.lastCall,
      call: this.current()?.text ?? null, garbled: this.current()?.garbled ?? false,
      retuned: this.current()?.retuned ?? false, hotTip: this.current()?.hotTip ?? false,
      open: this.open(), proCaptions: this.proCaptions, shiftDispatched: this.shiftDispatched,
      wantedLevel: this.wantedLevel, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    if (this.operator) { try { this.group.remove(this.operator.object); } catch { /* gone */ } this.operator = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).scannerDispatchLadder;
  }
}
