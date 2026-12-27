/**
 * S1313 - Tide Clock Heist: steal the tide, keep the clock.
 * Night heist (22:00-04:00, on foot) at the tide-clock pier (262, 683).
 * TideClock itself exposes no dial/arm/bell swap API (only debug()), so this
 * builds its own merged kit: a dial-face tide arm, a beacon lamp and 4 dial
 * channel posts in a south arc around the tower, reusing the pier location.
 * Start at the keeper hut, then work 4 blipped channels in order: hold 2 s
 * at each to swap the tide arm (+PAY.petty, +25% while wanted). The bell
 * rings every 25 s and lights the tower - swapping mid-ring costs 10 s and
 * 50 heat. A keeper ped patrols the hut; being caught within 3 m costs
 * 10 s. Finish all 4 in 240 s for PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 683, BY = 2;
const HUT = { x: 254, z: 680 };
const HEIST_T = 240, HOLD_T = 2, BELL_PERIOD = 25, BELL_LEN = 4, NEAR = 260;
const SWAP_HEAT = 50, SWAP_PENALTY = 10, CATCH_PENALTY = 10;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  return paint(g.translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex);
}

export class TideClockHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private scaffold = new THREE.Group();
  private arm!: THREE.Mesh;
  private beaconMat = mats.unique({ color: 0x2b3a42, emissive: 0xffd25a, emissiveIntensity: 0.15, roughness: 0.4 });
  private beacon!: THREE.Mesh;
  private ring!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c1a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private order: number[] = [];
  private swaps = 0;
  private hasTideClock = false;
  private bellTimer = BELL_PERIOD;
  private bellLeft = 0;
  private bellAcc = 0;
  private keeper: CharacterModel | null = null;
  private keeperPos = new THREE.Vector3(HUT.x + 3, BY, HUT.z - 1);
  private keeperTarget = 0;
  private catchCd = 0;
  private ringCd = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private s = new THREE.Vector3(1, 1, 1);
  private v = new THREE.Vector3();
  private channels: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).tideClockHeist = this;
    this.group.name = 'tide-clock-heist';
    this.game.gfx.scene.add(this.group);
    const tc = this.game.feature?.('TideClock') as { debug?: () => unknown } | undefined;
    this.hasTideClock = !!tc && typeof tc.debug === 'function';
    for (let i = 0; i < 4; i++) {
      const a = -0.9 + i * 0.6;
      this.channels.push({ x: CX + Math.sin(a) * 10.5, z: CZ - Math.cos(a) * 10.5 });
    }
    this.build();
    this.buildScaffold();
    this.ring = inst.add('ring', { x: CX, y: BY + 0.06, z: CZ - 10, scale: 2, color: 0xff8c1a, owner: this.group });
    this.startRing = inst.add('ring', { x: HUT.x, y: BY + 0.06, z: HUT.z, scale: 2.2, color: 0xffd25a, owner: this.group });
    this.spawnKeeper();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x9d8f76, stoneD = 0x7d705c, timber = 0x6b4a2c, timberD = 0x4f3520, brass = 0xc9a227;
    // Dial-face frame + ladder rungs on the south face, beacon mast.
    parts.push(box(CX - 4.4, BY + 9.4, CZ - 3.3, 8.8, 8.4, 0.35, stoneD));
    parts.push(box(CX - 4.4, BY + 13.6, CZ - 3.3, 9.2, 0.5, 0.6, timberD));
    for (let i = 0; i < 8; i++) parts.push(box(CX - 3.4, BY + 1 + i * 1.6, CZ - 3.55, 0.22, 0.22, 0.5, brass));
    parts.push(cyl(CX + 4.4, BY + 7, CZ - 3.5, 0.12, 0.12, 14, timberD, 6));
    parts.push(cyl(CX + 4.4, BY + 14.3, CZ - 3.5, 0.3, 0.3, 0.3, brass, 8));
    // Channel posts: trough, post, valve wheel base.
    for (const c of this.channels) {
      parts.push(box(c.x, BY + 0.5, c.z, 1.5, 1, 1.1, stone));
      parts.push(box(c.x, BY + 1.35, c.z, 0.9, 0.35, 0.7, 0x2e9fb8));
      parts.push(cyl(c.x, BY + 1.7, c.z, 0.4, 0.4, 0.14, brass, 10));
      parts.push(cyl(c.x + 0.9, BY + 1, c.z, 0.08, 0.08, 2, timber, 6));
    }
    // Start-point kiosk beside the hut: lectern, lamp, rope.
    parts.push(box(HUT.x + 2.6, BY + 0.9, HUT.z + 1.5, 0.9, 1.8, 0.9, timber));
    parts.push(box(HUT.x + 2.6, BY + 2.05, HUT.z + 1.5, 1.2, 0.15, 1.2, brass));
    parts.push(cyl(HUT.x + 2.6, BY + 3.2, HUT.z + 1.5, 0.09, 0.09, 2.3, timberD, 6));
    parts.push(box(HUT.x + 2.6, BY + 4.5, HUT.z + 1.5, 0.5, 0.5, 0.5, 0xffe9a0));
    const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
      mesh.name = 'tide-heist-kit';
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      parts.forEach((g) => g.dispose());
    }
    // Tide arm on the dial face: rotates a quarter-turn per swap.
    const ag = new THREE.BoxGeometry(0.22, 2.6, 0.1);
    ag.translate(0, 1.3, 0);
    this.arm = new THREE.Mesh(ag, mats.std({ color: 0x2e9fb8, roughness: 0.3, metalness: 0.85, emissive: 0x0a4a66, emissiveIntensity: 0.7 }));
    this.arm.position.set(CX, BY + 9.4, CZ - 3.65);
    this.arm.rotation.z = -Math.PI / 2;
    this.arm.castShadow = false; this.arm.frustumCulled = false;
    this.group.add(this.arm);
    // Beacon lamp: glows gold while the bell rings.
    this.beacon = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.7, 0.5), this.beaconMat);
    this.beacon.position.set(CX + 4.4, BY + 14.6, CZ - 3.5);
    this.beacon.castShadow = false; this.beacon.frustumCulled = false;
    this.group.add(this.beacon);
  }

  /** 16 m lattice scaffold around the tower - run only (visible while active). */
  private buildScaffold() {
    const parts: THREE.BufferGeometry[] = [];
    const timber = 0x8a6a42, timberD = 0x5a4630, steel = 0x9aa2ad;
    const R = 5.2, H = 16;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      parts.push(cyl(CX + Math.sin(a) * R, BY + H / 2, CZ + Math.cos(a) * R, 0.11, 0.11, H, timber, 6));
      for (let lvl = 1; lvl <= 4; lvl++) {
        const a2 = ((k + 1) / 8) * Math.PI * 2;
        const x1 = CX + Math.sin(a) * R, z1 = CZ + Math.cos(a) * R;
        const x2 = CX + Math.sin(a2) * R, z2 = CZ + Math.cos(a2) * R;
        const len = Math.hypot(x2 - x1, z2 - z1);
        parts.push(box((x1 + x2) / 2, BY + lvl * (H / 4) - 0.1, (z1 + z2) / 2, len, 0.12, 0.12, steel, Math.atan2(-(z2 - z1), x2 - x1)));
        if (lvl < 4) parts.push(box((x1 + x2) / 2, BY + lvl * (H / 4) - 1.1, (z1 + z2) / 2, len, 0.1, 0.1, timberD, Math.atan2(-(z2 - z1), x2 - x1)));
      }
    }
    for (const lvl of [5, 10, 15]) {
      const w = R * 1.5;
      parts.push(box(CX, BY + lvl, CZ, w, 0.18, 0.5, timberD));
      parts.push(box(CX, BY + lvl, CZ - w / 2, w, 0.18, 0.5, timberD));
      parts.push(box(CX, BY + lvl, CZ + w / 2, w, 0.18, 0.5, timberD));
      parts.push(box(CX - w / 2, BY + lvl, CZ, 0.5, 0.18, w, timberD));
      parts.push(box(CX + w / 2, BY + lvl, CZ, 0.5, 0.18, w, timberD));
      parts.push(box(CX, BY + lvl + 1.0, CZ, w, 0.1, 0.1, timberD));
    }
    const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.3 }));
      mesh.name = 'tide-heist-scaffold'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.scaffold.add(mesh);
      parts.forEach((g) => g.dispose());
    }
    this.scaffold.name = 'tide-heist-scaffold-group';
    this.scaffold.visible = false;
    this.group.add(this.scaffold);
  }

  private spawnKeeper() {
    const k = new CharacterModel(MODELS.woman);
    k.applyLook(randomLook('worker', true, () => 0.31));
    k.object.position.copy(this.keeperPos);
    k.whenReady.then(() => k.play('walk', 0)).catch(() => {});
    this.group.add(k.object);
    this.keeper = k;
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 4;
  }

  private start() {
    if (this.active || !this.inHours() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.left = HEIST_T; this.idx = 0; this.swaps = 0;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.bellTimer = BELL_PERIOD; this.bellLeft = 0;
    this.arm.rotation.z = -Math.PI / 2;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-clock-heist', text: 'Swap 4 tide arms before the bell catches you' });
    this.game.bus.emit('toast', { big: 'TIDE CLOCK HEIST', small: `4 channels, ${HEIST_T / 60} minutes - follow the blip` });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private swap() {
    if (!this.active) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'tide arm swap' });
    this.idx++; this.swaps++;
    this.arm.rotation.z -= Math.PI / 2;
    this.ringCd = 0;
    if (this.bellLeft > 0) {
      this.left = Math.max(0, this.left - SWAP_PENALTY);
      this.game.wanted?.addHeat(SWAP_HEAT);
      this.game.bus.emit('toast', { big: 'BELL RINGING!', small: `Swap mid-ring: -${SWAP_PENALTY}s and +${SWAP_HEAT} heat` });
      this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
    } else {
      this.game.bus.emit('toast', { big: `ARM SWAPPED ${this.swaps}/4`, small: `+${pay} dollars${wanted ? ' (wanted bonus)' : ''}` });
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    }
    if (this.idx >= 4) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tide clock heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-clock-heist' });
      this.game.bus.emit('toast', { big: 'TIDE STOLEN!', small: `Clock kept - +${PAY.heist} dollars` });
      this.game.wanted?.addHeat(80);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-clock-heist' });
      this.game.bus.emit('toast', { big: 'HEIST BLOWN', small: 'The tide kept its own time' });
    }
    this.setHud('');
  }

  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, BY + 10, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, swaps: this.swaps, left: Math.ceil(this.left),
      bellLeft: this.bellLeft, hasTideClock: this.hasTideClock };
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dCam = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = dCam <= NEAR;
    this.group.visible = this.visible;
    this.scaffold.visible = this.active;
    this.startRing.setVisible(this.visible && !this.active);
    if (!this.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const dPlayer = Math.hypot(p.x - CX, p.z - CZ);

    // 1 Hz bell clock (hands-free): rings every 25 s for 4 s, tower lights up.
    this.bellAcc += dt;
    if (this.bellAcc >= 1) {
      this.bellAcc = 0;
      if (this.bellLeft > 0) { this.bellLeft--; if (this.bellLeft === 0) this.beaconMat.emissiveIntensity = 0.15; }
      else {
        this.bellTimer--;
        if (this.bellTimer <= 0) {
          this.bellLeft = BELL_LEN; this.bellTimer = BELL_PERIOD;
          this.beaconMat.emissiveIntensity = 2.2;
          this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
          if (this.active) this.game.bus.emit('toast', { big: 'BELL RINGING', small: 'Duck it - swaps now cost time and heat' });
        }
      }
    }
    if (this.bellLeft > 0) this.beaconMat.emissiveIntensity = 1.8 + Math.sin(this.game.time * 9) * 0.9;

    // Keeper ped patrols a small loop around the hut.
    if (this.keeper && dCam < 130) {
      this.keeper.update(dt);
      const tx = HUT.x + Math.cos(this.keeperTarget * 1.7) * 6;
      const tz = HUT.z + Math.sin(this.keeperTarget * 1.7) * 4;
      this.v.set(tx - this.keeperPos.x, 0, tz - this.keeperPos.z);
      const d = this.v.length();
      if (d > 0.6) {
        this.v.multiplyScalar(Math.min(1, (1.6 * dt) / d));
        this.keeperPos.add(this.v);
        this.keeper.object.position.copy(this.keeperPos);
        this.keeper.object.rotation.y = Math.atan2(this.v.x, this.v.z);
        this.keeperTarget += dt * 0.22;
      }
      this.keeper.object.position.y = BY;
    }

    if (!this.active) {
      if (!this.inHours()) {
        this.setHud(`TIDE CLOCK HEIST - nights 22:00-04:00${dPlayer < 40 ? ' - come back after dark' : ''}`);
        this.ring.setVisible(false);
        if (dPlayer < 200) { this.blip.x = HUT.x; this.blip.z = HUT.z; this.blip.color = '#8a93a0'; this.game.frameBlips.push(this.blip); }
        return;
      }
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - HUT.x, p.z - HUT.z) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'tide-clock-heist-start', x: HUT.x, y: BY + 1, z: HUT.z, r: 4.5, priority: 4,
          label: `Steal the tide - 4 arms, finish +${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud(`TIDE CLOCK HEIST - 4 channels, each +${PAY.petty} dollars, finish +${PAY.heist} dollars`);
      } else {
        this.setHud('');
        this.ring.setVisible(false);
        if (dPlayer < 200) { this.blip.x = HUT.x; this.blip.z = HUT.z; this.blip.color = '#ffd25a'; this.game.frameBlips.push(this.blip); }
      }
      return;
    }

    // Active heist.
    if (this.game.dead || this.game.player.vehicle) { this.finish(false); return; }
    this.left -= dt;
    if (this.left <= 0) { this.left = 0; this.finish(false); return; }
    const cur = this.channels[this.order[this.idx]];
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = this.bellLeft > 0 ? '#ff4444' : '#ff8c1a';
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, BY + 0.06, cur.z, 2.2 + Math.sin(this.game.time * 4) * 0.25);
    this.ring.setColor(this.bellLeft > 0 ? 0xff4444 : 0xff8c1a);
    this.ring.setVisible(true);

    // Keeper catch: within 3 m, costs 10 s (cooldown so it cannot chain).
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.catchCd <= 0 && Math.hypot(p.x - this.keeperPos.x, p.z - this.keeperPos.z) < 3) {
      this.catchCd = 6;
      this.left = Math.max(0, this.left - CATCH_PENALTY);
      this.game.bus.emit('toast', { big: 'KEEPER SPOTTED YOU!', small: `-${CATCH_PENALTY} seconds - break line of sight` });
      this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
    }

    if (!this.game.player.vehicle && Math.hypot(p.x - cur.x, p.z - cur.z) < 3.2) {
      (this.game as any).interact?.offer({
        id: 'tide-clock-heist-swap', x: cur.x, y: BY + 1, z: cur.z, r: 3.2, priority: 5, hold: HOLD_T,
        label: `Swap tide arm ${this.idx + 1}/4 - hold, +${PAY.petty} dollars`,
        act: () => this.swap(),
      });
    }
    const mins = Math.floor(this.left / 60), secs = Math.ceil(this.left % 60);
    this.setHud(`TIDE HEIST ${mins}:${String(secs).padStart(2, '0')} - ARM ${this.idx + 1}/4 - ${Math.round(Math.hypot(p.x - cur.x, p.z - cur.z))} m${this.bellLeft > 0 ? ' - BELL RINGING!' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.keeper?.object.parent) this.keeper.object.parent.remove(this.keeper.object);
    this.keeper = null;
    this.ring?.remove();
    this.startRing?.remove();
    this.hud?.remove();
    this.beaconMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).tideClockHeist;
  }
}
