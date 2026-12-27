/**
 * S124 - Harbour PBR realism upgrade: six mooring rings with drifting crates
 * to haul in (drawn within 60 m of the player), and a pooled foam spray when a boat passes close. The water itself is
 * render/Ocean.ts: the see-through foam sheet that lay over it here drew white threads across the bay and is gone. (The cobble sheets are gone: they lay flat over the whole beach, z 516-560, and over the water beside the pier.)
 *
 * S3900 merge: all standing trim (mooring pads, pilings, crossbars, marker posts) is one merged mesh under a single
 * shared vertex-colour material, glow beacons are one merged mesh under a single basic material, and the moving
 * rings/crates are two InstancedMesh batches sharing that vertex-colour material. Matrix writes happen only on a
 * 0.1 s bob tick (and once when a crate hides), never per frame. update() returns first when the camera is over
 * 300 m from the harbour centre; nothing is hidden while the camera is within 60 m of a mooring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import { seaHeightAt } from '../render/Ocean';
import { SEA } from './Layout';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const X0 = 164, X1 = 420, Z0 = 560, Z1 = 880;
const CX = 292, CZ = 720; // harbour centre (ground y 0, water at SEA)
const MOORINGS: { x: number; z: number }[] = [
  { x: 205, z: 610 }, { x: 335, z: 625 }, { x: 379, z: 612 },
  { x: 230, z: 760 }, { x: 315, z: 815 }, { x: 395, z: 775 },
];
const FOAM_N = 400;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}

export class HarbourWaterPbr implements System {
  static anchor = { x: CX, z: CZ, r: 180 };
  private root = new THREE.Group();
  // The one shared vertex-colour material: every standing part, ring and crate.
  private vertMat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 });
  private rings!: THREE.InstancedMesh;
  private crates!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamMat!: THREE.PointsMaterial;
  private foamPos = new Float32Array(FOAM_N * 3);
  private foamVel = new Float32Array(FOAM_N * 3);
  private foamLife = new Float32Array(FOAM_N);
  private foamCursor = 0;
  private crateState = MOORINGS.map(() => ({ ready: true, timer: 0, haul: 0, hidden: false }));
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div'); private pBody = document.createElement('div');
  private pBar = document.createElement('div'); private pFill = document.createElement('div');
  private pMark = document.createElement('div');
  private mode = -1; private t = 0; private lastBody = '';
  private visible = false;
  private bobTime = 0; private bobAcc = 0; private bobTick = true;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).harbourWater = this;
    this.root.name = 'harbour-water-pbr'; game.gfx.scene.add(this.root);
    this.bobTime = game.time;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfeaff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(8,20,30,.92);border:1px solid #7fd4ff;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(127,212,255,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#9fe4ff;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#12262e;border:1px solid #7fd4ff;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#3fa8d8,#9fe4ff)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pBar.append(this.pFill, this.pMark); this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildTrim(); this.buildMoorings(); this.buildFoam();
  }

  debug() {
    return { active: this.mode >= 0, visible: this.visible, wet: +globalUniforms.uWet.value.toFixed(2),
      crates: this.crateState.filter((c) => c.ready).length, moorings: MOORINGS.length };
  }

  /** Standing trim: pads, pilings, crossbars, marker posts in ONE merged mesh; beacons in ONE glow mesh. */
  private buildTrim() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(tint(flat(g), hex));
    };
    for (let i = 0; i < MOORINGS.length; i++) {
      const m = MOORINGS[i], ry = i * 1.13;
      add(new THREE.CylinderGeometry(1.7, 1.9, 0.1, 18), 0x2e4a52, m.x, SEA + 0.07, m.z);
      add(new THREE.BoxGeometry(4.6, 0.18, 0.18), 0x565e66, m.x, SEA + 0.95, m.z, ry);
      for (const s of [-1, 1]) {
        const px = m.x + Math.cos(ry) * 2.3 * s, pz = m.z + Math.sin(ry) * 2.3 * s;
        add(new THREE.CylinderGeometry(0.26, 0.34, 1.7, 10), 0x39404a, px, SEA + 0.25, pz);
        add(new THREE.CylinderGeometry(0.29, 0.29, 0.22, 10), 0xb34a2e, px, SEA + 1.22, pz);
        add(new THREE.BoxGeometry(0.85, 0.22, 0.85), 0x6e5a3a, px, SEA + 1.42, pz, ry);
        const b = new THREE.SphereGeometry(0.14, 8, 6); b.translate(px, SEA + 1.68, pz); glow.push(b);
      }
      const mx = m.x + Math.cos(ry + Math.PI / 2) * 1.9, mz = m.z + Math.sin(ry + Math.PI / 2) * 1.9;
      add(new THREE.CylinderGeometry(0.12, 0.12, 1.0, 8), 0xe8eef0, mx, SEA + 0.5, mz);
      add(new THREE.CylinderGeometry(0.14, 0.14, 0.2, 8), 0xd8322a, mx, SEA + 1.02, mz);
    }
    const trimGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (trimGeo) {
      const trim = new THREE.Mesh(trimGeo, this.vertMat);
      trim.name = 'harbour-trim'; trim.castShadow = false; trim.receiveShadow = true;
      trim.matrixAutoUpdate = false; trim.updateMatrix();
      this.root.add(trim);
    }
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      const beacons = new THREE.Mesh(glowGeo, mats.basic({ color: 0x9fe4ff }));
      beacons.name = 'harbour-beacons'; beacons.castShadow = false;
      beacons.matrixAutoUpdate = false; beacons.updateMatrix();
      this.root.add(beacons);
    }
  }

  private buildMoorings() {
    // Rings and crates share the trim vertex-colour material; colour comes from the vertex attribute.
    const ringGeo = tint(new THREE.TorusGeometry(0.85, 0.11, 8, 18).rotateX(Math.PI / 2), 0xd8a020);
    this.rings = new THREE.InstancedMesh(ringGeo, this.vertMat, MOORINGS.length);
    this.rings.name = 'harbour-moorings'; this.rings.castShadow = true; this.rings.frustumCulled = false;
    this.crates = new THREE.InstancedMesh(tint(new THREE.BoxGeometry(1.3, 1.3, 1.3), 0x8a6a42), this.vertMat, MOORINGS.length);
    this.crates.name = 'harbour-crates'; this.crates.castShadow = true; this.crates.frustumCulled = false;
    this.root.add(this.rings, this.crates);
  }

  private buildFoam() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foamMat = new THREE.PointsMaterial({ color: 0xd8f0ff, size: 0.5, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    this.foam = new THREE.Points(geo, this.foamMat);
    this.foam.name = 'harbour-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5; this.foam.visible = false;
    this.root.add(this.foam);
  }

  private spray(x: number, y: number, z: number, n = 16) {
    for (let k = 0; k < n; k++) {
      const i = this.foamCursor; this.foamCursor = (this.foamCursor + 1) % FOAM_N;
      this.foamPos[i * 3] = x + (Math.random() - 0.5); this.foamPos[i * 3 + 1] = y; this.foamPos[i * 3 + 2] = z + (Math.random() - 0.5);
      this.foamVel[i * 3] = (Math.random() - 0.5) * 3; this.foamVel[i * 3 + 1] = 2 + Math.random() * 2.5; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 3;
      this.foamLife[i] = 0.6 + Math.random() * 0.4;
    }
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  update(dt: number) {
    if (dt <= 0 || Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > 300) { this.visible = false; this.root.visible = false; return; }
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    let nearest = 1e9, nearestCam = 1e9;
    for (const m of MOORINGS) {
      nearest = Math.min(nearest, Math.hypot(p.x - m.x, p.z - m.z));
      nearestCam = Math.min(nearestCam, Math.hypot(cam.x - m.x, cam.z - m.z));
    }
    this.visible = true;
    this.root.visible = true;
    // Rings/crates only within 60 m of the camera or the player: never hidden inside 60 m.
    this.rings.visible = this.crates.visible = Math.min(nearest, nearestCam) < 60;
    // Matrix writes only on a 0.1 s bob tick (or once when a crate hides): sea bobbing is quantized.
    this.bobAcc += dt;
    if (this.bobAcc >= 0.1) { this.bobAcc = 0; this.bobTime += 0.1; this.bobTick = true; }
    if (this.bobTick && this.rings.visible) {
      this.bobTick = false;
      const t = this.bobTime;
      let wroteCrates = false;
      for (let i = 0; i < MOORINGS.length; i++) {
        const m = MOORINGS[i], st = this.crateState[i];
        const y = SEA + seaHeightAt(m.x, m.z, t);
        this.q.setFromAxisAngle(this.up, t * 0.3 + i * 1.7);
        this.pos.set(m.x, y + 0.15, m.z);
        this.m4.compose(this.pos, this.q, this.scl.set(1, 1, 1)); this.rings.setMatrixAt(i, this.m4);
        if (st.ready) {
          st.hidden = false;
          this.pos.set(m.x + Math.sin(t * 0.4 + i * 2.1) * 1.6, y + 0.45, m.z + Math.cos(t * 0.33 + i) * 1.3);
          this.q.setFromEuler(this.euler.set(t * 0.12 * (i % 2 ? 1 : -1), t * 0.2 + i, 0));
          this.m4.compose(this.pos, this.q, this.scl.set(1, 1, 1)); this.crates.setMatrixAt(i, this.m4); wroteCrates = true;
        }
      }
      this.rings.instanceMatrix.needsUpdate = true;
      if (wroteCrates) this.crates.instanceMatrix.needsUpdate = true;
    }
    // Crate hidden exactly once, on the transition away.
    if (this.crates.visible) for (let i = 0; i < MOORINGS.length; i++) {
      if (!this.crateState[i].ready && !this.crateState[i].hidden) {
        this.crateState[i].hidden = true;
        this.m4.makeScale(0, 0, 0).setPosition(MOORINGS[i].x, -10, MOORINGS[i].z); this.crates.setMatrixAt(i, this.m4);
        this.crates.instanceMatrix.needsUpdate = true;
      }
    }
    for (const st of this.crateState) if (!st.ready) { st.timer -= dt; if (st.timer <= 0) st.ready = true; }
    // foam pool decay: touch the position buffer only while a particle is alive
    let anyFoam = false;
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue; anyFoam = true;
      this.foamLife[i] -= dt;
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt; this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt; this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      this.foamVel[i * 3 + 1] -= 9 * dt;
      if (this.foamPos[i * 3 + 1] < SEA) { this.foamPos[i * 3 + 1] = SEA + 0.05; this.foamLife[i] = 0; }
    }
    if (anyFoam) (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.foam.visible = anyFoam;
    if (this.mode >= 0) { this.updateHaul(dt); return; }
    // boat wake spray near moorings
    for (const v of this.game.vehicles) {
      if (v.destroyed || Math.abs(v.speed) < 3) continue;
      const vp = v.position;
      if (vp.x < X0 - 20 || vp.x > X1 + 20 || vp.z < Z0 - 20 || vp.z > Z1 + 20) continue;
      for (const m of MOORINGS) {
        if (Math.hypot(vp.x - m.x, vp.z - m.z) < 12) { this.spray(m.x, SEA + 0.3, m.z); break; }
      }
    }
    // mooring prompts (on foot, near a ready crate)
    let hint = '';
    if (!this.game.player.vehicle) for (let i = 0; i < MOORINGS.length; i++) {
      if (!this.crateState[i].ready) continue;
      if (Math.hypot(p.x - MOORINGS[i].x, p.z - MOORINGS[i].z) < 4) {
        hint = `E - Haul in the crate (40-90 dollars)`;
        if (this.game.input.pressed('KeyE')) { this.mode = i; this.t = 0; this.crateState[i].haul = 0; this.showPanel('HAULING CRATE', 'Hold E - ride the tug meter'); this.setHint(''); }
        break;
      }
    }
    this.setHint(hint);
  }

  private updateHaul(dt: number) {
    const m = MOORINGS[this.mode], st = this.crateState[this.mode];
    const p = this.game.player.position;
    if (Math.hypot(p.x - m.x, p.z - m.z) > 6 || this.game.player.vehicle) { this.endHaul(false, true); return; }
    this.t += dt;
    const wobble = Math.sin(this.t * 2.3 + this.mode * 1.3) * 0.5 + Math.sin(this.t * 5.1) * 0.2;
    const holding = this.game.input.down('KeyE');
    if (holding) st.haul = Math.min(3, st.haul + dt * (1 - Math.abs(wobble) * 0.35));
    else st.haul = Math.max(0, st.haul - dt * 1.5);
    this.showPanel('HAULING CRATE', `Hold E - ${st.haul.toFixed(1)} / 3.0 s - keep the tug steady`);
    this.pFill.style.width = `${(st.haul / 3 * 100).toFixed(0)}%`;
    this.pMark.style.left = `${((0.5 + wobble * 0.3) * 100).toFixed(1)}%`;
    if (st.haul >= 3) this.endHaul(true, false);
    if (this.t > 30) this.endHaul(false, true);
  }

  private endHaul(ok: boolean, walkedAway: boolean) {
    const i = this.mode; this.mode = -1; this.hidePanel();
    if (ok) {
      const pay = 40 + Math.floor(Math.random() * 51); this.crateState[i].ready = false; this.crateState[i].timer = 90;
      this.game.bus.emit('cash', { amount: pay, reason: 'harbour crate haul' });
      this.game.bus.emit('toast', { big: 'CRATE HAULED!', small: `Mooring catch paid +${pay} dollars` });
      this.spray(MOORINGS[i].x, SEA + 0.4, MOORINGS[i].z, 24);
    } else if (!walkedAway) {
      this.game.bus.emit('toast', { big: 'CRATE SLIPPED', small: 'The crate dragged back out to sea' });
    }
  }

  dispose() {
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints) (o as THREE.Mesh).geometry.dispose();
    });
    this.foamMat.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).harbourWater;
  }
}
