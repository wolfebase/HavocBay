import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Relocated S3080: old centre (-136, 116) was inside the walk-in Bowling building;
// now in the dock yard around (-451, 123). Show spot: -479,2,112,18,-464,2,112.
const CX = -464, CZ = 112;
const NEAR = 320;
const DURATION = 240;
const HOLD_S = 1.5;
const FAST_S = 40;
const PROVOKE_EVERY = 25;
const PROVOKE_WINDOW = 8;
const CONTACT_R = 3;
const OPEN_H = 17, CLOSE_H = 23;
const SWITCH_COST = 400;

const POINTS: Array<{ name: string; x: number; z: number }> = [
  { name: 'West Gate', x: -480, z: 112 },
  { name: 'North Banner', x: -464, z: 96 },
  { name: 'East Gate', x: -448, z: 112 },
  { name: 'South Banner', x: -464, z: 128 },
];

interface CrewPed {
  model: CharacterModel;
  homeX: number; homeZ: number;
  clip: string;
}

export class TruceBroker implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private cornerRing!: InstHandle;
  private pointRings: InstHandle[] = [];
  private crewA: CrewPed[] = [];
  private crewB: CrewPed[] = [];
  private prov: CrewPed | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private pointBorn = 0;
  private provTimer = PROVOKE_EVERY;
  private provActive = false;
  private provLeft = 0;
  private sepAcc = 0;
  private cooldownUntil = 0;
  private wins = 0;
  private side: -1 | 0 | 1 = -1; // -1 neutral, 0 = first crew (big pay, draws heat), 1 = second crew (steady pay, cools heat)
  private choosing = false;
  private residents: CrewPed[] = [];
  private bannerMat = mats.unique({ color: 0xffffff, roughness: 0.5, emissive: 0x664400, emissiveIntensity: 0.4 });
  private lampMat = mats.unique({ color: 0x222222, roughness: 0.6, emissive: 0x888888, emissiveIntensity: 0.6 });
  private crewNames = ['Red Kings', 'Blue Scorpions'];
  private crewColors: Array<[number, string]> = [[0xff3344, '#ff3344'], [0x3377ff, '#3377ff']];

  constructor(private game: Game) {
    (game as any).truceBroker = this;
    this.group.name = 'truce-broker';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cornerRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 7, color: 0xffd23f, owner: this.group });
    for (const p of POINTS) this.pointRings.push(inst.add('ring', { x: p.x, y: 0.06, z: p.z, scale: 3.2, color: 0x3cdc5a, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-truce-broker') ?? '{}');
      this.wins = Math.max(0, Math.floor(Number(s.wins) || 0));
      if (s.side === 0 || s.side === 1) this.side = s.side;
    } catch { /* first run */ }
    this.applySide();
  }

  private save() {
    try { localStorage.setItem('havocbay-truce-broker', JSON.stringify({ wins: this.wins, side: this.side })); } catch { /* private mode */ }
  }

  busy(): boolean { return this.active || this.choosing; }

  // The corner itself remembers: banner + lamps take the chosen crew's colour,
  // and only that crew's people stand at the table between truces.
  private applySide() {
    const hex = this.side < 0 ? 0x888888 : this.crewColors[this.side][0];
    this.bannerMat.emissive.setHex(this.side < 0 ? 0x664400 : hex);
    this.bannerMat.emissiveIntensity = this.side < 0 ? 0.4 : 1.1;
    this.bannerMat.color.setHex(this.side < 0 ? 0xffffff : hex);
    this.lampMat.emissive.setHex(hex);
    this.lampMat.emissiveIntensity = this.side < 0 ? 0.6 : 1.4;
    this.cornerRing?.setColor(this.active ? 0xff4444 : this.side < 0 ? 0xffd23f : hex);
    this.rebuildResidents();
  }

  private rebuildResidents() {
    for (const c of this.residents) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.residents = [];
    if (this.disposed) return;
    const mk = (x: number, z: number, seed: number, female: boolean) => {
      const c = this.spawnPed(x, z, seed, female);
      c.model.object.rotation.y = Math.atan2(CX - x, CZ - z);
      this.residents.push(c);
    };
    if (this.side === 0) { mk(CX - 4.5, CZ - 1.5, 11, false); mk(CX - 6, CZ + 2, 12, true); }
    else if (this.side === 1) { mk(CX + 4.5, CZ + 1.5, 13, false); mk(CX + 6, CZ - 2, 14, true); }
    else { mk(CX, CZ + 2.2, 15, false); }
  }

  private sideName(): string { return this.side < 0 ? 'no side yet' : this.crewNames[this.side]; }
  private sidePerk(): string {
    if (this.side === 0) return `big pay, +heat`;
    if (this.side === 1) return `steady pay, cools heat`;
    return 'no perk';
  }

  private build() {
    const mk = (parts: Array<{ x: number; y: number; z: number; w: number; h: number; d: number; ry?: number }>, mat: THREE.Material) => {
      const geos: THREE.BufferGeometry[] = [];
      for (const p of parts) {
        const g = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed();
        if (p.ry) g.rotateY(p.ry);
        g.translate(p.x, p.y, p.z);
        geos.push(g);
      }
      const geo = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    // Neutral corner: white table in the middle, striped barriers north/south, two banner poles.
    mk([
      { x: CX, y: 0.55, z: CZ, w: 5, h: 1.1, d: 2 },
      { x: CX - 2.6, y: 0.2, z: CZ - 0.8, w: 0.3, h: 0.4, d: 0.3 }, { x: CX + 2.6, y: 0.2, z: CZ - 0.8, w: 0.3, h: 0.4, d: 0.3 },
      { x: CX - 2.6, y: 0.2, z: CZ + 0.8, w: 0.3, h: 0.4, d: 0.3 }, { x: CX + 2.6, y: 0.2, z: CZ + 0.8, w: 0.3, h: 0.4, d: 0.3 },
      { x: CX - 4, y: 2.4, z: CZ - 9, w: 0.4, h: 4.8, d: 0.4 }, { x: CX + 4, y: 2.4, z: CZ - 9, w: 0.4, h: 4.8, d: 0.4 },
      { x: CX - 4, y: 2.4, z: CZ + 9, w: 0.4, h: 4.8, d: 0.4 }, { x: CX + 4, y: 2.4, z: CZ + 9, w: 0.4, h: 4.8, d: 0.4 },
    ], mats.std({ color: 0xe8e4da, roughness: 0.7 }));
    mk([
      { x: CX - 6, y: 0.45, z: CZ - 10, w: 12, h: 0.9, d: 0.4 }, { x: CX + 6, y: 0.45, z: CZ - 10, w: 12, h: 0.9, d: 0.4 },
      { x: CX - 6, y: 0.45, z: CZ + 10, w: 12, h: 0.9, d: 0.4 }, { x: CX + 6, y: 0.45, z: CZ + 10, w: 12, h: 0.9, d: 0.4 },
    ], mats.std({ color: 0xffd23f, roughness: 0.6 }));
    mk([
      { x: CX - 4, y: 3.6, z: CZ - 9, w: 8, h: 1.4, d: 0.15 },
      { x: CX - 4, y: 3.6, z: CZ + 9, w: 8, h: 1.4, d: 0.15 },
    ], this.bannerMat);
    // Two lamp posts flanking the table: their glow is the corner's side flag.
    mk([
      { x: CX - 3.4, y: 2.2, z: CZ - 3.2, w: 0.25, h: 4.4, d: 0.25 },
      { x: CX + 3.4, y: 2.2, z: CZ + 3.2, w: 0.25, h: 4.4, d: 0.25 },
      { x: CX - 3.4, y: 4.5, z: CZ - 3.2, w: 0.7, h: 0.35, d: 0.7 },
      { x: CX + 3.4, y: 4.5, z: CZ + 3.2, w: 0.7, h: 0.35, d: 0.7 },
    ], this.lampMat);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private crewFromGangTerritories(): void {
    const gt: any = this.game.feature('GangTerritories') as any;
    const list: any[] | undefined = gt?.territories;
    if (!Array.isArray(list) || list.length < 2) return;
    const sorted = [...list].sort((a, b) => ((a.x - CX) ** 2 + (a.z - CZ) ** 2) - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    const a = sorted[0], b = sorted[1];
    if (a?.crew?.name && b?.crew?.name && a.crew.name !== b.crew.name) {
      this.crewNames = [a.crew.name, b.crew.name];
      this.crewColors = [[a.crew.tint ?? 0xff3344, a.crew.color ?? '#ff3344'], [b.crew.tint ?? 0x3377ff, b.crew.color ?? '#3377ff']];
    }
  }

  private spawnPed(x: number, z: number, seed: number, female: boolean): CrewPed {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('gang', female, () => 0.15 + seed * 0.13)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return { model: m, homeX: x, homeZ: z, clip: 'idle' };
  }

  // Hear both crews out, then commit. With a side already picked, offer a
  // broker run for that side or a paid switch to the other crew.
  private async brokerFlow() {
    if (this.active || this.choosing || this.game.time < this.cooldownUntil) return;
    this.crewFromGangTerritories();
    if (typeof (this.game as any).dialogue?.play !== 'function') { this.startRun(); return; }
    this.choosing = true;
    try {
      const other = this.side < 0 ? 0 : (this.side === 0 ? 1 : 0);
      const pick = await (this.game as any).dialogue?.play([
        { who: this.crewNames[0], text: `We run this corner hot. Back us and every peace point pays big - but the police notice a hot corner, and heat follows you.` },
        { who: this.crewNames[1], text: `We keep it quiet and square. The pay is steadier, not flashy - and our people talk the coppers down, so your heat cools while you work.` },
        ...(this.side < 0 ? [{ who: 'player', text: 'Which side?', choice: [
          { label: `Back ${this.crewNames[0]} - big pay, heat follows`, value: '0' },
          { label: `Back ${this.crewNames[1]} - steady pay, cools heat`, value: '1' },
          { label: 'Not yet', value: 'none' },
        ] }] : [{ who: 'player', text: `You stand with ${this.sideName()} (${this.sidePerk()}).`, choice: [
          { label: `Broker a truce for ${this.sideName()}`, value: 'broker' },
          { label: `Switch to ${this.crewNames[other]} - ${SWITCH_COST} dollars`, value: 'switch' },
          { label: 'Not now', value: 'none' },
        ] }]),
      ]);
      if (this.disposed) return;
      if (pick === '0' || pick === '1') { this.side = Number(pick) as 0 | 1; this.save(); this.applySide(); this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg'); this.game.hud.toast(`SIDE PICKED`, `${this.sideName()} - ${this.sidePerk()} - the corner now flies their colour`); this.startRun(); }
      else if (pick === 'switch') { if (this.switchSide(other)) this.startRun(); }
      else if (pick === 'broker') this.startRun();
    } catch { /* no dialogue: fall back to a plain broker run */ this.startRun(); }
    finally { this.choosing = false; }
  }

  private switchSide(to: 0 | 1): boolean {
    if (this.game.player.cash < SWITCH_COST) { this.game.hud.toast('NOT ENOUGH CASH', `Switching sides costs ${SWITCH_COST} dollars`); return false; }
    this.game.bus.emit('cash', { amount: -SWITCH_COST, reason: 'switch truce side' });
    this.side = to; this.save(); this.applySide();
    this.game.hud.toast('SIDES SWITCHED', `${this.sideName()} - ${this.sidePerk()} - the corner changes colour`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    return true;
  }

  private startRun() {
    if (this.active || this.game.time < this.cooldownUntil) return;
    this.crewFromGangTerritories();
    this.crewA = [this.spawnPed(CX - 15, CZ, 1, false), this.spawnPed(CX - 17, CZ + 3, 2, true)];
    this.crewB = [this.spawnPed(CX + 15, CZ, 3, false), this.spawnPed(CX + 17, CZ - 3, 4, true)];
    this.prov = this.spawnPed(CX, CZ - 14, 5, false);
    this.active = true; this.timeLeft = DURATION; this.idx = 0; this.pointBorn = this.game.time;
    this.provTimer = PROVOKE_EVERY; this.provActive = false; this.sepAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'truce-broker', text: `Truce: ${this.crewNames[0]} vs ${this.crewNames[1]}` });
    const finish = this.side === 0 ? Math.round(PAY.big * 1.5) : PAY.big;
    this.game.bus.emit('toast', { big: 'TRUCE LIVE', small: `Hold 4 peace points in ${DURATION}s - keep the crews apart - ${this.sideName()} (${this.sidePerk()}) - finish pays ${finish} dollars` });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private end(ok: boolean, reason: string) {
    if (!this.active) return;
    this.active = false; this.provActive = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'truce-broker', text: reason });
    if (ok) {
      this.wins++;
      this.save();
      const finish = this.side === 0 ? Math.round(PAY.big * 1.5) : PAY.big;
      if (this.side === 0) this.game.wanted.addHeat(50);
      else if (this.side === 1) this.game.wanted.addHeat(-50);
      this.game.bus.emit('cash', { amount: finish, reason: `truce broker complete (${this.sideName()})` });
      this.game.hud.toast('TRUCE HELD', `All 4 points - bonus +${finish} dollars${this.side === 0 ? ' (+50 heat - hot corner)' : this.side === 1 ? ' (heat cooled)' : ''} - truces brokered ${this.wins}`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.hud.toast('TRUCE BROKEN', reason);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    this.cooldownUntil = this.game.time + 20;
    this.clearPeds();
  }

  private clearPeds() {
    for (const c of [...this.crewA, ...this.crewB]) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    if (this.prov) { try { this.group.remove(this.prov.model.object); } catch { /* gone */ } }
    this.crewA = []; this.crewB = []; this.prov = null;
  }

  private completePoint() {
    const p = POINTS[this.idx];
    const fast = this.game.time - this.pointBorn < FAST_S;
    const mult = this.side === 0 ? 1.6 : this.side === 1 ? 0.8 : 1;
    const pay = Math.round((fast ? PAY.petty * 2 : PAY.petty) * mult);
    if (this.side === 0) this.game.wanted.addHeat(15);
    else if (this.side === 1) this.game.wanted.addHeat(-40);
    this.game.bus.emit('cash', { amount: pay, reason: `truce point: ${p.name} (${this.sideName()})` });
    this.game.hud.toast(`PEACE POINT ${this.idx + 1}/4`, `${p.name} held - +${pay} dollars${fast ? ' (under 40 s - double!)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.idx++;
    if (this.idx >= POINTS.length) { this.end(true, 'All 4 peace points held'); return; }
    this.pointBorn = this.game.time;
    // Peace bought: both leaders step back to their homes, separation restored.
    for (const c of this.crewA) { c.model.object.position.set(c.homeX, 0, c.homeZ); }
    for (const c of this.crewB) { c.model.object.position.set(c.homeX, 0, c.homeZ); }
  }

  private intervene() {
    if (!this.provActive || !this.prov) return;
    this.provActive = false;
    this.game.hud.toast('PROVOCATEUR CALMED', `${this.crewNames[0]} and ${this.crewNames[1]} stand down`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.provTimer = PROVOKE_EVERY;
  }

  private onProvokeMissed() {
    this.provActive = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('FIGHT STARTS!', '-10 seconds - the provocateur slipped away');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.provTimer = PROVOKE_EVERY;
  }

  private movePed(p: CrewPed, tx: number, tz: number, speed: number, dt: number) {
    const o = p.model.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.4) { if (p.clip !== 'idle') { p.clip = 'idle'; try { p.model.play('idle', 0.15); } catch { /* clip optional */ } } return; }
    const step = Math.min(speed * dt, d);
    o.position.x += (dx / d) * step; o.position.z += (dz / d) * step;
    o.rotation.y = Math.atan2(dx, dz);
    if (p.clip !== 'walk') { p.clip = 'walk'; try { p.model.play('walk', 0.15); } catch { /* clip optional */ } }
  }

  private updateCrews(dt: number) {
    const a = this.crewA[0], b = this.crewB[0];
    if (!a || !b) return;
    // Leaders drift toward each other; followers trail their leader.
    this.movePed(a, b.model.object.position.x, b.model.object.position.z, 0.42, dt);
    this.movePed(b, a.model.object.position.x, a.model.object.position.z, 0.42, dt);
    if (this.crewA[1]) this.movePed(this.crewA[1], a.model.object.position.x - 2, a.model.object.position.z + 2, 1.1, dt);
    if (this.crewB[1]) this.movePed(this.crewB[1], b.model.object.position.x + 2, b.model.object.position.z - 2, 1.1, dt);
    for (const c of [...this.crewA, ...this.crewB]) { try { c.model.update(dt); } catch { /* not ready */ } }
  }

  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.cornerRing.setVisible(near);
    if (!near) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const hour = this.game.gfx.timeOfDay;
    this.cornerRing.setColor(this.active ? 0xff4444 : this.open() ? 0xffd23f : 0x888888);

    if (!this.active) {
      for (const r of this.pointRings) r.setVisible(false);
      for (const c of this.residents) { try { c.model.update(dt); } catch { /* not ready */ } }
      if (onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'truce-broker-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
          label: this.side < 0 ? 'Hear both crews out - pick a side' : `Broker a truce for ${this.sideName()} - ${this.sidePerk()} - 4 peace points`,
          act: () => void this.brokerFlow(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.side < 0 ? '#ffd23f' : this.crewColors[this.side][1];
        this.game.frameBlips.push(this.blip);
        this.setHud(`TRUCE BROKER - ${this.crewNames[0]} vs ${this.crewNames[1]} - ${this.sideName()} (${this.sidePerk()}) - ${this.wins} truces brokered`);
      } else {
        this.setHud(this.open() ? `TRUCE BROKER - ${this.sideName()} stands at the corner table` : `TRUCE BROKER - crews meet ${OPEN_H}:00-${CLOSE_H}:00`);
      }
      return;
    }

    // Active truce.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Time ran out - the crews drifted back to war'); return; }
    if (this.game.dead) { this.end(false, 'You went down'); return; }

    this.updateCrews(dt);
    if (this.prov) {
      const target = this.provActive ? CX : this.crewA[0]?.model.object.position.x ?? CX;
      const tz = this.provActive ? CZ : (this.crewA[0]?.model.object.position.z ?? CZ) - 3;
      this.movePed(this.prov, target, tz, this.provActive ? 0.6 : 1.2, dt);
      try { this.prov.model.update(dt); } catch { /* not ready */ }
    }

    // 1 Hz separation check: leaders within CONTACT_R break the truce.
    this.sepAcc += dt;
    if (this.sepAcc >= 1) {
      this.sepAcc = 0;
      const a = this.crewA[0], b = this.crewB[0];
      if (a && b) {
        const d = Math.hypot(a.model.object.position.x - b.model.object.position.x, a.model.object.position.z - b.model.object.position.z);
        if (d <= CONTACT_R) { this.end(false, `${this.crewNames[0]} and ${this.crewNames[1]} met - the truce broke`); return; }
      }
    }

    // Provocateur cycle.
    if (!this.provActive) {
      this.provTimer -= dt;
      if (this.provTimer <= 0 && this.prov) {
        this.provActive = true; this.provLeft = PROVOKE_WINDOW;
        this.game.hud.toast('PROVOCATEUR!', `He is stoking a fight - intervene in ${PROVOKE_WINDOW}s or lose 10 s`);
      }
    } else {
      this.provLeft -= dt;
      if (this.provLeft <= 0) { this.onProvokeMissed(); if (!this.active) return; }
    }

    const pt = POINTS[this.idx];
    for (let i = 0; i < this.pointRings.length; i++) {
      const r = this.pointRings[i];
      if (i === this.idx) { r.setVisible(true); r.setColor(0xffd23f); }
      else if (i < this.idx) { r.setVisible(true); r.setColor(0x3cdc5a); }
      else r.setVisible(false);
    }
    this.blip.x = pt.x; this.blip.z = pt.z; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);

    if (onFoot) {
      (this.game as any).interact?.offer({
        id: `truce-point-${this.idx}`, x: pt.x, y: 1, z: pt.z, r: 4, priority: 8, hold: HOLD_S,
          label: `Hold peace point ${this.idx + 1}/4 - ${pt.name} - ${Math.round((this.game.time - this.pointBorn < FAST_S ? PAY.petty * 2 : PAY.petty) * (this.side === 0 ? 1.6 : this.side === 1 ? 0.8 : 1))} dollars`,
        act: () => this.completePoint(),
      });
      if (this.provActive && this.prov) {
        const po = this.prov.model.object.position;
        (this.game as any).interact?.offer({
          id: 'truce-intervene', x: po.x, y: 1, z: po.z, r: 4, priority: 9, hold: 1.2,
          label: `Intervene - calm the provocateur (${Math.max(0, Math.ceil(this.provLeft))}s)`,
          act: () => this.intervene(),
        });
      }
    }
    void hour;
    const a = this.crewA[0], b = this.crewB[0];
    const sep = a && b ? Math.hypot(a.model.object.position.x - b.model.object.position.x, a.model.object.position.z - b.model.object.position.z) : 0;
    this.setHud(`TRUCE ${Math.ceil(this.timeLeft)}s - POINT ${this.idx + 1}/4 ${pt.name} - crews ${Math.round(sep)}m apart${this.provActive ? ` - PROVOCATEUR ${Math.max(0, Math.ceil(this.provLeft))}s!` : ''}`);
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), side: this.sideName(), wins: this.wins }; }

  dispose() {
    this.disposed = true;
    for (const c of this.residents) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.residents = [];
    this.clearPeds();
    this.bannerMat.dispose(); this.lampMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.cornerRing.remove();
    for (const r of this.pointRings) r.remove();
    this.hud?.remove();
    delete (this.game as any).truceBroker;
  }
}
