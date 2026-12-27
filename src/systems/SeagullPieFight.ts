import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

const CX = -94, CZ = 94, NEAR = 300;
const FIGHT_S = 120, NEED_CLEAN = 6, PIE_R = 7, VIEW_R = 13, VIEW_HALF = 0.55;
const HOMES: ReadonlyArray<readonly [number, number]> = [
  [-96, 90], [-93, 90.5], [-97, 92], [-94.5, 92], [-96, 94.5], [-93.5, 94.5], [-96, 97], [-93.5, 97],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(tint(flat(geo), hex));
}
function gullBodyGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.26, 12, 10); body.scale(0.9, 0.85, 1.35); part(p, body, 0xf4f6f8, 0, 0.32, 0);
  const chest = new THREE.SphereGeometry(0.2, 10, 8); chest.scale(0.85, 0.9, 1); part(p, chest, 0xffffff, 0, 0.3, 0.14);
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(0.62, 0.04, 0.3); part(p, wing, 0xe8ecf0, s * 0.42, 0.42, -0.02);
    const tip = new THREE.BoxGeometry(0.2, 0.035, 0.26); part(p, tip, 0x3a4048, s * 0.78, 0.42, -0.02);
    const leg = new THREE.CylinderGeometry(0.015, 0.015, 0.12, 6); part(p, leg, 0xf2a83c, s * 0.08, 0.06, 0);
  }
  const tail = new THREE.BoxGeometry(0.16, 0.03, 0.22); part(p, tail, 0xdadfe5, 0, 0.34, -0.38);
  return mergeParts(p)!;
}
function gullHeadGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const head = new THREE.SphereGeometry(0.13, 10, 8); part(p, head, 0xffffff, 0, 0.52, 0.32);
  const beak = new THREE.ConeGeometry(0.045, 0.24, 8); part(p, beak, 0xf2a83c, 0, 0.5, 0.52, Math.PI / 2);
  for (const s of [-1, 1]) { const eye = new THREE.SphereGeometry(0.02, 6, 5); part(p, eye, 0x1a1a1a, s * 0.07, 0.55, 0.4); }
  return mergeParts(p)!;
}
function pieGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const crust = new THREE.CylinderGeometry(0.3, 0.26, 0.1, 18); part(p, crust, 0xc98a3f, 0, 0, 0);
  const cream = new THREE.SphereGeometry(0.27, 14, 10); cream.scale(1, 0.45, 1); part(p, cream, 0xfff6dd, 0, 0.06, 0);
  const cherry = new THREE.SphereGeometry(0.05, 8, 6); part(p, cherry, 0xd42424, 0.12, 0.18, 0.08);
  return mergeParts(p)!;
}

interface Gull { group: THREE.Group; head: THREE.Group; x: number; z: number; tx: number; tz: number; yaw: number; headYaw: number; phase: number; scanBase: number; splatted: boolean; }

