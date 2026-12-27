/**
 * S1307/S1653 Window Wash Run - glass that moves under you.
 * At the park scaffold near (-116, -184), 08:00-17:00, on foot: a 4-minute run
 * washing 4 blipped panes in order. Every pane is a sliding window: its glass
 * travels up/down inside its frame on a 12 s cycle, wet for 8 s then dry for
 * 4 s. The squeegee pays PAY.job only while the glass is wet - scrubbing a dry
 * streak costs 10 s and spoils the pane for 6 s. All four panes are ONE merged
 * mesh (rebuilt only when a slide moved > 4 cm or a pane state changed).
 * The scaffold sways every 25 s (a scrub mid-sway costs 10 s) and a pigeon
 * drops on the panes (caught within 3 m costs 10 s, spoils 6 s). Finishing
 * all 4 pays PAY.big. No Skyline system exists to borrow a tower from, so
 * this builds its own merged scaffold kit at (-116, -184).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -116, CZ = -184;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 2;
const SCRUB_R = 4;
const CATCH_R = 3;
const PENALTY = 10;
const SLIDE_PERIOD = 12; // s per slide cycle; wet for the first 8 s, dry for the last 4 s
const SLIDE_AMP = 0.7;   // metres, stays inside the 3.1 m frame around 2.2 m glass
const WET_FRAC = 8 / 12;
const STREAK_S = 10;
const SWAY_PERIOD = 25;
const SWAY_WINDOW = 5;
const BLOCK_S = 6;
const OPEN_H = 8, CLOSE_H = 17;
const COOLDOWN = 20;
const FACE_X = CX + 2.15; // pane plane, east of the scaffold platform

const PANES: readonly (readonly [number, number])[] = [
  [CZ, 3.5], [CZ - 14, 7.5], [CZ - 28, 11.5], [CZ - 41, 15.5],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WindowWashRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private signGroup = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private paneMesh: THREE.Mesh | null = null; // ONE merged mesh for all 4 sliding panes
  private paneGeo: THREE.BufferGeometry | null = null;
  private paneClean: boolean[] = [false, false, false, false];
  private lastPaneY: number[] = [-99, -99, -99, -99];
  private panesDirty = true;
  private squeegee: THREE.Mesh | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3ec6ff', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private paneAge = 0;
  private runT = 0;
  private swayMid = false;
  private pollT = 0;
  private cooldown = 0;
  private blocked = 0;
  private ringIdx = -1;
  private pigeon: CharacterModel | null = null;
  private pigeonTarget = 0;
  private pigeonWait = 0;
  private pigeonLanded = false;
  private pigeonLandT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).windowWashRun = this;
    this.group.name = 'window-wash-run';
    this.dyn.name = 'window-wash-run-dyn';
    this.group.position.set(CX, 0, CZ);
    this.dyn.position.set(CX, 0, CZ);
    this.dyn.visible = false;
    this.buildScaffold();
    this.buildStay();
    this.buildPanes();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    game.gfx.scene.add(this.signGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x3ec6ff, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      washed: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      swayMid: this.swayMid,
      blocked: this.blocked > 0,
      sliding: this.state === 'active' && this.idx < PANES.length ? Math.round(this.paneY(this.idx, this.runT) * 10) / 10 : 0,
      wet: this.state === 'active' && this.idx < PANES.length ? this.isWet(this.idx, this.runT) : false,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildScaffold() {
    const parts: THREE.BufferGeometry[] = [];
    const zMin = -42.6, zMax = 1.6;
    for (const [, pz] of PANES) {
      for (const dz of [-1.6, 1.6]) {
        for (const dx of [-1.4, 1.4]) parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 18, 6), dx, 9, pz - CZ + dz, 0x9aa2ad));
      }
    }
    for (let y = 3; y <= 18; y += 3) {
      for (const dx of [-1.4, 1.4]) parts.push(part(new THREE.BoxGeometry(0.1, 0.1, zMax - zMin), dx, y, (zMin + zMax) / 2, 0x7d858f));
      parts.push(part(new THREE.BoxGeometry(2.9, 0.1, 0.1), 0, y, zMin, 0x7d858f));
      parts.push(part(new THREE.BoxGeometry(2.9, 0.1, 0.1), 0, y, zMax, 0x7d858f));
    }
    for (const [, pz] of PANES) { // platform decks + toe boards
      parts.push(part(new THREE.BoxGeometry(3.2, 0.16, 3.6), 0, 0.1, pz - CZ, 0xa8793f));
    }
    for (const [, pz] of PANES) { // platforms at deck height just under each pane
      const deckY = Math.max(0.2, [2.4, 6.4, 10.4, 14.4][this.paneIndex(pz)]);
      parts.push(part(new THREE.BoxGeometry(3.2, 0.16, 3.6), 0, deckY, pz - CZ, 0xc89a55));
      parts.push(part(new THREE.BoxGeometry(0.08, 0.6, 3.6), 1.55, deckY + 0.3, pz - CZ, 0xe8c860));
    }
    for (let i = 0; i < PANES.length - 1; i++) { // diagonals between decks
      const y0 = [2.4, 6.4, 10.4, 14.4][i], y1 = [2.4, 6.4, 10.4, 14.4][i + 1];
      parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 5.2), -1.4, (y0 + y1) / 2, (PANES[i][0] + PANES[i + 1][0]) / 2 - CZ, 0x6b737c, 0.55));
      parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 5.2), 1.4, (y0 + y1) / 2, (PANES[i][0] + PANES[i + 1][0]) / 2 - CZ, 0x6b737c, -0.55));
    }
    for (const [, pz] of PANES) { // ladder rungs on the west face
      for (let y = 1; y <= 17; y += 1) parts.push(part(new THREE.BoxGeometry(0.07, 0.07, 0.9), -1.7, y, pz - CZ + 1.9, 0x5a6068));
    }
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 16, 6), 1.05, 8, -20, 0x2b6fd6)); // water hose
    this.merge(parts, this.dyn);
    // World coords in its own unpositioned group: the park sign at world
    // (CX, CZ + 3.2) is on the park ground, not on a road.
    props.add(this.signGroup, 'sign', { x: CX, z: CZ + 3.2, text: 'WINDOW WASH', color: 0x3ec6ff });
  }

  private buildStay() {
    // Stays when no run is live: a wash trolley with two buckets by the sign.
    props.add(this.signGroup, 'trolley', { x: CX - 4.2, z: CZ + 3.6, rotY: 0.35, color: 0x4a7a8a });
    const parts: THREE.BufferGeometry[] = [];
    for (const dx of [-3.4, -2.5]) parts.push(part(new THREE.BoxGeometry(0.55, 0.45, 0.55), CX + dx, 0.23, CZ + 3.6, 0x3ec6ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.signGroup.add(mesh);
    }
  }

  private paneIndex(z: number) {
    for (let i = 0; i < PANES.length; i++) if (PANES[i][0] === z) return i;
    return 0;
  }

  // Slide phase for pane i at run time t: glass offset and whether it is wet.
  private slideFrac(i: number, t: number) {
    const f = (t / SLIDE_PERIOD + i * 0.25) % 1;
    return f < 0 ? f + 1 : f;
  }
  private paneY(i: number, t: number) {
    return PANES[i][1] + Math.sin(this.slideFrac(i, t) * Math.PI * 2) * SLIDE_AMP;
  }
  private isWet(i: number, t: number) { return this.slideFrac(i, t) < WET_FRAC; }

  private buildPanes() {
    for (const [pz, py] of PANES) {
      const frame = part(new THREE.BoxGeometry(2.8, 3.1, 0.14), 2.15, py, pz - CZ, 0x39434e);
      this.merge([frame], this.dyn);
    }
    this.paneGeo = new THREE.BufferGeometry();
    this.paneMesh = new THREE.Mesh(this.paneGeo, mats.std({ vertexColors: true, roughness: 0.18, metalness: 0.1 }));
    this.paneMesh.castShadow = false;
    this.paneMesh.matrixAutoUpdate = false;
    this.dyn.add(this.paneMesh);
    // Squeegee bar (handle + head) that rides the current pane while you work.
    const sqParts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.09, 1.1, 0.09), 0, 0.7, 0, 0xd8dee6),
      part(new THREE.BoxGeometry(0.09, 0.09, 2.2), 0, 0.12, 0, 0x3ec6ff),
    ];
    const sqGeo = mergeGeometries(sqParts, false);
    sqParts.forEach((g) => g.dispose());
    if (sqGeo) {
      this.geos.push(sqGeo);
      this.squeegee = new THREE.Mesh(sqGeo, mats.std({ vertexColors: true, roughness: 0.5 }));
      this.squeegee.castShadow = false;
      this.squeegee.visible = false;
      this.dyn.add(this.squeegee);
    }
    this.dyn.visible = false;
    this.panesDirty = true;
  }

  // Rebuild the single merged glass mesh from the current slide positions.
  // Only called when a pane moved > 4 cm or a pane state changed (panesDirty).
  private rebuildPanes() {
    const t = this.state === 'active' ? this.runT : this.game.time;
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < PANES.length; i++) {
      const hex = this.paneClean[i] ? 0x9fdcff : this.isWet(i, t) ? 0x3d8fb8 : 0x6b5a33;
      parts.push(part(new THREE.BoxGeometry(2.4, 2.2, 0.12), 2.2, this.paneY(i, t), PANES[i][0] - CZ, hex));
      this.lastPaneY[i] = this.paneY(i, t);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged || !this.paneMesh) return;
    if (this.paneGeo) this.paneGeo.dispose();
    this.paneGeo = merged;
    this.paneMesh.geometry = merged;
    this.panesDirty = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setPaneClean(i: number, clean: boolean) {
    this.paneClean[i] = clean;
    this.panesDirty = true;
  }

  private maybeRebuildPanes() {
    const t = this.state === 'active' ? this.runT : this.game.time;
    if (!this.panesDirty) {
      for (let i = 0; i < PANES.length; i++) {
        if (Math.abs(this.paneY(i, t) - this.lastPaneY[i]) > 0.04) { this.panesDirty = true; break; }
      }
    }
    if (this.panesDirty && this.dyn.visible) this.rebuildPanes();
  }

  private markPane() {
    if (this.idx >= PANES.length) { this.ring.setVisible(false); this.ringIdx = -1; return; }
    if (this.ringIdx !== this.idx) {
      this.ring.set(CX, 0.06, PANES[this.idx][0], 3);
      this.ring.setVisible(true);
      this.ringIdx = this.idx;
    }
    this.blip.x = CX; this.blip.z = PANES[this.idx][0];
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SCAFFOLD CLOSED', `Window wash runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) return;
    // Skyline probe (optional): only a debug() shape is ever read, never required.
    try { (this.game as any).feature?.('Skyline')?.debug?.(); } catch { /* no Skyline system */ }
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.paneAge = 0; this.runT = 0;
    this.swayMid = false; this.pollT = 0; this.blocked = 0; this.ringIdx = -1;
    for (let i = 0; i < PANES.length; i++) this.setPaneClean(i, false);
    this.dyn.visible = true;
    if (this.paneMesh) this.paneMesh.visible = true;
    if (this.squeegee) this.squeegee.visible = true;
    this.markPane();
    this.spawnPigeon();
    this.game.bus.emit('mission', { kind: 'start', id: 'window-wash-run', text: 'Wash 4 window panes in order' });
    this.game.hud.toast('WINDOW WASH RUN', 'Climb the scaffold - hold to scrub each blipped pane');
  }

  private spawnPigeon() {
    if (this.pigeon) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.scale.setScalar(0.45);
      m.object.position.set(-1, PANES[0][1] + 0.4, PANES[0][0] - CZ);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.pigeon = m;
      this.pigeonTarget = 1;
      this.pigeonWait = 0;
      this.pigeonLanded = false;
    } catch { this.pigeon = null; }
  }

  private removePigeon() {
    if (this.pigeon) { this.dyn.remove(this.pigeon.object); this.pigeon = null; }
  }

  private scrub() {
    if (this.state !== 'active' || this.idx >= PANES.length || this.blocked > 0) return;
    if (!this.isWet(this.idx, this.runT)) return; // squeegee pays only on wet glass
    const pay = PAY.job;
    if (this.swayMid) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`PANE ${this.idx + 1}/4 SCRUBBED MID-SWAY`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`PANE ${this.idx + 1}/4 CLEAN - WET GLASS`, `+${pay} dollars`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'window wash pane' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.setPaneClean(this.idx, true);
    this.idx++;
    this.paneAge = 0;
    if (this.pigeonLanded) { this.pigeonLanded = false; this.pigeonTarget = (this.idx + 1) % PANES.length; }
    if (this.idx >= PANES.length) this.finish(true);
    else this.markPane();
  }

  // Squeegee on dry glass: a dry streak spoils the pane and costs time.
  private streak() {
    if (this.state !== 'active' || this.idx >= PANES.length || this.blocked > 0) return;
    if (this.isWet(this.idx, this.runT)) return;
    this.timeLeft = Math.max(0, this.timeLeft - STREAK_S);
    this.blocked = BLOCK_S;
    this.game.hud.toast('DRY STREAK', `-${STREAK_S} seconds - pane spoiled, wait for wet glass`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false, 'A dry streak cost the last seconds');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'window wash run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'window-wash-run' });
      this.game.hud.toast('ALL PANES CLEAN', `Bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'window-wash-run' });
      this.game.hud.toast('WASH RUN OVER', why || 'Out of time - dirty panes stay dirty');
      for (let i = this.idx; i < PANES.length; i++) this.setPaneClean(i, false);
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.removePigeon();
    if (this.squeegee) this.squeegee.visible = false;
    this.dyn.visible = false;
    this.ring.setVisible(false);
    this.ringIdx = -1;
  }

  private updatePigeon(dt: number) {
    const g = this.pigeon;
    if (!g) return;
    const o = g.object;
    if (this.pigeonWait > 0) { this.pigeonWait -= dt; try { g.play('idle', 0); } catch { /* clip loading */ } return; }
    const [tz] = PANES[this.pigeonTarget];
    const dx = -1 - o.position.x, dy = (this.paneY(this.pigeonTarget, this.runT) + 0.4) - o.position.y, dz = (tz - CZ) - o.position.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.6) {
      if (this.pigeonTarget === this.idx) {
        this.pigeonLanded = true; this.pigeonLandT = 0;
      } else {
        this.pigeonLanded = false;
        this.pigeonWait = 2 + ((this.pigeonTarget * 7) % 3);
      }
      this.pigeonTarget = Math.random() < 0.6 && this.idx < PANES.length ? this.idx : (this.pigeonTarget + 1 + Math.floor(Math.random() * (PANES.length - 1))) % PANES.length;
      return;
    }
    const speed = 2.4;
    o.position.x += (dx / dist) * speed * dt;
    o.position.y += (dy / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (dist < 120) { try { g.update(dt); } catch { /* not ready */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.blocked > 0) this.blocked -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.paneAge += dt; this.runT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      const phase = this.runT % SWAY_PERIOD;
      const sway = phase < SWAY_WINDOW;
      this.dyn.rotation.z = sway ? Math.sin(this.runT * 1.6) * 0.02 : 0;
      this.dyn.rotation.x = sway ? Math.cos(this.runT * 1.3) * 0.012 : 0;
      // 1 Hz sway flag + pigeon catch check.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.swayMid = sway;
        if (this.pigeonLanded && this.pigeon) {
          this.pigeonLandT += 1;
          const po = this.pigeon.object.position;
          const pWorldZ = CZ + po.z, pWorldX = CX + po.x;
          if (Math.hypot(p.x - pWorldX, p.z - pWorldZ) < CATCH_R) {
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            this.blocked = BLOCK_S;
            this.pigeonLanded = false;
            this.pigeonTarget = (this.idx + 2) % PANES.length;
            this.game.hud.toast('PIGEON ON THE PANE', `-${PENALTY} seconds - pane spoiled, blocked ${BLOCK_S} s`);
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
            if (this.timeLeft <= 0) { this.finish(false, 'Pigeon cost the last seconds'); return; }
          } else if (this.pigeonLandT > 4) {
            this.pigeonLanded = false;
            this.pigeonTarget = (this.pigeonTarget + 1) % PANES.length;
          }
        }
      }
      this.updatePigeon(dt);
      const [pz] = PANES[this.idx];
      this.maybeRebuildPanes();
      // Squeegee rides the sliding glass so the player chases the pane.
      if (this.squeegee && Math.hypot(p.x - CX, p.z - pz) < SCRUB_R) {
        this.squeegee.visible = true;
        this.squeegee.position.set(2.2, this.paneY(this.idx, this.runT) - 0.5, pz - CZ);
      } else if (this.squeegee) this.squeegee.visible = false;
      this.blip.x = CX; this.blip.z = pz;
      this.game.frameBlips.push(this.blip);
      const wet = this.isWet(this.idx, this.runT);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`PANE ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${wet ? 'WET GLASS - scrub pays ' + PAY.job : 'DRY - wait for wet glass'}${this.blocked > 0 ? ` - SPOILED ${Math.ceil(this.blocked)}s` : this.swayMid ? ' - MID-SWAY (-10s if scrubbed)' : ''}`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && this.blocked <= 0 && Math.hypot(p.x - CX, p.z - pz) < SCRUB_R) {
        if (wet) {
          inter.offer({
            id: 'window-wash-scrub', x: CX, y: 1, z: pz, r: SCRUB_R, priority: 9, hold: HOLD_S,
            label: `Hold to scrub pane ${this.idx + 1}/4 - ${PAY.job} dollars${this.swayMid ? ' (mid-sway: -10 s)' : ''}`,
            act: () => this.scrub(),
          });
        } else {
          inter.offer({
            id: 'window-wash-dry', x: CX, y: 1, z: pz, r: SCRUB_R, priority: 9, hold: HOLD_S,
            label: `DRY GLASS - scrubbing now leaves a streak (-${STREAK_S} s)`,
            act: () => this.streak(),
          });
        }
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.dyn.visible = false; this.signGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true; this.dyn.visible = false; this.signGroup.visible = true;
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      this.setHud(`WINDOW WASH ${OPEN_H}:00-${CLOSE_H}:00 - scaffold parked`);
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        inter.offer({
          id: 'window-wash-closed', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Window wash ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('SCAFFOLD CLOSED', `Window wash runs ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `WINDOW WASH - next crew in ${Math.ceil(this.cooldown)}s` : `WINDOW WASH - 4 panes, finish pays ${PAY.big} dollars`);
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
      inter.offer({
        id: 'window-wash-start', x: CX, y: 1, z: CZ, r: 5, priority: 8,
        label: `Start the window wash - 4 panes, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.game.gfx.scene.remove(this.signGroup);
    for (const g of this.geos) g.dispose();
    if (this.paneGeo) this.paneGeo.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).windowWashRun;
  }
}
