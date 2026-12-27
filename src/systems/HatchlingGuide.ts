import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Hatchling Guide - the shell lamp is the parent. A hatchling only follows
// while its lamp glows, so you guide on the glow, not on a blip. Lead 6
// hatchlings on a glow inside 120 seconds and bank the guide.
const CX = -358, CZ = 1998;
const NEAR = 300;
const GY = 4;
const RUN_TIME = 120;
const GOAL_LEADS = 6;
const N_HATCH = 6;
const NEST_X = CX, NEST_Z = CZ + 9;
const SHELL_COLORS = [0xff8fa3, 0x2fe8ff, 0xffd27a, 0xa8e6a1, 0xff9e6b, 0xb8a8ff];

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();
const _eggBase = new THREE.Matrix4().makeScale(0.42, 0.34, 0.42);

interface Hatchling { x: number; z: number; hop: number; led: number }

export class HatchlingGuide implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private restRing!: InstHandle;
  private hatchBodies!: InstBatch;
  private hatch: Hatchling[] = [];
  private lamps: THREE.Mesh[] = [];
  private glowMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8ff', size: 8 };
  private disposed = false;
  private running = false;
  private runT = 0;
  private leads = 0;
  private leadIdx = -1;
  private raining = false;

  constructor(private game: Game) {
    (game as any).hatchlingGuide = this;
    this.group.name = 'hatchling-guide';
    this.game.gfx.scene.add(this.group);
    this.live.name = 'hatchling-guide-live';
    this.live.visible = false;
    this.game.gfx.scene.add(this.live);
    this.glowMat = mats.unique({ color: 0x0a1e24, emissive: 0x2fe8ff, emissiveIntensity: 1.6, roughness: 0.4 });
    this.myMats.push(this.glowMat);
    this.buildFront();
    this.buildHatchlings();
    for (let i = 0; i < N_HATCH; i++) {
      this.hatch.push({ x: NEST_X + Math.cos(i * 1.9) * 1.6, z: NEST_Z + Math.sin(i * 1.9) * 1.6, hop: i * 1.1, led: 0 });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gyAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }

  private buildFront() {
    const gy = this.gyAt(CX, CZ);
    // At rest: only the HATCH sign and one 3 m ring on the sand.
    props.add(this.group, 'sign', { x: CX, y: gy, z: CZ, text: 'HATCH', color: 0x2fe8ff });
    this.restRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 3, color: 0x2fe8ff, owner: this.group });
  }

  private buildHatchlings() {
    this.hatchBodies = inst.batch('sphere', N_HATCH, { owner: this.live, base: _eggBase });
    for (let i = 0; i < N_HATCH; i++) this.hatchBodies.setColorAt(i, _col.setHex(SHELL_COLORS[i]));
    const lampGeo = new THREE.SphereGeometry(0.17, 12, 10);
    this.myGeos.push(lampGeo);
    for (let i = 0; i < N_HATCH; i++) {
      const lamp = new THREE.Mesh(lampGeo, this.glowMat);
      lamp.castShadow = false;
      lamp.visible = false;
      this.lamps.push(lamp);
      this.live.add(lamp);
    }
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.45, position: new THREE.Vector3(CX, GY + 2, CZ) });
  }

  private glowing(i: number, t: number): boolean {
    const window = this.raining ? 2.5 : 4;
    return ((t + i * 1.13) % 7) < window;
  }

  start() { this.startRun(); }

  private startRun() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'hatchling glow guide')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    this.running = true; this.live.visible = true; this.runT = RUN_TIME; this.leads = 0;
    for (let i = 0; i < N_HATCH; i++) {
      const h = this.hatch[i];
      h.x = NEST_X + Math.cos(i * 1.9) * 1.6; h.z = NEST_Z + Math.sin(i * 1.9) * 1.6; h.led = 0;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'hatchling-guide', text: 'Lead hatchlings on the glow' });
    this.game.hud.toast('GLOW GUIDE', 'Tap to lead only while a shell lamp glows');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.live.visible = false; this.setHud('');
    for (const lamp of this.lamps) lamp.visible = false;
  }

  private doLead() {
    const idx = this.leadIdx;
    if (!this.running || idx < 0 || idx >= N_HATCH) return;
    const h = this.hatch[idx];
    if (this.glowing(idx, this.game.time)) {
      this.leads++;
      h.led++;
      // Hop forward along the shore, toward the front.
      h.z -= 3.2;
      h.x += Math.sin(idx * 2.1) * 0.8;
      this.game.hud.toast('LED ON THE GLOW', `${this.leads}/${GOAL_LEADS} leads`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      if (this.leads >= GOAL_LEADS) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'hatchling glow guide' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'hatchling-guide' });
        this.game.hud.toast('GUIDE BANKED', `+${PAY.job} dollars - all on the glow`);
        this.stop();
      }
    } else {
      this.runT -= 10;
      this.game.hud.toast('DARK LEAD', '-10 seconds - wait for the glow');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
    }
  }

  private finish() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'hatchling-guide' });
    this.game.hud.toast('GLOW GUIDE ENDED', `${this.leads} of ${GOAL_LEADS} leads`);
    this.stop();
  }

  private stepHatch(d: number) {
    const p = this.game.player.position;
    let anyGlow = false;
    for (let i = 0; i < N_HATCH; i++) {
      const h = this.hatch[i];
      const glow = this.glowing(i, this.game.time);
      if (glow) anyGlow = true;
      const lamp = this.lamps[i];
      lamp.visible = glow;
      if (glow && this.running) {
        // Only a glowing hatchling follows: trail the player in a loose ring.
        const off = 1.6 + i * 0.7;
        const tx = p.x + Math.sin(i * 2.4 + this.game.time * 0.3) * off;
        const tz = p.z + Math.cos(i * 2.4 + this.game.time * 0.3) * off;
        const dx = tx - h.x, dz = tz - h.z, len = Math.hypot(dx, dz);
        if (len > 0.4) { const sp = Math.min(5.5, len * 2.2); h.x += (dx / len) * sp * d; h.z += (dz / len) * sp * d; }
      } else if (!this.running) {
        const tx = NEST_X + Math.cos(i * 1.9 + this.game.time * 0.4) * 1.6;
        const tz = NEST_Z + Math.sin(i * 1.9 + this.game.time * 0.4) * 1.6;
        const dx = tx - h.x, dz = tz - h.z, len = Math.hypot(dx, dz);
        if (len > 0.2) { h.x += (dx / len) * 0.5 * d; h.z += (dz / len) * 0.5 * d; }
      }
      const gy = this.gyAt(h.x, h.z);
      const y = gy + 0.36 + Math.abs(Math.sin(this.game.time * 3 + h.hop)) * 0.05;
      _q.setFromAxisAngle(_up, h.hop);
      _m.compose(_v.set(h.x, y, h.z), _q, _s);
      this.hatchBodies.setMatrixAt(i, _m);
      lamp.position.set(h.x, y + 0.38, h.z);
      const s = glow ? 1 + Math.sin(this.game.time * 6 + i) * 0.15 : 1;
      lamp.scale.setScalar(s);
    }
    // One shared glow material: bright while any lamp glows, dim when all dark.
    this.glowMat.emissiveIntensity = anyGlow ? 1.7 + Math.sin(this.game.time * 5) * 0.4 : 0.25;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.running;
    if (!near) return;
    const wx = (this.game as any).weather;
    this.raining = wx?.name === 'rain' || wx?.name === 'storm';
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;

    if (this.running) {
      this.runT -= d;
      if (this.runT <= 0) { this.finish(); return; }
      this.game.frameBlips.push(this.blip);
      // Nearest hatchling in reach: the lead offer. Glowing = good, dark = -10 s.
      let best = -1, bd = 49;
      for (let i = 0; i < N_HATCH; i++) {
        const dd = (this.hatch[i].x - p.x) ** 2 + (this.hatch[i].z - p.z) ** 2;
        if (dd < bd) { bd = dd; best = i; }
      }
      this.leadIdx = best;
      if (interact && onFoot && best >= 0) {
        interact.offer({ id: 'hatchling-lead', x: this.hatch[best].x, y: GY + 1, z: this.hatch[best].z, r: 7, priority: 4,
          label: this.glowing(best, this.game.time) ? `Lead hatchling - lamp glowing (${this.leads}/${GOAL_LEADS})` : 'Lead hatchling - lamp dark',
          act: () => this.doLead() });
      }
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      this.setHud(`LEAD ON THE GLOW ${this.leads}/${GOAL_LEADS} - ${mm}:${String(ss).padStart(2, '0')} left`);
      this.stepHatch(d);
    } else {
      this.setHud('');
      if (interact && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'hatchling-entry', x: CX, y: GY + 1, z: CZ, r: 6, priority: 3,
          label: `Glow Guide - ${PAY.petty} dollars`, act: () => this.startRun() });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, leads: this.leads, running: this.running };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hatchBodies?.dispose();
    this.restRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).hatchlingGuide;
  }
}
