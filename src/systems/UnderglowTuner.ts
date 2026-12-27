/**
 * S577 [E3] Underglow Tuner - three street-corner night rigs where a driver
 * cycles an 8-colour underglow for PAY.petty and holds a 3 s "Night shine"
 * for PAY.job once per in-game day. One merged static kit (arch + floor disc),
 * one neon merged kit, SharedInst beams/rings/lamps, and ONE local glow disc
 * that follows the player's car (ModShop exposes no public underglow setter,
 * so the disc is the fallback and the choice is kept in localStorage).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { glowFitted, glowShows, layUnderCar } from '../fx/UnderCar';

interface Rig { x: number; z: number; rot: number }
const RIGS: Rig[] = [
  { x: -68, z: -24, rot: 0 },
  { x: -176, z: -212, rot: Math.PI / 2 },
  { x: 312, z: 396, rot: -Math.PI / 4 },
];
const COLOURS = [0xff2e88, 0xff7a1a, 0xaaff22, 0x22e6ff, 0x8a3cff, 0x1aff8a, 0x3aa0ff, 0xf2f6ff];
const NAMES = ['NEON PINK', 'SOLAR ORANGE', 'LIME VOLT', 'CYAN MIST', 'ELECTRIC VIOLET', 'EMERALD', 'GLACIER BLUE', 'GHOST WHITE'];
const STORE_KEY = 'havocbay-underglow';
const RIG_R = 6;
const NEAR_CAM = 320;
const CYCLE_RANGE = 600;

function colourHex(c: number): string { return '#' + c.toString(16).padStart(6, '0'); }

export class UnderglowTuner implements System {
  static anchor = { x: -68, z: -24, r: 700 };
  private group = new THREE.Group();
  private beams: InstHandle[] = [];
  private rings: InstHandle[] = [];
  private lamps: InstHandle[] = [];
  private signMat = mats.uniqueBasic({ color: 0xff2e88 });
  private glowMat = mats.uniqueBasic({ color: COLOURS[0], transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private glowDisc: THREE.Mesh;
  private saved: Record<string, number> = {};
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private prevH = -1;
  private dayCount = 0;
  private lastWrapReal = -1e9;
  private shineDay = -1;
  private lampIdx = 0;
  private lampT = 0;
  private disposed = false;
  private currentColour = -1;

  constructor(private game: Game) {
    (game as any).underglowTuner = this;
    this.group.name = 'underglow-tuner';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.glowDisc = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 3.1), this.glowMat);
    this.glowDisc.rotation.x = -Math.PI / 2;
    this.glowDisc.renderOrder = 2;
    this.glowDisc.visible = false;
    this.glowDisc.castShadow = false;
    this.game.gfx.scene.add(this.glowDisc);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private load(): void {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); if (s && typeof s === 'object') this.saved = s as Record<string, number>; } catch { this.saved = {}; }
  }
  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.saved)); } catch { /* private mode */ }
  }

  private isOpen(h: number): boolean { return h >= 18 || h < 2; }

  private add(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rotY: number): void {
    const c = new THREE.Color(color);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geo.applyMatrix4(new THREE.Matrix4().makeRotationY(rotY).setPosition(x, y, z));
    parts.push(geo);
  }

  private build(): void {
    const body: THREE.BufferGeometry[] = [];
    const neon: THREE.BufferGeometry[] = [];
    for (const rig of RIGS) {
      const at = (lx: number, ly: number, lz: number): [number, number, number] => {
        const cs = Math.cos(rig.rot), sn = Math.sin(rig.rot);
        return [rig.x + lx * cs + lz * sn, ly, rig.z - lx * sn + lz * cs];
      };
      const bx = (parts: THREE.BufferGeometry[], w: number, h: number, d: number, color: number, lx: number, ly: number, lz: number) => {
        const [x, y, z] = at(lx, ly, lz); this.add(parts, new THREE.BoxGeometry(w, h, d), color, x, y, z, rig.rot);
      };
      bx(body, 0.38, 3.4, 0.38, 0x39404a, -2.9, 1.7, 0);
      bx(body, 0.38, 3.4, 0.38, 0x39404a, 2.9, 1.7, 0);
      bx(body, 6.4, 0.45, 0.55, 0x4a545f, 0, 3.55, 0);
      bx(body, 6.4, 0.16, 0.9, 0x22262b, 0, 3.25, 0);
      bx(body, 5.2, 0.1, 3.4, 0x2c3138, 0, 0.1, 0);
      bx(body, 0.3, 0.9, 0.3, 0x8a929a, -3.6, 0.45, 1.8);
      bx(body, 0.3, 0.9, 0.3, 0x8a929a, 3.6, 0.45, 1.8);
      bx(body, 1.4, 0.7, 0.4, 0x6b4a2e, -2.2, 0.35, 2.4);
      bx(body, 1.4, 0.7, 0.4, 0x6b4a2e, 2.2, 0.35, 2.4);
      const disc = new THREE.CylinderGeometry(3.5, 3.5, 0.12, 24);
      const [dx, dy, dz] = at(0, 0.06, 0); this.add(body, disc, 0x1d3a44, dx, dy, dz, rig.rot);
      // Neon: a real PropKit sign on the rig front, plus top strip and post edges (bright, unlit).
      { const [nx, , nz] = at(0, 3.55, 0.34); props.add(this.group, 'neon', { x: nx, y: 3.55, z: nz, rotY: rig.rot, text: 'UNDERGLOW', color: 0xff2e88 }); }
      bx(neon, 6.0, 0.12, 0.12, 0x22e6ff, 0, 3.86, 0.3);
      bx(neon, 0.1, 3.0, 0.1, 0x22e6ff, -2.72, 1.7, 0.22);
      bx(neon, 0.1, 3.0, 0.1, 0x22e6ff, 2.72, 1.7, 0.22);
      this.beams.push(inst.add('beam', { x: rig.x, y: 0, z: rig.z, sx: 0.7, sy: 20, sz: 0.7, color: 0x22e6ff, owner: this.group, visible: false }));
      this.rings.push(inst.add('ring', { x: rig.x, y: 0.08, z: rig.z, scale: 4.3, color: 0xff2e88, owner: this.group, visible: false }));
      this.lamps.push(inst.add('orb', { x: rig.x, y: 4.1, z: rig.z, scale: 0.35, color: 0xff2e88, owner: this.group, visible: false }));
    }
    const mergedBody = mergeGeometries(body.map((g) => g.toNonIndexed()), false);
    body.forEach((g) => g.dispose());
    if (mergedBody) {
      const mesh = new THREE.Mesh(mergedBody, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'underglow-rigs';
      this.group.add(mesh);
    }
    const mergedNeon = mergeGeometries(neon.map((g) => g.toNonIndexed()), false);
    neon.forEach((g) => g.dispose());
    if (mergedNeon) {
      const mesh = new THREE.Mesh(mergedNeon, this.signMat);
      mesh.castShadow = false; mesh.name = 'underglow-neon';
      this.group.add(mesh);
    }
  }

  private storedFor(kind: string): number {
    const v = this.saved[kind];
    return typeof v === 'number' && v >= 0 && v < COLOURS.length ? v : -1;
  }

  private tryModShop(v: Vehicle, idx: number): boolean {
    const ms: any = (gameAnyModShop(this.game));
    if (!ms) return false;
    for (const name of ['setUnderglow', 'applyUnderglow', 'setGlow', 'setGlowColour']) {
      if (typeof ms[name] === 'function') {
        try { ms[name](v, idx); return true; } catch { return false; }
      }
    }
    return false;
  }

  private cycle(v: Vehicle): void {
    if (this.disposed || v.destroyed || this.game.player.vehicle !== v) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars needed`); return; }
    const idx = (this.storedFor(v.kind) + 1) % COLOURS.length;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'underglow tuner' });
    this.saved[v.kind] = idx;
    this.save();
    v.userData.underglow = idx; glowFitted(v, 'tuner');
    this.tryModShop(v, idx);
    this.currentColour = idx;
    this.glowMat.color.set(COLOURS[idx]);
    this.game.hud.toast('UNDERGLOW FITTED', `${NAMES[idx]} on your ${v.spec.name}`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
  }

  private shine(v: Vehicle): void {
    if (this.disposed || v.destroyed || this.game.player.vehicle !== v || this.shineDay === this.dayCount) return;
    this.shineDay = this.dayCount;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'night shine' });
    this.game.hud.toast('NIGHT SHINE', `+${PAY.job} dollars - street checked`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: v.position });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (this.prevH >= 0 && h < this.prevH && this.game.time - this.lastWrapReal > 60) {
      this.dayCount++; this.lastWrapReal = this.game.time;
    }
    this.prevH = h;
    const open = this.isOpen(h);
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    let nearRig = false;
    for (const rig of RIGS) {
      const d2 = (cam.x - rig.x) * (cam.x - rig.x) + (cam.z - rig.z) * (cam.z - rig.z);
      if (d2 < NEAR_CAM * NEAR_CAM) { nearRig = true; break; }
    }
    this.group.visible = nearRig;
    // Open / closed sign + beams. Day: dim sign, beams off. Night: bright.
    this.signMat.color.set(open ? 0xff2e88 : 0x3d4a55);
    this.signMat.opacity = 1;
    for (let i = 0; i < RIGS.length; i++) {
      const rig = RIGS[i];
      const pc2 = (p.x - rig.x) * (p.x - rig.x) + (p.z - rig.z) * (p.z - rig.z);
      const camNear = (cam.x - rig.x) * (cam.x - rig.x) + (cam.z - rig.z) * (cam.z - rig.z) < CYCLE_RANGE * CYCLE_RANGE;
      if (!open || !camNear) {
        this.beams[i].setVisible(false); this.rings[i].setVisible(false); this.lamps[i].setVisible(false);
        continue;
      }
      const pulse = 19 + Math.sin(this.game.time * 2.4 + i * 2.1) * 1.6;
      this.beams[i].setTRS(rig.x, 0, rig.z, 0.7, pulse, 0.7);
      this.beams[i].setColor(this.currentColour >= 0 ? COLOURS[this.currentColour] : COLOURS[this.lampIdx]);
      this.beams[i].setVisible(true);
      this.rings[i].set(rig.x, 0.08, rig.z, 4.3 + Math.sin(this.game.time * 2 + i) * 0.15);
      this.rings[i].setVisible(pc2 < 400);
      this.lamps[i].setVisible(true);
    }
    // Lamp colour cycling - skipped when the player is > 600 m from every rig.
    const playerNearAny = RIGS.some((r) => (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < CYCLE_RANGE * CYCLE_RANGE);
    if (open && playerNearAny) {
      this.lampT += dt;
      if (this.lampT >= 0.45) { this.lampT = 0; this.lampIdx = (this.lampIdx + 1) % COLOURS.length; }
      for (const lamp of this.lamps) lamp.setColor(COLOURS[this.lampIdx]);
    }
    // Glow disc follows the player's car only, in its stored colour.
    const v = this.game.player.vehicle;
    if (v && !v.destroyed && v.driver === 'player') {
      const idx = this.storedFor(v.kind);
      if (idx >= 0 && (cam.x - v.position.x) ** 2 + (cam.z - v.position.z) ** 2 < 200 * 200 && glowShows(v, 'tuner')) {
        this.currentColour = idx;
        this.glowMat.color.set(COLOURS[idx]);
        layUnderCar(this.glowDisc, v);
        this.glowDisc.visible = true;
      } else this.glowDisc.visible = false;
    } else this.glowDisc.visible = false;
    // Offers: only while driving slowly into a rig.
    if (!this.game.dead && v && !v.destroyed && v.driver === 'player' && Math.abs(v.speed) * 3.6 < 12) {
      const interact = (this.game as any).interact;
      if (interact) {
        for (let i = 0; i < RIGS.length; i++) {
          const rig = RIGS[i];
          if ((v.position.x - rig.x) ** 2 + (v.position.z - rig.z) ** 2 >= RIG_R * RIG_R) continue;
          if (!open) {
            interact.offer({ id: 'underglow-closed-' + i, x: rig.x, y: 1, z: rig.z, r: RIG_R, vehicleOk: true, priority: 2,
              label: 'Underglow Tuner - open 18:00 to 02:00', act: () => this.game.hud.toast('CLOSED', 'The rigs light up from 18:00 to 02:00') });
            continue;
          }
          const next = (this.storedFor(v.kind) + 1) % COLOURS.length;
          interact.offer({ id: 'underglow-' + i, x: rig.x, y: 1, z: rig.z, r: RIG_R, vehicleOk: true, priority: 3,
            label: `Underglow: ${NAMES[next]} - ${PAY.petty} dollars`, act: () => this.cycle(v) });
          if (this.shineDay !== this.dayCount) {
            interact.offer({ id: 'underglow-shine-' + i, x: rig.x, y: 1, z: rig.z, r: RIG_R, vehicleOk: true, priority: 4, hold: 3,
              label: `Night shine - hold in the light for ${PAY.job} dollars`, act: () => this.shine(v) });
          }
        }
      }
    }
    // HUD: nearest rig only.
    let hudText = '';
    for (const rig of RIGS) {
      if ((p.x - rig.x) ** 2 + (p.z - rig.z) ** 2 < 1600) {
        hudText = open ? 'UNDERGLOW TUNER - OPEN' : 'UNDERGLOW TUNER - CLOSED 18:00-02:00';
        if (v && this.storedFor(v.kind) >= 0) hudText += ` - ${NAMES[this.storedFor(v.kind)]}`;
        break;
      }
    }
    this.setHud(hudText);
  }

  debug() {
    return {
      active: this.isOpen(this.game.gfx.timeOfDay) && !!this.game.player.vehicle,
      visible: this.group.visible || this.glowDisc.visible,
      rigs: RIGS.length,
      colour: this.currentColour >= 0 ? NAMES[this.currentColour] : '',
    };
  }

  dispose(): void {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.glowDisc);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowDisc.geometry.dispose();
    this.signMat.dispose();
    this.glowMat.dispose();
    for (const h of this.beams) h.remove();
    for (const h of this.rings) h.remove();
    for (const h of this.lamps) h.remove();
    this.hud?.remove();
    delete (this.game as any).underglowTuner;
  }
}

function gameAnyModShop(game: Game): any { return (game as any).modShop; }
