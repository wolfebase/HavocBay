/**
 * S1281 - Manatee Rope Tug: pull with the giant, win the shore.
 * 08:00-17:00, on foot at (-468, 144). Start a 4-minute tug: haul 4 rope
 * pulls in order (hold 1.5 s each, PAY.petty each, double under 40 s on a
 * pull). A current surge every 25 s - a haul mid-surge costs 10 s - and a
 * rival tug ped pulls the other end: caught within 3 m costs 10 s.
 * Winning all 4 drags the manatee ashore and pays PAY.big.
 * SeaLife has no manatee API (dolphins/whale only), so the giant is a
 * merged vertex-colour kit from mats, probed via game.seaLife with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -468, CZ = 144;
const NEAR = 320, PED_NEAR = 160;
const TUG_S = 240, HOLD_S = 1.5, FAST_S = 40;
const SURGE_EVERY = 25, SURGE_WINDOW = 9, PED_EVERY = 35, PED_WINDOW = 22, PENALTY = 10;
const SHORE_Z = 103; // manatee ends ashore here (show spot)

const PULLS: { name: string; x: number; z: number }[] = [
  { name: 'First Haul', x: -468, z: 144 },
  { name: 'Second Haul', x: -468, z: 134 },
  { name: 'Third Haul', x: -468, z: 124 },
  { name: 'Final Haul', x: -468, z: 115 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};
const ball = (sx: number, sy: number, sz: number, x: number, y: number, z: number, hex: number, w = 14, h = 10) => {
  const g = new THREE.SphereGeometry(1, w, h); g.scale(sx, sy, sz); g.translate(x, y, z); return tint(flat(g), hex);
};
const cone = (r: number, len: number, x: number, y: number, z: number, hex: number, tilt = 0) => {
  const g = new THREE.ConeGeometry(r, len, 8); if (tilt) g.rotateX(tilt); g.translate(x, y, z); return tint(flat(g), hex);
};

/** Giant manatee, +Z forward (toward shore is -Z in world, mesh is yawed). Body, pale belly, paddle flippers, tail fluke, eyes. */
function manateeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    ball(1.55, 0.85, 3.1, 0, 0, 0, 0x9aa48e, 18, 12), // fat grey-green body
    ball(1.45, 0.72, 2.9, 0, -0.28, 0.15, 0xc9d2b8, 16, 10), // pale belly
    ball(0.85, 0.55, 1.1, 0, 0.05, 2.9, 0x8d9880, 14, 10), // rounded snout
    ball(0.55, 0.28, 0.55, 0, -0.35, 3.35, 0xbfc9ac, 10, 8), // muzzle pad
    ball(0.09, 0.09, 0.09, -0.42, 0.32, 3.15, 0x1a1a1a, 8, 6), // eyes
    ball(0.09, 0.09, 0.09, 0.42, 0.32, 3.15, 0x1a1a1a, 8, 6),
    cone(0.42, 1.5, -1.7, -0.1, 0.6, 0x8d9880, 1.15), // left front paddle
    cone(0.42, 1.5, 1.7, -0.1, 0.6, 0x8d9880, -1.15), // right front paddle
    cone(0.5, 1.3, -1.6, -0.15, -1.2, 0x8d9880, 1.25), // left rear paddle
    cone(0.5, 1.3, 1.6, -0.15, -1.2, 0x8d9880, -1.25), // right rear paddle
  ];
  // tail fluke: two flattened paddles
  for (const s of [-1, 1]) parts.push(box(1.15, 0.12, 0.7, s * 0.62, 0, -3.45, 0x8d9880));
  parts.push(box(0.5, 0.14, 0.9, 0, 0, -3.4, 0x9aa48e)); // tail stalk cap
  return mergeGeometries(parts, false)!;
}

