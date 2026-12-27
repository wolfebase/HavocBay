import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Magnet Wreck Heist (1065, 650) - the magnet never lets go.
 * In a boat, drop the magnet on a wreck and drag it home against the current.
 * The cable sags with the current and snaps if it over-stretches (+10 heat).
 * Lifting the magnet dumps the wreck (-10 s) but clears the heat, so you
 * carry it home hot or dump it cold. Deliver 3 wrecks in 5 minutes: PAY.big.
 */
const CX = 1065, CZ = 650;
const NEAR = 320;
const OPEN_H = 18, CLOSE_H = 23;
const RUN_S = 300, NEED = 3;
const HOOK_R = 13, DELIVER_R = 12, SNAP_LEN = 30, DROP_COST = 10;

const _m = new THREE.Matrix4();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Wreck { x: number; z: number; hx: number; hz: number; vx: number; vz: number; y: number; phase: number; state: 'free' | 'hooked' | 'done'; mesh: THREE.Group; }

export class MagnetWreckHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private dockX = CX;
  private dockY = -0.6;
  private shoreX = CX - 12;
  private shoreY = 0;
  private seaDir = 1;
  private wrecks: Wreck[] = [];
  private cable: THREE.Line | null = null;
  private cableGeo: THREE.BufferGeometry | null = null;
  private dockRing!: InstHandle;
  private wreckRing!: InstHandle;
  private magnetOrb!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private delivered = 0;
  private hooked = -1;
  private cableAcc = 0;
  private heatAcc = 0;
  private tension = 0;

  constructor(private game: Game) {
    (game as any).magnetWreckHeist = this;
    this.group.name = 'magnet-wreck-heist';
    this.game.gfx.scene.add(this.group);
    this.sampleShore();
    this.buildDock();
    this.buildWrecks();
    this.buildCable();
    try {
      if (this.game.hud) {
        this.hud = document.createElement('div');
        this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb35a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
        this.game.hud.region('bc').appendChild(this.hud);
      }
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down'); });
  }

  private groundYAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private waterYAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* heat is a bonus, not a gate */ }
  }
  private toast(big: string, small: string) { try { this.game.hud?.toast(big, small); } catch { /* hud optional */ } }
  private blipSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player?.position }); } catch { /* audio optional */ }
  }

  private sampleShore() {
    // Nearest dry ground east or west of the anchor; the dock runs 12 m into the water from it.
    let bestD = 1e9, bestX = CX - 12, bestDir = -1;
    for (const dir of [1, -1]) {
      for (let d = 4; d <= 120; d += 2) {
        const x = CX + dir * d;
        if (!this.isWater(x, CZ) && this.groundYAt(x, CZ) > this.waterYAt(x, CZ) + 0.3) {
          if (d < bestD) { bestD = d; bestX = x; bestDir = dir; }
          break;
        }
      }
    }
    this.shoreX = bestX; this.seaDir = bestDir;
    this.dockX = this.shoreX + this.seaDir * 12;
    this.shoreY = this.groundYAt(this.shoreX, CZ);
    this.dockY = this.waterYAt(this.dockX, CZ);
  }

  private buildDock() {
    const gy = this.shoreY, wy = this.dockY;
    // Shore dressing: gantry, crates, neon, floodlight, lamp, barrels.
    props.add(this.group, 'gantry', { x: this.shoreX - this.seaDir * 1.5, y: gy, z: CZ, rotY: this.seaDir > 0 ? Math.PI / 2 : -Math.PI / 2, text: 'MAGNET\nHEIST', color: 0xff8c2a });
    props.add(this.group, 'neon', { x: this.shoreX - this.seaDir * 2.2, y: gy + 3.1, z: CZ + 3.4, rotY: this.seaDir > 0 ? Math.PI / 2 : -Math.PI / 2, text: 'MAGNET', color: 0xff8c2a });
    props.add(this.group, 'crates', { x: this.shoreX - this.seaDir * 3, y: gy, z: CZ - 4, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: this.shoreX - this.seaDir * 2.4, y: gy, z: CZ + 6.4, rotY: 0.2, color: 0xc8432a });
    props.add(this.group, 'floodlight', { x: this.shoreX - this.seaDir * 4, y: gy, z: CZ + 1, rotY: this.seaDir > 0 ? Math.PI / 2 : -Math.PI / 2, color: 0xf0b01c });
    props.add(this.group, 'lamp', { x: this.shoreX - this.seaDir * 1.2, y: gy, z: CZ - 6, rotY: -0.4, color: 0xffd98a });
    // Dock deck: merged planks + posts from shore out to the waterline.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const g = new THREE.BoxGeometry(2.1, 0.22, 1.7).toNonIndexed();
      g.translate(this.shoreX + this.seaDir * (2 + i * 1.85), wy + 1.05, CZ);
      parts.push(g);
    }
    for (let i = 0; i < 4; i++) {
      for (const s of [-1, 1]) {
        const p = new THREE.CylinderGeometry(0.14, 0.14, 2.6, 6).toNonIndexed();
        p.translate(this.shoreX + this.seaDir * (1.5 + i * 3.4), wy + 0.2, CZ + s * 0.85);
        parts.push(p);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const deck = new THREE.Mesh(geo, mats.std({ color: 0x7a5a36, roughness: 0.85 }));
      deck.castShadow = false; deck.receiveShadow = true;
      deck.matrixAutoUpdate = false; deck.updateMatrix();
      this.group.add(deck);
    }
    // Magnet gantry over the dock end: posts, crossbar, hanging magnet puck.
    const gp: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const post = new THREE.BoxGeometry(0.35, 5.2, 0.35).toNonIndexed();
      post.translate(this.dockX, wy + 1.1 + 2.6, CZ + s * 2.2);
      gp.push(post);
    }
    const bar = new THREE.BoxGeometry(0.35, 0.35, 5.1).toNonIndexed();
    bar.translate(this.dockX, wy + 6.2, CZ);
    gp.push(bar);
    const puck = new THREE.CylinderGeometry(0.85, 1.05, 0.45, 12).toNonIndexed();
    puck.translate(this.dockX, wy + 5.2, CZ);
    gp.push(puck);
    const ggeo = mergeGeometries(gp, false);
    gp.forEach((g) => g.dispose());
    if (ggeo) {
      this.geos.push(ggeo);
      const gantry = new THREE.Mesh(ggeo, mats.std({ color: 0x3a4a55, roughness: 0.5, metalness: 0.6 }));
      gantry.castShadow = false;
      this.group.add(gantry);
    }
    const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.12, 12), mats.basic({ color: 0xff8c2a }));
    this.geos.push(glow.geometry as THREE.BufferGeometry);
    glow.position.set(this.dockX, wy + 5.0, CZ);
    glow.castShadow = false;
    this.group.add(glow);
    // Moored deco boat on the water so the show spot always has a boat.
    const deco = this.makeBoatMesh(this.dockX + this.seaDir * 9, CZ + 6, wy + 0.15, 0x2f6f8f);
    this.group.add(deco);
    this.dockRing = inst.add('ring', { x: this.dockX, y: wy + 0.15, z: CZ, scale: 6, color: 0xff8c2a, owner: this.group });
    this.wreckRing = inst.add('ring', { x: this.dockX, y: wy + 0.15, z: CZ, scale: 5, color: 0xffd23f, owner: this.group, visible: false });
    this.magnetOrb = inst.add('orb', { x: this.dockX, y: wy + 1.5, z: CZ, scale: 0.45, color: 0xff8c2a, owner: this.group, visible: false });
  }

  private makeBoatMesh(x: number, z: number, y: number, color: number): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(4.6, 0.8, 1.9).toNonIndexed(); hull.translate(0, 0.35, 0); parts.push(hull);
    const bow = new THREE.ConeGeometry(0.95, 1.6, 4).toNonIndexed(); bow.rotateX(Math.PI / 2); bow.rotateZ(Math.PI / 4); bow.translate(3.0, 0.35, 0); parts.push(bow);
    const cabin = new THREE.BoxGeometry(1.7, 0.9, 1.4).toNonIndexed(); cabin.translate(-0.6, 1.2, 0); parts.push(cabin);
    const mast = new THREE.CylinderGeometry(0.07, 0.07, 3.4, 6).toNonIndexed(); mast.translate(-0.6, 2.9, 0); parts.push(mast);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    g.name = 'magnet-deco-boat';
    g.position.set(x, y, z);
    g.rotation.y = Math.PI / 2;
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    return g;
  }

  private buildWrecks() {
    const rnd = mulberry(2074);
    const spots: { x: number; z: number }[] = [];
    for (let tries = 0; tries < 300 && spots.length < NEED; tries++) {
      const x = this.dockX + this.seaDir * (35 + rnd() * 95) + (rnd() - 0.5) * 30;
      const z = CZ + (rnd() - 0.5) * 150;
      if (!this.isWater(x, z)) continue;
      if (spots.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 35 * 35)) continue;
      spots.push({ x, z });
    }
    while (spots.length < NEED) spots.push({ x: this.dockX + this.seaDir * (55 + spots.length * 18), z: CZ + (spots.length - 1) * 28 });
    const rust = [0x8a4a2a, 0x5a6a5a, 0x7a5a2a];
    spots.forEach((s, i) => {
      const parts: THREE.BufferGeometry[] = [];
      const hull = new THREE.BoxGeometry(5.2, 0.7, 2.2).toNonIndexed(); hull.translate(0, 0.3, 0); parts.push(hull);
      const bow = new THREE.ConeGeometry(1.1, 1.8, 4).toNonIndexed(); bow.rotateX(Math.PI / 2); bow.rotateZ(Math.PI / 4); bow.translate(3.2, 0.3, 0); parts.push(bow);
      const cabin = new THREE.BoxGeometry(1.8, 1.1, 1.6).toNonIndexed(); cabin.translate(-0.7, 1.2, 0.1); parts.push(cabin);
      const mast = new THREE.CylinderGeometry(0.09, 0.09, 2.6, 6).toNonIndexed(); mast.translate(-0.7, 3, 0.1); mast.rotateZ(0.25); parts.push(mast);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      const g = new THREE.Group();
      g.name = `magnet-wreck-${i}`;
      if (geo) {
        this.geos.push(geo);
        const mesh = new THREE.Mesh(geo, mats.std({ color: rust[i], roughness: 0.9, metalness: 0.25 }));
        mesh.castShadow = false;
        mesh.rotation.z = 0.06 * (i % 2 ? 1 : -1);
        g.add(mesh);
      }
      const y = this.waterYAt(s.x, s.z);
      g.position.set(s.x, y + 0.15, s.z);
      g.rotation.y = i * 1.1;
      this.group.add(g);
      this.wrecks.push({ x: s.x, z: s.z, hx: s.x, hz: s.z, vx: 0, vz: 0, y, phase: i * 1.7, state: 'free', mesh: g });
    });
  }

  private buildCable() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    const line = new THREE.Line(geo, mats.basic({ color: 0xffd23f }));
    line.frustumCulled = false;
    line.visible = false;
    this.cableGeo = geo;
    this.cable = line;
    this.group.add(line);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  start() { this.startRun(); }
  stop() { this.endRun(false, 'Run called off'); }
  cancel() { this.stop(); }

  private startRun() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.toast('MAGNET HEIST CLOSED', `The dock works ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.timeLeft = RUN_S;
    this.delivered = 0;
    this.hooked = -1;
    this.heatAcc = 0;
    for (const w of this.wrecks) { w.x = w.hx; w.z = w.hz; w.vx = 0; w.vz = 0; w.state = 'free'; w.mesh.visible = true; }
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-wreck-heist', text: 'Deliver 3 wrecks to the dock' });
    this.toast('MAGNET WRECK HEIST', `Drag 3 wrecks home in 5 minutes - pays ${PAY.big} dollars`);
    this.blipSound();
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.hooked = -1;
    if (this.cable) this.cable.visible = false;
    this.wreckRing.setVisible(false);
    this.magnetOrb.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'magnet-wreck-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'magnet wreck heist' });
      this.toast('THREE WRECKS HOME', `+${PAY.big} dollars - the magnet never lets go`);
    } else {
      this.toast('HEIST OVER', `${why} - ${this.delivered} of ${NEED} delivered`);
    }
  }

  private hook(i: number) {
    const w = this.wrecks[i];
    if (!w || w.state !== 'free') return;
    w.state = 'hooked';
    this.hooked = i;
    this.heatAcc = 0;
    this.toast('MAGNET ON', 'Drag it home - keep the cable short, or lift and dump it cold');
    this.blipSound();
  }

  private liftMagnet() {
    const w = this.hooked >= 0 ? this.wrecks[this.hooked] : null;
    if (!w) return;
    w.state = 'free';
    this.hooked = -1;
    this.timeLeft -= DROP_COST;
    this.addHeat(-500); // dumped cold: heat clears
    this.toast('DUMPED COLD', 'Wreck dropped - 10 s off, heat cleared');
    if (this.timeLeft <= 0) this.endRun(false, 'Time up');
  }

  private snap() {
    const w = this.hooked >= 0 ? this.wrecks[this.hooked] : null;
    if (!w) return;
    w.state = 'free';
    this.hooked = -1;
    this.addHeat(10);
    this.toast('CABLE SNAP', 'The wreck tore free - 10 heat');
  }

  private deliver() {
    const w = this.hooked >= 0 ? this.wrecks[this.hooked] : null;
    if (!w) return;
    w.state = 'done';
    w.mesh.visible = false;
    this.hooked = -1;
    this.delivered++;
    this.blipSound();
    if (this.delivered >= NEED) { this.endRun(true, ''); return; }
    this.toast(`WRECK DELIVERED ${this.delivered}/${NEED}`, 'One more - mind the current');
  }

  private boat(): { position: THREE.Vector3; yaw: number; speed: number } | null {
    try {
      const b = (this.game as any).boats?.active;
      if (b && b.position) return b;
      const f = (this.game as any).flying;
      if (f && f.position) return f;
    } catch { /* no boat yet */ }
    return null;
  }

  private current(t: number): { x: number; z: number } {
    const s = 0.7 + Math.sin(t * 0.11) * 0.45;
    return { x: this.seaDir * s * 0.55, z: Math.cos(t * 0.07) * s * 0.55 };
  }

  private updateWrecks(dt: number) {
    const t = this.game.time;
    const cur = this.current(t);
    const boat = this.active && this.hooked >= 0 ? this.boat() : null;
    for (let i = 0; i < this.wrecks.length; i++) {
      const w = this.wrecks[i];
      if (w.state === 'done') continue;
      if (w.state === 'hooked' && boat) {
        const tx = boat.position.x - Math.sin(boat.yaw) * 4.5;
        const tz = boat.position.z - Math.cos(boat.yaw) * 4.5;
        let vx = (tx - w.x) * 0.7 + cur.x * 0.6;
        let vz = (tz - w.z) * 0.7 + cur.z * 0.6;
        const sp = Math.hypot(vx, vz);
        if (sp > 4.5) { vx *= 4.5 / sp; vz *= 4.5 / sp; }
        w.vx = vx; w.vz = vz;
      } else {
        w.vx = cur.x; w.vz = cur.z;
      }
      w.x += w.vx * dt;
      w.z += w.vz * dt;
      w.mesh.position.set(w.x, w.y + 0.15 + Math.sin(t * 1.2 + w.phase) * 0.07, w.z);
      w.mesh.rotation.z = Math.sin(t * 0.9 + w.phase) * 0.02;
    }
  }

  private updateCable(boat: { position: THREE.Vector3; yaw: number }) {
    const w = this.hooked >= 0 ? this.wrecks[this.hooked] : null;
    const line = this.cable;
    if (!line || !w) { if (line) line.visible = false; return; }
    line.visible = true;
    const ax = boat.position.x - Math.sin(boat.yaw) * 4.5;
    const az = boat.position.z - Math.cos(boat.yaw) * 4.5;
    const ay = boat.position.y + 1.2;
    const bx = w.x, bz = w.z, by = w.y + 1.0;
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    const px = -dz / Math.max(1, len), pz = dx / Math.max(1, len);
    const bend = Math.min(3.5, len * 0.12) * Math.sin(this.game.time * 0.8);
    const pos = this.cableGeo!.getAttribute('position') as THREE.BufferAttribute;
    for (let k = 0; k < 9; k++) {
      const f = k / 8;
      pos.setXYZ(k, ax + dx * f + px * bend * Math.sin(f * Math.PI), ay + (by - ay) * f - Math.sin(f * Math.PI) * len * 0.07, az + dz * f + pz * bend * Math.sin(f * Math.PI));
    }
    pos.needsUpdate = true;
    this.tension = len;
  }

  update(dt: number) {
    if (this.disposed || !this.game.player) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); if (this.cable) this.cable.visible = false; return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const boat = this.boat();
    const inBoat = !!boat;
    const boatX = inBoat ? boat!.position.x : p.x;
    const boatZ = inBoat ? boat!.position.z : p.z;
    // One blip: hooked -> dock, active -> nearest free wreck, idle -> dock.
    let tx = this.dockX, tz = CZ;
    if (this.active && this.hooked < 0) {
      let bd = 1e18;
      for (const w of this.wrecks) {
        if (w.state !== 'free') continue;
        const dd = (w.x - boatX) ** 2 + (w.z - boatZ) ** 2;
        if (dd < bd) { bd = dd; tx = w.x; tz = w.z; }
      }
    }
    this.blip.x = tx; this.blip.z = tz;
    this.blip.color = this.active ? '#ffd23f' : '#ff8c2a';
    this.game.frameBlips.push(this.blip);

    // Single dynamic offer (R4): start / hook / deliver / lift.
    if (!this.active) {
      if ((p.x - this.dockX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'magnet-wreck-start', x: this.dockX, y: this.dockY + 2, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: this.open() ? `Start magnet heist - 3 wrecks, ${PAY.big} dollars` : 'Magnet heist - closed',
          act: () => this.startRun(),
        });
      }
    } else if (this.hooked >= 0) {
      const nearDock = (boatX - this.dockX) ** 2 + (boatZ - CZ) ** 2 < DELIVER_R * DELIVER_R;
      (this.game as any).interact?.offer({
        id: 'magnet-wreck-run', x: boatX, y: boat ? boat.position.y + 1 : p.y + 1, z: boatZ, r: 5, priority: 4, vehicleOk: true,
        label: nearDock ? 'Drop wreck at the dock' : 'Lift magnet - dump it cold',
        act: () => { if (nearDock) this.deliver(); else this.liftMagnet(); },
      });
    } else if (inBoat) {
      for (let i = 0; i < this.wrecks.length; i++) {
        const w = this.wrecks[i];
        if (w.state !== 'free') continue;
        if ((boatX - w.x) ** 2 + (boatZ - w.z) ** 2 < HOOK_R * HOOK_R) {
          (this.game as any).interact?.offer({
            id: 'magnet-wreck-run', x: w.x, y: w.y + 1, z: w.z, r: HOOK_R, priority: 4, vehicleOk: true,
            label: 'Drop the magnet on the wreck',
            act: () => this.hook(i),
          });
          break;
        }
      }
    }

    this.updateWrecks(d);
    // Cable snap check: 10 Hz, only while in the boat and hooked.
    if (this.active && this.hooked >= 0) {
      if (inBoat) {
        this.cableAcc += d;
        if (this.cableAcc >= 0.1) {
          this.cableAcc = 0;
          const w = this.wrecks[this.hooked];
          if (Math.hypot(boatX - w.x, boatZ - w.z) > SNAP_LEN) this.snap();
          else if (boat && Math.abs(boat.speed) > 11 && Math.hypot(boatX - w.x, boatZ - w.z) > SNAP_LEN - 6) this.snap();
        }
        // Dragging hot: heat creeps up while the magnet holds.
        this.heatAcc += d;
        if (this.heatAcc >= 4) { this.heatAcc = 0; this.addHeat(2); }
      } else {
        for (const w of this.wrecks) if (w.state === 'hooked') w.state = 'free';
        this.hooked = -1;
        if (this.cable) this.cable.visible = false;
        this.wreckRing.setVisible(false);
        this.magnetOrb.setVisible(false);
      }
      if (this.hooked >= 0 && boat) {
        this.updateCable(boat);
        const w = this.wrecks[this.hooked];
        this.wreckRing.set(w.x, w.y + 0.15, w.z, 5);
        this.wreckRing.setVisible(true);
        this.magnetOrb.set(boat.position.x - Math.sin(boat.yaw) * 4.5, boat.position.y + 0.6, boat.position.z - Math.cos(boat.yaw) * 4.5);
        this.magnetOrb.setVisible(true);
      } else {
        if (this.cable) this.cable.visible = false;
        this.wreckRing.setVisible(false);
        this.magnetOrb.setVisible(false);
      }
    } else {
      if (this.cable) this.cable.visible = false;
      this.wreckRing.setVisible(false);
      this.magnetOrb.setVisible(false);
      // Idle / free wreck ring pulse on the dock.
      this.dockRing.set(this.dockX, this.dockY + 0.15, CZ, 6 + Math.sin(this.game.time * 2) * 0.6);
    }

    if (!this.active) {
      const nearDock = (p.x - this.dockX) ** 2 + (p.z - CZ) ** 2 < 1600;
      this.setHud(nearDock ? (this.open() ? 'MAGNET HEIST - drag 3 wrecks home, 5 minutes' : `Magnet heist - opens ${OPEN_H}:00`) : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time up'); return; }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    const state = this.hooked >= 0 ? `cable ${Math.round(this.tension)}m` : 'find a wreck';
    this.setHud(`MAGNET ${this.delivered}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${state}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      delivered: this.delivered,
      hooked: this.hooked,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      dockX: this.dockX, dockZ: CZ, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.dockRing?.remove();
    this.wreckRing?.remove();
    this.magnetOrb?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.cableGeo) this.cableGeo.dispose();
    delete (this.game as any).magnetWreckHeist;
  }
}
