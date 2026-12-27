import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = 70, CZ = -176;
const NEAR = 300;
const SET_TIME = 150;
const CHAIN_LEN = 3, GOAL_CHAINS = 6, WINDOW = 3.4, DEAD_GRACE = 2.2;
const GOLD = 0xffb02e, BRIGHT = 0xffe27a;
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  list.push(tint(g, hex));
}
function cyl(list: THREE.BufferGeometry[], rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed();
  g.translate(x, y, z);
  list.push(tint(g, hex));
}

export class DowntownBrassKerb implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private folk: Crowd | null = null;
  private crowdSpots: Array<[number, number]> = [];
  private mergedGeo: THREE.BufferGeometry | null = null;
  private plateGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x201408, emissive: GOLD, emissiveIntensity: 0.4 });
  private plateMat = mats.std({ color: 0xd8a02a, roughness: 0.35, metalness: 0.8 });
  private plates: THREE.Mesh[] = [];
  private plateBaseX: number[] = [];
  private plateShift: number[] = [];
  private plateTilt: number[] = [];
  private live = false;
  private timeLeft = 0;
  private chains = 0;
  private strikes = 0;
  private rolling = false;
  private idx = -1;
  private windowLeft = 0;
  private deadLeft = 0;
  private resetT = 0;
  private pulse = 0;
  private blip = { x: CX, z: CZ, color: '#ffb02e', size: 8 };

  constructor(private game: Game) {
    (game as any).downtownBrassKerb = this;
    this.group.name = 'downtown-brass-kerb';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'downtown-brass-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: GOLD, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 3.4, rotY: Math.PI / 2, text: 'BRASS', color: GOLD });
    props.add(this.liveGroup, 'lamp', { x: CX - 4, z: CZ + 4.2 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 2, z: CZ - 4.2, rotY: Math.PI / 2, color: GOLD });
    props.add(this.liveGroup, 'stall', { x: CX - 4.6, z: CZ - 3.8, rotY: Math.PI / 2, text: 'BRASS KERB', color: GOLD });
    props.add(this.liveGroup, 'crates', { x: CX + 2, z: CZ - 8, rotY: 0.4 });
    this.buildFrame();
    this.makePlates();
    this.folk = crowd('casual', 5, { owner: this.liveGroup });
    for (let i = 0; i < 5; i++) {
      const a = -1.1 + (i / 4) * 2.2;
      this.crowdSpots.push([CX + Math.sin(a) * 2.2, CZ + 3.4 + Math.cos(a) * 0.7]);
      this.folk.setAt(i, this.crowdSpots[i][0], 0, this.crowdSpots[i][1], -Math.PI / 2);
      this.folk.setVisible(i, false);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFrame() {
    const p: THREE.BufferGeometry[] = [];
    part(p, 10.4, 0.22, 1.1, CX, 0.11, CZ, 0x2a2d33);
    part(p, 10.4, 0.1, 1.16, CX, 0.27, CZ, GOLD);
    part(p, 10.4, 0.18, 0.16, CX, 0.92, CZ - 0.5, 0x4a4f59);
    part(p, 10.4, 0.18, 0.16, CX, 0.92, CZ + 0.5, 0x4a4f59);
    part(p, 0.22, 1.15, 0.22, CX - 5, 0.58, CZ, 0x2a2d33);
    part(p, 0.22, 1.15, 0.22, CX + 5, 0.58, CZ, 0x2a2d33);
    part(p, 0.34, 0.12, 0.34, CX - 5, 1.2, CZ, GOLD);
    part(p, 0.34, 0.12, 0.34, CX + 5, 1.2, CZ, GOLD);
    part(p, 10.4, 0.16, 0.2, CX, 2.6, CZ, 0x2a2d33);
    part(p, 0.2, 1.5, 0.2, CX - 5, 1.85, CZ, 0x2a2d33);
    part(p, 0.2, 1.5, 0.2, CX + 5, 1.85, CZ, 0x2a2d33);
    part(p, 3.4, 0.7, 0.14, CX, 2.28, CZ, 0x1c1e26);
    part(p, 3.44, 0.08, 0.18, CX, 2.66, CZ, GOLD);
    part(p, 0.14, 0.5, 0.14, CX - 4.7, 2.35, CZ, 0x4a4f59);
    part(p, 0.14, 0.5, 0.14, CX + 4.7, 2.35, CZ, 0x4a4f59);
    cyl(p, 0.5, 0.62, 0.55, 12, CX + 4.7, 2.05, CZ, 0x111318);
    cyl(p, 0.56, 0.56, 0.1, 12, CX + 4.7, 2.36, CZ, GOLD);
    cyl(p, 0.12, 0.12, 0.2, 8, CX + 4.7, 1.7, CZ, BRIGHT);
    part(p, 1.1, 0.9, 0.7, CX - 4.7, 0.45, CZ, 0x1c1e26);
    part(p, 1.14, 0.08, 0.74, CX - 4.7, 0.94, CZ, GOLD);
    for (let i = 0; i < CHAIN_LEN; i++) {
      const x = CX - 3.2 + i * 3.2;
      part(p, 0.18, 0.55, 0.18, x, 0.55, CZ, 0x4a4f59);
      part(p, 0.5, 0.08, 0.5, x, 0.85, CZ, GOLD);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    this.lampGeo = new THREE.BoxGeometry(1.2, 0.16, 0.16).toNonIndexed();
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX, 2.52, CZ);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.liveGroup.add(lamp);
  }

  private makePlates() {
    this.plateGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.09, 20).toNonIndexed().rotateX(Math.PI / 2);
    for (let i = 0; i < CHAIN_LEN; i++) {
      const m = new THREE.Mesh(this.plateGeo, this.plateMat);
      const x = CX - 3.2 + i * 3.2;
      this.plateBaseX.push(x);
      this.plateShift.push(0);
      this.plateTilt.push(0);
      m.position.set(x, 1.25, CZ);
      m.castShadow = false; m.receiveShadow = true;
      this.liveGroup.add(m);
      this.plates.push(m);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = SET_TIME;
    this.chains = 0;
    this.strikes = 0;
    this.rolling = false;
    this.idx = -1;
    this.windowLeft = 0;
    this.deadLeft = 0;
    this.resetT = 0;
    this.pulse = 0;
    for (let i = 0; i < CHAIN_LEN; i++) { this.plateShift[i] = 0; this.plateTilt[i] = 0; }
    this.liveGroup.visible = true;
    if (this.folk) for (let i = 0; i < 5; i++) this.folk.setVisible(i, true);
    this.game.hud.toast('ROLLING CHAIN SET', 'Strike a plate - the next one rolls');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-brass-kerb', text: 'Roll the brass plate chain' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.rolling = false;
    this.deadLeft = 0;
    this.pulse = 0;
    this.lampMat.emissiveIntensity = 0.4;
    this.liveGroup.visible = false;
    if (this.folk) for (let i = 0; i < 5; i++) this.folk.setVisible(i, false);
    this.ring.setColor(GOLD);
    this.setHud('');
  }

  busy() { return this.live; }

  private ringPlate(i: number) {
    this.plateShift[i] = 1.15;
    this.plateTilt[i] = 0.28;
    this.pulse = 1;
    this.ring.setColor(BRIGHT);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private strike() {
    if (!this.live || this.disposed) return;
    if (this.deadLeft > 0) {
      this.timeLeft -= 10;
      this.game.hud.toast('DEAD CHAIN', 'That plate had stopped - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.finish(false);
      return;
    }
    if (!this.rolling) {
      this.rolling = true;
      this.idx = 0;
      this.windowLeft = WINDOW;
      this.ringPlate(0);
      this.strikes++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'brass chain first plate' });
      this.game.hud.toast('CHAIN ROLLING', `Plate 1 rings - +${PAY.petty} dollars, strike the next`);
      return;
    }
    this.idx++;
    this.windowLeft = WINDOW;
    this.ringPlate(this.idx);
    this.strikes++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'brass chain plate' });
    if (this.idx >= CHAIN_LEN - 1) {
      this.rolling = false;
      this.idx = -1;
      this.chains++;
      this.resetT = 0.5;
      this.game.hud.toast(`CHAIN x${this.chains}`, `Three plates - ${this.chains}/${GOAL_CHAINS} chains`);
      if (this.folk) this.folk.act(-1, 'cheer');
      if (this.chains >= GOAL_CHAINS) this.finish(true);
    } else {
      this.game.hud.toast('CHAIN HOLDS', `Plate ${this.idx + 1} rings - strike the next one`);
      if (this.folk) this.folk.act(-1, 'clap');
    }
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'brass chain set banked' });
      this.game.hud.toast('SET BANKED', `+${PAY.job} dollars - ${GOAL_CHAINS} chains of three`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-brass-kerb' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('SET OVER', `${this.chains}/${GOAL_CHAINS} chains`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-brass-kerb' });
    }
    this.stop();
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
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const canAct = nearPlayer && !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (canAct) {
        this.setHud(`BRASS KERB - tap to start a ${SET_TIME}s set`);
        (this.game as any).interact?.offer({
          id: 'downtown-brass-kerb-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start the rolling chain - ${PAY.petty} dollars a plate`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.deadLeft > 0) this.deadLeft -= d;
    if (this.resetT > 0) {
      this.resetT -= d;
      if (this.resetT <= 0) for (let i = 0; i < CHAIN_LEN; i++) { this.plateShift[i] = 0; this.plateTilt[i] = 0; }
    }
    if (this.rolling) {
      this.windowLeft -= d;
      if (this.windowLeft <= 0) {
        this.rolling = false;
        this.idx = -1;
        this.deadLeft = DEAD_GRACE;
        this.resetT = 0.4;
        this.ring.setColor(GOLD);
        this.game.hud.toast('CHAIN DIED', 'Too slow - the plates stopped');
      }
    }
    const active = this.rolling ? this.idx : -1;
    for (let i = 0; i < CHAIN_LEN; i++) {
      let shift = this.plateShift[i];
      let tilt = this.plateTilt[i];
      let y = 1.25;
      if (i === active) {
        const prog = 1 - Math.max(0, this.windowLeft) / WINDOW;
        shift = prog * 1.15;
        tilt = prog * 0.28;
        y = 1.25 + Math.sin(prog * Math.PI) * 0.12;
      } else if (this.rolling && i < this.idx) {
        shift = 1.15; tilt = 0.28;
      }
      this.plates[i].position.set(this.plateBaseX[i] + shift, y, CZ);
      this.plates[i].rotation.z = tilt;
    }
    this.pulse = Math.max(0, this.pulse - d * 2.4);
    this.lampMat.emissiveIntensity = 0.4 + this.pulse * 2.4 + (this.rolling ? 0.6 : 0);
    if (this.rolling) this.ring.setColor(BRIGHT);
    this.game.frameBlips.push(this.blip);
    if (this.folk && dx * dx + dz * dz < 14400) {
      for (let i = 0; i < 5; i++) this.folk.setAt(i, this.crowdSpots[i][0], 0, this.crowdSpots[i][1], -Math.PI / 2);
    }
    if (canAct) {
      const label = this.deadLeft > 0 ? 'Dead chain - wait for the plates to reset'
        : !this.rolling ? `Strike plate 1 - start the chain`
        : `Strike plate ${this.idx + 1} now - +${PAY.petty} dollars`;
      (this.game as any).interact?.offer({
        id: 'downtown-brass-kerb-strike', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label, act: () => this.strike(),
      });
    }
    this.setHud(this.rolling
      ? `BRASS CHAIN ${this.chains}/${GOAL_CHAINS} - plate ${this.idx + 1} rolling - ${Math.ceil(this.timeLeft)}s`
      : `BRASS CHAIN ${this.chains}/${GOAL_CHAINS} - strike to start - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, chains: this.chains, strikes: this.strikes, rolling: this.rolling, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.folk?.dispose();
    this.folk = null;
    this.mergedGeo?.dispose();
    this.mergedGeo = null;
    this.plateGeo?.dispose();
    this.plateGeo = null;
    this.lampGeo?.dispose();
    this.lampGeo = null;
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownBrassKerb;
  }
}
