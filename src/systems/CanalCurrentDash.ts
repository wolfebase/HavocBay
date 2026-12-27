import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Canal runs north-south on the line x=-51, between the streets z=-410 and z=-328
// (entry head z=-398, lock gate downstream at z=-342 - every bank stays >8 m from a street).
// Current drags +z. The fun: the hour sets the current, and the current does the moving.
// Ride it downstream for double banks, then fight it back upstream for singles.
const CH_X = -51, CX = CH_X, CZ = -370;
const SIGN_X = -64, SIGN_Z = -340; // start sign + lamp on the pavement, 12 m off street z -328
const UP_Z = -398, GATE_Z = -342;
const NEAR = 300;
const DROP_Z = [-392, -382, -372, -362];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
}

export class CanalCurrentDash implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CH_X, z: DROP_Z[0], color: '#3cdcff', size: 9 };
  private ring: InstHandle | null = null;
  private drops: ReturnType<typeof inst.batch> | null = null;
  private water: THREE.Mesh | null = null;
  private waterMat: THREE.MeshStandardMaterial | null = null;
  private gateL: THREE.Mesh | null = null;
  private gateR: THREE.Mesh | null = null;
  private keepers: { m: CharacterModel; x: number; z: number; dir: number; phase: number; spotCd: number }[] = [];
  private disposed = false;
  private active = false;
  private leg: 'down' | 'up' = 'down';
  private finishing = false;
  private nextIdx = 0;
  private got: boolean[] = [false, false, false, false];
  private banked = 0;
  private firstTip = false;
  private spotCd = 0;
  private sweepCd = 0;
  private dropT = 0;
  private leaveT = 0;
  private verified = false;

  constructor(private game: Game) {
    (game as any).canalCurrentDash = this;
    this.group.name = 'canal-current-dash';
    this.set.name = 'canal-current-dash-set';
    game.gfx.scene.add(this.group);
    this.group.add(this.set);
    try {
      const peds = (game as any).pedestrians?.peds;
      const player = game.player;
      const tod = game.gfx.timeOfDay;
      this.verified = Array.isArray(peds) && !!player && typeof tod === 'number';
      if (!this.verified) console.info('[CanalCurrentDash] pedestrians/player/timeOfDay fallback: local keepers, (-51,-370), 09:00-17:00, on foot');
    } catch { this.verified = false; }
    this.build();
    // Permanent start dressing only: one sign with a lamp on the pavement.
    // The basin, water, gates and gantry live in this.set and are run only.
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, rotY: Math.PI, text: 'CURRENT', color: 0x2a6f7a });
    props.add(this.group, 'lamp', { x: SIGN_X + 3, z: SIGN_Z });
    this.ring = inst.add('ring', { x: SIGN_X, y: 0.06, z: SIGN_Z, scale: 2.5, color: 0x3cdcff, owner: this.group });
    this.drops = inst.batch('orb', 4, { owner: this.set, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xffd23f });
    this.refreshDrops();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnKeepers();
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'currentdash', name: 'CURRENT', glyph: 'C', bg: '#14708a',
          rows: () => [
            { t: 'Canal Current Dash', s: this.active ? `${this.leg === 'down' ? 'Downstream' : 'Upstream'} - banked ${this.banked} - current ${this.currentSpeed().toFixed(1)} m/s` : `Open 09:00-17:00 - current ${this.currentSpeed().toFixed(1)} m/s, ride downstream, fight back`, c: '#9beaff' },
            { t: 'Ride the current', s: `Start sign at ${SIGN_X}, ${SIGN_Z} - ${PAY.score} dollars bonus for a full round trip`, act: () => { /* travel: the start blips on the minimap */ } },
          ],
        });
      } catch { /* phone optional */ }
    }
    this.set.visible = false;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 17;
  }

  // Hour-driven current: slack at dawn/dusk, strongest at 13:00. Always +z (downstream).
  private currentSpeed(): number {
    const h = this.game.gfx.timeOfDay;
    const peak = Math.max(0, 1 - Math.abs(h - 13) / 7);
    return 2 + 4 * peak;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    return mesh;
  }

  private build() {
    const stone = mats.std({ color: 0x8d939b, roughness: 0.95 });
    const dark = mats.std({ color: 0x3a4148, roughness: 0.7, metalness: 0.4 });
    const rust = mats.std({ color: 0xb5532a, roughness: 0.75, metalness: 0.3 });
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 12, 1.1, 60, CH_X - 6.5, 0.55, -370);
    box(parts, 12, 1.1, 60, CH_X + 6.5, 0.55, -370);
    box(parts, 13, 1.1, 4, CH_X, 0.55, UP_Z - 1.5);
    box(parts, 13, 1.1, 4, CH_X, 0.55, GATE_Z + 2);
    box(parts, 2.4, 3.2, 2.4, CH_X - 6.2, 1.6, UP_Z + 2);
    box(parts, 2.4, 3.2, 2.4, CH_X + 6.2, 1.6, UP_Z + 2);
    box(parts, 2.4, 3.2, 2.4, CH_X - 6.2, 1.6, GATE_Z - 1);
    box(parts, 2.4, 3.2, 2.4, CH_X + 6.2, 1.6, GATE_Z - 1);
    box(parts, 14, 0.7, 2, CH_X, 3.5, UP_Z + 2);
    box(parts, 14, 0.7, 2, CH_X, 3.5, GATE_Z - 1);
    box(parts, 1.2, 2.6, 1.2, CH_X - 5.2, 1.3, -386);
    box(parts, 1.2, 2.6, 1.2, CH_X + 5.2, 1.3, -386);
    box(parts, 1.2, 2.6, 1.2, CH_X - 5.2, 1.3, -354);
    box(parts, 1.2, 2.6, 1.2, CH_X + 5.2, 1.3, -354);
    this.merged(parts, stone);
    const iron: THREE.BufferGeometry[] = [];
    box(iron, 0.8, 1.4, 12, CH_X - 4.8, 1.9, -386, 0.06);
    box(iron, 0.8, 1.4, 12, CH_X + 4.8, 1.9, -386, -0.06);
    this.merged(iron, dark);
    const rustParts: THREE.BufferGeometry[] = [];
    box(rustParts, 3.4, 1.1, 1.6, CH_X - 5.6, 0.55, -394, 0.2);
    box(rustParts, 3.4, 1.1, 1.6, CH_X + 5.6, 0.55, -350, -0.15);
    this.merged(rustParts, rust);
    this.waterMat = mats.unique({ color: 0x1d7f9e, roughness: 0.25, metalness: 0.1, emissive: 0x0a3d4d, emissiveIntensity: 0.7 });
    this.myMats.push(this.waterMat);
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(10, 56), this.waterMat);
    this.geos.push(this.water.geometry as THREE.BufferGeometry);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(CH_X, 0.32, -370);
    this.water.receiveShadow = true;
    this.water.matrixAutoUpdate = false; this.water.updateMatrix();
    this.set.add(this.water);
    const leafMat = mats.std({ color: 0x7a3b1e, roughness: 0.7, metalness: 0.35 });
    this.gateL = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.2, 0.5), leafMat);
    this.gateR = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.2, 0.5), leafMat);
    this.geos.push(this.gateL.geometry as THREE.BufferGeometry, this.gateR.geometry as THREE.BufferGeometry);
    this.gateL.castShadow = false; this.gateR.castShadow = false;
    this.set.add(this.gateL, this.gateR);
    this.setGate(1);
    try {
      props.add(this.set, 'gantry', { x: CH_X, z: CZ, rotY: 0, text: 'CURRENT', color: 0x3cdcff });
      props.add(this.set, 'barrels', { x: CH_X + 1.2, z: -394, color: 0x2a6fd8 });
      props.add(this.set, 'barrels', { x: CH_X - 1.4, z: -390, color: 0xc0392b });
      props.add(this.set, 'crates', { x: CH_X + 5.5, z: -392, color: 0xb5532a });
      props.add(this.set, 'neon', { x: CH_X, y: 4.2, z: -370, text: 'CURRENT', color: 0x3cdcff });
      props.add(this.set, 'lamp', { x: CH_X + 6.5, z: -388 });
      props.add(this.set, 'lamp', { x: CH_X - 6.5, z: -352 });
      props.add(this.set, 'cones', { x: CH_X - 8, z: -392, color: 0xff8c2a });
      props.add(this.set, 'bench', { x: CH_X + 8, z: -382, rotY: -Math.PI / 2 });
    } catch { /* props optional */ }
  }

  private setGate(openFrac: number) {
    const off = 2.6 + openFrac * 3.4;
    if (this.gateL) { this.gateL.position.set(CH_X - off, 1.15, GATE_Z - 1); this.gateL.matrixAutoUpdate = false; this.gateL.updateMatrix(); }
    if (this.gateR) { this.gateR.position.set(CH_X + off, 1.15, GATE_Z - 1); this.gateR.matrixAutoUpdate = false; this.gateR.updateMatrix(); }
  }

  private spawnKeepers() {
    if (this.keepers.length) return;
    const spots: [number, number][] = [[CH_X - 8, -392], [CH_X + 8, -374], [CH_X - 8, -362], [CH_X + 8, -348]];
    spots.forEach(([x, z], i) => {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.13 + i * 0.17));
        m.object.position.set(x, 0, z);
        m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
        this.group.add(m.object);
        this.keepers.push({ m, x, z, dir: i % 2 ? 1 : -1, phase: i * 1.7, spotCd: 0 });
      } catch { /* keeper optional */ }
    });
    void (this.game as any).pedestrians?.peds;
  }

  private refreshDrops() {
    if (!this.drops) return;
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CH_X, 1.1 + Math.sin(this.game.time * 2 + i * 1.3) * 0.08, DROP_Z[i]);
      this.drops.setMatrixAt(i, _m);
      _c.setHex(this.got[i] ? 0x2a6f4a : i === this.nextIdx && this.active ? 0x3cdcff : 0xffd23f);
      this.drops.setColorAt(i, _c);
    }
    this.drops.visible = true;
  }

  private blipToNext() {
    if (this.finishing) { this.blip.x = CH_X; this.blip.z = UP_Z; return; }
    this.blip.x = CH_X; this.blip.z = DROP_Z[this.nextIdx];
  }

  private start() {
    if (this.active || !this.open()) return;
    this.set.visible = true;
    this.ring?.set(SIGN_X, 0.06, SIGN_Z, 2.5);
    this.active = true;
    this.leg = 'down'; this.finishing = false; this.nextIdx = 0;
    this.got = [false, false, false, false]; this.banked = 0; this.firstTip = false;
    this.spotCd = 0; this.sweepCd = 0; this.dropT = 0; this.leaveT = 0;
    this.refreshDrops(); this.blipToNext();
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-current-dash', text: 'Ride the current downstream - doubles, then fight back upstream - singles' });
    this.game.hud.toast('CURRENT DASH', `Current ${this.currentSpeed().toFixed(1)} m/s - ride downstream, doubles bank`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CH_X, 1, UP_Z) });
  }

  private end(ok: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.set.visible = false;
    this.ring?.set(SIGN_X, 0.06, SIGN_Z, 2.5);
    this.setGate(1);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'canal-current-dash' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'canal current dash round trip' });
      this.game.hud.toast('ROUND TRIP', `+${PAY.score} dollars bonus - ${this.banked} dollars banked on the stops`);
    } else {
      this.game.hud.toast('DASH ENDED', reason);
    }
  }

  stop() { if (this.active) this.end(false, 'Dash stopped'); }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // The current itself: blend the on-foot player's velocity downstream while in the
  // channel, so standing still visibly drifts and upstream sprinting still fights it.
  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || this.game.dead) return;
    const p = this.game.player;
    if (p.vehicle) return;
    if (Math.abs(p.position.x - CH_X) > 6 || p.position.z < UP_Z - 6 || p.position.z > GATE_Z + 6) return;
    p.velocity.z += (this.currentSpeed() - p.velocity.z) * Math.min(1, dt * 2.5);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); this.set.visible = false; return; }
    const d = Math.min(dt, 0.05);
    const cs = this.currentSpeed();
    if (this.waterMat) this.waterMat.emissiveIntensity = 0.35 + (cs / 6) * 0.45 + Math.sin(this.game.time * 2.2) * 0.08;
    if (this.active) {
      this.set.visible = true;
      this.setGate(0.45 + 0.55 * (cs / 6));
      if (this.spotCd > 0) this.spotCd -= d;
      if (this.sweepCd > 0) this.sweepCd -= d;
      this.dropT += d;
      if (this.dropT > 0.4) { this.dropT = 0; this.refreshDrops(); }
      const p = this.game.player;
      // Left the canal area for good: end it, no timer.
      if (Math.abs(p.position.x - CH_X) > 40 || p.position.z < UP_Z - 25 || p.position.z > GATE_Z + 25) {
        this.leaveT += d;
        if (this.leaveT > 6) { this.end(false, 'You left the canal'); return; }
      } else this.leaveT = 0;
      // Carried past the gate: knock back upstream with a shove, no penalty timer.
      if (p.position.z > GATE_Z + 6 && this.sweepCd <= 0) {
        this.sweepCd = 3;
        p.velocity.z = -8;
        this.game.hud.toast('SWEPT PAST THE GATE', 'The current carried you - fight back upstream');
      }
      // Finished both legs: reach the upstream entry ring.
      if (this.finishing && !p.vehicle && Math.abs(p.position.x - CH_X) < 6 && p.position.z < UP_Z + 3) {
        this.end(true, ''); return;
      }
      // Next stop only, in leg order. Downstream banks double, upstream banks single.
      if (!this.finishing && !p.vehicle && !this.game.dead && Math.abs(p.position.x - CH_X) < 5 && Math.abs(p.position.z - DROP_Z[this.nextIdx]) < 3.5) {
        const down = this.leg === 'down';
        (this.game as any).interact?.offer({
          id: `current-dash-stop-${this.nextIdx}`, x: CH_X, y: 1.1, z: DROP_Z[this.nextIdx], r: 4, priority: 4,
          label: down ? `Bank double - ${PAY.job * 2} dollars` : `Bank single - ${PAY.job} dollars`,
          act: () => {
            if (!this.active || this.finishing || this.got[this.nextIdx]) return;
            const i = this.nextIdx;
            this.got[i] = true;
            let amount = down ? PAY.job * 2 : PAY.job;
            if (!this.firstTip) { this.firstTip = true; amount += PAY.petty; }
            this.banked += amount;
            this.game.bus.emit('cash', { amount, reason: down ? 'canal current dash - downstream double' : 'canal current dash - upstream single' });
            this.game.hud.toast(down ? 'DOUBLE BANK' : 'SINGLE BANK', `+${amount} dollars - banked ${this.banked}`);
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CH_X, 1, DROP_Z[i]) });
            if (down) {
              this.nextIdx++;
              if (this.nextIdx >= 4) {
                this.leg = 'up'; this.nextIdx = 3; this.got = [false, false, false, false];
                this.game.hud.toast('DOWNSTREAM DONE', 'Fight back upstream - singles now');
              }
            } else {
              this.nextIdx--;
              if (this.nextIdx < 0) { this.finishing = true; this.game.hud.toast('ALL STOPS BANKED', 'Reach the upstream entry for the bonus'); }
            }
            this.refreshDrops(); this.blipToNext();
          },
        });
      }
      // A keeper close to the player adds 10 heat.
      if (this.spotCd <= 0) {
        for (const k of this.keepers) {
          const kx = k.x + Math.sin(this.game.time * 0.35 + k.phase) * 4;
          if (Math.abs(p.position.x - kx) < 4 && Math.abs(p.position.z - k.z) < 4) {
            this.spotCd = 8;
            try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
            this.game.hud.toast('SPOTTED BY A LOCK KEEPER', '+10 heat');
            break;
          }
        }
      }
      if (this.finishing) this.setHud(`REACH THE UPSTREAM ENTRY - banked ${this.banked} dollars`);
      else if (this.leg === 'down') this.setHud(`CURRENT ${cs.toFixed(1)} m/s - ride downstream - banked ${this.banked} dollars`);
      else this.setHud(`CURRENT ${cs.toFixed(1)} m/s - fight upstream - banked ${this.banked} dollars`);
      this.game.frameBlips.push(this.blip);
      return;
    }
    // Idle: only the sign + lamp show; the basin/water/gates stay hidden until a run.
    this.set.visible = false;
    for (const k of this.keepers) {
      k.m.object.position.set(k.x + Math.sin(this.game.time * 0.35 + k.phase) * 4, 0, k.z);
    }
    if (this.open()) {
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && (p.position.x - SIGN_X) ** 2 + (p.position.z - SIGN_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'canal-current-dash-start', x: SIGN_X, y: 1, z: SIGN_Z, r: 5, priority: 3,
          label: `Ride the current - ${PAY.score} dollars bonus`,
          act: () => this.start(),
        });
        this.setHud(`CURRENT DASH - ${PAY.score} dollars bonus for a full round trip`);
      } else {
        this.setHud('');
      }
    } else {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, verified: this.verified,
      open: this.open(), leg: this.leg, finishing: this.finishing, next: DROP_Z[this.nextIdx],
      banked: this.banked, current: +this.currentSpeed().toFixed(2), keepers: this.keepers.length,
      anchor: (CanalCurrentDash as any).anchor,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.drops?.dispose();
    this.hud?.remove();
    this.keepers.length = 0;
    delete (this.game as any).canalCurrentDash;
  }
}
