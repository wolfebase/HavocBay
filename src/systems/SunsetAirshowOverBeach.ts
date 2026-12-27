/**
 * S4142 - The Sunset Airshow Over the Beach. The fun is: the gold light is
 * the gate - a plane only scores while it flies through the gold light, so
 * you chase the light and not the flag line. On the dry sand at 287, 580 a
 * control front and rail face the water at 287, 620. Two planes fly loops
 * over the sea while a gold beam wanders the air above it. Call a pass only
 * while a plane is inside the light: six clean passes in three minutes pay
 * PAY.gig. A dark call costs 10 s, and a plane dipping over the sand adds
 * 25 heat. Planes exist only while a show is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 287, SAND_Z = 580, WATER_Z = 620;
const NEAR = 300;
const DUR = 180;
const NEED = 6;
const PENALTY = 10;
const LIGHT_R = 7;      // horizontal metres from the gold light to count as inside
const LIGHT_Y = 5;      // vertical metres from the gold light
const SAND_LINE = 600;  // z below this reads as over the sand, not the sea
const CORAL = 0xff7a59, TURQ = 0x35e0ff, GOLD = 0xffd23f;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _rot = { x: 0, y: 0, z: 0, w: 1 };
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}

export class SunsetAirshowOverBeach implements System {
  static anchor = { x: CX, z: WATER_Z, r: 55 };
  private group = new THREE.Group();
  private gy = 0;
  private lampMat: THREE.MeshStandardMaterial;
  private lampHeadGeo: THREE.SphereGeometry | null = null;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private beam: InstHandle | null = null;
  private orb: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private announcer: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: SAND_Z, color: '#ffd23f', size: 9, job: true };
  private disposed = false;
  private active = false;
  private passes = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private lightAcc = 0;
  private lit = false;
  private windowId = 0;
  private scoredWindow = -1;
  private planes: Vehicle[] = [];
  private planePhase = [0, Math.PI];
  private planeOverSand = [false, false];
  private heatCd = 0;
  private wins = 0;
  private lx = CX; private ly = 14; private lz = WATER_Z; // gold light, world position

  constructor(private game: Game) {
    (game as any).sunsetAirshowOverBeach = this;
    this.group.name = 'sunset-airshow-over-beach';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, SAND_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.lampMat = mats.unique({ color: 0x332200, emissive: GOLD, emissiveIntensity: 0.6, roughness: 0.35 });
    this.build();
    this.buildAnnouncer();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private build() {
    // Control front + control rail: one merged, vertex-coloured mesh on the sand.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(20, 0.5, 4), CORAL, CX, this.gy + 0.25, SAND_Z - 2);        // front slab
    part(p, new THREE.BoxGeometry(20, 0.3, 0.5), TURQ, CX, this.gy + 0.55, SAND_Z - 3.8);    // trims
    part(p, new THREE.BoxGeometry(20, 0.3, 0.5), TURQ, CX, this.gy + 0.55, SAND_Z - 0.2);
    part(p, new THREE.BoxGeometry(20, 0.45, 3.6), 0xff9a7a, CX, this.gy + 3.7, SAND_Z - 2);   // roof beam
    for (const dx of [-9, -4.5, 0, 4.5, 9]) part(p, new THREE.BoxGeometry(0.45, 3.6, 0.45), 0xd8563f, CX + dx, this.gy + 1.8, SAND_Z - 2);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8), 0x8a5a3a, CX - 13, this.gy + 1.6, SAND_Z + 2); // rail posts
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8), 0x8a5a3a, CX + 13, this.gy + 1.6, SAND_Z + 2);
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 8), 0x8a5a3a, CX, this.gy + 1.6, SAND_Z + 2);
    part(p, new THREE.BoxGeometry(27, 0.18, 0.18), TURQ, CX, this.gy + 3.2, SAND_Z + 2);      // control rail
    part(p, new THREE.CylinderGeometry(0.16, 0.2, 1.6, 8), 0x8a5a3a, CX + 6, this.gy + 0.8, SAND_Z - 2.6); // gold lamp post
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.mergedGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The one gold lamp: a single sphere on its own unique emissive material.
    this.lampHeadGeo = new THREE.SphereGeometry(0.36, 12, 10);
    const head = new THREE.Mesh(this.lampHeadGeo, this.lampMat);
    head.position.set(CX + 6, this.gy + 1.75, SAND_Z - 2.6);
    head.castShadow = false;
    this.group.add(head);
    // PropKit dressing on the sand only - lanes stay free.
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.2, z: SAND_Z - 3.8, text: 'AIRSHOW', color: GOLD });
    props.add(this.group, 'lamp', { x: CX - 12, y: this.gy, z: SAND_Z + 1, color: CORAL });
    props.add(this.group, 'floodlight', { x: CX + 12, y: this.gy, z: SAND_Z + 1, rotY: Math.PI, color: TURQ });
    props.add(this.group, 'cones', { x: CX - 6, y: this.gy, z: SAND_Z + 4, rotY: 0.3, color: CORAL });
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: SAND_Z + 1, scale: 2, color: GOLD, owner: this.group });
    // Gold light over the water: a vertical beam plus a glowing orb.
    this.beam = inst.add('beam', { x: CX, y: 0, z: WATER_Z, sx: 1.2, sy: 30, sz: 1.2, color: GOLD, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: CX, y: 14, z: WATER_Z, scale: 0.6, color: GOLD, owner: this.group, visible: false });
  }

  private buildAnnouncer() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.31));
    m.object.position.set(CX - 3, this.gy, SAND_Z + 1);
    m.object.rotation.y = 0; // faces +z, out over the water
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.announcer = m;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small = '') { try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ } }
  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(CX, 1, SAND_Z) }); } catch { /* audio optional */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sunset airshow')) { this.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true;
    this.elapsed = 0;
    this.timeLeft = DUR;
    this.passes = 0;
    this.lit = false; this.windowId = 0; this.scoredWindow = -1;
    this.lightAcc = 0; this.heatCd = 0;
    this.planePhase = [0, Math.PI];
    this.planeOverSand = [false, false];
    this.beam?.setVisible(true);
    this.orb?.setVisible(true);
    this.spawnPlanes();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-airshow-over-beach', text: 'Call a pass only while a plane flies the gold light' });
    this.toast('SUNSET AIRSHOW', `6 clean passes pay ${PAY.gig} dollars - chase the gold light`);
    this.snd('click_001.ogg', 0.5);
  }

  private spawnPlanes() {
    for (const v of this.planes) if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.planes.length = 0;
    const a = this.game.spawnVehicle('sports', new THREE.Vector3(CX - 26, 13, WATER_Z), Math.PI / 2, CORAL);
    const b = this.game.spawnVehicle('race', new THREE.Vector3(CX + 30, 17, WATER_Z - 18), -Math.PI / 2, TURQ);
    a.driver = 'ai'; b.driver = 'ai';
    this.planes.push(a, b);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.beam?.setVisible(false);
    this.orb?.setVisible(false);
    this.lit = false;
    for (const v of this.planes) if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.planes.length = 0;
    this.setHud('');
  }

  private endShow(ok: boolean) {
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sunset airshow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-airshow-over-beach' });
      this.toast('AIRSHOW BANKED', `+${PAY.gig} dollars`);
      this.snd('confirmation_001.ogg', 0.7);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-airshow-over-beach' });
      this.toast('SHOW OVER', `${this.passes}/${NEED} clean passes`);
      this.snd('error_004.ogg', 0.6);
    }
    this.stop();
  }

  private callPass() {
    if (!this.active) return;
    if (this.lit && this.scoredWindow !== this.windowId) {
      this.scoredWindow = this.windowId;
      this.passes++;
      this.toast(`CLEAN PASS ${this.passes}/${NEED}`, 'In the gold light');
      this.snd('confirmation_001.ogg', 0.6);
      if (this.passes >= NEED) this.endShow(true);
    } else if (this.lit) {
      this.toast('ALREADY CALLED', 'That pass is banked - wait for the next light');
    } else {
      this.timeLeft -= PENALTY;
      this.toast('DARK CALL', `-${PENALTY}s - wait for a plane in the gold light`);
      this.snd('error_004.ogg', 0.6);
    }
  }

  /** Gold light wanders over the water, always seaward of the sand. */
  private lightPos(t: number) {
    this.lx = CX + 22 * Math.sin(t * 0.22);
    this.ly = 14 + 2.2 * Math.sin(t * 0.4);
    this.lz = WATER_Z + 12 * Math.sin(t * 0.31 + 1.3);
  }

  /** 10 Hz light check, only while live: is any plane inside the gold light? */
  private checkLight(d: number) {
    this.lightAcc += d;
    if (this.lightAcc < 0.1) return;
    this.lightAcc = 0;
    let inside = false;
    for (const v of this.planes) {
      if (v.destroyed) continue;
      const dx = v.position.x - this.lx, dz = v.position.z - this.lz;
      if (dx * dx + dz * dz < LIGHT_R * LIGHT_R && Math.abs(v.position.y - this.ly) < LIGHT_Y) { inside = true; break; }
    }
    if (inside && !this.lit) { this.lit = true; this.windowId++; }
    else if (!inside) this.lit = false;
    this.lampMat.emissiveIntensity = this.lit ? 2.6 : 0.6 + 0.4 * Math.sin(this.elapsed * 3);
  }

  /** Scripted flybys: teleport the spawned vehicles along loops over the water. */
  private flyPlanes(d: number) {
    for (let i = 0; i < this.planes.length; i++) {
      const v = this.planes[i];
      if (v.destroyed) continue;
      const phase = this.planePhase[i] += d * (i === 0 ? 0.35 : -0.3);
      const rx = i === 0 ? 26 : 30, rz = i === 0 ? 12 : 22;
      const x = CX + rx * Math.sin(phase);
      const z = WATER_Z + rz * Math.cos(phase);
      const y = (i === 0 ? 13 : 17) + 1.2 * Math.sin(phase * 2 + i);
      const dx = rx * Math.cos(phase) * (i === 0 ? 1 : -1);
      const dz = -rz * Math.sin(phase) * (i === 0 ? 1 : -1);
      const yaw = Math.atan2(dx, dz);
      try {
        v.body.setTranslation({ x, y, z }, true);
        _q.setFromAxisAngle(_up, yaw); _rot.x = _q.x; _rot.y = _q.y; _rot.z = _q.z; _rot.w = _q.w;
        v.body.setRotation(_rot, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* vehicle gone */ }
      const overSand = z < SAND_LINE;
      if (overSand && !this.planeOverSand[i] && this.heatCd <= 0) {
        this.heatCd = 20;
        this.game.wanted.addHeat(25);
        this.toast('OVER THE SAND', '+25 heat - keep the flybys over the water');
        this.snd('error_004.ogg', 0.5);
      }
      this.planeOverSand[i] = overSand;
    }
    if (this.heatCd > 0) this.heatCd -= d;
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - WATER_Z;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    const atFront = !!p && !this.game.player?.vehicle && !this.game.dead
      && (p.x - CX) ** 2 + (p.z - SAND_Z) ** 2 < 81;
    // Announcer idles, lamp breathes - always something to see.
    if (this.announcer && dx * dx + dz * dz < 120 * 120) this.announcer.update(d);
    if (!this.active) {
      this.lampMat.emissiveIntensity = 0.6 + 0.4 * Math.sin(this.game.time * 2);
      this.setHud(atFront ? `SUNSET AIRSHOW - ${NEED} passes on the gold light pay ${PAY.gig}` : '');
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'sunset-airshow-start', x: CX, y: 1, z: SAND_Z, r: 8, priority: 4,
          label: `Start the airshow - ${PAY.petty} dollars - ${NEED} passes pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endShow(false); return; }
    this.lightPos(this.elapsed);
    this.beam?.setTRS(this.lx, 0, this.lz, 1.2, 30, 1.2);
    this.orb?.set(this.lx, this.ly, this.lz, this.lit ? 0.85 : 0.6);
    this.flyPlanes(d);
    this.checkLight(d);
    this.setHud(`AIRSHOW ${this.passes}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.lit ? 'PLANE IN THE GOLD LIGHT - CALL IT!' : 'chase the gold light'}`);
    if (atFront) {
      (this.game as any).interact?.offer({
        id: 'sunset-airshow-pass', x: CX, y: 1, z: SAND_Z, r: 8, priority: 4,
        label: this.lit ? 'CALL PASS - the plane is in the gold light!' : 'Call pass (dark -10s, wait for the light)',
        act: () => this.callPass(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      lit: this.lit, passes: this.passes, timeLeft: Math.ceil(this.timeLeft),
      planes: this.planes.length, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) {
      for (const v of this.planes) if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
      this.planes.length = 0;
    }
    this.beam?.remove(); this.beam = null;
    this.orb?.remove(); this.orb = null;
    this.startRing?.remove(); this.startRing = null;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose(); this.mergedGeo = null;
    this.lampHeadGeo?.dispose(); this.lampHeadGeo = null;
    this.lampMat.dispose();
    this.announcer = null;
    this.hud?.remove();
    delete (this.game as any).sunsetAirshowOverBeach;
  }
}
