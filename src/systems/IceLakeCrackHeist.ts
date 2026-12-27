import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Ice sheet on the open, flat meadow north of the city (760, -670); (1200, -1400) is
// a steep forest. 12 m east of its middle is the stall. The fun is a crack that runs on its own: one tap splits
// the ice and the crack spreads toward the next crate, so you tap, follow the
// crack and lift before it reaches the crate. Tapping again while a crack is
// live fizzles it and costs 10 s; letting the crack reach a crate sinks it.
const CX = 760, CZ = -670;
const STALL_X = CX + 12, STALL_Z = CZ;
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 2; // 18:00-02:00
const DURATION = 300; // 5 minutes
const GOAL = 4;
const CRACK_SPEED = 2.3; // m/s, hands-free once tapped
const SEG_EVERY = 1.3; // m between crack segments
const MAX_SEG = 26;
const DOUBLE_TAP_COST = 10; // seconds
const SINK_HEAT = 10;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _cCyan = new THREE.Color(0x35e0ff);
const _cGold = new THREE.Color(0xffd23f);
const _cRed = new THREE.Color(0xff5544);
const _cDark = new THREE.Color(0x12303f);

interface LootCrate { x: number; z: number; mesh: THREE.Mesh; ring: InstHandle; lifted: boolean; }

