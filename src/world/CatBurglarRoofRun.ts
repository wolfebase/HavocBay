/**
 * S3179 - Cat Burglar Roof Run. A small old quarter of stone houses at
 * -196,568 (its own plot, clear of the bank tower), standing all day: closed
 * walls, pitched roofs in two reds, window frames, chimneys, open shutters
 * and washing on a line between two roofs, lit windows at night (emissive
 * only), merged by material into at most 5 static draws. The run itself is
 * 20:00-03:00: on foot, case 4 lit roof windows in order (hold 1.5 s,
 * PAY.petty each), finish for PAY.score.
 * The cat IS the clock: it stalks the ridge, crouches, and only pounces after
 * the crouch - case a window in the crouch pause, then move before the pounce.
 * Cat logic runs at 5 Hz, only while a run is active. No new lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -193, CZ = 568;            // shifted -152 x, +527 z from the old bank block
const SX = -181;                      // start pad, east end of the skyline
const RUN_TIME = 120;
const RIDGE_MIN = -224, RIDGE_MAX = -70;
const LABELS = ['Pigeon Loft', 'Signal Roof', 'Clock Tower Flat', 'Marlin Penthouse'];
const STONE = [0x8d8578, 0x7d7a72, 0x96897a, 0x857f76];
const EAVE = [9, 10, 11, 10];
const CENTERS = [-219, -204, -189, -174];
const RIDGE_H = 3.5;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
/** Solid pitched roof prism: triangle in (z, y) extruded 14 m along x. */
function roofPrism(cx: number, cz: number, eave: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-6, eave); s.lineTo(6, eave); s.lineTo(0, eave + RIDGE_H); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 14, bevelEnabled: false });
  g.rotateY(Math.PI / 2); g.translate(cx - 7, 0, cz);
  return g;
}

