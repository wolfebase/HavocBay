import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -460;
const CZ = -2330;
const GY = 103.7;
const NEAR = 300;
const NEED = 6;
const LOG_X = [-12, -8, -4, 0, 4, 8];
const LOG_Z = [3.2, 4.6, 3.6, 4.8, 3.4, 4.4];

export class CountrysideNorthLogJam implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private run = new THREE.Group();
  private ring: InstHandle;
  private logsMesh!: THREE.Mesh;
  private waterMat = mats.uniqueBasic({ color: 0x2e7fc2, transparent: true, opacity: 0.72 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel | null = null;
  private blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };
  private disposed = false;

  private bolt = false;
  private timeLeft = 0;
  private counts = 0;
  private swelling = false;
  private phaseT = 0;
  private phaseIsSwell = false;
  private swellAcc = 0;
  private slide = 0;
  private nextBoltAt = 0;
  private ringX = 0;
  private ringZ = 0;

  constructor(private game: Game) {
    (game as any).countrysideNorthLogJam = this;
    this.nextBoltAt = game.time + 20;
    this.group.name = 'countryside-north-log-jam';
    game.gfx.scene.add(this.group);
    this.group.add(this.run);
    this.run.visible = false;
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group, visible: true });
    this.ringX = CX; this.ringZ = CZ;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.makePed();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'logjam', name: 'LOG JAM', glyph: 'L', bg: '#8a5a2b',
        rows: () => [
          { t: 'Creek log jam', s: this.bolt ? `${this.counts}/${NEED} counted - ${this.swelling ? 'SWELLING' : 'still'}` : 'Bolt every 5 minutes', c: '#ffb347' },
          { t: 'Work a log on the swell', s: `${PAY.petty} dollars each, ${PAY.job} for 6`, act: () => { if (!this.bolt) this.start(); } },
        ],
      });
    }
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: CZ - 10, text: 'LOG', color: 0xff9a2a });
    props.add(this.run, 'lamp', { x: CX - 13, z: CZ - 6 });
    props.add(this.run, 'floodlight', { x: CX + 13, z: CZ - 6, rotY: Math.PI });

    const bankParts: THREE.BufferGeometry[] = [];
    const addBank = (w: number, d: number, x: number, z: number, top: number) => {
      const g = new THREE.BoxGeometry(w, 1.4, d).toNonIndexed();
      g.translate(x, top - 0.7, z);
      bankParts.push(g);
    };
    addBank(34, 3.4, CX, CZ + 1.4, GY + 0.35);
    addBank(34, 3.4, CX, CZ + 7.4, GY + 0.35);
    addBank(2.6, 8.4, CX - 15.5, CZ + 4.4, GY + 0.3);
    addBank(2.6, 8.4, CX + 15.5, CZ + 4.4, GY + 0.3);
    for (let i = 0; i < 5; i++) {
      const g = new THREE.CylinderGeometry(0.55, 0.7, 0.5, 7).toNonIndexed();
      g.translate(CX - 13 + i * 6.5, GY + 0.45, CZ + 1.2 + (i % 2) * 1.1);
      bankParts.push(g);
    }
    const bankGeo = mergeGeometries(bankParts, false);
    bankParts.forEach((g) => g.dispose());
    if (bankGeo) {
      this.myGeos.push(bankGeo);
      const bank = new THREE.Mesh(bankGeo, mats.std({ color: 0x9a7f52, roughness: 1 }));
      bank.receiveShadow = true; bank.castShadow = false;
      bank.matrixAutoUpdate = false; bank.updateMatrix();
      this.run.add(bank);
    }

    const waterGeo = new THREE.BoxGeometry(32, 0.18, 4.2).toNonIndexed();
    waterGeo.translate(CX, GY + 0.22, CZ + 4.4);
    this.myGeos.push(waterGeo);
    const water = new THREE.Mesh(waterGeo, this.waterMat);
    water.castShadow = false; water.receiveShadow = false;
    water.matrixAutoUpdate = false; water.updateMatrix();
    this.run.add(water);

    const logParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < NEED; i++) {
      const g = new THREE.CylinderGeometry(0.55, 0.6, 7.5, 10).toNonIndexed();
      g.rotateZ(Math.PI / 2);
      g.rotateY((i % 2 === 0 ? 1 : -1) * 0.06);
      g.translate(CX + LOG_X[i], GY + 0.62, CZ + LOG_Z[i]);
      logParts.push(g);
      const end = new THREE.CylinderGeometry(0.56, 0.56, 0.12, 10).toNonIndexed();
      end.rotateZ(Math.PI / 2);
      end.translate(CX + LOG_X[i] - 3.8, GY + 0.62, CZ + LOG_Z[i]);
      logParts.push(end);
    }
    for (let i = 0; i < 4; i++) {
      const g = new THREE.CylinderGeometry(0.42, 0.48, 2.2, 8).toNonIndexed();
      g.rotateZ(Math.PI / 2);
      g.translate(CX - 11 + i * 7, GY + 0.5, CZ + 7.6);
      logParts.push(g);
    }
    const logGeo = mergeGeometries(logParts, false);
    logParts.forEach((g) => g.dispose());
    if (logGeo) {
      this.myGeos.push(logGeo);
      this.logsMesh = new THREE.Mesh(logGeo, mats.std({ color: 0x6e4a26, roughness: 0.95 }));
      this.logsMesh.castShadow = false; this.logsMesh.receiveShadow = true;
      this.run.add(this.logsMesh);
    }
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX + 10, GY, CZ - 1);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.run.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  start() {
    if (this.bolt || this.disposed) return;
    this.bolt = true;
    this.run.visible = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.counts = 0;
    this.phaseT = 0;
    this.phaseIsSwell = false;
    this.swelling = false;
    this.swellAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'log-jam', text: 'Count the logs on the swell' });
    this.game.hud.toast('LOG JAM BOLT', 'Work a log only while the creek swells');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.bolt) return;
    this.bolt = false;
    this.run.visible = false;
    this.swelling = false;
    this.slide = 0;
    this.counts = 0;
    if (this.logsMesh) this.logsMesh.position.x = 0;
    this.waterMat.opacity = 0.72;
    this.ringX = CX; this.ringZ = CZ;
    this.ring.set(CX, GY + 0.08, CZ, 2.2);
    this.ring.setColor(0x3cdc5a);
    this.ring.setVisible(true);
    this.setHud('');
    this.nextBoltAt = this.game.time + 300;
  }

  busy(): boolean { return this.bolt; }

  private workLog() {
    if (!this.bolt) return;
    if (!this.swelling) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('STILL CREEK', '-10 seconds - wait for the swell');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
      if (this.timeLeft <= 0) this.failBolt();
      return;
    }
    this.counts++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'log jam swell count' });
    this.game.hud.toast(`LOG ${this.counts}/${NEED} COUNTED`, `+${PAY.petty} dollars on the swell`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.counts >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'log jam cleared' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'log-jam' });
      this.game.hud.toast('JAM BROKEN', `+${PAY.job} dollars - all 6 counted on the swell`);
      this.stop();
    }
  }

  private failBolt() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'log-jam' });
    this.game.hud.toast('SWELL GONE', 'The logs settled back - next bolt in 5 minutes');
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.bolt && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);

    if (!this.bolt && this.game.time >= this.nextBoltAt) this.start();

    if (this.bolt) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.failBolt(); return; }
      this.swellAcc += d;
      if (this.swellAcc >= 0.1) {
        this.swellAcc = 0;
        this.phaseT += 0.1;
        const limit = this.phaseIsSwell ? 3.2 : 4.8;
        if (this.phaseT >= limit) {
          this.phaseT = 0;
          this.phaseIsSwell = !this.phaseIsSwell;
          this.swelling = this.phaseIsSwell;
          this.waterMat.opacity = this.swelling ? 0.92 : 0.72;
          this.ring.setColor(this.swelling ? 0x3cdc5a : 0xff4444);
          if (this.swelling) this.game.hud.toast('CREEK SWELLING', 'Work a log now');
        }
      }
      this.slide = Math.max(0, Math.min(2.4, this.slide + (this.swelling ? d * 1.3 : -d * 0.4)));
      this.logsMesh.position.x = this.slide;
      const tx = CX + LOG_X[Math.min(this.counts, NEED - 1)] + this.slide;
      const tz = CZ + LOG_Z[Math.min(this.counts, NEED - 1)];
      if (tx !== this.ringX || tz !== this.ringZ) {
        this.ringX = tx; this.ringZ = tz;
        this.ring.set(tx, GY + 0.08, tz, 2.2);
      }
      this.ring.setVisible(true);
      this.setHud(`LOG JAM ${this.counts}/${NEED} - ${this.swelling ? 'SWELL - work a log!' : 'creek still'} - ${Math.ceil(this.timeLeft)}s`);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - tx) ** 2 + (p.z - tz) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'countryside-north-log-jam-work', x: tx, y: GY + 1, z: tz, r: 4, priority: 6, hold: 1,
          label: this.swelling ? `Work log ${this.counts + 1}/${NEED} on the swell - +${PAY.petty} dollars` : `Work log ${this.counts + 1}/${NEED} - creek still, -10 s`,
          act: () => this.workLog(),
        });
      }
    } else {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'countryside-north-log-jam-start', x: CX, y: GY + 1, z: CZ, r: 5, priority: 4, hold: 1,
          label: `Start a log-jam bolt - 6 swell counts pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.bolt, visible: this.group.visible, counts: this.counts, swelling: this.swelling, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.bolt = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.waterMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).countrysideNorthLogJam;
  }
}
