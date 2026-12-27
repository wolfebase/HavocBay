import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Sunset Shore Kite Surf School, swing rebuild: the board is a pendulum.
// A pump only counts while the board swings toward the kite (north, -z);
// a back-swing pump costs 10 seconds. Six clean pumps bank PAY.job.
const CX = 304, CZ = 360; // beach park by street z = 369, ground y 0
const NEAR = 300;
const RUN_TIME = 120;
const AMP = 0.65; // pendulum half-angle (radians)
const OMEGA = 1.6; // swing speed (rad/s)
const LEN = 3.2; // pivot to board (m)
const PIVOT_Y = 4.6;
const PIVOT_Z = CZ + 2;
const KITE_Z = CZ - 12;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c8, ACCENT = 0x35e0ff;
const _pos = new THREE.Vector3();

export class KiteSurfSchool implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private live = new THREE.Group(); // school front, rack, kite: only while a lesson runs
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private ring: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private swing: THREE.Group | null = null; // pendulum pivot
  private lampMesh: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial;
  private active = false;
  private runT = 0;
  private phase = 0; // pendulum phase
  private pumps = 0;
  private penalties = 0;
  private pumpCd = 0;
  private flash = 0; // glow boost after a clean pump

  constructor(private game: Game) {
    (game as any).kiteSurfSchool = this;
    this.group.name = 'kite-surf-school';
    this.live.name = 'kite-surf-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0x0a2a30, emissive: ACCENT, emissiveIntensity: 1.2, roughness: 0.4 });
    this.buildFront();
    this.buildSwing();
    // At rest: only the KITE SURF neon sign and one ring of at most 3 m.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'KITE SURF', color: ACCENT });
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ + 2, scale: 2.5, color: ACCENT, owner: this.group });
    this.live.visible = false;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, 0.9, 357.5), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    return mesh;
  }

  private buildFront() {
    // Coral school front: counter, roof slab and mast; turquoise panel + kite.
    const coral = mats.std({ color: CORAL, roughness: 0.55, metalness: 0.25 });
    const turq = mats.std({ color: TURQ, roughness: 0.35, metalness: 0.4 });
    const parts: THREE.BufferGeometry[] = [];
    const counter = new THREE.BoxGeometry(9, 1.1, 1.2); counter.translate(CX, 0.55, CZ - 3); parts.push(counter);
    const roof = new THREE.BoxGeometry(10, 0.35, 3.6); roof.translate(CX, 3.1, CZ - 3); parts.push(roof);
    const mast = new THREE.CylinderGeometry(0.14, 0.18, PIVOT_Y, 8); mast.translate(CX, PIVOT_Y / 2, PIVOT_Z); parts.push(mast);
    const back = new THREE.BoxGeometry(0.3, 2.2, 3.2); back.translate(CX - 4.2, 1.1, CZ - 3); parts.push(back);
    const foot = new THREE.BoxGeometry(1.2, 0.25, 1.2); foot.translate(CX, 0.12, PIVOT_Z); parts.push(foot);
    this.live.add(this.merged(parts, coral));
    const panel = new THREE.BoxGeometry(7.6, 1.2, 0.25); panel.translate(CX, 2.5, CZ - 1.4); parts.push(panel);
    // Kite: diamond with two fins, north of the pivot.
    const diamond = new THREE.BoxGeometry(3.4, 2.6, 0.12); diamond.rotateZ(Math.PI / 4); diamond.translate(CX, 5.4, KITE_Z); parts.push(diamond);
    const finL = new THREE.BoxGeometry(1.6, 0.5, 0.1); finL.translate(CX - 2.2, 4.9, KITE_Z); parts.push(finL);
    const finR = new THREE.BoxGeometry(1.6, 0.5, 0.1); finR.translate(CX + 2.2, 4.9, KITE_Z); parts.push(finR);
    this.live.add(this.merged(parts.slice(5), turq));
    // Tiller line from pivot up to the kite, merged into the turquoise set.
    const line = new THREE.BoxGeometry(0.08, 0.08, PIVOT_Z - KITE_Z + 1.2); line.translate(CX, PIVOT_Y + 0.4, (PIVOT_Z + KITE_Z) / 2); parts.push(line);
    this.live.add(this.merged([line], turq));
    // Board rack: two uprights with three slats.
    const rack: THREE.BufferGeometry[] = [];
    for (const dx of [-2.2, 2.2]) { const u = new THREE.BoxGeometry(0.22, 1.5, 0.22); u.translate(CX + dx, 0.75, CZ + 5); rack.push(u); }
    for (let i = 0; i < 3; i++) { const s = new THREE.BoxGeometry(5, 0.14, 0.5); s.translate(CX, 0.45 + i * 0.45, CZ + 5); rack.push(s); }
    this.live.add(this.merged(rack, coral));
    // School lamp on the shared glow material (pulses with the swing).
    const lampGeo = new THREE.SphereGeometry(0.3, 10, 8); lampGeo.translate(CX + 4.6, 2.7, CZ - 3);
    this.geos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.glowMat);
    this.lampMesh.castShadow = false;
    this.live.add(this.lampMesh);
    // Six PropKit props, all live-only so rest stays sign + ring.
    props.add(this.live, 'lamp', { x: CX - 10, z: CZ + 2 });
    props.add(this.live, 'floodlight', { x: CX + 10, z: CZ - 2, rotY: Math.PI });
    props.add(this.live, 'stall', { x: CX - 8, z: CZ - 4, rotY: 0.3, text: 'KITE BAR', color: TURQ });
    props.add(this.live, 'desk', { x: CX + 8, z: CZ - 4, rotY: -0.3, text: 'LESSONS' });
    props.add(this.live, 'cones', { x: CX - 4, z: CZ + 6 });
  }

  private buildSwing() {
    // Pendulum: pivot group at PIVOT_Y; line + board hang LEN below it.
    const g = new THREE.Group();
    g.name = 'kite-swing';
    g.position.set(CX, PIVOT_Y, PIVOT_Z);
    const line = new THREE.BoxGeometry(0.08, LEN, 0.08); line.translate(0, -LEN / 2, 0);
    const board = new THREE.BoxGeometry(0.9, 0.18, 3.1); board.translate(0, -LEN - 0.1, 0);
    const nose = new THREE.BoxGeometry(0.7, 0.14, 0.7); nose.translate(0, -LEN - 0.08, 1.75);
    const fin = new THREE.BoxGeometry(0.12, 0.35, 0.55); fin.translate(0, -LEN - 0.25, -1.3);
    g.add(this.merged([line, board, nose, fin], this.glowMat));
    this.swing = g;
    this.live.add(g);
  }

  private towardKite(): boolean {
    // Board z = PIVOT_Z - LEN*sin(AMP*sin(phase)); dz/dt < 0 (north) when cos(phase) > 0.
    return Math.cos(this.phase) > 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private audio(path: string, volume = 0.5) {
    try { (this.game as any).audio?.play(path, { volume, position: _pos.set(CX, 1, PIVOT_Z) }); } catch { /* no audio */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite surf lesson')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.runT = RUN_TIME; this.pumps = 0; this.penalties = 0;
    this.pumpCd = 0; this.phase = 0; this.flash = 0;
    this.live.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-surf-school', text: 'Swing pump: pump only on the swing toward the kite' });
    this.game.hud.toast('LESSON START', 'Pump on the swing toward the kite - 6 clean pumps bank');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.live.visible = false; this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'kite-surf-school' });
    if (ok) this.game.hud.toast('LESSON BANKED', `${this.pumps} clean pumps`);
    else this.game.hud.toast('LESSON OVER', `${this.pumps} of 6 clean pumps`);
  }

  private doPump() {
    if (!this.active || this.pumpCd > 0) return;
    this.pumpCd = 0.8;
    if (this.towardKite()) {
      this.pumps++; this.flash = 1;
      this.audio('/assets/audio/kenney-digital-audio/whoosh_001.ogg');
      if (this.pumps >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite surf swing pumps' });
        this.game.hud.toast('SIX CLEAN PUMPS', `+${PAY.job} dollars banked`);
        this.stop(true);
      } else {
        this.game.hud.toast('CLEAN PUMP', `${this.pumps} of 6 - ride the swing`);
      }
    } else {
      this.penalties++; this.runT -= 10;
      this.game.hud.toast('BACK-SWING PUMP', '10 seconds lost - wait for the swing toward the kite');
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg');
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    this.group.visible = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (!this.active) {
      this.live.visible = false;
      this.offerStart();
      return;
    }
    // Pendulum: swing the board, pulse the lamp on the same glow material.
    this.phase += OMEGA * d;
    this.pumpCd = Math.max(0, this.pumpCd - d);
    this.flash = Math.max(0, this.flash - d * 2.5);
    if (this.swing) this.swing.rotation.x = AMP * Math.sin(this.phase);
    this.glowMat.emissiveIntensity = 1.1 + Math.sin(this.phase * 2) * 0.5 + this.flash * 1.2;
    this.runT -= d;
    if (this.runT <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `${this.pumps} of 6 clean pumps`); return; }
    this.blip.x = CX; this.blip.z = PIVOT_Z;
    this.game.frameBlips.push(this.blip);
    const toward = this.towardKite();
    this.setHud(toward
      ? `KITE SURF ${this.pumps}/6  ${Math.ceil(this.runT)}s  TOWARD THE KITE - PUMP!`
      : `KITE SURF ${this.pumps}/6  ${Math.ceil(this.runT)}s  BACK-SWING - WAIT`);
    this.offerPump(toward);
  }

  private offerStart() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49 || this.game.dead || this.game.player.vehicle) return;
    (this.game as any).interact?.offer({
      id: 'kite-surf-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
      label: `Swing Pump lesson - ${PAY.petty} dollars`,
      act: () => this.start(),
    });
  }

  private offerPump(toward: boolean) {
    const p = this.game.player.position;
    if (this.game.dead || this.pumpCd > 0) return;
    if ((p.x - CX) ** 2 + (p.z - PIVOT_Z) ** 2 > 49) return;
    (this.game as any).interact?.offer({
      id: 'kite-surf-pump', x: CX, y: 1, z: PIVOT_Z, r: 4.5, priority: 4,
      label: toward ? 'PUMP - on the swing!' : 'PUMP (back-swing - costs 10 s)',
      act: () => this.doPump(),
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      pumps: this.pumps, penalties: this.penalties,
      timeLeft: Math.max(0, Math.round(this.runT)),
      towardKite: this.towardKite(),
      phase: Math.round(this.phase * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.live.visible = false; this.setHud(''); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).kiteSurfSchool;
  }
}
