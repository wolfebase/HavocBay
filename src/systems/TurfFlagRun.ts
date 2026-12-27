import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 340, CZ = 112; // pavement of street x = 328, Show spot 340,2,127
const NEAR = 300;
const RUN_SECS = 240;
const PLANT_SECS = 1.5;
const HOLD_SECS = 20;
const HOLD_RADIUS = 18;
const CATCH_DIST = 3;
const CATCH_COST = 10;
const OPEN_H = 12, CLOSE_H = 22;
const FLAG_CSS = '#ff3df0';
const RIVAL_CSS = '#ff8a3d';

const SPOTS: Array<[number, number]> = [
  [CX, CZ - 17], [CX, CZ + 7], [CX, CZ + 43], [CX, CZ + 79],
];

interface Flag { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; planted: boolean; }

export class TurfFlagRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private flags: Flag[] = [];
  private flagGeo: THREE.BufferGeometry | null = null;
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private holdRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: FLAG_CSS, size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rival: CharacterModel | null = null;
  private rivalX = 0;
  private rivalZ = 0;
  private rivalCd = 0;
  private run: { t: number; spot: number; phase: 'plant' | 'hold'; holdT: number; wantedPlants: number } | null = null;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).turfFlagRun = this;
    this.group.name = 'turf-flag-run';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-turf-flag') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.build();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5, rotY: -Math.PI / 2, text: 'FLAG RUN', color: 0xff3df0 });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.4, color: 0xff3df0, owner: this.group });
    this.targetRing = inst.add('ring', { x: SPOTS[0][0], y: 0.06, z: SPOTS[0][1], scale: 2.6, color: 0xff3df0, owner: this.group, visible: false });
    this.holdRing = inst.add('ring', { x: SPOTS[0][0], y: 0.06, z: SPOTS[0][1], scale: HOLD_RADIUS, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ff9df2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'turf-flag', name: 'FLAG RUN', glyph: 'F', bg: '#7a1a6a', rows: () => [
          { t: 'Plant 4 turf flags', s: this.run ? `Spot ${this.run.spot + 1}/4 - ${Math.max(0, Math.ceil(this.run.t))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.petty} dollars a flag, ${PAY.gig} dollars to finish`, c: FLAG_CSS },
          { t: 'Start flag run', s: '4 flags, hold every block 20s', act: () => this.startRun() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of SPOTS) {
      const pole = new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6).toNonIndexed();
      pole.translate(x, 2.2, z); parts.push(pole);
      const base = new THREE.CylinderGeometry(0.7, 0.9, 0.25, 8).toNonIndexed();
      base.translate(x, 0.12, z); parts.push(base);
      const cross = new THREE.BoxGeometry(1.7, 0.12, 0.12).toNonIndexed();
      cross.translate(x, 4.3, z); parts.push(cross);
    }
    const start = new THREE.CylinderGeometry(0.14, 0.18, 5.2, 6).toNonIndexed();
    start.translate(CX, 2.6, CZ); parts.push(start);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9aa3ad, roughness: 0.45, metalness: 0.65 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.flagGeo = new THREE.BoxGeometry(1.7, 0.95, 0.06);
    for (const [x, z] of SPOTS) {
      const mat = mats.unique({ color: 0xff3df0, roughness: 0.55, side: THREE.DoubleSide, emissive: 0xff3df0, emissiveIntensity: 0.55 });
      const mesh = new THREE.Mesh(this.flagGeo, mat);
      mesh.position.set(x + 0.85, 3.85, z);
      mesh.castShadow = false; mesh.visible = false; mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.flags.push({ mesh, mat, planted: false });
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private crewNote(): string {
    try {
      const tw = this.game.feature<{ debug?: () => { war?: string | null; owners?: string[] } }>('TurfWars');
      const d = tw?.debug?.();
      if (d?.war) { const [x, z] = d.war.split(',').map(Number); if (Number.isFinite(x) && Number.isFinite(z)) return `war block ${x},${z}`; }
      if (d?.owners?.length) return `crews: ${d.owners.join(' / ')}`;
    } catch { /* TurfWars streamed out */ }
    try {
      const g = this.game.feature<{ debug?: () => { active?: boolean; tagged?: number } }>('GraffitiCrewTurf');
      const d = g?.debug?.();
      if (d) return d.active ? 'graffiti run live nearby' : 'graffiti turf quiet';
    } catch { /* GraffitiCrewTurf absent */ }
    return 'merged flag poles';
  }

  private startRun() {
    if (this.run || this.disposed || !this.open()) return;
    for (const f of this.flags) { f.planted = false; f.mesh.visible = false; }
    this.run = { t: RUN_SECS, spot: 0, phase: 'plant', holdT: HOLD_SECS, wantedPlants: 0 };
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-flag-run', text: 'Plant 4 turf flags' });
    this.game.hud.toast('FLAG RUN', `4 flags in ${RUN_SECS}s - hold to plant, hold the block ${HOLD_SECS}s - ${this.crewNote()}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private spawnRival() {
    this.clearRival();
    const [x, z] = SPOTS[this.run?.spot ?? 0];
    const a = Math.random() * Math.PI * 2;
    this.rivalX = x + Math.cos(a) * 28; this.rivalZ = z + Math.sin(a) * 28;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.35));
    m.object.position.set(this.rivalX, 0, this.rivalZ);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rival = m; this.rivalCd = 0;
  }

  private clearRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
  }

  private plantFlag() {
    if (!this.run || this.run.phase !== 'plant') return;
    const i = this.run.spot;
    const f = this.flags[i]; if (!f || f.planted) return;
    f.planted = true; f.mesh.visible = true;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    let pay: number = PAY.petty;
    if (wanted) { pay = Math.round(PAY.petty * 1.25); this.run.wantedPlants++; try { this.game.wanted.addHeat(25); } catch { /* heat optional */ } }
    this.game.bus.emit('cash', { amount: pay, reason: 'turf flag planted' });
    this.game.hud.toast('FLAG PLANTED', `+${pay} dollars${wanted ? ' (wanted bonus, +25 heat)' : ''} - hold the block ${HOLD_SECS}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(SPOTS[i][0], 1.5, SPOTS[i][1]) });
    this.run.phase = 'hold'; this.run.holdT = HOLD_SECS;
  }

  private finishRun() {
    if (!this.run) return;
    const bonus = this.run.wantedPlants * Math.round(PAY.petty * 0.25);
    const pay = PAY.gig + bonus;
    this.run = null; this.wins++;
    try { localStorage.setItem('havocbay-turf-flag', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: pay, reason: 'turf flag run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'turf-flag-run', text: 'All 4 flags flying' });
    this.game.hud.toast('BLOCK YOURS', `+${pay} dollars${bonus ? ` (includes ${bonus} dollars wanted bonuses)` : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1.5, CZ) });
    this.clearRival(); this.setHud('');
  }

  private endRun(ok: boolean) {
    if (!this.run) return;
    this.run = null; this.clearRival();
    for (const f of this.flags) { f.planted = false; f.mesh.visible = false; }
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'turf-flag-run', text: 'Flag run failed' }); this.game.hud.toast('OUT OF TIME', 'The flags came down - try again'); }
    this.setHud('');
  }

  private updateRival(dt: number) {
    if (!this.rival || !this.run) return;
    const p = this.game.player.position;
    const dx = p.x - this.rivalX, dz = p.z - this.rivalZ;
    const d = Math.hypot(dx, dz);
    this.rivalCd -= dt;
    if (d > CATCH_DIST) {
      const sp = 4.6 * dt;
      this.rivalX += (dx / d) * sp; this.rivalZ += (dz / d) * sp;
      this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
      this.rival.object.rotation.y = Math.atan2(dx, dz);
      this.rival.play('run', 0.12);
    } else if (this.rivalCd <= 0) {
      this.rivalCd = 3;
      if (this.run.phase === 'hold') this.run.holdT = Math.max(0, this.run.holdT - CATCH_COST);
      const [sx, sz] = SPOTS[this.run.spot];
      this.rivalX = sx + 24; this.rivalZ = sz - 24;
      this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
      this.game.hud.toast('RIVAL CAUGHT YOU', this.run.phase === 'hold' ? `-${CATCH_COST}s on the hold - break away and keep the block` : 'Rival cut you off - plant fast');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(p.x, 1.5, p.z) });
    }
    this.rival.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();
    this.startRing.setVisible(!this.run && onFoot && open);

    if (!this.run) {
      this.targetRing.setVisible(false); this.holdRing.setVisible(false);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'turf-flag-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
            label: `Flag run - 4 flags, ${RUN_SECS}s - ${PAY.petty} dollars a flag, ${PAY.gig} dollars finish${this.wins ? ` (won ${this.wins}x)` : ''}`,
            act: () => this.startRun(),
          });
          this.setHud('');
        } else {
          this.setHud(`FLAG RUN ${OPEN_H}:00-${CLOSE_H}:00 - poles stand ready`);
        }
      } else this.setHud('');
      return;
    }

    const r = this.run;
    r.t -= dt;
    if (r.t <= 0) { this.endRun(false); return; }
    const [x, z] = SPOTS[r.spot];
    this.blip.x = x; this.blip.z = z;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(x, 0.06, z, r.phase === 'plant' ? 2.6 + Math.sin(this.game.time * 4) * 0.25 : 2.2);
    this.targetRing.setColor(r.phase === 'plant' ? 0xff3df0 : 0x3cdc5a);
    this.targetRing.setVisible(true);
    this.holdRing.set(x, 0.06, z, HOLD_RADIUS); this.holdRing.setVisible(r.phase === 'hold');
    const nearSpot = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (r.phase === 'plant') {
      if (onFoot && nearSpot < 16) {
        const wanted = (this.game.wanted?.level ?? 0) > 0;
        (this.game as any).interact?.offer({
          id: 'turf-flag-plant', x, y: 1, z, r: 4, priority: 6, hold: PLANT_SECS,
          label: `Plant flag ${r.spot + 1}/4 - hold - +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${wanted ? ' (wanted bonus)' : ''}`,
          act: () => this.plantFlag(),
        });
      }
      this.setHud(`FLAG RUN ${r.spot + 1}/4 - PLANT THE FLAG - ${Math.ceil(r.t)}s left`);
    } else {
      if (nearSpot < HOLD_RADIUS * HOLD_RADIUS) r.holdT -= dt;
      if (r.holdT <= 0) {
        r.spot++;
        if (r.spot >= SPOTS.length) { this.finishRun(); return; }
        r.phase = 'plant'; r.holdT = HOLD_SECS; this.spawnRival();
        this.game.hud.toast('BLOCK HELD', `Spot ${r.spot + 1}/4 - next flag blipped`);
      } else {
        this.setHud(`FLAG RUN ${r.spot + 1}/4 - HOLD THE BLOCK ${Math.ceil(r.holdT)}s - stay within ${HOLD_RADIUS}m${nearSpot >= HOLD_RADIUS * HOLD_RADIUS ? ' (OUT OF RANGE - TIMER PAUSED)' : ''} - ${Math.ceil(r.t)}s left`);
      }
    }
    const f = this.flags[r.spot];
    if (f?.planted && f.mesh.visible) f.mesh.rotation.z = Math.sin(this.game.time * 3 + r.spot) * 0.08;
    this.updateRival(dt);
  }

  busy(): boolean { return this.run !== null; }

  debug() {
    return { active: this.run !== null, visible: this.group.visible, phase: this.run?.phase ?? 'idle', spot: this.run?.spot ?? -1, timeLeft: this.run ? Math.ceil(this.run.t) : 0, holdLeft: this.run?.phase === 'hold' ? Math.ceil(this.run.holdT) : 0, planted: this.flags.filter((f) => f.planted).length, flags: this.flags.length, wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.clearRival();
    this.game.gfx.scene.remove(this.group);
    for (const f of this.flags) f.mat.dispose();
    if (this.flagGeo) { this.flagGeo.dispose(); this.flagGeo = null; }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.flags.some((f) => f.mesh === m)) m.geometry.dispose(); });
    this.startRing.remove(); this.targetRing.remove(); this.holdRing.remove();
    this.hud?.remove();
    delete (this.game as any).turfFlagRun;
  }
}
