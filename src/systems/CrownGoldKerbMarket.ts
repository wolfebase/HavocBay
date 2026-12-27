import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -12, CZ = 148;
const NEAR = 300;
const GOAL = 6;
const RUN_S = 150;
const KEY = 'havocbay-crown-gold-stall';

type StallKey = 'gold' | 'green' | 'stone';
const STALLS: Record<StallKey, { name: string; color: number; css: string; z: number; crowd: number; blurb: string }> = {
  gold: { name: 'GOLD', color: 0xffc21f, css: '#ffc21f', z: CZ - 3.4, crowd: 6, blurb: 'rich, +10 heat' },
  green: { name: 'GREEN', color: 0x3cdc5a, css: '#3cdc5a', z: CZ, crowd: 4, blurb: 'steady, no heat' },
  stone: { name: 'STONE', color: 0xb8b2a6, css: '#b8b2a6', z: CZ + 3.4, crowd: 3, blurb: 'cheap, clears 25 heat' },
};
const ORDER: StallKey[] = ['gold', 'green', 'stone'];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CrownGoldKerbMarket implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private active = false;
  private stall: StallKey = 'gold';
  private trades = 0;
  private wrongs = 0;
  private left = 0;
  private phase = 0;
  private peds: CharacterModel[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private stallLamps: THREE.Mesh[] = [];
  private stallGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.SphereGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc21f', size: 8 };

  constructor(private game: Game) {
    (game as any).crownGoldKerbMarket = this;
    this.group.name = 'crown-gold-kerb-market';
    this.group.add(this.liveGroup);
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.loadStall();
    this.lampMat = mats.unique({ color: 0x332200, emissive: STALLS[this.stall].color, emissiveIntensity: 0.6 });
    this.buildFront();
    this.buildPeds();
    props.add(this.group, 'neon', { x: CX + 1.9, y: 2.7, z: CZ, rotY: Math.PI / 2, text: 'MARKET', color: 0xffc21f });
    props.add(this.liveGroup, 'lamp', { x: CX + 1.6, z: CZ + 5.4 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 1.8, z: CZ - 5.6, rotY: Math.PI / 2, color: 0xffc21f });
    props.add(this.liveGroup, 'cones', { x: CX + 1.4, z: CZ - 5.2, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'barrier', { x: CX + 1.4, z: CZ + 4.8, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: STALLS[this.stall].color, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.applyStall(false);
  }

  private part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Stone market front behind the stalls, facing east (+x).
    parts.push(this.part(0.6, 3.4, 11, CX - 1.9, 1.7, CZ, 0x8d887e));
    parts.push(this.part(0.7, 0.7, 11.2, CX - 1.9, 0.35, CZ, 0x6f6a60));
    parts.push(this.part(0.7, 0.25, 11.2, CX - 1.9, 3.25, CZ, 0xd8a020));
    parts.push(this.part(0.3, 0.3, 11, CX - 1.55, 2.7, CZ, 0x57534b));
    for (let i = 0; i < 4; i++) parts.push(this.part(0.25, 3.2, 0.25, CX - 1.55, 1.6, CZ - 4.5 + i * 3, 0x4d4a44));
    // Three stall fronts on one merged mesh: counter, posts, roof, goods.
    const goods = [0x9fb4c0, 0x7a9a4a, 0xc95a2a, 0xffc21f, 0x3cdc5a, 0xb8b2a6, 0xd86a2a, 0x5a8fd8];
    ORDER.forEach((key, si) => {
      const z = STALLS[key].z;
      const accent = STALLS[key].color;
      parts.push(this.part(1.3, 1.05, 2.8, CX - 0.7, 0.52, z, 0x6b4a26));
      parts.push(this.part(1.45, 0.12, 3.0, CX - 0.7, 1.12, z, accent));
      parts.push(this.part(0.14, 1.9, 0.14, CX - 1.25, 0.95, z - 1.35, 0x8a6a3a));
      parts.push(this.part(0.14, 1.9, 0.14, CX - 1.25, 0.95, z + 1.35, 0x8a6a3a));
      parts.push(this.part(0.14, 1.9, 0.14, CX - 0.15, 0.95, z - 1.35, 0x8a6a3a));
      parts.push(this.part(0.14, 1.9, 0.14, CX - 0.15, 0.95, z + 1.35, 0x8a6a3a));
      parts.push(this.part(1.6, 0.12, 3.2, CX - 0.7, 2.05, z, 0x3a3f46));
      parts.push(this.part(1.7, 0.1, 3.4, CX - 0.7, 2.2, z, accent));
      parts.push(this.part(0.5, 0.35, 0.5, CX - 0.7, 1.3, z - 0.8, goods[si * 2]));
      parts.push(this.part(0.5, 0.35, 0.5, CX - 0.7, 1.3, z + 0.8, goods[si * 2 + 1]));
      parts.push(this.part(0.3, 0.3, 0.3, CX - 0.7, 1.3, z, 0x222222));
    });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.stallGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
    this.lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const frontLamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    frontLamp.position.set(CX - 1.55, 3.0, CZ);
    this.group.add(frontLamp);
    for (const key of ORDER) {
      const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
      lamp.position.set(CX - 0.7, 2.5, STALLS[key].z);
      this.liveGroup.add(lamp);
      this.stallLamps.push(lamp);
    }
  }

  private buildPeds() {
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.peds.push(m);
    }
  }

  private loadStall() {
    try {
      const s = localStorage.getItem(KEY);
      if (s === 'gold' || s === 'green' || s === 'stone') this.stall = s;
    } catch { /* first run */ }
  }

  private applyStall(save: boolean) {
    const s = STALLS[this.stall];
    this.lampMat.emissive.setHex(s.color);
    this.ring.setColor(s.color);
    this.blip.color = s.css;
    if (save) { try { localStorage.setItem(KEY, this.stall); } catch { /* private mode */ } }
    for (let i = 0; i < ORDER.length; i++) {
      const lamp = this.stallLamps[i];
      if (lamp) { const sc = ORDER[i] === this.stall ? 1.5 : 0.85; lamp.scale.setScalar(sc); }
    }
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i];
      m.object.visible = i < s.crowd;
      m.object.position.set(CX + 1.7, 0, s.z - 2.4 + i * 1.6);
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-6.5, 0.9, CZ + 2), 0, STALLS[this.stall].color);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private beginRun() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.trades = 0;
    this.wrongs = 0;
    this.left = RUN_S;
    this.liveGroup.visible = true;
    this.applyStall(false);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-gold-kerb-market', text: `Trade at the ${STALLS[this.stall].name} stall` });
    this.game.hud.toast(`${STALLS[this.stall].name} STALL OPEN`, `6 trades - ${STALLS[this.stall].blurb}`);
  }

  start() { this.beginRun(); }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'crown-gold-kerb-market' });
  }

  busy(): boolean { return this.active; }

  private async choose() {
    if (this.active || this.disposed) return;
    const play = (this.game as any).dialogue?.play as ((lines: unknown[]) => Promise<string | null>) | undefined;
    let pick: string | null = null;
    if (play) {
      try {
        pick = await play([
          { who: 'Vendor', text: 'Three stalls, three markets. Pick once - the prices, the crowd and the heat follow your stall for the whole run.' },
          { who: 'player', text: 'Which stall?', choice: [
            { label: `Gold - rich, +10 heat`, value: 'gold' },
            { label: `Green - steady`, value: 'green' },
            { label: `Stone - cheap, clears 25 heat`, value: 'stone' },
            { label: 'Not now', value: 'no' },
          ] },
        ]);
      } catch { pick = null; }
    }
    if (this.disposed) return;
    if (pick === null) { this.beginRun(); return; }
    if (pick !== 'gold' && pick !== 'green' && pick !== 'stone') return;
    if (!charge(this.game, PAY.petty, 'kerb market')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for the market`);
      return;
    }
    this.stall = pick;
    this.applyStall(true);
    try {
      if (this.stall === 'gold') this.game.wanted.addHeat(10);
      else if (this.stall === 'stone' && this.game.wanted.heat > 0) {
        this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
        try { this.game.wanted.addHeat(0); } catch { /* refresh only */ }
      }
    } catch { /* wanted optional */ }
    this.beginRun();
  }

  private trade(key: StallKey) {
    if (!this.active || this.disposed) return;
    if (key !== this.stall) {
      this.wrongs++;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('WRONG STALL', `${STALLS[key].name} is not your stall - 10 seconds off`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    this.trades++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.trades >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb market trades' });
      this.game.hud.toast('MARKET BANKED', `${PAY.job} dollars - 6 clean ${STALLS[this.stall].name} trades`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-gold-kerb-market' });
      this.stop();
      return;
    }
    this.game.hud.toast('TRADE DONE', `${this.trades}/${GOAL} at the ${STALLS[this.stall].name} stall`);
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
    if (!near) {
      if (this.active) {
        this.left -= d;
        if (this.left <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'crown-gold-kerb-market' }); this.stop(); }
      }
      return;
    }
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'crown-gold-kerb-market' });
        this.stop();
        return;
      }
      this.phase += d * 4;
      const glow = 1.1 + Math.sin(this.phase) * 0.7;
      if (Math.abs(this.lampMat.emissiveIntensity - glow) > 0.05) this.lampMat.emissiveIntensity = glow;
      this.game.frameBlips.push(this.blip);
      if (dx * dx + dz * dz < 120 * 120) {
        for (let i = 0; i < this.peds.length; i++) {
          const m = this.peds[i];
          if (!m.object.visible) continue;
          m.locomote(0);
          m.update(d);
        }
      }
    } else if (Math.abs(this.lampMat.emissiveIntensity - (0.6 + Math.sin(this.game.time * 2) * 0.25)) > 0.05) {
      this.lampMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 2) * 0.25;
    }
    const p = this.game.player;
    const nearFront = !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49;
    if (!this.active) {
      if (nearFront) {
        (this.game as any).interact?.offer({
          id: 'crown-gold-kerb-market', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Open the kerb market - ${PAY.petty} dollars - pick a stall`,
          act: () => { void this.choose(); },
        });
        this.setHud(`Pick a stall - ${PAY.petty} dollars`);
      } else this.setHud('');
      return;
    }
    if (nearFront) {
      for (const key of ORDER) {
        const z = STALLS[key].z;
        if ((p.position.x - CX) ** 2 + (p.position.z - z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `crown-gold-${key}`, x: CX, y: 1, z, r: 3.5, priority: 3,
            label: key === this.stall ? `Trade at the ${STALLS[key].name} stall ${this.trades}/${GOAL}` : `Trade at the ${STALLS[key].name} stall`,
            act: () => this.trade(key),
          });
        }
      }
      this.setHud(`${STALLS[this.stall].name} stall - ${this.trades}/${GOAL} - ${Math.ceil(this.left)}s`);
    } else {
      this.setHud(`${STALLS[this.stall].name} stall - ${this.trades}/${GOAL} - ${Math.ceil(this.left)}s`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stall: this.stall, trades: this.trades, wrongs: this.wrongs, left: Math.max(0, Math.ceil(this.left)), car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.stallGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).crownGoldKerbMarket;
  }
}
