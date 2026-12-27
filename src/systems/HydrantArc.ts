import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HX = 71, HZ = 287; // hydrant: 11 m west of road x=82, kerb line
const NEAR = 300;
const RUN_S = 180;
const NEED = 8;
const JET_V = 16, JET_ANG = 0.66, GRAV = 9.8; // rad ~38 deg, range ~25 m
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Target {
  x: number; z: number; dir: 1 | -1; speed: number; baseX: number; zMin: number; zMax: number;
  soaked: boolean; soakT: number; model: CharacterModel | null;
}

export class HydrantArc implements System {
  static anchor = { x: 71, z: 287, r: 140 };
  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HX, z: HZ, color: '#35c8ff', size: 8 };
  private ring: InstHandle;
  private aimRing: InstHandle;
  private flood: InstHandle;
  private targets: Target[] = [];
  private targetBatch: ReturnType<typeof inst.batch>;
  private active = false;
  private timeLeft = 0;
  private soakedCount = 0;
  private cooldown = 0;
  private acc10 = 0; // 10 Hz arc check
  private floodT = 0;
  private jetOn = false;
  private jetX = 0; private jetY = 0; private jetZ = 0;
  private jvx = 0; private jvy = 0; private jvz = 0;
  private jetHead = 0;
  private wins = 0;
  // particle pool
  private parts!: THREE.Points;
  private pPos!: Float32Array;
  private pVel!: Float32Array;
  private pLife!: Float32Array;
  private pHead = 0;
  private pGeo!: THREE.BufferGeometry;
  private pMat!: THREE.PointsMaterial;

  constructor(private game: Game) {
    (game as any).hydrantArc = this;
    this.group.name = 'hydrant-arc';
    this.dyn.name = 'hydrant-arc-dyn';
    this.group.add(this.dyn);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: HX, y: 0.05, z: HZ, scale: 3, color: 0x35c8ff, owner: this.group });
    this.aimRing = inst.add('ringThin', { x: HX, y: 0.06, z: HZ, scale: 1.6, color: 0x7fe8ff, owner: this.dyn, visible: false });
    this.flood = inst.add('disc', { x: HX, y: 0.04, z: HZ, scale: 4, color: 0x3f9fd8, owner: this.dyn, visible: false });
    this.targetBatch = inst.batch('ring', NEED, { owner: this.dyn, base: new THREE.Matrix4().makeScale(1.5, 1, 1.5), color: 0x35c8ff });
    this.makeParticles();
    this.makeTargets();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'stall', { x: HX - 5, z: HZ, rotY: Math.PI / 2, text: 'ARC SOAK', color: 0x2f8fd8 });
    props.add(this.group, 'crates', { x: HX - 3, z: HZ + 5.5, rotY: -0.3, color: 0xd8a13a });
    props.add(this.group, 'crates', { x: HX - 3, z: HZ - 5.5, rotY: 0.25, color: 0xd8a13a });
    props.add(this.group, 'neon', { x: HX - 1, y: 4.2, z: HZ, rotY: Math.PI / 2, text: 'ARC', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: HX - 2, z: HZ + 8 });
    props.add(this.group, 'bench', { x: HX - 6, z: HZ + 2.5, rotY: Math.PI / 2 });
    // hydrant: merged body (red) + merged trim (dark) - two draws, static matrices
    const body: THREE.BufferGeometry[] = [];
    const b1 = new THREE.CylinderGeometry(0.28, 0.36, 0.9, 10); b1.translate(HX, 0.45, HZ);
    const b2 = new THREE.CylinderGeometry(0.2, 0.24, 0.5, 10); b2.translate(HX, 1.05, HZ);
    const b3 = new THREE.SphereGeometry(0.26, 10, 8); b3.translate(HX, 1.35, HZ);
    const b4 = new THREE.CylinderGeometry(0.07, 0.07, 0.9, 8); b4.rotateX(Math.PI / 2.6); b4.translate(HX + 0.28, 1.0, HZ);
    for (const g of body) g.toNonIndexed();
    body.push(b1.toNonIndexed(), b2.toNonIndexed(), b3.toNonIndexed(), b4.toNonIndexed());
    const bg = mergeGeometries(body, false);
    body.forEach((g) => g.dispose());
    if (bg) {
      const mesh = new THREE.Mesh(bg, mats.std({ color: 0xd8322a, roughness: 0.45, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const trim: THREE.BufferGeometry[] = [];
    const t1 = new THREE.CylinderGeometry(0.4, 0.42, 0.14, 10); t1.translate(HX, 0.07, HZ);
    const t2 = new THREE.CylinderGeometry(0.27, 0.27, 0.12, 10); t2.translate(HX, 0.95, HZ);
    trim.push(t1.toNonIndexed(), t2.toNonIndexed());
    const tg = mergeGeometries(trim, false);
    trim.forEach((g) => g.dispose());
    if (tg) {
      const mesh = new THREE.Mesh(tg, mats.std({ color: 0x22262a, roughness: 0.5, metalness: 0.6 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), mats.basic({ color: 0xffe08a }));
    cap.position.set(HX, 1.62, HZ); cap.castShadow = false; this.group.add(cap);
  }

  private makeParticles() {
    const N = 140;
    this.pPos = new Float32Array(N * 3); this.pVel = new Float32Array(N * 3); this.pLife = new Float32Array(N);
    for (let i = 0; i < N; i++) this.pPos[i * 3 + 1] = -10;
    this.pGeo = new THREE.BufferGeometry();
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.pMat = new THREE.PointsMaterial({ color: 0xbfe8ff, size: 0.22, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false });
    this.parts = new THREE.Points(this.pGeo, this.pMat);
    this.parts.frustumCulled = false; this.parts.castShadow = false;
    this.dyn.add(this.parts);
  }

  private makeTargets() {
    for (let i = 0; i < NEED; i++) {
      const baseX = 69 + (i % 4) * 1.6;
      const zMin = 258 + (i % 3) * 8, zMax = 316 - (i % 3) * 6;
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', female, () => 0.2 + i * 0.11));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.dyn.add(model.object);
      this.targets.push({
        x: baseX, z: zMin + ((i * 37) % Math.max(8, zMax - zMin)), dir: i % 2 ? 1 : -1,
        speed: 1.7 + (i % 4) * 0.35, baseX, zMin, zMax, soaked: false, soakT: 0, model,
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true; this.timeLeft = RUN_S; this.soakedCount = 0; this.cooldown = 0;
    for (const t of this.targets) { t.soaked = false; t.soakT = 0; this.setRing(t, false); }
    this.game.bus.emit('mission', { kind: 'start', id: 'hydrant-arc', text: `Soak ${NEED} targets in ${RUN_S / 60} minutes` });
    this.game.hud.toast('ARC LIVE', `Soak ${NEED} moving targets - lead the arc!`);
  }

  stop(won: boolean) {
    if (!this.active) return;
    this.active = false; this.jetOn = false; this.aimRing.setVisible(false); this.flood.setVisible(false); this.floodT = 0;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hydrant arc soak' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hydrant-arc', text: `${NEED} soaked - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `All ${NEED} soaked - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hydrant-arc', text: `${this.soakedCount}/${NEED} soaked` });
    }
    this.setHud('');
  }

  private setRing(t: Target, soaked: boolean) {
    const i = this.targets.indexOf(t); if (i < 0) return;
    this.targetBatch.setColorAt(i, soaked ? _c.setHex(0x3cdc5a) : _c.setHex(0x35c8ff));
  }

  private spawnParticle(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number) {
    const i = this.pHead; this.pHead = (this.pHead + 1) % (this.pPos.length / 3);
    this.pPos[i * 3] = x; this.pPos[i * 3 + 1] = y; this.pPos[i * 3 + 2] = z;
    this.pVel[i * 3] = vx; this.pVel[i * 3 + 1] = vy; this.pVel[i * 3 + 2] = vz;
    this.pLife[i] = life;
  }

  private fire() {
    if (!this.active || this.cooldown > 0 || this.jetOn) return;
    const p = this.game.player.position;
    if ((p.x - HX) ** 2 + (p.z - HZ) ** 2 > 49) return; // 7 m of the hydrant
    this.cooldown = 0.9; this.jetOn = true;
    const yaw = this.game.player.facing;
    const horiz = Math.cos(JET_ANG);
    this.jvx = Math.sin(yaw) * JET_V * horiz; this.jvy = Math.sin(JET_ANG) * JET_V; this.jvz = Math.cos(yaw) * JET_V * horiz;
    this.jetX = HX; this.jetY = 1.4; this.jetZ = HZ;
    this.jetHead = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _pTmp.set(HX, 1.5, HZ) });
  }

  private landJet() {
    this.jetOn = false;
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.6 + Math.random() * 2.2;
      this.spawnParticle(this.jetX, 0.3, this.jetZ, Math.cos(a) * r * 0.6, 1.5 + Math.random() * 2.5, Math.sin(a) * r * 0.6, 0.4 + Math.random() * 0.4);
    }
    this.game.bus.emit('splash', { position: _pTmp.set(this.jetX, 0.4, this.jetZ), speed: 4, kind: 'hydrant' });
    // street? road x=82 runs +-9 m: landing there floods it
    if (Math.abs(this.jetX - 82) < 9.2) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.floodT = 10; this.flood.set(this.jetX, 0.04, this.jetZ, 4.5); this.flood.setVisible(true);
      this.game.hud.toast('STREET FLOODED', 'Jet landed in the road - 10 s lost');
      return;
    }
    // bystander peds within 8 m -> heat (city peds, never our targets)
    const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
    for (const pd of peds) {
      if (!pd?.position) continue;
      if ((pd.position.x - this.jetX) ** 2 + (pd.position.z - this.jetZ) ** 2 < 64) {
        this.game.wanted.addHeat(10);
        this.game.hud.toast('PED SOAKED', 'Bystander over 8 m - +10 heat');
        break;
      }
    }
    for (const t of this.targets) {
      if (!t.soaked && (t.x - this.jetX) ** 2 + (t.z - this.jetZ) ** 2 < 3.24) this.soak(t);
    }
  }

  private soak(t: Target) {
    if (t.soaked) return;
    t.soaked = true; t.soakT = 3; this.soakedCount++;
    this.setRing(t, true);
    if (t.model?.ready) t.model.play('dance', 0.1);
    this.game.hud.toast('TARGET SOAKED', `${this.soakedCount}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
    if (this.soakedCount >= NEED) this.stop(true);
  }

  private predictLanding(): { x: number; z: number } {
    // analytic range for fixed v/angle, no wind - a teaching aid, timing still matters
    const yaw = this.game.player.facing;
    const range = (JET_V * JET_V * Math.sin(2 * JET_ANG)) / GRAV;
    return { x: HX + Math.sin(yaw) * range, z: HZ + Math.cos(yaw) * range };
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - 41, dz = cam.z - 287;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.cooldown = Math.max(0, this.cooldown - d);
    if (this.floodT > 0) { this.floodT -= d; if (this.floodT <= 0) this.flood.setVisible(false); }

    // targets wander on the kerb band; soaked ones pause, then resume
    for (let i = 0; i < this.targets.length; i++) {
      const t = this.targets[i];
      if (t.soakT > 0) t.soakT -= d;
      else {
        t.z += t.dir * t.speed * d;
        if (t.z > t.zMax) { t.z = t.zMax; t.dir = -1; }
        if (t.z < t.zMin) { t.z = t.zMin; t.dir = 1; }
        t.x = t.baseX + Math.sin(this.game.time * 0.7 + i * 1.7) * 0.7;
      }
      if (t.model) {
        t.model.object.position.set(t.x, 0, t.z);
        t.model.object.rotation.y = t.dir > 0 ? 0 : Math.PI;
        if (!t.soaked) t.model.locomote(t.speed);
        if (dx * dx + dz * dz < 14400) t.model.update(d);
      }
      _m.makeTranslation(t.x, 0.06, t.z);
      this.targetBatch.setMatrixAt(i, _m);
    }

    // jet flight + particle trail (only while flying)
    if (this.jetOn) {
      const w = (this.game as any).weather;
      const wind = w?.wind as THREE.Vector3 | undefined;
      this.jvx += (wind ? wind.x * 0.25 : 0) * d; this.jvz += (wind ? wind.z * 0.25 : 0) * d;
      this.jvy -= GRAV * d;
      this.jetX += this.jvx * d; this.jetY += this.jvy * d; this.jetZ += this.jvz * d;
      this.jetHead++;
      if (this.jetHead % 2 === 0) this.spawnParticle(this.jetX, this.jetY, this.jetZ, -this.jvx * 0.05, -0.4, -this.jvz * 0.05, 0.45);
      // mid-flight soak: chest height
      if (this.jetY > 0.4 && this.jetY < 2.4) {
        for (const t of this.targets) if (!t.soaked && (t.x - this.jetX) ** 2 + (t.z - this.jetZ) ** 2 < 1.44) this.soak(t);
      }
      if (this.jetY <= 0.15) { this.jetY = 0.15; this.landJet(); }
    }
    // particles always tick when any alive
    let alive = false;
    for (let i = 0; i < this.pLife.length; i++) {
      if (this.pLife[i] <= 0) continue;
      alive = true;
      this.pLife[i] -= d;
      if (this.pLife[i] <= 0) { this.pPos[i * 3 + 1] = -10; continue; }
      this.pVel[i * 3 + 1] -= 5 * d;
      this.pPos[i * 3] += this.pVel[i * 3] * d; this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * d; this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * d;
      if (this.pPos[i * 3 + 1] < 0.05) this.pPos[i * 3 + 1] = 0.05;
    }
    if (alive) (this.pGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // 10 Hz: landing prediction + run timer + offers
    this.acc10 += d;
    if (this.acc10 >= 0.1) {
      this.acc10 = 0;
      const p = this.game.player.position;
      const onFoot = !this.game.player.vehicle && !this.game.dead;
      const atHydrant = onFoot && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 49;
      if (this.active) {
        this.timeLeft -= 0.1;
        if (this.timeLeft <= 0) { this.stop(false); }
        if (atHydrant) { const pr = this.predictLanding(); this.aimRing.set(pr.x, 0.06, pr.z, 1.6); this.aimRing.setVisible(true); }
        else this.aimRing.setVisible(false);
      } else this.aimRing.setVisible(false);
    }
    // the prompts in every frame: ten times a second they flickered and a press was lost
    const p = this.game.player.position, onFoot = !this.game.player.vehicle && !this.game.dead, atHydrant = onFoot && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 49;
    if (onFoot && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 64) {
      if (!this.active) {
        (this.game as any).interact?.offer({
          id: 'hydrant-arc-start', x: HX, y: 1, z: HZ, r: 5, priority: 3,
          label: this.open() ? `ARC SOAK - soak ${NEED} targets, ${PAY.gig} dollars` : 'ARC SOAK opens 11:00-20:00',
          act: () => { if (this.open()) this.start(); else this.game.hud.toast('ARC CLOSED', 'Opens 11:00-20:00'); },
        });
      } else if (atHydrant) {
        (this.game as any).interact?.offer({
          id: 'hydrant-arc-fire', x: HX, y: 1, z: HZ, r: 5, priority: 4,
          label: `Fire arc - ${this.soakedCount}/${NEED}, ${Math.ceil(this.timeLeft)}s`,
          act: () => this.fire(),
        });
      }
    }
    if (this.active && this.group.visible) {
      this.game.frameBlips.push(this.blip);
      this.setHud(`ARC ${this.soakedCount}/${NEED} - ${Math.ceil(this.timeLeft)}s left - street hits cost 10s`);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, soaked: this.soakedCount,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), jet: this.jetOn, targets: this.targets.length, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.ring.remove(); this.aimRing.remove(); this.flood.remove();
    this.targetBatch.dispose();
    this.pGeo.dispose(); this.pMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).hydrantArc;
  }
}

const _pTmp = new THREE.Vector3();
