import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// clearing: 24
// Lost Loot Ping: a ping gives distance, not direction. Two towers ring the
// buried briefcase; the two rings cross at two spots and only one holds loot.
const CX = -1256, CZ = -902;
const TX1 = CX - 30, TX2 = CX + 30; // towers on an east-west line, cases north of it
const NEAR = 300;
const SESSION_S = 240;
const CASES = 4;
const RING_S = 30;
const PING_CD = 3;

const _v = new THREE.Vector3();

export class LostLootPing implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 55.2;
  private ringA!: InstHandle;
  private ringB!: InstHandle;
  private markA!: InstHandle;
  private markB!: InstHandle;
  private caseBox!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private open = false;
  private active = false;
  private found = 0;
  private wrongDig = 0;
  private left = 0;
  private caseX = CX;
  private caseZ = CZ - 24;
  private caseGy = 55.2;
  private rings = 0; // seconds of ring visibility left
  private pingCd = 0;
  private revealT = 0;
  private pingCdHud = -1;
  private prevHour = -1;

  constructor(private game: Game) {
    (game as any).lostLootPing = this;
    this.group.name = 'lost-loot-ping';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.registerPhone();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.placeCase();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    this.buildTower(TX1, CZ);
    this.buildTower(TX2, CZ);
    props.add(this.group, 'stall', { x: CX, z: CZ + 13, rotY: Math.PI, text: 'LOST LOOT\nPING SHACK', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ + 13) + 4.6, z: CZ + 13, text: 'PING', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 11 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 11 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ + 9, rotY: 0.5, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 8.5, z: CZ + 11.5, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX - 9.5, z: CZ + 12, rotY: 0.4 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 16 });
    this.markA = inst.add('ring', { x: TX1, y: this.ground(TX1, CZ) + 0.06, z: CZ, scale: 1.8, color: 0x35e0ff, owner: this.group });
    this.markB = inst.add('ring', { x: TX2, y: this.ground(TX2, CZ) + 0.06, z: CZ, scale: 1.8, color: 0x35e0ff, owner: this.group });
    this.ringA = inst.add('ring', { x: TX1, y: this.ground(TX1, CZ) + 0.08, z: CZ, scale: 1, color: 0x35e0ff, owner: this.group, visible: false });
    this.ringB = inst.add('ring', { x: TX2, y: this.ground(TX2, CZ) + 0.08, z: CZ, scale: 1, color: 0x35e0ff, owner: this.group, visible: false });
    this.caseBox = inst.add('box', { x: this.caseX, y: this.caseGy + 0.3, z: this.caseZ, sx: 0.9, sy: 0.45, sz: 0.6, color: 0xc9a227, owner: this.group, visible: false });
  }

  private buildTower(x: number, z: number) {
    const gy = this.ground(x, z);
    const steel: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], w: number, h: number, d: number, px: number, py: number, pz: number, rx = 0, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateX(rx); g.rotateY(ry); g.translate(px, py, pz); list.push(g);
    };
    add(steel, 2.6, 0.7, 2.6, x, gy + 0.35, z);
    add(steel, 0.55, 9, 0.55, x, gy + 5, z);
    add(steel, 0.4, 8.4, 0.4, x - 0.5, gy + 4.6, z);
    add(steel, 0.4, 8.4, 0.4, x + 0.5, gy + 4.6, z);
    add(steel, 4.4, 0.35, 0.35, x, gy + 8.6, z);
    add(steel, 0.35, 0.35, 4.4, x, gy + 7.8, z);
    add(steel, 1.4, 1.4, 0.25, x, gy + 6.4, z, -0.5); // dish face
    add(glow, 0.5, 1.1, 0.5, x, gy + 9.6, z);
    add(glow, 0.7, 0.25, 0.7, x, gy + 8.35, z);
    add(glow, 0.7, 0.25, 0.7, x, gy + 7.55, z);
    const mk = (list: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(steel, mats.std({ color: 0x6b7280, roughness: 0.55, metalness: 0.7 }), 'ping-tower-steel');
    mk(glow, mats.basic({ color: 0x35e0ff }), 'ping-tower-glow');
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'lostloot', name: 'LOST LOOT', glyph: 'P', bg: '#123a4d',
      rows: () => [
        { t: 'Lost Loot Ping', s: !this.open ? 'Closed - open 10:00-20:00' : this.active ? `Case ${this.found + 1} of ${CASES} - ${Math.ceil(this.left)}s left` : 'Four buried briefcases', c: '#8ef4ff' },
        { t: this.active ? `Ping towers - ${PAY.petty} dollars` : 'Start a hunt', s: this.active ? (this.pingCd > 0 ? `Ready in ${Math.ceil(this.pingCd)}s` : 'Distance rings, no direction') : 'Four cases, 4 minutes', act: () => { if (this.active) this.ping(); else this.start(); } },
        ...(this.active ? [{ t: 'Abandon hunt', s: 'End the run', act: () => this.stop(false) }] : []),
      ],
    });
  }

  private placeCase() {
    // North of the tower line only: the two rings then cross at one findable
    // spot (north) and one decoy (south), and the player must choose.
    this.caseX = CX + (Math.random() * 2 - 1) * 36;
    this.caseZ = CZ - 10 - Math.random() * 32;
    this.caseGy = this.ground(this.caseX, this.caseZ);
    this.caseBox.set(this.caseX, this.caseGy + 0.3, this.caseZ, 1);
    this.caseBox.setVisible(false);
    this.revealT = 0;
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 20;
  }

  start() {
    if (this.active || !this.isOpen()) {
      if (!this.isOpen()) this.game.hud.toast('PING SHACK CLOSED', 'Open 10:00-20:00');
      return;
    }
    this.active = true; this.found = 0; this.wrongDig = 0; this.left = SESSION_S;
    this.rings = 0; this.pingCd = 0;
    this.placeCase();
    this.game.bus.emit('mission', { kind: 'start', id: 'lost-loot-ping', text: 'Ping the towers, find the crossing' });
    this.game.hud.toast('LOST LOOT HUNT', `Find ${CASES} briefcases - ping for ${PAY.petty} dollars`);
    this.setHud('');
  }

  stop(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.rings = 0; this.pingCd = 0; this.revealT = 0;
    this.ringA.setVisible(false); this.ringB.setVisible(false);
    this.caseBox.setVisible(false);
    this.setHud('');
    if (paid) {
      const bonus = this.wrongDig === 0 ? PAY.score : 0;
      this.game.bus.emit('mission', { kind: 'pass', id: 'lost-loot-ping' });
      this.game.hud.toast('ALL BRIEFCASES FOUND', bonus ? `Clean sweep - bonus ${PAY.score} dollars` : `${CASES} cases recovered`);
      if (bonus) this.game.bus.emit('cash', { amount: bonus, reason: 'clean sweep' });
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'lost-loot-ping' });
    }
  }

  private ping() {
    if (!this.active || this.pingCd > 0) return;
    if (!charge(this.game, PAY.petty, 'ping fee')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.pingCd = PING_CD; this.rings = RING_S;
    this.game.hud.toast('PING SENT', 'Two distance rings - no direction');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, this.gy + 2, CZ) });
    this.showRings();
  }

  private showRings() {
    const d1 = Math.hypot(this.caseX - TX1, this.caseZ - CZ);
    const d2 = Math.hypot(this.caseX - TX2, this.caseZ - CZ);
    this.ringA.set(TX1, this.ground(TX1, CZ) + 0.08, CZ, d1);
    this.ringB.set(TX2, this.ground(TX2, CZ) + 0.08, CZ, d2);
    this.ringA.setVisible(true); this.ringB.setVisible(true);
  }

  private crossings(): { nx: number; nz: number; sx: number; sz: number } {
    // Circle-circle intersection, towers on x axis: a = offset from TX1, h = half chord.
    const d1 = Math.hypot(this.caseX - TX1, this.caseZ - CZ);
    const d2 = Math.hypot(this.caseX - TX2, this.caseZ - CZ);
    const D = TX2 - TX1;
    const a = (d1 * d1 - d2 * d2 + D * D) / (2 * D);
    const h = Math.sqrt(Math.max(0, d1 * d1 - a * a));
    const x = TX1 + a;
    return { nx: x, nz: CZ - h, sx: x, sz: CZ + h };
  }

  private dig(x: number, z: number, north: boolean) {
    if (!this.active || this.rings <= 0) return;
    if (Math.hypot(this.caseX - x, this.caseZ - z) <= 3) {
      this.found++;
      this.rings = 0; this.ringA.setVisible(false); this.ringB.setVisible(false);
      this.revealT = 1.6;
      this.caseBox.set(this.caseX, this.caseGy + 0.3, this.caseZ, 1);
      this.caseBox.setVisible(true);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'briefcase dug up' });
      this.game.bus.emit('crime', { kind: 'lost-loot-dig', heat: 12, position: _v.set(x, this.caseGy + 1, z) });
      this.game.hud.toast(`CASE ${this.found} OF ${CASES}`, `+${PAY.petty} dollars banked`);
      if (this.found >= CASES) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'four briefcases' }); this.stop(true); return; }
      this.placeCase();
      this.pingCd = Math.max(this.pingCd, 1);
    } else {
      this.wrongDig++;
      this.rings = 0; this.ringA.setVisible(false); this.ringB.setVisible(false);
      takeUpTo(this.game, PAY.petty, 'wrong dig');
      this.game.hud.toast('WRONG SPOT', `Digging cost ${PAY.petty} dollars - ping again`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const h = this.game.gfx.timeOfDay;
    if (h !== this.prevHour) { this.prevHour = h; this.open = this.isOpen(); if (this.active && !this.open) this.stop(false); }
    if (this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const near = (x: number, z: number, r: number) => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
    if (this.active) {
      this.left -= dt; this.pingCd = Math.max(0, this.pingCd - dt);
      if (this.rings > 0) {
        this.rings -= dt;
        if (this.rings <= 0) { this.ringA.setVisible(false); this.ringB.setVisible(false); }
        else {
          const pulse = 1 + Math.sin(this.game.time * 5) * 0.015;
          const d1 = Math.hypot(this.caseX - TX1, this.caseZ - CZ) * pulse;
          const d2 = Math.hypot(this.caseX - TX2, this.caseZ - CZ) * pulse;
          this.ringA.set(TX1, this.ground(TX1, CZ) + 0.08, CZ, d1);
          this.ringB.set(TX2, this.ground(TX2, CZ) + 0.08, CZ, d2);
          const warn = this.rings < 8 ? 0xffc833 : 0x35e0ff;
          this.ringA.setColor(warn); this.ringB.setColor(warn);
        }
      }
      if (this.revealT > 0) { this.revealT -= dt; if (this.revealT <= 0) this.caseBox.setVisible(false); }
      if (this.left <= 0) { this.game.hud.toast('HUNT OVER', `${this.found} of ${CASES} briefcases found`); this.stop(false); return; }
      const mm = Math.floor(this.left / 60), ss = Math.floor(this.left % 60);
      this.setHud(this.rings > 0
        ? `Rings up - dig at a crossing, case ${this.found + 1}/${CASES}`
        : `LOOT PING ${this.found}/${CASES} - ${mm}:${ss < 10 ? '0' : ''}${ss} - ping to triangulate`);
      if (onFoot) {
        if (near(TX1, CZ, 4.5) || near(TX2, CZ, 4.5)) {
          (this.game as any).interact?.offer({ id: 'lost-loot-ping-tower', x: p.x, y: p.y + 1, z: p.z, r: 4.5, priority: 3,
            label: this.pingCd > 0 ? `Ping ready in ${Math.ceil(this.pingCd)}s` : `Ping towers - ${PAY.petty} dollars`, act: () => this.ping() });
        }
        if (this.rings > 0) {
          const c = this.crossings();
          if (near(c.nx, c.nz, 4.5)) (this.game as any).interact?.offer({ id: 'lost-loot-dig-n', x: c.nx, y: p.y + 1, z: c.nz, r: 4.5, priority: 4, hold: 1.2, label: 'Hold to dig here', act: () => this.dig(c.nx, c.nz, true) });
          if (near(c.sx, c.sz, 4.5)) (this.game as any).interact?.offer({ id: 'lost-loot-dig-s', x: c.sx, y: p.y + 1, z: c.sz, r: 4.5, priority: 4, hold: 1.2, label: 'Hold to dig here', act: () => this.dig(c.sx, c.sz, false) });
        }
      }
    } else {
      this.setHud('');
      if (onFoot && this.open && near(CX, CZ + 13, 5)) {
        (this.game as any).interact?.offer({ id: 'lost-loot-start', x: CX, y: this.gy + 1, z: CZ + 13, r: 5, priority: 3,
          label: `Start a loot hunt - ${CASES} cases, 4 minutes`, act: () => this.start() });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, open: this.open, found: this.found, wrongDig: this.wrongDig, rings: this.rings > 0, left: Math.max(0, Math.ceil(this.left)), caseX: Math.round(this.caseX), caseZ: Math.round(this.caseZ) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ringA?.remove(); this.ringB?.remove(); this.markA?.remove(); this.markB?.remove(); this.caseBox?.remove();
    this.hud?.remove();
    delete (this.game as any).lostLootPing;
  }
}
