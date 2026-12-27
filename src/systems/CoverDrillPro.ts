/**
 * S781 — Cover Drill Pro: peek, slide, stay hidden.
 * Training yard (94, -70) on the pavement: a 3-minute drill through 5 cover spots in order.
 * Hold-to-work 1 s at each spot snaps the player into cover (teleport + crouch,
 * PlayerCover via game.feature('PlayerCover') / game.cover: inCover + slides
 * are polled with ?. — PlayerCover exposes no public snap method, only the V
 * toggle). Each snap pays PAY.petty; a clean slide (20% roll, or a real
 * PlayerCover slide during the spot) pays double. A spotter peeks once per
 * spot (35%): hold-to-work 1 s to stay low, or wanted heat +0.5 star
 * (game.wanted.addHeat(50)). Finishing all 5 pays PAY.score.
 * One blip, one ped, idle when no drill is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const YARD_X = 94, YARD_Z = -70;
const DRILL_SECONDS = 180;
const NEAR = 300;
const SPOT_R = 3.5;
const SPOTTER_R = 4.5;
const SPOTTER_WINDOW = 6;
const SPOTTER_CHANCE = 0.35;
const SLIDE_CHANCE = 0.2;
// Cover spots in order, all on pavements 12 m from a street centre line.
const SPOTS: readonly [number, number][] = [
  [94, -70], [110, -70], [152, -70], [94, -54], [152, -54],
];

export class CoverDrillPro implements System {
  static anchor = { x: YARD_X, z: YARD_Z, r: 80 };
  private group = new THREE.Group();
  private yardRing!: InstHandle;
  private spotRing!: InstHandle;
  private spotBeam!: InstHandle;
  private blip: Blip = { x: YARD_X, z: YARD_Z, color: '#5ec8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private drills = 0;
  private spotter: CharacterModel | null = null;
  private spotterActive = false;
  private spotterT = 0;
  private slideBase = 0;
  private cleanSlide = false;

  constructor(private game: Game) {
    (game as any).coverDrillPro = this;
    this.group.name = 'cover-drill-pro';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.yardRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 3, color: 0x5ec8ff, owner: this.group });
    this.spotRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 2, color: 0x5ec8ff, owner: this.group, visible: false });
    this.spotBeam = inst.add('beam', { x: YARD_X, y: 0, z: YARD_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0x5ec8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'Down in the drill - drill over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cover-drill-pro', name: 'COVER DRILL', glyph: 'C', bg: '#0d3b55',
        rows: () => [
          { t: 'Cover Drill Pro', s: this.running ? `Cover spot ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 cover spots, spotters peek', c: '#5ec8ff' },
          { t: 'Start drill', s: this.running ? 'Drill live' : `Yard at 94, -70 - finish pays ${PAY.score} dollars`, act: () => this.startDrill() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private coverApi(): { inCover?: boolean; slides?: number } | undefined {
    return (this.game.feature<any>('PlayerCover') ?? (this.game as any).cover ?? undefined) as any;
  }

  private buildDressing() {
    // One crate + one low wall per cover spot, plus yard blocks: two merged meshes.
    const crates: THREE.BufferGeometry[] = [];
    const walls: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); list.push(g);
    };
    for (const [x, z] of SPOTS) {
      add(crates, x, 0.6, z, 2.4, 1.2, 2.4, 0.25);
      add(crates, x + 0.2, 1.8, z - 0.2, 1.7, 1.1, 1.7, -0.1);
      add(walls, x, 0.5, z + 2.2, 3.6, 1.0, 0.7, 0.1);
    }
    add(crates, YARD_X - 1, 0.6, YARD_Z + 4, 2.4, 1.2, 2.4, 0.3); // crate at (93, -66), pavement
    add(crates, YARD_X + 6, 0.6, YARD_Z + 4, 2.4, 1.2, 2.4, -0.2);
    add(walls, YARD_X, 0.5, YARD_Z + 8, 4.4, 1.0, 0.7, 0);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(crates, mats.std({ color: 0x8a6a38, roughness: 0.85 }), 'cover-drill-crates');
    mk(walls, mats.std({ color: 0x33505e, roughness: 0.7, metalness: 0.3 }), 'cover-drill-walls');
  }

  private spotPos(i: number) { const s = SPOTS[i] ?? SPOTS[0]; return { x: s[0], z: s[1] }; }

  private startDrill() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - YARD_X, p.z - YARD_Z) > 6) {
      this.game.hud.toast('COVER DRILL PRO', 'Go to the training yard first');
      return;
    }
    this.running = true; this.index = 0; this.timeLeft = DRILL_SECONDS;
    this.slideBase = this.coverApi()?.slides ?? 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'cover-drill-pro', text: 'Snap into 5 cover spots - stay hidden' });
    this.game.hud.toast('COVER DRILL', `5 cover spots in 3 minutes - each ${PAY.petty} dollars, finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showSpot();
  }

  private showSpot() {
    const s = this.spotPos(this.index);
    this.spotRing.set(s.x, 0.06, s.z, 2); this.spotRing.setVisible(true);
    this.spotBeam.set(s.x, 0, s.z, 1); this.spotBeam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#5ec8ff'; this.blip.size = 9;
    this.slideBase = this.coverApi()?.slides ?? 0;
    this.cleanSlide = false;
    this.spotterActive = false;
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
  }

  private spawnSpotter(x: number, z: number) {
    if (this.spotter) { this.spotter.object.position.set(x, 0, z); this.spotter.object.rotation.y = 0; return; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('police', false, () => 0.63)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.PI;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.spotter = m;
  }

  private snapInto() {
    if (!this.running) return;
    const s = this.spotPos(this.index);
    // Snap: pin the player at the cover spot, crouched, facing the wall.
    const p = this.game.player;
    p.teleport(new THREE.Vector3(s.x, p.position.y, s.z - 1.4));
    p.velocity.set(0, 0, 0);
    p.crouch = true;
    p.facing = 0;
    const rolled = Math.random() < SLIDE_CHANCE;
    const pay = (rolled || this.cleanSlide) ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'cover drill snap' });
    if (rolled || this.cleanSlide) this.game.hud.toast(`CLEAN SLIDE AT SPOT ${this.index + 1}/5`, `Double pay +${pay} dollars`);
    else this.game.hud.toast(`SNAPPED INTO COVER ${this.index + 1}/5`, `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    // 35% per spot: a spotter peeks once — stay low within the window.
    if (Math.random() < SPOTTER_CHANCE) {
      this.spotterActive = true; this.spotterT = SPOTTER_WINDOW;
      this.spawnSpotter(s.x + 6, s.z + 3);
      this.game.hud.toast('SPOTTER PEEKING!', 'Hold to stay low before he spots you');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.nextSpot();
    }
  }

  private stayLow() {
    if (!this.running || !this.spotterActive) return;
    this.spotterActive = false;
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
    this.game.hud.toast('STAYED LOW', `Spot ${this.index + 1}/5 - spotter loses you`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextSpot();
  }

  private spotterSpotted() {
    this.spotterActive = false;
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.hud.toast(`SPOTTED AT SPOT ${this.index + 1}/5`, 'Spotter saw you - wanted +0.5 star');
    this.nextSpot();
  }

  private nextSpot() {
    this.index++;
    if (this.index >= SPOTS.length) { this.finishDrill(); return; }
    this.showSpot();
  }

  private finishDrill() {
    this.drills++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'cover drill complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'cover-drill-pro', text: `All 5 cover spots - +${PAY.score} dollars` });
    this.game.hud.toast('DRILL COMPLETE!', `All 5 spots - +${PAY.score} dollars (drills ${this.drills})`);
    this.endDrill(true);
  }

  private endDrill(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.spotterActive = false;
    this.spotRing.setVisible(false); this.spotBeam.setVisible(false);
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DRILL OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'cover-drill-pro', text: `Time up on cover spot ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on spot ${this.index + 1} of 5`);
    this.endDrill(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - YARD_X, cam.z - YARD_Z) < NEAR;
    this.group.visible = camNear || this.running;
    if (!this.running) {
      this.yardRing.set(YARD_X, 0.06, YARD_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.yardRing.setVisible(camNear);
      if (!camNear) return;
      this.blip.x = YARD_X; this.blip.z = YARD_Z; this.blip.color = '#5ec8ff'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle
        && (p.x - YARD_X) ** 2 + (p.z - YARD_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'cover-drill-pro-yard', x: YARD_X, y: 1, z: YARD_Z, r: 4.5, priority: 4,
          label: `Start cover drill - 5 cover spots, finish pays ${PAY.score} dollars`,
          act: () => this.startDrill(),
        });
      }
      this.setHud(`COVER DRILL PRO - 5 cover spots, ${DRILL_SECONDS / 60} minutes, slide for double pay - drills ${this.drills}`);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    const cov = this.coverApi();
    if (cov && typeof cov.slides === 'number' && cov.slides > this.slideBase) this.cleanSlide = true;
    const s = this.spotPos(this.index);
    this.spotRing.set(s.x, 0.06, s.z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.blip.x = s.x; this.blip.z = s.z;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearSpot = !this.game.dead && !this.game.player.vehicle
      && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < SPOT_R * SPOT_R;
    if (!this.spotterActive && nearSpot) {
      (this.game as any).interact?.offer({
        id: 'cover-drill-pro-snap', x: s.x, y: 1, z: s.z, r: SPOT_R, priority: 5, hold: 1,
        label: `Snap into cover ${this.index + 1}/5 - hold to work, +${PAY.petty} dollars (slide pays double)`,
        act: () => this.snapInto(),
      });
    }
    if (this.spotterActive) {
      this.spotterT -= dt;
      if (this.spotterT <= 0) { this.spotterSpotted(); return; }
      if (this.spotter && !this.game.dead && !this.game.player.vehicle
        && (p.x - this.spotter.object.position.x) ** 2 + (p.z - this.spotter.object.position.z) ** 2 < SPOTTER_R * SPOTTER_R) {
        (this.game as any).interact?.offer({
          id: 'cover-drill-pro-stay-low', x: this.spotter.object.position.x, y: 1, z: this.spotter.object.position.z, r: SPOTTER_R, priority: 6, hold: 1,
          label: `Stay low past spotter - hold to work, ${Math.ceil(this.spotterT)}s`,
          act: () => this.stayLow(),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`COVER SPOT ${this.index + 1}/5${this.spotterActive ? ` - SPOTTER PEEKING ${Math.ceil(this.spotterT)}s, STAY LOW` : ` - ${cov?.inCover ? 'IN COVER' : 'GET TO THE MARKER'}`} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, spotter: !!this.spotter, spotterActive: this.spotterActive,
      yardX: YARD_X, yardZ: YARD_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
    try { this.yardRing.remove(); this.spotRing.remove(); this.spotBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).coverDrillPro;
  }
}
