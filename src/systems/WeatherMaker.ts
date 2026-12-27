import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -287, CZ = -123, NEAR = 300, RUN_S = 240, LEAK = 112;
const TARGETS = [
  { x: -246, z: -123 }, { x: -287, z: -164 }, { x: -328, z: -123 }, { x: -287, z: -82 },
];
const _v = new THREE.Vector3();

export class WeatherMaker implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cloud!: THREE.Mesh;
  private cloudMat = mats.uniqueBasic({ color: 0x8fa8c8, transparent: true, opacity: 0.55, depthWrite: false });
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disc!: InstHandle;
  private blip: Blip = { x: TARGETS[0].x, z: TARGETS[0].z, color: '#7be8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private charge = 0;
  private clean = 0;
  private earned = 0;
  private checkAcc = 0;
  private fxT = 0;
  private prevWeather: string | null = null;
  private prevAuto = true;

  constructor(private game: Game) {
    (game as any).weatherMaker = this;
    this.group.name = 'weather-maker';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: TARGETS[0].x, y: 0.05, z: TARGETS[0].z, scale: 4, color: 0x7be8ff, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: TARGETS[0].x, y: 0, z: TARGETS[0].z, sx: 2.4, sy: 28, sz: 2.4, color: 0x7be8ff, owner: this.group, visible: false });
    this.disc = inst.add('disc', { x: CX, y: 0.08, z: CZ, scale: 6, color: 0x9fd8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'weathermaker', name: 'WEATHER', glyph: 'W', bg: '#2a6fd8',
      rows: () => [{ t: 'Weather Shrine', s: this.active ? `Target ${this.idx + 1}/4 - charge ${Math.round(this.charge)}%` : '13:00-21:00 - brew a cloud', c: '#7be8ff' },
        { t: 'Brew a run', s: `${PAY.job} dollars clean, ${PAY.gig} dollars all 4`, act: () => this.start() }],
    });
  }

  private build() {
    props.add(this.group, 'tent', { x: CX, z: CZ, rotY: Math.PI / 2, color: 0x2a6fd8 });
    props.add(this.group, 'stall', { x: CX - 7, z: CZ - 4, rotY: Math.PI / 4, text: 'WEATHER SHRINE', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 5, rotY: Math.PI, color: 0x7be8ff });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8, text: 'RAIN', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 5, rotY: 0.3, color: 0x2a6fd8 });
    props.add(this.group, 'barrels', { x: CX - 9, z: CZ + 5, rotY: 0.15, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ + 8, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX + 4, z: CZ + 8, rotY: Math.PI / 2, color: 0xf0621c });
    const parts: THREE.BufferGeometry[] = [];
    const spots: [number, number, number, number][] = [[0, 0, 0, 7], [-6, -1, 1, 5], [6, -1, -1, 5], [-2.5, 1.8, 2, 4.5], [2.5, 1.6, -2, 4.5], [0, -1.6, 0, 5.5]];
    for (const [x, y, z, r] of spots) {
      const g = new THREE.SphereGeometry(r, 12, 8).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.cloud = new THREE.Mesh(geo, this.cloudMat);
    this.cloud.position.set(CX, 22, CZ);
    this.cloud.castShadow = false;
    this.cloud.userData.hero = true;
    this.cloud.userData.noBatch = true;
    this.group.add(this.cloud);
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 21; }
  private weather() { return (this.game as any).weather as { setWeather?: (n: string, i?: boolean) => void; name?: string; auto?: boolean } | undefined; }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('WEATHER SHRINE CLOSED', '13:00-21:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Brew a cloud on foot'); return; }
    const wx = this.weather();
    this.prevWeather = wx?.name ?? 'clear'; this.prevAuto = wx?.auto !== false;
    if (wx) { wx.auto = false; wx.setWeather?.('overcast', false); }
    this.active = true; this.idx = 0; this.charge = 0; this.clean = 0; this.earned = 0; this.timeLeft = RUN_S; this.fxT = 0;
    this.ring.setVisible(true); this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'weather-maker', text: 'Brew clouds and burst them on 4 targets' });
    this.game.hud.toast('WEATHER MAKER', `4 targets - release at 85-100% charge - ${RUN_S / 60} minutes`);
  }

  private release() {
    if (!this.active) return;
    const d = TARGETS[this.idx];
    const c = this.charge;
    if (c < 65) {
      this.timeLeft -= 10;
      try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
      this.game.hud.toast('BURST ON YOU', '-10s and +10 heat - charge more first');
    } else if (c < 85) {
      const pay = Math.floor(PAY.job / 2);
      this.earned += pay;
      this.game.bus.emit('cash', { amount: pay, reason: 'sloppy rain' });
      this.game.hud.toast('SLOPPY RAIN', `+${pay} dollars - too weak, aim for 85-100%`);
    } else {
      this.clean++; this.earned += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean rain' });
      this.game.hud.toast('CLEAN RAIN', `+${PAY.job} dollars - ${this.clean}/4 clean`);
    }
    this.fxT = 1.2;
    this.disc.set(d.x, 0.08, d.z, 8);
    this.disc.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(d.x, 1, d.z) });
    this.next();
  }

  private leak() {
    if (!this.active) return;
    this.game.hud.toast('CLOUD LEAKED', 'Overcharged past 112% - it fizzled, target lost');
    this.next();
  }

  private next() {
    this.charge = 0; this.fxT = Math.max(this.fxT, 1.2);
    this.idx++;
    if (this.idx >= TARGETS.length) { this.finish(true, 'Run done'); return; }
    const d = TARGETS[this.idx];
    this.ring.set(d.x, 0.05, d.z, 4);
    this.beam.setTRS(d.x, 0, d.z, 2.4, 28, 2.4);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.charge = 0;
    this.ring.setVisible(false); this.beam.setVisible(false); this.disc.setVisible(false);
    const wx = this.weather();
    if (wx) { wx.auto = this.prevAuto; if (this.prevWeather) wx.setWeather?.(this.prevWeather, false); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'weather-maker' });
    if (ok && this.clean === 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'weather gig all clean' });
      this.game.hud.toast('WEATHER GIG', `+${PAY.gig} dollars - all 4 clean`);
    } else if (ok) {
      this.game.hud.toast('RUN DONE', `${why} - no gig bonus: ${this.clean}/4 clean`);
    } else {
      this.game.hud.toast('RUN FAILED', why);
    }
    this.setHud('');
  }

  private tick1Hz() {
    if (!this.active) return;
    this.charge += 9;
    if (this.charge >= LEAK) { this.leak(); return; }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed || !this.cloud) return;
    const cam = this.game.gfx.camera.position;
    const far = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const p = this.game.player.position;
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.tick1Hz(); }
    if (this.fxT > 0) {
      this.fxT -= dt;
      const k = Math.max(0.2, 1.2 - this.fxT);
      const d = TARGETS[Math.max(0, this.idx - 1)];
      this.disc.set(d.x, 0.08, d.z, 8 + k * 10);
      this.disc.setColor(0x9fd8ff);
      if (this.fxT <= 0) this.disc.setVisible(false);
    }
    if (!this.active) {
      this.cloud.position.set(CX + Math.sin(this.game.time * 0.4) * 2, 22 + Math.sin(this.game.time * 0.8) * 1, CZ);
      const s = 0.9 + Math.sin(this.game.time * 1.1) * 0.05;
      this.cloud.scale.set(s, s, s);
      this.cloudMat.opacity = 0.55;
      const nearShrine = Math.hypot(p.x - CX, p.z - CZ) < 8 && !this.game.player.vehicle && !this.game.dead;
      if (nearShrine) {
        (this.game as any).interact?.offer({
          id: 'weather-maker-brew', x: CX, y: 1, z: CZ, r: 8, priority: 5,
          label: this.hoursOpen() ? `Brew a cloud - 4 targets - ${PAY.job} dollars clean, ${PAY.gig} dollars all 4` : 'Weather shrine - 13:00-21:00',
          act: () => this.start(),
        });
        this.setHud(this.hoursOpen() ? `WEATHER SHRINE - brew a cloud: charge to 85-100%, then burst it on the blip` : 'WEATHER SHRINE - 13:00-21:00');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - clouds went flat'); return; }
    const d = TARGETS[this.idx];
    this.blip.x = d.x; this.blip.z = d.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(d.x, 0.05, d.z, 4 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setColor(this.charge >= 85 && this.charge < LEAK ? 0x55ff99 : this.charge < 65 ? 0xff8866 : 0x7be8ff);
    this.beam.setTRS(d.x, 0, d.z, 2.4, 28, 2.4);
    const onFoot = !this.game.player.vehicle;
    this.cloud.position.set(p.x + Math.sin(this.game.time * 0.7) * 1.5, 20 + Math.sin(this.game.time * 1.3) * 0.8, p.z);
    const cs = 0.7 + (this.charge / 100) * 0.55;
    this.cloud.scale.set(cs, cs, cs);
    this.cloudMat.opacity = 0.45 + Math.min(1, this.charge / 100) * 0.3;
    if (Math.hypot(p.x - d.x, p.z - d.z) < 9 && onFoot && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: `weather-maker-release-${this.idx}`, x: d.x, y: 1, z: d.z, r: 9, priority: 8, hold: 1.2,
        label: this.charge < 65 ? `Hold to burst - ${Math.round(this.charge)}% TOO EARLY` : this.charge < 85 ? `Hold to release - ${Math.round(this.charge)}% weak` : `Hold to burst CLEAN - ${Math.round(this.charge)}%`,
        act: () => this.release(),
      });
    }
    this.setHud(`WEATHER ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - charge ${Math.round(this.charge)}% ${this.charge >= 85 && this.charge < LEAK ? 'CLEAN!' : this.charge >= 65 ? 'weak' : 'too early'} - ${this.clean} clean`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, charge: Math.round(this.charge), timeLeft: Math.round(this.timeLeft), clean: this.clean, earned: this.earned }; }

  dispose() {
    this.disposed = true;
    if (this.active) this.finish(false, 'Streamed out');
    this.ring.remove(); this.beam.remove(); this.disc.remove();
    if (this.cloud) this.cloud.geometry.dispose();
    this.cloudMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).weatherMaker;
  }
}
