import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { sampleH } from '../world/Heightfield';

const CX = 955, CZ = -630;
const NEAR = 300;
const BRIBE = 120;
const RUN_HEAT = 15;
const RUN_TIME = 240;
const OPEN_H = 11, CLOSE_H = 19;

interface Cp { x: number; y: number; z: number; ring: InstHandle; done: boolean }
type Choice = 'bribe' | 'run';

export class CheckpointBribe implements System {
  static anchor = { x: CX, z: -630, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private cps: Cp[] = [];
  private officers: CharacterModel[] = [];
  private car: { destroyed?: boolean; input: { handbrake: boolean } } | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private idx = 0;
  private left = 0;
  private runBribes = 0;
  private runRuns = 0;
  private deciding = false;
  private memory: (Choice | null)[] = [null, null, null, null];
  private runs = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 0;
  private officerAcc = 0;
  private glowMat = mats.unique({ color: 0x1a1a22, emissive: 0xffc832, emissiveIntensity: 0.9 });

  constructor(private game: Game) {
    (game as any).checkpointBribe = this;
    this.group.name = 'checkpoint-bribe';
    this.game.gfx.scene.add(this.group);
    this.gy = this.ground(CX, CZ);
    this.load();
    this.build();
    this.makeOfficers();
    this.makeCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.fail('BUSTED', 'You went down at the checkpoint line.'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'checkpoint-bribe', name: 'CHECKPOINT', glyph: 'C', bg: '#8a6d1a',
        rows: () => [
          { t: 'Checkpoint Bribe', s: this.running ? `Checkpoint ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `Open 11:00-19:00 - win ${PAY.big} dollars` : 'Closed - opens 11:00', c: '#ffd23f' },
          { t: 'Your record', s: this.memory.map((m) => m ?? '-').join('  ') + `  runs ${this.runs}`, c: '#9ad6ff' },
          { t: 'Go to the line', s: `901, -630 - ${BRIBE} dollars a bribe, ${RUN_HEAT} heat a run`, act: () => this.start() },
        ],
      });
    }
  }

  /** On-air / external stop: ends a live run without paying. */
  stop() { if (this.running) this.fail('LINE ABANDONED', 'The checkpoints reset - your record stays.'); }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* heightfield fallback */ }
    return sampleH(x, z);
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-checkpoint-bribe') ?? '{}');
      if (Array.isArray(s.choices)) for (let i = 0; i < 4; i++) if (s.choices[i] === 'bribe' || s.choices[i] === 'run') this.memory[i] = s.choices[i];
      this.runs = Number(s.runs) || 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-checkpoint-bribe', JSON.stringify({ choices: this.memory, runs: this.runs })); } catch { /* private mode */ }
  }

  private build() {
    for (let i = 0; i < 4; i++) {
      const x = CX - 54 + i * 36, z = CZ;
      const y = this.ground(x, z);
      const ring = inst.add('ring', { x, y: y + 0.06, z, scale: 3, color: i === 0 ? 0xffd23f : 0x8a93a0, owner: this.group });
      this.cps.push({ x, y, z, ring, done: false });
      props.add(this.group, 'barrier', { x: x - 2.2, y: this.ground(x - 2.2, z + 3.4), z: z + 3.4, rotY: 0.08, color: 0xffc832 });
      props.add(this.group, 'barrier', { x: x + 2.2, y: this.ground(x + 2.2, z - 3.4), z: z - 3.4, rotY: -0.06, color: 0xffc832 });
      props.add(this.group, 'neon', { x, y: this.ground(x, z + 5.6) + 4.2, z: z + 5.6, text: 'CHECK', color: 0xffc832 });
      props.add(this.group, 'cones', { x: x - 5, y: this.ground(x - 5, z + 4.4), z: z + 4.4, rotY: Math.PI / 2, color: 0xff7a2a });
      if (i === 0) {
        props.add(this.group, 'gantry', { x, y, z, rotY: 0, text: 'CHECKPOINT', color: 0xffc832 });
        props.add(this.group, 'crates', { x: x - 7.5, y: this.ground(x - 7.5, z + 5), z: z + 5, rotY: 0.25, color: 0x9a6b3a });
        props.add(this.group, 'lamp', { x: x + 6.5, y: this.ground(x + 6.5, z + 5), z: z + 5, color: 0xffd98a });
      }
    }
    // Ground glow strip under the active checkpoint, one small emissive mesh.
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(14, 1.2), this.glowMat);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(CX - 54, this.cps[0].y + 0.04, CZ + 1.2);
    strip.castShadow = false;
    this.group.add(strip);
    this.strip = strip;
  }
  private strip!: THREE.Mesh;

  private makeOfficers() {
    for (let i = 0; i < 4; i++) {
      const cp = this.cps[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.3 + i * 0.12));
      m.object.position.set(cp.x + 2.4, this.ground(cp.x + 2.4, cp.z + 2.6), cp.z + 2.6);
      m.object.rotation.y = Math.PI * 0.75;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.officers.push(m);
    }
  }

  private makeCar() {
    try {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(CX - 54 + 3, this.ground(CX - 54 + 3, CZ - 6.5) + 0.9, CZ - 6.5), Math.PI / 2, 0x2244aa);
      v.input.handbrake = true;
      this.car = v as typeof this.car;
    } catch { this.car = null; }
  }

  busy() { return this.running; }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private bribeCost(i: number) { return BRIBE + 40 * this.runBribes + (this.memory[i] === 'bribe' ? 30 : 0); }
  private runHeat(i: number) { return RUN_HEAT + 5 * this.runRuns + (this.memory[i] === 'run' ? 5 : 0); }

  private start() {
    if (this.running || this.deciding) return;
    this.running = true; this.idx = 0; this.left = RUN_TIME; this.runBribes = 0; this.runRuns = 0;
    for (const cp of this.cps) { cp.done = false; cp.ring.setColor(0x8a93a0); }
    this.cps[0].ring.setColor(0xffd23f);
    this.strip.position.set(this.cps[0].x, this.cps[0].y + 0.04, this.cps[0].z + 1.2);
    this.runs++; this.save();
    this.game.bus.emit('mission', { kind: 'start', id: 'checkpoint-bribe', text: 'Clear 4 checkpoints' });
    this.game.hud.toast('CHECKPOINT LINE', `Clear 4 in ${RUN_TIME / 60} min - bribe or run`);
    this.sound(0.4);
  }

  private async decide() {
    if (this.deciding || !this.running) return;
    const i = this.idx;
    const cost = this.bribeCost(i), heat = this.runHeat(i);
    this.deciding = true;
    let pick: unknown;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      pick = await dlg.play([
        { who: 'Officer', text: `Checkpoint ${i + 1} of 4. Papers? ${this.memory[i] ? `Last time here: ${this.memory[i]}. They remember.` : ''} Bribe is ${cost} dollars - or run it and take ${heat} heat.` },
        { who: 'player', text: 'What do I do?', choice: [
          { label: `Bribe - ${cost} dollars, heat down`, value: 'bribe' },
          { label: `Run it - +${heat} heat, road opens`, value: 'run' },
        ] },
      ]);
    }
    this.deciding = false;
    if (this.disposed || !this.running) return;
    if (pick !== 'bribe' && pick !== 'run') pick = this.game.player.cash >= cost ? 'bribe' : 'run';
    this.applyChoice(pick as Choice, cost, heat);
  }

  private applyChoice(pick: Choice, cost: number, heat: number) {
    const i = this.idx;
    if (pick === 'bribe' && this.game.player.cash >= cost) {
      this.game.bus.emit('cash', { amount: -cost, reason: 'checkpoint bribe' });
      this.game.wanted?.addHeat(-35);
      this.runBribes++;
      this.memory[i] = 'bribe';
      this.game.hud.toast(`BRIBED CP${i + 1}`, `-${cost} dollars, heat down - next checkpoint stricter`);
    } else {
      // Ran it (or could not pay): heat climbs, the road opens.
      this.game.wanted?.addHeat(heat);
      this.runRuns++;
      this.memory[i] = 'run';
      this.game.hud.toast(`RAN CP${i + 1}`, `+${heat} heat - road opens`);
    }
    this.save();
    this.sound(0.5);
    const cp = this.cps[i];
    cp.done = true; cp.ring.setColor(0x3cdc5a);
    this.idx++;
    if (this.idx >= 4) { this.win(); return; }
    this.cps[this.idx].ring.setColor(0xffd23f);
    this.strip.position.set(this.cps[this.idx].x, this.cps[this.idx].y + 0.04, this.cps[this.idx].z + 1.2);
  }

  private win() {
    this.running = false;
    this.game.bus.emit('mission', { kind: 'pass', id: 'checkpoint-bribe' });
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'checkpoints cleared' });
    this.game.hud.toast('ALL FOUR CLEAR', `+${PAY.big} dollars - your heat stays yours to manage`);
    this.sound(0.6);
  }

  private fail(big: string, small: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'checkpoint-bribe' });
    this.game.hud.toast(big, small);
  }

  private sound(v: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: v, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearOfficers = dx * dx + dz * dz < 120 * 120;
    if (nearOfficers) {
      this.officerAcc += dt;
      const refreshY = this.officerAcc >= 0.1;
      if (refreshY) this.officerAcc = 0;
      for (let i = 0; i < this.officers.length; i++) {
        const o = this.officers[i], cp = this.cps[i];
        if (!cp) continue;
        // Officers pace a small arc on their shoulder instead of standing frozen.
        const sway = Math.sin(this.game.time * 0.6 + i * 1.7) * 1.1;
        o.object.position.x = cp.x + 2.4 + sway * 0.4;
        o.object.position.z = cp.z + 2.6 + sway * 0.3;
        if (refreshY) o.object.position.y = this.ground(o.object.position.x, o.object.position.z);
        o.object.rotation.y = Math.PI * 0.75 + sway * 0.12;
        o.update(dt);
      }
    }

    if (this.running) {
      this.left -= Math.min(dt, 0.05);
      if (this.left <= 0) { this.fail('TIME UP', 'The line closed - try again when it reopens.'); this.setHud(''); return; }
      const cp = this.cps[this.idx];
      this.blip.x = cp.x; this.blip.z = cp.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.glowMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 4) * 0.35;
      if (onFoot && (p.x - cp.x) ** 2 + (p.z - cp.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `checkpoint-bribe-${this.idx}`, x: cp.x, y: cp.y + 1, z: cp.z, r: 5, priority: 4,
          label: `Checkpoint ${this.idx + 1}/4 - bribe ${this.bribeCost(this.idx)} dollars or run (+${this.runHeat(this.idx)} heat)`,
          act: () => this.decide(),
        });
      }
      const secs = Math.ceil(this.left);
      this.setHud(`CHECKPOINT ${this.idx + 1}/4 - ${secs}s - bribes ${this.runBribes} runs ${this.runRuns} - heat ${this.game.wanted?.level ?? 0}`);
    } else {
      this.glowMat.emissiveIntensity = 0.55;
      const cp = this.cps[0];
      const nearStart = (p.x - cp.x) ** 2 + (p.z - cp.z) ** 2 < 64;
      if (this.open() && onFoot && nearStart) {
        this.blip.x = cp.x; this.blip.z = cp.z;
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'checkpoint-bribe-start', x: cp.x, y: cp.y + 1, z: cp.z, r: 6, priority: 4,
          label: `Checkpoint Bribe - clear 4 in ${RUN_TIME / 60} min for ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(this.memory.some((m) => m) ? `Checkpoint line open - history: ${this.memory.map((m) => m ?? '-').join(' ')}` : 'Checkpoint line open - bribe or run, your call sticks');
      } else {
        this.setHud('');
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, ground: +this.gy.toFixed(2), checkpoint: this.idx, timeLeft: Math.max(0, Math.ceil(this.left)), memory: [...this.memory], bribes: this.runBribes, runs: this.runRuns };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ } }
    this.car = null;
    for (const o of this.officers) this.group.remove(o.object);
    this.officers.length = 0;
    for (const cp of this.cps) cp.ring.remove();
    this.cps.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.glowMat.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).checkpointBribe;
  }
}
