/**
 * S650 [N21] Hangout Board - invite the locals, not the server.
 * Pulse OS phone app (key 'hangout', name 'HANGOUT') listing 4 venues from
 * game.venues.list() (static fallback table when the registry has not scanned
 * yet). 'Gather' spawns up to 4 local CharacterModel locals near the player,
 * they walk to the venue door and idle there for 3 real minutes, then drift
 * off. First time all 4 arrive: PAY.petty per gather. No net calls at all -
 * every NPC is client-local, so the board works offline and online alike.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface VenueOpt { name: string; x: number; z: number }
interface Local { model: CharacterModel; tx: number; tz: number; arrived: boolean; greeted: boolean; name: string; speed: number }

const MAX_LOCALS = 4;
const HANG_S = 180;
const WALK_SPEED = 1.7;
const ARRIVE_M = 1.4;
const NAMES = ['Milo', 'June', 'Rook', 'Paz', 'Tessa', 'Omar', 'Wren', 'Sable', 'Ivy', 'Cole'];
const GREETINGS = [
  'You made it! I saved you the good spot.',
  'Took me forever to get here. Worth it though.',
  'I brought snacks. Do not steal them again.',
  'Right on time. That is new for you.',
  'This place has the best music on a Tuesday.',
  'Okay, now what are we doing first?',
];
const FALLBACK: VenueOpt[] = [
  { name: 'Pixel & Pixels Arcade', x: 123, z: -114 },
  { name: 'Starlite Diner', x: 41, z: 50 },
  { name: 'Rialto Cinema', x: 205, z: -32 },
  { name: 'Club Marea', x: -144, z: 1921 },
];

export class HangoutBoard implements System {
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ff9ad5', size: 10 };
  private venues: VenueOpt[] = FALLBACK.slice();
  private refreshT = 5;
  private gather: { venue: VenueOpt; started: number; locals: Local[]; paid: boolean } | null = null;
  private wasOpen = false;
  private opens = 0;
  private gathers = 0;

  constructor(private game: Game) {
    (game as any).hangoutBoard = this;
    this.group.name = 'hangout-board';
    this.game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ff9ad5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try { this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 4, color: 0xff9ad5, owner: this.group, visible: false }); } catch { this.ring = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'hangout', name: 'HANGOUT', glyph: '♥', bg: 'linear-gradient(135deg,#ff9ad5,#7c5cff)', rows: () => this.rows() }); } catch { /* phone optional */ }
    }
    this.refreshVenues();
  }

  private isOnline(): boolean { return !!(this.game as any).net?.online; }

  private refreshVenues(): void {
    const reg: any = (this.game as any).venues;
    if (!reg || typeof reg.list !== 'function') return;
    try {
      const list = reg.list() as any[];
      const seen = new Set<string>();
      const out: VenueOpt[] = [];
      const add = (v: any) => {
        if (!v || typeof v.name !== 'string' || !isFinite(v.cx) || !isFinite(v.cz)) return;
        const key = v.name.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ name: v.name, x: v.cx, z: isFinite(v.max?.z) ? v.max.z + 2.5 : v.cz + 8 });
      };
      // Arcade first: the acceptance spot.
      for (const v of list) if (/arcade|pixel/i.test(v?.name ?? '')) add(v);
      for (const v of list) add(v);
      if (out.length >= 4) {
        this.venues = out.slice(0, 4);
      } else if (out.length > 0) {
        const extra = FALLBACK.filter((f) => !seen.has(f.name.toLowerCase()));
        this.venues = out.concat(extra).slice(0, 4);
      }
    } catch { /* keep previous list */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Hangout closed', dim: true }];
    if (this.gather) {
      const left = Math.max(0, Math.ceil(HANG_S - (this.game.time - this.gather.started)));
      const arrived = this.gather.locals.filter((l) => l.arrived).length;
      const rows: PhoneRow[] = [
        { t: `GATHERING - ${this.gather.venue.name.toUpperCase()}`, c: '#ff9ad5', s: `${arrived}/${this.gather.locals.length} locals here · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left · +${PAY.petty} dollars when all arrive` },
        { t: 'Cancel gather', dim: true, act: () => this.endGather(false) },
      ];
      if (this.isOnline()) rows.push({ t: 'Online - locals stay client-local', s: 'No server invites are sent', dim: true });
      return rows;
    }
    const rows: PhoneRow[] = [
      { t: 'Invite 4 locals - 3 minutes at the door', s: `Free to invite · +${PAY.petty} dollars when all 4 arrive`, c: '#ff9ad5' },
    ];
    for (const v of this.venues) {
      const d = Math.hypot(this.game.player.position.x - v.x, this.game.player.position.z - v.z);
      rows.push({ t: `Gather - ${v.name}`, s: `${Math.round(d)} m · 4 locals walk over and hang around`, c: '#ffd23f', act: () => this.gatherAt(v) });
    }
    if (this.isOnline()) rows.push({ t: 'Online mode', s: 'Locals are client-local; nothing is sent to the server', dim: true });
    rows.push({ t: 'Hangout Planner', s: 'Want a 10-30 minute meet-up instead? Open HANGOUTS', dim: true, act: () => (this.game as any).hud?.toast('HANGOUTS', 'Open the HANGOUTS app for a timed meet-up') });
    return rows;
  }

  private gatherAt(venue: VenueOpt): void {
    if (this.disposed || this.gather) return;
    const pp = this.game.player.position;
    const locals: Local[] = [];
    for (let i = 0; i < MAX_LOCALS; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', female, () => 0.13 + i * 0.19 + (venue.x & 7) * 0.01)); } catch { /* default look */ }
      const a = (i / MAX_LOCALS) * Math.PI * 2 + 0.5;
      m.object.position.set(pp.x + Math.cos(a) * 7, 0, pp.z + Math.sin(a) * 7);
      m.object.rotation.y = Math.atan2(venue.x - m.object.position.x, venue.z - m.object.position.z);
      this.group.add(m.object);
      const slotA = (i / MAX_LOCALS) * Math.PI * 2;
      locals.push({
        model: m,
        tx: venue.x + Math.cos(slotA) * 2.6,
        tz: venue.z + Math.sin(slotA) * 2.6,
        arrived: false, greeted: false,
        name: NAMES[(i + this.gathers * 3) % NAMES.length],
        speed: WALK_SPEED + (i % 3) * 0.15,
      });
    }
    if (!locals.length) return;
    this.gather = { venue, started: this.game.time, locals, paid: false };
    this.gathers++;
    this.blip.x = venue.x; this.blip.z = venue.z;
    this.ring?.set(venue.x, 0.06, venue.z, 4.5);
    this.ring?.setVisible(true);
    this.game.hud.toast('INVITES SENT', `${locals.map((l) => l.name).join(', ')} are walking to ${venue.name}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
    this.game.bus.emit('mission', { kind: 'objective', id: 'hangout-board', text: `Gather at ${venue.name}` });
  }

  private payIfReady(): void {
    const g = this.gather;
    if (!g || g.paid || !g.locals.length) return;
    if (g.locals.every((l) => l.arrived)) {
      g.paid = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hangout board gather' });
      this.game.hud.toast('HANGOUT!', `${g.venue.name} - all 4 locals here, +${PAY.petty} dollars`);
      try { (this.game as any).missions?.bark('vex', 'Good crowd. Keep them happy for three minutes.'); } catch { /* bark optional */ }
    }
  }

  private endGather(paidOut: boolean): void {
    const g = this.gather;
    this.gather = null;
    this.setHud('');
    this.ring?.setVisible(false);
    if (g) {
      for (const l of g.locals) {
        try { this.group.remove(l.model.object); } catch { /* already gone */ }
      }
      if (!paidOut && !this.disposed) this.game.hud.toast('GATHER CANCELLED', 'The locals drifted back into the city');
    }
  }

  private updateLocals(dt: number): void {
    const g = this.gather;
    if (!g) return;
    for (const l of g.locals) {
      const o = l.model.object;
      if (!l.arrived) {
        const dx = l.tx - o.position.x, dz = l.tz - o.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= ARRIVE_M) {
          l.arrived = true;
          o.rotation.y = Math.atan2(this.game.player.position.x - o.position.x, this.game.player.position.z - o.position.z);
          try { l.model.play(iDance(l) ? 'dance' : 'idle', 0.15); } catch { /* clip optional */ }
          if (!l.greeted) { l.greeted = true; this.game.hud.toast(l.name.toUpperCase(), GREETINGS[(this.gathers + l.tx | 0) % GREETINGS.length]); }
        } else {
          const step = Math.min(dist, l.speed * dt);
          o.position.x += (dx / dist) * step;
          o.position.z += (dz / dist) * step;
          o.rotation.y = Math.atan2(dx, dz);
          try { l.model.play('walk', 0.1); } catch { /* clip optional */ }
        }
      }
      try { l.model.update(dt); } catch { /* model not ready yet */ }
    }
    this.payIfReady();
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && phone?.app === 'hangout';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;
    this.refreshT -= dt;
    if (this.refreshT <= 0) { this.refreshT = 10; this.refreshVenues(); }
    const g = this.gather;
    if (g) {
      this.updateLocals(dt);
      const left = Math.max(0, Math.ceil(HANG_S - (this.game.time - g.started)));
      const arrived = g.locals.filter((l) => l.arrived).length;
      this.setHud(`HANGOUT ${g.venue.name.toUpperCase()} - ${arrived}/${g.locals.length} HERE - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
      this.game.frameBlips.push(this.blip);
      const pulse = 4.2 + Math.sin(this.game.time * 3) * 0.5;
      this.ring?.set(g.venue.x, 0.06, g.venue.z, pulse);
      if (this.game.time - g.started >= HANG_S) {
        this.endGather(true);
        this.game.hud.toast('GOODBYE FOR NOW', `${g.venue.name} - the locals wandered off`);
      }
      return;
    }
    this.setHud('');
    // Door offer at the nearest listed venue (thumbs + E alike).
    const pp = this.game.player.position;
    let best: VenueOpt | null = null; let bestD = 36;
    for (const v of this.venues) {
      const d = (v.x - pp.x) ** 2 + (v.z - pp.z) ** 2;
      if (d < bestD) { bestD = d; best = v; }
    }
    if (best && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'hangout-board-gather', x: best.x, y: 1, z: best.z, r: 6, priority: 3,
        label: `Gather 4 locals at ${best.name}`, act: () => this.gatherAt(best!),
      });
    }
  }

  busy(): boolean { return !!this.gather; }

  debug() {
    return {
      active: !!this.gather,
      visible: this.wasOpen || !!this.gather,
      gathers: this.gathers,
      locals: this.gather ? this.gather.locals.length : 0,
      arrived: this.gather ? this.gather.locals.filter((l) => l.arrived).length : 0,
      venues: this.venues.length,
      paid: this.gather ? this.gather.paid : false,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.endGather(false);
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose?.(); });
    delete (this.game as any).hangoutBoard;
  }
}

function iDance(l: Local): boolean { return (l.tx * 7 + l.tz * 13) % 3 === 0; }
