/**
 * S2365 - Crate Swap Con. Flat country yard at (380, -735), ground y 4.4, open 09:00-18:00.
 * Two labelled crates, two buyers who pick by label. Swap the labels once and both
 * buyers take the wrong crate; a buyer who opens his crate (50%) raises heat and
 * the street remembers it (G8: the yard's notoriety persists between visits).
 * Pay PAY.petty to enter, 4 minutes: hold at a crate to swap, hold at a buyer to sell.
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

const CX = 380, CZ = -735, GY = 4.4, NEAR = 300, RUN_S = 240;
const GATE_X = 380, GATE_Z = -730, YARD_X0 = 372, YARD_X1 = 388, YARD_Z0 = -742, YARD_Z1 = -730;
const CRATES = [
  { x: 372, z: -738, want: 0, label: 'GOLDEN APPLES', color: 0xff9a2a },
  { x: 388, z: -738, want: 1, label: 'RARE TEA', color: 0x2fd8c8 },
];
const BUYERS = [
  { x: 372, z: -734.5, name: 'Marta', want: 0 },
  { x: 388, z: -734.5, name: 'Eddie', want: 1 },
];
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class CrateSwapCon implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private peds: CharacterModel[] = [];
  private plates: THREE.Mesh[] = [];
  private plateTex: THREE.CanvasTexture[] = [];
  private rings: InstHandle[] = [];
  private stigma!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private labels = [0, 1]; // labels[i] = label index currently on crate i
  private swapped = false;
  private sold = [false, false];
  private opened = [false, false];
  private soldCrate = [-1, -1]; // buyer -> crate he took
  private exposedCount = 0;
  private cleanCount = 0;

  constructor(private game: Game) {
    (game as any).crateSwapCon = this;
    this.group.name = 'crate-swap-con';
    game.gfx.scene.add(this.group);
    this.loadHistory();
    this.build();
    this.spawnPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  private loadHistory() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-crate-swap') ?? '{}') as { exposed?: number; clean?: number };
      this.exposedCount = Math.max(0, Number(s.exposed) || 0);
      this.cleanCount = Math.max(0, Number(s.clean) || 0);
    } catch { /* first run */ }
  }
  private saveHistory() {
    try { localStorage.setItem('havocbay-crate-swap', JSON.stringify({ exposed: this.exposedCount, clean: this.cleanCount })); } catch { /* private mode */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Trodden yard 16 x 12 m: uneven overlapping patches, darker than the grass, no straight edge.
    part(parts, new THREE.BoxGeometry(16, 0.08, 12), 0x6f6b4f, CX, GY + 0.04, -736);
    part(parts, new THREE.BoxGeometry(9, 0.08, 5), 0x77724f, 375, GY + 0.05, -740);
    part(parts, new THREE.BoxGeometry(7, 0.08, 4.5), 0x67644a, 386, GY + 0.05, -733);
    part(parts, new THREE.BoxGeometry(5, 0.08, 3.5), 0x75714e, 378, GY + 0.05, -731);
    // Weathered-wood fence round the yard, gate posts on the south edge.
    for (let x = YARD_X0; x <= YARD_X1; x += 4) {
      part(parts, new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x7a5f42, x, GY + 0.55, YARD_Z0);
      if (x !== GATE_X - 4 && x !== GATE_X + 4) part(parts, new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x7a5f42, x, GY + 0.55, YARD_Z1);
    }
    for (let z = YARD_Z0 + 4; z <= YARD_Z1 - 4; z += 4) {
      part(parts, new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x7a5f42, YARD_X0, GY + 0.55, z);
      part(parts, new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x7a5f42, YARD_X1, GY + 0.55, z);
    }
    part(parts, new THREE.BoxGeometry(16, 0.16, 0.16), 0x8a6f4e, CX, GY + 0.95, YARD_Z0);
    part(parts, new THREE.BoxGeometry(16, 0.16, 0.16), 0x8a6f4e, CX, GY + 0.45, YARD_Z0);
    part(parts, new THREE.BoxGeometry(4, 0.16, 0.16), 0x8a6f4e, 374, GY + 0.95, YARD_Z1);
    part(parts, new THREE.BoxGeometry(4, 0.16, 0.16), 0x8a6f4e, 386, GY + 0.95, YARD_Z1);
    part(parts, new THREE.BoxGeometry(0.16, 0.16, 12), 0x8a6f4e, YARD_X0, GY + 0.95, -736);
    part(parts, new THREE.BoxGeometry(0.16, 0.16, 12), 0x8a6f4e, YARD_X1, GY + 0.95, -736);
    part(parts, new THREE.BoxGeometry(0.6, 3.4, 0.6), 0x5a3d24, GATE_X - 4, GY + 1.7, GATE_Z);
    part(parts, new THREE.BoxGeometry(0.6, 3.4, 0.6), 0x5a3d24, GATE_X + 4, GY + 1.7, GATE_Z);
    part(parts, new THREE.BoxGeometry(9.4, 0.35, 0.35), 0x3f6b3a, GATE_X, GY + 3.4, GATE_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    props.add(this.group, 'stall', { x: 372, y: GY, z: -729, rotY: Math.PI, text: 'GOLDEN APPLES', color: 0xff9a2a });
    props.add(this.group, 'stall', { x: 388, y: GY, z: -729, rotY: Math.PI, text: 'RARE TEA', color: 0x2fd8c8 });
    props.add(this.group, 'sign', { x: GATE_X, y: GY, z: GATE_Z + 1.8, rotY: Math.PI, text: 'CRATE YARD', color: 0x9a8a6a });
    props.add(this.group, 'lamp', { x: 370, y: GY, z: -728 });
    props.add(this.group, 'lamp', { x: 390, y: GY, z: -728 });
    props.add(this.group, 'crates', { x: 374, y: GY, z: -740, rotY: 0.35 });
    props.add(this.group, 'pallets', { x: 386, y: GY, z: -740, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: 373, y: GY, z: -732, rotY: 0.2 });
    for (let i = 0; i < 2; i++) {
      const c = CRATES[i];
      const cp: THREE.BufferGeometry[] = [];
      part(cp, new THREE.BoxGeometry(1.5, 1.05, 1.5), 0xa9763e, c.x, GY + 0.52, c.z);
      part(cp, new THREE.BoxGeometry(1.6, 0.12, 1.6), 0x7a5427, c.x, GY + 1.1, c.z);
      part(cp, new THREE.BoxGeometry(1.56, 0.1, 0.14), 0x5a3d1f, c.x, GY + 0.52, c.z - 0.72);
      part(cp, new THREE.BoxGeometry(1.56, 0.1, 0.14), 0x5a3d1f, c.x, GY + 0.52, c.z + 0.72);
      const cgeo = mergeGeometries(cp, false);
      cp.forEach((g) => g.dispose());
      if (cgeo) {
        this.myGeos.push(cgeo);
        const cm = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.85 }));
        cm.castShadow = false; cm.receiveShadow = true; cm.matrixAutoUpdate = false; cm.updateMatrix();
        cm.name = `crate-${i}`;
        cm.visible = false; // run only: the two game crates appear when a run starts
        this.group.add(cm);
      }
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.5), mats.basic({ color: 0xffffff }));
      plate.position.set(c.x, GY + 0.55, c.z - 0.79);
      plate.rotation.y = Math.PI;
      this.group.add(plate);
      this.plates.push(plate);
      this.setPlate(i, CRATES[this.labels[i]].label, CRATES[this.labels[i]].color);
      this.rings.push(inst.add('ring', { x: c.x, y: GY + 0.16, z: c.z, scale: 1.6, color: CRATES[i].color, owner: this.group, visible: false }));
    }
    this.stigma = inst.add('orb', { x: GATE_X, y: GY + 3.9, z: GATE_Z, scale: 0.45, color: 0x888888, owner: this.group });
    this.applyHistory();
  }

  private setPlate(i: number, text: string, color: number) {
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 96;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#fbf3df'; c.fillRect(0, 0, 256, 96);
    c.strokeStyle = '#' + color.toString(16).padStart(6, '0'); c.lineWidth = 8; c.strokeRect(4, 4, 248, 88);
    c.fillStyle = '#' + color.toString(16).padStart(6, '0');
    c.font = '700 30px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, 128, 50);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.plateTex[i]?.dispose();
    this.plateTex[i] = tex;
    const plate = this.plates[i];
    const old = plate.material as THREE.Material;
    plate.material = new THREE.MeshBasicMaterial({ map: tex });
    if (plate.userData.ownMat) old.dispose();
    plate.userData.ownMat = true;
    if (!plate.userData.geoTracked) { this.myGeos.push(plate.geometry); plate.userData.geoTracked = true; }
  }

  private applyHistory() {
    if (!this.stigma) return;
    this.stigma.setVisible(this.exposedCount + this.cleanCount > 0);
    if (this.exposedCount > 0) this.stigma.setColor(0xff4433);
    else if (this.cleanCount > 0) this.stigma.setColor(0x3cdc5a);
  }

  private spawnPeds() {
    const spots = [
      { x: BUYERS[0].x, z: BUYERS[0].z, ry: Math.PI },
      { x: BUYERS[1].x, z: BUYERS[1].z, ry: Math.PI },
      { x: 376, z: -731, ry: 0.5 },
      { x: 384, z: -731, ry: -0.4 },
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(spots[i].x, GY, spots[i].z);
      m.object.rotation.y = spots[i].ry;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: _v.set(CX, GY + 1, CZ) }); } catch { /* optional */ }
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'crate yard entry')) this.game.hud.toast('NO CASH FOR ENTRY', `Entry is ${PAY.petty} dollars - starting anyway`);
    this.active = true; this.timeLeft = RUN_S;
    this.labels = [0, 1]; this.swapped = false;
    this.sold = [false, false]; this.opened = [false, false]; this.soldCrate = [-1, -1];
    for (let i = 0; i < 2; i++) {
      this.setPlate(i, CRATES[this.labels[i]].label, CRATES[this.labels[i]].color);
      const cm = this.group.getObjectByName(`crate-${i}`);
      if (cm) cm.visible = true;
      this.rings[i].setVisible(true);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'crate-swap-con', text: 'Swap a crate label, then sell both crates' });
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.game.hud.toast('CRATE YARD', 'Swap a label, then sell to both buyers');
  }

  stop() { if (this.active) this.endRun(false, 'Con called off'); }

  private swapLabel() {
    if (!this.active || this.swapped) return;
    this.labels = [1, 0];
    this.swapped = true;
    for (let i = 0; i < 2; i++) this.setPlate(i, CRATES[this.labels[i]].label, CRATES[this.labels[i]].color);
    this.rings.forEach((r) => r.setColor(0xff5533));
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.45);
    this.game.hud.toast('LABELS SWAPPED', 'Both buyers will take the wrong crate');
  }

  private swapBack() {
    if (!this.active || !this.swapped) return;
    if (!charge(this.game, PAY.petty, 'crate swap back')) this.game.hud.toast('SWAP BACK', 'Too broke - labels stay swapped');
    this.labels = [0, 1]; this.swapped = false;
    for (let i = 0; i < 2; i++) {
      this.setPlate(i, CRATES[this.labels[i]].label, CRATES[this.labels[i]].color);
      this.rings[i].setColor(CRATES[i].color);
    }
    this.endRun(false, 'Labels swapped back - con ended');
  }

  private sellBuyer(bi: number) {
    if (!this.active || this.sold[bi]) return;
    const buyer = BUYERS[bi];
    let crate = -1;
    for (let i = 0; i < 2; i++) if (this.labels[i] === buyer.want) crate = i;
    if (crate < 0) return;
    this.sold[bi] = true; this.soldCrate[bi] = crate;
    const wrong = CRATES[crate].want !== buyer.want;
    const cm = this.group.getObjectByName(`crate-${crate}`);
    if (cm) cm.visible = false;
    this.rings[crate].setVisible(false);
    if (!wrong) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate sale - right crate' });
      this.game.hud.toast(`${buyer.name.toUpperCase()} PAID`, `Right crate - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else if (Math.random() < 0.5) {
      this.opened[bi] = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate sale - wrong crate' });
      this.game.wanted.addHeat(25);
      this.game.bus.emit('crime', { kind: 'crate-swap-exposed', heat: 25, position: _v.set(buyer.x, GY + 1, buyer.z) });
      this.game.hud.toast(`${buyer.name.toUpperCase()} OPENED IT!`, `Wrong crate - +${PAY.petty} dollars, street knows`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate sale - wrong crate, unopened' });
      this.game.hud.toast(`${buyer.name.toUpperCase()} PAID`, `Wrong crate, unopened - +${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.4);
    }
    if (this.sold[0] && this.sold[1]) {
      const exposed = this.opened[0] || this.opened[1];
      if (exposed) this.exposedCount++; else this.cleanCount++;
      this.saveHistory(); this.applyHistory();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'crate swap - both sold' });
      this.endRun(true, exposed ? `Both sold - +${PAY.score} dollars, but the street saw` : `Both sold clean - +${PAY.score} dollars`);
    }
  }

  private endRun(win: boolean, why: string) {
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'crate-swap-con' });
    this.game.hud.toast(win ? 'CON COMPLETE' : 'CON OVER', why);
    if (win) this.sound('/assets/audio/kenney-interface-sounds/success_002.ogg');
    this.active = false; this.timeLeft = 0;
    this.labels = [0, 1]; this.swapped = false;
    for (let i = 0; i < 2; i++) {
      this.setPlate(i, CRATES[this.labels[i]].label, CRATES[this.labels[i]].color);
      this.rings[i].setColor(CRATES[i].color);
      const cm = this.group.getObjectByName(`crate-${i}`);
      if (cm) cm.visible = false;
      this.rings[i].setVisible(false);
    }
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.endRun(false, 'Time up - the buyers walked off'); return; }
      const soldN = (this.sold[0] ? 1 : 0) + (this.sold[1] ? 1 : 0);
      this.setHud(`CRATE CON ${soldN}/2 sold - ${Math.ceil(this.timeLeft)}s - ${this.swapped ? 'labels swapped' : 'swap a crate label'}`);
      if (onFoot) {
        for (let i = 0; i < 2; i++) {
          const c = CRATES[i];
          if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
            if (!this.swapped) (this.game as any).interact?.offer({
              id: `crate-swap-${i}`, x: c.x, y: GY + 1, z: c.z, r: 3.5, priority: 4, hold: 1.5,
              label: `Swap label on ${CRATES[this.labels[i]].label} crate`, act: () => this.swapLabel(),
            });
            else (this.game as any).interact?.offer({
              id: `crate-back-${i}`, x: c.x, y: GY + 1, z: c.z, r: 3.5, priority: 4, hold: 1.0,
              label: `Swap back - ${PAY.petty} dollars, ends the con`, act: () => this.swapBack(),
            });
          }
          const b = BUYERS[i];
          if (!this.sold[i] && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 12.25) {
            (this.game as any).interact?.offer({
              id: `crate-sell-${i}`, x: b.x, y: GY + 1, z: b.z, r: 3.5, priority: 5, hold: 1.0,
              label: `Sell ${CRATES[BUYERS[i].want].label} crate to ${b.name}`, act: () => this.sellBuyer(i),
            });
          }
        }
      }
    } else if (onFoot && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 36) {
      if (this.open()) {
        (this.game as any).interact?.offer({
          id: 'crate-yard-enter', x: GATE_X, y: GY + 1, z: GATE_Z, r: 6, priority: 4,
          label: `Crate Swap Con - ${PAY.petty} dollars entry`, act: () => this.start(),
        });
        this.setHud('CRATE YARD - swap a label, sell both crates');
      } else {
        (this.game as any).interact?.offer({
          id: 'crate-yard-closed', x: GATE_X, y: GY + 1, z: GATE_Z, r: 6, priority: 3,
          label: 'Crate yard opens 09:00', act: () => this.game.hud.toast('CRATE YARD CLOSED', 'Opens 09:00, closes 18:00'),
        });
        this.setHud('');
      }
    } else this.setHud('');
    if (near && dx * dx + dz * dz < 120 * 120) {
      for (const m of this.peds) {
        try { m.update(dt); } catch { /* clip optional */ }
      }
    }
    if (!this.active) this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, swapped: this.swapped,
      sold: `${(this.sold[0] ? 1 : 0) + (this.sold[1] ? 1 : 0)}/2`,
      opened: this.opened, timeLeft: Math.round(this.timeLeft), open: this.open(),
      exposedCount: this.exposedCount, cleanCount: this.cleanCount,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const r of this.rings) r.remove();
    this.stigma?.remove();
    for (const t of this.plateTex) t?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crateSwapCon;
  }
}
