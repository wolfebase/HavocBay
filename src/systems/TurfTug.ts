import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 113, PZ = 257; // 20 m east of road x=82, 11 m south of road z=246
const NEAR = 300;
const DURATION = 240;
const OPEN_HOUR = 14, CLOSE_HOUR = 22;
const RENT = PAY.petty;
const ROPE_X = [108, 113, 118];
const ROPE_Z = 257;

interface Crew {
  model: CharacterModel;
  side: 1 | -1; // 1 = player (west), -1 = rival (east)
  spot: number;
}

export class TurfTug implements System {
  static anchor = { x: CX, z: PZ, r: 140 };
  private group = new THREE.Group();
  private ropeGroup = new THREE.Group();
  private rope!: THREE.Mesh;
  private ropeGeo!: THREE.CylinderGeometry;
  private ropeMat!: THREE.MeshStandardMaterial;
  private poleA!: InstHandle;
  private poleB!: InstHandle;
  private knot!: InstHandle;
  private ring!: InstHandle;
  private crew: Crew[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: PZ, color: '#ff5533', size: 9 };
  private active = false;
  private timeLeft = 0;
  private ropeIdx = 0;
  private meter = 0;
  private won = 0;
  private disposed = false;
  private owned = false;
  private lost = 0;
  private hudAcc = 0;
  private prevH = -1;
  private lastRopeShown = -1;

