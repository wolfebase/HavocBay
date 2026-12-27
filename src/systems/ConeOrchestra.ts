import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CZ = 349;                     // park (55 x 55 m around 287, 369)
const SX = 262;                     // west of the bike barn, clear of every road
const OPEN_H = 16, CLOSE_H = 22;    // 16:00-22:00
const SET_S = 180;                  // 3-minute set
const BEAT = 0.9;                   // seconds per beat
const ON_BEAT = 0.25;               // seconds either side of a beat tick that counts
const NEAR = 300;
const MAX_PEDS = 12;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _v = new THREE.Vector3();

interface Cone { x: number; z: number }
interface CrowdPed { model: CharacterModel; baseX: number; baseZ: number; phase: number }

export class ConeOrchestra implements System {
  static anchor = { x: SX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cones: Cone[] = [];
  private coneBatch!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: SX, z: CZ, color: '#ff8a2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private hasPedestrians = false;
  private hasAudio = false;

  private active = false;
  private startTime = 0;
  private timeLeft = SET_S;
  private target = 0;
  private targetExpires = 0;
  private combo = 0;
  private hits = 0;
  private crowdCount = 3;
  private gigPaid = false;
  private heatGiven = false;
  private lastBeat = -1;
  private flashT = 0;
  private flashIdx = -1;
  private crowd: CrowdPed[] = [];
  private crowdBuilt = false;
  private lastColorKey = '';

  constructor(private game: Game) {
    (game as any).coneOrchestra = this;
    this.hasPedestrians = !!(game as any).pedestrians?.peds;
    this.hasAudio = typeof (game as any).audio?.play === 'function';
    this.group.name = 'cone-orchestra';
    game.gfx.scene.add(this.group);
    this.buildStage();
    this.buildCones();
    this.ring = inst.add('ring', { x: SX, y: 0.05, z: CZ, scale: 1.8, color: 0x35e0ff, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildStage() {
    const g = this.group;
    props.add(g, 'stall', { x: SX, z: CZ - 2, rotY: -Math.PI / 2, text: 'CONE ORCHESTRA', color: 0x6b6257 });
    props.add(g, 'lamp', { x: SX, z: CZ - 6, color: 0xffd27a });
    props.add(g, 'lamp', { x: SX, z: CZ + 6, color: 0xffd27a });
    props.add(g, 'crates', { x: SX + 1.5, z: CZ + 4, rotY: 0.3, color: 0x8a6a40 });
    props.add(g, 'cart', { x: SX - 1.5, z: CZ + 6.5, rotY: -0.4, color: 0x6b6257 });
  }

  private buildCones() {
    // Eight drums in two rows of four inside the plaza, 4 m apart.
    for (let i = 0; i < 8; i++) this.cones.push({ x: SX - 6 + (i % 4) * 4, z: CZ - 4 + Math.floor(i / 4) * 5 });
    this.coneBatch = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.85, 0.38) });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(this.cones[i].x, 0, this.cones[i].z);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _col.setHex(0xff7a1a));
    }
    this.coneBatch.visible = false;
  }

  private buildCrowd() {
    if (this.crowdBuilt) return;
    this.crowdBuilt = true;
    for (let i = 0; i < MAX_PEDS; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.07));
      const x = SX - 7 + (i % 4) * 4.6, z = CZ + 5 + Math.floor(i / 4) * 4;
      model.object.position.set(x, 0, z);
      model.object.rotation.y = Math.PI / 2; // face the cones / road
      model.object.visible = false;
      model.whenReady.then(() => { if (!this.disposed) model.play('dance', 0); }).catch(() => {});
      this.group.add(model.object);
      this.crowd.push({ model, baseX: x, baseZ: z, phase: i * 0.7 });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private play(file: string, volume: number) {
    if (!this.hasAudio) return;
    try { (this.game as any).audio?.play(file, { volume, position: _v.set(SX, 1, CZ) }); } catch { /* optional */ }
  }

  private refreshConeColors() {
    const key = `${this.target}|${this.flashIdx}|${this.flashT > 0}`;
    if (key === this.lastColorKey) return;
    this.lastColorKey = key;
    for (let i = 0; i < 8; i++) {
      let c = 0xff7a1a;
      if (i === this.target) c = 0x35e0ff;
      else if (i === this.flashIdx && this.flashT > 0) c = 0xffe93d;
      this.coneBatch.setColorAt(i, _col.setHex(c));
    }
  }

  private nextTarget() {
    let n = this.target;
    while (n === this.target) n = (n + 1 + Math.floor(Math.random() * 3)) % 8;
    this.target = n;
    const beatIdx = Math.floor((this.game.time - this.startTime) / BEAT);
    this.targetExpires = this.startTime + (beatIdx + 2) * BEAT;
    this.lastColorKey = '';
  }

  start() {
    if (this.active || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('ORCHESTRA CLOSED', `Opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`); return; }
    this.active = true;
    this.startTime = this.game.time;
    this.timeLeft = SET_S;
    this.combo = 0; this.hits = 0; this.crowdCount = 3;
    this.gigPaid = false; this.heatGiven = false; this.lastBeat = -1;
    this.flashT = 0; this.flashIdx = -1;
    this.coneBatch.visible = true;
    this.buildCrowd();
    this.target = Math.floor(Math.random() * 8);
    this.targetExpires = this.startTime + 2 * BEAT;
    this.lastColorKey = '';
    this.refreshConeColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'cone-orchestra', text: 'Cone Orchestra - drum the street in time' });
    this.game.hud.toast('CONE ORCHESTRA', `3 minutes - hit cone ${this.target + 1} on the beat!`);
    this.play('/assets/audio/kenney-impact-sounds/impactWood_heavy_000.ogg', 0.7);
  }

  stop(done = false) {
    if (!this.active) return;
    this.active = false;
    this.coneBatch.visible = false;
    this.ring.setVisible(false);
    this.flashT = 0; this.flashIdx = -1;
    for (const p of this.crowd) p.model.object.visible = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'cone-orchestra', text: done ? `${this.hits} on-beat hits` : 'Set over' });
    this.game.hud.toast(done ? 'SET BANKED' : 'SET OVER', `${this.hits} on-beat hits - best combo ${this.combo}`);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private hitCone() {
    if (!this.active) return;
    const elapsed = this.game.time - this.startTime;
    const nearest = Math.round(elapsed / BEAT) * BEAT;
    const onBeat = Math.abs(elapsed - nearest) <= ON_BEAT;
    const c = this.cones[this.target];
    if (onBeat) {
      this.hits++; this.combo++;
      this.crowdCount = Math.min(24, this.crowdCount + 1);
      this.flashT = 0.35; this.flashIdx = this.target;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cone orchestra on-beat hit' });
      this.game.hud.toast(`ON THE BEAT x${this.combo}`, `+${PAY.petty} dollars - crowd ${Math.min(MAX_PEDS, this.crowdCount)}`);
      this.play('/assets/audio/kenney-impact-sounds/impactWood_heavy_001.ogg', 0.8);
      if (this.combo >= 8 && !this.gigPaid) {
        this.gigPaid = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cone orchestra combo of 8' });
        this.game.hud.toast('COMBO OF 8!', `Gig banked - +${PAY.gig} dollars`);
        this.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', 0.8);
      }
      if (this.crowdCount > MAX_PEDS && !this.heatGiven) {
        this.heatGiven = true;
        this.game.wanted.addHeat(10);
        this.game.hud.toast('TOO LOUD!', 'Crowd over 12 - police noticed (+10 heat)');
      }
      this.nextTarget();
    } else {
      this.combo = 0; this.gigPaid = false;
      this.crowdCount = Math.max(2, this.crowdCount - 2);
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.flashT = 0.35; this.flashIdx = this.target;
      this.game.hud.toast('OFF BEAT!', '-10 seconds - combo broken');
      this.play('/assets/audio/kenney-impact-sounds/impactMetal_light_000.ogg', 0.6);
      this.nextTarget();
    }
    this.lastColorKey = '';
  }

  private offerStart(p: { x: number; z: number }) {
    if (!this.game.player.vehicle && !this.game.dead && this.open()
      && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'cone-orchestra-start', x: SX, y: 1, z: CZ, r: 4, priority: 4,
        label: `Start the Cone Orchestra - 3 min set, ${PAY.petty} per hit, ${PAY.gig} for a combo of 8`,
        act: () => this.start(),
      });
    }
  }

  private offerTarget(p: { x: number; z: number }) {
    const c = this.cones[this.target];
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'cone-orchestra-hit', x: c.x, y: 1, z: c.z, r: 3.5, priority: 6,
        label: `Drum cone ${this.target + 1} - hit on the beat!`,
        act: () => this.hitCone(),
      });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.open();

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(this.hits >= 8); }
      else {
        const elapsed = this.game.time - this.startTime;
        const beatIdx = Math.floor(elapsed / BEAT);
        if (beatIdx !== this.lastBeat) {
          this.lastBeat = beatIdx;
          if (beatIdx % 2 === 0) this.play('/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg', 0.35);
          if (this.game.time > this.targetExpires) this.nextTarget();
        }
        if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) { this.flashIdx = -1; this.lastColorKey = ''; } }
        const c = this.cones[this.target];
        this.ring.set(c.x, 0.05, c.z, 1.8 + Math.sin(this.game.time * 6) * 0.15);
        this.ring.setVisible(true);
        this.refreshConeColors();
        this.blip.x = c.x; this.blip.z = c.z; this.blip.color = '#35e0ff';
        this.game.frameBlips.push(this.blip);
        this.offerTarget(p);
        const secs = Math.ceil(this.timeLeft);
        const shown = Math.min(MAX_PEDS, this.crowdCount);
        for (let i = 0; i < this.crowd.length; i++) {
          const ped = this.crowd[i];
          ped.model.object.visible = i < shown;
          if (i < shown) {
            ped.model.object.position.x = ped.baseX + Math.sin(this.game.time * 3 + ped.phase) * 0.25;
            ped.model.update(dt);
          }
        }
        const hud = `CONE ORCHESTRA - cone ${this.target + 1} - combo ${this.combo} - hits ${this.hits} - crowd ${shown} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        this.setHud(hud);
      }
    } else {
      this.coneBatch.visible = false;
      this.ring.setVisible(false);
      this.refreshConeColors();
      if (open) {
        this.blip.x = SX; this.blip.z = CZ; this.blip.color = '#ff8a2a';
        this.game.frameBlips.push(this.blip);
        this.offerStart(p);
        this.setHud((p.x - SX) ** 2 + (p.z - CZ) ** 2 < 100 ? `CONE ORCHESTRA - 16:00-22:00, on foot - 3 min set, ${PAY.gig} for a combo of 8` : '');
      } else {
        this.setHud((p.x - SX) ** 2 + (p.z - CZ) ** 2 < 100 ? `CONE ORCHESTRA - closed, opens ${OPEN_H}:00` : '');
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      target: this.target, combo: this.combo, hits: this.hits,
      crowd: Math.min(MAX_PEDS, this.crowdCount), crowdBuilt: this.crowdBuilt,
      hasPedestrians: this.hasPedestrians, hasAudio: this.hasAudio,
      timeLeft: Math.round(this.timeLeft), open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.coneBatch?.dispose();
    this.ring?.remove();
    for (const ped of this.crowd) this.group.remove(ped.model.object);
    this.crowd.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).coneOrchestra;
  }
}
