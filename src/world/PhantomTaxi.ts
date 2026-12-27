/**
 * S226 — The Phantom Taxi. A translucent ghost cab that only drives at
 * 03:00–04:30, circling the downtown grid and leaving a mist trail. Press E
 * at the cab for a 15 dollar ride: it glides you to 3 haunted drops in
 * order (the pier head, the lighthouse path, the sewer ladder). Hold E for
 * 2 s at each to collect an ectoplasm orb; all 3 pays 200–400 dollars.
 * A missed drop scares the passenger and ends the ride unpaid.
 * Cab = 1 merged mesh (flicker shader), mist + headlight motes = 1 Points
 * draw, orbs = 1 InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const START_H = 3, END_H = 4.5, FARE = 15, RIDE_SECS = 180, MAX_DIST = 600;
const HOLD_SECS = 2, DWELL_SECS = 7, COLLECT_R = 7, SPEED = 7, RIDE_SPEED = 15;
const HOME = { x: -41, z: -41 };
// Slow downtown loop, right-hand grid roads around the home block.
const LOOP: { x: number; z: number }[] = [
  { x: -41, z: -41 }, { x: 41, z: -41 }, { x: 41, z: 41 }, { x: -41, z: 41 },
];
interface Drop { name: string; x: number; z: number; }
const DROPS: Drop[] = [
  { name: 'The Pier Head', x: 262, z: 640 },
  { name: 'The Lighthouse Path', x: -154, z: 1936 },
  { name: 'The Sewer Ladder', x: 82, z: -369 },
];
const MIST_N = 420;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).rotateX(Math.PI / 2).translate(x, y, z), hex);
}
const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));

export class PhantomTaxi implements System {
  private cab = new THREE.Group();
  private cabMesh!: THREE.Mesh;
  private mist!: THREE.Points;
  private orbs!: THREE.InstancedMesh;
  private headLight = new THREE.PointLight(0x9fe8ff, 0, 26, 1.8);
  private hint: HTMLDivElement;
  private x = HOME.x; private z = HOME.z; private y = 0.7; private yaw = Math.PI / 2;
  private loopIdx = 1; private mistSpawn = 0; private phase = 0;
  private mistPos = new Float32Array(MIST_N * 3);
  private mistVel = new Float32Array(MIST_N * 3);
  private mistLife = new Float32Array(MIST_N);
  private mistCursor = 0;
  private riding = false; private dropIdx = 0; private orbsGot = 0;
  private rideLeft = 0; private dwell = 0; private hold = 0;
  private announced = false; private inWindow = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private shader: any = null;

  constructor(private game: Game) {
    (game as any).phantomTaxi = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8e6ff;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildCab();
    this.buildMist();
    this.buildOrbs();
    this.game.gfx.scene.add(this.cab, this.mist, this.orbs, this.headLight);
    this.cab.visible = false; this.mist.visible = false; this.orbs.visible = false;
    for (let i = 0; i < MIST_N; i++) this.mistPos[i * 3 + 1] = -60;
  }

  debug() {
    return {
      active: this.riding || this.inWindow, visible: this.cab.visible, riding: this.riding,
      orbs: this.orbsGot, drop: this.riding ? this.dropIdx : -1,
      x: +this.x.toFixed(1), z: +this.z.toFixed(1), inWindow: this.inWindow,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private buildCab() {
    const parts: THREE.BufferGeometry[] = [];
    const GHOST = 0x8fd8ff, BODY = 0xb8e6ff, DARK = 0x2a4a5e, CHECK = 0x2b2b30, LAMP = 0xfff2b0;
    parts.push(box(0, 0.55, 0, 1.9, 0.55, 4.6, BODY)); // body (forward +Z)
    parts.push(box(0, 0.78, -0.35, 1.75, 0.18, 3.4, CHECK)); // checker band
    parts.push(box(0, 1.12, -0.55, 1.6, 0.55, 2.4, GHOST)); // cabin
    parts.push(box(0, 1.42, -0.45, 1.2, 0.12, 1.5, LAMP)); // roof sign
    parts.push(box(0, 0.78, 2.42, 1.7, 0.3, 0.08, LAMP)); // headlight bar
    parts.push(box(-0.65, 0.75, 2.42, 0.35, 0.22, 0.06, LAMP));
    parts.push(box(0.65, 0.75, 2.42, 0.35, 0.22, 0.06, LAMP));
    parts.push(box(0, 0.75, -2.42, 1.7, 0.26, 0.06, 0xff5a4a)); // tail lamps
    for (const sx of [-0.85, 0.85]) for (const sz of [-1.5, 1.5])
      parts.push(cyl(sx, 0.32, sz, 0.34, 0.24, DARK)); // ghost wheels
    parts.push(box(0, 0.18, 0, 1.7, 0.12, 4.2, 0x3a6a88)); // underglow skirt
    const geo = mergeGeometries(parts, false)!;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, transparent: true, opacity: 0.55, roughness: 0.25, metalness: 0.1,
      emissive: 0x3aa0cc, emissiveIntensity: 0.5, depthWrite: false,
    });
    mat.onBeforeCompile = (s) => {
      this.shader = s;
      s.uniforms.uTime = { value: 0 };
      s.fragmentShader = 'uniform float uTime;\n' + s.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= 0.72 + 0.28 * sin(uTime * 9.0 + gl_FragCoord.x * 0.11 + gl_FragCoord.y * 0.07);');
    };
    this.cabMesh = new THREE.Mesh(geo, mat);
    this.cabMesh.name = 'phantom-taxi'; this.cabMesh.frustumCulled = false;
    this.cab.add(this.cabMesh);
  }

  private buildMist() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.mistPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mist = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x9fe8ff, size: 2.4, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    }));
    this.mist.name = 'phantom-taxi-mist'; this.mist.frustumCulled = false;
  }

  private buildOrbs() {
    this.orbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.35, 12, 9),
      new THREE.MeshBasicMaterial({ color: 0x7ff2ff, transparent: true, opacity: 0.95 }), DROPS.length);
    this.orbs.name = 'phantom-taxi-orbs'; this.orbs.frustumCulled = false;
    for (let i = 0; i < DROPS.length; i++) this.tmp.setHex(0x7ff2ff), this.orbs.setColorAt(i, this.tmp);
    if (this.orbs.instanceColor) this.orbs.instanceColor.needsUpdate = true;
  }

  private spawnMist(x: number, y: number, z: number, spread: number, life: number) {
    const i = this.mistCursor; this.mistCursor = (i + 1) % MIST_N;
    this.mistPos[i * 3] = x + (Math.random() - 0.5) * spread;
    this.mistPos[i * 3 + 1] = y + (Math.random() - 0.5) * spread * 0.5;
    this.mistPos[i * 3 + 2] = z + (Math.random() - 0.5) * spread;
    this.mistVel[i * 3] = (Math.random() - 0.5) * 1.2 - Math.sin(this.yaw) * 0.6;
    this.mistVel[i * 3 + 1] = 0.35 + Math.random() * 0.4;
    this.mistVel[i * 3 + 2] = (Math.random() - 0.5) * 1.2 - Math.cos(this.yaw) * 0.6;
    this.mistLife[i] = life;
  }

  private steerTo(tx: number, tz: number, speed: number, dt: number): boolean {
    const dx = tx - this.x, dz = tz - this.z, d = Math.hypot(dx, dz);
    if (d < 0.001) return true;
    let want = Math.atan2(dx, dz);
    let diff = want - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.yaw += Math.max(-3.2 * dt, Math.min(3.2 * dt, diff));
    const sp = Math.min(speed, d > 1 ? speed : Math.max(0.5, d));
    this.x += Math.sin(this.yaw) * sp * dt;
    this.z += Math.cos(this.yaw) * sp * dt;
    return d < 6;
  }

  private board() {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'TOO POOR', small: `The phantom fare is ${FARE} dollars` }); return;
    }
    this.game.bus.emit('cash', { amount: -FARE, reason: 'phantom taxi fare' });
    this.riding = true; this.dropIdx = 0; this.orbsGot = 0; this.rideLeft = RIDE_SECS;
    this.dwell = 0; this.hold = 0;
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'phantom-taxi', text: `Glide to ${DROPS[0].name}` });
    this.game.bus.emit('ghost', { kind: 'start', position: { x: this.x, y: this.y, z: this.z }, stop: 0 });
    this.game.bus.emit('toast', { big: 'THE PHANTOM TAXI', small: `Hold E for ${HOLD_SECS} s at each haunted drop. Miss one and the ride ends.` });
  }

  private collectOrb() {
    const d = DROPS[this.dropIdx];
    this.orbsGot++;
    this.game.bus.emit('ghost', { kind: 'orb', position: { x: d.x, y: this.ground(d.x, d.z) + 1.4, z: d.z }, stop: this.dropIdx });
    this.game.bus.emit('toast', { big: `ECTOPLASM ORB · ${d.name.toUpperCase()}`, small: `Orbs: ${this.orbsGot} / 3` });
    this.dropIdx++; this.dwell = 0; this.hold = 0;
    if (this.dropIdx >= DROPS.length) this.finish(true);
    else this.game.bus.emit('mission', { kind: 'objective', id: 'phantom-taxi', text: `Next: ${DROPS[this.dropIdx].name}` });
  }

  private scare() {
    const d = DROPS[this.dropIdx];
    this.game.shake += 0.6;
    this.game.bus.emit('ghost', { kind: 'scared', position: { x: d.x, y: this.ground(d.x, d.z) + 1.4, z: d.z }, stop: this.dropIdx });
    this.game.bus.emit('toast', { big: 'THE PASSENGER SCREAMS', small: `You missed ${d.name}. The cab dissolves.` });
    this.endRide(false);
  }

  private finish(won: boolean) {
    if (!won) { this.endRide(false); return; }
    const pay = 200 + Math.floor(Math.random() * 201);
    this.game.bus.emit('cash', { amount: pay, reason: 'phantom taxi ride' });
    try { (this.game as any).missions?.progress?.addRespect(25); } catch { /* no progression yet */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'phantom-taxi', text: `+$${pay}` });
    this.game.bus.emit('toast', { big: 'ALL THREE ORBS', small: `+${pay} dollars · +25 respect · the cab thanks you` });
    this.endRide(true);
  }

  private endRide(_kept: boolean) {
    this.riding = false; this.dwell = 0; this.hold = 0;
    this.game.bus.emit('ghost', { kind: 'end', position: { x: this.x, y: this.y, z: this.z }, stop: this.dropIdx });
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    // Set the passenger down beside the cab (side offset in cab space).
    const sx = this.x + Math.cos(this.yaw) * 3, sz = this.z - Math.sin(this.yaw) * 3;
    this.game.player.body.setTranslation({ x: sx, y: this.ground(sx, sz) + 1.2, z: sz }, true);
    this.game.player.facing = this.yaw;
    this.game.player.mesh.rotation.set(0, this.yaw, 0);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    const inWindow = tod >= START_H && tod < END_H;
    if (inWindow && !this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'THE PHANTOM TAXI', small: `03:00–04:30 · it waits at (-41, -41). Press E to ride for ${FARE} dollars` });
    }
    if (!inWindow && this.announced) this.announced = false;
    if (!inWindow) {
      if (this.riding) this.endRide(false);
      this.inWindow = false; this.cab.visible = false; this.mist.visible = false; this.orbs.visible = false;
      this.headLight.intensity = 0; this.hint.style.opacity = '0'; return;
    }
    this.inWindow = true;
    const dPlayer = Math.hypot(p.x - this.x, p.z - this.z);
    const nearPlayer = this.riding || dPlayer < MAX_DIST;
    this.cab.visible = true; this.mist.visible = true;
    this.orbs.visible = this.riding;
    this.headLight.position.set(this.x + Math.sin(this.yaw) * 2.6, this.y + 0.8, this.z + Math.cos(this.yaw) * 2.6);
    this.headLight.intensity = 7;

    // Drive: downtown loop when idle, drop-to-drop when riding.
    if (!this.riding) {
      const w = LOOP[this.loopIdx];
      if (this.steerTo(w.x, w.z, SPEED, dt)) this.loopIdx = (this.loopIdx + 1) % LOOP.length;
    } else {
      this.rideLeft -= dt;
      if (this.rideLeft <= 0) { this.game.bus.emit('toast', { big: 'THE CAB FADES', small: 'The ride ran out of midnight.' }); this.endRide(false); }
      else {
        const d = DROPS[this.dropIdx];
        if (this.dwell > 0) {
          this.dwell -= dt;
          // Hold E beside the drop to gather the orb.
          const nearDrop = Math.hypot(p.x - d.x, p.z - d.z) < COLLECT_R;
          if (this.game.input.down('KeyE') && nearDrop && !this.game.player.vehicle) {
            this.hold += dt;
            if (this.hold >= HOLD_SECS) this.collectOrb();
          } else this.hold = Math.max(0, this.hold - dt * 2);
          if (this.dwell <= 0 && this.riding && this.dropIdx < DROPS.length) this.scare();
        } else if (this.steerTo(d.x, d.z, RIDE_SPEED, dt)) {
          this.dwell = DWELL_SECS;
          this.game.bus.emit('toast', { big: d.name.toUpperCase(), small: `Hold E for ${HOLD_SECS} s to take the orb` });
        }
      }
    }
    this.phase += dt;
    this.y = this.ground(this.x, this.z) + 0.45 + Math.sin(t * 1.8) * 0.09;
    this.cab.position.set(this.x, this.y, this.z);
    this.cab.rotation.set(0, this.yaw, Math.sin(t * 1.3) * 0.012);
    this.cabMesh.visible = this.cab.visible;
    if (this.shader) this.shader.uniforms.uTime.value = t;

    // Mist plume behind the cab + faint motes ahead of the headlights.
    if (nearPlayer) {
      this.mistSpawn += dt * 26;
      while (this.mistSpawn >= 1) {
        this.mistSpawn -= 1;
        this.spawnMist(this.x - Math.sin(this.yaw) * 2.4, this.y + 0.2, this.z - Math.cos(this.yaw) * 2.4, 1.1, 2.2 + Math.random() * 1.2);
        if (Math.random() < 0.35) this.spawnMist(this.x + Math.sin(this.yaw) * 3.2, this.y + 0.5, this.z + Math.cos(this.yaw) * 3.2, 0.6, 0.8);
      }
      for (let i = 0; i < MIST_N; i++) {
        if (this.mistLife[i] <= 0) continue;
        this.mistLife[i] -= dt;
        if (this.mistLife[i] <= 0) { this.mistPos[i * 3 + 1] = -60; continue; }
        this.mistPos[i * 3] += this.mistVel[i * 3] * dt;
        this.mistPos[i * 3 + 1] += this.mistVel[i * 3 + 1] * dt;
        this.mistPos[i * 3 + 2] += this.mistVel[i * 3 + 2] * dt;
      }
      (this.mist.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
    // Orbs bob at the drops while riding.
    if (this.riding) {
      for (let i = 0; i < DROPS.length; i++) {
        const d = DROPS[i];
        const sc = i < this.dropIdx ? 0.001 : 1;
        this.pos.set(d.x, this.ground(d.x, d.z) + 1.4 + Math.sin(t * 2.2 + i * 1.3) * 0.2, d.z);
        this.quat.identity(); this.scl.set(sc, sc, sc);
        this.mat.compose(this.pos, this.quat, this.scl); this.orbs.setMatrixAt(i, this.mat);
      }
      this.orbs.instanceMatrix.needsUpdate = true;
      this.game.frameBlips.push({ x: DROPS[this.dropIdx].x, z: DROPS[this.dropIdx].z, color: '#7ff2ff', size: 10 + Math.sin(t * 4) * 3 });
    }

    // Carry the rider with the cab.
    if (this.riding) {
      this.game.player.body.setTranslation({ x: this.x, y: this.y + 0.55, z: this.z }, true);
      this.game.player.velocity.set(0, 0, 0);
      this.game.player.facing = this.yaw;
    }

    // Hint + boarding / hold progress.
    let action = '';
    if (this.riding) {
      const d = DROPS[this.dropIdx];
      action = this.dwell > 0
        ? `HOLD E — collect the orb · ${d.name} · ${Math.min(HOLD_SECS, this.hold).toFixed(1)} / ${HOLD_SECS} s · ${Math.ceil(this.dwell)}s left`
        : `GLIDING TO ${d.name.toUpperCase()} · ORBS ${this.orbsGot} / 3 · ${Math.ceil(this.rideLeft)}s`;
    } else if (!this.game.player.vehicle && dPlayer < 5) {
      action = `E — Ride the phantom taxi · ${FARE} dollars`;
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    if (!this.riding && !this.game.player.vehicle && dPlayer < 5 && this.game.input.pressed('KeyE')) this.board();
  }
}
