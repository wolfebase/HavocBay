import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -428, CZ = 222; // dock yard (-451, 205): dark-blue TAG sign at the SE corner; the round runs only in the free strip z 222..231
const STRIP_Z = 226.5; // centre of the free strip south of the container stacks
const NEAR = 280;
const OPEN_H = 14, CLOSE_H = 20;
const ROUND_S = 240;
const FREEZE_S = 10;
const ZONE_R = 4;
const TAG_R = 2.6;
const SPREAD_R = 5;
const PED_FREEZE_S = 5;
const CHAIN_MIN = 3;

interface Zone { x: number; z: number; ring: InstHandle; scored: boolean }
interface Cop {
  model: CharacterModel;
  female: boolean;
  x: number; z: number; yaw: number;
  zone: number; // -1 hunter
  wx: number; wz: number; // wander target
  speed: number;
  frozen: number; // seconds left, 0 = free
  ice: InstHandle;
  taggedPlayer: boolean; // guard so one touch tags once
  chainId: number; // 0 = not in a chain
  spreadDone: boolean; // a frozen cop spreads only once
}
interface FrozenPed {
  ped: any;
  x: number; z: number;
  left: number; // seconds left, PED_FREEZE_S
  chainId: number;
  ice: InstHandle;
  prevState: string; prevAct: string; prevTimer: number; prevHold: boolean;
}

