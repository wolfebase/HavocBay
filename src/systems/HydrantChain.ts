import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

/**
 * S1338 - Hydrant Chain: crack a hydrant, steer the jet by walking around it, and let cones, barrels and
 * planters slam into each other. A prop knocked by another prop bumps the combo (decays after 4 s of no
 * chain hit); knocked props pay PAY.petty x combo into a pot. Close the hydrant early to bank it - heat
 * climbs every 20 s of spraying, and a chain of 10+ pays a PAY.gig bonus. Max 3 minutes per opening.
 */
const HX = -41, HZ = 175; // hydrant on the sidewalk, 11 m north of the z=164 road
const NEAR = 260;
const MAX_S = 180, HEAT_EVERY = 20, DECAY_S = 4, JET_RANGE = 24, JET_W = 3.6;
const N_CONE = 20, N_BARREL = 20, POINTS = 240;

interface Prop {
  kind: 0 | 1; // 0 cone, 1 barrel/planter
  hx: number; hz: number; // home
  x: number; z: number; vx: number; vz: number;
  yaw: number; spin: number; tilt: number; drawnTilt: number;
  knocked: boolean; settle: number; moving: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function seeded(i: number): number {
  const n = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return n - Math.floor(n);
}

export class HydrantChain implements System {
  static anchor = { x: HX, z: HZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private cones!: InstBatch;
  private barrels!: InstBatch;
  private props: Prop[] = [];
  private ring: ReturnType<typeof inst.add> | null = null;
  private jetMat: THREE.PointsMaterial | null = null;
  private jetGeo: THREE.BufferGeometry | null = null;
  private jet: THREE.Points | null = null;
  private px = new Float32Array(POINTS);
  private py = new Float32Array(POINTS);
  private pz = new Float32Array(POINTS);
  private pvx = new Float32Array(POINTS);
  private pvy = new Float32Array(POINTS);
  private pvz = new Float32Array(POINTS);
  private plife = new Float32Array(POINTS);
  private pidx = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HX, z: HZ, color: '#38b6ff', size: 9 };
  private active = false;
  private elapsed = 0;
  private heatAcc = 0;
  private pot = 0;
  private combo = 0;
  private maxChain = 0;
  private decayT = 0;
  private knockedCount = 0;
  private jetYaw = Math.PI / 2;
  private jetOn = false;
  private secAcc = 0;
  private shown = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).hydrantChain = this;
    this.group.name = 'hydrant-chain';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-hydrant-best')) || 0; } catch { /* first run */ }
    this.buildHydrant();
    this.buildProps();
    this.buildJet();
    this.ring = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.2, color: 0x38b6ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildHydrant() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
      const g = geo.toNonIndexed(); g.rotateY(ry); g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.CylinderGeometry(0.28, 0.34, 0.75, 10), HX, 0.38, HZ);
    add(new THREE.CylinderGeometry(0.42, 0.42, 0.16, 10), HX, 0.82, HZ);
    add(new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8), HX + 0.32, 0.55, HZ, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8), HX - 0.32, 0.55, HZ, Math.PI / 2);
    add(new THREE.SphereGeometry(0.16, 8, 6), HX, 0.98, HZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8262c, roughness: 0.45, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // wet patch under the hydrant
    const puddle = new THREE.Mesh(new THREE.CircleGeometry(2.6, 20).rotateX(-Math.PI / 2), mats.basic({ color: 0x2b6ea8, transparent: true, opacity: 0.45 }));
    puddle.position.set(HX, 0.03, HZ);
    this.group.add(puddle);
    this.group.userData.puddle = puddle;
  }

  private buildProps() {
    // Three arcs of props fanning out from the hydrant, alternating cones and barrels/planters.
    const homes: { x: number; z: number; kind: 0 | 1 }[] = [];
    const rings: [number, number][] = [[8, 12], [13, 12], [18, 8]];
    for (const [dist, count] of rings) {
      for (let i = 0; i < count; i++) {
        const a = (i / Math.max(1, count - 1)) * Math.PI + (seeded(homes.length) - 0.5) * 0.14; // north half only: props stay off the z=164 road
        homes.push({ x: HX + Math.cos(a) * dist, z: HZ + Math.sin(a) * dist, kind: (homes.length % 2 === 0 ? 0 : 1) as 0 | 1 });
      }
    }
    while (homes.length < N_CONE + N_BARREL) {
      const a = seeded(homes.length * 7.3) * Math.PI; // north half only
      homes.push({ x: HX + Math.cos(a) * 11, z: HZ + Math.sin(a) * 11, kind: homes.length % 2 === 0 ? 0 : 1 });
    }
    for (const h of homes) {
      this.props.push({ kind: h.kind, hx: h.x, hz: h.z, x: h.x, z: h.z, vx: 0, vz: 0, yaw: seeded(homes.length) * Math.PI, spin: 0, tilt: 0, drawnTilt: 0, knocked: false, settle: 0, moving: false });
    }
    this.cones = inst.batch(prop('coneUnit'), N_CONE, { owner: this.group, color: new THREE.Color(0xff6a2a) });
    this.barrels = inst.batch('box', N_BARREL, { owner: this.group, color: new THREE.Color(0x3f8f46) });
    this.layoutProps();
    this.cones.visible = false; // knockable props only exist while a run is open
    this.barrels.visible = false;
  }

  private buildJet() {
    this.jetGeo = new THREE.BufferGeometry();
    this.jetGeo.setAttribute('position', new THREE.BufferAttribute(this.px.length ? new Float32Array(3 * POINTS) : new Float32Array(3 * POINTS), 3));
    this.jetMat = new THREE.PointsMaterial({ color: 0x9fd8ff, size: 0.32, transparent: true, opacity: 0.85, depthWrite: false });
    this.jet = new THREE.Points(this.jetGeo, this.jetMat);
    this.jet.frustumCulled = false;
    this.jet.visible = false;
    this.group.add(this.jet);
    for (let i = 0; i < POINTS; i++) { this.plife[i] = 0; this.py[i] = -10; }
  }

  private layoutProps() {
    let ci = 0, bi = 0;
    for (const p of this.props) {
      if (p.kind === 0) { _e.set(0, p.yaw, 0); _q.setFromEuler(_e); _p.set(p.x, 0, p.z); _s.set(0.34, 0.95, 0.34); _m.compose(_p, _q, _s); this.cones.setMatrixAt(ci++, _m); }
      else { _e.set(0, p.yaw, 0); _q.setFromEuler(_e); _p.set(p.x, 0.44, p.z); _s.set(0.55, 0.88, 0.55); _m.compose(_p, _q, _s); this.barrels.setMatrixAt(bi++, _m); }
    }
    this.cones.count = ci; this.barrels.count = bi;
  }

  private rainBoost(): number {
    const w = (this.game as any).weather;
    const r = typeof w?.cur?.rain === 'number' ? w.cur.rain : 0;
    return r > 0.3 ? 1.25 : 1;
  }

  start() { this.openHydrant(); }

  private openHydrant() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.elapsed = 0; this.heatAcc = 0; this.pot = 0; this.combo = 0; this.maxChain = 0;
    this.decayT = 0; this.knockedCount = 0;
    for (const p of this.props) { p.x = p.hx; p.z = p.hz; p.vx = 0; p.vz = 0; p.yaw = seeded(p.hx * 3 + p.hz) * Math.PI; p.tilt = 0; p.knocked = false; p.moving = false; }
    this.layoutProps();
    this.cones.visible = true; this.barrels.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'hydrant-chain', text: 'Hydrant open - chase the cascade, then bank it' });
    this.game.hud.toast('HYDRANT CRACKED', 'Walk around it to steer the jet - knock props into each other');
  }

  stop() { this.closeHydrant(true); }

  private closeHydrant(manual: boolean) {
    if (!this.active) return;
    this.active = false;
    this.jetOn = false;
    if (this.jet) this.jet.visible = false;
    this.cones.visible = false; this.barrels.visible = false;
    if (this.pot > 0) {
      let total = Math.round(this.pot);
      if (this.maxChain >= 10) { total += PAY.gig; this.game.hud.toast('JACKPOT CHAIN!', `${this.maxChain} in a row - +${PAY.gig} dollars bonus`); }
      this.game.bus.emit('cash', { amount: total, reason: 'hydrant chain' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hydrant-chain', text: `Banked ${total} dollars` });
      this.game.hud.toast('POT BANKED', `+${total} dollars (${this.knockedCount} props, best chain ${this.maxChain})`);
      if (total > this.best) { this.best = total; try { localStorage.setItem('havocbay-hydrant-best', String(total)); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hydrant-chain', text: 'Hydrant shut - nothing banked' });
      this.game.hud.toast('HYDRANT SHUT', manual ? 'Nothing in the pot' : 'Time ran out - nothing banked');
    }
    this.pot = 0; this.combo = 0;
  }

  busy(): boolean { return this.active; }

  private knock(p: Prop, byProp: boolean) {
    if (p.knocked) return;
    p.knocked = true;
    this.knockedCount++;
    if (byProp) {
      this.combo = Math.min(12, this.combo + 1);
      this.maxChain = Math.max(this.maxChain, this.combo);
      this.decayT = DECAY_S;
    }
    const mult = 1 + this.combo;
    const pay = PAY.petty * mult;
    this.pot += pay;
    if (this.knockedCount % 5 === 0 || byProp) this.game.hud.toast(byProp ? `CHAIN x${this.combo + 1}` : 'PROP KNOCKED', `+${pay} dollars into the pot (x${mult})`);
  }

  private spawnJet() {
    const dirX = Math.sin(this.jetYaw), dirZ = Math.cos(this.jetYaw);
    for (let n = 0; n < 3; n++) {
      const i = this.pidx; this.pidx = (this.pidx + 1) % POINTS;
      this.px[i] = HX + dirX * 1.1; this.py[i] = 0.9; this.pz[i] = HZ + dirZ * 1.1;
      const spread = (seeded(this.pidx * 13 + this.elapsed * 7) - 0.5) * 0.55;
      const spd = 14 + seeded(i * 3.1) * 8;
      this.pvx[i] = dirX * spd + Math.cos(this.jetYaw + Math.PI / 2) * spread * 4;
      this.pvy[i] = 2.2 + seeded(i * 7.7) * 2.4;
      this.pvz[i] = dirZ * spd + Math.sin(this.jetYaw + Math.PI / 2) * spread * 4;
      this.plife[i] = 0.9 + seeded(i * 5.3) * 0.4;
    }
  }

  private stepProps(dt: number) {
    const boost = this.rainBoost();
    const player = this.game.player.position;
    // Jet aims hydrant -> player when the player is nearby, else holds the last angle.
    const pdx = player.x - HX, pdz = player.z - HZ;
    if (pdx * pdx + pdz * pdz < 40 * 40 && pdx * pdx + pdz * pdz > 1) this.jetYaw = Math.atan2(pdx, pdz);
    const dirX = Math.sin(this.jetYaw), dirZ = Math.cos(this.jetYaw);
    const jetLive = this.active && !this.game.player.vehicle && !this.game.dead;
    this.jetOn = jetLive;
    if (this.jet) this.jet.visible = jetLive;
    for (const p of this.props) {
      if (jetLive) {
        const rx = p.x - HX, rz = p.z - HZ;
        const along = rx * dirX + rz * dirZ;
        const perp = Math.abs(rx * dirZ - rz * dirX);
        if (along > 1 && along < JET_RANGE && perp < JET_W) {
          const strength = (1 - along / (JET_RANGE + 6)) * 16 * boost;
          p.vx += dirX * strength * dt * 3.2; p.vz += dirZ * strength * dt * 3.2;
        }
      }
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.vx *= Math.max(0, 1 - 2.2 * dt); p.vz *= Math.max(0, 1 - 2.2 * dt);
      const speed = Math.hypot(p.vx, p.vz);
      p.moving = speed > 0.35;
      if (p.moving) { p.yaw += p.spin * dt; p.spin *= Math.max(0, 1 - 1.5 * dt); p.tilt = Math.min(0.7, p.tilt + dt * 1.4); }
      else {
        p.settle += dt;
        if (p.settle > 0.6 && p.knocked) { p.knocked = false; p.settle = 0; }
        p.tilt = Math.max(0, p.tilt - dt * 0.6);
      }
      if (speed > 1.6 && !p.knocked) this.knock(p, false);
    }
    // Prop vs prop: transfer speed, the slower one counts as chain-knocked.
    for (let i = 0; i < this.props.length; i++) {
      const a = this.props[i];
      for (let j = i + 1; j < this.props.length; j++) {
        const b = this.props[j];
        const dx = b.x - a.x, dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 1.1 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), nx = dx / d, nz = dz / d;
        const overlap = 1.05 - d;
        a.x -= nx * overlap * 0.5; a.z -= nz * overlap * 0.5;
        b.x += nx * overlap * 0.5; b.z += nz * overlap * 0.5;
        const rvx = b.vx - a.vx, rvz = b.vz - a.vz;
        const vn = rvx * nx + rvz * nz;
        if (vn >= 0) continue;
        const imp = -vn * 0.85;
        a.vx -= nx * imp * 0.6; a.vz -= nz * imp * 0.6;
        b.vx += nx * imp * 0.6; b.vz += nz * imp * 0.6;
        a.spin = (seeded(i * 11) - 0.5) * 3; b.spin = (seeded(j * 17) - 0.5) * 3;
        const bSpeed = Math.hypot(b.vx, b.vz);
        if (bSpeed > 1.6 && !b.knocked) this.knock(b, true);
        const aSpeed = Math.hypot(a.vx, a.vz);
        if (aSpeed > 1.6 && !a.knocked) this.knock(a, true);
      }
    }
    // Keep props in a loose street area around the hydrant.
    for (const p of this.props) {
      const dx = p.x - HX, dz = p.z - HZ, d = Math.hypot(dx, dz);
      if (d > 34) { p.x = HX + dx / d * 34; p.z = HZ + dz / d * 34; p.vx *= 0.3; p.vz *= 0.3; }
    }
    // Write instance matrices only for props that moved / tilted.
    let ci = 0, bi = 0;
    for (const p of this.props) {
      const idx = p.kind === 0 ? ci++ : bi++;
      if (!p.moving && p.tilt === p.drawnTilt) continue;
      p.drawnTilt = p.tilt;
      _e.set(p.moving ? p.tilt : p.tilt * 0.4, p.yaw, p.moving ? p.tilt * 0.6 : 0);
      _q.setFromEuler(_e);
      if (p.kind === 0) { _p.set(p.x, 0, p.z); _s.set(0.34, 0.95, 0.34); _m.compose(_p, _q, _s); this.cones.setMatrixAt(idx, _m); }
      else { _p.set(p.x, 0.44, p.z); _s.set(0.55, 0.88, 0.55); _m.compose(_p, _q, _s); this.barrels.setMatrixAt(idx, _m); }
    }
  }

  private stepJet(dt: number) {
    if (this.jetOn) this.spawnJet();
    const w = (this.game as any).weather;
    const wind = w?.wind as { x: number; z: number } | undefined;
    const pos = this.jetGeo!.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < POINTS; i++) {
      if (this.plife[i] <= 0) { arr[i * 3 + 1] = -10; continue; }
      this.plife[i] -= dt;
      this.pvy[i] -= 14 * dt;
      this.pvx[i] += (wind?.x ?? 0) * 0.4 * dt; this.pvz[i] += (wind?.z ?? 0) * 0.4 * dt;
      this.px[i] += this.pvx[i] * dt; this.py[i] += this.pvy[i] * dt; this.pz[i] += this.pvz[i] * dt;
      if (this.py[i] < 0.05) this.py[i] = 0.05;
      arr[i * 3] = this.px[i]; arr[i * 3 + 1] = this.py[i]; arr[i * 3 + 2] = this.pz[i];
    }
    pos.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - HX) ** 2 + (cam.z - HZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.shown = near;
    if (this.ring) this.ring.setVisible(near);
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const pDist2 = (p.x - HX) ** 2 + (p.z - HZ) ** 2;
    if (pDist2 < 150 * 150) this.game.frameBlips.push(this.blip);
    if (onFoot && pDist2 < 16) {
      (this.game as any).interact?.offer({
        id: 'hydrant-chain', x: HX, y: 1, z: HZ, r: 4, priority: 3,
        label: this.active ? `Close hydrant - bank ${Math.round(this.pot)} dollars` : `Crack hydrant - knock props, chain x${1 + this.combo}`,
        act: () => (this.active ? this.closeHydrant(true) : this.openHydrant()),
      });
    }
    if (this.active) {
      this.elapsed += d;
      if (this.decayT > 0) { this.decayT -= d; if (this.decayT <= 0) this.combo = 0; }
      if (this.elapsed >= MAX_S) { this.closeHydrant(false); }
      this.secAcc += d;
      if (this.secAcc >= 1) {
        this.secAcc = 0;
        this.heatAcc += 1;
        if (this.heatAcc >= HEAT_EVERY) { this.heatAcc = 0; try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ } }
      }
      this.stepProps(d);
      this.stepJet(d);
      const left = Math.max(0, Math.ceil(MAX_S - this.elapsed));
      this.setHud(`HYDRANT ${left}s - POT ${Math.round(this.pot)} dollars - COMBO x${1 + this.combo} - BEST CHAIN ${this.maxChain}${this.elapsed >= 60 ? ' - COPS KNOW' : ''}`);
    } else {
      this.setHud(pDist2 < 400 ? `HYDRANT - crack it, chase the cascade${this.best ? ` - best bank ${this.best}` : ''}` : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, shown: this.shown, pot: Math.round(this.pot), combo: this.combo, maxChain: this.maxChain, knocked: this.knockedCount, elapsed: Math.round(this.elapsed), jetOn: this.jetOn, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.jet) this.jet.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.cones?.dispose(); this.barrels?.dispose();
    this.ring?.remove(); this.ring = null;
    this.jetGeo?.dispose(); this.jetGeo = null;
    if (this.jetMat) this.jetMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).hydrantChain;
  }
}
