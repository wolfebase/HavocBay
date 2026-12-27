/**
 * S1178 - Gondola Race. Race the cable cars, trim the wind.
 * Hours 09:00-21:00 at the (-110, -369) terminal (suburbs park). On foot, hold the prompt to
 * board and ride hands-free west to (-146, -369): 4 blipped wind rings in order,
 * hold 1 s at each to trim the sail (PAY.petty each, double under 40 s of
 * race time). A gust every 25 s swings the gondola - trimming mid-gust costs
 * 10 s - and a rival gondola races the same cable (being overtaken costs 10 s).
 * Finish in 4 minutes for PAY.score. CableCars gondola positions are probed
 * via game.cableCars?.debug() first; no positions are exposed there, so the
 * merged gondola kit on the fallback (-110, -369) -> (-146, -369) line is used.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -110, CZ = -369;
const END_X = -146;
const HANG = 5.5, CABLE_Y = 18, SAG = 4;
const LIMIT = 240, RING_ZONE = 4, RING_R = 6;
const NEAR = 300;
const YAW = -Math.PI / 2; // +z -> -x along the cable

const RINGS: { x: number; z: number; d: number }[] = [
  { x: CX - 9, z: CZ, d: 9 }, { x: CX - 18, z: CZ, d: 18 },
  { x: CX - 27, z: CZ, d: 27 }, { x: CX - 34, z: CZ, d: 34 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  return tint(flat(g), hex);
}

export class GondolaRace implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private racing = false;
  private gondolas!: THREE.InstancedMesh;
  private hoops: InstHandle[] = [];
  private dummy = new THREE.Object3D();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: RINGS[0].z, color: '#ffd23f', size: 9 };
  private dist = 0; // player gondola distance along cable (m)
  private rivalDist = -1.5; // rival starts a touch behind
  private nextRing = 0;
  private raceT = 0;
  private boostT = 0;
  private gustT = 0; // seconds left in current gust
  private gustSec = 0; // 1 Hz counter
  private secAcc = 0;
  private overtaken = false;
  private rivalDone = false;
  private beatRival = false;
  private ringState = -1;

  constructor(private game: Game) {
    (game as any).gondolaRace = this;
    this.group.name = 'gondola-race';
    // Probe the real cable cars first (?. - may be streamed out on phones);
    // debug() exposes no gondola positions, so fall back to the kit below.
    try { const cc = (game as any).cableCars; if (cc?.debug) cc.debug(); } catch { /* fallback line */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildTerminals();
    this.buildGondolas();
    this.buildRings();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed && this.racing) this.endRace(false, 'You went down'); });
  }

  debug() {
    return {
      active: this.racing, visible: this.group.visible, ring: this.nextRing + 1,
      dist: +this.dist.toFixed(1), rivalDist: +this.rivalDist.toFixed(1),
      gust: this.gustT > 0, timeLeft: this.racing ? Math.max(0, Math.ceil(LIMIT - this.raceT)) : LIMIT,
      open: this.open(), beatRival: this.beatRival,
    };
  }

  busy() { return this.racing; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }

  private cablePoint(d: number, out: THREE.Vector3) {
    const u = d / (CX - END_X);
    out.set(CX - d, CABLE_Y - SAG * 4 * u * (1 - u), CZ);
    return out;
  }

  private buildTerminals() {
    const parts: THREE.BufferGeometry[] = [];
    const b = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, ry = 0) =>
      parts.push(part(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y, z), hex));
    for (const x of [CX, END_X]) {
      b(x, 1.2, CZ, 3.4, 2.4, 7, 0x3a4149);
      b(x, 2.6, CZ, 4, 0.2, 7.6, 0x22d8ff);
      b(x, 5.5, CZ, 0.35, 6.5, 0.35, 0x8a939c); b(x, 4.5, CZ - 3, 0.3, 9, 0.3, 0x8a939c); b(x, 4.5, CZ + 3, 0.3, 9, 0.3, 0x8a939c);
      b(x, 8.6, CZ, 0.3, 0.3, 7, 0x22d8ff);
      b(x + (x === CX ? 2 : -2), 1.6, CZ, 0.1, 1.1, 5.4, 0xffd9a0);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.name = 'gondola-race-terminals'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const pts: number[] = [];
    for (let i = 0; i < 12; i++) {
      const a = this.cablePoint((CX - END_X) * i / 12, this.dummy.position);
      const nxt = this.cablePoint((CX - END_X) * (i + 1) / 12, this.dummy.position.clone());
      pts.push(a.x, a.y, a.z, nxt.x, nxt.y, nxt.z);
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const cable = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: 0x66d9ff, transparent: true, opacity: 0.85 }));
    cable.name = 'gondola-race-cable'; cable.frustumCulled = false;
    this.group.add(cable);
    // Park dressing at the start terminal (41 m from every street line).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 4.4, text: 'GONDOLA RACE', color: 0x22d8ff });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ + 5, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 5, z: CZ + 5, rotY: 0.3 });
  }

  private gondolaGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.18, HANG, 0.18).translate(0, -HANG / 2, 0), 0x8a939c));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.16, 3.6).translate(0, -HANG + 1.3, 0), 0x8a939c));
    parts.push(part(new THREE.BoxGeometry(2.4, 2.2, 3.2).translate(0, -HANG + 1.1, 0), 0x22262e));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.35, 3.0).translate(0, -HANG + 1.25, 0), 0x9adfff));
    parts.push(part(new THREE.BoxGeometry(2.8, 0.18, 3.7).translate(0, -HANG + 2.3, 0), 0x3a4149));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.08, 3.4).translate(0, -HANG + 0.02, 0), 0x1a1d22));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.9, 2.4).translate(0, -HANG + 2.95, 0), 0xf2f0e8)); // sail
    parts.push(part(new THREE.BoxGeometry(0.08, 2.2, 0.08).translate(0, -HANG + 3.4, -1.1), 0x777d88));
    for (const sz of [-1.85, 1.85]) parts.push(part(new THREE.BoxGeometry(2.7, 0.1, 0.1).translate(0, -HANG + 2.15, sz), 0x22d8ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo!;
  }

  private buildGondolas() {
    this.gondolas = new THREE.InstancedMesh(this.gondolaGeometry(),
      mats.std({ vertexColors: true, roughness: 0.32, metalness: 0.5 }), 2);
    this.gondolas.name = 'gondola-race-gondolas';
    this.gondolas.frustumCulled = false; this.gondolas.castShadow = false;
    this.gondolas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const c = new THREE.Color();
    this.gondolas.setColorAt(0, c.setHex(0xffd23f));
    this.gondolas.setColorAt(1, c.setHex(0xff3aa8));
    if (this.gondolas.instanceColor) this.gondolas.instanceColor.needsUpdate = true;
    this.group.add(this.gondolas);
    this.place(0, 0, 0); this.place(1, -1.5, 0);
  }

  private place(i: number, d: number, roll: number) {
    const p = this.cablePoint(Math.max(0, d), this.dummy.position);
    this.dummy.position.copy(p);
    this.dummy.rotation.set(0, YAW, roll);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.gondolas.setMatrixAt(i, this.dummy.matrix);
    this.gondolas.instanceMatrix.needsUpdate = true;
  }

  private buildRings() {
    for (const r of RINGS) {
      this.hoops.push(inst.add('hoop', { x: r.x, y: CABLE_Y - HANG + 1.2, z: r.z, scale: 4.2, rotY: YAW, color: 0xffd23f, owner: this.group }));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRace() {
    if (this.racing || !this.open()) return;
    this.racing = true;
    this.dist = 0; this.rivalDist = -1.5; this.nextRing = 0; this.raceT = 0;
    this.boostT = 0; this.gustT = 0; this.gustSec = 0; this.secAcc = 0;
    this.overtaken = false; this.rivalDone = false; this.beatRival = false; this.ringState = -1;
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(CX, CABLE_Y - HANG + 0.94, CZ)); p.facing = YAW;
    this.game.bus.emit('mission', { kind: 'start', id: 'gondola-race', text: '4 wind rings before the rival gondola' });
    this.game.hud.toast('GONDOLA RACE', 'Ride hands-free - hold the prompt at each wind ring to trim the sail');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private endRace(finished: boolean, reason: string) {
    if (!this.racing) return;
    this.racing = false;
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(CX, 0, CZ + 3)); p.facing = YAW;
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'gondola-race', text: reason });
    if (finished) {
      this.beatRival = !this.rivalDone;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'gondola race' });
      if (this.beatRival) this.game.wanted?.addHeat(-25);
      this.game.hud.toast('RACE WON!', `${this.beatRival ? 'You beat the rival gondola - ' : 'Finished, but the rival got there first - '}+${PAY.score} dollars`);
    } else this.game.hud.toast('RACE OVER', reason);
    this.setHud('');
    this.place(0, 0, 0); this.place(1, -1.5, 0);
  }

  private trimRing() {
    if (!this.racing || this.nextRing >= RINGS.length) return;
    const i = this.nextRing;
    const fast = this.raceT < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.gustT > 0) {
      this.raceT += 10;
      this.game.hud.toast('GUST TRIM', `Trimmed mid-gust - +10s penalty (ring ${i + 1}/4)`);
      this.game.wanted?.addHeat(5);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'gondola ring trim' });
    this.game.hud.toast(`RING ${i + 1}/4 TRIMMED`, `+${pay} dollars${fast ? ' (double: under 40s)' : ''}`);
    this.boostT = 5;
    this.nextRing++;
    if (this.nextRing >= RINGS.length) { this.endRace(true, `4 rings in ${Math.round(this.raceT)}s`); return; }
    this.ringState = -1;
  }

  private updateRace(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRace(false, 'Race abandoned'); return; }
    this.raceT += dt;
    if (this.raceT >= LIMIT) { this.endRace(false, '4 minutes up - the rival kept the cable'); return; }
    // 1 Hz gust check
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc -= 1; this.gustSec++;
      if (this.gustSec % 25 === 0 && this.gustT <= 0) {
        this.gustT = 4;
        this.game.hud.toast('GUST!', 'The wind swings the gondola - do not trim mid-gust (-10s)');
        (g as any).audio?.play('/assets/audio/kenney-interface-sounds/slide_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 6, CZ - this.dist) });
      }
    }
    if (this.gustT > 0) this.gustT -= dt;
    // player speed: base, boost after a trim, crawl inside the next ring zone
    const inZone = this.nextRing < RINGS.length && Math.abs(this.dist - RINGS[this.nextRing].d) < RING_ZONE;
    let speed = this.boostT > 0 ? 1.55 : 1.1;
    if (this.boostT > 0) this.boostT -= dt;
    if (this.gustT > 0) speed *= 0.55;
    if (inZone) speed = Math.min(speed, 0.45);
    this.dist += speed * dt;
    if (this.dist >= CX - END_X) { this.dist = CX - END_X; this.endRace(true, `4 rings in ${Math.round(this.raceT)}s`); return; }
    // a ring the gondola sails past untrimmed is missed: +10s, move on
    while (this.nextRing < RINGS.length && this.dist > RINGS[this.nextRing].d + RING_ZONE) {
      this.raceT += 10;
      this.game.hud.toast(`RING ${this.nextRing + 1} MISSED`, 'You sailed past the wind ring - +10s, trim the next one');
      this.nextRing++; this.ringState = -1;
    }
    // rival: steady, gust-boosted, slows in ring zones like the player
    if (!this.rivalDone) {
      let rsp = this.gustT > 0 ? 1.5 : 1.15;
      for (const r of RINGS) if (Math.abs(this.rivalDist - r.d) < RING_ZONE) { rsp = Math.min(rsp, 0.45); break; }
      this.rivalDist += rsp * dt;
      if (this.rivalDist >= CX - END_X) {
        this.rivalDone = true;
        this.game.hud.toast('RIVAL FINISHED', 'The magenta gondola reached the far terminal first - finish for the score payout');
      }
    }
    if (this.rivalDist > this.dist + 0.5 && !this.overtaken && !this.rivalDone) {
      this.overtaken = true;
      this.raceT += 10;
      this.game.hud.toast('OVERTAKEN', 'The rival gondola pulled ahead - +10s penalty');
      this.game.wanted?.addHeat(10);
    } else if (this.dist > this.rivalDist + 1) this.overtaken = false;
    const roll = this.gustT > 0 ? Math.sin(this.raceT * 6) * 0.14 : Math.sin(this.raceT * 1.3) * 0.015;
    this.place(0, this.dist, roll);
    this.place(1, this.rivalDist, this.gustT > 0 ? Math.sin(this.raceT * 5 + 1) * 0.14 : 0);
    // carry the player in the cabin
    const gp = this.cablePoint(this.dist, this.dummy.position);
    p.body.setTranslation({ x: gp.x, y: gp.y - HANG + 0.94, z: gp.z }, true);
    p.velocity.set(0, 0, 0); p.facing = YAW;
    // trim offer at the next ring
    if (inZone) {
      const ring = RINGS[this.nextRing];
      const fast = this.raceT < 40;
      (g as any).interact?.offer({
        id: 'gondola-race-trim', x: ring.x, y: 12, z: ring.z, r: RING_R, priority: 8, hold: 1, vehicleOk: true,
        label: `Trim the sail at wind ring ${this.nextRing + 1}/4 - +${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double!)' : ''}${this.gustT > 0 ? ' - GUST, -10s' : ''}`,
        act: () => this.trimRing(),
      });
    }
    // ring hoop colours: next pulsing gold, done green, upcoming red
    const state = this.nextRing;
    if (state !== this.ringState) {
      this.ringState = state;
      for (let i = 0; i < this.hoops.length; i++) this.hoops[i].setColor(i < state ? 0x3cdc5a : i === state ? 0xffd23f : 0xff6a4d);
    }
    this.setHud(`GONDOLA RACE - RING ${Math.min(4, this.nextRing + 1)}/4 - ${Math.ceil(LIMIT - this.raceT)}s left${this.gustT > 0 ? ' - GUST!' : ''} - rival ${Math.max(0, this.rivalDist).toFixed(0)}m / you ${this.dist.toFixed(0)}m${this.rivalDone ? ' (rival done)' : ''}`);
    if (this.nextRing < RINGS.length) {
      this.blip.x = RINGS[this.nextRing].x; this.blip.z = RINGS[this.nextRing].z; this.blip.color = this.gustT > 0 ? '#ff9500' : '#ffd23f';
      g.frameBlips.push(this.blip);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near && !this.racing) return;
    if (this.racing) { this.updateRace(dt); return; }
    const p = g.player.position;
    if (near && !g.player.vehicle && !g.dead && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      if (!this.open()) {
        this.setHud('GONDOLA RACE CLOSED - races run 09:00-21:00');
      } else {
        this.setHud('');
        (g as any).interact?.offer({
          id: 'gondola-race-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
          label: `Board the gondola race - 4 wind rings, finish pays ${PAY.score} dollars`,
          act: () => this.startRace(),
        });
      }
    } else if (this.lastHud) this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.racing = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); const mat = m.material as THREE.Material; if (mat && !Array.isArray(mat)) { /* shared mats stay; only unique would be ours - none here */ } }
    });
    for (const h of this.hoops) h.remove();
    this.hoops.length = 0;
    this.hud?.remove();
    delete (this.game as any).gondolaRace;
  }
}
