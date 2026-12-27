import type { Game } from '../core/Game';
import type { Ped, Pedestrians } from './Pedestrians';
import type { LookKind } from '../entities/CharacterModel';
import type { SpawnReq } from './PedBehaviors';
import { rnd } from './PedBehaviors';
import { FARM, VINEYARD, LAKE, VILLAGE_Z } from '../world/RuralLayout';

/** Where a rural ped lives: it wanders inside this rectangle (no navmesh off-POI), optionally facing `face` when standing. */
export interface Home { x: number; z: number; hx: number; hz: number; face: number | null; id: number }
interface Scene { id: number; kind: string; x: number; z: number; hx: number; hz: number; quota: number; look: LookKind; rect?: { x0: number; x1: number; z0: number; z1: number } }

const MAX_RURAL = 14, RANGE = 180;

/** Countryside life: a few people at each rural point of interest (diner forecourt, fuel station, summit lookout, reservoir shore,
 *  fields, village lane ...). Peds are ordinary `Ped`s (flee / react like the city ones) with `home` set; spawned only near the player. */
export class PedRural {
  private scenes: Scene[] = [];
  private built = false;
  private slow = 0;
  count = 0;

  constructor(private game: Game, private ps: Pedestrians) {}

  private build() {
    this.built = true;
    let id = 0;
    for (const p of this.game.city.rural.pois) {
      const add = (s: Partial<Scene>) => this.scenes.push({ id: id++, kind: p.kind, x: p.x, z: p.z, hx: 8, hz: 8, quota: 2, look: 'casual', ...s });
      switch (p.kind) {
        case 'diner': add({ z: p.z - 7.6, hx: 9, hz: 2.5, quota: 4 }); break;
        case 'gas': add({ hx: 12, hz: 8, quota: 2, look: 'worker' }); break;
        case 'lookout': add(p.name.includes('lay-by') ? { hx: 3, hz: 3, quota: 1 } : { hx: 7, hz: 7, quota: 3 }); break;
        case 'lake': add({ hx: 0, hz: 0, quota: 3 }); break;
        case 'village': add({ hx: 60, hz: 4, z: VILLAGE_Z, quota: 4 }); break;
        case 'farm': add({ hx: 25, hz: 25, quota: 3, look: 'worker', rect: { x0: FARM.x0, x1: FARM.x1, z0: FARM.z0, z1: FARM.z1 } }); break;
        case 'vineyard': add({ hx: 20, hz: 20, quota: 2, look: 'worker', rect: { x0: VINEYARD.x0, x1: VINEYARD.x1, z0: VINEYARD.z0, z1: VINEYARD.z1 } }); break;
        case 'lighthouse': add({ hx: 8, hz: 8, quota: 2 }); break;
        case 'dam': add({ hx: 20, hz: 3, quota: 2 }); break;
      }
    }
  }

  update(dt: number) {
    this.slow -= dt;
    if (this.slow > 0) return;
    this.slow = 1;
    if (!this.built) this.build();
    const g = this.game, pp = g.player.position, h = g.gfx.timeOfDay, rain = g.gfx.wx.rain, night = h < 5 || h >= 22;
    const peds = this.ps.peds, q = this.ps.beh.queue;
    this.count = 0;
    for (const p of peds) if (p.home) this.count++;
    if (this.count + q.filter((r) => r.tag !== undefined && r.tag < 9000).length >= MAX_RURAL) return;
    for (const s of this.scenes) {
      let cx = s.x, cz = s.z;
      if (s.rect) { cx = Math.max(s.rect.x0, Math.min(s.rect.x1, pp.x)); cz = Math.max(s.rect.z0, Math.min(s.rect.z1, pp.z)); }
      if ((cx - pp.x) ** 2 + (cz - pp.z) ** 2 > RANGE * RANGE) continue;
      const shop = s.kind === 'diner' || s.kind === 'gas';
      const quota = night ? (shop ? 1 : 0) : rain > 0.4 ? (shop ? Math.min(2, s.quota) : 0) : s.quota;
      let alive = 0;
      for (const p of peds) if (p.home?.id === s.id) alive++;
      for (const r of q) if (r.tag === s.id) alive++;
      if (alive >= quota) continue;
      const r = this.makeReq(s, cx, cz);
      if (r) { q.push(r); return; } // one per second keeps the fill gradual
    }
  }

