/**
 * S924 — Lighthouse Lens Heist. At the point lighthouse (-369, 369),
 * 18:00-24:00, start a 4-minute climb: work 1.5 s at each of 4 gallery
 * mounts in order (PAY.petty each, blipped), and stripping the last one
 * pays PAY.score and blacks out the beam for 5 real minutes. After the
 * second mount a coast-guard boat (plus a shore police car) sweeps the
 * rock; being spotted within 4 m costs 10 s.
 * Perf: one merged tower, one beam cone, one boat, one ped, one ring, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -369, CZ = 369;
const OPEN_H = 18, CLOSE_H = 24;
const HEIST_TIME = 240, HOLD = 1.5, BLACKOUT_S = 300, FAR = 400;
const STAGES: { angle: number; y: number; label: string }[] = [
  { angle: 0.4, y: 5, label: 'Lower Gallery' },
  { angle: 1.9, y: 11, label: 'Mid Gallery' },
  { angle: 3.4, y: 17, label: 'Upper Gallery' },
  { angle: 4.9, y: 23, label: 'Lantern Gallery' },
];
const STAGE_R = 7.5;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class LighthouseLensHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private beamPivot = new THREE.Group();
  private cone!: THREE.Mesh;
  private coneMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private lens!: THREE.Mesh;
  private mounts: THREE.Mesh[] = [];
  private boat!: THREE.Group;
  private ped: CharacterModel | null = null;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 2;
  private boatY = 0.3;
  private active = false;
  private stage = 0;
  private timeLeft = HEIST_TIME;
  private beamAngle = 0;
  private blackoutEnd = -1e9;
  private boatOn = false;
  private boatAngle = 0;
  private spotCd = 0;
  private car: Vehicle | null = null;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).lighthouseLensHeist = this;
    this.group.name = 'lighthouse-lens-heist';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* deck fallback */ }
    this.boatY = Math.max(0.2, Math.min(this.gy, 0.6));
    this.buildTower();
    this.buildBeam();
    this.buildBoat();
    this.buildPed();
    this.ring = inst.add('ring', { x: CX + STAGE_R, y: this.gy + 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, stage: this.stage, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      dark: this.game.time < this.blackoutEnd, boat: this.boatOn, wins: this.wins,
      hours: this.open() ? 'open' : 'closed', x: CX, z: CZ,
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private dark(): boolean { return this.game.time < this.blackoutEnd; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 3, CZ) });
  }

  private buildTower() {
    const gy = this.gy, p: THREE.BufferGeometry[] = [];
    part(p, new THREE.CylinderGeometry(9, 10.5, 1.2, 20), 0x6a6f76, CX, gy + 0.6, CZ); // rock deck
    part(p, new THREE.CylinderGeometry(4.6, 5.4, 1, 20), 0x8a9098, CX, gy + 1.5, CZ);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      part(p, new THREE.BoxGeometry(0.3, 1, 0.3), 0x39424a, CX + Math.cos(a) * 8.6, gy + 1.4, CZ + Math.sin(a) * 8.6);
    }
    const tower = new THREE.CylinderGeometry(2.1, 3.4, 24, 14); tower.translate(CX, gy + 13, CZ);
    p.push(tint(flat(tower), 0xe8e2d2));
    for (const y of [6, 12, 18]) { // red bands
      const b = new THREE.CylinderGeometry(2.75, 2.85, 1.1, 14); b.translate(CX, gy + y, CZ);
      p.push(tint(flat(b), 0xc23b2a));
    }
    for (const s of STAGES) { // gallery deck + railing + spiral stair flight
      const x = CX + Math.cos(s.angle) * 3.4, z = CZ + Math.sin(s.angle) * 3.4, y = gy + s.y;
      const deck = new THREE.CylinderGeometry(4.1, 4.1, 0.35, 16); deck.translate(x, y, z);
      p.push(tint(flat(deck), 0x39424a));
      const rail = new THREE.TorusGeometry(3.9, 0.09, 6, 22); rail.rotateX(Math.PI / 2); rail.translate(x, y + 1, z);
      p.push(tint(flat(rail), 0xd8641e));
      for (let k = 0; k < 8; k++) {
        const a = s.angle + (k / 8) * Math.PI * 2;
        part(p, new THREE.BoxGeometry(0.16, 1, 0.16), 0x39424a, x + Math.cos(a) * 3.9, y + 0.5, z + Math.sin(a) * 3.9);
      }
      const st = new THREE.BoxGeometry(1.4, 0.18, 3.4); st.rotateY(s.angle);
      st.translate(CX + Math.cos(s.angle) * 3.4, y - 2.6, CZ + Math.sin(s.angle) * 3.4);
      p.push(tint(flat(st), 0x8a6a42));
      const st2 = new THREE.BoxGeometry(1.4, 0.18, 3.4); st2.rotateY(s.angle + Math.PI / 2);
      st2.translate(CX + Math.cos(s.angle) * 3.4, y - 5.1, CZ + Math.sin(s.angle) * 3.4);
      p.push(tint(flat(st2), 0x8a6a42));
    }
    part(p, new THREE.CylinderGeometry(2.6, 2.6, 1.2, 14), 0x2a4a72, CX, gy + 25.6, CZ); // lantern room
    part(p, new THREE.ConeGeometry(3.1, 2.2, 14), 0xc23b2a, CX, gy + 27.2, CZ);           // roof
    part(p, new THREE.BoxGeometry(1.6, 2.6, 0.4), 0x5a4632, CX, gy + 2.6, CZ + 3.2);        // door
    for (const a of [1.2, 3.8]) {
      part(p, new THREE.BoxGeometry(0.7, 1.1, 0.2), 0xffe9a0, CX + Math.cos(a) * 2.6, gy + 10, CZ + Math.sin(a) * 2.6, a);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'lighthouse-tower';
      this.group.add(mesh);
    }
    // Lens + one mount per gallery (separate so each can be stripped).
    this.lampMat = mats.unique({ color: 0xfff2b0, emissive: 0xffd98a, emissiveIntensity: 2.2, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.75, 14, 10), this.lampMat);
    lamp.name = 'lighthouse-lamp'; lamp.castShadow = false;
    this.beamPivot.position.set(CX, gy + 25.6, CZ);
    this.beamPivot.add(lamp);
    this.lens = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.5, 14), mats.std({ color: 0xbfe8ff, roughness: 0.15, metalness: 0.6, emissive: 0x88ccff, emissiveIntensity: 0.6 }));
    this.lens.rotation.z = Math.PI / 2; this.lens.position.set(CX + 1.1, gy + 25.6, CZ);
    this.lens.castShadow = false;
    this.beamPivot.add(this.lens);
    this.group.add(this.beamPivot);
    for (const s of STAGES) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 0.5), mats.std({ color: 0xd8641e, roughness: 0.5, metalness: 0.5 }));
      m.position.set(CX + Math.cos(s.angle) * 4.3, gy + s.y + 0.5, CZ + Math.sin(s.angle) * 4.3);
      m.rotation.y = -s.angle;
      m.castShadow = false;
      this.group.add(m);
      this.mounts.push(m);
    }
  }

  private buildBeam() {
    const geo = new THREE.ConeGeometry(5, 80, 14, 1, true);
    geo.translate(0, -40, 0); geo.rotateX(-Math.PI / 2);
    this.coneMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.cone = new THREE.Mesh(geo, this.coneMat);
    this.cone.name = 'lighthouse-beam'; this.cone.castShadow = false; this.cone.frustumCulled = false;
    this.beamPivot.add(this.cone);
  }

  private buildBoat() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(3, 1.6, 7), 0x2a4a72, 0, 0.8, 0);
    part(p, new THREE.BoxGeometry(3.2, 0.4, 7.2), 0xd8641e, 0, 1.7, 0);
    part(p, new THREE.BoxGeometry(2.4, 1.6, 3.2), 0xe8dfc8, 0, 2.7, -0.6);
    part(p, new THREE.BoxGeometry(1, 1.2, 1), 0xc23b2a, 0, 2.4, 3.2);
    part(p, new THREE.CylinderGeometry(0.1, 0.1, 4.4, 6), 0x39424a, 0, 4.4, 1.2);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    this.boat = new THREE.Group();
    this.boat.name = 'coast-guard-boat';
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false;
      this.boat.add(mesh);
    }
    this.boat.visible = false;
    this.group.add(this.boat);
  }

  private buildPed() {
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.3));
      ped.object.position.set(CX + 6, this.gy, CZ + 4);
      ped.object.rotation.y = Math.atan2(CX - (CX + 6), CZ - (CZ + 4));
      ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
      this.group.add(ped.object);
      this.ped = ped;
    } catch { /* keeper optional */ }
  }

  private stagePos(i: number) {
    const s = STAGES[i];
    return { x: CX + Math.cos(s.angle) * STAGE_R, z: CZ + Math.sin(s.angle) * STAGE_R, y: this.gy + s.y };
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('LIGHTHOUSE CLOSED', `The climb runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.stage = 0; this.timeLeft = HEIST_TIME;
    this.boatOn = false; this.spotCd = 0;
    this.mounts.forEach((m) => { m.visible = true; });
    if (this.lens) this.lens.visible = true;
    this.removeGuardCar();
    g.bus.emit('mission', { kind: 'start', id: 'lighthouse-lens-heist', text: 'Climb 4 galleries and strip the lens' });
    g.bus.emit('toast', { big: 'CLIMB STARTED!', small: `4 galleries, 4 minutes - hold at each mount` });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private spawnGuard() {
    if (this.boatOn) return;
    this.boatOn = true; this.boatAngle = Math.random() * Math.PI * 2; this.spotCd = 2;
    if (this.boat) this.boat.visible = true;
    if ('police' in VEHICLE_SPECS) {
      try {
        this.car = this.game.spawnVehicle('police', new THREE.Vector3(CX + 14, this.gy + 0.9, CZ + 14), -Math.PI / 4, 0x2a4a72);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.game.hud.toast('COAST GUARD!', 'A patrol boat is sweeping the rock - keep 4 m clear');
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private removeGuardCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private workStage() {
    const g = this.game;
    if (!this.active || this.stage >= STAGES.length) return;
    const i = this.stage;
    g.bus.emit('cash', { amount: PAY.petty, reason: 'lens mount unscrewed' });
    g.wanted?.addHeat(25);
    if (this.mounts[i]) this.mounts[i].visible = false;
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.45);
    this.stage++;
    if (this.stage === 2) this.spawnGuard();
    if (this.stage >= STAGES.length) { this.finish(true); return; }
    const s = STAGES[this.stage];
    g.bus.emit('toast', { big: `MOUNT ${i + 1} STRIPPED!`, small: `+${PAY.petty} dollars - next: ${s.label}` });
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active && !ok) return;
    this.active = false;
    this.boatOn = false; this.spotCd = 0;
    if (this.boat) this.boat.visible = false;
    this.removeGuardCar();
    this.setHud('');
    if (ok) {
      this.wins++;
      this.blackoutEnd = g.time + BLACKOUT_S;
      if (this.lens) this.lens.visible = false;
      g.bus.emit('cash', { amount: PAY.score, reason: 'lighthouse lens heist' });
      g.wanted?.addHeat(150);
      g.bus.emit('mission', { kind: 'pass', id: 'lighthouse-lens-heist', text: 'Lens stripped - beam dark' });
      g.bus.emit('toast', { big: 'BEAM BLACKED OUT!', small: `Lens stripped +${PAY.score} dollars - coast dark 5 minutes` });
      g.shake += 0.04;
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.mounts.forEach((m) => { m.visible = true; });
      if (this.lens) this.lens.visible = true;
      g.bus.emit('mission', { kind: 'fail', id: 'lighthouse-lens-heist' });
      g.bus.emit('toast', { big: 'CLIMB FAILED', small: 'The lens stays lit - try again at night' });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > FAR;
    if (camFar && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    // Beam sweep (idle too, so the tower reads as a lighthouse all night).
    this.beamAngle += dt * 0.35;
    this.beamPivot.rotation.y = this.beamAngle;
    const isDark = this.dark();
    if (!isDark && !this.active) { if (this.lens) this.lens.visible = true; this.mounts.forEach((m) => { m.visible = true; }); }
    this.lampMat.emissiveIntensity = isDark ? 0.05 : 1.6 + this.game.gfx.night * 1.2;
    this.coneMat.opacity = isDark ? 0 : 0.08 + this.game.gfx.night * 0.12;
    if (this.ped && Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.ped.update(dt);
    if (!this.active) {
      this.ring?.setVisible(false);
      if (isDark) { this.setHud(`LENS STRIPPED - beam dark for ${Math.max(0, Math.ceil(this.blackoutEnd - this.game.time))} s`); return; }
      if (!this.open()) {
        this.setHud(`LIGHTHOUSE LENS HEIST - climbs run ${OPEN_H}:00-${CLOSE_H}:00`);
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
        return;
      }
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'lighthouse-lens-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: `Strip the lighthouse lens - 4 galleries, +${PAY.score} dollars`,
          act: () => this.start(),
        });
        this.setHud(`LENS HEIST - 4 galleries, each +${PAY.petty} dollars, finish +${PAY.score} dollars`);
      } else {
        this.setHud('');
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      }
      return;
    }
    // Active climb.
    const g = this.game, p = g.player;
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const s = this.stagePos(this.stage);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ff8c1a';
    g.frameBlips.push(this.blip);
    if (this.ring) {
      this.ring.set(s.x, this.gy + 0.15, s.z, 3 + Math.sin(g.time * 4) * 0.3);
      this.ring.setColor(0xff8c1a);
      this.ring.setVisible(true);
    }
    if (!p.vehicle && Math.hypot(p.position.x - s.x, p.position.z - s.z) < 5) {
      (g as any).interact?.offer({
        id: 'lighthouse-lens-work', x: s.x, y: this.gy + 1, z: s.z, r: 5, priority: 5, hold: HOLD,
        label: `Unscrew ${STAGES[this.stage].label} mount ${this.stage + 1}/4 - hold, +${PAY.petty} dollars`,
        act: () => this.workStage(),
      });
    }
    // Coast-guard sweep after the second mount.
    if (this.boatOn && this.boat) {
      this.spotCd = Math.max(0, this.spotCd - dt);
      this.boatAngle += dt * 0.35;
      const bx = CX + Math.cos(this.boatAngle) * 9, bz = CZ + Math.sin(this.boatAngle) * 9;
      this.boat.position.set(bx, this.boatY, bz);
      this.boat.rotation.y = -this.boatAngle;
      if (this.spotCd <= 0 && Math.hypot(p.position.x - bx, p.position.z - bz) < 4) {
        this.spotCd = 8; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.boatAngle += Math.PI * 0.6;
        g.wanted?.addHeat(40);
        g.shake += 0.05;
        g.bus.emit('toast', { big: 'SPOTTED!', small: 'Coast guard lit you up - 10 seconds lost' });
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    this.setHud(`LENS HEIST ${mins}:${String(secs).padStart(2, '0')} - GALLERY ${this.stage + 1}/4 ${STAGES[this.stage].label} - ${Math.round(Math.hypot(p.position.x - s.x, p.position.z - s.z))} m away${this.boatOn ? ' - GUARD BOAT SWEEPING' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.ped?.object.parent) this.ped.object.parent.remove(this.ped.object);
    this.ped = null;
    this.removeGuardCar();
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.lampMat?.dispose();
    this.coneMat?.dispose();
    delete (this.game as any).lighthouseLensHeist;
  }
}
