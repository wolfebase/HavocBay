import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -82, CZ = -287;       // road x = -82, middle of the block: the crossing z = -246 has to stay free
const SX = -71;                  // sidewalk, 11 m off the road centre
const NEAR = 300;
const OPEN = 11, CLOSE = 18;
const COOLDOWN_S = 10, BAD_COST = 30;

interface ItemDef { name: string; tier: number; value: number; look: string }
interface Trader {
  name: string; x: number; z: number; item: ItemDef; base: ItemDef;
  model: CharacterModel; ring: InstHandle; done: boolean;
}

const ITEMS = {
  spoon:   { name: 'bent spoon',        tier: 0, value: 10,  look: 'junky' },
  button:  { name: 'shiny button',      tier: 0, value: 5,   look: 'junky' },
  radio:   { name: 'rusty radio',       tier: 1, value: 35,  look: 'decent' },
  phone:   { name: 'cracked phone',     tier: 1, value: 40,  look: 'decent' },
  locket:  { name: 'gold locket',       tier: 2, value: 120, look: 'precious' },
  watch:   { name: 'antique watch',     tier: 2, value: 130, look: 'precious' },
  idol:    { name: 'Sunken Gold Idol',  tier: 3, value: 999, look: 'legendary' },
} as const;

const TRADER_DEFS: { name: string; z: number; item: ItemDef; female: boolean }[] = [
  { name: 'Rosa',  z: -303, item: ITEMS.radio,  female: true },
  { name: 'Mel',   z: -297, item: ITEMS.phone,  female: false },
  { name: 'Dee',   z: -291, item: ITEMS.button, female: true },
  { name: 'Gus',   z: -285, item: ITEMS.locket, female: false },
  { name: 'Priya', z: -279, item: ITEMS.watch,  female: true },
  { name: 'Vlad',  z: -273, item: ITEMS.idol,   female: false },
];

