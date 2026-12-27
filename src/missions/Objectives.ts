import type { Vehicle } from '../entities/Vehicle';
import { present, type Gunman } from './Actors';
import { dist2, type Vec } from './Geo';
import type { Objective, PointRef, Run, Status, VehicleRef } from './types';
import { AIR } from './ObjectivesAir';

/**
 * The mission scripting vocabulary. Every factory returns an Objective; missions list them in order and
 * wrap simultaneous ones in O.all([...]). Background objectives (timers, leashes, health floors) only fail.
 */
const P = (p: PointRef): Vec | null => (typeof p === 'function' ? p() ?? null : p);
/** a point in a room below ground has its own floor; everything else stands on the street */
const lowY = (p: Vec) => (p.y !== undefined && p.y < -5 ? p.y + 0.08 : undefined);
const textOf = (o: Objective) => (typeof o.text === 'function' ? o.text() : o.text);
const carName = (v: Vehicle | null | undefined) => (v ? v.spec.name : 'car');
const YELLOW = '#ffd84a', RED = '#ff3b3b', BLUE = '#4ab0ff';

export interface GoToOpts {
  text: string;
  /** must be in this vehicle (or any vehicle when true) */
  inVehicle?: VehicleRef | true;
  onFoot?: boolean;
  vehicleKind?: string;
  /** must come to a stop inside the zone */
  stop?: boolean;
  /** seconds to stay inside before it counts */
  hold?: number;
  color?: string;
  beam?: boolean;
  /** kick the player out and lock the car on arrival (deliveries) */
  eject?: boolean;
}

