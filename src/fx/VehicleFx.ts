import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Particles } from './Particles';
import { SkidMarks, newTrack, type Track } from './SkidMarks';
import { BodyDents } from './BodyDents';
import { CrashParts, type PartKind } from './CrashParts';

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _f = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _d = new THREE.Vector3();

const PARTS = (() => { try { return new URLSearchParams(location.search).get('parts') !== '0'; } catch { return true; } })();
const CHROME = new THREE.Color(0xb8bcc2);
/** what comes off first, by the side that was hit */
const FRONT: PartKind[] = ['bumper', 'grille', 'hubcap', 'bonnet', 'wing'], SIDE: PartKind[] = ['hubcap', 'door', 'wing'], REAR: PartKind[] = ['bumper', 'hubcap'];

/** Hooks vehicles + physics impacts up to particles and skid marks. */
export class VehicleFx implements System {
  skids: SkidMarks;
  private tracks = new WeakMap<Vehicle, Track[]>();
  /** front wheels of the player's car: they only mark the road under hard braking and in a full slide */
  private front = [newTrack(), newTrack()];
  constructor(private game: Game) {
    this.skids = new SkidMarks(game.gfx.scene);
    game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.other, e.force));
    (game as any).skids = this.skids; (game as any).vehicleFx = this;
    game.gfx.scene.add(this.parts.group);
  }
  readonly dents = new BodyDents(); readonly parts = new CrashParts(); private tidyT = 0;
  debug() { return { active: true, visible: this.parts.live > 0, parts: this.parts.live, shed: this.shedN, dented: this.dents.cars, dents: this.dents.hits, dentMs: +this.dents.worst.toFixed(2) }; }
  private scrape = (p: THREE.Vector3, v: THREE.Vector3) => { if (Math.random() < 0.25) { _v.copy(v).normalize().negate(); this.fx?.emit('sparks', p, { intensity: 0.12, dir: _v }); } };
  private get fx(): Particles | undefined { return (this.game as any).fx; }

  private onImpact(v: Vehicle, other: Vehicle | null, force: number) {
    const fx = this.fx; if (!fx) return;
    const sev = force / v.spec.mass; // ~30 at the engine's reporting threshold
    const k = Math.min(1, Math.max(0.1, (sev - 30) / 260));
    v.forward(_f);
    const dir = Math.sign(v.speed || 1);
    // which side was hit: the car was pushed (velocity change of this step) away from it. Soft pushes: the bumper along travel
    const hit = v.pushed(_n);
    if (hit > 0.6) {
      const l = Math.max(Math.abs(_n.x * _f.x + _n.z * _f.z) / v.spec.hz, Math.abs(_n.x * _f.z - _n.z * _f.x) / v.spec.hx);
      _p.copy(v.position).addScaledVector(_n, -0.95 / Math.max(l, 0.2)); _p.y += 0.1;
    } else {
      _p.copy(v.position).addScaledVector(_f, dir * v.spec.hz * 0.9); _p.y += 0.1;
      _n.copy(_f).multiplyScalar(-dir);
    }
    fx.emit('sparks', _p, { intensity: k, dir: _n });
    fx.emit('debris', _p, { intensity: k, dir: _n });
    if (k > 0.3) fx.emit('dust', _p, { intensity: k });
    if (k > 0.45) fx.emit('glass', _p, { intensity: k, dir: _n });
    if (hit > 3) {
      const side = other ? (other.position.x - v.position.x) * -_n.z + (other.position.z - v.position.z) * _n.x : v.body.angvel().y * -0.3; // hit off the middle
      _d.copy(_p).addScaledVector(_v.set(-_n.z, 0, _n.x), Math.max(-0.7, Math.min(0.7, side)) * v.spec.hx); _d.y = v.position.y;
      const a = v.body.linvel(), b = other?.body?.linvel(), sx = (b?.x ?? 0) - a.x, sz = (b?.z ?? 0) - a.z;
      this.dents.hit(v, _d, _n, hit, this.game.time, this.game.gfx.camera.position, sx * _f.x + sz * _f.z);
      if (hit > 4 && _n.dot(_f) < -0.6) for (const s of [-0.72, 0.72]) { _d.set(s * v.spec.hx, 0.12, v.spec.hz).applyQuaternion(_q.copy(v.quaternion)).add(v.position); fx.emit('glass', _d, { count: 7, intensity: 1, dir: _n }); } // headlights burst
    }
    if (hit > 5) this.shed(v, hit);
    const pl = this.game.player;
    const involved = pl.vehicle === v || (other !== null && pl.vehicle === other);
    const d = v.position.distanceTo(this.game.gfx.camera.position);
    if (involved || d < 25) {
      const add = Math.min(0.08, 0.015 + k * 0.07) * (involved ? 1 : 1 - d / 25);
      this.game.shake = Math.min(0.3, this.game.shake + add);
    }
  }

  /** a hard crash tears parts off: bumper bar, wing, bonnet lid, hubcap in the car's own paint. They fly on, scrape and stay on the road a while. (?parts=0) */
  private shed(v: Vehicle, hit: number) {
    const now = this.game.time;
    if (!PARTS || v.destroyed || now - (this.shedAt.get(v) ?? -9) < 1.2 || v.position.distanceToSquared(this.game.gfx.camera.position) > 90 * 90) return;
    this.shedAt.set(v, now);
    const s = v.spec, lv = v.body.linvel(), c = v.ctrl.wheelIsInContact(0) ? v.ctrl.wheelContactPoint(0) : null, road = c ? c.y : v.position.y - s.hy - 0.35;
    const along = _n.x * _f.x + _n.z * _f.z, list = along < -0.6 ? FRONT : along > 0.6 ? REAR : SIDE, n = Math.min(list.length, 1 + Math.floor((hit - 5) / 2.5));
    const up = 2.5 + Math.min(5, hit * 0.3), out = 1.5 + Math.min(6, hit * 0.3), size = Math.min(1.35, s.hx / 0.95);
    for (let i = 0; i < n; i++) {
      const k = list[i], metal = k === 'hubcap' || k === 'grille', lid = k === 'bonnet';
      this.parts.add(k, _p.x, _p.y + (lid ? 0.5 : 0.25), _p.z, lv.x * 0.55 + _n.x * out + (Math.random() - 0.5) * 5, up * (lid ? 1.3 : 0.6 + Math.random() * 0.6), lv.z * 0.55 + _n.z * out + (Math.random() - 0.5) * 5, v.yaw, metal ? 1 : size, road, metal ? CHROME : v.bodyMat.color);
    }
    this.shedN += n;
  }
  private shedAt = new WeakMap<Vehicle, number>();
  /** parts torn off so far (tests) */ shedN = 0;

  update(dt: number) {
    const g = this.game, fx = this.fx, cam = g.gfx.camera.position, now = g.time;
    this.skids.update(now);
    this.parts.step(Math.min(dt, 0.05), this.scrape);
    if ((this.tidyT -= dt) < 0) { this.tidyT = 1; if (this.dents.cars) this.dents.tidy(g.vehicles); }
    if (!fx) return;
    for (const v of g.vehicles) {
      const d2 = v.position.distanceToSquared(cam);
      let tr = this.tracks.get(v);
      if (!tr) { tr = [newTrack(), newTrack()]; this.tracks.set(v, tr); }
      const mine = v.feel !== null, slide = mine ? Math.max(v.slip, v.feel!.drift * Math.abs(v.feel!.beta) * 2) : v.slip, sliding = slide > 0.25 && v.grounded >= 2 && !v.destroyed && (mine || v.position.y < 1.6);
      if (!sliding || d2 > 150 * 150) { this.skids.lift(tr[0]); this.skids.lift(tr[1]); }
      else {
        const s = v.spec;
        _q.copy(v.quaternion);
        const lv = v.body.linvel();
        const speed = Math.hypot(lv.x, lv.z);
        const k = Math.min(1, slide * (0.45 + Math.min(1, speed / 14) * 0.7));
        for (let i = 0; i < 2; i++) {
          _p.set(i === 0 ? -s.wheelX : s.wheelX, -0.3, -s.wheelZr).applyQuaternion(_q).add(v.position);
          const c = mine ? v.ctrl.wheelContactPoint(3 - i) : null; // the player leaves marks on hill roads and bridges too
          if (c && v.ctrl.wheelIsInContact(3 - i)) _p.y = c.y + 0.1;
          this.skids.mark(tr[i], _p.x, _p.z, Math.min(1, 0.35 + k), now, c ? c.y + 0.04 : undefined);
          _v.set(lv.x, 0, lv.z);
          fx.emit('tireSmoke', _p, { intensity: k * 0.8, vel: _v });
        }
      }
      if (mine) this.fronts(v, fx, now);
      // exhaust puffs behind accelerating cars near the camera
      if (d2 < 45 * 45 && v.driver && !v.destroyed && v.input.throttle > 0.3 && v.grounded >= 2 && v.health >= 55) {
        _q.copy(v.quaternion); v.forward(_f);
        _p.set(0.5 * v.spec.hx, -0.15, -v.spec.hz - 0.05).applyQuaternion(_q).add(v.position);
        _n.copy(_f).multiplyScalar(-1);
        fx.emit('exhaust', _p, { intensity: 0.5 + 0.5 * v.input.throttle, dir: _n });
      }
    }
  }

  private fronts(v: Vehicle, fx: Particles, now: number) {
    const drift = v.feel!.drift > 0.6 && v.slip > 0.5, stop = v.braking && !v.input.handbrake && v.speed > 13;
    for (let i = 0; i < 2; i++) {
      const c = (drift || stop) && !v.destroyed && v.ctrl.wheelIsInContact(i) ? v.ctrl.wheelContactPoint(i) : null;
      if (!c) { this.skids.lift(this.front[i]); continue; }
      this.skids.mark(this.front[i], c.x, c.z, stop ? 0.55 : 0.3, now, c.y + 0.04);
      if (stop) { const lv = v.body.linvel(); _p.set(c.x, c.y + 0.1, c.z); _v.set(lv.x, 0, lv.z); fx.emit('tireSmoke', _p, { intensity: 0.18, vel: _v }); }
    }
  }
}
