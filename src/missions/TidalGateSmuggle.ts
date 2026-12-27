import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';

const GATE = { x: 262, z: 700 };
const BOAT = { x: 262, z: 736 };
const NEAR = 280;
const RUN_T = 150;
const CATCH_R = 4.5;
const WARN_R = 12;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  return paint(g.translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, rt: number, rb: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z), hex);
}

interface Cop { model: CharacterModel; x: number; z: number; dir: 1 | -1; x0: number; x1: number; speed: number; yaw: number }

export class TidalGateSmuggle implements System {
  static anchor = { x: GATE.x, z: GATE.z, r: 90 };
  private group = new THREE.Group();
  private boatGroup = new THREE.Group();
  private crates!: InstBatch;
  private gateRing: ReturnType<typeof inst.add> | null = null;
  private boatRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BOAT.x, z: BOAT.z, color: '#ff5a4d', size: 10 };
  private active = false;
  private talking = false;
  private timeLeft = 0;
  private delivered = 0;
  private lost = 0;
  private carrying = -1;
  private crateState: string[] = ['stack', 'stack', 'stack'];
  private stackPos: [number, number][] = [[254, 694], [262, 693], [270, 694]];
  private cops: Cop[] = [];
  private catchCd = 0;
  private runs = 0;
  private disposed = false;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private gateOpen = false;

  constructor(private game: Game) {
    (game as any).tidalGate = this;
    this.group.name = 'tidal-gate-smuggle';
    game.gfx.scene.add(this.group);
    this.buildGate();
    this.buildBoat();
    this.crates = inst.batch('box', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0x9a6b35 });
    this.layoutCrates();
    this.gateRing = inst.add('ring', { x: GATE.x, y: 0.06, z: GATE.z - 6, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.boatRing = inst.add('ring', { x: BOAT.x, y: 0.06, z: BOAT.z, scale: 3.2, color: 0xff5a4d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down.'); });
  }

  busy() { return this.active || this.talking; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, smuggling: this.active,
      crates: this.delivered, delivered: this.delivered, lost: this.lost,
      carrying: this.carrying >= 0, timeLeft: Math.ceil(this.timeLeft), gateOpen: this.gateOpen,
      cops: this.cops.length, contact: this.runs % 2 === 0 ? 'vex' : 'brisk',
    };
  }

  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(GATE.x - 4, 2.6, GATE.z - 6, 1, 5.2, 1, 0x8a6a42));
    parts.push(box(GATE.x + 4, 2.6, GATE.z - 6, 1, 5.2, 1, 0x8a6a42));
    parts.push(box(GATE.x, 5.5, GATE.z - 6, 10, 0.7, 1.2, 0x5b3f22));
    parts.push(box(GATE.x, 5.0, GATE.z - 6, 3.2, 0.6, 0.2, 0xc9a227, 0));
    parts.push(cyl(GATE.x - 4, 5.6, GATE.z - 6, 0.35, 0.45, 0.5, 0xffd25a));
    parts.push(cyl(GATE.x + 4, 5.6, GATE.z - 6, 0.35, 0.45, 0.5, 0xffd25a));
    parts.push(box(GATE.x - 6, 0.5, GATE.z - 2, 8, 1, 4, 0x6b4a2c));
    parts.push(box(GATE.x + 6, 0.5, GATE.z - 2, 8, 1, 4, 0x6b4a2c));
    parts.push(box(GATE.x, 0.35, GATE.z - 4, 16, 0.7, 3, 0x9d8f76));
    parts.push(cyl(GATE.x - 4, 3.4, GATE.z - 4.2, 0.08, 0.08, 3.2, 0x3a2a18));
    parts.push(box(GATE.x - 4, 5.15, GATE.z - 4.2, 0.5, 0.5, 0.5, 0xffe9a0));
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
      mesh.name = 'tidal-gate';
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    parts.forEach((g) => g.dispose());
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(4.4, 1.4, 10).translate(0, 0.7, 0);
    parts.push(paint(hull, 0x31506e));
    const bow = new THREE.ConeGeometry(2.2, 2.6, 4).rotateX(Math.PI / 2).scale(1, 0.55, 1).translate(0, 0.7, 6.1);
    parts.push(paint(bow, 0x31506e));
    parts.push(paint(new THREE.BoxGeometry(4.8, 0.3, 10.4).translate(0, 1.55, 0), 0x6b4a2c));
    parts.push(paint(new THREE.BoxGeometry(4.5, 0.35, 10.1).translate(0, 1.1, 0), 0xb03028));
    parts.push(paint(new THREE.CylinderGeometry(0.1, 0.1, 5.4, 6).translate(0, 4.2, -1.5), 0x7a5a38));
    parts.push(paint(new THREE.BoxGeometry(2.6, 1.8, 0.08).translate(0, 4.1, -1.45), 0xe8e2d0));
    parts.push(paint(new THREE.BoxGeometry(1.2, 0.8, 1.2).translate(-1.1, 2.1, 2.2), 0x9a6b35));
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
      mesh.name = 'smuggle-boat';
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.boatGroup.add(mesh);
    }
    parts.forEach((g) => g.dispose());
    this.boatGroup.name = 'smuggle-boat-group';
    this.boatGroup.position.set(BOAT.x, 0, BOAT.z);
    this.group.add(this.boatGroup);
  }

  private layoutCrates() {
    for (let i = 0; i < 3; i++) {
      if (this.crateState[i] === 'stack') this.placeCrate(i, this.stackPos[i][0], 0.6, this.stackPos[i][1], i * 0.35);
      else if (this.crateState[i] === 'hidden') this.placeCrate(i, 0, -50, 0, 0);
    }
    if (this.crates.instanceMatrix) this.crates.instanceMatrix.needsUpdate = true;
  }

  private placeCrate(i: number, x: number, y: number, z: number, yaw: number) {
    this.e.set(0, yaw, 0); this.q.setFromEuler(this.e); this.s.set(1, 1, 1);
    this.m.compose(this.v.set(x, y, z), this.q, this.s);
    this.crates.setMatrixAt(i, this.m);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private distTo(x: number, z: number) {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  private async offerStart() {
    if (this.active || this.talking) return;
    const contact = this.runs % 2 === 0 ? 'vex' : 'brisk';
    this.talking = true;
    const name = contact === 'vex' ? 'Vex' : 'Brisk';
    const pick = await (this.game as any).dialogue?.play([
      { who: contact, text: `Gate's open at low water, runner. Three crates, one boat, no questions.` },
      { who: 'player', text: 'And if the patrols see me?', choice: [{ label: 'Haul them - big pay', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      { who: contact, text: 'Then you run. Cops cost you a crate and a star. Deliver all three in 150 seconds and it is yours.' },
    ], { at: { x: GATE.x, y: 0, z: GATE.z }, lookAt: { x: GATE.x, y: 1, z: GATE.z + 6 } });
    if (this.disposed || this.active) { this.talking = false; return; }
    if (pick === 'yes') this.start(contact);
    else { this.talking = false; this.game.hud.toast('NO DEAL', `${name} waves you off - the tide waits.`); }
  }

  private start(contact: string) {
    this.active = true; this.talking = false; this.runs++;
    this.timeLeft = RUN_T; this.delivered = 0; this.lost = 0; this.carrying = -1;
    this.catchCd = 0;
    this.crateState = ['stack', 'stack', 'stack'];
    this.layoutCrates();
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'tidal-gate-smuggle', text: `Smuggle 3 crates to the boat - ${contact} is waiting` });
    this.game.bus.emit('toast', { big: 'SMUGGLE RUN', small: `Haul 3 crates from the gate to the red boat - 150 seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(GATE.x, 1, GATE.z) });
  }

  private spawnCops() {
    this.clearCops();
    const defs: [number, number, number, number, number, boolean][] = [
      [236, 294, 712, 2.3, 0, false], [286, 238, 723, 2.0, 0, true],
    ];
    for (const [x0, x1, z, speed, , female] of defs) {
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(LOOKS[female ? 'officerF' : 'officer']);
      model.whenReady.then(() => model.play('walk', 0)).catch(() => {});
      const c: Cop = { model, x: x0, z, dir: x1 > x0 ? 1 : -1, x0, x1, speed, yaw: 0 };
      model.object.position.set(c.x, 0, z);
      this.group.add(model.object);
      this.cops.push(c);
    }
  }

  private clearCops() {
    for (const c of this.cops) this.group.remove(c.model.object);
    this.cops.length = 0;
  }

  private pickup() {
    const i = this.crateState.indexOf('stack');
    if (i < 0) return;
    this.crateState[i] = 'carried'; this.carrying = i;
    this.game.bus.emit('toast', { big: 'CRATE HAULED', small: 'Get to the boat - watch the patrols' });
  }

  private deliver() {
    if (this.carrying < 0) return;
    const i = this.carrying; this.carrying = -1;
    this.crateState[i] = 'hidden'; this.delivered++;
    this.placeCrate(i, 0, -50, 0, 0);
    this.game.bus.emit('toast', { big: `CRATE ON BOARD ${this.delivered}/3`, small: this.delivered < 3 ? 'Another crate waits at the gate' : 'All aboard - payout coming' });
    if (this.delivered >= 3) this.end(true, 'Clean run.');
  }

  private caught() {
    if (this.carrying < 0 || this.catchCd > 0) return;
    this.catchCd = 6;
    const i = this.carrying; this.carrying = -1;
    this.crateState[i] = 'hidden'; this.lost++;
    this.placeCrate(i, 0, -50, 0, 0);
    this.game.wanted.addHeat(100);
    this.game.bus.emit('crime', { kind: 'tidal-gate-spotted', heat: 100, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'SPOTTED!', small: 'A patrol caught you - one crate lost and a star hotter' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_008.ogg', { volume: 0.6, position: this.game.player.position.clone() });
    if (this.crateState.indexOf('stack') < 0 && this.carrying < 0 && this.delivered < 3) this.end(false, 'No crates left to run.');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.carrying = -1; this.catchCd = 0;
    this.crateState = this.crateState.map(() => 'hidden');
    this.layoutCrates();
    this.clearCops();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tidal-gate-smuggle' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'Tidal gate smuggle' });
      this.game.hud.toast('SMUGGLE COMPLETE', `+${PAY.big} dollars - ${why}`);
    } else {
      this.game.hud.toast('RUN LOST', why);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - GATE.x, cam.z - GATE.z) < NEAR;
    this.group.visible = near;
    if (!near) return;
    const ltPhase = ((this.game as any).lowTide?.debug?.() as { phase?: string } | undefined)?.phase;
    this.gateOpen = ltPhase === 'exposed' || ltPhase === 'drain';
    this.boatGroup.position.y = Math.sin(this.game.time * 0.9) * 0.14;
    this.boatGroup.rotation.z = Math.sin(this.game.time * 0.7) * 0.03;
    this.boatGroup.rotation.x = Math.cos(this.game.time * 0.6) * 0.02;
    this.gateRing?.set(GATE.x, 0.06, GATE.z - 6, this.active ? 2.4 + Math.sin(this.game.time * 4) * 0.3 : 2.4);
    this.boatRing?.setVisible(this.active);
    this.boatRing?.set(BOAT.x, 0.06, BOAT.z, this.active ? 3.2 + Math.sin(this.game.time * 4) * 0.4 : 3.2);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (onFoot && this.distTo(GATE.x, GATE.z - 6) < 6) {
        (this.game as any).interact?.offer({
          id: 'tidal-gate-contact', x: GATE.x, y: 1, z: GATE.z - 6, r: 6, priority: 4,
          label: `Meet ${this.runs % 2 === 0 ? 'Vex' : 'Brisk'} at the tidal gate`,
          act: () => { void this.offerStart(); },
        });
      }
      return;
    }

    // Live run only below this line.
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.timeLeft <= 0) { this.end(false, 'The tide turned - time up.'); return; }

    if (onFoot) {
      if (this.carrying < 0 && this.crateState.indexOf('stack') >= 0 && this.distTo(GATE.x, GATE.z - 3) < 7) {
        (this.game as any).interact?.offer({
          id: 'tidal-gate-pickup', x: GATE.x, y: 1, z: GATE.z - 3, r: 7, priority: 5,
          label: 'Haul a crate to the boat',
          act: () => this.pickup(),
        });
      }
      if (this.carrying >= 0 && this.distTo(BOAT.x, BOAT.z) < 7) {
        (this.game as any).interact?.offer({
          id: 'tidal-gate-deliver', x: BOAT.x, y: 1, z: BOAT.z, r: 7, priority: 5,
          label: 'Load crate onto the boat',
          act: () => this.deliver(),
        });
      }
    }

    if (this.carrying >= 0) {
      this.placeCrate(this.carrying, p.x, 1.25, p.z, p.x * 0.01);
    }

    let warn = false;
    for (const c of this.cops) {
      c.x += c.dir * c.speed * dt;
      if (c.x >= c.x1) { c.x = c.x1; c.dir = -1; }
      if (c.x <= c.x0) { c.x = c.x0; c.dir = 1; }
      c.yaw = c.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      c.model.object.position.set(c.x, 0, c.z);
      c.model.object.rotation.y = c.yaw;
      c.model.locomote(c.speed);
      c.model.update(dt);
      const d = Math.hypot(p.x - c.x, p.z - c.z);
      if (this.carrying >= 0) {
        if (d < CATCH_R) { this.caught(); if (!this.active) return; }
        else if (d < WARN_R) warn = true;
      }
    }
    const left = Math.ceil(this.timeLeft);
    this.setHud(this.carrying >= 0
      ? `SMUGGLE  ${this.delivered}/3 aboard - ${left}s  ${warn ? 'PATROL CLOSE!' : 'to the boat'}`
      : `SMUGGLE  ${this.delivered}/3 aboard - ${left}s  ${this.lost ? `lost ${this.lost} ` : ''}grab a crate`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.talking = false;
    this.clearCops();
    this.gateRing?.remove(); this.gateRing = null;
    this.boatRing?.remove(); this.boatRing = null;
    this.crates?.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).tidalGate;
  }
}
