import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

/**
 * Traffic Incident Chaser - the accident is the assignment.
 *
 * Reads the live incident list owned by TrafficIncidents (game.trafficIncidents,
 * never rebuilt here) and turns the nearest accidents into a paid triage job:
 * a phone app lists the nearest 3, driving in a vehicle within 12 m starts a
 * 90 s triage, and holding to work on 3 marked cars (one SharedInst ring each)
 * pays PAY.job. Leaving 20 m for 10 s, running out the clock, or losing the
 * incident abandons the run. Worldwide feature: no static anchor.
 */

interface IncidentLike {
  x: number; z: number; kind?: string; life?: number; frozen?: boolean;
  vehicle?: { position?: THREE.Vector3; destroyed?: boolean } | null;
}

interface WorkPoint { x: number; z: number; done: boolean }

interface Triage {
  inc: IncidentLike;
  cx: number; cz: number;
  key: string;
  tLeft: number;
  awayT: number;
  points: WorkPoint[];
}

const TRIAGE_S = 90;
const ARRIVE_M = 12;
const AWAY_M = 20;
const AWAY_S = 10;
const HOLD_S = 2;
const KIND_LABEL: Record<string, string> = { stalled: 'Stalled car', crates: 'Crates in road', bus: 'Broken-down bus' };
const _m = new THREE.Matrix4();
const _cOrange = new THREE.Color(0xff8a1a);
const _cGreen = new THREE.Color(0x3cdc5a);
const _cCyan = new THREE.Color(0x39e6ff);

export class TrafficIncidentChaser implements System {
  private group = new THREE.Group();
  private rings: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private triage: Triage | null = null;
  private preferredKey = '';
  private nearest: IncidentLike[] = [];
  private pollT = 0;
  private cleared = 0;
  private disposed = false;
  private blip: Blip = { x: 0, z: 0, color: '#ff8a1a', size: 12 };
  private pointBlip: Blip = { x: 0, z: 0, color: '#39e6ff', size: 10 };

