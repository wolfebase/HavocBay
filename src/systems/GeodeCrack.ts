import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
// Moved from (600, -2600), inside the foot of a mountain, to the level country plot
// (600, -2290), ground y 51.8. near.mjs 600 -2290 52: flat, LEVEL PLOT radius 52 m,
// free: nothing within 52 m. All props stay within 12 m of the centre.
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 600, CZ = -2290, NEAR = 300;
const OPEN_H = 10, CLOSE_H = 20, RUN_S = 240, N_GEO = 6;
const BENCH_Y = 0.95, SWING_CD = 0.45, SWING_PCT = 11, MIN_CASH = 20;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _p = new THREE.Vector3();

function hash(n: number): number { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }

interface Geode { x: number; z: number; y: number; crack: number; gone: boolean; shownBucket: number }

export class GeodeCrack implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private geodes!: InstBatch;
  private glints!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private selRing: ReturnType<typeof inst.add> | null = null;
  private hammer: THREE.Mesh | null = null;
  private hammerGeo: THREE.BoxGeometry | null = null;
  private hammerMat: THREE.MeshStandardMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private sel = 0;
  private swingCd = 0;
  private swingAnim = 0;
  private elapsed = 0;
  private shownSel = -1;
  private wins = 0;
  private arr: Geode[] = [];
  private prospectors: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).geodeCrack = this;
    this.group.name = 'geode-crack';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-geode-crack') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    const base = this.gy(CX, CZ);
    for (let i = 0; i < N_GEO; i++) {
      const x = CX - 2.75 + i * 1.1;
      this.arr.push({ x, z: CZ, y: this.gy(x, CZ) + BENCH_Y, crack: 0, gone: false, shownBucket: -1 });
    }
    this.build(base);
    this.geodes = inst.batch('sphere', N_GEO, { owner: this.group });
    this.glints = inst.batch('orb', N_GEO, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    this.refreshGeodes(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'geode', name: 'GEODE CRACK', glyph: 'G', bg: '#b5892e',
      rows: () => [
        { t: 'Geode Crack', s: this.active ? `${Math.max(0, Math.ceil(this.timeLeft))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
        { t: 'Start cracking', s: `${PAY.petty} dollars entry`, act: () => this.start() },
      ],
    });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 51.8;
  }

  private build(base: number) {
    this.ring = inst.add('ring', { x: CX, y: base + 0.08, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.selRing = inst.add('ringThin', { x: CX, y: base + 1.02, z: CZ, scale: 0.8, color: 0x7ee8ff, owner: this.group });
    props.add(this.group, 'stall', { x: CX - 6, y: this.gy(CX - 6, CZ + 5), z: CZ + 5, rotY: 0.2, text: 'GEODE\nCRACK', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 5.5, y: this.gy(CX + 5.5, CZ + 4), z: CZ + 4, rotY: -0.35, color: 0x8a5a3a });
    props.add(this.group, 'lamp', { x: CX - 5, y: this.gy(CX - 5, CZ - 5), z: CZ - 5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, y: this.gy(CX + 6, CZ - 4.5), z: CZ - 4.5, rotY: -0.6, color: 0xffe9a0 });
    // Cracking bench: thick wooden top on trestle legs, plus a rock foot.
    const parts: THREE.BufferGeometry[] = [];
    const part = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    part(7.6, 0.22, 1.5, CX, base + BENCH_Y - 0.11, CZ);
    part(7.6, 0.1, 1.2, CX, base + BENCH_Y - 0.3, CZ);
    for (const lx of [-3.4, 3.4]) {
      part(0.2, BENCH_Y - 0.3, 0.2, CX + lx, base + (BENCH_Y - 0.3) / 2, CZ - 0.55);
      part(0.2, BENCH_Y - 0.3, 0.2, CX + lx, base + (BENCH_Y - 0.3) / 2, CZ + 0.55);
    }
    part(1.4, 0.35, 1.0, CX + 4.3, base + 0.18, CZ + 1.2, 0.3); // cash-out stump
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a5a3a, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Hammer leaning on the bench, animated while swinging.
    this.hammerGeo = new THREE.BoxGeometry(0.12, 1.1, 0.12);
    this.hammerMat = mats.unique({ color: 0x6b4a2a, roughness: 0.7, metalness: 0.2 });
    this.hammer = new THREE.Mesh(this.hammerGeo, this.hammerMat);
    this.hammer.position.set(CX - 3.6, base + 1.3, CZ + 0.4);
    this.hammer.rotation.z = 0.5;
    this.hammer.castShadow = false;
    this.hammer.userData.noBatch = true;
    this.group.add(this.hammer);
    // Four prospectors watching the bench.
    for (let i = 0; i < 4; i++) {
      const a = hash(i + 90) * Math.PI * 2, r = 7 + hash(i + 91) * 5;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(x, this.gy(x, z), z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.prospectors.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'geode crack entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_S; this.sel = 0; this.swingCd = 0; this.swingAnim = 0;
    for (const g of this.arr) { g.crack = 0; g.gone = false; g.shownBucket = -1; }
    this.refreshGeodes(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'geode-crack', text: 'Crack geodes, cash out before they shatter' });
    this.game.hud.toast('GEODE CRACK', `4 minutes - crack, then cash out before it shatters`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) });
  }

  stop() { if (this.active) this.finish(false, 'stopped'); }
  busy() { return this.active; }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-geode-crack', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'geode-crack' });
      this.game.hud.toast('CRACKED CLEAN', 'Geodes sold - nice swings');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'geode-crack' });
      this.game.hud.toast(why === 'time' ? 'TIME UP' : 'GEODE CRACK OVER', 'The bench is closed for now');
    }
    this.setHud('');
  }

  private refreshGeodes(force = false) {
    for (let i = 0; i < N_GEO; i++) {
      const g = this.arr[i];
      _m.makeScale(g.gone ? 0.001 : 0.46, g.gone ? 0.001 : 0.36, g.gone ? 0.001 : 0.46);
      _m.setPosition(g.x, g.y + 0.34, g.z);
      this.geodes.setMatrixAt(i, _m);
      const bucket = g.gone ? -2 : Math.floor(g.crack / 15);
      if (force || bucket !== g.shownBucket) {
        g.shownBucket = bucket;
        this.geodes.setColorAt(i, _c.setHex(g.gone ? 0x333333 : g.crack < 40 ? 0x8d8a86 : g.crack < 75 ? 0xa8b8c4 : 0xcfe8ff));
      }
    }
  }

  private swing() {
    if (!this.active || this.swingCd > 0) return;
    const g = this.arr[this.sel];
    if (!g || g.gone) return;
    this.swingCd = SWING_CD; this.swingAnim = 0.35;
    g.crack = Math.min(100, g.crack + SWING_PCT);
    this.game.bus.emit('cash', { amount: 8, reason: 'geode crack' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.35, position: _p.set(g.x, 1, g.z) });
    this.refreshGeodes();
    if (g.crack >= 100) this.shatter(g);
    else if (g.crack >= 90) this.game.hud.toast('PERFECT ZONE', 'Cash out now - one more swing shatters it');
  }

  private shatter(g: Geode) {
    g.gone = true;
    const lost = takeUpTo(this.game, PAY.petty, 'geode shattered');
    this.game.hud.toast('SHATTERED', lost > 0 ? `-${lost} dollars - the crystal is gone` : 'The crystal is gone');
    this.refreshGeodes(true);
    let any = false;
    for (let i = 0; i < N_GEO; i++) if (!this.arr[i].gone) { this.sel = i; any = true; break; }
    if (!any) this.finish(false, 'all gone');
  }

  private cashOut() {
    if (!this.active) return;
    const g = this.arr[this.sel];
    if (!g || g.gone) return;
    if (g.crack < MIN_CASH) { this.game.hud.toast('TOO SOON', 'Crack it more first - aim for 90 percent'); return; }
    const perfect = g.crack >= 90;
    const pay = perfect ? PAY.score : PAY.job;
    g.gone = true;
    this.game.bus.emit('cash', { amount: pay, reason: perfect ? 'perfect geode crack' : 'geode crack sold' });
    this.game.hud.toast(perfect ? 'PERFECT CRACK' : 'SOLD', `+${pay} dollars - crystal intact`);
    this.refreshGeodes(true);
    for (let i = 0; i < N_GEO; i++) if (!this.arr[i].gone) { this.sel = i; break; }
    if (!this.arr.some((x) => !x.gone)) this.finish(true, 'all sold');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += dt;
    if (this.swingCd > 0) this.swingCd -= dt;
    if (this.swingAnim > 0) {
      this.swingAnim -= dt;
      if (this.hammer) this.hammer.rotation.x = Math.sin(Math.max(0, this.swingAnim) / 0.35 * Math.PI) * 0.9;
    } else if (this.hammer) this.hammer.rotation.x = 0;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atBench = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25;
    const atStump = onFoot && (p.x - (CX + 4.3)) ** 2 + (p.z - (CZ + 1.2)) ** 2 < 9;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'time'); return; }
      if (atBench) {
        if (this.game.input.pressed('KeyA')) this.sel = (this.sel + N_GEO - 1) % N_GEO;
        if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % N_GEO;
        if (this.arr[this.sel]?.gone) {
          for (let k = 0; k < N_GEO; k++) { const n = (this.sel + 1 + k) % N_GEO; if (!this.arr[n].gone) { this.sel = n; break; } }
        }
        if (this.game.input.down('KeyE')) this.swing();
        (this.game as any).interact?.offer({
          id: 'geode-crack-swing', x: CX, y: 1, z: CZ, r: 5, priority: 5,
          label: `Swing the hammer on geode ${this.sel + 1} - crack ${Math.round(this.arr[this.sel]?.crack ?? 0)} percent`,
          act: () => this.swing(),
        });
      }
      if (atStump) {
        (this.game as any).interact?.offer({
          id: 'geode-crack-cash', x: CX + 4.3, y: 1, z: CZ + 1.2, r: 3, priority: 9,
          label: `Cash out geode ${this.sel + 1} - ${Math.round(this.arr[this.sel]?.crack ?? 0)} percent`,
          act: () => this.cashOut(),
        });
      }
      this.game.frameBlips.push(this.blip);
    } else if (this.open() && onFoot && atBench) {
      (this.game as any).interact?.offer({
        id: 'geode-crack-start', x: CX, y: 1, z: CZ, r: 5, priority: 5, hold: 1,
        label: `Start geode cracking - entry ${PAY.petty} dollars, 4 minutes`,
        act: () => this.start(),
      });
    }

    // Selection ring + crystal glints (only while near the bench).
    if (this.sel !== this.shownSel) {
      this.shownSel = this.sel;
      const g = this.arr[this.sel];
      if (g) this.selRing?.set(g.x, g.y + 0.02, g.z, 0.85);
    }
    for (let i = 0; i < N_GEO; i++) {
      const g = this.arr[i];
      const pulse = 0.75 + Math.sin(this.elapsed * 5 + i * 1.7) * 0.25;
      const s = g.gone || g.crack <= 0 ? 0.001 : (0.4 + (g.crack / 100) * 0.7) * (i === this.sel ? pulse : 0.8);
      _m.makeScale(s, s, s); _m.setPosition(g.x, g.y + 0.62, g.z);
      this.glints.setMatrixAt(i, _m);
      if (i === this.sel && g.crack >= 40 && !g.gone) this.glints.setColorAt(i, _c.setHex(g.crack >= 90 ? 0xffe94d : 0x7ee8ff));
    }

    if (dx * dx + dz * dz < 120 * 120) for (const w of this.prospectors) w.update(dt);

    const secs = Math.max(0, Math.ceil(this.timeLeft));
    if (this.active && atBench) {
      const g = this.arr[this.sel];
      this.setHud(`GEODE ${this.sel + 1} - ${Math.round(g?.crack ?? 0)} percent - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - A/D pick, hold E swing`);
    } else if (this.active) {
      this.setHud(`GEODE CRACK - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - cash out at the stump`);
    } else if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      this.setHud(this.open() ? `GEODE CRACK - entry ${PAY.petty} dollars, cash out before it shatters` : 'GEODE CRACK - open 10:00-20:00');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sel: this.sel + 1, crack: Math.round(this.arr[this.sel]?.crack ?? 0), timeLeft: Math.max(0, Math.round(this.timeLeft)), wins: this.wins, geodes: N_GEO };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !(m.geometry as any).userData?.shared) m.geometry.dispose();
    });
    if (this.hammerMat) this.hammerMat.dispose();
    this.ring?.remove();
    this.selRing?.remove();
    this.geodes?.dispose();
    this.glints?.dispose();
    this.hud?.remove();
    delete (this.game as any).geodeCrack;
  }
}
