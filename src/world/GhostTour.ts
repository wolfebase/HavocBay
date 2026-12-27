/**
 * S49 — The 3 AM ghost tour of the Old Harbour. An abandoned warehouse at
 * (-287, -123) with a north door, 5 translucent flickering ghosts and a ghost
 * guide. 01:00–04:00 use the prompt at the door for a 15 dollar tour: follow the guide
 * through 6 stops (warehouse, pier, lighthouse, fort gate, sewer ladder,
 * rooftop), using the prompt at each to collect a ghost orb (5 orbs). Sprinting or
 * driving past a stop scares its ghost off and loses the orb. Finish with 4+
 * orbs for 150–400 dollars and respect. Outside the window the warehouse is
 * dark and locked. Shell = 1 merged mesh, ghosts / orbs / rings = 3
 * InstancedMeshes, portal-culled beyond 600 m.
 */
import * as THREE from 'three';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';

const CX = -287, CZ = -123, W = 24, D = 18, H = 9;
const DOOR_Z = CZ + D / 2; // -115, wall the player reaches from the street
const START_H = 1, END_H = 4, TICKET = 15, TOUR_SECS = 240, MAX_DIST = 600;
const N_GHOSTS = 5, GUIDE = 5; // ghost index 5 is the guide
const COLLECT_R = 4.5, SCARE_R = 12, SCARE_SPEED = 5;

interface Stop { name: string; lore: string; x: number; z: number; y: number; orb: boolean; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class GhostTour implements System {
  private shell = new THREE.Group();
  private ghosts!: THREE.InstancedMesh;
  private orbs!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private doorLight = new THREE.PointLight(0x66e0ff, 0, 34, 1.7);
  private stopLight = new THREE.PointLight(0x66e0ff, 0, 30, 1.7);
  private stops: Stop[] = [];
  private hint: HTMLDivElement;
  private tour = false;
  private stopIdx = 0;
  private orbsGot = 0;
  private scared = new Uint8Array(6);
  private tourLeft = 0;
  private prevD = Infinity;
  private prevX = 0; private prevZ = 0;
  private gx = new Float32Array(N_GHOSTS + 1); private gz = new Float32Array(N_GHOSTS + 1);
  private gyaw = new Float32Array(N_GHOSTS + 1); private gphase = new Float32Array(N_GHOSTS + 1);
  private gtx = new Float32Array(N_GHOSTS + 1); private gtz = new Float32Array(N_GHOSTS + 1);
  private announced = false;
  private inWindow = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private ghostShader: any = null;

  constructor(private game: Game) {
    (game as any).ghostTour = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8e6ff;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const gy = this.ground(CX, CZ);
    this.buildShell(gy);
    this.buildStops(gy);
    this.buildGhosts();
    this.buildOrbsAndRings();
    this.doorLight.position.set(CX, gy + 2.2, DOOR_Z + 1.5);
    this.game.gfx.scene.add(this.shell, this.ghosts, this.orbs, this.doorLight, this.stopLight);
    this.addColliders(gy);
    const rng = mulberry32(314159);
    for (let i = 0; i < N_GHOSTS + 1; i++) {
      this.gx[i] = CX + (rng() * 2 - 1) * 8; this.gz[i] = CZ + (rng() * 2 - 1) * 6;
      this.gphase[i] = rng() * Math.PI * 2; this.gtx[i] = this.gx[i]; this.gtz[i] = this.gz[i];
    }
  }