export class FreezeTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // neon, stall, barriers, cones, cops: visible only during a round
  private homeRing!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#24408f', size: 9 };
  private zones: Zone[] = [];
  private cops: Cop[] = [];
  private frozenPeds: FrozenPed[] = [];
  private nextChainId = 1;
  private chainPaid = new Map<number, number>(); // chainId -> highest chain size already paid for
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private active = false;
  private roundLeft = 0;
  private playerFrozen = 0;
  private acc = 0;
  private prevH = -1;
  private open = false;
  private start: () => void;

  constructor(private game: Game) {
    (game as any).freezeTag = this;
    this.group.name = 'freeze-tag';
    this.runGroup.name = 'freeze-tag-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.start = () => { void this.startRound(); };
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, true); });
  }

  busy() { return this.active; }

  private build() {
    // Idle visitor sees only the dark-blue TAG sign + 2.5 m ring at the SE corner.
    props.add(this.group, 'sign', { x: CX, z: CZ + 0.2, rotY: -Math.PI / 2, text: 'TAG', color: 0x24408f });
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x24408f, owner: this.group });
    // Everything else is run only: neon, stall, barriers, cones, lamp, crates, zone rings and cops.
    const HX = CX, HZ = STRIP_Z;
    props.add(this.runGroup, 'neon', { x: HX - 4, y: 4.2, z: HZ - 3, rotY: 0, text: 'FREEZE TAG', color: 0x24408f });
    props.add(this.runGroup, 'stall', { x: HX - 1.5, z: HZ - 2.5, rotY: 0, text: 'TAG CREW', color: 0x24408f });
    props.add(this.runGroup, 'barrier', { x: HX - 9, z: HZ - 3.2, rotY: 0.15, color: 0x24408f });
    props.add(this.runGroup, 'barrier', { x: HX - 11, z: HZ - 3.2, rotY: -0.1, color: 0x24408f });
    props.add(this.runGroup, 'cones', { x: HX - 2, z: HZ - 3.4, rotY: 0.2, color: 0xf0621c });
    props.add(this.runGroup, 'lamp', { x: HX - 2, z: HZ - 3, color: 0x24408f });
    props.add(this.runGroup, 'crates', { x: HX - 1, z: HZ - 3.6, rotY: 0.4 });
    // Four zones in a row in the free strip z 222..231, south of the container stacks.
    const defs: [number, number][] = [[-470, STRIP_Z], [-456, STRIP_Z], [-442, STRIP_Z], [-428, STRIP_Z]];
    for (let i = 0; i < defs.length; i++) {
      const [x, z] = defs[i];
      const ring = inst.add('ring', { x, y: 0.06, z, scale: ZONE_R, color: 0x24408f, owner: this.runGroup });
      this.zones.push({ x, z, ring, scored: false });
      props.add(this.runGroup, 'barrier', { x: x + 3, z: z - 3.2, rotY: 0.3, color: 0x24408f });
      props.add(this.runGroup, 'cones', { x: x - 3, z: z - 3.2, rotY: 0.4, color: 0xf0621c });
    }
    // Six local cop models (game.pedestrians / FootCops may not exist on phones): 4 zone cops + 2 hunters.
    for (let i = 0; i < 6; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
      model.applyLook(female ? LOOKS.officerF : LOOKS.officer);
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      const zone = i < 4 ? i : -1;
      const home = zone >= 0 ? defs[zone] : [-449, STRIP_Z] as const;
      const x = home[0] + (i - 2.5) * 1.5, z = home[1] + (i % 3 - 1) * 1.2;
      model.object.position.set(x, 0, z);
      this.runGroup.add(model.object);
      const ice = inst.add('disc', { x, y: 0.05, z, scale: 1.4, color: 0x9fe8ff, owner: this.runGroup, visible: false });
      this.cops.push({ model, female, x, z, yaw: 0, zone, wx: x, wz: z, speed: 0, frozen: 0, ice, taggedPlayer: false, chainId: 0, spreadDone: false });
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private async startRound() {
    if (this.active || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('FREEZE TAG CLOSED', 'Runs 14:00-20:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      const pick = await dlg.play([
        { who: 'Officer', text: 'Freeze Tag? Tag a cop and the freeze spreads - a frozen cop freezes anyone he touches for 5 seconds. Chains of 3 pay extra, all four zones pays the gig. Tag me first and you freeze.' },
        { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Start the round', value: 'yes' }, { label: 'Not now', value: 'no' }] },
      ]);
      if (this.disposed || this.active || pick === 'no' || pick === undefined) return;
    }
    this.active = true;
    this.runGroup.visible = true;
    try {
      this.car = this.game.spawnVehicle('police', new THREE.Vector3(-474, 0.9, STRIP_Z), Math.PI / 2, 0x2a3f66);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.roundLeft = ROUND_S;
    this.playerFrozen = 0;
    for (const z of this.zones) z.scored = false;
    this.clearFrozenPeds();
    this.chainPaid.clear();
    for (const c of this.cops) { c.frozen = 0; c.ice.setVisible(false); c.speed = 0; c.chainId = 0; c.spreadDone = false; }
    this.game.bus.emit('mission', { kind: 'start', id: 'freeze-tag', text: 'Freeze all 4 cops in their zones' });
    this.game.hud.toast('FREEZE TAG', 'Freeze a cop inside the glowing ring');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.refreshRings();
  }

  private endRound(win: boolean, died = false) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    if (this.car) { if (!this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } } this.car = null; }
    this.playerFrozen = 0;
    this.clearFrozenPeds();
    this.chainPaid.clear();
    for (const c of this.cops) { c.frozen = 0; c.ice.setVisible(false); c.chainId = 0; c.spreadDone = false; }
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'freeze-tag' });
    if (!died) this.game.hud.toast(win ? 'STREET FROZEN' : 'TIME UP', win ? 'All four zones frozen' : 'The cops thawed out');
    this.refreshRings();
  }

  private chainSize(id: number): number {
    let n = 0;
    for (const c of this.cops) if (c.chainId === id && c.frozen > 0) n++;
    for (const fp of this.frozenPeds) if (fp.chainId === id) n++;
    return n;
  }

  private payChain(id: number) {
    const size = this.chainSize(id);
    if (size < CHAIN_MIN) return;
    const paid = this.chainPaid.get(id) ?? CHAIN_MIN - 1;
    if (size <= paid) return;
    this.chainPaid.set(id, size);
    const amount = PAY.job * (size - paid);
    this.game.bus.emit('cash', { amount, reason: 'freeze tag chain' });
    this.game.hud.toast(`CHAIN x${size}`, `Freeze spreads - +${amount} dollars`);
  }

  private freezeCop(c: Cop, chainId = 0) {
    if (c.frozen > 0 || this.disposed) return;
    c.chainId = chainId > 0 ? chainId : this.nextChainId++;
    c.spreadDone = false;
    c.frozen = FREEZE_S;
    c.speed = 0;
    c.taggedPlayer = false;
    c.ice.setVisible(true);
    try { c.model.play('idle', 0.1); c.model.setTint(0x9fe8ff); } catch { /* model may still load */ }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.payChain(c.chainId);
    const z = c.zone >= 0 ? this.zones[c.zone] : null;
    const inZone = z !== null && (c.x - z.x) ** 2 + (c.z - z.z) ** 2 <= (ZONE_R + 1) ** 2;
    if (inZone && !z.scored) {
      z.scored = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'freeze tag zone' });
      this.game.hud.toast('COP FROZEN', `Zone ${this.zones.filter((q) => q.scored).length}/4  +${PAY.job} dollars`);
      if (this.zones.every((q) => q.scored)) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'freeze tag all zones' });
        this.game.hud.toast('ALL FOUR FROZEN', `Gig banked  +${PAY.gig} dollars`);
        this.endRound(true);
        return;
      }
    } else {
      this.game.hud.toast('COP FROZEN', inZone ? `+${PAY.job} dollars` : 'Drag him into a glowing zone for the pay');
      if (inZone && z.scored) this.game.bus.emit('cash', { amount: PAY.job, reason: 'freeze tag zone' });
    }
    this.refreshRings();
  }

  private freezePed(ped: any, chainId: number) {
    if (!ped || !ped.position || ped.alive === false) return;
    for (const fp of this.frozenPeds) if (fp.ped === ped) return;
    const x = ped.position.x, z = ped.position.z;
    const ice = inst.add('disc', { x, y: 0.05, z, scale: 1.3, color: 0x9fe8ff, owner: this.group });
    // hold stops the animation sync; idle with a long timer stops the walk integration.
    const fp: FrozenPed = { ped, x, z, left: PED_FREEZE_S, chainId, ice,
      prevState: typeof ped.state === 'string' ? ped.state : 'walk',
      prevAct: typeof ped.act === 'string' ? ped.act : 'none',
      prevTimer: typeof ped.timer === 'number' ? ped.timer : 2, prevHold: ped.hold === true };
    this.frozenPeds.push(fp);
    try {
      ped.hold = true; ped.state = 'idle'; ped.act = 'none'; ped.clip = null; ped.timer = PED_FREEZE_S + 2; ped.speedOv = 0;
      ped.model?.play?.('idle', 0.1);
    } catch { /* ped may be pooled mid-update */ }
    this.payChain(chainId);
  }

  private thawPed(fp: FrozenPed) {
    fp.ice.remove();
    try {
      fp.ped.hold = fp.prevHold; fp.ped.state = fp.prevState === 'walk' || fp.prevState === 'idle' || fp.prevState === 'cross' || fp.prevState === 'flee' ? fp.prevState : 'walk';
      fp.ped.act = fp.prevAct; fp.ped.timer = Math.max(0.5, fp.prevTimer); fp.ped.speedOv = 0;
    } catch { /* ped already released */ }
  }

  private clearFrozenPeds() {
    for (const fp of this.frozenPeds) this.thawPed(fp);
    this.frozenPeds.length = 0;
  }

  private spreadFreeze() {
    if (!this.active) return;
    const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
    for (const c of this.cops) {
      if (c.frozen <= 0 || c.spreadDone) continue;
      let hit = false;
      for (const o of this.cops) {
        if (o === c || o.frozen > 0) continue;
        if ((o.x - c.x) ** 2 + (o.z - c.z) ** 2 <= SPREAD_R * SPREAD_R) { this.freezeCop(o, c.chainId); hit = true; }
      }
      if (!hit && peds.length) {
        for (const ped of peds) {
          if (!ped?.position || ped.alive === false || (ped.position.x - c.x) ** 2 + (ped.position.z - c.z) ** 2 > SPREAD_R * SPREAD_R) continue;
          this.freezePed(ped, c.chainId); hit = true; break;
        }
      }
      if (hit) c.spreadDone = true;
    }
  }

  // A thawing cop thaws his whole chain in a wave (cops hold FREEZE_S = 10 s).
  private thawWave(id: number) {
    if (id <= 0) return;
    let n = 0;
    for (const c of this.cops) {
      if (c.chainId !== id || c.frozen <= 0) continue;
      c.frozen = 0; c.chainId = 0; c.spreadDone = false; c.ice.setVisible(false);
      try { c.model.applyLook(c.female ? LOOKS.officerF : LOOKS.officer); c.model.play('idle', 0.2); } catch { /* still loading */ }
      n++;
    }
    for (let i = this.frozenPeds.length - 1; i >= 0; i--) {
      if (this.frozenPeds[i].chainId === id) { this.thawPed(this.frozenPeds[i]); this.frozenPeds.splice(i, 1); n++; }
    }
    this.chainPaid.delete(id);
    if (n > 1) this.game.hud.toast('THAW WAVE', `Chain of ${n} melted`);
    this.refreshRings();
  }

  private refreshRings() {
    for (const z of this.zones) z.ring.setColor(z.scored ? 0x3cdc5a : 0x24408f);
  }

  private sound(url: string) {
    try { (this.game as any).audio?.play(url, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private tagPlayer() {
    this.playerFrozen = FREEZE_S;
    try { this.game.wanted.addHeat(10); } catch { /* wanted may be absent */ }
    this.game.hud.toast('YOU ARE FROZEN', '10 seconds and 10 heat');
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg');
  }

  private nearestUnfrozenCop(): Cop | null {
    const p = this.game.player.position;
    let best: Cop | null = null; let bd = TAG_R * TAG_R;
    for (const c of this.cops) {
      if (c.frozen > 0) continue;
      const d = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    if (h !== this.prevH) { this.open = this.isOpen(); this.prevH = h; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // Offers every frame: start at the hub, tag a nearby unfrozen cop.
    if (this.active && onFoot && this.playerFrozen <= 0) {
      const c = this.nearestUnfrozenCop();
      if (c) {
        (this.game as any).interact?.offer({
          id: 'freeze-tag-tag', x: c.x, y: 1, z: c.z, r: TAG_R + 0.6, priority: 5,
          label: c.zone >= 0 ? 'TAG THE COP - freeze him' : 'TAG THE HUNTER - freeze him',
          act: () => this.freezeCop(c),
        });
      }
    } else if (!this.active && onFoot && this.open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'freeze-tag-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start Freeze Tag - 4 zones, ${PAY.gig} dollars`,
        act: this.start,
      });
    }
    // Blip: hub when idle/open, next unscored zone while a round runs.
    if (this.active) {
      const z = this.zones.find((q) => !q.scored);
      if (z) { this.blip.x = z.x; this.blip.z = z.z; this.game.frameBlips.push(this.blip); }
    } else if (this.open) {
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
    }
    const d = Math.min(dt, 0.05);
    if (this.active) this.stepCops(d, p, onFoot);
    // 1 Hz: round clock, freeze thaws, player thaw.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (this.playerFrozen > 0) { this.playerFrozen--; if (this.playerFrozen === 0) { this.game.hud.toast('THAWED', 'Tag again'); for (const c of this.cops) c.taggedPlayer = false; } }
      // Frozen peds melt on their own 5 s timer; frozen cops melt after FREEZE_S (10 s).
      for (let i = this.frozenPeds.length - 1; i >= 0; i--) {
        const fp = this.frozenPeds[i];
        if (--fp.left <= 0) { this.thawPed(fp); this.frozenPeds.splice(i, 1); }
      }
      const expiring: number[] = [];
      for (const c of this.cops) {
        if (c.frozen > 0 && --c.frozen === 0) expiring.push(c.chainId);
      }
      for (const id of expiring) this.thawWave(id);
      // Spread after thaws, so a fresh chain can light again next second.
      this.spreadFreeze();
      if (this.active && --this.roundLeft <= 0) this.endRound(false);
    }
    if (this.active) {
      const scored = this.zones.filter((q) => q.scored).length;
      let chain = 0;
      for (const c of this.cops) if (c.frozen > 0) chain = Math.max(chain, this.chainSize(c.chainId));
      this.setHud(this.playerFrozen > 0
        ? `FROZEN ${this.playerFrozen}s - zones ${scored}/4 - chain ${chain} - ${this.roundLeft}s left`
        : `FREEZE TAG  zones ${scored}/4 - chain ${chain} - ${Math.floor(this.roundLeft / 60)}:${String(this.roundLeft % 60).padStart(2, '0')} left`);
    } else if (onFoot && this.open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      this.setHud('FREEZE TAG - tag the cops, freeze the street');
    } else this.setHud('');
  }

  private stepCops(d: number, p: THREE.Vector3, onFoot: boolean) {
    for (const c of this.cops) {
      const m = c.model;
      if (c.frozen > 0) { m.update(d); continue; }
      let speed = 0; let tx = c.wx; let tz = c.wz;
      const chased = this.active && onFoot && this.playerFrozen <= 0;
      const dp2 = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
      if (chased && dp2 < 18 * 18) {
        tx = p.x; tz = p.z; speed = c.zone >= 0 ? 4.4 : 4.8;
        if (dp2 < 1.6 * 1.6 && !c.taggedPlayer) { c.taggedPlayer = true; this.tagPlayer(); }
      } else {
        // Wander inside the home area (zone radius, or the whole square for hunters).
        if ((tx - c.x) ** 2 + (tz - c.z) ** 2 < 2.25) {
          const hx = c.zone >= 0 ? this.zones[c.zone].x : -449;
          const hz = c.zone >= 0 ? this.zones[c.zone].z : STRIP_Z;
          const r = c.zone >= 0 ? 3.5 : 16;
          // Run only in the free strip: x -474..-424, z 222..231.
          c.wx = THREE.MathUtils.clamp(hx + (Math.random() * 2 - 1) * r, -474, -424);
          c.wz = THREE.MathUtils.clamp(hz + (Math.random() * 2 - 1) * (c.zone >= 0 ? r : 4.5), 222, 231);
          tx = c.wx; tz = c.wz;
        }
        speed = this.active ? 2.4 : 1.4;
      }
      if (speed > 0) {
        const dx = tx - c.x, dz = tz - c.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.1) {
          c.yaw = Math.atan2(dx, dz);
          const step = Math.min(dist, speed * d);
          c.x += (dx / dist) * step; c.z += (dz / dist) * step;
          c.x = THREE.MathUtils.clamp(c.x, -474, -424); // keep the round in the free strip z 222..231
          c.z = THREE.MathUtils.clamp(c.z, 222, 231);
        }
        m.locomote(speed);
      } else m.locomote(0);
      m.object.position.set(c.x, 0, c.z);
      m.object.rotation.y = c.yaw;
      if (c.frozen > 0) c.ice.set(c.x, 0.05, c.z, 1.4 + Math.sin(this.game.time * 6) * 0.15);
      m.update(d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      roundLeft: this.roundLeft, zonesScored: this.zones.filter((q) => q.scored).length,
      cops: this.cops.length, frozenCops: this.cops.filter((c) => c.frozen > 0).length,
      frozenPeds: this.frozenPeds.length, chains: this.chainPaid.size,
      playerFrozen: this.playerFrozen,
    };
  }

  stop() { this.endRound(false, true); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.clearFrozenPeds();
    for (const c of this.cops) c.ice.remove();
    for (const z of this.zones) z.ring.remove();
    this.homeRing.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).freezeTag;
  }
}
