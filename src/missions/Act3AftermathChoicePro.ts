import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * S834 - Act 3 Aftermath Choice Pro: the docks are yours, decide.
 * Extends Act3Aftermath (choice / aftermath API via game.feature, `?.`)
 * and Act3TideTurns (finale API via game.feature, `?.`) with a dialogue
 * (wren, then corva) at the harbour gate, falling back to (-205, -205).
 * Five blipped aftermath stops in order - docks, crew, debt, law, choice -
 * in 300 s: hold 2 s to settle each for PAY.petty. A double-agent (35%
 * per stop) offers a 1 s hold to play both sides, or 10 s are lost when
 * its window lapses. A clean stop (20%) pays double. Finishing pays
 * PAY.heist and records the final choice (take the money / bring Wren
 * down) in Profile as story.act3Choice ('run' / 'own') plus this
 * feature's own namespace.
 */
const GATE = { x: -205, z: -205 };
const NEAR = 320;
const TIME_S = 300;
const WORK_S = 2;
const LOYAL_S = 1;
const LOYAL_WINDOW = 12;
const OFFER_R = 5;

interface Stop { key: string; label: string; x: number; z: number; line: string }
const STOPS: Stop[] = [
  { key: 'docks', label: 'Docks', x: -205, z: -205, line: 'Crates move, guns quiet, ledgers balanced - the docks settle first.' },
  { key: 'crew', label: 'Crew', x: -183, z: -188, line: 'Your people want a cut and a guarantee. Pay both, keep both.' },
  { key: 'debt', label: 'Debt', x: -227, z: -186, line: 'Every debt in the bay points back here. Close them without a war.' },
  { key: 'law', label: 'Law', x: -188, z: -232, line: 'The law walks the pier now. Give them a story they can file.' },
  { key: 'choice', label: 'The Choice', x: -222, z: -230, line: 'Last stop. Money in hand, or Wren down and the bay free?' },
];

interface Ped { model: CharacterModel; active: boolean }

export class Act3AftermathChoicePro implements System {
  static anchor = { x: GATE.x, z: GATE.z, r: 80 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATE.x, z: GATE.z, color: '#ffd23f', size: 10 };
  private disposed = false;
  private talking = false;
  private active = false;
  private stopIdx = 0;
  private timeLeft = TIME_S;
  private settled = 0;
  private loyaltyPlayed = 0;
  private doubleAgent = false;
  private loyaltyLeft = 0;
  private clean = false;
  private choice: string | null = null;
  private runs = 0;
  private peds: Ped[] = [];

  constructor(private game: Game) {
    (game as any).act3AftermathChoicePro = this;
    this.group.name = 'act3-aftermath-choice-pro';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildGate();
    this.ring = inst.add('ring', { x: GATE.x, y: 0.05, z: GATE.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: GATE.x, y: 0, z: GATE.z, sx: 1.2, sy: 14, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort('You went down.'); });
  }

  busy() { return this.active || this.talking; }

  debug() {
    return {
      active: this.active || this.talking, visible: this.group.visible,
      stop: this.stopIdx, settled: this.settled, timeLeft: Math.ceil(this.timeLeft),
      doubleAgent: this.doubleAgent, clean: this.clean, loyaltyPlayed: this.loyaltyPlayed,
      choice: this.choice, runs: this.runs, peds: this.peds.filter((p) => p.active).length,
    };
  }

