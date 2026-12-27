import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

/**
 * Current Net Sweep - the drift is the net.
 * The current carries the school east through a fixed drift net in the water
 * west of the Rust Docks field. You do not drag anything: you watch the
 * glint, and hold to haul only while the school sits inside the net. An early
 * haul scatters it (-10 s); letting it drift past costs 10 s too. 6 full
 * nets in 150 seconds pays PAY.gig.
 */
const CX = -620, CZ = 460;
const NEAR = 300;
const RUN_T = 150;
const NEED = 6;
const NET_X = -652, NET_HW = 6, NET_HD = 4.5; // drift net rectangle on the water
const SPAWN_X = -688, EXIT_X = -642;
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const col = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CurrentNetSweep implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runG = new THREE.Group(); // stall, net, boat, glints: only while a sweep runs
  private boat!: THREE.Group;
  private glints!: THREE.Group;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private running = false;
  private nets = 0;
  private left = 0;
  private haulCd = 0;
  private schoolX = SPAWN_X;
  private speed = 2.3;
  private curAcc = 0;
  private wasInside = false;
  private best = 0;
  private waterY = -0.6;
  private startRing!: InstHandle;
  private netRing!: InstHandle;
  private shared!: THREE.MeshStandardMaterial;
  private glintMat!: THREE.MeshStandardMaterial;

  constructor(private game: Game) {
    (game as any).currentNetSweep = this;
    this.group.name = 'current-net-sweep';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-current-net-sweep') ?? '{}').best) || 0; } catch { /* first run */ }
    try { const y = this.game.city.waterLevel(NET_X, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.waterY = y; } catch { /* streamed out */ }
    this.shared = mats.std({ vertexColors: true, roughness: 0.8 });
    this.glintMat = mats.unique({ color: 0x0b3b44, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.3 });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'netsweep', name: 'NET SWEEP', glyph: 'N', bg: '#0e5f7a',
      rows: () => [
        { t: 'Current Net Sweep', s: this.running ? `${this.nets}/${NEED} nets - ${Math.ceil(this.left)}s left` : `150 s sweep - ${NEED} nets pays ${PAY.gig} dollars` },
        { t: 'Start the sweep', s: `${PAY.petty} dollars`, act: () => this.start() },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.running; }

  private addMesh(parts: THREE.BufferGeometry[], parent: THREE.Object3D, hero = false) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.shared);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    if (hero) mesh.userData.hero = true;
    parent.add(mesh);
  }

  private build() {
    // At rest: only the NET sign and one ring (<= 3 m).
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, rotY: -Math.PI / 2, text: 'NET', color: 0x35e0ff });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.runG.visible = false;
    this.group.add(this.runG);

    // Run picture: canvas net stall, neon, lamp, floodlight, barrel (5 PropKit
    // props here + the rest sign = 6), jetty planks and a wooden coil frame.
    props.add(this.runG, 'stall', { x: CX + 2.5, y: 0, z: CZ - 4, rotY: -Math.PI / 2, text: 'NET SWEEP', color: 0x35e0ff });
    props.add(this.runG, 'neon', { x: CX + 2.5, y: 4.3, z: CZ - 5.8, rotY: -Math.PI / 2, text: 'NET', color: 0x35e0ff });
    props.add(this.runG, 'lamp', { x: CX - 4, y: 0, z: CZ + 3.5 });
    props.add(this.runG, 'floodlight', { x: CX + 6.5, y: 0, z: CZ + 4.5, rotY: -Math.PI / 4 });
    props.add(this.runG, 'barrels', { x: CX - 5, y: 0, z: CZ - 5.5 });

    const land: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      land.push(tint(g, hex));
    };
    // Jetty: rust-steel edging + deck planks running west to the water.
    for (let i = 0; i < 6; i++) box(2.4, 0.14, 2.4, -633 - i * 2.4, 0.07, CZ, i % 2 ? 0x7d5f38 : 0x8a6a40);
    box(0.25, 0.8, 0.25, -645.5, 0.4, CZ - 1.1, 0x3a4148); box(0.25, 0.8, 0.25, -645.5, 0.4, CZ + 1.1, 0x3a4148);
    // Coiled drift-net frame on the field edge: 4 posts, cross rails, rope coil.
    const FX = -632, FZ = CZ + 6;
    for (const [px, pz] of [[-1.6, -1.2], [1.6, -1.2], [-1.6, 1.2], [1.6, 1.2]] as const) box(0.16, 1.5, 0.16, FX + px, 0.75, FZ + pz, 0x6b4a26);
    box(3.6, 0.14, 0.14, FX, 1.5, FZ - 1.2, 0x8a6a40); box(3.6, 0.14, 0.14, FX, 1.5, FZ + 1.2, 0x8a6a40);
    box(0.14, 0.14, 2.8, FX - 1.6, 1.5, FZ, 0x8a6a40); box(0.14, 0.14, 2.8, FX + 1.6, 1.5, FZ, 0x8a6a40);
    this.addMesh(land, this.runG);
    const coil: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const t = new THREE.TorusGeometry(1.1 - i * 0.18, 0.09, 6, 20).toNonIndexed();
      t.rotateX(Math.PI / 2); t.translate(FX, 0.22 + i * 0.18, FZ);
      coil.push(tint(t, i % 2 ? 0x2a9aa8 : 0x35e0ff));
    }
    this.addMesh(coil, this.runG);

    // Drift net on the water: rails + cross cords, floats at the corners.
    const net: THREE.BufferGeometry[] = [];
    const nbox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); net.push(tint(g, hex));
    };
    nbox(NET_HW * 2, 0.1, 0.1, NET_X, 0.12, CZ - NET_HD, 0xffd23f); nbox(NET_HW * 2, 0.1, 0.1, NET_X, 0.12, CZ + NET_HD, 0xffd23f);
    nbox(0.1, 0.1, NET_HD * 2, NET_X - NET_HW, 0.12, CZ, 0xffd23f); nbox(0.1, 0.1, NET_HD * 2, NET_X + NET_HW, 0.12, CZ, 0xffd23f);
    for (let i = -2; i <= 2; i++) {
      nbox(0.06, 0.06, NET_HD * 2, NET_X + i * 2.4, 0.05, CZ, 0x9aa0a4);
      nbox(NET_HW * 2, 0.06, 0.06, NET_X, 0.05, CZ + i * 2.2, 0x9aa0a4);
    }
    const netG = new THREE.Group(); netG.position.y = this.waterY + 0.1; netG.userData.hero = true;
    this.addMesh(net, netG); this.runG.add(netG);
    this.netRing = inst.add('ring', { x: NET_X, y: this.waterY + 0.15, z: CZ, scale: NET_HW, color: 0xffd23f, owner: this.runG, visible: false });

    // Real boat moored at the jetty.
    const bp: THREE.BufferGeometry[] = [];
    const b = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); bp.push(tint(g, hex));
    };
    b(2.6, 0.5, 6.4, 0, 0.25, 0, 0x1d4f6e); b(2.8, 0.22, 6.8, 0, 0.62, 0, 0x9c4a2a);
    b(2.2, 0.18, 5.6, 0, 0.68, 0, 0xc9a86a); b(0.14, 2.6, 0.12, 0, 2.0, -1.2, 0x6b4a26);
    b(0.5, 0.5, 0.5, 0.5, 0.95, 1.6, 0x8a6a40); b(0.9, 0.3, 0.3, 0, 0.55, -3.4, 0xb03030);
    this.boat = new THREE.Group(); this.boat.position.set(-660, this.waterY, CZ + 9); this.boat.rotation.y = 0.35; this.boat.userData.hero = true;
    this.addMesh(bp, this.boat); this.runG.add(this.boat);

    // School glints: one merged mesh of 14 fish glints on the one unique
    // emissive material, shared with the stall lamp so both pulse together.
    const gp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const s = new THREE.SphereGeometry(0.22, 8, 6).toNonIndexed();
      s.scale(1.6, 0.6, 0.8);
      s.translate(Math.sin(i * 2.7) * 2.2, Math.sin(i * 1.9) * 0.12, Math.cos(i * 2.3) * 1.6);
      gp.push(s);
    }
    const ggeo = mergeGeometries(gp, false); gp.forEach((g) => g.dispose());
    if (ggeo) {
      this.myGeos.push(ggeo);
      this.glints = new THREE.Group();
      const mesh = new THREE.Mesh(ggeo, this.glintMat);
      mesh.castShadow = false; mesh.userData.hero = true;
      this.glints.add(mesh); this.glints.visible = false;
      this.runG.add(this.glints);
    }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.glintMat);
    lamp.castShadow = false; lamp.position.set(CX + 2.5, 3.1, CZ - 4); lamp.userData.hero = true;
    this.myGeos.push(lamp.geometry);
    this.runG.add(lamp);
  }

  private inside(): boolean {
    return Math.abs(this.schoolX - NET_X) <= NET_HW && Math.abs(this.schoolZ() - CZ) <= NET_HD;
  }
  private schoolZ(): number { return CZ + Math.sin(this.game.time * 0.23) * 2.2; }

  start() {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'net sweep entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.running = true; this.nets = 0; this.left = RUN_T; this.haulCd = 0;
    this.schoolX = -676; this.wasInside = false; this.updateCurrent();
    this.runG.visible = true;
    this.startRing.setVisible(false);
    this.netRing.setVisible(true);
    if (this.glints) this.glints.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'current-net-sweep', text: 'School Haul - 6 nets in 150 seconds' });
    this.game.hud.toast('SCHOOL HAUL', 'Hold to haul only while the school glints inside the net');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.runG.visible = false;
    this.startRing.setVisible(true);
    if (this.glints) this.glints.visible = false;
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private haul() {
    if (!this.running || this.haulCd > 0) return;
    this.haulCd = 2;
    if (this.inside()) {
      this.nets++;
      this.game.hud.toast('FULL NET', `${this.nets}/${NEED}`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      this.schoolX = SPAWN_X; this.wasInside = false;
      if (this.nets >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'current net sweep' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'current-net-sweep' });
        this.game.hud.toast('SWEEP COMPLETE', `+${PAY.gig} dollars`);
        if (this.nets > this.best) { this.best = this.nets; try { localStorage.setItem('havocbay-current-net-sweep', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
        this.stop();
      }
    } else {
      this.left = Math.max(1, this.left - 10);
      this.game.hud.toast('EARLY HAUL', 'School scattered - 10 seconds lost');
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.5);
      this.schoolX = SPAWN_X; this.wasInside = false;
    }
  }

  private sound(path: string, vol: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private updateCurrent() {
    let wx = 2.1;
    const w = (this.game as any).weather;
    if (w && w.wind && typeof w.wind.x === 'number') wx += w.wind.x * 0.3;
    this.speed = Math.max(1.6, Math.min(3.2, wx + Math.sin(this.game.time * 0.05) * 0.2));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; if (this.running) this.setHud(''); return; }
    this.group.visible = true;
    if (this.running) this.game.frameBlips.push(this.blip);
    this.offer();
    if (!this.running) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.left -= d;
    this.haulCd = Math.max(0, this.haulCd - d);
    this.curAcc += d;
    if (this.curAcc >= 1) { this.curAcc = 0; this.updateCurrent(); }
    this.schoolX += this.speed * d;
    const inNow = this.inside();
    if (inNow && !this.wasInside) this.game.hud.toast('SCHOOL IN THE NET', 'Hold to haul now');
    this.wasInside = inNow;
    if (this.schoolX > EXIT_X) {
      this.left = Math.max(1, this.left - 10);
      this.game.hud.toast('SCHOOL LOST', 'It drifted past the net - 10 seconds lost');
      this.schoolX = SPAWN_X; this.wasInside = false;
    }
    if (this.glints) this.glints.position.set(this.schoolX, this.waterY + 0.5 + Math.sin(this.game.time * 2.1) * 0.08, this.schoolZ());
    this.boat.position.y = this.waterY + Math.sin(this.game.time * 1.2) * 0.08;
    this.boat.rotation.z = Math.sin(this.game.time * 0.9 + 1) * 0.02;
    this.glintMat.emissiveIntensity = inNow ? 2.4 + Math.sin(this.game.time * 6) * 0.5 : 1.1 + Math.sin(this.game.time * 3) * 0.25;
    this.netRing.setColor(inNow ? 0x35e0ff : 0xffd23f);
    const dist = inNow ? 0 : Math.max(0, Math.abs(this.schoolX - NET_X) - NET_HW);
    this.setHud(`NETS ${this.nets}/${NEED}  ${Math.ceil(this.left)}s  ${inNow ? 'SCHOOL IN NET - HAUL NOW!' : `school ${Math.round(dist)}m away`}`);
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP', `${this.nets}/${NEED} nets landed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'current-net-sweep' });
      this.stop();
    }
  }

  private offer() {
    const p = this.game.player; if (!p || this.game.dead || p.vehicle) return;
    const near = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 100;
    if (!near) return;
    if (this.running) {
      if (this.haulCd <= 0) (this.game as any).interact?.offer({
        id: 'current-net-sweep-haul', x: CX, y: 1, z: CZ, r: 10, priority: 5, hold: 1,
        label: this.inside() ? 'HAUL NOW - school in the net!' : 'Hold to haul (early haul: -10s)',
        act: () => this.haul(),
      });
      (this.game as any).interact?.offer({ id: 'current-net-sweep-stop', x: CX, y: 1, z: CZ, r: 10, priority: 2, label: 'Call it a day', act: () => this.stop() });
      return;
    }
    (this.game as any).interact?.offer({
      id: 'current-net-sweep', x: CX, y: 1, z: CZ, r: 10, priority: 3,
      label: `School Haul - ${PAY.petty} dollars, ${NEED} nets pay ${PAY.gig} dollars`,
      act: () => this.start(),
    });
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, nets: this.nets, need: NEED,
      inside: this.inside(), schoolX: Number(this.schoolX.toFixed(1)), timeLeft: Math.max(0, Math.ceil(this.left)),
      speed: Number(this.speed.toFixed(2)), best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.startRing?.remove();
    this.netRing?.remove();
    for (const g of this.myGeos) g.dispose();
    this.glintMat.dispose();
    this.hud?.remove();
    delete (this.game as any).currentNetSweep;
  }
}
