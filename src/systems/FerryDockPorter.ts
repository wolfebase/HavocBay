import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { artSingle } from '../render/PropKitArt';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Relocated S2874: old centre (360, 272) was inside a beach building; now on the x = 328 pavement at (340, 224).
// Show spot: 351,2,235,12,340,2,224 (pavement of z = 246, looking at the desk).
const CX = 340, CZ = 224;              // desk centre, 12 m east of the x=328 road
const DESK_X = CX, DESK_Z = CZ;      // pavement 12 m east of the road centre
const SHIFT = 180, TOTAL = 6, OPEN_H = 8, CLOSE_H = 16, NEAR = 300;
const TIP_COST = 10, TIP_BONUS = 50;

interface Dest { x: number; z: number; name: string }
const DESTS: Dest[] = [
  { x: 340, z: 192, name: 'North pier shed' },
  { x: 340, z: 204, name: 'North crate stack' },
  { x: 340, z: 216, name: 'West gangway' },
  { x: 340, z: 232, name: 'South dock door' },
  { x: 340, z: 260, name: 'South market gate' },
  { x: 340, z: 272, name: 'East waiting room' },
];

const _v = new THREE.Vector3();

export class FerryDockPorter implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private crate: THREE.Mesh;
  private crateGeo: THREE.BufferGeometry;
  private stackCrates: InstHandle[] = [];
  private ring: InstHandle;
  private blip: Blip = { x: DESK_X, z: DESK_Z, color: '#ffd23f', size: 9 };
  private peds: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'shift' = 'idle';
  private carrying = false;
  private delivering = false;
  private delivered = 0;
  private steady = 0;
  private tips = 0;
  private tipped = 0;
  private timeLeft = 0;
  private lean = 0;
  private leanV = 0;
  private peakLean = 0;
  private prevFacing = 0;
  private swayAcc = 0;
  private hasFerry = false;

  constructor(private game: Game) {
    (game as any).ferryDockPorter = this;
    this.group.name = 'ferry-dock-porter';
    this.game.gfx.scene.add(this.group);
    try { this.hasFerry = !!this.game.feature('FerryFleet'); } catch { this.hasFerry = false; }
    void (this.game as any).pedestrians?.peds; // city peds exist; dock crew below are local
    this.build();
    const built = artSingle('crate');
    const crateParts = [built.lit, built.metal, built.glow].filter((g): g is THREE.BufferGeometry => !!g);
    this.crateGeo = crateParts.length > 1 ? mergeGeometries(crateParts.map((g) => (g.index ? g.toNonIndexed() : g)), false)! : crateParts[0] ?? new THREE.BoxGeometry(0.62, 0.55, 0.62);
    this.crate = new THREE.Mesh(this.crateGeo, props.material);
    this.crate.scale.set(0.62, 0.55, 0.62); // foot at y (old box was centred)
    this.crate.castShadow = false;
    this.crate.visible = false;
    this.group.add(this.crate);
    this.ring = inst.add('ring', { x: DESK_X, y: 0.06, z: DESK_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.prevFacing = this.game.player.facing;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.makePeds();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'porter', name: 'PORTER', glyph: 'P', bg: '#0e7c86',
      rows: () => this.disposed ? [] : [
        { t: 'Ferry Dock Porter', s: this.phase === 'shift' ? `Carrying ${this.delivered}/${TOTAL} - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - steady walk pays`, c: '#ffd23f' },
        { t: 'Start a shift', s: `${TOTAL} crates, walk steady`, act: () => this.startShift() },
      ],
    });
  }

  private build() {
    const g = this.group;
    props.add(g, 'neon', { x: DESK_X, y: 4.2, z: DESK_Z, rotY: -Math.PI / 2, text: 'PORTER', color: 0x35e0ff });
    props.add(g, 'desk', { x: DESK_X, z: DESK_Z, rotY: -Math.PI / 2, text: 'PORT' });
    props.add(g, 'pallets', { x: 338, z: 218, rotY: 0.2, color: 0xb07a3a });
    props.add(g, 'pallets', { x: 342, z: 230, rotY: -0.15, color: 0x9c6b34 });
    props.add(g, 'crates', { x: 340, z: 214, rotY: 0.3, color: 0xc99a4d });
    props.add(g, 'crates', { x: 340, z: 234, rotY: -0.25, color: 0xd8a94e });
    props.add(g, 'lamp', { x: 340, z: 210 });
    props.add(g, 'lamp', { x: 340, z: 236 });
    props.add(g, 'bench', { x: 340, z: 228, rotY: -Math.PI / 2 });
    props.add(g, 'barrels', { x: 338, z: 222, rotY: 0.1, color: 0x2f8f8f });
    // Local display ferry (FerryFleet sails far away): hull + deck + cabin, merged per material.
    const hullParts: THREE.BufferGeometry[] = [], deckParts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(4.4, 1.1, 2.6).toNonIndexed(); hull.translate(357, 0.55, 234); hullParts.push(hull);
    const bow = new THREE.BoxGeometry(1.6, 0.9, 2.2).toNonIndexed(); bow.translate(359.6, 0.45, 234); hullParts.push(bow);
    const deck = new THREE.BoxGeometry(5.2, 0.18, 3.0).toNonIndexed(); deck.translate(357.8, 1.18, 234); deckParts.push(deck);
    const cabin = new THREE.BoxGeometry(2.2, 1.5, 2.0).toNonIndexed(); cabin.translate(356.5, 2.0, 234); deckParts.push(cabin);
    const roof = new THREE.BoxGeometry(2.6, 0.14, 2.4).toNonIndexed(); roof.translate(356.5, 2.82, 234); deckParts.push(roof);
    const hg = mergeGeometries(hullParts, false); const dg = mergeGeometries(deckParts, false);
    hullParts.forEach((p) => p.dispose()); deckParts.forEach((p) => p.dispose());
    if (hg) { const m = new THREE.Mesh(hg, mats.std({ color: 0x11607a, roughness: 0.6, metalness: 0.3 })); m.castShadow = false; m.receiveShadow = true; m.userData.noBatch = true; g.add(m); }
    if (dg) { const m = new THREE.Mesh(dg, mats.std({ color: 0xe8e2d2, roughness: 0.8 })); m.castShadow = false; m.receiveShadow = true; m.userData.noBatch = true; g.add(m); }
    // Crate stack by the desk: real prop crates (foot at y: old centres 0.28 minus half height).
    for (let i = 0; i < 5; i++) {
      this.stackCrates.push(inst.add(prop('crate'), { x: DESK_X - 1.8 + (i % 2) * 0.7, y: 0.005 + Math.floor(i / 2) * 0.58, z: DESK_Z - 1.6 + (i % 3) * 0.1, sx: 0.62, sy: 0.55, sz: 0.62, owner: g }));
    }
  }

  private makePeds() {
    const spots: [number, number, number][] = [[338, 221.5, 0.4], [342, 227, -0.5], [338, 227.5, 1.2], [342, 222, -1.1]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  busy(): boolean { return this.phase === 'shift'; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onFoot(): boolean { return !this.game.player.vehicle && !this.game.dead; }
  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position; return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startShift() {
    if (this.phase !== 'idle' || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('PORTER CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.onFoot()) return;
    this.phase = 'shift'; this.carrying = false; this.delivered = 0; this.steady = 0; this.tips = 0;
    this.tipped = 0; this.timeLeft = SHIFT; this.lean = 0; this.leanV = 0; this.peakLean = 0; this.swayAcc = 0;
    this.prevFacing = this.game.player.facing;
    this.crate.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-dock-porter', text: 'Port the crates - steady walk, no tipping' });
    this.game.hud.toast('SHIFT STARTED', `${TOTAL} crates - pick one up at the desk`);
  }

  private pickUp() {
    if (this.phase !== 'shift' || this.carrying || !this.onFoot()) return;
    this.carrying = true; this.lean = 0; this.leanV = 0; this.peakLean = 0; this.swayAcc = 0;
    this.prevFacing = this.game.player.facing;
    this.crate.visible = true;
    this.game.hud.toast('ON YOUR HEAD', 'Walk steady - sharp turns tip the crate');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(DESK_X, 1, DESK_Z) });
  }

  private async deliver() {
    if (this.phase !== 'shift' || !this.carrying || this.delivering) return;
    const dest = DESTS[this.delivered]; if (!dest) return;
    this.delivering = true;
    let tip = false;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Dock boss', text: `Crate ${this.delivered + 1} of ${TOTAL} - steady or take a tip?` },
          { who: 'player', text: 'How do you want to be paid?', choice: [{ label: `Steady - ${PAY.job} dollars`, value: 'steady' }, { label: `Tip - ${PAY.job + TIP_BONUS} dollars, costs ${TIP_COST}s`, value: 'tip' }] },
        ]);
        tip = pick === 'tip';
      } catch { tip = false; }
    }
    this.delivering = false;
    if (this.disposed || this.phase !== 'shift' || !this.carrying) return;
    if (tip) { this.tips++; this.timeLeft -= TIP_COST; this.game.bus.emit('cash', { amount: PAY.job + TIP_BONUS, reason: 'porter tip' }); }
    else {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'porter delivery' });
      if (this.peakLean < 0.55) this.steady++;
    }
    this.game.hud.toast('DELIVERED', tip ? `+${PAY.job + TIP_BONUS} dollars - ${TIP_COST}s off the clock` : `+${PAY.job} dollars${this.peakLean < 0.55 ? ' - steady' : ''}`);
    this.delivered++; this.carrying = false; this.crate.visible = false; this.lean = 0; this.leanV = 0;
    if (this.delivered >= TOTAL) this.endShift(true);
  }

  private tipCrate() {
    if (!this.carrying) return;
    this.carrying = false; this.tipped++; this.crate.visible = false; this.lean = 0; this.leanV = 0;
    this.game.hud.toast('CRATE TIPPED', 'Pick it up again at the desk');
  }

  private endShift(done: boolean) {
    if (this.phase !== 'shift') return;
    this.phase = 'idle'; this.carrying = false; this.crate.visible = false;
    if (done && this.delivered >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'porter gig - all six crates' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-dock-porter' });
      this.game.hud.toast('GIG BANKED', `All 6 delivered - +${PAY.gig} dollars bonus${this.steady === TOTAL ? ' - every one steady' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-dock-porter' });
      this.game.hud.toast('SHIFT OVER', `${this.delivered}/${TOTAL} crates delivered`);
    }
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const tx = this.phase === 'shift' ? (this.carrying ? DESTS[this.delivered]?.x ?? DESK_X : DESK_X) : DESK_X;
    const tz = this.phase === 'shift' ? (this.carrying ? DESTS[this.delivered]?.z ?? DESK_Z : DESK_Z) : DESK_Z;
    this.ring.set(tx, 0.06, tz, this.carrying ? 2.2 : 2.4);
    this.ring.setColor(this.carrying ? 0x35e0ff : 0xffd23f);
    if (this.phase === 'shift') {
      this.blip.x = tx; this.blip.z = tz; this.blip.color = this.carrying ? '#35e0ff' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(dt);

    if (this.phase === 'idle') {
      if (this.onFoot() && this.near(DESK_X, DESK_Z, 6)) {
        if (this.open()) {
          (this.game as any).interact?.offer({ id: 'ferry-dock-porter-start', x: DESK_X, y: 1, z: DESK_Z, r: 6, priority: 3, label: `Start porter shift - ${TOTAL} crates, on foot`, act: () => this.startShift() });
          this.setHud('FERRY DOCK PORTER - walk steady, never tip the crate');
        } else this.setHud(`PORTER ${OPEN_H}:00-${CLOSE_H}:00 - crates wait for the tide of work`);
      } else this.setHud('');
      return;
    }

    // Active shift.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false); return; }
    const dest = DESTS[this.delivered];
    if (!this.carrying) {
      if (this.onFoot() && this.near(DESK_X, DESK_Z, 5)) {
        (this.game as any).interact?.offer({ id: 'ferry-dock-porter-pickup', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 4, label: `Carry crate ${this.delivered + 1} of ${TOTAL} on your head`, act: () => this.pickUp() });
      }
      this.setHud(`PORTER ${this.delivered}/${TOTAL} - ${Math.ceil(this.timeLeft)}s - pick up a crate`);
      return;
    }
    if (!this.onFoot()) { this.tipCrate(); return; }
    // Balance: turning while moving swings the crate; speed feeds the sway.
    const vel = this.game.player.velocity;
    const speed = Math.hypot(vel.x, vel.z);
    let turn = this.game.player.facing - this.prevFacing;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    this.prevFacing = this.game.player.facing;
    const turnRate = d > 0 ? turn / d : 0;
    this.leanV += (turnRate * speed * 0.55 + Math.sin(this.game.time * 1.7) * speed * 0.05 - this.lean * 9 - this.leanV * 1.3) * d;
    this.lean += this.leanV * d;
    if (Math.abs(this.lean) > this.peakLean) this.peakLean = Math.abs(this.lean);
    this.swayAcc += d;
    if (this.swayAcc >= 1) { // 1 Hz sway check
      this.swayAcc = 0;
      if (speed > 5.5) this.leanV += (this.lean >= 0 ? 1 : -1) * 0.45; // sprinting pumps the crate
      if (Math.abs(this.lean) > 0.8) this.game.hud.toast('STEADY!', 'Slow down - the crate is leaning');
    }
    if (Math.abs(this.lean) >= 1) { this.tipCrate(); return; }
    // Crate rides the head, tilted by the lean, bobbing with the stride.
    const bob = speed > 0.3 ? Math.sin(this.game.time * (4 + speed * 1.4)) * 0.03 : 0;
    this.crate.position.set(p.x, p.y + 1.72 + bob - 0.275, p.z); // foot, not centre
    this.crate.rotation.set(this.lean * 0.18, 0, -this.lean * 0.6);
    if (dest && this.near(dest.x, dest.z, 4)) {
      (this.game as any).interact?.offer({ id: 'ferry-dock-porter-deliver', x: dest.x, y: 1, z: dest.z, r: 4, priority: 4, label: `Deliver crate - ${dest.name}`, act: () => void this.deliver() });
    }
    this.setHud(`PORTER ${this.delivered}/${TOTAL} - ${Math.ceil(this.timeLeft)}s - LEAN ${Math.round(Math.abs(this.lean) * 100)}%${speed > 4.5 ? ' - TOO FAST' : ''}`);
  }

  debug() {
    return {
      active: this.phase === 'shift', visible: this.group.visible, carrying: this.carrying,
      delivered: this.delivered, steady: this.steady, tips: this.tips, tipped: this.tipped,
      timeLeft: Math.ceil(this.timeLeft), lean: +this.lean.toFixed(3), open: this.open(),
      ferryFleet: this.hasFerry, dests: TOTAL,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.crateGeo.dispose();
    for (const h of this.stackCrates) h.remove();
    this.stackCrates.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).ferryDockPorter;
  }
}
