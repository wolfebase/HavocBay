import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Front at 257,176: pavement east of street x = 246 (kerb at 255), 12 m south of street z = 164, ground y 0, flat.
// The fun is: the bike is the clock - the courier only appears while his shadow is on the pavement, so you hand
// over in the shadow, not in the light. One painted rack + ghost bike + lit drop board; the only moving things are
// the sliding bike shadow and the board lamp. Own materials: one vertex-colour mesh + one unique lamp material.
const CX = 257, CZ = 176;
const NEAR = 300; // metres: update() returns at once beyond this
const RUN_S = 120;
const NEED = 6;
const HOLD_S = 1;
const LIT_COST = 10;
const SHADOW_CYCLE = 12; // seconds for the shadow to sweep 188 -> 166 (over the rack at 176)
const COVER_R = 2.0; // shadow covers the rack inside this radius

const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class GhostBikeCourier implements System {
  static anchor = { x: CX, z: CZ, r: 30 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private shadow: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3d8a', size: 9 };
  private disposed = false;
  private running = false;
  private done = 0;
  private timeLeft = 0;
  private covers = false; // shadow currently covers the rack
  private shadowX = CX; private shadowZ = CZ + 12;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private courier: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).ghostBikeCourier = this;
    this.group.name = 'ghost-bike-courier';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: 0x22d3ee, owner: this.group });
    this.shadow = inst.add('shadow', { x: CX, y: 0.04, z: CZ + 12, sx: 1.4, sy: 1, sz: 2.4, color: 0x000000, owner: this.group });
    this.shadow.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd6ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'Wiped out'); });
  }

  busy(): boolean { return this.running; }

  debug() { return { active: this.running, visible: this.group.visible, done: this.done, timeLeft: Math.round(this.timeLeft), covers: this.covers, shadow: [Math.round(this.shadowX * 10) / 10, Math.round(this.shadowZ * 10) / 10] }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = tint(geo, hex);
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Painted bike rack: dark base plate, cyan inverted-U hoops, pink feet (runs north-south on the pavement).
    part(new THREE.BoxGeometry(2.6, 0.12, 5.2), 0x22262e, CX, 0.06, CZ);
    for (let i = 0; i < 4; i++) {
      const z = CZ - 2.6 + i * 1.73;
      part(new THREE.BoxGeometry(0.12, 1.1, 0.12), 0x22d3ee, CX - 1.1, 0.55, z);
      part(new THREE.BoxGeometry(0.12, 1.1, 0.12), 0x22d3ee, CX + 1.1, 0.55, z);
      part(new THREE.BoxGeometry(2.32, 0.12, 0.12), 0x22d3ee, CX, 1.15, z);
      part(new THREE.BoxGeometry(0.3, 0.14, 0.3), 0xff3d8a, CX - 1.1, 0.07, z);
      part(new THREE.BoxGeometry(0.3, 0.14, 0.3), 0xff3d8a, CX + 1.1, 0.07, z);
    }
    // Ghost bike locked to the rack, facing south (+z), pale cyan-white with a pink frame.
    part(new THREE.TorusGeometry(0.42, 0.055, 8, 18), 0xdff6ff, CX, 0.42, CZ - 0.85, 0, Math.PI / 2);
    part(new THREE.TorusGeometry(0.42, 0.055, 8, 18), 0xdff6ff, CX, 0.42, CZ + 0.85, 0, Math.PI / 2);
    part(new THREE.BoxGeometry(0.1, 0.1, 1.55), 0xff3d8a, CX, 0.62, CZ);
    part(new THREE.BoxGeometry(0.09, 0.09, 0.85), 0xbfd9e8, CX, 0.88, CZ - 0.18);
    part(new THREE.BoxGeometry(0.34, 0.13, 0.55), 0x2a2f38, CX, 0.97, CZ - 0.6);
    part(new THREE.BoxGeometry(0.09, 0.7, 0.09), 0xbfd9e8, CX, 0.65, CZ + 0.8, 0.3);
    part(new THREE.BoxGeometry(0.5, 0.07, 0.07), 0xdff6ff, CX, 1.02, CZ + 0.88);
    part(new THREE.BoxGeometry(0.2, 0.2, 0.12), 0xffe9c8, CX, 0.98, CZ + 1.0);
    // Lit drop board on the north end, facing south.
    part(new THREE.BoxGeometry(0.12, 1.9, 0.12), 0x22d3ee, CX - 1.1, 0.95, CZ - 1.8);
    part(new THREE.BoxGeometry(0.12, 1.9, 0.12), 0x22d3ee, CX + 1.1, 0.95, CZ - 1.8);
    part(new THREE.BoxGeometry(2.6, 1.5, 0.22), 0x14161d, CX, 1.05, CZ - 1.8);
    part(new THREE.BoxGeometry(2.7, 0.14, 0.28), 0xff3d8a, CX, 1.86, CZ - 1.8);
    part(new THREE.BoxGeometry(2.2, 0.12, 0.04), 0x22d3ee, CX, 1.32, CZ - 1.97);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.mergedGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Board lamp: the one unique emissive material in the feature, pulsed in update().
    this.lampMat = mats.unique({ color: 0xffe9c8, emissive: 0xffd9a0, emissiveIntensity: 1, roughness: 0.4 });
    this.lampGeo = new THREE.BoxGeometry(0.36, 0.24, 0.18);
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(CX, 2.1, CZ - 1.8);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    // PropKit dressing: 5 props, all on the pavement (x >= 255.5), nothing in the lanes.
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 5.2, text: 'GHOST', color: 0xff3d8a });
    props.add(this.group, 'sign', { x: CX, z: CZ - 3.4, text: 'GHOST\nBIKE', color: 0x22d3ee });
    props.add(this.group, 'lamp', { x: 255.8, z: CZ + 3.8 });
    props.add(this.group, 'floodlight', { x: 258.6, z: CZ + 3.8, color: 0xffe9c8 });
    props.add(this.group, 'crates', { x: 255.8, z: CZ + 5.5, color: 0xff3d8a });
    // The courier: built once, shown only while his shadow covers the rack.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', true, () => 0.37));
      m.object.position.set(CX + 1.6, 0, CZ - 0.4);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.courier = m;
    } catch { this.courier = null; }
  }

  private start() {
    if (this.running || this.game.dead) return;
    this.running = true;
    this.done = 0;
    this.timeLeft = RUN_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-bike-courier', text: 'Shadow Handover - 6 handovers in the shadow' });
    this.game.hud.toast('SHADOW HANDOVER', `6 handovers in ${RUN_S} seconds - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private handOver() {
    if (!this.running) return;
    this.done++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `shadow handover ${this.done}` });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ghost-bike-courier', text: `Handover ${this.done}/${NEED}` });
    if (this.covers) {
      this.game.hud.toast(`HANDOVER ${this.done}/${NEED} IN THE SHADOW`, `+${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - LIT_COST);
      this.game.hud.toast(`HANDOVER ${this.done}/${NEED} IN THE LIGHT`, `+${PAY.petty} dollars - -${LIT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45 }); } catch { /* optional */ }
    }
    if (this.done >= NEED) this.end(true, '');
  }

  private end(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow handover complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-bike-courier' });
      this.game.hud.toast('ALL HANDOVERS DONE', `Bonus +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-bike-courier', text: why });
      this.game.hud.toast('GHOSTS UNPLEASED', why || 'Out of time');
    }
    if (this.courier) this.courier.object.visible = false;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    // The bike shadow slides along the pavement, sweeping over the rack once per cycle.
    const phase = (this.game.time % SHADOW_CYCLE) / SHADOW_CYCLE;
    this.shadowZ = CZ + 12 - phase * 22;
    this.shadowX = CX + Math.sin(phase * Math.PI * 2) * 0.8;
    const dx = this.shadowX - CX, dz = this.shadowZ - CZ;
    this.covers = dx * dx + dz * dz < COVER_R * COVER_R;
    this.shadow.setTRS(this.shadowX, 0.04, this.shadowZ, 1.4, 1, 2.4);
    this.shadow.setVisible(true);
    // Board lamp pulses, faster after dark (game.gfx.timeOfDay).
    if (this.lampMat) {
      const h = this.game.gfx.timeOfDay;
      const night = h < 6 || h >= 18;
      this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * (night ? 6 : 3)) * 0.5 + (this.running ? 0.3 : 0);
    }
    // At rest: only the GHOST sign and one ring of at most 3 m.
    this.ring.set(CX, 0.05, CZ, 2.6);
    this.ring.setColor(this.covers ? 0x22d3ee : 0xff3d8a);
    this.ring.setVisible(true);
    const p = this.game.player.position;
    const near = !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const inter = (this.game as any).interact;
    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, 'The ghosts faded'); return; }
      if (this.courier) this.courier.object.visible = this.covers;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`GHOST ${this.done}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${this.covers ? 'SHADOW: hand over now' : 'wait for the shadow'}`);
      if (inter && near) {
        inter.offer({
          id: 'ghost-bike-courier-hand', x: CX, y: 1, z: CZ, r: 6, priority: 9, hold: HOLD_S,
          label: this.covers ? `Hold to hand over in the shadow - +${PAY.petty} dollars` : `Hold to hand over in the light - +${PAY.petty} dollars, -${LIT_COST} s`,
          act: () => this.handOver(),
        });
      }
    } else {
      if (this.courier) this.courier.object.visible = false;
      if (inter && near) {
        inter.offer({
          id: 'ghost-bike-courier-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start shadow handover - 6 handovers, finish pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`GHOST BIKE - 6 shadow handovers pay ${PAY.job} dollars`);
      } else this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    if (this.running) this.running = false;
    this.ring.remove();
    this.shadow.remove();
    this.hud?.remove();
    if (this.courier) { this.group.remove(this.courier.object); this.courier = null; }
    if (this.mergedGeo) this.mergedGeo.dispose();
    if (this.lampGeo) this.lampGeo.dispose();
    if (this.lampMat) this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).ghostBikeCourier;
  }
}
