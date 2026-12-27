import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 600;
const RACK_X = 236, RACK_Z = 594, RACK_Y = 2; // bottle rack at the west side of the entrance: always visible
const NEAR = 400;
const RUN_SECS = 240;
const RECOVER_SECS = 1.5;
const TIDE_SECS = 30;
const STEAL_SECS = 60;
const CATCH_DIST = 3;
const CATCH_COST = 10;
const OPEN_H = 10, CLOSE_H = 18;
const COLOURS = [0x2ec4b6, 0xffd23f, 0xff7b54, 0x7b61ff];
const CSS = ['#2ec4b6', '#ffd23f', '#ff7b54', '#7b61ff'];

interface Bottle { mesh: THREE.Mesh; x: number; z: number; y: number; drift: number; taken: boolean; }
interface Run { t: number; idx: number; tideT: number; stealT: number; caughtCd: number; currentAng: number; }

export class BottleMailReefRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private bottles: Bottle[] = [];
  private bottleGeo: THREE.BufferGeometry | null = null;
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: CSS[0], size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rival: CharacterModel | null = null;
  private rivalX = CX - 22;
  private rivalZ = CZ + 14;
  private rivalRowing = false;
  private run: Run | null = null;
  private wins = 0;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).bottleMailReefRun = this;
    this.group.name = 'bottle-mail-reef-run';
    this.runGroup.name = 'bottle-mail-reef-run-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-bottle-mail') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.build();
    this.startRing = inst.add('ring', { x: RACK_X, y: RACK_Y + 0.06, z: RACK_Z, scale: 3.4, color: 0x2ec4b6, owner: this.group, visible: false });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0x2ec4b6, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#7ef0e4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'bottle-mail', name: 'BOTTLE MAIL', glyph: 'B', bg: '#0e6b63', rows: () => [
          { t: 'Reef bottle run', s: this.run ? `Bottle ${this.run.idx + 1}/4 - ${Math.max(0, Math.ceil(this.run.t))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.petty} dollars a bottle, ${PAY.gig} dollars to finish`, c: CSS[0] },
          { t: 'Start bottle run', s: '4 drifting bottles, tide shifts every 30s', act: () => this.startRun() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* city streamed out */ }
    return 0;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }

  private waterSpot(dx: number, dz: number): [number, number] {
    for (let d = 0; d <= 90; d += 6) {
      const x = CX + dx, z = CZ + dz + d;
      if (this.isWater(x, z)) return [x, z];
    }
    return [CX + dx, CZ + dz];
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // merged pier deck + posts + reef rocks at the shore
    const deck = new THREE.BoxGeometry(14, 0.5, 4).toNonIndexed(); deck.translate(CX, 0.9, CZ - 3); parts.push(deck);
    for (let i = -2; i <= 2; i++) {
      const post = new THREE.CylinderGeometry(0.22, 0.26, 2.2, 6).toNonIndexed(); post.translate(CX + i * 3, 0, CZ - 4.5); parts.push(post);
    }
    // lamp (PropKit, added below the merged pier)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rock = new THREE.DodecahedronGeometry(1.4 - (i % 3) * 0.3).toNonIndexed();
      rock.translate(CX + Math.cos(a) * 30, 0.1, CZ + 8 + Math.sin(a) * 18); parts.push(rock);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x7a5a38, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    props.add(this.runGroup, 'lamp', { x: CX - 6, y: 1.0, z: CZ - 3.2, scale: 1.1 });
    // Rack at the west side of the entrance: the only thing left when no run is on.
    props.add(this.group, 'sign', { x: RACK_X, y: RACK_Y, z: RACK_Z, text: 'BOTTLE MAIL', color: 0x2ec4b6 });
    props.add(this.group, 'crates', { x: RACK_X, y: RACK_Y, z: RACK_Z + 1.8, scale: 1.1 });
    // 4 bottles: glass body + cork neck, bobbing on the current
    const body = new THREE.CylinderGeometry(0.32, 0.36, 0.8, 8).toNonIndexed(); body.translate(0, 0.4, 0);
    const neck = new THREE.CylinderGeometry(0.13, 0.2, 0.45, 6).toNonIndexed(); neck.translate(0, 1.0, 0);
    const cork = new THREE.CylinderGeometry(0.13, 0.13, 0.18, 6).toNonIndexed(); cork.translate(0, 1.3, 0);
    const mergedBottle = mergeGeometries([body, neck, cork], false);
    [body, neck, cork].forEach((g) => g.dispose());
    if (!mergedBottle) return;
    this.bottleGeo = mergedBottle;
    const spots: Array<[number, number]> = [
      this.waterSpot(-18, 6), this.waterSpot(14, 10), this.waterSpot(-6, 18), this.waterSpot(20, 22),
    ];
    spots.forEach(([x, z], i) => {
      const mat = mats.unique({ color: COLOURS[i], roughness: 0.25, metalness: 0.1, emissive: COLOURS[i], emissiveIntensity: 0.35 });
      const mesh = new THREE.Mesh(this.bottleGeo!, mat);
      mesh.position.set(x, this.waterY(x, z) + 0.15, z);
      mesh.castShadow = false; mesh.visible = false; mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.bottles.push({ mesh, x, z, y: mesh.position.y, drift: i * 1.7, taken: true });
    });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private boatsNote(): string {
    try {
      const b = this.game.feature<{ boats?: unknown[] }>('Boats');
      if (b?.boats?.length) return `${b.boats.length} boats moored nearby`;
    } catch { /* Boats streamed out */ }
    return 'merged bottle markers';
  }

  private startRun() {
    if (this.run || this.disposed || !this.open()) return;
    const spots: Array<[number, number]> = [
      this.waterSpot(-18, 6), this.waterSpot(14, 10), this.waterSpot(-6, 18), this.waterSpot(20, 22),
    ];
    this.bottles.forEach((b, i) => {
      b.x = spots[i][0]; b.z = spots[i][1]; b.y = this.waterY(b.x, b.z) + 0.15;
      b.taken = false; b.mesh.visible = true; b.mesh.position.set(b.x, b.y, b.z);
    });
    this.run = { t: RUN_SECS, idx: 0, tideT: TIDE_SECS, stealT: STEAL_SECS - 15, caughtCd: 0, currentAng: -Math.PI / 2 };
    this.rivalX = CX - 22; this.rivalZ = CZ + 14; this.rivalRowing = false;
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'bottle-mail-reef-run', text: 'Recover 4 drifting bottles' });
    this.game.hud.toast('BOTTLE MAIL', `4 bottles in ${RUN_SECS}s - hold to recover, tide shifts every ${TIDE_SECS}s - ${this.boatsNote()}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private spawnRival() {
    this.clearRival();
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.45));
    m.object.position.set(this.rivalX, 0, this.rivalZ);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
  }

  private clearRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
  }

  private currentBottle(): Bottle | null { return this.run ? this.bottles[this.run.idx] ?? null : null; }

  private recover() {
    if (!this.run) return;
    const b = this.currentBottle(); if (!b || b.taken) return;
    b.taken = true; b.mesh.visible = false;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bottle message recovered' });
    this.game.hud.toast('MESSAGE RECOVERED', `+${PAY.petty} dollars - bottle ${this.run.idx + 1}/4 - next one blipped`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(b.x, 1.5, b.z) });
    this.run.idx++;
    if (this.run.idx >= this.bottles.length) this.finishRun();
  }

  private finishRun() {
    if (!this.run) return;
    this.run = null; this.wins++;
    try { localStorage.setItem('havocbay-bottle-mail', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bottle mail run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bottle-mail-reef-run', text: 'All 4 messages recovered' });
    this.game.hud.toast('REEF RUN COMPLETE', `+${PAY.gig} dollars - all 4 messages banked`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1.5, CZ) });
    this.runGroup.visible = false; this.startRing.setVisible(false);
    this.clearRival(); this.setHud('');
  }

  private endRun(ok: boolean) {
    if (!this.run) return;
    this.run = null; this.runGroup.visible = false; this.startRing.setVisible(false); this.clearRival();
    for (const b of this.bottles) { b.taken = true; b.mesh.visible = false; }
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'bottle-mail-reef-run', text: 'Bottle run failed' }); this.game.hud.toast('OUT OF TIME', 'The tide took the bottles - try again'); }
    this.setHud('');
  }

  private tideShift() {
    if (!this.run) return;
    this.run.currentAng += (0.7 + Math.random() * 0.6) * (Math.random() < 0.5 ? -1 : 1);
    const p = this.game.player.position;
    const b = this.currentBottle();
    if (b && !b.taken && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 16) {
      this.run.t = Math.max(0, this.run.t - CATCH_COST);
      b.x += Math.cos(this.run.currentAng) * 14; b.z += Math.sin(this.run.currentAng) * 14;
      this.game.hud.toast('TIDE SHIFT', `The bottle in hand was lost - -${CATCH_COST}s`);
    } else {
      this.game.hud.toast('TIDE SHIFT', 'The current turned - bottles drifting a new way');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private stealBottle() {
    const b = this.currentBottle(); if (!b || b.taken || !this.run) return;
    b.taken = true; b.mesh.visible = false;
    this.run.t = Math.max(0, this.run.t - CATCH_COST);
    this.run.stealT = STEAL_SECS; this.rivalRowing = false;
    this.rivalX = CX - 22; this.rivalZ = CZ + 14;
    if (this.rival) this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
    this.game.hud.toast('RIVAL ROWED IT OFF', `The rower stole a bottle - -${CATCH_COST}s - next bottle blipped`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(b.x, 1.5, b.z) });
    this.run.idx++;
    if (this.run.idx >= this.bottles.length) this.finishRun();
  }

  private updateRival(dt: number) {
    if (!this.rival || !this.run) return;
    const p = this.game.player.position;
    this.run.caughtCd -= dt;
    if (!this.rivalRowing) {
      this.run.stealT -= dt;
      if (this.run.stealT <= 0) { this.rivalRowing = true; this.game.hud.toast('RIVAL ROWING', 'A rower is heading for the next bottle - get there first'); }
    } else {
      const b = this.currentBottle();
      if (b && !b.taken) {
        const dx = b.x - this.rivalX, dz = b.z - this.rivalZ, d = Math.hypot(dx, dz);
        if (d > 2.5) {
          const sp = 2.6 * dt;
          this.rivalX += (dx / d) * sp; this.rivalZ += (dz / d) * sp;
          this.rival.object.position.set(this.rivalX, 0.2, this.rivalZ);
          this.rival.object.rotation.y = Math.atan2(dx, dz);
          this.rival.play('run', 0.12);
        } else this.stealBottle();
      }
    }
    const pd = Math.hypot(p.x - this.rivalX, p.z - this.rivalZ);
    if (pd <= CATCH_DIST && this.run.caughtCd <= 0) {
      this.run.caughtCd = 3;
      this.run.t = Math.max(0, this.run.t - CATCH_COST);
      try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
      this.rivalRowing = false; this.run.stealT = STEAL_SECS;
      this.rivalX = CX - 22; this.rivalZ = CZ + 14;
      this.rival.object.position.set(this.rivalX, 0, this.rivalZ);
      this.game.hud.toast('RIVAL CAUGHT YOU', `The rower bumped you - -${CATCH_COST}s`);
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
    this.elapsed += dt;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();
    this.runGroup.visible = !!this.run;
    this.startRing.setVisible(!!this.run && onFoot);

    if (!this.run) {
      this.targetRing.setVisible(false);
      if (onFoot && (p.x - RACK_X) ** 2 + (p.z - RACK_Z) ** 2 < 36) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'bottle-mail-start', x: RACK_X, y: RACK_Y + 1, z: RACK_Z, r: 5, priority: 5,
            label: `Bottle run - 4 drifting bottles, ${RUN_SECS}s - ${PAY.petty} dollars a bottle, ${PAY.gig} dollars finish${this.wins ? ` (won ${this.wins}x)` : ''}`,
            act: () => this.startRun(),
          });
          this.setHud('');
        } else {
          this.setHud(`BOTTLE MAIL ${OPEN_H}:00-${CLOSE_H}:00 - pier stands ready`);
        }
      } else this.setHud('');
      return;
    }

    const r = this.run;
    r.t -= dt;
    if (r.t <= 0) { this.endRun(false); return; }
    r.tideT -= dt;
    if (r.tideT <= 0) { r.tideT = TIDE_SECS; this.tideShift(); if (!this.run) return; }

    // drift every untaken bottle on the current, bobbing on the water
    const cx = Math.cos(r.currentAng) * 1.1, cz = Math.sin(r.currentAng) * 1.1;
    for (const b of this.bottles) {
      if (b.taken) continue;
      b.x += cx * dt; b.z += cz * dt;
      if ((b.x - CX) ** 2 + (b.z - CZ) ** 2 > 72 * 72) { b.x = CX + (CX - b.x) * 0.4; b.z = CZ + (CZ - b.z) * 0.4; }
      b.y = this.waterY(b.x, b.z) + 0.15 + Math.sin(this.elapsed * 2 + b.drift) * 0.08;
      b.mesh.position.set(b.x, b.y, b.z);
      b.mesh.rotation.y += dt * 0.6;
    }
    const b = this.currentBottle();
    if (b && !b.taken) {
      this.blip.x = b.x; this.blip.z = b.z; this.blip.color = CSS[this.run.idx];
      this.game.frameBlips.push(this.blip);
      this.targetRing.set(b.x, b.y + 0.05, b.z, 2.6 + Math.sin(this.elapsed * 4) * 0.25);
      this.targetRing.setColor(COLOURS[this.run.idx]);
      this.targetRing.setVisible(true);
      if (onFoot && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'bottle-mail-recover', x: b.x, y: 1, z: b.z, r: 4, priority: 6, hold: RECOVER_SECS,
          label: `Recover bottle ${r.idx + 1}/4 - hold - +${PAY.petty} dollars`,
          act: () => this.recover(),
        });
      }
      this.setHud(`BOTTLE MAIL ${r.idx + 1}/4 - RECOVER THE DRIFTING BOTTLE - ${Math.ceil(r.t)}s left - tide in ${Math.ceil(r.tideT)}s${this.rivalRowing ? ' - RIVAL ROWING!' : ''}`);
    } else {
      this.targetRing.setVisible(false);
      this.setHud(`BOTTLE MAIL ${r.idx + 1}/4 - ${Math.ceil(r.t)}s left`);
    }
    this.updateRival(dt);
  }

  busy(): boolean { return this.run !== null; }

  debug() {
    return { active: this.run !== null, visible: this.group.visible, recovered: this.run ? this.run.idx : 0, timeLeft: this.run ? Math.ceil(this.run.t) : 0, tideLeft: this.run ? Math.ceil(this.run.tideT) : 0, rivalRowing: this.rivalRowing, bottles: this.bottles.length, wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.clearRival();
    this.game.gfx.scene.remove(this.group);
    if (this.bottleGeo) { this.bottleGeo.dispose(); this.bottleGeo = null; }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { const mt = m.material as THREE.MeshStandardMaterial; if (mt && mt.emissiveIntensity !== undefined && COLOURS.includes(mt.color.getHex())) mt.dispose(); else m.geometry.dispose(); } });
    this.startRing.remove(); this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).bottleMailReefRun;
  }
}
