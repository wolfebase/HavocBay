/**
 * S1113 - Tide Tunnel Breakout: drive the flood tunnel, beat the water.
 * Sewer.ts runs underground (floor y=-6, ladder chamber at x=82, z=-369), so
 * cars cannot use it: this builds a surface flood-tunnel tube from the same
 * entry point (82, -369) running north to (82, -328), shown only during a run
 * (start sign + lamp on the pavement at (95, -388); ring run only). In your own car, 18:00-02:00,
 * open 4 exit gates in order (hold 1 s, PAY.petty each) in 4 minutes for
 * PAY.heist. Water rises 1 m every 30 s: a gate opened mid-rise pays +25%
 * but costs 10 s, a gate while wanted pays +25%. A warden ped patrols the
 * exits - within 3 m costs 10 s. One merged tunnel, 4 gate meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 82, CZ = -369, END_Z = -328;
const ENTRY_X = CX + 13, ENTRY_Z = -388;     // pavement start marker, 21 m north of the old (94, -367)
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1;
const RISE_EVERY = 30;
const RISE_WINDOW = 5;
const CATCH_R = 3;
const CATCH_COOLDOWN = 5;

const GATES: { z: number; label: string }[] = [
  { z: -361, label: 'Sluice Gate' },
  { z: -354, label: 'Pump Gate' },
  { z: -347, label: 'Tide Gate' },
  { z: -339, label: 'Exit Gate' },
];

export class TideTunnelBreakout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private entryRing: InstHandle;
  private gateRing: InstHandle;
  private gateMeshes: THREE.Mesh[] = [];
  private gateMats: THREE.MeshStandardMaterial[] = [];
  private tunnelParts: THREE.Object3D[] = [];
  private water: THREE.Mesh;
  private waterMat: THREE.MeshStandardMaterial;
  private glowMat!: THREE.MeshStandardMaterial;
  private warden: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: GATES[0].z, color: '#37c8ff', size: 10 };
  private getaway: Getaway;
  private active = false;
  private idx = 0;
  private opened = 0;
  private startedAt = 0;
  private endsAt = 0;
  private lastCatchAt = 0;
  private nextAt = 0;
  private disposed = false;
  private sewerSeen = false;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[123, -481, 'the red shutters'], [218, -481, 'the news stand'], [287, -421, 'the coal hatch']], 120, 'prisoner list');
    (game as any).tideTunnelBreakout = this;
    this.sewerSeen = Boolean((game as any).sewer);
    this.group.name = 'tide-tunnel-breakout';
    this.game.gfx.scene.add(this.group);
    this.buildTunnel();
    props.add(this.group, 'sign', { x: ENTRY_X, z: ENTRY_Z, rotY: -Math.PI / 2, text: 'TIDE TUNNEL', color: 0x2a7a8a });
    props.add(this.group, 'lamp', { x: ENTRY_X + 1.5, z: ENTRY_Z + 2, color: 0x2a7a8a });
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 3.2, color: 0x37c8ff, owner: this.group, visible: false });
    this.gateRing = inst.add('ring', { x: CX, y: 0.06, z: GATES[0].z, scale: 3.5, color: 0xffd23f, owner: this.group });
    this.gateRing.setVisible(false);
    this.waterMat = mats.unique({ color: 0x1a7fa8, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.82, emissive: 0x0a4a66, emissiveIntensity: 0.5 });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(6.4, Math.abs(END_Z - CZ) - 2), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(CX, -0.35, (CZ + END_Z) / 2);
    this.water.castShadow = false;
    this.group.add(this.water);
    this.setTunnelVisible(false);   // tunnel/gates/water only while a run is on
    this.warden = new CharacterModel(MODELS.man);
    this.warden.applyLook(randomLook('police', false, () => 0.61));
    this.warden.object.position.set(CX + 2.2, 0, GATES[0].z);
    this.warden.object.visible = false;
    this.warden.whenReady.then(() => this.warden.play('idle', 0)).catch(() => {});
    this.group.add(this.warden.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'tidetunnel', name: 'TIDE TUNNEL', glyph: 'W', bg: '#0f4f66',
        rows: () => [
          { t: 'Tide Tunnel Breakout', s: this.active ? `${this.opened}/4 gates - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left, water +${this.waterLevel()}m` : `Night flood tunnel 18:00-02:00 at ${ENTRY_X}, ${ENTRY_Z}`, c: '#37c8ff' },
          { t: this.active ? 'Breakout running' : 'Drive the tunnel', s: this.active ? `4 gates, finish ${PAY.heist} dollars` : `4 gates, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active && !this.getaway.on) this.finish(false, 'Went down in the tunnel'); });
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private wanted(): boolean { return (this.game.wanted?.level ?? 0) > 0; }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private elapsed(): number { return this.active ? Math.max(0, this.game.time - this.startedAt) : 0; }

  private waterLevel(): number { return Math.min(3, Math.floor(this.elapsed() / RISE_EVERY)); }

  private rising(): boolean { return this.active && (this.elapsed() % RISE_EVERY) < RISE_WINDOW; }

  private box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private buildTunnel() {
    const concrete: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const z0 = CZ - 2, z1 = END_Z + 1, len = z1 - z0, mid = (z0 + z1) / 2;
    // Trench floor, side walls, entry/exit portals, overhead ribs, walkway rails.
    this.box(concrete, CX, -0.22, mid, 8.4, 0.44, len);
    this.box(concrete, CX - 4.1, 1.05, mid, 0.5, 2.1, len);
    this.box(concrete, CX + 4.1, 1.05, mid, 0.5, 2.1, len);
    this.box(concrete, CX - 4.1, 2.25, mid, 0.7, 0.3, len);
    this.box(concrete, CX + 4.1, 2.25, mid, 0.7, 0.3, len);
    this.box(concrete, CX, 1.6, z0, 9.2, 3.2, 0.6);
    this.box(concrete, CX, 1.6, z1, 9.2, 3.2, 0.6);
    for (let i = 0; i <= 8; i++) {
      const z = z0 + 3 + i * ((len - 6) / 8);
      this.box(dark, CX, 3.35, z, 8.6, 0.45, 0.45);
      this.box(dark, CX - 3.9, 3.1, z, 0.4, 0.55, 0.4);
      this.box(dark, CX + 3.9, 3.1, z, 0.4, 0.55, 0.4);
      this.box(glow, CX, 3.05, z, 1.1, 0.14, 0.14);
    }
    for (let i = 0; i < 12; i++) {
      const z = z0 + 3 + i * 3.7;
      this.box(dark, CX - 3.6, 0.55, z, 0.16, 1.1, 0.16);
      this.box(dark, CX + 3.6, 0.55, z, 0.16, 1.1, 0.16);
    }
    const defs: [THREE.BufferGeometry[], THREE.Material][] = [
      [concrete, mats.std({ color: 0x6f7a82, roughness: 0.9 })],
      [dark, mats.std({ color: 0x2a3138, roughness: 0.55, metalness: 0.6 })],
      [glow, (this.glowMat = mats.unique({ color: 0x0b3a4a, emissive: 0x37c8ff, emissiveIntensity: 1.2, roughness: 0.5 }))],
    ];
    for (const [list, mat] of defs) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.tunnelParts.push(mesh);
    }
    // Four exit gates: individual meshes so each can slide open.
    for (const g of GATES) {
      const m = mats.unique({ color: 0xffb347, roughness: 0.45, metalness: 0.6, emissive: 0xcc7700, emissiveIntensity: 0.45 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.6, 0.35), m);
      mesh.position.set(CX, 1.3, g.z);
      mesh.castShadow = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.tunnelParts.push(mesh);
      this.gateMeshes.push(mesh);
      this.gateMats.push(m);
    }
  }

  private setTunnelVisible(v: boolean) {
    for (const o of this.tunnelParts) o.visible = v;
    if (this.water) this.water.visible = v;
  }

  private resetGates() {
    for (let i = 0; i < this.gateMeshes.length; i++) {
      this.gateMeshes[i].position.set(CX, 1.3, GATES[i].z);
      this.gateMeshes[i].visible = true;
      this.gateMats[i].emissiveIntensity = 0.45;
    }
    this.water.position.y = -0.35;
    this.waterMat.opacity = 0.82;
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'TIDE TUNNEL CLOSED', small: 'The flood tunnel runs 18:00-02:00' }); return; }
    if (!this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'NEED A CAR', small: 'Drive into the tunnel mouth to break out' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'TIDE TUNNEL', small: 'The next breakout opens in a moment' }); return; }
    this.active = true;
    this.idx = 0; this.opened = 0;
    this.startedAt = this.game.time;
    this.endsAt = this.game.time + DURATION;
    this.lastCatchAt = 0;
    this.resetGates();
    this.setTunnelVisible(true);
    this.warden.object.position.set(CX + 2.2, 0, GATES[0].z);
    this.warden.object.visible = true;
    this.warden.whenReady.then(() => this.warden.play('walk', 0)).catch(() => {});
    this.gateRing.setVisible(true);
    this.entryRing.setVisible(true);
    this.entryRing.setColor(0xffd23f);
    this.game.bus.emit('crime', { kind: 'tide-tunnel-breakout', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-tunnel-breakout', text: 'Open 4 flood-tunnel exit gates in 4 minutes, then get away' });
    this.game.bus.emit('toast', { big: 'TIDE TUNNEL LIVE', small: `4 minutes - hold 1 s per gate, finish pays ${PAY.heist} dollars` });
    this.playSound();
  }

  private openGate() {
    if (!this.active || this.idx >= GATES.length) return;
    const i = this.idx;
    const w = this.wanted();
    const r = this.rising();
    const pay = Math.round(PAY.petty * (w ? 1.25 : 1) * (r ? 1.25 : 1));
    if (r) {
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'MID-RISE GATE', small: 'Opened in rising water - +25% but 10 s off the clock' });
    }
    this.gateMeshes[i].visible = false;
    this.opened++;
    this.game.bus.emit('cash', { amount: pay, reason: 'tunnel exit gate' });
    this.addHeat(15);
    this.game.bus.emit('toast', { big: `GATE ${i + 1}/4 OPEN`, small: `+${pay} dollars${w ? ' (wanted +25%)' : ''}${r ? ' (rising +25%)' : ''} - ${GATES[i].label}` });
    this.playSound();
    this.idx++;
    if (this.idx >= GATES.length && !this.getaway.on) { this.gateRing.setVisible(false); this.entryRing.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true, 'All 4 gates opened'), () => this.finish(false, 'The getaway failed')); }
  }

  private finish(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.warden.object.visible = false;
    this.gateRing.setVisible(false);
    this.entryRing.setVisible(false);
    this.entryRing.setColor(0x37c8ff);
    this.resetGates();
    this.setTunnelVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tide tunnel breakout complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-tunnel-breakout' });
      this.game.bus.emit('toast', { big: 'TIDE TUNNEL BANKED', small: `Beat the water - bonus +${PAY.heist} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-tunnel-breakout' });
      this.game.bus.emit('toast', { big: 'TIDE TUNNEL FAILED', small: `${why} - ${this.opened}/4 gates` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - (CZ + END_Z) / 2) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const inCar = Boolean(this.game.player.vehicle) && !this.game.dead;

    if (!this.active) {
      this.entryRing.setVisible(this.open());
      this.setHud(this.open() ? ((p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 30 * 30 && !inCar ? 'TIDE TUNNEL - drive a car into the blue ring' : '') : 'TIDE TUNNEL - flood tunnel runs 18:00-02:00, drive in to break out');
      if (this.open() && inCar && this.game.time >= this.nextAt && (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'tide-tunnel-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Drive the flood tunnel - 4 gates, then get away, finish ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false, 'The water won'); return; }
    this.entryRing.set(ENTRY_X, 0.06, ENTRY_Z, 3.2 + Math.sin(this.game.time * 2) * 0.25);

    // Water rises 1 m every 30 s, easing up inside each rise window.
    const level = this.waterLevel();
    const frac = this.rising() ? (RISE_WINDOW - (this.elapsed() % RISE_EVERY)) / RISE_WINDOW : 0;
    const targetY = -0.35 + level + (this.rising() ? (1 - frac) * 0.9 : 0);
    if (Math.abs(this.water.position.y - targetY) > 0.005) this.water.position.y += (targetY - this.water.position.y) * Math.min(1, dt * 3);
    this.waterMat.emissiveIntensity = this.rising() ? 1.1 : 0.5;

    // Warden patrols between the first and last gate along the tunnel wall.
    const wo = this.warden.object;
    const top = GATES[0].z, bot = GATES[GATES.length - 1].z;
    const range = top - bot;
    const t = (this.elapsed() * 2.2 / range) % 2;
    const wz = t < 1 ? top - t * range : bot + (t - 1) * range;
    wo.position.set(CX + 2.2, 0, wz);
    wo.rotation.y = t < 1 ? Math.PI : 0;
    if (Math.abs(cam.x - CX) < 140 && Math.abs(cam.z - (CZ + END_Z) / 2) < 140) this.warden.update(dt);
    if (this.game.time - this.lastCatchAt > CATCH_COOLDOWN && (p.x - wo.position.x) ** 2 + (p.z - wo.position.z) ** 2 < CATCH_R * CATCH_R) {
      this.lastCatchAt = this.game.time;
      this.endsAt -= 10;
      this.addHeat(20);
      this.game.bus.emit('toast', { big: 'WARDEN SPOTTED YOU!', small: 'Caught in the tunnel - 10 s off the clock' });
      this.playSound();
    }

    const cur = GATES[this.idx];
    if (cur) {
      this.blip.x = CX; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.gateRing.set(CX, 0.06, cur.z, 3.5 + Math.sin(this.game.time * 3) * 0.3);
      this.gateRing.setColor(this.rising() ? 0xff4444 : 0xffd23f);
      const d2 = (p.x - CX) ** 2 + (p.z - cur.z) ** 2;
      const left = Math.ceil(this.endsAt - this.game.time);
      this.setHud(`TIDE TUNNEL - ${left}s - gate ${this.idx + 1}/4 (${cur.label}) - opened ${this.opened} - water +${level}m${this.rising() ? ' RISING!' : ''}${this.wanted() ? ' - wanted +25%' : ''}`);
      if (inCar && d2 < 36) {
        (this.game as any).interact?.offer({
          id: `tide-tunnel-gate-${this.idx}`, x: CX, y: 1, z: cur.z, r: 6, priority: 5, hold: HOLD_S, vehicleOk: true,
          label: `Open ${cur.label} ${this.idx + 1}/4 - hold, ${Math.round(PAY.petty * (this.wanted() ? 1.25 : 1) * (this.rising() ? 1.25 : 1))} dollars${this.rising() ? ' (rising water!)' : ''}`,
          act: () => this.openGate(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), idx: this.idx, opened: this.opened,
      gates: GATES.length, sewerSeen: this.sewerSeen,
      waterLevel: this.waterLevel(), rising: this.rising(),
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.entryRing.remove();
    this.gateRing.remove();
    if (this.warden.object.parent) this.warden.object.parent.remove(this.warden.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | undefined;
        if (mat && this.gateMats.includes(mat as THREE.MeshStandardMaterial)) (mat as THREE.Material).dispose();
      }
    });
    this.waterMat.dispose();
    this.glowMat?.dispose();
    this.gateMats.forEach((m) => m.dispose());
    delete (this.game as any).tideTunnelBreakout;
  }
}
