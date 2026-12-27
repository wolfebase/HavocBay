import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 140, CZ = 340;
const NEAR = 300;
const RUN_S = 240;
const RING_S = 90;
const R_START = 20, R_END = 3;
const OPEN_H = 14, CLOSE_H = 20;
const RINGS: { x: number; z: number }[] = [
  { x: 98, z: CZ }, { x: 122, z: CZ }, { x: 146, z: CZ }, { x: 188, z: CZ },
];
const GOLD = 0xffd23f;

interface CrowdPed { m: CharacterModel; x: number; z: number; yaw: number; tx: number; tz: number; speed: number; }

export class GoldenZone implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: RINGS[0].x, z: RINGS[0].z, color: '#ffd23f', size: 10 };
  private ring = inst.add('ring', { x: RINGS[0].x, y: 0.06, z: RINGS[0].z, scale: R_START, color: GOLD, owner: null });
  private crowd: CrowdPed[] = [];

  private running = false;
  private briefing = false;
  private timeLeft = 0;
  private ringIdx = 0;
  private ringT = 0;
  private radius = R_START;
  private pot = 0;
  private stay = 0;
  private joined = false;
  private wasInside = false;
  private insideNow = false;
  private banked = 0;
  private closed = 0;
  private wins = 0;
  private acc = 0;
  private idlePulse = 0;

  constructor(private game: Game) {
    (game as any).goldenZone = this;
    this.group.name = 'golden-zone';
    this.ring.owner = this.group;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.registerPhone();
  }

  private build() {
    props.add(this.group, 'sign', { x: CX, z: CZ - 1, rotY: Math.PI, text: 'GOLD', color: GOLD });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ - 1 });
    props.add(this.group, 'lamp', { x: CX - 11, z: CZ - 1 });
    props.add(this.group, 'cones', { x: 102, z: CZ + 1.5, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'cones', { x: 144, z: CZ + 1.5, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'crates', { x: 133, z: CZ + 1.5, rotY: 0.4, color: GOLD });
    props.add(this.group, 'barrier', { x: 108, z: CZ + 1.5, rotY: 0.1 });
    props.add(this.group, 'barrier', { x: 138, z: CZ + 1.5, rotY: -0.08 });
    for (const r of RINGS) {
      this.ring.setVisible(false);
    }
  }

  private makeCrowd() {
    const spots = [
      { x: 100, z: 342 }, { x: 132, z: 338 }, { x: 148, z: 342 }, { x: 186, z: 340 },
      { x: 116, z: 342 }, { x: 190, z: 338 },
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(i % 3 ? 'casual' : 'worker', i % 2 === 1, () => 0.17 + i * 0.13));
      m.object.position.set(spots[i].x, 0, spots[i].z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push({ m, x: spots[i].x, z: spots[i].z, yaw: Math.PI, tx: spots[i].x + (i % 2 ? 4 : -4), tz: spots[i].z, speed: 1.1 + (i % 3) * 0.25 });
    }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'gold', name: 'GOLD ZONE', glyph: 'G', bg: '#b8860b',
      rows: () => [
        { t: 'Golden Zone', s: this.running ? `Ring ${this.ringIdx + 1}/4 - pot ${this.pot} dollars - ${Math.ceil(this.timeLeft)}s left` : this.openNow() ? '14:00-20:00 - stay in the shrinking ring' : 'Closed 14:00-20:00', c: '#ffd23f' },
        { t: this.running ? 'Bank this ring' : 'Start a run', s: this.running ? 'Leave the ring or tap to bank' : `4 rings, finish pays ${PAY.gig} dollars`, act: () => { if (this.disposed) return; if (this.running) this.bankRing(true); else this.startViaDialogue(); } },
        { t: 'Runs won', s: `${this.wins}`, c: '#ffd23f' },
      ],
    });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy() { return this.running; }
  start() { this.startRun(); }

  private async startViaDialogue() {
    if (this.running || this.briefing) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startRun(); return; }
    this.briefing = true;
    try {
      const pick = await dlg.play([
        { who: 'Hollis', text: 'Golden ring, shrinking from twenty metres to three in ninety seconds. Every second inside fattens the pot and the heat. Leave before it closes and you keep it.' },
        { who: 'player', text: 'And if it closes on me?', choice: [{ label: 'Take the risk', value: 'yes' }, { label: 'Not today', value: 'no' }] },
      ]);
      if (!this.disposed && pick !== 'no') this.startRun();
    } catch { if (!this.disposed) this.startRun(); }
    this.briefing = false;
  }

  private startRun() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.ringIdx = 0;
    this.banked = 0;
    this.closed = 0;
    this.beginRing();
    this.blip.x = RINGS[0].x; this.blip.z = RINGS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'golden-zone', text: 'Stay in the shrinking golden ring: 4 rings' });
    this.game.hud.toast('GOLDEN ZONE', 'Inside grows the pot and the heat - leave before the ring closes');
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private beginRing() {
    this.ringT = 0;
    this.radius = R_START;
    this.pot = 0;
    this.stay = 0;
    this.joined = false;
    this.wasInside = false;
    this.insideNow = false;
    this.acc = 0;
    const r = RINGS[this.ringIdx];
    this.blip.x = r.x; this.blip.z = r.z;
    this.ring.set(r.x, 0.06, r.z, R_START);
    this.ring.setColor(GOLD);
    this.ring.setVisible(true);
  }

  private bankRing(manual: boolean) {
    if (!this.running) return;
    const amount = Math.round(this.pot);
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'golden zone ring' });
    this.game.hud.toast(`RING ${this.ringIdx + 1} BANKED`, amount > 0 ? `+${amount} dollars - next ring is shrinking` : 'Ring banked - next ring is shrinking');
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.banked++;
    this.advance();
    void manual;
  }

  private closeRing() {
    this.closed++;
    this.pot = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted.addHeat(25); } catch { try { (this.game as any).wanted?.addHeat?.(25); } catch { /* wanted optional */ } }
    this.game.hud.toast(`RING ${this.ringIdx + 1} CLOSED ON YOU`, '+25 heat and -10 seconds - pot lost');
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    if (this.ringIdx >= RINGS.length - 1) { this.finish(); return; }
    this.ringIdx++;
    this.beginRing();
  }

  private finish() {
    if (!this.running) return;
    this.running = false;
    this.ring.setVisible(false);
    this.setHud('');
    if (this.banked >= RINGS.length) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'golden zone gig' });
      this.game.hud.toast('ALL FOUR BANKED', `Gig bonus +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'golden-zone', text: `4 rings banked - +${PAY.gig} dollars` });
    } else {
      this.game.hud.toast('RUN OVER', `${this.banked}/4 rings banked, ${this.closed} closed on you - gig needs all 4`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'golden-zone', text: `${this.banked}/4 rings banked` });
    }
  }

  private stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'golden-zone' });
  }

  private stepRing(dt: number) {
    this.ringT += dt;
    const frac = Math.min(1, this.ringT / RING_S);
    const newRadius = R_START + (R_END - R_START) * frac;
    if (Math.abs(newRadius - this.radius) > 0.02) {
      this.radius = newRadius;
      const r = RINGS[this.ringIdx];
      this.ring.set(r.x, 0.06, r.z, this.radius);
    }
    const p = this.game.player.position;
    const r = RINGS[this.ringIdx];
    this.insideNow = !this.game.player.vehicle && !this.game.dead && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < this.radius * this.radius;
    if (this.insideNow) this.joined = true;
    if (this.wasInside && !this.insideNow && this.joined) { this.bankRing(false); return; }
    this.wasInside = this.insideNow;
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    if (this.insideNow) {
      this.stay++;
      this.pot += 12 + this.stay * 3;
      try { this.game.wanted.addHeat(2); } catch { try { (this.game as any).wanted?.addHeat?.(2); } catch { /* wanted optional */ } }
      this.setHud(`RING ${this.ringIdx + 1}/4  POT ${Math.round(this.pot)} dollars  RADIUS ${this.radius.toFixed(1)}m  ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud(`RING ${this.ringIdx + 1}/4  STEP IN - POT ${Math.round(this.pot)} dollars  RADIUS ${this.radius.toFixed(1)}m  ${Math.ceil(this.timeLeft)}s`);
    }
    if (this.radius <= R_END + 0.05) {
      if (this.insideNow && this.joined) this.closeRing();
      else if (!this.insideNow) { this.advance(); }
    }
  }

  private stepCrowd(dt: number, camDist: number) {
    if (camDist > 120) return;
    for (const c of this.crowd) {
      const dx = c.tx - c.x, dz = c.tz - c.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) { c.tx = c.x + (Math.random() < 0.5 ? 4 : -4); c.tz = c.z + (Math.random() < 0.5 ? 2 : -2); continue; }
      const want = Math.atan2(dx, dz);
      let off = want - c.yaw;
      while (off > Math.PI) off -= Math.PI * 2;
      while (off < -Math.PI) off += Math.PI * 2;
      c.yaw += off * Math.min(1, dt * 5);
      c.x += Math.sin(c.yaw) * c.speed * dt;
      c.z += Math.cos(c.yaw) * c.speed * dt;
      c.m.object.position.set(c.x, 0, c.z);
      c.m.object.rotation.y = c.yaw;
      c.m.locomote(c.speed);
      c.m.update(dt);
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function') return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (this.running) {
      const r = RINGS[this.ringIdx];
      if (this.insideNow && this.pot > 0) {
        it.offer({ id: 'gold-bank', x: r.x, y: 1, z: r.z, r: this.radius + 1, priority: 6, label: `Bank ${Math.round(this.pot)} dollars and leave ring ${this.ringIdx + 1}`, act: () => this.bankRing(true) });
      } else if (near(r.x, r.z, this.radius + 4)) {
        it.offer({ id: 'gold-step', x: r.x, y: 1, z: r.z, r: this.radius + 4, priority: 5, label: `Step into ring ${this.ringIdx + 1} - stay and grow the pot`, act: () => { this.game.hud.toast('GOLDEN ZONE', 'Stay inside - every second grows the pot and the heat'); } });
      }
      return;
    }
    if (!near(CX, CZ, 10)) return;
    if (!this.openNow()) {
      it.offer({ id: 'gold-closed', x: CX, y: 1, z: CZ, r: 10, priority: 3, label: 'Golden Zone - closed, opens 14:00', act: () => this.game.hud.toast('CLOSED', 'Golden Zone runs 14:00-20:00') });
      return;
    }
    it.offer({ id: 'gold-start', x: CX, y: 1, z: CZ, r: 10, priority: 5, label: `Golden Zone - 4 shrinking rings, finish pays ${PAY.gig} dollars`, act: () => this.startViaDialogue() });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const camDist = Math.sqrt(dx * dx + dz * dz);
    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.game.hud.toast('TIME UP', `${this.banked}/4 rings banked`);
        this.stop(false);
      } else {
        this.stepRing(dt);
      }
    } else {
      this.idlePulse += dt;
      const s = R_START + Math.sin(this.idlePulse * 2) * 0.4;
      this.ring.set(RINGS[0].x, 0.06, RINGS[0].z, s);
      this.ring.setColor(GOLD);
      this.ring.setVisible(true);
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 100) this.setHud('');
    }
    this.offer();
    this.stepCrowd(dt, camDist);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, ring: this.ringIdx + 1, rings: RINGS.length,
      radius: Math.round(this.radius * 100) / 100, pot: Math.round(this.pot), stay: this.stay,
      inside: this.insideNow, banked: this.banked, closed: this.closed, timeLeft: Math.round(this.timeLeft),
      open: this.openNow(), wins: this.wins, crowd: this.crowd.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).goldenZone;
  }
}
