import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';
import { keyHintCap } from '../ui/KeyHint';

const CX = 41, CZ = -164;
const PAV_Z = CZ + 12; // pavement dressing / start prompt: 12 m off the road centre line
const START_X = -41;
const GANT_X = [-14, 28, 68, 142]; // the first one 27 m ahead of the start, none over a crossing
const RUN_TIME = 240;
const OPEN_H = 11, CLOSE_H = 19;

interface LaneDef { name: string; hex: number; css: string; z: number }
const LANES: LaneDef[] = [
  { name: 'RED', hex: 0xe23b3b, css: '#ff5252', z: CZ - 5 },
  { name: 'BLUE', hex: 0x2f6df0, css: '#4d8dff', z: CZ },
  { name: 'GREEN', hex: 0x2fbf4a, css: '#3fe064', z: CZ + 5 },
];

interface Gantry {
  x: number; word: LaneDef; ink: LaneDef; judged: boolean; age: number;
  tex: THREE.CanvasTexture; mat: THREE.MeshBasicMaterial; mesh: THREE.Mesh;
  ringHandles: InstHandle[];
}

const _m = new THREE.Matrix4();

export class StroopStreet implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private gantries: Gantry[] = [];
  private startRing: InstHandle | null = null;
  private spawnedCar: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: PAV_Z, color: '#ffd23f', size: 9 };
  private active = false;
  private hits = 0;
  private timeLeft = 0;
  private tickAcc = 0;
  private prevX = START_X;
  private disposed = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).stroopStreet = this;
    this.group.name = 'stroop-street';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-stroop-best') || 0) || 0; } catch { /* first run */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    for (const gx of GANT_X) {
      props.add(this.group, 'gantrywide', { x: gx, z: CZ, rotY: Math.PI / 2, text: 'STROOP STREET', color: 0xffd23f });
      // Cone lines on the pavement only (12 m off): gx-7 would sit 8 m off the x=82 avenue for gx=81.
      const coneX = gx === 81 ? 69 : gx - 7;
      props.add(this.group, 'cones', { x: coneX, z: PAV_Z, rotY: Math.PI / 2, color: 0xff7a2a });
      const tex = new THREE.CanvasTexture(document.createElement('canvas'));
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const mat = mats.uniqueBasic({ map: tex, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.4), mat);
      mesh.position.set(gx, 5.6, CZ); mesh.rotation.y = Math.PI / 2; mesh.userData.hero = true;
      this.group.add(mesh);
      const g: Gantry = { x: gx, word: LANES[0], ink: LANES[1], judged: false, age: 0, tex, mat, mesh, ringHandles: [] };
      for (let li = 0; li < 3; li++) {
        const h = inst.add('disc', { x: gx, y: 0.06, z: LANES[li].z, scale: 2.4, color: LANES[li].hex, owner: this.group });
        g.ringHandles.push(h);
      }
      this.gantries.push(g);
      this.pickSign(g, true);
    }
    props.add(this.group, 'stall', { x: CX, z: PAV_Z, text: 'STROOP\nSTART', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: PAV_Z, text: 'STROOP', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 5, z: PAV_Z, rotY: 0.3, color: 0xc98f3d });
    props.add(this.group, 'barrels', { x: CX + 5.5, z: PAV_Z, rotY: -0.2, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 8, z: PAV_Z, color: 0xffe9a8 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: PAV_Z, color: 0xffe9a8 });
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: PAV_Z, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private pickSign(g: Gantry, force = false) {
    let wi = Math.floor(Math.random() * 3);
    let ii = Math.floor(Math.random() * 3);
    if (ii === wi) ii = (ii + 1 + Math.floor(Math.random() * 2)) % 3;
    g.word = LANES[wi]; g.ink = LANES[ii]; g.age = 0;
    this.drawSign(g);
  }

  private drawSign(g: Gantry) {
    const cv = g.tex.image as HTMLCanvasElement;
    cv.width = 512; cv.height = 160;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#10131e'; c.fillRect(0, 0, 512, 160);
    c.strokeStyle = '#ffd23f'; c.lineWidth = 6; c.strokeRect(6, 6, 500, 148);
    c.fillStyle = '#ffffff'; c.font = '700 26px Rajdhani, sans-serif'; c.textAlign = 'center';
    c.fillText('READ THE WORD - DRIVE ITS LANE', 256, 36);
    c.fillStyle = g.ink.css; c.font = '700 96px Rajdhani, Arial, sans-serif'; c.textBaseline = 'middle';
    c.fillText(g.word.name, 256, 106);
    g.tex.needsUpdate = true;
  }

  private signInterval(): number {
    return Math.max(2.5, 6 - this.hits * 0.9 - (this.active ? (RUN_TIME - this.timeLeft) / 60 : 0));
  }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('STROOP STREET CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    for (const g of this.gantries) { g.judged = false; this.pickSign(g); }
    this.active = true; this.hits = 0; this.timeLeft = RUN_TIME; this.tickAcc = 0;
    this.prevX = this.game.player.position.x;
    this.game.bus.emit('mission', { kind: 'start', id: 'stroop-street', text: 'Read the word, drive its lane' });
    if (!this.game.player.vehicle) this.spawnStartCar();
    this.game.hud.toast('STROOP STREET', 'Drive the lane of the WORD, not the ink');
  }

  private spawnStartCar() {
    try {
      const fn = (this.game as any).spawnVehicle?.bind(this.game);
      if (typeof fn !== 'function') throw new Error('no spawnVehicle');
      const v = fn('sports', new THREE.Vector3(START_X, 0.9, CZ), Math.PI / 2, 0xffd23f) as Vehicle;
      this.spawnedCar = v;
      this.game.hud.toast('CAR READY', 'Get in and drive east');
    } catch {
      if (this.fallbackCar) return;
      const car = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.7, 1.8), mats.std({ color: 0xffd23f, roughness: 0.35, metalness: 0.6 }));
      body.position.y = 0.6; car.add(body);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 1.6), mats.std({ color: 0x181c28, roughness: 0.2, metalness: 0.5 }));
      cab.position.set(-0.2, 1.2, 0); car.add(cab);
      car.position.set(START_X, 0, CZ); car.rotation.y = Math.PI / 2;
      this.group.add(car); this.fallbackCar = car;
      this.game.hud.toast('STROOP STREET', 'No car available - drive east from the ring');
    }
  }

  stop() { this.endRun(false); }

  private endRun(complete: boolean) {
    if (!this.active) return;
    this.active = false;
    if (this.hits > this.best) { this.best = this.hits; try { localStorage.setItem('havocbay-stroop-best', String(this.best)); } catch { /* private mode */ } }
    if (complete && this.hits === 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stroop street perfect run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stroop-street' });
      this.game.hud.toast('PERFECT STROOP RUN', `All 4 word lanes - +${PAY.gig} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: complete && this.hits >= 3 ? 'pass' : 'fail', id: 'stroop-street' });
      this.game.hud.toast('STROOP RUN OVER', `${this.hits} of 4 word lanes`);
    }
    this.setHud('');
  }

  private judge(g: Gantry) {
    g.judged = true;
    const p = this.game.player.position;
    let lane = LANES[0], bd = Infinity;
    for (const l of LANES) { const d = Math.abs(p.z - l.z); if (d < bd) { bd = d; lane = l; } }
    if (lane === g.word) {
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'stroop word lane' });
      this.game.hud.toast('WORD LANE!', `+${PAY.job} dollars - ${this.hits} of 4`);
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'stroop-street' });
      this.pickSign(g);
    } else if (lane === g.ink) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'stroop-ink-lane', heat: 0, position: new THREE.Vector3(p.x, p.y, p.z) });
      this.game.hud.toast('INK TRAP!', `-10 seconds, heat up - the word was ${g.word.name}`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 5);
      this.game.hud.toast('WRONG LANE', `The word was ${g.word.name} - drive that colour`);
    }
    if (this.gantries.every((x) => x.judged)) this.endRun(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); }
      else if (!this.game.player.vehicle) this.setHud(`STROOP - get in the yellow car and drive east - ${Math.ceil(this.timeLeft)}s`);
    else this.setHud(`STROOP ${this.hits}/4 - ${Math.ceil(this.timeLeft)}s - signs every ${this.signInterval().toFixed(1)}s`);
      const next = this.gantries.find((g) => !g.judged);
      if (next) { this.blip.x = next.x; this.blip.z = CZ; this.blip.color = '#ff5252'; this.game.frameBlips.push(this.blip); }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        for (const g of this.gantries) {
          if (!g.judged) {
            g.age++;
            if (g.age >= this.signInterval() && Math.abs(p.x - g.x) > 38) this.pickSign(g); // never changes right before your nose
            if ((this.prevX < g.x && p.x >= g.x) || (this.prevX > g.x && p.x <= g.x)) this.judge(g);
          }
        }
        this.prevX = p.x;
      }
    } else {
      const h = this.game.gfx.timeOfDay;
      const atStart = (p.x - START_X) ** 2 + (p.z - PAV_Z) ** 2 < 49;
      if (atStart && h >= OPEN_H && h < CLOSE_H) {
        this.game.frameBlips.push(this.blip);
        this.setHud(`STROOP STREET - ${keyHintCap()} to run 4 gantries - best ${this.best}/4`);
        (this.game as any).interact?.offer({
          id: 'stroop-street-start', x: START_X, y: 1, z: PAV_Z, r: 7, priority: 3, vehicleOk: true,
          label: `Start Stroop Street - ${PAY.job} dollars per word lane`,
          act: () => this.start(),
        });
      } else this.setHud('');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, timeLeft: Math.ceil(this.timeLeft), gantries: this.gantries.length, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* already gone */ }
    }
    this.spawnedCar = null;
    for (const g of this.gantries) {
      g.tex.dispose(); g.mat.dispose(); g.mesh.geometry.dispose();
      for (const h of g.ringHandles) h.remove();
    }
    this.gantries.length = 0;
    this.startRing?.remove(); this.startRing = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).stroopStreet;
  }
}

