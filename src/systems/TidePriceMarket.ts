import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo, pay } from '../core/Wallet';

const CX = -1500, CZ = -1460;
const GROUND = 5.1;
const NEAR = 300;
const PERIOD = 150; // seconds for one full tide cycle (low -> high -> low)
const SESSION = 300; // 5 minutes
const GOODS = [
  { name: 'Sea Kelp', base: 28, color: 0x3fae5a },
  { name: 'Salt Crystals', base: 42, color: 0x9fd8e8 },
  { name: 'Pearl Oysters', base: 58, color: 0xe8d8ff },
  { name: 'Tide Amber', base: 78, color: 0xffa63f },
] as const;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class TidePriceMarket implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  private crates: InstBatch | null = null;
  private gaugeRing: InstHandle | null = null;
  private selRing: InstHandle | null = null;
  private gaugeBall: THREE.Mesh | null = null;
  private gaugeMat = mats.unique({ color: 0x35e0ff, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private traders: CharacterModel[] = [];
  private geos: THREE.BufferGeometry[] = [];

  private running = false;
  private left = 0;
  private sel = 0;
  private selCd = 0;
  private holdings: number[] = [-1, -1, -1, -1]; // cost paid per crate slot, -1 = not held
  private sales = 0;
  private profitable = 0;
  private losses = 0;
  private banked = 0;
  private lastTideBucket = -1;
  private lastSel = -1;

  constructor(private game: Game) {
    (game as any).tidePriceMarket = this;
    this.group.name = 'tide-price-market';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    const h = this.game.city.heightAt(x, z);
    return Number.isFinite(h) ? h : GROUND;
  }

  private build() {
    const stallX = CX - 15, stallZ = CZ;
    props.add(this.group, 'stall', { x: stallX, y: this.ground(stallX, stallZ), z: stallZ, rotY: Math.PI / 2, text: 'TIDE PRICES\nBUY LOW SELL HIGH', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: stallX + 1, y: this.ground(stallX, stallZ) + 3.6, z: stallZ, rotY: Math.PI / 2, text: 'TIDE MARKET', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 13, y: this.ground(CX - 13, CZ + 6), z: CZ + 6, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 12, y: this.ground(CX - 12, CZ - 7), z: CZ - 7, rotY: 0.6, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 10, y: this.ground(CX - 10, CZ + 8), z: CZ + 8, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 1, y: this.ground(CX + 1, CZ + 8), z: CZ + 8, rotY: -0.3, color: 0x2f8f5b });

    // 4 goods crates, one inst batch.
    if (!inst.hasKind('tide-crate')) {
      const geo = chamferBox(1.3, 1.0, 1.3);
      inst.defineKind('tide-crate', geo, mats.std({ color: 0xffffff, roughness: 0.85 }));
      this.geos.push(geo);
    }
    this.crates = inst.batch('tide-crate', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < 4; i++) {
      const x = CX - 7, z = CZ - 6 + i * 4;
      _m.makeRotationY(0.12 * i - 0.15);
      _m.setPosition(x, this.ground(x, z) + 0.5, z);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.setHex(GOODS[i].color));
    }

    // Tide gauge: ring on the ground + pole with a floating ball (y = tide height).
    this.gaugeRing = inst.add('ring', { x: CX + 2, y: this.ground(CX + 2, CZ) + 0.06, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 4.2, 8);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x8899aa, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX + 2, this.ground(CX + 2, CZ) + 2.1, CZ);
    pole.castShadow = false;
    this.group.add(pole); this.geos.push(poleGeo);
    const ballGeo = new THREE.SphereGeometry(0.42, 14, 10);
    this.gaugeBall = new THREE.Mesh(ballGeo, this.gaugeMat);
    this.gaugeBall.position.set(CX + 2, this.ground(CX + 2, CZ) + 0.6, CZ);
    this.group.add(this.gaugeBall); this.geos.push(ballGeo);

    this.selRing = inst.add('ringThin', { x: CX - 7, y: this.ground(CX - 7, CZ - 6) + 0.08, z: CZ - 6, scale: 1.6, color: 0xffd23f, owner: this.group });

    // 4 traders behind the stall / crates.
    const spots: [number, number, number][] = [
      [stallX + 1.6, stallZ - 2.2, Math.PI / 2], [stallX + 1.6, stallZ + 2.2, Math.PI / 2],
      [CX - 8.4, CZ - 4, Math.PI / 2], [CX - 8.4, CZ + 4, Math.PI / 2],
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'beach' : 'worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.traders.push(m);
    }
  }

  tide(): number { return 0.5 + 0.5 * Math.sin((this.game.time / PERIOD) * Math.PI * 2); }
  price(i: number): number { return Math.max(8, Math.round(GOODS[i].base * (0.55 + 0.85 * this.tide()))); }
  open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'tide market entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`); return; }
    this.running = true; this.left = SESSION; this.sel = 0; this.selCd = 0;
    this.holdings = [-1, -1, -1, -1]; this.sales = 0; this.profitable = 0; this.losses = 0; this.banked = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-price-market', text: 'Buy low at low tide, sell high' });
    this.game.hud.toast('TIDE MARKET', `Buy low, sell high - ${SESSION / 60} minutes`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private stop(complete: boolean) {
    if (!this.running) return;
    this.running = false;
    for (let i = 0; i < 4; i++) if (this.holdings[i] >= 0) this.holdings[i] = -1;
    this.game.bus.emit('mission', { kind: complete ? 'pass' : 'abandon', id: 'tide-price-market' });
    this.setHud('');
    if (this.crates) for (let i = 0; i < 4; i++) this.crates.setColorAt(i, _c.setHex(GOODS[i].color));
  }

  private trade(i: number) {
    if (!this.running) return;
    const p = this.price(i);
    if (this.holdings[i] < 0) {
      if (!charge(this.game, p, `buy ${GOODS[i].name}`)) { this.game.hud.toast('NOT ENOUGH CASH', `${p} dollars needed for ${GOODS[i].name}`); return; }
      this.holdings[i] = p;
      this.game.hud.toast(`BOUGHT ${GOODS[i].name.toUpperCase()}`, `${p} dollars - wait for the tide to rise`);
      this.snd('/assets/audio/kenney-interface-sounds/click_002.ogg');
    } else {
      const cost = this.holdings[i];
      this.holdings[i] = -1; this.sales++;
      if (p > cost) {
        const diff = p - cost;
        this.profitable++; this.banked += diff;
        pay(this.game, diff, 'tide market sale');
        this.game.hud.toast(`SOLD ${GOODS[i].name.toUpperCase()}`, `+${diff} dollars profit (${p} vs ${cost})`);
        this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      } else if (p < cost) {
        this.losses++;
        takeUpTo(this.game, PAY.petty, 'tide market loss');
        this.game.hud.toast(`SOLD ${GOODS[i].name.toUpperCase()}`, `Below cost! -${PAY.petty} dollars, tide keeps moving`);
        this.snd('/assets/audio/kenney-interface-sounds/back_001.ogg');
      } else {
        this.game.hud.toast(`SOLD ${GOODS[i].name.toUpperCase()}`, 'Break even - no loss, no gain');
      }
      if (this.crates) this.crates.setColorAt(i, _c.setHex(GOODS[i].color));
      if (this.sales >= 4) {
        if (this.losses === 0 && this.profitable === 4) {
          pay(this.game, PAY.job, 'tide market: 4 profitable sales');
          pay(this.game, PAY.score, 'tide market: 4 sales, no losses');
          this.game.hud.toast('FLAWLESS TIDE TRADING', `+${PAY.job + PAY.score} dollars bonus`);
        } else if (this.profitable >= 2) {
          this.game.hud.toast('TIDE SHIFT OVER', `${this.profitable} profitable of ${this.sales} sales`);
        }
        this.stop(true);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // Tide gauge (only when the bucket changes: no per-frame churn).
    const t = this.tide();
    const bucket = Math.round(t * 20);
    if (bucket !== this.lastTideBucket) {
      this.lastTideBucket = bucket;
      if (this.gaugeBall) this.gaugeBall.position.y = this.ground(CX + 2, CZ) + 0.6 + t * 3;
      if (this.gaugeRing) this.gaugeRing.setColor(t > 0.66 ? 0x3fae5a : t > 0.33 ? 0xffd23f : 0x35e0ff);
      this.gaugeMat.emissiveIntensity = 0.8 + t * 0.8;
    }
    if (this.open() && !this.game.dead) this.game.frameBlips.push(this.blip);
    if (cam.x - CX < 120 && cam.x - CX > -120 && cam.z - CZ < 120 && cam.z - CZ > -120) {
      for (const m of this.traders) m.update(d);
    }

    if (!this.running) {
      const p = this.game.player.position;
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - (CX - 15)) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'tide-market-start', x: CX - 15, y: 1, z: CZ, r: 7, priority: 3,
          label: `Tide Market - buy low, sell high - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
        this.setHud(`TIDE MARKET 08:00-19:00 - tide ${Math.round(t * 100)}% - ${GOODS[0].name} ${this.price(0)} dollars`);
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.game.hud.toast('TIDE SHIFT OVER', `${this.profitable} profitable, ${this.losses} losses`); this.stop(true); return; }

    // A/D picks a crate (axis also carries the phone stick).
    this.selCd -= d;
    const ax = this.game.player.vehicle ? 0 : this.game.input.axis('KeyA', 'KeyD');
    if (this.selCd <= 0 && ax !== 0) {
      this.selCd = 0.18;
      this.sel = ax > 0 ? (this.sel + 1) % 4 : (this.sel + 3) % 4;
    }
    if (this.sel !== this.lastSel) {
      this.lastSel = this.sel;
      if (this.selRing) this.selRing.set(CX - 7, this.ground(CX - 7, CZ - 6 + this.sel * 4) + 0.08, CZ - 6 + this.sel * 4, 1.6);
      if (this.crates) {
        for (let i = 0; i < 4; i++) this.crates.setColorAt(i, _c.setHex(i === this.sel ? 0xffffff : GOODS[i].color));
      }
    }

    // Hold-E offer for the selected crate, plus a hold-E offer at every crate for phones.
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 256) {
      const i = this.sel, held = this.holdings[i] >= 0;
      (this.game as any).interact?.offer({
        id: 'tide-market-trade', x: CX - 7, y: 1, z: CZ - 6 + i * 4, r: 8, priority: 4, hold: 0.7,
        label: held ? `Hold to sell ${GOODS[i].name} - ${this.price(i)} dollars (bought ${this.holdings[i]})` : `Hold to buy ${GOODS[i].name} - ${this.price(i)} dollars`,
        act: () => this.trade(i),
      });
      for (let j = 0; j < 4; j++) {
        if (j === i) continue;
        const hj = this.holdings[j] >= 0;
        (this.game as any).interact?.offer({
          id: `tide-market-crate-${j}`, x: CX - 7, y: 1, z: CZ - 6 + j * 4, r: 3.5, priority: 3, hold: 0.7,
          label: hj ? `Hold to sell ${GOODS[j].name} - ${this.price(j)} dollars` : `Hold to buy ${GOODS[j].name} - ${this.price(j)} dollars`,
          act: () => this.trade(j),
        });
      }
    }
    const selName = GOODS[this.sel].name;
    this.setHud(`TIDE ${Math.round(t * 100)}% - ${selName} ${this.price(this.sel)} dollars - ${this.holdings[this.sel] >= 0 ? `held at ${this.holdings[this.sel]}` : 'A/D pick, hold E to buy'} - ${this.sales}/4 sales - ${Math.ceil(this.left)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), tide: Math.round(this.tide() * 100) / 100, sel: this.sel, sales: this.sales, profitable: this.profitable, losses: this.losses, banked: this.banked, holdings: [...this.holdings], timeLeft: Math.max(0, Math.ceil(this.left)), prices: [0, 1, 2, 3].map((i) => this.price(i)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.crates?.dispose(); this.crates = null;
    this.gaugeRing?.remove(); this.gaugeRing = null;
    this.selRing?.remove(); this.selRing = null;
    this.gaugeMat.dispose();
    for (const g of this.geos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).tidePriceMarket;
  }
}