export class SeagullPieFight implements System {
  static anchor = { x: CX, z: CZ, r: 25 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private gulls: Gull[] = [];
  private pie!: THREE.Mesh;
  private startRing!: InstHandle;
  private splats: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private active = false;
  private disposed = false;
  private clean = 0;
  private splatted = 0;
  private timeLeft = 0;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat!: THREE.MeshStandardMaterial;
  private lampMesh!: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).seagullPieFight = this;
    this.group.name = 'seagull-pie-fight';
    this.liveGroup.name = 'pie-live-kit';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildFront();
    this.buildLive();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < HOMES.length; i++) this.splats.push(inst.add('disc', { x: HOMES[i][0], y: 0.05, z: HOMES[i][1], scale: 0.9, color: 0xfff6dd, owner: this.group, visible: false }));
    const car = this.game.spawnVehicle('sedan', new THREE.Vector3(-88.7, 0.9, 90), Math.PI / 2, 0x1f7a44);
    car.input.handbrake = true;
    this.car = car;
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'pie-fight', name: 'PIE FIGHT', glyph: 'P', bg: '#1f7a44',
      rows: () => [
        { t: 'Shadow Pie Fight', s: this.active ? `Clean ${this.clean}/${NEED_CLEAN} - ${Math.ceil(this.timeLeft)}s left` : `Pie gulls from behind their gaze - ${NEED_CLEAN} clean pays ${PAY.job} dollars`, c: '#ffd23f' },
        { t: 'Start the Shadow Pie', s: `Each clean pie +${PAY.petty} dollars`, act: () => this.start() },
      ],
    });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    const GREEN = 0x1f7a44, DARK = 0x14532e, GOLD = 0xd9a41c, WOOD = 0x8f6d3d;
    part(p, new THREE.BoxGeometry(0.5, 3.2, 8), GREEN, -97.2, 1.6, CZ);
    part(p, new THREE.BoxGeometry(0.7, 0.4, 8.2), DARK, -97.2, 0.2, CZ);
    part(p, new THREE.BoxGeometry(0.56, 0.18, 8), GOLD, -97.2, 3.28, CZ);
    part(p, new THREE.BoxGeometry(0.56, 0.14, 8), GOLD, -97.2, 0.46, CZ);
    part(p, new THREE.BoxGeometry(0.56, 3.2, 0.18), GOLD, -97.2, 1.6, 90.6);
    part(p, new THREE.BoxGeometry(0.56, 3.2, 0.18), GOLD, -97.2, 1.6, 97.4);
    for (const [z, hex] of [[92, 0xfff6dd], [94, 0xd9a41c], [96, 0xfff6dd]] as const) {
      part(p, new THREE.CylinderGeometry(0.36, 0.36, 0.12, 16), hex, -96.88, 1.8, z, 0, 0, Math.PI / 2);
    }
    part(p, new THREE.BoxGeometry(1.4, 0.12, 3.4), WOOD, -95.3, 1.05, CZ);
    for (const sx of [-0.6, 0.6]) for (const sz of [-1.5, 1.5]) part(p, new THREE.BoxGeometry(0.12, 1.05, 0.12), DARK, -95.3 + sx, 0.52, CZ + sz);
    for (const sz of [-1.4, 1.4]) part(p, new THREE.BoxGeometry(0.12, 2.4, 0.12), DARK, -95.9, 1.2, CZ + sz);
    part(p, new THREE.BoxGeometry(0.12, 0.12, 3.2), GOLD, -95.9, 2.42, CZ);
    part(p, new THREE.BoxGeometry(0.12, 0.1, 3.2), GREEN, -95.9, 1.9, CZ);
    for (const sz of [-1, 0, 1]) part(p, new THREE.CylinderGeometry(0.16, 0.16, 0.08, 12), 0xfff6dd, -95.9, 1.68, CZ + sz, 0, 0, Math.PI / 2);
    const geo = mergeParts(p);
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
    mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.lampMat = mats.unique({ color: 0x554400, emissive: 0xffc933, emissiveIntensity: 1.2, roughness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.3, 0.3, 0.3);
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(-96.82, 2.9, CZ);
    this.group.add(this.lampMesh);
    props.add(this.group, 'neon', { x: -96.4, y: 3.6, z: CZ, rotY: Math.PI / 2, text: 'PIE', color: 0xffd23f });
  }

  private buildLive() {
    props.add(this.liveGroup, 'stall', { x: -93, z: 100, rotY: Math.PI / 2, text: 'PIE', color: 0x1f7a44 });
    props.add(this.liveGroup, 'lamp', { x: -97.5, z: 90 });
    props.add(this.liveGroup, 'floodlight', { x: -97.5, z: 98, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: -95, z: 92, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'sign', { x: -97, z: 102, rotY: Math.PI / 2, text: 'SHADOW PIE', color: 0xd9a41c });
    const bodyGeo = gullBodyGeometry();
    const headGeo = gullHeadGeometry();
    const pieGeo = pieGeometry();
    this.myGeos.push(bodyGeo, headGeo, pieGeo);
    const gullMat = mats.std({ vertexColors: true, roughness: 0.8, flatShading: true });
    for (let i = 0; i < HOMES.length; i++) {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, gullMat);
      body.frustumCulled = false;
      const head = new THREE.Group();
      const hm = new THREE.Mesh(headGeo, gullMat);
      hm.frustumCulled = false;
      head.add(hm);
      grp.add(body, head);
      this.liveGroup.add(grp);
      const [hx, hz] = HOMES[i];
      this.gulls.push({ group: grp, head, x: hx, z: hz, tx: hx, tz: hz, yaw: 0, headYaw: 0, phase: i * 1.37, scanBase: (i % 4) * 1.57 + 0.4, splatted: false });
    }
    this.pie = new THREE.Mesh(pieGeo, gullMat);
    this.pie.frustumCulled = false;
    this.liveGroup.add(this.pie);
    this.placePie();
  }

  private placePie() { this.pie.position.set(-95.3, 1.22, CZ); this.pie.rotation.set(0, 0.4, 0); }

  busy() { return this.active; }

  private start() {
    if (this.active || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.clean = 0; this.splatted = 0; this.timeLeft = FIGHT_S;
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i]; const [hx, hz] = HOMES[i];
      g.x = hx; g.z = hz; g.tx = hx; g.tz = hz; g.splatted = false; g.headYaw = 0;
    }
    for (const h of this.splats) h.setVisible(false);
    this.liveGroup.visible = true;
    this.placePie();
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-pie-fight', text: 'Shadow Pie - pie gulls from behind their gaze' });
    this.game.bus.emit('toast', { big: 'SHADOW PIE!', small: `${NEED_CLEAN} clean pies pay ${PAY.job} dollars - spotted pies cost 10 seconds` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.pie.position });
  }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.placePie();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'seagull-pie-fight' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow pie - six clean pies' });
      this.game.bus.emit('toast', { big: 'SHADOW PIE BANKED!', small: `+${PAY.job} dollars - six unseen pies` });
    } else {
      this.game.bus.emit('toast', { big: 'FLOCK WATCHED YOU', small: `Only ${this.clean} of ${NEED_CLEAN} clean pies` });
    }
    this.setHud('');
  }

  private seesPlayer(g: Gull, px: number, pz: number): boolean {
    const dx = px - g.x, dz = pz - g.z;
    if (dx * dx + dz * dz > VIEW_R * VIEW_R) return false;
    const off = Math.atan2(dx, dz) - g.yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < VIEW_HALF;
  }

  private pieGull(i: number) {
    if (!this.active || this.gulls[i].splatted) return;
    const g = this.gulls[i];
    const p = this.game.player.position;
    const spotted = this.seesPlayer(g, p.x, p.z);
    g.splatted = true; this.splatted++;
    const h = this.splats[i];
    if (h) { h.set(g.x, 0.05, g.z, 1.1); h.setVisible(true); }
    this.pie.position.set(g.x, 0.6, g.z);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.pie.position });
    if (spotted) {
      this.timeLeft -= 10;
      this.game.bus.emit('toast', { big: 'SPOTTED!', small: 'The gull saw your shadow - 10 seconds gone' });
    } else {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shadow pie - clean pie' });
      this.game.bus.emit('toast', { big: 'UNSEEN PIE!', small: `+${PAY.petty} dollars - clean ${this.clean}/${NEED_CLEAN}` });
    }
    this.placePie();
    if (this.clean >= NEED_CLEAN) this.end(true);
    else if (this.timeLeft <= 0 || this.splatted >= this.gulls.length) this.end(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.setHud(''); return; }
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3.2) * 0.7;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false); return; }
    }
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i];
      if (!this.active) { g.group.visible = false; continue; }
      g.group.visible = true;
      const [hx, hz] = HOMES[i];
      if (Math.hypot(g.tx - g.x, g.tz - g.z) < 1.1) {
        g.tx = hx + (Math.random() - 0.5) * 4; g.tz = hz + (Math.random() - 0.5) * 4;
        g.tx = Math.min(-92.5, Math.max(-98.5, g.tx)); g.tz = Math.min(101, Math.max(89, g.tz));
      }
      const dx = g.tx - g.x, dz = g.tz - g.z, d = Math.hypot(dx, dz);
      if (d > 0.05) { const step = Math.min(d, 0.8 * dt); g.x += (dx / d) * step; g.z += (dz / d) * step; }
      g.yaw = g.scanBase + Math.sin(this.game.time * 0.55 + g.phase) * 1.0;
      const pdx = p.x - g.x, pdz = p.z - g.z;
      let want = 0;
      if (pdx * pdx + pdz * pdz < 324 && !g.splatted) want = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(Math.atan2(pdx, pdz) - g.yaw), Math.cos(Math.atan2(pdx, pdz) - g.yaw))));
      g.headYaw += (want - g.headYaw) * Math.min(1, 6 * dt);
      const bob = g.splatted ? 0 : Math.abs(Math.sin(this.game.time * 5 + g.phase)) * 0.05;
      g.group.position.set(g.x, this.groundY(g.x, g.z) + bob + (g.splatted ? 0.02 : 0), g.z);
      g.group.rotation.set(g.splatted ? 0.15 : bob, g.yaw, g.splatted ? 0.4 : 0);
      g.head.rotation.y = g.headYaw;
      g.group.updateMatrix();
    }
    if (!this.active) {
      this.startRing.setVisible(true);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
        (this.game as any).interact?.offer({ id: 'seagull-pie-start', x: CX, y: 1, z: CZ, r: 5, priority: 5, label: `Start Shadow Pie - ${NEED_CLEAN} clean pies pay ${PAY.job} dollars`, act: () => this.start() });
        this.setHud(`Shadow Pie - ${NEED_CLEAN} clean pies pay ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.startRing.setVisible(false);
    let nearest = -1, nearestD = PIE_R;
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i];
      if (g.splatted) continue;
      const d = Math.hypot(g.x - p.x, g.z - p.z);
      if (d < nearestD) { nearestD = d; nearest = i; }
    }
    if (nearest >= 0) {
      const g = this.gulls[nearest];
      this.blip.x = g.x; this.blip.z = g.z; this.game.frameBlips.push(this.blip);
      const seen = this.seesPlayer(g, p.x, p.z);
      if (onFoot) {
        for (let i = 0; i < this.gulls.length; i++) {
          const gg = this.gulls[i];
          if (gg.splatted || Math.hypot(gg.x - p.x, gg.z - p.z) > PIE_R) continue;
          const s = this.seesPlayer(gg, p.x, p.z);
          (this.game as any).interact?.offer({ id: `shadow-pie-${i}`, x: gg.x, y: 1, z: gg.z, r: PIE_R, priority: 5, label: s ? `Pie Gull ${i + 1} - SPOTTED, -10s` : `Pie Gull ${i + 1} from behind - +${PAY.petty} dollars`, act: () => this.pieGull(i) });
        }
      }
      this.setHud(`SHADOW PIE ${this.clean}/${NEED_CLEAN} - ${Math.ceil(this.timeLeft)}s - ${seen ? 'Gull watching you - move' : 'Gull looking away - pie!'}`);
    } else {
      this.setHud(`SHADOW PIE ${this.clean}/${NEED_CLEAN} - ${Math.ceil(this.timeLeft)}s - get within 7 m of a gull`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.busy(), clean: this.clean, splatted: this.splatted, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), gulls: this.gulls.length };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat?.dispose();
    this.startRing.remove();
    for (const h of this.splats) h.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).seagullPieFight;
  }
}
