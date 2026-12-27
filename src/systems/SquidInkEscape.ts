/**
 * S1317 Squid Ink Escape - ink the bay, lose the heat.
 * 01:30-03:30 in a boat or swimming with at least one star, arm a 4-minute
 * escape, then hold to throw bait at each of 4 blipped ink pods. Each pod
 * drops 25 heat and pays PAY.petty (double under 40 s); the local squid
 * surfaces every 25 s and a tentacle touch costs 10 s, and 2 patrol boats
 * circle the pods (within 5 m costs 10 s and +25 heat). Ink all 4 pods and
 * shed every star to win PAY.big. SquidEncounter exposes no public ink or
 * surfacing API, so this uses a local squid mesh + inst ink batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 320, CZ = 820;
const NEAR = 300;
const START_H = 1.5, END_H = 3.5;
const DURATION = 240;
const HOLD_S = 1.5;
const POD_R = 5;
const START_R = 16;
const HEAT_DROP = 25;
const FAST_PAY_S = 40;
const SURFACE_PERIOD = 25;
const SURFACE_WINDOW = 6;
const TOUCH_COST = 10;
const PATROL_R = 38;
const CATCH_R = 5;
const COOLDOWN = 20;
const WATER_Y = -0.6;

const PODS: readonly (readonly [number, number])[] = [
  [CX + 28, CZ + 28], [CX - 28, CZ + 28], [CX - 28, CZ - 28], [CX + 28, CZ - 28],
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
function sphere(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) { return part(new THREE.SphereGeometry(r, 12, 10).scale(sx, sy, sz), x, y, z, hex); }
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class SquidInkEscape implements System {
  static anchor = { x: CX, z: CZ, r: 160 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private rings: InstBatch;
  private startRing: InstHandle;
  private inkBatch: InstBatch;
  private squid!: THREE.Mesh;
  private patrol: THREE.Group[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9a55ff', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [0, 1, 2, 3];
  private idx = 0;
  private inked = 0;
  private inkedMask = 0;
  private timeLeft = 0;
  private podT = 0;
  private cooldown = 0;
  private acc = 0;
  private surfaceT = SURFACE_PERIOD;
  private surfaced = 0;
  private touchCd = 0;
  private patrolAng = [0, Math.PI];
  private catchCd = 0;
  private burstT = 0;
  private burstX = CX; private burstZ = CZ;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).squidInkEscape = this;
    this.group.name = 'squid-ink-escape';
    this.dynGroup.name = 'squid-ink-escape-dyn';
    this.dynGroup.visible = false;
    this.buildSquid();
    this.buildPatrolBoats();
    this.rings = inst.batch('ring', 4, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x9a55ff });
    this.rings.visible = false;
    this.inkBatch = inst.batch('orb', 8, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1.3, 0.7, 1.3), color: 0x14001f });
    this.inkBatch.visible = false;
    for (let i = 0; i < 8; i++) { _m.makeTranslation(0, -999, 0); this.inkBatch.setMatrixAt(i, _m); }
    this.startRing = inst.add('ring', { x: CX, y: WATER_Y + 0.15, z: CZ, scale: 4, color: 0x9a55ff, owner: this.group });
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.placePodRings();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#d8b4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'squidink', name: 'SQUID INK', glyph: 'S', bg: '#3a1a5a',
        rows: () => [
          { t: 'Squid Ink Escape', s: this.state === 'active' ? `Pod ${Math.min(this.inked + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s left` : '01:30-03:30, boat or swimming, 1 star+', c: '#d8b4ff' },
          { t: 'Arm escape', s: `${PAY.big} dollars`, act: () => this.arm() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, inked: this.inked, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      surfaced: this.surfaced > 0, patrol: this.patrol.length,
    };
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private inWaterMode(): boolean {
    if ((this.game as any).boating) return true;
    if ((this.game as any).swimming?.swimming === true) return true;
    const p = this.game.player?.position;
    if (p) { try { const w = this.game.city?.waterLevel?.(p.x, p.z); if (typeof w === 'number' && p.y < w + 0.6) return true; } catch { /* not in water */ } }
    return false;
  }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private dropHeat(h: number) {
    const w = this.game.wanted as { heat?: number; addHeat?: (n: number) => void } | undefined;
    if (!w) return;
    w.heat = Math.max(0, (w.heat ?? 0) - h);
    try { w.addHeat?.(0); } catch { /* refresh only */ }
  }

  private buildSquid() {
    const parts: THREE.BufferGeometry[] = [
      sphere(1, 0, 4.5, 0, 0x7a3a8c, 3.2, 8.5, 3.2),
      sphere(1, 0, -1.2, 0, 0x9a55b0, 3.3, 3.8, 3.3),
      sphere(1, 0, -4.2, 0, 0x8a48a0, 2.2, 2.4, 2.2),
      sphere(1, 0, 3.4, 0, 0xe8d8f0, 1.1, 6.5, 1.1),
      cyl(0.55, 0.8, 2.2, 0, -6.2, 0, 0x6a2a7c),
      box(0.35, 5.5, 2.4, 2.9, 6.5, -0.4, 0xd84a9a),
      box(0.35, 5.5, 2.4, -2.9, 6.5, -0.4, 0xd84a9a),
    ];
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) { this.squid = new THREE.Mesh(new THREE.SphereGeometry(3, 10, 8), mats.std({ color: 0x8a48a0 })); this.geos.push(this.squid.geometry); }
    else { this.geos.push(merged); this.squid = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, flatShading: true })); }
    this.squid.name = 'squid-ink-escape-squid';
    this.squid.frustumCulled = false;
    this.squid.castShadow = false;
    this.squid.position.set(CX, WATER_Y - 16, CZ);
    this.squid.visible = false;
    this.dynGroup.add(this.squid);
  }

  private buildPatrolBoats() {
    for (let i = 0; i < 2; i++) {
      const g = new THREE.Group();
      const parts: THREE.BufferGeometry[] = [
        box(2.2, 1, 7, 0, 0.5, 0, i ? 0xc23b22 : 0x2a6fd8),
        box(1.6, 1.2, 2.2, 0, 1.5, -1.2, 0xd8d8d8),
        box(0.3, 0.3, 0.3, 0, 2.3, -1.2, 0xffd23f),
      ];
      const merged = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (merged) {
        this.geos.push(merged);
        const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7 }));
        mesh.castShadow = false;
        g.add(mesh);
      }
      g.visible = false;
      g.name = 'squid-ink-patrol';
      this.dynGroup.add(g);
      this.patrol.push(g);
    }
  }

  private placePodRings() {
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(PODS[i][0], WATER_Y + 0.15, PODS[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setColor(0x6a4a8a);
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private markTarget() {
    for (let i = 0; i < 4; i++) {
      this.rings.handles[i].setColor(i === this.order[this.idx] ? 0x9a55ff : (this.inkedMask & (1 << i)) ? 0x3cdc5a : 0x6a4a8a);
    }
    const [x, z] = PODS[this.order[this.idx]];
    this.blip.x = x; this.blip.z = z;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playSound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.55 }); } catch { /* optional */ }
  }

  private arm() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('SQUID ASLEEP', 'The squid only rises 01:30-03:30'); return; }
    if (!this.inWaterMode()) { this.game.hud.toast('NEED WATER', 'Get in a boat or start swimming to bait the squid'); return; }
    if (this.wantedLevel() < 1) { this.game.hud.toast('NO HEAT', 'Pick up at least one star first - then arm the escape'); return; }
    this.order = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    this.idx = 0; this.inked = 0; this.inkedMask = 0; this.timeLeft = DURATION; this.podT = 0;
    this.surfaceT = SURFACE_PERIOD; this.surfaced = 0; this.touchCd = 0; this.catchCd = 0; this.burstT = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.rings.visible = true;
    this.inkBatch.visible = true;
    this.placePodRings();
    this.markTarget();
    for (let i = 0; i < this.patrol.length; i++) { this.patrol[i].visible = true; this.patrolAng[i] = i * Math.PI; }
    this.game.bus.emit('mission', { kind: 'start', id: 'squid-ink-escape', text: 'Ink 4 pods - shed every star' });
    this.game.hud.toast('SQUID INK ESCAPE', `Ink 4 pods in ${DURATION}s - each drops ${HEAT_DROP} heat`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private inkPod() {
    if (this.state !== 'active') return;
    const pod = this.order[this.idx];
    const [x, z] = PODS[pod];
    const fast = this.podT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.inkedMask |= 1 << pod;
    this.inked++;
    this.burstX = x; this.burstZ = z; this.burstT = 1.5;
    this.refreshInkBatch();
    this.dropHeat(HEAT_DROP);
    this.game.bus.emit('cash', { amount: pay, reason: 'squid ink pod' });
    this.playSound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.game.hud.toast(`POD ${this.inked}/4 INKED`, `Heat -${HEAT_DROP}, +${pay} dollars${fast ? ' (fast double)' : ''} - wanted ${this.wantedLevel()}`);
    if (this.inked >= 4 && this.wantedLevel() <= 0) { this.finish(true); return; }
    if (this.inked >= 4) {
      this.idx = 0; this.podT = 0;
      this.game.hud.toast('HEAT REMAINS', 'All pods inked - keep baiting to shed every star');
    } else {
      this.idx++;
      this.podT = 0;
    }
    this.markTarget();
  }

  private refreshInkBatch() {
    for (let i = 0; i < 4; i++) {
      if (this.inkedMask & (1 << i)) {
        _m.makeTranslation(PODS[i][0], WATER_Y + 0.2, PODS[i][1]);
        this.inkBatch.setMatrixAt(i, _m);
        this.inkBatch.setColorAt(i, _c.setHex(0x14001f));
      }
    }
    this.inkBatch.instanceMatrix.needsUpdate = true;
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'squid ink escape complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'squid-ink-escape' });
      this.game.hud.toast('HIDDEN IN INK', `The squid hid you - bonus +${PAY.big} dollars`);
      this.playSound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'squid-ink-escape' });
      this.game.hud.toast('SQUID INK ESCAPE FAILED', why || 'Out of time');
    }
    this.dynGroup.visible = false;
    this.squid.visible = false;
    for (const g of this.patrol) g.visible = false;
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.touchCd > 0) this.touchCd -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    const hours = this.inHours();
    this.startRing.setVisible(!camFar && this.state === 'idle' && hours);

    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.podT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the ink cleared'); return; }
      // 1 Hz surfacing check.
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc -= 1;
        if (this.surfaced <= 0) {
          this.surfaceT -= 1;
          if (this.surfaceT <= 0) {
            this.surfaceT = SURFACE_PERIOD;
            this.surfaced = SURFACE_WINDOW;
            this.game.hud.toast('THE SQUID SURFACES!', `Tentacles out for ${SURFACE_WINDOW}s - keep ${POD_R + 5}m clear`);
            this.playSound('/assets/audio/kenney-interface-sounds/error_001.ogg');
          }
        } else {
          this.surfaced -= 1;
          if (this.surfaced <= 0) this.squid.visible = false;
        }
      }
      if (this.surfaced > 0) {
        this.squid.visible = true;
        this.squid.position.set(CX, WATER_Y + 2.5 + Math.sin(this.game.time * 0.9) * 0.6, CZ);
        if (this.touchCd <= 0 && Math.hypot(p.x - CX, p.z - CZ) < 11) {
          this.touchCd = 5;
          this.timeLeft = Math.max(0, this.timeLeft - TOUCH_COST);
          this.game.hud.toast('TENTACLE GRAB!', `-${TOUCH_COST}s - the squid clings on`);
        }
      }
      // Ink burst orbs around the latest pod.
      if (this.burstT > 0) {
        this.burstT -= dt;
        const k = 1 - Math.max(0, this.burstT) / 1.5;
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + this.game.time * 0.6;
          _m.makeTranslation(this.burstX + Math.cos(a) * (2 + k * 6), WATER_Y + 0.4 + k * 1.5, this.burstZ + Math.sin(a) * (2 + k * 6));
          this.inkBatch.setMatrixAt(4 + i, _m);
        }
        this.inkBatch.instanceMatrix.needsUpdate = true;
      }
      // Patrol boats circle the pods.
      for (let i = 0; i < this.patrol.length; i++) {
        this.patrolAng[i] += dt * 0.22;
        const x = CX + Math.cos(this.patrolAng[i]) * PATROL_R;
        const z = CZ + Math.sin(this.patrolAng[i]) * PATROL_R;
        const g = this.patrol[i];
        g.position.set(x, WATER_Y + 0.3 + Math.sin(this.game.time * 1.2 + i * 2) * 0.08, z);
        g.rotation.y = -this.patrolAng[i] - Math.PI / 2;
        if (this.catchCd <= 0 && Math.hypot(p.x - x, p.z - z) < CATCH_R) {
          this.catchCd = 8;
          this.timeLeft = Math.max(0, this.timeLeft - TOUCH_COST);
          try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
          this.game.hud.toast('PATROL BOAT SPOTS YOU!', `-${TOUCH_COST}s, heat +25`);
          this.playSound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        }
      }
      const [lx, lz] = PODS[this.order[this.idx]];
      this.blip.x = lx; this.blip.z = lz;
      if (!camFar) this.game.frameBlips.push(this.blip);
      this.setHud(`SQUID INK ${this.inked}/4 - ${Math.ceil(this.timeLeft)}s - wanted ${this.wantedLevel()} - squid ${this.surfaced > 0 ? 'SURFACED!' : `${Math.max(0, Math.ceil(this.surfaceT))}s to surface`}${this.podT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.podT)}s` : ''}`);
      if (camFar) return;
      const inter = (this.game as any).interact;
      if (inter && this.inWaterMode() && Math.hypot(p.x - lx, p.z - lz) < POD_R + 1) {
        inter.offer({
          id: 'squid-ink-pod', x: lx, y: 1, z: lz, r: POD_R, priority: 8, hold: HOLD_S, vehicleOk: true,
          label: `Hold to throw bait - ink pod ${Math.min(this.inked + 1, 4)} - -${HEAT_DROP} heat, ${this.podT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.inkPod(),
        });
      }
      return;
    }

    if (camFar) { this.setHud(''); return; }
    if (this.cooldown > 0) { this.setHud(`SQUID INK ESCAPE - next run in ${Math.ceil(this.cooldown)}s`); return; }
    if (!hours) {
      this.setHud(`SQUID INK ESCAPE - the squid rises 01:30-03:30, finish pays ${PAY.big} dollars`);
      return;
    }
    const lvl = this.wantedLevel();
    if (Math.hypot(p.x - CX, p.z - CZ) < 160) this.game.frameBlips.push(this.blip);
    this.setHud(lvl >= 1
      ? `SQUID INK ESCAPE - ${lvl} star${lvl > 1 ? 's' : ''} - boat or swim in and arm, finish pays ${PAY.big} dollars`
      : `SQUID INK ESCAPE - pick up a star first, then boat or swim in to arm (${PAY.big} dollars)`);
    const inter = (this.game as any).interact;
    if (inter && this.inWaterMode() && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'squid-ink-arm', x: CX, y: 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
        label: lvl >= 1 ? `Arm squid ink escape - 4 pods, ${PAY.big} dollars` : 'Squid ink escape - needs 1 star',
        act: () => this.arm(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.dynGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.rings.dispose();
    this.inkBatch.dispose();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).squidInkEscape;
  }
}
