import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 44, CZ = -436;
const NEAR = 300;
const DURATION = 240;
const REFIT_EVERY = 25;
const SLAM_RADIUS = 3.4;
const MIN_SPEED = 6;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

// 8 street-furniture spots around the hub. Signs.ts holds neon shopfronts, not
// street furniture, so these local posts stand in (fallback to (44, -436)).
const SPOTS: { x: number; z: number }[] = [
  { x: 44, z: -436 }, { x: 72, z: -454 }, { x: 22, z: -458 }, { x: 29, z: -397 },
  { x: 61, z: -398 }, { x: 44, z: -475 }, { x: 15, z: -427 }, { x: 70, z: -424 },
];
const TARGET_IDX = [1, 3, 5, 2]; // never the post you start at: a car needs a run-up

interface Target { spot: number; x: number; z: number; slammed: boolean; refitted: boolean; }

export class SignpostSlam implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private poles: InstBatch;
  private boards: InstBatch;
  private targetRing: ReturnType<typeof inst.add> | null = null;
  private hubRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private active = false;
  private targets: Target[] = [];
  private next = 0;
  private timeLeft = 0;
  private lastSlamT = 0;
  private elapsed = 0;
  private refitAcc = 0;
  private slamCooldown = 0;
  private crew: CharacterModel | null = null;
  private crewX = CX; private crewZ = CZ + 6;
  private crewMoving = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).signpostSlam = this;
    this.group.name = 'signpost-slam';
    this.game.gfx.scene.add(this.group);
    this.poles = inst.batch('pole', SPOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 3.2, 0.12), color: 0x9aa3ad });
    this.boards = inst.batch('box', SPOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 0.65, 0.09), color: 0xffd23f });
    for (let i = 0; i < SPOTS.length; i++) this.setPost(i, false);
    // Posts stand in driving lanes, so they exist only while a run is on.
    this.poles.visible = false; this.boards.visible = false;
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5544, owner: this.group, visible: false });
    this.hubRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-signpost-slam') ?? '{}').best) || 0; } catch { /* first run */ }
    // impact is vehicle-vs-vehicle only, so this is a backup: the distance check in update() is primary.
    this.game.bus.on('impact', (e) => { if (!this.disposed && this.active) this.trySlamFromImpact(e); });
  }

  busy() { return this.active; }

  private setPost(i: number, down: boolean) {
    const s = SPOTS[i];
    if (!down) {
      _m.makeTranslation(s.x, 0, s.z);
      this.poles.setMatrixAt(i, _m);
      _m.makeTranslation(s.x, 2.85, s.z);
      this.boards.setMatrixAt(i, _m);
    } else {
      _e.set(0, 0, Math.PI / 2); _q.setFromEuler(_e); _p.set(s.x, 0.14, s.z); _s.set(1, 1, 1);
      _m.compose(_p, _q, _s);
      this.poles.setMatrixAt(i, _m);
      _m.makeTranslation(s.x + 1.55, 0.2, s.z);
      this.boards.setMatrixAt(i, _m);
    }
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 21; }

  private start() {
    if (this.active || this.disposed) return;
    this.targets = TARGET_IDX.map((spot) => ({ spot, x: SPOTS[spot].x, z: SPOTS[spot].z, slammed: false, refitted: false }));
    this.poles.visible = true; this.boards.visible = true;
    for (let i = 0; i < SPOTS.length; i++) this.setPost(i, false);
    this.next = 0; this.timeLeft = DURATION; this.elapsed = 0; this.lastSlamT = 0;
    this.refitAcc = 0; this.slamCooldown = 0;
    this.active = true;
    this.crewX = CX; this.crewZ = CZ + 6;
    this.spawnCrew();
    this.targetRing?.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'signpost-slam', text: 'Slam 4 signposts' });
    this.game.bus.emit('crime', { kind: 'signpost-slam', heat: 30, position: this.game.player.position.clone() });
    this.game.hud.toast('SIGNPOST SLAM', 'Drive into the red post - 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.setHud('SIGNPOST SLAM 0/4 - drive into the red post');
  }

  private spawnCrew() {
    if (this.crew) return;
    this.crew = new CharacterModel(MODELS.man);
    this.crew.applyLook(randomLook('worker', false, () => 0.3));
    this.crew.object.position.set(this.crewX, 0, this.crewZ);
    this.crew.object.visible = true;
    this.crew.whenReady.then(() => { if (!this.disposed && this.crew) this.crew!.play('idle', 0); }).catch(() => {});
    this.group.add(this.crew.object);
  }

  private removeCrew() {
    if (!this.crew) return;
    this.group.remove(this.crew.object);
    this.crew = null;
  }

  private finish(ok: boolean) {
    const slammed = this.targets.filter((t) => t.slammed).length;
    this.active = false;
    this.targetRing?.setVisible(false);
    this.poles.visible = false; this.boards.visible = false;
    this.removeCrew();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'signpost slam rampage' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'signpost-slam' });
      this.game.hud.toast('STREETS FLAT!', `${PAY.big} dollars - all 4 signposts down`);
      if (slammed > this.best) { this.best = slammed; try { localStorage.setItem('havocbay-signpost-slam', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'signpost-slam' });
      this.game.hud.toast('REPAIR CREW WON', `Slammed ${slammed} of 4 - the posts stand again`);
    }
    this.setHud('');
  }

  private trySlamFromImpact(e: { vehicle: { position: THREE.Vector3 }; force: number; point: THREE.Vector3 }) {
    const veh = this.game.player.vehicle;
    if (!veh || e.vehicle !== veh || e.force < 200) return;
    const t = this.targets[this.next];
    if (!t || t.slammed) return;
    const dx = e.point.x - t.x, dz = e.point.z - t.z;
    if (dx * dx + dz * dz < SLAM_RADIUS * SLAM_RADIUS) this.slamCurrent();
  }

  private slamCurrent() {
    const t = this.targets[this.next];
    if (!t || t.slammed) return;
    t.slammed = true;
    this.setPost(t.spot, true);
    const dtSlam = this.elapsed - this.lastSlamT;
    this.lastSlamT = this.elapsed;
    let pay: number = PAY.petty;
    const fast = dtSlam < 40;
    if (fast) pay *= 2;
    const wanted = this.game.wanted.level > 0;
    if (wanted) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'signpost slammed' });
    this.game.bus.emit('crime', { kind: 'signpost-slam', heat: 20, position: this.game.player.position.clone() });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(t.x, 1, t.z) });
    this.slamCooldown = 0.8;
    this.game.hud.toast('SLAMMED!', `+${pay} dollars${fast ? ' - under 40s, double' : ''}${wanted ? ' - wanted bonus' : ''}`);
    this.next++;
    if (this.next >= this.targets.length) { this.finish(true); return; }
    const nt = this.targets[this.next];
    this.targetRing?.set(nt.x, 0.06, nt.z, 3);
    this.targetRing?.setColor(0xff5544);
    this.setHud(`SIGNPOST SLAM ${this.next}/4 - next post ${Math.round(this.timeLeft)}s left`);
  }

  private refitTick() {
    // 1 Hz: every 25 s the crew re-fits the next unslammed post; that costs the player 10 s.
    const t = this.targets.find((x) => !x.slammed && !x.refitted);
    if (!t) return;
    t.refitted = true;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('REPAIRED!', 'The crew re-fitted a post - minus 10 seconds');
    if (this.next < this.targets.length && this.targets[this.next] === t) this.targetRing?.setColor(0xff8833);
  }

  private moveCrew(dt: number) {
    if (!this.crew || !this.active) return;
    const goal = this.targets.find((x) => !x.slammed && !x.refitted) ?? this.targets[this.next];
    const gx = goal ? goal.x : CX, gz = goal ? goal.z : CZ;
    const dx = gx - this.crewX, dz = gz - this.crewZ;
    const d = Math.hypot(dx, dz);
    if (d > 1.2) {
      const step = Math.min(d - 1.2, 2.4 * dt);
      this.crewX += (dx / d) * step; this.crewZ += (dz / d) * step;
      this.crew.object.position.set(this.crewX, 0, this.crewZ);
      this.crew.object.rotation.y = Math.atan2(dx, dz);
      if (!this.crewMoving) { this.crewMoving = true; this.crew.play('walk', 0.15); }
    } else if (this.crewMoving) {
      this.crewMoving = false; this.crew.play('idle', 0.15);
    }
    this.crew.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    if (!this.active && this.inHours() && !this.game.dead && this.game.player.vehicle && this.game.player.vehicle.speed >= 0) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'signpost-slam-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label: `Start Signpost Slam - 4 posts, ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
      }
    }
    if (!this.active) {
      if (this.hud && this.lastHud) this.setHud('');
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.slamCooldown > 0) this.slamCooldown -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.refitAcc += dt;
    if (this.refitAcc >= 1) { // 1 Hz logic, refit cadence inside
      this.refitAcc = 0;
      this.refitTimer = (this.refitTimer ?? REFIT_EVERY) - 1;
      if (this.refitTimer <= 0) { this.refitTimer = REFIT_EVERY; this.refitTick(); }
    }
    // Distance check: impact events only fire vehicle-vs-vehicle, so driving
    // into a post is caught here (player in a vehicle, moving, on the current target).
    const veh = this.game.player.vehicle;
    const t = this.targets[this.next];
    if (veh && t && this.slamCooldown <= 0 && Math.abs(veh.speed) >= MIN_SPEED) {
      const px = veh.position.x - t.x, pz = veh.position.z - t.z;
      if (px * px + pz * pz < SLAM_RADIUS * SLAM_RADIUS) this.slamCurrent();
    }
    if (this.active && t && !t.slammed) {
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = t.refitted ? '#ff8833' : '#ff5544';
      this.game.frameBlips.push(this.blip);
      const pulse = 3 + Math.sin(this.elapsed * 5) * 0.35;
      this.targetRing?.set(t.x, 0.06, t.z, pulse);
    }
    this.moveCrew(dt);
    const left = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`SIGNPOST SLAM ${this.next}/4  -  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left - hit the red post at ${Math.round(MIN_SPEED * 3.6)} km/h or more`);
  }

  private refitTimer: number | undefined;

  debug() { return { active: this.active, visible: this.group.visible, slammed: this.active ? this.next : 0, timeLeft: Math.max(0, Math.round(this.timeLeft)) }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCrew();
    this.targetRing?.remove(); this.hubRing?.remove();
    this.poles.dispose(); this.boards.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).signpostSlam;
  }
}