  private makeReq(s: Scene, cx: number, cz: number): SpawnReq | null {
    const city = this.game.city, pp = this.game.player.position;
    let x = cx, z = cz, face: number | null = null, stay = Math.random() < 0.5;
    let home: Home = { x: cx, z: cz, hx: s.hx, hz: s.hz, face: null, id: s.id };
    switch (s.kind) {
      case 'diner': x += rnd(-9, 9); face = 0; break;
      case 'lookout': x += rnd(-5, 5); z += rnd(-5, 5); face = Math.atan2(-s.x, -s.z); stay = stay || s.hx > 5; break;
      case 'village': x += rnd(-60, 60); z += rnd(-3, 3); stay = false; break;
      case 'lake': {
        // an angler on the shore nearest the player
        const L = LAKE, a = Math.atan2(pp.x - L.x, pp.z - L.z) + rnd(-0.7, 0.7), dx = Math.sin(a), dz = Math.cos(a);
        const rr = 1 / Math.sqrt((dx / L.rx) ** 2 + (dz / L.rz) ** 2);
        let found = false;
        for (let t = 1.35; t > 0.6; t -= 0.02) {
          const px = L.x + dx * rr * t, pz = L.z + dz * rr * t;
          if (city.isWater(px, pz)) { x = L.x + dx * rr * (t + 0.03); z = L.z + dz * rr * (t + 0.03); face = Math.atan2(-dx, -dz); found = true; break; }
        }
        if (!found) return null;
        home = { x, z, hx: 0, hz: 0, face, id: s.id }; stay = true;
        break;
      }
      case 'farm': case 'vineyard': x += rnd(-40, 40); z += rnd(-40, 40); x = Math.max(s.rect!.x0, Math.min(s.rect!.x1, x)); z = Math.max(s.rect!.z0, Math.min(s.rect!.z1, z)); home = { x, z, hx: s.hx, hz: s.hz, face: null, id: s.id }; stay = Math.random() < 0.3; break;
      default: x += rnd(-s.hx, s.hx); z += rnd(-s.hz, s.hz);
    }
    if (city.isWater(x, z) || !this.ps.canSpawnAt(x, z)) return null;
    home.face = face;
    const look: LookKind = s.kind === 'gas' && Math.random() < 0.5 ? 'casual' : s.look;
    return {
      tag: s.id, x, z, yaw: rnd(-Math.PI, Math.PI), kind: look, expire: this.game.time + 4,
      setup: (p) => {
        p.home = home; p.speed = rnd(0.9, 1.2);
        if (stay) this.stand(p, s.kind === 'lake' ? rnd(60, 200) : undefined); else this.next(p);
      },
    };
  }

  private stand(p: Ped, dur = rnd(6, 25)) {
    const h = p.home!;
    this.ps.beh.setAct(p, 'stand', dur, h.face ?? rnd(-Math.PI, Math.PI));
    p.standKind = 'rural';
  }

  /** pick the next little errand inside the home rectangle */
  next(p: Ped) {
    const h = p.home;
    if (!h) return;
    p.state = 'walk';
    if (h.hx < 1 || Math.random() < 0.25) { this.stand(p); return; }
    const city = this.game.city, y0 = city.heightAt(p.position.x, p.position.z);
    for (let k = 0; k < 6; k++) {
      const x = h.x + rnd(-h.hx, h.hx), z = h.z + rnd(-h.hz, h.hz);
      if (city.isWater(x, z) || Math.abs(city.heightAt(x, z) - y0) > 2.5) continue;
      this.ps.goTo(p, x, z, (q) => this.stand(q));
      return;
    }
    this.stand(p);
  }
}
