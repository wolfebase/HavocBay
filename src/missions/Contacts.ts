/**
 * The people who give out the jobs, as real persons at their start points: they look at whoever comes near, talk while their line is on the screen,
 * and turn away when a job is left lying. During a talk the camera looks over a shoulder at the one who speaks (shot(), called by Game after its own camera).
 * They have no collider: nobody can run them over, shoot them or get stuck on them. They step out of the way and walk back to their spot.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { CharacterModel, MODELS, type Look } from '../entities/CharacterModel';
import { groundY, P, type Vec } from './Geo';
import { CONTACTS } from './content/contacts';
import type { MissionDef } from './types';
import { ContactTags } from './ContactTags';

const base: Look = { skin: 0xd6b394, hair: null, hairColor: 0x2a1b12, top: 0xe9e9ea, bottom: 0x1b1f27, shoes: 0x15151a, sleeves: 'long', legs: 'long', jacket: null, hat: null, shades: false };
const who = (female: boolean, l: Partial<Look>) => ({ female, look: { ...base, ...l } as Look });
/** one fixed look per character: the contacts by key, others by the name on their dialogue card */
export const CAST: Record<string, { female: boolean; look: Look }> = {
  vex: who(true, { skin: 0xbd9473, hair: 'Hair_BuzzedFemale', hairColor: 0xd23fb4, top: 0x17171c, jacket: 0xc22a9c, sleeveColor: 0x1c1c22, shirt: true, bottom: 0x16161a, shoes: 0xeeeeee }), // racing jacket
  brisk: who(false, { skin: 0xe9d0bb, hair: 'Hair_Buzzed', hairColor: 0xdcdcdc, beard: true, top: 0xd9d2c0, shirt: true, jacket: 0x1f2c44, coat: true, bottom: 0x3a3a3a, shoes: 0x3a2a1c, hat: 'beanie', hatColor: 0xd98a1e }), // old sailor
  doc: who(true, { skin: 0x93694d, hair: 'Hair_Buns', hairColor: 0x15110f, top: 0x3f9a72, shirt: true, jacket: 0xeef1f0, coat: true, bottom: 0x3f9a72, shoes: 0xf0f0ee }), // white coat over scrubs
  lux: who(true, { skin: 0xf6e8dd, hair: 'Hair_Long', hairColor: 0xe4e0d4, top: 0x14506e, dress: true, sleeves: 'none', skirt: 0.55, tight: true, street: true, bottom: 0x14506e, shoes: 0x15151a, bag: 'bag', bagColor: 0xd8c27a }), // evening dress, plain and slim (the pattern follows from the colours: look again after a change)
  hollis: who(false, { skin: 0xd6b394, hair: null, beard: true, hairColor: 0x8c5a2b, top: 0x8a2f2f, shirt: true, jacket: 0x7a5a34, bottom: 0x2f3b52, shoes: 0x4a3426, hat: 'sun', hatColor: 0xc9ab6a }), // farmer
  marisol: who(true, { skin: 0xbd9473, hair: 'Hair_Long', hairColor: 0x2a1b12, top: 0xf6efe4, shirt: true, jacket: 0xe0607e, skirt: 0.45, tight: true, bottom: 0x2a2f3a, shoes: 0x15151a, accColor: 0xd9b24a }), // hotel front desk
  ace: who(false, { skin: 0x684836, hair: 'Hair_Buzzed', hairColor: 0x15110f, top: 0xe8e0c8, shirt: true, jacket: 0x5a3a22, bottom: 0x7d7258, shoes: 0x3a2a1c, shades: true }), // flying jacket
  corva: who(true, { skin: 0xe9d0bb, hair: 'Hair_SimpleParted', hairColor: 0xb9b9bd, top: 0xcfc4d8, shirt: true, jacket: 0x4d2a66, coat: true, bottom: 0x1c1820, shoes: 0x120f0e }), // long violet coat, short grey hair
  wren: who(false, { skin: 0xf6e8dd, hair: 'Hair_SimpleParted', hairColor: 0x8d8d8d, top: 0xf2f2f2, shirt: true, jacket: 0x39474b, bottom: 0x39474b, shoes: 0x120f0e, tie: 'tie', accColor: 0x7fc4b4 }), // the developer's suit
  'Tide & Thread boutique': who(true, { skin: 0xf6e8dd, hair: 'Hair_Long', hairColor: 0x8a3a1c, top: 0x1f7a78, dress: true, skirt: 0.42, bottom: 0x1f7a78, shoes: 0x15151a }),
  'Volt Rush stall': who(false, { skin: 0x93694d, hair: 'Hair_SimpleParted', hairColor: 0x15110f, top: 0xd9d03a, sleeves: 'short', bottom: 0x232b3a, shoes: 0xeeeeee, hat: 'cap', hatColor: 0x20242b }),
};

