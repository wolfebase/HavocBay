/**
 * S797 [D3] - Tide Turns II: the casino boat, both sides.
 * Harbour gate (fallback -205, -205): a hold offer opens a dialogue with
 * Wren then Corva, then a 5-minute run of 5 blipped boat stops in order
 * (rigging, safe, crew, getaway, choice). Each stop is a 2 s hold-to-work
 * offer paying PAY.petty; a clean stop (20%) pays double. A Wren
 * double-agent (35% per stop) appears with an 8 s window: a 1 s hold
 * plays both sides, letting the window lapse costs 10 s. Finishing all
 * five pays PAY.heist and the final dialogue records the choice
 * (take the money, or bring Wren down) in Profile under `story`.
 * Boat stops ride the real CasinoBoat via its debug() position plus a
 * heading estimated from movement (same trick as Act3TideTurns /
 * CasinoBoatHeist); when the boat is unseen the stops fall back to a
 * ring around the gate so the run stays playable. Reads the finale /
 * choice APIs of Act3TideTurns and Act3Aftermath through game.feature
 * with `?.` only. One blip, one ring, at most 2 peds, idle = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const GATE = { x: -205, z: -205 };
const TIME_S = 300; // 5 minutes
const WORK_S = 2;
const AGENT_S = 1; // hold to play both sides
const AGENT_WINDOW = 8;
const AGENT_P = 0.35;
const CLEAN_P = 0.2;
const DECK_Y = 0.9;
const SAVE_KEY = 'havocbay-tide-turns-ii';

const STOPS: { lx: number; lz: number; name: string }[] = [
  { lx: -4.5, lz: -8, name: 'Rigging' },
  { lx: 0, lz: 6.4, name: 'Safe' },
  { lx: 3.4, lz: 3, name: 'Crew' },
  { lx: 0, lz: 12.2, name: 'Getaway' },
  { lx: 0, lz: 0, name: 'Choice' },
];
// Fallback ring around the gate when the boat is not seen.
const FALLBACK: { x: number; z: number }[] = [
  { x: -214, z: -212 }, { x: -205, z: -214 }, { x: -196, z: -212 }, { x: -196, z: -198 }, { x: -205, z: -196 },
];

type Choice = 'money' | 'bring-down';

interface Ped { model: CharacterModel; active: boolean }

export class TideTurnsII implements System {
  static anchor = { x: GATE.x, z: GATE.z, r: 160 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker: THREE.Mesh;
  private markerMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATE.x, z: GATE.z, color: '#ffd23f', size: 10 };
  private peds: Ped[] = [];
  private tmp = new THREE.Vector3();
  private disposed = false;
  private talking = false;
  private active = false;
  private timeLeft = 0;
  private stop = 0; // 0..4, 5 = finished
  private agentOn = false; // double-agent currently live at this stop
  private agentLeft = 0;
  private agentHandled = false; // for this stop, agent already resolved (or none)
  private bothSides = 0;
  private cleanCount = 0;
  private runs = 0;
  private choice: Choice | null = null;
  private boatX = 320; private boatZ = 640;
  private prevX = NaN; private prevZ = NaN;
  private yaw = 0; private boatSeen = false;

  constructor(private game: Game) {
    (game as any).tideTurnsII = this;
    this.group.name = 'tide-turns-ii';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildGate();
    this.ring = inst.add('ring', { x: GATE.x, y: 0.05, z: GATE.z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.markerMat = mats.unique({ color: 0xffd23f, roughness: 0.4, emissive: 0xffd23f, emissiveIntensity: 0.8 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 1.1), this.markerMat);
    this.marker.castShadow = false;
    this.marker.visible = false;
    this.group.add(this.marker);
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down.'); });
  }

  busy() { return this.talking || this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, talking: this.talking,
      stop: this.stop, timeLeft: Math.ceil(this.timeLeft), agent: this.agentOn,
      bothSides: this.bothSides, clean: this.cleanCount, choice: this.choice,
      boatSeen: this.boatSeen, runs: this.runs };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.runs = Math.max(0, Number(s.runs) || 0);
      if (s.choice === 'money' || s.choice === 'bring-down') this.choice = s.choice;
    } catch { /* first run */ }
  }
  private save() { try { localStorage.setItem(SAVE_KEY, JSON.stringify({ runs: this.runs, choice: this.choice })); } catch { /* private */ } }

  private profile() {
    try { return (this.game as any).profile as { get: <T>(ns: string, key: string, def: T) => T; set: (ns: string, key: string, value: unknown) => boolean } | undefined; } catch { return undefined; }
  }
  private recordChoice(c: Choice) {
    this.choice = c;
    this.profile()?.set('story', 'tideTurnsIIChoice', c);
    this.profile()?.set('story', 'tideTurnsIIDone', true);
    this.save();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'tide-turns-ii', name: 'TIDE II', glyph: 'T', bg: '#1a6ac8',
      rows: () => [
        { t: 'Tide Turns II', s: this.active ? `Stop ${this.stop + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : this.choice ? `Last choice: ${this.choice}` : 'Harbour gate', c: '#ffd23f' },
        { t: 'Harbour gate', s: '-205, -205 - follow the gold ring', act: () => { (this.game as any).waypoint = { x: GATE.x, z: GATE.z }; } },
      ],
    });
  }

  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    for (const s of [-1, 1]) { box(GATE.x + s * 4, 2, GATE.z, 0.4, 4, 0.4, 0x6a4a2a); box(GATE.x + s * 4, 4.1, GATE.z, 0.6, 0.3, 0.6, 0xd8262c); }
    box(GATE.x, 4.4, GATE.z, 9, 0.4, 0.5, 0x1a6ac8);
    box(GATE.x, 3.8, GATE.z, 9, 0.3, 0.3, 0xffd76a);
    box(GATE.x - 2.5, 0.5, GATE.z + 2, 2, 1, 1.2, 0x7a5230);
    box(GATE.x + 2.5, 0.5, GATE.z + 2, 2, 1, 1.2, 0x2e5a8f);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'tide-turns-ii-gate'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    const defs: { female: boolean; kind: 'gang' | 'business' }[] = [
      { female: true, kind: 'business' }, { female: false, kind: 'gang' },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[d.female ? 'woman' : 'man']);
      model.applyLook(randomLook(d.kind, d.female, () => 0.31 + i * 0.17));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      model.object.visible = false;
      this.group.add(model.object);
      this.peds.push({ model, active: false });
    });
  }

  private showPed(i: number, x: number, y: number, z: number) {
    const p = this.peds[i]; if (!p) return;
    p.active = true; p.model.object.visible = true;
    p.model.object.position.set(x, y, z);
  }
  private hidePed(i: number) { const p = this.peds[i]; if (!p) return; p.active = false; p.model.object.visible = false; }

  private readBoat() {
    const d = this.game.feature<{ debug(): { x: number; z: number } }>('CasinoBoat')?.debug?.()
      ?? (this.game as any).casinoBoat?.debug?.();
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) { this.boatSeen = false; return; }
    this.boatSeen = true;
    if (Number.isFinite(this.prevX)) {
      const dx = d.x - this.prevX, dz = d.z - this.prevZ;
      if (dx * dx + dz * dz > 0.0025) this.yaw = Math.atan2(dx, dz);
    }
    this.prevX = d.x; this.prevZ = d.z; this.boatX = d.x; this.boatZ = d.z;
  }

  private stopPos(out: THREE.Vector3): THREE.Vector3 {
    const s = STOPS[this.stop];
    if (!s) return out.set(GATE.x, 0, GATE.z);
    if (this.boatSeen) {
      const sn = Math.sin(this.yaw), c = Math.cos(this.yaw);
      return out.set(this.boatX + sn * s.lz + c * s.lx, DECK_Y, this.boatZ + c * s.lz - sn * s.lx);
    }
    const f = FALLBACK[this.stop] ?? FALLBACK[0];
    return out.set(f.x, 0, f.z);
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private offer(id: string, x: number, y: number, z: number, r: number, priority: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y, z, r, priority, label, act, ...(hold ? { hold } : {}) });
  }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    this.showPed(0, GATE.x + 1.2, 0, GATE.z + 2.6);
    const tide = this.game.feature<{ debug(): { side?: string | null } }>('Act3TideTurns')?.debug?.();
    const after = this.game.feature<{ debug(): { choice?: string } }>('Act3Aftermath')?.debug?.();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: `The boat runs again and the ledger runs with it. Five stops, five minutes, both sides of the deck. You know the drill - and you know which side pays.` },
      { who: 'corva', text: tide?.side ? `You chose ${tide.side} last time${after?.choice ? ` and the city remembered: ${after.choice}` : ''}. This time I want the boat clean - or I want Wren's head on the line.` : 'Wren is skimming the boat again. Five stops, five minutes. Settle each one, play his man when he tests you, and decide at the last stop.' },
      { who: 'player', text: 'One run, both sides?', choice: [{ label: `Board the boat - 5 stops, ${TIME_S} seconds`, value: 'go' }, { label: 'Not yet', value: 'no' }] },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    this.hidePed(0);
    if (pick !== 'go') { this.game.hud.toast('NOT YET', 'Wren and Corva keep the harbour gate warm.'); return; }
    this.active = true; this.timeLeft = TIME_S; this.stop = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-turns-ii', text: 'Tide Turns II - 5 boat stops in 5 minutes' });
    this.game.hud.toast('TIDE TURNS II', `5 boat stops, ${TIME_S} seconds - follow the gold blip`);
    (this.game as any).missions?.bark('wren', 'First stop: the rigging. Hold to work it.');
    this.beginStop();
  }

  private beginStop() {
    this.agentHandled = false;
    this.agentOn = false;
    if (this.stop >= STOPS.length) return;
    if (Math.random() < AGENT_P) {
      this.agentOn = true; this.agentLeft = AGENT_WINDOW;
      const pos = this.stopPos(this.tmp);
      this.showPed(1, pos.x + 1.2, pos.y, pos.z + 1.2);
      this.game.bus.emit('toast', { big: 'WREN MAN ON DECK', small: 'Play both sides - hold now or lose 10 seconds' });
    }
  }

  private playBothSides() {
    if (!this.agentOn) return;
    this.agentOn = false; this.agentHandled = true; this.bothSides++;
    this.hidePed(1);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Tide Turns II - played both sides' });
    this.game.bus.emit('toast', { big: 'BOTH SIDES', small: `+${PAY.petty} dollars - Wren thinks you are his. Now settle the stop` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private settleStop() {
    if (!this.active || this.stop >= STOPS.length) return;
    const clean = Math.random() < CLEAN_P;
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `Tide Turns II - ${STOPS[this.stop].name}` });
    if (clean) this.cleanCount++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (clean) this.game.bus.emit('toast', { big: `CLEAN: ${STOPS[this.stop].name.toUpperCase()}`, small: `Double pay - +${pay} dollars` });
    else this.game.bus.emit('toast', { big: `${STOPS[this.stop].name.toUpperCase()} SETTLED`, small: `+${pay} dollars - ${this.stop + 1}/5` });
    this.stop++;
    if (this.stop >= STOPS.length) { void this.finish(); return; }
    this.beginStop();
  }

  private async finish() {
    this.active = false;
    this.marker.visible = false;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: 'Five stops, all settled. The money is right here - take it and we never speak of the ledger again.' },
      { who: 'corva', text: 'Or the ledger stays open, Wren, and I name every name. The boat is yours to keep clean or to keep dirty. Choose.' },
      { who: 'player', text: 'The tide turns...', choice: [
        { label: `Take the money - ${PAY.heist} dollars`, value: 'money' },
        { label: `Bring Wren down - ${PAY.heist} dollars and a clean record`, value: 'bring-down' },
      ] },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 4 } });
    if (this.disposed) return;
    this.recordChoice(pick === 'bring-down' ? 'bring-down' : 'money');
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'Tide Turns II - the boat, both sides' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tide-turns-ii' });
    if (this.choice === 'bring-down') {
      this.game.wanted.addHeat(-100);
      this.game.hud.toast('WREN BROUGHT DOWN', `+${PAY.heist} dollars - ledger open, one star cleared`);
      (this.game as any).missions?.bark('corva', 'The boat is clean. The city will remember whose side you took.');
    } else {
      this.game.wanted.addHeat(50);
      this.game.hud.toast('TOOK THE MONEY', `+${PAY.heist} dollars - Wren still remembers your face`);
      (this.game as any).missions?.bark('wren', 'Smart. The ledger stays closed - for now.');
    }
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.agentOn = false;
    this.hidePed(1); this.marker.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tide-turns-ii' });
    if (!ok) this.game.hud.toast('TIDE TURNS II FAILED', why);
    this.setHud('');
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.readBoat();
    const cam = this.game.gfx.camera.position;
    const camGate = Math.hypot(cam.x - GATE.x, cam.z - GATE.z) > 320;
    const camBoat = this.boatSeen && Math.hypot(cam.x - this.boatX, cam.z - this.boatZ) > 320;
    this.group.visible = !camGate || this.busy() || (this.boatSeen && !camBoat);
    if (camGate && !this.busy()) { this.setHud(''); return; }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;

    if (!this.active && onFoot && this.dist(GATE.x, GATE.z) < 5) {
      this.offer('tide-turns-ii-start', GATE.x, 1, GATE.z, 5, 5,
        this.choice ? `Tide Turns II again - last choice: ${this.choice} - ${PAY.heist} dollars` : `Tide Turns II - 5 boat stops - ${PAY.heist} dollars`,
        () => { void this.intro(); });
      this.ring.set(GATE.x, 0.05, GATE.z, 2.4 + Math.sin(this.game.time * 3) * 0.2);
    }

    if (!this.active) { this.marker.visible = false; this.setHud(this.choice ? `TIDE TURNS II - last choice: ${this.choice} - harbour gate` : 'WREN and CORVA are waiting at the harbour gate'); return; }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Five minutes gone - the boat sailed on.'); return; }

    const pos = this.stopPos(this.tmp);
    const stop = STOPS[this.stop];
    if (!stop) return;
    this.blip.x = pos.x; this.blip.z = pos.z; this.game.frameBlips.push(this.blip);
    this.marker.visible = true;
    this.marker.position.set(pos.x, pos.y + 0.5, pos.z);
    this.marker.rotation.y = this.yaw;
    this.markerMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 5) * 0.4;
    this.ring.set(pos.x, pos.y + 0.05, pos.z, 2.4 + Math.sin(this.game.time * 4) * 0.25);

    if (this.agentOn) {
      this.agentLeft -= dt;
      if (this.agentLeft <= 0) {
        this.agentOn = false; this.agentHandled = true; this.hidePed(1);
        this.timeLeft -= 10;
        this.game.bus.emit('toast', { big: 'LOYALTY TEST FAILED', small: 'Wren heard nothing - 10 seconds lost' });
        if (this.timeLeft <= 0) { this.end(false, 'Five minutes gone - the boat sailed on.'); return; }
      } else if (onFoot) {
        this.offer('tide-turns-ii-agent', pos.x + 1.2, pos.y + 1, pos.z + 1.2, 4, 9,
          `Wren man - play both sides (${Math.ceil(this.agentLeft)}s)`, () => this.playBothSides(), AGENT_S);
      }
    }
    if (onFoot) {
      this.offer('tide-turns-ii-stop', pos.x, pos.y + 1, pos.z, 4, 7,
        `Settle ${stop.name} (${this.stop + 1}/5) - ${PAY.petty} dollars`, () => this.settleStop(), WORK_S);
    }
    this.setHud(`TIDE TURNS II - ${stop.name.toUpperCase()} ${this.stop + 1}/5 - ${Math.ceil(this.timeLeft)}s${this.agentOn ? ' - WREN MAN: play both sides!' : ''}${this.bothSides ? ` - both sides x${this.bothSides}` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.talking = false; this.agentOn = false;
    this.hidePed(0); this.hidePed(1);
    this.ring?.remove();
    this.markerMat.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).tideTurnsII;
  }
}
