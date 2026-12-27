/**
 * S1310 Foghorn Getaway - sound your way out of the fog.
 * Drive in with at least one star: arm a 4-minute getaway, then hold to
 * sound 4 blipped foghorn posts (vehicleOk, 1 s hold). Each blast rings out
 * 30 m and drops 25 heat, paying PAY.petty (double if sounded under 40 s
 * since it became the target). Two pursuer cars circle the posts; a dense
 * fog bank every 25 s halves the sound ring and a post sounded in dense
 * fog costs 10 s. Shed every star after sounding all 4 posts to bank
 * PAY.big. Fog reads game.weather.cur.fog when present, else a dawn/dusk
 * local flag. Perf: merged post kit, instanced post rings, one blast ring
 * mesh, one fog disc, one blip, 1 Hz fog check, at most 2 pursuer cars.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -371, CZ = -144;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1;
const POST_R = 5;
const START_R = 8;
const RING_R = 30;
const HEAT_DROP = 25;
const FAST_PAY_S = 40;
const FOG_PERIOD = 25;
const FOG_WINDOW = 6;
const FOG_COST = 10;
const ORBIT_R = 38;
const COOLDOWN = 20;

const POSTS: readonly (readonly [number, number])[] = [
  [CX + 13, CZ + 9], [CX - 13, CZ + 9], [CX - 13, CZ - 9], [CX + 13, CZ - 9],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) { g.translate(x, y, z); return tint(flat(g), hex); }
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) { return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) { return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex); }
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12) { return part(new THREE.ConeGeometry(r, h, seg), x, y, z, hex); }
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const _m = new THREE.Matrix4();

export class FoghornGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private rings: InstBatch;
  private startRing: InstHandle;
  private blast: THREE.Mesh;
  private blastMat: THREE.MeshBasicMaterial;
  private fogDisc: THREE.Mesh;
  private fogMat: THREE.MeshBasicMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#6fe3ff', size: 9 };
  private postY: number[] = [];
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [0, 1, 2, 3];
  private idx = 0;
  private sounded = 0;
  private timeLeft = 0;
  private postT = 0;
  private cooldown = 0;
  private fogAcc = 0;
  private fogT = FOG_PERIOD;
  private fogActive = 0;
  private weatherFog = 0;
  private blastT = 0;
  private blastDur = 0.9;
  private blastX = CX; private blastY = 0; private blastZ = CZ; private blastR = RING_R;
  private pursuers: Vehicle[] = [];
  private orbitAng = [0, Math.PI];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).foghornGetaway = this;
    this.group.name = 'foghorn-getaway';
    this.dynGroup.name = 'foghorn-getaway-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.blastMat = mats.uniqueBasic({ color: 0x9feaff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }) as THREE.MeshBasicMaterial;
    const blastGeo = new THREE.RingGeometry(0.86, 1, 40);
    this.geos.push(blastGeo);
    this.blast = new THREE.Mesh(blastGeo, this.blastMat);
    this.blast.rotation.x = -Math.PI / 2; this.blast.position.y = 0.35;
    this.blast.visible = false; this.blast.renderOrder = 2;
    this.dynGroup.add(this.blast);
    this.fogMat = mats.uniqueBasic({ color: 0xcfe0ea, transparent: true, opacity: 0, depthWrite: false }) as THREE.MeshBasicMaterial;
    const fogGeo = new THREE.CircleGeometry(46, 32);
    this.geos.push(fogGeo);
    this.fogDisc = new THREE.Mesh(fogGeo, this.fogMat);
    this.fogDisc.rotation.x = -Math.PI / 2; this.fogDisc.position.set(CX, 0.25, CZ);
    this.fogDisc.visible = false; this.fogDisc.renderOrder = 1;
    this.dynGroup.add(this.fogDisc);
    this.rings = inst.batch('ring', 4, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x6fe3ff });
    this.rings.visible = false;
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x6fe3ff, owner: this.group });
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.placePostRings();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'foghorn', name: 'FOGHORN', glyph: 'F', bg: '#2a6f8f',
        rows: () => [
          { t: 'Foghorn Getaway', s: this.state === 'active' ? `Post ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `At ${CX}, ${CZ} - 4 posts, finish ${PAY.big} dollars`, c: '#6fe3ff' },
          { t: 'Arm getaway', s: 'Needs a car and 1 star', act: () => this.arm() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, sounded: this.sounded, target: this.state === 'active' ? this.order[this.idx] : -1,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      fogActive: this.denseFog(), weatherFog: Math.round(this.weatherFog * 100) / 100,
      pursuers: this.pursuers.filter((v) => !v.destroyed).length,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }

  private denseFog(): boolean { return this.fogActive > 0 || this.weatherFog >= 0.7; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of POSTS) {
      const y = this.ground(x, z);
      this.postY.push(y);
      parts.push(box(3.4, 0.25, 3.4, x, y + 0.12, z, 0x4a5a66));
      parts.push(cyl(0.22, 0.3, 3.4, x, y + 1.95, z, 0x8a9096, 8));
      parts.push(cyl(0.42, 0.2, 0.7, x, y + 3.85, z, 0xc23b22, 10));
      parts.push(cone(0.55, 0.9, x, y + 4.5, z, 0xffd23f, 12));
      parts.push(box(0.9, 0.35, 0.9, x, y + 0.45, z, 0x2e3a44));
      parts.push(cyl(0.07, 0.07, 1.1, x + 1.5, y + 0.55, z, 0x6fe3ff, 6));
    }
    parts.push(box(4, 0.3, 4, CX, this.ground(CX, CZ) + 0.15, CZ, 0x4a5a66));
    parts.push(cyl(0.16, 0.2, 3, CX, this.ground(CX, CZ) + 1.5, CZ, 0x8a9096, 8));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private placePostRings() {
    for (let i = 0; i < 4; i++) {
      const [x, z] = POSTS[i];
      _m.makeTranslation(x, this.postY[i] + 0.07, z);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setColor(0x8a9aa6);
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private markTarget() {
    for (let i = 0; i < 4; i++) this.rings.handles[i].setColor(i === this.order[this.idx] ? 0x6fe3ff : this.soundedOf(i) ? 0x3cdc5a : 0x8a9aa6);
    const [x, z] = POSTS[this.order[this.idx]];
    this.blip.x = x; this.blip.z = z;
  }

  private soundedOf(postIdx: number): boolean {
    if (this.sounded > 4) return true; // every post sounded at least once
    for (let k = 0; k < Math.min(this.sounded, 4); k++) if (this.order[k] === postIdx) return true;
    return false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private arm() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to a foghorn post to sound your way out'); return; }
    if (this.wantedLevel() < 1) { this.game.hud.toast('NO HEAT', 'Pick up at least one star first - then arm the getaway'); return; }
    this.order = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    this.idx = 0; this.sounded = 0; this.timeLeft = DURATION; this.postT = 0;
    this.fogT = FOG_PERIOD; this.fogAcc = 0; this.fogActive = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.rings.visible = true;
    this.placePostRings();
    this.markTarget();
    this.spawnPursuers();
    this.game.bus.emit('mission', { kind: 'start', id: 'foghorn-getaway', text: 'Sound 4 foghorns - shed every star' });
    this.game.hud.toast('FOGHORN GETAWAY', `Sound 4 posts in ${DURATION}s - each blast drops ${HEAT_DROP} heat`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private spawnPursuers() {
    this.clearPursuers();
    for (let i = 0; i < 2; i++) {
      try {
        const a = this.orbitAng[i];
        const x = CX + Math.cos(a) * ORBIT_R, z = CZ + Math.sin(a) * ORBIT_R;
        const v = this.game.spawnVehicle('police', new THREE.Vector3(x, this.ground(x, z) + 0.9, z), -a + Math.PI / 2);
        v.siren = true;
        v.input.throttle = 0.8;
        this.pursuers.push(v);
      } catch { /* pursuer optional */ }
    }
  }

  private clearPursuers() {
    for (const c of this.pursuers) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.pursuers.length = 0;
  }

  private soundPost() {
    if (this.state !== 'active') return;
    const post = this.order[this.idx];
    const [x, z] = POSTS[post];
    const dense = this.denseFog();
    const fast = this.postT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.blastX = x; this.blastY = this.postY[post]; this.blastZ = z;
    this.blastR = dense ? RING_R / 2 : RING_R;
    this.blastT = this.blastDur; this.blast.visible = true;
    const w = this.game.wanted;
    if (w) { w.heat = Math.max(0, w.heat - HEAT_DROP); try { w.addHeat(0); } catch { /* refresh only */ } }
    this.game.bus.emit('cash', { amount: pay, reason: 'foghorn blast' });
    this.sounded++;
    this.playSound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (dense) {
      this.timeLeft = Math.max(0, this.timeLeft - FOG_COST);
      this.game.hud.toast(`FOGHORN ${this.sounded} SOUNDED`, `Dense fog! Ring halved, -${FOG_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`FOGHORN ${this.sounded} SOUNDED`, `Heat -${HEAT_DROP}, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    if (this.sounded >= 4 && this.wantedLevel() <= 0) { this.finish(true); return; }
    if (this.idx + 1 < this.order.length) this.idx++;
    else { this.idx = 0; this.postT = 0; this.game.hud.toast('HEAT REMAINS', 'Sound the posts again - shed every star'); }
    this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'foghorn getaway complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'foghorn-getaway' });
      this.game.hud.toast('VANISHED IN THE FOG', `All stars shed - bonus +${PAY.big} dollars`);
      this.playSound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'foghorn-getaway' });
      this.game.hud.toast('FOGHORN GETAWAY FAILED', why || 'Out of time');
    }
    this.dynGroup.visible = false;
    this.rings.visible = false;
    this.blast.visible = false; this.fogDisc.visible = false;
    this.clearPursuers();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updatePursuers(dt: number) {
    for (let i = 0; i < this.pursuers.length; i++) {
      const v = this.pursuers[i];
      if (!v || v.destroyed || this.game.player.vehicle === v) continue;
      this.orbitAng[i] += dt * 0.25;
      const tx = CX + Math.cos(this.orbitAng[i]) * ORBIT_R;
      const tz = CZ + Math.sin(this.orbitAng[i]) * ORBIT_R;
      const p = v.position;
      const want = Math.atan2(tx - p.x, tz - p.z);
      const diff = wrapPi(want - v.yaw);
      v.input.steer = THREE.MathUtils.clamp(-diff * 1.6, -1, 1);
      v.input.throttle = Math.abs(diff) > 1.1 ? 0.35 : 0.8;
      v.input.handbrake = false;
    }
  }

  private playSound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.55 }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    this.startRing.setVisible(!camFar && this.state === 'idle');

    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.postT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the fog thinned'); return; }
      // 1 Hz fog check: real weather fog, else a dawn/dusk local flag.
      this.fogAcc += dt;
      if (this.fogAcc >= 1) {
        this.fogAcc -= 1;
        const wx = (this.game as any).weather;
        const wf = typeof wx?.cur?.fog === 'number' ? wx.cur.fog : null;
        this.weatherFog = wf !== null ? wf : (this.game.gfx.timeOfDay < 5.5 || this.game.gfx.timeOfDay > 19.5 ? 0.6 : 0);
        this.fogT -= 1;
        if (this.fogT <= 0) {
          this.fogT = FOG_PERIOD; this.fogActive = FOG_WINDOW;
          this.game.hud.toast('DENSE FOG BANK', `Sound rings halved for ${FOG_WINDOW}s - posts cost ${FOG_COST}s`);
          this.playSound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        }
      }
      if (this.fogActive > 0) this.fogActive -= dt;
      const dense = this.denseFog();
      if (this.fogActive > 0 || this.weatherFog >= 0.5) {
        this.fogDisc.visible = true;
        this.fogMat.opacity = dense ? 0.22 : 0.12;
      } else this.fogDisc.visible = false;
      // Blast ring: one mesh expanding and fading.
      if (this.blastT > 0) {
        this.blastT -= dt;
        const k = 1 - Math.max(0, this.blastT) / this.blastDur;
        const r = 2 + (this.blastR - 2) * k;
        this.blast.position.set(this.blastX, this.blastY + 0.35, this.blastZ);
        this.blast.scale.set(r, r, r);
        this.blastMat.opacity = 0.85 * (1 - k);
        if (this.blastT <= 0) { this.blast.visible = false; this.blastMat.opacity = 0; }
      }
      const [lx, lz] = POSTS[this.order[this.idx]];
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      this.setHud(`FOGHORN ${Math.min(this.sounded, 4)}/4 - ${Math.ceil(this.timeLeft)}s - ${Math.max(0, Math.ceil(this.fogT))}s to fog bank${dense ? ' - DENSE FOG (ring halved)' : ''}${this.postT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.postT)}s` : ''}`);
      if (camFar) return;
      this.updatePursuers(dt);
      const inter = (this.game as any).interact;
      if (inter && this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < POST_R + 1) {
        inter.offer({
          id: 'foghorn-post', x: lx, y: 1, z: lz, r: POST_R, priority: 8, hold: HOLD_S, vehicleOk: true,
          label: `Hold to sound foghorn ${this.sounded + 1} - -${HEAT_DROP} heat, ${this.postT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${dense ? ' (dense fog!)' : ''}`,
          act: () => this.soundPost(),
        });
      }
      return;
    }

    if (camFar) { this.setHud(''); return; }
    if (this.cooldown > 0) { this.setHud(`FOGHORN GETAWAY - next run in ${Math.ceil(this.cooldown)}s`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 160) this.game.frameBlips.push(this.blip);
    const lvl = this.wantedLevel();
    this.setHud(lvl >= 1
      ? `FOGHORN GETAWAY - ${lvl} star${lvl > 1 ? 's' : ''} - drive in and arm, finish pays ${PAY.big} dollars`
      : `FOGHORN GETAWAY - pick up a star first, then drive in to arm (${PAY.big} dollars)`);
    const inter = (this.game as any).interact;
    if (inter && this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'foghorn-arm', x: CX, y: 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
        label: lvl >= 1 ? `Arm foghorn getaway - 4 posts, ${PAY.big} dollars` : 'Foghorn getaway - needs 1 star',
        act: () => this.arm(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') { this.state = 'idle'; this.dynGroup.visible = false; }
    this.clearPursuers();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.blastMat.dispose(); this.fogMat.dispose();
    this.rings.dispose();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).foghornGetaway;
  }
}
