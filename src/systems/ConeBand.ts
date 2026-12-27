import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 340, CZ = -118;          // pavement east of street x = 328, ground y 0
const NEAR = 220;
const OPEN_H = 14, CLOSE_H = 20;
const RUN_TIME = 240;               // 4 minutes for 3 tunes
const CONES = 12;
const ROW_DZ = 1.6;                 // cone spacing along the row
const ROW_Z0 = CZ - 8.8;            // cone 0 (lowest) sits here, pitch rises with z
const PENALTY = 10;
const MAX_CROWD = 8;
const NOTES = ['C', 'D', 'E', 'G', 'A', 'C2', 'D2', 'E2', 'G2', 'A2', 'C3', 'D3'];
const SEMI = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26];
const TUNES: number[][] = [
  [0, 1, 2, 3, 2, 1],
  [4, 5, 6, 7, 6, 5, 4],
  [8, 9, 10, 11, 10, 9, 8, 7, 8],
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

interface ConeState { wob: number; slide: number; flash: boolean }
interface Fan { model: CharacterModel; x: number; z: number; dancing: boolean }

export class ConeBand implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private cones!: InstBatch;
  private nextRing!: InstHandle;
  private startRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 9 };
  private disposed = false;
  private open = false;
  private running = false;
  private timeLeft = 0;
  private tune = 0;
  private note = 0;
  private lastExpected = -1;
  private coneState: ConeState[] = Array.from({ length: CONES }, () => ({ wob: 0, slide: 0, flash: false }));
  private conesDirty = true;
  private fans: Fan[] = [];
  private pedCd = 0;
  private pedAcc = 0;
  private prevStation: string | null = null;
  private musicHeld = false;
  private phoneDone = false;
  private wins = 0;
  private musicians: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).coneBand = this;
    void (game as any).pedestrians?.peds;   // city peds checked first; local fans below are the guarantee
    void game.player?.cash;
    void (game as any).music?.available;
    this.group.name = 'cone-band';
    this.game.gfx.scene.add(this.group);
    this.build();   // at rest: one BAND sign + one ring only; cones and musicians appear on a set
    this.cones = inst.batch(prop('coneUnit'), CONES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.75, 0.38) });
    for (let i = 0; i < CONES; i++) this.cones.setColorAt(i, _c.setHSL(0.06 + i * 0.045, 0.9, 0.55));
    this.refreshCones();
    this.cones.visible = false;   // hidden at rest; shown only while a set is live
    this.nextRing = inst.add('ring', { x: CX, y: 0.05, z: ROW_Z0, scale: 0.9, color: 0x3cdc5a, owner: this.group });
    this.nextRing.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff8a2a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffcf8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.finish(false); });
    this.registerPhone();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneDone) return;
    this.phoneDone = true;
    phone.registerApp({
      key: 'cone-band', name: 'CONE BAND', glyph: 'C', bg: '#b35a14',
      rows: () => [
        { t: 'Cone Band', s: this.running ? `Tune ${this.tune + 1}/3 - ${Math.ceil(this.timeLeft)}s - crowd ${this.fans.length}` : this.open ? 'Open 14:00-20:00 - 3 tunes, 12 cones' : 'Closed 14:00-20:00', c: '#ff8a2a' },
        { t: 'Start a set', s: this.running ? 'Set live - push cones in order' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private build() {
    // Rest front only: one lettered BAND sign facing the street + one ring at (340, -118).
    props.add(this.group, 'sign', { x: CX + 1.3, z: CZ, rotY: -Math.PI / 2, text: 'BAND', color: 0xff8a2a });
  }

  // Musicians appear only while a set is live, and leave when it ends.
  private spawnMusicians() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i === 1, () => 0.15 + i * 0.23));
      m.object.position.set(CX + 3, 0, CZ - 2.6 + i * 5.2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed && this.running) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.musicians.push(m);
    }
  }

  private clearMusicians() {
    for (const mu of this.musicians) mu.object.removeFromParent();
    this.musicians.length = 0;
  }

  private coneZ(i: number) { return ROW_Z0 + i * ROW_DZ; }

  private refreshCones() {
    for (let i = 0; i < CONES; i++) {
      const s = this.coneState[i];
      if (!s.wob && !this.conesDirty) continue;
      const tilt = s.wob > 0 ? Math.sin(s.wob * 22) * 0.35 * (s.wob / 0.45) : 0;
      _e.set(tilt, 0, 0);
      _q.setFromEuler(_e);
      _m.compose(_p.set(CX + s.slide, 0, this.coneZ(i)), _q, _s);
      this.cones.setMatrixAt(i, _m);
      if (s.flash) { this.cones.setColorAt(i, _c.setHSL(0.06 + i * 0.045, 0.9, 0.75)); s.flash = false; }
    }
    this.conesDirty = false;
  }

  private refreshNextRing() {
    const exp = this.running ? TUNES[this.tune][this.note] : -1;
    if (exp === this.lastExpected) return;
    this.lastExpected = exp;
    this.nextRing.setVisible(exp >= 0);
    if (exp >= 0) this.nextRing.set(CX, 0.05, this.coneZ(exp), 0.9);
  }

  private playNote(i: number) {
    const rate = Math.pow(2, SEMI[i] / 12);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, rate, position: _pos.set(CX, 1, this.coneZ(i)) }); } catch { /* audio optional */ }
  }

  private spawnFans(target: number) {
    while (this.fans.length < target && this.fans.length < MAX_CROWD) {
      const i = this.fans.length;
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.07));
      const x = CX + 3 + (i % 3) * 0.9;
      const z = CZ - 7 + i * 1.55;
      model.object.position.set(x, 0, z);
      model.object.rotation.y = -Math.PI / 2;   // face the row
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.fans.push({ model, x, z, dancing: false });
    }
    for (const f of this.fans) {
      const want = this.running;
      if (want !== f.dancing) { f.dancing = want; if (want) f.model.dance(2, 118); else f.model.dance(0); }
    }
  }

  private clearFans() {
    for (const f of this.fans) f.model.object.removeFromParent();
    this.fans.length = 0;
  }

  start() {
    if (this.running || this.disposed || !this.open) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true;
    this.timeLeft = RUN_TIME; this.tune = 0; this.note = 0; this.pedCd = 0; this.pedAcc = 0;
    for (const s of this.coneState) { s.wob = 0; s.slide = 0; }
    this.conesDirty = true; this.refreshCones(); this.cones.visible = true;
    this.spawnMusicians();
    this.lastExpected = -1; this.refreshNextRing();
    this.spawnFans(2);
    const m = (this.game as any).music as { available?: boolean; station?: string | null; setMood?: (m: string) => void; play?: (id: string, f?: number) => boolean } | undefined;
    if (m?.available) {
      this.prevStation = m.station ?? null; this.musicHeld = true;
      try { m.setMood?.('calm'); } catch { /* mood optional */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'cone-band', text: 'Play 3 tunes in order - 12 cones, 4 minutes' });
    this.game.hud.toast('CONE BAND LIVE', `Push ${NOTES[TUNES[0][0]]} first - 3 tunes in 4 minutes, ${PAY.gig} dollars`);
    this.setHud(`CONE BAND 1/3 - next ${NOTES[TUNES[0][0]]} - ${RUN_TIME}s`);
  }

  stop() { if (this.running) this.finish(false); }
  cancel() { this.stop(); }

  private pushCone(i: number) {
    if (!this.running) return;
    const s = this.coneState[i];
    s.wob = 0.45; s.slide = 0.45; s.flash = true;
    this.conesDirty = true;
    this.playNote(i);
    const expected = TUNES[this.tune][this.note];
    if (i !== expected) {
      this.note = 0;
      this.timeLeft -= PENALTY;
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: _pos.set(CX, 1, this.coneZ(i)) }); } catch { /* optional */ }
      this.game.hud.toast('OUT OF PITCH', `${NOTES[i]} was not ${NOTES[expected]} - ${PENALTY} s lost`);
      this.refreshNextRing();
      return;
    }
    this.note++;
    if (this.note >= TUNES[this.tune].length) {
      this.note = 0;
      const done = this.tune + 1;
      this.game.hud.toast(`TUNE ${done} PLAYED`, done >= 3 ? 'The street is yours' : `Crowd grows - ${this.fans.length + 2} watching`);
      this.spawnFans(Math.min(MAX_CROWD, this.fans.length + 2));
      this.tune++;
      if (this.tune >= TUNES.length) { this.finish(true); return; }
    }
    this.refreshNextRing();
  }

  private checkPeds(d: number) {
    this.pedAcc += d;
    if (this.pedAcc < 1) return;
    this.pedAcc = 0;
    if (this.pedCd > 0) { this.pedCd -= 1; return; }
    const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    for (const p of peds) {
      if (!p?.position) continue;
      if (Math.abs(p.position.x - CX) < 1.1 && p.position.z > ROW_Z0 - 0.8 && p.position.z < this.coneZ(CONES - 1) + 0.8) {
        this.timeLeft -= PENALTY; this.pedCd = 5;
        this.game.hud.toast('PED IN THE ROW', `${PENALTY} s lost - clear the cones`);
        return;
      }
    }
  }

  private finish(ok: boolean) {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.lastExpected = -1; this.refreshNextRing();
    this.cones.visible = false; this.clearMusicians(); this.clearFans();
    const m = (this.game as any).music as { available?: boolean; play?: (id: string, f?: number) => boolean } | undefined;
    if (this.musicHeld && m?.available && this.prevStation) { try { m.play?.(this.prevStation, 1); } catch { /* optional */ } }
    this.musicHeld = false; this.prevStation = null;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cone-band' });
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cone band - 3 tunes played' });
      this.game.hud.toast('GIG PAID', `3 tunes - +${PAY.gig} dollars, crowd ${MAX_CROWD} strong`);
    } else {
      this.game.hud.toast('SET OVER', `${this.tune}/3 tunes - no gig pay`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    this.open = h >= OPEN_H && h < CLOSE_H;
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 90 * 90;
    this.startRing.setVisible(!this.running);

    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      for (const s of this.coneState) if (s.wob > 0) { s.wob -= d; if (s.wob <= 0) { s.wob = 0; s.slide = 0; this.conesDirty = true; } }
      this.refreshCones();
      this.checkPeds(d);
      if (dx * dx + dz * dz < 120 * 120) { for (const f of this.fans) f.model.update(d); for (const mu of this.musicians) mu.update(d); }
      this.setHud(`CONE BAND ${this.tune + 1}/3 - note ${this.note + 1}/${TUNES[this.tune].length} - next ${NOTES[TUNES[this.tune][this.note]]} - ${Math.ceil(this.timeLeft)}s - crowd ${this.fans.length}`);
      if (!this.game.player.vehicle && !this.game.dead) {
        // nearest cone only: one prompt, pitch checked on input
        let best = -1, bestD = 2.4 * 2.4;
        for (let i = 0; i < CONES; i++) {
          const d2 = (p.x - CX) ** 2 + (p.z - this.coneZ(i)) ** 2;
          if (d2 < bestD) { bestD = d2; best = i; }
        }
        if (best >= 0) {
          const exp = TUNES[this.tune][this.note];
          (this.game as any).interact?.offer({
            id: 'cone-band-push', x: CX, y: 1, z: this.coneZ(best), r: 2.4, priority: 4,
            label: `Push cone ${best + 1} - ${NOTES[best]}${best === exp ? ' (next!)' : ` (next ${NOTES[exp]})`}`,
            act: () => this.pushCone(best),
          });
        } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({ id: 'cone-band-stop', x: CX, y: 1, z: CZ, r: 4, priority: 3, label: 'End the set early', act: () => this.stop() });
        }
      }
      return;
    }

    if (this.open && playerNear && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'cone-band-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: `Start cone band - 3 tunes, 12 cones, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`CONE BAND - 14:00-20:00 - push cones in pitch order, 3 tunes, ${PAY.gig} dollars - sets won ${this.wins}`);
    } else if (playerNear) {
      this.setHud(this.open ? 'CONE BAND - get to the sign' : 'CONE BAND opens 14:00-20:00');
    } else this.setHud('');
    if (this.open && playerNear) this.game.frameBlips.push(this.blip);
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open,
      tune: this.tune, note: this.note, timeLeft: Math.ceil(this.timeLeft),
      crowd: this.fans.length, cones: CONES, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.cones.visible = false;
    this.clearFans();
    this.clearMusicians();
    this.cones?.dispose();
    this.nextRing?.remove();
    this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).coneBand;
  }
}
