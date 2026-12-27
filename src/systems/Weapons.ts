import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Hitmarker, HealthFx } from '../ui/Hitmarker';
import { WeaponWheel } from '../ui/WeaponWheel';
import { Grenades } from './Grenades';
import { groundY } from '../missions/Geo';
import { Decals } from '../fx/Decals';
import { los as losFrom } from '../ai/Cover';
import { COMBAT_V2 } from '../ai/FireDirector';
import { IS_TOUCH } from '../core/Tier';
import { IS_PLAY } from '../ui/play/mode';
import { AimAssist } from './AimAssist';
import { CombatFeel } from '../fx/CombatFeel';

export interface WeaponSpec {
  name: string; key: string; damage: number; rate: number; // shots per second
  spread: number; pellets: number; range: number; auto: boolean; mag: number; reload: number; recoil: number;
  projectile?: 'rocket' | 'grenade';
}

export const WEAPONS: WeaponSpec[] = [
  { name: 'Fists', key: 'fists', damage: 18, rate: 2.2, spread: 0, pellets: 1, range: 2.2, auto: false, mag: Infinity, reload: 0, recoil: 0 },
  { name: 'Viper 9mm', key: 'pistol', damage: 24, rate: 5, spread: 0.012, pellets: 1, range: 120, auto: false, mag: 15, reload: 1.1, recoil: 0.012 },
  { name: 'Hornet SMG', key: 'smg', damage: 14, rate: 14, spread: 0.03, pellets: 1, range: 90, auto: true, mag: 40, reload: 1.5, recoil: 0.007 },
  { name: 'Boomstick', key: 'shotgun', damage: 13, rate: 1.4, spread: 0.075, pellets: 9, range: 45, auto: false, mag: 6, reload: 2.0, recoil: 0.05 },
  { name: 'AR-Rattler', key: 'rifle', damage: 30, rate: 10, spread: 0.014, pellets: 1, range: 220, auto: true, mag: 30, reload: 1.8, recoil: 0.01 },
  { name: 'Party Starter', key: 'rpg', damage: 0, rate: 0.9, spread: 0.002, pellets: 1, range: 400, auto: false, mag: 1, reload: 1.6, recoil: 0.09, projectile: 'rocket' },
];

/** per-weapon feel: crosshair bloom added per shot, camera-kick multiplier, screen shake, sideways recoil wander */
const FEEL: Record<string, { bloom: number; kick: number; shake: number; wander: number }> = {
  fists: { bloom: 0, kick: 0, shake: 0, wander: 0 },
  pistol: { bloom: 0.2, kick: 1, shake: 0.006, wander: 0.2 },
  smg: { bloom: 0.07, kick: 0.8, shake: 0.008, wander: 0.6 },
  shotgun: { bloom: 0.45, kick: 1.3, shake: 0.03, wander: 0.15 },
  rifle: { bloom: 0.06, kick: 0.9, shake: 0.011, wander: 0.5 },
  rpg: { bloom: 0.3, kick: 1.2, shake: 0.06, wander: 0.1 },
};

/**
 * How each gun behaves in a fight. climb / sway: the shape of the recoil (sway alternates in a fixed pattern you can learn, `drift` pulls to
 * one side). near / far / keep: full damage up to `near`, `keep` of it from `far` on. head: headshot factor. stop: how hard a hit
 * interrupts the target (1 = drops everything for most of a second). hold: rate factor when a phone player just holds FIRE.
 */
interface Handling { climb: number; sway: number; drift: number; settle: number; near: number; far: number; keep: number; head: number; stop: number; hold: number }
const HANDLING: Record<string, Handling> = {
  pistol: { climb: 1.5, sway: 0.25, drift: 0, settle: 7, near: 25, far: 80, keep: 0.6, head: 3, stop: 0.55, hold: 0.7 },
  smg: { climb: 0.75, sway: 1.3, drift: 0.5, settle: 6, near: 18, far: 55, keep: 0.5, head: 2, stop: 0.2, hold: 1 },
  shotgun: { climb: 1.7, sway: 0.2, drift: 0, settle: 3.5, near: 9, far: 28, keep: 0.25, head: 1.5, stop: 0.35, hold: 0.95 },
  rifle: { climb: 1.15, sway: 0.7, drift: -0.35, settle: 5, near: 70, far: 180, keep: 0.75, head: 2.5, stop: 0.5, hold: 1 },
  rpg: { climb: 1, sway: 0, drift: 0, settle: 3, near: 400, far: 400, keep: 1, head: 1, stop: 1, hold: 1 },
};
export type HitSurface = 'metal' | 'concrete' | 'asphalt' | 'dirt' | 'water' | 'flesh' | 'glass';