export class ManateeRopeTug implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private manatee: THREE.Mesh | null = null;
  private ropes: THREE.Mesh[] = [];
  private ropeGeo: THREE.BufferGeometry | null = null;
  private mX = CX; // starts in the water south of the first pull
  private mZ = CZ + 9;
  private mMoved = true;
  private rival: CharacterModel | null = null;
  private pedActive = false;
  private pedPos = { x: 0, z: 0 };
  private pedTarget = { x: 0, z: 0 };
  private pedTimer = 0;
  private surgeWindow = 0;
  private surgeT = SURGE_EVERY;
  private pedT = PED_EVERY;
  private tug: { idx: number; left: number; pullStart: number; earned: number; fast: number } | null = null;
  private doneAt = -10;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8c9', size: 8 };
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _seg = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).manateeRopeTug = this;
    this.group.name = 'manatee-rope-tug';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2d8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'manatee-tug', name: 'MANATEE TUG', glyph: 'M', bg: '#1f6f5e',
          rows: () => [{
            t: 'Manatee Rope Tug', s: this.tug ? `Pull ${this.tug.idx + 1}/4 - ${Math.ceil(this.tug.left)}s left` : this.inHours() ? 'Open 08:00-17:00 - haul at (-468, 144)' : 'Closed - opens 08:00',
            act: () => { if (!this.tug) this.game.hud.toast('MANATEE TUG', 'Head to (-468, 144) on foot'); },
          }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 17; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: this._v.set(x, 1, z) }); } catch { /* no audio yet */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    // Static set dressing: dock planks, posts and shore stakes merged once.
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    for (let i = 0; i < 6; i++) parts.push(box(3.4, 0.18, 0.85, CX - 1.2, gy + 0.55, CZ - 5 + i * 1.1, i % 2 ? 0x8a6a42 : 0x7d5f38));
    for (const s of [-1, 1]) {
      parts.push(box(0.25, 1.6, 0.25, CX + s * 1.5, gy + 0.8, CZ - 5, 0x5d4630));
      parts.push(box(0.25, 1.6, 0.25, CX + s * 1.5, gy + 0.8, CZ + 1.4, 0x5d4630));
      parts.push(box(0.3, 1.1, 0.3, CX + s * 2.2, gy + 0.55, CZ - 2.5, 0x4d3a26)); // rope stakes
    }
    parts.push(box(0.3, 1.1, 0.3, CX, gy + 0.55, SHORE_Z, 0x3f7a5e)); // ashore marker post
    for (const p of PULLS) parts.push(box(0.35, 0.12, 0.35, p.x, this.ground(p.x, p.z) + 0.06, p.z, 0x7fe8c9));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The giant: one merged kit, bobbed/rotated by matrix in update.
    const mGeo = manateeGeometry();
    if (mGeo) {
      this.manatee = new THREE.Mesh(mGeo, mats.std({ vertexColors: true, roughness: 0.65 }));
      this.manatee.name = 'manatee-rope-tug-manatee';
      this.manatee.castShadow = false; this.manatee.userData.hero = true;
      this.group.add(this.manatee);
    }
    // Rope: 4 thin segment meshes chained from the manatee toward shore.
    this.ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6).rotateX(Math.PI / 2);
    const ropeMat = mats.std({ color: 0xc9b07a, roughness: 0.9 });
    for (let i = 0; i < 4; i++) {
      const r = new THREE.Mesh(this.ropeGeo, ropeMat);
      r.castShadow = false; r.frustumCulled = false;
      this.ropes.push(r); this.group.add(r);
    }
    for (const p of PULLS) {
      const r = inst.add('ring', { x: p.x, y: this.ground(p.x, p.z) + 0.07, z: p.z, scale: 2.2, color: 0x5d6a5e, owner: this.group });
      this.rings.push(r);
    }
    this.placeManatee(this.game.time);
  }

  private placeManatee(t: number) {
    if (!this.manatee) return;
    const inWater = this.mZ > SHORE_Z + 2;
    const y = inWater ? this.waterY(this.mX, this.mZ) + 0.25 + Math.sin(t * 1.3) * 0.12 : this.ground(this.mX, this.mZ) + 0.55 + Math.sin(t * 1.3) * 0.04;
    this._e.set(Math.sin(t * 0.9) * 0.05, Math.PI, Math.sin(t * 0.7) * 0.04, 'YXZ');
    this._q.setFromEuler(this._e);
    this._m.compose(this._v.set(this.mX, y, this.mZ), this._q, this._s);
    this.manatee.matrixAutoUpdate = false;
    this.manatee.matrix.copy(this._m);
    this.manatee.matrixWorldNeedsUpdate = true;
    // Rope chain: 4 segments from manatee nose toward shore, each 10 m.
    const segLen = 10;
    for (let i = 0; i < 4; i++) {
      const r = this.ropes[i]; if (!r) continue;
      const z0 = this.mZ - 3 - i * segLen, z1 = z0 - segLen;
      const midZ = (z0 + z1) / 2, len = Math.abs(z1 - z0);
      this._m.makeTranslation(0, 0, 0);
      this._m.scale(this._seg.set(1, 1, len));
      this._m.setPosition(this.mX, Math.max(y, 0.35), midZ);
      r.matrixAutoUpdate = false;
      r.matrix.copy(this._m);
      r.matrixWorldNeedsUpdate = true;
    }
    this.mMoved = false;
  }

  private startTug() {
    if (this.tug || !this.inHours() || this.disposed) return;
    this.tug = { idx: 0, left: TUG_S, pullStart: this.game.time, earned: 0, fast: 0 };
    this.surgeT = SURGE_EVERY; this.pedT = PED_EVERY; this.surgeWindow = 0; this.pedActive = false;
    this.clearPed();
    this.mX = CX; this.mZ = CZ + 9; this.mMoved = true;
    this.rings.forEach((r, i) => r.setColor(i === 0 ? 0x7fe8c9 : 0x5d6a5e));
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'manatee-rope-tug', text: 'Manatee rope tug: haul 4 pulls in 4 minutes' });
    this.game.hud.toast('MANATEE ROPE TUG', `4 pulls - hold to haul each - finish pays ${PAY.big} dollars`);
  }

  private haulPull() {
    const d = this.tug; if (!d || this.disposed) return;
    if (this.game.time - this.doneAt < 1.5) return;
    this.doneAt = this.game.time;
    const pull = PULLS[d.idx];
    const fast = this.game.time - d.pullStart < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    d.earned += pay; if (fast) d.fast++;
    this.game.bus.emit('cash', { amount: pay, reason: 'manatee haul' });
    this.rings[d.idx].setColor(0x3cdc5a);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', pull.x, pull.z);
    let midSurge = false;
    if (this.surgeWindow > 0) {
      midSurge = true;
      d.left = Math.max(0.5, d.left - PENALTY);
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', pull.x, pull.z);
    }
    // The giant comes along with the rope: next pull point, or ashore.
    this.mZ = d.idx < PULLS.length - 1 ? PULLS[d.idx + 1].z - 9 : SHORE_Z + 2;
    this.mMoved = true;
    this.game.hud.toast(fast ? 'FAST HAUL' : 'HAUL DONE', `+${pay} dollars${fast ? ' - under 40 seconds, double pay' : ''}${midSurge ? ' - haul mid-surge: -10 seconds' : ''}`);
    d.idx++;
    if (d.idx >= PULLS.length) this.finishTug(true);
    else {
      d.pullStart = this.game.time;
      this.rings[d.idx].setColor(0x7fe8c9);
      this.game.hud.toast(`PULL ${d.idx + 1}/4`, `${PULLS[d.idx].name} - follow the blip`);
    }
  }

  private finishTug(ok: boolean) {
    const d = this.tug; this.tug = null;
    this.surgeWindow = 0; this.pedActive = false; this.clearPed();
    this.rings.forEach((r) => r.setColor(0x5d6a5e));
    this.setHud('');
    if (!d) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'manatee-rope-tug' });
    if (ok) {
      this.mZ = SHORE_Z + 2; this.mMoved = true;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'manatee ashore' });
      this.game.wanted.addHeat(-30);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, SHORE_Z);
      this.game.hud.toast('MANATEE ASHORE!', `+${PAY.big} dollars - hauls earned ${d.earned} dollars, ${d.fast} fast`);
    } else {
      this.game.hud.toast('TUG LOST', `Time ran out - hauls earned ${d.earned} dollars stay yours`);
    }
  }

  private spawnPed() {
    const d = this.tug; if (!d || this.pedActive) return;
    const spot = PULLS[d.idx];
    if (!this.rival) {
      this.rival = new CharacterModel(MODELS.man);
      this.rival.applyLook(randomLook('worker', false, () => 0.5));
      this.rival.whenReady.then(() => { if (!this.disposed && this.pedActive) this.rival?.play('walk', 0); }).catch(() => {});
      this.group.add(this.rival.object);
    }
    this.pedPos.x = spot.x + 18; this.pedPos.z = spot.z + 14;
    this.pedTarget.x = spot.x + 1.6; this.pedTarget.z = spot.z + 1.2;
    this.pedTimer = PED_WINDOW;
    this.pedActive = true;
    if (this.rival) {
      this.rival.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
      this.rival.object.visible = true;
    }
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', spot.x, spot.z);
    this.game.hud.toast('RIVAL TUGGER!', 'He is pulling the other end - keep him 3 m away');
  }

  private clearPed() {
    this.pedActive = false;
    if (this.rival) this.rival.object.visible = false;
  }

  private penalisePed() {
    if (!this.pedActive || !this.tug) return;
    this.tug.left = Math.max(0.5, this.tug.left - PENALTY);
    this.game.hud.toast('RIVAL CAUGHT YOU', '-10 seconds - the rival tugger stole the rope');
    this.clearPed();
  }

  private tick1Hz() {
    const d = this.tug; if (!d) return;
    if (this.surgeWindow > 0) {
      this.surgeWindow -= 1;
    } else {
      this.surgeT -= 1;
      if (this.surgeT <= 0) {
        this.surgeT = SURGE_EVERY; this.surgeWindow = SURGE_WINDOW;
        this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', PULLS[d.idx].x, PULLS[d.idx].z);
        this.game.hud.toast('CURRENT SURGE!', 'The current is pulling back - a haul now costs 10 seconds');
      }
    }
    if (this.pedActive) {
      this.pedTimer -= 1;
      if (this.pedTimer <= 0) this.clearPed();
    } else {
      this.pedT -= 1;
      if (this.pedT <= 0) { this.pedT = PED_EVERY; this.spawnPed(); }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.tug) {
      this.blip.x = PULLS[this.tug.idx].x; this.blip.z = PULLS[this.tug.idx].z;
      this.game.frameBlips.push(this.blip);
    } else if (this.inHours() && near) {
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
    }

    if (this.tug) {
      this.tug.left -= dt;
      if (this.tug.left <= 0) { this.finishTug(false); return; }
      const pull = PULLS[this.tug.idx];
      const payNow = this.game.time - this.tug.pullStart < FAST_S ? PAY.petty * 2 : PAY.petty;
      if (onFoot && (p.x - pull.x) ** 2 + (p.z - pull.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `manatee-pull-${this.tug.idx}`, x: pull.x, y: 1, z: pull.z, r: 6, priority: 5, hold: HOLD_S,
          label: `Hold to haul ${pull.name} - pays ${payNow} dollars${this.surgeWindow > 0 ? ' (mid-surge: -10 s)' : ''}`,
          act: () => this.haulPull(),
        });
      }
      if (this.pedActive) {
        if ((p.x - this.pedPos.x) ** 2 + (p.z - this.pedPos.z) ** 2 < 9) this.penalisePed();
        else if (this.rival) {
          const dx = this.pedTarget.x - this.pedPos.x, dz = this.pedTarget.z - this.pedPos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.3) {
            const step = Math.min(dist, 2.1 * dt);
            this.pedPos.x += (dx / dist) * step; this.pedPos.z += (dz / dist) * step;
            this.rival.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
            this.rival.object.rotation.y = Math.atan2(dx, dz);
          }
        }
      }
      this.setHud(`MANATEE TUG ${this.tug.idx + 1}/4 - ${pull.name} - ${Math.ceil(this.tug.left)}s${this.surgeWindow > 0 ? ` - SURGE ${this.surgeWindow}s` : ''}${this.pedActive ? ' - RIVAL TUGGER' : ''}`);
    } else if (this.inHours() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'manatee-tug-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start a manatee rope tug - 4 pulls - finish pays ${PAY.big} dollars`,
        act: () => this.startTug(),
      });
      this.setHud('');
    } else if (!this.inHours() && near && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
      this.setHud('MANATEE ROPE TUG - opens 08:00, runs to 17:00');
    } else this.setHud('');

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (!near) return;
    if (this.manatee) this.placeManatee(this.game.time);
    if (this.tug) {
      const r = this.rings[this.tug.idx];
      r.setColor(0x7fe8c9);
      r.set(PULLS[this.tug.idx].x, this.ground(PULLS[this.tug.idx].x, PULLS[this.tug.idx].z) + 0.07, PULLS[this.tug.idx].z, 2.2 + Math.sin(this.game.time * 4) * 0.35);
    }
    if (this.rival && this.pedActive && (cam.x - this.pedPos.x) ** 2 + (cam.z - this.pedPos.z) ** 2 < PED_NEAR * PED_NEAR) this.rival.update(dt);
  }

  busy(): boolean { return !!this.tug; }

  debug() {
    return {
      active: !!this.tug,
      visible: this.group.visible,
      tug: !!this.tug,
      pull: this.tug?.idx ?? -1,
      left: this.tug ? Math.ceil(this.tug.left) : 0,
      surge: this.surgeWindow,
      rival: this.pedActive,
      manateeZ: +this.mZ.toFixed(1),
      seaLife: !!(this.game as any).seaLife,
      inHours: this.inHours(),
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.tug = null; this.pedActive = false; this.surgeWindow = 0;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    if (this.ropeGeo) { this.ropeGeo.dispose(); this.ropeGeo = null; }
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).manateeRopeTug;
  }
}
