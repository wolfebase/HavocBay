/**
 * S838 - Witness Whisper Drill: seen, but not heard.
 * Watched pavement hub at (448, 316), north of street z = 328 (show spot
 * (463, 2, 316)); a live Witnesses witness nearby
 * also opens a drill anchored on that witness). Hours 12:00-22:00, on foot.
 * A 3-minute drill through 5 witness posts in order: hold to work 1 s to keep
 * each witness calm for PAY.petty (a distracted witness, 20%, pays double).
 * After calming, 35% of posts raise a phone: a 4-7 s call timer (the same
 * window Witnesses uses, CALL_MIN/CALL_MAX) starts and holding 1 s talks the
 * witness down; if it runs out, heat rises 0.5 star. Finishing all 5 pays
 * PAY.job and sheds 0.5 star. Real witnesses are only read through
 * game.feature('Witnesses') with ?. - their LOS flagging is never duplicated.
 * Perf: one blip, at most 3 CharacterModels, 1 Hz Witnesses poll.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HUB_X = 448, HUB_Z = 316;
const NEAR = 300;
const DRILL_SECONDS = 180;
const POSTS = 5;
const SPOT_R = 3.5;
const PHONE_R = 4.5;
const START_R = 6;
const OPEN_HOUR = 12, CLOSE_HOUR = 22;
const PHONE_CHANCE = 0.35;
const DISTRACTED_CHANCE = 0.2;
const CALL_MIN = 4, CALL_MAX = 7;
// Post offsets from the drill origin, kept on the z=316-318 pavement (never
// into the lanes at z=328 or the buildings north of it); last one lands on the hub.
const OFFSETS: readonly [number, number][] = [[-8, 0], [8, 0], [-4, 2], [4, 2], [0, 1]];

interface WitnessLike {
  ped?: { position: THREE.Vector3; alive?: boolean };
  t: number;
  group: number;
}

export class WitnessWhisperDrill implements System {
  static anchor = { x: HUB_X, z: HUB_Z, r: 90 };
  private group = new THREE.Group();
  private hubRing!: InstHandle;
  private spotRing!: InstHandle;
  private spotBeam!: InstHandle;
  private phoneOrb!: InstHandle;
  private blip: Blip = { x: HUB_X, z: HUB_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private drills = 0;
  private origin = { x: HUB_X, z: HUB_Z };
  private posts: [number, number][] = [];
  private witness: CharacterModel | null = null;
  private bystanders: CharacterModel[] = [];
  private distracted = false;
  private phoneActive = false;
  private phoneT = 0;
  private talkedDown = 0;
  private pollAcc = 0;
  private realCount = 0;
  private nearestRealT = -1;
  private offered = false;

  constructor(private game: Game) {
    (game as any).witnessWhisperDrill = this;
    this.group.name = 'witness-whisper-drill';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.hubRing = inst.add('ring', { x: HUB_X, y: 0.06, z: HUB_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.spotRing = inst.add('ring', { x: HUB_X, y: 0.06, z: HUB_Z, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.spotBeam = inst.add('beam', { x: HUB_X, y: 0, z: HUB_Z, sx: 0.5, sy: 8, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.phoneOrb = inst.add('orb', { x: HUB_X, y: 2.2, z: HUB_Z, scale: 0.35, color: 0xff4455, owner: this.group, visible: false });
    this.spawnBystanders();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'Down in the drill - drill over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'witness-whisper-drill', name: 'WHISPER DRILL', glyph: 'W', bg: '#5a3a0d',
        rows: () => [
          { t: 'Witness Whisper Drill', s: this.running ? `Post ${this.index + 1}/5 - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `Pavement 448, 316 - ${OPEN_HOUR}:00-${CLOSE_HOUR}:00, 5 posts`, c: '#ffd23f' },
          { t: 'Start drill', s: this.running ? 'Drill live' : `Finish pays ${PAY.job} dollars and sheds 0.5 star`, act: () => this.startDrill(HUB_X, HUB_Z) },
        ],
      });
    } catch { /* phone optional */ }
  }

  private witnessesApi(): { witnesses?: WitnessLike[] } | undefined {
    return this.game.feature<any>('Witnesses') ?? (this.game as any).witnesses ?? undefined;
  }

  private buildDressing() {
    // PropKit dressing lined up on the pavement (z 316-318), clear of the
    // lanes at z = 328 and of the buildings north of the pavement.
    props.add(this.group, 'bench', { x: HUB_X - 4, z: HUB_Z, rotY: Math.PI });
    props.add(this.group, 'bench', { x: HUB_X + 4, z: HUB_Z, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: HUB_X - 8, z: HUB_Z + 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: HUB_X + 8, z: HUB_Z + 2, color: 0xffd23f });
  }

  private spawnBystanders() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.31 + i * 0.17)); } catch { /* default look */ }
      m.object.position.set(HUB_X - 7 + i * 14, 0, HUB_Z + 1);
      m.object.rotation.y = i % 2 ? -0.6 : 0.6;
      this.group.add(m.object);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.bystanders.push(m);
    }
  }

  private ensureWitness(x: number, z: number) {
    if (!this.witness) {
      const m = new CharacterModel(Math.random() < 0.5 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', Math.random() < 0.5, () => 0.47)); } catch { /* default look */ }
      this.group.add(m.object);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.witness = m;
    }
    this.witness.object.position.set(x, 0, z);
    this.witness.object.rotation.y = Math.atan2(this.game.player.position.x - x, this.game.player.position.z - z);
  }

  private dropWitness() {
    if (this.witness) { this.group.remove(this.witness.object); this.witness = null; }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private startDrill(ox: number, oz: number) {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) {
      this.game.hud.toast('WHISPER DRILL CLOSED', `Open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`);
      return;
    }
    this.origin = { x: ox, z: oz };
    this.posts = OFFSETS.map(([dx, dz]) => [ox + dx, oz + dz] as [number, number]);
    this.running = true; this.index = 0; this.timeLeft = DRILL_SECONDS;
    this.talkedDown = 0; this.phoneActive = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-whisper-drill', text: 'Calm 5 witnesses - keep phones down' });
    this.game.hud.toast('WHISPER DRILL', `5 witness posts in 3 minutes - each ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showPost();
  }

  private showPost() {
    const [x, z] = this.posts[this.index] ?? [HUB_X, HUB_Z];
    this.distracted = Math.random() < DISTRACTED_CHANCE;
    this.phoneActive = false; this.phoneT = 0;
    this.spotRing.set(x, 0.06, z, 2); this.spotRing.setColor(0xffd23f); this.spotRing.setVisible(true);
    this.spotBeam.set(x, 0, z, 1); this.spotBeam.setColor(0xffd23f); this.spotBeam.setVisible(true); this.phoneOrb.setVisible(false);
    this.blip.x = x; this.blip.z = z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.ensureWitness(x, z);
  }

  private calmWitness() {
    if (!this.running || this.phoneActive) return;
    const pay = this.distracted ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'witness kept calm' });
    this.game.hud.toast(`WITNESS CALMED ${this.index + 1}/5`, this.distracted ? `Distracted - double pay +${pay} dollars` : `Quiet - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (Math.random() < PHONE_CHANCE) {
      this.phoneActive = true;
      this.phoneT = CALL_MIN + Math.random() * (CALL_MAX - CALL_MIN);
      const [x, z] = this.posts[this.index] ?? [HUB_X, HUB_Z];
    this.spotRing.setColor(0xff4455); this.spotBeam.setColor(0xff4455); this.phoneOrb.set(x, 2.2, z, 0.4); this.phoneOrb.setVisible(true);
      this.blip.color = '#ff4455';
      this.game.hud.toast('PHONE RAISED!', `Talk the witness down in ${Math.ceil(this.phoneT)}s or heat rises 0.5 star`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.nextPost();
  }

  private talkDown() {
    if (!this.running || !this.phoneActive) return;
    this.talkedDown++;
    this.phoneActive = false;
    this.game.hud.toast(`TALKED DOWN ${this.index + 1}/5`, 'Phone stays in the pocket - no heat');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextPost();
  }

  private phoneBlown() {
    this.phoneActive = false;
    this.dropWitness();
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.hud.toast(`CALL WENT THROUGH ${this.index + 1}/5`, 'Witness called it in - wanted +0.5 star');
    this.nextPost();
  }

  private nextPost() {
    this.index++;
    if (this.index >= this.posts.length) { this.finishDrill(); return; }
    this.showPost();
  }

  private finishDrill() {
    this.drills++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'witness whisper drill complete' });
    if (this.game.wanted?.heat > 0) { try { this.game.wanted.addHeat(-50); } catch { /* wanted optional */ } }
    this.game.bus.emit('mission', { kind: 'pass', id: 'witness-whisper-drill', text: `All 5 witnesses calmed - +${PAY.job} dollars` });
    this.game.hud.toast('DRILL COMPLETE!', `All 5 calm${this.talkedDown ? `, ${this.talkedDown} talked down` : ''} - +${PAY.job} dollars, heat -0.5 star`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endDrill(true);
  }

  private endDrill(ok = false, why = '') {
    if (!this.running) return;
    this.running = false; this.phoneActive = false;
    this.spotRing.setVisible(false); this.spotBeam.setVisible(false); this.phoneOrb.setVisible(false); this.dropWitness();
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DRILL OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'witness-whisper-drill', text: `Time up on witness ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on witness ${this.index + 1} of 5`);
    this.endDrill(false);
  }

  private pollWitnesses() {
    const list = this.witnessesApi()?.witnesses;
    this.realCount = Array.isArray(list) ? list.length : 0;
    this.nearestRealT = -1;
    if (!Array.isArray(list)) return;
    const p = this.game.player.position;
    for (const w of list) {
      if (!w?.ped || w.ped.alive === false) continue;
      const d2 = (w.ped.position.x - p.x) ** 2 + (w.ped.position.z - p.z) ** 2;
      if (d2 <= 36 && (this.nearestRealT < 0 || w.t < this.nearestRealT)) this.nearestRealT = w.t;
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.offered = false;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HUB_X, cam.z - HUB_Z) < NEAR;
    this.group.visible = camNear || this.running;
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.pollWitnesses(); }
    const p = this.game.player;
    const onFoot = !this.game.dead && !p.vehicle;
    const hours = this.inHours();

    if (!this.running) {
      this.hubRing.set(HUB_X, 0.06, HUB_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.hubRing.setVisible(camNear);
      if (!camNear && this.nearestRealT < 0) { this.setHud(''); return; }
      if (hours && onFoot) {
        this.blip.x = HUB_X; this.blip.z = HUB_Z; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        if ((p.position.x - HUB_X) ** 2 + (p.position.z - HUB_Z) ** 2 < START_R * START_R) {
          this.offered = true;
          (this.game as any).interact?.offer({
            id: 'witness-whisper-drill-hub', x: HUB_X, y: 1, z: HUB_Z, r: START_R, priority: 4, hold: 1,
            label: `Start whisper drill - 5 posts, finish pays ${PAY.job} dollars`,
            act: () => this.startDrill(HUB_X, HUB_Z),
          });
        } else if (this.nearestRealT >= 0) {
          this.offered = true;
          (this.game as any).interact?.offer({
            id: 'witness-whisper-drill-witness', x: p.position.x, y: 1, z: p.position.z, r: 6, priority: 4, hold: 1,
            label: `Start whisper drill at this witness - finish pays ${PAY.job} dollars`,
            act: () => this.startDrill(p.position.x, p.position.z),
          });
        }
        this.setHud(hours ? `WHISPER DRILL - pavement 448,316 - 5 posts in 3 minutes${this.realCount ? ` - ${this.realCount} real witness${this.realCount > 1 ? 'es' : ''} flagged` : ''}` : `WHISPER DRILL - open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`);
      } else {
        this.setHud(hours ? '' : `WHISPER DRILL - open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`);
      }
      if (camNear) for (const b of this.bystanders) b.update(dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    if (this.phoneActive) {
      this.phoneT -= dt;
      if (this.phoneT <= 0) { this.phoneBlown(); return; }
      const [x, z] = this.posts[this.index] ?? [HUB_X, HUB_Z];
      this.phoneOrb.set(x, 2.2 + Math.sin(this.game.time * 6) * 0.12, z, 0.35 + Math.sin(this.game.time * 6) * 0.08);
      this.spotRing.set(x, 0.06, z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.blip.x = x; this.blip.z = z; this.blip.color = '#ff4455'; this.game.frameBlips.push(this.blip);
      if (onFoot && (p.position.x - x) ** 2 + (p.position.z - z) ** 2 < PHONE_R * PHONE_R) {
        this.offered = true;
        (this.game as any).interact?.offer({
          id: 'witness-whisper-drill-talk-down', x, y: 1, z, r: PHONE_R, priority: 6, hold: 1,
          label: `Talk witness down ${this.index + 1}/5 - hold to work, ${Math.ceil(this.phoneT)}s left`,
          act: () => this.talkDown(),
        });
      }
      if (this.witness && camNear) this.witness.update(dt);
      this.setHud(`WITNESS ${this.index + 1}/5 - PHONE RAISED - talk them down in ${Math.ceil(this.phoneT)}s - ${Math.ceil(this.timeLeft)}s drill left`);
      return;
    }

    const [x, z] = this.posts[this.index] ?? [HUB_X, HUB_Z];
    this.spotRing.set(x, 0.06, z, 2 + Math.sin(this.game.time * 5) * 0.3);
    this.blip.x = x; this.blip.z = z; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
    if (onFoot && (p.position.x - x) ** 2 + (p.position.z - z) ** 2 < SPOT_R * SPOT_R) {
      this.offered = true;
      (this.game as any).interact?.offer({
        id: 'witness-whisper-drill-calm', x, y: 1, z, r: SPOT_R, priority: 5, hold: 1,
        label: `Keep witness ${this.index + 1}/5 calm - hold to work, +${this.distracted ? PAY.petty * 2 : PAY.petty} dollars${this.distracted ? ' (distracted - double)' : ''}`,
        act: () => this.calmWitness(),
      });
    }
    if (this.witness && camNear) {
      this.witness.object.rotation.y = Math.atan2(p.position.x - x, p.position.z - z);
      this.witness.update(dt);
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`WITNESS ${this.index + 1}/5 - ${this.distracted ? 'DISTRACTED - double pay - ' : ''}GET TO THE MARKER - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.position.x - x, p.position.z - z))}m - finish pays ${PAY.job} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, talkedDown: this.talkedDown, phoneActive: this.phoneActive,
      phoneT: Math.max(0, Math.round(this.phoneT * 10) / 10), realWitnesses: this.realCount,
      witness: !!this.witness, bystanders: this.bystanders.length, offered: this.offered,
      hubX: HUB_X, hubZ: HUB_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropWitness();
    for (const b of this.bystanders) this.group.remove(b.object);
    this.bystanders.length = 0;
    try { this.hubRing.remove(); this.spotRing.remove(); this.spotBeam.remove(); this.phoneOrb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).witnessWhisperDrill;
  }
}
