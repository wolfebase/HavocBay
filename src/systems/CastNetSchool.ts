import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
const _unitScale = new THREE.Vector3(1, 1, 1); // compose() needs its own vector for the scale, never the one that holds the position

const CX = 1050, CZ = 435;
const NEAR = 300;
const OPEN = 8, CLOSE = 16;
const TIME_LIMIT = 360;
const NEED = 5;
const NET_R = 4.2;
const FISH_N = 12;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class CastNetSchool implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private netGroup = new THREE.Group();
  private fish!: InstBatch;
  private weeds!: InstBatch;
  private schoolRing!: InstHandle;
  private aimRing!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private caught = 0;
  private doubles = 0;
  private timeLeft = 0;
  private sx = CX - 28; private sz = CZ;
  private svx = 0.8; private svz = 0.4;
  private ownVx = 0.8; private ownVz = 0.4;
  private dirT = 0;
  private fishOff: number[] = [];
  private weedsPos: { x: number; z: number }[] = [];
  private castT = -1;
  private fromX = 0; private fromY = 0; private fromZ = 0;
  private toX = 0; private toZ = 0;
  private resolveAcc = 0;
  private windX = 0.5; private windZ = 0.2;
  private checkAcc = 0;
  private curX = 0; private curZ = 0;
  private gustMag = 0; private curStrength = 0;
  private landedT = -1; private rippleAmp = 0;

  constructor(private game: Game) {
    (game as any).castNetSchool = this;
    this.group.name = 'cast-net-school';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < FISH_N; i++) {
      const a = (i / FISH_N) * Math.PI * 2;
      const r = i % 3 === 0 ? 1.2 : i % 3 === 1 ? 2.4 : 3.4;
      this.fishOff.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    this.weedsPos = [
      { x: CX - 18, z: CZ - 22 }, { x: CX - 34, z: CZ + 18 }, { x: CX - 46, z: CZ - 8 },
    ];
    this.build();
    this.fish = inst.batch('sphere', FISH_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.22, 0.22), color: 0x35e0ff });
    this.weeds = inst.batch('disc', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 1, 4.5), color: 0x2e7d32 });
    this.schoolRing = inst.add('ring', { x: this.sx, y: this.waterY(this.sx, this.sz) + 0.15, z: this.sz, scale: 5, color: 0x35e0ff, owner: this.group });
    this.aimRing = inst.add('ringThin', { x: CX, y: 0.1, z: CZ, scale: NET_R, color: 0xffd23f, owner: this.group });
    this.aimRing.setVisible(false);
    this.netGroup.visible = false;
    this.group.add(this.netGroup);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 2;
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return x < CX - 8; }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const base = this.gy(CX, CZ);
    // Shore deck: planks on the sand above the waterline, plus a drying rack.
    for (let i = 0; i < 5; i++) addBox(parts, i % 2 ? 0xa87a4a : 0x96683c, CX - 3 + i * 2.2, base + 0.08, CZ + 9, 2.0, 0.16, 4);
    addBox(parts, 0x6e5a40, CX + 10, base + 0.55, CZ + 9, 0.3, 1.1, 3.4);
    addBox(parts, 0x6e5a40, CX + 12.4, base + 0.55, CZ + 9, 0.3, 1.1, 3.4);
    addBox(parts, 0x8a6a40, CX + 11.2, base + 1.15, CZ + 9, 2.8, 0.12, 3.4);
    addBox(parts, 0xd8d8d8, CX + 11.2, base + 1.05, CZ + 9.6, 2.2, 0.06, 1.4);
    addBox(parts, 0x35e0ff, CX + 11.2, base + 1.05, CZ + 8.4, 2.2, 0.06, 1.4);
    // Buoy + crate stack near the stall.
    addBox(parts, 0xd8322a, CX - 7, base + 0.45, CZ + 7, 0.9, 0.9, 0.9);
    addBox(parts, 0xd8322a, CX - 7, base + 1.35, CZ + 7, 0.7, 0.7, 0.7);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX + 2, y: base, z: CZ + 8, text: 'CAST NETS', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 5, y: base, z: CZ + 8 });
    props.add(this.group, 'neon', { x: CX + 2, y: base + 4.2, z: CZ + 2.6, text: 'NET', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 8, y: base, z: CZ + 6, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 9, y: base, z: CZ + 6, color: 0x2a6fd8 });
    // The net: ring + translucent disc, flown in an arc by cast().
    const netMat = mats.unique({ color: 0xe8d8a0, roughness: 0.8, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
    this.myMats.push(netMat);
    const ringGeo = new THREE.TorusGeometry(NET_R, 0.09, 6, 28).rotateX(Math.PI / 2);
    const discGeo = new THREE.CircleGeometry(NET_R, 28).rotateX(-Math.PI / 2);
    this.myGeos.push(ringGeo, discGeo);
    const ringMesh = new THREE.Mesh(ringGeo, netMat);
    const discMesh = new THREE.Mesh(discGeo, netMat);
    discMesh.position.y = -0.05;
    ringMesh.castShadow = false; discMesh.castShadow = false;
    this.netGroup.add(ringMesh, discMesh);
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle) { this.game.hud.toast('ON FOOT', 'Leave the vehicle to cast a net'); return; }
    if (!this.open()) { this.game.hud.toast('NETTERS CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.active = true;
    this.caught = 0; this.doubles = 0; this.timeLeft = TIME_LIMIT;
    this.castT = -1; this.checkAcc = 0;
    this.resetSchool();
    this.game.bus.emit('mission', { kind: 'start', id: 'cast-net-school', text: 'Catch 5 schools - lead the drift' });
    this.game.hud.toast('CAST NETS', 'Face the water and lead the school - cover it whole');
  }

  stop(ok = true) {
    if (!this.active) return;
    this.active = false;
    this.castT = -1; this.landedT = -1; this.rippleAmp = 0;
    this.netGroup.visible = false; this.netGroup.scale.set(1, 1, 1); this.netGroup.rotation.set(0, 0, 0);
    this.aimRing.setVisible(false);
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'abandon', id: 'cast-net-school' });
  }

  private resetSchool() {
    this.sx = CX - 28; this.sz = CZ + (Math.random() * 24 - 12);
    const a = Math.random() * Math.PI * 2;
    this.ownVx = Math.cos(a) * 0.9; this.ownVz = Math.sin(a) * 0.9;
    this.svx = this.ownVx; this.svz = this.ownVz;
    this.dirT = 0;
    this.sampleCurrent();
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && typeof w.x === 'number') { this.windX = w.x; this.windZ = w.z; }
    this.gustMag = Math.hypot(this.windX, this.windZ);
  }

  // Tidal current: reverses about every 90 s, strongest in a meandering rip
  // band running shore-parallel (z) through the fishing ground. Sampled 1 Hz.
  private ripZAt(x: number): number { return CZ + 16 * Math.sin((x - CX) * 0.06 + this.game.time * 0.05); }
  private currentStrengthAt(x: number, z: number): number {
    const d = (z - this.ripZAt(x)) / 9;
    return 0.35 + 1.8 * Math.exp(-d * d);
  }
  private sampleCurrent() {
    this.sampleWind();
    const tide = Math.sin(this.game.time * (Math.PI * 2 / 180));
    this.curStrength = this.currentStrengthAt(this.sx, this.sz);
    this.curX = -0.4 * tide + 0.25 * Math.sin((this.sz - CZ) * 0.08 + this.game.time * 0.05);
    this.curZ = tide * (0.6 + 1.8 * (this.curStrength - 0.35));
  }

  private cast() {
    if (!this.active || this.castT >= 0 || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    const dist = 24;
    this.toX = p.position.x + Math.sin(p.facing) * dist;
    this.toZ = p.position.z + Math.cos(p.facing) * dist;
    this.fromX = p.position.x; this.fromY = p.position.y + 1.2; this.fromZ = p.position.z;
    this.castT = 0;
    this.resolveAcc = 0; this.landedT = -1; this.rippleAmp = 0;
    this.aimRing.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.toX, 1, this.toZ) });
  }

  private resolveCast() {
    this.castT = -1;
    this.netGroup.visible = false;
    this.aimRing.setVisible(false);
    const dSchool = Math.hypot(this.sx - this.toX, this.sz - this.toZ);
    let weed = false;
    for (const wpt of this.weedsPos) if (Math.hypot(wpt.x - this.toX, wpt.z - this.toZ) < 4.5) weed = true;
    if (!this.isWater(this.toX, this.toZ)) {
      this.penalty('DRY CAST', 'The net hit land - aim at open water');
    } else if (weed) {
      this.penalty('WEED CAST', 'Weeds tangled the net - 10 seconds lost');
    } else if (dSchool <= 2.6) {
      this.caught++; this.doubles++;
      this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'cast net - whole school' });
      this.game.hud.toast('WHOLE SCHOOL!', `Double catch - +${PAY.job * 2} dollars`);
      this.afterCatch();
    } else if (dSchool <= NET_R + 1.5) {
      this.caught++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cast net school' });
      this.game.hud.toast(`SCHOOL ${this.caught}/${NEED}`, `+${PAY.job} dollars - lead it further next time`);
      this.afterCatch();
    } else {
      this.penalty('MISSED SCHOOL', 'The school drifted on - lead the throw');
    }
  }

  private afterCatch() {
    if (this.caught >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cast net school gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cast-net-school' });
      this.game.hud.toast('GIG LANDED!', `5 schools - +${PAY.gig} dollars`);
      this.stop(false);
      return;
    }
    this.resetSchool();
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.game.hud.toast(big, small);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateFish(t: number) {
    const y = this.waterY(this.sx, this.sz) + 0.25;
    const spin = t * 0.35;
    for (let i = 0; i < FISH_N; i++) {
      const ox = this.fishOff[i * 2], oz = this.fishOff[i * 2 + 1];
      const ca = Math.cos(spin), sa = Math.sin(spin);
      const x = this.sx + ox * ca - oz * sa;
      const z = this.sz + ox * sa + oz * ca;
      _e.set(0, -spin, 0); _q.setFromEuler(_e);
      _m.compose(_s.set(x, y + Math.sin(t * 2 + i) * 0.08, z), _q, _unitScale);
      this.fish.setMatrixAt(i, _m);
      this.fish.setColorAt(i, _c.setHex(i % 2 ? 0xffd23f : 0x35e0ff));
    }
    this.fish.count = FISH_N;
    this.schoolRing.set(this.sx, y + 0.1, this.sz, 5);
    this.schoolRing.setColor(this.gustMag > 5.5 ? 0xff9a3c : this.active ? 0xffd23f : 0x35e0ff);
    this.schoolRing.setVisible(true);
  }

  private updateWeeds() {
    for (let i = 0; i < this.weedsPos.length; i++) {
      const wpt = this.weedsPos[i];
      _m.makeTranslation(wpt.x, this.waterY(wpt.x, wpt.z) + 0.12, wpt.z);
      this.weeds.setMatrixAt(i, _m);
      this.weeds.setColorAt(i, _c.setHex(0x3fae4a));
    }
    this.weeds.count = this.weedsPos.length;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    // 1 Hz: read the gust and the tidal current (no allocations, no per-frame sampling).
    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.sampleCurrent(); }
    // Own drift changes direction slowly; wind + current push on top of it,
    // so the school veers sideways between casts and the last spot goes stale.
    this.dirT += d;
    if (this.dirT > 3.5) {
      this.dirT = 0;
      const a = Math.atan2(this.ownVz, this.ownVx) + (Math.random() - 0.5) * 1.6;
      const sp = 0.7 + Math.random() * 0.7;
      this.ownVx = Math.cos(a) * sp; this.ownVz = Math.sin(a) * sp;
    }
    const windK = 0.14 + Math.max(0, this.gustMag - 3) * 0.02;
    const k = Math.min(1, d * 1.2);
    this.svx += ((this.ownVx + this.windX * windK + this.curX * 1.2) - this.svx) * k;
    this.svz += ((this.ownVz + this.windZ * windK + this.curZ * 1.2) - this.svz) * k;
    this.sx += this.svx * d; this.sz += this.svz * d;
    if (this.sx > CX - 12) { this.sx = CX - 12; this.svx = -Math.abs(this.svx); this.ownVx = -Math.abs(this.ownVx); }
    if (this.sx < CX - 58) { this.sx = CX - 58; this.svx = Math.abs(this.svx); this.ownVx = Math.abs(this.ownVx); }
    if (this.sz > CZ + 36) { this.sz = CZ + 36; this.svz = -Math.abs(this.svz); this.ownVz = -Math.abs(this.ownVz); }
    if (this.sz < CZ - 36) { this.sz = CZ - 36; this.svz = Math.abs(this.svz); this.ownVz = Math.abs(this.ownVz); }
    this.updateFish(t);
    this.updateWeeds();
    const p = this.game.player;
    if (!this.active) {
      if (p && !this.game.dead && !p.vehicle && this.open() &&
        (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'cast-net-start', x: CX, y: 1, z: CZ, r: 14, priority: 4,
          label: `Cast nets - 5 schools pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }
    if (!p || p.vehicle || this.game.dead) { this.stop(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cast-net-school' });
      this.game.hud.toast('OUT OF TIME', `${this.caught} of ${NEED} schools caught`);
      this.stop(false);
      return;
    }
    this.blip.x = this.sx; this.blip.z = this.sz;
    this.game.frameBlips.push(this.blip);
    if (this.castT >= 0) {
      this.castT += d / 0.75;
      if (this.castT >= 1) {
        this.castT = 0.999; this.landedT = 0;
        this.rippleAmp = Math.min(1.6, this.currentStrengthAt(this.toX, this.toZ));
        this.netGroup.position.set(this.toX, this.waterY(this.toX, this.toZ) + 0.2, this.toZ);
        this.netGroup.rotation.set(0, 0, 0);
        this.aimRing.set(this.toX, this.waterY(this.toX, this.toZ) + 0.15, this.toZ, NET_R);
      } else {
        // The net itself is blown and drifted while it flies: read the gust, lead sideways.
        this.toX += (this.windX * 0.12 + this.curX * 0.8) * d;
        this.toZ += (this.windZ * 0.12 + this.curZ * 0.8) * d;
        const k = this.castT;
        this.netGroup.visible = true;
        this.netGroup.position.set(
          this.fromX + (this.toX - this.fromX) * k,
          this.fromY + (this.waterY(this.toX, this.toZ) + 0.2 - this.fromY) * k + Math.sin(k * Math.PI) * 4,
          this.fromZ + (this.toZ - this.fromZ) * k,
        );
        this.netGroup.rotation.set(0, k * 3, 0);
        this.netGroup.scale.set(1, 1, 1);
      }
    }
    if (this.landedT >= 0) {
      // Soak: the net ripples harder where the current is strongest, then resolves.
      this.landedT += d;
      const wob = Math.sin(t * 7) * 0.05 * this.rippleAmp;
      this.netGroup.scale.set(1 + wob, 1, 1 + wob);
      this.netGroup.rotation.z = Math.sin(t * 5.3) * 0.04 * this.rippleAmp;
      this.netGroup.position.y = this.waterY(this.toX, this.toZ) + 0.2 + Math.sin(t * 6.1) * 0.05 * this.rippleAmp;
      this.aimRing.set(this.toX, this.waterY(this.toX, this.toZ) + 0.15, this.toZ, NET_R * (1 + Math.sin(t * 7) * 0.06 * this.rippleAmp));
      if (this.landedT > 0.35) { this.landedT = -1; this.resolveCast(); }
    }
    const nearShore = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 196;
    if (nearShore && this.castT < 0) {
      (this.game as any).interact?.offer({
        id: 'cast-net-throw', x: CX, y: 1, z: CZ, r: 14, priority: 5,
        label: 'Cast net - lead the school',
        act: () => this.cast(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    // Lead for flight + soak: the school keeps moving under the net.
    const leadX = this.svx * 1.1, leadZ = this.svz * 1.1;
    const lead = Math.hypot(leadX, leadZ);
    const hint = lead > 0.6 && this.castT < 0
      ? ` - lead ${Math.abs(leadX) > Math.abs(leadZ) ? (leadX > 0 ? '->' : '<-') : (leadZ > 0 ? 'v' : '^')} ${lead.toFixed(1)}m`
      : ' - face the water, lead the school';
    this.setHud(`NETS ${this.caught}/${NEED} - ${mins}:${String(secs).padStart(2, '0')}${hint}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.active, caught: this.caught, doubles: this.doubles, timeLeft: Math.max(0, Math.round(this.timeLeft)), schoolX: Math.round(this.sx), schoolZ: Math.round(this.sz), casting: this.castT >= 0, open: this.open(), windX: Math.round(this.windX * 10) / 10, windZ: Math.round(this.windZ * 10) / 10, gust: Math.round(this.gustMag * 10) / 10, currentX: Math.round(this.curX * 100) / 100, currentZ: Math.round(this.curZ * 100) / 100, currentStrength: Math.round(this.curStrength * 100) / 100, ripple: Math.round(this.rippleAmp * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.fish?.dispose();
    this.weeds?.dispose();
    this.schoolRing?.remove();
    this.aimRing?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).castNetSchool;
  }
}
