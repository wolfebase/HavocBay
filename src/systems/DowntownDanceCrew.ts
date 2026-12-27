/**
 * S4194 Downtown dance crew - the circle is the floor.
 * Pavement 12 m west of street x = -246 at -258, -94 (ground y 0, flat).
 * The crowd ring closes and reopens on a 3.2 s cycle; a dancer only lands
 * while the ring is closed. One offer starts a 150 s set for PAY.petty.
 * Land only while the ring is closed: an open-ring land costs 10 s.
 * 6 clean lands bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -258, CZ = -94;
const CIRCLE_X = -258, CIRCLE_Z = -94;
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, PENALTY_S = 10, SET_S = 150, CYCLE = 3.2, CLOSED_S = 1.7;
const R_OPEN = 3.0, R_CLOSED = 1.9, RAIL_R = 3.6, REST_R = 2.7;
const ORANGE = 0xff8a2a, CYAN = 0x22d8ff, WARM = 0xffe6b8;
const _c = new THREE.Color();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rotY = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

function cyl(parts: THREE.BufferGeometry[], rTop: number, rBot: number, h: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, 10);
  g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

export class DowntownDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 9 };
  private lampMat = mats.unique({ color: 0x111111, emissive: 0xff8a2a, emissiveIntensity: 1.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private dancers: CharacterModel[] = [];
  private dancerAng: number[] = [];
  private dj: CharacterModel | null = null;
  private active = false;
  private timeLeft = 0;
  private lands = 0;
  private cycleT = 0;
  private closed = false;
  private ringR = REST_R;
  private lastRingR = -1;
  private lastRingColor = -1;
  private lastDancerR = -1;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).downtownDanceCrew = this;
    this.group.name = 'downtown-dance-crew';
    this.liveGroup.name = 'downtown-dance-crew-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the DANCE sign (here) and one ring (below). All kit,
    // dancers and the DJ live in liveGroup, shown only while a set runs.
    this.ring = inst.add('ring', { x: CIRCLE_X, y: 0.06, z: CIRCLE_Z, scale: REST_R, color: ORANGE, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6.5, text: 'DANCE', color: ORANGE, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'lamp', { x: CX - 5.5, z: CZ - 6 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 5.5, z: CZ - 1, rotY: Math.PI / 2 }); // z -95: 13 m off the z = -82 street
    props.add(this.liveGroup, 'stall', { x: CX - 5, z: CZ - 6, rotY: Math.PI / 2, text: 'DANCE CREW', color: ORANGE });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd8a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    for (let i = 0; i < 6; i++) {
      try {
        const a = (i / 6) * Math.PI * 2 + 0.4;
        this.dancerAng.push(a);
        const x = CIRCLE_X + Math.cos(a) * REST_R, z = CIRCLE_Z + Math.sin(a) * REST_R;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(x, 0, z);
        m.object.rotation.y = Math.atan2(CIRCLE_X - x, CIRCLE_Z - z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        m.object.visible = false;
        this.liveGroup.add(m.object);
        this.dancers.push(m);
      } catch { /* crew member missing: the circle still turns */ }
    }
    try {
      this.dj = new CharacterModel(MODELS.man);
      this.dj.applyLook(randomLook('gang', false, () => 0.42));
      this.dj.object.position.set(CX - 3.6, 0, CZ + 1.5);
      this.dj.object.rotation.y = Math.atan2(CIRCLE_X - (CX - 3.6), CIRCLE_Z - (CZ + 1.5));
      this.dj.whenReady.then(() => this.dj?.play('idle', 0)).catch(() => {});
      this.dj.object.visible = false;
      this.liveGroup.add(this.dj.object);
    } catch { this.dj = null; }
  }

  private build() {
    // One merged mesh: amber dance front (east, toward the street), one
    // speaker stack (west), and a closing-ring rail ring at RAIL_R.
    const parts: THREE.BufferGeometry[] = [];
    const sx = CX - 4.6, sz = CZ + 1.5;
    box(parts, 1.7, 0.25, 1.5, sx, 0.12, sz, 0x181a1f);
    box(parts, 1.15, 1.5, 1.05, sx, 1.0, sz, 0x23262d);
    box(parts, 1.15, 1.5, 1.05, sx, 2.7, sz, 0x2b2f38);
    box(parts, 1.21, 0.1, 1.11, sx, 1.78, sz, ORANGE);
    box(parts, 1.21, 0.1, 1.11, sx, 3.48, sz, CYAN);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.55, 0.85, sz, 0x0c0d10);
    cyl(parts, 0.26, 0.3, 0.16, sx + 0.55, 1.3, sz, 0x0c0d10);
    cyl(parts, 0.34, 0.38, 0.16, sx + 0.55, 2.55, sz, 0x0c0d10);
    cyl(parts, 0.22, 0.26, 0.16, sx + 0.55, 3.05, sz, 0x0c0d10);
    box(parts, 0.08, 0.3, 0.5, sx + 0.57, 1.0, sz, WARM);
    box(parts, 0.08, 0.3, 0.5, sx + 0.57, 2.7, sz, WARM);
    // Dance front: low board on the street side with an amber cap.
    box(parts, 0.35, 1.0, 7.4, CX + 3.9, 0.5, CZ, 0x2b2f38);
    box(parts, 0.45, 0.12, 7.5, CX + 3.9, 1.06, CZ, ORANGE);
    box(parts, 0.45, 0.12, 7.5, CX + 3.9, 0.08, CZ, 0x111111);
    // Closing-ring rail: 12 posts joined by a top ring of segments.
    const seg = 2 * RAIL_R * Math.sin(Math.PI / 12);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const x = CIRCLE_X + Math.cos(a) * RAIL_R, z = CIRCLE_Z + Math.sin(a) * RAIL_R;
      box(parts, 0.14, 1.0, 0.14, x, 0.5, z, 0x3a4048);
      box(parts, seg, 0.09, 0.12, CIRCLE_X + Math.cos(a + Math.PI / 12) * RAIL_R, 1.02, CIRCLE_Z + Math.sin(a + Math.PI / 12) * RAIL_R, ORANGE, -a - Math.PI / 2);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const merged = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      merged.castShadow = false;
      merged.receiveShadow = true;
      merged.matrixAutoUpdate = false;
      merged.updateMatrix();
      merged.userData.hero = true;
      this.liveGroup.add(merged);
    }
    // Dance lamp on the speaker stack: the one pulsing unique material.
    const lampGeo = new THREE.BoxGeometry(0.5, 0.22, 0.7);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(sx + 0.57, 3.72, sz);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, lands: this.lands, closed: this.closed, ringR: Math.round(this.ringR * 10) / 10, timeLeft: Math.ceil(this.timeLeft), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'Downtown dance crew set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the set`);
      return;
    }
    this.active = true;
    this.liveGroup.visible = true;
    for (const m of this.dancers) m.object.visible = true;
    if (this.dj) this.dj.object.visible = true;
    this.timeLeft = SET_S;
    this.lands = 0;
    this.cycleT = 0;
    this.closed = false;
    this.ringR = R_OPEN;
    for (const m of this.dancers) try { m.play('dance', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('dance', 0); } catch { /* clip not ready */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-dance-crew', text: 'Downtown dance crew - land while the ring is closed' });
    this.game.hud.toast('DANCE CREW', `${NEED} lands while the ring is closed, ${SET_S}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'The set wound down'); }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    for (const m of this.dancers) m.object.visible = false;
    if (this.dj) this.dj.object.visible = false;
    this.closed = false;
    this.ringR = REST_R;
    this.setHud('');
    for (const m of this.dancers) try { m.play('idle', 0); } catch { /* clip not ready */ }
    if (this.dj) try { this.dj.play('idle', 0); } catch { /* clip not ready */ }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Downtown dance crew set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-dance-crew', text: 'Dance crew set banked' });
      this.game.hud.toast('SET BANKED', `${NEED} lands while the ring was closed - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-dance-crew', text: why });
      this.game.hud.toast('SET OVER', why);
    }
  }

  private land() {
    if (!this.active) return;
    if (this.closed) {
      this.lands++;
      this.game.hud.toast('LANDED', `${this.lands} of ${NEED} - ring closed`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.lands >= NEED) this.endRun(true, '');
    } else {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('OPEN RING', `Land only while the ring is closed - -${PENALTY_S}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.endRun(false, `Open-ring lands used up the set at ${this.lands} of ${NEED}`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }

    if (this.active) {
      this.cycleT += d;
      const phase = this.cycleT % CYCLE;
      this.closed = phase < CLOSED_S;
      if (phase < 0.7) this.ringR = R_OPEN + (R_CLOSED - R_OPEN) * (phase / 0.7);
      else if (phase < CLOSED_S) this.ringR = R_CLOSED;
      else if (phase < 2.4) this.ringR = R_CLOSED + (R_OPEN - R_CLOSED) * ((phase - CLOSED_S) / 0.7);
      else this.ringR = R_OPEN;
      this.timeLeft -= d;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.lands} of ${NEED}`); return; }
    } else {
      this.closed = false;
      this.ringR = REST_R;
    }
    const ringColor = this.active && this.closed ? ORANGE : this.active ? 0x2266ff : ORANGE;
    if (Math.abs(this.ringR - this.lastRingR) > 0.01 || ringColor !== this.lastRingColor) {
      this.ring.set(CIRCLE_X, 0.06, CIRCLE_Z, this.ringR);
      this.ring.setColor(ringColor);
      this.lastRingR = this.ringR;
      this.lastRingColor = ringColor;
    }
    this.lampMat.emissiveIntensity = this.active && this.closed
      ? 2.6 + Math.sin(this.game.time * 10) * 1.0
      : 1.2 + Math.sin(this.game.time * 3) * 0.4;

    const pedNear = this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR;
    if (pedNear) {
      const dancerR = (this.active ? this.ringR : REST_R) * 0.92;
      if (Math.abs(dancerR - this.lastDancerR) > 0.01) {
        for (let i = 0; i < this.dancers.length; i++) {
          const a = this.dancerAng[i] ?? (i / 6) * Math.PI * 2;
          const x = CIRCLE_X + Math.cos(a) * dancerR, z = CIRCLE_Z + Math.sin(a) * dancerR;
          this.dancers[i].object.position.set(x, 0, z);
          this.dancers[i].object.rotation.y = Math.atan2(CIRCLE_X - x, CIRCLE_Z - z);
        }
        this.lastDancerR = dancerR;
      }
      for (const m of this.dancers) m.update(d);
      if (this.dj) this.dj.update(d);
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    const nearCircle = (p.x - CIRCLE_X) ** 2 + (p.z - CIRCLE_Z) ** 2 < 42.25;
    if (!nearCircle || this.game.player.vehicle) { this.setHud(''); return; }

    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'downtown-dance-join', x: CIRCLE_X, y: 1, z: CIRCLE_Z, r: 6.5, priority: 8,
        label: `Start the set - ${PAY.petty} dollars, ${NEED} lands, ${SET_S}s`,
        act: () => this.start(),
      });
      this.setHud(`DANCE - ${NEED} LANDS WHILE THE RING CLOSES`);
      return;
    }
    (this.game as any).interact?.offer({
      id: 'downtown-dance-land', x: CIRCLE_X, y: 1, z: CIRCLE_Z, r: 6.5, priority: 8,
      label: this.closed ? `Land - RING CLOSED - ${this.lands + 1}/${NEED}` : `Land - RING OPEN - ${this.lands + 1}/${NEED} (-${PENALTY_S}s)`,
      act: () => this.land(),
    });
    this.setHud(`${this.lands}/${NEED} LANDS - ${Math.ceil(this.timeLeft)}s - ${this.closed ? 'RING CLOSED' : 'RING OPEN'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dancers.length = 0;
    this.dancerAng.length = 0;
    this.dj = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).downtownDanceCrew;
  }
}
