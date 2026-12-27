import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';

const CX = -56, CZ = -16; // downtown plaza (55 x 55 m around -41, -41)
const NEAR = 320;
const RUN_TIME = 300;
const TAIL_NEED = 45;
const TAIL_LO = 15, TAIL_HI = 30;
const SPOT_R = 10, SPOT_NEED = 6;
const FLAG_OFFSETS: readonly (readonly [number, number])[] = [[-12, 0], [12, 0], [0, -14]]; // all inside the plaza
const FLAG_COLOR_RIVAL = 0xff3344;
const FLAG_COLOR_OURS = 0xffd45a;
// Road loop around the plaza block: only road intersections, so the convoy
// drives on the carriageway and never through a building.
const ROUTE: readonly (readonly [number, number])[] = [[-82, 0], [-82, -82], [0, -82], [0, 0], [-82, 0]];

export class CrewDoubleCross implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private flags: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'tail' | 'plant' = 'idle';
  private cars: Vehicle[] = [];
  private routeIdx = 0;
  private timeLeft = 0;
  private tailBank = 0;
  private tailMark = 0;
  private plantIdx = 0;
  private planted = 0;
  private spotT = 0;
  private spotCd = 0;
  private footGrace = 0;
  private acc = 0;
  private localFlipped = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 10 };
  private readonly _m = new THREE.Matrix4();
  private readonly _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).crewDoubleCross = this;
    this.group.name = 'crew-double-cross';
    this.game.gfx.scene.add(this.group);
    this.flags = inst.batch('pole', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 3, 0.35), color: FLAG_COLOR_RIVAL });
    this.flags.visible = false;
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff3344, owner: this.group });
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: 2.6, text: 'CROSS', color: 0xff3344 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.finish(false, 'You went down'); });
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 || h < 1; }
  private nearCam(): boolean { const cam = this.game.gfx.camera.position; return (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.phase !== 'idle' || !this.open() || !this.game.player.vehicle || this.game.dead) return;
    this.cars = [];
    const kinds = ['sedan', 'muscle', 'suv'].filter((k) => k in VEHICLE_SPECS);
    for (let i = 0; i < 3; i++) {
      const v = this.game.spawnVehicle(kinds[i % kinds.length], new THREE.Vector3(CX, 0.9, CZ - 14 - i * 14), 0, i === 0 ? 0x7a1a1a : 0x5a1212);
      v.driver = 'ai'; v.input.handbrake = false;
      this.cars.push(v);
    }
    this.routeIdx = 0; this.timeLeft = RUN_TIME; this.tailBank = 0; this.tailMark = 0;
    this.plantIdx = 0; this.planted = 0; this.spotT = 0; this.spotCd = 0; this.footGrace = 0;
    this.phase = 'tail';
    this.flags.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'crew-double-cross', text: 'Tail the rival convoy 15-30 m back for 45 s' });
    this.game.hud.toast('DOUBLE-CROSS', 'Tail the convoy 15-30 m behind - do not get closer than 10 m');
  }

  private driveConvoy() {
    for (let i = 0; i < this.cars.length; i++) {
      const v = this.cars[i];
      if (!v || v.destroyed) continue;
      let tx: number, tz: number;
      if (i === 0) {
        const wp = ROUTE[this.routeIdx % ROUTE.length];
        tx = wp[0]; tz = wp[1];
        if (Math.hypot(tx - v.position.x, tz - v.position.z) < 6) this.routeIdx++;
      } else {
        const ahead = this.cars[i - 1];
        if (!ahead || ahead.destroyed) { v.input.throttle = 0; v.input.steer = 0; continue; }
        const f = ahead.forward();
        tx = ahead.position.x - f.x * 14; tz = ahead.position.z - f.z * 14;
      }
      const dx = tx - v.position.x, dz = tz - v.position.z;
      const dist = Math.hypot(dx, dz);
      const f = v.forward();
      const cross = f.z * dx - f.x * dz;
      v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
      v.input.throttle = dist < 10 ? 0.45 : Math.abs(cross) > dist * 0.85 ? 0.3 : 0.72;
      v.input.handbrake = false;
    }
  }

  private flagPos(i: number): [number, number] { const o = FLAG_OFFSETS[i]; return [CX + o[0], CZ + o[1]]; }

  private plant(i: number) {
    if (this.phase !== 'plant' || i !== this.plantIdx) return;
    this.planted++;
    this._m.makeTranslation(CX + FLAG_OFFSETS[i][0], 0, CZ + FLAG_OFFSETS[i][1]);
    this.flags.setMatrixAt(i, this._m);
    this.flags.setColorAt(i, this._c.setHex(FLAG_COLOR_OURS));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'double-cross flag planted' });
    this.game.hud.toast('FLAG PLANTED', `+${PAY.petty} dollars - ${this.planted}/3 flags`);
    this.plantIdx++;
    if (this.planted >= 3) this.finish(true, '');
  }

  private flipTurf() {
    this.localFlipped = true;
    try {
      const gt: any = this.game.feature?.('GangTerritories') ?? (this.game as any).gangTerritories;
      if (!gt) return;
      const terrs: Array<{ key: string; x: number; z: number }> = gt.territories ?? [];
      let best: { key: string; x: number; z: number } | null = null;
      for (const t of terrs) if (!best || Math.hypot(t.x - CX, t.z - CZ) < Math.hypot(best.x - CX, best.z - CZ)) best = t;
      if (!best) return;
      if (typeof gt.claimTerritory === 'function') gt.claimTerritory(best.key);
      else if (typeof gt.claim === 'function') gt.claim(best.key);
      else if (typeof gt.flip === 'function') { try { gt.flip(best); } catch { gt.owners?.set?.(best.key, 'player'); } }
      else gt.owners?.set?.(best.key, 'player');
      if (typeof gt.persist === 'function') { try { gt.persist(); } catch { /* keep playing */ } }
      const m = (gt.markers ?? []).find((x: any) => x?.terr?.key === best!.key);
      if (m && typeof gt.refreshMarker === 'function') { try { gt.refreshMarker(m); } catch { /* marker stays */ } }
    } catch { /* GangTerritories absent or streamed out: local flip still counts */ }
  }

  private finish(ok: boolean, why: string) {
    if (this.phase === 'idle') return;
    const wasPlant = this.phase === 'plant';
    this.phase = 'idle';
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    this.flags.visible = false;
    this.setHud('');
    if (ok) {
      this.flipTurf();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'double-cross: turf flipped' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crew-double-cross', text: 'Turf flipped' });
      this.game.hud.toast('TURF FLIPPED!', `+${PAY.big} dollars - the convoy never saw you coming`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crew-double-cross', text: why || 'Double-cross failed' });
      this.game.hud.toast('DOUBLE-CROSS BLOWN', why || 'The convoy pulled away');
    }
    void wasPlant;
  }

  private hzCheck() {
    const leader = this.cars[0];
    if (this.phase === 'tail' && leader && !leader.destroyed) {
      const p = this.game.player.position;
      const d = Math.hypot(p.x - leader.position.x, p.z - leader.position.z);
      if (d >= TAIL_LO && d <= TAIL_HI) {
        this.tailBank++;
        if (this.tailBank >= this.tailMark + 5) {
          this.tailMark = Math.floor(this.tailBank / 5) * 5;
          this.game.hud.toast('TAIL BANKED', `${this.tailBank}/${TAIL_NEED} s - keep 15-30 m behind`);
        }
        if (this.tailBank >= TAIL_NEED) {
          this.phase = 'plant';
          this.flags.visible = true;
          for (let i = 0; i < 3; i++) {
            const f = this.flagPos(i);
            this._m.makeTranslation(f[0], 0, f[1]);
            this.flags.setMatrixAt(i, this._m);
            this.flags.setColorAt(i, this._c.setHex(FLAG_COLOR_RIVAL));
          }
          this.game.bus.emit('mission', { kind: 'objective', id: 'crew-double-cross', text: 'Plant 3 flags at the blips' });
          this.game.hud.toast('COVER BLOWN? NO - PLANT FLAGS', 'Hold at each blipped flag - 1.5 s each');
          return;
        }
      }
      if (this.spotCd > 0) this.spotCd--;
      else {
        let spotted = false;
        for (const c of this.cars) if (!c.destroyed && Math.hypot(p.x - c.position.x, p.z - c.position.z) < SPOT_R) spotted = true;
        if (spotted) {
          this.spotT++;
          if (this.spotT >= SPOT_NEED) {
            this.spotT = 0; this.spotCd = 5;
            this.tailBank = Math.max(0, this.tailBank - 10);
            this.tailMark = Math.min(this.tailMark, this.tailBank);
            try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
            this.game.hud.toast('SPOTTED!', '-10 s tail - +50 heat - back off past 10 m');
          }
        } else this.spotT = 0;
      }
    }
  }

  update(dt: number) {
    const g = this.game;
    if (this.phase === 'idle') {
      const show = this.nearCam();
      if (this.startRing) this.startRing.setVisible(show);
      this.setHud(!this.open() ? 'DOUBLE-CROSS 17:00-01:00 - drive in when it is dark' : '');
      if (show && g.player.vehicle && !g.dead) {
        const p = g.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (g as any).interact?.offer({
            id: 'crew-double-cross-start', x: CX, y: 1, z: CZ, r: 10, priority: 4, vehicleOk: true,
            label: `Join the convoy - steal the turf - ${RUN_TIME}s run, ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }
    if (this.startRing) this.startRing.setVisible(false);
    if (g.dead) { this.finish(false, 'You went down'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    if (!g.player.vehicle) {
      this.footGrace += dt;
      if (this.footGrace > 4) { this.finish(false, 'You bailed out on foot'); return; }
    } else this.footGrace = 0;
    this.driveConvoy();
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.hzCheck(); }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    if (this.phase === 'tail') {
      const leader = this.cars[0];
      if (leader && !leader.destroyed) { this.blip.x = leader.position.x; this.blip.z = leader.position.z; this.blip.color = '#ff3344'; g.frameBlips.push(this.blip); }
      this.setHud(this.spotT > 0 ? `TAIL ${this.tailBank}/${TAIL_NEED}s - THEY ARE WATCHING ${this.spotT}/${SPOT_NEED}s - ${mm}:${String(ss).padStart(2, '0')}` : `TAIL THE CONVOY - ${this.tailBank}/${TAIL_NEED}s - 15-30 m behind - ${mm}:${String(ss).padStart(2, '0')}`);
    } else {
      const f = this.flagPos(this.plantIdx);
      this.blip.x = f[0]; this.blip.z = f[1]; this.blip.color = '#ffd45a'; g.frameBlips.push(this.blip);
      if (this.plantIdx < 3) {
        (g as any).interact?.offer({
          id: 'crew-double-cross-plant', x: f[0], y: 1, z: f[1], r: 4, priority: 8, vehicleOk: true, hold: 1.5,
          label: `Hold to plant your flag ${this.plantIdx + 1}/3 - ${PAY.petty} dollars`,
          act: () => this.plant(this.plantIdx),
        });
      }
      this.setHud(`PLANT FLAGS ${this.plantIdx}/3 - hold at the blip - ${mm}:${String(ss).padStart(2, '0')}`);
    }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.phase !== 'idle' || !!this.startRing?.visible, phase: this.phase, tailBank: this.tailBank, planted: this.planted, cars: this.cars.length, flipped: this.localFlipped, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    this.flags.dispose();
    this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).crewDoubleCross;
  }
}