export class SwapMeetScam implements System {
  static anchor = { x: -82, z: -287, r: 140 };
  private group = new THREE.Group();
  private traders: Trader[] = [];
  private lights!: InstBatch;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: CZ, color: '#ffb020', size: 8 };
  private active = false;       // a swap round is live
  private chain = 0;
  private holding: ItemDef = ITEMS.spoon;
  private cooldown = 0;         // seconds left after a bad swap
  private acc = 0;              // 1 Hz tick
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).swapMeetScam = this;
    this.group.name = 'swap-meet-scam';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'swapmeet', name: 'SWAP MEET', glyph: 'S', bg: '#c77800',
      rows: () => [
        { t: 'Swap Meet', s: this.active ? `Chain ${this.chain}/3 - hold: ${this.holding.name}` : 'Open 11:00-18:00, sidewalk by the road', c: '#ffb020' },
        { t: 'Start a swap chain', s: `Jackpot pays ${PAY.gig} dollars`, act: () => { void this.startRound(); } },
      ],
    });
  }

  busy(): boolean { return this.active; }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN && h < CLOSE;
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: CZ, rotY: -Math.PI / 2, text: 'SWAP MEET', color: 0xff9a1f });
    props.add(this.group, 'stall', { x: SX, z: CZ - 8, rotY: -Math.PI / 2, text: 'BARGAINS', color: 0x2f8f5b });
    props.add(this.group, 'desk', { x: SX, z: CZ + 6, rotY: -Math.PI / 2, text: 'SWAP' });
    props.add(this.group, 'neon', { x: SX + 0.4, y: 4.2, z: CZ - 4, rotY: -Math.PI / 2, text: 'SWAP', color: 0xff9a1f });
    props.add(this.group, 'crates', { x: SX + 1, z: CZ - 14, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: SX + 1.2, z: CZ + 12, rotY: -0.2, color: 0x2a6fd8 });
    props.add(this.group, 'cart', { x: SX + 0.6, z: CZ + 2.4, rotY: 0.15, color: 0xff9a1f });
    props.add(this.group, 'lamp', { x: SX + 0.8, z: CZ - 2, color: 0xffd23f });

    this.lights = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 12; i++) {
      m.makeTranslation(SX - 0.4 + (i % 2) * 1.4, 2.9, CZ - 14 + i * 2.7);
      this.lights.setMatrixAt(i, m);
    }
    this.lights.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < TRADER_DEFS.length; i++) {
      const d = TRADER_DEFS[i];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', d.female, () => 0.2 + i * 0.13));
      model.object.position.set(SX + 1.7, 0, d.z);
      model.object.rotation.y = -Math.PI / 2;
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.group.add(model.object);
      const ring = inst.add('ring', { x: SX + 1.7, y: 0.05, z: d.z, scale: d.item.tier === 3 ? 2.2 : 1.6, color: d.item.tier === 3 ? 0xffd23f : 0xffb020, owner: this.group });
      this.traders.push({ name: d.name, x: SX + 1.7, z: d.z, item: d.item, base: d.item, model, ring, done: false });
    }
  }

  private resetTraders() {
    for (const t of this.traders) { t.item = t.base; t.done = false; }
  }

  private async startRound() {
    if (this.disposed || this.active) return;
    if (!this.isOpen()) { this.game.hud.toast('SWAP MEET CLOSED', `Opens ${OPEN}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park first, then haggle'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Rosa', text: 'One junk item in, one better item out. Three good swaps and the idol is yours.' },
        { who: 'player', text: 'What is the catch?', choice: [{ label: 'Take the chain', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]).catch(() => 'yes' as string);
      if (pick !== 'yes' || this.disposed || this.active) return;
    }
    this.active = true; this.chain = 0; this.cooldown = 0;
    this.holding = ITEMS.spoon;
    this.resetTraders();
    this.game.bus.emit('mission', { kind: 'start', id: 'swap-meet-scam', text: 'Chain three swaps to the idol' });
    this.game.hud.toast('SWAP CHAIN STARTED', 'You hold: bent spoon');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, CZ) });
  }

  private stopRound(win: boolean) {
    if (!this.active) return;
    this.active = false; this.chain = 0; this.cooldown = 0;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'swap-meet-scam' });
    this.resetTraders();
    if (!win) this.game.hud.toast('CHAIN ENDED', 'Come back for another round');
  }

  private attemptSwap(t: Trader) {
    if (!this.active || this.disposed) return;
    if (this.cooldown > 0) { this.game.hud.toast('HAGGLE LOCKED', `${Math.ceil(this.cooldown)}s - cool off`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (t.done) { this.game.hud.toast(`${t.name.toUpperCase()} ALREADY SWAPPED`, 'Try another trader'); return; }
    if (t.item.tier === this.holding.tier + 1 && t.item.value > this.holding.value) {
      const gave = this.holding;
      this.holding = t.item; t.item = gave; t.done = true;
      this.chain++;
      this.game.hud.toast(`GOOD SWAP ${this.chain}/3`, `You now hold: ${this.holding.name}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(t.x, 1, t.z) });
      if (this.chain >= 3) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'swap meet jackpot' });
        this.game.hud.toast('JACKPOT - GOLD IDOL!', `+${PAY.gig} dollars`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(t.x, 1, t.z) });
        this.stopRound(true);
      }
      return;
    }
    this.cooldown = COOLDOWN_S;
    this.game.bus.emit('cash', { amount: -BAD_COST, reason: 'bad swap' });
    this.game.hud.toast('BAD SWAP', `-${BAD_COST} dollars and ${COOLDOWN_S}s locked out`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1, t.z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    this.pulse += dt;

    // 1 Hz: blip + trader idle check-in (cheap; offers below stay per-frame)
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.isOpen() && !this.game.dead) this.game.frameBlips.push(this.blip);
    }

    if (dx * dx + dz * dz < 120 * 120) {
      for (const t of this.traders) t.model.update(dt);
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.isOpen();
    const atDesk = (p.x - SX) ** 2 + (p.z - (CZ + 6)) ** 2 < 16;

    if (onFoot && atDesk) {
      if (this.active) {
        (this.game as any).interact?.offer({
          id: 'swap-meet-end', x: SX, y: 1, z: CZ + 6, r: 4, priority: 3,
          label: 'End the swap chain', act: () => this.stopRound(false),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'swap-meet-start', x: SX, y: 1, z: CZ + 6, r: 4, priority: 3,
          label: open ? `Start swap chain - jackpot ${PAY.gig} dollars` : `Swap Meet opens ${OPEN}:00`,
          act: () => { void this.startRound(); },
        });
      }
    }

    if (onFoot && this.active && open) {
      for (const t of this.traders) {
        if ((p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `swap-${t.name.toLowerCase()}`, x: t.x, y: 1, z: t.z, r: 3.5, priority: 4,
            label: `Swap with ${t.name} - holds ${t.item.name} (${t.item.look})`,
            act: () => this.attemptSwap(t),
          });
          break;
        }
      }
    }

    if (this.active) {
      this.setHud(this.cooldown > 0
        ? `SWAP CHAIN ${this.chain}/3 - locked ${Math.ceil(this.cooldown)}s - hold: ${this.holding.name}`
        : `SWAP CHAIN ${this.chain}/3 - hold: ${this.holding.name} - find a better item`);
    } else if (onFoot && atDesk) {
      this.setHud(open ? `Swap Meet - 3 swaps win the idol (${PAY.gig} dollars)` : `Swap Meet opens ${OPEN}:00`);
    } else {
      this.setHud('');
    }

    // pulse the jackpot ring so the stall reads from the road
    const jackpot = this.traders[5];
    if (jackpot) jackpot.ring.set(SX + 1.7, 0.05, CZ + 14, 2.2 + Math.sin(this.pulse * 3) * 0.25);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, chain: this.chain, holding: this.holding.name, open: this.isOpen(), traders: this.traders.length, cooldown: Math.ceil(this.cooldown) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const t of this.traders) t.ring.remove();
    this.lights?.dispose?.();
    this.hud?.remove();
    delete (this.game as any).swapMeetScam;
  }
}
