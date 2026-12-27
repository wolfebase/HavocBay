/**
 * S489 - Foam Fight. 15:00-17:00 daily on the Sunset Shore beachfront
 * (z 490..620): four foam cannons at x -82/0/82/164, 30 instanced beach
 * peds who dodge and retaliate, one pooled Points draw of foam blobs.
 * Press E at a cannon for a 5 dollar, 3-minute session: hold E to spray,
 * A/D to aim. Soaking a ped pays 10 dollars, 10 soaks pays a 100 dollar
 * bonus, a soaked ped who soaks you back costs 5 dollars. Outside the
 * window the cannons are folded away. One merged kit + one InstancedMesh
 * + one Points draw. Registered on game.foamFight.
 */
import * as THREE from 'three';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const CANNON_X = [-82, 0, 82, 164];
const CZ = 540;
const PEDS = 30;
const FOAM = 2000;
const SESSION = 180;
const COST = 5;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
function pedGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.42, 0.62, 0.26), 0xffffff, 0, 0.31, 0); // legs
  part(p, new THREE.CylinderGeometry(0.22, 0.26, 0.88, 8), 0xffffff, 0, 1.06, 0); // torso, instance-coloured
  part(p, new THREE.SphereGeometry(0.19, 10, 8), 0xe8b98a, 0, 1.68, 0); // head
  part(p, new THREE.BoxGeometry(0.13, 0.72, 0.15), 0xffffff, -0.31, 1.1, 0); // arms
  part(p, new THREE.BoxGeometry(0.13, 0.72, 0.15), 0xffffff, 0.31, 1.1, 0);
  return mergeGeometries(p, false)!;
}

