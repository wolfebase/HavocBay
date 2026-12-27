/**
 * S3952 - Sunset Shore Kayak Race, eddy rebuild.
 * Coral arch on the dry sand at (82, 550), eddy swirl in the water at
 * (82, 560). The eddy turns on an 8 s cycle: while its flow runs south
 * (forward) a paddle bites and banks a clean paddle; against the swirl
 * a stroke costs 10 s. Six clean paddles in 120 s pay PAY.job for
 * PAY.petty. One merged arch, 3 kayaks in one InstancedMesh, one parked
 * car, one unique emissive material shared by the swirl and the arch
 * lamp, four materials total, six PropKit props.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 82, ARCH_Z = 550, EDDY_Z = 560, MAX_D = 300;
const LIMIT = 120, NEED = 6, PERIOD = 8;
const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler(); const _p = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1); const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
function kayakGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.SphereGeometry(0.5, 12, 8), 0xffffff, 0, 0.05, 0, 0, 0, 0, 0.55, 0.32, 2.3);
  part(p, new THREE.SphereGeometry(0.28, 8, 6), 0xffffff, 0, 0.08, 2.35, 0, 0, 0, 0.6, 0.35, 0.9);
  part(p, new THREE.SphereGeometry(0.28, 8, 6), 0xffffff, 0, 0.08, -2.35, 0, 0, 0, 0.6, 0.35, 0.9);
  part(p, new THREE.BoxGeometry(0.42, 0.14, 0.7), 0x1a1a1e, 0, 0.3, 0.1);
  part(p, new THREE.BoxGeometry(0.4, 0.5, 0.12), 0x1a1a1e, 0, 0.5, -0.32);
  part(p, new THREE.BoxGeometry(0.36, 0.55, 0.26), 0xffffff, 0, 0.58, 0.1);
  part(p, new THREE.SphereGeometry(0.15, 8, 6), 0xe8b88a, 0, 0.98, 0.1);
  part(p, new THREE.BoxGeometry(1.6, 0.05, 0.08), 0x6a4a2a, 0, 0.55, 0.55, 0, 0, 0.35);
  return mergeGeometries(p, false)!;
}

export class KayakRace implements System {
  static anchor = { x: CX, z: EDDY_Z, r: 40 };
  private group = new THREE.Group();
  private kayaks!: THREE.InstancedMesh;
  private swirl!: THREE.Group;
  private kitMat!: THREE.MeshStandardMaterial;
  private swirlMat!: THREE.MeshStandardMaterial;
  private kayakMat!: THREE.MeshStandardMaterial;
  private foamMat!: THREE.PointsMaterial;
  private foam!: THREE.Points;
  private foamPos!: Float32Array;
  private ring!: InstHandle;
  private arrow!: InstHandle;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement;
  private blip: Blip = { x: CX, z: EDDY_Z, color: '#2ee6d6', size: 8 };
  private visible = false; private disposed = false; private racing = false;
  private clean = 0; private elapsed = 0; private surge = 0; private prevW = false;
  private lastHud = ''; private lastPull = false; private rainF = 1;

  constructor(private game: Game) {
    (game as any).kayakRace = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 20px Rajdhani,sans-serif;color:#c8fff5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:nowrap';
    game.hud.region('bc').appendChild(this.hud);
    this.buildArch(); this.buildKayaks(); this.buildSwirl(); this.buildFoam(); this.buildProps(); this.buildCar();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  busy() { return this.racing; }

  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return -0.1; }
  private waterY(x: number, z: number): number { try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ } return -0.6; }

  private buildArch() {
    const gy = this.groundY(CX, ARCH_Z), p: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const px = CX + s * 6.5;
      part(p, new THREE.BoxGeometry(1.1, 5.6, 1.1), 0xff6a5e, px, gy + 2.8, ARCH_Z);
      part(p, new THREE.BoxGeometry(1.5, 0.35, 1.5), 0xe84f3f, px, gy + 0.18, ARCH_Z);
      part(p, new THREE.BoxGeometry(0.3, 3.4, 0.3), 0x2ee6d6, px - s * 0.85, gy + 1.7, ARCH_Z);
    }
    part(p, new THREE.BoxGeometry(14.6, 0.6, 0.6), 0xff6a5e, CX, gy + 5.7, ARCH_Z);
    part(p, new THREE.BoxGeometry(13.8, 0.4, 0.4), 0xe84f3f, CX, gy + 5.05, ARCH_Z);
    part(p, new THREE.BoxGeometry(12.6, 1.0, 0.12), 0x0e7a8a, CX, gy + 5.35, ARCH_Z - 0.05);
    part(p, new THREE.BoxGeometry(12.6, 0.14, 0.16), 0x2ee6d6, CX, gy + 5.92, ARCH_Z - 0.05);
    const geo = mergeGeometries(p, false)!; this.myGeos.push(geo);
    this.kitMat = mats.unique({ vertexColors: true, roughness: 0.7, metalness: 0.1 });
    const mesh = new THREE.Mesh(geo, this.kitMat); mesh.name = 'kayak-race-arch'; mesh.castShadow = true; mesh.receiveShadow = true;
    this.group.add(mesh);
    // Arch lamp bulb: same unique emissive material as the eddy swirl.
    this.swirlMat = mats.unique({ color: 0x2ee6d6, emissive: 0x2ee6d6, emissiveIntensity: 1.2, transparent: true, opacity: 0.9 });
    const lampGeo = new THREE.SphereGeometry(0.28, 10, 8); this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.swirlMat); lamp.position.set(CX + 6.5, gy + 5.1, ARCH_Z); lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildKayaks() {
    const geo = kayakGeo(); this.myGeos.push(geo);
    this.kayakMat = mats.std({ vertexColors: true, roughness: 0.6 });
    this.kayaks = new THREE.InstancedMesh(geo, this.kayakMat, 3);
    this.kayaks.name = 'kayak-race-kayaks'; this.kayaks.castShadow = true; this.kayaks.frustumCulled = false;
    this.kayaks.setColorAt(0, _c.setHex(0xff6a1a)); this.kayaks.setColorAt(1, _c.setHex(0x2ec4ff)); this.kayaks.setColorAt(2, _c.setHex(0xffd23e));
    if (this.kayaks.instanceColor) this.kayaks.instanceColor.needsUpdate = true;
    this.group.add(this.kayaks);
    this.ring = inst.add('ring', { x: CX, y: this.groundY(CX, ARCH_Z) + 0.06, z: ARCH_Z, scale: 1.5, color: 0x2ee6d6, owner: this.group });
  }

  private buildSwirl() {
    this.swirl = new THREE.Group(); this.swirl.name = 'kayak-race-eddy'; this.swirl.position.set(CX, this.waterY(CX, EDDY_Z) + 0.12, EDDY_Z);
    const ringGeo = new THREE.RingGeometry(3.5, 8, 28); ringGeo.rotateX(-Math.PI / 2); this.myGeos.push(ringGeo);
    const discGeo = new THREE.CircleGeometry(3.5, 24); discGeo.rotateX(-Math.PI / 2); this.myGeos.push(discGeo);
    const r = new THREE.Mesh(ringGeo, this.swirlMat); const d = new THREE.Mesh(discGeo, this.swirlMat);
    d.name = 'eddy-disc'; this.swirl.add(r, d);
    this.group.add(this.swirl);
    this.arrow = inst.add('cone', { x: CX, y: this.waterY(CX, EDDY_Z) + 1.6, z: EDDY_Z, scale: 1.6, color: 0x2ee6d6, owner: this.group });
    this.arrow.setVisible(false);
  }

  private buildFoam() {
    const N = 48; this.foamPos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { this.foamPos[i * 3] = CX - 8 + ((i * 37) % 17); this.foamPos[i * 3 + 1] = 0; this.foamPos[i * 3 + 2] = EDDY_Z - 8 + ((i * 53) % 17); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3)); this.myGeos.push(geo);
    this.foamMat = new THREE.PointsMaterial({ color: 0x9ff5ec, size: 0.6, transparent: true, opacity: 0.7, depthWrite: false });
    this.foam = new THREE.Points(geo, this.foamMat); this.foam.frustumCulled = false; this.group.add(this.foam);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: this.groundY(CX, ARCH_Z) + 6.6, z: ARCH_Z, text: 'KAYAK', color: 0x2ee6d6 });
    props.add(this.group, 'lamp', { x: 68, z: 548, color: 0xffd23e });
    props.add(this.group, 'floodlight', { x: 96, z: 548, color: 0x2ee6d6 });
    props.add(this.group, 'stall', { x: 69, z: 552, rotY: 0.5, text: 'EDDY PADDLE', color: 0x2ee6d6 });
    props.add(this.group, 'cones', { x: 74, z: 546, color: 0xff6a5e });
    props.add(this.group, 'barrier', { x: 90, z: 546, rotY: -0.3, color: 0xffd23e });
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(96, 0.9, 542), -0.4, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  // Eddy flow angle: 0 = south (forward, +z), PI = north (against).
  private flowAngle(): number { return (this.game.time * (2 * Math.PI / PERIOD) * this.rainF) % (2 * Math.PI); }
  private pullNow(): boolean { return Math.cos(this.flowAngle()) > 0.3; }

  private startRace() {
    if (this.racing) return;
    if (!charge(this.game, PAY.petty, 'Eddy Paddle race')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.racing = true; this.clean = 0; this.elapsed = 0; this.surge = 0;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(CX, this.waterY(CX, EDDY_Z), EDDY_Z));
    this.game.player.facing = 0;
    this.game.bus.emit('toast', { big: 'EDDY PADDLE - GO!', small: `Paddle only on the turquoise pull - 6 clean, ${LIMIT} s` });
    this.setHud('');
  }

  private paddle() {
    if (!this.racing) return;
    if (this.pullNow()) {
      this.clean++; this.surge = 2.4;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, EDDY_Z) });
      this.game.hud.toast(`PADDLE ${this.clean} / ${NEED}`, 'On the pull - clean!');
      if (this.clean >= NEED) this.endRace(true);
    } else {
      this.elapsed += 10; this.surge = -1.2;
      this.game.shake += 0.15;
      this.game.hud.toast('AGAINST THE SWIRL', '+10 seconds - wait for the pull');
      if (this.elapsed >= LIMIT) this.endRace(false);
    }
  }

  private endRace(win: boolean) {
    this.racing = false;
    const g = this.game;
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    g.player.teleport(new THREE.Vector3(CX, this.groundY(CX, 548), 548));
    if (win) {
      g.bus.emit('cash', { amount: PAY.job, reason: 'Eddy Paddle kayak race' });
      g.bus.emit('mission', { kind: 'pass', id: 'kayak-eddy' });
      g.hud.toast('EDDY BANKED', `${PAY.job} dollars - 6 clean paddles`);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'kayak-eddy' });
      g.hud.toast('TIME - THE EDDY WINS', 'Ride the pull next time');
    }
    this.setHud('');
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    this.rainF = (g as any).weather?.raining === true ? 1.3 : 1;
    const pull = this.pullNow();
    if (pull !== this.lastPull) {
      this.lastPull = pull;
      this.swirlMat.emissive.setHex(pull ? 0x2ee6d6 : 0xff6a5e);
      this.swirlMat.color.setHex(pull ? 0x2ee6d6 : 0xff6a5e);
    }
    this.swirlMat.emissiveIntensity = pull ? 1.3 : 0.35;
    this.visible = (p.x - CX) ** 2 + (p.z - EDDY_Z) ** 2 < MAX_D * MAX_D || this.racing;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    if (!g.player.vehicle && !g.dead) {
      if (!this.racing && (p.x - CX) ** 2 + (p.z - ARCH_Z) ** 2 < 16)
        (g as any).interact?.offer({ id: 'kayak-eddy-start', x: CX, y: 1, z: ARCH_Z, r: 4, priority: 5, label: `EDDY PADDLE - ${PAY.petty} dollars`, act: () => this.startRace() });
      if (this.racing)
        (g as any).interact?.offer({ id: 'kayak-eddy-paddle', x: CX, y: 1, z: EDDY_Z, r: 6, priority: 6, label: pull ? 'PADDLE - ON THE PULL!' : 'PADDLE - AGAINST (wait)', act: () => this.paddle() });
    }
    if ((p.x - CX) ** 2 + (p.z - EDDY_Z) ** 2 < MAX_D * MAX_D) g.frameBlips.push(this.blip);
    // Swirl turns; disc counter-turns so the vortex reads even at rest.
    this.swirl.rotation.y += dt * (pull ? 1.6 : -1.1) * this.rainF;
    const disc = this.swirl.children[1]; if (disc) disc.rotation.y -= dt * 2.2;
    const phi = this.flowAngle();
    this.arrow.setVisible(this.racing);
    if (this.racing) {
      this.elapsed += dt;
      this.surge = Math.max(-1.2, Math.min(2.4, this.surge - Math.sign(this.surge || 1) * dt * 2.2));
      const kx = CX + Math.sin(phi * 0.5) * 0.6, kz = EDDY_Z + Math.cos(phi) * 0.4 + this.surge;
      g.player.teleport(new THREE.Vector3(kx, this.waterY(kx, kz) + 0.15, kz));
      g.player.facing = 0;
      const w = g.input.down('KeyW'); if (w && !this.prevW) this.paddle(); this.prevW = w;
      if (this.racing && this.elapsed >= LIMIT) this.endRace(false);
      else if (this.racing) {
        const left = Math.max(0, LIMIT - this.elapsed);
        this.setHud(`EDDY ${this.clean}/${NEED} - ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} - ${pull ? 'PULL! paddle now' : 'against - wait'}`);
      }
    } else this.setHud('');
    // Kayaks: 3 on the sand rack at rest; player kayak + 2 circling the eddy while racing.
    const gy = this.groundY(CX, ARCH_Z);
    for (let i = 0; i < 3; i++) {
      if (this.racing) {
        if (i === 0) { _p.set(CX + Math.sin(phi * 0.5) * 0.6, this.waterY(CX, EDDY_Z) + 0.08, EDDY_Z + Math.cos(phi) * 0.4 + this.surge); _e.set(0, 0, 0); }
        else { const a = g.time * 0.35 + (i - 1) * Math.PI; _p.set(CX + Math.sin(a) * 6, this.waterY(CX, EDDY_Z) + 0.08, EDDY_Z + Math.cos(a) * 6); _e.set(0, a, 0); }
      } else {
        _p.set(CX - 4 + i * 4, gy + 0.1, ARCH_Z + 2); _e.set(0, -0.2 + i * 0.25, 0);
      }
      _q.setFromEuler(_e); _m.compose(_p, _q, _s); this.kayaks.setMatrixAt(i, _m);
    }
    this.kayaks.instanceMatrix.needsUpdate = true;
    // Arrow points with the flow, only during the race.
    if (this.racing) {
      _p.set(CX, this.waterY(CX, EDDY_Z) + 1.6, EDDY_Z);
      _e.set(Math.PI / 2, phi, 0, 'YXZ'); _q.setFromEuler(_e);
      _m.compose(_p, _q, _s.set(1.6, 1.6, 1.6)); this.arrow.setMatrix(_m); _s.set(1, 1, 1);
      this.arrow.setColor(pull ? 0x2ee6d6 : 0xff6a5e);
    }
    // Foam churns with the flow.
    for (let i = 0; i < this.foamPos.length / 3; i++) {
      this.foamPos[i * 3] += Math.sin(phi) * 1.2 * dt; this.foamPos[i * 3 + 2] += Math.cos(phi) * 1.2 * dt;
      if (this.foamPos[i * 3] < CX - 8) this.foamPos[i * 3] += 16; else if (this.foamPos[i * 3] > CX + 8) this.foamPos[i * 3] -= 16;
      if (this.foamPos[i * 3 + 2] < EDDY_Z - 8) this.foamPos[i * 3 + 2] += 16; else if (this.foamPos[i * 3 + 2] > EDDY_Z + 8) this.foamPos[i * 3 + 2] -= 16;
      this.foamPos[i * 3 + 1] = this.waterY(CX, EDDY_Z) + 0.15;
    }
    (this.foam.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    if (this.racing) { this.racing = false; this.game.player.frozen = false; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const geo of this.myGeos) geo.dispose();
    this.kitMat.dispose(); this.swirlMat.dispose(); this.kayakMat.dispose(); this.foamMat.dispose();
    this.ring.remove(); this.arrow.remove();
    this.hud.remove();
    delete (this.game as any).kayakRace;
  }
}
