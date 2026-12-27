/**
 * S1567 - Telephone Game: the whisper gets worse.
 * At (300, -152), on the pavement north of street z = -164, 12:00-20:00, on foot: a contact whispers a four-word
 * secret, then four local relay peds pass it hand to hand and each one
 * garbles exactly one word. The fun is repairing the story, not racing:
 * go to each blipped ped, hear the garbled whisper and pick the right
 * word. Deliver to the fixer with 3+ words right for PAY.job, all four
 * for PAY.gig; a garbled delivery (< 3) wastes 10 seconds of your day.
 * game.dialogue / game.phone are optional (?.) - without dialogue the
 * correction offer repairs directly. At most 4 relay peds, one stall
 * kit, one blip, checks only on offers.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 300, CZ = -152; // pavement north of street z = -164 (12 m off its centre line); props stay south of z = -148
const NEAR = 300;
const RUN_SECONDS = 240;
const RELAYS = 4;
const GARBLE_COST = 10;

const SECRETS: string[][] = [
  ['MIDNIGHT', 'HARBOR', 'GOLDEN', 'KEY'],
  ['VELVET', 'TIDE', 'SILVER', 'DOOR'],
  ['CRIMSON', 'PIRATE', 'HOLLOW', 'FLAG'],
  ['NEON', 'ORCHID', 'BRASS', 'SIGNAL'],
  ['SILENT', 'DOCK', 'COPPER', 'WHISTLE'],
  ['GOLDEN', 'MOTH', 'IVORY', 'LANTERN'],
];
const DECOYS: Record<string, string[]> = {
  MIDNIGHT: ['MORNING', 'MIDDAY', 'DAWN'], HARBOR: ['MARKET', 'BRIDGE', 'STATION'],
  GOLDEN: ['SILVER', 'IRON', 'PAPER'], KEY: ['LOCK', 'MAP', 'COIN'],
  VELVET: ['SAND', 'LEATHER', 'WOOL'], TIDE: ['WIND', 'RAIN', 'FOG'],
  SILVER: ['GOLDEN', 'STEEL', 'BRASS'], DOOR: ['GATE', 'WINDOW', 'STAIRS'],
  CRIMSON: ['AZURE', 'JADE', 'EMBER'], PIRATE: ['SAILOR', 'CAPTAIN', 'FISHER'],
  HOLLOW: ['EMPTY', 'BROKEN', 'DARK'], FLAG: ['BANNER', 'ROPE', 'ANCHOR'],
  NEON: ['LASER', 'FLAME', 'GLASS'], ORCHID: ['ROSE', 'DAISY', 'IVY'],
  BRASS: ['COPPER', 'TIN', 'LEAD'], SIGNAL: ['SHOUT', 'HORN', 'FLASH'],
  SILENT: ['LOUD', 'QUIET', 'HUSHED'], DOCK: ['PIER', 'WHARF', 'YARD'],
  COPPER: ['BRASS', 'IRON', 'ZINC'], WHISTLE: ['BELL', 'HORN', 'CHIME'],
  MOTH: ['BEETLE', 'SPIDER', 'WASP'], IVORY: ['PEARL', 'MARBLE', 'BONE'],
  LANTERN: ['CANDLE', 'TORCH', 'LAMP'],
};
const PED_NAMES = ['Mira', 'Theo', 'June', 'Rosa'] as const;

interface RelayPed { model: CharacterModel; x: number; z: number; wordIdx: number; garbled: string; }

export class TelephoneGame implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ + 3, color: '#ff5ad2', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private starting = false;
  private active = false;
  private timeLeft = 0;
  private secret: string[] = [];
  private heard: string[] = [];
  private stage = 0; // next relay index; RELAYS means deliver to fixer
  private runs = 0;
  private clean = 0;
  private peds: RelayPed[] = [];
  private pendingChoice = -1; // stage awaiting a dialogue pick

  constructor(private game: Game) {
    (game as any).telephoneGame = this;
    this.group.name = 'telephone-game';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 3, scale: 2.4, color: 0xff5ad2, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'whisper', name: 'WHISPER', glyph: 'W', bg: '#6b1f5e',
        rows: () => [
          { t: 'Telephone Game', s: this.active ? `Relay ${Math.min(this.stage + 1, RELAYS)}/${RELAYS} - ${Math.ceil(this.timeLeft)}s left` : '12:00-20:00, fix the whisper, 4 perfect runs pays gig', c: '#ff5ad2' },
          { t: this.active ? 'Hear the whisper' : 'Start a whisper run', s: this.active ? 'Go to the blip, then tap the prompt' : `${PAY.job} for 3+ words, ${PAY.gig} for all 4`, act: () => { if (!this.active) void this.beginWithIntro(); } },
          { t: 'Runs', s: `${this.runs} runs - ${this.clean} clean`, c: '#ffd23f' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: 0, text: 'WHISPER', color: 0xff5ad2 });
    props.add(this.group, 'desk', { x: CX + 5, z: CZ + 3, rotY: -0.4, text: 'FIXER' });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 4, text: 'WHISPER', color: 0xff5ad2 });
    props.add(this.group, 'crates', { x: CX - 7, z: CZ + 2, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ + 2, rotY: 0.2 });
    props.add(this.group, 'cart', { x: CX - 5, z: CZ + 4, rotY: -0.3, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 2 });
    props.add(this.group, 'bench', { x: CX - 11, z: CZ + 2, rotY: Math.PI / 2 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  private onFootNear(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  busy(): boolean { return this.active; }

  start() { if (!this.disposed && !this.active) this.beginRun(); }
  stop() { if (this.active) this.endRun(false, 'Run called off'); }

  private async beginWithIntro() {
    if (this.disposed || this.active || this.starting || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('WHISPER CLOSED', 'Opens 12:00-20:00'); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Fixer', text: 'A contact whispered a four-word secret. Four peds will pass it on - and each one garbles a word.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: `Take it - ${PAY.job} for 3+ words, ${PAY.gig} for all 4`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (!this.disposed && !this.active) this.beginRun();
  }

  private beginRun() {
    this.clearPeds();
    this.secret = SECRETS[Math.floor(Math.random() * SECRETS.length)].slice();
    this.heard = this.secret.slice();
    this.stage = 0;
    this.timeLeft = RUN_SECONDS;
    this.active = true;
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'telephone-game', text: 'Fix the whisper through four peds' });
    this.game.hud.toast('THE WHISPER', 'Four words. First relay garbles one - fix it at the blip');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.applyStageGarble();
    this.setHud('');
  }

  private spawnPeds() {
    const spots: [number, number][] = [[CX - 13, CZ + 2], [CX + 13, CZ + 2], [CX - 13, CZ + 12], [CX + 13, CZ + 12]];
    for (let i = 0; i < RELAYS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.atan2(CX - spots[i][0], CZ - spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x: spots[i][0], z: spots[i][1], wordIdx: i, garbled: '' });
    }
  }

  private clearPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
  }

  private applyStageGarble() {
    if (this.stage >= RELAYS) return;
    const ped = this.peds[this.stage];
    if (!ped) return;
    const opts = DECOYS[this.secret[ped.wordIdx]] ?? ['WRONG', 'FAKE', 'LOST'];
    ped.garbled = opts[Math.floor(Math.random() * opts.length)];
    if (ped.garbled === this.secret[ped.wordIdx]) ped.garbled = opts[0];
    this.heard[ped.wordIdx] = ped.garbled;
  }

  private async hearPed() {
    if (!this.active || this.stage >= RELAYS) return;
    const ped = this.peds[this.stage];
    if (!ped) return;
    const phrase = this.heard.join(' ');
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const opts = DECOYS[this.secret[ped.wordIdx]] ?? ['WRONG', 'FAKE', 'LOST'];
      const choices = [
        { label: this.secret[ped.wordIdx], value: 'right' },
        { label: ped.garbled, value: 'garbled' },
        { label: opts.find((o) => o !== ped.garbled) ?? 'FAKE', value: 'other' },
      ];
      try {
        const pick = await dlg.play([
          { who: PED_NAMES[this.stage], text: `They whispered: "${phrase}". Word ${ped.wordIdx + 1} sounds off - what did the contact really say?` },
          { who: 'player', text: 'That word was...', choice: choices },
        ]);
        if (this.disposed || !this.active) return;
        if (pick === 'right') this.heard[ped.wordIdx] = this.secret[ped.wordIdx];
        else this.game.hud.toast('STILL GARBLED', `Word ${ped.wordIdx + 1} stays "${this.heard[ped.wordIdx]}"`);
        this.advance();
        return;
      } catch { /* fall through to direct fix */ }
    }
    this.heard[ped.wordIdx] = this.secret[ped.wordIdx];
    this.game.hud.toast('WORD FIXED', `Word ${ped.wordIdx + 1} is now "${this.secret[ped.wordIdx]}"`);
    this.advance();
  }

  private advance() {
    this.stage++;
    if (this.stage < RELAYS) this.applyStageGarble();
    else { this.blip.x = CX + 5; this.blip.z = CZ + 3; }
    this.setHud('');
  }

  private deliver() {
    if (!this.active || this.stage < RELAYS) return;
    let right = 0;
    for (let i = 0; i < RELAYS; i++) if (this.heard[i] === this.secret[i]) right++;
    if (right >= RELAYS) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'telephone gig' });
      this.game.hud.toast('CLEAN DELIVERY', `${PAY.gig} dollars - all four words perfect`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'telephone-game' });
    } else if (right >= 3) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'telephone job' });
      this.game.hud.toast('DELIVERED', `${PAY.job} dollars - ${right}/4 words right`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'telephone-game' });
    } else {
      this.game.hud.toast('GARBLED DELIVERY', `Only ${right}/4 right - ${GARBLE_COST} seconds wasted`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'telephone-game' });
    }
    this.endRun(true, '');
  }

  private endRun(_finished: boolean, _why: string) {
    if (!this.active) return;
    this.active = false;
    this.runs++;
    this.clearPeds();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.ring.setVisible(near && !this.active);
    if (!near) return;
    if (!this.active) {
      if (this.openHours() && this.onFootNear(CX, CZ + 3, 4)) {
        (this.game as any).interact?.offer({
          id: 'telephone-start', x: CX, y: 1, z: CZ + 3, r: 4, priority: 3,
          label: `Take a whisper - ${PAY.job} for 3+ words, ${PAY.gig} for all 4`,
          act: () => void this.beginWithIntro(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('WHISPER LOST', 'The fixer gave up waiting');
      this.game.bus.emit('mission', { kind: 'fail', id: 'telephone-game' });
      this.endRun(false, 'timeout');
      return;
    }
    for (const p of this.peds) p.model.update(dt);
    if (this.stage < RELAYS) {
      const ped = this.peds[this.stage];
      if (ped) {
        this.blip.x = ped.x; this.blip.z = ped.z;
        this.game.frameBlips.push(this.blip);
        if (this.onFootNear(ped.x, ped.z, 3.5)) {
          (this.game as any).interact?.offer({
            id: `telephone-relay-${this.stage}`, x: ped.x, y: 1, z: ped.z, r: 3.5, priority: 4,
            label: `Hear ${PED_NAMES[this.stage]}'s whisper - word ${ped.wordIdx + 1} garbled`,
            act: () => void this.hearPed(),
          });
          this.setHud(`WHISPER ${this.stage + 1}/${RELAYS} - ${Math.ceil(this.timeLeft)}s left - word ${ped.wordIdx + 1} needs fixing`);
        } else {
          this.setHud(`WHISPER ${this.stage + 1}/${RELAYS} - ${Math.ceil(this.timeLeft)}s left - follow the blip`);
        }
      }
    } else {
      this.game.frameBlips.push(this.blip);
      if (this.onFootNear(CX + 5, CZ + 3, 3.5)) {
        (this.game as any).interact?.offer({
          id: 'telephone-deliver', x: CX + 5, y: 1, z: CZ + 3, r: 3.5, priority: 4,
          label: `Deliver the whisper - heard: ${this.heard.join(' ')}`,
          act: () => this.deliver(),
        });
        this.setHud(`DELIVER - ${Math.ceil(this.timeLeft)}s left - heard: ${this.heard.join(' ')}`);
      } else {
        this.setHud(`DELIVER TO THE FIXER - ${Math.ceil(this.timeLeft)}s left`);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.stage, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), peds: this.peds.length, runs: this.runs, clean: this.clean, open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPeds();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).telephoneGame;
  }
}
