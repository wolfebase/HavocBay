import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1036, CZ = 18, GY = 4.1, NEAR = 300, RUN_S = 240;
const OPEN_H = 18, CLOSE_H = 23;
const BX = CX - 14, BZ = CZ;
const ROW_Z = [CZ - 12, CZ - 4, CZ + 4, CZ + 12];
const ROW_NAME = ['VOLT', 'SURGE', 'NEON', 'PULSE'];
const ROW_COL = [0xffd23f, 0x35e0ff, 0xff4fd8, 0x3cdc5a];
const CAB_X: ReadonlyArray<readonly number[]> = [[CX - 8, CX - 3], [CX + 3, CX + 8], [CX - 6], [CX + 6]];
const BONUS_X = CX + 11;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}

export class BreakerArcade implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private left = 0;
  private sel = 0;
  private lit = [true, true, true, true];
  private everDark = [false, false, false, false];
  private banked = [false, false, false, false];
  private lost = [false, false, false, false];
  private jobPaid = false;
  private dirty = true;
  private panelShown = false;
  private cabinets!: InstBatch;
  private strips!: InstBatch;
  private switches: InstHandle[] = [];
  private bonus: InstHandle[] = [];
  private bonusRings: InstHandle[] = [];
  private boardRing!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private panel: HTMLDivElement | null = null;
  private panelBtns: HTMLButtonElement[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).breakerArcade = this;
    this.group.name = 'breaker-arcade';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildPanel();
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const padGeo = new THREE.CircleGeometry(26, 44).rotateX(-Math.PI / 2);
    this.myGeos.push(padGeo);
    const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x3d4148, roughness: 0.95 }));
    pad.position.set(CX, GY - 0.03, CZ); pad.receiveShadow = true;
    pad.matrixAutoUpdate = false; pad.updateMatrix();
    this.group.add(pad);
    this.buildCabinetKind();
    this.cabinets = inst.batch('breaker-cabinet', 6, { owner: this.group });
    let idx = 0;
    for (let r = 0; r < 4; r++) for (const x of CAB_X[r]) {
      _q.setFromAxisAngle(_up, -Math.PI / 2);
      _m.compose(_p.set(x, GY, ROW_Z[r]), _q, _s.set(1, 1, 1));
      this.cabinets.setMatrixAt(idx, _m);
      this.cabinets.setColorAt(idx, _c.setHex(0xffffff));
      idx++;
    }
    this.strips = inst.batch('box', 4, { owner: this.group });
    for (let r = 0; r < 4; r++) {
      _m.makeTranslation(CX, GY + 3.1, ROW_Z[r]);
      _s.set(17, 0.22, 0.22); _q.identity();
      _m.compose(_p.set(CX, GY + 3.1, ROW_Z[r]), _q, _s);
      this.strips.setMatrixAt(r, _m);
      this.strips.setColorAt(r, _c.setHex(ROW_COL[r]));
      props.add(this.group, 'neon', { x: CX - 12, y: GY + 3.1, z: ROW_Z[r], rotY: -Math.PI / 2, text: ROW_NAME[r], color: ROW_COL[r] });
      this.bonus.push(inst.add('box', { x: BONUS_X, y: GY + 0.9, z: ROW_Z[r], sx: 1.1, sy: 1.8, sz: 0.8, color: 0xffc400, owner: this.group, visible: false }));
      this.bonusRings.push(inst.add('ring', { x: BONUS_X, y: GY + 0.07, z: ROW_Z[r], scale: 1.6, color: 0xffc400, owner: this.group, visible: false }));
    }
    this.buildBoard();
    this.boardRing = inst.add('ring', { x: BX, y: GY + 0.07, z: BZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'stall', { x: BX, y: GY, z: BZ + 8, rotY: Math.PI / 2, text: 'BREAKER ARCADE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 13, y: GY, z: CZ - 9, rotY: -0.4, color: 0xf0b01c });
    props.add(this.group, 'floodlight', { x: CX + 13, y: GY, z: CZ + 9, rotY: -2.4, color: 0xf0b01c });
    props.add(this.group, 'crates', { x: CX - 18, y: GY, z: CZ - 6, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'cones', { x: CX - 18, y: GY, z: CZ + 12, rotY: Math.PI / 2, color: 0xff5533 });
    this.refreshVisuals();
  }

  private buildCabinetKind() {
    if (inst.hasKind('breaker-cabinet')) return;
    const parts = [
      part(new THREE.BoxGeometry(1.1, 1.7, 0.55), 0x23262e, 0, 0.85, 0),
      part(new THREE.BoxGeometry(1.2, 0.18, 0.62), 0xffd23f, 0, 1.78, 0),
      part(new THREE.BoxGeometry(0.85, 0.62, 0.06), 0x7fe8ff, 0, 1.28, 0.3),
      part(new THREE.BoxGeometry(1.2, 0.12, 0.7), 0x111318, 0, 0.06, 0),
      part(new THREE.BoxGeometry(0.6, 0.5, 0.08), 0xff4fd8, 0, 0.62, 0.3),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    inst.defineKind('breaker-cabinet', geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.25 }), 2);
  }

  private buildBoard() {
    const parts = [
      part(new THREE.BoxGeometry(1.5, 2.2, 0.6), 0x2b3038, 0, 1.1, 0),
      part(new THREE.BoxGeometry(1.65, 0.14, 0.72), 0xffd23f, 0, 2.27, 0),
      part(new THREE.BoxGeometry(1.2, 0.5, 0.05), 0x7fe8ff, 0, 1.85, 0.33),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const board = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
    board.position.set(BX, GY, BZ);
    board.rotation.y = Math.PI / 2;
    board.castShadow = false; board.receiveShadow = true;
    this.group.add(board);
    for (let i = 0; i < 4; i++) {
      this.switches.push(inst.add('box', {
        x: BX - 1.1 + i * 0.55, y: GY + 1.35, z: BZ + 0.36, sx: 0.28, sy: 0.45, sz: 0.12,
        color: ROW_COL[i], owner: this.group,
      }));
    }
  }

  private buildPanel() {
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'display:none;pointer-events:none;text-align:center;font:700 14px Rajdhani,sans-serif;color:#ffd98a';
    const label = document.createElement('div');
    label.textContent = 'FUSE';
    label.style.cssText = 'text-shadow:0 2px 4px #000;margin-bottom:4px';
    this.panel.appendChild(label);
    for (let i = 0; i < 4; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.cssText = 'pointer-events:auto;margin:0 3px;padding:8px 10px;border-radius:8px;border:1px solid #ffd23f;background:rgba(20,20,26,.85);color:#ffd98a;font:700 14px Rajdhani,sans-serif';
      b.textContent = `${i + 1} ${ROW_NAME[i]}`;
      const idx = i;
      b.addEventListener('click', () => { if (this.running) { this.sel = idx; this.dirty = true; this.refreshPanel(); } });
      this.panel.appendChild(b);
      this.panelBtns.push(b);
    }
    this.game.hud.region('bc').appendChild(this.panel);
  }

  private refreshPanel() {
    for (let i = 0; i < 4; i++) {
      const b = this.panelBtns[i]; if (!b) continue;
      const active = i === this.sel;
      b.style.background = active ? 'rgba(255,210,63,.9)' : 'rgba(20,20,26,.85)';
      b.style.color = active ? '#111' : '#ffd98a';
      b.textContent = `${i + 1} ${ROW_NAME[i]} ${this.lit[i] ? 'LIT' : 'DARK'}`;
    }
  }

  private refreshVisuals() {
    if (!this.strips || !this.switches.length) return;
    for (let i = 0; i < 4; i++) {
      this.strips.setColorAt(i, _c.setHex(this.lit[i] ? ROW_COL[i] : 0x1c1c24));
      this.switches[i].setColor(this.sel === i ? 0xffffff : this.lit[i] ? ROW_COL[i] : 0x33333c);
      const showBonus = this.running && !this.lit[i] && !this.banked[i] && !this.lost[i];
      this.bonus[i].setVisible(showBonus);
      this.bonusRings[i].setVisible(showBonus);
      this.bonusRings[i].setColor(this.banked[i] ? 0x3cdc5a : 0xffc400);
    }
    this.dirty = false;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.left = RUN_S; this.sel = 0;
    this.lit = [true, true, true, true];
    this.everDark = [false, false, false, false];
    this.banked = [false, false, false, false];
    this.lost = [false, false, false, false];
    this.jobPaid = false; this.dirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'breaker-arcade', text: 'Pull fuses, bank the dark bonuses, restore in the right order' });
    this.game.hud.toast('BREAKER ARCADE', 'Pull a fuse - the dark row hides a bonus machine');
    this.setHud(`BREAKER 0/4 banked - ${RUN_S}s`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.lit = [true, true, true, true];
    this.dirty = true;
    this.setHud('');
    this.setPanel(false);
  }

  busy(): boolean { return this.running; }

  private tryStart() {
    if (!this.openNow()) { this.game.hud.toast('BREAKER ARCADE CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'breaker arcade entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.start();
  }

  private toggleFuse(i: number) {
    if (!this.running) return;
    const p = this.game.player.position;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p });
    if (this.lit[i]) {
      this.lit[i] = false; this.everDark[i] = true;
      this.game.wanted.addHeat(12);
      this.game.hud.toast(`FUSE ${ROW_NAME[i]} PULLED`, 'The row is dark - find the gold bonus machine');
      if (this.everDark.every(Boolean) && !this.jobPaid) {
        this.jobPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'all 4 rows darkened' });
        this.game.hud.toast('ALL 4 ROWS DARK', `+${PAY.job} dollars`);
      }
    } else {
      this.lit[i] = true;
      if (!this.banked[i] && !this.lost[i]) {
        this.lost[i] = true;
        const took = takeUpTo(this.game, PAY.petty, 'early fuse restore');
        this.game.hud.toast(`RESTORED EARLY`, took > 0 ? `-${PAY.petty} dollars - bonus lost` : 'Bonus lost - restored early');
      } else {
        this.game.hud.toast(`FUSE ${ROW_NAME[i]} RESTORED`, this.banked[i] ? 'Bonus banked' : 'Row lit again');
      }
      if (this.banked.every(Boolean) && this.lit.every(Boolean)) this.finishScore();
      else this.dirty = true;
      return;
    }
    this.dirty = true;
  }

  private bankBonus(i: number) {
    if (!this.running || this.lit[i] || this.banked[i] || this.lost[i]) return;
    this.banked[i] = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `bonus machine ${ROW_NAME[i]}` });
    this.game.hud.toast(`BONUS BANKED - ${ROW_NAME[i]}`, `+${PAY.petty} dollars  ${this.banked.filter(Boolean).length}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: this.game.player.position });
    this.dirty = true;
  }

  private finishScore() {
    this.jobPaid = true;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'all 4 rows banked, last fuse last' });
    this.game.hud.toast('PERFECT POWER PLAY', `+${PAY.score} dollars - every bonus banked, last fuse last`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'breaker-arcade' });
    this.stop();
  }

  private endTimeout() {
    const bankedN = this.banked.filter(Boolean).length;
    this.game.hud.toast('TIME UP', `${bankedN}/4 bonuses banked`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'breaker-arcade' });
    this.stop();
  }

  private setPanel(show: boolean) {
    if (show === this.panelShown || !this.panel) return;
    this.panelShown = show;
    this.panel.style.display = show ? '' : 'none';
    if (show) this.refreshPanel();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.panelShown) this.setPanel(false); return; }
    const d = Math.min(dt, 0.05);
    if (this.dirty) this.refreshVisuals();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearBoard = (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 81;
    if (!this.running) {
      this.setPanel(false);
      if (onFoot && nearBoard && this.openNow()) {
        (this.game as any).interact?.offer({
          id: 'breaker-arcade-entry', x: BX, y: GY + 1, z: BZ, r: 5, priority: 4, hold: 1,
          label: `Breaker Arcade - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.endTimeout(); return; }
    if (onFoot) {
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('ArrowLeft')) { this.sel = (this.sel + 3) % 4; this.dirty = true; this.refreshPanel(); }
      if (this.game.input.pressed('KeyD') || this.game.input.pressed('ArrowRight')) { this.sel = (this.sel + 1) % 4; this.dirty = true; this.refreshPanel(); }
      if (nearBoard) {
        const i = this.sel;
        (this.game as any).interact?.offer({
          id: 'breaker-arcade-fuse', x: BX, y: GY + 1, z: BZ, r: 5, priority: 7, hold: 1,
          label: this.lit[i] ? `Hold to pull fuse ${i + 1} ${ROW_NAME[i]}` : `Hold to restore fuse ${i + 1} ${ROW_NAME[i]}`,
          act: () => this.toggleFuse(i),
        });
      }
      for (let i = 0; i < 4; i++) {
        if (this.lit[i] || this.banked[i] || this.lost[i]) continue;
        if ((p.x - BONUS_X) ** 2 + (p.z - ROW_Z[i]) ** 2 < 12.25) {
          const idx = i;
          (this.game as any).interact?.offer({
            id: `breaker-arcade-bonus-${i}`, x: BONUS_X, y: GY + 1, z: ROW_Z[i], r: 3.5, priority: 8, hold: 1,
            label: `Bank the dark bonus - ${PAY.petty} dollars`,
            act: () => this.bankBonus(idx),
          });
        }
      }
    }
    this.setPanel(onFoot && nearBoard);
    const darkN = this.lit.filter((l) => !l).length;
    this.setHud(`BREAKER ${this.banked.filter(Boolean).length}/4 banked - ${darkN} dark - ${Math.ceil(this.left)}s`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, sel: this.sel,
      lit: [...this.lit], banked: [...this.banked], open: this.openNow(),
      timeLeft: Math.ceil(this.left), cabinets: 6, rows: 4,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.cabinets?.dispose();
    this.strips?.dispose();
    for (const h of this.switches) h.remove();
    for (const h of this.bonus) h.remove();
    for (const h of this.bonusRings) h.remove();
    this.boardRing?.remove();
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    this.panel?.remove();
    delete (this.game as any).breakerArcade;
  }
}
