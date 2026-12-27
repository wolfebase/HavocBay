// clearing: 24
// S2566 - Smoke Signal Courier: smoke as writing. Four smoke columns spell a route
// word; a rival douses one column at a time, so you read the sky, run to the letter
// and hold E to re-light it before the message is lost. 10:00-18:00, 4 minutes.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1191, CZ = -1239;
const NEAR = 300;
const RUN_TIME = 240;
const DOUSE_GRACE = 25; // seconds a doused column can wait before the message is lost
const WORDS = ['SMOK', 'FIRE', 'PINE', 'BURN', 'WAVE', 'ROUTE'.slice(0, 4), 'BEAC', 'HARB', 'KITE', 'ASHY'];
const COL_OFF: { x: number; z: number }[] = [
  { x: -14, z: -8 }, { x: -5, z: 10 }, { x: 6, z: -10 }, { x: 15, z: 8 },
];
const SMOKE_COL = 0xe8e2d0;
const SMOKE_DOUSE = 0x4a4a48;

interface Column { x: number; z: number; y: number; letter: string; lit: boolean; douseT: number; board: THREE.Mesh; mat: THREE.MeshBasicMaterial; tex: THREE.CanvasTexture }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

export class SmokeSignalCourier implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private gy = 41.6;
  private columns: Column[] = [];
  private smoke: InstBatch | null = null;
  private rings: InstBatch | null = null;
  private courier: CharacterModel | null = null;
  private courierTx = CX; private courierTz = CZ + 12; private courierFace = 0;
  private word = 'SMOK';
  private banked = 0;
  private lost = 0;
  private timeLeft = RUN_TIME;
  private douseIn = 6;
  private douseCd = 0;
  private best = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03c', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private myTex: THREE.Texture[] = [];

  constructor(private game: Game) {
    (game as any).smokeSignalCourier = this;
    this.group.name = 'smoke-signal-courier';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 41.6 */ }
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-smoke-signal') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildStatics();
    this.buildColumns();
    this.buildPed();
    this.smoke = inst.batch('beam', 4, { owner: this.group, color: SMOKE_COL });
    this.rings = inst.batch('ring', 4, { owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'smoke-signal', name: 'SMOKE SIGNAL', glyph: 'S', bg: '#8a4a1a',
      rows: () => [
        { t: 'Smoke Signal Courier', s: this.active ? `Relit ${this.banked}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s` : (this.open() ? 'Open 10:00-18:00' : 'Closed - 10:00-18:00'), c: '#ffd23f' },
        { t: 'Start a route', s: this.active ? 'Route live' : `Entry ${PAY.petty} dollars - 4 minutes`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private buildStatics() {
    // Merged stone pads, braziers and letter-board poles - one mesh per material.
    const stone: THREE.BufferGeometry[] = [];
    const iron: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    for (const o of COL_OFF) {
      const y = this.yAt(CX + o.x, CZ + o.z);
      const pad = new THREE.CylinderGeometry(1.7, 1.9, 0.18, 12); pad.translate(CX + o.x, y + 0.09, CZ + o.z); stone.push(pad.toNonIndexed());
      const pot = new THREE.CylinderGeometry(0.5, 0.35, 1.0, 10); pot.translate(CX + o.x, y + 0.68, CZ + o.z); iron.push(pot.toNonIndexed());
      const rim = new THREE.CylinderGeometry(0.58, 0.58, 0.12, 10); rim.translate(CX + o.x, y + 1.22, CZ + o.z); iron.push(rim.toNonIndexed());
      const pole = new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6); pole.translate(CX + o.x + 1.25, y + 1.7, CZ + o.z + 0.4); wood.push(pole.toNonIndexed());
      const post = new THREE.BoxGeometry(0.22, 0.5, 0.22); post.translate(CX + o.x + 1.25, y + 0.25, CZ + o.z + 0.4); wood.push(post.toNonIndexed());
    }
    const make = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    make(stone, mats.look('stone'));
    make(iron, mats.std({ color: 0x2e3136, roughness: 0.5, metalness: 0.7 }));
    make(wood, mats.look('darkwood'));
    // Dressing: stall (start), lamp, floodlight, gantry, plus crates and barrels.
    const stallY = this.yAt(CX, CZ + 16);
    props.add(this.group, 'stall', { x: CX, y: stallY, z: CZ + 16, rotY: Math.PI, text: 'SMOKE SIGNAL', color: 0xe08a2a });
    props.add(this.group, 'lamp', { x: CX + 8, y: this.yAt(CX + 8, CZ + 14), z: CZ + 14, color: 0xffc36b });
    props.add(this.group, 'floodlight', { x: CX - 9, y: this.yAt(CX - 9, CZ - 14), z: CZ - 14, rotY: 0.5, color: 0xfff2c0 });
    props.add(this.group, 'gantry', { x: CX, y: this.yAt(CX, CZ - 19), z: CZ - 19, text: 'SMOKE ROUTE', color: 0xe08a2a });
    props.add(this.group, 'crates', { x: CX - 6, y: this.yAt(CX - 6, CZ + 15), z: CZ + 15, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 6, y: this.yAt(CX + 6, CZ + 15), z: CZ + 15, rotY: -0.2, color: 0xb03a2a });
    props.add(this.group, 'cart', { x: CX - 10, y: this.yAt(CX - 10, CZ + 2), z: CZ + 2, rotY: 0.4 });
  }

  private makeLetterTex(letter: string): THREE.CanvasTexture {
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
    const c = cv.getContext('2d');
    if (c) {
      c.fillStyle = '#fbf3df'; c.fillRect(0, 0, 128, 128);
      c.strokeStyle = '#b03a2a'; c.lineWidth = 8; c.strokeRect(6, 6, 116, 116);
      c.fillStyle = '#8a4a1a'; c.font = '700 84px Rajdhani, Arial, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(letter, 64, 70);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.myTex.push(tex);
    return tex;
  }

  private buildColumns() {
    const boardGeo = new THREE.PlaneGeometry(1.5, 1.5);
    this.myGeos.push(boardGeo);
    for (let i = 0; i < 4; i++) {
      const x = CX + COL_OFF[i].x, z = CZ + COL_OFF[i].z, y = this.yAt(x, z);
      const tex = this.makeLetterTex(this.word[i]);
      const mat = mats.uniqueBasic({ map: tex, transparent: false, side: THREE.DoubleSide });
      this.myMats.push(mat);
      const board = new THREE.Mesh(boardGeo, mat);
      board.position.set(x + 1.25, y + 3.35, z + 0.4);
      board.rotation.y = -2.36;
      board.castShadow = false; board.userData.noBatch = true;
      this.group.add(board);
      this.columns.push({ x, z, y, letter: this.word[i], lit: true, douseT: 0, board, mat, tex });
    }
  }

  private setWord(word: string) {
    this.word = word;
    for (let i = 0; i < 4; i++) {
      const c = this.columns[i]; if (!c) continue;
      c.letter = word[i];
      const tex = this.makeLetterTex(word[i]);
      c.mat.map = tex; c.mat.needsUpdate = true;
      c.tex.dispose(); c.tex = tex;
    }
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CX - 2, this.yAt(CX - 2, CZ + 14), CZ + 14);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.courier = m;
  }

  private playSound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* no audio yet */ }
  }

  start(paid?: boolean) {
    if (this.active || this.disposed) return;
    if (paid && !charge(this.game, PAY.petty, 'smoke signal entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.active = true;
    this.banked = 0; this.lost = 0; this.timeLeft = RUN_TIME; this.douseIn = 6; this.douseCd = 0;
    this.setWord(WORDS[Math.floor(Math.random() * WORDS.length)]);
    for (const c of this.columns) { c.lit = true; c.douseT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-signal-courier', text: `Read the smoke word ${this.word} - re-light 4 doused columns in 4 minutes` });
    this.game.hud.toast('SMOKE SIGNAL', `The smoke spells ${this.word} - a rival will douse a letter`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const c of this.columns) { c.lit = true; c.douseT = 0; }
    this.game.bus.emit('mission', { kind: 'abandon', id: 'smoke-signal-courier' });
    this.setHud('');
  }

  cancel() { this.stop(); }

  private relight(c: Column) {
    if (!this.active || c.lit) return;
    c.lit = true; c.douseT = 0; this.banked++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `re-lit smoke letter ${c.letter}` });
    this.game.hud.toast(`LETTER ${c.letter} LIT`, `+${PAY.petty} dollars - ${this.banked}/4`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    if (this.banked >= 4) this.finish();
  }

  private finish() {
    this.active = false;
    const perfect = this.lost === 0;
    const pay = perfect ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: perfect ? 'smoke signal perfect route' : 'smoke signal route complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-signal-courier' });
    this.game.hud.toast(perfect ? 'MESSAGE DELIVERED CLEAN' : 'ROUTE COMPLETE', `+${pay} dollars${perfect ? ' - no message lost' : ` - ${this.lost} message${this.lost === 1 ? '' : 's'} lost`}`);
    if (perfect && 4 > this.best) { this.best = 4; try { localStorage.setItem('havocbay-smoke-signal', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    this.playSound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    for (const c of this.columns) { c.lit = true; c.douseT = 0; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'smoke-signal-courier' });
    this.game.hud.toast('ROUTE LOST', why);
    this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.4);
  }

  private douseOne() {
    const lit = this.columns.filter((c) => c.lit);
    if (!lit.length) return;
    const c = lit[Math.floor(Math.random() * lit.length)];
    c.lit = false; c.douseT = DOUSE_GRACE;
    this.game.hud.toast(`RIVAL DOUSED ${c.letter}`, `Run to that column - ${DOUSE_GRACE}s to save the message`);
    this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.45);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateSmoke(dt: number) {
    if (!this.smoke || !this.rings) return;
    const t = this.game.time;
    for (let i = 0; i < 4; i++) {
      const c = this.columns[i]; if (!c) continue;
      const h = c.lit ? 9 + Math.sin(t * 1.4 + i * 1.7) * 1.6 : 2.2 + Math.sin(t * 3 + i) * 0.4;
      _q.identity(); _p.set(c.x, c.y + 1.2, c.z); _s.set(1.5, h, 1.5);
      _m.compose(_p, _q, _s); this.smoke.setMatrixAt(i, _m);
      this.smoke.setColorAt(i, _col.setHex(c.lit ? SMOKE_COL : SMOKE_DOUSE));
      _s.set(2.3, 1, 2.3); _p.set(c.x, c.y + 0.07, c.z);
      _m.compose(_p, _q, _s); this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(c.lit ? 0xffb03c : 0xff4433));
      this.rings.handles[i].setVisible(this.active);
    }
  }

  private updatePed(dt: number) {
    const m = this.courier; if (!m) return;
    let tx = this.courierTx, tz = this.courierTz;
    if (this.active) {
      const doused = this.columns.find((c) => !c.lit);
      if (doused) { tx = doused.x + 2; tz = doused.z + 2; }
      else { tx = CX - 2 + Math.sin(this.game.time * 0.25) * 5; tz = CZ + 14 + Math.cos(this.game.time * 0.2) * 3; }
    }
    const pos = m.object.position;
    const dx = tx - pos.x, dz = tz - pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.6) { try { m.play('idle', 0.2); } catch { /* not ready */ } }
    else {
      const speed = this.active ? 3.2 : 1.6;
      pos.x += (dx / dist) * speed * dt; pos.z += (dz / dist) * speed * dt;
      pos.y = this.yAt(pos.x, pos.z);
      this.courierFace = Math.atan2(dx, dz);
      m.object.rotation.y = this.courierFace;
      try { m.locomote(speed); } catch { /* not ready yet */ }
    }
    m.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail('Out of time - the message faded'); return; }
      this.douseIn -= d;
      if (this.douseIn <= 0) { this.douseOne(); this.douseIn = 17 + Math.random() * 11; }
      for (const c of this.columns) {
        if (c.lit) continue;
        c.douseT -= d;
        if (c.douseT <= 0) {
          this.lost++;
          const took = takeUpTo(this.game, PAY.petty, 'smoke message lost');
          try { this.game.wanted.addHeat(20); } catch { /* heat optional */ }
          c.lit = true; c.douseT = 0;
          this.game.hud.toast(`MESSAGE LOST - ${c.letter}`, `-${took} dollars and 20 heat - the word was ${this.word}`);
          this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.5);
        }
      }
      const target = this.columns.find((c) => !c.lit) ?? this.columns[0];
      if (target) { this.blip.x = target.x; this.blip.z = target.z; this.blip.color = target.lit ? '#ffb03c' : '#ff4433'; this.game.frameBlips.push(this.blip); }
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead) {
        for (const c of this.columns) {
          if (c.lit) continue;
          if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 16) {
            (this.game as any).interact?.offer({ id: `smoke-signal-${c.letter}`, x: c.x, y: c.y + 1, z: c.z, r: 4, priority: 7, hold: 1.5, label: `Hold to re-light ${c.letter} - +${PAY.petty} dollars`, act: () => this.relight(c) });
          }
        }
      }
      const shown = this.word.split('').map((ch, i) => (this.columns[i]?.lit ? ch : '_')).join('');
      this.setHud(`SMOKE ${shown} - relit ${this.banked}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
    } else {
      const p = this.game.player.position;
      const nearStall = (p.x - CX) ** 2 + (p.z - (CZ + 16)) ** 2 < 900;
      this.setHud(this.open() && nearStall ? `SMOKE SIGNAL - spells ${this.word} - 10:00 to 18:00 - entry ${PAY.petty} dollars` : '');
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 16)) ** 2 < 49) {
        (this.game as any).interact?.offer({ id: 'smoke-signal-start', x: CX, y: this.gy + 1, z: CZ + 16, r: 7, priority: 5, hold: 1.5, label: `Start smoke route - ${PAY.petty} dollars entry - spells ${this.word}`, act: () => this.start(true) });
      }
    }
    this.updateSmoke(d);
    this.updatePed(d);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      word: this.word,
      banked: this.banked,
      lost: this.lost,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      columns: this.columns.length,
      hasCourier: !!this.courier,
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.smoke?.dispose(); this.smoke = null;
    this.rings?.dispose(); this.rings = null;
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const t of this.myTex) t.dispose();
    this.hud?.remove();
    delete (this.game as any).smokeSignalCourier;
  }
}
