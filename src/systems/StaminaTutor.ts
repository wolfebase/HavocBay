import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// S651 - Stamina Circuit: a 3-minute, 6-station hold-to-work circuit in the
// midtown park at -120,108 (open ground, y 0). Hold at a station for 1 s to
// bank a rep; 3 reps complete a station (+PAY.petty and a stamina-up toast /
// Skills gain when the runtime hook exists). Finish all 6 stations inside
// 180 s for PAY.job. One InstBatch of 6 rings, no work at all when no
// circuit is live.
const CX = -120, CZ = 108, FY = 0;
const CIRCUIT_S = 180;
const REPS_PER_STATION = 3;
const HOLD_S = 1;
const NEAR = 260;

interface Station { name: string; x: number; z: number; reps: number; }

const _Q = new THREE.Quaternion();
const NAMES = ['TREADMILL', 'SQUAT RACK', 'DUMBBELL ROW', 'PUNCH BAG', 'BENCH PRESS', 'KETTLEBELLS'];
const REL: [number, number][] = [[-6, -3.5], [-2, -3.5], [2, -3.5], [6, -3.5], [-4, 3.5], [4, 3.5]];

export class StaminaTutor implements System {
  static anchor = { x: CX, z: CZ, r: 30 };

  private group = new THREE.Group();
  private rings: InstBatch;
  private stations: Station[] = [];
  private active = false;
  private left = 0;
  private done = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private visible = false;
  private startCd = 0;
  private ringColors = [new THREE.Color(0x3cdc5a), new THREE.Color(0xffd23f), new THREE.Color(0xff6a1a)];

