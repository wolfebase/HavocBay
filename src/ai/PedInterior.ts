import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Pedestrians } from './Pedestrians';
import type { Ped } from './PedTypes';
import { addFloor } from './PedTypes';
import { rnd } from './PedCommon';
import { interiorSpots } from '../world/Interiors';

/** Clerks and a few customers inside the walk-in interiors (Pelican Pantry, Starlite Diner, Hotel Fortuna lobby).
 *  Spawned (tag 9200) whenever the player is within 60 m of the room; they never leave the room unless gunfire makes them run for the door. */
interface Slot { x: number; y: number; z: number; yaw: number; kind: 'clerk' | 'sit' | 'stand' | 'dance' | 'chef'; role: string }
interface Room { id: string; name: string; floor: number; door: [number, number, number]; slots: Slot[] }
const IDS: Record<string, string> = { 'Pelican Pantry': 'pantry', 'Starlite Diner': 'diner', 'Hotel Fortuna Lobby': 'lobby', 'Thread & Tide': 'threads', 'Brass & Barrel': 'guns', 'Club Marea': 'club' };
type Spot = { id?: string; name: string; clerk: number[]; door: number[]; bounds: number[]; seats?: Float32Array; browse?: Float32Array };

export class PedInterior {
  rooms: Room[] = [];
  private builtN = -1;
  private slow = 0;
  private shotT = -99;
  private pend = new Map<number, number>();
  clerks = 0; patrons = 0; dancing = 0;

  constructor(private game: Game, private ps: Pedestrians) {
    game.bus.on('shot', (e) => { if (e.from.distanceToSquared(game.player.position) < 90 * 90) this.shotT = game.time; });
  }

  private pick(arr: Float32Array | undefined, n: number): number[][] {
    const out: number[][] = [];
    if (!arr || arr.length < 4) return out;
    const cnt = Math.floor(arr.length / 4), step = Math.max(1, Math.floor(cnt / n)), off = (Math.random() * step) | 0;
    for (let i = 0; i < n && off + i * step < cnt; i++) { const k = (off + i * step) * 4; out.push([arr[k], arr[k + 1], arr[k + 2], arr[k + 3]]); }
    return out;
  }

  /** (re)build slot lists once the interiors exist */
  private build() {
    const spots = interiorSpots() as Spot[];
    if (spots.length === this.builtN) return;
    this.builtN = spots.length;
    this.rooms = spots.map((s, i) => {
      const b = s.bounds, floor = s.door[1];
      addFloor('room' + i, b[0], b[3], b[2], b[5], floor);
      const id = s.id ?? IDS[s.name] ?? s.name;
      const slots: Slot[] = [{ x: s.clerk[0], y: s.clerk[1], z: s.clerk[2], yaw: s.clerk[3], kind: 'clerk', role: id }];
      const club = id === 'club' || id === 'casino-boat-below';
      const feet = (y: number) => (y - floor > 0.3 ? y - 0.45 : y);
      const seats = this.pick(s.seats, 2), browse = this.pick(s.browse, club ? 4 : 3 - Math.min(2, seats.length));
      // seats: y is the floor (stool / booth / sofa positions), so the sit clip is played at floor level (feet() only guards a raised-seat export)
      const prole = club ? 'clubwear' : '';
      for (const q of seats) slots.push({ x: q[0], y: feet(q[1]), z: q[2], yaw: q[3], kind: 'sit', role: prole });
      for (const q of browse) slots.push({ x: q[0], y: q[1], z: q[2], yaw: q[3], kind: club ? 'dance' : 'stand', role: prole });
      if (id === 'diner') { const c = s.clerk; slots.push({ x: c[0] + Math.cos(c[3]) * 1.5, y: c[1], z: c[2] - Math.sin(c[3]) * 1.5, yaw: c[3], kind: 'chef', role: 'chef' }); }
      if (slots.length === 1) {
        // no seats / browse export: one customer at the counter, facing the clerk
        const sx = Math.sin(s.clerk[3]), cz = Math.cos(s.clerk[3]);
        slots.push({ x: s.clerk[0] + sx * 1.9, y: s.clerk[1], z: s.clerk[2] + cz * 1.9, yaw: s.clerk[3] + Math.PI, kind: 'stand', role: '' });
      }
      return { id, name: s.name, floor, door: [s.door[0], s.door[1], s.door[2]] as [number, number, number], slots };
    });
  }