export class CatBurglarRoofRun implements System {
  static anchor = { x: -196, z: 568, r: 70 };
  static spot = [-196, 2, 584, -196, 12, 568]; // south side 16 m off the roofs, looking at the middle of them
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private gems: InstHandle[] = [];
  private winMat: THREE.MeshStandardMaterial | null = null;
  private litMat: THREE.MeshStandardMaterial | null = null;
  private catRing: InstHandle | null = null;
  private catOrb: InstHandle | null = null;
  private cat: CharacterModel | null = null;
  private lookout: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = RUN_TIME;
  private gemsTaken = 0;
  private catX = -172;
  private catZ = CZ;
  private catState: 'stalk' | 'crouch' | 'pounce' | 'recover' = 'stalk';
  private catT = 0;
  private catAcc = 0;
  private stalkT = 0;
  private pounceX = 0;
  private pounceZ = 0;
  private pounceDx = 0;
  private pounceDz = 0;
  private pounceHit = false;
  private hudT = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).catBurglarRoofRun = this;
    this.group.name = 'cat-burglar-roof-run';
    game.gfx.scene.add(this.group);
    this.build();
    this.makePeople();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cat-burglar', name: 'CAT BURGLAR', glyph: 'C', bg: '#3a2f12',
      rows: () => {
        const rows: { t: string; s: string; c: string; act?: () => void }[] = [
          { t: 'Roof Run', s: this.active ? `Window ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `4 windows, finish +${PAY.score} dollars` : 'Open 20:00-03:00', c: '#ffd23f' },
        ];
        if (!this.active && this.open() && !this.game.player.vehicle) rows.push({ t: 'Start a run', s: `Case 4 lit windows - +${PAY.score} dollars`, c: '#ffd23f', act: () => this.start() });
        return rows;
      },
    });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, window: this.idx, gems: this.gemsTaken, timeLeft: Math.max(0, Math.round(this.left)), cat: this.catState, catKnocked: this.pounceHit, hours: this.open() ? 'open' : 'closed' };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }
  private ridgeY(x: number): number {
    let best = CENTERS[0], bd = 1e9;
    for (const c of CENTERS) { const d = Math.abs(c - x); if (d < bd) { bd = d; best = c; } }
    return EAVE[CENTERS.indexOf(best)] + RIDGE_H;
  }

  private build() {
    const p: THREE.BufferGeometry[] = [], lit: THREE.BufferGeometry[] = [], roofA: THREE.BufferGeometry[] = [], roofB: THREE.BufferGeometry[] = [], target: THREE.BufferGeometry[] = [];
    const RED = [0x9a3d2e, 0xb04a32]; // two roof reds, alternating houses
    // Start kiosk at the east end; gold neon ROOF + lamp (PropKit, no new lights).
    part(p, new THREE.BoxGeometry(3.4, 2.6, 3), 0x5a4a30, SX, 1.3, CZ + 7);
    part(p, new THREE.BoxGeometry(4, 0.25, 3.6), 0x2b2f36, SX, 2.72, CZ + 7);
    props.add(this.group, 'neon', { x: SX, y: 4.4, z: CZ + 8.65, text: 'ROOF', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX - 2.5, z: CZ + 8.5, color: 0xffd23f });
    props.add(this.group, 'sign', { x: SX + 2.5, z: CZ + 8.5, text: 'CASE\n4 GEMS', color: 0xffd23f });
    // Front path along the south fronts, one slab in the walls draw.
    part(p, new THREE.BoxGeometry(68, 0.12, 2.2), 0x8f8a80, -196, 0.06, CZ + 7.6);
    CENTERS.forEach((cx, i) => {
      const eave = EAVE[i], roofs = i % 2 ? roofB : roofA;
      // Closed stone walls, plinth, eave trim.
      part(p, new THREE.BoxGeometry(14, eave, 12), STONE[i], cx, eave / 2, CZ);
      part(p, new THREE.BoxGeometry(14.3, 0.5, 12.3), 0x3a352e, cx, eave - 0.25, CZ);
      part(p, new THREE.BoxGeometry(14.3, 0.5, 12.3), 0x6b6257, cx, 0.25, CZ);
      part(p, new THREE.BoxGeometry(14.3, 0.35, 12.3), 0x9a938a, cx, eave + 0.1, CZ);
      // Pitched roof prism + ridge cap, in this house's red.
      roofs.push(tint(flat(roofPrism(cx, CZ, eave)), RED[i % 2]));
      part(roofs, new THREE.BoxGeometry(14.2, 0.3, 0.5), 0x5a2e22, cx, eave + RIDGE_H + 0.18, CZ);
      // Chimneys straddling the ridge, brick in the walls draw.
      for (const off of [-3.6, 3.6]) {
        part(p, new THREE.BoxGeometry(1.1, 2.6, 1.1), 0x7a4a38, cx + off, eave + RIDGE_H + 1.1, CZ);
        part(p, new THREE.BoxGeometry(1.4, 0.3, 1.4), 0x5a382c, cx + off, eave + RIDGE_H + 2.55, CZ);
      }
      // Dormer on the south slope.
      part(p, new THREE.BoxGeometry(2.2, 1.8, 1.2), STONE[i], cx - 4, eave + 1.6, CZ + 4.6);
      part(roofs, new THREE.BoxGeometry(2.6, 0.2, 1.6), RED[i % 2], cx - 4, eave + 2.6, CZ + 4.6);
      // South-front windows with frames; the lit ones go to the night-emissive draw.
      for (let col = 0; col < 3; col++) for (let row = 0; row < 2; row++) {
        const wx = cx - 4.4 + col * 4.4, wy = 2.6 + row * 3.4;
        if (col === 1 && row === 1) continue; // the target window slot, added below
        const on = (col + row + i) % 3 !== 0;
        part(on ? lit : p, new THREE.BoxGeometry(1.5, 1.9, 0.12), on ? 0xffc46a : 0x232a33, wx, wy, CZ + 6.06);
        part(p, new THREE.BoxGeometry(0.12, 1.9, 0.16), 0x14181d, wx, wy, CZ + 6.12);
        part(p, new THREE.BoxGeometry(1.5, 0.12, 0.16), 0x14181d, wx, wy, CZ + 6.12);
        // Two windows with shutters swung open (houses 0 and 2, west ground-floor window).
        if ((i === 0 || i === 2) && col === 0 && row === 0) {
          part(p, new THREE.BoxGeometry(0.7, 1.9, 0.08), 0x2f7f6f, wx - 1.15, wy, CZ + 6.25, 0, 1.25);
          part(p, new THREE.BoxGeometry(0.7, 1.9, 0.08), 0x2f7f6f, wx + 1.15, wy, CZ + 6.25, 0, -1.25);
        }
      }
      part(p, new THREE.BoxGeometry(2, 3, 0.15), 0x4a3423, cx + 4.4, 1.5, CZ + 6.05); // door
    });
    // Washing on a line along the ridge between houses 1 and 2, hanging over the gap.
    part(p, new THREE.BoxGeometry(15, 0.06, 0.06), 0x3a3a3a, -196.5, 14.55, CZ);
    const cloth = [0xf5f0e6, 0x7fa8c9, 0xe8d8a8, 0xd98a8a];
    for (let k = 0; k < 4; k++) part(p, new THREE.BoxGeometry(1, 1.15, 0.07), cloth[k], -202 + k * 3.7, 13.95, CZ, 0, (k % 2 ? 1 : -1) * 0.08);
    // Ridge gap markers between buildings (the cat cannot jump them).
    for (let i = 0; i < CENTERS.length - 1; i++) {
      const gx = (CENTERS[i] + CENTERS[i + 1]) / 2;
      this.rings.push(inst.add('ring', { x: gx, y: this.ridgeY(gx) + 0.4, z: CZ, scale: 2.2, color: 0xff9a3a, owner: this.group, visible: true }));
    }
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    // Static quarter: 5 draws - walls/frames/chimneys/laundry, two red roofs, night-lit windows, target windows.
    addMesh(p, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05 }));
    addMesh(roofA, mats.std({ color: RED[0], roughness: 0.85, metalness: 0.05 }));
    addMesh(roofB, mats.std({ color: RED[1], roughness: 0.85, metalness: 0.05 }));
    this.litMat = mats.unique({ color: 0x201408, emissive: 0xffc46a, emissiveIntensity: 0, roughness: 0.5 });
    addMesh(lit, this.litMat);
    this.winMat = mats.unique({ color: 0x2a2418, emissive: 0xffc233, emissiveIntensity: 0.35, roughness: 0.4 });
    CENTERS.forEach((cx, i) => { target.push(tint(flat(new THREE.BoxGeometry(2, 2.2, 0.18).translate(cx, EAVE[i] - 2.2, CZ + 6.15)), 0xffffff)); });
    const tg = mergeGeometries(target, false); target.forEach((g) => g.dispose());
    if (tg) { const win = new THREE.Mesh(tg, this.winMat); win.castShadow = false; win.userData.noBatch = true; win.matrixAutoUpdate = false; win.updateMatrix(); this.group.add(win); }
    CENTERS.forEach((cx, i) => this.gems.push(inst.add('orb', { x: cx, y: EAVE[i] - 0.7, z: CZ + 6.5, scale: 0.45, color: 0xffd23f, owner: this.group, visible: false })));
    this.catRing = inst.add('ring', { x: -196, y: 12, z: CZ, scale: 1.6, color: 0x66ff99, owner: this.group, visible: false });
    this.catOrb = inst.add('orb', { x: -196, y: 12, z: CZ, scale: 0.35, color: 0xff9a3a, owner: this.group, visible: false });
  }

  private makePeople() {
    try {
      const cat = new CharacterModel(MODELS.man, null, 0.42);
      cat.applyLook({ skin: 0x2a2a30, hair: 'Hair_Buzzed', hairColor: 0x111111, top: 0x22222a, bottom: 0x111116, shoes: null, sleeves: 'short', legs: 'long', face: 'mask', accColor: 0x111111 });
      cat.whenReady.then(() => cat.play('idle', 0)).catch(() => {});
      cat.object.visible = false; this.group.add(cat.object); this.cat = cat;
    } catch { /* cat ring/orb still warn */ }
    try {
      const look = new CharacterModel(MODELS.man, null, 1);
      look.applyLook(randomLook('worker', false));
      look.whenReady.then(() => look.play('idle', 0)).catch(() => {});
      look.object.position.set(-185, 0, CZ + 13); look.object.rotation.y = Math.PI; // street below, facing the roofs
      this.group.add(look.object); this.lookout = look;
    } catch { /* lookout is dressing only */ }
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private say(big: string, small: string) {
    this.game.bus.emit('toast', { big, small });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.game.player.position.x, 1, this.game.player.position.z) });
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('ROOF RUN CLOSED', 'Open 20:00-03:00'); return; }
    this.active = true; this.idx = 0; this.left = RUN_TIME; this.gemsTaken = 0;
    this.catX = -172; this.catZ = CZ; this.catState = 'stalk'; this.catT = 0; this.catAcc = 0; this.stalkT = 0; this.pounceHit = false;
    if (this.cat) this.cat.object.visible = true;
    this.gems.forEach((m) => m.setVisible(true));
    g.bus.emit('mission', { kind: 'start', id: 'cat-burglar-roof-run', text: 'Case 4 lit rooftop windows - beat the cat' });
    this.say('CAT BURGLAR!', `Case ${LABELS[0]} - 2 minutes, +${PAY.score} dollars on finish`);
  }

  private caseWindow() {
    const g = this.game;
    if (!this.active || this.idx >= CENTERS.length || this.catState !== 'crouch') return;
    const cx = CENTERS[this.idx];
    if (Math.hypot(g.player.position.x - cx, g.player.position.z - (CZ + 6)) > 5) return;
    g.bus.emit('cash', { amount: PAY.petty, reason: 'Rooftop gem' });
    g.wanted?.addHeat(40);
    this.gemsTaken++;
    this.gems[this.idx].setVisible(false);
    this.say(`GEM ${this.idx + 1} OF 4!`, `${LABELS[this.idx]} cased - +${PAY.petty} dollars`);
    this.idx++;
    if (this.idx >= CENTERS.length) { this.finish(true); return; }
    // Casing startles the cat: it pounces if it can reach you, else stalks on.
    this.catState = 'stalk'; this.catT = 0; this.stalkT = 0;
  }

  private finish(ok: boolean) {
    const g = this.game;
    this.active = false; this.setHud('');
    if (this.winMat) this.winMat.emissiveIntensity = 0.35;
    if (this.cat) this.cat.object.visible = false;
    this.catRing?.setVisible(false); this.catOrb?.setVisible(false);
    if (ok) {
      g.bus.emit('cash', { amount: PAY.score, reason: 'Cat burglar roof run' });
      g.wanted?.addHeat(120);
      g.bus.emit('mission', { kind: 'pass', id: 'cat-burglar-roof-run' });
      this.say('CLEAN GETAWAY!', `All 4 gems banked +${PAY.score} dollars`);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'cat-burglar-roof-run' });
      this.say('PATROL ROLLED IN', 'The run is over - gems already pocketed stay yours');
    }
  }

  /** 5 Hz only, only in a run: stalk -> crouch -> pounce. Cat position syncs every frame. */
  private catTick() {
    const p = this.game.player.position;
    if (this.catState === 'stalk') {
      this.stalkT += 0.2;
      const target = THREE.MathUtils.clamp(p.x, RIDGE_MIN, RIDGE_MAX);
      const dx = target - this.catX, step = Math.sign(dx) * Math.min(1.1, Math.abs(dx));
      if (Math.abs(dx) > 0.1) this.catX += step;
      const nearWindow = this.idx < CENTERS.length && Math.hypot(p.x - CENTERS[this.idx], p.z - (CZ + 6)) < 9;
      if ((Math.abs(dx) < 4 && nearWindow) || this.stalkT > 4) { this.catState = 'crouch'; this.catT = 2.6; this.stalkT = 0; }
    } else if (this.catState === 'crouch') {
      this.catT -= 0.2;
      if (this.catT <= 0) {
        if (Math.hypot(p.x - this.catX, p.z - this.catZ) < 9) {
          this.pounceX = p.x; this.pounceZ = p.z;
          const d = Math.max(0.1, Math.hypot(this.pounceX - this.catX, this.pounceZ - this.catZ));
          this.pounceDx = (this.pounceX - this.catX) / d; this.pounceDz = (this.pounceZ - this.catZ) / d;
          this.catState = 'pounce'; this.catT = 0.9;
        } else { this.catState = 'stalk'; this.stalkT = 0; }
      }
    } else if (this.catState === 'pounce') {
      this.catT -= 0.2; this.catX += this.pounceDx * 1.9; this.catZ += this.pounceDz * 1.9;
      this.catX = THREE.MathUtils.clamp(this.catX, RIDGE_MIN - 4, RIDGE_MAX + 4);
      if (this.catT <= 0) {
        if (Math.hypot(p.x - this.catX, p.z - this.catZ) < 2.3 && this.gemsTaken > 0) {
          this.pounceHit = true; this.gemsTaken--;
          this.game.wanted?.addHeat(20);
          this.say('CAT POUNCED!', 'One gem knocked loose - keep moving');
        } else this.say('POUNCE MISSED!', 'The cat overshot - back on the ridge');
        this.catState = 'recover'; this.catT = 1.2;
      }
    } else { // recover: climb back to the ridge line
      this.catT -= 0.2; this.catZ += Math.sign(CZ - this.catZ) * Math.min(1.4, Math.abs(CZ - this.catZ));
      if (this.catT <= 0 || Math.abs(CZ - this.catZ) < 0.2) { this.catZ = CZ; this.catState = 'stalk'; this.stalkT = 0; }
    }
    // Lookout watches up while a run is on (5 Hz, cheap).
    if (this.lookout) {
      this.lookout.object.rotation.y = this.active ? Math.atan2(p.x - this.lookout.object.position.x, p.z - this.lookout.object.position.z) : Math.PI;
    }
  }

  private syncCat(dt: number) {
    const y = this.ridgeY(this.catX) + 0.3;
    if (this.cat) {
      this.cat.object.position.set(this.catX, this.catState === 'pounce' ? y + 0.5 : y, this.catZ);
      this.cat.object.rotation.y = this.catState === 'pounce' ? Math.atan2(this.pounceDx, this.pounceDz) : Math.atan2(this.game.player.position.x - this.catX, this.game.player.position.z - this.catZ);
      if (this.catState === 'crouch') this.cat.sneak(0); else this.cat.locomote(this.catState === 'pounce' ? 9 : this.catState === 'stalk' ? 5.5 : 0);
      this.cat.update(dt);
    }
    if (this.catRing) { this.catRing.set(this.catX, y + 0.15, this.catZ, 1.6); this.catRing.setColor(this.catState === 'crouch' ? 0x66ff99 : this.catState === 'pounce' ? 0xff4444 : 0xff9a3a); }
    if (this.catOrb) this.catOrb.set(this.catX, y + 0.7, this.catZ, 0.35);
  }

  private updateActive(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.health <= 0) { this.finish(false); return; }
    this.left -= dt;
    if (this.left <= 0) { this.left = 0; this.finish(false); return; }
    this.catAcc += dt;
    while (this.catAcc >= 0.2) { this.catAcc -= 0.2; this.catTick(); } // 5 Hz only
    this.syncCat(dt);
    if (this.catRing) this.catRing.setVisible(true);
    if (this.catOrb) this.catOrb.setVisible(true);
    if (this.lookout) this.lookout.update(dt);
    const cx = CENTERS[this.idx], wy = EAVE[this.idx] - 2.2;
    this.pulse += dt;
    if (this.winMat) this.winMat.emissiveIntensity = 1.4 + Math.sin(this.pulse * 6) * 0.5;
    this.blip.x = cx; this.blip.z = CZ + 6; g.frameBlips.push(this.blip);
    this.gems.forEach((m, i) => { const show = i >= this.idx; if (show !== m.visible) m.setVisible(show); if (show) m.set(CENTERS[i], EAVE[i] - 0.7 + Math.sin(this.pulse * 3 + i) * 0.08, CZ + 6.5, 0.45); });
    const near = !p.vehicle && Math.hypot(p.position.x - cx, p.position.z - (CZ + 6)) < 5 && Math.abs(p.position.y - wy) < 4;
    if (near && this.catState === 'crouch') {
      (g as any).interact?.offer({
        id: 'cat-burglar-case', x: cx, y: wy + 1, z: CZ + 6, r: 5, priority: 5, hold: 1.5,
        label: `Case ${LABELS[this.idx]} - +${PAY.petty} dollars`,
        act: () => this.caseWindow(),
      });
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      const phase = this.catState === 'crouch' ? 'CAT CROUCHED - CASE NOW!' : this.catState === 'pounce' ? 'POUNCE! MOVE!' : 'CAT STALKING - wait for the crouch';
      this.setHud(`CAT BURGLAR  ${Math.ceil(this.left)} s  ·  WINDOW ${Math.min(4, this.idx + 1)}/4 - ${LABELS[this.idx]}  ·  ${phase}`);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (!this.active && Math.hypot(cam.x - CX, cam.z - CZ) > 300) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    if (this.litMat) this.litMat.emissiveIntensity = this.game.gfx.night * 1.6; // night-lit windows, emissive only
    if (this.active) { this.updateActive(dt); return; }
    if (this.lookout && Math.hypot(cam.x + 185, cam.z - (CZ + 13)) < 120) this.lookout.update(dt);
    const p = this.game.player;
    if (!this.open()) {
      this.setHud(Math.hypot(p.position.x - SX, p.position.z - CZ) < 40 ? 'CAT BURGLAR ROOF RUN · open 20:00-03:00' : '');
      return;
    }
    if (p.vehicle || this.game.dead) { this.setHud(''); return; }
    const d = Math.hypot(p.position.x - SX, p.position.z - CZ);
    if (d < 6) {
      (this.game as any).interact?.offer({
        id: 'cat-burglar-start', x: SX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Cat Burglar Roof Run - 4 gems, +${PAY.score} dollars`,
        act: () => this.start(),
      });
      this.setHud(`CAT BURGLAR  ·  4 windows, 2 minutes, finish +${PAY.score} dollars`);
    } else {
      this.setHud('');
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) { this.blip.x = SX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    }
    this.catRing?.setVisible(false); this.catOrb?.setVisible(false);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.rings.forEach((r) => r.remove());
    this.gems.forEach((m) => m.remove());
    this.catRing?.remove(); this.catOrb?.remove();
    this.winMat?.dispose(); this.litMat?.dispose(); this.winMat = null; this.litMat = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.cat = null; this.lookout = null;
    delete (this.game as any).catBurglarRoofRun;
  }
}
