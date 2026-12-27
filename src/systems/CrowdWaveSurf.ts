import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -246, CZ = 205;
const NEAR = 320;
const PEDS = 12;
const ROUND_SECS = 180;
const BREAK_SECS = 10;
const LINE = 36;
const HALF = 18;
const LANE_OFF = 11;
const WAVE_SPEED = 4;
const RIPPLE = 0.35;
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface RingSpot { x: number; z: number; }

const RINGS: RingSpot[] = [
  { x: -246, z: 205 },
  { x: -246, z: 123 },
  { x: -246, z: 287 },
  { x: -164, z: 205 },
  { x: -328, z: 205 },
];

export class CrowdWaveSurf implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ringH!: InstHandle;
  private discH!: InstHandle;
  private crestH!: InstHandle;
  private beamH!: InstHandle;
  private blip: Blip = { x: CX + LANE_OFF, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private peds: CharacterModel[] = [];
  private pedState = new Uint8Array(PEDS);
  private gen = 0;
  private ringIdx = 0;
  private builtKey = -1;
  private active = false;
  private surfing = false;
  private roundLeft = 0;
  private done = 0;
  private s = 0;
  private amp = RIPPLE;
  private pot = 0;
  private breakT = 0;
  private acc = 0;
  private prevH = -1;
  private lastDay = -1e9;
  private best = 0;

  constructor(private game: Game) {
    (game as any).crowdWaveSurf = this;
    this.group.name = 'crowd-wave-surf';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.ringH = inst.add('ring', { x: CX + LANE_OFF, y: 0.06, z: CZ, scale: HALF + 2, color: 0xffd23f, owner: this.group });
    this.discH = inst.add('disc', { x: CX + LANE_OFF, y: 0.04, z: CZ, scale: 2.2, color: 0xff9f2e, owner: this.group });
    this.crestH = inst.add('orb', { x: CX + LANE_OFF, y: 2.1, z: CZ - HALF, scale: 0.45, color: 0x7ff2ff, owner: this.group });
    this.beamH = inst.add('beam', { x: CX + LANE_OFF, y: 0, z: CZ - HALF, sx: 0.5, sy: 7, sz: 0.5, color: 0x7ff2ff, owner: this.group });
    this.dress();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { const s = JSON.parse(localStorage.getItem('havocbay-crowd-wave') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    this.buildRing(0);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wave', name: 'WAVE', glyph: 'W', bg: '#0e7d8c',
        rows: () => [
          { t: 'Crowd Wave Surf', s: this.active ? `Ring ${this.done + 1}/5 - ${Math.ceil(this.roundLeft)}s` : 'Open 17:00-22:00', c: '#ffd23f' },
          { t: 'Start a round', s: `${PAY.gig} dollars for all 5`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy() { return this.active || this.surfing; }

  private laneX(idx: number) { return RINGS[idx].x + LANE_OFF; }
  private dirFor(idx: number) { return idx % 2 ? -1 : 1; }
  private originZ(idx: number) { return RINGS[idx].z - this.dirFor(idx) * HALF; }
  private pedZ(idx: number, i: number) { return this.originZ(idx) + this.dirFor(idx) * (i / (PEDS - 1)) * LINE; }
  private crestZ() { return this.originZ(this.ringIdx) + this.dirFor(this.ringIdx) * this.s; }
  private playerU() { return (this.game.player.position.z - this.originZ(this.ringIdx)) * this.dirFor(this.ringIdx); }
  private inBand() {
    const p = this.game.player;
    if (p.vehicle || Math.abs(p.position.x - this.laneX(this.ringIdx)) > 3.2) return false;
    const u = this.playerU();
    return u >= this.s - 1.8 && u <= this.s + 4.2;
  }

  private dress() {
    for (const spot of RINGS) {
      const lx = spot.x + LANE_OFF;
      props.add(this.group, 'barrier', { x: lx, z: spot.z - HALF - 1.5, color: 0x7ff2ff });
      props.add(this.group, 'barrier', { x: lx, z: spot.z + HALF + 1.5, color: 0x7ff2ff });
      props.add(this.group, 'crates', { x: lx + 2, z: spot.z - 12, color: 0xff9f2e });
      props.add(this.group, 'lamp', { x: lx + 7, z: spot.z + 12, color: 0xffd23f });
      props.add(this.group, 'neon', { x: lx + 2, y: 4, z: spot.z, text: 'WAVE', color: 0x7ff2ff });
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.surfing = false; this.done = 0; this.roundLeft = ROUND_SECS;
    this.breakT = 0; this.s = 0; this.amp = RIPPLE; this.pot = 0;
    this.ringIdx = 0;
    this.buildRing(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'crowd-wave-surf', text: 'Chase the crest of 5 crowds' });
    this.game.hud.toast('CROWD WAVE', 'Chase the crest - surf its front, then bank before the back wall');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.surfing = false; this.roundLeft = 0; this.breakT = 0;
    this.s = 0; this.amp = RIPPLE; this.pot = 0;
    this.setHud('');
    this.buildRing(0);
  }

  private wallReset() {
    const lost = this.surfing && this.pot > 0;
    this.surfing = false; this.s = 0; this.amp = RIPPLE;
    if (lost) { this.game.hud.toast('BACK WALL - RIPPLE RESET', `${Math.round(this.pot)} dollars unbanked lost`); this.pot = 0; }
    else if (this.active) this.game.hud.toast('BACK WALL', 'Crest reset to a ripple - chase it again');
  }

  private bank() {
    if (!this.active || this.pot < 5) { if (this.active) this.game.hud.toast('NOT YET', 'Ride the front to build the pot first'); return; }
    const pay = Math.round(this.pot);
    this.pot = 0; this.surfing = false; this.s = 0; this.amp = RIPPLE;
    this.done++;
    this.game.bus.emit('cash', { amount: pay, reason: 'crowd wave crest' });
    this.game.hud.toast(`CREST BANKED ${this.done}/5`, `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
    if (this.done >= RINGS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crowd wave gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crowd-wave-surf' });
      this.game.hud.toast('WAVE GIG BANKED', `+${PAY.gig} dollars - all five crests`);
      if (this.done > this.best) { this.best = this.done; try { localStorage.setItem('havocbay-crowd-wave', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.active = false; this.roundLeft = 0; this.setHud(''); this.buildRing(0); return;
    }
    this.ringIdx++;
    this.buildRing(this.ringIdx);
    this.game.hud.toast('NEXT CROWD', 'Follow the blip - the wave runs the other way');
  }

  private buildRing(idx: number) {
    if (idx === this.builtKey && this.peds.length) return;
    this.builtKey = idx;
    this.gen++;
    const gen = this.gen;
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
    this.pedState.fill(0);
    const spot = RINGS[idx];
    const lx = this.laneX(idx), dir = this.dirFor(idx);
    for (let i = 0; i < PEDS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.06));
      m.object.position.set(lx, 0, this.pedZ(idx, i));
      m.object.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed && gen === this.gen) m.play('idle', 0); }).catch(() => { /* model fallback stays */ });
      this.group.add(m.object);
      this.peds.push(m);
    }
    this.ringH.set(lx, 0.06, spot.z, HALF + 2);
    this.discH.set(lx, 0.04, this.crestZ(), 2.2);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private breakPulse() {
    if (this.breakT > 0 || !this.active) return;
    this.breakT = BREAK_SECS;
    this.surfing = false; this.pot = 0;
    this.game.hud.toast('PULSE BROKEN', `Shoving kills the wave - ${BREAK_SECS}s rest`);
    try { (this.game as any).pedestrians?.scare?.(_v.set(this.laneX(this.ringIdx), 1, this.crestZ()), 18); } catch { /* pedestrians optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* audio optional */ }
  }

  private pulseCheck() {
    if (!this.active || this.breakT > 0) return;
    const p = this.game.player;
    if (p.vehicle || p.moveSpeed < 3.5 || Math.abs(p.position.x - this.laneX(this.ringIdx)) > 4) return;
    for (let i = 0; i < this.peds.length; i++) {
      if (Math.abs(this.pedZ(this.ringIdx, i) - p.position.z) < 1.4 && Math.abs((i / (PEDS - 1)) * LINE - this.s) > 4) { this.breakPulse(); return; }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevH >= 0 && this.prevH < 6 && this.game.time - this.lastDay > 300) this.lastDay = this.game.time;
    this.prevH = h;
    const open = h >= 17 && h < 22;
    const spot = RINGS[this.ringIdx];

    if (this.breakT > 0) this.breakT -= d;
    if (this.active) {
      this.roundLeft -= d;
      if (this.roundLeft <= 0) {
        this.active = false; this.surfing = false; this.pot = 0; this.setHud('');
        this.game.bus.emit('mission', { kind: 'fail', id: 'crowd-wave-surf' });
        this.game.hud.toast('WAVE OVER', `Out of time - ${this.done}/5 crests`);
        this.buildRing(0);
      }
    }

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.breakT <= 0 && !this.game.player.vehicle) {
      this.s += (this.active ? WAVE_SPEED : 1.2) * d;
      if (this.s >= LINE) this.wallReset();
    }
    const crestZ = this.crestZ();
    const band = this.active && onFoot && this.breakT <= 0 && this.inBand();
    if (this.surfing && !band) this.surfing = false;
    if (this.surfing && band) {
      this.amp = Math.min(2.4, this.amp + 0.45 * d);
      this.pot += d * (10 + this.amp * 16);
    } else if (this.breakT <= 0) {
      this.amp = Math.max(RIPPLE, this.amp - 0.7 * d);
    }

    const lx = this.laneX(this.ringIdx);
    const camRing = (cam.x - lx) ** 2 + (cam.z - spot.z) ** 2 < 120 * 120;
    if (camRing && this.peds.length) {
      for (let i = 0; i < this.peds.length; i++) {
        const m = this.peds[i];
        const du = (i / (PEDS - 1)) * LINE - this.s;
        const lift = Math.exp(-(du * du) / 1.2) * Math.min(1, this.amp * 0.65) * 0.65;
        m.object.position.y = lift * (0.55 + 0.45 * Math.sin(this.game.time * 7 - i));
        const want = lift > 0.18 ? 1 : 0;
        if (want !== this.pedState[i]) {
          this.pedState[i] = want;
          if (m.ready) m.play(want ? 'dance' : 'idle', 0.15);
        }
        m.update(d);
      }
    }
    this.crestH.set(lx, 2.1, crestZ, this.surfing ? 0.6 : 0.45);
    this.beamH.set(lx, 0, crestZ, 1);
    this.discH.set(lx, 0.04, crestZ, 1.6 + this.amp * 0.9);
    _c.setHex(this.breakT > 0 ? 0xff4444 : this.surfing ? 0x3cdc5a : open ? 0x7ff2ff : 0xffd23f);
    this.crestH.setColor(_c);
    this.ringH.setColor(this.surfing ? 0x3cdc5a : this.breakT > 0 ? 0xff4444 : 0xffd23f);

    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.pulseCheck(); }

    const p = this.game.player;
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      this.blip.x = lx; this.blip.z = crestZ;
      this.blip.color = this.breakT > 0 ? '#ff4444' : this.surfing ? '#3cdc5a' : '#ffd23f';
      if (this.surfing && this.pot >= 5) {
        (this.game as any).interact?.offer({
          id: 'crowd-wave-bank', x: lx, y: 1, z: crestZ, r: 4.5, priority: 5,
          label: `Bank the wave - ${Math.round(this.pot)} dollars`,
          act: () => this.bank(),
        });
        this.setHud(`SURFING ${this.done + 1}/5 - POT ${Math.round(this.pot)} - BANK BEFORE THE WALL ${Math.ceil(this.roundLeft)}s`);
      } else if (this.surfing) {
        this.setHud(`SURFING ${this.done + 1}/5 - POT ${Math.round(this.pot)} - KEEP UP WITH THE FRONT ${Math.ceil(this.roundLeft)}s`);
      } else if (band) {
        (this.game as any).interact?.offer({
          id: 'crowd-wave-step', x: lx, y: 1, z: crestZ, r: 3.5, priority: 4,
          label: 'Surf the crest front',
          act: () => { if (this.active && !this.surfing && this.breakT <= 0 && this.inBand()) this.surfing = true; },
        });
        this.setHud(`CROWD ${this.done + 1}/5 - STEP ON THE CREST FRONT! ${Math.ceil(this.roundLeft)}s`);
      } else if (this.breakT > 0) {
        this.setHud(`PULSE BROKEN - ${Math.ceil(this.breakT)}s REST`);
      } else {
        this.setHud(`CROWD ${this.done + 1}/5 - CHASE THE CREST ${Math.ceil(this.roundLeft)}s`);
      }
    } else {
      if (!open) { this.setHud(''); return; }
      if (onFoot && (p.position.x - (CX + LANE_OFF)) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'crowd-wave-start', x: CX + LANE_OFF, y: 1, z: CZ, r: 7, priority: 3,
          label: `Ride the crowd wave - ${PAY.gig} dollars for 5 crests`,
          act: () => this.start(),
        });
        this.setHud(`CROWD WAVE - chase the crest, bank before the wall, ${PAY.gig} dollars for all 5`);
      } else {
        this.setHud('');
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible && this.peds.length > 0,
      surfing: this.surfing, ring: this.ringIdx, done: this.done,
      roundLeft: Math.max(0, this.roundLeft), peds: this.peds.length, breakT: Math.max(0, this.breakT),
      crest: Math.round(this.s), amp: +this.amp.toFixed(2), pot: Math.round(this.pot),
    };
  }

  dispose() {
    this.disposed = true;
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.ringH.remove(); this.discH.remove(); this.crestH.remove(); this.beamH.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).crowdWaveSurf;
  }
}