  constructor(private game: Game) {
    (game as any).turfTug = this;
    this.group.name = 'turf-tug';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.spawnCrew();
    this.placeRope(0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-turf-tug') ?? '{}');
      this.owned = s.owned === true;
      this.lost = Math.max(0, Math.floor(Number(s.lost) || 0));
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-turf-tug', JSON.stringify({ owned: this.owned, lost: this.lost })); } catch { /* private mode */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX - 7, z: PZ + 2.5, rotY: 0.12, text: 'TURF TUG', color: 0xff5533 });
    props.add(this.group, 'crates', { x: CX + 7.5, z: PZ + 2.5, rotY: -0.3 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: PZ + 4.6, text: 'TUG', color: 0xff5533 });
    props.add(this.group, 'lamp', { x: CX - 9, z: PZ - 1 });
    props.add(this.group, 'lamp', { x: CX + 9, z: PZ - 1 });
    props.add(this.group, 'bench', { x: CX - 4, z: PZ + 4.8, rotY: 0.1 });
    props.add(this.group, 'barrels', { x: CX + 4, z: PZ + 5, rotY: 0.4 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: PZ, scale: 9, color: 0xff5533, owner: this.group });
    this.ropeGroup.name = 'turf-rope';
    this.ropeGroup.userData.noBatch = true;
    this.group.add(this.ropeGroup);
    this.ropeGeo = new THREE.CylinderGeometry(0.09, 0.09, 12, 8);
    this.ropeGeo.rotateZ(Math.PI / 2);
    this.ropeMat = mats.unique({ color: 0xd8c28a, roughness: 0.9 });
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.castShadow = false;
    this.rope.position.y = 1.1;
    this.ropeGroup.add(this.rope);
    this.poleA = inst.add('pole', { x: 0, y: 0, z: 0, sx: 0.18, sy: 2.6, sz: 0.18, color: 0x8a6a40, owner: this.group });
    this.poleB = inst.add('pole', { x: 0, y: 0, z: 0, sx: 0.18, sy: 2.6, sz: 0.18, color: 0x8a6a40, owner: this.group });
    this.knot = inst.add('disc', { x: 0, y: 0.06, z: 0, scale: 0.7, color: 0xffd23f, owner: this.group });
  }

  private spawnCrew() {
    for (let i = 0; i < 6; i++) {
      const side: 1 | -1 = i < 3 ? 1 : -1;
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.17)); } catch { /* default look */ }
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.crew.push({ model: m, side, spot: i % 3 });
    }
    this.arrangeCrew(0);
  }

  private arrangeCrew(idx: number) {
    const rx = ROPE_X[idx];
    for (const c of this.crew) {
      const x = rx + c.side * (6.4 + c.spot * 0.7);
      const z = ROPE_Z + (c.spot - 1) * 1.1;
      c.model.object.position.set(x, 0, z);
      c.model.object.rotation.y = c.side > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
  }

  private placeRope(idx: number) {
    this.ropeIdx = idx;
    this.meter = 0;
    this.lastRopeShown = idx;
    this.ropeGroup.position.set(ROPE_X[idx], 0, ROPE_Z);
    this.poleA.setTRS(ROPE_X[idx] - 6, 0, ROPE_Z, 0.18, 2.6, 0.18);
    this.poleB.setTRS(ROPE_X[idx] + 6, 0, ROPE_Z, 0.18, 2.6, 0.18);
    this.knot.set(ROPE_X[idx], 0.06, ROPE_Z, 0.7);
    this.arrangeCrew(idx);
  }

  start() {
    if (this.active || this.disposed || !this.inHours()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.timeLeft = DURATION;
    this.won = 0;
    this.placeRope(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-tug', text: 'Turf tug - win all 3 ropes' });
    this.game.hud.toast('TURF TUG', this.owned ? 'Block is yours - defend it. Hold to pull!' : 'Win all 3 ropes to keep the block');
    this.playSound('bong_001.ogg', 0.5);
  }

  stop() { this.end(false, true); }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 1.5, PZ) }); } catch { /* audio optional */ }
  }

  private pull(amount: number) {
    if (!this.active) return;
    this.meter = Math.min(1, this.meter + amount);
  }

  private winRope() {
    this.won++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'turf rope won' });
    this.game.hud.toast(`ROPE ${this.won}/3 WON`, `+${PAY.job} dollars`);
    this.playSound('bong_002.ogg', 0.6);
    if (this.won >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'whole block won' });
      this.owned = true;
      this.lost = 0;
      this.save();
      this.end(true, false);
      this.game.hud.toast('BLOCK IS YOURS', `+${PAY.gig} dollars - rent ${RENT} dollars every hour`);
      return;
    }
    this.placeRope(this.ropeIdx + 1);
  }

  private loseRope() {
    this.lost++;
    this.save();
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
    this.game.hud.toast('ROPE LOST', '-10 seconds, +10 heat - they will pull harder next time');
    this.playSound('error_001.ogg', 0.55);
    this.meter = 0;
    this.arrangeCrew(this.ropeIdx);
  }

  private end(won: boolean, quiet: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (!won && !quiet) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-tug' });
      this.game.hud.toast('TUG OVER', `${this.won}/3 ropes - the block stays theirs`);
    } else if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'turf-tug' });
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'turf-tug' });
    }
    this.placeRope(this.owned ? 0 : Math.min(this.won, 2));
    this.meter = 0;
  }

  private payRent() {
    this.game.bus.emit('cash', { amount: RENT, reason: 'turf block rent' });
    this.game.hud.toast('BLOCK RENT', `+${RENT} dollars - the block pays`);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - PZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    // Hourly rent: only forward hour changes pay (showreel jumps backwards are not a new hour).
    const h = this.game.gfx.timeOfDay;
    if (this.prevH >= 0 && h !== this.prevH && (h > this.prevH || (this.prevH === 23 && h === 0))) {
      if (this.owned) this.payRent();
    }
    this.prevH = h;

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && this.game.dead !== true;
    const distSq = (p.x - CX) ** 2 + (p.z - PZ) ** 2;

    if (!this.active) {
      if (onFoot && distSq < 64) {
        const inter = (this.game as any).interact;
        if (inter?.offer) {
          if (this.inHours()) {
            inter.offer({ id: 'turf-tug-start', x: CX, y: 1, z: PZ, r: 8, priority: 5, label: this.owned ? `Defend the block - 3 ropes, +${PAY.job} each, all 3 +${PAY.gig}` : `Start turf tug - win 3 ropes, +${PAY.job} each, all 3 +${PAY.gig}`, act: () => this.start() });
          } else {
            inter.offer({ id: 'turf-tug-closed', x: CX, y: 1, z: PZ, r: 8, priority: 3, label: 'Turf tugs 14:00-22:00', act: () => this.game.hud.toast('TUG CREWS RESTING', 'Tugs run 14:00-22:00 - the block keeps paying if yours') });
          }
        }
      }
      this.game.frameBlips.push(this.blip);
      this.setHud('');
      if (distSq < 120 * 120) for (const c of this.crew) { try { c.model.update(d); } catch { /* loading */ } }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, false); return; }
    this.blip.x = ROPE_X[this.ropeIdx]; this.blip.z = ROPE_Z;
    this.game.frameBlips.push(this.blip);

    const rx = ROPE_X[this.ropeIdx];
    const nearRope = onFoot && (p.x - rx) ** 2 + (p.z - ROPE_Z) ** 2 < 16;

    // Player pull: Space on desktop, tap-hold offer on phones.
    if (nearRope && this.game.input.down('Space')) this.pull(0.55 * d);
    // Rival crew pulls hands-free; losses make them stronger, later ropes harder.
    const rivalRate = 0.16 + 0.05 * this.ropeIdx + 0.045 * Math.min(4, this.lost) + Math.sin(this.game.time * 0.7 + this.ropeIdx * 2) * 0.04;
    this.meter -= rivalRate * d;
    if (this.meter >= 1) this.winRope();
    else if (this.meter <= -1) this.loseRope();

    // One rope mesh: knot slides with the meter (re-read after a win may have advanced the rope).
    this.knot.set(ROPE_X[this.ropeIdx] + this.meter * 4.4, 0.06, ROPE_Z, 0.7);
    this.ropeMat.color.setHex(this.meter > 0.4 ? 0xffd23f : this.meter < -0.4 ? 0xff5533 : 0xd8c28a);

    if (distSq < 120 * 120) for (const c of this.crew) { try { c.model.update(d); } catch { /* loading */ } }

    const inter = (this.game as any).interact;
    if (onFoot && inter?.offer) {
      inter.offer({ id: 'turf-tug-pull', x: rx, y: 1, z: ROPE_Z, r: 4, priority: 8, hold: 0.6, label: `PULL THE ROPE (${this.won + 1}/3)`, act: () => this.pull(0.3) });
      inter.offer({ id: 'turf-tug-quit', x: rx, y: 1, z: ROPE_Z, r: 4, priority: 2, label: 'Give up the block', act: () => this.end(false, true) });
    }

    // Tug meter 1 Hz.
    this.hudAcc += d;
    if (this.hudAcc >= 1) {
      this.hudAcc = 0;
      const blocks = '▓'.repeat(Math.round((this.meter + 1) * 5)) + '░'.repeat(10 - Math.round((this.meter + 1) * 5));
      this.setHud(`TURF TUG ${this.won + 1}/3 - ${Math.ceil(this.timeLeft)}s - ${blocks} ${nearRope ? 'PULL!' : 'GET TO THE ROPE'}`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, rope: this.ropeIdx + 1, won: this.won, meter: Math.round(this.meter * 100) / 100, timeLeft: Math.round(this.timeLeft), owned: this.owned, lost: this.lost, crew: this.crew.length };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.crew) this.group.remove(c.model.object);
    this.crew.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.poleA?.remove();
    this.poleB?.remove();
    this.knot?.remove();
    this.ropeGeo.dispose();
    this.ropeMat.dispose();
    this.hud?.remove();
    delete (this.game as any).turfTug;
  }
}