  update(dt: number) {
    const g = this.game, pp = g.player.position;
    // body language every frame (few peds): face the player within 5 m, dancers dance, clerks put their hands up when aimed at
    const w = (g as any).weapons, aiming = !!w?.aiming && !g.dead && !g.player.vehicle, fx = Math.sin(g.player.facing), fz = Math.cos(g.player.facing);
    let dn = 0;
    for (const p of this.ps.peds) {
      if (p.room < 0 || p.state !== 'idle' || (p.act !== 'stand' && p.act !== 'sit')) continue;
      const dx = pp.x - p.position.x, dz = pp.z - p.position.z, d2 = dx * dx + dz * dz;
      if (p.standKind === 'dancer') {
        dn++;
        p.dnT -= dt;
        if (p.dnT <= 0 || !p.model.dancing) {
          p.model.dance(2 + (((p.slot + ((Math.random() * 3) | 0)) % 3)), 120); p.dnK = 2; p.dnT = rnd(8, 20);
          p.ryaw = this.rooms[p.room]?.slots[p.slot]?.yaw + rnd(-0.7, 0.7);
        }
        p.lookYaw = p.ryaw;
        const t = g.time * 0.35 + p.phase;
        p.position.x = p.lx + Math.sin(t) * 0.35; p.position.z = p.lz + Math.cos(t * 0.8) * 0.3;
        continue;
      }
      if (p.standKind === 'clerk') {
        const d = Math.sqrt(d2), aimed = aiming && d < 10 && d > 0.3 && (-dx * fx - dz * fz) / d > 0.9; // player faces the clerk
        const want = aimed || p.hands;
        if (want && !(p.model.dancing && p.dnK === 3)) { p.model.dance(3, 24); p.dnK = 3; if (aimed) this.ps.beh.say(p, ['Easy, easy!', 'Take what you want!', "Don't shoot!"][(Math.random() * 3) | 0]); }
        else if (!want && p.dnK === 3) { p.model.dance(0); p.dnK = 0; }
      }
      p.lookYaw = d2 < 25 && Math.abs(pp.y - p.position.y) < 3 ? Math.atan2(dx, dz) : p.ryaw;
    }
    this.dancing = dn;
    this.slow -= dt;
    if (this.slow > 0) return;
    this.slow = 1;
    this.build();
    let clerks = 0, patrons = 0;
    const have = new Map<number, number>();
    for (const p of this.ps.peds) {
      if (p.room < 0) continue;
      have.set(p.room * 16 + p.slot, 1);
      if (p.standKind === 'clerk') clerks++; else patrons++;
    }
    this.clerks = clerks; this.patrons = patrons;
    const q = this.ps.beh.queue;
    const night = g.gfx.timeOfDay >= 19 || g.gfx.timeOfDay < 4;
    for (let i = 0; i < this.rooms.length; i++) {
      const R = this.rooms[i], c = R.slots[0];
      if ((c.x - pp.x) ** 2 + (c.z - pp.z) ** 2 > 3600 || q.length > 24) continue;
      for (let k = 0; k < R.slots.length; k++) {
        if (R.id === 'club' && !night && k > 2) continue; // by day only the bartender and a couple of guests
        const key = i * 16 + k;
        if (have.has(key) || g.time - (this.pend.get(key) ?? -9) < 4) continue;
        this.pend.set(key, g.time);
        const S = R.slots[k];
        q.unshift({ tag: 9200, x: S.x, z: S.z, yaw: S.yaw, kind: S.kind === 'clerk' || S.kind === 'chef' ? 'business' : this.ps.beh.lookFor(S.x, S.z), role: S.role, expire: g.time + 4, setup: (p) => {
          p.room = i; p.slot = k; p.ryaw = S.yaw; p.position.y = S.y; p.position.x = S.x; p.position.z = S.z;
          p.standKind = S.kind === 'clerk' ? 'clerk' : S.kind === 'dance' ? 'dancer' : 'patron';
          p.lx = S.x; p.lz = S.z;
          if (S.kind === 'sit') this.ps.beh.setAct(p, 'sit', 1e9, S.yaw, 'sit'); else this.ps.beh.setAct(p, 'stand', 1e9, S.yaw);
        } });
      }
    }
  }

  /** scare() / the end of a cower reached a room ped: after gunfire run for the door and then flee normally; otherwise settle back */
  panicRoom(p: Ped) {
    const R = this.rooms[p.room];
    if (!R) { p.room = -1; return; }
    if (this.game.time - this.shotT > 6) {
      if (p.standKind === 'dancer') return;
      p.lookYaw = p.ryaw;
      this.ps.beh.setAct(p, R.slots[p.slot]?.kind === 'sit' ? 'sit' : 'stand', 1e9, p.ryaw, R.slots[p.slot]?.kind === 'sit' ? 'sit' : null);
      return;
    }
    this.ps.crowd.scream(p);
    p.hands = false; if (p.model.dancing) p.model.dance(0);
    p.room = -1;
    p.position.y = Math.max(p.position.y, R.floor);
    const door = R.door;
    this.ps.goTo(p, door[0], door[2], (q) => { const a = rnd(0, Math.PI * 2); this.ps.panic(q, Math.cos(a), Math.sin(a), rnd(8, 12)); }, 3.4);
  }

  hasRoom(id: string) { return this.rooms.some((r) => r.id === id); }
  /** the clerk of a room by id ('guns') or name ('Brass & Barrel'), null while not spawned */
  clerkOf(name: string): Ped | null {
    const n = name.toLowerCase();
    for (const p of this.ps.peds) {
      if (p.room < 0 || p.standKind !== 'clerk') continue;
      const R = this.rooms[p.room];
      if (R && (R.id.toLowerCase() === n || R.name.toLowerCase() === n)) return p;
    }
    return null;
  }
}
