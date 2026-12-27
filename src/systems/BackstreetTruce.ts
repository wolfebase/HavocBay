import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = 581;
const NEAR = 300;
const CREW_HEX = 0xb030ff, SHOPS_HEX = 0xffd27a, NEUTRAL_HEX = 0x888888;
const CORNERS = [
  { x: CX - 20, z: CZ + 11 },
  { x: CX, z: CZ + 11 },
  { x: CX + 20, z: CZ + 11 },
];
const STALL = { x: CX, z: CZ + 2 };
const SAVE_KEY = 'havocbay-backstreet-truce';

type Side = '' | 'crew' | 'shops';
const WOOD = 0x9a7b58, CREAM = 0xf2ece0, NAVY = 0x24384e, VIOLET_GREY = 0x6b5d7a;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

export class BackstreetTruce implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private cornerRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: STALL.z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private side: Side = '';
  private won = 0;
  private idx = 0;
  private timeLeft = 0;
  private wins = 0;
  private truces = 0;
  private acc = 0;
  private heatTick = 0;
  private nearCorner = false;
  private glowMat!: THREE.MeshStandardMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private peds: CharacterModel[] = [];
  private gy = 0;

  constructor(private game: Game) {
    (game as any).backstreetTruce = this;
    this.group.name = 'backstreet-truce';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.makePeds();
    this.applySide();
    this.startRing = inst.add('ring', { x: STALL.x, y: 0.08, z: STALL.z, scale: 3.2, color: 0xffd23f, owner: this.group });
    for (const c of CORNERS) {
      this.cornerRings.push(inst.add('ring', { x: c.x, y: 0.08, z: c.z, scale: 3.4, color: NEUTRAL_HEX, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 22; }
  private sideColor(): number { return this.side === 'crew' ? CREW_HEX : this.side === 'shops' ? SHOPS_HEX : NEUTRAL_HEX; }
  private sideName(): string { return this.side === 'crew' ? 'CREW' : this.side === 'shops' ? 'SHOPS' : 'no side yet'; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      if (s.side === 'crew' || s.side === 'shops') this.side = s.side;
      this.wins = Number(s.wins) || 0;
      this.truces = Number(s.truces) || 0;
    } catch { /* first visit */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ side: this.side, wins: this.wins, truces: this.truces })); } catch { /* private mode */ }
  }

  // Visitor sees (no run): the peace table on the sand - long white-clothed table, twelve chairs, lanterns.
  private build() {
    let gy = 0;
    try { const v = this.game.city.heightAt(CX, CZ); if (Number.isFinite(v)) gy = v; } catch { /* sand y 0 */ }
    this.gy = gy;
    props.add(this.group, 'sign', { x: CX - 7.5, y: gy, z: CZ + 5, rotY: 0.35, text: 'PICK A\nSIDE', color: NAVY });
    props.add(this.group, 'bench', { x: CX + 11, y: gy, z: CZ + 5, rotY: -0.3 });
    const P: THREE.BufferGeometry[] = [];
    // Long table 10 x 0.75 m on trestles, white cloth with a gathered skirt.
    P.push(part(new THREE.BoxGeometry(10, 0.08, 1.1), CX, gy + 0.75, CZ + 2, WOOD));
    P.push(part(new THREE.BoxGeometry(9.6, 0.62, 1.0), CX, gy + 0.42, CZ + 2, CREAM));
    for (const dx of [-4.2, 0, 4.2]) {
      P.push(part(new THREE.BoxGeometry(0.12, 0.75, 0.9), CX + dx, gy + 0.38, CZ + 2, WOOD));
      P.push(part(new THREE.BoxGeometry(0.3, 0.06, 1.0), CX + dx, gy + 0.03, CZ + 2, 0x6b4f34));
    }
    // Twelve different chairs: six a side, alternating violet-grey and wood; some stools, some high backs.
    for (let i = 0; i < 12; i++) {
      const side = i < 6 ? -1 : 1, dx = -4.3 + (i % 6) * 1.72, col = i % 2 ? VIOLET_GREY : WOOD;
      const x = CX + dx, z = CZ + 2 + side * 1.05, yaw = side * (Math.PI / 2) + (i % 3 - 1) * 0.08;
      if (i % 4 === 3) { // stool
        P.push(part(new THREE.CylinderGeometry(0.26, 0.28, 0.45, 10), x, gy + 0.23, z, col));
        P.push(part(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 8), x, gy + 0.47, z, 0x6b4f34));
      } else {
        P.push(part(new THREE.BoxGeometry(0.5, 0.06, 0.48), x, gy + 0.46, z, col));
        for (const [lx, lz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]] as const)
          P.push(part(new THREE.BoxGeometry(0.05, 0.46, 0.05), x + lx, gy + 0.23, z + lz, col));
        const backH = i % 3 === 0 ? 0.95 : 0.7;
        P.push(part(new THREE.BoxGeometry(0.5, backH, 0.05), x - Math.sin(yaw) * 0.22, gy + 0.46 + backH / 2, z - Math.cos(yaw) * 0.22, col, 0, yaw, 0));
      }
    }
    // Candles in jars along the cloth.
    for (let i = 0; i < 5; i++) {
      P.push(part(new THREE.CylinderGeometry(0.07, 0.08, 0.16, 8), CX - 4 + i * 2, gy + 0.87, CZ + 2, 0xd8d2c4));
      P.push(part(new THREE.BoxGeometry(0.03, 0.09, 0.03), CX - 4 + i * 2, gy + 1.0, CZ + 2, 0xffd98a));
    }
    // Two crooked lantern poles, one each side.
    for (const [dx, lean] of [[-5.6, 0.09], [5.6, -0.11]] as const) {
      P.push(part(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8), CX + dx, gy + 1.7, CZ + 2, WOOD, 0, 0, lean));
      P.push(part(new THREE.BoxGeometry(0.42, 0.5, 0.42), CX + dx - Math.sin(lean) * 3.4, gy + 3.45, CZ + 2, 0x39424a));
    }
    const geo = mergeGeometries(P, false);
    P.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    // Lantern glows - side-coloured (violet-grey / shops warm), updated by applySide().
    this.glowMat = mats.unique({ color: 0x332211, emissive: NEUTRAL_HEX, emissiveIntensity: 1.1, roughness: 0.4 });
    this.myMats.push(this.glowMat);
    this.lampMat = mats.unique({ color: 0x332211, emissive: NEUTRAL_HEX, emissiveIntensity: 1.1, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const mkLamp = (x: number, mat: THREE.MeshStandardMaterial) => {
      const g = new THREE.BoxGeometry(0.3, 0.38, 0.3); this.myGeos.push(g);
      const m = new THREE.Mesh(g, mat); m.position.set(x, gy + 3.45, CZ + 2); m.castShadow = false; this.group.add(m);
    };
    mkLamp(CX - 5.9, this.glowMat); mkLamp(CX + 5.3, this.lampMat);
  }

  private makePeds() {
    // Two of each side seated at the peace table, two standing at the ends.
    const spots: { x: number; z: number; yaw: number; kind: 'gang' | 'worker'; female: boolean; sit: boolean }[] = [
      { x: CX - 2.5, z: CZ + 3.1, yaw: Math.PI, kind: 'gang', female: false, sit: true },
      { x: CX + 1.5, z: CZ + 3.1, yaw: Math.PI, kind: 'gang', female: true, sit: true },
      { x: CX - 1.5, z: CZ + 0.9, yaw: 0, kind: 'worker', female: true, sit: true },
      { x: CX + 2.5, z: CZ + 0.9, yaw: 0, kind: 'worker', female: false, sit: true },
      { x: CX - 5.8, z: CZ + 2, yaw: 0.6, kind: 'gang', female: false, sit: false },
      { x: CX + 5.8, z: CZ + 2, yaw: -0.6, kind: 'worker', female: true, sit: false },
    ];
    for (let i = 0; i < spots.length; i++) {
      try {
        const s = spots[i];
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook(s.kind, s.female, () => 0.13 + i * 0.11));
        m.object.position.set(s.x, this.gy, s.z);
        m.object.rotation.y = s.yaw;
        m.whenReady.then(() => { if (!this.disposed) m.play(s.sit ? 'sit' : 'idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* peds are dressing only */ }
    }
  }

  private applySide() {
    const c = this.sideColor();
    if (this.glowMat) this.glowMat.emissive.setHex(c);
    if (this.lampMat) this.lampMat.emissive.setHex(c);
    this.cornerRings.forEach((r, i) => {
      if (r) { r.setColor(i < this.won ? 0x3cdc5a : this.active && i === this.idx ? 0xffc833 : c); }
    });
    if (this.startRing) this.startRing.setColor(c);
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume }); } catch { /* audio optional */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* heat optional */ }
  }

  async talk() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('TRUCE STALL CLOSED', 'The street talks 14:00-22:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') { this.startTruce(this.side || 'crew'); return; }
    const other: 'crew' | 'shops' = this.side === 'crew' ? 'shops' : 'crew';
    const lines: { who: string; text: string; choice?: { label: string; value: string }[] }[] = this.side === ''
      ? [{
          who: 'Marisol', text: 'One street, two loyalties. The crew wants this corner loud. The shops want it quiet. You decide - the street will remember.',
          choice: [
            { label: 'Back the crew - more pay, more heat', value: 'crew' },
            { label: 'Back the shops - less pay, hide heat', value: 'shops' },
            { label: 'Not now', value: 'leave' },
          ],
        }]
      : [{
          who: 'Marisol', text: `This street already walks for ${this.sideName().toLowerCase()}. Hold the line, or flip sides - flipping costs ${PAY.gig} dollars and draws the cops.`,
          choice: [
            { label: `Hold for ${this.sideName().toLowerCase()} - win the corner`, value: this.side },
            { label: `Flip to ${other} - ${PAY.gig} dollars, +10 heat`, value: other },
            { label: 'Not now', value: 'leave' },
          ],
        }];
    let pick: string | null = null;
    try { pick = await dlg.play(lines); } catch { return; }
    if (this.disposed || this.active || pick === null || pick === 'leave' || (pick !== 'crew' && pick !== 'shops')) return;
    if (this.side !== '' && pick !== this.side) {
      if (this.game.player.cash < PAY.gig) {
        this.game.hud.toast('FLIP REFUSED', `${PAY.gig} dollars needed to change sides`);
        return;
      }
      this.game.bus.emit('cash', { amount: -PAY.gig, reason: 'flip truce sides' });
      this.addHeat(10);
      this.game.hud.toast('SIDES FLIPPED', `-${PAY.gig} dollars, +10 heat - the street watches`);
    }
    this.side = pick as 'crew' | 'shops';
    this.save();
    this.applySide();
    this.startTruce(this.side);
  }

  private startTruce(side: 'crew' | 'shops') {
    if (this.disposed || this.active || this.game.dead) return;
    this.active = true;
    this.side = side;
    this.idx = 0; this.won = 0; this.heatTick = 0; this.acc = 0;
    this.timeLeft = side === 'crew' ? 150 : 210;
    this.applySide();
    this.game.bus.emit('mission', { kind: 'start', id: 'backstreet-truce', text: `Truce: win 3 corners for ${this.sideName().toLowerCase()} - crew pays fast but draws heat, shops hide heat` });
    this.game.hud.toast(`TRUCE - BACK ${this.sideName()}`, side === 'crew' ? '150 seconds, cops come faster' : '210 seconds, heat fades as you win');
    this.playSound('bong_001.ogg', 0.5);
  }

  private claimCorner() {
    if (this.disposed || !this.active || this.idx >= CORNERS.length) return;
    if (this.game.player.vehicle || this.game.dead) return;
    const c = CORNERS[this.idx];
    const p = this.game.player.position;
    if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 > 25) return;
    this.won++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: `backstreet truce corner ${this.won}` });
    if (this.side === 'crew') this.addHeat(12); else this.addHeat(-8);
    this.game.hud.toast(`CORNER ${this.won}/3 WON`, `+${PAY.job} dollars${this.side === 'crew' ? ' - cops are closing in' : ' - heat hidden a little'}`);
    this.playSound('confirmation_001.ogg', 0.55);
    this.idx++;
    if (this.won >= CORNERS.length) { this.finish(true); return; }
    this.applySide();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.wins++; this.truces++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'backstreet truce - full street won' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'backstreet-truce', text: `Full truce for ${this.sideName().toLowerCase()} - the street lights up in your colour` });
      this.game.hud.toast('FULL TRUCE WON', `All 3 corners - +${PAY.gig} dollars bonus. The street remembers.`);
      this.playSound('confirmation_002.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'backstreet-truce', text: `Truce over - ${this.won}/3 corners` });
      this.game.hud.toast('TRUCE OVER', `${this.won}/3 corners - won corners keep their pay`);
    }
    this.save();
    this.applySide();
    this.setHud('');
  }

  start() { if (!this.disposed && !this.active) this.startTruce(this.side || 'crew'); }
  stop() { if (this.active) this.finish(false); }
  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDist2 < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.openHours();
    const nearCam = camDist2 < 120 * 120;
    if (nearCam) for (const m of this.peds) { try { m.update(dt); } catch { /* ped anim optional */ } }

    if (!this.active) {
      this.startRing.set(STALL.x, 0.08, STALL.z, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      for (const r of this.cornerRings) r.setVisible(false);
      this.blip.x = STALL.x; this.blip.z = STALL.z; this.blip.color = open ? '#ffd23f' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && open && !this.game.player.vehicle && (p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'backstreet-truce-talk', x: STALL.x, y: 1, z: STALL.z, r: 7, priority: 4,
          label: this.side === '' ? `Choose a side - win 3 corners for ${PAY.job} dollars each` : `Hold for ${this.sideName()} or flip sides - win 3 corners`,
          act: () => { void this.talk(); },
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(open
          ? `TRUCE STALL - street walks for ${this.sideName()} - ${this.side === 'crew' ? 'crew pays fast, heat climbs' : 'shops hide heat, pay steady'} - wins ${this.wins}`
          : `TRUCE STALL - closed, the street talks 14:00-22:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00) - street walks for ${this.sideName()}`);
      } else this.setHud('');
      return;
    }

    // 1 Hz corner / heat check: countdown, crew heat pressure, proximity flag.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 1);
      this.heatTick++;
      if (this.side === 'crew' && this.heatTick % 5 === 0) this.addHeat(5);
      if (this.side === 'shops' && this.heatTick % 5 === 0) this.addHeat(-2);
      const c = CORNERS[this.idx];
      this.nearCorner = c !== undefined && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 16;
      if (this.timeLeft <= 0) { this.finish(false); return; }
    }
    if (this.game.dead) { this.finish(false); return; }
    this.startRing.setVisible(false);
    const c = CORNERS[this.idx];
    if (c) {
      this.cornerRings.forEach((r, i) => {
        r.setVisible(true);
        if (i === this.idx) r.set(c.x, 0.08, c.z, 3.4 + Math.sin(this.game.time * 4) * 0.3);
        else r.set(c.x, 0.08, c.z, 3.0);
      });
      this.blip.x = c.x; this.blip.z = c.z; this.blip.color = this.sideColor() === CREW_HEX ? '#b030ff' : '#ffd27a'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'backstreet-truce-corner', x: c.x, y: 1, z: c.z, r: 5, priority: 6,
          label: `Win corner ${this.idx + 1} for ${this.sideName()} - +${PAY.job} dollars`,
          act: () => this.claimCorner(),
        });
      }
      this.setHud(`TRUCE ${this.sideName()} ${this.won}/3 CORNERS - ${Math.ceil(this.timeLeft)}s left${this.nearCorner ? ' - CLAIM THE CORNER' : ` - corner ${this.idx + 1} is ${Math.round(Math.hypot(p.x - c.x, p.z - c.z))}m away`}`);
    }
  }

  debug() {
    const cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0;
    return {
      active: this.active, visible: this.group.visible, side: this.side, won: this.won,
      corner: this.idx + 1, timeLeft: Math.round(this.timeLeft), wins: this.wins, truces: this.truces,
      open: this.openHours(), localPeds: this.peds.length, cityPeds,
      hasDialogue: !!(this.game as any).dialogue, hasWanted: !!this.game.wanted, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.startRing?.remove(); for (const r of this.cornerRings) r?.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).backstreetTruce;
  }
}
