import { padY } from '../world/FarPads';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 2460, CZ = -600, GY = padY('SunflowerTracker', 72.3);
const NEAR = 300;
const ALIGN = 0.1745; // 10 degrees in radians
const RUN_T = 240;
const RUN_TURN = 1.15; // panel yaw speed rad/s

function wrapPi(a: number) { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class SunflowerTracker implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private pivot = new THREE.Group();
  private panelMat = mats.unique({ color: 0x1b3f8f, roughness: 0.35, metalness: 0.7, emissive: 0x2f7dff, emissiveIntensity: 0.15 });
  private lineMat = mats.uniqueBasic({ color: 0xffd23f });
  private cloudMat = mats.unique({ color: 0x9aa3ad, roughness: 1, transparent: true, opacity: 0.92 });
  private sunLine!: THREE.Mesh;
  private cloud!: THREE.Group;
  private ring!: InstHandle;
  private sunOrb!: InstHandle;
  private peds: CharacterModel[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private chargeLvl = 0;
  private panelAz = 0.6;
  private sunAz = 0.6;
  private sunJumpT = 6;
  private nextCloud = 14;
  private cloudy = false;
  private cloudT = 0;
  private lockCd = 0;
  private humT = 0;
  private band = -1;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).sunflowerTracker = this;
    this.group.name = 'sunflower-tracker';
    game.gfx.scene.add(this.group);
    const gy = this.groundY(CX, CZ);
    this.build(gy);
    this.ring = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 4.4, color: 0xffd23f, owner: this.group });
    this.sunOrb = inst.add('orb', { x: CX + 14, y: gy + 9, z: CZ, scale: 1.1, color: 0xffe27a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildPeds(gy);
  }

  private groundY(x: number, z: number) {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return GY;
  }

  private build(gy: number) {
    // Tower + pivot (merged, one mesh)
    const parts: THREE.BufferGeometry[] = [];
    for (const [ox, oz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]] as const) {
      const g = new THREE.BoxGeometry(0.35, 2.6, 0.35).toNonIndexed(); g.translate(CX + ox, gy + 1.3, CZ + oz); parts.push(g);
    }
    const hub = new THREE.CylinderGeometry(0.55, 0.7, 0.7, 12).toNonIndexed(); hub.translate(CX, gy + 2.9, CZ); parts.push(hub);
    const deck = new THREE.BoxGeometry(6.4, 0.25, 0.5).toNonIndexed(); deck.translate(CX, gy + 0.15, CZ); parts.push(deck);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b7280, roughness: 0.6, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Rotating 5 m panel on the pivot
    this.pivot.position.set(CX, gy + 3.1, CZ);
    const panelGeo = new THREE.BoxGeometry(5, 0.12, 3.2).toNonIndexed();
    this.myGeos.push(panelGeo);
    const panel = new THREE.Mesh(panelGeo, this.panelMat);
    panel.position.y = 0.9; panel.rotation.x = -0.42; panel.castShadow = false;
    const frameGeo = new THREE.BoxGeometry(5.3, 0.1, 0.25).toNonIndexed();
    this.myGeos.push(frameGeo);
    const frame = new THREE.Mesh(frameGeo, mats.std({ color: 0x30343a, roughness: 0.5, metalness: 0.7 }));
    frame.position.set(0, 0.9 + Math.sin(0.42) * 1.6, Math.cos(0.42) * 1.6 - 0.1); frame.rotation.x = -0.42;
    const poleGeo = new THREE.CylinderGeometry(0.16, 0.16, 2.2, 8).toNonIndexed();
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x9aa3ad, roughness: 0.4, metalness: 0.8 }));
    pole.position.y = 0.2;
    const cellMat = mats.basic({ color: 0x9fd0ff });
    const cells: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(1.1, 0.03, 1.4).toNonIndexed();
      g.translate(-1.85 + i * 1.23, 0.07, 0); cells.push(g);
    }
    const cellGeo = mergeGeometries(cells, false);
    cells.forEach((g) => g.dispose());
    if (cellGeo) {
      this.myGeos.push(cellGeo);
      const cellsMesh = new THREE.Mesh(cellGeo, cellMat);
      cellsMesh.position.y = 0.96; cellsMesh.rotation.x = -0.42;
      this.pivot.add(cellsMesh);
    }
    this.pivot.add(panel, frame, pole);
    this.pivot.userData.noBatch = true;
    this.group.add(this.pivot);
    // Shadow / aim line: points from the panel toward the sun azimuth
    const lineGeo = new THREE.BoxGeometry(0.18, 0.05, 9).toNonIndexed();
    this.myGeos.push(lineGeo);
    this.sunLine = new THREE.Mesh(lineGeo, this.lineMat);
    this.sunLine.position.set(CX, gy + 0.1, CZ);
    this.group.add(this.sunLine);
    // Sunflower row: stems, heads, centres merged per tone
    const stems: THREE.BufferGeometry[] = [], heads: THREE.BufferGeometry[] = [], centres: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const x = CX - 16 + i * 2.6, z = CZ + 9 + (i % 2 ? 0.6 : -0.6);
      const h = this.groundY(x, z), lean = (i % 3 - 1) * 0.08;
      const s = new THREE.CylinderGeometry(0.05, 0.08, 2.2, 6).toNonIndexed();
      s.translate(x, h + 1.1, z); s.rotateZ(lean); stems.push(s);
      const hd = new THREE.CylinderGeometry(0.55, 0.55, 0.12, 12).toNonIndexed();
      hd.translate(x + Math.sin(lean) * 2.2, h + 2.25, z); hd.rotateX(Math.PI / 2 - 0.25); heads.push(hd);
      const ct = new THREE.CylinderGeometry(0.3, 0.3, 0.14, 10).toNonIndexed();
      ct.translate(x + Math.sin(lean) * 2.2, h + 2.28, z); ct.rotateX(Math.PI / 2 - 0.25); centres.push(ct);
    }
    const addMerged = (arr: THREE.BufferGeometry[], mat: THREE.Material) => {
      const g = mergeGeometries(arr, false); arr.forEach((a) => a.dispose());
      if (g) { this.myGeos.push(g); const m = new THREE.Mesh(g, mat); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    };
    addMerged(stems, mats.std({ color: 0x3f7a2e, roughness: 0.9 }));
    addMerged(heads, mats.std({ color: 0xffc93c, roughness: 0.8 }));
    addMerged(centres, mats.std({ color: 0x6b4423, roughness: 0.9 }));
    // Cloud bank (hidden until a cloud crosses the sun)
    this.cloud = new THREE.Group();
    const puffGeo = new THREE.SphereGeometry(1, 10, 8).toNonIndexed();
    this.myGeos.push(puffGeo);
    for (const [ox, oy, oz, sc] of [[0, 0, 0, 3.2], [-3, -0.5, 1, 2.4], [3.2, -0.4, -1, 2.6], [1, 0.9, 1.5, 2.2]] as const) {
      const p = new THREE.Mesh(puffGeo, this.cloudMat);
      p.position.set(ox, oy, oz); p.scale.set(sc, sc * 0.55, sc * 0.8); this.cloud.add(p);
    }
    this.cloud.position.set(CX + 20, gy + 16, CZ - 12);
    this.cloud.visible = false;
    this.group.add(this.cloud);
    // Dressing
    props.add(this.group, 'stall', { x: CX - 8, y: this.groundY(CX - 8, CZ - 6), z: CZ - 6, rotY: 0.3, text: 'SOLAR\nCO-OP', color: 0xffc93c });
    props.add(this.group, 'lamp', { x: CX + 7, y: this.groundY(CX + 7, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: this.groundY(CX + 9, CZ + 6), z: CZ + 6, rotY: -0.5, color: 0xffc93c });
    props.add(this.group, 'crates', { x: CX - 11, y: this.groundY(CX - 11, CZ + 6), z: CZ + 6, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 11, y: this.groundY(CX + 11, CZ - 2), z: CZ - 2, rotY: 0.2 });
    props.add(this.group, 'cones', { x: CX - 5, y: this.groundY(CX - 5, CZ + 5.5), z: CZ + 5.5, rotY: 0.1 });
  }

  private buildPeds(gy: number) {
    const spots: [number, number, number][] = [[-5.5, -3.5, 0.8], [5.5, -3, -0.7], [-6, 3.5, 2.4], [6, 3.5, -2.2]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX + spots[i][0], this.groundY(CX + spots[i][0], CZ + spots[i][1]), CZ + spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private beginRun() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'sunflower tracker entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.running = true;
    this.timeLeft = RUN_T;
    this.chargeLvl = 0;
    this.lockCd = 0;
    this.panelAz = this.sunAz + (0.7 + Math.random() * 0.4) * (Math.random() < 0.5 ? 1 : -1);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunflower-tracker', text: 'Track the sun and bank the watts' });
    this.game.hud.toast('TRACK THE SUN', 'A/D turns the panel - hold the lock before a cloud');
    this.audio('bong_001.ogg', 0.5);
  }

  private endRun() {
    this.running = false;
    this.lockCd = 0;
    this.setHud('');
  }

  private tryLock() {
    if (!this.running || this.lockCd > 0) return;
    if (this.cloudy) {
      charge(this.game, PAY.petty, 'clouded lock wasted');
      this.game.hud.toast('CLOUD SWALLOWED THE LOCK', `-${PAY.petty} dollars - charge lost`);
      this.audio('back_001.ogg', 0.5);
      this.endRun();
      return;
    }
    const diff = Math.abs(wrapPi(this.sunAz - this.panelAz));
    if (diff > ALIGN) {
      this.lockCd = 2;
      this.game.hud.toast('NOT ON THE SUN', 'Turn the panel onto the sun line first');
      return;
    }
    const c = Math.round(this.chargeLvl);
    if (c >= 90) { this.pay(PAY.score, '90 watts banked - score payout'); this.wins++; }
    else if (c >= 60) { this.pay(PAY.job, '60 watts banked - job payout'); }
    else { this.game.hud.toast('TOO LITTLE CHARGE', `${c} charge - 60 banks a job, 90 banks a score`); this.audio('back_001.ogg', 0.5); }
    this.endRun();
  }

  private pay(amount: number, why: string) {
    this.game.bus.emit('cash', { amount, reason: 'sunflower tracker bank' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sunflower-tracker', text: why });
    this.game.hud.toast('WATTS BANKED', `+${amount} dollars - ${why}`);
    this.audio('bong_001.ogg', 0.6);
  }

  private audio(file: string, volume: number) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, this.groundY(CX, CZ) + 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const gy = GY;
    // Sun drifts and jumps every few seconds
    this.sunAz = wrapPi(this.sunAz + d * 0.11);
    this.sunJumpT -= d;
    if (this.sunJumpT <= 0) {
      this.sunJumpT = 6 + Math.random() * 3;
      this.sunAz = wrapPi(this.sunAz + (0.25 + Math.random() * 0.2) * (Math.random() < 0.5 ? 1 : -1));
    }
    // Clouds: random, 10 s, sun goes behind
    if (!this.cloudy) {
      this.nextCloud -= d;
      if (this.nextCloud <= 0) { this.cloudy = true; this.cloudT = 10; this.cloud.visible = true; }
    } else {
      this.cloudT -= d;
      this.cloud.position.x += d * 1.2;
      if (this.cloudT <= 0) { this.cloudy = false; this.nextCloud = 18 + Math.random() * 16; this.cloud.visible = false; this.cloud.position.set(CX + 20, gy + 16, CZ - 12); }
    }
    // Aim line + sun marker follow the sun (no allocations)
    this.sunLine.rotation.y = this.sunAz;
    this.sunLine.position.x = CX + Math.sin(this.sunAz) * 4.5;
    this.sunLine.position.z = CZ + Math.cos(this.sunAz) * 4.5;
    this.sunOrb.set(CX + Math.sin(this.sunAz) * 26, gy + 9, CZ + Math.cos(this.sunAz) * 26, this.cloudy ? 0.7 : 1.15, 0);
    this.sunOrb.setColor(this.cloudy ? 0x9aa3ad : 0xffe27a);
    // Panel glow band
    const diff = wrapPi(this.sunAz - this.panelAz);
    const adiff = Math.abs(diff);
    const band = adiff <= ALIGN ? 2 : adiff <= 0.44 ? 1 : 0;
    if (band !== this.band) {
      this.band = band;
      this.panelMat.emissiveIntensity = band === 2 ? 1.7 : band === 1 ? 0.7 : 0.15;
      this.ring.setColor(band === 2 ? 0x3cdc5a : band === 1 ? 0xffd23f : 0xff5555);
    }
    this.pivot.rotation.y = this.panelAz;
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const open = this.isOpen();
    if (this.running) {
      this.timeLeft -= d;
      this.lockCd = Math.max(0, this.lockCd - d);
      if (!this.game.player.vehicle) {
        const ax = this.game.input.axis('KeyA', 'KeyD');
        if (ax !== 0) this.panelAz = wrapPi(this.panelAz + ax * RUN_TURN * d);
      }
      if (adiff <= ALIGN && !this.cloudy) {
        this.chargeLvl = Math.min(100, this.chargeLvl + 13 * d);
        this.humT -= d;
        if (this.humT <= 0) { this.humT = 0.5; this.audio('click_001.ogg', 0.22); }
      } else {
        this.chargeLvl = Math.max(0, this.chargeLvl - 1.5 * d);
      }
      if (this.timeLeft <= 0) {
        const c = Math.round(this.chargeLvl);
        if (c >= 90) { this.pay(PAY.score, 'time up - 90 watts banked'); this.wins++; }
        else if (c >= 60) { this.pay(PAY.job, 'time up - 60 watts banked'); }
        else { this.game.hud.toast('SHIFT OVER', `${c} charge - lock before the sun drifts away`); this.game.bus.emit('mission', { kind: 'fail', id: 'sunflower-tracker' }); }
        this.endRun();
      } else if (pNear && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'sunflower-lock', x: CX, y: gy + 2, z: CZ, r: 5, priority: 4, hold: 1.2,
          label: this.cloudy ? 'Hold to lock - CLOUD! the lock will waste' : `Hold to lock & bank - ${Math.round(this.chargeLvl)} charge`,
          act: () => this.tryLock(),
        });
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`${this.cloudy ? 'CLOUD OVER THE SUN - ' : ''}CHARGE ${Math.round(this.chargeLvl)} - ${mins}:${String(secs).padStart(2, '0')} left - ${adiff <= ALIGN ? 'ON THE SUN' : 'turn A/D onto the sun line'}`);
      } else {
        this.setHud(`${this.cloudy ? 'CLOUD - ' : ''}CHARGE ${Math.round(this.chargeLvl)} - ${Math.ceil(this.timeLeft)}s left`);
      }
    } else {
      if (pNear && !this.game.player.vehicle && !this.game.dead && open) {
        (this.game as any).interact?.offer({
          id: 'sunflower-entry', x: CX, y: gy + 2, z: CZ, r: 5, priority: 4,
          label: `Track the sun - ${PAY.petty} dollars entry, 60 banks ${PAY.job}, 90 banks ${PAY.score}`,
          act: () => this.beginRun(),
        });
        this.setHud(`SOLAR CO-OP - track the sun, 60 banks ${PAY.job}, 90 banks ${PAY.score}`);
      } else {
        this.setHud(pNear && !open ? 'SUNFLOWER TRACKER opens 08:00-18:00' : '');
      }
    }
    if (open || this.running) this.game.frameBlips.push(this.blip);
    // Engineers idle near the site
    if (dx * dx + dz * dz < 120 * 120) for (const ped of this.peds) ped.update(dt);
  }

  start() { this.beginRun(); }
  stop() { this.endRun(); }
  busy() { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.isOpen(),
      charge: Math.round(this.chargeLvl), cloudy: this.cloudy,
      sunAz: +this.sunAz.toFixed(3), panelAz: +this.panelAz.toFixed(3),
      diffDeg: +(wrapPi(this.sunAz - this.panelAz) * 57.3).toFixed(1),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.panelMat.dispose(); this.lineMat.dispose(); this.cloudMat.dispose();
    this.ring?.remove(); this.sunOrb?.remove();
    this.hud?.remove();
    delete (this.game as any).sunflowerTracker;
  }
}
