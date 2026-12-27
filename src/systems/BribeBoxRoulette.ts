import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -210, CZ = -844;
const STALL_X = -198, STALL_Z = -844;
const RUN_S = 360;
const CHECKS = 4;
const CHECK_S = 25;
const SMALL = 60;
const BIG = 250;
const NEAR = 300;
const SMALL_BRIBE_R = 4;

const SPOTS: { x: number; z: number }[] = [
  { x: -206, z: -836 }, { x: -190, z: -852 }, { x: -204, z: -852 }, { x: -192, z: -836 },
];

interface Cop { model: CharacterModel; x: number; z: number; greed: number; ringIdx: number }

export class BribeBoxRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings: InstBatch | null = null;
  private orbs: InstBatch | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private visible = false;
  private timeLeft = 0;
  private checks = 0;
  private bribesPaid = 0;
  private cop: Cop | null = null;
  private idleCop: CharacterModel | null = null;
  private checkT = 0;
  private acc = 0;
  private talking = false;
  private readonly _m = new THREE.Matrix4();
  private readonly _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bribeBoxRoulette = this;
    this.group.name = 'bribe-box-roulette';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', SPOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    this.rings.visible = false;
    this.orbs = inst.batch('orb', 1, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.orbs.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'Busted - you went down'); });
    this.spawnIdleCop();
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 25;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 24; }

  private heat(): number { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; }

  private addHeat(h: number) {
    const w = (this.game as any).wanted ?? this.game.wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* heat optional */ } }
  }

  private build() {
    const gy = this.gy(STALL_X, STALL_Z);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'BRIBE BOX', color: 0xffc21f });
    props.add(this.group, 'lamp', { x: STALL_X + 4, z: STALL_Z - 3, color: 0xffd27a });
    props.add(this.group, 'lamp', { x: STALL_X - 2, z: STALL_Z + 4, color: 0xffd27a });
    props.add(this.group, 'neon', { x: STALL_X, y: gy + 4.4, z: STALL_Z - 1.6, text: 'BRIBE', color: 0xffc21f });
    props.add(this.group, 'crates', { x: STALL_X + 3, z: STALL_Z + 4.5, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: STALL_X - 4, z: STALL_Z - 4, color: 0x2a6fd8 });
    this.buildBribeBox(STALL_X - 1.5, gy, STALL_Z + 1.5);
  }

  private buildBribeBox(x: number, y: number, z: number) {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, px: number, py: number, pz: number, ry = 0) => {
      const n = g.index ? g.toNonIndexed() : g;
      n.deleteAttribute('uv');
      if (ry) n.rotateY(ry);
      n.translate(px, py, pz);
      parts.push(n);
    };
    push(new THREE.BoxGeometry(1.4, 0.9, 0.9), x, y + 0.45, z);
    push(new THREE.BoxGeometry(1.5, 0.08, 1.0), x, y + 0.94, z);
    push(new THREE.BoxGeometry(0.7, 0.08, 0.1), x, y + 0.78, z + 0.46);
    push(new THREE.BoxGeometry(1.1, 0.28, 0.7), x, y + 0.14, z);
    for (const dx of [-0.62, 0.62]) for (const dz of [-0.38, 0.38])
      push(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 6), x + dx, y + 0.45, z + dz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x6b4a26, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const orbGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.myGeos.push(orbGeo);
    const orb = new THREE.Mesh(orbGeo, mats.basic({ color: 0xffd23f }));
    orb.position.set(x, y + 1.45, z); orb.castShadow = false;
    this.group.add(orb);
  }

  private spawnIdleCop() {
    if (this.idleCop || this.disposed) return;
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(STALL_X - 3, this.gy(STALL_X - 3, STALL_Z), STALL_Z);
    m.whenReady.then(() => { if (!this.disposed && this.idleCop === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.idleCop = m;
  }

  private removeCop() {
    if (this.cop) { this.group.remove(this.cop.model.object); this.cop = null; }
    if (this.orbs) this.orbs.visible = false;
  }

  private nextCop() {
    this.removeCop();
    if (this.disposed || !this.running) return;
    const idx = this.checks + (this.copFailures() % SPOTS.length);
    const spot = SPOTS[idx % SPOTS.length];
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('police', idx % 2 === 1, () => 0.17 + idx * 0.13));
    const y = this.gy(spot.x, spot.z);
    m.object.position.set(spot.x, y, spot.z);
    m.object.rotation.y = Math.atan2(STALL_X - spot.x, STALL_Z - spot.z);
    m.whenReady.then(() => { if (!this.disposed && this.cop?.model === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    const greed = 0.15 + Math.random() * 0.7;
    this.cop = { model: m, x: spot.x, z: spot.z, greed, ringIdx: idx % SPOTS.length };
    this.checkT = CHECK_S;
    this.paintMarkers();
    this.game.hud.toast('HEAT CHECK', `A cop is watching - reach the ring, ${Math.ceil(this.checkT)} s`);
  }

  private copFailures(): number { return this.failedChecks; }
  private failed = 0;
  private get failedChecks(): number { return this.failed; }

  private paintMarkers() {
    if (!this.rings) return;
    for (let i = 0; i < SPOTS.length; i++) {
      const active = this.cop?.ringIdx === i && this.running;
      const y = this.gy(SPOTS[i].x, SPOTS[i].z);
      this._m.makeTranslation(SPOTS[i].x, y + 0.06, SPOTS[i].z);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(active ? 0xffd23f : 0x444444));
    }
    this.rings.visible = this.running;
    if (this.orbs && this.cop) {
      const y = this.gy(this.cop.x, this.cop.z);
      this._m.makeTranslation(this.cop.x, y + 2.3, this.cop.z);
      this.orbs.setMatrixAt(0, this._m);
      this.orbs.setColorAt(0, this._c.setHex(this.cop.greed > 0.55 ? 0xff5555 : this.cop.greed > 0.35 ? 0xffc21f : 0x35e0ff));
      this.orbs.visible = true;
    } else if (this.orbs) this.orbs.visible = false;
  }

  private start() {
    if (this.running || !this.inHours()) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Step out of the car to work the bribe box'); return; }
    this.running = true; this.checks = 0; this.bribesPaid = 0; this.failed = 0;
    this.timeLeft = RUN_S; this.acc = 0; this.talking = false;
    if (this.idleCop) { this.group.remove(this.idleCop.object); this.idleCop = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'bribe-box-roulette', text: 'Bribe 4 heat checks' });
    this.game.hud.toast('BRIBE BOX OPEN', `Clear ${CHECKS} heat checks in ${RUN_S / 60} minutes`);
    this.nextCop();
  }

  stop(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.talking = false;
    this.removeCop();
    if (this.rings) this.rings.visible = false;
    if (ok) {
      const pay = Math.max(0, PAY.big - this.bribesPaid);
      this.game.bus.emit('cash', { amount: pay, reason: 'bribe box shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bribe-box-roulette' });
      this.game.hud.toast('ALL CLEAR', `${why} - +${pay} dollars after bribes`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bribe-box-roulette' });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.setHud('');
    this.spawnIdleCop();
  }

  private async talkBribe() {
    if (!this.running || !this.cop || this.talking) return;
    const cop = this.cop;
    this.talking = true;
    let pick: string | null = null;
    try {
      pick = await (this.game as any).dialogue?.play([
        { who: 'Officer', text: cop.greed > 0.55
          ? 'Hmm. You look like a spender. How much do you want this to go away?'
          : cop.greed > 0.35
            ? 'Step aside a moment. This could be settled quietly.'
            : 'You are in a hurry. I can look the other way.' },
        { who: 'player', text: 'What is it worth to you?', choice: [
          { label: `Small bribe - ${SMALL} dollars`, value: 'small' },
          { label: `Big bribe - ${BIG} dollars (clears heat, risky)`, value: 'big' },
          { label: 'Walk away', value: 'walk' },
        ] },
      ]) ?? null;
    } catch { pick = null; }
    if (this.disposed || !this.running || this.cop !== cop || !this.talking) return;
    this.talking = false;
    if (!pick) { pick = 'small'; }
    if (pick === 'walk') { this.game.hud.toast('WALKED AWAY', 'The cop keeps watching - the check still runs'); return; }
    const amount = pick === 'big' ? BIG : SMALL;
    if (this.game.player.cash < amount) { this.game.hud.toast('NOT ENOUGH CASH', `${amount} dollars needed for that bribe`); return; }
    this.game.bus.emit('cash', { amount: -amount, reason: 'bribe' });
    this.bribesPaid += amount;
    const reportChance = pick === 'big' ? cop.greed * 0.7 + 0.05 : cop.greed * 0.15;
    const reported = Math.random() < reportChance;
    if (reported) {
      this.addHeat(10);
      this.failed++;
      this.timeLeft -= 10;
      this.game.hud.toast('HE REPORTED YOU', `Bribe gone - +10 heat, -10 s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
      this.nextCop();
      return;
    }
    if (pick === 'big') this.addHeat(-35);
    this.checks++;
    this.game.hud.toast(pick === 'big' ? 'BIG BUY-OFF' : 'COP PAID OFF',
      `${amount} dollars gone - ${this.checks} of ${CHECKS} checks clear${pick === 'big' ? ', heat down' : ''}`);
    if (this.checks >= CHECKS) this.stop(true, 'Four checks cleared');
    else this.nextCop();
  }

  private penalty(big: string, small: string) {
    this.failed++; this.timeLeft -= 10;
    this.game.hud.toast(big, `${small} -10 s`);
    this.nextCop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) return;
    if (!this.running) {
      if (this.inHours() && !this.game.player.vehicle && !this.game.dead
        && (this.game.player.position.x - STALL_X) ** 2 + (this.game.player.position.z - STALL_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'bribe-box-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
          label: `Run the bribe box - ${CHECKS} checks, up to ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      if (this.idleCop) { try { this.idleCop.update(dt); } catch { /* model optional */ } }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false, `Time up - ${this.checks} of ${CHECKS} checks cleared`); return; }
    if (!this.talking) {
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc -= 1;
        if (this.cop) {
          this.checkT -= 1;
          if (this.checkT <= 0) this.penalty('CHECK MISSED', 'The cop waited you out');
        }
      }
    }
    if (this.cop && !this.game.player.vehicle && !this.game.dead
      && (this.game.player.position.x - this.cop.x) ** 2 + (this.game.player.position.z - this.cop.z) ** 2 < SMALL_BRIBE_R * SMALL_BRIBE_R) {
      const hot = this.heat() >= 2;
      (this.game as any).interact?.offer({
        id: 'bribe-cop', x: this.cop.x, y: 1, z: this.cop.z, r: 4, priority: 4,
        label: hot ? `Bribe this cop - go BIG, you are hot` : 'Bribe this cop - small stays clean',
        act: () => this.talkBribe(),
      });
    }
    this.setHud(`BRIBE BOX ${this.checks}/${CHECKS} - ${Math.ceil(this.timeLeft)}s - heat ${this.heat()}`);
    if (this.cop) { try { this.cop.model.update(dt); } catch { /* model optional */ } }
  }

  debug() {
    return {
      active: this.running, visible: this.visible, checks: this.checks, failed: this.failed,
      bribesPaid: this.bribesPaid, timeLeft: Math.ceil(this.timeLeft), heat: this.heat(),
      open: this.inHours(), busy: this.running,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.removeCop();
    if (this.idleCop) { this.group.remove(this.idleCop.object); this.idleCop = null; }
    this.rings?.dispose(); this.rings = null;
    this.orbs?.dispose(); this.orbs = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove();
    delete (this.game as any).bribeBoxRoulette;
  }
}
