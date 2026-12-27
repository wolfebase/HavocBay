import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -82, CZ = 246;
const NEAR = 280;
const PED_NEAR = 130;
const FLIP_COST = 150;
const SHIFT_T = 240;
const OPEN_H = 17, CLOSE_H = 23;

const POSTS: ReadonlyArray<readonly [number, number]> = [[-71, 257], [-71, 235], [-93, 235]]; // sidewalk corners: 11 m off both road lines
const WAYPOINTS: ReadonlyArray<readonly [number, number]> = [[-71, 257], [-71, 235], [-93, 235], [-93, 257]];
const COLORS: Record<string, number> = { gang: 0xb030ff, shops: 0xffd27a, none: 0x888888 };

interface Ped {
  model: CharacterModel;
  x: number; z: number;
  tx: number; tz: number;
  speed: number;
  pause: number;
  wp: number;
}

export class CornerTurfChoice implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private side: '' | 'gang' | 'shops' = '';
  private choosing = false;
  private choiceSeq = 0;
  private shift = false;
  private shiftT = 0;
  private done: boolean[] = [false, false, false];
  private peds: Ped[] = [];
  private lampMat = mats.unique({ color: 0x332222, emissive: 0x888888, emissiveIntensity: 1.2, roughness: 0.5 });
  private cornerRing!: InstHandle;
  private cornerBeam!: InstHandle;
  private disc!: InstHandle;
  private postRings: InstHandle[] = [];
  private postPoles: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 0;
  private savedSide = '';

  constructor(private game: Game) {
    (game as any).cornerTurfChoice = this;
    this.group.name = 'corner-turf-choice';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.cornerRing = inst.add('ring', { x: -71, y: 0.06, z: 257, scale: 3, color: 0x888888, owner: this.group });
    this.cornerBeam = inst.add('beam', { x: -71, y: 0, z: 257, sx: 1, sy: 14, sz: 1, color: 0x888888, owner: this.group, visible: false });
    this.disc = inst.add('disc', { x: -93, y: 0.04, z: 257, scale: 5, color: 0x888888, owner: this.group });
    POSTS.forEach(([x, z]) => {
      this.postRings.push(inst.add('ring', { x, y: 0.06, z, scale: 1.8, color: 0xffd23f, owner: this.group, visible: false }));
      this.postPoles.push(inst.add('pole', { x, y: 0, z, sx: 0.12, sy: 2.6, sz: 0.12, color: 0xffd23f, owner: this.group, visible: false }));
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.loadSide();
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.shift || this.choosing; }
  start(): void {
    if (this.side) { if (this.isOpen() && !this.shift) this.startShift(); }
    else void this.openChoice(false);
  }
  stop(): void {
    this.choiceSeq++;
    this.choosing = false;
    if (this.shift) {
      this.shift = false;
      this.game.bus.emit('mission', { kind: 'abandon', id: 'corner-turf' });
      this.game.hud.toast('CORNER SHIFT OVER', 'The posts went quiet.');
    }
    this.done = [false, false, false];
    this.refreshPosts();
  }

  private loadSide() {
    try {
      const s = localStorage.getItem('havocbay-corner-turf-side');
      if (s === 'gang' || s === 'shops') this.side = s;
      this.savedSide = this.side;
    } catch { /* first run */ }
    this.applySide();
  }
  private saveSide() {
    this.savedSide = this.side;
    try { localStorage.setItem('havocbay-corner-turf-side', this.side); } catch { /* private mode */ }
  }

  private buildKit() {
    const dark: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
      const geo = g.toNonIndexed();
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      geo.applyQuaternion(q);
      geo.translate(x, y, z);
      dark.push(geo);
    };
    for (const [px, pz] of POSTS) {
      add(new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6), px, 2.2, pz);
      add(new THREE.BoxGeometry(1.6, 0.08, 0.08), px, 4.3, pz, px === -93 ? Math.PI / 2 : 0);
    }
    add(new THREE.BoxGeometry(4.6, 1.1, 0.12), POSTS[0][0], 3.6, POSTS[0][1]);
    add(new THREE.BoxGeometry(0.12, 3.4, 0.12), POSTS[0][0] - 1.8, 1.7, POSTS[0][1]);
    add(new THREE.BoxGeometry(0.12, 3.4, 0.12), POSTS[0][0] + 1.8, 1.7, POSTS[0][1]);
    add(new THREE.BoxGeometry(0.12, 3.8, 0.12), POSTS[1][0], 1.9, POSTS[1][1]);
    add(new THREE.BoxGeometry(0.12, 3.8, 0.12), POSTS[2][0], 1.9, POSTS[2][1]);
    add(new THREE.BoxGeometry(1.4, 0.7, 1.4), -69.5, 0.35, 258); // 12.5 m off x=-82, 12 m off z=246
    add(new THREE.BoxGeometry(1.4, 0.7, 1.4), -94, 0.35, 257); // 12 m off x=-82, 11 m off z=246
    const darkGeo = mergeGeometries(dark, false);
    dark.forEach((g) => g.dispose());
    if (darkGeo) {
      const mesh = new THREE.Mesh(darkGeo, mats.std({ color: 0x2a2e35, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lit: THREE.BufferGeometry[] = [];
    const addLit = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
      const geo = g.toNonIndexed();
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      geo.applyQuaternion(q);
      geo.translate(x, y, z);
      lit.push(geo);
    };
    for (const [px, pz] of POSTS) {
      addLit(new THREE.SphereGeometry(0.32, 8, 6), px, 4.45, pz);
    }
    addLit(new THREE.BoxGeometry(4.3, 0.95, 0.06), POSTS[0][0], 3.6, POSTS[0][1]);
    addLit(new THREE.BoxGeometry(1.1, 0.55, 0.05), POSTS[1][0], 3.9, POSTS[1][1]);
    addLit(new THREE.BoxGeometry(1.1, 0.55, 0.05), POSTS[2][0], 3.9, POSTS[2][1]);
    const litGeo = mergeGeometries(lit, false);
    lit.forEach((g) => g.dispose());
    if (litGeo) {
      const mesh = new THREE.Mesh(litGeo, this.lampMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private applySide() {
    const c = COLORS[this.side] ?? COLORS.none;
    this.lampMat.emissive.setHex(c);
    this.lampMat.color.setHex(this.side ? 0x222222 : 0x332222);
    this.cornerRing.setColor(c);
    this.cornerBeam.setColor(c);
    this.disc.setColor(c);
    this.buildPeds();
  }

  private buildPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    const kind = this.side === 'gang' ? 'gang' : this.side === 'shops' ? 'business' : 'casual';
    for (let i = 0; i < 6; i++) {
      const wp = WAYPOINTS[i % WAYPOINTS.length];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook(kind, i % 2 === 1, () => 0.17 + i * 0.11));
      model.object.position.set(wp[0], 0, wp[1]);
      this.group.add(model.object);
      const ped: Ped = {
        model, x: wp[0], z: wp[1],
        tx: WAYPOINTS[(i + 1) % WAYPOINTS.length][0], tz: WAYPOINTS[(i + 1) % WAYPOINTS.length][1],
        speed: this.side === 'gang' ? 0.7 : 1.4, pause: 0, wp: (i + 1) % WAYPOINTS.length,
      };
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.peds.push(ped);
    }
  }

  private stepPeds(dt: number) {
    for (const p of this.peds) {
      if (p.pause > 0) { p.pause -= dt; p.model.locomote(0); p.model.update(dt); continue; }
      const dx = p.tx - p.x, dz = p.tz - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.4) {
        p.wp = (p.wp + 1) % WAYPOINTS.length;
        p.tx = WAYPOINTS[p.wp][0]; p.tz = WAYPOINTS[p.wp][1];
        if (this.side === 'gang') p.pause = 2 + (p.x * 0.13 + p.z * 0.07) % 3;
        continue;
      }
      const step = Math.min(dist, p.speed * dt);
      p.x += (dx / dist) * step; p.z += (dz / dist) * step;
      p.model.object.position.set(p.x, 0, p.z);
      p.model.object.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(p.speed);
      p.model.update(dt);
    }
  }

  private async openChoice(flip: boolean) {
    if (this.choosing || this.disposed) return;
    const seq = ++this.choiceSeq;
    this.choosing = true;
    const dlg = (this.game as any).dialogue;
    if (!dlg || typeof dlg.play !== 'function') {
      if (seq !== this.choiceSeq) return;
      this.choosing = false;
      this.setSide(flip && this.side ? (this.side === 'gang' ? 'shops' : 'gang') : 'gang', flip);
      return;
    }
    let pick: string | null = null;
    try {
      const choices: { label: string; value: string }[] = [
        { label: 'Back the crew', value: 'gang' },
        { label: 'Back the shops', value: 'shops' },
      ];
      if (flip) choices.push({ label: `Keep backing ${this.side === 'gang' ? 'the crew' : 'the shops'}`, value: 'keep' });
      pick = await dlg.play([
        { who: 'marisol', text: 'This corner has two flags and one street. The crew wants it loud; the shops want it safe. You pick who paints the lamps.' },
        { who: 'player', text: 'What does each side pay?', choice: choices },
      ]);
    } catch { pick = null; }
    if (seq !== this.choiceSeq || this.disposed) return;
    this.choosing = false;
    if (pick === 'keep') { this.game.hud.toast('STILL YOUR CORNER', this.side === 'gang' ? 'Crew colours stay up.' : 'Shop colours stay up.'); return; }
    if (pick !== 'gang' && pick !== 'shops') return;
    if (flip && this.side && pick !== this.side) this.setSide(pick, true);
    else if (!this.side) this.setSide(pick, false);
    else this.game.hud.toast('ALREADY BACKING THEM', pick === 'gang' ? 'The crew holds the corner.' : 'The shops hold the corner.');
  }

  private setSide(pick: 'gang' | 'shops', flip: boolean) {
    if (flip) {
      if (this.game.player.cash < FLIP_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${FLIP_COST} dollars to flip the corner`); return; }
      this.game.bus.emit('cash', { amount: -FLIP_COST, reason: 'flip corner side' });
    }
    this.side = pick;
    this.saveSide();
    this.applySide();
    this.game.bus.emit('mission', { kind: 'start', id: 'corner-turf', text: pick === 'gang' ? 'Crew colours on the corner' : 'Shop colours on the corner' });
    this.game.hud.toast(pick === 'gang' ? 'CREW CORNER' : 'SHOP CORNER', pick === 'gang' ? 'Bigger pay, more police. The street remembers.' : 'Steadier pay, quieter heat. The street remembers.');
    this.sound();
  }

  private startShift() {
    if (this.shift || !this.side || !this.isOpen() || this.game.player.vehicle || this.game.dead) return;
    this.shift = true;
    this.shiftT = SHIFT_T;
    this.done = [false, false, false];
    this.refreshPosts();
    this.game.bus.emit('mission', { kind: 'start', id: 'corner-turf-shift', text: 'Work 3 corner posts' });
    this.game.hud.toast('CORNER SHIFT', this.side === 'gang' ? '3 posts. Crew bonus, police will notice.' : '3 posts. Shop bonus: quiet and steady.');
    this.sound();
  }

  private refreshPosts() {
    POSTS.forEach((_, i) => {
      const on = this.shift && !this.done[i];
      this.postRings[i].setVisible(on);
      this.postPoles[i].setVisible(on);
      if (on) { this.postRings[i].setColor(this.side === 'gang' ? 0xb030ff : 0xffd27a); this.postPoles[i].setColor(this.side === 'gang' ? 0xb030ff : 0xffd27a); }
    });
  }

  private workPost(i: number) {
    if (!this.shift || this.done[i]) return;
    this.done[i] = true;
    this.sound();
    this.game.hud.toast(`POST ${this.done.filter(Boolean).length}/3`, 'Corner held.');
    if (this.done.every(Boolean)) this.finishShift();
    else this.refreshPosts();
  }

  private finishShift() {
    const gang = this.side === 'gang';
    const pay = Math.round(PAY.job * (gang ? 1.6 : 0.85));
    this.shift = false;
    this.refreshPosts();
    this.game.bus.emit('cash', { amount: pay, reason: gang ? 'corner turf crew shift' : 'corner turf shop shift' });
    if (gang) {
      try { this.game.wanted?.addHeat?.(30); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'corner-turf', heat: 0, position: this.game.player.position.clone() });
    } else {
      try { const w = this.game.wanted as unknown as { heat: number } | undefined; if (w) w.heat = Math.max(0, w.heat - 40); } catch { /* wanted optional */ }
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'corner-turf-shift' });
    this.game.hud.toast('SHIFT PAID', `+${pay} dollars${gang ? ' - police noticed' : ' - heat cooled'}`);
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(-71, 1, 257) }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private tick1Hz() {
    try {
      const s = localStorage.getItem('havocbay-corner-turf-side');
      if ((s === 'gang' || s === 'shops' || s === '') && s !== this.savedSide && !this.choosing) {
        this.side = s === '' ? '' : (s as 'gang' | 'shops');
        this.savedSide = s;
        this.applySide();
      }
    } catch { /* private mode */ }
    if (this.shift && !this.isOpen()) { this.game.hud.toast('CORNER CLOSED', 'Shifts run 17:00-23:00'); this.stop(); }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.cornerBeam.setVisible(this.choosing || (this.shift && this.isOpen()));
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) this.stepPeds(dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const p = this.game.player.position;
    const distCorner = (p.x + 71) ** 2 + (p.z - 257) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.shift) {
      this.shiftT -= dt;
      if (this.shiftT <= 0) { this.game.hud.toast('SHIFT OVER', 'The posts went cold.'); this.stop(); return; }
      this.setHud(`CORNER ${this.done.filter(Boolean).length}/3 - ${Math.ceil(this.shiftT)}s - ${this.side === 'gang' ? 'crew bonus' : 'shop bonus'}`);
      const next = this.done.findIndex((d) => !d);
      if (next >= 0) { this.blip.x = POSTS[next][0]; this.blip.z = POSTS[next][1]; this.game.frameBlips.push(this.blip); }
      if (onFoot) POSTS.forEach(([x, z], i) => {
        if (!this.done[i] && (p.x - x) ** 2 + (p.z - z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: `corner-turf-post-${i}`, x, y: 1, z, r: 4, priority: 4, hold: 1.2, label: `Work post ${i + 1} of 3`, act: () => this.workPost(i) });
        }
      });
      return;
    }
    if (onFoot && distCorner < 36) {
      const open = this.isOpen();
      if (!this.side) {
        (this.game as any).interact?.offer({ id: 'corner-turf-choice', x: -71, y: 1, z: 257, r: 4, priority: 4, label: open ? 'Decide the corner - crew or shops?' : 'Decide the corner 17:00-23:00', act: () => { if (open) void this.openChoice(false); else this.game.hud.toast('CORNER CLOSED', 'The choice opens 17:00-23:00'); } });
        this.setHud(open ? 'CORNER TURF - crew or shops?' : 'CORNER TURF 17:00-23:00');
      } else {
        if (open) {
          (this.game as any).interact?.offer({ id: 'corner-turf-shift', x: -71, y: 1, z: 257, r: 4, priority: 4, label: `Work the corner - 3 posts, ${this.side === 'gang' ? 'crew bonus' : 'shop bonus'}`, act: () => this.startShift() });
          (this.game as any).interact?.offer({ id: 'corner-turf-flip', x: -71, y: 1, z: 257, r: 4, priority: 3, label: `Flip sides - ${FLIP_COST} dollars`, act: () => void this.openChoice(true) });
        }
        this.setHud(open ? `${this.side === 'gang' ? 'CREW' : 'SHOP'} CORNER - work 3 posts` : `${this.side === 'gang' ? 'CREW' : 'SHOP'} CORNER - closed until 17:00`);
      }
    } else this.setHud('');
  }

  debug() {
    return { active: this.side !== '' || this.shift || this.choosing, visible: this.group.visible, side: this.side || 'none', shift: this.shift, posts: this.done.filter(Boolean).length, peds: this.peds.length, open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    this.cornerRing.remove(); this.cornerBeam.remove(); this.disc.remove();
    for (const h of this.postRings) h.remove();
    for (const h of this.postPoles) h.remove();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).cornerTurfChoice;
  }
}
