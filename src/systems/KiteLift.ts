/**
 * S4337 - Kite Lift, lull rebuild. Pavement at (257, 33), 11 m east of the
 * x=246 street, ground y 0. The fun is: the lull is the winch - a kite only
 * climbs while the wind lull holds, so you haul in the calm and cut it
 * before the gust. Start for PAY.petty; a haul in a lull is clean, a haul
 * in a gust costs 10 s. 6 clean hauls in 150 s pay PAY.job.
 * At rest: only the neon LIFT sign and a 3 m ring. The stall, mast, rail,
 * crates and kite appear only while a lift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const SX = 257, SZ = 33;        // stall / ring, 11 m east of street x=246
const MX = 258, MZ = 36;        // mast, on the pavement east of the stall
const NEAR = 300;
const RUN_T = 150, NEED = 6, GUST_COST = 10, MAX_ALT = 18;

const _m = new THREE.Matrix4();
const _kitePos = new THREE.Vector3(MX, 4, MZ);
const _a = new THREE.Vector3();

type Phase = 'build' | 'lull' | 'gust';
const PHASE_DUR: Record<Phase, number> = { build: 3.5, lull: 8, gust: 4.5 };
const PHASE_WIND: Record<Phase, number> = { build: 6, lull: 2, gust: 11 };
const NEXT: Record<Phase, Phase> = { build: 'lull', lull: 'gust', gust: 'build' };

export class KiteLift implements System {
  static anchor = { x: SX, z: SZ, r: 70 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring: InstHandle | null = null;
  private kite: THREE.Mesh | null = null;
  private kiteGeo: THREE.BufferGeometry | null = null;
  private string: THREE.Line | null = null;
  private stringGeo: THREE.BufferGeometry | null = null;
  private stringMat: THREE.LineBasicMaterial | null = null;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPhase: Phase | '' = '';
  private blip: Blip = { x: SX, z: SZ, color: '#35e0ff', size: 9 };
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private alt = 0;
  private phase: Phase = 'build';
  private phaseT = 0;
  private windSpeed = 2;
  private windX = 1; // unit wind direction (weather when present)
  private windZ = 0.3;
  private windAcc = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).kiteLift = this;
    this.group.name = 'kite-lift';
    this.group.userData.noBatch = true;
    this.live.name = 'kite-lift-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  /** Tint a geometry to one colour, leaving only position+normal+color for merging. */
  private prep(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const ng = g.index ? g.toNonIndexed() : g;
    for (const name of Object.keys(ng.attributes)) {
      if (name !== 'position' && name !== 'normal') ng.deleteAttribute(name);
    }
    if (!ng.attributes.normal) ng.computeVertexNormals();
    const col = new THREE.Color(hex);
    const n = ng.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return ng;
  }

  private build() {
    // At rest: only this neon LIFT sign and the ring below.
    props.add(this.group, 'neon', { x: SX - 1.2, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'LIFT', color: 0x35e0ff });
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0x35e0ff, owner: this.group });

    // Live dressing: 5 PropKit props + the merged mast / line rail / striped awning.
    props.add(this.live, 'stall', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'KITE LIFT', color: 0xff4fa0 });
    props.add(this.live, 'sign', { x: SX + 1.6, z: SZ - 2.6, rotY: -Math.PI / 2, text: 'LIFT', color: 0x6f8296 });
    props.add(this.live, 'crates', { x: SX + 2.2, z: SZ + 2.4, rotY: 0.3, color: 0xc89a4a });
    props.add(this.live, 'floodlight', { x: SX + 3.2, z: SZ - 3.4, rotY: -Math.PI / 2, color: 0xffd98a });
    props.add(this.live, 'lamp', { x: SX + 2.8, z: SZ + 3.6 });

    const parts: THREE.BufferGeometry[] = [];
    const mast = new THREE.CylinderGeometry(0.09, 0.12, 4.6, 8); mast.translate(MX, 2.3, MZ);
    parts.push(this.prep(mast, 0x8a97a3));
    const rail = new THREE.BoxGeometry(0.08, 0.08, 5.2); rail.translate(MX, 0.5, MZ); // line rail along z
    parts.push(this.prep(rail, 0x4a5560));
    for (let i = 0; i < 2; i++) {
      const post = new THREE.BoxGeometry(0.1, 0.5, 0.1); post.translate(MX, 0.25, MZ - 2.4 + i * 4.8);
      parts.push(this.prep(post, 0x4a5560));
    }
    // Striped awning over the stall front (west face): canvas white + Neon Strip pink.
    for (let i = 0; i < 5; i++) {
      const strip = new THREE.BoxGeometry(1.7, 0.05, 0.9);
      strip.rotateZ(-0.45);
      strip.translate(SX - 2.1 + i * 0.02, 2.75 - i * 0.34, SZ - 1.7 + i * 0.9);
      parts.push(this.prep(strip, i % 2 ? 0xff4fa0 : 0xf5f1e6));
    }
    const merged = mergeGeometries(parts, false);
    if (merged) {
      parts.forEach((g) => g.dispose());
      this.mergedGeo = merged;
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    // Stall lamp on its own unique emissive material (warm white, pulses while live).
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffd9a0, emissiveIntensity: 1.1, roughness: 0.4 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    bulb.position.set(MX, 4.75, MZ); bulb.castShadow = false;
    this.live.add(bulb);

    // Kite: one merged diamond + spars + tail, vertex colours, one mesh.
    const kparts: THREE.BufferGeometry[] = [];
    const dia = new THREE.BufferGeometry();
    dia.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 1.6, 0, -1.5, 0.2, 0, 1.5, 0.2, 0, 0, -1.9, 0, 0, -1.9, 0, -1.5, 0.2, 0, 1.5, 0.2, 0, 0, 1.6, 0,
    ]), 3));
    dia.computeVertexNormals();
    kparts.push(this.prep(dia, 0xf5f1e6));
    const spar = new THREE.BoxGeometry(3.1, 0.07, 0.07); spar.translate(0, 0.25, 0);
    kparts.push(this.prep(spar, 0xff4fa0));
    const spar2 = new THREE.BoxGeometry(0.07, 0.07, 2.9); spar2.translate(0, 0.25, -0.2);
    kparts.push(this.prep(spar2, 0x35e0ff));
    const tail = new THREE.BoxGeometry(0.06, 1.8, 0.06); tail.translate(0, -0.9, -2.6); tail.rotateX(0.35);
    kparts.push(this.prep(tail, 0xff4fa0));
    const kiteGeo = mergeGeometries(kparts, false);
    if (kiteGeo) {
      kparts.forEach((g) => g.dispose());
      this.kiteGeo = kiteGeo;
      this.kite = new THREE.Mesh(kiteGeo, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
      this.kite.castShadow = false; this.kite.frustumCulled = false; this.kite.visible = false;
      this.group.add(this.kite);
    }
    this.stringGeo = new THREE.BufferGeometry();
    this.stringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.stringMat = new THREE.LineBasicMaterial({ color: 0xffe9a8 });
    this.string = new THREE.Line(this.stringGeo, this.stringMat);
    this.string.frustumCulled = false; this.string.visible = false;
    this.group.add(this.string);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(file: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: _a.set(SX, 1, SZ) }); } catch { /* audio optional */ }
  }

  start() {
    if (this.disposed || this.active || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'kite lift entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a lift`);
      return;
    }
    this.active = true; this.timeLeft = RUN_T; this.clean = 0; this.alt = 0;
    this.phase = 'build'; this.phaseT = PHASE_DUR.build; this.lastPhase = '';
    this.live.visible = true;
    if (this.kite) this.kite.visible = true;
    if (this.string) this.string.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-lift', text: `Haul ${NEED} clean lulls - ${RUN_T} s` });
    this.game.hud.toast('LULL HAUL', `Haul only in the calm - ${PAY.petty} dollars entry`);
    this.sound('bong_001.ogg');
  }

  private haul() {
    if (!this.active) return;
    if (this.phase === 'lull') {
      this.clean++;
      this.alt = Math.min(MAX_ALT, this.alt + 3.5);
      this.game.hud.toast('CLEAN HAUL', `${this.clean}/${NEED} - kite ${Math.round(this.alt)} m`);
      this.sound('success_001.ogg', 0.5);
      if (this.clean >= NEED) this.finish(true);
    } else if (this.phase === 'gust') {
      this.timeLeft -= GUST_COST;
      this.alt = Math.max(0, this.alt - 3);
      this.game.hud.toast('GUST HAUL', `Cut it before the gust - ${GUST_COST} s gone`);
      this.sound('error_001.ogg', 0.5);
      if (this.timeLeft <= 0) this.finish(false);
    } else {
      this.alt = Math.min(MAX_ALT, this.alt + 1.2);
      this.game.hud.toast('BUILDING', 'Wait for the lull - the kite only climbs in the calm');
      this.sound('click_001.ogg', 0.4);
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    if (this.kite) this.kite.visible = false;
    if (this.string) this.string.visible = false;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite lull haul' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kite-lift', text: `${NEED} clean hauls - +${PAY.job} dollars` });
      this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars`);
      this.sound('success_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kite-lift', text: 'Out of time' });
      this.game.hud.toast('LIFT OVER', `${this.clean}/${NEED} clean hauls`);
    }
    this.setHud('');
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  /** Wind direction from the weather when present; the lull/gust cycle itself is local so a lull always comes. */
  private sampleWindDir() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') {
      const len = Math.hypot(w.x, w.z) || 1;
      this.windX = w.x / len; this.windZ = w.z / len;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.lastHud) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pNear = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 80 * 80;

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.phaseT -= d;
      if (this.phaseT <= 0) { this.phase = NEXT[this.phase]; this.phaseT = PHASE_DUR[this.phase]; }
      const target = PHASE_WIND[this.phase];
      this.windSpeed += (target - this.windSpeed) * Math.min(1, d * 2.2);
      if (this.phase === 'gust') this.alt = Math.max(0, this.alt - 1.2 * d);
      else if (this.phase === 'build') this.alt = Math.max(0, this.alt - 0.3 * d);
      this.windAcc += d;
      if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWindDir(); }
      if (this.phase !== this.lastPhase) {
        this.lastPhase = this.phase;
        this.ring?.setColor(this.phase === 'lull' ? 0x35e0ff : this.phase === 'gust' ? 0xff4fa0 : 0xffd98a);
      }
      if (this.lampMat) this.lampMat.emissiveIntensity = this.phase === 'lull' ? 1.6 + Math.sin(this.game.time * 6) * 0.4 : 1.1 + Math.sin(this.game.time * 2.4) * 0.2;
      // Kite climbs with clean hauls, drifts downwind of the mast, shakes in a gust.
      _kitePos.set(MX + this.windX * 2.2, 3.5 + this.alt, MZ + this.windZ * 2.2);
      if (this.kite) {
        this.kite.position.copy(_kitePos);
        this.kite.rotation.set(Math.sin(this.game.time * 1.4) * 0.12, Math.atan2(this.windX, this.windZ), this.phase === 'gust' ? Math.sin(this.game.time * 9) * 0.16 : 0);
      }
      if (this.string) {
        const pos = this.stringGeo!.attributes.position as THREE.BufferAttribute;
        pos.setXYZ(0, MX, 4.6, MZ);
        pos.setXYZ(1, _kitePos.x, _kitePos.y, _kitePos.z);
        pos.needsUpdate = true;
      }
      this.setHud(`LULL HAUL ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.phase.toUpperCase()} ${Math.round(this.alt)}m`);
      this.game.frameBlips.push(this.blip);
    } else {
      if (this.lastPhase !== '') { this.lastPhase = ''; this.ring?.setColor(0x35e0ff); }
      if (this.lampMat) this.lampMat.emissiveIntensity = 1.1;
      this.setHud(pNear && !this.game.player.vehicle && !this.game.dead ? 'Lull haul - tap to start' : '');
    }
    this.offers(p);
  }

  private offers(p: THREE.Vector3) {
    if (this.game.player.vehicle || this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    const nearStall = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 25;
    if (!nearStall) return;
    if (!this.active) {
      interact.offer({ id: 'kite-lift-start', x: SX, y: 1, z: SZ, r: 5, priority: 3,
        label: `Start lull haul - ${PAY.petty} dollars entry, ${NEED} clean hauls pay ${PAY.job} dollars`,
        act: () => this.start() });
    } else {
      interact.offer({ id: 'kite-lift-haul', x: SX, y: 1, z: SZ, r: 5, priority: 4,
        label: this.phase === 'lull' ? `HAUL - LULL! ${this.clean}/${NEED}` : this.phase === 'gust' ? `HAUL - GUST! costs ${GUST_COST} s` : `HAUL - building, wait for lull`,
        act: () => this.haul() });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, lull: this.phase === 'lull', clean: this.clean, alt: Math.round(this.alt * 10) / 10, windSpeed: Math.round(this.windSpeed * 10) / 10, timeLeft: Math.max(0, Math.round(this.timeLeft)), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.ring = null;
    this.mergedGeo?.dispose(); this.kiteGeo?.dispose();
    this.stringGeo?.dispose(); this.stringMat?.dispose();
    this.lampMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteLift;
  }
}