const MAX = IS_MOBILE ? 1 : 2, NEAR = 60, GONE = 90;
const ang = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const toward = (from: Vec, to: Vec) => Math.atan2(to.x - from.x, to.z - from.z);

/** which way "behind the ring" is: away from the road beside this pavement. 0,0 = not on a pavement of the grid (any side will do); null = in the road */
export function behind(at: Vec, half = 6): { x: number; z: number } | null {
  if (Math.max(Math.abs(at.x), Math.abs(at.z)) > half * P + 14) return { x: 0, z: 0 };
  const ox = at.x - Math.round(at.x / P) * P, oz = at.z - Math.round(at.z / P) * P, ax = Math.abs(ox), az = Math.abs(oz);
  if (Math.min(ax, az) < 9) return null;
  if (ax <= 14 && ax <= az) return { x: Math.sign(ox), z: 0 };
  return az <= 14 ? { x: 0, z: Math.sign(oz) } : { x: 0, z: 0 };
}
/** places to try for somebody at `at`, best first */
export function* around(at: Vec, n: { x: number; z: number }, free = false) {
  const a0 = Math.atan2(n.x, n.z), any = free || (!n.x && !n.z);
  for (const r of [1.3, 1.5, 1.0]) for (const a of any ? [0, 0.7, -0.7, 1.4, -1.4, 2.2, -2.2, 3.1] : [0, 0.5, -0.5, 1, -1, 1.4, -1.4]) yield { x: at.x + Math.sin(a0 + a) * r, z: at.z + Math.cos(a0 + a) * r };
}
/** over the shoulder of `near` at the face of `far`; side +1 / -1 is measured on the line player -> contact, so both shots stay on one side of it */
export function overShoulder(near: Vec, far: Vec, side: number, out: { x: number; z: number }) {
  const d = Math.hypot(far.x - near.x, far.z - near.z) || 1, ax = (far.x - near.x) / d, az = (far.z - near.z) / d;
  out.x = near.x - ax * 1.15 - az * 0.75 * side; out.z = near.z - az * 1.15 + ax * 0.75 * side;
}

interface Spot { at: Vec; defs: MissionDef[] }
interface Person { key: string; spot: Vec; x: number; y: number; z: number; hx: number; hz: number; yaw: number; hyaw: number; model: CharacterModel; away: number; summoned: boolean; busyT: number; turn: { x: number; z: number } | null }
const ROT = { x: 0, y: 0, z: 0, w: 1 };
const fixed = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };

export class Contacts {
  readonly here: Person[] = [];
  /** somebody has just come (Missions.ts: have the face ready) */
  onNear: ((key: string) => void) | null = null;
  private tags = new ContactTags();
  private spots = new Map<string, Spot[]>();
  private no = new Map<string, number>(); // start points where nobody fits, and when to look again
  private tick = 0;
  private cap = new RAPIER.Capsule(0.55, 0.3);
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  // the talk
  private speaker = '';
  private last = '';       // whoever spoke last that is not the player
  private offered = '';
  // the camera
  private k = 0; private live = false; private side = 1; private shotKey = ''; private ok = false;
  private pos = new THREE.Vector3(); private look = new THREE.Vector3(); private pos0 = new THREE.Vector3(); private look0 = new THREE.Vector3(); private from = new THREE.Vector3(); private to = new THREE.Vector3(); private o = { x: 0, z: 0 };

  constructor(private game: Game, private ms: { defs: MissionDef[]; run: any; hud: { voice: string }; unlocked(d: MissionDef): boolean; isDone(id: string): boolean }) {
    for (const d of ms.defs) if (d.kind !== 'trial' && CAST[d.contact]) {
      let l = this.spots.get(d.contact); if (!l) this.spots.set(d.contact, (l = []));
      const s = l.find((q) => Math.hypot(q.at.x - d.giver.x, q.at.z - d.giver.z) < 3);
      if (s) s.defs.push(d); else l.push({ at: d.giver, defs: [d] });
    }
    game.bus.on('mission', (e: any) => {
      if (e.kind === 'offer') this.offered = this.contactOf(e.id);
      else if (e.kind === 'start') this.offered = '';
      else if (e.kind === 'abandon') this.turnAway(this.contactOf(e.id));
    });
  }
  private contactOf(id: string): string { return this.ms.defs.find((d) => d.id === id)?.contact ?? ''; }
  private turnAway(key: string) { const p = this.find(key); if (p) p.away = 7; }
  private find(key: string) { for (const p of this.here) if (p.key === key) return p; return null; }

