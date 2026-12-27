/**
 * S719 - Fishing Charter Pro: bait, tide, bank.
 * At the charter dock (-29, 12, the pavement of street z=0, outside the Bank) an interact.offer
 * rents a charter boat for PAY.petty, then 5 blipped shoals in order: hold
 * to work 2 s to fish each, each pays PAY.petty, finishing pays PAY.score.
 * A snagged line (35% per shoal, guaranteed on shoal 2) costs 10 s unless
 * you hold to work 1 s to free it; a big catch (20% per shoal, guaranteed
 * on shoal 3) doubles that shoal. No land 'boat' kind exists in
 * VEHICLE_SPECS (verified), so the rental is the real 'fish' Boat from
 * src/entities/Boat.ts, driven like TugRace; if that spawn fails the
 * charter falls back to the player's current boat via game.boats?.active.
 * FishingTournament has no public rod/catch API (debug() only), so it is
 * consulted with ?. for flavour; Skills award() is private, so stamina
 * gains are toast-only. One boat, one blip, idle when no charter is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, SEA_Y, waterLevelAt } from '../entities/Boat';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { terrainHeight } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const DOCK_X = -29, DOCK_Z = 12;
const SHOALS = 5, CHARTER_S = 300, SNAG_S = 10, FISH_R = 7;
const NEAR = 320;
type Bait = 'shrimp' | 'dough' | 'glow';
interface BaitInfo { label: string; bite: number; big: number; smallPay: number; bigPay: number }
const BAIT_INFO: Record<Bait, BaitInfo> = {
  shrimp: { label: 'Shrimp', bite: 1.15, big: 0.08, smallPay: PAY.petty, bigPay: PAY.job },
  dough: { label: 'Dough', bite: 0.85, big: 0.45, smallPay: PAY.petty, bigPay: PAY.job },
  glow: { label: 'Glow', bite: 1.3, big: 0.85, smallPay: PAY.petty * 2, bigPay: PAY.gig },
};
const BAIT_KEYS: Bait[] = ['shrimp', 'dough', 'glow'];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class FishingCharterPro implements System {
  static anchor = { x: DOCK_X, z: DOCK_Z, r: 60 };
  private group = new THREE.Group();
  private def: (typeof BOAT_DEFS)[number];
  private boat: Boat | null = null;
  private ownBoat = false;
  private active = false;
  private shoal = 0;
  private left = 0;
  private snagged = false;
  private snagLeft = 0;
  private bigNext = false; // big catch rolled for the current shoal
  private bait: Bait = 'shrimp';
  private fighting = false;
  private fightT = 0; // seconds of correct holding still needed
  private fightSide = 1; // +1 fish drags to starboard (boat right), -1 to port
  private fightUnheld = 0; // cumulative seconds not holding against the drag
  private panel: HTMLDivElement | null = null;
  private panelKey = '';
  private wxName = 'clear'; private wxRain = 0; private wxStorm = 0; private wxWind = 0;
  private charters = 0;
  private caught = 0;
  private shoalPts: { x: number; z: number }[] = [];
  private ring!: InstHandle;
  private blip: Blip = { x: DOCK_X, z: DOCK_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private prevCamDist = 6.5;

  constructor(private game: Game) {
    (game as any).fishingCharterPro = this;
    this.def = BOAT_DEFS.find((d) => d.id === 'fish') ?? BOAT_DEFS[0];
    this.group.name = 'fishing-charter-pro';
    this.group.visible = false;
    this.buildDock();
    this.findShoals();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: DOCK_X, y: 0.06, z: DOCK_Z, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.buildPanel();
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCharter('You went down on the charter', 0); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fishing-charter', name: 'FISHING CHARTER', glyph: 'F', bg: '#1d5f7a',
        rows: () => [
          { t: 'Fishing Charter', s: this.active ? `Shoal ${this.shoal + 1}/${SHOALS} - ${Math.ceil(this.left)}s left` : `Rent at ${DOCK_X}, ${DOCK_Z} - 5 shoals, finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Rent a charter', s: this.active ? 'Charter live' : `${PAY.petty} dollars, each shoal ${PAY.petty} dollars`, act: () => this.rent() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, shoal: this.shoal, caught: this.caught, snagged: this.snagged, charters: this.charters, timeLeft: Math.max(0, Math.ceil(this.left)), bait: this.bait, fighting: this.fighting, fightLeft: this.fighting ? Math.ceil(this.fightT) : 0, weather: this.wxName, biteRate: +this.biteRate().toFixed(2), night: this.isNight(), x: DOCK_X, z: DOCK_Z };
  }

  private isNight(): boolean { const g = this.game.gfx; return g.night > 0.35 || g.timeOfDay < 5.5 || g.timeOfDay >= 19.5; }

  private readWeather() {
    const w: any = (this.game as any).weather;
    this.wxName = typeof w?.name === 'string' ? w.name : 'clear';
    this.wxRain = Math.min(1, Math.max(0, w?.cur?.rain ?? 0));
    this.wxStorm = Math.min(1, Math.max(0, w?.cur?.storm ?? 0));
    this.wxWind = Math.min(1, Math.max(0, w?.cur?.wind ?? 0.15));
  }

  private biteRate(): number {
    const info = BAIT_INFO[this.bait];
    const wx = 1 - 0.35 * this.wxRain - 0.3 * this.wxStorm - 0.1 * this.wxWind;
    const night = this.isNight() ? (this.bait === 'glow' ? 1.3 : 0.75) : 1;
    return Math.min(1.6, Math.max(0.35, info.bite * wx * night));
  }

  private pickBait(b: Bait) {
    if (this.disposed || this.fighting) return;
    if (b === 'glow' && !this.isNight()) { this.game.hud.toast('GLOW BAIT', 'Glow bait only works at night'); return; }
    if (this.bait === b) return;
    this.bait = b;
    this.panelKey = '';
    this.game.hud.toast('BAIT SET', `${BAIT_INFO[b].label} - ${b === 'shrimp' ? 'fast bite, small fish' : b === 'dough' ? 'rare big fish' : 'night big fish'}`);
  }

  private buildPanel() {
    if (!this.game.hud?.region) return;
    const el = document.createElement('div');
    el.style.cssText = 'display:none;pointer-events:auto;text-align:center;font:700 14px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;margin:4px 0';
    const label = document.createElement('div');
    label.textContent = 'BAIT - 1 shrimp, 2 dough, 3 glow';
    el.appendChild(label);
    const row = document.createElement('div');
    for (const b of BAIT_KEYS) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.dataset.bait = b; btn.textContent = `${BAIT_INFO[b].label} (${b === 'shrimp' ? PAY.petty : b === 'dough' ? PAY.job : PAY.gig})`;
      btn.style.cssText = 'margin:2px;padding:6px 10px;border-radius:8px;border:1px solid #ffd23f;background:#16303a;color:#ffe9b0;font:700 14px Rajdhani,sans-serif;cursor:pointer';
      btn.addEventListener('click', () => this.pickBait(b));
      row.appendChild(btn);
    }
    el.appendChild(row);
    this.game.hud.region('bc').appendChild(el);
    this.panel = el;
  }

  private refreshPanel(nearDock: boolean) {
    if (!this.panel) return;
    const night = this.isNight();
    const key = `${this.active}|${nearDock}|${night}|${this.bait}|${this.fighting}`;
    if (key === this.panelKey) return;
    this.panelKey = key;
    const show = !this.fighting && (this.active || nearDock);
    this.panel.style.display = show ? '' : 'none';
    if (!show) return;
    for (const child of this.panel.children) {
      const row = child as HTMLElement;
      for (const btn of row.querySelectorAll?.('button') ?? []) {
        const b = (btn as HTMLElement).dataset.bait as Bait;
        const on = b === this.bait;
        (btn as HTMLElement).style.outline = on ? '2px solid #ffd23f' : 'none';
        (btn as HTMLElement).style.opacity = b === 'glow' && !night ? '0.45' : '1';
      }
    }
  }

  private waterSpot(x: number, z0: number): THREE.Vector3 {
    const c = this.game.city;
    for (let z = z0; z < z0 + 600; z += 3)
      if (c.isWater(x, z) && SEA_Y - terrainHeight(x, z) >= 1.5) return new THREE.Vector3(x, SEA_Y, z);
    return new THREE.Vector3(x, SEA_Y, z0 + 41);
  }

  private findShoals() {
    // First open-water line south of the dock, then 5 shoals spread along it.
    const base = this.waterSpot(DOCK_X, DOCK_Z);
    const z = base.z + 20;
    this.shoalPts = [];
    for (let i = 0; i < SHOALS; i++) {
      const x = DOCK_X + (i - 2) * 38 + (i % 2 ? 12 : -12);
      this.shoalPts.push({ x, z: z + (i % 2 ? 28 : -14) });
    }
  }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(5, 2.4, 3.4), 0x7a5230), DOCK_X - 4, 1.2, DOCK_Z);
    add(coloured(new THREE.BoxGeometry(5.6, 0.12, 4), 0x4e3018), DOCK_X - 4, 2.5, DOCK_Z);
    add(coloured(new THREE.BoxGeometry(4.4, 0.9, 0.12), 0xffd23f), DOCK_X - 4, 1.7, DOCK_Z + 1.76);
    add(coloured(new THREE.BoxGeometry(2.2, 1.1, 1), 0x2a6fa8), DOCK_X + 3.5, 0.55, DOCK_Z + 1);
    add(coloured(new THREE.CylinderGeometry(0.09, 0.09, 4.4, 6), 0x39434e), DOCK_X + 1, 2.2, DOCK_Z - 1.5);
    add(coloured(new THREE.BoxGeometry(2.4, 0.5, 0.12), 0x59d8ff), DOCK_X + 1, 4.5, DOCK_Z - 1.5);
    add(coloured(new THREE.BoxGeometry(6, 0.16, 1.2), 0x9a6d3f), DOCK_X, 0.08, DOCK_Z + 4);
    for (const dx of [-2.6, 2.6]) add(coloured(new THREE.CylinderGeometry(0.07, 0.07, 1.2, 6), 0x4a3a26), DOCK_X + dx, 0.6, DOCK_Z + 4.5);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'charter-dock'; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private vessel(): Boat | null {
    return this.ownBoat ? this.boat : ((this.game as any).boats?.active as Boat | null);
  }

  private rent() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle || (g as any).flying) return;
    if (Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) > 8) { g.hud.toast('CHARTER DOCK', 'Go to the dock hut first'); return; }
    if (p.cash < PAY.petty) { g.hud.toast('CHARTER RENTAL', `${PAY.petty} dollars needed`); return; }
    // No boat kind in VEHICLE_SPECS (verified); rental is a real Boat.
    void VEHICLE_SPECS;
    const fallback = (g as any).boats?.active as Boat | null;
    if (!this.boat) {
      try { this.boat = new Boat(g, this.def, this.waterSpot(DOCK_X, DOCK_Z), 0); this.boat.moored = true; }
      catch (e) { console.warn('charter boat spawn failed', e); this.boat = null; }
    }
    if (!this.boat && !fallback) { g.hud.toast('CHARTER RENTAL', 'No charter boat available right now'); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'fishing charter rental' });
    this.ownBoat = !!this.boat;
    this.active = true; this.shoal = 0; this.left = CHARTER_S; this.caught = 0;
    this.snagged = false; this.bigNext = false; this.fighting = false; this.panelKey = '';
    const v = this.boat ?? fallback!;
    if (this.ownBoat) v.reset();
    v.driver = 'player'; v.moored = false;
    v.input.throttle = 0; v.input.steer = 0; v.input.brake = true; v.input.boost = false;
    if (this.ownBoat) { p.body.setEnabled(false); this.prevCamDist = g.camDist; g.camDist = 5.5; }
    this.showShoal();
    g.bus.emit('mission', { kind: 'start', id: 'fishing-charter-pro', text: 'Fish 5 shoals from the charter boat' });
    try { const ft = g.feature<{ debug?: () => unknown }>('FishingTournament'); if (ft?.debug) g.hud.toast('CHARTER OUT', `5 shoals, each ${PAY.petty} dollars, finish ${PAY.score} dollars - tournament bait on board`); else g.hud.toast('CHARTER OUT', `5 shoals, each ${PAY.petty} dollars, finish ${PAY.score} dollars`); } catch { g.hud.toast('CHARTER OUT', '5 shoals - follow the blip'); }
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showShoal() {
    const s = this.shoalPts[this.shoal];
    if (!s) return;
    this.bigNext = false; // rolled in fish() from bait + weather + night
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
  }

  private fish() {
    if (!this.active || this.snagged || this.fighting) return;
    this.readWeather();
    const info = BAIT_INFO[this.bait];
    // Big fish: bait first, weather trims it, shoal 3 always has one to show the fight.
    const bigChance = this.shoal === 2 ? 1 : Math.min(0.92, info.big * (1 - 0.3 * this.wxRain - 0.15 * this.wxStorm));
    this.bigNext = Math.random() < bigChance;
    if (this.bigNext) {
      this.fighting = true; this.fightT = 3; this.fightUnheld = 0;
      this.fightSide = Math.random() < 0.5 ? 1 : -1;
      this.blip.color = '#ff5a3a';
      this.game.hud.toast('BIG FISH!', this.fightSide > 0 ? 'It drags the boat to starboard - hold A against it!' : 'It drags the boat to port - hold D against it!');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.caught++;
    const skills = (this.game as any).skills;
    const stamina = typeof skills?.stamina === 'number' ? skills.stamina : null;
    this.game.bus.emit('cash', { amount: info.smallPay, reason: 'fishing charter shoal' });
    this.game.hud.toast(`SHOAL ${this.shoal + 1}/${SHOALS}`, `+${info.smallPay} dollars on ${info.label} (${this.wxName})${stamina !== null ? ` - stamina ${stamina}` : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.shoal === 1 || Math.random() < 0.35) {
      this.snagged = true; this.snagLeft = SNAG_S;
      this.blip.color = '#ff5a3a';
      this.game.hud.toast('LINE SNAGGED!', `Hold to work 1 s to free it, or lose this shoal in ${SNAG_S} s`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      return;
    }
    this.nextShoal();
  }

  private winFight() {
    this.fighting = false; this.bigNext = false;
    const info = BAIT_INFO[this.bait];
    this.caught++;
    this.game.bus.emit('cash', { amount: info.bigPay, reason: 'fishing charter big fish' });
    this.game.hud.toast(`BIG CATCH ${this.shoal + 1}/${SHOALS}`, `+${info.bigPay} dollars on ${info.label} - beats a shrimp cast`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.nextShoal();
  }

  private loseFight() {
    this.fighting = false; this.bigNext = false;
    const lost = BAIT_INFO[this.bait].label;
    this.bait = 'shrimp'; this.panelKey = '';
    this.game.hud.toast('BIG FISH LOST!', `${lost} bait lost - back to shrimp`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextShoal();
  }

  private freeLine() {
    if (!this.active || !this.snagged) return;
    this.snagged = false;
    this.game.hud.toast('LINE FREE', 'Back on the water - fish this shoal');
    this.nextShoal();
  }

  private nextShoal() {
    this.shoal++;
    if (this.shoal >= SHOALS) { this.endCharter(`All 5 shoals banked`, PAY.score); return; }
    this.showShoal();
  }

  private endCharter(why: string, pay: number) {
    if (!this.active) return;
    this.active = false; this.snagged = false; this.fighting = false; this.panelKey = '';
    const g = this.game, p = g.player;
    if (this.ownBoat && this.boat) {
      const b = this.boat;
      b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; b.input.boost = false;
      try { b.reset(); b.moored = true; } catch { /* boat gone */ }
      p.body.setEnabled(true);
      p.body.setTranslation({ x: DOCK_X, y: waterLevelAt(DOCK_X, DOCK_Z) + 1.5, z: DOCK_Z + 2 }, true);
      p.velocity.set(0, 0, 0); p.position.set(DOCK_X, waterLevelAt(DOCK_X, DOCK_Z) + 1.5, DOCK_Z + 2);
      p.mesh.visible = true;
      g.camDist = this.prevCamDist;
    }
    if (pay > 0) { this.charters++; g.bus.emit('cash', { amount: pay, reason: 'fishing charter complete' }); }
    g.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'fishing-charter-pro', text: `${why} - ${this.caught} shoals` });
    g.hud.toast(pay > 0 ? 'CHARTER BANKED!' : 'CHARTER OVER', why + (pay > 0 ? ` +${pay} dollars` : ''));
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.ownBoat || !this.boat || this.game.dead) return;
    const inp = this.game.input;
    this.boat.input.throttle = inp.axis('KeyS', 'KeyW');
    this.boat.input.steer = inp.axis('KeyA', 'KeyD');
    this.boat.input.brake = inp.down('Space');
    this.boat.input.boost = inp.down('ShiftLeft');
    this.boat.fixedUpdate(dt, this.game.time);
    // Weather wave push (applied after Boat resets its forces) + big-fish drag.
    const b = this.boat.body, m = this.boat.def.mass;
    const w: any = (this.game as any).weather;
    const wind = w?.wind as { x: number; z: number } | undefined;
    const storm = Math.min(1, Math.max(0, w?.cur?.storm ?? 0));
    if (wind) b.addForce({ x: wind.x * m * 0.16 * (1 + 2 * storm), y: 0, z: wind.z * m * 0.16 * (1 + 2 * storm) }, true);
    if (this.fighting) {
      const holding = this.fightSide > 0 ? inp.down('KeyA') : inp.down('KeyD');
      const yaw = this.boat.yaw;
      const rx = Math.cos(yaw) * this.fightSide, rz = -Math.sin(yaw) * this.fightSide;
      const k = m * (holding ? 5.5 : 11);
      b.addForce({ x: rx * k, y: 0, z: rz * k }, true);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - DOCK_X, cam.z - DOCK_Z) < NEAR;
    this.readWeather();
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); this.refreshPanel(false); return; }
    if (!this.active) {
      const nearDock = Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) < 8;
      this.refreshPanel(nearDock);
      if (nearDock) { if (g.input.pressed('Digit1')) this.pickBait('shrimp'); else if (g.input.pressed('Digit2')) this.pickBait('dough'); else if (g.input.pressed('Digit3')) this.pickBait('glow'); }
      this.ring.set(DOCK_X, 0.06, DOCK_Z, 2.4 + Math.sin(g.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = DOCK_X; this.blip.z = DOCK_Z; this.blip.color = '#ffd23f'; this.blip.size = 8; g.frameBlips.push(this.blip); }
      if (!g.dead && !p.vehicle && !(g as any).flying && Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) < 6) {
        (g as any).interact?.offer({
          id: 'fishing-charter-rent', x: DOCK_X, y: 1.2, z: DOCK_Z, r: 6, priority: 4,
          label: `Rent a charter boat - ${PAY.petty} dollars, 5 shoals, finish pays ${PAY.score} dollars`,
          act: () => this.rent(),
        });
      }
      this.setHud(camNear ? `FISHING CHARTER - ${BAIT_INFO[this.bait].label} bait, ${this.wxName} bite x${this.biteRate().toFixed(1)}, finish ${PAY.score} dollars` : '');
      return;
    }
    this.refreshPanel(false);
    if (!this.fighting && !this.snagged) { if (g.input.pressed('Digit1')) this.pickBait('shrimp'); else if (g.input.pressed('Digit2')) this.pickBait('dough'); else if (g.input.pressed('Digit3')) this.pickBait('glow'); }
    this.left -= dt;
    if (this.left <= 0) { this.endCharter(`Out of time on shoal ${this.shoal + 1} of ${SHOALS}`, 0); return; }
    if (g.input.pressed('KeyF') && this.ownBoat) { this.endCharter('You got off the charter', 0); return; }
    const v = this.vessel();
    if (!v) { this.endCharter('Charter boat lost', 0); return; }
    if (!this.ownBoat && v !== (g as any).boats?.active) { this.endCharter('Left your boat', 0); return; }
    if (this.ownBoat) {
      v.syncMesh(dt);
      const seat = v.local(0, v.def.seatY, -v.hl * 0.1);
      p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
      p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
      p.facing = v.yaw; p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = v.yaw;
    }
    if (this.fighting) {
      const holding = this.fightSide > 0 ? g.input.down('KeyA') : g.input.down('KeyD');
      if (holding) { this.fightT -= dt; this.fightUnheld = 0; if (this.fightT <= 0) { this.winFight(); if (!this.active) return; } }
      else { this.fightUnheld += dt; if (this.fightUnheld > 2) this.loseFight(); }
      if (this.fighting) {
        const s = this.shoalPts[this.shoal];
        if (s) { this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ff5a3a'; g.frameBlips.push(this.blip); this.ring.set(s.x, waterLevelAt(s.x, s.z) + 0.15, s.z, 3.6 + Math.sin(g.time * 8) * 0.6); this.ring.setVisible(true); }
        this.setHud(`BIG FISH - HOLD ${this.fightSide > 0 ? 'A' : 'D'} (stick) - ${Math.max(0, Math.ceil(this.fightT))}s left`);
        return;
      }
    }
    if (this.snagged) {
      this.snagLeft -= dt;
      if (this.snagLeft <= 0) {
        this.snagged = false;
        this.game.hud.toast('LINE LOST', `The snag took the ${BAIT_INFO[this.bait].label} - next shoal`);
        this.nextShoal();
        if (!this.active) return;
      }
    }
    const s = this.shoalPts[this.shoal];
    if (!s) { this.endCharter('No shoals left', PAY.score); return; }
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.snagged ? '#ff5a3a' : '#ffd23f';
    g.frameBlips.push(this.blip);
    this.ring.set(s.x, waterLevelAt(s.x, s.z) + 0.15, s.z, 3.2 + Math.sin(g.time * 4) * 0.4);
    this.ring.setVisible(true);
    const nearShoal = Math.hypot(v.position.x - s.x, v.position.z - s.z) < FISH_R;
    if (nearShoal && this.snagged) {
      (g as any).interact?.offer({
        id: 'fishing-charter-free', x: s.x, y: waterLevelAt(s.x, s.z) + 1, z: s.z, r: FISH_R, priority: 5, hold: 1,
        label: `Free the snagged line - hold to work - ${Math.ceil(this.snagLeft)}s left`,
        act: () => this.freeLine(),
      });
    } else if (nearShoal) {
      const info = BAIT_INFO[this.bait];
      const hold = Math.round(Math.min(5, Math.max(1.2, 2.4 / this.biteRate())) * 4) / 4;
      (g as any).interact?.offer({
        id: 'fishing-charter-fish', x: s.x, y: waterLevelAt(s.x, s.z) + 1, z: s.z, r: FISH_R, priority: 5, hold,
        label: `Fish shoal ${this.shoal + 1}/${SHOALS} - ${info.label} bait (${this.wxName}), hold ${hold}s, +${info.smallPay} / big ${info.bigPay}`,
        act: () => this.fish(),
      });
    }
    const dist = Math.round(Math.hypot(v.position.x - s.x, v.position.z - s.z));
    this.setHud(this.snagged
      ? `SNAGGED - FREE THE LINE - ${Math.ceil(this.snagLeft)}s left - shoal ${this.shoal + 1}/${SHOALS}`
      : `SHOAL ${this.shoal + 1}/${SHOALS} - ${BAIT_INFO[this.bait].label} - ${this.wxName} - ${Math.ceil(this.left)}s - ${dist}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.boat) { try { this.boat.dispose(); } catch { /* already gone */ } this.boat = null; }
    try { this.ring.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    this.panel?.remove(); this.panel = null;
    delete (this.game as any).fishingCharterPro;
  }
}
