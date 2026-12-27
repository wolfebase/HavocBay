/**
 * Ticker Tape Heist - steal the tape, own the market.
 * Verified first: game.feature('RoomStockExchange') owns a 12 m canvas ticker
 * wall and 8 desks at (56, -144) with hours 09:00-17:00, but exposes no public
 * ticker / desk API, so when it is loaded this heist reuses its wall and
 * floor; when it is streamed out a merged fallback ticker wall is built on
 * the north face. Start a 4-minute heist and work 4 blipped ticker desks in
 * order: hold 2 s at each to feed the tape machine a false quote (PAY.petty
 * each, +25% while wanted). The ticker ticks every 25 s - a quote that lands
 * in the 5 s window after a tick pays a PAY.big bonus. A clerk ped patrols
 * the floor; caught within 3 m costs 10 s and 50 heat. All 4 quotes bank
 * PAY.heist. One merged fallback wall, 4 desk meshes, one ped, one blip,
 * 1 Hz tick check, on foot, 09:00-17:00 only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 56, CZ = -144, FY = 0.18;
const START_H = 9, END_H = 17;
const HEIST_TIME = 240, TICK_EVERY = 25, TICK_WINDOW = 5, QUOTE_HOLD = 2;
const NEAR = 300;
const DESK_U: readonly number[] = [-9, -3, 3, 9]; // north row of the exchange floor
const QUOTE_SYMS = ['TIDE', 'HVMC', 'NKOL', 'FRTA'] as const;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}
/** Tape desk: top, legs, tape-machine screen and a reel, merged, facing +Z. */
function deskGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const top = tint(flat(new THREE.BoxGeometry(3.4, 0.08, 1.2)), 0x6b4a2a); top.translate(0, 1.02, 0); parts.push(top);
  for (const lx of [-1.5, 1.5]) { const leg = tint(flat(new THREE.BoxGeometry(0.12, 1.02, 1.1)), 0x46301a); leg.translate(lx, 0.51, 0); parts.push(leg); }
  const screen = tint(flat(new THREE.BoxGeometry(1.4, 0.6, 0.05)), 0x2a6a72); screen.translate(0, 1.35, -0.45); parts.push(screen);
  const reel = tint(flat(new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12)), 0xd8a838); reel.rotateX(Math.PI / 2); reel.translate(-1.05, 1.2, -0.2); parts.push(reel);
  const tape = tint(flat(new THREE.BoxGeometry(0.5, 0.02, 0.7)), 0xf2f0e6); tape.translate(0.7, 1.07, 0.2); parts.push(tape);
  const out = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return out;
}

