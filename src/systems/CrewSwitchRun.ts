/**
 * S1983 - Crew Switch Run: stand on the flag, flip the turf.
 * Sidewalk at (-317, 390), 11 m off the x=-328 road centre, 15:00-22:00, on foot.
 * The fun is a flag that fights back: stand on a rival flag for 3 s and it flips
 * gold, but the rival crew rushes the flag to crowd and push you off, so you hold,
 * duck (crouch slows the rush) and flip before they pack in. Flip 4 flags in
 * 4 minutes pays PAY.big; a push-off or a rival crowding within 3 m costs 10 s.
 * One start offer (R4); flag holds are hands-free standing, so phones work.
 * Perf: at most 8 crew peds, 1 flag batch (R3), 1 blip, hold check 10 Hz only
 * near a flag, camera > 300 m returns early. Show spot: -328,2,390,16,-317,2,390.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PX = -317, CZ = 390;
const NEAR = 300, OPEN_H = 15, CLOSE_H = 22, DURATION = 240, HOLD = 3, PENALTY = 10;
const TARGET = 4, N_CREW = 8, HOLD_R = 2.4, CROWD_R = 3, PUSH_R = 1.3;
const FLAGS: ReadonlyArray<readonly [number, number]> = [[-317, 382], [-315, 388], [-317, 394], [-315, 400]];
const RIVALS: readonly number[] = [0xff3344, 0x3377ff, 0xc44aff, 0xff8a3d];
const POSTS: ReadonlyArray<readonly [number, number]> = [[-319, 378], [-313, 380], [-319, 386], [-313, 392], [-319, 398], [-313, 402], [-320, 390], [-312, 390]];
const GOLD = 0xffd23f;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _c2 = new THREE.Color();

interface Flag { x: number; z: number; flipped: boolean; prog: number; shown: number; dirty: boolean }
interface Rival { model: CharacterModel; x: number; z: number; px: number; pz: number; cool: number }

export class CrewSwitchRun implements System {
  static anchor = { x: PX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private poles!: InstBatch;
  private cloths!: InstBatch;
  private rings!: InstBatch;
  private stallRing!: InstHandle;
  private blip: Blip = { x: PX, z: CZ, color: '#ff3344', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRing = -1;
  private disposed = false;
  private active = false;
  private flags: Flag[] = [];
  private crew: Rival[] = [];
  private timeLeft = 0;
  private holdAcc = 0;
  private pushCool = 0;
  private crowdCool = 0;
  private runs = 0;
  private best = 0;
  private gangsSeen = false;

  constructor(private game: Game) {
    (game as any).crewSwitchRun = this;
    this.group.name = 'crew-switch-run';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.stallRing = inst.add('ring', { x: PX, y: 0.06, z: CZ, scale: 3.2, color: 0xff3344, owner: this.group });
    this.poles = inst.batch('pole', TARGET, { owner: this.group });
    this.cloths = inst.batch('box', TARGET, { owner: this.group });
    this.rings = inst.batch('ring', TARGET, { owner: this.group, base: new THREE.Matrix4().makeScale(HOLD_R, HOLD_R, HOLD_R) });
    this.poles.count = TARGET; this.cloths.count = TARGET; this.rings.count = TARGET;
    for (const [x, z] of FLAGS) this.flags.push({ x, z, flipped: false, prog: 0, shown: -1, dirty: true });
    this.layoutFlags();
    this.spawnCrew();
    this.load();
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ba;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'turf', name: 'TURF', glyph: 'T', bg: '#8e1430',
        rows: () => [
          { t: 'Crew Switch Run', s: this.active ? `${this.flipped()}/${TARGET} flags - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `15:00-22:00 - 4 flags pay ${PAY.big} dollars` },
          { t: 'Start a switch', s: this.active ? 'Switch live' : `Stand on rival flags - +${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }
  private flipped(): number { let n = 0; for (const f of this.flags) if (f.flipped) n++; return n; }

  private build() {
    props.add(this.group, 'stall', { x: PX, z: CZ, rotY: Math.PI / 2, text: 'TURF FLAGS', color: 0xff3344 });
    props.add(this.group, 'neon', { x: PX - 1, y: 4.2, z: CZ + 1, rotY: Math.PI / 2, text: 'TURF', color: 0xff3344 });
    props.add(this.group, 'lamp', { x: PX + 3, z: CZ - 4 });
    props.add(this.group, 'crates', { x: PX + 4, z: CZ + 5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: PX + 4, z: CZ - 5, rotY: 0.2, color: 0xff3344 });
    props.add(this.group, 'bench', { x: PX + 3, z: CZ + 2, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: PX + 6, z: CZ + 8, rotY: 0.2 });
  }

  private spawnCrew() {
    for (let i = 0; i < N_CREW; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', female, () => 0.21 + i * 0.09));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const [x, z] = POSTS[i];
      m.object.position.set(x, 0, z);
      this.group.add(m.object);
      this.crew.push({ model: m, x, z, px: x, pz: z, cool: 0 });
    }
  }

  private layoutFlags() {
    for (let i = 0; i < this.flags.length; i++) {
      const f = this.flags[i];
      _q.identity();
      _m.compose(_p.set(f.x, 0, f.z), _q, _s.set(0.07, 3.2, 0.07));
      this.poles.setMatrixAt(i, _m);
      _m.compose(_p.set(f.x + 0.85, 2.75, f.z), _q, _s.set(1.7, 0.9, 0.06));
      this.cloths.setMatrixAt(i, _m);
      _m.compose(_p.set(f.x, 0.05, f.z), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      if (f.dirty) {
        const col = f.flipped ? GOLD : f.prog > 0 ? _c.setHex(RIVALS[i]).lerp(_c2.setHex(GOLD), f.prog / HOLD).getHex() : RIVALS[i];
        this.cloths.setColorAt(i, _c.setHex(col));
        this.rings.setColorAt(i, _c.setHex(col));
        f.dirty = false;
      }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p) return;
    if (p.vehicle || this.game.dead) { this.game.hud?.toast('ON FOOT ONLY', 'Park the car - the flags are a foot fight'); return; }
    try { this.gangsSeen = !!this.game.feature('GangTerritories'); } catch { this.gangsSeen = false; }
    this.active = true;
    this.timeLeft = DURATION;
    this.holdAcc = 0; this.pushCool = 0; this.crowdCool = 0;
    for (const f of this.flags) { f.flipped = false; f.prog = 0; f.dirty = true; }
    for (const [i, r] of this.crew.entries()) { const [x, z] = POSTS[i]; r.x = x; r.z = z; r.cool = 0; r.model.object.position.set(x, 0, z); }
    this.layoutFlags();
    this.game.bus.emit('mission', { kind: 'start', id: 'crew-switch-run', text: 'Flip 4 rival flags before the crew packs in' });
    this.game.hud?.toast('SWITCH LIVE', this.gangsSeen ? 'Rival turf is hot - hold a flag for 3 seconds' : 'Hold a rival flag for 3 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const f of this.flags) { f.prog = 0; f.dirty = true; }
    this.layoutFlags();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'crew-switch-run', text: 'Switch failed' });
    this.game.hud?.toast('SWITCH FAILED', 'The crew keeps its turf');
  }

  private finish() {
    this.runs++;
    this.best = Math.max(this.best, TARGET);
    this.save();
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'crew switch run' });
    this.game.bus.emit('crime', { kind: 'crew-switch', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'pass', id: 'crew-switch-run', text: `4 flags flipped - +${PAY.big} dollars` });
    this.game.hud?.toast('TURF FLIPPED', `4 flags - +${PAY.big} dollars`);
    try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(PX, 1, CZ), 22); } catch { /* peds optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
    this.setHud('');
  }

  private flip(f: Flag) {
    f.flipped = true; f.prog = 0; f.dirty = true;
    this.layoutFlags();
    this.game.hud?.toast(`FLAG ${this.flipped()}/${TARGET} FLIPPED`, this.flipped() >= TARGET ? 'Turf is yours' : 'Next flag - the crew is coming');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.6, position: new THREE.Vector3(f.x, 1, f.z) });
    if (this.flipped() >= TARGET) this.finish();
  }

  private penalise(seconds: number, big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - seconds);
    this.game.hud?.toast(big, `-${seconds} seconds - ${small}`);
    if (this.timeLeft <= 0) this.stop();
  }

  private holdCheck() {
    if (!this.active) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    let target: Flag | null = null;
    for (const f of this.flags) if (!f.flipped && Math.hypot(p.position.x - f.x, p.position.z - f.z) < HOLD_R) { target = f; break; }
    if (!target) { for (const f of this.flags) if (!f.flipped && f.prog > 0) { f.prog = 0; f.dirty = true; } return; }
    const step = 0.1 * (p.crouch ? 1.4 : 1);
    target.prog += step;
    const bucket = Math.floor(target.prog * 5);
    if (bucket !== target.shown) { target.shown = bucket; target.dirty = true; }
    if (target.prog >= HOLD) { this.flip(target); return; }
    let nd = 1e9;
    for (const r of this.crew) nd = Math.min(nd, Math.hypot(p.position.x - r.x, p.position.z - r.z));
    if (nd < PUSH_R && this.pushCool <= 0) {
      this.pushCool = 4;
      target.prog = 0; target.dirty = true;
      this.penalise(PENALTY, 'PUSHED OFF', 'the crew shoved you off the flag');
      return;
    }
    if (nd < CROWD_R && this.crowdCool <= 0 && !p.crouch) {
      this.crowdCool = 10;
      target.prog *= 0.5; target.dirty = true;
      this.penalise(PENALTY, 'CROWDED', 'a rival closed within 3 m - duck or move');
    }
  }

  private stepCrew(d: number) {
    const p = this.game.player;
    for (const r of this.crew) {
      r.cool = Math.max(0, r.cool - d);
      let tx = r.px, tz = r.pz, speed = 0;
      if (this.active && p) {
        let target: Flag | null = null;
        for (const f of this.flags) if (!f.flipped && (!target || Math.hypot(p.position.x - f.x, p.position.z - f.z) < Math.hypot(p.position.x - target.x, p.position.z - target.z))) target = f;
        if (target) {
          const nearFlag = Math.hypot(p.position.x - target.x, p.position.z - target.z) < 7;
          tx = nearFlag ? p.position.x : target.x;
          tz = nearFlag ? p.position.z : target.z;
          speed = p.crouch && Math.hypot(p.position.x - r.x, p.position.z - r.z) < 8 ? 2.5 : 4.2;
          if (nearFlag && Math.hypot(tx - r.x, tz - r.z) < 1.1) { tx = r.x + (r.x - p.position.x) * 0.4; tz = r.z + (r.z - p.position.z) * 0.4; speed = 1.2; }
        }
      }
      const dx = tx - r.x, dz = tz - r.z, dist = Math.hypot(dx, dz);
      if (dist > 0.35 && speed > 0) {
        r.x += dx / dist * speed * d; r.z += dz / dist * speed * d;
        r.model.object.rotation.y = Math.atan2(dx, dz);
        r.model.locomote(speed, 0.15);
      } else {
        r.model.object.rotation.y = p && this.active ? Math.atan2(p.position.x - r.x, p.position.z - r.z) : Math.atan2(r.px - r.x, r.pz - r.z);
        r.model.play('idle', 0.25);
      }
      r.model.object.position.set(r.x, 0, r.z);
      r.model.update(d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-crew-switch') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-crew-switch', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    if (!p) return;
    const open = this.open();
    this.blip.color = this.active ? '#ffd23f' : open ? '#ff3344' : '#666666';
    this.blip.x = this.active ? (this.flags.find((f) => !f.flipped)?.x ?? PX) : PX;
    this.blip.z = this.active ? (this.flags.find((f) => !f.flipped)?.z ?? CZ) : CZ;
    this.game.frameBlips.push(this.blip);
    const ringCol = this.active ? GOLD : open ? 0xff3344 : 0x555555;
    if (ringCol !== this.lastRing) { this.lastRing = ringCol; this.stallRing.setColor(ringCol); }
    const distProp = Math.hypot(p.position.x - PX, p.position.z - CZ);

    if (!this.active) {
      if (open && !p.vehicle && !this.game.dead && distProp < 6) {
        (this.game as any).interact?.offer({
          id: 'crew-switch-run-start', x: PX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Crew Switch - flip ${TARGET} flags, finish +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`TURF - hold a rival flag 3s - 4 flags pay ${PAY.big} dollars`);
      } else if (distProp < 10) this.setHud(open ? 'TURF - stand on a rival flag' : 'TURF RUN 15:00-22:00 - flags fly by day only');
      else this.setHud('');
      if (Math.hypot(cam.x - PX, cam.z - CZ) < 120) this.stepCrew(d);
      return;
    }

    this.pushCool = Math.max(0, this.pushCool - d);
    this.crowdCool = Math.max(0, this.crowdCool - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    this.holdAcc += d;
    if (this.holdAcc >= 0.1) {
      this.holdAcc = 0;
      let near = false;
      for (const f of this.flags) if (!f.flipped && Math.hypot(p.position.x - f.x, p.position.z - f.z) < 8) { near = true; break; }
      if (near) this.holdCheck();
      else for (const f of this.flags) if (!f.flipped && f.prog > 0) { f.prog = 0; f.dirty = true; }
    }
    if (this.flags.some((f) => f.dirty)) this.layoutFlags();
    if (Math.hypot(cam.x - PX, cam.z - CZ) < 120) this.stepCrew(d);
    const holding = this.flags.find((f) => !f.flipped && f.prog > 0);
    this.setHud(holding ? `HOLDING ${Math.max(0, HOLD - holding.prog).toFixed(1)}s - ${this.flipped()}/${TARGET} - ${Math.ceil(this.timeLeft)}s left` : `TURF ${this.flipped()}/${TARGET} - stand on a rival flag - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, flipped: this.flipped(), timeLeft: Math.round(Math.max(0, this.timeLeft)), open: this.open(), crew: this.crew.length, runs: this.runs, best: this.best, gangsSeen: this.gangsSeen };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.crew.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.poles.dispose(); this.cloths.dispose(); this.rings.dispose();
    this.stallRing.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).crewSwitchRun;
  }
}
