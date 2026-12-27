import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 268, CZ = 474;
const NEAR = 320;
const CHASE_TIME = 240; // 4 minutes
const FADE_AFTER = 45; // seconds a ghost will wait before fading away
const FAST_PICKUP = 40; // pickup faster than this pays double
const TARGET = 4;
const FADE_PENALTY = 10; // seconds chopped off the chase when a ghost fades

function isNight(h: number): boolean { return h >= 23 || h < 4; }

interface Ghost {
  root: THREE.Object3D;
  model: CharacterModel | null;
  x: number; z: number;
  age: number;
  female: boolean;
}

export class GhostFareChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private t = 0;

  private state: 'idle' | 'chase' | 'talking' = 'idle';
  private chaseT = 0;
  private picked = 0;
  private faded = 0;
  private ghost: Ghost | null = null;
  private spotIdx = 0;
  private spots: { x: number; z: number }[] = [];
  private lastSpot = { x: 0, z: 0 };

  constructor(private game: Game) {
    (game as any).ghostFareChase = this;
    this.group.name = 'ghost-fare-chase';
    this.game.gfx.scene.add(this.group);
    this.buildStand();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0x7fe8ff, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.8, sy: 14, sz: 0.8, color: 0x7fe8ff, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.4;
      const r = 34 + ((i * 17) % 48);
      this.spots.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.endChase(false); });
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible || this.state !== 'idle',
      state: this.state,
      fares: this.picked,
      faded: this.faded,
      timeLeft: Math.max(0, Math.ceil(this.chaseT)),
      night: isNight(this.game.gfx.timeOfDay),
    };
  }

  private buildStand() {
    const wood: THREE.BufferGeometry[] = [];
    const metal: THREE.BufferGeometry[] = [];
    props.add(this.group, 'bench', { x: CX - 3, z: CZ + 2, scale: 3.2 / 1.8 });
    const sign = new THREE.BoxGeometry(1.6, 0.9, 0.1).toNonIndexed(); sign.translate(CX + 2.4, 2.6, CZ - 1.5); wood.push(sign);
    const pole = new THREE.CylinderGeometry(0.07, 0.07, 3, 6).toNonIndexed(); pole.translate(CX + 2.4, 1.3, CZ - 1.5); metal.push(pole);
    const b1 = new THREE.CylinderGeometry(0.22, 0.26, 0.8, 8).toNonIndexed(); b1.translate(CX - 5, 0.4, CZ - 2.5); metal.push(b1);
    const b2 = new THREE.CylinderGeometry(0.22, 0.26, 0.8, 8).toNonIndexed(); b2.translate(CX + 5, 0.4, CZ - 2.5); metal.push(b2);
    const wg = mergeGeometries(wood, false); wood.forEach((g) => g.dispose());
    const mg = mergeGeometries(metal, false); metal.forEach((g) => g.dispose());
    if (wg) { const m = new THREE.Mesh(wg, mats.look('wood')); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    if (mg) { const m = new THREE.Mesh(mg, mats.std({ color: 0x3a3d42, roughness: 0.4, metalness: 0.8 })); m.castShadow = false; this.group.add(m); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnGhost(x: number, z: number): Ghost | null {
    const female = Math.random() < 0.5;
    let model: CharacterModel | null = null;
    let root: THREE.Object3D;
    try {
      model = new CharacterModel(female ? MODELS.woman : MODELS.man);
      model.applyLook(randomLook('casual', female));
      model.object.position.set(x, 0, z);
      model.whenReady.then(() => { if (!this.disposed) { model!.play('idle', 0); model!.setTint(0xaeeeff); } }).catch(() => {});
      root = model.object;
    } catch {
      // merged translucent shroud fallback: body + head, one mesh, no animation load
      const body = new THREE.BoxGeometry(0.55, 1.25, 0.35).toNonIndexed(); body.translate(0, 0.85, 0);
      const head = new THREE.SphereGeometry(0.2, 8, 6).toNonIndexed(); head.translate(0, 1.7, 0);
      const geo = mergeGeometries([body, head], false);
      body.dispose(); head.dispose();
      if (!geo) return null;
      root = new THREE.Mesh(geo, mats.uniqueBasic({ color: 0x9fe8ff, transparent: true, opacity: 0.65 }));
      root.position.set(x, 0, z);
    }
    this.game.gfx.scene.add(root);
    return { root, model, x, z, age: 0, female };
  }

  private dropGhost() {
    if (!this.ghost) return;
    this.game.gfx.scene.remove(this.ghost.root);
    this.ghost = null;
  }

  private nextSpot() {
    let s = this.spots[this.spotIdx % this.spots.length];
    this.spotIdx++;
    if (Math.abs(s.x - this.lastSpot.x) < 8 && Math.abs(s.z - this.lastSpot.z) < 8) {
      s = this.spots[this.spotIdx % this.spots.length];
      this.spotIdx++;
    }
    this.lastSpot = s;
    return s;
  }

  private startChase() {
    if (this.state !== 'idle' || !this.game.player.vehicle) return;
    this.state = 'chase';
    this.chaseT = CHASE_TIME;
    this.picked = 0;
    this.faded = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-fare-chase', text: 'Ghost Fare Chase - pick up 4 fares' });
    this.game.bus.emit('toast', { big: 'GHOST FARE CHASE', small: '4 fares. Hold to pick up before they fade.' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    (this.game as any).music?.setMood?.('chase');
    this.spawnFare();
  }

  private spawnFare() {
    this.dropGhost();
    const s = this.nextSpot();
    this.ghost = this.spawnGhost(s.x, s.z);
    if (!this.ghost) { this.endChase(false); return; }
    this.ring.set(s.x, 0.06, s.z, 2.2);
    this.ring.setVisible(true);
    this.beam.set(s.x, 0, s.z);
    this.beam.setVisible(true);
  }

  private payFare() {
    if (!this.ghost) return;
    const wantedBonus = this.game.wanted.level > 0;
    let pay: number = PAY.petty;
    if (this.ghost.age < FAST_PICKUP) pay *= 2;
    if (wantedBonus) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'ghost fare' });
    this.game.hud.toast('FARE PICKED UP', `+${pay} dollars${this.ghost.age < FAST_PICKUP ? ' - fast double' : ''}${wantedBonus ? ' - wanted bonus' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: this.ghost.root.position.clone() });
    this.picked++;
    this.dropGhost();
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    if (this.picked >= TARGET) void this.finishDialogue();
    else this.spawnFare();
  }

  private async finishDialogue() {
    this.state = 'talking';
    let choice: string | null = null;
    try {
      choice = await (this.game as any).dialogue?.play([
        { who: 'Ghost Fare', text: 'You came back for the dead. Four rides, and I still owe you. Where do we drop them?' },
        { who: 'player', text: 'Rich or reckless - your call.', choice: [
          { label: 'The quiet pier drop - safe and square', value: 'drop' },
          { label: 'The trick fare - more cash, heat follows', value: 'trick' },
        ] },
      ]);
    } catch { choice = null; }
    if (this.disposed || this.state !== 'talking') return;
    const trick = choice === 'trick';
    const pay = trick ? PAY.big + PAY.score : PAY.big;
    this.game.bus.emit('cash', { amount: pay, reason: 'ghost fare chase complete' });
    if (trick) this.game.wanted.addHeat(60);
    this.game.hud.toast(trick ? 'TRICK FARE DONE' : 'FARES DROPPED', `+${pay} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-fare-chase' });
    this.endChase(true);
  }

  private endChase(_ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.dropGhost();
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.setHud('');
    (this.game as any).music?.setMood?.('calm');
  }

  private failChase() {
    this.game.hud.toast('THE FARE FADES', 'The chase ran out of night.');
    this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-fare-chase' });
    this.endChase(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && this.state === 'idle') { this.setHud(''); return; }
    const night = isNight(this.game.gfx.timeOfDay);
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle && !this.game.dead;

    if (this.state === 'idle') {
      if (night && inCar && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'ghost-fare-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1.5, vehicleOk: true,
          label: `Ghost Fare Chase - 4 fares, ${PAY.big} dollars`,
          act: () => this.startChase(),
        });
        this.setHud('Ghost fares ride 23:00-04:00 - hold the prompt in a car');
      } else {
        this.setHud(night ? '' : 'Ghost fares ride 23:00-04:00');
      }
      return;
    }
    if (!this.ghost) return;
    const g = this.ghost;
    g.age += dt;
    if (this.state === 'chase') {
      this.chaseT -= dt;
      if (this.chaseT <= 0) { this.failChase(); return; }
      if (g.age > FADE_AFTER) {
        this.chaseT -= FADE_PENALTY;
        this.faded++;
        this.game.hud.toast('GHOST FADED', `-${FADE_PENALTY} seconds - a new fare appears`);
        this.spawnFare();
        if (this.chaseT <= 0) { this.failChase(); return; }
      }
    }
    // ghost presence: bob, face the player, sink while fading
    const fading = g.age > FADE_AFTER - 5;
    const scale = fading ? Math.max(0.3, 1 - (g.age - (FADE_AFTER - 5)) / 5 * 0.7) : 1;
    g.root.position.set(g.x, fading ? -0.25 * (1 - scale) : 0.15 + Math.sin(this.t * 2.1) * 0.07, g.z);
    g.root.scale.setScalar(scale);
    g.root.rotation.y = Math.atan2(p.x - g.x, p.z - g.z);
    if (g.model && cam.distanceToSquared(g.root.position) < 120 * 120) g.model.update(dt);

    this.blip.x = g.x; this.blip.z = g.z;
    this.blip.color = fading ? '#ff6677' : '#7fe8ff';
    this.game.frameBlips.push(this.blip);
    this.ring.setColor(fading ? 0xff6677 : 0x7fe8ff);
    this.beam.setColor(fading ? 0xff6677 : 0x7fe8ff);

    const wait = Math.max(0, Math.ceil(FADE_AFTER - g.age));
    this.setHud(`GHOST FARE ${this.picked + 1}/${TARGET} - ${Math.ceil(this.chaseT)}s left - ghost fades in ${wait}s${inCar ? '' : ' - get back in your car'}`);
    if (inCar && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 25) {
      const fast = g.age < FAST_PICKUP;
      (this.game as any).interact?.offer({
        id: 'ghost-fare-pickup', x: g.x, y: 1, z: g.z, r: 5, priority: 5, hold: 1, vehicleOk: true,
        label: `Pick up ghost fare ${this.picked + 1}/${TARGET} - hold - +${PAY.petty * (fast ? 2 : 1)} dollars`,
        act: () => this.payFare(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.dropGhost();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).ghostFareChase;
  }
}
