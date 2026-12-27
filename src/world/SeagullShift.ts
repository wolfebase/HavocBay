/**
 * S573 Seagull Shift - steal chips, keep the cops guessing.
 * Sunset Shore picnic strip (sand z 556-578, towels west and east of the pier way x 256..268; BeachLife keeps this clear:
 * bars at x -205/455, volleyball court at 270 ends ~z 554, pier at x 150).
 * An interact offer turns the player into a low-poly gull for 180 s: body hidden,
 * gull follows the player, W/A/D/S steer in a circle at 6-9 m/s, 4-8 m up
 * (hold S to dive low and snatch chip bags off 12 picnic peds). 6 snatches
 * pays PAY.gig; robbing the one cop ped adds a star. A perch pole ends it early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { terrainHeight } from './Layout';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 262, CZ = 572;               // strip centre (sand; shoreZ(262) ~ 593)
const FRONT_X = 262, FRONT_Z = 567;     // rest sign + ring on dry sand (ground y 0, pier-way gap)
const SHIFT_TIME = 180, GOAL = 6;
const PERCH = { x: 248, z: 562, h: 2.6 }; // gull perch pole on the sand edge
const BLANKETS = [0xe8403a, 0x2a8ad8, 0xf2c230, 0x30b090, 0xf27ab0, 0xffe9d0];
// Two loose rows, west (238..251) and east (276..291) only: x 256..268 stays clear as the way to the pier.
const SPOTS: { x: number; z: number }[] = [
  { x: 238, z: 557 }, { x: 245, z: 562 }, { x: 250, z: 556 }, { x: 277, z: 558 }, { x: 284, z: 563 }, { x: 290, z: 556 },
  { x: 239, z: 571 }, { x: 246, z: 568 }, { x: 251, z: 575 }, { x: 278, z: 572 }, { x: 285, z: 569 }, { x: 291, z: 576 },
];
const UMBRELLA_SPOTS = new Set([0, 3, 6, 9]); // only 4 umbrellas, one per corner of the strip

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, 0, hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz);
  return part(g, x, y, z, 0, 0, 0, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, rx = 0) {
  return part(new THREE.ConeGeometry(r, h, 10), x, y, z, rx, 0, 0, hex);
}

interface Picnic { x: number; z: number; y: number; cop: boolean; bag: boolean; model: CharacterModel }

export class SeagullShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private disposed = false;
  private active = false;
  private stolen = 0;
  private gigPaid = false;
  private timeLeft = 0;
  private heading = 0;
  private speed = 7;
  private alt = 6;
  private bagHandles: InstHandle[] = [];
  private ringHandles: InstHandle[] = [];
  private peds: Picnic[] = [];
  private blip: Blip = { x: FRONT_X, z: FRONT_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gull!: THREE.Group;
  private gullBody!: THREE.InstancedMesh;
  private wingL!: THREE.Mesh; private wingR!: THREE.Mesh;
  // Material budget (4): vcMat = all standing parts + flying gull, glowMat = perch glow,
  // PropKit sign in buildFront, and the crumbs PointsMaterial below as the spare.
  private vcMat = mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
  private glowMat = mats.basic({ vertexColors: true });
  private crumbs!: THREE.Points;
  private crumbPos = new Float32Array(120 * 3);
  private crumbVel = new Float32Array(120 * 3);
  private crumbLife = new Float32Array(120);
  private crumbHead = 0;
  private scanCd = 0;
  private worldCopCd = 0;
  private bestStolen = 0;
  // Last applied gull transform: matrix / visibility writes happen only when a value changes.
  private lastGullX = NaN; private lastGullY = NaN; private lastGullZ = NaN;
  private lastGullYaw = NaN; private lastGullBank = NaN; private lastFlap = NaN;

  constructor(private game: Game) {
    (game as any).seagullShift = this;
    this.group.name = 'seagull-shift';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildGull();
    this.buildCrumbs();
    this.buildPeds();
    this.buildFront();
    this.group.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.bestStolen = Number(JSON.parse(localStorage.getItem('havocbay-seagull') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const spots = SPOTS;
    for (let i = 0; i < spots.length; i++) {
      const { x, z } = spots[i], y = terrainHeight(x, z), col = BLANKETS[i % BLANKETS.length];
      // towel: thin, slightly askew, with a folded stripe and a beach ball
      parts.push(box(2.6, 0.06, 2.2, x, y + 0.03, z, col, i * 0.37));
      parts.push(box(2.6, 0.03, 0.5, x, y + 0.07, z + 0.7, 0xffffff, i * 0.37));
      parts.push(sph(0.28, x - 0.9, y + 0.28, z + 0.8, i % 2 ? 0xe8403a : 0x2a8ad8, 1, 1, 1)); // beach ball
      // cool box with lid + two cups
      parts.push(box(0.55, 0.34, 0.4, x + 1.1, y + 0.17, z + 0.6, i % 2 ? 0x2a6ad8 : 0xe8403a));
      parts.push(box(0.58, 0.07, 0.43, x + 1.1, y + 0.38, z + 0.6, 0xf2f2f2));
      parts.push(cyl(0.06, 0.05, 0.16, x + 0.4, y + 0.2, z - 0.7, 0xf2e23a));
      parts.push(cyl(0.06, 0.05, 0.16, x + 0.65, y + 0.2, z - 0.6, 0xff8ad0));
      parts.push(box(0.5, 0.12, 0.5, x + 0.4, y + 0.12, z - 0.7, 0xf2e23a)); // plate under cups
      if (UMBRELLA_SPOTS.has(i)) { // umbrella only at 4 spots
        parts.push(cyl(0.05, 0.05, 2.4, x - 1.3, y + 1.2, z - 0.9, 0x8a6a46));
        parts.push(cone(1.7, 0.55, x - 1.3, y + 2.55, z - 0.9, col));
        parts.push(cyl(0.04, 0.04, 0.5, x - 1.3, y + 2.8, z - 0.9, 0x8a6a46));
      }
    }
    // perch pole + crossbar at the west edge of the strip
    const py = terrainHeight(PERCH.x, PERCH.z);
    parts.push(cyl(0.09, 0.11, PERCH.h, PERCH.x, py + PERCH.h / 2, PERCH.z, 0x6a4a2e));
    parts.push(box(1.6, 0.09, 0.09, PERCH.x, py + PERCH.h, PERCH.z, 0x6a4a2e));
    parts.push(box(0.5, 0.5, 0.5, PERCH.x + 2.2, py + 0.25, PERCH.z, 0x3f9a4d)); // spare crate by the perch
    glowParts.push(sph(0.16, PERCH.x, py + PERCH.h + 0.28, PERCH.z, 0xffe27a));
    glowParts.push(sph(0.09, PERCH.x - 0.8, py + PERCH.h + 0.12, PERCH.z, 0xffe27a));
    glowParts.push(sph(0.09, PERCH.x + 0.8, py + PERCH.h + 0.12, PERCH.z, 0xffe27a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.vcMat);
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const glowGeo = mergeGeometries(glowParts, false);
    glowParts.forEach((g) => g.dispose());
    if (glowGeo) {
      const glow = new THREE.Mesh(glowGeo, this.glowMat);
      glow.castShadow = false; glow.receiveShadow = false; glow.matrixAutoUpdate = false; glow.updateMatrix();
      this.group.add(glow);
    }
    // chip bags: one shared-inst box per ped, hidden once snatched
    for (const { x, z } of spots) {
      const y = terrainHeight(x, z);
      const h = inst.add('box', { x: x + 0.3, y: y + 0.32, z: z + 0.3, sx: 0.42, sy: 0.5, sz: 0.18, color: 0xf2c230, owner: this.group });
      h.setVisible(false); // chip bags appear only while a shift is live
      this.bagHandles.push(h);
    }
    this.ringHandles.push(inst.add('ringThin', { x: PERCH.x, y: py + 0.06, z: PERCH.z, scale: 1.4, color: 0x9dff8a, owner: this.group }));
  }

  /** At rest: only the GULLS sign and one 3 m ring at (262, 567) on dry sand. */
  private buildFront() {
    this.frontGroup.name = 'seagull-shift-front';
    props.add(this.frontGroup, 'sign', { x: FRONT_X, z: FRONT_Z, rotY: Math.PI, text: 'GULLS', color: 0xffd23f });
    this.frontRing = inst.add('ring', { x: FRONT_X, y: 0.05, z: FRONT_Z, scale: 1.5, color: 0xffd23f, owner: this.frontGroup });
    this.game.gfx.scene.add(this.frontGroup);
  }

  private buildGull() {
    // body + head + beak: one merged geometry, one InstancedMesh (count 1)
    const parts: THREE.BufferGeometry[] = [
      sph(0.42, 0, 0, 0, 0xf4f0e6, 1, 0.8, 1.35),          // body
      sph(0.24, 0, 0.22, 0.5, 0xf4f0e6),                  // head
      cone(0.09, 0.4, 0, 0.2, 0.85, 0xe8a020, Math.PI / 2), // beak
      sph(0.05, 0.14, 0.3, 0.52, 0x222222), sph(0.05, -0.14, 0.3, 0.52, 0x222222), // eyes
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.gullBody = new THREE.InstancedMesh(geo ?? new THREE.BoxGeometry(0.5, 0.4, 1), this.vcMat, 1);
    this.gullBody.castShadow = false; this.gullBody.visible = false;
    this.gullBody.setMatrixAt(0, new THREE.Matrix4().identity());
    this.gullBody.instanceMatrix.needsUpdate = true;
    this.gull = new THREE.Group(); this.gull.name = 'seagull-player';
    this.gull.add(this.gullBody);
    const wingGeo = tint(flat(new THREE.BoxGeometry(1.05, 0.05, 0.42)), 0xe8e2d2);
    this.wingL = new THREE.Mesh(wingGeo, this.vcMat); this.wingL.position.set(0.6, 0.12, -0.05); this.wingL.visible = false;
    this.wingR = new THREE.Mesh(wingGeo, this.vcMat); this.wingR.position.set(-0.6, 0.12, -0.05); this.wingR.visible = false;
    this.gull.add(this.wingL, this.wingR);
    this.group.add(this.gull);
  }

  private buildCrumbs() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.crumbPos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xf2c230, size: 0.16, sizeAttenuation: true, transparent: true, opacity: 0.95 });
    this.crumbs = new THREE.Points(geo, mat);
    this.crumbs.visible = false; this.crumbs.frustumCulled = false;
    this.group.add(this.crumbs);
  }

  private buildPeds() {
    for (let i = 0; i < SPOTS.length; i++) {
      const { x, z } = SPOTS[i];
      const cop = i === 5; // one off-duty-lookalike cop on the strip: robbing him is hot
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(cop ? 'police' : 'beach', i % 2 === 1, () => 0.3 + i * 0.07));
      m.object.position.set(x, terrainHeight(x, z), z);
      m.object.rotation.y = i % 2 ? 0.7 : -0.5;
      m.whenReady.then(() => m.play(i % 2 ? 'sit' : 'idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ x, z, y: terrainHeight(x, z), cop, bag: true, model: m });
    }
  }

  private startShift() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player;
    this.active = true; if (!this.group.visible) this.group.visible = true; this.stolen = 0; this.gigPaid = false; this.timeLeft = SHIFT_TIME;
    this.heading = Math.atan2(262 - p.position.x, 580 - p.position.z); this.speed = 7; this.alt = 6;
    this.peds.forEach((q, i) => { q.bag = true; this.bagHandles[i]?.setVisible(true); });
    p.body.setEnabled(false); p.mesh.visible = false;
    p.position.set(p.position.x, terrainHeight(p.position.x, p.position.z) + this.alt, p.position.z);
    p.velocity.set(0, 0, 0);
    this.gull.visible = true; this.gullBody.visible = true; this.wingL.visible = this.wingR.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-shift', text: 'Seagull shift: snatch 6 chip bags' });
    this.game.hud.toast('SEAGULL SHIFT', `Snatch ${GOAL} chip bags - dive low with S`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private endShift(reason: 'time' | 'perch' | 'dead') {
    if (!this.active) return;
    this.active = false; // group visibility is recomputed in update(): never hide within 60 m of camera / player
    for (const h of this.bagHandles) h.setVisible(false);
    const p = this.game.player;
    const gy = terrainHeight(p.position.x, p.position.z);
    const px = reason === 'perch' ? PERCH.x + 1.2 : p.position.x, pz = reason === 'perch' ? PERCH.z : p.position.z;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: px, y: gy + PlayerHalf(), z: pz }, true);
    p.position.set(px, gy, pz); p.velocity.set(0, 0, 0); p.facing = this.heading; p.mesh.visible = true;
    this.gull.visible = false; this.gullBody.visible = this.wingL.visible = this.wingR.visible = false;
    this.setHud('');
    if (this.stolen > this.bestStolen) { this.bestStolen = this.stolen; try { localStorage.setItem('havocbay-seagull', JSON.stringify({ best: this.stolen })); } catch { /* private mode */ } }
    this.game.bus.emit('mission', { kind: reason === 'dead' ? 'fail' : 'pass', id: 'seagull-shift' });
    if (reason === 'perch') this.game.hud.toast('PERCHED', `Shift over - ${this.stolen} bags stolen`);
    else if (reason === 'dead') this.game.hud.toast('SHIFT OVER', 'You hit the sand');
    else this.game.hud.toast('TIME UP', `Shift over - ${this.stolen} bags stolen`);
  }

  private snatch(q: Picnic, idx: number) {
    q.bag = false; this.bagHandles[idx]?.setVisible(false);
    this.stolen++; this.burstCrumbs(q.x, q.y + 1, q.z);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seagull chip snatch' });
    if (q.cop) {
      try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
      this.game.hud.toast('COP ROBBED', `+${PAY.petty} dollars - and a star!`);
      this.game.bus.emit('crime', { kind: 'seagullCopRob', heat: 0, position: this.game.player.position.clone() });
    } else {
      this.game.hud.toast('CHIPS SNATCHED', `${this.stolen}/${GOAL} - +${PAY.petty} dollars`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.35, position: this.game.player.position.clone() });
    if (this.stolen >= GOAL && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seagull shift bonus' });
      this.game.hud.toast('SHIFT BONUS', `${GOAL} bags - +${PAY.gig} dollars`);
    }
  }

  private burstCrumbs(x: number, y: number, z: number) {
    for (let k = 0; k < 14; k++) {
      const i = this.crumbHead; this.crumbHead = (this.crumbHead + 1) % 120;
      this.crumbPos[i * 3] = x; this.crumbPos[i * 3 + 1] = y; this.crumbPos[i * 3 + 2] = z;
      this.crumbVel[i * 3] = (Math.random() - 0.5) * 2.4; this.crumbVel[i * 3 + 1] = 1.2 + Math.random() * 1.6; this.crumbVel[i * 3 + 2] = (Math.random() - 0.5) * 2.4;
      this.crumbLife[i] = 0.7;
    }
    this.crumbs.visible = true;
  }

  private updateCrumbs(dt: number) {
    if (!this.crumbs.visible) return;
    let any = false;
    for (let i = 0; i < 120; i++) {
      if (this.crumbLife[i] <= 0) continue;
      any = true; this.crumbLife[i] -= dt;
      this.crumbVel[i * 3 + 1] -= 5 * dt;
      this.crumbPos[i * 3] += this.crumbVel[i * 3] * dt;
      this.crumbPos[i * 3 + 1] += this.crumbVel[i * 3 + 1] * dt;
      this.crumbPos[i * 3 + 2] += this.crumbVel[i * 3 + 2] * dt;
      if (this.crumbLife[i] <= 0) this.crumbPos[i * 3 + 1] = -10;
    }
    if (!any) { this.crumbs.visible = false; return; }
    (this.crumbs.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if ((this.game.gfx.camera.position.x - CX) ** 2 + (this.game.gfx.camera.position.z - CZ) ** 2 > 300 * 300) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const p = this.game.player;
    // Standing strip shows while a shift is live, or whenever the camera / player ride is within 60 m,
    // so the perch and picnic props read on approach; hide only when both are beyond 60 m.
    const show = this.active || dx * dx + dz * dz < 60 * 60 || (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 60 * 60;
    if (this.group.visible !== show) this.group.visible = show;
    this.updateCrumbs(dt);
    if (!this.active && !this.game.dead && !p.vehicle) {
      const pd = (p.position.x - FRONT_X) ** 2 + (p.position.z - FRONT_Z) ** 2;
      if (pd < 12 * 12) {
        (this.game as any).interact?.offer({
          id: 'seagull-shift', x: FRONT_X, y: 1, z: FRONT_Z, r: 12, priority: 3,
          label: `Seagull shift - snatch ${GOAL} chip bags for ${PAY.gig} dollars`,
          act: () => this.startShift(),
        });
        this.frameBlipsPush();
      }
    }
    // picnic peds animate while the strip is shown and someone is watching
    if (show && dx * dx + dz * dz < 140 * 140) for (const q of this.peds) q.model.update(dt);
    if (!this.active) return;
    if (this.game.dead) { this.endShift('dead'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift('time'); return; }
    const inp = this.game.input;
    const diving = inp.down('KeyS');
    this.heading += inp.axis('KeyA', 'KeyD') * 1.9 * dt;
    const fwd = inp.down('KeyW') ? 9 : diving ? 3.6 : 7;
    this.speed += (fwd - this.speed) * Math.min(1, dt * 2.2);
    const targetAlt = diving ? 3.2 : 6 + Math.sin(this.game.time * 1.4) * 1.2;
    this.alt += (targetAlt - this.alt) * Math.min(1, dt * 2.5);
    const ground = terrainHeight(p.position.x, p.position.z);
    p.position.x += Math.sin(this.heading) * this.speed * dt;
    p.position.z += Math.cos(this.heading) * this.speed * dt;
    p.position.x = THREE.MathUtils.clamp(p.position.x, 216, 312);
    p.position.z = THREE.MathUtils.clamp(p.position.z, 544, 612);
    p.position.y = terrainHeight(p.position.x, p.position.z) + this.alt;
    p.facing = this.heading; p.velocity.set(0, 0, 0);
    p.body.setTranslation({ x: p.position.x, y: p.position.y + PlayerHalf(), z: p.position.z }, false);
    const bank = Math.sin(this.game.time * 6) * 0.08;
    if (p.position.x !== this.lastGullX || p.position.y !== this.lastGullY || p.position.z !== this.lastGullZ) {
      this.lastGullX = p.position.x; this.lastGullY = p.position.y; this.lastGullZ = p.position.z;
      this.gull.position.set(p.position.x, p.position.y, p.position.z);
    }
    if (this.heading !== this.lastGullYaw || bank !== this.lastGullBank) {
      this.lastGullYaw = this.heading; this.lastGullBank = bank;
      this.gull.rotation.set(0, this.heading, bank);
    }
    const flap = Math.sin(this.game.time * 11) * 0.55;
    if (flap !== this.lastFlap) { this.lastFlap = flap; this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap; }
    // snatch: low over a picnic ped with a bag still on it
    if (this.alt < 4.4) {
      for (let i = 0; i < this.peds.length; i++) {
        const q = this.peds[i];
        if (!q.bag) continue;
        if ((p.position.x - q.x) ** 2 + (p.position.z - q.z) ** 2 < 2.4 * 2.4) this.snatch(q, i);
      }
      this.scanCd -= dt;
      if (this.scanCd <= 0) {
        this.scanCd = 0.15;
        const peds = (this.game as any).pedestrians?.peds as { position: THREE.Vector3; kind?: string; alive?: boolean }[] | undefined;
        if (peds && this.worldCopCd <= 0) {
          for (const w of peds) {
            if (w.kind !== 'police' || w.alive === false) continue;
            if ((p.position.x - w.position.x) ** 2 + (p.position.z - w.position.z) ** 2 < 2.4 * 2.4) {
              this.worldCopCd = 5;
              try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
              this.game.hud.toast('COP SNATCH', 'A patrol officer saw that - wanted up');
              break;
            }
          }
        }
      }
    }
    this.worldCopCd -= dt;
    // perch: dive onto the pole, or use the offer
    if ((p.position.x - PERCH.x) ** 2 + (p.position.z - PERCH.z) ** 2 < 2.2 * 2.2 && this.alt < 3.4) { this.endShift('perch'); return; }
    if ((p.position.x - PERCH.x) ** 2 + (p.position.z - PERCH.z) ** 2 < 8 * 8) {
      (this.game as any).interact?.offer({
        id: 'seagull-perch', x: PERCH.x, y: 1, z: PERCH.z, r: 8, priority: 4,
        label: `Perch up - end shift (${this.stolen} bags)`, act: () => this.endShift('perch'),
      });
    }
    this.setHud(`SEAGULL SHIFT  ${Math.ceil(this.timeLeft)}s   bags ${this.stolen}/${GOAL}   best ${Math.max(this.bestStolen, this.stolen)}`);
    if (this.stolen >= GOAL) this.setHud(`SEAGULL SHIFT  ${Math.ceil(this.timeLeft)}s   bags ${this.stolen}/${GOAL} - bonus banked, keep diving`);
  }

  private frameBlipsPush() { this.game.frameBlips.push(this.blip); }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, flying: this.active, stolen: this.stolen, timeLeft: Math.max(0, Math.round(this.timeLeft)), best: this.bestStolen }; }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; const p = this.game.player; p.body.setEnabled(true); p.mesh.visible = true; }
    this.hud?.remove();
    this.frontRing?.remove(); this.game.gfx.scene.remove(this.frontGroup);
    for (const h of this.bagHandles) h.remove();
    for (const h of this.ringHandles) h.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); const pts = o as THREE.Points; if (pts.isPoints) { pts.geometry.dispose(); (pts.material as THREE.Material).dispose(); } });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seagullShift;
  }
}

function PlayerHalf() { return 0.89; }
