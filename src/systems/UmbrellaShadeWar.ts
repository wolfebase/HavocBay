/**
 * S2562 - Umbrella Shade War: shade the ice, melt the rival.
 * 11:00-18:00 at (551, -679), ground y 0.8, south market field. The fun is the
 * sun as a weapon: one umbrella rig shades one of 4 rival ice stalls, so you
 * win by parking the shade, not by selling more, and every move re-melts what
 * you shaded. W/S and A/D (or walking, on a phone) move the umbrella. A rival
 * rig steals shade on a patrol of its own. 1 Hz sun check, skip when the
 * camera is over 300 m away. Perf: 4 ice stalls in one inst batch, one merged
 * lot, two umbrella rigs, one rival character.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
const _unitScale = new THREE.Vector3(1, 1, 1); // compose() needs its own vector for the scale, never the one that holds the position

const CX = 551, CZ = -679, GY = 0.8;
const NEAR = 300;
const RUN_S = 240, SHADE_R = 4.6, BOUND = 16, SPEED = 6.5, RIVAL_SPEED = 3.4;
const STALLS: { x: number; z: number }[] = [
  { x: CX - 7.5, z: CZ - 7.5 }, { x: CX + 7.5, z: CZ - 7.5 },
  { x: CX - 7.5, z: CZ + 7.5 }, { x: CX + 7.5, z: CZ + 7.5 },
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3();

interface Stall { x: number; z: number; heat: number; banked: boolean; melted: boolean; ice: THREE.Mesh; mat: THREE.MeshStandardMaterial; ring: InstHandle; puddle: InstHandle }

export class UmbrellaShadeWar implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private stalls: Stall[] = [];
  private batch: InstBatch | null = null;
  private umb = new THREE.Group();      // player rig
  private rivalRig = new THREE.Group(); // rival rig
  private shade: InstHandle;
  private rivalShade: InstHandle;
  private startRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private acc = 0;
  private ux = CX; private uz = CZ + 10;         // player umbrella
  private rx = CX - 14; private rz = CZ - 14;    // rival umbrella
  private rivalTarget = 0;
  private rivalDwell = 0;
  private bankedCount = 0;
  private meltCount = 0;
  private wins = 0;
  private rival: CharacterModel | null = null;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).umbrellaShadeWar = this;
    this.group.name = 'umbrella-shade-war';
    game.gfx.scene.add(this.group);
    this.runGroup.name = 'umbrella-shade-war-run';
    this.group.add(this.runGroup);
    this.buildLot();
    this.buildStalls();
    this.buildUmbrella(this.umb, 0xffd23f, 'player');
    this.buildUmbrella(this.rivalRig, 0xff4d6d, 'rival');
    this.runGroup.add(this.umb, this.rivalRig);
    this.runGroup.visible = false; // umbrella rigs are run only
    // Three idle umbrellas in a group by the entry stall.
    const idleSpots: [number, number, number][] = [
      [CX - 11, CZ + 12.5, 0.4], [CX - 9.4, CZ + 13.6, -0.5], [CX - 10.2, CZ + 11.2, 1.2],
    ];
    for (const [ix, iz, rot] of idleSpots) {
      const idle = new THREE.Group();
      this.buildUmbrella(idle, 0x2fae5a, 'idle');
      idle.position.set(ix, GY, iz);
      idle.rotation.y = rot;
      this.group.add(idle);
    }
    this.shade = inst.add('shadow', { x: this.ux, y: GY + 0.05, z: this.uz, scale: SHADE_R, color: 0x000000, owner: this.runGroup, visible: false });
    this.rivalShade = inst.add('shadow', { x: this.rx, y: GY + 0.05, z: this.rz, scale: SHADE_R, color: 0x000000, owner: this.runGroup, visible: false });
    this.startRing = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ + 18, scale: 3, color: 0xffd23f, owner: this.group });
    this.spawnRival();
    this.umb.position.set(this.ux, GY, this.uz);
    this.rivalRig.position.set(this.rx, GY, this.rz);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadewar', name: 'SHADE WAR', glyph: 'U', bg: '#e8a21c',
        rows: () => [
          { t: 'Umbrella Shade War', s: this.active ? `${Math.ceil(this.timeLeft)}s - ${this.bankedCount}/4 shaded, ${this.meltCount} melted` : '11:00-18:00, entry 40 dollars', c: '#ffd23f' },
          { t: 'Start the shade war', s: this.active ? 'War is on' : `Entry ${PAY.petty} dollars, 4 stalls pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* flat fallback */ }
    return GY;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 18; }
  busy(): boolean { return this.active; }

  private tint(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g.toNonIndexed());
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    this.tint(parts, new THREE.BoxGeometry(6, 0.5, 2.4), 0x6b4a2e, CX - 13, GY + 0.25, CZ + 17.5, 0.12);
    this.tint(parts, new THREE.BoxGeometry(1.6, 0.9, 1.6), 0xd8d2c4, CX - 11.4, GY + 0.65, CZ + 17.4, 0.3);
    this.tint(parts, new THREE.BoxGeometry(1.6, 0.9, 1.6), 0xc9c2b2, CX - 9.8, GY + 0.65, CZ + 17.6, -0.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Entry hero + dressing (PropKit, one line each).
    props.add(this.group, 'stall', { x: CX, y: GY, z: CZ + 18, text: 'ICE STALL', color: 0x2fae5a });
    props.add(this.group, 'sign', { x: CX, y: GY, z: CZ + 16, rotY: 0.1, text: 'SHADE WAR', color: 0x2fae5a });
    props.add(this.group, 'lamp', { x: CX - 16, y: GY, z: CZ - 16 });
    props.add(this.group, 'lamp', { x: CX + 16, y: GY, z: CZ - 16 });
    props.add(this.group, 'crates', { x: CX - 15, y: GY, z: CZ + 15, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 15, y: GY, z: CZ - 15, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX - 15, y: GY, z: CZ + 4, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 15, y: GY, z: CZ - 4, rotY: Math.PI / 2 });
  }

  private buildStalls() {
    const built = props.geometry('stall', 0x2fae5a);
    if (built.lit && !inst.hasKind('umbrella-ice-stall')) inst.defineKind('umbrella-ice-stall', built.lit, props.material);
    this.batch = inst.batch('umbrella-ice-stall', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      const s = STALLS[i];
      _q.setFromAxisAngle(_up, i % 2 ? Math.PI : 0);
      _m.compose(_s.set(s.x, GY, s.z), _q, _unitScale);
      this.batch.setMatrixAt(i, _m);
      const iceGeo = new THREE.BoxGeometry(2.6, 1.1, 1.6);
      this.geos.push(iceGeo);
      const mat = mats.unique({ color: 0xbfe6ff, roughness: 0.15, metalness: 0.1, emissive: 0x2a7fb8, emissiveIntensity: 0.35 });
      const ice = new THREE.Mesh(iceGeo, mat);
      ice.position.set(s.x, GY + 1.55, s.z); ice.castShadow = false; ice.receiveShadow = true;
      this.group.add(ice);
      const ring = inst.add('ring', { x: s.x, y: GY + 0.12, z: s.z, scale: 3, color: 0x7de3ff, owner: this.group });
      const puddle = inst.add('disc', { x: s.x, y: GY + 0.14, z: s.z, scale: 2.2, color: 0x9fd8ec, owner: this.group, visible: false });
      this.stalls.push({ x: s.x, z: s.z, heat: 0.25, banked: false, melted: false, ice, mat, ring, puddle });
    }
  }

  private buildUmbrella(rig: THREE.Group, accent: number, name: string) {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(x, y, z); parts.push(g.toNonIndexed());
    };
    tint(new THREE.CylinderGeometry(0.09, 0.13, 3.1, 8), 0x8a8f96, 0, 1.55, 0);
    tint(new THREE.ConeGeometry(3.4, 1.1, 10), accent, 0, 3.6, 0);
    tint(new THREE.ConeGeometry(2.5, 0.7, 10), 0xf5f0e0, 0, 3.05, 0);
    tint(new THREE.SphereGeometry(0.18, 8, 6), accent, 0, 4.25, 0);
    tint(new THREE.BoxGeometry(1.6, 0.35, 1.1), 0x3a3f45, 0, 0.18, 0);
    for (const [wx, wz] of [[-0.7, 0.45], [0.7, 0.45], [-0.7, -0.45], [0.7, -0.45]] as const)
      tint(new THREE.CylinderGeometry(0.22, 0.22, 0.12, 10).rotateX(Math.PI / 2), 0x222222, wx, 0.22, wz);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
      mesh.name = `umbrella-rig-${name}`; mesh.castShadow = false; mesh.receiveShadow = true;
      rig.add(mesh);
    }
    const trim = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.06, 6, 24).rotateX(Math.PI / 2), mats.basic({ color: accent }));
    trim.position.y = 3.15; trim.castShadow = false;
    rig.add(trim);
  }

  private spawnRival() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', true, () => 0.61));
      m.object.position.set(this.rx, GY, this.rz);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.runGroup.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('SHADE WAR CLOSED', 'The war runs 11:00-18:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 22) { this.game.hud.toast('SHADE WAR', 'Go to the entry stall first'); return; }
    if (!charge(this.game, PAY.petty, 'shade war entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.timeLeft = RUN_S; this.acc = 0;
    this.runGroup.visible = true;
    this.bankedCount = 0; this.meltCount = 0;
    this.ux = CX; this.uz = CZ + 10; this.rx = CX - 14; this.rz = CZ - 14;
    this.rivalTarget = 0; this.rivalDwell = 0;
    for (const s of this.stalls) { s.heat = 0.25; s.banked = false; s.melted = false; this.refreshStall(s); }
    this.shade.setVisible(true); this.rivalShade.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'umbrella-shade-war', text: 'Shade the ice stalls - 4 minutes' });
    this.game.hud.toast('SHADE WAR!', `Move W/S A/D - shade a stall to bank ${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.end(false, 'Shade war ended'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.shade.setVisible(false); this.rivalShade.setVisible(false);
    this.setHud('');
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-shade-war-wins', String(this.wins)); } catch { /* private mode */ }
      if (this.bankedCount >= 4) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'shade war: all 4 stalls shaded' });
        this.game.hud.toast('ALL 4 SHADED!', `+${PAY.job} dollars`);
      }
      if (this.meltCount === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'shade war: no melt' });
        this.game.hud.toast('NO MELT AT ALL!', `+${PAY.score} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'umbrella-shade-war', text: `Shade war won - ${this.bankedCount}/4 shaded, ${this.meltCount} melted` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'umbrella-shade-war', text: why || 'war over' });
      if (why) this.game.hud.toast('WAR OVER', `${why} - ${this.bankedCount}/4 shaded`);
    }
    for (const s of this.stalls) this.refreshStall(s);
  }

  private refreshStall(s: Stall) {
    const frozen = s.heat < 0.4;
    s.ring.setColor(s.melted ? 0xff4d4d : frozen ? 0x7de3ff : 0xffc833);
    s.puddle.setVisible(s.melted);
    s.ice.visible = !s.melted;
    const k = Math.max(0.15, 1 - s.heat);
    s.ice.scale.set(k, Math.max(0.15, 1.15 - s.heat * 0.8), k);
    s.mat.color.setHex(s.heat > 0.7 ? 0xf2e2b0 : 0xbfe6ff);
    s.mat.emissiveIntensity = frozen ? 0.5 : 0.08;
  }

  private sunTick() {
    const raining = (this.game as any).weather?.raining === true;
    const sun = raining ? 0.05 : 0.12;
    for (const s of this.stalls) {
      const pShaded = (s.x - this.ux) ** 2 + (s.z - this.uz) ** 2 < SHADE_R * SHADE_R;
      const rShaded = (s.x - this.rx) ** 2 + (s.z - this.rz) ** 2 < SHADE_R * SHADE_R;
      if (pShaded) s.heat = Math.max(0, s.heat - 0.22);
      else if (rShaded) s.heat = Math.min(1, s.heat + 0.03); // rival shade barely holds
      else s.heat = Math.min(1, s.heat + sun);
      if (s.heat > 0.6 && s.banked) { s.banked = false; this.bankedCount = Math.max(0, this.bankedCount - 1); } // re-melting voids the bank
      if (pShaded && !s.banked && s.heat < 0.4) {
        s.banked = true; this.bankedCount++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ice stall shaded and frozen' });
        this.game.hud.toast('STALL SHADED!', `Frozen and banked +${PAY.petty} dollars`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(s.x, 1, s.z) }); } catch { /* optional */ }
        if (this.bankedCount >= 4) { this.end(true, 'all 4 shaded'); return; }
      }
      if (!s.melted && s.heat >= 1) {
        s.melted = true; this.meltCount++;
        const lost = takeUpTo(this.game, PAY.petty, 'ice stall melted');
        this.game.hud.toast('STALL MELTED!', `Sun won - ${lost} dollars lost`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, 1, s.z) }); } catch { /* optional */ }
      } else if (s.melted && s.heat < 0.5) s.melted = false; // re-shaded ice refreezes
      this.refreshStall(s);
    }
  }

  private stepRival(d: number) {
    const t = STALLS[this.rivalTarget];
    this.rivalDwell -= d;
    if (this.rivalDwell <= 0) {
      // Rival hunts the hottest stall you are not shading.
      let best = -1, bestHeat = -1;
      for (let i = 0; i < 4; i++) {
        if ((STALLS[i].x - this.ux) ** 2 + (STALLS[i].z - this.uz) ** 2 < SHADE_R * SHADE_R) continue;
        if (this.stalls[i].heat > bestHeat) { bestHeat = this.stalls[i].heat; best = i; }
      }
      if (best >= 0) this.rivalTarget = best;
    }
    const dx = t.x - this.rx, dz = t.z - this.rz, dist = Math.hypot(dx, dz);
    if (dist < 0.6) { this.rivalDwell = 5; return; }
    const step = Math.min(dist, RIVAL_SPEED * d);
    this.rx += dx / dist * step; this.rz += dz / dist * step;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.rival && dx * dx + dz * dz < 120 * 120) { try { this.rival.update(dt); } catch { /* clip optional */ } }
    if (!this.active) {
      if (onFoot) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - (CZ + 18)) < 5.5) {
          (this.game as any).interact?.offer({ id: 'shade-war-start', x: CX, y: GY + 1, z: CZ + 18, r: 5.5, priority: 5,
            label: this.openHours() ? `Enter shade war - ${PAY.petty} dollars, 4 minutes` : 'Shade war closed - 11:00-18:00',
            act: () => this.start() });
          this.setHud(this.openHours() ? 'SHADE WAR - shade the ice, melt the rival' : 'SHADE WAR - open 11:00-18:00');
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(this.bankedCount >= 4 || this.meltCount === 0, `Time - ${this.bankedCount}/4 shaded, ${this.meltCount} melted`); return; }
    // Umbrella movement: keyboard, plus following the player on a phone.
    let mx = this.game.input.axis('KeyA', 'KeyD') + this.game.input.axis('ArrowLeft', 'ArrowRight');
    let mz = this.game.input.axis('KeyW', 'KeyS') + this.game.input.axis('ArrowUp', 'ArrowDown');
    if (mx === 0 && mz === 0 && onFoot) {
      const p = this.game.player.position, pdx = p.x - this.ux, pdz = p.z - this.uz;
      if (pdx * pdx + pdz * pdz > 4) { mx = Math.sign(pdx); mz = Math.sign(pdz); }
    }
    const len = Math.hypot(mx, mz);
    if (len > 0) {
      this.ux = Math.max(CX - BOUND, Math.min(CX + BOUND, this.ux + mx / len * SPEED * d));
      this.uz = Math.max(CZ - BOUND, Math.min(CZ + BOUND, this.uz + mz / len * SPEED * d));
    }
    this.stepRival(d);
    this.umb.position.set(this.ux, GY, this.uz);
    this.umb.rotation.y = Math.atan2(mx, mz);
    this.rivalRig.position.set(this.rx, GY, this.rz);
    this.rivalRig.rotation.y = Math.atan2(STALLS[this.rivalTarget].x - this.rx, STALLS[this.rivalTarget].z - this.rz);
    if (this.rival) this.rival.object.position.set(this.rx, GY, this.rz - 1.6);
    this.shade.set(this.ux, GY + 0.05, this.uz, SHADE_R);
    this.rivalShade.set(this.rx, GY + 0.05, this.rz, SHADE_R);
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.sunTick(); if (!this.active) return; }
    let frozen = 0;
    for (const s of this.stalls) if (s.heat < 0.4) frozen++;
    this.setHud(`SHADE ${frozen}/4 frozen - ${this.bankedCount}/4 banked - ${Math.ceil(this.timeLeft)}s - W/S A/D`);
    this.blip.x = this.ux; this.blip.z = this.uz;
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), banked: this.bankedCount, melted: this.meltCount,
      ux: Math.round(this.ux), uz: Math.round(this.uz), rx: Math.round(this.rx), rz: Math.round(this.rz),
      stalls: this.stalls.map((s) => Math.round(s.heat * 100) / 100),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const s of this.stalls) { s.mat.dispose(); s.ring.remove(); s.puddle.remove(); }
    this.stalls.length = 0;
    this.batch?.dispose();
    this.shade.remove();
    this.rivalShade.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).umbrellaShadeWar;
  }
}
