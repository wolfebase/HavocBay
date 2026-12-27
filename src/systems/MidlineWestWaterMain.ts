import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the jet is the aim - a water jet swings across the west pavement, so you dry the markers by
// steering through the sweeps, not by running. Hold on a marker while the jet is off it; getting soaked costs 10 s.
// CX -176, CZ 12: pavement west of street x = -164 (12 m off the line), ground y 0. Markers / jet stay on the
// pavement (x about -177), lanes stay free. Downtown glass / steel / amber.
const CX = -176, CZ = 12;
const NEAR = 300;
const NEED = 6;
const JET_LEN = 10;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _c = new THREE.Color();

const MARKERS: Array<[number, number]> = [
  [-176.8, 5.5], [-176.8, 8.3], [-176.8, 11.1], [-176.8, 13.9], [-176.8, 16.7], [-176.8, 19.5],
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class MidlineWestWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private markers!: InstBatch;
  private heroGeo: THREE.BufferGeometry | null = null;
  private jet!: THREE.Mesh;
  private jetGeo: THREE.BufferGeometry | null = null;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.7, depthWrite: false });
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private dried: boolean[] = new Array(NEED).fill(false);
  private jetOn: boolean[] = new Array(NEED).fill(false);
  private checkAcc = 0;
  private immunity = 0;
  private nextAuto = 45;
  private angle = 0;

  constructor(private game: Game) {
    (game as any).midlineWestWaterMain = this;
    this.group.name = 'midline-west-water-main';
    this.game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: -175, y: 4.2, z: 5.2, rotY: Math.PI / 2, text: 'WATER', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: -174.6, z: 19.8 });
    props.add(this.group, 'cones', { x: -174.6, z: 12, rotY: Math.PI / 2, color: 0xff7a1a });

    this.buildHero();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0xffb02e, owner: this.group });

    this.markers = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3) });
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(MARKERS[i][0], 0.05, MARKERS[i][1]);
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _c.setHex(0xffb02e));
    }
    this.markers.visible = false;

    this.jetGeo = new THREE.CylinderGeometry(0.16, 0.45, 1, 10, 1, true);
    this.jet = new THREE.Mesh(this.jetGeo, this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.43));
    this.ped.object.position.set(-174.6, 0, 8.6);
    this.ped.object.rotation.y = -Math.PI * 0.5;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  // One merged mesh: pipe run along z, flanges, plinth, broken riser, valve and amber trim. One vertex-coloured material.
  private buildHero() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); return g;
    };
    push(box(1.8, 0.3, 13.5, CX - 0.6, 0.15, CZ), 0x565b60); // plinth strip along the pavement
    const pipe = new THREE.CylinderGeometry(0.34, 0.34, 12.5, 12).rotateX(Math.PI / 2).translate(CX - 0.6, 0.5, CZ);
    push(pipe, 0x7a8a94);
    for (const dz of [-5.5, 0, 5.5]) {
      push(new THREE.CylinderGeometry(0.46, 0.46, 0.26, 12).rotateX(Math.PI / 2).translate(CX - 0.6, 0.5, CZ + dz), 0x54626c);
    }
    const riser = new THREE.CylinderGeometry(0.28, 0.32, 1.7, 12).translate(CX - 0.6, 1.35, CZ); push(riser, 0x9fb2bc);
    const broken = new THREE.CylinderGeometry(0.2, 0.26, 1.6, 10).rotateZ(0.9).translate(CX - 0.1, 2.1, CZ); push(broken, 0xa83a2e);
    push(new THREE.TorusGeometry(0.32, 0.07, 8, 14).translate(CX - 0.6, 2.35, CZ), 0xc23a2a); // valve wheel
    push(box(0.14, 0.12, 12.5, CX + 0.14, 0.72, CZ), 0xffb02e); // amber trim along the pipe
    push(box(0.9, 0.55, 0.9, CX - 0.6, 0.28, CZ + 6.2), 0x35c8ff); // glassy drain cover at the end
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.heroGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30; // 60 to 90 s
    this.elapsed = 0;
    this.checkAcc = 0;
    this.immunity = 0;
    this.dried.fill(false);
    this.jetOn.fill(false);
    for (let i = 0; i < NEED; i++) this.markers.setColorAt(i, _c.setHex(0xffb02e));
    this.markers.visible = true;
    this.game.hud.toast('WATER MAIN BURST!', `Dry ${NEED} markers between jet sweeps - ${PAY.job} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.jet.visible = false;
    this.markers.visible = false;
    this.setHud('');
  }

  // Distance from a point to the jet ray (nozzle -> direction, JET_LEN long). Jet sweeps in the horizontal plane,
  // tilting slightly up; only the ground track matters for hits.
  private jetDist(px: number, pz: number): number {
    const nx = CX - 0.6, nz = CZ;
    const dx = px - nx, dz = pz - nz;
    const t = Math.max(0, Math.min(JET_LEN, dx * Math.sin(this.angle) + dz * Math.cos(this.angle)));
    const ex = nx + Math.sin(this.angle) * t, ez = nz + Math.cos(this.angle) * t;
    return Math.hypot(px - ex, pz - ez);
  }

  private dry(i: number) {
    if (!this.active || this.dried[i]) return;
    if (this.jetOn[i]) {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('JET ON IT!', 'Wait for the sweep to pass -10s');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
      return;
    }
    this.dried[i] = true;
    this.markers.setColorAt(i, _c.setHex(0x3cdc5a));
    const n = this.dried.reduce((a, b) => a + (b ? 1 : 0), 0);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'midline west water main marker dried' });
    this.game.hud.toast(`MARKER DRIED ${n}/${NEED}`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (n >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'midline west water main all markers dried' });
      this.game.hud.toast('PAVEMENT DRY!', `All ${NEED} markers - +${PAY.job} dollars`);
      this.end();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    if (!this.active && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 300; // every 5 real minutes
      this.start();
    }

    const raining = (this.game as any).weather?.raining === true;
    if (this.active) {
      this.elapsed += d;
      this.remain -= d;
      if (this.remain <= 0) { this.end(); return; }
      // Jet swings across the pavement; rain whips it faster.
      this.angle = Math.sin(this.elapsed * (raining ? 0.8 : 0.55)) * 1.05;
      _dir.set(Math.sin(this.angle), 0.18, Math.cos(this.angle)).normalize();
      _q.setFromUnitVectors(_up, _dir);
      this.jet.position.set(CX - 0.6 + _dir.x * JET_LEN * 0.5, 2.2 + _dir.y * JET_LEN * 0.5, CZ + _dir.z * JET_LEN * 0.5);
      this.jet.quaternion.copy(_q);
      this.jet.scale.set(1, JET_LEN, 1);
      this.jet.visible = true;
      this.immunity = Math.max(0, this.immunity - d);

      // 10 Hz check only while live: which markers / player the jet is on.
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        for (let i = 0; i < NEED; i++) {
          this.jetOn[i] = !this.dried[i] && this.jetDist(MARKERS[i][0], MARKERS[i][1]) < 1.6;
          if (!this.dried[i]) this.markers.setColorAt(i, _c.setHex(this.jetOn[i] ? 0xff4040 : 0xffb02e));
        }
        const p = this.game.player.position;
        if (!this.game.player.vehicle && this.immunity <= 0 && this.jetDist(p.x, p.z) < 1.2) {
          this.remain = Math.max(0, this.remain - 10);
          this.immunity = 4;
          this.game.hud.toast('SOAKED BY THE JET!', '-10s - step out of the sweep');
          (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
          if (this.remain <= 0) { this.end(); return; }
        }
      }
    } else {
      this.jet.visible = false;
    }

    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (this.active) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) { this.setHud(''); return; }
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'midline-west-water-main-join', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Join the Burst - dry ${NEED} markers, ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('A water main is about to burst - join in');
      } else this.setHud('');
      return;
    }
    // Nearest undried marker: one hold offer, only while the player stands on it.
    let best = -1, bestD = 12.25;
    for (let i = 0; i < NEED; i++) {
      if (this.dried[i]) continue;
      const dd = (p.x - MARKERS[i][0]) ** 2 + (p.z - MARKERS[i][1]) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    const n = this.dried.reduce((a, b) => a + (b ? 1 : 0), 0);
    if (best >= 0) {
      (this.game as any).interact?.offer({
        id: `midline-west-water-main-dry-${best}`, x: MARKERS[best][0], y: 1, z: MARKERS[best][1], r: 3.5, priority: 6, hold: 1,
        label: this.jetOn[best] ? `Marker ${n + 1}/${NEED} - jet on it! Wait` : `Dry marker ${n + 1}/${NEED} - hold, +${PAY.petty} dollars`,
        act: () => this.dry(best),
      });
      this.setHud(`Dry ${n}/${NEED} - ${Math.ceil(this.remain)}s left`);
    } else this.setHud(`Dry ${n}/${NEED} - ${Math.ceil(this.remain)}s left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      dried: this.dried.filter(Boolean).length, need: NEED,
      remain: Math.max(0, Math.ceil(this.remain)), angle: Number(this.angle.toFixed(2)),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.heroGeo?.dispose();
    this.jetGeo?.dispose();
    this.jetMat.dispose();
    this.ring?.remove();
    this.markers?.dispose();
    this.hud?.remove();
    delete (this.game as any).midlineWestWaterMain;
  }
}
