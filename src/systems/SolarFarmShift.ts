/**
 * S763 - Solar Farm Panel Shift: wipe, tilt, sun pay.
 * SolarFarm (src/world/SolarFarm.ts) keeps its panel spots private - only
 * debug() is public - so this shift builds its own 3 ground panels on the
 * pavement north of the z=82 street (hut at -369, 69; panels at z 69-71),
 * tilted by the hour, and consults
 * game.feature('SolarFarm')?.debug() and game.weather?.raining with ?. only.
 * Hours 08:00-16:00: an interact.offer at the cleaning hut starts a
 * 3-minute round over 5 panels in shuffled order (3 panel spots + 2 extra
 * cleaning rows on panel 1 and 3). Hold 1 s to wipe and tilt each, each
 * pays PAY.petty. A dusty glare (35% per panel, forced on the 2nd) needs a
 * hold 1 s to re-wipe first or the panel is lost. A clear-sky bonus
 * (20% per panel, suppressed when raining) pays double. All 5 pays PAY.job.
 * One blip, one inst ring batch, at most 3 panel meshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -369, CZ = 69; // 13 m north of the z=82 lane; all targets stay in the z 69-71 pavement strip
const ROUND_SECONDS = 180, NEAR = 600, GLARE_WINDOW = 12;
const OPEN_FROM = 8, OPEN_TO = 16;

interface Target { name: string; mesh: number; x: number; z: number; y: number; row: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0) {
  g.rotateX(rx); g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
function box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0) {
  part(list, new THREE.BoxGeometry(w, h, d), hex, x, y, z, rx, ry);
}
function cyl(list: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  part(list, new THREE.CylinderGeometry(rt, rb, h, seg), hex, x, y, z, rx, 0);
}

export class SolarFarmShift implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private panels: THREE.Group[] = [];
  private glass: THREE.MeshStandardMaterial[] = [];
  private targets: Target[] = [];
  private rings!: InstBatch;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private done = 0;
  private missed = 0;
  private kind: 'clear' | 'dusty' | 'normal' = 'normal';
  private glareLeft = 0;
  private glareSeen = false;
  private rounds = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).solarFarmShift = this;
    this.group.name = 'solar-farm-panel-shift';
    this.game.gfx.scene.add(this.group);
    this.buildTargets();
    this.buildStatics();
    this.buildPanels();
    this.rings = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0xffd23f });
    this.rings.visible = false;
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 14, sz: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound('You went down mid-round'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'solar-shift', name: 'SOLAR SHIFT', glyph: 'S', bg: '#8a6d00',
        rows: () => [
          { t: 'Panel Shift', s: this.active ? `Panel ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `08:00-16:00, finish pays ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start a round', s: this.active ? 'Round live' : `Wipe and tilt 5 panels, each ${PAY.petty} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }

  private buildTargets() {
    const mk = (name: string, mesh: number, x: number, z: number, row: number): Target => ({ name, mesh, x, z, y: this.ground(x, z), row });
    this.targets = [
      mk('Panel 1 - main row', 0, CX - 18, 69, 0),
      mk('Panel 2 - main row', 1, CX + 9, 69, 0),
      mk('Panel 3 - main row', 2, CX + 18, 69, 0),
      mk('Panel 1 - cleaning row', 0, CX - 18, 71, 1),
      mk('Panel 3 - cleaning row', 2, CX + 18, 71, 1),
    ];
  }

  private buildStatics() {
    const p: THREE.BufferGeometry[] = [];
    const cy = this.ground(CX, CZ);
    // cleaning hut + buckets at the show spot (shallow, z 68-70.3, clear of the buildings north)
    box(p, 6, 3.2, 2.6, CX, cy + 1.6, CZ, 0xd9d2c2);
    box(p, 6.6, 0.25, 3.2, CX, cy + 3.35, CZ, 0xffd23f);
    box(p, 1.4, 2.2, 0.15, CX, cy + 1.1, CZ - 1.35, 0x2e3238);
    cyl(p, 0.4, 0.4, 0.8, CX - 4.2, cy + 0.4, 69.5, 0x2e6f9e, 10);
    cyl(p, 0.4, 0.4, 0.8, CX - 2.8, cy + 0.4, 69.5, 0x2e6f9e, 10);
    // support legs + cable tray for each of the 3 panels
    for (const t of [this.targets[0], this.targets[1], this.targets[2]]) {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(p, 0.14, 0.7, 0.14, t.x + sx * 1.1, t.y + 0.35, t.z + sz * 0.8, 0x6a7078);
      box(p, 0.6, 0.16, 3, t.x, t.y + 0.1, t.z + 1.8, 0x6a7078);
      // gravel pad under each work spot (all 5 targets)
    }
    for (const t of this.targets) box(p, 4, 0.18, 3, t.x, t.y + 0.09, t.z, 0x9a917f);
    // corner posts flanking the pavement row (not a line across the z=82 lane)
    for (const [px, pz] of [[CX - 22, 69.5], [CX + 22, 69.5], [CX - 22, 71], [CX + 22, 71]] as const)
      box(p, 0.14, 1.0, 0.14, px, cy + 0.5, pz, 0xffd23f);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.name = 'solar-shift-statics'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPanels() {
    const spots = [this.targets[0], this.targets[1], this.targets[2]];
    for (let i = 0; i < 3; i++) {
      const t = spots[i];
      const g = new THREE.Group();
      g.position.set(t.x, t.y + 0.72, t.z);
      const parts: THREE.BufferGeometry[] = [];
      box(parts, 2.6, 0.1, 1.8, 0, 0, 0, 0x9aa6b0);
      box(parts, 2.3, 0.05, 1.5, 0, 0.07, 0, 0x1d2b45);
      box(parts, 2.3, 0.03, 0.16, 0, 0.11, -0.45, 0x3a6a9a);
      box(parts, 2.3, 0.03, 0.16, 0, 0.11, 0.45, 0x3a6a9a);
      const geo = mergeGeometries(parts, false);
      parts.forEach((part) => part.dispose());
      if (geo) {
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.55 }));
        mesh.name = 'solar-shift-panel'; mesh.castShadow = false;
        g.add(mesh);
      }
      const glassMat = mats.unique({ color: 0x2a6ab0, roughness: 0.15, metalness: 0.6, emissive: 0x1d4e80, emissiveIntensity: 0.4 });
      const glass = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.04, 1.5), glassMat);
      glass.position.y = 0.09; glass.name = 'solar-shift-glass'; glass.castShadow = false;
      g.add(glass);
      this.glass.push(glassMat);
      g.rotation.x = -0.35;
      this.group.add(g);
      this.panels.push(g);
    }
  }

  private raining() { return (this.game as any).weather?.raining === true; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private solarFarmNote(): string {
    try {
      const d = this.game.feature('SolarFarm')?.debug?.() as any;
      if (d && typeof d.exported === 'number') return `rooftop farm exported ${Math.round(d.exported)} kWh today`;
    } catch { /* no SolarFarm */ }
    return 'ground farm ready';
  }

  private startRound() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('PANEL SHIFT CLOSED', `Opens ${OPEN_FROM}:00 - closes ${OPEN_TO}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('PANEL SHIFT', 'Go to the cleaning hut first'); return; }
    this.active = true; this.idx = 0; this.done = 0; this.missed = 0; this.timeLeft = ROUND_SECONDS; this.glareSeen = false;
    this.order = [0, 1, 2, 3, 4];
    for (let i = 4; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp; }
    this.game.bus.emit('mission', { kind: 'start', id: 'solar-farm-panel-shift', text: 'Wipe and tilt 5 panels - re-wipe dusty glare, double on clear sky' });
    this.game.hud.toast('PANEL SHIFT', `5 panels in 3 minutes - each ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.armCurrent();
  }

  private armCurrent() {
    if (this.idx >= this.order.length) { this.finishRound(); return; }
    this.glareLeft = GLARE_WINDOW;
    if (this.idx === 1 && !this.glareSeen) this.kind = 'dusty';
    else if (Math.random() < 0.35) this.kind = 'dusty';
    else if (!this.raining() && Math.random() < 0.2) this.kind = 'clear';
    else this.kind = 'normal';
    if (this.kind === 'dusty') this.glareSeen = true;
    const t = this.targets[this.order[this.idx]];
    this.blip.x = t.x; this.blip.z = t.z;
    this.blip.color = this.kind === 'dusty' ? '#ff8a3a' : this.kind === 'clear' ? '#3cdc5a' : '#ffd23f';
    this.beam.setTRS(t.x, t.y, t.z, 1.6, 14, 1.6); this.beam.setColor(this.kind === 'dusty' ? 0xff8a3a : this.kind === 'clear' ? 0x3cdc5a : 0xffd23f); this.beam.setVisible(true);
    if (this.kind === 'dusty') this.game.hud.toast('DUSTY GLARE!', 'Dust film on the glass - re-wipe it fast or lose this panel');
    else if (this.kind === 'clear') this.game.hud.toast('CLEAR SKY!', 'Sun is out - this panel pays double');
    this.refreshRings();
  }

  private refreshRings() {
    this.rings.visible = this.active;
    for (let i = 0; i < 5; i++) {
      const t = this.targets[this.order[i]];
      const done = i < this.idx;
      this.tmpM.makeTranslation(t.x, t.y + 0.06, t.z);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, this.tmpC.setHex(i === this.idx ? (this.kind === 'dusty' ? 0xff8a3a : this.kind === 'clear' ? 0x3cdc5a : 0xffd23f) : done ? 0x3cdc5a : 0x6a7078));
    }
  }

  private current(): Target { return this.targets[this.order[this.idx]]; }

  private rewipe() {
    if (!this.active || this.kind !== 'dusty') return;
    this.kind = this.raining() ? 'normal' : 'clear';
    this.game.hud.toast('GLARE CLEARED!', 'Glass clean - now wipe and tilt the panel');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.refreshRings();
    this.beam.setColor(0xffd23f); this.blip.color = '#ffd23f';
  }

  private wipeTilt() {
    if (!this.active || this.kind === 'dusty') return;
    const t = this.current();
    const pay = this.kind === 'clear' ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `solar shift: ${t.name}` });
    this.game.hud.toast(`PANEL CLEAN ${this.done + 1}/5`, `${t.name} wiped and tilted - +${pay} dollars${this.kind === 'clear' ? ' (clear-sky double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++;
    this.idx++;
    this.armCurrent();
  }

  private loseCurrent(why: string) {
    this.missed++;
    this.game.hud.toast('PANEL LOST', `${this.current().name} - ${why}`);
    this.idx++;
    this.armCurrent();
  }

  private finishRound() {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.beam.setVisible(false);
    this.setHud('');
    if (this.missed === 0 && this.done >= 5) {
      this.rounds++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'solar farm panel shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'solar-farm-panel-shift', text: `5 panels wiped and tilted - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `5 panels clean - +${PAY.job} dollars - ${this.solarFarmNote()}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'solar-farm-panel-shift', text: `${this.done} of 5 panels` });
      this.game.hud.toast('SHIFT OVER', `${this.done} of 5 wiped, ${this.missed} lost - no job payout`);
    }
  }

  private endRound(why: string) {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.beam.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'solar-farm-panel-shift', text: why });
    this.game.hud.toast('SHIFT OVER', why);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) {
      this.group.visible = false;
      if (this.active) { this.timeLeft -= dt; if (this.timeLeft <= 0) this.endRound('Out of time - the round ran 3 minutes'); }
      return;
    }
    this.group.visible = true;
    // sun tracking: tilt follows the hour, clean panels glow a little brighter
    const tod = this.game.gfx.timeOfDay;
    const tilt = THREE.MathUtils.clamp((tod - 6) / 12, 0, 1);
    for (let i = 0; i < this.panels.length; i++) {
      this.panels[i].rotation.x = -0.25 - tilt * 0.35 + Math.sin(this.game.time * 0.6 + i * 0.9) * 0.012;
      const isTarget = this.active && this.current()?.mesh === i;
      this.glass[i].emissiveIntensity = isTarget ? 1.4 : 0.4 + tilt * 0.5;
    }
    const p = this.game.player.position;
    if (!this.active) {
      this.rings.visible = false; this.beam.setVisible(false);
      if (this.open()) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'solar-farm-panel-shift-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start panel shift - 5 panels, finish pays ${PAY.job} dollars`,
            act: () => this.startRound(),
          });
        }
        this.setHud(this.open() ? `PANEL SHIFT - wipe and tilt 5 panels in 3 minutes - finish pays ${PAY.job} dollars - shifts banked ${this.rounds}` : `PANEL SHIFT - opens ${OPEN_FROM}:00, closes ${OPEN_TO}:00`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(`Out of time on panel ${this.idx + 1} of 5`); return; }
    const t = this.current();
    if (this.kind === 'dusty') {
      this.glareLeft -= dt;
      if (this.glareLeft <= 0) { this.loseCurrent('the dusty glare won'); return; }
    }
    this.game.frameBlips.push(this.blip);
    this.refreshRings();
    this.beam.setTRS(t.x, t.y, t.z, 1.6 + Math.sin(this.game.time * 5) * 0.25, 14, 1.6 + Math.sin(this.game.time * 5) * 0.25);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
      if (this.kind === 'dusty') {
        (this.game as any).interact?.offer({
          id: 'solar-farm-panel-shift-rewipe', x: t.x, y: 1.3, z: t.z, r: 3.5, priority: 5, hold: 1,
          label: `Re-wipe ${t.name} - hold to work - ${Math.ceil(this.glareLeft)}s left`,
          act: () => this.rewipe(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'solar-farm-panel-shift-wipe', x: t.x, y: 1.3, z: t.z, r: 3.5, priority: 5, hold: 1,
          label: `Wipe and tilt ${t.name} ${this.idx + 1}/5 - hold to work, +${this.kind === 'clear' ? PAY.petty * 2 : PAY.petty} dollars${this.kind === 'clear' ? ' (clear-sky double)' : ''}`,
          act: () => this.wipeTilt(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.kind === 'dusty'
      ? `DUSTY GLARE - RE-WIPE ${t.name} - ${Math.ceil(this.glareLeft)}s left - ${this.done}/5 clean - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${this.kind === 'clear' ? 'CLEAR SKY (DOUBLE PAY) - ' : ''}WIPE AND TILT ${t.name} ${this.idx + 1}/5 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - t.x, p.z - t.z))}m away`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, missed: this.missed,
      kind: this.kind, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      rounds: this.rounds, open: this.open(), raining: this.raining(),
      solarFarm: !!this.game.feature('SolarFarm'), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mat = m.material as THREE.Material; if (this.glass.includes(mat as THREE.MeshStandardMaterial)) mat.dispose(); } });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).solarFarmShift;
  }
}
