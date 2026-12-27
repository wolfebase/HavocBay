/**
 * S1060 - Mini Golf Heist: putt the loot, sink the alarm.
 * 11:00-21:00 at (526, 545). The Lagoon Links course (RoomMiniGolf) lives at
 * (369, -41), so this is a separate night-safe loot course built here: one
 * merged hole kit, 4 holes in order, 4 loot balls, one greenskeeper.
 * Hold to putt each ball into its cup for PAY.petty (+25% while wanted),
 * all 4 in 4 minutes for PAY.gig. The alarm trips every 30 s - a putt
 * mid-trip costs 10 s - and the greenskeeper rakes a hole a minute;
 * caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 526, CZ = 545;
const OPEN = 11, CLOSE = 21;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10;
const ALARM_EVERY = 30, ALARM_LEN = 6, KEEPER_EVERY = 60;
const HOLES = [
  { name: 'LOOT LAKE', x: 506, z: 531, color: 0xffd23f },
  { name: 'GOLD GATE', x: 546, z: 531, color: 0xff3355 },
  { name: 'VAULT BEND', x: 506, z: 559, color: 0x2b4c9b },
  { name: 'JACKPOT ISLE', x: 546, z: 559, color: 0x2fa84f },
];
const TEE_DX = -4.2, CUP_DX = 4.2;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 12) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class MiniGolfHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private homeRing!: InstHandle;
  private holeRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private balls: THREE.Mesh[] = [];
  private beaconMat = mats.unique({ color: 0x550000, emissive: 0xff2020, emissiveIntensity: 0.15 });
  private keeper: CharacterModel | null = null;
  private kx = CX; private kz = CZ + 5; private kYaw = 0;
  private keeperTarget = 0; private keeperTimer = 0; private keeperState: 'walk' | 'rake' = 'walk';
  private keeperRakeT = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private alarmT = 0; private alarmOn = false; private alarmCd = ALARM_EVERY;
  private catchCd = 0;
  private cooldown = 0;
  private animHole = -1; private animT = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;

  constructor(private game: Game) {
    (game as any).miniGolfHeist = this;
    this.group.name = 'mini-golf-heist';
    this.group.add(this.set);
    this.buildKit();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 5, scale: 4, color: 0xffd23f, owner: this.group });
    this.holeRing = inst.add('ring', { x: HOLES[0].x, y: 0.06, z: HOLES[0].z, scale: 5, color: 0xffd23f, owner: this.set });
    this.holeRing.setVisible(false);
    this.buildBalls();
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.set.visible = false;
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private tee(i: number) { return { x: HOLES[i].x + TEE_DX, z: HOLES[i].z }; }
  private cup(i: number) { return { x: HOLES[i].x + CUP_DX, z: HOLES[i].z }; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, CX, 0.12, CZ, 48, 0.24, 44, 0x6a5a3a);
    box(parts, CX, 0.27, CZ, 48, 0.08, 44, 0x7a9a4a);
    for (let i = 0; i < HOLES.length; i++) {
      const h = HOLES[i], turf = i % 2 ? 0x3f8a3a : 0x4da34a;
      box(parts, h.x, 0.32, h.z, 10, 0.1, 8, turf);
      box(parts, h.x, 0.45, h.z - 4.1, 10.7, 0.38, 0.35, 0xf2e8d5);
      box(parts, h.x, 0.45, h.z + 4.1, 10.7, 0.38, 0.35, 0xf2e8d5);
      box(parts, h.x - 5.1, 0.45, h.z, 0.35, 0.38, 8.7, 0xf2e8d5);
      box(parts, h.x + 5.1, 0.45, h.z, 0.35, 0.38, 8.7, 0xf2e8d5);
      cyl(parts, h.x + CUP_DX, 0.42, h.z, 0.45, 0.12, 0x111111, 14);
      cyl(parts, h.x + CUP_DX, 1.4, h.z, 0.03, 2.2, 0xdddddd, 6);
      box(parts, h.x + CUP_DX, 2.55, h.z, 0.9, 0.5, 0.03, h.color);
      box(parts, h.x + TEE_DX, 0.4, h.z, 0.9, 0.06, 0.6, 0xffffff);
      // one obstacle per hole: bunker ball, gate wall, water strip, island disc
      if (i === 0) cyl(parts, h.x - 1, 0.5, h.z - 1.4, 0.55, 0.35, 0x8a4b2a, 12);
      if (i === 1) box(parts, h.x - 1.4, 0.6, h.z, 0.35, 0.5, 4.2, 0x8a5a2b);
      if (i === 2) box(parts, h.x + 0.6, 0.4, h.z, 3.2, 0.08, 5.6, 0x2a9fd8);
      if (i === 3) cyl(parts, h.x + 1.6, 0.48, h.z, 1.2, 0.18, 0x4da34a, 14);
    }
    // loot shack / start hut between the four holes
    box(parts, CX, 1.5, CZ - 1, 9, 3, 4.6, 0xf2e8d5);
    box(parts, CX, 3.15, CZ - 1, 10, 0.25, 5.4, 0x8a4b2a);
    box(parts, CX, 2.3, CZ + 1.4, 3.6, 1.1, 0.2, 0x2b4c9b);
    box(parts, CX - 3.4, 0.5, CZ + 2.4, 1.2, 1.0, 1.2, 0x8a5a2b);
    box(parts, CX + 3.4, 0.5, CZ + 2.4, 1.2, 1.0, 1.2, 0x8a5a2b);
    cyl(parts, CX - 4, 0.5, CZ + 2.4, 0.3, 1.0, 0x333333, 8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), this.beaconMat);
    beacon.position.set(CX, 3.7, CZ - 1);
    beacon.castShadow = false;
    this.set.add(beacon);
  }

  private buildBalls() {
    const geo = new THREE.SphereGeometry(0.22, 14, 10);
    const cols = [0xffd23f, 0xff3355, 0x2b4c9b, 0x2fa84f];
    for (let i = 0; i < HOLES.length; i++) {
      const m = new THREE.Mesh(geo, mats.std({ color: cols[i], roughness: 0.3, metalness: 0.4, emissive: cols[i], emissiveIntensity: 0.35 }));
      m.castShadow = false;
      const t = this.tee(i);
      m.position.set(t.x, 0.6, t.z);
      m.userData.noBatch = true;
      this.set.add(m);
      this.balls.push(m);
    }
  }

  private resetBalls() {
    for (let i = 0; i < this.balls.length; i++) {
      const t = this.tee(i);
      this.balls[i].position.set(t.x, 0.6, t.z);
      this.balls[i].visible = true;
    }
    this.animHole = -1; this.animT = 0;
  }

  private spawnKeeper() {
    this.clearKeeper();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.whenReady.then(() => { if (!this.disposed && this.keeper === m) m.play('walk', 0); }).catch(() => {});
    this.kx = CX; this.kz = CZ + 5; this.kYaw = 0;
    m.object.position.set(this.kx, 0, this.kz);
    this.group.add(m.object);
    this.keeper = m;
    this.keeperTarget = 0; this.keeperTimer = KEEPER_EVERY; this.keeperState = 'walk';
  }

  private clearKeeper() {
    if (this.keeper) { this.group.remove(this.keeper.object); this.keeper = null; }
  }

  private start() {
    this.set.visible = true;
    if (this.active || this.cooldown > 0 || !this.hoursOpen()) { this.set.visible = false; return; }
    this.active = true; this.idx = 0; this.left = TIME_LIMIT;
    this.alarmT = 0; this.alarmOn = false; this.alarmCd = ALARM_EVERY; this.catchCd = 0;
    this.resetBalls();
    this.spawnKeeper();
    this.game.wanted.addHeat(40);
    this.game.bus.emit('crime', { kind: 'mini-golf-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'mini-golf-heist', text: 'Putt 4 loot balls - sink the alarm' });
    this.game.hud.toast('MINI GOLF HEIST', `4 loot balls in ${TIME_LIMIT / 60} minutes - ${PAY.gig} dollars`);
  }

  private putt(i: number) {
    if (!this.active || i !== this.idx) return;
    if (this.alarmOn) {
      this.left -= CATCH_COST;
      this.game.hud.toast('ALARM TRIPPED', `Putt mid-trip - -${CATCH_COST}s`);
    }
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'loot ball putt' });
    this.game.hud.toast(`LOOT BALL SUNK ${i + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.animHole = i; this.animT = 0;
    this.idx++;
    if (this.idx >= HOLES.length) this.finish(true);
  }

  private finish(ok: boolean) {
    this.set.visible = false;
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'mini-golf-heist' });
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mini golf heist complete' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.gig} dollars - all 4 loot balls sunk`);
    } else {
      this.game.hud.toast('HEIST FAILED', `Out of time - ${this.idx}/4 loot balls sunk`);
    }
    this.clearKeeper();
    this.holeRing.setVisible(false);
    this.beaconMat.emissiveIntensity = 0.15;
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateKeeper(dt: number) {
    if (!this.keeper) return;
    this.keeperTimer -= dt;
    if (this.keeperState === 'walk') {
      if (this.keeperTimer <= 0) {
        const h = HOLES[this.keeperTarget % HOLES.length];
        const dx = h.x - this.kx, dz = h.z - this.kz, d = Math.hypot(dx, dz);
        if (d < 1.2) { this.keeperState = 'rake'; this.keeperRakeT = 8; }
        else {
          const sp = 4.6;
          this.kx += (dx / d) * sp * dt; this.kz += (dz / d) * sp * dt;
          this.kYaw = Math.atan2(dx, dz);
        }
      }
    } else {
      this.keeperRakeT -= dt;
      this.kYaw += dt * 0.8;
      if (this.keeperRakeT <= 0) {
        this.keeperTarget++;
        this.keeperTimer = KEEPER_EVERY;
        this.keeperState = 'walk';
      }
    }
    this.keeper.object.position.set(this.kx, 0, this.kz);
    this.keeper.object.rotation.y = this.kYaw;
    this.keeper.update(dt);
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.kx, p.z - this.kz) <= CATCH_R && this.catchCd <= 0) {
      this.catchCd = 3;
      this.left -= CATCH_COST;
      this.game.hud.toast('GREENSKEEPER CAUGHT YOU', `-${CATCH_COST}s - break away`);
      this.game.wanted.addHeat(15);
      this.kx += (this.kx - p.x) * 0.7 + 4; this.kz += (this.kz - p.z) * 0.7 + 4;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 350;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = !camFar || this.active;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.catchCd = Math.max(0, this.catchCd - dt);

    if (!this.active) {
      this.beaconMat.emissiveIntensity = 0.15;
      if (this.hoursOpen() && this.cooldown <= 0) {
        this.setHud(`MINI GOLF HEIST - 4 loot balls, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - wins ${this.wins}`);
        const inter = (this.game as any).interact;
        const p = this.game.player.position;
        if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - (CZ + 5)) < 6) {
          inter.offer({
            id: 'mini-golf-heist-start', x: CX, y: 1, z: CZ + 5, r: 6, priority: 6,
            label: `Start mini golf heist - 4 balls, ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud(this.hoursOpen() ? '' : `Mini golf heist ${OPEN}:00-${CLOSE}:00`);
      }
      return;
    }

    // ---- active heist ----
    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.alarmOn) {
      this.alarmT += dt;
      if (this.alarmT >= ALARM_LEN) { this.alarmOn = false; this.alarmT = 0; this.alarmCd = ALARM_EVERY - ALARM_LEN; }
    } else {
      this.alarmCd -= dt;
      if (this.alarmCd <= 0) { this.alarmOn = true; this.alarmT = 0; this.game.hud.toast('ALARM TRIPPED', 'Greens hit - putts cost 10s for 6s'); }
    }
    this.beaconMat.emissiveIntensity = this.alarmOn ? 1.6 + Math.sin(this.game.time * 12) * 0.7 : 0.15;

    const h = HOLES[this.idx];
    const cup = this.tee(this.idx); // the mark stands where the putt is made: on the cup, 8 m on, it led past the prompt
    this.blip.x = cup.x; this.blip.z = cup.z; this.blip.color = this.alarmOn ? '#ff3b30' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.holeRing.set(cup.x, 0.06, cup.z, 4);
    this.holeRing.setColor(this.alarmOn ? 0xff3b30 : 0xffd23f);
    this.holeRing.setVisible(true);

    const p = this.game.player.position;
    const wanted = this.game.wanted.level > 0;
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.ceil(Math.max(0, this.left) % 60);
    this.setHud(`HEIST ${this.idx + 1}/4 ${h.name} - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${Math.round(Math.hypot(p.x - cup.x, p.z - cup.z))}m${this.alarmOn ? ' - ALARM!' : ''}${wanted ? ' - wanted +25%' : ''}`);

    if (!camFar) this.updateKeeper(dt);

    // ball flight animation after a putt
    if (this.animHole >= 0 && this.balls[this.animHole]) {
      this.animT += dt / 0.7;
      const t = this.tee(this.animHole), c = this.cup(this.animHole);
      const k = Math.min(1, this.animT);
      this.balls[this.animHole].position.set(
        t.x + (c.x - t.x) * k, 0.6 + Math.sin(k * Math.PI) * 0.5, t.z + (c.z - t.z) * k,
      );
      if (k >= 1) { this.balls[this.animHole].visible = false; this.animHole = -1; }
    }

    const inter = (this.game as any).interact;
    const t = this.tee(this.idx);
    if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - t.x, p.z - t.z) < 5) {
      inter.offer({
        id: `mini-golf-heist-putt-${this.idx}`, x: t.x, y: 1, z: t.z, r: 5, priority: 8, hold: HOLD_S,
        label: `Hold to putt loot ball ${this.idx + 1}/4 ${h.name} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.putt(this.idx),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 350,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), alarm: this.alarmOn, keeper: !!this.keeper,
      open: this.hoursOpen(), wins: this.wins,
    };
  }

  dispose() {
    this.set.visible = false;
    this.disposed = true;
    this.active = false;
    this.clearKeeper();
    this.homeRing.remove();
    this.holeRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beaconMat.dispose();
    this.hud?.remove();
    delete (this.game as any).miniGolfHeist;
  }
}
