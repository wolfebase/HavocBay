/**
 * S1816 - Dry Run: keep the coat dry in the downpour.
 * A coat meter, not a footrace: rain wets you unless your umbrella is up,
 * and the wind veers 45 degrees every 15 s. Walking into the wind sheds
 * half an umbrella's protection, so you time your legs with the weather
 * instead of fighting it. 4-minute run, 5 shelters 11 m either side of
 * (1020, -260), hours 12:00-20:00, on foot.
 * A shelter reached under 30% wet pays PAY.job; all 5 pays PAY.gig.
 * A soaked arrival costs 10 s. Real weather ((game as any).weather) is
 * forced to rain for the run and restored after; local rain is the
 * fallback when weather is missing. City peds are counted via
 * (game as any).pedestrians?.peds, with 6 own peds as dressing.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 1020, CZ = -260;       // dry hill ground; dressing sits 11 m either side
const HOME_X = 1031, HOME_Z = -260;
const NEAR = 300;
const RUN_SECONDS = 240;
const OPEN_H = 12, CLOSE_H = 20;
const WET_LIMIT = 30;
const SHELTER_R = 4.5;
const CANOPY_R = 5.5;
const _m = new THREE.Matrix4();
const _cNext = new THREE.Color(0xffd23f);
const _cDone = new THREE.Color(0x3cdc5a);
const _cTodo = new THREE.Color(0x4aa3ff);
const _cUmb = new THREE.Color(0xffd23f);

interface Shelter { x: number; z: number; done: boolean; }
const ARROWS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export class DryRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private shelterBatch!: InstBatch;
  private homeRing!: InstHandle;
  private umbrella = new THREE.Group();
  private umbrellaGeo: THREE.BufferGeometry[] = [];
  private peds: CharacterModel[] = [];
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private shelters: Shelter[] = [
    { x: CX - 11, z: CZ - 30, done: false },
    { x: CX + 11, z: CZ - 30, done: false },
    { x: CX - 11, z: CZ + 30, done: false },
    { x: CX + 11, z: CZ + 30, done: false },
    { x: CX + 11, z: CZ, done: false },
  ];
  private timeLeft = 0;
  private wet = 0;
  private umbrellaUp = false;
  private windAng = Math.random() * Math.PI * 2;   // direction wind blows TO, atan2(dx, dz)
  private windT = 15;
  private tickAcc = 0;
  private lastX = 0; private lastZ = 0;
  private intoWind = false;
  private prevWeather: string | null = null;
  private prevAuto: boolean | null = null;
  private localRain = false;
  private cityPedsNear = 0;
  private ringColorState = -1;

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).dryRun = this;
    this.group.name = 'dry-run';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.shelterBatch = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 1, 3), color: 0x4aa3ff });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(this.shelters[i].x, this.ground(this.shelters[i].x, this.shelters[i].z) + 0.06, this.shelters[i].z);
      this.shelterBatch.setMatrixAt(i, _m);
      this.shelterBatch.setColorAt(i, _cTodo);
    }
    this.homeRing = inst.add('ring', { x: HOME_X, y: this.ground(HOME_X, HOME_Z) + 0.06, z: HOME_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildUmbrella();
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'dryrun', name: 'DRY RUN', glyph: 'D', bg: '#2a6fd8',
        rows: () => [
          { t: 'Dry Run', s: this.active ? `Shelter ${this.doneCount() + 1} of 5 - ${Math.ceil(this.timeLeft)}s - wet ${Math.round(this.wet)}%` : this.open() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - 5 shelters` : `Closed - opens ${OPEN_H}:00`, c: '#ffd23f' },
          { t: 'Start a run', s: `${PAY.job} dollars dry, ${PAY.gig} for all 5`, act: () => this.start() },
        ],
      });
    }
  }

  private build() {
    const east = -Math.PI / 2, west = Math.PI / 2;
    props.add(this.group, 'stall', { x: HOME_X, y: this.ground(HOME_X, HOME_Z), z: HOME_Z, rotY: east, text: 'DRY RUN', color: 0x2a6fd8 });
    props.add(this.group, 'neon', { x: HOME_X, y: this.ground(HOME_X, HOME_Z) + 4.2, z: HOME_Z, rotY: east, text: 'DRY', color: 0x35e0ff });
    props.add(this.group, 'tent', { x: HOME_X + 3, y: this.ground(HOME_X + 3, HOME_Z + 4), z: HOME_Z + 4, rotY: east, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: HOME_X, y: this.ground(HOME_X, HOME_Z + 4), z: HOME_Z + 4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: HOME_X, y: this.ground(HOME_X, HOME_Z - 4), z: HOME_Z - 4, color: 0x8a6a40 });
    for (let i = 0; i < 5; i++) {
      const s = this.shelters[i];
      const rotY = s.x > CX ? east : west;
      if (i % 2 === 0) props.add(this.group, 'tent', { x: s.x, y: this.ground(s.x, s.z), z: s.z, rotY, color: 0x2a6fd8 });
      else props.add(this.group, 'stall', { x: s.x, y: this.ground(s.x, s.z), z: s.z, rotY, text: 'SHELTER', color: 0x2f8f5b });
      props.add(this.group, 'lamp', { x: s.x + (s.x > CX ? -3 : 3), y: this.ground(s.x + (s.x > CX ? -3 : 3), s.z + 3), z: s.z + 3, color: 0xffd98a });
    }
  }

  private buildUmbrella() {
    const pole = new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6);
    pole.translate(0, 0.8, 0);
    const canopy = new THREE.ConeGeometry(1.05, 0.55, 10);
    canopy.translate(0, 1.65, 0);
    this.umbrellaGeo.push(pole, canopy);
    const poleMesh = new THREE.Mesh(pole, mats.std({ color: 0x333333, roughness: 0.5, metalness: 0.6 }));
    const canopyMesh = new THREE.Mesh(canopy, mats.std({ color: 0xd8382a, roughness: 0.6 }));
    poleMesh.castShadow = false; canopyMesh.castShadow = false;
    this.umbrella.add(poleMesh, canopyMesh);
    this.umbrella.visible = false;
    this.umbrella.name = 'dry-run-umbrella';
    this.group.add(this.umbrella);
  }

  private buildPeds() {
    const spots: [number, number][] = [
      [HOME_X - 2, HOME_Z - 2], [HOME_X + 2, HOME_Z + 2], [CX - 9, CZ - 30], [CX - 9, CZ + 30], [CX + 9, CZ + 30], [CX + 9, CZ - 30],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.1));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][0] > CX ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.peds.push(m);
      this.group.add(m.object);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private doneCount(): number { let n = 0; for (const s of this.shelters) if (s.done) n++; return n; }
  private nextShelter(): Shelter | null { for (const s of this.shelters) if (!s.done) return s; return null; }
  busy(): boolean { return this.active && !this.disposed; }

  private weather(): { name?: string; auto?: boolean; cur?: { rain?: number }; setWeather?: (n: string, i?: boolean) => void } | undefined {
    return (this.game as any).weather as ReturnType<DryRun['weather']> | undefined;
  }

  private raining(): boolean {
    if (this.localRain) return true;
    const w = this.weather();
    return w?.name === 'rain' || w?.name === 'storm' || (w?.cur?.rain ?? 0) > 0.3;
  }

  private windCompass(): string { return ARROWS[Math.round((((Math.atan2(Math.sin(this.windAng), Math.cos(this.windAng)) * 180 / Math.PI) + 360) % 360) / 45) % 8]; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    for (const s of this.shelters) s.done = false;
    this.timeLeft = RUN_SECONDS;
    this.wet = 0; this.umbrellaUp = false; this.intoWind = false;
    this.windT = 15; this.tickAcc = 0;
    this.ringColorState = -1;
    const p = this.game.player.position;
    this.lastX = p.x; this.lastZ = p.z;
    const wx = this.weather();
    if (wx?.setWeather) {
      this.prevWeather = wx.name ?? null; this.prevAuto = wx.auto ?? null;
      try { wx.auto = false; wx.setWeather('rain', true); this.localRain = false; } catch { this.prevWeather = null; this.prevAuto = null; this.localRain = true; }
    } else this.localRain = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'dry-run', text: 'Keep your coat dry - 5 shelters' });
    this.game.hud.toast('DRY RUN', `5 shelters - under ${WET_LIMIT}% wet pays ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.umbrellaUp = false;
    this.localRain = false;
    const wx = this.weather();
    if (wx?.setWeather && this.prevWeather) {
      try { wx.setWeather(this.prevWeather, true); if (this.prevAuto !== null) wx.auto = this.prevAuto; } catch { /* weather optional */ }
    }
    this.prevWeather = null; this.prevAuto = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'dry-run' });
      this.game.hud.toast('ALL DRY', `5 shelters - +${PAY.gig} dollars`);
    } else if (this.doneCount() > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dry-run' });
      this.game.hud.toast('RUN OVER', `${this.doneCount()}/5 shelters`);
    }
    this.setHud('');
  }

  private claimShelter() {
    const s = this.nextShelter();
    if (!this.active || !s) return;
    const p = this.game.player.position;
    if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 > SHELTER_R * SHELTER_R + 2) return;
    s.done = true;
    if (this.wet < WET_LIMIT) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dry shelter arrival' });
      this.game.hud.toast('DRY ARRIVAL', `Wet ${Math.round(this.wet)}% - +${PAY.job} dollars`);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('SOAKED', `Wet ${Math.round(this.wet)}% - 10 s lost`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.doneCount() === 5) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dry run all five' });
      this.stop(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private tick(d: number) {
    this.tickAcc += d;
    if (this.tickAcc < 1) return;
    this.tickAcc = 0;
    const p = this.game.player.position;
    const dx = p.x - this.lastX, dz = p.z - this.lastZ;
    this.lastX = p.x; this.lastZ = p.z;
    if (dx * dx + dz * dz > 0.25) {
      const dot = (dx * Math.sin(this.windAng) + dz * Math.cos(this.windAng)) / Math.max(0.5, Math.hypot(dx, dz));
      this.intoWind = dot < -0.4;
    }
    let under = false;
    for (const s of this.shelters) if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < CANOPY_R * CANOPY_R) { under = true; break; }
    if (under) this.wet = Math.max(0, this.wet - 3);
    else if (this.raining()) {
      if (!this.umbrellaUp) this.wet += 4.5;
      else if (this.intoWind) this.wet += 2.2;   // umbrella into the wind sheds half its protection
      else this.wet += 0.4;
    }
    this.wet = Math.max(0, Math.min(100, this.wet));
    const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    let n = 0;
    for (const q of peds) if ((q.position.x - p.x) ** 2 + (q.position.z - p.z) ** 2 < 3600) n++;
    this.cityPedsNear = n;
  }

  private refreshRings() {
    const state = this.doneCount() * 2 + (this.active ? 1 : 0);
    if (state === this.ringColorState) return;
    this.ringColorState = state;
    const next = this.nextShelter();
    for (let i = 0; i < 5; i++) {
      const s = this.shelters[i];
      this.shelterBatch.setColorAt(i, s.done ? _cDone : this.active && s === next ? _cNext : _cTodo);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.active) {
      this.timeLeft -= d;
      this.windT -= d;
      if (this.windT <= 0) {
        this.windT = 15;
        this.windAng += Math.PI / 4;
        this.game.hud.toast('WIND VEERS', `Blowing ${this.windCompass()} - watch your heading`);
      }
      this.tick(d);
      this.refreshRings();
      const next = this.nextShelter();
      if (next) {
        this.blip.x = next.x; this.blip.z = next.z; this.blip.color = this.wet < WET_LIMIT ? '#3cdc5a' : '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.setHud(`DRY ${this.doneCount()}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s - WET ${Math.round(this.wet)}% - ${this.umbrellaUp ? 'UP' : 'DOWN'} ${this.windCompass()}${this.intoWind && this.umbrellaUp ? ' INTO' : ''}`);
        if (!this.game.dead && !this.game.player.vehicle) {
          if ((p.x - next.x) ** 2 + (p.z - next.z) ** 2 < SHELTER_R * SHELTER_R) {
            (this.game as any).interact?.offer({
              id: 'dry-run-shelter', x: next.x, y: this.ground(next.x, next.z) + 1, z: next.z, r: 5, priority: 5,
              label: `Duck under shelter ${this.doneCount() + 1} - wet ${Math.round(this.wet)}%`,
              act: () => this.claimShelter(),
            });
          }
          (this.game as any).interact?.offer({
            id: 'dry-run-umbrella', x: p.x, y: this.ground(p.x, p.z) + 1, z: p.z, r: 3, priority: 4,
            label: this.umbrellaUp ? 'Stow umbrella' : 'Raise umbrella',
            act: () => { this.umbrellaUp = !this.umbrellaUp; },
          });
        }
      }
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.doneCount()}/5 shelters`); this.stop(false); }
    } else {
      this.blip.x = HOME_X; this.blip.z = HOME_Z; this.blip.color = this.open() ? '#ffd23f' : '#4aa3ff';
      this.game.frameBlips.push(this.blip);
      this.refreshRings();
      if (!this.game.dead && this.open() && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 100) {
        this.setHud(`DRY RUN - ${PAY.job} dollars dry, ${PAY.gig} for all 5`);
        if (!this.game.player.vehicle && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'dry-run-start', x: HOME_X, y: this.ground(HOME_X, HOME_Z) + 1, z: HOME_Z, r: 6, priority: 3,
            label: `Dry Run - 5 shelters, ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
      } else this.setHud('');
    }
    // Umbrella follows the player; tilted downwind.
    this.umbrella.visible = this.active && this.umbrellaUp && !this.game.dead;
    if (this.umbrella.visible) {
      this.umbrella.position.set(p.x, this.ground(p.x, p.z), p.z);
      this.umbrella.rotation.set(Math.sin(this.windAng) * 0.3, this.windAng, Math.cos(this.windAng) * 0.3);
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const m of this.peds) m.update(d);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      wet: Math.round(this.wet), umbrella: this.umbrellaUp, intoWind: this.intoWind,
      windDeg: Math.round(((this.windAng * 180 / Math.PI) % 360 + 360) % 360),
      done: this.doneCount(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(), raining: this.raining(), cityPedsNear: this.cityPedsNear, ownPeds: this.peds.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stop(false);
    this.shelterBatch.dispose();
    this.homeRing.remove();
    for (const g of this.umbrellaGeo) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).dryRun;
  }
}
