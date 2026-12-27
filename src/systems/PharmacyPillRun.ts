/**
 * S1074 - Pharmacy Pill Run: steal the stash, shake the medics.
 * RoomPharmacy verified: it sits at (205, -123), not the -205 fallback, so
 * this builds its own merged pill-cabinet kit at (-205, -123). Hours 09:00-19:00,
 * on foot: an interact.offer starts a 4-minute run. 4 pill cabinets in order,
 * hold 1.5 s at each to lift a stash (PAY.petty each, +25% while wanted),
 * finishing pays PAY.big. Each cabinet re-locks for 4 s in every 25 s cycle
 * (a lift mid-lock costs 10 s) and one medic ped patrols the counter -
 * caught within 3 m costs 10 s. One merged kit, at most 4 stash meshes,
 * one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -188, CZ = -106;
const NEAR = 350;
const ROUND_SECONDS = 240;
const COUNT = 4;
const HOLD = 1.5;
const LIFT_RANGE = 3.5;
const RELOCK_EVERY = 25;
const RELOCK_WINDOW = 4;
const NAMES = ['ANTIBIOTIC', 'PAIN RELIEF', 'SEDATIVE', 'COLD-STORE'];

const CABINETS: { x: number; z: number; ry: number }[] = [
  { x: CX - 4.5, z: CZ - 2, ry: 0 },
  { x: CX - 1.5, z: CZ - 2, ry: 0 },
  { x: CX + 1.5, z: CZ - 2, ry: 0 },
  { x: CX + 4.5, z: CZ - 2, ry: 0 },
];
const PATROL: { x: number; z: number }[] = [
  { x: CX - 6, z: CZ + 2 }, { x: CX + 6, z: CZ + 2 },
  { x: CX + 6, z: CZ - 1 }, { x: CX - 6, z: CZ - 1 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class PharmacyPillRun implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#8ff5e4', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private lifted = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private medic: CharacterModel | null = null;
  private medicIdx = 0;
  private medicCooldown = 0;
  private lockPenaltyCooldown = 0;
  private stashMeshes: THREE.Mesh[] = [];
  private stashGeo: THREE.BoxGeometry | null = null;
  private stashMat = mats.unique({ color: 0x8ff5e4, emissive: 0x2fae9e, emissiveIntensity: 1, roughness: 0.35 });
  private kitGeo: THREE.BufferGeometry | null = null;
  private runGeo: THREE.BufferGeometry | null = null;
  private baseY = 0;
  private runs = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-274, -93, 'the coal hatch'], [-274, -175, 'the laundry door'], [-356, -175, 'the ice cellar']], 120, 'pill boxes');
    (game as any).pharmacyPillRun = this;
    this.group.name = 'pharmacy-pill-run';
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.baseY = y; } catch { /* pad fallback */ }
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.baseY + 0.06, z: CZ, scale: 2.4, color: 0x8ff5e4, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0x8ff5e4, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ff5e4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down outside the pharmacy'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'pillrun', name: 'PILL RUN', glyph: 'P', bg: '#145e57',
        rows: () => [
          { t: 'Pharmacy Pill Run', s: this.active ? `Cabinet ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '09:00-19:00, 4 cabinets, finish pays big', c: '#8ff5e4' },
          { t: 'Start the run', s: this.active ? 'Run live' : `Finish pays ${PAY.big} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const runParts: THREE.BufferGeometry[] = [];
    const Y = this.baseY;
    // Static: 5 m counter with a green cross sign. Cabinets + fridge bank are run-only.
    part(parts, new THREE.BoxGeometry(5, 1.05, 1.1), 0x1f7a72, CX, Y + 0.55, CZ + 0.5);
    part(parts, new THREE.BoxGeometry(5, 0.08, 1.2), 0xf6f8f6, CX, Y + 1.12, CZ + 0.5);
    part(parts, new THREE.BoxGeometry(0.18, 2.6, 0.18), 0x145e57, CX, Y + 2.4, CZ + 0.5);
    part(parts, new THREE.BoxGeometry(2.2, 1.4, 0.12), 0xf6f8f6, CX, Y + 3.5, CZ + 0.5);
    part(parts, new THREE.BoxGeometry(0.42, 1.0, 0.06), 0x1fae4d, CX, Y + 3.5, CZ + 0.58);
    part(parts, new THREE.BoxGeometry(1.0, 0.42, 0.06), 0x1fae4d, CX, Y + 3.5, CZ + 0.58);
    for (let i = 0; i < 4; i++) {
      const c = CABINETS[i];
      const cy = Y + 1.1;
      part(runParts, new THREE.BoxGeometry(3.2, 2.2, 0.7), i % 2 ? 0x145e57 : 0x1f7a72, c.x, cy, c.z, c.ry);
      part(runParts, new THREE.BoxGeometry(2.7, 1.9, 0.06), 0xbfe8e0, c.x, cy, c.z + Math.cos(c.ry) * 0.38, c.ry);
      for (let s = 0; s < 3; s++) part(runParts, new THREE.BoxGeometry(2.7, 0.06, 0.5), 0xf6f8f6, c.x, cy - 0.6 + s * 0.6, c.z + Math.cos(c.ry) * 0.28, c.ry);
      for (let b = 0; b < 6; b++) part(runParts, new THREE.CylinderGeometry(0.09, 0.09, 0.3, 6), [0xd99a2b, 0x4a9a52, 0x3a6db0, 0xd86a9a][b % 4], c.x - 1.05 + (b % 3) * 1.05, cy - 0.35 + Math.floor(b / 3) * 0.6, c.z + Math.cos(c.ry) * 0.28, c.ry);
      part(runParts, new THREE.BoxGeometry(3.4, 0.1, 0.9), 0xd99a2b, c.x, cy + 1.15, c.z, c.ry);
    }
    for (let i = 0; i < 4; i++) {
      const z = CZ - 4 + i * 1.2;
      part(runParts, new THREE.BoxGeometry(1.4, 2.1, 1.8), 0xdde8ec, CX - 7, Y + 1.05, z);
      part(runParts, new THREE.BoxGeometry(0.08, 1.7, 1.4), 0xbfe8e0, CX - 6.25, Y + 1.05, z);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.kitGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 }));
      mesh.name = 'pill-counter'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const runGeo = mergeGeometries(runParts, false);
    runParts.forEach((g) => g.dispose());
    if (runGeo) {
      this.runGeo = runGeo;
      const mesh = new THREE.Mesh(runGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 }));
      mesh.name = 'pill-cabinets'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Stash: at most 4 meshes, one shared geometry, one unique material (current only).
    this.stashGeo = new THREE.BoxGeometry(0.55, 0.4, 0.4);
    for (const c of CABINETS) {
      const m = new THREE.Mesh(this.stashGeo, this.stashMat);
      m.name = 'pill-stash'; m.position.set(c.x, Y + 2.6, c.z); m.castShadow = false; m.visible = false;
      this.runGroup.add(m);
      this.stashMeshes.push(m);
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private audio(name: string) { try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5 }); } catch { /* optional */ } }
  private isLocked(i: number): boolean {
    const phase = (this.elapsed + i * 6) % RELOCK_EVERY;
    return phase < RELOCK_WINDOW;
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 14) { this.game.hud.toast('PHARMACY PILL RUN', 'Go to the cabinet row first'); return; }
    if (!this.openHours()) { this.game.hud.toast('PHARMACY CLOSED', 'Open 09:00-19:00'); return; }
    const m = new CharacterModel(MODELS.woman);
    try { m.applyLook(randomLook('worker', true, () => 0.42)); } catch { /* default look */ }
    m.object.position.set(PATROL[0].x, this.baseY, PATROL[0].z);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.runGroup.add(m.object);
    this.medic = m;
    this.medicIdx = 0; this.medicCooldown = 0; this.lockPenaltyCooldown = 0;
    this.index = 0; this.lifted = 0; this.timeLeft = ROUND_SECONDS; this.elapsed = 0;
    this.runGroup.visible = true;
    this.runs++;
    for (let i = 0; i < this.stashMeshes.length; i++) this.stashMeshes[i].visible = i === 0;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'pharmacy-pill-run', text: 'Lift 4 pill stashes in 4 minutes, then get away' });
    this.game.bus.emit('crime', { kind: 'pharmacy-pill-run', heat: 20, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.hud.toast('PHARMACY PILL RUN', `Lift 4 stashes in 4 minutes - finish pays ${PAY.big} dollars - dodge the medic`);
    this.audio('select_001.ogg');
  }

  private lift() {
    if (!this.active) return;
    const c = CABINETS[this.index]; if (!c) return;
    this.lockPenaltyCooldown = Math.max(0, this.lockPenaltyCooldown - 1);
    if (this.isLocked(this.index)) {
      if (this.lockPenaltyCooldown <= 0) {
        this.lockPenaltyCooldown = 5;
        this.timeLeft -= 10;
        this.game.hud.toast(`${NAMES[this.index]} RE-LOCKED!`, 'Lift mid-lock costs 10 seconds - wait for the cabinet');
        this.audio('error_001.ogg');
      }
      return;
    }
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `pill stash ${this.index + 1} lifted` });
    this.game.bus.emit('crime', { kind: 'pill-stash', heat: 15, position: new THREE.Vector3(c.x, 1, c.z) });
    this.stashMeshes[this.index].visible = false;
    this.lifted++;
    this.game.shake = Math.max(this.game.shake, 0.15);
    this.game.hud.toast(wanted ? `STASH LIFTED! +25% WANTED BONUS` : `STASH LIFTED!`, `+${pay} dollars - ${NAMES[this.index]} - ${this.lifted}/${COUNT} stashes`);
    this.audio('success_001.ogg');
    this.index++;
    if (this.index >= COUNT) {
      this.runGroup.visible = false;
      this.ring.setVisible(false); this.beacon.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finishRun(), () => this.endRun(false, 'The getaway failed'));
    } else this.stashMeshes[this.index].visible = true;
  }

  private finishRun() {
    if (this.lifted >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'pharmacy pill run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'pharmacy-pill-run', text: `4 stashes lifted - +${PAY.big} dollars` });
      this.game.hud.toast('PILL RUN COMPLETE!', `All 4 stashes - bonus +${PAY.big} dollars (runs: ${this.runs})`);
      this.audio('success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'pharmacy-pill-run', text: `${this.lifted}/${COUNT} stashes lifted` });
      this.game.hud.toast('PILL RUN OVER', `${this.lifted}/${COUNT} stashes - no big payout`);
    }
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false); this.beacon.setVisible(false);
    for (const s of this.stashMeshes) s.visible = false;
    if (this.medic) { try { this.runGroup.remove(this.medic.object); } catch { /* gone */ } this.medic = null; }
    this.index = 0; this.lifted = 0;
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'pharmacy-pill-run', text: why }); this.game.hud.toast('PILL RUN OVER', why); }
  }

  private updateMedic(dt: number) {
    const m = this.medic; if (!m) return;
    this.medicCooldown = Math.max(0, this.medicCooldown - dt);
    const o = m.object;
    const target = PATROL[(this.medicIdx + 1) % PATROL.length];
    const dx = target.x - o.position.x, dz = target.z - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.5) { this.medicIdx = (this.medicIdx + 1) % PATROL.length; return; }
    o.position.x += (dx / d) * Math.min(d, 2.2 * dt);
    o.position.z += (dz / d) * Math.min(d, 2.2 * dt);
    o.rotation.y = Math.atan2(dx, dz);
    o.position.y = this.baseY;
    try { m.update(dt); } catch { /* not ready */ }
    const p = this.game.player.position;
    if (this.medicCooldown <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
      this.medicCooldown = 12;
      this.timeLeft -= 10;
      this.game.hud.toast('MEDIC CAUGHT YOU!', 'Caught within 3 m - 10 seconds off the clock');
      this.audio('error_001.ogg');
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear && !this.active) { this.setHud(''); return; }
    this.stashMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 4) * 0.35;
    if (!this.active) {
      this.ring.set(CX, this.baseY + 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      this.blip.x = CX; this.blip.z = CZ;
      this.blip.color = this.openHours() ? '#8ff5e4' : '#888888'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'pill-run-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Start the pill run - 4 stashes, finish pays ${PAY.big} dollars` : 'Pharmacy closed - open 09:00-19:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(camNear ? `PHARMACY PILL RUN - 4 stashes, each ${PAY.petty} dollars${this.wantedLevel() > 0 ? ' (+25% while wanted)' : ''}, finish ${PAY.big} dollars - dodge the medic` : '');
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the stash stayed locked down'); return; }
    this.lockPenaltyCooldown = Math.max(0, this.lockPenaltyCooldown - dt);
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 130) this.updateMedic(dt);
    const c = CABINETS[this.index]; if (!c) { this.finishRun(); return; }
    this.blip.x = c.x; this.blip.z = c.z;
    this.blip.color = this.isLocked(this.index) ? '#ff5555' : '#8ff5e4'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(c.x, this.baseY + 0.06, c.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setVisible(true);
    this.beacon.setTRS(c.x, 0, c.z, 1.2, 16, 1.2);
    this.beacon.setVisible(true);
    const stash = this.stashMeshes[this.index];
    if (stash && stash.visible) stash.position.y = this.baseY + 2.6 + Math.sin(this.game.time * 3 + this.index) * 0.08;
    const locked = this.isLocked(this.index);
    const dist = Math.hypot(this.game.player.position.x - c.x, this.game.player.position.z - c.z);
    if (!this.game.dead && !this.game.player.vehicle && dist < LIFT_RANGE) {
      (this.game as any).interact?.offer({
        id: 'pill-run-lift', x: c.x, y: 1.2, z: c.z, r: 3.5, priority: 6, hold: HOLD,
        label: locked ? `${NAMES[this.index]} ${this.index + 1}/${COUNT} - RE-LOCKED, wait${this.lockPenaltyCooldown > 0 ? '' : ' (lift costs 10 s)'}` : `Lift ${NAMES[this.index]} ${this.index + 1}/${COUNT} - hold to work, +${this.wantedLevel() > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}`,
        act: () => this.lift(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${locked ? 'RE-LOCKED' : 'UNLOCKED'} ${NAMES[this.index]} ${this.index + 1}/${COUNT} - ${this.lifted} lifted - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, lifted: this.lifted, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      locked: this.active ? this.isLocked(this.index) : false,
      medic: !!this.medic, open: this.openHours(), runs: this.runs, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.beacon.remove(); } catch { /* already gone */ }
    if (this.medic) { try { this.runGroup.remove(this.medic.object); } catch { /* gone */ } this.medic = null; }
    this.game.gfx.scene.remove(this.group);
    this.kitGeo?.dispose();
    this.runGeo?.dispose();
    this.stashGeo?.dispose();
    this.stashMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pharmacyPillRun;
  }
}