  debug() {
    return {
      active: this.tour, visible: this.ghosts.visible, stops: this.stops.length,
      stopIdx: this.stopIdx, orbs: this.orbsGot, scared: this.scared.reduce((a, b) => a + b, 0),
      tourLeft: +this.tourLeft.toFixed(1), inWindow: this.inWindow,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private buildShell(gy: number) {
    const parts: THREE.BufferGeometry[] = [];
    const BRICK = 0x2e3a3e, BRICK2 = 0x36454a, ROOF = 0x1c2426, WOOD = 0x5a4028, DARK = 0x141a1c, TEAL = 0x1f5a5e;
    // south wall (z = DOOR_Z) with a 3 m door gap, plus lintel above it
    parts.push(box(CX - W / 2 + (W - 3) / 4, gy + H / 2, DOOR_Z, (W - 3) / 2, H, 0.4, BRICK));
    parts.push(box(CX + W / 2 - (W - 3) / 4, gy + H / 2, DOOR_Z, (W - 3) / 2, H, 0.4, BRICK));
    parts.push(box(CX, gy + H - 1.1, DOOR_Z, 3, 2.2, 0.4, BRICK2));
    parts.push(box(CX, gy + 2.4, DOOR_Z + 0.25, 3.4, 0.3, 0.9, WOOD)); // lintel beam
    // north / east / west walls
    parts.push(box(CX, gy + H / 2, CZ - D / 2, W, H, 0.4, BRICK));
    parts.push(box(CX - W / 2, gy + H / 2, CZ, 0.4, H, D, BRICK2));
    parts.push(box(CX + W / 2, gy + H / 2, CZ, 0.4, H, D, BRICK));
    // gabled roof
    parts.push(box(CX, gy + H + 0.8, CZ - 4.5, W + 0.6, 1.6, 9, ROOF));
    parts.push(box(CX, gy + H + 0.8, CZ + 4.5, W + 0.6, 1.6, 9, ROOF));
    // broken windows / shutters, sign board, door leaf (ajar)
    for (let i = -2; i <= 2; i++) if (i !== 0) {
      parts.push(box(CX + i * 4.4, gy + 4.6, DOOR_Z - 0.25, 1.7, 2.2, 0.15, TEAL));
      parts.push(box(CX + i * 4.4, gy + 4.6, DOOR_Z + 0.25, 1.7, 2.2, 0.15, DARK));
    }
    parts.push(box(CX, gy + 6.8, DOOR_Z + 0.35, 7, 1.1, 0.2, 0x0e3a42)); // faded harbour sign
    parts.push(box(CX + 1.45, gy + 1.5, DOOR_Z - 0.5, 0.15, 3, 2.6, WOOD)); // ajar door leaf
    // interior: crates, barrels, broken rafters, hanging chain
    const rng = mulberry32(90210);
    for (let i = 0; i < 10; i++) {
      const x = CX - 10 + rng() * 20, z = CZ - 7 + rng() * 14;
      parts.push(box(x, gy + 0.55, z, 1.1, 1.1, 1.1, rng() < 0.5 ? WOOD : 0x6b5436));
      if (rng() < 0.5) parts.push(box(x + 0.3, gy + 1.65, z + 0.2, 0.9, 1, 0.9, WOOD));
    }
    for (let i = 0; i < 5; i++) {
      const x = CX - 9 + i * 4.2, z = CZ + 6.5;
      parts.push(paint(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 8).translate(x, gy + 0.55, z), i % 2 ? 0x4a2e22 : 0x2c3e4a));
    }
    parts.push(box(CX - 6, gy + H - 1.2, CZ, 0.25, 1.6, 0.25, WOOD));
    parts.push(box(CX + 6, gy + H - 1.2, CZ, 0.25, 1.6, 0.25, WOOD));
    const geo = mergeGeometries(parts, false)!;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'ghost-warehouse'; mesh.castShadow = true; mesh.receiveShadow = true;
    this.shell.add(mesh);
  }

  private buildStops(gy: number) {
    const mk = (name: string, lore: string, x: number, z: number, yOff: number, orb: boolean): Stop =>
      ({ name, lore, x, z, y: this.ground(x, z) + yOff, orb });
    this.stops = [
      mk('The Warehouse Door', 'They say the last keeper still counts the crates.', CX, DOOR_Z + 2.5, 0, false),
      mk('The Drowned Ledger', 'A ledger of cargo that never arrived. It is wet to this day.', CX, CZ - 4, 0, true),
      mk("The Ferryman's Bell", 'The ferryman rang it once, then the tide took the boat.', 262, 640, 0, true),
      mk('Point Vigil Lighthouse', 'The lamp keeper kept the light for a ship that sailed in 1911.', -154, 1936, 0, true),
      mk('Fort Esperanza Gate', 'The gate fell on the night the guns went silent.', -710, 1812, 0, true),
      mk('The Sewer Ladder', 'Something down there still echoes the tour group.', 82, -369, 0, true),
      mk('The Customs Rooftop', 'From here the whole drowned harbour can be seen. Look closely.', CX - W / 2 - 1, CZ, 9, true),
    ];
    this.stops[0].y = gy;
  }

  private ghostGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.CylinderGeometry(0.34, 0.54, 1.5, 10).translate(0, 0.78, 0), 0xd6f2ff));
    parts.push(paint(new THREE.SphereGeometry(0.24, 12, 9).translate(0, 1.68, 0), 0xeafaff));
    parts.push(paint(new THREE.ConeGeometry(0.3, 0.55, 10).translate(0, 1.98, 0), 0xcfeaff));
    for (const s of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.06, 0.05, 0.85, 6).rotateZ(s * 0.7).translate(s * 0.42, 1.05, 0), 0xd6f2ff));
    const geo = mergeGeometries(parts, false)!;
    const phase = new Float32Array(N_GHOSTS + 1);
    for (let i = 0; i < phase.length; i++) phase[i] = (i * 0.37) % 1;
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    return geo;
  }

  private buildGhosts() {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, transparent: true, opacity: 0.62, roughness: 0.35,
      emissive: 0x4fb8d8, emissiveIntensity: 0.55, depthWrite: false,
    });
    mat.onBeforeCompile = (s) => {
      this.ghostShader = s;
      s.uniforms.uGTime = { value: 0 };
      s.vertexShader = 'attribute float aPhase;\nuniform float uGTime;\nvarying float vGPh;\n'
        + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGPh = aPhase * 6.28318 + uGTime * 1.7;');
      s.fragmentShader = 'varying float vGPh;\n' + s.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= 0.68 + 0.32 * sin(vGPh * 3.0) * sin(vGPh * 1.3 + 1.7);');
    };
    this.ghosts = new THREE.InstancedMesh(this.ghostGeometry(), mat, N_GHOSTS + 1);
    this.ghosts.name = 'ghost-tour-ghosts'; this.ghosts.frustumCulled = false; this.ghosts.visible = false;
    this.ghosts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_GHOSTS + 1; i++) this.tmp.setHex(i === GUIDE ? 0xffd76a : 0x9fe8ff).multiplyScalar(i === GUIDE ? 1.2 : 0.9), this.ghosts.setColorAt(i, this.tmp);
    if (this.ghosts.instanceColor) this.ghosts.instanceColor.needsUpdate = true;
  }

  private buildOrbsAndRings() {
    const orbGeo = new THREE.SphereGeometry(0.3, 12, 9);
    this.orbs = new THREE.InstancedMesh(orbGeo, new THREE.MeshBasicMaterial({ color: 0x7ff2ff }), 5);
    this.orbs.name = 'ghost-orbs'; this.orbs.frustumCulled = false; this.orbs.visible = false;
    this.orbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let oi = 0;
    for (const st of this.stops) if (st.orb) { this.tmp.setHex(0x7ff2ff); this.orbs.setColorAt(oi++, this.tmp); }
    if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true;
    this.rings = inst.batch('hoop', this.stops.length, { base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(1.7, 1.7, 1.7)), color: 0x7ff2ff });
    this.rings.name = 'ghost-stop-rings'; this.rings.visible = false;
  }

  private addColliders(gy: number) {
    const solid = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) =>
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
    const half = (W - 3) / 2;
    solid(CX - W / 2 + half / 2, gy + H / 2, DOOR_Z, half / 2, H / 2, 0.25);
    solid(CX + W / 2 - half / 2, gy + H / 2, DOOR_Z, half / 2, H / 2, 0.25);
    solid(CX, gy + H - 1.1, DOOR_Z, 1.5, 1.1, 0.25); // lintel
    solid(CX, gy + H / 2, CZ - D / 2, W / 2, H / 2, 0.25);
    solid(CX - W / 2, gy + H / 2, CZ, 0.25, H / 2, D / 2);
    solid(CX + W / 2, gy + H / 2, CZ, 0.25, H / 2, D / 2);
    solid(CX, gy + H + 0.6, CZ, W / 2, 0.6, D / 2); // roof
    for (let i = 0; i < 4; i++) solid(CX - 8 + i * 5, gy + 0.6, CZ - 3 + (i % 2) * 6, 0.6, 0.6, 0.6); // crates
  }

  private anchor(): Stop { return this.stops[this.tour ? this.stopIdx : 0]; }

  private placeGhost(i: number, y: number, yaw: number, scale: number) {
    this.euler.set(0, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.gx[i], y, this.gz[i]); this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.ghosts.setMatrixAt(i, this.mat);
  }

  private zeroGhost(i: number) {
    this.scl.set(0.001, 0.001, 0.001);
    this.mat.compose(this.pos.set(0, -60, 0), this.quat.identity(), this.scl);
    this.ghosts.setMatrixAt(i, this.mat);
  }

  private startTour() {
    if (this.game.player.cash < TICKET) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `The ghost tour costs ${TICKET} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -TICKET, reason: 'ghost tour ticket' });
    this.tour = true; this.stopIdx = 0; this.orbsGot = 0; this.scared.fill(0); this.tourLeft = TOUR_SECS; this.prevD = Infinity;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-tour', text: 'Follow the guide through 6 stops' });
    this.game.bus.emit('toast', { big: 'THE GHOST TOUR BEGINS', small: `${keyHintCap()} at each stop. Do not sprint past one.` });
    this.game.bus.emit('ghost', { kind: 'start', position: { x: CX, y: 2, z: DOOR_Z }, stop: 0 });
    this.refreshOrbs();
  }

  private refreshOrbs() {
    let oi = 0;
    for (let si = 0; si < this.stops.length; si++) {
      const st = this.stops[si];
      if (!st.orb) continue;
      const taken = this.tour && si < this.stopIdx;
      const scared = this.tour && this.scared[si] === 1;
      const sc = taken || scared ? 0.001 : 1;
      this.pos.set(st.x, st.y + 1.3, st.z); this.quat.identity(); this.scl.set(sc, sc, sc);
      this.mat.compose(this.pos, this.quat, this.scl); this.orbs.setMatrixAt(oi, this.mat);
      if (scared) this.tmp.setHex(0xff5040); else this.tmp.setHex(0x7ff2ff);
      this.orbs.setColorAt(oi, this.tmp);
      oi++;
    }
    if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true;
    this.orbs.instanceMatrix.needsUpdate = true;
  }

  private collect() {
    const st = this.stops[this.stopIdx];
    if (st.orb) {
      this.orbsGot++;
      this.game.bus.emit('ghost', { kind: 'orb', position: { x: st.x, y: st.y + 1.3, z: st.z }, stop: this.stopIdx });
      this.game.bus.emit('toast', { big: `GHOST ORB · ${st.name.toUpperCase()}`, small: `${st.lore} Orbs: ${this.orbsGot} / 5` });
    } else {
      this.game.bus.emit('toast', { big: st.name.toUpperCase(), small: st.lore });
    }
    this.stopIdx++; this.prevD = Infinity;
    if (this.stopIdx >= this.stops.length) this.finish(true);
    else { this.game.bus.emit('mission', { kind: 'objective', id: 'ghost-tour', text: `Next: ${this.stops[this.stopIdx].name}` }); this.refreshOrbs(); }
  }

  private scare() {
    const st = this.stops[this.stopIdx];
    if (!st.orb || this.scared[this.stopIdx]) return;
    this.scared[this.stopIdx] = 1;
    this.game.shake += 0.4;
    this.game.bus.emit('ghost', { kind: 'scared', position: { x: st.x, y: st.y + 1.3, z: st.z }, stop: this.stopIdx });
    this.game.bus.emit('toast', { big: 'THE GHOST SCATTERS', small: `You rushed past ${st.name}. Its orb is gone.` });
    this.stopIdx++; this.prevD = Infinity;
    if (this.stopIdx >= this.stops.length) this.finish(true);
    else this.refreshOrbs();
  }

  private finish(completed: boolean) {
    const pay = this.orbsGot >= 4 ? this.orbsGot * 80 : this.orbsGot === 0 ? 25 : this.orbsGot * 40;
    this.tour = false;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'ghost tour' });
    if (this.orbsGot >= 4) {
      try { (this.game as any).missions?.progress?.addRespect(25); } catch { /* no progression yet */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-tour', text: `+$${pay}` });
      this.game.bus.emit('toast', { big: 'TOUR COMPLETE', small: `+${pay} dollars · +25 respect · ${this.orbsGot} orbs` });
    } else {
      this.game.bus.emit('mission', { kind: completed ? 'pass' : 'fail', id: 'ghost-tour', text: `+$${pay}` });
      this.game.bus.emit('toast', { big: completed ? 'TOUR OVER' : 'THE GUIDE FADES', small: `+${pay} dollars · ${this.orbsGot} orbs — the ghosts wanted more respect` });
    }
    this.game.bus.emit('ghost', { kind: 'end', position: { x: CX, y: 2, z: DOOR_Z }, stop: this.stopIdx });
    this.refreshOrbs();
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    const inWindow = tod >= START_H && tod < END_H;
    if (inWindow && !this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'GHOST TOUR', small: `01:00–04:00 · ${keyHint()} at the Old Harbour warehouse door for ${TICKET} dollars` });
    }
    if (!inWindow && this.tour) this.finish(false);
    if (!inWindow) this.announced = false;
    this.inWindow = inWindow;

    const dWarehouse = Math.hypot(p.x - CX, p.z - CZ);
    this.shell.visible = dWarehouse < 900;
    if (!inWindow || (!this.tour && dWarehouse > MAX_DIST)) {
      this.ghosts.visible = false; this.orbs.visible = false; this.rings.visible = false;
      this.doorLight.intensity = 0; this.stopLight.intensity = 0;
      this.hint.style.opacity = '0';
      return;
    }
    if (!this.announced && inWindow) this.announced = true;
    this.ghosts.visible = true; this.orbs.visible = this.tour; this.rings.visible = this.tour;
    this.doorLight.intensity = this.tour ? 0 : 9;
    const anchor = this.anchor();
    this.stopLight.intensity = this.tour ? 10 : 0;
    this.stopLight.position.set(anchor.x, anchor.y + 2.4, anchor.z);

    // ghosts wander near the anchor; the guide hovers by the current stop
    for (let i = 0; i < N_GHOSTS; i++) {
      const dx = this.gtx[i] - this.gx[i], dz = this.gtz[i] - this.gz[i], d = Math.hypot(dx, dz);
      if (d < 1.5) {
        const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 10;
        this.gtx[i] = anchor.x + Math.cos(a) * r; this.gtz[i] = anchor.z + Math.sin(a) * r;
      } else {
        const sp = 2.4 * Math.min(1, dt * 3 + 0.2);
        this.gx[i] += (dx / d) * sp; this.gz[i] += (dz / d) * sp;
        this.gyaw[i] = Math.atan2(dx, dz);
      }
      const gy2 = this.ground(this.gx[i], this.gz[i]) + 1.05 + Math.sin(t * 1.6 + this.gphase[i]) * 0.22;
      this.placeGhost(i, gy2, this.gyaw[i], 1);
    }
    // guide: glide to a hover spot beside the anchor, facing the player
    {
      const tx = anchor.x + 2.6, tz = anchor.z + 1.2;
      const k = 1 - Math.exp(-1.6 * dt);
      this.gx[GUIDE] += (tx - this.gx[GUIDE]) * k; this.gz[GUIDE] += (tz - this.gz[GUIDE]) * k;
      const gy2 = anchor.y + 1.5 + Math.sin(t * 1.3) * 0.2;
      this.gyaw[GUIDE] = Math.atan2(p.x - this.gx[GUIDE], p.z - this.gz[GUIDE]);
      this.placeGhost(GUIDE, gy2, this.gyaw[GUIDE], 1.15);
    }
    this.ghosts.instanceMatrix.needsUpdate = true;
    if (this.ghostShader) this.ghostShader.uniforms.uGTime.value = t;

    // orbs bob / rings pulse on the current stop
    if (this.tour) {
      let oi = 0;
      for (let si = 0; si < this.stops.length; si++) {
        const st = this.stops[si];
        if (st.orb) {
          if (si === this.stopIdx) {
            const sc = this.scared[si] ? 0.001 : 1;
            this.pos.set(st.x, st.y + 1.3 + Math.sin(t * 2.4 + si) * 0.18, st.z);
            this.quat.identity(); this.scl.set(sc, sc, sc);
            this.mat.compose(this.pos, this.quat, this.scl); this.orbs.setMatrixAt(oi, this.mat);
          }
          oi++;
        }
        const cur = si === this.stopIdx;
        const rs = cur ? 1 + Math.sin(t * 3.2) * 0.12 : 0.001;
        this.pos.set(st.x, this.ground(st.x, st.z) + 0.25, st.z);
        this.quat.identity(); this.scl.set(rs, rs, rs);
        this.mat.compose(this.pos, this.quat, this.scl); this.rings.setMatrixAt(si, this.mat);
      }
      this.orbs.instanceMatrix.needsUpdate = true;
      this.rings.instanceMatrix.needsUpdate = true;
      this.game.frameBlips.push({ x: anchor.x, z: anchor.z, color: '#7ff2ff', size: 10 + Math.sin(t * 4) * 3 });
    }

    // sprint / drive past a stop scares its ghost off
    if (this.tour) {
      this.tourLeft -= dt;
      if (this.tourLeft <= 0) { this.finish(false); this.hint.style.opacity = '0'; return; }
      const d = Math.hypot(p.x - anchor.x, p.z - anchor.z);
      const speed = dt > 0 ? Math.hypot(p.x - this.prevX, p.z - this.prevZ) / dt : 0;
      if (anchor.orb && this.prevD < SCARE_R && d >= SCARE_R && speed > SCARE_SPEED) this.scare();
      this.prevD = d;
    }
    this.prevX = p.x; this.prevZ = p.z;

    // hint + E
    let action = '';
    if (!this.game.player.vehicle) {
      if (!this.tour && Math.hypot(p.x - CX, p.z - (DOOR_Z + 2.5)) < 4) action = `${keyHint()} — Start the ghost tour · ${TICKET} dollars`;
      else if (this.tour && Math.hypot(p.x - anchor.x, p.z - anchor.z) < COLLECT_R)
        action = anchor.orb ? `${keyHint()} — Collect the orb · ${anchor.name}` : `${keyHint()} — Listen · ${anchor.name}`;
    }
    if (this.tour) action = (action ? action + '\n' : '') + `STOP ${Math.min(this.stopIdx + 1, 6)} / 6 · ORBS ${this.orbsGot} / 5 · ${Math.ceil(this.tourLeft)}s`;
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    if (this.game.input.pressed('KeyE') && !this.game.player.vehicle) {
      if (!this.tour && Math.hypot(p.x - CX, p.z - (DOOR_Z + 2.5)) < 4) this.startTour();
      else if (this.tour && Math.hypot(p.x - anchor.x, p.z - anchor.z) < COLLECT_R) this.collect();
    }
  }
}
