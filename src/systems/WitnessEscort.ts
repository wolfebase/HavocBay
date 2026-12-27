import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const START_X = 316, START_Z = -192; // start ring / offer on the pavement of street x = 328; the safehouse at HOME stays
const HOME_X = 315, HOME_Z = -116;
const NEAR = 350;
const ESCORT_S = 240;
const KEEP_GOAL = 60;
const KEEP_R = 6;
const GRAB_R = 3;
const LUNGE_EVERY = 30;
const WITNESS_SPEED = 2.4;
const GRABBER_SPEED = 3.1;

export class WitnessEscort implements System {
  static anchor = { x: START_X, z: START_Z, r: 90 };
  private game: Game;
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private startRing: InstHandle | null = null;
  private homeRing: InstHandle | null = null;
  private homeBeam: InstHandle | null = null;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#3cdc5a', size: 9 };
  private witness: CharacterModel | null = null;
  private grabber: CharacterModel | null = null;
  private active = false;
  private timeLeft = 0;
  private kept = 0;
  private pettyAcc = 0;
  private wantedBonus = 1;
  private lungeT = LUNGE_EVERY;
  private grabState: 'stalk' | 'lunge' | 'retreat' = 'stalk';
  private lungeTime = 0;
  private lungePenalised = false;
  private arrived = false;
  private tickAcc = 0;
  private animWit = '';
  private animGrab = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).witnessEscort = this;
    this.group.name = 'witness-escort';
    game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 4, color: 0x3cdc5a, owner: this.group });
    this.homeBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 1.2, sy: 26, sz: 1.2, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'WITNESS LOST', 'You went down on the walk'); });
  }

  busy(): boolean { return this.active; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private wantedLevel(): number {
    try { const w = this.game.wanted as unknown as { level?: number } | undefined; return typeof w?.level === 'number' ? w.level : 0; } catch { return 0; }
  }

  private addHeat(h: number) {
    try { (this.game.wanted as unknown as { addHeat?: (n: number) => void } | undefined)?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    const hy = this.groundY(HOME_X, HOME_Z);
    push(7, 4.2, 9, HOME_X, hy + 2.1, HOME_Z);
    push(7.8, 0.7, 9.8, HOME_X, hy + 4.55, HOME_Z);
    push(0.3, 3, 2.2, HOME_X + 3.55, hy + 1.5, HOME_Z);
    push(0.25, 1.2, 1.6, HOME_X + 3.55, hy + 2.6, HOME_Z - 2.4);
    push(0.25, 1.2, 1.6, HOME_X + 3.55, hy + 2.6, HOME_Z + 2.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a5a6a, roughness: 0.85 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    const sy = this.groundY(START_X, START_Z);
    const postGeo = new THREE.CylinderGeometry(0.09, 0.09, 2.6, 8).toNonIndexed();
    postGeo.translate(START_X + 2.4, sy + 1.3, START_Z + 2.4);
    const post = new THREE.Mesh(postGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.5 }));
    post.castShadow = false;
    post.matrixAutoUpdate = false;
    post.updateMatrix();
    this.group.add(post);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setAnim(m: CharacterModel | null, key: string, field: string) {
    if (!m) return;
    const cur = field === 'wit' ? this.animWit : this.animGrab;
    if (cur === key) return;
    if (field === 'wit') this.animWit = key; else this.animGrab = key;
    try { (m.play as (k: string, fade?: number) => void)(key, 0.15); } catch { /* clip not loaded yet */ }
  }

  private moveToward(m: CharacterModel | null, tx: number, tz: number, speed: number, dt: number): boolean {
    if (!m) return false;
    const p = m.object.position;
    const dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.35) return false;
    const step = Math.min(d, speed * dt);
    p.x += (dx / d) * step;
    p.z += (dz / d) * step;
    p.y = this.groundY(p.x, p.z);
    m.object.rotation.y = Math.atan2(dx, dz);
    return true;
  }

  private spawnPed(kind: 'woman' | 'man', female: boolean, x: number, z: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[kind] ?? MODELS.woman);
      m.applyLook(randomLook(female ? 'casual' : 'gang', female, () => Math.random()));
      m.object.position.set(x, this.groundY(x, z), z);
      this.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) this.setAnim(m, 'idle', female ? 'wit' : 'grab'); }).catch(() => {});
      return m;
    } catch { return null; }
  }

  private start() {
    if (this.active || this.disposed) return;
    this.witness = this.spawnPed('woman', true, START_X + 1.5, START_Z + 1);
    this.grabber = this.spawnPed('man', false, START_X - 18, START_Z - 14);
    if (!this.witness || !this.grabber) { this.cleanPeds(); return; }
    this.active = true;
    this.timeLeft = ESCORT_S;
    this.kept = 0;
    this.pettyAcc = 0;
    this.wantedBonus = this.wantedLevel() > 0 ? 1.25 : 1;
    this.lungeT = LUNGE_EVERY;
    this.grabState = 'stalk';
    this.lungeTime = 0;
    this.lungePenalised = false;
    this.arrived = false;
    this.tickAcc = 0;
    this.animWit = '';
    this.animGrab = '';
    this.addHeat(30);
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-escort', text: 'Escort the witness to the safehouse' });
    this.game.hud.toast('WITNESS ESCORT', `Walk her to the green safehouse - ${ESCORT_S}s - wanted ${this.wantedBonus > 1 ? '+25%' : 'no bonus'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(START_X, 1, START_Z) }); } catch { /* sound optional */ }
  }

  private cleanPeds() {
    if (this.witness) { this.group.remove(this.witness.object); this.witness = null; }
    if (this.grabber) { this.group.remove(this.grabber.object); this.grabber = null; }
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanPeds();
    this.setHud('');
    this.game.hud.toast(big, small);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'witness-escort' });
  }

  private pay(amount: number, reason: string) {
    this.game.bus.emit('cash', { amount: Math.round(amount), reason });
  }

  private onSecond() {
    if (!this.witness || !this.grabber) return;
    const p = this.game.player.position;
    const wp = this.witness.object.position;
    const gp = this.grabber.object.position;
    const dWit = Math.hypot(p.x - wp.x, p.z - wp.z);
    if (dWit <= KEEP_R) {
      this.kept += 1;
      this.pettyAcc += 1;
      if (this.pettyAcc >= 15) {
        this.pettyAcc = 0;
        this.pay(PAY.petty * this.wantedBonus, 'witness escort kept');
        this.game.hud.toast('KEEPING CLOSE', `+${Math.round(PAY.petty * this.wantedBonus)} dollars`);
      }
    }
    if (this.grabState === 'lunge' && !this.lungePenalised && Math.hypot(p.x - gp.x, p.z - gp.z) < GRAB_R) {
      this.lungePenalised = true;
      this.timeLeft -= 10;
      this.game.hud.toast('GRABBER ON YOU', '-10 seconds - stay clear of him');
      this.grabState = 'retreat';
    }
    if (!this.arrived && Math.hypot(wp.x - HOME_X, wp.z - HOME_Z) < 2.5) {
      this.arrived = true;
      this.game.hud.toast('SAFEHOUSE REACHED', `Stay within ${KEEP_R} m until ${KEEP_GOAL}s kept`);
    }
  }

  private updateActive(dt: number) {
    if (!this.witness || !this.grabber) { this.active = false; return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'ESCORT FAILED', 'Out of time - the witness slipped away'); return; }
    const p = this.game.player.position;
    const wp = this.witness.object.position;
    const gp = this.grabber.object.position;
    const dWit = Math.hypot(p.x - wp.x, p.z - wp.z);
    if (!this.arrived) {
      if (dWit <= KEEP_R && this.moveToward(this.witness, HOME_X, HOME_Z, WITNESS_SPEED, dt)) this.setAnim(this.witness, 'walk', 'wit');
      else this.setAnim(this.witness, 'idle', 'wit');
    } else {
      this.setAnim(this.witness, 'idle', 'wit');
    }
    this.lungeT -= dt;
    if (this.grabState === 'stalk') {
      if (this.lungeT <= 0) {
        this.grabState = 'lunge';
        this.lungeTime = 0;
        this.lungePenalised = false;
        this.game.hud.toast('GRABBER LUNGING', 'Keep 3 m clear of him');
      } else {
        const sx = wp.x - 15, sz = wp.z - 15;
        if (this.moveToward(this.grabber, sx, sz, 1.2, dt)) this.setAnim(this.grabber, 'walk', 'grab');
        else this.setAnim(this.grabber, 'idle', 'grab');
      }
    } else if (this.grabState === 'lunge') {
      this.lungeTime += dt;
      const hit = Math.hypot(gp.x - wp.x, gp.z - wp.z) < 1.6;
      if (this.moveToward(this.grabber, wp.x, wp.z, GRABBER_SPEED, dt)) this.setAnim(this.grabber, 'run', 'grab');
      if (hit || this.lungeTime > 10) {
        if (hit) {
          this.timeLeft -= 10;
          this.game.hud.toast('GRAB ATTEMPT', '-10 seconds - he got a hand on her');
        }
        this.grabState = 'retreat';
      }
    } else {
      if (this.moveToward(this.grabber, wp.x - 18, wp.z - 18, 2.6, dt)) this.setAnim(this.grabber, 'run', 'grab');
      else { this.grabState = 'stalk'; this.lungeT = LUNGE_EVERY; this.setAnim(this.grabber, 'idle', 'grab'); }
    }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.onSecond(); }
    if (this.arrived && this.kept >= KEEP_GOAL && this.timeLeft > 0) {
      const total = Math.round(PAY.big * this.wantedBonus);
      this.active = false;
      this.cleanPeds();
      this.setHud('');
      this.pay(total, 'witness escort');
      this.game.hud.toast('WITNESS SAFE', `+${total} dollars${this.wantedBonus > 1 ? ' (wanted +25%)' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'witness-escort' });
      return;
    }
    const dHome = Math.hypot(wp.x - HOME_X, wp.z - HOME_Z);
    const wantedTxt = this.wantedBonus > 1 ? ' - wanted +25%' : '';
    this.setHud(`WITNESS ESCORT ${Math.max(0, Math.ceil(this.timeLeft))}s - kept ${Math.min(this.kept, KEEP_GOAL)}/${KEEP_GOAL}s - witness ${Math.round(dWit)}m - safehouse ${Math.round(dHome)}m${this.grabState === 'lunge' ? ' - GRABBER LUNGING' : ''}${wantedTxt}`);
    const back = this.arrived || dWit > KEEP_R - 1; // she only walks beside you: left behind, the mark is on her
    this.blip.x = back ? wp.x : HOME_X;
    this.blip.z = back ? wp.z : HOME_Z;
    this.blip.color = back ? '#ff6b9d' : '#3cdc5a';
    this.game.frameBlips.push(this.blip);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - START_X) ** 2 + (cam.z - START_Z) ** 2 > NEAR * NEAR;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 18 && hour < 23;
    this.group.visible = !camFar && (open || this.active);
    if (camFar) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.active) {
      this.updateActive(dt);
      if (this.active && cam.distanceToSquared(p) < 120 * 120) {
        this.witness?.update(dt);
        this.grabber?.update(dt);
      }
      return;
    }
    this.setHud(open ? '' : 'WITNESS ESCORT 18:00-23:00');
    if (open && !this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'witness-escort-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 3,
        label: `Escort the witness home - ${PAY.big} dollars${this.wantedLevel() > 0 ? ' (wanted +25%)' : ''}`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      kept: this.kept,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      grabState: this.grabState,
      arrived: this.arrived,
      wanted: this.wantedLevel(),
      pedestrians: !!(this.game as any).pedestrians,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.cleanPeds();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.startRing?.remove();
    this.homeRing?.remove();
    this.homeBeam?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).witnessEscort;
  }
}