interface Rocket { mesh: THREE.Mesh; vel: THREE.Vector3; life: number; }
const TRACERS = 48;
const CASINGS = 24;
const _m = new THREE.Matrix4(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
const HEAD_H = 1.5;
const _p2 = new THREE.Vector3();

/** Player weapons: hitscan guns, rockets, grenades, melee hand-off, drive-by fire, tracers, bloom crosshair, hit markers, weapon wheel. */
export class Weapons implements System {
  /** players start with empty hands (AIM draws the last gun); the stream page keeps the pistol out */
  current = IS_PLAY ? 0 : 1;
  private lastGun = 1;
  private hurtAt = -99; private hp = 0;
  /** aiming, shots fired by or at the player in the last seconds: crosshair and weapon buttons are worth showing */
  fight = false;
  ammo: number[] = WEAPONS.map((w) => w.mag);
  reserve: number[] = [Infinity, 150, 400, 48, 300, 12];
  /** weapons the player may select (fists + pistol to start; buying / picking up ammo for one unlocks it) */
  owned: boolean[] = WEAPONS.map((_, i) => i <= 1);
  /** unlocked upgrade keys (see GunShop UPGRADES): extmag, suppressor, laser, vest ... missions may add via unlockUpgrade() */
  upgrades = new Set<string>();
  private stats = { shots: 0, hits: 0, headshots: 0, kills: 0 };
  private wasDead = false;
  /** true while the aim button is held on foot (Game.updateCamera reads this for the over-the-shoulder camera) */
  aiming = false;
  /** crosshair spread bloom 0..1 */
  bloom = 0;
  /** gentle snap to the nearest visible hostile within 12 degrees while aiming (F7 toggles; saved) */
  aimAssist = (() => { try { return localStorage.getItem('havocbay-aimassist') !== '0'; } catch { return true; } })();
  /** true while the crosshair is over a hostile target */
  overHostile = false;
  cd = 0;
  grenades: Grenades;
  wheel: WeaponWheel;
  private hitmarker: Hitmarker;
  private decals: Decals;
  private healthFx: HealthFx;
  private reloading = 0;
  private rockets: Rocket[] = [];
  private tracers: THREE.InstancedMesh;
  private tracerLife = new Float32Array(TRACERS);
  private tracerNext = 0;
  private casings: THREE.InstancedMesh;
  private cas = Array.from({ length: CASINGS }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: 0, rv: 0, life: 0 }));
  private casNext = 0;
  private hud: HTMLElement;
  private cross: HTMLElement;
  private ticks: HTMLElement[] = [];
  private lastShot = -9;
  private burst = 0;
  private recoilPitch = 0;
  private recoilYaw = 0;
  private lastGap = -1;
  private rocketGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.7, 8).rotateX(Math.PI / 2);
  private rocketMat = mats.std({ color: 0x333333, emissive: 0xff6a00, emissiveIntensity: 6 });
  private muz = new THREE.Vector3();
  private cdir = new THREE.Vector3();
  private helper: AimAssist;
  private feel: CombatFeel;
  /** a click a moment too early still counts */
  private queued = 0;

  constructor(private game: Game) {
    (game as any).weapons = this;
    game.player.link(game);
    this.helper = new AimAssist(game);
    const mat = mats.uniqueBasic({ color: 0xffe2a0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    mat.color.multiplyScalar(4);
    this.tracers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.03, 0.03, 1), mat, TRACERS);
    this.tracers.frustumCulled = false;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < TRACERS; i++) this.tracers.setMatrixAt(i, zero);
    game.gfx.scene.add(this.tracers);
    this.casings = new THREE.InstancedMesh(new THREE.BoxGeometry(0.012, 0.012, 0.04), mats.std({ color: 0xd8a63a, metalness: 0.9, roughness: 0.3 }), CASINGS);
    this.casings.frustumCulled = false;
    for (let i = 0; i < CASINGS; i++) this.casings.setMatrixAt(i, zero);
    game.gfx.scene.add(this.casings);
    game.bus.on('shot', (e) => this.tracer(e.from, e.to));

    const ui = document.getElementById('ui')!;
    this.cross = document.createElement('div');
    this.cross.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;opacity:0;transition:opacity .15s;pointer-events:none;';
    const dot = '<i style="position:absolute;left:-1px;top:-1px;width:2px;height:2px;background:#fff;box-shadow:0 0 3px #000"></i>';
    this.cross.innerHTML = dot + [0, 1, 2, 3].map((k) => `<i data-t="${k}" style="position:absolute;width:${k % 2 ? 7 : 2}px;height:${k % 2 ? 2 : 7}px;background:#fff;box-shadow:0 0 3px #000"></i>`).join('');
    this.ticks = Array.from(this.cross.querySelectorAll('i[data-t]')) as HTMLElement[];
    this.hud = document.createElement('div');
    this.hud.className = 'panel';
    this.hud.id = 'weapon-hud';
    this.hud.style.cssText = 'right:34px;bottom:190px;text-align:right;font-size:22px;font-weight:700;letter-spacing:2px;';
    ui.append(this.cross, this.hud);
    this.hitmarker = new Hitmarker(game);
    this.decals = new Decals(game);
    this.healthFx = new HealthFx(game);
    this.grenades = new Grenades(game);
    this.wheel = new WeaponWheel(game);
    this.feel = new CombatFeel(game);
  }

  get spec(): WeaponSpec { return WEAPONS[this.current]; }

  give(key: string, rounds: number) {
    const i = WEAPONS.findIndex((w) => w.key === key);
    if (i > 0) { this.reserve[i] += rounds; this.owned[i] = true; }
  }

  /** unlock a weapon (optionally with rounds) */
  grant(key: string, rounds = 0) { const i = WEAPONS.findIndex((w) => w.key === key); if (i > 0) { this.owned[i] = true; this.reserve[i] += rounds; } }
  unlockUpgrade(key: string) { this.upgrades.add(key); }
  hasUpgrade(key: string) { return this.upgrades.has(key); }
  /** magazine size including the extended-mag upgrade */
  magOf(i: number) { const m = WEAPONS[i].mag; return m === Infinity || !this.upgrades.has('extmag') ? m : Math.ceil(m * 1.5); }
  /** shots / hits / headshots / kills since the last reset (target practice, missions) */
  accuracyStats() { return { ...this.stats, accuracy: this.stats.shots ? this.stats.hits / this.stats.shots : 0 }; }
  resetStats() { this.stats = { shots: 0, hits: 0, headshots: 0, kills: 0 }; }

  private tracer(from: THREE.Vector3, to: THREE.Vector3) {
    const i = this.tracerNext = (this.tracerNext + 1) % TRACERS;
    const len = from.distanceTo(to);
    _m.lookAt(to, from, THREE.Object3D.DEFAULT_UP);
    const tw = 1 + ((this.game.gfx as any).night ?? 0) * 3; // fatter, brighter tracers after dark
    _m.scale(_s.set(tw, tw, len));
    _m.setPosition(_p.copy(from).lerp(to, 0.5));
    this.tracers.setMatrixAt(i, _m);
    this.tracers.instanceMatrix.needsUpdate = true;
    this.tracerLife[i] = 0.06;
  }

  /** Damage pedestrians (and scripted targets are handled by their own explosion listeners) caught in a player-made blast. */
  blast(at: THREE.Vector3, radius: number) {
    const ped = (this.game as any).pedestrians;
    if (!ped) return;
    for (const p of ped.peds) {
      if (!p.alive) continue;
      const d = p.position.distanceTo(at);
      if (d < radius) ped.damage(p, 260 * (1 - d / radius) + 30, _p.copy(p.position).sub(at).setY(0).normalize());
    }
  }

  private casing(at: THREE.Vector3) {
    const c = this.cas[this.casNext++ % CASINGS], g = this.game;
    const yaw = g.player.facing;
    c.p.copy(at);
    // eject to the player's right (-X when facing +Z) and up
    c.v.set(-Math.cos(yaw), 0, Math.sin(yaw)).multiplyScalar(1.8 + Math.random() * 1.2).add(_p.set(0, 2.2 + Math.random(), 0));
    c.r = Math.random() * 6; c.rv = (Math.random() - 0.5) * 30; c.life = 1.6;
  }

  private updateCasings(dt: number) {
    let dirty = false;
    for (let i = 0; i < CASINGS; i++) {
      const c = this.cas[i];
      if (c.life <= 0) continue;
      c.life -= dt;
      if (c.life <= 0) { this.casings.setMatrixAt(i, _m.makeScale(0, 0, 0)); dirty = true; continue; }
      c.v.y -= 16 * dt;
      c.p.addScaledVector(c.v, dt);
      const gy = groundY(c.p.x, c.p.z) + 0.01;
      if (c.p.y < gy) { c.p.y = gy; c.v.y *= -0.35; c.v.x *= 0.6; c.v.z *= 0.6; c.rv *= 0.5; }
      c.r += c.rv * dt;
      _q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, c.r);
      this.casings.setMatrixAt(i, _m.compose(c.p, _q, _one));
      dirty = true;
    }
    if (dirty) this.casings.instanceMatrix.needsUpdate = true;
  }

  setAimAssist(on: boolean) { this.aimAssist = on; try { localStorage.setItem('havocbay-aimassist', on ? '1' : '0'); } catch { /* ignore */ } }

  /** nudge the camera towards the nearest visible hostile inside a 12 degree cone (hold aim) */
  private assist(dt: number) {
    const g = this.game, cam = g.gfx.camera, list: any[] = (g as any).targets?.list ?? [];
    const fwd = cam.getWorldDirection(this.cdir);
    let best: THREE.Vector3 | null = null, ba = 0.2094;
    for (const t of list) {
      if (!t.alive || t.hostile === false || !('hostile' in t)) continue;
      _p.set(t.position.x, t.position.y + 1.3, t.position.z).sub(cam.position);
      const d = _p.length();
      if (d > 80 || d < 1) continue;
      const ang = Math.acos(Math.min(1, _p.dot(fwd) / d));
      if (ang >= ba) continue;
      if (!losFrom(g, cam.position, _p.set(t.position.x, t.position.y + 1.3, t.position.z))) continue;
      ba = ang; best = _p.clone();
    }
    if (!best) return;
    const d = best.sub(cam.position).normalize();
    const wantYaw = Math.atan2(-d.x, -d.z), wantPitch = Math.asin(THREE.MathUtils.clamp(-d.y, -1, 1));
    const dy = Math.atan2(Math.sin(wantYaw - g.camYaw), Math.cos(wantYaw - g.camYaw));
    const k = Math.min(1, 3.5 * dt);
    g.camYaw += dy * k;
    g.camPitch = THREE.MathUtils.clamp(g.camPitch + (wantPitch - g.camPitch) * k, -0.35, 1.25);
  }

  /** Aim point in the world under the crosshair. */
  aimPoint(out = new THREE.Vector3()): THREE.Vector3 {
    const g = this.game, cam = g.gfx.camera;
    cam.getWorldDirection(this.cdir);
    const hit = this.rayHit(_p.copy(cam.position).addScaledVector(this.cdir, 0.6), this.cdir, 500);
    this.overHostile = !!hit?.ped?.__target && (hit.ped.__target.hostile ?? false);
    return hit ? out.copy(hit.point) : out.copy(cam.position).addScaledVector(this.cdir, 300);
  }

  update(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    this.hitmarker.update(dt);
    this.feel.update(dt);
    this.healthFx.update(dt);
    this.updateCasings(dt);
    const driving = !!p.vehicle;
    const flying = !!(g as any).flying;
    // --- weapon wheel (hold Q on foot) + selection
    const pick = this.wheel.update(dt, !g.dead && !driving && !flying && g.started, this.current, this.ammo, this.reserve, this.owned);
    if (pick >= 0 && pick !== this.current && this.owned[pick]) { this.current = pick; this.reloading = 0; }
    for (let i = 0; i < WEAPONS.length; i++) if (inp.pressed('Digit' + (i + 1)) && this.owned[i]) { this.current = i; this.reloading = 0; }
    if (inp.pressed('F7')) { this.setAimAssist(!this.aimAssist); g.bus.emit('toast', { big: 'AIM ASSIST', small: this.aimAssist ? 'on' : 'off' }); }
    if (this.aimAssist) {
      if (!COMBAT_V2) { if (this.aiming) this.assist(dt); }
      else this.helper.update(dt, this.aiming, inp.mouseDown[0] && inp.locked && !driving && !flying && !g.dead && this.spec.key !== 'fists' && !this.spec.projectile);
    }
    if (inp.pressed('KeyC') && !driving && !flying && !g.dead && g.started) p.crouch = !p.crouch;
    if (driving || g.dead) p.crouch = false;
    if (inp.pressed('KeyX')) { let n = this.current; for (let k = 0; k < WEAPONS.length; k++) { n = (n + 1) % WEAPONS.length; if (this.owned[n]) break; } this.current = n; this.reloading = 0; }
    // vest upgrade: respawn with armour
    if (this.wasDead && !g.dead && this.upgrades.has('vest')) p.armor = Math.max(p.armor, 50);
    this.wasDead = g.dead;
    if (this.current > 0) this.lastGun = this.current;
    else if (IS_PLAY && g.started && !g.dead && !flying && this.owned[this.lastGun] && (driving ? inp.mousePressed[0] && (g.wanted?.level ?? 0) > 0 : inp.mouseDown[2])) { this.current = this.lastGun; this.reloading = 0; }
    if (p.health < this.hp - 0.5) this.hurtAt = g.time;
    this.hp = p.health;
    const w = this.spec;
    const canUse = !g.dead && !this.wheel.open && !flying && (!driving || w.key === 'pistol' || w.key === 'smg');
    this.aiming = inp.mouseDown[2] && !driving && !flying && !g.dead && inp.locked && w.key !== 'fists';
    this.fight = this.aiming || g.time - this.lastShot < 4 || g.time - this.hurtAt < 5 || (!driving && (g.wanted?.level ?? 0) >= 2);
    p.aimHold = this.aiming;
    p.setHeld(driving ? null : w.key === 'fists' ? ((g as any).melee?.heldKey ?? null) : w.key);

    this.cd -= dt;
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) {
        const need = this.magOf(this.current) - this.ammo[this.current];
        const take = Math.min(need, this.reserve[this.current]);
        this.ammo[this.current] += take;
        this.reserve[this.current] -= take;
      }
    } else if (w.key !== 'fists' && ((inp.pressed('KeyR') && !driving && this.ammo[this.current] < this.magOf(this.current)) || (this.ammo[this.current] <= 0 && this.reserve[this.current] > 0))) {
      this.reloading = w.reload;
      if (!driving) p.notifyReload(w.reload);
    }

    let trigger = inp.locked && (w.auto ? inp.mouseDown[0] : inp.mousePressed[0]);
    if (COMBAT_V2 && !w.auto && inp.locked) {
      this.queued = inp.mousePressed[0] ? 0.14 : this.queued - dt;
      const h = HANDLING[w.key];
      trigger = this.queued > 0 || (IS_TOUCH && !!h && inp.mouseDown[0] && this.cd <= (1 - 1 / h.hold) / w.rate);
    }
    if (w.key !== 'fists' && trigger && canUse && !p.rolling && this.cd <= 0 && this.reloading <= 0 && this.ammo[this.current] > 0) this.fire(w);

    // --- recoil recovery (camera drifts back down after a burst)
    if (g.time - this.lastShot > 0.14 && (this.recoilPitch !== 0 || this.recoilYaw !== 0)) {
      const k = Math.min(1, (COMBAT_V2 ? HANDLING[w.key]?.settle ?? 5 : 5) * dt);
      g.camPitch -= this.recoilPitch * 0.7 * k;
      g.camYaw += this.recoilYaw * 0.7 * k;
      this.recoilPitch *= 1 - k; this.recoilYaw *= 1 - k;
      if (Math.abs(this.recoilPitch) < 1e-4) this.recoilPitch = this.recoilYaw = 0;
      this.burst = 0;
    }
    // --- bloom: widens with fire and movement, tightens when aiming
    const floor = Math.min(0.55, p.moveSpeed * 0.07) * (this.aiming ? 0.4 : 1);
    this.bloom = Math.max(floor, this.bloom - dt * (g.time - this.lastShot > 0.12 ? 1.6 : 0.2));

    // --- rockets
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      const step = r.vel.length() * dt;
      const dir = r.vel.clone().normalize();
      const ray = new RAPIER.Ray(r.mesh.position, dir);
      const hit = g.world.castRay(ray, step + 0.3, true, undefined, undefined, p.collider, p.vehicle?.body);
      r.life -= dt;
      (g as any).fx?.emit?.('exhaust', r.mesh.position);
      if (hit || r.life <= 0) {
        const at = r.mesh.position.clone().addScaledVector(dir, hit ? hit.timeOfImpact : 0);
        g.gfx.scene.remove(r.mesh);
        this.rockets.splice(i, 1);
        const dmg = (g as any).damage;
        if (dmg?.explode) dmg.explode(at, 10, 1);
        else g.bus.emit('explosion', { position: at, radius: 10 });
        this.blast(at, 10);
        g.bus.emit('crime', { kind: 'explosion', heat: 70, position: at });
      } else r.mesh.position.addScaledVector(r.vel, dt);
    }

    // --- grenades
    this.grenades.update(dt, () => this.aimPoint());

    // --- tracers fade
    let dirty = false;
    for (let i = 0; i < TRACERS; i++) {
      if (this.tracerLife[i] > 0) { this.tracerLife[i] -= dt; if (this.tracerLife[i] <= 0) { this.tracers.setMatrixAt(i, _m.makeScale(0, 0, 0)); dirty = true; } }
    }
    if (dirty) this.tracers.instanceMatrix.needsUpdate = true;

    // --- crosshair + HUD
    const show = inp.locked && canUse && w.key !== 'fists' && (!IS_PLAY || this.fight);
    this.cross.style.opacity = show ? '0.9' : '0';
    if (show) { this.aimPoint(_p2); const col = this.overHostile ? '#ff3030' : '#fff'; if (col !== (this as any)._xc) { (this as any)._xc = col; for (const t of this.ticks) t.style.background = col; } }
    if (show) {
      const gap = Math.round((this.aiming ? 4 : 8) + this.bloom * (this.aiming ? 18 : 30));
      if (gap !== this.lastGap) {
        this.lastGap = gap;
        const [t, r, b, l] = this.ticks;
        t.style.left = '-1px'; t.style.top = `${-gap - 7}px`;
        b.style.left = '-1px'; b.style.top = `${gap}px`;
        l.style.top = '-1px'; l.style.left = `${-gap - 7}px`;
        r.style.top = '-1px'; r.style.left = `${gap}px`;
      }
    }
    const a = this.ammo[this.current], rsv = this.reserve[this.current];
    const hudHtml = g.started ? `<span style="color:#ffd45a">${w.name.toUpperCase()}</span><br><span style="font-family:'Bebas Neue';font-size:34px">${this.reloading > 0 ? 'RELOADING' : w.mag === Infinity ? '' : `${a} <span style="opacity:.55;font-size:22px">/ ${rsv}</span>`}</span><br><span style="font-size:15px;opacity:.8">${this.grenades.label}</span>` : '';
    if (hudHtml !== (this as any)._hudHtml) { (this as any)._hudHtml = hudHtml; this.hud.innerHTML = hudHtml; }
    this.hud.style.bottom = driving ? '190px' : '30px';
  }

  private fire(w: WeaponSpec) {
    const g = this.game, p = g.player, cam = g.gfx.camera;
    const feel = FEEL[w.key] ?? FEEL.pistol;
    this.cd = 1 / w.rate; this.queued = 0;
    const hd = COMBAT_V2 ? HANDLING[w.key] : undefined;
    if (hd) this.helper.fired();
    this.ammo[this.current]--;
    const camDir = cam.getWorldDirection(this.cdir);
    if (!p.vehicle) p.facing = Math.atan2(camDir.x, camDir.z);
    p.notifyFired();
    // Where is the crosshair pointing?
    const blind = p.crouch && !this.aiming && !p.vehicle; // blind-fire over cover: wild spread, no crosshair precision
    const aimPoint = blind ? g.gfx.camera.position.clone().addScaledVector(camDir, 40) : this.aimPoint(new THREE.Vector3());
    if (hd && this.aimAssist && !blind && !w.projectile && !p.vehicle) this.helper.bend(aimPoint);
    // Muzzle: the held weapon's barrel tip (falls back to chest / car window)
    const muzzle = new THREE.Vector3();
    if (!p.muzzleWorld(muzzle) || muzzle.distanceToSquared(p.position) > 9) muzzle.copy(p.position).add(_p.set(0, p.vehicle ? 1.0 : 1.35, 0)).addScaledVector(camDir, 0.6);
    // the gun can sit behind a wall edge: never start the shot on the far side of geometry between chest and tip
    if (!p.vehicle) {
      const chest = _p.copy(p.position).setY(p.position.y + 1.4);
      const to = this.muz.copy(muzzle).sub(chest);
      const len = to.length();
      if (len > 0.05 && g.world.castRay(new RAPIER.Ray(chest, to.multiplyScalar(1 / len)), len, true, undefined, undefined, p.collider)) muzzle.copy(chest);
    }
    // recoil: camera kick up + wander, recovered later; screen shake
    this.burst++;
    // the climb is steepest at the start of a burst and then levels off, the sway follows a fixed pattern: a burst can be held on target
    const kick = w.recoil * 0.35 * feel.kick * (hd ? hd.climb * (this.burst <= 6 ? 1.1 : 0.5) * (p.crouch ? 0.75 : 1) : 1 + Math.min(this.burst, 8) * 0.12) * (this.aiming ? 0.7 : 1);
    const wander = hd ? w.recoil * 0.3 * (Math.sin(this.burst * 0.9) * hd.sway + hd.drift) * (this.aiming ? 0.7 : 1) : Math.sin(this.burst * 1.7) * w.recoil * 0.12 * feel.wander;
    g.camPitch -= kick; g.camYaw += wander;
    this.recoilPitch -= kick; this.recoilYaw -= wander;
    this.lastShot = g.time;
    g.shake += feel.shake;
    this.bloom = Math.min(1, this.bloom + feel.bloom);
    const fx = (g as any).fx;
    if (!this.upgrades.has('suppressor')) fx?.emit?.('muzzle', muzzle, { dir: aimPoint.clone().sub(muzzle).normalize() });
    if (fx && Math.random() < 0.35) fx.emit('exhaust', muzzle, { intensity: 0.25 });
    if (w.key !== 'shotgun' && w.key !== 'rpg') this.casing(muzzle.clone().addScaledVector(camDir, -0.25));

    if (w.projectile === 'rocket') {
      const dir = aimPoint.clone().sub(muzzle).normalize();
      const mesh = new THREE.Mesh(this.rocketGeo, this.rocketMat);
      mesh.position.copy(muzzle).addScaledVector(dir, 0.8);
      mesh.lookAt(mesh.position.clone().add(dir));
      g.gfx.scene.add(mesh);
      this.rockets.push({ mesh, vel: dir.multiplyScalar(75), life: 5 });
      g.bus.emit('shot', { from: muzzle, to: muzzle.clone().addScaledVector(dir, 2), weapon: w.key, byPlayer: true, hit: false });
      return;
    }

    let hits = 0, kills = 0, head = false, armor = false;
    const falloff = (d: number) => (hd ? 1 - (1 - hd.keep) * THREE.MathUtils.clamp((d - hd.near) / Math.max(1, hd.far - hd.near), 0, 1) : 1), headK = hd ? hd.head : 2.5;
    const sp = w.spread * (this.aiming ? 0.5 : this.upgrades.has('laser') ? 0.6 : 1) * (p.vehicle ? 1.6 : 1) * (1 + p.moveSpeed * 0.12) * (1 + this.bloom * 1.6) * (hd && this.aiming && this.burst === 1 && p.moveSpeed < 1 ? 0.3 : 1) * (p.crouch ? 0.7 : 1) * (blind ? 3.2 : 1);
    for (let i = 0; i < w.pellets; i++) {
      const dir = aimPoint.clone().sub(muzzle).normalize();
      dir.x += (Math.random() - 0.5) * 2 * sp; dir.y += (Math.random() - 0.5) * 2 * sp; dir.z += (Math.random() - 0.5) * 2 * sp;
      dir.normalize();
      const h = this.rayHit(muzzle, dir, w.range);
      const end = h?.point ?? muzzle.clone().addScaledVector(dir, w.range);
      if (h) {
        if (h.ped?.__target) {
          const t = h.ped.__target, hs = t.position ? h.point.y - t.position.y > (t.crouched ? t.height - 0.3 : HEAD_H) : false;
          const wasAlive = t.alive !== false;
          t.__hitY = h.point.y - (t.position?.y ?? 0);
          t.__stop = hd ? hd.stop : 0.3; t.__head = hs;
          t.damage(w.damage * (hs ? headK : 1) * falloff(muzzle.distanceTo(h.point)), dir);
          t.__stop = 0; t.__head = false;
          if (t.armored) armor = true;
          hits++; if (hs) head = true;
          if (wasAlive && t.alive === false) kills++;
        } else if (h.ped) {
          const hs = h.point.y - h.ped.position.y > HEAD_H;
          const wasAlive = h.ped.alive;
          (g as any).pedestrians?.damage?.(h.ped, w.damage * (hs ? headK : 1) * falloff(muzzle.distanceTo(h.point)), dir);
          fx?.emit?.('bloodPuff', h.point, { dir: dir.clone().negate() });
          hits++; if (hs) head = true;
          if (wasAlive && !h.ped.alive) kills++;
        } else if (h.vehicle) {
          (this.game as any).damage?.blamePlayer(h.vehicle);
          h.vehicle.health -= w.damage * 0.22;
          h.vehicle.body.applyImpulseAtPoint({ x: dir.x * w.damage * 6, y: 0, z: dir.z * w.damage * 6 }, h.point, true);
          if (!hd) fx?.emit?.('sparks', h.point, { dir: dir.clone().negate() });
          if (h.vehicle.kind === 'police') g.bus.emit('crime', { kind: 'shootCop', heat: 30, position: h.point });
          else if (h.vehicle.driver === 'ai') g.bus.emit('crime', { kind: 'shootCar', heat: 10, position: h.point });
        } else { if (!hd) fx?.emit?.('bulletImpact', h.point, { dir: dir.clone().negate() }); if (h.normal && !(hd && g.city.isWater(h.point.x, h.point.z) && h.point.y < 0.5)) this.decals.add(h.point, h.normal); }
      }
      g.bus.emit('shot', { from: muzzle, to: end, weapon: w.key, byPlayer: true, hit: !!h, ...(h && hd ? { surface: this.surfaceOf(h), normal: h.normal } : null) });
    }
    this.stats.shots++;
    if (hits > 0 && hd) (g as any).combatFeel?.hit(kills > 0 ? 'kill' : head ? 'head' : armor ? 'armor' : 'hit');
    if (hits > 0) { this.stats.hits++; this.stats.kills += kills; if (head) this.stats.headshots++; this.hitmarker.flash(kills > 0, head); }
    g.bus.emit('crime', { kind: 'gunfire', heat: (g.wanted.level > 0 ? 3 : 9) * (this.upgrades.has('suppressor') ? 0.3 : 1), position: muzzle });
  }

  /** what a round struck, for the impact effect */
  private surfaceOf(h: { point: THREE.Vector3; ped?: any; normal?: { x: number; y: number; z: number }; vehicle?: unknown; thin?: boolean }): HitSurface {
    const g = this.game, p = h.point;
    if (h.ped) return h.ped.__target?.hitscan ? 'metal' : 'flesh';
    if (h.vehicle) return 'metal';
    if (g.city.isWater(p.x, p.z) && p.y < 1.5) return 'water';
    if (h.thin) return 'metal';
    const n = h.normal;
    if (!n) return 'metal'; // something loose: bins, barriers, props
    if (n.y > 0.6) return Math.max(Math.abs(p.x), Math.abs(p.z)) < 505 ? 'asphalt' : 'dirt';
    // shop windows at street level
    if (Math.abs(n.y) < 0.2 && p.y > 0.8 && p.y < 3.2 && Math.max(Math.abs(p.x), Math.abs(p.z)) < 420 && ((p.x * 3.1 + p.z * 5.3) % 1 + 1) % 1 < 0.45) return 'glass';
    return 'concrete';
  }

  /** Closest hit among physics world and pedestrians. */
  private rayHit(origin: THREE.Vector3, dir: THREE.Vector3, max: number): { point: THREE.Vector3; ped?: any; normal?: { x: number; y: number; z: number }; vehicle?: import('../entities/Vehicle').Vehicle; thin?: boolean } | null {
    const g = this.game, p = g.player;
    const ray = new RAPIER.Ray(origin, dir);
    const hit = g.world.castRayAndGetNormal(ray, max, true, undefined, undefined, p.collider, p.vehicle?.body);
    let dist = hit ? hit.timeOfImpact : Infinity;
    const fixed = !!hit && (hit.collider.parent()?.isFixed() ?? true);
    let res: { point: THREE.Vector3; ped?: any; normal?: { x: number; y: number; z: number }; vehicle?: any; thin?: boolean } | null = hit ? { thin: fixed && ((hit.collider.shape as any).radius ?? 9) < 0.35, point: origin.clone().addScaledVector(dir, dist), vehicle: g.vehicleByCollider.get(hit.collider.handle), normal: fixed ? hit.normal : undefined } : null;
    const ph = (g as any).pedestrians?.hitscan?.(origin, dir, Math.min(max, dist));
    if (ph && ph.dist < dist) { res = { point: ph.point, ped: ph.ped }; dist = ph.dist; }
    // generic scripted targets (mission gunmen, foot cops...): (game as any).targets.hitscan -> { target, point, dist }
    const th = (g as any).targets?.hitscan?.(origin, dir, Math.min(max, dist));
    if (th && th.dist < dist) { res = { point: th.point, ped: { __target: th.target } }; dist = th.dist; }
    // airborne / custom-shaped targets (police helicopters): array of { hitscan(o,d,max), damage(amount, dir) }
    const at = (g as any).airTargets as { hitscan(o: THREE.Vector3, d: THREE.Vector3, m: number): { point: THREE.Vector3; dist: number; target: any } | null }[] | undefined;
    if (at) for (const t of at) { const ah = t.hitscan(origin, dir, Math.min(max, dist)); if (ah && ah.dist < dist) { res = { point: ah.point, ped: { __target: ah.target } }; dist = ah.dist; } }
    return res;
  }
}
