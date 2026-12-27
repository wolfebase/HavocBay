/**
 * S3374 - The Market Floodgate. The gate is the clock: water pulses onto the
 * pavement apron and drains away on its own, so a stand only counts clean
 * while the pulse is out. Six dry stands in 3 minutes pay PAY.job and clear
 * 25 heat; a flooded stand costs 10 s and spoils the clean pulse.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -124, CZ = 316; // pavement of street z = 328, 12 m north of the kerb
const NEAR = 300;
const DURATION = 180;
const NEED = 6;
const HOLD_S = 0.6;
const PERIOD = 12; // flood 5 s, drain 1 s, dry 5 s, fill 1 s
const APRON_Z = CZ + 3; // kerb edge, z = 319: apron z 313..319 stays off the lanes
const RING_X0 = CX - 7.5, RING_STEP = 3;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

export class MarketFloodgate implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings: InstBatch | null = null;
  private gatekeeper: CharacterModel | null = null;
  private apron: THREE.Mesh | null = null;
  private waterMat: THREE.MeshStandardMaterial | null = null;
  private apronGeo: THREE.BufferGeometry | null = null;
  private gateGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private live = false;
  private elapsed = 0;
  private timeLeft = 0;
  private stands = 0;
  private clean = 0;
  private dirty = false;
  private dry = true;
  private flood = 0; // 0 dry .. 1 flooded
  private checkAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).marketFloodgate = this;
    this.group.name = 'market-floodgate';
    this.game.gfx.scene.add(this.group);
    this.buildGate();
    this.buildApron();
    this.buildGatekeeper();
    this.rings = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    this.placeRings();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8.4, text: 'GATE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 8 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 8, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 1.5, color: 0xff7722 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'floodgate', name: 'FLOODGATE', glyph: 'W', bg: '#147d8a',
        rows: () => [
          { t: 'Market Floodgate', s: this.live ? `Stand ${this.stands}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : 'Stand only while the gate is dry', c: '#35e0ff' },
          { t: this.live ? (this.dry ? 'Stand dry now!' : 'Flooded - wait for it to drain') : 'Work the floodgate', s: this.live ? 'A flooded stand costs 10 s' : `${PAY.petty} dollars entry, ${PAY.job} for 6 dry stands`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, stands: this.stands, clean: this.clean, dry: this.dry, flood: Math.round(this.flood * 100) / 100, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildGate() {
    const p: THREE.BufferGeometry[] = [];
    const gz = APRON_Z; // gate stands on the kerb line, water held north of it
    // feet and rails
    for (const dx of [-9.6, 9.6]) {
      p.push(part(new THREE.BoxGeometry(1.2, 0.5, 1.2), CX + dx, 0.25, gz, 0x3a3e44));
      p.push(part(new THREE.BoxGeometry(0.6, 4.6, 0.6), CX + dx, 2.55, gz, 0x5a6a76, 0, 0, dx > 0 ? 0.04 : -0.04));
      p.push(part(new THREE.BoxGeometry(1.0, 0.35, 0.9), CX + dx, 5.0, gz, 0x2c333a));
    }
    // top beam, brace and cross rails
    p.push(part(new THREE.BoxGeometry(20.2, 0.55, 0.7), CX, 4.55, gz, 0x6e7f8c));
    p.push(part(new THREE.BoxGeometry(20.2, 0.3, 0.5), CX, 4.2, gz + 0.35, 0x4a545e));
    p.push(part(new THREE.BoxGeometry(19.6, 0.35, 0.4), CX, 3.3, gz, 0x7d8f9d, 0, 0, 0.06));
    p.push(part(new THREE.BoxGeometry(19.6, 0.35, 0.4), CX, 1.3, gz, 0x7d8f9d, 0, 0, -0.06));
    p.push(part(new THREE.BoxGeometry(20.6, 0.4, 1.0), CX, 0.2, gz, 0x3f4a54));
    // slats: the gate leaf itself
    for (let i = 0; i < 14; i++) {
      const x = CX - 8.4 + i * 1.3;
      p.push(part(new THREE.BoxGeometry(0.95, 3.4, 0.14), x, 2.25, gz - 0.35, i % 2 ? 0x9fb2c0 : 0x8a9aa8));
      p.push(part(new THREE.BoxGeometry(0.95, 0.28, 0.2), x, 2.25, gz - 0.28, 0x35e0ff));
    }
    // valve wheel and crank on the east post
    p.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.18, 12), CX + 9.6, 3.1, gz + 0.55, 0xff7722, Math.PI / 2, 0, 0));
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      p.push(part(new THREE.BoxGeometry(1.0, 0.12, 0.12), CX + 9.6 + Math.sin(a) * 0.4, 3.1 + Math.cos(a) * 0.4, gz + 0.6, 0xd8d8d8));
    }
    p.push(part(new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8), CX + 9.6, 3.1, gz + 0.35, 0x8a6410, Math.PI / 2, 0, 0));
    // water channel behind the gate
    p.push(part(new THREE.BoxGeometry(19.4, 0.35, 1.1), CX, 0.18, gz + 1.1, 0x2a4a55));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.gateGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildApron() {
    this.apronGeo = new THREE.BoxGeometry(18, 0.08, 6);
    this.waterMat = mats.unique({ color: 0x1fa8c9, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0 });
    this.apron = new THREE.Mesh(this.apronGeo, this.waterMat);
    this.apron.position.set(CX, 0.05, CZ + 0.5); // z 313..319: pavement only, lanes stay dry
    this.apron.castShadow = false; this.apron.receiveShadow = true;
    this.apron.visible = false;
    this.group.add(this.apron);
  }

  private buildGatekeeper() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(CX, 0, CZ - 4);
      m.object.rotation.y = 0; // faces +z: the rings and the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.gatekeeper = m;
    } catch { this.gatekeeper = null; }
  }

  private placeRings() {
    if (!this.rings) return;
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(RING_X0 + i * RING_STEP, 0.06, CZ);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.set(0x555555));
    }
  }

  private paintRings() {
    if (!this.rings) return;
    for (let i = 0; i < NEED; i++) {
      const col = !this.live ? 0x555555 : i < this.stands ? 0x3cdc5a : i === this.stands ? (this.dry ? 0x35e0ff : 0xff5533) : 0x2a6a80;
      this.rings.setColorAt(i, _c.set(col));
    }
  }

  private phaseAt(t: number): number {
    const ph = ((t % PERIOD) + PERIOD) % PERIOD;
    if (ph < 5) return 1;            // flooded
    if (ph < 6) return 1 - (ph - 5); // draining
    if (ph < 11) return 0;           // dry: stand now
    return ph - 11;                  // filling
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'market floodgate')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.elapsed = 0; this.timeLeft = DURATION;
    this.stands = 0; this.clean = 0; this.dirty = false; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'market-floodgate', text: 'Stand 6 times while the gate is dry' });
    this.game.hud.toast('FLOODGATE', `Stand ${NEED} times dry - ${PAY.job} dollars for a clean pulse`);
    this.paintRings();
  }

  private stand() {
    if (!this.live) return;
    this.stands++;
    if (this.dry) {
      this.clean++;
      this.game.hud.toast('DRY STAND', `${this.clean} of ${NEED} clean`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
    } else {
      this.dirty = true;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('FLOODED STAND', 'Caught in the water - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
    }
    if (this.stands >= NEED) this.finish();
    else this.paintRings();
  }

  private finish() {
    this.live = false;
    if (!this.dirty && this.clean >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'market floodgate - clean pulse' });
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat);
      this.game.bus.emit('mission', { kind: 'pass', id: 'market-floodgate' });
      this.game.hud.toast('CLEAN PULSE', `+${PAY.job} dollars, 25 heat cleared`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'market floodgate - dirty pulse' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'market-floodgate' });
      this.game.hud.toast('WET PULSE', `+${PAY.petty} dollars, no bonus`);
    }
    this.paintRings();
    this.setHud('');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'market-floodgate' });
    this.paintRings();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    // The gate pulses on its own, live or idle - it is the clock.
    const t = this.live ? this.elapsed : this.game.time;
    this.flood = this.phaseAt(t);
    this.dry = this.flood <= 0.05;
    if (this.apron && this.waterMat) {
      this.apron.visible = this.flood > 0.02;
      this.waterMat.opacity = this.flood * 0.78;
      this.apron.position.y = 0.04 + this.flood * 0.05;
    }
    if (this.gatekeeper && cam.distanceToSquared(this.gatekeeper.object.position) < 120 * 120) this.gatekeeper.update(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.live) {
      if (interact && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 4)) ** 2 < 36)
        interact.offer({ id: 'market-floodgate-start', x: CX, y: 1, z: CZ - 4, r: 5, priority: 4, hold: 1, label: `Work the floodgate - ${PAY.petty} dollars, ${PAY.job} for 6 dry stands`, act: () => this.start() });
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 ? `Work the floodgate - ${PAY.petty} dollars entry` : '');
      return;
    }
    // Live: pulse check at 10 Hz only.
    this.elapsed += Math.min(dt, 0.05);
    this.timeLeft -= Math.min(dt, 0.05);
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.flood = this.phaseAt(this.elapsed);
      this.dry = this.flood <= 0.05;
      this.setHud(`STAND ${this.stands}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - ${this.dry ? 'DRY: stand now' : 'FLOODED: wait'}`);
      this.paintRings();
    }
    if (this.timeLeft <= 0) { this.stop(); return; }
    if (interact && !this.game.player.vehicle && !this.game.dead) {
      const rx = RING_X0 + Math.min(this.stands, NEED - 1) * RING_STEP;
      if ((p.x - rx) ** 2 + (p.z - CZ) ** 2 < 16)
        interact.offer({ id: 'market-floodgate-stand', x: rx, y: 1, z: CZ, r: 4, priority: 8, hold: HOLD_S, label: this.dry ? 'Stand dry - hold!' : 'Hold - FLOODED (10 s)', act: () => this.stand() });
    }
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.rings?.dispose(); this.rings = null;
    this.game.gfx.scene.remove(this.group);
    this.gateGeo?.dispose(); this.gateGeo = null;
    this.apronGeo?.dispose(); this.apronGeo = null;
    this.waterMat?.dispose(); this.waterMat = null;
    this.apron = null;
    this.hud?.remove();
    delete (this.game as any).marketFloodgate;
  }
}
