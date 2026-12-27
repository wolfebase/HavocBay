/**
 * S794 - Blind Fire Cover Drill: peek, blind-fire, slide.
 * Training yard (205, -69), falling back to that spot if CoverDrillPro is
 * absent. A hold-to-work 1 s peek-fire at each of 5 cover EDGES in order:
 * 3 spread blind-fire pings + ring puffs, each edge pays PAY.petty (20%
 * clean blind hit pays double). A peeker (35% per edge) fires back - hold
 * to work 1 s to slide past or lose the edge. Finish all 5 in 3 minutes
 * for PAY.gig. Extends PlayerCover (inCover / slides polled with ?.) and
 * CoverDrillPro (debug() / running polled with ?.) - neither is required.
 * One blip, at most 2 peds, idle when no drill is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const YARD_X = 205, YARD_Z = -69; // pavement, 13 m north of street z=-82
const DRILL_SECONDS = 180;
const NEAR = 300;
const EDGE_R = 3.5;
const PEEKER_R = 4.5;
const PEEKER_WINDOW = 6;
const PEEKER_CHANCE = 0.35;
const CLEAN_CHANCE = 0.2;
// Cover edges beside the CoverDrillPro cover spots, ending at the show spot.
const EDGES: readonly [number, number][] = [
  [208.5, -69], [187.5, -66], [222.5, -66], [205, -52], [208.5, -41],
];

export class BlindFireCoverDrill implements System {
  static anchor = { x: YARD_X, z: YARD_Z, r: 80 };
  private group = new THREE.Group();
  private yardRing!: InstHandle;
  private edgeRing!: InstHandle;
  private edgeBeam!: InstHandle;
  private puffs: InstHandle[] = [];
  private blip: Blip = { x: YARD_X, z: YARD_Z, color: '#ff9a3c', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private drills = 0;
  private cleanHits = 0;
  private slideBase = 0;
  private peekerActive = false;
  private peekerT = 0;
  private puffT = 0;
  private instructor: CharacterModel | null = null;
  private peeker: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).blindFireCoverDrill = this;
    this.group.name = 'blind-fire-cover-drill';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.yardRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 3, color: 0xff9a3c, owner: this.group });
    this.edgeRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 2, color: 0xff9a3c, owner: this.group, visible: false });
    this.edgeBeam = inst.add('beam', { x: YARD_X, y: 0, z: YARD_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xff9a3c, owner: this.group, visible: false });
    for (let i = 0; i < 3; i++) {
      this.puffs.push(inst.add('ring', { x: YARD_X, y: 0.08, z: YARD_Z, scale: 1, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.spawnInstructor();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffce9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'Down in the drill - drill over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'blind-fire-cover-drill', name: 'BLIND FIRE', glyph: 'B', bg: '#5a2e0d',
        rows: () => [
          { t: 'Blind Fire Cover Drill', s: this.running ? `Edge ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 cover edges, peekers fire back', c: '#ff9a3c' },
          { t: 'Start drill', s: this.running ? 'Drill live' : `Yard at 205, -69 - finish pays ${PAY.gig} dollars`, act: () => this.startDrill() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private coverApi(): { inCover?: boolean; slides?: number } | undefined {
    return (this.game.feature<any>('PlayerCover') ?? (this.game as any).cover ?? undefined) as any;
  }

  private drillProRunning(): boolean {
    try { return this.game.feature<any>('CoverDrillPro')?.debug?.()?.active === true; } catch { return false; }
  }

  private buildDressing() {
    // One low barrier + one crate per edge, plus yard blocks: two merged meshes.
    const crates: THREE.BufferGeometry[] = [];
    const barriers: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); list.push(g);
    };
    for (const [x, z] of EDGES) {
      add(barriers, x, 0.55, z - 1.6, 3.8, 1.1, 0.7, 0.15);
      add(crates, x - 1.2, 0.6, z - 0.4, 2.2, 1.2, 2.2, 0.3);
      add(crates, x + 1.3, 0.6, z + 1.2, 1.6, 1.2, 1.6, -0.2);
    }
    add(barriers, YARD_X, 0.55, YARD_Z + 5, 4.6, 1.1, 0.7, 0);
    add(crates, YARD_X - 5, 0.6, YARD_Z + 2, 2.2, 1.2, 2.2, 0.25);
    add(crates, YARD_X + 5, 0.6, YARD_Z + 2, 2.2, 1.2, 2.2, -0.15);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(crates, mats.std({ color: 0x9a6b32, roughness: 0.85 }), 'blind-fire-crates');
    mk(barriers, mats.std({ color: 0xc25a1e, roughness: 0.7, metalness: 0.25 }), 'blind-fire-barriers');
  }

  private spawnInstructor() {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.41)); } catch { /* default look */ }
    m.object.position.set(YARD_X - 3, 0, YARD_Z + 2);
    m.object.rotation.y = Math.PI * 0.75;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.instructor = m;
  }

  private spawnPeeker(x: number, z: number) {
    if (this.peeker) { this.peeker.object.position.set(x, 0, z); this.peeker.object.rotation.y = Math.PI; return; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('police', true, () => 0.77)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.PI;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.peeker = m;
  }

  private dropPeeker() {
    if (this.peeker) { this.group.remove(this.peeker.object); this.peeker = null; }
    this.peekerActive = false;
  }

  private startDrill() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - YARD_X, p.z - YARD_Z) > 6) {
      this.game.hud.toast('BLIND FIRE DRILL', 'Go to the training yard first');
      return;
    }
    if (this.drillProRunning()) {
      this.game.hud.toast('BLIND FIRE DRILL', 'Cover Drill Pro is live - finish it first');
      return;
    }
    this.running = true; this.index = 0; this.timeLeft = DRILL_SECONDS;
    this.cleanHits = 0;
    this.slideBase = this.coverApi()?.slides ?? 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'blind-fire-cover-drill', text: 'Peek-fire 5 cover edges - slide past peekers' });
    this.game.hud.toast('BLIND FIRE', `5 cover edges in 3 minutes - each ${PAY.petty} dollars, clean hit pays double, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showEdge();
  }

  private showEdge() {
    const e = EDGES[this.index] ?? EDGES[0];
    this.edgeRing.set(e[0], 0.06, e[1], 2); this.edgeRing.setVisible(true);
    this.edgeBeam.set(e[0], 0, e[1], 1); this.edgeBeam.setVisible(true);
    this.blip.x = e[0]; this.blip.z = e[1]; this.blip.color = '#ff9a3c'; this.blip.size = 9;
    this.slideBase = this.coverApi()?.slides ?? 0;
    this.dropPeeker();
  }

  private peekFire() {
    if (!this.running || this.peekerActive) return;
    const e = EDGES[this.index] ?? EDGES[0];
    const p = this.game.player;
    // Peek: pin at the cover edge, crouched, facing the barrier.
    p.teleport(new THREE.Vector3(e[0], p.position.y, e[1] - 1.4));
    p.velocity.set(0, 0, 0);
    p.crouch = true;
    p.facing = 0;
    // 3x spread blind-fire feedback: pings, shot events and ring puffs.
    const clean = Math.random() < CLEAN_CHANCE || (this.coverApi()?.slides ?? 0) > this.slideBase + 1;
    const from = new THREE.Vector3(e[0], 1.2, e[1] - 1.4);
    for (let i = 0; i < 3; i++) {
      const to = new THREE.Vector3(e[0] + (i - 1) * 1.6, 1.1, e[1] - 4.2);
      this.game.bus.emit('ping', { kind: 'blind-fire', threshold: 12, distance: 10 + i * 1.5, position: to });
      this.game.bus.emit('shot', { from, to, weapon: 'drill-blaster', byPlayer: true, hit: clean && i === 1 });
      const puff = this.puffs[i];
      if (puff) { puff.set(e[0] + (i - 1) * 1.4, 0.08, e[1] - 3.4 - (i % 2) * 0.8, 1.2); puff.setColor(clean ? 0x3cdc5a : 0xffd23f); puff.setVisible(true); }
    }
    this.puffT = 0.35;
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    if (clean) this.cleanHits++;
    this.game.bus.emit('cash', { amount: pay, reason: 'blind fire edge' });
    this.game.hud.toast(clean ? `CLEAN BLIND HIT ${this.index + 1}/5` : `BLIND-FIRED EDGE ${this.index + 1}/5`, `+${pay} dollars${clean ? ' - double pay' : ' - spread hit'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    // 35% per edge: a peeker fires back - slide past or lose the edge.
    if (Math.random() < PEEKER_CHANCE) {
      this.peekerActive = true; this.peekerT = PEEKER_WINDOW;
      this.spawnPeeker(e[0] + 6, e[1] + 3);
      this.game.hud.toast('PEEKER FIRES BACK!', 'Hold to slide past before he pins you');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.nextEdge();
    }
  }

  private slidePast() {
    if (!this.running || !this.peekerActive) return;
    const e = EDGES[this.index] ?? EDGES[0];
    this.dropPeeker();
    const p = this.game.player;
    p.teleport(new THREE.Vector3(e[0] + 3, p.position.y, e[1] + 1));
    p.velocity.set(0, 0, 0);
    p.crouch = true;
    this.game.hud.toast(`SLID PAST PEEKER ${this.index + 1}/5`, 'Edge kept - next edge up');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextEdge();
  }

  private peekerPinned() {
    const lost = this.index + 1;
    this.dropPeeker();
    this.game.hud.toast(`PINNED ON EDGE ${lost}/5`, 'Peeker held the edge - it is lost');
    this.nextEdge();
  }

  private nextEdge() {
    this.index++;
    if (this.index >= EDGES.length) { this.finishDrill(); return; }
    this.showEdge();
  }

  private finishDrill() {
    this.drills++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blind fire drill complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'blind-fire-cover-drill', text: `All 5 cover edges - ${this.cleanHits} clean hits` });
    this.game.hud.toast('DRILL COMPLETE!', `All 5 edges - +${PAY.gig} dollars, ${this.cleanHits} clean hits (drills ${this.drills})`);
    this.endDrill(true);
  }

  private endDrill(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.dropPeeker();
    this.edgeRing.setVisible(false); this.edgeBeam.setVisible(false);
    for (const puff of this.puffs) puff.setVisible(false);
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DRILL OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'blind-fire-cover-drill', text: `Time up on edge ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on edge ${this.index + 1} of 5`);
    this.endDrill(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - YARD_X, cam.z - YARD_Z) < NEAR;
    this.group.visible = camNear || this.running;
    if (this.puffT > 0) {
      this.puffT -= dt;
      const s = 1.2 + (0.35 - Math.max(0, this.puffT)) * 6;
      for (let i = 0; i < this.puffs.length; i++) {
        const e = EDGES[this.index] ?? EDGES[0];
        this.puffs[i]?.set(e[0] + (i - 1) * 1.4, 0.08, e[1] - 3.4 - (i % 2) * 0.8, s);
      }
      if (this.puffT <= 0) for (const puff of this.puffs) puff.setVisible(false);
    }
    if (camNear) {
      if (this.instructor && Math.hypot(cam.x - YARD_X, cam.z - YARD_Z) < 120) this.instructor.update(dt);
      if (this.peeker) this.peeker.update(dt);
    }
    if (!this.running) {
      this.yardRing.set(YARD_X, 0.06, YARD_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.yardRing.setVisible(camNear);
      if (!camNear) return;
      this.blip.x = YARD_X; this.blip.z = YARD_Z; this.blip.color = '#ff9a3c'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle
        && (p.x - YARD_X) ** 2 + (p.z - YARD_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'blind-fire-yard', x: YARD_X, y: 1, z: YARD_Z, r: 4.5, priority: 4,
          label: `Start blind fire drill - 5 cover edges, finish pays ${PAY.gig} dollars`,
          act: () => this.startDrill(),
        });
      }
      this.setHud(`BLIND FIRE COVER DRILL - 5 cover edges, ${DRILL_SECONDS / 60} minutes, clean hit pays double - drills ${this.drills}`);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    const cov = this.coverApi();
    const e = EDGES[this.index] ?? EDGES[0];
    this.edgeRing.set(e[0], 0.06, e[1], 2 + Math.sin(this.game.time * 5) * 0.35);
    this.blip.x = e[0]; this.blip.z = e[1];
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearEdge = !this.game.dead && !this.game.player.vehicle
      && (p.x - e[0]) ** 2 + (p.z - e[1]) ** 2 < EDGE_R * EDGE_R;
    if (!this.peekerActive && nearEdge) {
      (this.game as any).interact?.offer({
        id: 'blind-fire-peek', x: e[0], y: 1, z: e[1], r: EDGE_R, priority: 5, hold: 1,
        label: `Peek-fire edge ${this.index + 1}/5 - hold to work, +${PAY.petty} dollars (clean hit double)`,
        act: () => this.peekFire(),
      });
    }
    if (this.peekerActive && this.peeker) {
      this.peekerT -= dt;
      if (this.peekerT <= 0) { this.peekerPinned(); return; }
      const q = this.peeker.object.position;
      if (!this.game.dead && !this.game.player.vehicle
        && (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < PEEKER_R * PEEKER_R) {
        (this.game as any).interact?.offer({
          id: 'blind-fire-slide', x: q.x, y: 1, z: q.z, r: PEEKER_R, priority: 6, hold: 1,
          label: `Slide past peeker - hold to work, ${Math.ceil(this.peekerT)}s`,
          act: () => this.slidePast(),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`EDGE ${this.index + 1}/5${this.peekerActive ? ` - PEEKER FIRING BACK ${Math.ceil(this.peekerT)}s, SLIDE` : ` - ${cov?.inCover ? 'IN COVER' : 'GET TO THE MARKER'}`} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - e[0], p.z - e[1]))}m - clean hits ${this.cleanHits} - finish pays ${PAY.gig} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, cleanHits: this.cleanHits,
      peeker: !!this.peeker, peekerActive: this.peekerActive,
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
    if (this.instructor) { this.group.remove(this.instructor.object); this.instructor = null; }
    if (this.peeker) { this.group.remove(this.peeker.object); this.peeker = null; }
    try { this.yardRing.remove(); this.edgeRing.remove(); this.edgeBeam.remove(); for (const puff of this.puffs) puff.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).blindFireCoverDrill;
  }
}
