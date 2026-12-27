/**
 * S787 - Storm Chaser Photo Run: lightning, lenses, paydays.
 * At the storm overlook (-82, -369), hours 13:00-18:00, a hold-free offer starts
 * a 4-minute photo run: 5 blipped storm cells in order. Hold 2 s at each to shoot
 * it for PAY.petty. A 40% downpour per cell whites the lens out: hold 1 s to wipe
 * it within 12 s or lose the cell. A 20% bolt strike per cell pays double.
 * Finish all 5 cells for PAY.gig. One ring, one beam, one blip, one orb batch of 5.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const OX = -82, OZ = -369;               // storm overlook (fallback)
const RUN_TIME = 240, CELLS = 5, SHOOT_HOLD = 2, WIPE_HOLD = 1;
const FOG_WINDOW = 12, FAR = 600, OPEN_H = 13, CLOSE_H = 18;

interface Cell { x: number; z: number; downpour: boolean; bolt: boolean; shot: boolean; lost: boolean; wiped: boolean; }

export class StormChaserPhotoRun implements System {
  static anchor = { x: OX, z: OZ, r: 220 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private orbs!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: OX, z: OZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = false;
  private active = false;
  private phase: 'shoot' | 'fogged' = 'shoot';
  private cells: Cell[] = [];
  private idx = 0;
  private left = 0;
  private fogLeft = 0;
  private fogFired = false;
  private best = 0;
  private tmpM = new THREE.Matrix4();
  private tmpS = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).stormChaserPhotoRun = this;
    this.group.name = 'storm-chaser-photo-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: OX, y: 0.08, z: OZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: OX, y: 0, z: OZ, scale: 1, color: 0xffd23f, owner: this.group });
    this.orbs = inst.batch('orb', CELLS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1.4, 1.4), color: 0x9fe8ff });
    this.ring.setVisible(false); this.beam.setVisible(false); this.orbs.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-storm-photo') ?? '{}').best) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.fail('Chaser down - run aborted'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'storm-photo', name: 'STORM PHOTO', glyph: 'P', bg: '#7a4a08',
      rows: () => [
        { t: 'Photo Run', s: this.active ? `Cell ${this.idx + 1}/${CELLS} - ${Math.max(0, Math.ceil(this.left))}s left` : this.open() ? 'Open 13:00-18:00 at the overlook' : 'Closed - open 13:00-18:00', c: '#ffd23f' },
        { t: 'Start run', s: `${PAY.petty} dollars a cell, ${PAY.gig} dollars to finish`, act: () => { if (this.open() && !this.active) this.start(); } },
      ],
    });
  }

  debug() {
    return {
      active: this.active, visible: this.visible, phase: this.active ? this.phase : 'idle',
      cell: this.active ? this.idx + 1 : 0, cells: CELLS, left: Math.max(0, Math.ceil(this.left)),
      shots: this.cells.filter((c) => c.shot).length, open: this.open(), stormy: this.stormy(),
      best: this.best,
      target: this.active && this.cells[this.idx] ? { x: Math.round(this.cells[this.idx].x), z: Math.round(this.cells[this.idx].z) } : null,
    };
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private stormy(): boolean {
    try {
      const gig: any = this.game.feature('StormChaserGig');
      const d = gig?.debug?.();
      if (d && typeof d.raining === 'boolean') return d.raining;
    } catch { /* gig may not be streamed in */ }
    const w: any = (this.game as any).weather;
    if (w?.cur) return w.cur.storm > 0.15 || w.cur.rain > 0.3;
    return w?.name === 'storm' || w?.name === 'rain';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g.toNonIndexed());
    };
    for (let i = 0; i < 3; i++) { // camera tripod
      const a = (i / 3) * Math.PI * 2;
      box(0.14, 1.5, 0.14, OX + Math.cos(a) * 0.55, 0.75, OZ + Math.sin(a) * 0.55, a, 0x39434c);
    }
    box(0.7, 0.45, 1.1, OX, 1.7, OZ, 0, 0x1c232b);            // camera body
    box(0.35, 0.3, 0.5, OX, 1.7, OZ - 0.75, 0, 0x27d8e8);      // lens
    box(0.7, 0.12, 1.1, OX, 1.45, OZ, 0, 0xffd23f);
    box(2.6, 1.0, 0.16, OX + 3.2, 1.4, OZ, 0.3, 0x7a4a08);     // sign board
    box(2.6, 0.18, 0.2, OX + 3.2, 2.0, OZ, 0.3, 0xffd23f);
    box(2.6, 0.18, 0.2, OX + 3.2, 0.85, OZ, 0.3, 0x27d8e8);
    box(0.16, 1.4, 0.16, OX + 2.3, 0.7, OZ - 0.6, 0, 0x39434c);
    box(0.16, 1.4, 0.16, OX + 4.1, 0.7, OZ + 0.6, 0, 0x39434c);
    box(3.2, 0.12, 3.2, OX, 0.06, OZ, 0, 0x39434c);            // pad
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.name = 'storm-photo-rig'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private start() {
    if (this.active || !this.open()) return;
    this.cells = [];
    let ang = Math.random() * Math.PI * 2, cx = OX, cz = OZ;
    for (let i = 0; i < CELLS; i++) {
      ang += (Math.random() - 0.5) * 2.6;
      const step = i === 0 ? 30 + Math.random() * 14 : 45 + Math.random() * 22;
      const nx = cx + Math.cos(ang) * step, nz = cz + Math.sin(ang) * step;
      this.cells.push({ x: nx, z: nz, downpour: Math.random() < 0.4, bolt: Math.random() < 0.2, shot: false, lost: false, wiped: false });
      cx = nx; cz = nz;
    }
    this.idx = 0; this.left = RUN_TIME; this.active = true; this.phase = 'shoot'; this.fogFired = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-photo-run', text: 'Photo run - 5 storm cells' });
    this.game.bus.emit('toast', { big: 'PHOTO RUN ON', small: `5 cells - ${PAY.petty} dollars each, ${PAY.gig} dollars to finish` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private advance() {
    this.idx++;
    this.phase = 'shoot'; this.fogFired = false;
    if (this.idx >= CELLS) this.finish();
  }

  private shoot() {
    const c = this.cells[this.idx];
    if (!c || this.phase !== 'shoot') return;
    c.shot = true;
    const pay = c.bolt ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: c.bolt ? 'bolt strike photo' : 'storm cell photo' });
    this.game.bus.emit('toast', { big: c.bolt ? 'BOLT STRIKE - DOUBLE PAY' : `CELL ${this.idx + 1}/${CELLS} SHOT`, small: `+${pay} dollars` });
    if (c.bolt) { this.game.bus.emit('thunder', { distance: 40, position: new THREE.Vector3(c.x, 0, c.z) }); }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.advance();
  }

  private finish() {
    const shots = this.cells.filter((c) => c.shot).length;
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'storm photo run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'storm-photo-run' });
    this.game.bus.emit('toast', { big: 'RUN COMPLETE', small: `${shots}/${CELLS} cells shot - +${PAY.gig} dollars` });
    if (shots > this.best) { this.best = shots; try { localStorage.setItem('havocbay-storm-photo', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    this.setHud('');
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'storm-photo-run' });
    this.game.bus.emit('toast', { big: 'RUN OVER', small: `${why} - ${this.cells.filter((c) => c.shot).length}/${CELLS} shot` });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && Math.hypot(p.x - x, p.z - z) < r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - OX, cam.z - OZ);
    this.visible = camDist < FAR || this.active;
    this.group.visible = this.visible;
    if (!this.active && camDist > FAR) { this.setHud(''); return; }

    if (!this.active) {
      this.ring.set(OX, 0.08, OZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffd23f : 0x8a98a4);
      this.ring.setVisible(true);
      this.beam.setTRS(OX, 0, OZ, 1.4, 14, 1.4, 0);
      this.beam.setVisible(this.open());
      this.orbs.visible = false;
      if (this.open() && this.near(OX, OZ, 6) && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'storm-photo-start', x: OX, y: 1, z: OZ, r: 4.5, priority: 4,
          label: `Start storm photo run - ${PAY.petty} dollars a cell, ${PAY.gig} dollars to finish`,
          act: () => this.start(),
        });
      }
      const hint = this.near(OX, OZ, 30)
        ? this.open() ? (this.stormy() ? 'STORM PHOTO: storm is up - take the run at the rig' : 'STORM PHOTO: open 13:00-18:00 - take the run at the rig') : 'STORM PHOTO: closed - open 13:00-18:00'
        : '';
      this.setHud(hint);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.fail('The light died before the last cell'); return; }
    const cell = this.cells[this.idx];
    if (!cell) { this.finish(); return; }
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - cell.x, p.z - cell.z);

    if (cell.downpour && !cell.wiped && !this.fogFired && dist < 6) {
      this.fogFired = true; this.phase = 'fogged'; this.fogLeft = FOG_WINDOW;
      this.game.bus.emit('toast', { big: 'LENS WHITED OUT', small: 'Downpour fogged the lens - wipe it fast' });
    }
    if (this.phase === 'fogged') {
      this.fogLeft -= dt;
      if (this.fogLeft <= 0) {
        cell.lost = true;
        this.game.bus.emit('toast', { big: 'CELL LOST', small: 'Lens never cleared - moving to the next cell' });
        this.advance();
        return;
      }
    }

    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(cell.x, 0.08, cell.z, pulse);
    this.ring.setColor(this.phase === 'fogged' ? 0xff5040 : 0x9fe8ff);
    this.ring.setVisible(true);
    this.beam.setTRS(cell.x, 0, cell.z, 1.6, 18, 1.6, 0);
    this.beam.setVisible(true);
    this.blip.x = cell.x; this.blip.z = cell.z;
    this.blip.color = this.phase === 'fogged' ? '#ff5040' : cell.bolt ? '#ffd23f' : '#9fe8ff';
    this.game.frameBlips.push(this.blip);

    if (camDist < FAR) { // lightning orbs above every cell (max 5)
      this.orbs.visible = true;
      for (let i = 0; i < CELLS; i++) {
        const c = this.cells[i];
        const flick = c.shot ? 0.7 : 1.1 + Math.sin(this.game.time * 7 + i * 1.7) * 0.35;
        this.tmpM.makeTranslation(c.x, 38 + Math.sin(this.game.time * 2 + i) * 2, c.z);
        this.tmpS.makeScale(flick, flick, flick); this.tmpM.multiply(this.tmpS);
        this.orbs.setMatrixAt(i, this.tmpM);
        this.tmpC.setHex(c.shot ? 0x3ae07a : c.lost ? 0xff5040 : 0x9fe8ff);
        this.orbs.setColorAt(i, this.tmpC);
      }
    } else this.orbs.visible = false;

    if (dist < 4.5 && !this.game.player.vehicle && !this.game.dead) {
      if (this.phase === 'fogged') {
        (this.game as any).interact?.offer({
          id: 'storm-photo-wipe', x: cell.x, y: 1, z: cell.z, r: 4.5, priority: 5, hold: WIPE_HOLD,
          label: `Wipe fogged lens - ${Math.max(0, Math.ceil(this.fogLeft))}s left`, act: () => {
            cell.wiped = true; this.phase = 'shoot';
            this.game.bus.emit('toast', { big: 'LENS CLEAR', small: 'Shoot the cell now' });
          },
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'storm-photo-shoot', x: cell.x, y: 1, z: cell.z, r: 4.5, priority: 5, hold: SHOOT_HOLD,
          label: `Shoot storm cell ${this.idx + 1}/${CELLS} - ${cell.bolt ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.shoot(),
        });
      }
    }
    this.setHud(`STORM PHOTO ${this.idx + 1}/${CELLS} - ${Math.max(0, Math.ceil(this.left))}s${this.phase === 'fogged' ? ` - LENS FOGGED ${Math.max(0, Math.ceil(this.fogLeft))}s` : ''} - ${Math.round(dist)}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove(); this.beam.remove(); this.orbs.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).stormChaserPhotoRun;
  }
}
