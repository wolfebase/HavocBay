/**
 * S1848 — Window-Shopper Rush. Shop front against a real house wall on the
 * north side of street z = 0 at (-123, -13.3), windows to the street,
 * open 19:00-23:00, on foot. The fun is a
 * resetting alarm: smashing a window starts a 6 s alarm that re-arms if you
 * linger at the broken pane, so you smash, grab one item and move to the next
 * window instead of looting one shop. Chain 4 windows before the 90 s clock
 * runs out to bank PAY.heist. A ringing alarm costs 10 s and adds 20 heat.
 * Perf: one merged shopfront, one InstBatch window batch, one ring, one blip,
 * at most 4 shopkeeper peds, alarm logic on a 1 Hz tick, camera > 300 m = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -123, CZ = 0;
const SHOP_Z = -13.3;         // in front of the house wall (front at z = -14)
const FAR = 300, HEIST_TIME = 90, ALARM_S = 6, LINGER_S = 2, GRAB_R = 4.5;
const WIN_X = [-15, -5, 5, 15];
const ITEMS = ['gold watch', 'cash register', 'diamond ring', 'rare sneakers'];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Win { x: number; state: 0 | 1 | 2; alarm: number; linger: number }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rx = 0) {
  if (ry) g.rotateY(ry);
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class WindowShopperRush implements System {
  static anchor = { x: CX, z: SHOP_Z, r: 140 };
  private group = new THREE.Group();
  private wins: Win[] = WIN_X.map((dx) => ({ x: CX + dx, state: 0 as 0 | 1 | 2, alarm: 0, linger: 0 }));
  private windows!: InstBatch;
  private ring: InstHandle | null = null;
  private keepers: CharacterModel[] = [];
  private keeperPanic: number[] = [0, 0, 0, 0]; // game.time until which keeper i flees
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: SHOP_Z, color: '#e0a83c', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 0;
  private active = false;
  private grabbed = 0;
  private timeLeft = 0;
  private tickAcc = 0;
  private winsDone = 0;
  private cityPeds = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-71, -54, 'the coal hatch'], [-175, -28, 'the laundry door'], [-257, -28, 'the ice cellar']], 120, 'window goods');
    (game as any).windowShopperRush = this;
    this.group.name = 'window-shopper-rush';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, SHOP_Z); if (Number.isFinite(y)) this.gy = Math.max(0, y); } catch { /* fallback */ }
    this.buildShop();
    this.buildWindows();
    this.buildKeepers();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: SHOP_Z + 1, scale: 2.6, color: 0xe0a83c, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shoprush', name: 'SHOP RUSH', glyph: 'S', bg: '#c0392b',
        rows: () => [
          { t: 'Window-Shopper Rush', s: this.active ? `Grabbed ${this.grabbed}/4 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open 19:00-23:00 - smash at the SHOP' : 'Runs 19:00-23:00'), c: '#ff2266' },
          { t: 'Smash & grab 4 windows', s: `Each +${PAY.petty} dollars, finish +${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, grabbed: this.grabbed, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      windows: this.wins.map((w) => w.state), alarms: this.wins.map((w) => w.alarm), open: this.open(),
      keepers: this.keepers.length, cityPeds: this.cityPeds, wins: this.winsDone, x: CX, z: CZ };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 2, SHOP_Z) });
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }
  private refreshWindows() {
    for (let i = 0; i < this.wins.length; i++) {
      _q.identity(); _s.set(2.4, 1.7, 0.14);
      _m.compose(_v.set(this.wins[i].x, this.gy + 1.7, SHOP_Z + 0.35), _q, _s);
      this.windows.setMatrixAt(i, _m);
      this.windows.setColorAt(i, _c.setHex(this.wins[i].state === 0 ? 0x9fd8ff : this.wins[i].state === 1 ? 0xff5533 : 0x1c1c1c));
    }
  }

  private buildShop() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(48, 4.2, 0.6), 0x5a4a42, CX, this.gy + 2.1, SHOP_Z);                  // long wall
    part(p, new THREE.BoxGeometry(48.6, 0.5, 0.9), 0x4a7a5e, CX, this.gy + 4.45, SHOP_Z);                // parapet trim
    part(p, new THREE.BoxGeometry(48.6, 0.35, 1.1), 0x39424a, CX, this.gy + 3.55, SHOP_Z + 0.3);        // awning bar
    part(p, new THREE.BoxGeometry(48, 0.12, 1.5), 0x8a5a4a, CX, this.gy + 3.38, SHOP_Z + 0.75, 0, 0.35); // awning (muted)
    for (let i = 0; i < 7; i++) part(p, new THREE.BoxGeometry(0.45, 4.2, 0.8), 0x39424a, CX - 22.5 + i * 7.5, this.gy + 2.1, SHOP_Z + 0.15); // pillars
    for (let i = 0; i < 5; i++) part(p, new THREE.BoxGeometry(0.35, 0.35, 0.3), 0xd9b86a, CX - 18 + i * 9, this.gy + 3.15, SHOP_Z + 0.25); // trim studs
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'window-shopper-shopfront';
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX, z: SHOP_Z + 1.2, text: 'SMASH & GRAB', color: 0x8a6b52 });
    props.add(this.group, 'desk', { x: CX - 11, z: SHOP_Z + 1.2, text: 'SHOP', color: 0x7a8a92 });
    props.add(this.group, 'lamp', { x: CX - 19, z: SHOP_Z + 1, color: 0xd9b86a });
    props.add(this.group, 'lamp', { x: CX + 19, z: SHOP_Z + 1, color: 0xd9b86a });
    props.add(this.group, 'crates', { x: CX + 21, z: SHOP_Z + 1.5, rotY: 0.3, color: 0xb0894a });
    props.add(this.group, 'barrels', { x: CX - 21, z: SHOP_Z + 1.5, rotY: -0.2, color: 0x4a7a5e });
    props.add(this.group, 'bench', { x: CX + 8, z: SHOP_Z + 2.4, color: 0x8a5a3a });
  }

  private buildWindows() {
    this.windows = inst.batch('box', this.wins.length, { owner: this.group, color: 0x9fd8ff });
    this.refreshWindows();
  }

  private buildKeepers() {
    for (let i = 0; i < 4; i++) {
      try {
        const female = i % 2 === 1;
        const ped = new CharacterModel(female ? MODELS.woman : MODELS.man);
        ped.applyLook(randomLook('worker', female, () => 0.2 + i * 0.13));
        ped.object.position.set(this.wins[i].x, this.gy, SHOP_Z + 0.9);
        ped.object.rotation.y = 0; // face the street (south, in front of the glass)
        ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
        this.group.add(ped.object);
        this.keepers.push(ped);
      } catch { /* keeper optional */ }
    }
  }

  private resetWindows() {
    for (const w of this.wins) { w.state = 0; w.alarm = 0; w.linger = 0; }
    this.grabbed = 0;
    this.refreshWindows();
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('SHOP CLOSED', 'Window runs run 19:00-23:00'); return; }
    this.active = true; this.timeLeft = HEIST_TIME; this.tickAcc = 0;
    this.resetWindows();
    g.bus.emit('mission', { kind: 'start', id: 'window-shopper-rush', text: 'Smash and grab 4 windows before the alarms ring, then get away' });
    g.bus.emit('toast', { big: 'WINDOW RUSH!', small: `Smash, grab, move on - 4 windows bank ${PAY.heist} dollars` });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private smash(i: number) {
    if (!this.active || this.wins[i].state !== 0) return;
    const w = this.wins[i];
    w.state = 1; w.alarm = ALARM_S; w.linger = 0;
    this.refreshWindows();
    this.play('/assets/audio/kenney-impact-sounds/impactGlass_medium_001.ogg', 0.6);
    this.game.shake += 0.03;
    this.game.hud.toast(`WINDOW ${i + 1} SMASHED!`, `Alarm in ${ALARM_S} s - grab the ${ITEMS[i]} fast`);
  }

  private grab(i: number) {
    if (!this.active || this.wins[i].state !== 1) return;
    const w = this.wins[i];
    w.state = 2; w.alarm = 0; w.linger = 0;
    this.grabbed++;
    this.refreshWindows();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'window grab' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'window-shopper-rush', text: `${ITEMS[i]} grabbed ${this.grabbed}/4` });
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    this.game.hud.toast(`${ITEMS[i].toUpperCase()} GRABBED!`, `+${PAY.petty} dollars - ${this.grabbed}/4, next window before the alarm rings`);
    if (this.grabbed >= 4) {
      this.ring?.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private ringAlarm(i: number) {
    const w = this.wins[i];
    w.state = 0; w.alarm = 0; w.linger = 0;
    this.refreshWindows();
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.addHeat(20);
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', 0.6);
    this.game.shake += 0.05;
    this.keeperPanic[i] = this.game.time + 2.5;
    try { (this.game as any).pedestrians?.scare?.(_v.set(w.x, this.gy + 1, SHOP_Z), 25); } catch { /* peds optional */ }
    this.game.hud.toast('ALARM RANG!', `Window ${i + 1} reset - 10 s lost, +20 heat`);
  }

  private tickAlarms() {
    const p = this.game.player.position;
    for (let i = 0; i < this.wins.length; i++) {
      const w = this.wins[i];
      if (w.state !== 1) continue;
      const near = (p.x - w.x) ** 2 + (p.z - SHOP_Z) ** 2 < 16; // within 4 m: lingering
      if (near) {
        w.linger++;
        if (w.linger >= LINGER_S) {
          w.alarm = ALARM_S; w.linger = 0;
          this.game.hud.toast('LINGERING!', `Alarm re-armed at window ${i + 1} - grab it and move on`);
        }
      } else {
        w.linger = 0;
        w.alarm--;
        if (w.alarm <= 0) this.ringAlarm(i);
      }
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.setHud(''); this.ring?.setVisible(false);
    if (ok) {
      this.winsDone++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'window-shopper rush' });
      this.addHeat(80);
      this.game.bus.emit('mission', { kind: 'pass', id: 'window-shopper-rush', text: 'All 4 windows chained - heist banked' });
      this.game.hud.toast('HEIST BANKED!', `All 4 windows chained - +${PAY.heist} dollars`);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'window-shopper-rush' });
      this.game.hud.toast('RUSH OVER', 'The shop reset - chain 4 windows before the alarms ring');
    }
    this.resetWindows();
  }

  private nearestActionable(p: THREE.Vector3): number {
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.wins.length; i++) {
      if (this.wins[i].state === 2) continue;
      const d = (p.x - this.wins[i].x) ** 2 + (p.z - SHOP_Z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > FAR) { this.visible = false; this.group.visible = false; this.setHud(''); return; }
    this.visible = true; this.group.visible = true;
    const g = this.game, p = g.player;
    try { this.cityPeds = (g as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; }
    // Keepers animate near the camera; a panicked keeper flees, then settles back.
    if (camDist < 120) {
      for (let i = 0; i < this.keepers.length; i++) {
        const k = this.keepers[i];
        if (!k) continue;
        const panicking = g.time < this.keeperPanic[i];
        const wantZ = panicking ? SHOP_Z + 0.5 : SHOP_Z + 0.9;
        if (Math.abs(k.object.position.z - wantZ) > 0.05) k.object.position.z = wantZ;
        if (panicking && !k.object.userData.wsrPanic) { k.object.userData.wsrPanic = true; k.whenReady.then(() => k.play('run', 0)).catch(() => {}); }
        if (!panicking && k.object.userData.wsrPanic) { k.object.userData.wsrPanic = false; k.whenReady.then(() => k.play('idle', 0)).catch(() => {}); }
        k.update(dt);
      }
    }
    if (!this.active) {
      this.ring?.setVisible(false);
      const nearStart = (p.position.x - CX) ** 2 + (p.position.z - (SHOP_Z + 1.2)) ** 2 < 36;
      if (!p.vehicle && !g.dead && nearStart) {
        (g as any).interact?.offer({
          id: 'window-shopper-start', x: CX, y: this.gy + 1, z: SHOP_Z + 1.2, r: 6, priority: 4,
          label: this.open() ? `Smash & grab 4 windows - finish +${PAY.heist} dollars` : `Window runs run 19:00-23:00`,
          act: () => this.start(),
        });
        this.setHud(this.open() ? `WINDOW RUSH - smash, grab, move on - finish +${PAY.heist} dollars` : `WINDOW RUSH runs 19:00-23:00`);
      } else {
        this.setHud('');
        if (camDist < 260) { this.blip.x = CX; this.blip.z = SHOP_Z; this.blip.color = '#e0a83c'; g.frameBlips.push(this.blip); }
      }
      return;
    }
    // Active heist.
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tickAlarms(); }
    const next = this.nearestActionable(p.position);
    if (next >= 0) {
      this.blip.x = this.wins[next].x; this.blip.z = SHOP_Z; this.blip.color = '#ff5533'; g.frameBlips.push(this.blip);
      if (this.ring) {
        const anyAlarm = this.wins.some((w) => w.state === 1);
        this.ring.set(this.wins[next].x, this.gy + 0.08, SHOP_Z + 1, 2.6 + Math.sin(g.time * 4) * 0.3);
        this.ring.setColor(anyAlarm ? 0xff3333 : 0xe0a83c);
        this.ring.setVisible(true);
      }
    }
    if (!p.vehicle && next >= 0) {
      const w = this.wins[next];
      const d2 = (p.position.x - w.x) ** 2 + (p.position.z - SHOP_Z) ** 2;
      if (d2 < GRAB_R * GRAB_R) {
        if (w.state === 0) (g as any).interact?.offer({
          id: `window-shopper-smash-${next}`, x: w.x, y: this.gy + 1, z: SHOP_Z, r: GRAB_R, priority: 6,
          label: `Smash window ${next + 1} - ${ITEMS[next]}`,
          act: () => this.smash(next),
        });
        else (g as any).interact?.offer({
          id: `window-shopper-grab-${next}`, x: w.x, y: this.gy + 1, z: SHOP_Z, r: GRAB_R, priority: 7,
          label: `Grab ${ITEMS[next]} - alarm ${Math.max(0, w.alarm)} s!`,
          act: () => this.grab(next),
        });
      }
    }
    const minAlarm = this.wins.reduce((m, w) => (w.state === 1 ? Math.min(m, w.alarm) : m), 99);
    const away = next >= 0 ? Math.round(Math.hypot(p.position.x - this.wins[next].x, p.position.z - SHOP_Z)) : 0;
    this.setHud(`WINDOW RUSH ${this.grabbed}/4 - ${Math.ceil(this.timeLeft)} s left - alarm ${minAlarm === 99 ? '--' : `${minAlarm}s`} - next ${away} m`);
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.windows?.dispose();
    this.ring?.remove();
    this.keepers.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).windowShopperRush;
  }
}
