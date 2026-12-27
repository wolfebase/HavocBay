// clearing: 46
/**
 * S3813 - Forest clearing dance at x 1880, z -150 (ground y 75.5).
 * The canopy is the light man: a sun-break gap crosses the clearing on a
 * 14 s cycle (7 s lit, 7 s shaded), so a Break Drop only pays while the
 * patch is lit. A hold offer for PAY.petty starts a 120 s set; a hold drop
 * in the break pays PAY.petty, a shaded drop costs 10 s, and 6 lit drops
 * in a set pay PAY.job. At rest only the turquoise DANCE sign and one
 * ring show; the stage, stall, lamps, cones, dancers and parked car
 * appear for a set and are removed when it ends.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1880, CZ = -150, GY = 75.5;
const SET_S = 120;
const HOLD_S = 1;
const NEAR = 300;
const CYCLE_S = 14; // sun-break cycle: first half lit, second half shaded
const LIT_FRAC = 0.5;
const BEAT_S = 1.6;
const CORAL = 0xff7a5c;
const TURQ = 0x2fe8d8;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class ForestClearingDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0x8a8fa0, owner: this.group });
  private glowMat = mats.unique({ color: 0xffe9a8, emissive: 0xffc94d, emissiveIntensity: 0.15, transparent: true, opacity: 0.5, depthWrite: false });
  private patch: THREE.Mesh;
  private lampHead: THREE.Mesh;
  private stepsGeo: THREE.BufferGeometry | null = null;
  private dancers: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fe8d8', size: 9 };
  private live = false;
  private setStart = 0;
  private drops = 0;
  private readyAt = 0;
  private lastBeat = -1;
  private wasLit = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).forestClearingDance = this;
    this.group.name = 'forest-clearing-dance';
    this.group.add(this.liveGroup);
    // At rest: only the turquoise DANCE sign (static) and the ring.
    props.add(this.group, 'neon', { x: CX, y: GY + 4.6, z: CZ - 8.5, rotY: 0, text: 'DANCE', color: TURQ });
    // The set dressing: coral front, beat lamp, floodlight, stall, cones.
    props.add(this.liveGroup, 'stage', { x: CX, y: GY, z: CZ - 8, rotY: 0, text: 'BREAK', color: CORAL });
    props.add(this.liveGroup, 'stall', { x: CX + 7, y: GY, z: CZ + 4, rotY: -Math.PI / 2, text: 'BEATS', color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: CX - 6, y: GY, z: CZ - 3, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX - 6.5, y: GY, z: CZ + 4, rotY: Math.PI / 2, color: TURQ });
    props.add(this.liveGroup, 'cones', { x: CX + 5, y: GY, z: CZ + 9, rotY: 0.3, color: CORAL });
    this.buildSteps();
    // The one moving thing: the sun-break light patch and the beat lamp
    // head, both on the single unique emissive material.
    const patchGeo = new THREE.CircleGeometry(3.2, 28);
    patchGeo.rotateX(-Math.PI / 2);
    this.patch = new THREE.Mesh(patchGeo, this.glowMat);
    this.patch.position.set(CX, GY + 0.07, CZ);
    this.patch.renderOrder = 2;
    this.patch.castShadow = false; this.patch.receiveShadow = false;
    this.liveGroup.add(this.patch);
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 2.6, 8);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x2b2f38, roughness: 0.5, metalness: 0.7 }));
    pole.position.set(CX - 4.2, GY + 1.3, CZ - 4.5);
    pole.castShadow = false;
    this.liveGroup.add(pole);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.35, 0.55), this.glowMat);
    this.lampHead.position.set(CX - 4.2, GY + 2.75, CZ - 4.5);
    this.lampHead.castShadow = false;
    this.liveGroup.add(this.lampHead);
    this.buildDancers();
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a7f3d0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  private buildSteps() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(9.4, 0.22, 1.1), CX, GY + 0.11, CZ - 4.9, 0x3a3f4a);
    add(new THREE.BoxGeometry(9.0, 0.22, 0.9), CX, GY + 0.33, CZ - 4.9, CORAL);
    add(new THREE.BoxGeometry(9.0, 0.08, 0.16), CX, GY + 0.46, CZ - 4.44, TURQ);
    add(new THREE.BoxGeometry(0.5, 0.9, 0.5), CX - 4.6, GY + 0.45, CZ - 4.9, CORAL);
    add(new THREE.BoxGeometry(0.5, 0.9, 0.5), CX + 4.6, GY + 0.45, CZ - 4.9, CORAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.stepsGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildDancers() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i === 1, () => 0.23 + i * 0.31)); } catch { /* queued until ready */ }
      m.object.position.set(CX - 1.6 + i * 3.2, GY + 0.4, CZ - 7.6);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      this.group.add(m.object);
      this.dancers.push(m);
    }
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.drops = 0;
    this.readyAt = 0;
    this.lastBeat = -1;
    this.wasLit = false;
    this.liveGroup.visible = true;
    for (const d of this.dancers) d.object.visible = true;
    this.ring.setColor(TURQ);
    this.spawnCar();
    this.game.hud.toast('BREAK DROP SET', `Dance in the sun break - ${SET_S} seconds`);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 14, GY + 0.9, CZ + 10), -0.6, CORAL);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private endSet() {
    this.live = false;
    this.liveGroup.visible = false;
    for (const d of this.dancers) { try { d.dance(0); } catch { /* recycled */ } d.object.visible = false; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring.setColor(0x8a8fa0);
    this.setHud('');
    this.game.hud.toast('SET DONE', this.drops > 0 ? `You banked ${this.drops} lit drop${this.drops === 1 ? '' : 's'}` : 'No lit drops this set');
  }

  /** True while the canopy gap is over the clearing. The cycle is game-time
   *  driven so a break comes within a second or two at any hour; the sun's
   *  height (timeOfDay) only dims how hot the patch and lamp burn. */
  private isLit(): boolean {
    const phase = ((this.game.time % CYCLE_S) + CYCLE_S) % CYCLE_S / CYCLE_S;
    return phase < LIT_FRAC;
  }

  private sunHeight(): number {
    const h = this.game.gfx.timeOfDay;
    return Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (h - 5.5) / 13))));
  }

  private drop() {
    if (!this.live || this.disposed) return;
    if (this.game.time < this.readyAt) return;
    if (this.isLit()) {
      this.drops++;
      this.readyAt = this.game.time + 1.2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'forest clearing break drop' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.drops >= 6) {
        this.drops = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'forest clearing six lit drops' });
        this.game.hud.toast('SIX LIT DROPS', `+${PAY.job} dollars bonus`);
      } else {
        this.game.hud.toast('LIT DROP', `${this.drops}/6 drops - +${PAY.petty} dollars`);
      }
    } else {
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('SHADED DROP', 'No sun - 10 seconds off the floor');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.setStart >= SET_S) { this.endSet(); }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (nearPlayer && onFoot) {
        (this.game as any).interact?.offer({
          id: 'forest-clearing-dance', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4, hold: HOLD_S,
          label: `Start Break Drop - ${PAY.petty} dollars entry`,
          act: () => {
            if (this.live || this.disposed) return;
            if (!charge(this.game, PAY.petty, 'forest clearing break drop entry')) {
              this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`);
              return;
            }
            this.beginSet();
          },
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    const lit = this.isLit();
    if (lit !== this.wasLit) { this.wasLit = lit; if (lit) this.game.hud.toast('SUN BREAK', 'Drop now - the canopy just opened'); }
    const cycleT = (((this.game.time % CYCLE_S) + CYCLE_S) % CYCLE_S) / CYCLE_S;
    this.patch.position.x = CX + Math.sin(cycleT * Math.PI * 2) * 6.5;
    this.patch.position.z = CZ + Math.cos(cycleT * Math.PI * 2) * 1.1;
    const beat = Math.floor(this.game.time / BEAT_S);
    const pulse = lit ? 0.55 + 0.45 * Math.sin(this.game.time * 6) : 0.1;
    this.glowMat.emissiveIntensity = lit ? 0.6 + this.sunHeight() * 1.2 + pulse * 0.6 : 0.12;
    this.glowMat.opacity = lit ? 0.5 + pulse * 0.2 : 0.12;
    this.lampHead.position.y = GY + 2.75 + (lit ? Math.abs(Math.sin(this.game.time * 6)) * 0.12 : 0);
    if (beat !== this.lastBeat) {
      this.lastBeat = beat;
      for (let i = 0; i < this.dancers.length; i++) {
        try { this.dancers[i].dance(lit ? ((beat + i) % 4) + 1 : 0, 118); } catch { /* loading */ }
      }
    }
    for (const d of this.dancers) d.update(dt);
    if (nearPlayer && onFoot) {
      const left = Math.max(0, Math.ceil(SET_S - (this.game.time - this.setStart)));
      if (this.game.time < this.readyAt) this.setHud(`OFF THE FLOOR - ${Math.ceil(this.readyAt - this.game.time)}s left - ${left}s`);
      else this.setHud(`${lit ? 'SUN BREAK' : 'SHADED'} - ${this.drops}/6 drops - ${left}s`);
      (this.game as any).interact?.offer({
        id: 'forest-clearing-dance-drop', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4, hold: HOLD_S,
        label: lit ? `Drop in the sun break - ${this.drops}/6, +${PAY.petty} dollars` : `Drop - shaded now, costs 10 s - ${this.drops}/6`,
        act: () => this.drop(),
      });
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      drops: this.drops,
      lit: this.isLit(),
      setLeft: this.live ? Math.max(0, Math.round(SET_S - (this.game.time - this.setStart))) : 0,
      dancers: this.dancers.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; for (const d of this.dancers) { try { d.dance(0); } catch { /* gone */ } } }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.patch.geometry.dispose();
    this.lampHead.geometry.dispose();
    this.stepsGeo?.dispose();
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).forestClearingDance;
  }
}