const BASE = {
  goTo(pt: PointRef, radius: number, o: GoToOpts): Objective {
    let mk = -1, held = 0, hint = '', run: Run | null = null;
    const needCar = (): Vehicle | null => (o.inVehicle && o.inVehicle !== true ? o.inVehicle() ?? null : null);
    return {
      text: () => (hint ? `${o.text}  ·  ${hint}` : o.text),
      start(r) { run = r; const p = P(pt); if (p && o.beam !== false) mk = r.markers.add(p.x, p.z, { color: o.color ?? YELLOW, height: lowY(p) ? 2.8 : 34, radius: Math.max(lowY(p) ? 1 : 2.2, radius * 0.7), y: lowY(p) }); },
      update(r, dt) {
        const p = P(pt);
        if (!p) return false;
        if (mk >= 0) r.markers.move(mk, p.x, p.z, lowY(p));
        const pl = r.game.player, v = pl.vehicle, want = needCar();
        hint = '';
        if (want && (want.destroyed || !present(want))) return `The ${carName(want)} got wrecked`;
        if (want && v !== want) { hint = `get back in the ${carName(want)}`; held = 0; return false; }
        if (o.inVehicle === true && !v) { hint = 'get a car'; held = 0; return false; }
        if (dist2(pl.position, p) > radius) { held = 0; return false; }
        if (o.onFoot && v) { hint = 'on foot (F)'; return false; }
        if (o.vehicleKind && v?.kind !== o.vehicleKind) { hint = 'wrong vehicle'; return false; }
        if (o.stop && v && Math.abs(v.speed) > 3) { hint = 'stop the vehicle'; held = 0; return false; }
        held += dt;
        if (o.hold && held < o.hold) { hint = `hold ${Math.ceil(o.hold - held)}`; return false; }
        if (o.eject && v) { pl.exit(); r.game.bus.emit('playerExitVehicle', { vehicle: v }); v.input = { throttle: 0, steer: 0, handbrake: true }; }
        return true;
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target() { const want = needCar(); if (present(want) && run && run.game.player.vehicle !== want) return want.position; return P(pt); },
    };
  },

  /** Get into a specific car (ref), any car of a kind (string) or any car at all (null). */
  /** `adopt`: the job takes the player's own car when it is the same model (called with it; then ref() must return it). */
  enterVehicle(ref: VehicleRef | string | null, text?: string, adopt?: (v: Vehicle) => void): Objective {
    let mk = -1, run: Run | null = null, cached: Vehicle | null = null, scanT = 0;
    const car = (): Vehicle | null => {
      if (typeof ref === 'function') return ref() ?? null;
      if (typeof ref === 'string' && run) {
        if (scanT <= 0 || !cached || cached.destroyed) {
          scanT = 1;
          let best: Vehicle | null = null, bd = 1e9;
          for (const v of run.game.vehicles) if (v.kind === ref && !v.destroyed && present(v)) { const d = v.position.distanceTo(run.game.player.position); if (d < bd) { bd = d; best = v; } }
          cached = best;
        }
        return cached;
      }
      return null;
    };
    /** sitting in a car of the same model that is not the one (traffic parks them next to each other) */
    const wrong = (): boolean => { if (typeof ref !== 'function' || !run) return false; const v = run.game.player.vehicle, c = car(); return !!v && !!c && v !== c && v.kind === c.kind; };
    return {
      text: () => wrong() ? `Nice ${carName(car())}, but the job needs the marked one: follow the arrow` : text ?? (typeof ref === 'string' ? `Find and steal a ${ref}` : ref ? `Get in the ${carName(car())}` : 'Get a car'),
      start(r) { run = r; mk = r.markers.add(0, 0, { kind: 'chevron', color: BLUE, follow: () => { const v = car(); return present(v) ? { x: v.position.x, y: v.position.y + 2.4, z: v.position.z } : null; } }); },
      update(r, dt) {
        scanT -= dt;
        const v = r.game.player.vehicle;
        if (adopt && v && !v.destroyed && wrong()) { adopt(v); return true; }
        if (typeof ref === 'function') { const c = car(); if (!present(c) || c.destroyed) return 'The car was destroyed'; return v === c; }
        if (typeof ref === 'string') return v?.kind === ref;
        return !!v;
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target: () => { const v = car(); return present(v) ? v.position : null; },
    };
  },

  /** Any car will do; `ref` is the one parked near by for it (marked with a chevron and the arrow). Losing that one fails nothing. */
  anyVehicle(ref: VehicleRef, text: string): Objective {
    let mk = -1;
    const at = () => { const v = ref(); return present(v) && !v.destroyed ? v.position : null; };
    return {
      text,
      start(r) { mk = r.markers.add(0, 0, { kind: 'chevron', color: BLUE, follow: () => { const p = at(); return p ? { x: p.x, y: p.y + 2.4, z: p.z } : null; } }); },
      update: (r) => !!r.game.player.vehicle && !r.game.player.vehicle.destroyed,
      end(r) { r.markers.remove(mk); mk = -1; },
      target: at,
    };
  },

  destroyVehicle(ref: VehicleRef, text: string): Objective { return O.destroyVehicles([ref], text); },

  /** Destroy every car in the list (marked with red chevrons). */
  destroyVehicles(refs: VehicleRef[], text: string): Objective {
    const mks: number[] = [];
    let run: Run | null = null;
    const left = () => refs.filter((f) => { const v = f(); return present(v) && !v.destroyed; });
    return {
      text: () => (refs.length > 1 ? `${text}  (${refs.length - left().length}/${refs.length})` : text),
      start(r) {
        run = r;
        for (const f of refs) mks.push(r.markers.add(0, 0, { kind: 'chevron', color: RED, follow: () => { const v = f(); return present(v) && !v.destroyed ? { x: v.position.x, y: v.position.y + 3, z: v.position.z } : { x: 0, y: -50, z: 0 }; } }));
      },
      update(r) {
        let alive = 0;
        for (const f of refs) {
          const v = f();
          if (!v) continue;
          if (!v.destroyed && !r.game.vehicles.includes(v)) return 'The target got away';
          if (!v.destroyed) alive++;
        }
        return alive === 0;
      },
      end(r) { for (const m of mks) r.markers.remove(m); mks.length = 0; },
      target() {
        if (!run) return null;
        const pp = run.game.player.position;
        let best: Vec | null = null, bd = 1e9;
        for (const f of left()) { const v = f()!; const d = v.position.distanceTo(pp); if (d < bd) { bd = d; best = v.position; } }
        return best;
      },
      meter: () => (refs.length > 1 ? { v: (refs.length - left().length) / refs.length, label: 'DESTROYED' } : null),
    };
  },

  /** Kill every gunman returned by list() (evaluated lazily, so spawn them in an earlier step). */
  /** `last`: the line for the last one standing (from where they are now); they also get a red blip on the map then. */
  eliminate(list: () => Gunman[], text: string, last?: (at: { x: number; z: number }) => string): Objective {
    const blip = { x: 0, z: 0, color: '#ff4a4a', size: 9, job: true };
    let one: Gunman | null = null;
    const mks = new Map<Gunman, number>();
    let run: Run | null = null;
    const alive = () => list().filter((g) => g.alive);
    return {
      text: () => { const l = list(); if (one?.alive && last) return `${text}  ·  ${last(one.position)}`; return `${text}  (${l.length - alive().length}/${l.length})`; },
      start(r) { run = r; },
      update(r) {
        for (const gm of list()) {
          if (gm.alive && !mks.has(gm)) mks.set(gm, r.markers.add(0, 0, { kind: 'chevron', color: RED, radius: 1.4, follow: () => ({ x: gm.position.x, y: gm.position.y + 2.5, z: gm.position.z }) }));
          if (!gm.alive && mks.has(gm)) { r.markers.remove(mks.get(gm)!); mks.delete(gm); }
        }
        const left = alive(); // (small lists: at most a handful of people)
        one = last && left.length === 1 && list().length > 1 ? left[0] : null;
        if (one) { blip.x = one.position.x; blip.z = one.position.z; r.game.frameBlips.push(blip); }
        return list().length > 0 && left.length === 0;
      },
      end(r) { for (const m of mks.values()) r.markers.remove(m); mks.clear(); },
      target() {
        if (!run) return null;
        const pp = run.game.player.position;
        let best: Vec | null = null, bd = 1e9;
        for (const gm of alive()) { const d = gm.position.distanceTo(pp); if (d < bd) { bd = d; best = gm.position; } }
        return best;
      },
      meter: () => { const l = list(); return l.length ? { v: (l.length - alive().length) / l.length, label: 'TARGETS DOWN' } : null; },
    };
  },

  /** Pick up glowing items scattered in the world (any order). */
  collect(items: Vec[], text: string, o: { radius?: number; color?: string; onCollect?: (r: Run, i: number) => void } = {}): Objective {
    const got = items.map(() => false);
    const mks: number[] = [];
    let run: Run | null = null;
    const n = () => got.filter(Boolean).length;
    return {
      text: () => `${text}  (${n()}/${items.length})`,
      start(r) { run = r; for (const it of items) mks.push(r.markers.add(it.x, it.z, { color: o.color ?? '#7dff8a', height: lowY(it) ? 2.6 : 9, radius: lowY(it) ? 0.9 : 1.3, y: lowY(it) })); },
      update(r) {
        const pl = r.game.player, rad = (o.radius ?? 2.2) + (pl.vehicle ? 2 : 0);
        items.forEach((it, i) => {
          if (got[i] || dist2(pl.position, it) > rad) return;
          got[i] = true;
          r.markers.remove(mks[i]); mks[i] = -1;
          r.toast('COLLECTED', `${n()} / ${items.length}`);
          r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
          o.onCollect?.(r, i);
        });
        return n() === items.length;
      },
      end(r) { for (const m of mks) r.markers.remove(m); },
      target() {
        if (!run) return null;
        const pp = run.game.player.position;
        let best: Vec | null = null, bd = 1e9;
        items.forEach((it, i) => { if (got[i]) return; const d = dist2(pp, it); if (d < bd) { bd = d; best = it; } });
        return best;
      },
      meter: () => ({ v: n() / items.length, label: 'COLLECTED' }),
    };
  },

  /** Deliver a car to a point (drive in, stop, get kicked out). */
  deliver(ref: VehicleRef, pt: PointRef, text: string, radius = 7): Objective {
    return O.goTo(pt, radius, { text, inVehicle: ref, stop: true, eject: true });
  },

  escapeWanted(text = 'Lose the cops'): Objective {
    let clear = 0;
    return {
      text: () => text,
      update(r, dt) { const w = r.game.wanted; if (w.level === 0) clear += dt; else clear = 0; return clear > 0.4; },
      meter: () => null,
    };
  },

  surviveFor(seconds: number, text: string): Objective {
    let t = 0;
    return { text, update(_r, dt) { t += dt; return t >= seconds; }, timeLeft: () => Math.max(0, seconds - t) };
  },

  reachSpeed(kmh: number, text: string): Objective {
    let cur = 0;
    return {
      text: () => text,
      update(r) { const v = r.game.player.vehicle; cur = v ? v.speedKmh : 0; return cur >= kmh; },
      meter: () => ({ v: Math.min(1, cur / kmh), label: `${Math.round(cur)} / ${kmh} KM/H` }),
    };
  },

  /** Background leash: fail if farther than dist from the point for more than grace seconds. */
  stayNear(ref: PointRef, dist: number, o: { grace?: number; reason?: string; warn?: string } = {}): Objective {
    let out = 0, d = 0;
    return {
      bg: true,
      text: () => (out > 0 ? o.warn ?? 'Get closer!' : ''),
      update(r, dt) {
        const p = P(ref);
        if (!p) return false;
        d = dist2(r.game.player.position, p);
        out = d > dist ? out + dt : 0;
        return out > (o.grace ?? 4) ? o.reason ?? 'You strayed too far' : false;
      },
      meter: () => (out > 0 ? { v: 1 - out / (o.grace ?? 4), label: o.warn ?? 'TOO FAR', danger: true } : null),
    };
  },

  /** Background: fail if closer than dist for more than grace seconds. */
  stayAwayFrom(ref: PointRef, dist: number, o: { grace?: number; reason?: string; warn?: string } = {}): Objective {
    let inside = 0;
    return {
      bg: true,
      text: () => (inside > 0 ? o.warn ?? 'Back off!' : ''),
      update(r, dt) {
        const p = P(ref);
        if (!p) return false;
        inside = dist2(r.game.player.position, p) < dist ? inside + dt : 0;
        return inside > (o.grace ?? 1.5) ? o.reason ?? 'You got too close' : false;
      },
      meter: () => (inside > 0 ? { v: 1 - inside / (o.grace ?? 1.5), label: o.warn ?? 'TOO CLOSE', danger: true } : null),
    };
  },

  /** Countdown. failOnExpire: background fail condition; otherwise a plain wait that completes. */
  timer(seconds: number, failOnExpire = true, text = ''): Objective {
    let t = 0;
    return {
      bg: failOnExpire,
      text,
      start() { t = 0; },
      update(_r, dt) { t += dt; if (t < seconds) return false; return failOnExpire ? 'Out of time' : true; },
      timeLeft: () => Math.max(0, seconds - t),
    };
  },

  losePoliceBefore(seconds: number, text = 'Lose the cops'): Objective {
    return O.all([O.escapeWanted(text), O.timer(seconds, true)]);
  },

  keepVehicleHealthAbove(ref: VehicleRef, n: number, label = 'VEHICLE'): Objective {
    return {
      bg: true,
      text: '',
      update() { const v = ref(); if (!v) return false; return v.destroyed || v.health < n ? `The ${carName(v)} is wrecked` : false; },
      meter: () => { const v = ref(); return v ? { v: Math.max(0, (v.health - n) / (100 - n)), label, danger: v.health < n + 20 } : null; },
    };
  },

  custom(text: string | (() => string), update: (r: Run, dt: number) => Status, extra: Partial<Objective> = {}): Objective {
    return { text, update, ...extra };
  },

  /** Mid-mission checkpoint: a failed attempt retries from here. restore() must rebuild anything earlier steps set up
   *  (spawned cars / craft, weapons); the player is put back where they stood when the checkpoint was reached. */
  checkpoint(label: string, restore?: (r: Run) => void): Objective { return { text: '', update(r) { r.checkpoint(label, restore); return true; } }; },

  call(fn: (r: Run) => void): Objective { return { text: '', update(r) { fn(r); return true; } }; },
  say(line: string): Objective { return O.call((r) => r.say(line)); },
  wait(seconds: number, text = ''): Objective { return O.timer(seconds, false, text); },

  /** Run objectives one after another (for nesting inside all(): e.g. checkpoints under one timer). */
  seq(list: Objective[]): Objective {
    let i = 0;
    const cur = () => list[i];
    return {
      text: () => (cur() ? textOf(cur()) : ''),
      start(r) { i = 0; list[0]?.start?.(r); },
      update(r, dt) {
        // resolve consecutive instant steps in one frame
        for (let guard = 0; guard < 8 && i < list.length; guard++) {
          const s: Status = list[i].update(r, dt);
          if (s !== true) return s;
          list[i].end?.(r);
          i++;
          r.ping();
          if (i < list.length) list[i].start?.(r);
        }
        return i >= list.length;
      },
      end(r) { cur()?.end?.(r); },
      target: () => cur()?.target?.() ?? null,
      meter: () => cur()?.meter?.() ?? null,
      timeLeft: () => cur()?.timeLeft?.() ?? null,
    };
  },

  /** Run objectives in parallel; done when every non-background child is done; any failure fails. */
  all(list: Objective[], text?: string): Objective {
    const done = new Set<Objective>();
    const live = () => list.filter((c) => !done.has(c));
    return {
      text: () => {
        const main = live().find((c) => !c.bg);
        const warn = live().filter((c) => c.bg).map(textOf).filter(Boolean).join('  ·  ');
        const base = text ?? (main ? textOf(main) : '');
        return warn ? `${base}  ·  ${warn}` : base;
      },
      start(r) { done.clear(); for (const c of list) c.start?.(r); },
      update(r, dt) {
        let allDone = true;
        for (const c of list) {
          if (done.has(c)) continue;
          const s: Status = c.update(r, dt);
          if (typeof s === 'string') return s;
          if (s === true) { done.add(c); c.end?.(r); if (!c.bg) r.ping(); } else if (!c.bg) allDone = false;
        }
        return allDone;
      },
      end(r) { for (const c of live()) c.end?.(r); },
      target() { for (const c of live()) if (!c.bg) { const t = c.target?.(); if (t) return t; } for (const c of live()) { const t = c.target?.(); if (t) return t; } return null; },
      meter() { for (const c of live()) { const m = c.meter?.(); if (m && m.danger) return m; } for (const c of live()) { const m = c.meter?.(); if (m) return m; } return null; },
      timeLeft() { for (const c of live()) { const t = c.timeLeft?.(); if (t != null) return t; } return null; },
    };
  },
};

/** Full vocabulary: ground (BASE) + air / sea (AIR) + aliases. */
export const O = { ...BASE, ...AIR };