  constructor(private game: Game) {
    (game as any).incidentChaser = this;
    this.group.name = 'incident-chaser';
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.visible = false;
    try {
      this.cleared = Number(JSON.parse(localStorage.getItem('havocbay-incident-chaser') ?? '{}').cleared) || 0;
    } catch { this.cleared = 0; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.registerPhone();
  }

  private incidents(): IncidentLike[] | null {
    const list = (this.game as any).trafficIncidents?.incidents;
    return Array.isArray(list) && list.length ? list as IncidentLike[] : null;
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'chaser', name: 'CHASER', glyph: '!', bg: 'linear-gradient(135deg,#ff8a1a,#ff3b30)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone app is optional */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Chaser closed', dim: true }];
    if (this.triage) {
      const done = this.triage.points.filter((p) => p.done).length;
      return [
        { t: `TRIAGE RUNNING ${done}/3`, s: `${Math.ceil(this.triage.tLeft)} s left - hold to work on the glowing ring`, c: '#ff8a1a' },
        { t: 'Pay on clearing all 3', s: `${PAY.job} dollars`, c: '#ffd98a' },
        { t: `Cleared so far: ${this.cleared}`, s: 'Stay within 20 m or the run is abandoned', c: '#8dff9a' },
      ];
    }
    const list = this.incidents();
    if (!list) return [
      { t: 'No live accidents', s: 'New incidents appear across the city crossings', c: '#8a93a3', dim: true },
      { t: 'How it works', s: 'Drive into one in a car, then hold to work 3 cars', c: '#ffd98a' },
    ];
    const p = this.game.player.position;
    const sorted = list
      .map((inc) => ({ inc, d: Math.hypot(inc.x - p.x, inc.z - p.z) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 3);
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: 'NEAREST ACCIDENTS', s: 'Tap one to set the GPS, then drive into it in a car', c: '#ff8a1a' },
    ];
    for (const { inc, d } of sorted) {
      const key = `${inc.x},${inc.z}`;
      rows.push({
        t: `${KIND_LABEL[inc.kind ?? ''] ?? 'Accident'} - ${Math.round(d)} m`,
        s: `${Math.round(inc.x)}, ${Math.round(inc.z)} - triage pays ${PAY.job} dollars`,
        c: key === this.preferredKey ? '#39e6ff' : '#ffd98a',
        act: () => {
          this.preferredKey = key;
          (this.game as any).waypoint = { x: inc.x, z: inc.z };
          this.game.hud.toast('GPS SET', 'Drive into the accident in a car');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.4 });
        },
      });
    }
    rows.push({ t: `Triage cleared: ${this.cleared}`, s: '90 seconds, 3 cars, hold to work each', c: '#8dff9a' });
    return rows;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshNearest(list: IncidentLike[]) {
    const p = this.game.player.position;
    this.nearest = list.slice().sort((a, b) => {
      const da = (a.x - p.x) ** 2 + (a.z - p.z) ** 2;
      const db = (b.x - p.x) ** 2 + (b.z - p.z) ** 2;
      return da - db;
    });
  }

  private startTriage(inc: IncidentLike) {
    const vpos = inc.vehicle?.position;
    const p0: WorkPoint = vpos && !inc.vehicle?.destroyed
      ? { x: vpos.x, z: vpos.z, done: false }
      : { x: inc.x, z: inc.z, done: false };
    const points: WorkPoint[] = [p0];
    let base = (inc.x * 0.37 + inc.z * 0.19) % (Math.PI * 2);
    for (let k = 0; k < 2; k++) {
      let a = base + k * 2.094;
      for (let tries = 0; tries < 4; tries++) {
        const cand = { x: inc.x + Math.cos(a) * 6, z: inc.z + Math.sin(a) * 6.5, done: false };
        if (points.every((pt) => (pt.x - cand.x) ** 2 + (pt.z - cand.z) ** 2 > 12.25)) { points.push(cand); break; }
        if (tries === 3) points.push(cand);
        a += 0.7;
      }
    }
    this.triage = { inc, cx: inc.x, cz: inc.z, key: `${inc.x},${inc.z}`, tLeft: TRIAGE_S, awayT: 0, points };
    this.preferredKey = '';
    this.rings.visible = true;
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(points[i].x, 0.06, points[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _cOrange);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'incident-chaser', text: 'Triage the accident - work 3 cars' });
    this.game.bus.emit('toast', { big: 'TRIAGE STARTED', small: `Work 3 cars in ${TRIAGE_S} s - hold to work` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(inc.x, 1, inc.z) });
  }

  private endTriage(ok: boolean, reason: string) {
    const t = this.triage;
    if (!t) return;
    this.triage = null;
    this.rings.visible = false;
    this.setHud('');
    if (ok) {
      this.cleared++;
      try { localStorage.setItem('havocbay-incident-chaser', JSON.stringify({ cleared: this.cleared })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'incident-triage' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'incident-chaser' });
      this.game.bus.emit('toast', { big: 'TRIAGE COMPLETE', small: `Paid ${PAY.job} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.cx, 1, t.cz) });
      try { if (this.game.wanted.level > 0) this.game.wanted.addHeat(-30); } catch { /* wanted not ready */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'incident-chaser' });
      this.game.bus.emit('toast', { big: 'TRIAGE ABANDONED', small: reason });
    }
  }

  private updateTriage(dt: number, list: IncidentLike[] | null) {
    const t = this.triage!;
    if (!list || !list.includes(t.inc)) { this.endTriage(false, 'The accident cleared itself'); return; }
    if (t.inc.frozen) return; // TrafficIncidentSleep: triage clock and steering rest with the incident
    t.tLeft -= dt;
    if (t.tLeft <= 0) { this.endTriage(false, 'Out of time'); return; }
    const p = this.game.player.position;
    if (this.game.dead) { this.endTriage(false, 'Downed'); return; }
    const away = (p.x - t.cx) ** 2 + (p.z - t.cz) ** 2 > AWAY_M * AWAY_M;
    t.awayT = away ? t.awayT + dt : 0;
    if (t.awayT >= AWAY_S) { this.endTriage(false, 'Left the scene'); return; }
    const done = t.points.filter((pt) => pt.done).length;
    const cur = t.points[done];
    if (!cur) { this.endTriage(true, ''); return; }
    // Pulse only the current ring; done rings were recoloured once.
    const pulse = 2.2 * (1 + Math.sin(this.game.time * 5) * 0.12);
    const ls = pulse / 2.2;
    _m.makeScale(ls, ls, ls).setPosition(cur.x, 0.06, cur.z);
    this.rings.setMatrixAt(done, _m);
    this.rings.setColorAt(done, _cCyan);
    this.pointBlip.x = cur.x; this.pointBlip.z = cur.z;
    if ((p.x - t.cx) ** 2 + (p.z - t.cz) ** 2 < 900 * 900) this.game.frameBlips.push(this.pointBlip);
    const interact = (this.game as any).interact;
    if (interact?.offer) {
      interact.offer({
        id: `incident-chaser-${t.key}-${done}`, x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 6,
        hold: HOLD_S, vehicleOk: true,
        label: `Triage car ${done + 1} of 3 - hold to work`,
        act: () => {
          if (!this.triage || this.triage !== t || t.points[done].done) return;
          t.points[done].done = true;
          this.rings.setColorAt(done, _cGreen);
          const left = t.points.filter((pt) => !pt.done).length;
          if (!left) this.endTriage(true, '');
          else {
            this.game.bus.emit('toast', { big: `CAR ${done + 1} OF 3 CLEARED`, small: `${left} to go` });
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', { volume: 0.5, position: new THREE.Vector3(cur.x, 1, cur.z) });
          }
        },
      });
    }
    this.setHud(away
      ? `TRIAGE ${done}/3  ${Math.ceil(t.tLeft)}s  RETURN TO SCENE ${Math.ceil(AWAY_S - t.awayT)}s`
      : `TRIAGE ${done}/3  ${Math.ceil(t.tLeft)}s  -  hold to work the glowing ring`);
  }

  update(dt: number) {
    if (this.disposed || !this.game.started) return;
    const list = this.incidents();
    if (this.triage) { this.updateTriage(dt, list); return; }
    if (!list) { this.setHud(''); this.rings.visible = false; return; } // skip polling when no incident is live
    this.pollT += dt;
    if (this.pollT >= 0.25) { this.pollT = 0; this.refreshNearest(list); }
    if (!this.nearest.length) this.refreshNearest(list);
    const p = this.game.player.position;
    const first = this.nearest[0];
    if (first && (p.x - first.x) ** 2 + (p.z - first.z) ** 2 < 900 * 900) {
      this.blip.x = first.x; this.blip.z = first.z;
      this.blip.color = Math.floor(this.game.time * 3) % 2 ? '#ff8a1a' : '#ffd23a';
      this.game.frameBlips.push(this.blip);
    }
    // Driving into an incident in a vehicle starts the triage.
    if (this.game.player.vehicle && !this.game.dead) {
      const target = this.preferredKey
        ? list.find((inc) => !inc.frozen && `${inc.x},${inc.z}` === this.preferredKey && (inc.x - p.x) ** 2 + (inc.z - p.z) ** 2 <= ARRIVE_M * ARRIVE_M)
        : undefined;
      const hit = target ?? list.find((inc) => !inc.frozen && (inc.x - p.x) ** 2 + (inc.z - p.z) ** 2 <= ARRIVE_M * ARRIVE_M);
      if (hit) this.startTriage(hit);
    }
  }

  busy(): boolean { return this.triage !== null; }

  debug() {
    return {
      active: this.triage !== null,
      visible: this.triage !== null || this.nearest.length > 0,
      incidents: this.incidents()?.length ?? 0,
      cleared: this.cleared,
    };
  }

  dispose() {
    this.disposed = true;
    this.triage = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).incidentChaser;
  }
}
