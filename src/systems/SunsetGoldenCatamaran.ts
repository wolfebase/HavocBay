/**
 * S3787 - Sunset Golden Catamaran, gust rebuild: the gust is the sail.
 * Pay PAY.petty at the dry-sand boarding ring (580, 588) for a 120-second
 * sail. Trim (hold 1 s) only while a gust streams the golden catamaran's
 * sail: a calm trim costs 10 s. Six gust trims bank PAY.job. The hull only
 * moves on the wind - in a calm it sleeps.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 580, CZ = 600, SAND_Z = 588, GY = -0.2; // water centre / dry-sand ring, ground y -0.2
const NEAR = 300, RUN_S = 120, HOLD_S = 1, NEED = 6, CALM_COST = 10;
const GUST_S = 6, CALM_S = 8, RING_R = 3, OFFER_R = 9;
const SEA_Y = -0.6;

export class SunsetGoldenCatamaran implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: SAND_Z, color: '#2fd8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private trims = 0;
  private runs = 0;
  private wins = 0;
  private gust = false;
  private gustT = 0;
  private calmT = 0;
  private gustStrength = 0;
  private trimTilt = 0;
  private sailPivot!: THREE.Group;
  private hull!: THREE.Group;
  private sailMat: THREE.MeshStandardMaterial;
  private ownGeos: THREE.BufferGeometry[] = [];
  private car: { destroyed?: boolean } | null = null;

  constructor(private game: Game) {
    (game as any).sunsetGoldenCatamaran = this;
    this.group.name = 'sunset-golden-catamaran';
    this.liveGroup.name = 'sunset-golden-catamaran-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.sailMat = mats.unique({ color: 0xff7a5e, roughness: 0.85, emissive: 0xff8a3d, emissiveIntensity: 0.35, side: THREE.DoubleSide });
    // At rest only: one CAT sign and one ring of at most 3 m on the dry sand.
    props.add(this.group, 'neon', { x: CX, y: GY + 3.9, z: SAND_Z - 3.6, text: 'CAT', color: 0x2fd8ff });
    this.buildFront();
    this.buildBoat();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: SAND_Z, scale: RING_R, color: 0x2fd8ff, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-sail'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sunset-golden-catamaran', name: 'GOLDEN CAT', glyph: 'G', bg: '#b45a1a',
        rows: () => [
          { t: 'Golden Catamaran', s: this.active ? `${this.trims}/${NEED} gust trims - ${Math.ceil(this.left)}s left` : `Ring at ${CX}, ${SAND_Z} - ${NEED} gust trims pay ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start the sail', s: this.active ? 'Sail live - trim on the gust' : `${PAY.petty} dollars, ${RUN_S}s`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, trims: this.trims, gust: this.gust, runs: this.runs, wins: this.wins, timeLeft: Math.max(0, Math.ceil(this.left)), x: CX, z: CZ };
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
    this.ownGeos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false;
    m.updateMatrix();
    return m;
  }

  private buildFront() {
    const front = mats.std({ color: 0xe0644a, roughness: 0.8 });
    const parts: THREE.BufferGeometry[] = [];
    const counter = new THREE.BoxGeometry(7.4, 1.1, 1.1); counter.translate(CX, GY + 0.55, SAND_Z - 2.4); parts.push(counter);
    const roof = new THREE.BoxGeometry(8.2, 0.25, 2.6); roof.translate(CX, GY + 3.1, SAND_Z - 2.4); parts.push(roof);
    for (const dx of [-3.7, 3.7]) { const post = new THREE.BoxGeometry(0.28, 3.1, 0.28); post.translate(CX + dx, GY + 1.55, SAND_Z - 3.4); parts.push(post); }
    const foot = new THREE.BoxGeometry(8.2, 0.18, 2.6); foot.translate(CX, GY + 0.09, SAND_Z - 2.4); parts.push(foot);
    this.liveGroup.add(this.merged(parts, front));
        props.add(this.liveGroup, 'lamp', { x: CX + 5.5, y: GY, z: SAND_Z - 3.5 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 5.5, y: GY, z: SAND_Z - 4, rotY: 0.5 });
    props.add(this.liveGroup, 'stall', { x: CX + 6.5, y: GY, z: SAND_Z - 1, rotY: -0.35, text: 'SAIL TICKETS', color: 0x2fd8ff });
    props.add(this.liveGroup, 'cones', { x: CX - 5, y: GY, z: SAND_Z + 1.5, rotY: 0.3 });
    props.add(this.liveGroup, 'barrier', { x: CX + 4.5, y: GY, z: SAND_Z + 2.5, rotY: -0.2 });
  }

  private buildBoat() {
    const hullMat = mats.std({ color: 0xd8a63a, roughness: 0.3, metalness: 0.9 });
    const dark = mats.std({ color: 0x2e3136, roughness: 0.5, metalness: 0.7 });
    this.hull = new THREE.Group();
    this.hull.name = 'golden-catamaran-hull';
    this.hull.position.set(CX, SEA_Y + 0.15, CZ);
    const hullParts: THREE.BufferGeometry[] = [];
    for (const dx of [-2.2, 2.2]) {
      const h = new THREE.BoxGeometry(1.5, 0.9, 9.2); h.translate(dx, 0.45, 0); hullParts.push(h);
      const bow = new THREE.ConeGeometry(0.85, 1.6, 4); bow.rotateX(Math.PI / 2); bow.rotateY(Math.PI / 4); bow.translate(dx, 0.45, 5.3); hullParts.push(bow);
    }
    const beam1 = new THREE.BoxGeometry(6, 0.35, 1.1); beam1.translate(0, 0.95, 2.6); hullParts.push(beam1);
    const beam2 = new THREE.BoxGeometry(6, 0.35, 1.1); beam2.translate(0, 0.95, -2.6); hullParts.push(beam2);
    this.hull.add(this.merged(hullParts, hullMat));
    const mastParts: THREE.BufferGeometry[] = [];
    const mast = new THREE.CylinderGeometry(0.12, 0.16, 8.4, 8); mast.translate(0, 5.1, 0); mastParts.push(mast);
    const boom = new THREE.BoxGeometry(0.14, 0.14, 4.6); boom.translate(0, 1.15, -2.1); mastParts.push(boom);
    this.hull.add(this.merged(mastParts, dark));
    this.sailPivot = new THREE.Group();
    this.sailPivot.position.set(0, 1.1, 0);
    const sailGeo = new THREE.PlaneGeometry(3.1, 7.4, 1, 6);
    sailGeo.translate(0, 3.7, 0);
    this.ownGeos.push(sailGeo);
    const sail = new THREE.Mesh(sailGeo, this.sailMat);
    sail.castShadow = false;
    this.sailPivot.add(sail);
    this.hull.add(this.sailPivot);
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.ownGeos.push(lampGeo);
    for (const dx of [-2.2, 2.2]) {
      const lamp = new THREE.Mesh(lampGeo, this.sailMat);
      lamp.position.set(dx, 1.25, 4.2);
      this.hull.add(lamp);
    }
    this.liveGroup.add(this.hull);
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    const p = this.game.player;
    if (p.vehicle || (this.game as any).flying) { this.game.hud.toast('GOLDEN CATAMARAN', 'Step out of your vehicle first'); return; }
    if (Math.hypot(p.position.x - CX, p.position.z - SAND_Z) > OFFER_R) { this.game.hud.toast('GOLDEN CATAMARAN', `Go to the ring at ${CX}, ${SAND_Z}`); return; }
    if (!charge(this.game, PAY.petty, 'golden catamaran sail')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.runs++; this.left = RUN_S; this.trims = 0;
    this.liveGroup.visible = true;
    try {
      const car = this.game.spawnVehicle('sedan', new THREE.Vector3(584.5, 0.9, 580), Math.PI, 0xd8a63a);
      car.input.handbrake = true;
      this.car = car;
    } catch { /* kerb car is dressing only */ }
    this.gust = true; this.gustT = GUST_S; this.calmT = CALM_S; this.gustStrength = 0; this.trimTilt = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-golden-catamaran', text: 'Trim on the gust - 6 gust trims' });
    this.game.hud.toast('GUST SAIL', `Trim only on the gust - ${NEED} trims pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private trim() {
    if (!this.active) return;
    if (this.gust) {
      this.trims++;
      this.trimTilt = -0.35;
      this.game.hud.toast(`GUST TRIM ${this.trims}/${NEED}`, 'The sail bites - the hull runs');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.trims >= NEED) this.end(true, 'Six gust trims ridden');
    } else {
      this.left -= CALM_COST;
      this.game.hud.toast('CALM TRIM', `-${CALM_COST} s - the hull sleeps in calm`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
      if (this.left <= 0) this.end(false, 'Out of sunset');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car as never); } catch { /* already gone */ }
    }
    this.car = null;
    this.gustStrength = 0; this.trimTilt = 0;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'golden catamaran gust sail' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-golden-catamaran', text: 'Gust sail banked' });
      this.game.hud.toast('SAIL BANKED', `${why} - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-golden-catamaran', text: why });
      this.game.hud.toast('SAIL OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearRing() {
    const p = this.game.player.position;
    return (p.x - CX) ** 2 + (p.z - SAND_Z) ** 2 < OFFER_R * OFFER_R;
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    if (this.active) {
      this.left -= dt;
      if (this.left <= 0) { this.end(false, 'The sunset ended before six gust trims'); return; }
      if (this.gust) { this.gustT -= dt; if (this.gustT <= 0) { this.gust = false; this.calmT = CALM_S; } }
      else { this.calmT -= dt; if (this.calmT <= 0) { this.gust = true; this.gustT = GUST_S; } }
      const target = this.gust ? 1 : 0;
      this.gustStrength += (target - this.gustStrength) * Math.min(1, dt * 2.2);
      this.trimTilt += (0 - this.trimTilt) * Math.min(1, dt * 1.5);
      if (near) this.animateBoat(dt);
      const wind = (g as any).weather?.wind;
      const windNote = wind && typeof wind.x === 'number' ? ` - wind ${Math.round(Math.hypot(wind.x, wind.z))} m/s` : '';
      if (this.nearRing() && !g.player.vehicle && !(g as any).flying && !g.dead) {
        (g as any).interact?.offer({
          id: 'sunset-golden-catamaran-trim', x: CX, y: 1.2, z: SAND_Z, r: OFFER_R, priority: 5, hold: HOLD_S,
          label: this.gust ? `Trim the sail on the gust - hold - ${this.trims}/${NEED}` : `Hold - calm trim costs ${CALM_COST} s - ${this.trims}/${NEED}`,
          act: () => this.trim(),
        });
      }
      this.setHud(`GUST SAIL ${this.trims}/${NEED} - ${Math.ceil(this.left)}s - ${this.gust ? 'GUST' : 'CALM'}${windNote}`);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.gust ? '#ffd23f' : '#8a8f96'; this.blip.size = 9;
      g.frameBlips.push(this.blip);
      return;
    }
    this.ring.setVisible(near);
    if (near && !g.dead && !g.player.vehicle && !(g as any).flying && this.nearRing()) {
      (g as any).interact?.offer({
        id: 'sunset-golden-catamaran-start', x: CX, y: 1.2, z: SAND_Z, r: OFFER_R, priority: 4,
        label: `Start the gust sail - ${PAY.petty} dollars, ${NEED} gust trims pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
    this.blip.x = CX; this.blip.z = SAND_Z; this.blip.color = '#2fd8ff'; this.blip.size = 8;
    g.frameBlips.push(this.blip);
    this.setHud(this.nearRing() ? `GUST SAIL - ${NEED} gust trims pay ${PAY.job} dollars` : '');
  }

  private animateBoat(dt: number) {
    const s = this.gustStrength;
    const t = this.game.time;
    this.sailPivot.rotation.y = -0.55 + s * 0.55 + this.trimTilt;
    this.sailPivot.scale.x = 0.72 + s * 0.5;
    this.hull.position.x = CX + s * 2.2;
    this.hull.position.y = SEA_Y + 0.15 + Math.sin(t * 1.3) * (0.05 + s * 0.07);
    this.hull.rotation.z = Math.sin(t * 1.1) * 0.02 * (0.4 + s);
    this.hull.rotation.x = s * 0.025 * Math.sin(t * 1.7);
    this.sailMat.emissiveIntensity = 0.35 + s * 1.5;
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.end(false, 'Gust sail ended');
    this.active = false;
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car as never); } catch { /* already gone */ }
    }
    this.car = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.ownGeos.forEach((geo) => geo.dispose());
    this.sailMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sunsetGoldenCatamaran;
  }
}
