/**
 * S4175 - Neon Strip film shoot: the chain is the crew.
 * One dark shoot front on the pavement east of street x = 164 (176, -205):
 * a camera dolly and mark rail on one merged mesh, a cyan SHOOT neon,
 * a parked car at the kerb, and six crew waiting off their marks.
 * Pay PAY.petty to start a 150 s shoot, then tap a crew member to send
 * him to his mark - but only once his neighbour is already on his.
 * The first (cold) start costs 10 s. All six on their marks pays PAY.job.
 * A crowd in the lane while shooting raises the heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = -205;
const NEAR = 300;
const N = 6, SHOOT_T = 150, COLD_COST = 10, WALK = 2.4;
const MARK_X = 176.2, WAIT_X = 178.4;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(g, hex));
}

export class NeonStripFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private folk: Crowd;
  private rings!: InstBatch;
  private lampMat = mats.unique({ color: 0x1a1a1a, emissive: 0xfff1c0, emissiveIntensity: 0.3, roughness: 0.4 });
  private lampMesh!: THREE.Mesh;
  private myGeos: THREE.BufferGeometry[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8, job: true };
  private running = false;
  private timeLeft = 0;
  private state: number[] = []; // 0 waiting, 1 walking, 2 on mark
  private px: number[] = []; private pz: number[] = [];
  private coldDone = false;
  private hitPulse = 0;
  private heatAcc = 0; private laneSeen = false;
  private disposed = false;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).neonStripFilmShoot = this;
    this.group.name = 'neon-strip-film-shoot';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hud); }
    for (let i = 0; i < N; i++) { this.state.push(0); this.px.push(WAIT_X); this.pz.push(CZ - 12 + i * 4.8 + 1.4); }
    this.build();
    this.rings = inst.batch('ring', N, { owner: this.group });
    for (let i = 0; i < N; i++) {
      this._m.makeTranslation(MARK_X, 0.05, CZ - 12 + i * 4.8);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, new THREE.Color(0xff35c8));
    }
    this.rings.count = 1; // at rest: one ring only
    this.folk = crowd('worker', N, { owner: this.group, act: 'stand' });
    this.game.gfx.scene.add(this.group);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Dark shoot front: backdrop wall with pink / cyan / warm trim, facing the street.
    part(parts, new THREE.BoxGeometry(0.3, 3.6, 28), 0x14161c, 177.9, 1.8, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 0.18, 28), 0xff35c8, 177.62, 3.5, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 0.18, 28), 0x35e0ff, 177.62, 0.25, CZ);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.1, 0.5, 0.1), 0xfff1c0, 177.62, 2.9, CZ - 12 + i * 6);
    // Camera dolly + rail along the pavement.
    part(parts, new THREE.BoxGeometry(0.16, 0.16, 28), 0x3a3f47, 174.8, 0.3, CZ);
    part(parts, new THREE.BoxGeometry(1.1, 0.18, 1.6), 0x23262e, 174.8, 0.45, CZ + 4);
    part(parts, new THREE.BoxGeometry(0.9, 0.5, 0.6), 0x1c1f24, 174.8, 0.95, CZ + 4);
    part(parts, new THREE.BoxGeometry(0.5, 0.32, 0.3), 0x8a97a8, 175.1, 0.95, CZ + 4);
    part(parts, new THREE.BoxGeometry(0.06, 0.06, 0.7), 0x3a3f47, 174.5, 0.95, CZ + 4);
    // Mark rail: posts and a top bar the crew lines up under.
    for (let i = 0; i < N; i++) {
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6), 0x3a3f47, 175.6, 0.75, CZ - 12 + i * 4.8);
    }
    part(parts, new THREE.BoxGeometry(0.08, 0.08, 28), 0x35e0ff, 175.6, 1.52, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Shoot lamp on the dolly: the one pulsing material.
    const lg = new THREE.BoxGeometry(0.3, 0.2, 0.3);
    this.myGeos.push(lg);
    this.lampMesh = new THREE.Mesh(lg, this.lampMat);
    this.lampMesh.position.set(174.8, 1.35, CZ + 4); this.lampMesh.matrixAutoUpdate = false; this.lampMesh.updateMatrix();
    this.group.add(this.lampMesh);
    // PropKit dressing: 4 props.
    props.add(this.group, 'neon', { x: 177.7, y: 4.4, z: CZ, rotY: -Math.PI / 2, text: 'SHOOT', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: 174.4, z: CZ - 6.5, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 177.5, z: CZ + 7.5, color: 0xfff1c0 });
    props.add(this.group, 'stall', { x: 177.6, z: CZ + 9.8, rotY: -Math.PI / 2, text: 'CREW', color: 0xff35c8 });
  }

  busy(): boolean { return this.running; }

  debug() {
    let onMark = 0; for (const s of this.state) if (s === 2) onMark++;
    return { active: this.running, visible: this.group.visible, onMark, need: N, timeLeft: Math.ceil(this.timeLeft), car: !!this.car };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.8, 0.9, CZ + 15), Math.PI / 2, 0x35e0ff);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private startShoot() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon strip film shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the shoot`);
      return;
    }
    this.running = true; this.timeLeft = SHOOT_T; this.coldDone = false; this.laneSeen = false;
    for (let i = 0; i < N; i++) { this.state[i] = 0; this.px[i] = WAIT_X; this.pz[i] = CZ - 12 + i * 4.8 + 1.4; this.folk.act(i, 'stand'); this.rings.setColorAt(i, new THREE.Color(0xff35c8)); }
    this.rings.count = N;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-film-shoot', text: 'Mark chain - all six crew on their marks' });
    this.game.hud.toast('SHOOT STARTED', `${SHOOT_T} seconds - tap the lead crew member`);
  }

  start() { this.startShoot(); }
  stop() { this.finish(false); }

  private finish(pay: boolean) {
    if (!this.running) return;
    this.running = false; this.rings.count = 1; this.setHud('');
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip film shoot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-film-shoot' });
      this.game.hud.toast('SHOOT BANKED', `${PAY.job} dollars for ${N} crew on their marks`);
    } else if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-film-shoot' });
      this.game.hud.toast('SHOOT OVER', 'Time up - no pay');
    }
  }

  private startCrew(i: number) {
    if (!this.running || this.disposed || this.state[i] !== 0) return;
    if (i > 0 && this.state[i - 1] !== 2) return;
    if (!this.coldDone) {
      this.coldDone = true; this.timeLeft = Math.max(0, this.timeLeft - COLD_COST);
      this.game.hud.toast('COLD START', `Costs ${COLD_COST} seconds`);
    }
    this.state[i] = 1;
    this.rings.setColorAt(i, new THREE.Color(0x35e0ff));
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(MARK_X, 1, CZ) });
  }

  private onMark(i: number) {
    this.state[i] = 2;
    this.hitPulse = 1;
    this.folk.act(i, 'cheer');
    this.rings.setColorAt(i, new THREE.Color(0xfff1c0));
    let n = 0; for (const s of this.state) if (s === 2) n++;
    this.game.shake += 0.03;
    this.game.hud.toast(`CREW ${n}/${N} ON MARK`, n === N ? 'Whole pavement is rolling' : 'Next crew is live - tap him');
    if (n >= N) this.finish(true);
  }

  private checkLane() {
    const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    let inLane = 0;
    for (let i = 0; i < peds.length; i++) {
      const q = peds[i].position;
      if (q.x > 165 && q.x < 173 && q.z > CZ - 18 && q.z < CZ + 18) inLane++;
    }
    if (inLane > 0) {
      this.game.wanted.addHeat(6);
      if (!this.laneSeen) {
        this.laneSeen = true;
        this.game.hud.toast('CROWD IN THE LANE', 'Heat rising - the shoot is drawing eyes');
        (this.game as any).pedestrians?.scare?.(new THREE.Vector3(168, 0, CZ), 16);
      }
    } else this.laneSeen = false;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.ensureCar();
    this.hitPulse = Math.max(0, this.hitPulse - d * 1.5);
    this.lampMat.emissiveIntensity = this.running ? 1.6 + Math.sin(this.game.time * 6) * 1.1 + this.hitPulse * 2.5 : 0.3 + this.hitPulse * 1.5;

    // Crew: walkers head to their marks, everyone else stands.
    for (let i = 0; i < N; i++) {
      const mz = CZ - 12 + i * 4.8;
      let yaw = -Math.PI / 2;
      if (this.state[i] === 1) {
        const ddx = MARK_X - this.px[i], ddz = mz - this.pz[i];
        const dist = Math.hypot(ddx, ddz);
        if (dist < 0.25) { this.px[i] = MARK_X; this.pz[i] = mz; this.onMark(i); }
        else {
          yaw = Math.atan2(ddx, ddz);
          const step = Math.min(dist, WALK * d);
          this.px[i] += (ddx / dist) * step; this.pz[i] += (ddz / dist) * step;
        }
      }
      this.folk.setAt(i, this.px[i], 0, this.pz[i], yaw);
    }

    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); }
      else {
        let n = 0; for (const s of this.state) if (s === 2) n++;
        this.setHud(`SHOOT ${n}/${N} ON MARK - ${Math.ceil(this.timeLeft)}s`);
        this.game.frameBlips.push(this.blip);
      }
      this.heatAcc += d;
      if (this.heatAcc >= 1) { this.heatAcc = 0; this.checkLane(); }
      // Tap offers: only the next crew in the chain, only on foot.
      if (!this.game.player.vehicle && !this.game.dead) {
        const offer = (this.game as any).interact?.offer as ((o: unknown) => void) | undefined;
        if (offer) for (let i = 0; i < N; i++) {
          if (this.state[i] !== 0 || (i > 0 && this.state[i - 1] !== 2)) continue;
          if ((p.x - this.px[i]) ** 2 + (p.z - this.pz[i]) ** 2 > 20.25) continue;
          offer({ id: `neon-strip-crew-${i}`, x: this.px[i], y: 1, z: this.pz[i], r: 4.5, priority: 6, label: i === 0 ? 'Call the lead crew to his mark' : `Call crew ${i + 1} to his mark`, act: () => this.startCrew(i) });
        }
      }
    } else {
      this.setHud(nearStart && !this.game.player.vehicle && !this.game.dead ? `Start the shoot - ${PAY.petty} dollars` : '');
      if (nearStart && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer?.({ id: 'neon-strip-film-shoot-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: `Start the shoot - ${PAY.petty} dollars`, act: () => this.startShoot() });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.folk?.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).neonStripFilmShoot;
  }
}
