/**
 * S1008 - Ramp Roulette: land it or pay the ramp.
 * Merged ramps around (-472, 180), hours 10:00-22:00. In your own car, pay the
 * PAY.petty entry for a 4-minute run: 4 blipped ramps in order, each rolled a
 * random height at run start with a marked landing zone. Clear a ramp over
 * 12 m/s for PAY.petty; land in the zone for double. Finish all 4 for
 * PAY.score, +25% if the run was clean (every ramp cleared) while wanted.
 * A crash costs the entry and pays nothing more. Launch kick follows the
 * BridgeGapJump impulse recipe; air/landing detection follows Stunts'
 * grounded transitions.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -472, CZ = 180;
const NEAR = 280;
const RUN_TIME = 240;
const MIN_SPEED = 12;
const ZONE_R = 5.5;
const HOURS = [10, 22];

interface RampDef { x: number; z: number; dx: number; dz: number; }
const RAMPS: RampDef[] = [
  { x: -472, z: 180, dx: 0, dz: 1 },
  { x: -432, z: 202, dx: 1, dz: 0 },
  { x: -417, z: 157, dx: 0, dz: -1 },
  { x: -462, z: 142, dx: -1, dz: 0 },
];

export class RampRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private zoneRing!: InstHandle;
  private zoneBeam!: InstHandle;
  private rampMeshes: THREE.Mesh[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'approach' | 'air' | 'settle' = 'idle';
  private idx = 0;
  private heights: number[] = [1.4, 1.8, 1.6, 2.0];
  private runT = 0;
  private entrySpeed = 0;
  private wasAir = false;
  private airT = 0;
  private prevAlong = 0;
  private cleared = 0;
  private earned = 0;
  private wantedAtStart = 0;
  private runs = 0;
  private bestEarned = 0;
  private el = 0;

  constructor(private game: Game) {
    (game as any).rampRoulette = this;
    this.group.name = 'ramp-roulette';
    game.gfx.scene.add(this.group);
    this.load();
    this.buildSign();
    this.buildRamps();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff9a3d, owner: this.group });
    this.zoneRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: ZONE_R, color: 0x3cdc5a, owner: this.group });
    this.zoneBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 2, sy: 16, sz: 2, color: 0x3cdc5a, owner: this.group });
    this.zoneRing.setVisible(false); this.zoneBeam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRun(false, 'Down - run over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ramp-roulette', name: 'RAMP ROULETTE', glyph: 'R', bg: '#c46a12',
        rows: () => [
          { t: 'Ramp Roulette', s: this.phase === 'idle' ? `Open ${HOURS[0]}:00-${HOURS[1]}:00 - entry ${PAY.petty} dollars` : `Ramp ${this.idx + 1} of 4 - ${Math.max(0, Math.ceil(this.runT))}s left`, c: '#ff9a3d' },
          { t: 'Start a run', s: this.phase === 'idle' ? `4 ramps, over ${MIN_SPEED} m/s pays, zone pays double, finish pays ${PAY.score}` : 'Run live', act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-ramp-roulette') ?? '{}'); this.runs = Math.max(0, Number(s.runs) || 0); this.bestEarned = Math.max(0, Number(s.bestEarned) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-ramp-roulette', JSON.stringify({ runs: this.runs, bestEarned: this.bestEarned })); } catch { /* private mode */ }
  }

  private buildSign() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    push(CX - 4, 2.2, CZ - 5, 0.5, 4.4, 0.5);
    push(CX + 4, 2.2, CZ - 5, 0.5, 4.4, 0.5);
    push(CX, 4.6, CZ - 5, 9, 0.7, 0.5);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xff9a3d, roughness: 0.6, emissive: 0xcc5500, emissiveIntensity: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** One tilted-deck mesh per ramp (at most 4). Rebuilt with fresh heights on each run start. */
  private buildRamps() {
    for (const m of this.rampMeshes) { this.group.remove(m); m.geometry.dispose(); }
    this.rampMeshes.length = 0;
    RAMPS.forEach((r, i) => {
      const h = this.heights[i];
      const len = 6, ang = Math.atan2(h, len);
      const parts: THREE.BufferGeometry[] = [];
      // Build in local space: +Z is the jump direction, lip at local z=+len/2,
      // then rotate to the ramp direction and translate so the lip sits on (r.x, r.z).
      const place = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number) => {
        g.rotateX(-ang);
        g.translate(lx, ly, lz);
        const m = new THREE.Matrix4().makeRotationY(Math.atan2(r.dx, r.dz));
        m.setPosition(r.x, 0, r.z);
        g.applyMatrix4(m);
        return g;
      };
      parts.push(place(new THREE.BoxGeometry(4.4, 0.35, len).toNonIndexed(), 0, h / 2 + 0.18, -len / 2));
      for (const s of [-1, 1]) parts.push(place(new THREE.BoxGeometry(0.4, Math.max(0.4, h * 0.7), len * 0.6).toNonIndexed(), s * 2.2, h * 0.35, -len * 0.3));
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a6fd8, roughness: 0.55, emissive: 0x113a66, emissiveIntensity: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.visible = this.phase !== 'idle';
      this.group.add(mesh);
      this.rampMeshes.push(mesh);
    });
  }

  private setRampsVisible(v: boolean) {
    for (const m of this.rampMeshes) m.visible = v;
  }

  private zoneCenter(i: number): { x: number; z: number } {
    const r = RAMPS[i];
    const dist = 16 + this.heights[i] * 5;
    return { x: r.x + r.dx * dist, z: r.z + r.dz * dist };
  }
  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= HOURS[0] && h < HOURS[1]; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.phase !== 'idle' || this.disposed) return;
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    if (!v || v.destroyed) { this.game.hud.toast('NEED A CAR', 'Drive to the start ring to enter the roulette'); return; }
    if (!this.openNow()) { this.game.hud.toast('CLOSED', `Ramp Roulette runs ${HOURS[0]}:00-${HOURS[1]}:00`); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'ramp roulette entry' });
    this.heights = RAMPS.map(() => 1.2 + Math.random() * 1.4);
    this.buildRamps();
    this.setRampsVisible(true);
    this.idx = 0; this.runT = RUN_TIME; this.cleared = 0; this.earned = 0;
    this.wantedAtStart = this.game.wanted?.level ?? 0;
    this.prevAlong = this.along(v, RAMPS[0]);
    this.phase = 'approach';
    this.aimZone();
    this.game.bus.emit('mission', { kind: 'start', id: 'ramp-roulette', text: `Ramp Roulette - 4 ramps, ${RUN_TIME / 60} minutes` });
    this.game.hud.toast('RAMP ROULETTE', `Entry paid - hit ramp 1 over ${MIN_SPEED} m/s, land in the green zone`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private aimZone() {
    const c = this.zoneCenter(this.idx);
    this.zoneRing.set(c.x, 0.08, c.z, ZONE_R);
    this.zoneBeam.set(c.x, 0, c.z, 2);
    this.zoneRing.setVisible(true); this.zoneBeam.setVisible(true);
    this.zoneRing.setColor(0x3cdc5a);
  }

  private along(v: Vehicle, r: RampDef): number { return (v.position.x - r.x) * r.dx + (v.position.z - r.z) * r.dz; }
  private lateral(v: Vehicle, r: RampDef): number { return Math.abs((v.position.x - r.x) * -r.dz + (v.position.z - r.z) * r.dx); }

  private launch(v: Vehicle, speed: number) {
    this.entrySpeed = speed; this.airT = 0; this.wasAir = false; this.phase = 'air';
    const r = RAMPS[this.idx];
    try {
      const mass = v.spec?.mass ?? 1400;
      const lift = mass * (4.5 + this.heights[this.idx] * 1.6 + Math.min(2.5, speed * 0.06));
      v.body.applyImpulse({ x: r.dx * mass * speed * 0.08, y: lift, z: r.dz * mass * speed * 0.08 }, true);
    } catch { /* physics optional - air logic still scores */ }
    this.game.hud.toast('AIRBORNE', `Ramp ${this.idx + 1} - ${Math.round(speed)} m/s - land in the green zone`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_medium_002.ogg', { volume: 0.5, position: v.position }); } catch { /* audio optional */ }
  }

  private scoreLanding(v: Vehicle) {
    const r = RAMPS[this.idx];
    const c = this.zoneCenter(this.idx);
    const d = Math.hypot(v.position.x - c.x, v.position.z - c.z);
    const crash = v.upright < 0.45 || v.impact > 10 || v.destroyed;
    if (crash) { this.endRun(false, `Wrecked on ramp ${this.idx + 1} - entry lost, ramp pays nothing`); return; }
    if (this.entrySpeed > MIN_SPEED) {
      this.cleared++;
      const inZone = d <= ZONE_R;
      const pay = inZone ? PAY.petty * 2 : PAY.petty;
      this.earned += pay;
      this.game.bus.emit('cash', { amount: pay, reason: `ramp roulette ramp ${this.idx + 1}` });
      this.game.hud.toast(inZone ? 'ZONE LANDED - DOUBLE' : 'RAMP CLEARED', `+${pay} dollars - ${Math.round(this.entrySpeed)} m/s${inZone ? '' : ` - zone was ${Math.round(d - ZONE_R)} m away`}`);
      if (this.idx === 3) { this.finishRun(); return; }
    } else {
      this.game.hud.toast('TOO SLOW', `Crossed at ${Math.round(this.entrySpeed)} m/s - over ${MIN_SPEED} needed for pay`);
    }
    this.idx++; this.phase = 'approach';
    this.prevAlong = this.along(v, RAMPS[this.idx]);
    this.aimZone();
  }

  private finishRun() {
    this.runs++; this.bestEarned = Math.max(this.bestEarned, this.earned); this.save();
    const clean = this.cleared === RAMPS.length;
    let bonus: number = PAY.score;
    if (clean && this.wantedAtStart > 0) bonus = Math.round(PAY.score * 1.25);
    this.game.bus.emit('cash', { amount: bonus, reason: 'ramp roulette finish' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ramp-roulette' });
    this.game.hud.toast(clean && this.wantedAtStart > 0 ? 'CLEAN RUN - WANTED BONUS' : 'ROULETTE FINISHED',
      `+${bonus} dollars finish${clean ? ' - every ramp cleared' : ` - ${this.cleared} of 4 cleared`} - ramps paid ${this.earned} dollars`);
    if (clean) { try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ } }
    this.endRun(true, '');
  }

  private endRun(ok: boolean, msg: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.setRampsVisible(false);
    this.zoneRing.setVisible(false); this.zoneBeam.setVisible(false);
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'ramp-roulette' });
    if (msg) this.game.hud.toast('RUN OVER', msg);
    this.setHud('');
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, ramp: this.idx + 1, cleared: this.cleared, earned: this.earned, runs: this.runs, open: this.openNow() };
  }
  busy() { return this.phase !== 'idle'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.el += dt;
    if (!near && this.phase === 'idle') { this.setHud(''); return; }
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    if (!v || v.destroyed || this.game.dead) {
      if (this.phase !== 'idle') this.endRun(false, 'Out of the car - run over');
      this.setHud('');
      return;
    }
    const speed = Math.abs(v.speed);
    const fwd = v.forward?.() ?? new THREE.Vector3(0, 0, 1);

    if (this.phase === 'idle') {
      if (!this.openNow()) {
        this.setHud(`RAMP ROULETTE - CLOSED ${HOURS[0]}:00-${HOURS[1]}:00 - ramps at ${CX}, ${CZ} - runs ${this.runs}`);
        return;
      }
      if (Math.hypot(v.position.x - CX, v.position.z - CZ) < 90) {
        this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      }
      if (Math.hypot(v.position.x - CX, v.position.z - CZ) < 12) {
        (this.game as any).interact?.offer({
          id: 'ramp-roulette-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Enter Ramp Roulette - ${PAY.petty} dollars entry, 4 ramps, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      const st = this.game.feature<{ bestCombo?(): number }>('Stunts');
      const gap = this.game.feature<{ debug?(): { jumps?: number } }>('BridgeGapJump');
      this.setHud(`RAMP ROULETTE - entry ${PAY.petty} dollars, clear over ${MIN_SPEED} m/s, zone pays double, finish ${PAY.score}${st?.bestCombo ? ` - stunt best ${st.bestCombo()}` : ''}${gap?.debug?.()?.jumps ? ` - bridge jumps ${gap.debug().jumps}` : ''} - runs ${this.runs}`);
      return;
    }

    // Live run: one blip on the current ramp.
    const r = RAMPS[this.idx];
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = '#ff9a3d';
    this.game.frameBlips.push(this.blip);
    this.runT -= dt;
    if (this.runT <= 0) { this.endRun(false, `Clock ran out - ${this.cleared} of 4 cleared`); return; }
    const timeTxt = `${Math.max(0, Math.ceil(this.runT))}s left`;
    const pulse = 1 + Math.sin(this.el * 5) * 0.04;
    const c = this.zoneCenter(this.idx);
    this.zoneRing.set(c.x, 0.08, c.z, ZONE_R * pulse);

    if (this.phase === 'approach') {
      const a = this.along(v, r);
      if (this.prevAlong < 0 && a >= 0 && this.lateral(v, r) < 5 && fwd.x * r.dx + fwd.z * r.dz > 0.5) {
        if (speed > MIN_SPEED) this.launch(v, speed);
        else { this.game.hud.toast('TOO SLOW', `Need over ${MIN_SPEED} m/s - you crossed at ${Math.round(speed)} m/s`); this.idx++; if (this.idx >= RAMPS.length) { this.finishRun(); return; } this.prevAlong = this.along(v, RAMPS[this.idx]); this.aimZone(); }
      }
      this.prevAlong = a;
      this.setHud(`RAMP ${this.idx + 1} of 4 - ${timeTxt} - ${Math.round(speed)} m/s (need ${MIN_SPEED}+) - height ${this.heights[this.idx].toFixed(1)} m - cleared ${this.cleared} - earned ${this.earned}`);
      return;
    }

    // air / settle: land when back on wheels, or time out into a settle check.
    this.airT += dt;
    if (v.grounded === 0) this.wasAir = true;
    if ((this.wasAir && v.grounded >= 2) || this.airT > 3.5) this.scoreLanding(v);
    else this.setHud(`AIRBORNE - ramp ${this.idx + 1} - entry ${Math.round(this.entrySpeed)} m/s - ${timeTxt} - aim for the green zone`);
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const m of this.rampMeshes) m.geometry.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.rampMeshes.includes(m)) m.geometry.dispose(); });
    this.startRing?.remove(); this.zoneRing?.remove(); this.zoneBeam?.remove();
    this.hud?.remove();
    delete (this.game as any).rampRoulette;
  }
}