export class TickerTapeHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // ticker wall + 3 run desks: visible only during a heist
  private desks: THREE.Mesh[] = [];
  private deskGeo: THREE.BufferGeometry | null = null;
  private wallMat: THREE.MeshStandardMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private startRing: InstHandle;
  private deskRing: InstHandle;
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3();
  private pedTarget = 0;
  private fleeT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private disposed = false;
  private active = false;
  private target = 0;
  private fed = 0;
  private timeLeft = 0;
  private tickCd = TICK_EVERY;
  private tickWindow = 0;
  private tickFlash = 0;
  private catchCd = 0;
  private done = [false, false, false, false];
  private hz = -1;
  private hasExchange = false;
  private exchangeSeen = false;
  private tmpV = new THREE.Vector3();
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-54, -175, 'the garden gate'], [-153, -110, 'the red shutters'], [-257, -123, 'the news stand']], 130, 'tape');
    (game as any).tickerTapeHeist = this;
    try { const ex = game.feature<unknown>('RoomStockExchange'); this.exchangeSeen = !!ex; this.hasExchange = !!ex; } catch { /* streamed out */ }
    this.group.name = 'ticker-tape-heist';
    this.runGroup.name = 'ticker-tape-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    // At rest only a TAPE sign + 2.5 m ring; desks and the ticker wall appear only while a heist is live.
    props.add(this.group, 'sign', { x: CX, y: FY, z: CZ + 2, rotY: 0, text: 'TAPE', color: 0xffd23f });
    this.startRing = inst.add('ring', { x: CX, y: FY + 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.deskRing = inst.add('ring', { x: CX, y: FY + 0.05, z: CZ - 2, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'tickerheist', name: 'TICKER TAPE', glyph: 'T', bg: '#24406e',
        rows: () => [
          { t: 'Ticker Tape Heist', s: this.active ? `${this.fed}/4 quotes - ${Math.ceil(this.timeLeft)}s left` : `09:00-17:00 at the Bayline exchange (${CX}, ${CZ})${this.exchangeSeen ? ' - ticker wall live' : ''}`, c: '#ffd23f' },
          { t: 'Start the heist', s: `Feed 4 false quotes for ${PAY.heist} dollars`, act: () => this.startHeist() },
        ],
      });
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endHeist(false, 'You went down mid-heist'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slab fallback */ }
    return FY;
  }

  private build() {
    const deskGeo = deskGeometry();
    if (deskGeo) {
      this.deskGeo = deskGeo; this.myGeos.push(deskGeo);
      const mat = mats.std({ vertexColors: true, roughness: 0.6 });
      for (let i = 0; i < 4; i++) {
        const d = new THREE.Mesh(deskGeo, mat);
        d.position.set(CX + DESK_U[i], FY, CZ - 2);
        d.castShadow = false; d.receiveShadow = true;
        d.userData.noBatch = true;
        this.runGroup.add(d); this.desks.push(d);
      }
    }
    // Fallback ticker wall only when the real exchange is not loaded.
    if (!this.hasExchange) {
      const parts: THREE.BufferGeometry[] = [];
      const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
        parts.push(tint(flat(g), hex).translate(x, y, z));
      };
      put(new THREE.BoxGeometry(12.6, 1.6, 0.16), 0x24406e, CX, FY + 3.3, CZ - 6.6);
      put(new THREE.BoxGeometry(12.2, 1.3, 0.1), 0x071018, CX, FY + 3.3, CZ - 6.5);
      put(new THREE.BoxGeometry(0.3, 1.7, 0.3), 0xd8a838, CX - 6.3, FY + 3.3, CZ - 6.6);
      put(new THREE.BoxGeometry(0.3, 1.7, 0.3), 0xd8a838, CX + 6.3, FY + 3.3, CZ - 6.6);
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const frame = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
        frame.castShadow = false; frame.receiveShadow = true; frame.userData.noBatch = true;
        this.runGroup.add(frame);
      }
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.125), this.wallMat = mats.unique({ color: 0x0a1c2c, emissive: 0x39d8ff, emissiveIntensity: 1.1, roughness: 0.4 }));
      panel.position.set(CX, FY + 3.3, CZ - 6.43);
      panel.castShadow = false;
      this.runGroup.add(panel);
      this.myGeos.push(panel.geometry); this.myMats.push(this.wallMat);
    }
  }

  private snd() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private startHeist() {
    if (this.active || this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) { this.game.hud.toast('TICKER TAPE HEIST', `The exchange is open ${START_H}:00-${END_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) { this.game.hud.toast('TICKER TAPE HEIST', 'Park up and go on foot'); return; }
    this.active = true; this.runGroup.visible = true; this.target = 0; this.fed = 0; this.timeLeft = HEIST_TIME;
    this.tickCd = TICK_EVERY; this.tickWindow = 0; this.tickFlash = 0; this.catchCd = 0; this.hz = -1;
    this.done.fill(false);
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'ticker-tape-heist', text: 'Feed 4 false quotes in order, then get away' });
    this.game.bus.emit('toast', { big: 'TAPE HEIST!', small: 'Work the 4 desks in order - hold 2s each, dodge the clerk' });
    this.snd();
  }

  private spawnPed() {
    this.removePed();
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('business', true, () => 0.6));
    this.ped = m;
    this.pedPos.set(CX + 10.6, FY, CZ + 4.6);
    this.pedTarget = 0; this.fleeT = 0;
    m.object.position.copy(this.pedPos);
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
  }

  private removePed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private feedQuote() {
    if (!this.active || this.done[this.target]) return;
    const i = this.target;
    this.done[i] = true; this.fed++;
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `false quote ${QUOTE_SYMS[i]}` });
    let bonus = '';
    if (this.tickWindow > 0) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'false quote landed on the tick' });
      bonus = ` - TICK BONUS +${PAY.big} dollars`;
      this.tickWindow = 0;
    }
    this.game.bus.emit('toast', { big: wanted > 0 ? 'FALSE QUOTE - WANTED BONUS' : 'FALSE QUOTE FED', small: `${QUOTE_SYMS[i]} +${pay} dollars - ${this.fed}/4${bonus}` });
    this.snd();
    if (this.fed >= 4) {
      this.deskRing.setVisible(false);
      this.startRing.setVisible(false);
      this.setHud('');
      if (!this.getaway.on) this.getaway.start(() => { this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ticker tape heist complete' }); this.endHeist(true, 'All 4 false quotes are on the tape'); }, () => this.endHeist(false, 'the getaway failed'));
      return;
    }
    this.target = i + 1;
  }

  private endHeist(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.removePed();
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'ticker-tape-heist' });
    if (win) this.game.bus.emit('toast', { big: 'TAPE OWNED!', small: `${reason} - +${PAY.heist} dollars` });
    else this.game.bus.emit('toast', { big: 'HEIST LOST', small: reason });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, fed: this.fed, target: this.target, timeLeft: Math.ceil(this.timeLeft), tickWindow: this.tickWindow, clerk: !!this.ped, exchange: this.hasExchange, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  /** 1 Hz: the ticker clock. A tick opens a 5 s window where a quote pays big. */
  private checkTick(hz: number) {
    if (hz === this.hz) return;
    this.hz = hz;
    if (!this.active) return;
    if (this.tickWindow > 0) this.tickWindow--;
    this.tickCd--;
    if (this.tickCd <= 0) {
      this.tickCd = TICK_EVERY;
      this.tickWindow = TICK_WINDOW;
      this.tickFlash = 0.6;
      this.game.bus.emit('toast', { big: 'TICKER TICKED', small: 'A quote landing now pays a big bonus - get to the desk' });
    }
  }

  private patrolPoint(i: number): { x: number; z: number } {
    if (i < 4) return { x: CX + DESK_U[i], z: CZ - 4.5 };
    if (i === 4) return { x: CX + 10.6, z: CZ + 4.6 }; // bell podium
    return { x: CX - 10.6, z: CZ + 3.6 }; // broker booth
  }

  private updatePed(dt: number) {
    if (!this.ped || !this.active) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.pedPos.x, p.z - this.pedPos.z) < 3 && this.catchCd <= 0) {
      this.catchCd = 12; this.timeLeft -= 10; this.fleeT = 4;
      this.pedTarget = (this.pedTarget + 2) % 6;
      try { this.game.wanted?.addHeat(50); } catch { /* heat optional */ }
      this.game.bus.emit('toast', { big: 'CAUGHT BY THE CLERK', small: '-10s and +50 heat - she saw the false tape' });
      this.snd();
    }
    const t = this.patrolPoint(this.pedTarget);
    const dx = t.x - this.pedPos.x, dz = t.z - this.pedPos.z, dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.ped.object.rotation.y = Math.atan2(p.x - this.pedPos.x, p.z - this.pedPos.z);
      this.ped.play('idle', 0.2);
      this.pedTarget = (this.pedTarget + 1) % 6;
    } else {
      const speed = this.fleeT > 0 ? 5.2 : 2.6;
      if (this.fleeT > 0) this.fleeT -= dt;
      this.pedPos.x += (dx / dist) * speed * dt;
      this.pedPos.z += (dz / dist) * speed * dt;
      this.pedPos.y = this.ground(this.pedPos.x, this.pedPos.z);
      this.ped.object.rotation.y = Math.atan2(dx, dz);
      this.ped.play('walk', 0.15);
    }
    this.ped.object.position.copy(this.pedPos);
    this.ped.update(dt);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.runGroup.visible = false; this.setHud(''); return; }
    const tod = this.game.gfx.timeOfDay;
    if (tod < START_H || tod >= END_H) {
      if (this.active) this.endHeist(false, 'The exchange closed for the day');
      this.runGroup.visible = false;
      this.group.visible = true;
      this.startRing.set(CX, FY + 0.05, CZ, 2.5); this.startRing.setVisible(true); this.deskRing.setVisible(false);
      this.setHud(`TICKER TAPE HEIST ${START_H}:00-${END_H}:00 - the exchange is closed`);
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      this.startRing.set(CX, FY + 0.05, CZ, 2.5 + Math.sin(this.game.time * 3) * 0.25);
      this.startRing.setColor(0xffd23f); this.startRing.setVisible(true);
      this.deskRing.setVisible(false);
      this.runGroup.visible = false;
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'ticker-tape-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Start Ticker Tape Heist - 4 desks, 4 minutes, then get away, ${PAY.heist} dollars`, act: () => this.startHeist() });
      }
      this.setHud(`TICKER TAPE HEIST ${START_H}:00-${END_H}:00 - hold at the exchange floor`);
      return;
    }
    if (!onFoot) { this.endHeist(false, 'You hopped in a vehicle - the tape jammed'); return; }
    this.runGroup.visible = true;
    this.timeLeft -= dt;
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.tickFlash > 0) {
      this.tickFlash -= dt;
      if (this.wallMat) this.wallMat.emissiveIntensity = 1.1 + Math.max(0, this.tickFlash) * 3;
    }
    this.checkTick(Math.floor(this.game.time));
    if (this.timeLeft <= 0) { this.endHeist(false, 'Time ran out with quotes still on the floor'); return; }
    this.updatePed(dt);
    const gx = CX + DESK_U[this.target], gz = CZ - 2;
    for (let i = 0; i < this.desks.length; i++) this.desks[i].visible = !this.done[i];
    this.deskRing.set(gx, FY + 0.05, gz, 2.4 + Math.sin(this.game.time * 5) * 0.25);
    this.deskRing.setColor(this.tickWindow > 0 ? 0x3cdc5a : 0xffd23f);
    this.deskRing.setVisible(true);
    this.startRing.setVisible(false);
    this.blip.x = gx; this.blip.z = gz;
    this.game.frameBlips.push(this.blip);
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    if ((p.x - gx) ** 2 + (p.z - gz) ** 2 < 12) {
      (this.game as any).interact?.offer({ id: `ticker-tape-desk-${this.target}`, x: gx, y: 1, z: gz, r: 3.5, priority: 6, hold: QUOTE_HOLD, label: `Feed false ${QUOTE_SYMS[this.target]} quote ${this.target + 1} of 4 - ${pay} dollars${this.tickWindow > 0 ? ` - TICK BONUS +${PAY.big}` : ''}`, act: () => this.feedQuote() });
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`TICKER TAPE HEIST ${mm}:${String(ss).padStart(2, '0')} - ${this.fed}/4 quotes - NEXT desk ${this.target + 1}${this.tickWindow > 0 ? ` - TICK BONUS ${this.tickWindow}s!` : ''}`);
  }

  dispose() {
    this.getaway.dispose();
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.startRing.remove();
    this.deskRing.remove();
    this.hud?.remove();
    delete (this.game as any).tickerTapeHeist;
  }
}