  constructor(private game: Game) {
    (game as any).staminaTutor = this;
    this.group.name = 'stamina-circuit';
    this.game.gfx.scene.add(this.group);
    for (const [i, [dx, dz]] of REL.entries()) this.stations.push({ name: NAMES[i], x: CX + dx, z: CZ + dz, reps: 0 });
    props.add(this.group, 'stall', { x: CX - 9, z: CZ + 6, rotY: 0.3, text: 'STAMINA', color: 0xff6a1a });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ + 6 });
    props.add(this.group, 'bench', { x: CX + 9, z: CZ - 6, rotY: -0.3 });
    this.buildProps();
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.rings.visible = false;
    this.layoutRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    (game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.3, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private buildProps() {
    const dark: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const m = new THREE.Matrix4();
    for (const s of this.stations) {
      // two uprights + crossbar + base pad, per station
      for (const sx of [-0.9, 0.9]) {
        const leg = new THREE.BoxGeometry(0.14, 1.6, 0.14).toNonIndexed();
        leg.applyMatrix4(m.makeTranslation(s.x + sx, FY + 0.8, s.z));
        dark.push(leg);
        const foot = new THREE.BoxGeometry(0.5, 0.12, 0.5).toNonIndexed();
        foot.applyMatrix4(m.makeTranslation(s.x + sx, FY + 0.06, s.z));
        dark.push(foot);
      }
      const bar = new THREE.BoxGeometry(2.1, 0.12, 0.12).toNonIndexed();
      bar.applyMatrix4(m.makeTranslation(s.x, FY + 1.6, s.z));
      dark.push(bar);
      const pad = new THREE.BoxGeometry(1.5, 0.1, 1.1).toNonIndexed();
      pad.applyMatrix4(m.makeTranslation(s.x, FY + 0.05, s.z));
      dark.push(pad);
      const lamp = new THREE.BoxGeometry(0.34, 0.08, 0.34).toNonIndexed();
      lamp.applyMatrix4(m.makeTranslation(s.x, FY + 1.68, s.z));
      glow.push(lamp);
    }
    const darkGeo = mergeGeometries(dark, false);
    if (darkGeo) {
      const mesh = new THREE.Mesh(darkGeo, mats.std({ color: 0x2a2c30, roughness: 0.6, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glowGeo = mergeGeometries(glow, false);
    if (glowGeo) {
      const mesh = new THREE.Mesh(glowGeo, mats.std({ color: 0xff6a1a, emissive: 0xff6a1a, emissiveIntensity: 1.2, roughness: 0.4 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private layoutRings() {
    const m = new THREE.Matrix4();
    for (let i = 0; i < this.stations.length; i++) {
      m.makeTranslation(this.stations[i].x, FY + 0.06, this.stations[i].z);
      this.rings.setMatrixAt(i, m);
    }
  }

  private syncRings(pulse: number) {
    if (!this.active) { if (this.rings.visible) this.rings.visible = false; return; }
    if (!this.rings.visible) this.rings.visible = true;
    const nextIdx = this.stations.findIndex((x) => x.reps < REPS_PER_STATION);
    const m = new THREE.Matrix4();
    for (let i = 0; i < this.stations.length; i++) {
      const s = this.stations[i];
      const c = s.reps >= REPS_PER_STATION ? this.ringColors[0] : s.reps > 0 ? this.ringColors[1] : this.ringColors[2];
      const scale = i === nextIdx ? 1 + 0.08 * Math.sin(pulse * 4) : 1;
      m.compose(new THREE.Vector3(s.x, FY + 0.06, s.z), _Q, new THREE.Vector3(scale, scale, scale));
      this.rings.setMatrixAt(i, m);
      this.rings.setColorAt(i, c);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 23; }

  private start() {
    if (this.active || this.startCd > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.isOpen()) { this.game.hud.toast('STAMINA CIRCUIT CLOSED', 'Circuit runs 05:00-23:00'); return; }
    this.active = true; this.left = CIRCUIT_S; this.done = 0;
    for (const s of this.stations) s.reps = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'stamina-circuit', text: 'Stamina Circuit: 3 reps at all 6 stations' });
    this.game.hud.toast('STAMINA CIRCUIT', `6 stations x 3 reps in ${CIRCUIT_S / 60} min - hold at a ring to work`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private rep(i: number) {
    if (!this.active || this.disposed) return;
    const s = this.stations[i];
    if (!s || s.reps >= REPS_PER_STATION) return;
    s.reps++;
    if (s.reps >= REPS_PER_STATION) {
      this.done++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stamina circuit station' });
      this.gainStamina(s.name);
      if (this.done >= this.stations.length) this.finish(true);
    } else {
      this.game.hud.toast(`${s.name} - REP ${s.reps}/${REPS_PER_STATION}`, 'Keep holding to work');
    }
  }

  private gainStamina(station: string) {
    // Skills.award is private in TS but exists at runtime; use it only when
    // present, otherwise the toast below is the feedback (see Skills.ts).
    const sk = (this.game as any).skills;
    try { if (sk && typeof sk.award === 'function') sk.award('stamina', 1); } catch { /* toast only */ }
    const p = this.game.player as any;
    if (p && typeof p.health === 'number') p.health = Math.min(p.maxHealth ?? 100, p.health + 4);
    this.game.hud.toast('STAMINA UP', `${station} done - +${PAY.petty} dollars, stamina +1`);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.rings.visible = false; this.startCd = 5;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'stamina circuit complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stamina-circuit' });
      this.game.hud.toast('CIRCUIT COMPLETE', `All 6 stations - +${PAY.job} dollars bonus, stamina up`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stamina-circuit' });
      this.game.hud.toast('CIRCUIT OVER', `${this.done}/6 stations banked - station cash kept, no bonus`);
    }
    this.setHud('');
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, station: this.done,
      reps: this.stations.map((s) => s.reps), timeLeft: Math.max(0, Math.ceil(this.left)), x: CX, z: CZ,
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.visible;
    if (this.startCd > 0) this.startCd -= dt;
    if (!this.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearGym = Math.hypot(p.x - CX, p.z - CZ) < 40;
    const interact = (this.game as any).interact;

    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && nearGym && this.isOpen() && interact) {
        interact.offer({
          id: 'stamina-circuit-start', x: CX, y: FY + 1, z: CZ, r: 6, priority: 4,
          label: `Stamina Circuit - 6 stations, 3 reps each - bonus ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(nearGym ? `Stamina Circuit: ${CIRCUIT_S / 60} min, ${PAY.petty} dollars per station, ${PAY.job} dollars bonus` : '');
      } else {
        this.setHud(nearGym && !this.isOpen() ? 'STAMINA CIRCUIT CLOSED (05:00-23:00)' : '');
      }
      return;
    }

    // Circuit live.
    this.left -= dt;
    if (this.game.dead || !nearGym || this.left <= 0) { this.finish(false); return; }
    const next = this.stations.find((s) => s.reps < REPS_PER_STATION);
    this.setHud(`CIRCUIT ${Math.ceil(this.left)}s - ${this.done}/6 stations - ${next ? `${next.name}: ${next.reps}/${REPS_PER_STATION} reps` : 'DONE'}`);
    if (!this.game.player.vehicle && interact) {
      for (let i = 0; i < this.stations.length; i++) {
        const s = this.stations[i];
        if (s.reps >= REPS_PER_STATION) continue;
        const idx = i;
        interact.offer({
          id: `stamina-station-${idx}`, x: s.x, y: FY + 1, z: s.z, r: 2.6, priority: 5, hold: HOLD_S,
          label: `Work ${s.name} - rep ${s.reps + 1}/${REPS_PER_STATION}`,
          act: () => this.rep(idx),
        });
      }
    }
    this.syncRings(this.game.time);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).staminaTutor;
  }
}
