/**
 * S1604 - Tag Sweeper: clean the street, keep the peace.
 * Depot on the x=-82 pavement at (-94, 108), 09:00-18:00, on foot. Start a
 * 4-minute shift over 5 blipped tags. The fun is a job with a rival: scrub a
 * tag with a hold offer, but the 4-person crew walks out and repaints behind
 * you, so you chase fresh paint instead of finishing a list. A scrub pays
 * PAY.job; all 5 clean at once banks PAY.gig. A re-tag costs 10 seconds.
 * One blip, one sweeper kit, 1 Hz re-tag check, camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -94, CZ = 108;
const DEPOT_X = -94, DEPOT_Z = 108;
const NEAR = 300, SHIFT_S = 240, HOLD_S = 1.8, RETAG_PENALTY = 10;
const OPEN_H = 9, CLOSE_H = 18;

// Tag walls in the midtown park (55 x 55 around -123, 123): x/z, yaw facing the nearest road (road centres: multiples of 82).
const TAG_SPOTS = [
  { x: -96, z: 108, yaw: 0 },           // depot wall, faces +z
  { x: -148, z: 108, yaw: -Math.PI / 2 }, // faces -x, road -164
  { x: -140, z: 130, yaw: Math.PI / 2 },  // faces +x
  { x: -96, z: 140, yaw: Math.PI },       // faces -z
  { x: -116, z: 148, yaw: Math.PI },      // faces -z
] as const;

interface Tag { x: number; z: number; yaw: number; sign: THREE.Object3D; ring: InstHandle; clean: boolean; paintT: number }
interface Crew { model: CharacterModel; x: number; z: number; yaw: number; target: number; paintT: number; speed: number }

export class TagSweeper implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private homeRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private scrubbed = 0;
  private gigPaid = false;
  private shifts = 0;
  private wins = 0;
  private tags: Tag[] = [];
  private crew: Crew[] = [];
  private crewBuilt = false;
  private acc1Hz = 0;
  private blip: Blip = { x: DEPOT_X, z: DEPOT_Z, color: '#35e07f', size: 9 };

  constructor(private game: Game) {
    (game as any).tagSweeper = this;
    this.group.name = 'tag-sweeper';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'tag-sweeper-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fffc4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tagsweeper', name: 'TAG SWEEPER', glyph: 'T', bg: '#1f7a44',
        rows: () => [
          { t: 'Tag Sweeper', s: this.active ? `${this.scrubbed}/5 clean - ${Math.ceil(this.timeLeft)}s left` : '09:00-18:00, 5 tags, 4 minutes', c: '#9fffc4' },
          { t: this.active ? 'Chase the fresh paint' : 'Start a shift', s: this.active ? 'Hold at a dirty tag to scrub it' : `${PAY.job} per tag, ${PAY.gig} for all 5`, act: () => { if (!this.active) this.start(); } },
          { t: 'Shifts', s: `${this.shifts} started - ${this.wins} cleared`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // At rest: only the SWEEP sign (ring is drawn in update). Depot kit and tag
    // signs appear only while a shift is live, in runGroup.
    props.add(this.group, 'sign', { x: DEPOT_X, z: DEPOT_Z - 3, text: 'SWEEP', color: 0x35e07f });
    this.homeRing = inst.add('ring', { x: DEPOT_X, y: 0.06, z: DEPOT_Z, scale: 2.2, color: 0x35e07f, owner: this.group, visible: false });
    props.add(this.runGroup, 'sweeper', { x: DEPOT_X, z: DEPOT_Z - 2, rotY: 0, text: 'CLEAN CREW' });
    props.add(this.runGroup, 'cones', { x: DEPOT_X - 2.5, z: DEPOT_Z + 1.5, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'cones', { x: DEPOT_X + 2.5, z: DEPOT_Z + 1.5, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'neon', { x: DEPOT_X, y: 4.2, z: DEPOT_Z - 3, text: 'CLEAN', color: 0x35e07f });
    props.add(this.runGroup, 'crates', { x: DEPOT_X + 2, z: DEPOT_Z - 1, rotY: -0.35 });
    props.add(this.runGroup, 'barrels', { x: DEPOT_X - 1, z: DEPOT_Z - 2.5, rotY: 0.4 });
    props.add(this.runGroup, 'lamp', { x: DEPOT_X + 2, z: DEPOT_Z + 2 });
    props.add(this.runGroup, 'floodlight', { x: DEPOT_X - 2, z: DEPOT_Z + 2 });
    props.add(this.runGroup, 'bench', { x: DEPOT_X + 0.5, z: DEPOT_Z + 2.5, rotY: Math.PI });

    for (const s of TAG_SPOTS) {
      const sign = props.add(this.runGroup, 'sign', { x: s.x, z: s.z, rotY: s.yaw, text: 'TAG', color: 0xff2fd6 });
      sign.visible = false;
      const ring = inst.add('ring', { x: s.x, y: 0.06, z: s.z, scale: 2.2, color: 0xff2fd6, owner: this.runGroup, visible: false });
      this.tags.push({ x: s.x, z: s.z, yaw: s.yaw, sign, ring, clean: false, paintT: 0 });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private ensureCrew() {
    if (this.crewBuilt || this.disposed) return;
    this.crewBuilt = true;
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.17 + i * 0.13));
      m.object.position.set(DEPOT_X - 2 + i * 1.5, 0, DEPOT_Z + 2.5);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.crew.push({ model: m, x: DEPOT_X - 2 + i * 1.5, z: DEPOT_Z + 2.5, yaw: Math.PI, target: i % TAG_SPOTS.length, paintT: 0, speed: 2.1 + i * 0.15 });
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('TAG SWEEPER CLOSED', 'Opens 09:00-18:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Hop out and grab a scrub brush'); return; }
    this.ensureCrew();
    for (const t of this.tags) this.setClean(t, false);
    this.active = true; this.shifts++; this.timeLeft = SHIFT_S; this.scrubbed = 0; this.gigPaid = false; this.acc1Hz = 0;
    for (let i = 0; i < this.crew.length; i++) { this.crew[i].target = (i + 1) % TAG_SPOTS.length; this.crew[i].paintT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'tag-sweeper', text: 'Scrub 5 tags before the crew repaints them' });
    this.game.hud.toast('SHIFT STARTED', 'Scrub the blipped tags - the crew repaints behind you');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DEPOT_X, 1, DEPOT_Z) });
  }

  stop() { if (this.active) this.endShift(false, 'Shift called off'); }

  private setClean(t: Tag, clean: boolean) {
    t.clean = clean;
    t.sign.visible = !clean;
    t.ring.setVisible(!clean);
  }

  private scrub(t: Tag) {
    if (!this.active || t.clean) return;
    this.setClean(t, true);
    this.scrubbed++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tag scrubbed' });
    this.game.hud.toast('TAG SCRUBBED', `+${PAY.job} dollars - ${this.tags.filter((q) => q.clean).length}/5 clean`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, t.z) });
    if (this.tags.every((q) => q.clean) && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all five tags clean' });
      this.game.hud.toast('STREET CLEAN!', `${PAY.gig} dollars bonus - all 5 clean at once`);
      this.endShift(true, '');
    }
  }

  private endShift(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'tag-sweeper' });
      try { this.game.wanted?.addHeat(-25); } catch { /* wanted optional */ }
      (this.game as any).pedestrians?.scare?.(new THREE.Vector3(DEPOT_X, 0, DEPOT_Z), 18);
    } else {
      this.game.hud.toast('SHIFT OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'tag-sweeper' });
    }
    for (const t of this.tags) this.setClean(t, false);
    for (const t of this.tags) { t.sign.visible = false; t.ring.setVisible(false); }
    for (const c of this.crew) { c.paintT = 0; c.model.play('idle', 0.2); }
  }

  // 1 Hz: a crew member standing on a clean tag finishes painting it.
  private retagCheck() {
    if (!this.active) return;
    for (const c of this.crew) {
      const t = this.tags[c.target];
      if (!t || !t.clean) { c.paintT = 0; continue; }
      const dx = t.x - c.x, dz = t.z - c.z;
      if (dx * dx + dz * dz > 4) { c.paintT = 0; continue; }
      c.paintT += 1;
      if (c.paintT >= 2) { // about 2 s painting hands-free
        c.paintT = 0;
        this.setClean(t, false);
        this.timeLeft = Math.max(0, this.timeLeft - RETAG_PENALTY);
        this.game.hud.toast('RE-TAGGED!', `The crew repainted a wall - 10 seconds lost`);
        try { this.game.wanted?.addHeat(6); } catch { /* wanted optional */ }
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/buzz_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, t.z) });
      }
    }
  }

  private stepCrew(dt: number) {
    for (const c of this.crew) {
      const t = this.tags[c.target];
      if (!t) continue;
      const dx = t.x - c.x, dz = t.z - c.z;
      const dist = Math.hypot(dx, dz);
      const painting = dist < 2 && t.clean;
      if (dist > 2) {
        const sp = c.speed;
        c.x += (dx / dist) * sp * dt;
        c.z += (dz / dist) * sp * dt;
        c.yaw = Math.atan2(dx, dz);
        c.model.locomote(sp, 0.15);
      } else {
        c.yaw = t.yaw;
        c.model.play(painting ? 'idle' : 'walk', 0.15);
        // A painter on a dirty wall keeps the pressure on: re-target a clean one.
        if (!t.clean) {
          const cleanIdx = this.tags.findIndex((q, i) => q.clean && i !== c.target);
          if (cleanIdx >= 0) c.target = cleanIdx;
        }
      }
      c.model.object.position.set(c.x, 0, c.z);
      c.model.object.rotation.y = c.yaw;
      c.model.update(dt);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) { this.setHud(''); this.homeRing.setVisible(false); return; }
    const p = this.game.player.position;
    if (!this.active) {
      for (const t of this.tags) { t.ring.setVisible(false); t.sign.visible = false; }
      this.homeRing.set(DEPOT_X, 0.06, DEPOT_Z, 2.2 + Math.sin(this.game.time * 3) * 0.3);
      this.homeRing.setColor(0x35e07f); this.homeRing.setVisible(true);
      if (this.openHours() && !this.game.dead && !this.game.player.vehicle && (p.x - DEPOT_X) ** 2 + (p.z - DEPOT_Z) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'tag-sweeper-start', x: DEPOT_X, y: 1, z: DEPOT_Z, r: 8, priority: 3,
          label: `Start a shift - ${PAY.job} per tag, ${PAY.gig} for all 5`,
          act: () => this.start(),
        });
        this.setHud(`TAG SWEEPER 09:00-18:00 - scrub 5 tags, the crew repaints behind you`);
      } else this.setHud('');
      return;
    }
    this.homeRing.setVisible(false);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Time up - the street stays dirty'); return; }
    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.retagCheck(); }
    this.stepCrew(Math.min(dt, 0.05));
    // One blip: nearest dirty tag, else the depot.
    let target = this.tags[0];
    let best = Infinity;
    for (const t of this.tags) {
      if (t.clean) continue;
      const d = (t.x - p.x) ** 2 + (t.z - p.z) ** 2;
      if (d < best) { best = d; target = t; }
    }
    if (!target) target = this.tags[0];
    this.blip.x = target.x; this.blip.z = target.z;
    this.blip.color = target.clean ? '#35e07f' : '#ff2fd6';
    this.game.frameBlips.push(this.blip);
    const clean = this.tags.filter((q) => q.clean).length;
    this.setHud(`TAG SWEEPER ${clean}/5 clean - ${Math.ceil(this.timeLeft)}s left - hold at a dirty tag to scrub`);
    for (const t of this.tags) {
      if (t.clean) continue;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `tag-sweeper-scrub-${this.tags.indexOf(t)}`, x: t.x, y: 1.2, z: t.z, r: 4, priority: 7, hold: HOLD_S,
          label: `Scrub the tag - +${PAY.job} dollars`,
          act: () => this.scrub(t),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.openHours(),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), scrubbed: this.scrubbed,
      clean: this.tags.filter((q) => q.clean).length, crew: this.crew.length,
      shifts: this.shifts, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const t of this.tags) { t.ring.remove(); }
    this.tags.length = 0;
    try { this.homeRing.remove(); } catch { /* already gone */ }
    for (const c of this.crew) { c.model.object.parent?.remove(c.model.object); }
    this.crew.length = 0;
    this.game.gfx.scene.remove(this.group); // PropKit dressing uses shared cached geometry: do not dispose it.
    this.hud?.remove();
    delete (this.game as any).tagSweeper;
  }
}