export class IceLakeCrackHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private crates: LootCrate[] = [];
  private crack!: InstBatch;
  private startRing!: InstHandle;
  private head!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private active = false;
  private disposed = false;
  private gy = 72;
  private timeLeft = 0;
  private lifted = 0;
  private crackLive = false;
  private crackOx = 0; private crackOz = 0; // crack origin (the tap point)
  private crackTx = 0; private crackTz = 0; // target crate
  private crackDist = 0;
  private crackLen = 0; // distance already travelled
  private crackAcc = 0; // 10 Hz accumulator, heist only
  private wxAcc = 0;
  private raining = false;

  constructor(private game: Game) {
    (game as any).iceLakeCrackHeist = this;
    this.group.name = 'ice-lake-crack-heist';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.gy = this.yAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 72;
  }

  private build() {
    // One ice sheet: a single pale, low-roughness plane that follows the north ground (about 1 m of rise and fall).
    const iceGeo = new THREE.PlaneGeometry(66, 46, 33, 23).rotateX(-Math.PI / 2).translate(CX, 0, CZ);
    const ip = iceGeo.getAttribute('position');
    for (let i = 0; i < ip.count; i++) ip.setY(i, this.yAt(ip.getX(i), ip.getZ(i)) + 0.09);
    iceGeo.computeVertexNormals();
    this.myGeos.push(iceGeo);
    const ice = new THREE.Mesh(iceGeo, mats.std({ color: 0x9fcbe8, roughness: 0.18, metalness: 0.12 }));
    ice.receiveShadow = true;
    ice.matrixAutoUpdate = false; ice.updateMatrix();
    this.group.add(ice);
    // Dressing: stall + ICE neon on the sheet, 12 m off the ridge track, plus helpers.
    props.add(this.group, 'stall', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z), z: STALL_Z, rotY: -Math.PI / 2, text: 'ICE HEIST', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z - 3.4) + 4.2, z: STALL_Z - 3.4, rotY: -Math.PI / 2, text: 'ICE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X - 3.2, y: this.yAt(STALL_X - 3.2, STALL_Z + 4.6), z: STALL_Z + 4.6, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: STALL_X + 2, y: this.yAt(STALL_X + 2, STALL_Z - 5.5), z: STALL_Z - 5.5 });
    props.add(this.group, 'floodlight', { x: CX - 14, y: this.yAt(CX - 14, CZ + 9), z: CZ + 9, rotY: Math.PI / 4 });
    props.add(this.group, 'bench', { x: STALL_X - 4, y: this.yAt(STALL_X - 4, STALL_Z - 4.6), z: STALL_Z - 4.6, rotY: Math.PI / 2 });
    // Four loot crates in an arc west of the stall, in lift order.
    const spots: [number, number][] = [[CX - 8, CZ - 14], [CX - 3, CZ - 4], [CX + 2, CZ + 6], [CX + 7, CZ + 15]];
    const crateMat = mats.std({ color: 0xb98a58, roughness: 0.85 });
    for (let i = 0; i < spots.length; i++) {
      const [x, z] = spots[i];
      const geo = new THREE.BoxGeometry(1.15, 1.15, 1.15);
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, crateMat);
      mesh.position.set(x, this.yAt(x, z) + 0.6, z);
      mesh.rotation.y = i * 0.35;
      mesh.castShadow = false;
      this.group.add(mesh);
      const ring = inst.add('ring', { x, y: this.yAt(x, z) + 0.12, z, scale: 1.6, color: 0xffd23f, owner: this.group });
      this.crates.push({ x, z, mesh, ring, lifted: false });
    }
    // Crack: one batch of flat dark segments, hidden until a tap starts a crack.
    this.crack = inst.batch('box', MAX_SEG, { owner: this.group, color: 0x12303f });
    for (let i = 0; i < MAX_SEG; i++) this.crack.handles[i]?.setVisible(false);
    this.crack.visible = false;
    this.startRing = inst.add('ring', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z) + 0.12, z: STALL_Z, scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.head = inst.add('orb', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z) + 0.5, z: STALL_Z, scale: 0.35, color: 0x35e0ff, owner: this.group, visible: false });
  }

  private target(): LootCrate | null { return this.crates[this.lifted] ?? null; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = DURATION;
    this.lifted = 0;
    this.crackLive = false;
    this.crackLen = 0;
    for (const c of this.crates) { c.lifted = false; c.mesh.visible = true; c.ring.setVisible(true); c.ring.setColor(0xffd23f); }
    this.head.setVisible(false);
    this.crack.visible = false;
    this.game.hud.toast('ICE HEIST', `Tap the ice, follow the crack, lift ${GOAL} crates`);
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-lake-crack-heist', text: 'Lift 4 crates before the crack sinks them' });
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.crackLive = false;
    this.head.setVisible(false);
    this.crack.visible = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ice lake crack heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ice-lake-crack-heist' });
      this.game.hud.toast('ICE HEIST DONE', `+${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-lake-crack-heist' });
      this.game.hud.toast('HEIST FAILED', `${this.lifted} of ${GOAL} crates lifted`);
    }
  }

  private tapIce() {
    if (!this.active) return;
    const tgt = this.target(); if (!tgt) return;
    const p = this.game.player?.position; if (!p) return;
    if (this.crackLive) { // second tap on a live crack: it fizzles, 10 s lost
      this.crackLive = false;
      this.head.setVisible(false);
      this.crack.visible = false;
      this.timeLeft -= DOUBLE_TAP_COST;
      this.game.hud.toast('DOUBLE TAP', `Crack fizzled - ${DOUBLE_TAP_COST} seconds lost`);
      if (this.timeLeft <= 0) this.stop(false);
      return;
    }
    this.crackLive = true;
    this.crackOx = p.x; this.crackOz = p.z;
    this.crackTx = tgt.x; this.crackTz = tgt.z;
    this.crackDist = Math.hypot(this.crackTx - this.crackOx, this.crackTz - this.crackOz);
    if (this.crackDist < 3) { this.crackOx = tgt.x + 6; this.crackOz = tgt.z; this.crackDist = 6; } // keep a real run-up
    this.crackLen = 0;
    this.crackAcc = 0;
    this.startRing.set(this.crackOx, this.yAt(this.crackOx, this.crackOz) + 0.12, this.crackOz, 1.6);
    this.head.set(this.crackOx, this.yAt(this.crackOx, this.crackOz) + 0.5, this.crackOz, 0.35);
    this.head.setColor(0x35e0ff);
    this.head.setVisible(true);
    this.crack.visible = true;
    this.renderCrack();
    this.game.hud.toast('CRACK RUNNING', 'Follow the crack - lift the crate first');
  }

  private lift() {
    if (!this.active || !this.crackLive) return;
    const tgt = this.target(); if (!tgt) return;
    tgt.lifted = true;
    tgt.mesh.visible = false;
    tgt.ring.setVisible(false);
    this.crackLive = false;
    this.head.setVisible(false);
    this.crack.visible = false;
    this.lifted++;
    this.game.hud.toast('CRATE LIFTED', `${this.lifted} of ${GOAL} - tap again for the next`);
    if (this.lifted >= GOAL) this.stop(true);
  }

  private sink() {
    // The crack reached the crate: it goes under, heat rises, the run is over.
    this.crackLive = false;
    this.head.setVisible(false);
    this.crack.visible = false;
    for (const c of this.crates) if (!c.lifted) { c.mesh.visible = false; c.ring.setVisible(false); }
    try { this.game.wanted?.addHeat?.(SINK_HEAT); } catch { /* wanted optional */ }
    this.game.hud.toast('CRATE SANK', `The ice took it - +${SINK_HEAT} heat`);
    this.stop(false);
  }

  private stepCrack(dt: number) {
    if (!this.crackLive) return;
    this.crackAcc += dt;
    if (this.crackAcc < 0.1) return; // 10 Hz only, and only in a heist
    const steps = Math.floor(this.crackAcc / 0.1);
    this.crackAcc -= steps * 0.1;
    const speed = this.raining ? CRACK_SPEED * 1.45 : CRACK_SPEED; // meltwater speeds the run
    this.crackLen += speed * steps * 0.1;
    if (this.crackLen >= this.crackDist) { this.crackLen = this.crackDist; this.renderCrack(); this.sink(); return; }
    this.renderCrack();
  }

  private renderCrack() {
    const dx = this.crackTx - this.crackOx, dz = this.crackTz - this.crackOz;
    if (this.crackDist <= 0) return;
    const ux = dx / this.crackDist, uz = dz / this.crackDist;
    const theta = Math.atan2(dx, dz);
    const n = Math.min(MAX_SEG, Math.max(1, Math.floor(this.crackLen / SEG_EVERY)));
    for (let i = 0; i < MAX_SEG; i++) {
      const h = this.crack.handles[i];
      if (!h) continue;
      if (i < n) {
        const d0 = i * SEG_EVERY, d1 = Math.min(this.crackLen, d0 + SEG_EVERY);
        const mid = (d0 + d1) / 2;
        _p.set(this.crackOx + ux * mid, 0, this.crackOz + uz * mid); _p.y = this.yAt(_p.x, _p.z) + 0.16;
        _q.setFromAxisAngle(_up, theta);
        _s.set(0.24, 0.06, Math.max(0.4, d1 - d0 + 0.18));
        _m.compose(_p, _q, _s);
        this.crack.setMatrixAt(i, _m);
        h.setVisible(true);
        h.setColor(i % 2 === 0 ? _cDark : _cCyan);
      } else h.setVisible(false);
    }
    const hx = this.crackOx + ux * this.crackLen, hz = this.crackOz + uz * this.crackLen;
    const left = this.crackDist - this.crackLen;
    this.head.set(hx, this.yAt(hx, hz) + 0.5, hz, left < 4 ? 0.55 : 0.35);
    this.head.setColor(left < 4 ? _cRed : _cCyan);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H || h < CLOSE_H;
    if (open || this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(this.active ? 'ICE HEIST - player down' : ''); return; }

    // Weather is optional: rain only speeds the crack, local ice is the fallback.
    this.wxAcc += dt;
    if (this.wxAcc >= 1) { this.wxAcc = 0; this.raining = (this.game as any).weather?.raining === true; }

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.stepCrack(dt);
      const tgt = this.target();
      if (tgt && !tgt.lifted) {
        const pulse = 2 + Math.sin(this.game.time * 5) * 0.25;
        tgt.ring.set(tgt.x, this.yAt(tgt.x, tgt.z) + 0.12, tgt.z, pulse);
        tgt.ring.setColor(this.crackLive ? _cGold : _cCyan);
      }
      const onFoot = !this.game.player?.vehicle;
      const atStall = onFoot && Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 6;
      const atCrate = tgt && !tgt.lifted && onFoot && Math.hypot(p.x - tgt.x, p.z - tgt.z) < 3.5;
      this.setHud(`CRATES ${this.lifted}/${GOAL} - ${Math.ceil(this.timeLeft)}s${this.crackLive ? ' - FOLLOW THE CRACK' : ' - TAP THE ICE'}${this.raining ? ' - RAIN: CRACK RUNS FAST' : ''}`);
      if (atCrate && this.crackLive) {
        (this.game as any).interact?.offer({
          id: 'ice-lake-crack-heist', x: tgt.x, y: this.yAt(tgt.x, tgt.z) + 1, z: tgt.z, r: 3.5, priority: 4,
          label: 'Lift the crate before the crack!', act: () => this.lift(),
        });
      } else if (atCrate || atStall) {
        (this.game as any).interact?.offer({
          id: 'ice-lake-crack-heist', x: atCrate ? tgt.x : STALL_X, y: this.yAt(atCrate ? tgt.x : STALL_X, atCrate ? tgt.z : STALL_Z) + 1, z: atCrate ? tgt.z : STALL_Z, r: atCrate ? 3.5 : 6, priority: 4,
          label: this.crackLive ? 'Tap again - fizzle the crack (costs 10 s)' : `Tap the ice - crack to crate ${this.lifted + 1} of ${GOAL}`,
          act: () => this.tapIce(),
        });
      }
      return;
    }

    this.setHud('');
    if (open && !this.game.player?.vehicle && Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 6) {
      (this.game as any).interact?.offer({
        id: 'ice-lake-crack-heist-start', x: STALL_X, y: this.yAt(STALL_X, STALL_Z) + 1, z: STALL_Z, r: 6, priority: 3,
        label: `Start the ice heist - ${GOAL} crates for ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const h = this.game.gfx.timeOfDay;
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      lifted: this.lifted, crackLive: this.crackLive,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: h >= OPEN_H || h < CLOSE_H, gy: this.gy, raining: this.raining,
      hasPlayer: !!this.game.player, hasWanted: !!(this.game as any).wanted,
      hasHud: !!this.game.hud, hasWeather: !!(this.game as any).weather,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.crackLive = false;
    this.crack?.dispose();
    this.startRing?.remove();
    this.head?.remove();
    for (const c of this.crates) c.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).iceLakeCrackHeist;
  }
}