  private paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }

  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(this.paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    for (const s of [-1, 1]) { box(GATE.x + s * 4, 2, GATE.z, 0.5, 4, 0.5, 0x6a4a2a); box(GATE.x + s * 4, 4.1, GATE.z, 0.7, 0.3, 0.7, 0xd8262c); }
    box(GATE.x, 4.5, GATE.z, 9.5, 0.4, 0.5, 0x1a6ac8);
    box(GATE.x, 3.9, GATE.z, 9.5, 0.3, 0.3, 0xffd76a);
    box(GATE.x - 2.4, 0.5, GATE.z + 2, 2, 1, 1.2, 0x7a5230);
    box(GATE.x + 2.4, 0.5, GATE.z + 2, 2, 1, 1.2, 0x2e5a8f);
    box(GATE.x - 5, 0.45, GATE.z + 4, 1.1, 0.9, 1.1, 0x9a6a2a);
    box(GATE.x + 5, 0.45, GATE.z + 4, 1.1, 0.9, 1.1, 0x4a6a3a);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'act3-aftermath-gate'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    const defs: { female: boolean; kind: 'worker' | 'gang' }[] = [
      { female: true, kind: 'gang' }, { female: false, kind: 'worker' },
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

  private aftermath(): { choice?: unknown; payFactor?: unknown; raidChance?: unknown } | undefined {
    try { return this.game.feature<{ choice?: unknown; payFactor?: unknown; raidChance?: unknown }>('Act3Aftermath'); } catch { return undefined; }
  }
  private finale(): { step?: number; side?: unknown; debug?: () => { step?: number; side?: unknown } } | undefined {
    try { return this.game.feature<{ step?: number; side?: unknown; debug?: () => { step?: number; side?: unknown } }>('Act3TideTurns'); } catch { return undefined; }
  }
  private finaleState(): { done: boolean; side: string } {
    const f = this.finale();
    const d = typeof f?.debug === 'function' ? f.debug() : undefined;
    const step = Number(d?.step ?? f?.step ?? 0);
    return { done: step >= 4, side: String(d?.side ?? f?.side ?? '') };
  }
  private profileSet(ns: string, key: string, value: unknown) {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private offer(id: string, x: number, z: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r: OFFER_R, priority: 5, label, act, ...(hold ? { hold } : {}) });
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  private showPedsAt(s: Stop) {
    this.peds.forEach((p, i) => {
      p.active = true; p.model.object.visible = true;
      p.model.object.position.set(s.x + (i ? 2.2 : -2.2), 0, s.z + 2);
      p.model.object.rotation.y = Math.atan2(-(s.x + (i ? 2.2 : -2.2)) + s.x, -2);
    });
  }
  private hidePeds() { for (const p of this.peds) { p.active = false; p.model.object.visible = false; } }

  private async intro() {
    if (this.talking || this.active) return;
    this.talking = true;
    const fin = this.finaleState();
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: `The gate is mine on paper, ${fin.done ? 'and I know exactly what you picked' : 'and I know exactly what you will pick'}. Settle the docks, the crew, the debt and the law - and I will still be standing when you finish.` },
      { who: 'corva', text: `Five stops, ${TIME_S} seconds. Hold to work each one for ${PAY.petty} dollars. A clean stop pays double - a double-agent pays in trouble unless you play both sides.` },
      { who: 'corva', text: fin.done ? `The Tide Turns already chose ${fin.side || 'a side'}. Now the aftermath does. First stop: the docks, right here.` : 'The Tide Turns has not finished - but the aftermath runs anyway. First stop: the docks, right here.' },
      { who: 'player', text: 'Five stops. Then I decide.' },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    this.startRun();
  }

  private startRun() {
    this.active = true; this.stopIdx = 0; this.settled = 0; this.loyaltyPlayed = 0;
    this.timeLeft = TIME_S; this.choice = null;
    this.game.bus.emit('mission', { kind: 'start', id: 'act3-aftermath-choice-pro', text: 'Settle 5 aftermath stops at the harbour gate' });
    this.game.hud.toast('AFTERMATH: FIVE STOPS', `${TIME_S} seconds - settle each for ${PAY.petty} dollars`);
    (this.game as any).missions?.bark('corva', 'Docks first, right at the gate. Hold to work it.');
    this.beginStop();
  }

  private beginStop() {
    const s = STOPS[this.stopIdx]; if (!s) return;
    this.doubleAgent = Math.random() < 0.35;
    this.loyaltyLeft = this.doubleAgent ? LOYAL_WINDOW : 0;
    this.clean = Math.random() < 0.20;
    this.showPedsAt(s);
    if (this.doubleAgent) this.game.hud.toast('DOUBLE-AGENT', 'Someone works for both sides. Play both sides in 1 s, or lose 10 s.');
  }

  private playBothSides() {
    if (!this.active || !this.doubleAgent) return;
    this.doubleAgent = false; this.loyaltyPlayed++;
    this.game.bus.emit('toast', { big: 'PLAYED BOTH SIDES', small: 'Both doors stay open. Settle the stop now.' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private settle() {
    if (!this.active || this.stopIdx >= STOPS.length) return;
    const s = STOPS[this.stopIdx];
    if (this.doubleAgent) { this.game.hud.toast('LOYALTY TEST', 'Play both sides first - or wait and lose 10 s.'); return; }
    const pay = this.clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `act3-aftermath-${s.key}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.game.hud.toast(this.clean ? `CLEAN STOP: ${s.label.toUpperCase()}` : `SETTLED: ${s.label.toUpperCase()}`, `+${pay} dollars${this.clean ? ' - double pay, nothing leaked' : ''}`);
    this.settled++;
    if (this.stopIdx >= STOPS.length - 1) { this.finishRun(); return; }
    this.stopIdx++;
    this.beginStop();
  }

  private async finishRun() {
    this.active = false; this.hidePeds();
    this.talking = true;
    const pick = await (this.game as any).dialogue?.play([
      { who: 'wren', text: 'All five settled. So take my money and run - or bring me down and own the bay clean. Your call.' },
      { who: 'corva', text: `The docks are yours either way. ${PAY.heist} dollars if you finish this, and the city will remember the choice.` },
      { who: 'player', text: 'I decide.', choice: [
        { label: `Take the money and run - ${PAY.heist} dollars`, value: 'money' },
        { label: `Bring Wren down - ${PAY.heist} dollars and a clean bay`, value: 'bring-down' },
      ] },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 4 } });
    this.talking = false;
    if (this.disposed) return;
    if (pick !== 'money' && pick !== 'bring-down') { this.game.hud.toast('NOT YET', 'Corva keeps the gate warm.'); return; }
    this.choice = pick;
    const mapped = pick === 'money' ? 'run' : 'own';
    this.profileSet('story', 'act3Choice', mapped);
    this.profileSet('story', 'act3Done', true);
    this.profileSet('act3aftermathchoicepro', 'choice', pick);
    this.profileSet('act3aftermathchoicepro', 'completed', this.settled);
    this.profileSet('act3aftermathchoicepro', 'loyaltyPlayed', this.loyaltyPlayed);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'act3-aftermath-final-choice' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'act3-aftermath-choice-pro' });
    if (pick === 'bring-down') this.game.wanted.addHeat(-100);
    else this.game.wanted.addHeat(40);
    this.runs++;
    this.game.hud.toast(pick === 'money' ? 'THE MONEY IS YOURS' : 'WREN IS DOWN', `+${PAY.heist} dollars - choice recorded: ${pick === 'money' ? 'take the money' : 'bring Wren down'}`);
    (this.game as any).missions?.bark('corva', pick === 'money' ? 'You ran with it. The bay remembers.' : 'Wren is down. The docks are yours.');
  }

  private abort(why: string) {
    if (!this.active && !this.talking) return;
    this.active = false; this.talking = false; this.hidePeds();
    this.game.bus.emit('mission', { kind: 'fail', id: 'act3-aftermath-choice-pro' });
    this.game.hud.toast('AFTERMATH LOST', why);
  }
  private fail(why: string) {
    if (!this.active) return;
    this.active = false; this.hidePeds();
    this.game.bus.emit('mission', { kind: 'fail', id: 'act3-aftermath-choice-pro' });
    this.game.hud.toast('TIME RAN OUT', why);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - GATE.x, cam.z - GATE.z) > NEAR;
    this.group.visible = !camFar || this.active || this.talking;
    if (camFar && !this.active && !this.talking) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead && !this.talking;

    if (!this.active && !this.talking && onFoot && this.dist(GATE.x, GATE.z) < OFFER_R) {
      const fin = this.finaleState();
      this.offer('act3-aftermath-start', GATE.x, GATE.z,
        `Settle the aftermath - 5 stops - ${PAY.heist} dollars${fin.done ? '' : ' (Tide Turns unfinished)'}`, () => { void this.intro(); });
    }
    this.ring.set(GATE.x, 0.05, GATE.z, 3 + Math.sin(this.game.time * 3) * 0.25);
    this.beam.setTRS(GATE.x, 0, GATE.z, 1.2, 14, 1.2);

    if (!this.active) {
      if (this.group.visible) this.setHud(this.choice ? `AFTERMATH DECIDED: ${this.choice} - ${this.runs} run(s) - gate open` : 'HARBOUR GATE - settle the aftermath: 5 stops, 300 seconds');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('The gate locked. Corva will reopen it.'); return; }
    const s = STOPS[this.stopIdx]; if (!s) return;
    this.blip.x = s.x; this.blip.z = s.z; this.game.frameBlips.push(this.blip);
    this.ring.set(s.x, 0.05, s.z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
    this.beam.setTRS(s.x, 0, s.z, 1.1, 12, 1.1);
    if (this.doubleAgent) {
      this.loyaltyLeft -= dt;
      if (this.loyaltyLeft <= 0) {
        this.doubleAgent = false; this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('LOYALTY LOST', '-10 seconds: you picked a side too late');
      }
    }
    const nearStop = onFoot && this.dist(s.x, s.z) < OFFER_R;
    if (nearStop) {
      if (this.doubleAgent) this.offer('act3-loyalty', s.x, s.z, `Play both sides - ${s.label} double-agent`, () => this.playBothSides(), LOYAL_S);
      else this.offer('act3-settle', s.x, s.z, `Settle ${s.label} (${this.stopIdx + 1}/5) - ${this.clean ? PAY.petty * 2 : PAY.petty} dollars`, () => this.settle(), WORK_S);
    }
    if (Math.hypot(cam.x - s.x, cam.z - s.z) < 120) for (const p of this.peds) if (p.active) p.model.update(dt);
    const da = this.doubleAgent ? ' - DOUBLE-AGENT: play both sides!' : this.clean ? ' - clean stop: double pay' : '';
    this.setHud(`${s.label.toUpperCase()} ${this.stopIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s${da} - ${s.line}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.talking = false; this.hidePeds();
    this.ring?.remove(); this.beam?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).act3AftermathChoicePro;
  }
}