export class FoamFight implements System {
  private group = new THREE.Group();
  private peds!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private foam!: THREE.Points;
  private hint: HTMLDivElement;
  private px = new Float32Array(PEDS); private pz = new Float32Array(PEDS); private py = new Float32Array(PEDS);
  private tx = new Float32Array(PEDS); private tz = new Float32Array(PEDS);
  private spd = new Float32Array(PEDS); private phase = new Float32Array(PEDS);
  private soaked = new Float32Array(PEDS); private retalCd = new Float32Array(PEDS);
  private homeX = new Float32Array(PEDS); private homeZ = new Float32Array(PEDS);
  private cannonY = new Float32Array(CANNON_X.length);
  private fx = new Float32Array(FOAM); private fy = new Float32Array(FOAM); private fz = new Float32Array(FOAM);
  private vx = new Float32Array(FOAM); private vy = new Float32Array(FOAM); private vz = new Float32Array(FOAM);
  private life = new Float32Array(FOAM); private maxLife = new Float32Array(FOAM);
  private src = new Uint8Array(FOAM); private splat = new Uint8Array(FOAM);
  private fSize = new Float32Array(FOAM); private fShade = new Float32Array(FOAM); private fLifeAttr = new Float32Array(FOAM);
  private fCursor = 0; private sprayAcc = 0; private foamAttrDirty = false;
  private session = 0; private cannon = -1; private aim = 0; private soakedCount = 0; private bonusPaid = false;
  private retalUntil = 0; private retalCharged = false;
  private visible = false; private announced = false; private forcedUntil = 0; private muted = false;
  private lastHint = '';
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmp = new THREE.Color();
  private kitMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 });
  private glowMat = mats.basic({ color: 0xffe066 });
  private signMat = mats.unique({ vertexColors: true, roughness: 0.55, emissive: 0xffffff, emissiveIntensity: 0.25 });
  private lastPX = new Float32Array(PEDS).fill(NaN); private lastPY = new Float32Array(PEDS).fill(NaN); private lastPZ = new Float32Array(PEDS).fill(NaN); private lastYaw = new Float32Array(PEDS).fill(NaN);
  private foamPosDirty = false;

  constructor(private game: Game) {
    (game as any).foamFight = this;
    this.group.name = 'foam-fight';
    for (let i = 0; i < CANNON_X.length; i++) {
      try { const y = game.city.heightAt(CANNON_X[i], CZ); this.cannonY[i] = Number.isFinite(y) ? y : 0.18; } catch { this.cannonY[i] = 0.18; }
    }
    const COLS = [0xff5a7a, 0x2ec4ff, 0xffd23e, 0x35e08a];
    for (let i = 0; i < PEDS; i++) {
      this.homeX[i] = -190 + ((i * 37) % 460); this.homeZ[i] = 498 + ((i * 23) % 115);
      this.px[i] = this.homeX[i]; this.pz[i] = this.homeZ[i];
      try { const y = game.city.heightAt(this.px[i], this.pz[i]); this.py[i] = Number.isFinite(y) ? y : 0.18; } catch { this.py[i] = 0.18; }
      this.tx[i] = this.px[i]; this.tz[i] = this.pz[i];
      this.spd[i] = 1.1 + ((i * 29) % 10) * 0.13; this.phase[i] = i * 1.37;
    }
    try {
      const host = game.hud.region('bc');
      this.hint = document.createElement('div');
      this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eafaff;text-shadow:0 0 10px rgba(46,196,255,.8),0 2px 4px #000;pointer-events:none;text-align:center;opacity:0';
      host.appendChild(this.hint);
    } catch {
      this.hint = document.createElement('div');
      this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eafaff;text-shadow:0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
      (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    }
    this.buildKit(COLS);
    this.peds = new THREE.InstancedMesh(pedGeo(), this.kitMat, PEDS);
    this.peds.name = 'foam-fight-peds'; this.peds.frustumCulled = false; this.peds.castShadow = false;
    this.peds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < PEDS; i++) { this.tmp.setHSL((i * 0.618) % 1, 0.75, 0.55); this.peds.setColorAt(i, this.tmp); }
    if (this.peds.instanceColor) this.peds.instanceColor.needsUpdate = true;
    this.group.add(this.peds);
    this.folk = dressPeople(this.peds, 'casual', { trial: true, owner: this.peds, look: () => ({ bag: null }) });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FOAM * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.fSize, 1));
    geo.setAttribute('aShade', new THREE.BufferAttribute(this.fShade, 1));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.fLifeAttr, 1));
    for (let i = 0; i < FOAM; i++) { this.fx[i] = this.fy[i] = this.fz[i] = 0; this.fy[i] = -100; }
    this.foam = new THREE.Points(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: 'attribute float aSize; attribute float aShade; attribute float aLife; varying float vLife; varying float vShade;' +
        'void main(){ vLife=aLife; vShade=aShade; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize=aSize*(260.0/max(1.0,-mv.z)); gl_Position=projectionMatrix*mv; }',
      fragmentShader: 'varying float vLife; varying float vShade; void main(){ float d=length(gl_PointCoord-0.5); if(d>0.5) discard;' +
        ' float a=smoothstep(0.5,0.12,d)*clamp(vLife*2.6,0.0,1.0)*0.85; gl_FragColor=vec4(vec3(0.92,0.98,1.0)*vShade, a); }',
    }));
    this.foam.name = 'foam-fight-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5;
    this.group.add(this.foam);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  /** Cheat / test hook: force the foam hour for the next 5 real minutes. */
  start() { this.muted = false; this.forcedUntil = this.game.time + 300; }

  /** Test hook: end any running session at once, paying nothing. Safe when idle. */
  stop() {
    this.muted = true; this.forcedUntil = 0;
    this.session = 0; this.cannon = -1; this.aim = 0; this.soakedCount = 0; this.bonusPaid = false;
    this.retalUntil = 0; this.retalCharged = false; this.sprayAcc = 0;
    for (let i = 0; i < PEDS; i++) this.soaked[i] = 0;
    for (let i = 0; i < FOAM; i++) { this.life[i] = 0; this.fLifeAttr[i] = 0; this.fy[i] = -100; }
    this.foamAttrDirty = true; this.foamPosDirty = true;
    this.setGroupVisible(false);
    this.setHint('');
  }

  dispose() {
    this.stop();
    this.folk?.dispose();
    this.folk = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.foam) { this.foam.geometry.dispose(); (this.foam.material as THREE.Material).dispose(); }
    this.signMat.dispose();
    this.hint?.remove();
    delete (this.game as any).foamFight;
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.18;
  }

  private addMerged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    if (!parts.length) return;
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name; mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildKit(cannons: number[]) {
    const p: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const sign: THREE.BufferGeometry[] = [];
    CANNON_X.forEach((x, i) => {
      const y = this.cannonY[i], c = cannons[i];
      part(p, new THREE.BoxGeometry(1.7, 0.22, 1.7), 0xd8d8de, x, y + 0.11, CZ);
      for (const sx of [-0.55, 0.55]) for (const sz of [-0.55, 0.55])
        part(p, new THREE.CylinderGeometry(0.07, 0.09, 1.0, 6), 0x39424a, x + sx, y + 0.72, CZ + sz);
      part(p, new THREE.BoxGeometry(1.3, 0.18, 1.3), c, x, y + 1.28, CZ);
      part(p, new THREE.CylinderGeometry(0.34, 0.34, 1.5, 10), c, x, y + 1.75, CZ, Math.PI / 2);
      part(p, new THREE.CylinderGeometry(0.16, 0.24, 0.7, 8), 0xf2f2f2, x, y + 1.85, CZ + 1.0, Math.PI / 2.35);
      for (const sx of [-0.7, 0.7]) part(p, new THREE.CylinderGeometry(0.2, 0.2, 0.14, 10), 0x222222, x + sx, y + 0.2, CZ, 0, 0, Math.PI / 2);
      part(p, new THREE.CylinderGeometry(0.06, 0.06, 3.4, 6), 0x8a6a3a, x - 2.2, y + 1.7, CZ);
      part(p, new THREE.ConeGeometry(0.35, 0.9, 6), 0xffd23e, x + 2.2, y + 2.0, CZ);
      part(p, new THREE.BoxGeometry(1.2, 0.18, 0.35), 0xb8b4a8, x - 1.7, y + 0.09, CZ + 1.5);
      part(p, new THREE.BoxGeometry(1.2, 0.18, 0.35), 0x9a958a, x + 1.7, y + 0.09, CZ - 1.5);
      part(p, new THREE.CylinderGeometry(0.32, 0.32, 0.9, 10), 0x2e6f8a, x + 2.7, y + 0.45, CZ - 1.2);
      part(glow, new THREE.SphereGeometry(0.14, 8, 6), 0xffe066, x, y + 2.05, CZ + 1.25);
      part(sign, new THREE.BoxGeometry(2.4, 0.8, 0.12), c, x - 2.2, y + 3.0, CZ);
    });
    this.addMerged(p, this.kitMat, 'foam-fight-kit');
    this.addMerged(glow, this.glowMat, 'foam-fight-glow');
    this.addMerged(sign, this.signMat, 'foam-fight-sign');
  }

  private isActive(): boolean {
    if (this.muted) return false;
    const h = this.game.gfx.timeOfDay;
    return (h >= 15 && h < 17) || this.game.time < this.forcedUntil;
  }

  debug() {
    return { active: this.isActive(), visible: this.visible, cannons: CANNON_X.length, soaked: this.soakedCount, session: this.session, peds: PEDS, forced: this.game.time < this.forcedUntil };
  }

  private setGroupVisible(v: boolean) {
    if (this.visible === v) return;
    this.visible = v; this.group.visible = v;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }

  private spawnFoam(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, src: number, splat = false) {
    const i = this.fCursor; this.fCursor = (this.fCursor + 1) % FOAM;
    this.fx[i] = x; this.fy[i] = y; this.fz[i] = z; this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.life[i] = this.maxLife[i] = life; this.src[i] = src; this.splat[i] = splat ? 1 : 0;
    this.fSize[i] = size; this.fShade[i] = 0.75 + ((i * 7) % 10) * 0.03; this.foamAttrDirty = true; this.foamPosDirty = true;
  }

  private startSession(i: number) {
    const g = this.game;
    if (g.player.cash < COST) { g.bus.emit('toast', { big: 'NO MONEY', small: 'A foam session costs 5 dollars' }); return; }
    g.bus.emit('cash', { amount: -COST, reason: 'Foam Fight session' });
    this.session = SESSION; this.cannon = i; this.aim = 0; this.soakedCount = 0; this.bonusPaid = false;
    g.bus.emit('toast', { big: 'FOAM FIGHT!', small: 'Hold E to spray, A/D to aim - soak 10 peds for the bonus' });
  }

  private soakPed(i: number) {
    this.soaked[i] = 6; this.soakedCount++;
    this.game.bus.emit('cash', { amount: 10, reason: 'Ped soaked' });
    if (this.soakedCount === 10 && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: 100, reason: 'Foam Fight bonus' });
      this.game.bus.emit('toast', { big: '10 SOAKED!', small: '100 dollar bonus - keep spraying' });
    }
  }

  private updatePeds(dt: number, t: number) {
    const pp = this.game.player.position;
    let any = false;
    for (let i = 0; i < PEDS; i++) {
      this.soaked[i] = Math.max(0, this.soaked[i] - dt); this.retalCd[i] = Math.max(0, this.retalCd[i] - dt);
      let dx = this.tx[i] - this.px[i], dz = this.tz[i] - this.pz[i];
      let d = Math.hypot(dx, dz);
      if (this.soaked[i] > 0 && this.game.player && Math.hypot(this.px[i] - pp.x, this.pz[i] - pp.z) < 30) {
        dx = this.px[i] - pp.x; dz = this.pz[i] - pp.z; d = Math.hypot(dx, dz) || 1;
        this.px[i] += (dx / d) * 3.6 * dt; this.pz[i] += (dz / d) * 3.6 * dt;
        if (this.retalCd[i] <= 0 && d < 18 && !this.game.player.vehicle) {
          this.retalCd[i] = 14; this.retalUntil = this.game.time + 2; this.retalCharged = false;
          const ix = (pp.x - this.px[i]) / d, iz = (pp.z - this.pz[i]) / d;
          for (let k = 0; k < 10; k++) this.spawnFoam(this.px[i], this.py[i] + 1.6, this.pz[i], ix * 9 + (Math.random() - 0.5) * 1.5, 1.4 + Math.random(), iz * 9 + (Math.random() - 0.5) * 1.5, 0.8, 5.5, 1);
          this.game.bus.emit('toast', { big: 'SOAKED BACK!', small: 'They are retaliating - dodge!' });
        }
      } else if (d < 0.6 || d === 0) {
        this.tx[i] = THREE.MathUtils.clamp(this.homeX[i] + (Math.random() - 0.5) * 40, -210, 280);
        this.tz[i] = THREE.MathUtils.clamp(this.homeZ[i] + (Math.random() - 0.5) * 34, 495, 618);
        this.py[i] = this.groundY(this.tx[i], this.tz[i]);
      } else {
        this.px[i] += (dx / d) * this.spd[i] * dt; this.pz[i] += (dz / d) * this.spd[i] * dt;
      }
      const yaw = Math.atan2(dx, dz);
      const y = this.py[i] + Math.round(Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.07 / 0.05) * 0.05;
      const yy = Number.isFinite(yaw) ? yaw : 0;
      if (this.lastPX[i] === this.px[i] && this.lastPY[i] === y && this.lastPZ[i] === this.pz[i] && this.lastYaw[i] === yy) continue;
      this.lastPX[i] = this.px[i]; this.lastPY[i] = y; this.lastPZ[i] = this.pz[i]; this.lastYaw[i] = yy;
      this.euler.set(0, yy, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i], y, this.pz[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.peds.setMatrixAt(i, this.mat);
      any = true;
    }
    if (any) this.peds.instanceMatrix.needsUpdate = true;
  }

  private updateFoam(dt: number) {
    const pp = this.game.player.position;
    const attr = this.foam.geometry.getAttribute('position') as THREE.BufferAttribute;
    const la = this.foam.geometry.getAttribute('aLife') as THREE.BufferAttribute;
    let any = false;
    for (let i = 0; i < FOAM; i++) {
      if (this.life[i] <= 0) { if (this.fLifeAttr[i] !== 0) { this.fLifeAttr[i] = 0; any = true; } continue; }
      any = true;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.fy[i] = -100; this.fLifeAttr[i] = 0; continue; }
      this.vy[i] -= 8.5 * dt;
      this.fx[i] += this.vx[i] * dt; this.fy[i] += this.vy[i] * dt; this.fz[i] += this.vz[i] * dt;
      if (this.fy[i] < 0.35 && this.vy[i] < 0) {
        this.life[i] = 0; this.fy[i] = -100; this.fLifeAttr[i] = 0;
        if (!this.splat[i]) {
          for (let k = 0; k < 3; k++) this.spawnFoam(this.fx[i], 0.5, this.fz[i], (Math.random() - 0.5) * 2, 1.2 + Math.random(), (Math.random() - 0.5) * 2, 0.32, 3.2, this.src[i], true);
          if (this.src[i] === 0) {
            for (let j = 0; j < PEDS; j++) {
              if (this.soaked[j] <= 0 && Math.hypot(this.px[j] - this.fx[i], this.pz[j] - this.fz[i]) < 2.6) this.soakPed(j);
            }
          } else if (!this.retalCharged && this.game.time < this.retalUntil && Math.hypot(pp.x - this.fx[i], pp.z - this.fz[i]) < 1.4) {
            this.retalCharged = true;
            if (this.game.player.cash >= 5) this.game.bus.emit('cash', { amount: -5, reason: 'Soaked back' });
            this.game.bus.emit('toast', { big: 'YOU GOT SOAKED', small: '5 dollars for the towels' });
          }
        }
        continue;
      }
      this.fLifeAttr[i] = this.life[i] / this.maxLife[i];
    }
    if (any || this.foamPosDirty) {
      for (let i = 0; i < FOAM; i++) { attr.setXYZ(i, this.fx[i], this.fy[i], this.fz[i]); }
      attr.needsUpdate = true; la.needsUpdate = true;
      this.foamPosDirty = false;
    }
    if (this.foamAttrDirty) {
      (this.foam.geometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.foam.geometry.getAttribute('aShade') as THREE.BufferAttribute).needsUpdate = true;
      this.foamAttrDirty = false;
    }
  }

  private within60(x: number, z: number): boolean {
    for (let i = 0; i < CANNON_X.length; i++) { const dx = x - CANNON_X[i], dz = z - CZ; if (dx * dx + dz * dz < 3600) return true; }
    return false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - 41, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > 300 * 300) return;
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, pp = g.player.position;
    if (tod < 15) this.announced = false;
    const ride: any = g.player.vehicle ?? (g as any).flying ?? null;
    const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position ?? null;
    const veryNear = this.within60(cam.x, cam.z) || (rp !== null && this.within60(rp.x, rp.z));
    const active = this.isActive();
    if (!active) {
      if (this.session > 0) this.session = 0;
      this.setHint('');
      if (!veryNear) this.setGroupVisible(false);
      return;
    }
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'FOAM FIGHT 15:00-17:00!', small: 'Four beach cannons - hold E to soak the crowd' }); }
    this.setGroupVisible(true);
    this.updatePeds(dt, g.time);
    this.updateFoam(dt);
    if (this.session > 0) {
      this.session -= dt;
      const cx = CANNON_X[this.cannon], cy = this.cannonY[this.cannon];
      const nearCannon = Math.hypot(pp.x - cx, pp.z - CZ) < 7;
      if (this.session <= 0) {
        this.session = 0;
        g.bus.emit('toast', { big: 'SESSION OVER', small: `You soaked ${this.soakedCount} ped${this.soakedCount === 1 ? '' : 's'}` });
      } else {
        if (g.input.down('KeyA')) this.aim -= 1.9 * dt;
        if (g.input.down('KeyD')) this.aim += 1.9 * dt;
        this.setHint(`FOAM FIGHT ${Math.ceil(this.session)}s left - soaked ${this.soakedCount}/10 - ${nearCannon ? 'hold E to spray, A/D to aim' : 'get back to your cannon!'}`);
        if (g.input.down('KeyE') && nearCannon && !g.player.vehicle && !g.dead) {
          this.sprayAcc += dt * 90;
          while (this.sprayAcc >= 1) {
            this.sprayAcc -= 1;
            const fx = Math.sin(this.aim) * 11, fz = Math.cos(this.aim) * 11;
            this.spawnFoam(cx, cy + 1.9, CZ + 1.2, fx + (Math.random() - 0.5) * 2.2, 2.4 + Math.random() * 1.4, fz + (Math.random() - 0.5) * 2.2, 0.75, 6.5, 0);
          }
        }
      }
      return;
    }
    this.setHint('');
    if (g.player.vehicle || g.dead) return;
    const interact = (g as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    CANNON_X.forEach((x, i) => {
      if (Math.hypot(pp.x - x, pp.z - CZ) < 3.6) {
        interact.offer({ id: 'foam-cannon-' + i, x, y: this.cannonY[i] + 1.5, z: CZ, r: 3.6, priority: 4, label: `Foam cannon - ${COST} dollars, 3 min (hold E, A/D aim)`, act: () => this.startSession(i) });
      }
    });
  }
}
