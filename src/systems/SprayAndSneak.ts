import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { canvasTex } from '../world/Materials';
import { props } from '../render/PropKit';

const CX = 68, CZ = -152;
const NEAR = 350;
const RUN_TIME = 240;
const HOLD = 2;
const SWEEP_PERIOD = 20;
const SWEEP_LEN = 5;
const SWEEP_COST = 10;
const CATCH_DIST = 3;
const CATCH_COST = 10;
const CATCH_CD = 5;
const RIVAL_PERIOD = 60;
const TAG_COLORS = [0xff4a5a, 0xffd23f, 0x2ab8c8, 0x8aff5a];
const RIVAL_COLOR = 0xff3355;

interface Wall {
  x: number; z: number; nx: number; nz: number;
  ax: number; az: number;
  decal: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  rivalPainted: boolean;
}

export class SprayAndSneak implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'active' = 'idle';
  private walls: Wall[] = [];
  private blip: Blip = { x: CX, z: CZ + 26, color: '#ffd23f', size: 9 };
  private ring!: InstHandle;
  private beam!: InstHandle;
  private rival: CharacterModel | null = null;
  private rivalWp = 0;
  private rivalCd = 0;
  private idx = 0;
  private timeLeft = RUN_TIME;
  private sweepT = 0;
  private rivalT = RIVAL_PERIOD;
  private wins = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private myTex: THREE.Texture[] = [];
  private cols: RAPIER.Collider[] = [];
  private runCols: RAPIER.Collider[] = [];

  constructor(private game: Game) {
    (game as any).sprayAndSneak = this;
    this.group.name = 'spray-and-sneak';
    this.runGroup.name = 'spray-and-sneak-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.runGroup);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-spray-sneak') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    this.buildKit();
    this.buildWalls();
    this.buildRival();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sy: 11, color: 0xff8800, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.end(false, 'Busted - the rival crew dragged you off'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'spray-sneak', name: 'SPRAY & SNEAK', glyph: 'S', bg: '#5e1a6e', rows: () => [
          { t: 'The alley walls', s: this.state === 'active' ? `Run live - wall ${this.idx + 1}/4, ${Math.max(0, Math.ceil(this.timeLeft))}s left` : `Open 19:00-01:00 - 4 walls, gig pays ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a tag run', s: `19:00-01:00 - ${PAY.petty} dollars a wall`, act: () => { if (this.open()) this.start(); } },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 1;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildKit() {
    const main: THREE.BufferGeometry[] = [];
    const accent: THREE.BufferGeometry[] = [];
    const runMain: THREE.BufferGeometry[] = [];
    const runAccent: THREE.BufferGeometry[] = [];
    // Four freestanding walls on the x = 70 pavement (12 m west of street x = 82,
    // north of street z = -164), all facing west toward the plaza. Only the
    // first wall stays up when idle (brick, with real graffiti); the other
    // three are run-only.
    const defs: Array<[number, number]> = [
      [70, -130], [70, -138], [70, -146], [70, -154],
    ];
    defs.forEach(([x, z], i) => {
      const m = i === 0 ? main : runMain;
      const a = i === 0 ? accent : runAccent;
      this.box(m, 0.5, 3.4, 9, x, 1.7, z);
      this.box(m, 0.7, 0.5, 9.4, x, 3.55, z);
      this.box(a, 0.6, 0.18, 9, x + (i ? 0.35 : -0.35), 2.9, z);
      this.box(a, 0.35, 5.4, 0.35, x + (i ? 1.2 : -1.2), 2.7, z);
      this.box(a, 0.7, 0.45, 0.7, x + (i ? 1.2 : -1.2), 5.6, z);
      this.box(m, 0.4, 1.1, 0.4, x, 0.55, z - 4.5);
      this.box(m, 0.4, 1.1, 0.4, x, 0.55, z + 4.5);
    });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 28 });
    props.add(this.group, 'crates', { x: CX + 4, z: CZ + 31, rotY: 0.3, color: 0x8a6a40 });
    const merged = mergeGeometries(main, false);
    main.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8f4a38, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const am = mergeGeometries(accent, false);
    accent.forEach((g) => g.dispose());
    if (am) {
      this.myGeos.push(am);
      const mesh = new THREE.Mesh(am, mats.std({ color: 0x6e675e, roughness: 0.8 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const runMerged = mergeGeometries(runMain, false);
    runMain.forEach((g) => g.dispose());
    if (runMerged) {
      this.myGeos.push(runMerged);
      const mesh = new THREE.Mesh(runMerged, mats.std({ color: 0x8d8f96, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const ram = mergeGeometries(runAccent, false);
    runAccent.forEach((g) => g.dispose());
    if (ram) {
      this.myGeos.push(ram);
      const mesh = new THREE.Mesh(ram, mats.std({ color: 0xb03a6a, roughness: 0.4, emissive: 0x8a2a5a, emissiveIntensity: 0.3 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private buildWalls() {
    const tex = canvasTex(512, 256, (g) => {
      g.clearRect(0, 0, 512, 256);
      g.lineWidth = 14; g.strokeStyle = '#ffffff'; g.lineCap = 'round';
      g.beginPath(); g.arc(128, 128, 78, 0.4, 5.4); g.stroke();
      g.beginPath(); g.arc(384, 128, 78, 3.6, 6.4); g.stroke();
      g.beginPath(); g.moveTo(30, 200); g.quadraticCurveTo(256, 60, 482, 200); g.stroke();
      g.fillStyle = '#ffffff'; g.font = 'bold 64px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('HAVOC BAY', 256, 150);
    });
    this.myTex.push(tex);
    const heroTex = canvasTex(512, 256, (g) => {
      g.clearRect(0, 0, 512, 256);
      g.lineCap = 'round';
      g.lineWidth = 16; g.strokeStyle = '#2e8f9a';
      g.beginPath(); g.arc(128, 128, 78, 0.4, 5.4); g.stroke();
      g.lineWidth = 16; g.strokeStyle = '#d99a2b';
      g.beginPath(); g.arc(384, 128, 78, 3.6, 6.4); g.stroke();
      g.lineWidth = 14; g.strokeStyle = '#b34a34';
      g.beginPath(); g.moveTo(30, 200); g.quadraticCurveTo(256, 60, 482, 200); g.stroke();
      g.fillStyle = '#7fae5c'; g.font = 'bold 56px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('SPRAY BAY', 256, 150);
    });
    this.myTex.push(heroTex);
    const defs: Array<[number, number, number, number]> = [
      [70, -130, -1, 0], [70, -138, 1, 0], [70, -146, 1, 0], [70, -154, 1, 0], // these three turn to the street: behind them stands the stock exchange
    ];
    defs.forEach(([x, z, nx, nz], i) => {
      const hero = i === 0;
      const mat = mats.unique({ map: hero ? heroTex : tex, color: 0xffffff, emissive: 0xffffff, emissiveIntensity: hero ? 0.12 : 0.35, roughness: 0.6, transparent: true, opacity: 0.95 });
      this.myMats.push(mat);
      const geo = new THREE.PlaneGeometry(5.6, 2.8);
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x + nx * 0.32, 1.7, z + nz * 0.32);
      mesh.rotation.y = Math.atan2(nx, nz);
      mesh.visible = hero;
      (hero ? this.group : this.runGroup).add(mesh);
      this.walls.push({ x, z, nx, nz, ax: x + nx * 2.4, az: z + nz * 2.4, decal: mesh, mat, rivalPainted: false });
      if (hero) {
        try {
          const col = this.game.world.createCollider(
            RAPIER.ColliderDesc.cuboid(0.25, 1.7, 4.5).setTranslation(x, 1.7, z));
          this.cols.push(col);
        } catch { /* physics not ready */ }
      }
    });
  }

  private addRunCols() {
    for (const w of this.walls.slice(1)) {
      try {
        const col = this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(w.nx !== 0 ? 0.25 : 4.5, 1.7, w.nz !== 0 ? 0.25 : 4.5).setTranslation(w.x, 1.7, w.z));
        this.runCols.push(col);
      } catch { /* physics not ready */ }
    }
  }

  private removeRunCols() {
    for (const c of this.runCols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.runCols.length = 0;
  }

  private buildRival() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.71));
    m.object.position.set(CX - 2, 0, CZ + 19);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
  }

  private start() {
    if (this.state === 'active' || !this.open()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = RUN_TIME;
    this.sweepT = 0;
    this.rivalT = RIVAL_PERIOD;
    this.rivalCd = 0;
    this.runGroup.visible = true;
    this.addRunCols();
    for (const w of this.walls) { w.decal.visible = false; w.rivalPainted = false; }
    this.game.bus.emit('mission', { kind: 'start', id: 'spray-sneak', text: 'Tag 4 walls in order before the clock runs out' });
    this.game.hud.toast('SPRAY & SNEAK', '4 walls, 4 minutes - beat the camera sweeps and the rival crew');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private end(ok: boolean, why: string) {
    this.state = 'idle';
    this.runGroup.visible = false;
    this.removeRunCols();
    for (const w of this.walls.slice(1)) w.decal.visible = false;
    if (this.walls[0]) { this.walls[0].decal.visible = true; this.walls[0].mat.color.setHex(0xffffff); }
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.setHud('');
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-spray-sneak', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'spray-sneak' });
      this.game.hud.toast('GALLERY COMPLETE', `${PAY.gig} dollars banked - the alley is yours tonight`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'spray-sneak' });
      this.game.hud.toast('RUN BUSTED', why);
    }
  }

  private tag(w: Wall) {
    if (this.state !== 'active' || w !== this.walls[this.idx]) return;
    const sweepIdx = Math.floor(this.sweepT / SWEEP_PERIOD) % 4;
    const inSweep = (this.sweepT % SWEEP_PERIOD) < SWEEP_LEN && sweepIdx === this.idx;
    w.decal.visible = true;
    w.rivalPainted = false;
    w.mat.color.setHex(TAG_COLORS[this.idx]);
    const pay = this.game.wanted.level > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'spray tag' });
    if (inSweep) {
      this.timeLeft -= SWEEP_COST;
      this.game.wanted.addHeat(40);
      this.game.hud.toast('CAMERA SPOTTED YOU', `Tag counts, but -${SWEEP_COST} seconds`);
    } else if (this.game.wanted.level > 0) {
      this.game.hud.toast('WANTED TAG', `Wall ${this.idx + 1}/4 - +${pay} dollars (wanted bonus)`);
    } else {
      this.game.hud.toast('TAG UP', `Wall ${this.idx + 1}/4 - +${pay} dollars`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.idx++;
    if (this.idx >= this.walls.length) {
      this.timeLeft = Math.max(0, this.timeLeft);
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'spray gig payout' });
      this.game.wanted.addHeat(120);
      this.end(true, '');
    }
  }

  private rivalPaint() {
    const w = this.walls[this.idx];
    if (!w || w.decal.visible) return;
    w.rivalPainted = true;
    w.decal.visible = true;
    w.mat.color.setHex(RIVAL_COLOR);
    this.game.hud.toast('RIVAL PAINTED OVER', `Wall ${this.idx + 1} is rival-red - overpaint it before moving on`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
  }

  private updateRival(dt: number) {
    const r = this.rival;
    if (!r || !this.walls.length) return;
    const wp = this.walls[this.rivalWp];
    const dx = wp.ax - r.object.position.x, dz = wp.az - r.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.4) {
      this.rivalWp = (this.rivalWp + 1) % this.walls.length;
      r.play('idle', 0.2);
      r.update(dt);
      return;
    }
    const speed = this.state === 'active' ? 2.8 : 1.6;
    r.object.position.x += (dx / dist) * speed * dt;
    r.object.position.z += (dz / dist) * speed * dt;
    r.object.rotation.y = Math.atan2(dx, dz);
    r.play('walk', 0.15);
    r.update(dt);
    if (this.state !== 'active' || this.rivalCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - r.object.position.x, p.z - r.object.position.z) < CATCH_DIST) {
      this.rivalCd = CATCH_CD;
      this.timeLeft -= CATCH_COST;
      this.game.wanted.addHeat(30);
      this.game.hud.toast('RIVAL CAUGHT YOU', `-${CATCH_COST} seconds - keep moving`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
      if (this.timeLeft <= 0) this.end(false, 'Caught by the rival crew with no time left');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    const open = this.open();
    if (!near && this.state !== 'active') { this.group.visible = false; this.runGroup.visible = false; this.setHud(''); return; }
    if (!open && this.state === 'active') this.end(false, 'The alley cameras locked down for daylight');
    this.group.visible = near;
    if (!near) return;
    if (!open) {
      this.runGroup.visible = false;
      for (const w of this.walls.slice(1)) w.decal.visible = false;
      if (this.walls[0]) { this.walls[0].decal.visible = true; this.walls[0].mat.color.setHex(0xffffff); }
      this.setHud(this.wins > 0 ? `SPRAY & SNEAK - ${this.wins} nights done - open 19:00-01:00` : 'SPRAY & SNEAK - open 19:00-01:00');
      this.ring.setVisible(false);
      this.beam.setVisible(false);
      if (this.rival) { this.rival.object.visible = false; }
      return;
    }
    if (this.state === 'idle') { this.runGroup.visible = false; }
    if (this.rivalCd > 0) this.rivalCd -= dt;
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      if (this.rival) this.rival.object.visible = true;
      this.updateRival(dt);
    } else if (this.rival) {
      this.rival.object.visible = false;
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.state === 'idle') {
      this.setHud(this.wins > 0 ? `SPRAY & SNEAK - ${this.wins} nights done - 4 walls, gig pays ${PAY.gig} dollars` : `SPRAY & SNEAK - 4 walls, gig pays ${PAY.gig} dollars`);
      if (onFoot && interact && (p.x - CX) ** 2 + (p.z - (CZ + 26)) ** 2 < 30) {
        interact.offer({ id: 'spray-sneak-start', x: CX, y: 1, z: CZ + 26, r: 4, priority: 5, hold: 1, label: `Start a tag run - 4 walls, gig pays ${PAY.gig} dollars`, act: () => this.start() });
      }
      const w = this.walls[0];
      if (w) { this.beam.setTRS(w.ax, 0, w.az, 1, 11, 1); this.beam.setColor(0xff8800); this.beam.setVisible(true); }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the paint cans froze'); return; }
    this.sweepT += dt;
    this.rivalT -= dt;
    if (this.rivalT <= 0) { this.rivalT = RIVAL_PERIOD; this.rivalPaint(); }
    const sweepIdx = Math.floor(this.sweepT / SWEEP_PERIOD) % 4;
    const inSweep = (this.sweepT % SWEEP_PERIOD) < SWEEP_LEN;
    const cur = this.walls[this.idx];
    if (!cur) { this.end(true, ''); return; }
    this.blip.x = cur.ax; this.blip.z = cur.az;
    this.blip.color = inSweep && sweepIdx === this.idx ? '#ff3355' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.ax, 0.06, cur.az, 2.2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(inSweep && sweepIdx === this.idx ? 0xff3355 : 0xffd23f);
    this.ring.setVisible(true);
    const sw = this.walls[sweepIdx];
    if (sw) {
      this.beam.setTRS(sw.ax, 0, sw.az, 1, 11, 1);
      this.beam.setColor(inSweep ? 0xff2222 : 0xff8800);
      this.beam.setVisible(true);
    }
    if (onFoot && interact && (p.x - cur.ax) ** 2 + (p.z - cur.az) ** 2 < 16) {
      interact.offer({ id: `spray-sneak-${this.idx}`, x: cur.ax, y: 1.2, z: cur.az, r: 3, priority: 6, hold: HOLD, label: `Spray wall ${this.idx + 1}/4 - hold to paint${cur.rivalPainted ? ' - OVERPAINT RIVAL' : ''}${inSweep && sweepIdx === this.idx ? ' - CAMERA ON YOU' : ''} - +${PAY.petty} dollars`, act: () => this.tag(cur) });
    }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(inSweep && sweepIdx === this.idx ? `WALL ${this.idx + 1}/4 - CAMERA SWEEP - ${left}s - beat the beam` : `WALL ${this.idx + 1}/4 - ${left}s - rival paints in ${Math.max(0, Math.ceil(this.rivalT))}s`);
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      walls: this.walls.length,
      next: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hasRival: !!this.rival,
      wins: this.wins,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.removeRunCols();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const t of this.myTex) t.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.ring?.remove();
    this.beam?.remove();
    this.hud?.remove();
    delete (this.game as any).sprayAndSneak;
  }
}
