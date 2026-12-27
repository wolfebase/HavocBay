/**
 * Venue Registry [V1]: every walk-in room becomes a social hangout.
 * Scans the scene once (8 s after construction) for `interior:<name>` groups plus the
 * INTERIORS registry, stores each room's world Box3 in a 64 m grid index, and answers
 * venueAt(x, y, z) / isSafeZone(x, y, z) with no allocation. Entering a venue raises a
 * top-centre banner (with the live remote-occupant count when online) and, once per
 * session per venue, a toast. Draws nothing in the world; 4 Hz lookups only.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import { INTERIORS } from './Interiors';
import type { SampleOut } from '../net/Net';

export interface Venue {
  /** slug of the room name, e.g. `club-marea` */
  id: string;
  /** display name, e.g. `Club Marea` */
  name: string;
  min: THREE.Vector3;
  max: THREE.Vector3;
  cx: number;
  cz: number;
}

const CELL = 64;
const MAX_AXIS = 140;
const MIN_AXIS = 3;

function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'venue';
}

export class VenueRegistry {
  venues: Venue[] = [];
  current: Venue | null = null;
  private readonly game: Game;
  private scanned = false;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private grid = new Map<string, Venue[]>();
  private acc = 0;
  private occupantsNow = 0;
  private readonly toasted = new Set<string>();
  private banner: HTMLDivElement | null = null;
  private bannerText = '';
  private readonly scratch: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };

  constructor(game: Game) {
    this.game = game;
    (game as any).venues = this;
    this.scanTimer = setTimeout(() => { this.scanTimer = null; this.scan(); }, 8000);
  }

  /** One-time scene scan. Safe to call again (no-op after the first successful scan). */
  scan(): void {
    if (this.scanned) return;
    const seen = new Set<string>();
    const add = (name: string, obj: THREE.Object3D, room?: { min: THREE.Vector3; max: THREE.Vector3 }) => {
      const key = name.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      let box: THREE.Box3;
      // A registered room knows its own walls. The box of its meshes also holds signs, crowds and glass outside: the
      // museum's reached across the block, so the street at the Start Corner counted as inside it.
      if (room) { box = new THREE.Box3(room.min.clone(), room.max.clone()); box.min.y -= 0.5; }
      else try { box = new THREE.Box3().setFromObject(obj); } catch { return; }
      if (!isFinite(box.min.x) || !isFinite(box.max.x)) return;
      const sx = box.max.x - box.min.x, sy = box.max.y - box.min.y, sz = box.max.z - box.min.z;
      if (sx > MAX_AXIS || sy > MAX_AXIS || sz > MAX_AXIS || sx < MIN_AXIS || sy < MIN_AXIS || sz < MIN_AXIS) return;
      seen.add(key);
      const venue: Venue = {
        id: slug(name), name: name.trim(),
        min: box.min.clone(), max: box.max.clone(),
        cx: (box.min.x + box.max.x) * 0.5, cz: (box.min.z + box.max.z) * 0.5,
      };
      this.venues.push(venue);
      this.index(venue);
    };
    for (const r of INTERIORS) add(r.name, r.group, r);
    try {
      this.game.gfx.scene.traverse((o) => {
        if (o.name.startsWith('interior:')) add(o.name.slice('interior:'.length), o);
      });
    } catch { /* scene not ready yet: keep what INTERIORS gave us */ }
    this.venues.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.scanned = true;
  }

  private index(v: Venue): void {
    const x0 = Math.floor(v.min.x / CELL), x1 = Math.floor(v.max.x / CELL);
    const z0 = Math.floor(v.min.z / CELL), z1 = Math.floor(v.max.z / CELL);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = ix + ',' + iz;
      const arr = this.grid.get(k);
      if (arr) arr.push(v); else this.grid.set(k, [v]);
    }
  }

  /** Venue containing a world point, or null. Grid lookup + box test, no allocation. */
  venueAt(x: number, y: number, z: number): Venue | null {
    const arr = this.grid.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL));
    if (!arr) return null;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (x >= v.min.x && x <= v.max.x && y >= v.min.y && y <= v.max.y && z >= v.min.z && z <= v.max.z) return v;
    }
    return null;
  }

  /** Safe zone: inside any venue (no PvP damage, weapons holstered). */
  isSafeZone(x: number, y: number, z: number): boolean { return this.venueAt(x, y, z) !== null; }

  list(): Venue[] { return this.venues; }

  private countOccupants(v: Venue): number {
    const net: any = (this.game as any).net;
    if (!net || !net.players || typeof net.sample !== 'function') return 0;
    let n = 0;
    const now = typeof net.serverNow === 'function' ? net.serverNow() - 100 : performance.now();
    for (const id of net.players.keys()) {
      if (net.sample(id, now, this.scratch) && this.venueAt(this.scratch.x, this.scratch.y, this.scratch.z) === v) n++;
    }
    return n;
  }

  private ensureBanner(): void {
    if (this.banner) return;
    const el = document.createElement('div');
    el.id = 'venue-banner';
    el.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:9000;pointer-events:none;' +
      'padding:7px 16px;border-radius:8px;background:rgba(10,14,22,0.72);border:1px solid rgba(255,210,120,0.45);' +
      'color:#ffe9bd;font:600 13px/1.3 system-ui,sans-serif;letter-spacing:0.12em;text-align:center;display:none;white-space:nowrap;';
    document.body.appendChild(el);
    this.banner = el;
  }

  private showBanner(v: Venue): void {
    this.ensureBanner();
    if (!this.banner) return;
    const n = this.countOccupants(v);
    this.occupantsNow = n;
    this.bannerText = n > 0 ? `${v.name.toUpperCase()} · ${n} ${n === 1 ? 'person' : 'people'} here`
      : `${v.name.toUpperCase()} · venue channel`;
    this.banner.textContent = this.bannerText;
    this.banner.style.display = 'block';
  }

  private hideBanner(): void {
    if (this.banner) this.banner.style.display = 'none';
    this.bannerText = '';
  }

  update(dt: number): void {
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.acc = 0;
    const p = this.game.player?.position;
    if (!p) return;
    const v = this.venueAt(p.x, p.y, p.z);
    if (v !== this.current) {
      if (this.current) this.hideBanner();
      this.current = v;
      if (v) {
        this.showBanner(v);
        if (!this.toasted.has(v.id)) {
          this.toasted.add(v.id);
          try { this.game.bus.emit('toast', { big: v.name, small: 'venue channel · safe zone' }); } catch { /* bus not ready */ }
        }
      }
      return;
    }
    // Still inside: refresh the occupant count at 4 Hz.
    if (v) {
      const n = this.countOccupants(v);
      if (n !== this.occupantsNow) {
        this.occupantsNow = n;
        this.bannerText = n > 0 ? `${v.name.toUpperCase()} · ${n} ${n === 1 ? 'person' : 'people'} here`
          : `${v.name.toUpperCase()} · venue channel`;
        if (this.banner) this.banner.textContent = this.bannerText;
      }
    }
  }

  debug(): { active: boolean; visible: boolean; venues: number; current: string | null; occupants: number } {
    return {
      active: this.scanned,
      visible: this.current !== null,
      venues: this.venues.length,
      current: this.current ? this.current.id : null,
      occupants: this.occupantsNow,
    };
  }
}