  // ---------------------------------------------------------------- places
  /** height of the floor under (x, z) if a person fits there, else null */
  private fits(x: number, z: number, from: number, len: number): number | null {
    const w = this.game.world, own = (this.game.player as any).collider as RAPIER.Collider | undefined, r = this.ray;
    r.origin.x = x; r.origin.y = from; r.origin.z = z; r.dir.x = 0; r.dir.y = -1; r.dir.z = 0;
    const h = w.castRay(r, len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, own, undefined, fixed);
    if (!h || h.timeOfImpact < 0.05) return null;
    const y = from - h.timeOfImpact; let hit = false;
    w.intersectionsWithShape({ x, y: y + 0.97, z }, ROT, this.cap, () => { hit = true; return false; }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, own);
    return hit ? null : y;
  }
  private clear(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const r = this.ray, dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz); if (d < 0.01) return true;
    r.origin.x = ax; r.origin.y = ay; r.origin.z = az; r.dir.x = dx / d; r.dir.y = dy / d; r.dir.z = dz / d;
    return !this.game.world.castRay(r, d, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, fixed);
  }
  private place(at: Vec, n: { x: number; z: number }, from: number, len: number, free: boolean) {
    for (const c of around(at, n, free)) {
      if (this.here.some((p) => Math.hypot(p.hx - c.x, p.hz - c.z) < 1)) continue;
      const y = this.fits(c.x, c.z, from, len);
      if (y !== null && this.clear(at.x, y + 1, at.z, c.x, y + 1, c.z)) return { x: c.x, y, z: c.z };
    }
    return null;
  }

  // ---------------------------------------------------------------- who is here
  private add(key: string, spot: Vec, s: { x: number; y: number; z: number }, yaw: number, summoned: boolean) {
    const c = CAST[key], model = new CharacterModel(MODELS[c.female ? 'woman' : 'man']);
    model.applyLook(c.look);
    model.object.position.set(s.x, s.y, s.z); model.object.rotation.y = yaw;
    model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
    this.game.gfx.scene.add(model.object);
    this.here.push({ key, spot, x: s.x, y: s.y, z: s.z, hx: s.x, hz: s.z, yaw, hyaw: yaw, model, away: 0, summoned, busyT: 0, turn: null });
    this.onNear?.(key);
  }
  private drop(p: Person) {
    this.here.splice(this.here.indexOf(p), 1);
    this.game.gfx.scene.remove(p.model.object);
    p.model.object.traverse((o) => { (o as THREE.SkinnedMesh).skeleton?.dispose(); }); // geometry and textures are shared by all people
  }

  /** the start point where this contact waits: one with an open job first, then the nearest */
  private spotOf(l: Spot[], px: number, pz: number): Vec | null {
    let best: Vec | null = null, bd = 1e9;
    for (const s of l) {
      let open = false, any = false;
      for (const d of s.defs) if (this.ms.unlocked(d)) { any = true; if (!this.ms.isDone(d.id)) open = true; }
      if (!any) continue;
      const d = Math.hypot(s.at.x - px, s.at.z - pz) + (open ? 0 : 5000);
      if (d < bd) { bd = d; best = s.at; }
    }
    return best;
  }

  private choose(talking: boolean) {
    const g = this.game, pp = g.player.position, px = pp.x, pz = pp.z, now = g.time;
    for (let i = this.here.length - 1; i >= 0; i--) {
      const p = this.here[i], d = Math.hypot(p.hx - px, p.hz - pz);
      if (d > (p.summoned && !talking ? 25 : GONE)) this.drop(p);
    }
    if (talking || (g as any).flying) return;
    const want: { key: string; at: Vec; d: number }[] = [];
    const put = (key: string, at: Vec) => { const old = this.find(key), a = old ? old.spot : at, d = Math.hypot(a.x - px, a.z - pz); if (d < (old ? GONE : NEAR)) want.push({ key, at: a, d: old ? d - 8 : d }); };
    for (const [key, l] of this.spots) {
      const run = this.ms.run, s = run?.def.contact === key ? run.def.giver : this.spotOf(l, px, pz);
      if (s) put(key, s);
    }
    for (const s of (this.ms.run?.vars.stands ?? []) as { name: string; at: Vec }[]) if (CAST[s.name]) put(s.name, s.at); // people of the running job
    want.sort((a, b) => a.d - b.d);
    for (const p of [...this.here]) if (want.findIndex((w) => w.key === p.key) >= MAX || !want.some((w) => w.key === p.key) && !p.summoned) this.drop(p);
    for (let i = 0; i < want.length && i < MAX; i++) {
      const w = want[i]; if (this.find(w.key) || this.here.length >= MAX || (this.no.get(w.key) ?? 0) > now) continue;
      const n = behind(w.at); let s = null;
      if (n) {
        const h = g.city.heightAt(w.at.x, w.at.z), top = w.at.y ?? (h < -0.6 ? 5 : Math.max(groundY(w.at.x, w.at.z), h) + 1.2); // over water: the pier or deck there
        s = this.place(w.at, n, top, h < -0.6 ? 5 : 2.4, false);
      }
      if (!s) { this.no.set(w.key, now + 5); continue; }
      this.add(w.key, w.at, s, n && (n.x || n.z) ? Math.atan2(-n.x, -n.z) : toward(s, w.at), false);
    }
  }

  /** the one who speaks must be there: also on the boat, in a yard or at a dock where they do not usually wait */
  private summon(key: string) {
    const g = this.game, pp = g.player.position, p = this.find(key);
    if (!CAST[key] || !(this.ms.run || (g as any).dialogue?.people) || g.player.vehicle) return;
    if (p) { if (Math.hypot(p.x - pp.x, p.z - pp.z) < 8 && Math.abs(p.y - pp.y) < 2) return; this.drop(p); }
    while (this.here.length >= MAX) this.drop(this.here.find((q) => q.key !== this.last) ?? this.here[0]);
    const f = g.player.facing, s = this.place(pp, { x: Math.sin(f), z: Math.cos(f) }, pp.y + 1.2, 2.4, true);
    if (s) { this.add(key, { x: s.x, z: s.z }, s, toward(s, pp), true); this.shotKey = ''; if (this.k > 0) this.k = 1; }
  }

  /** nobody else stands about within 3 m of a waiting contact: they walk on (walkers go around them: PedAvoid.ts) */
  private makeRoom() {
    const ps = (this.game as any).pedestrians as { peds: { position: THREE.Vector3; state: string; alive: boolean; room: number; act: string }[]; beh: { end(p: unknown): void } } | undefined;
    if (!ps || !this.here.length) return;
    for (const q of ps.peds) if (q.alive && q.state === 'idle' && q.room < 0 && q.act !== 'perform') for (const p of this.here) {
      const dx = q.position.x - p.x, dz = q.position.z - p.z; if (dx * dx + dz * dz < 9 && Math.abs(q.position.y - p.y) < 2) { ps.beh.end(q); break; }
    }
  }

  // ---------------------------------------------------------------- per frame
  update(dt: number) {
    const g = this.game, pl = g.player, pp = pl.position, dlg = (g as any).dialogue, line = dlg?.now as { who: string } | null | undefined;
    const talking = !!line, sp = line?.who ?? '';
    this.tick -= dt;
    if (this.tick <= 0) { this.tick = 0.4; this.choose(talking); this.makeRoom(); }
    if (sp !== this.speaker) {
      this.speaker = sp;
      if (!sp) { this.last = ''; for (const p of this.here) p.turn = null; } else if (sp !== 'player') { this.summon(sp); this.last = sp; }
    }
    if (this.offered && !talking) { const p = this.find(this.offered); if (!p) this.offered = ''; else if (!this.ms.run && Math.hypot(p.hx - pp.x, p.hz - pp.z) > 6.5) { p.away = 6; this.offered = ''; } }
    for (const p of this.here) this.live1(p, dt, talking, sp, !!dlg?.typing);
    const o = talking ? this.other() : null;
    if (o && !pl.vehicle) pl.facing += ang(toward(pp, o) - pl.facing) * Math.min(1, 8 * dt);
    if (o && !this.find(this.last)) { const m = (o as any).model as CharacterModel | undefined; if (m) { m.object.rotation.y = toward(o, pp); m.locomote(0); m.update(dt); } } // a person the job brought along (Runner.ts)
    this.live = !!o && !pl.vehicle && !g.dead;
  }

  private other(): { x: number; y: number; z: number } | null {
    const p = this.last ? this.find(this.last) : null, pp = this.game.player.position;
    const o = p ?? (this.ms.run?.vars.keeper as { x: number; y: number; z: number } | undefined);
    return o && Math.hypot(o.x - pp.x, o.z - pp.z) < 8 && Math.abs(o.y - pp.y) < 2 ? o : null;
  }

  private live1(p: Person, dt: number, talking: boolean, sp: string, typing: boolean) {
    const g = this.game, pl = g.player, car = pl.vehicle, q = car ? car.position : pl.position;
    const dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz), mine = talking && p.key === this.last && d < 8;
    if (p.away > 0) p.away -= dt;
    // where to: beside the player in a talk, out of the way of a walker or a car, else home
    let tx = p.hx, tz = p.hz, v = 1.4;
    const gap = car ? car.spec.hz + 1.4 : 0.8;
    if (mine && p.turn) { tx = p.turn.x; tz = p.turn.z; }
    else if (mine) { const r = d > 2.2 ? 1.7 : d < 1.2 ? 1.4 : 0; if (r) { const s = d > 0.05 ? r / d : 0; tx = q.x + (s ? dx * s : r); tz = q.z + dz * s; } else { tx = p.x; tz = p.z; } }
    else if (d < gap) { const a = d > 0.05 ? Math.atan2(dx, dz) : p.hyaw + Math.PI; tx = p.x + Math.sin(a) * 1.2; tz = p.z + Math.cos(a) * 1.2; v = car ? 5 : 2.4; p.busyT = 0.8; }
    else if (p.busyT > 0 || Math.hypot(p.hx - q.x, p.hz - q.z) < gap + 0.5) { p.busyT -= dt; tx = p.x; tz = p.z; } // waits until the way back is free
    let sx = tx - p.x, sz = tz - p.z, m = Math.hypot(sx, sz), sped = 0;
    if (m > 0.06) {
      const l = Math.min(m, v * dt); sx /= m; sz /= m;
      if (this.clear(p.x, p.y + 0.6, p.z, p.x + sx * (l + 0.35), p.y + 0.6, p.z + sz * (l + 0.35))) { p.x += sx * l; p.z += sz * l; sped = v; }
    }
    const near = d < 6 && !car || mine;
    const want = p.away > 0 && !mine ? toward(p, q) + 2.4 : sped && !mine ? Math.atan2(sx, sz) : near ? toward(p, q) : p.hyaw;
    p.yaw += ang(want - p.yaw) * Math.min(1, 5 * dt);
    const o = p.model; o.object.position.set(p.x, p.y, p.z); o.object.rotation.y = p.yaw;
    o.talk = mine ? sp === p.key && typing : !talking && d < 12 && !!this.ms.hud.voice && this.ms.hud.voice === (CONTACTS as Record<string, { name: string }>)[p.key]?.name;
    o.locomote(sped); o.update(dt);
  }

  // ---------------------------------------------------------------- camera
  private head(p: { x: number; y: number; z: number }, out: THREE.Vector3) { return out.set(p.x, p.y + 1.6, p.z); }
  private aimShot(o: { x: number; y: number; z: number }, side: number, back: boolean): boolean {
    const pp = this.game.player.position, a = back ? o : pp, b = back ? pp : o;
    overShoulder(a, b, back ? -side : side, this.o);
    this.head(a, this.from); this.head(b, this.to); this.pos.set(this.o.x, this.from.y + 0.08, this.o.z);
    this.look.copy(this.to).lerp(this.from, 0.12); this.look.y -= 0.32; // the faces above the middle: the text is below
    const c = this.pos, ux = c.x - this.from.x, uz = c.z - this.from.z; // a little farther than the camera, so that it does not touch the wall
    return this.clear(this.from.x, this.from.y, this.from.z, c.x + ux * 0.2, c.y, c.z + uz * 0.2) && this.clear(c.x, c.y, c.z, this.to.x, this.to.y, this.to.z);
  }

  private both(o: { x: number; y: number; z: number }, side: number) { return this.aimShot(o, side, false) && this.aimShot(o, side, true); }
  /** a wall behind one of them: the contact walks round the player until both can be seen; returns the camera's side, 0 = no such place */
  private turnPair(): number {
    const p = this.last ? this.find(this.last) : null, pp = this.game.player.position; if (!p || p.turn) return 0;
    const a0 = Math.atan2(p.x - pp.x, p.z - pp.z);
    for (const a of [1.57, -1.57, 1.05, -1.05, 2.1, -2.1]) {
      const x = pp.x + Math.sin(a0 + a) * 1.7, z = pp.z + Math.cos(a0 + a) * 1.7, y = this.fits(x, z, p.y + 1.2, 2.4);
      if (y === null || Math.abs(y - p.y) > 0.25 || !this.clear(pp.x, p.y + 1, pp.z, x, p.y + 1, z)) continue;
      const at = { x, y: p.y, z }; for (const s of [1, -1]) if (this.both(at, s)) { p.turn = { x, z }; return s; }
    }
    return 0;
  }

  /** passers-by who stand in the picture are not drawn while it lasts */
  private hidden: { model: CharacterModel }[] = [];
  private clearView(o: { x: number; z: number } | null) {
    const all = (this.game as any).pedestrians?.peds as { position: THREE.Vector3; model: CharacterModel; room: number }[] | undefined; if (!all) return;
    const c = this.pos, pp = this.game.player.position;
    for (let i = this.hidden.length - 1; i >= 0; i--) { const q = this.hidden[i]; const here = all.includes(q as any); if (!o || !here) { if (here) q.model.object.visible = true; this.hidden.splice(i, 1); } }
    if (!o || this.k < 1) return;
    for (const q of all) {
      if (!q.model.object.visible) continue;
      const x = q.position.x, z = q.position.z;
      if (Math.hypot(x - c.x, z - c.z) < 1.8 || Math.hypot(x - o.x, z - o.z) < 2.2 || Math.hypot(x - pp.x, z - pp.z) < 1.6) { q.model.object.visible = false; this.hidden.push(q); }
    }
  }

  /** after the game placed its own camera: the talk's view over it, blended in and out; a cut when the other one speaks */
  shot(dt: number) {
    this.tags.update(this.game, this.here, this.live || !!this.speaker, dt);
    if (this.hidden.length && !this.live) this.clearView(null);
    if (!this.live && this.k <= 0) return;
    const g = this.game, cam = g.gfx.camera, pp = g.player.position, o = this.live ? this.other() : null;
    if (Math.hypot(cam.position.x - pp.x, cam.position.z - pp.z) > 16) { this.k = 0; this.shotKey = ''; if (this.hidden.length) this.clearView(null); return; } // the show's camera is somewhere else
    if (o) {
      const back = this.speaker === 'player', key = this.last + (back ? '<' : '>');
      if (key !== this.shotKey) {
        if (!this.shotKey || !this.ok) { this.side = this.both(o, 1) ? 1 : this.both(o, -1) ? -1 : this.turnPair() || (this.aimShot(o, 1, false) ? 1 : -1); }
        this.shotKey = key; this.ok = false;
      }
      this.pos0.copy(this.pos); this.look0.copy(this.look);
      this.ok = this.aimShot(o, this.side, back) || (back && this.aimShot(o, this.side, false)); // no room behind them: stay with the first view
      if (!this.ok) { this.pos.copy(this.pos0); this.look.copy(this.look0); } // no room at all: back to the ordinary camera
    } else { this.shotKey = ''; this.ok = false; }
    this.k = Math.max(0, Math.min(1, this.k + (this.ok ? dt / 0.45 : -dt / 0.3)));
    if (this.k <= 0) return;
    if (o && this.ok) this.clearView(o);
    const e = this.k * this.k * (3 - 2 * this.k);
    cam.position.lerp(this.pos, e);
    this.to.copy((g as any).camTarget).lerp(this.look, e); cam.lookAt(this.to);
    const f = 62 + (46 - 62) * e; if (Math.abs(cam.fov - f) > 0.05) { cam.fov = f; cam.updateProjectionMatrix(); }
  }

  debug() { return { active: this.here.length > 0, visible: this.here.length > 0, people: this.here.map((p) => `${p.key} ${p.x.toFixed(1)},${p.y.toFixed(2)},${p.z.toFixed(1)}`), talk: this.last, shot: this.shotKey, k: +this.k.toFixed(2), ok: this.ok }; }
}
