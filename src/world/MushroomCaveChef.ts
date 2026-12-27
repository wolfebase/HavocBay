/**
 * S734 - Mushroom Cave Chef: glow caps, midnight menu.
 * At the cave mouth (park at -123, -369, clear of street x = -82; MushroomCave's manhole position is
 * private and its debug() reports no coordinates, so game.feature('MushroomCave')
 * is consulted with ?. for presence only) a midnight menu runs 19:00-23:00.
 * An interact.offer opens a 4-minute menu: 4 glow-cap tables in shuffled
 * order, hold to work 2 s to plate each (one inst ring batch, one blip),
 * each pays PAY.petty and finishing all 4 pays PAY.gig. A spore puff
 * (40% per table, guaranteed once on the second table) fogs the plate -
 * hold to work 1 s to wipe it or lose that table. One unique cap-glow
 * material pulses while a table is live. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -123, CZ = -369; // park cave mouth (was -82, -369: walls stood on street x = -82)
const NEAR = 600; // camera beyond this: no work at all
const MENU_SECONDS = 240, PLATE_HOLD = 2, WIPE_HOLD = 1, FOG_SECONDS = 12;
const OPEN_H = 19, CLOSE_H = 23;
const TABLES: [number, number][] = [
  [-123, -363], [-127.5, -356], [-118.5, -348], [-123, -340],
];
const CAP_COLS = [0x4dffb8, 0x35e0ff, 0xb46bff, 0xff9ad5];
const CAP_NAMES = ['Mint Glowcap', 'Skycap', 'Violet Sporecap', 'Pink Embercap'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class MushroomCaveChef implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private orbs!: InstBatch;
  private caps: THREE.Mesh[] = [];
  private capGeo!: THREE.BufferGeometry;
  private capMat = mats.unique({ vertexColors: true, emissive: 0x2affcc, emissiveIntensity: 0.6, roughness: 0.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#4dffb8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private order: number[] = [0, 1, 2, 3];
  private idx = 0;
  private served = 0;
  private lost = 0;
  private timeLeft = 0;
  private fogged = false;
  private fogLeft = 0;
  private menusDone = 0;
  private tmp = new THREE.Matrix4();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).mushroomCaveChef = this;
    this.group.name = 'mushroom-cave-chef';
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', TABLES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1, 1.6), color: 0x4dffb8 });
    this.rings.visible = false;
    this.orbs = inst.batch('orb', TABLES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4), color: 0x4dffb8 });
    this.buildStall();
    this.buildCaps();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9dffc8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endMenu(false, 'You went down mid-service'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cave-chef', name: 'CAVE CHEF', glyph: 'M', bg: '#173d2b',
        rows: () => [
          { t: 'Mushroom Cave Chef', s: this.active ? `Table ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : '19:00-23:00, 4 glow-cap tables', c: '#4dffb8' },
          { t: 'Open the midnight menu', s: this.active ? 'Menu live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startMenu() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [];
    // Rock arch / cave mouth facing south, counter and canopy.
    part(parts, new THREE.BoxGeometry(12, 3.4, 1.2), 0x4a4438, CX, 1.7, CZ - 4.5);
    part(parts, new THREE.BoxGeometry(12, 1, 3.2), 0x3c3830, CX, 3.9, CZ - 3.4);
    part(parts, new THREE.BoxGeometry(3.4, 1.1, 2.6), 0x16181b, CX, 0.55, CZ - 4.2);
    part(parts, new THREE.BoxGeometry(11, 1.05, 1.2), 0x6b4a2a, CX, 0.53, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(11.4, 0.08, 1.5), 0x7d5a34, CX, 1.09, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(12, 0.08, 3.4), 0x2fae7d, CX, 3.2, CZ + 0.6);
    for (const dx of [-5.6, 5.6]) part(parts, new THREE.BoxGeometry(0.16, 3.2, 0.16), 0x4e3018, CX + dx, 1.6, CZ + 2.1);
    // Four serving tables with stools, one per glow-cap course.
    for (const [x, z] of TABLES) {
      part(parts, new THREE.BoxGeometry(1.7, 0.09, 1.1), 0x7d5a34, x, 0.85, z);
      for (const dx of [-0.75, 0.75]) for (const dz of [-0.45, 0.45])
        part(parts, new THREE.BoxGeometry(0.09, 0.85, 0.09), 0x4e3018, x + dx, 0.43, z + dz);
      part(parts, new THREE.BoxGeometry(0.5, 0.05, 0.5), 0x8a5426, x + 1.4, 0.03, z);
      part(parts, new THREE.BoxGeometry(0.06, 0.5, 0.06), 0x9aa2aa, x + 1.4, 0.25, z);
    }
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x4e3018, CX - 6.6, 0.3, CZ + 0.4);
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x4e3018, CX + 6.6, 0.3, CZ + 0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'cave-chef-stall'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCaps() {
    // One stem + cap geometry, shared by the (at most) 4 cap meshes.
    const stem = new THREE.CylinderGeometry(0.07, 0.1, 0.45, 7); stem.translate(0, 0.22, 0);
    const cap = new THREE.SphereGeometry(0.34, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    cap.scale(1, 0.72, 1); cap.translate(0, 0.45, 0);
    this.capGeo = mergeGeometries([tint(stem.toNonIndexed(), 0xe8dfc8), tint(cap.toNonIndexed(), 0xffffff)], false)!;
    TABLES.forEach(([x, z], i) => {
      const m = new THREE.Mesh(this.capGeo, this.capMat);
      m.name = `glow-cap-${i}`; m.castShadow = false; m.position.set(x, 0.9, z);
      m.userData.noBatch = true;
      this.group.add(m);
      this.caps.push(m);
      this.tmp.makeTranslation(x, 0.06, z);
      this.rings.setMatrixAt(i, this.tmp);
      this.tmp.makeTranslation(x, 1.35, z);
      this.orbs.setMatrixAt(i, this.tmp);
      this.orbs.setColorAt(i, this.tmpCol.setHex(CAP_COLS[i]));
    });
  }

  private caveInfo() {
    try { return this.game.feature<{ debug(): unknown }>('MushroomCave')?.debug?.() ?? null; } catch { return null; }
  }
  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }
  private openNow() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private current(): number { return this.order[this.idx] ?? 0; }

  private load() {
    try { this.menusDone = Number(JSON.parse(localStorage.getItem('havocbay-cave-chef') ?? '{}').menus) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-cave-chef', JSON.stringify({ menus: this.menusDone })); } catch { /* private mode */ }
  }

  private startMenu() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('CAVE CHEF', 'Go to the cave mouth first'); return; }
    if (!this.openNow()) { this.game.hud.toast('CAVE CHEF', `The midnight menu runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.idx = 0; this.served = 0; this.lost = 0;
    this.timeLeft = MENU_SECONDS; this.fogged = false; this.fogLeft = 0;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.rings.visible = true;
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'mushroom-cave-chef', text: 'Plate 4 glow-cap tables - wipe any spore puff' });
    this.game.hud.toast('MIDNIGHT MENU', `4 glow-cap tables in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showCurrent() {
    const t = this.current();
    const [x, z] = TABLES[t];
    this.blip.x = x; this.blip.z = z; this.blip.color = this.fogged ? '#b46bff' : '#4dffb8'; this.blip.size = 10;
    this.refreshRings();
  }

  private refreshRings() {
    for (let i = 0; i < TABLES.length; i++) {
      const slot = this.order.indexOf(i);
      let col = 0x4dffb8; // pending
      if (slot < this.idx) col = 0x3cdc5a; // served or lost (done with it)
      else if (slot === this.idx) col = this.fogged ? 0xb46bff : 0xffd23f;
      this.rings.setColorAt(i, this.tmpCol.setHex(col));
    }
  }

  private plate() {
    if (!this.active || this.fogged) return;
    // Spore puff: 40% per table, guaranteed on the second table so a menu
    // always shows one. The plate stays unserved until wiped.
    if (this.served + this.lost === 1 || Math.random() < 0.4) {
      this.fogged = true; this.fogLeft = FOG_SECONDS;
      this.game.hud.toast('SPORE PUFF!', 'The plate fogs - hold to work 1 s to wipe it');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      this.showCurrent();
    } else {
      this.serveCurrent();
    }
  }

  private wipe() {
    if (!this.active || !this.fogged) return;
    this.fogged = false;
    this.game.hud.toast('PLATE WIPED', 'Spores cleared - serving the cap');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.serveCurrent();
  }

  private serveCurrent() {
    const t = this.current();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `cave chef: ${CAP_NAMES[t]} plated` });
    this.game.hud.toast(`TABLE ${this.idx + 1}/4 PLATED`, `${CAP_NAMES[t]} served - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.served++;
    this.advance();
  }

  private loseCurrent() {
    this.lost++;
    this.game.hud.toast(`TABLE ${this.idx + 1}/4 LOST`, 'The spore fog spoiled the plate - no pay for this one');
    this.advance();
  }

  private advance() {
    this.fogged = false; this.fogLeft = 0;
    this.idx++;
    if (this.idx >= TABLES.length) { this.finishMenu(); return; }
    this.showCurrent();
  }

  private finishMenu() {
    if (this.served >= TABLES.length) {
      this.menusDone++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cave chef midnight menu complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mushroom-cave-chef', text: `4 glow-cap tables - +${PAY.gig} dollars` });
      this.game.hud.toast('MENU BANKED!', `All 4 glow caps plated - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mushroom-cave-chef', text: `${this.served}/4 tables served - no gig payout` });
      this.game.hud.toast('MENU OVER', `${this.served}/4 tables served - no gig payout`);
    }
    this.endMenu(true);
  }

  private endMenu(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.fogged = false;
    this.rings.visible = false;
    this.setHud('');
    if (!_ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mushroom-cave-chef', text: why });
      this.game.hud.toast('MENU OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = camDist <= NEAR;
    if (camDist > NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.openNow();
    const pulse = 0.55 + Math.sin(this.game.time * (this.active ? 5 : 2.4)) * (this.active ? 0.45 : 0.25);
    this.capMat.emissiveIntensity = (this.active ? 0.9 : 0.45) * pulse * (this.raining() ? 1.3 : 1);
    // Cap glow orbs: the live table pulses large, the rest breathe quietly.
    for (let i = 0; i < TABLES.length; i++) {
      const live = this.active && this.current() === i;
      const s = live ? 1.5 + Math.sin(this.game.time * 5) * 0.4 : 0.8;
      this.tmp.makeTranslation(TABLES[i][0], 1.35 + (live ? Math.sin(this.game.time * 5) * 0.08 : 0), TABLES[i][1]);
      this.orbs.setMatrixAt(i, this.tmp);
      if (live) this.orbs.setColorAt(i, this.tmpCol.setHex(this.fogged ? 0xb46bff : CAP_COLS[i]));
    }

    if (!this.active) {
      if (open) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#4dffb8'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (open && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'mushroom-cave-chef-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Open the midnight menu - 4 glow-cap tables, finish pays ${PAY.gig} dollars`,
          act: () => this.startMenu(),
        });
      }
      const near = camDist < 200;
      this.setHud(near
        ? `MUSHROOM CAVE CHEF - ${open ? `midnight menu ${OPEN_H}:00-${CLOSE_H}:00, finish pays ${PAY.gig} dollars` : `closed - midnight menu ${OPEN_H}:00-${CLOSE_H}:00`} - menus banked ${this.menusDone}${this.caveInfo() ? ' - grotto below' : ''}${this.raining() ? ' - spores thick in the rain' : ''}`
        : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.fogged) {
      this.fogLeft -= dt;
      if (this.fogLeft <= 0) { this.loseCurrent(); if (!this.active) return; }
    }
    if (this.timeLeft <= 0) { this.endMenu(false, `Out of time on table ${this.idx + 1} of 4`); return; }
    this.game.frameBlips.push(this.blip);
    this.refreshRings();
    const cur = this.current();
    const [cx, cz] = TABLES[cur];
    const nearCur = (p.x - cx) ** 2 + (p.z - cz) ** 2 < 12.25;
    if (!this.game.dead && !this.game.player.vehicle && nearCur) {
      if (this.fogged) {
        (this.game as any).interact?.offer({
          id: 'mushroom-cave-chef-wipe', x: cx, y: 1.3, z: cz, r: 3.5, priority: 6, hold: WIPE_HOLD,
          label: `Wipe the spore fog on ${CAP_NAMES[cur]} - hold to work, ${Math.ceil(this.fogLeft)}s left`,
          act: () => this.wipe(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'mushroom-cave-chef-plate', x: cx, y: 1.3, z: cz, r: 3.5, priority: 6, hold: PLATE_HOLD,
          label: `Plate ${CAP_NAMES[cur]} ${this.idx + 1}/4 - hold to work, +${PAY.petty} dollars`,
          act: () => this.plate(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.fogged
      ? `SPORE PUFF ON TABLE ${this.idx + 1}/4 - WIPE IT - ${Math.ceil(this.fogLeft)}s left - ${mins}:${String(secs).padStart(2, '0')} menu left`
      : `TABLE ${this.idx + 1}/4 - ${CAP_NAMES[cur]} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - cx, p.z - cz))}m away - served ${this.served}/4`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.openNow(),
      table: this.idx, served: this.served, lost: this.lost, fogged: this.fogged,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      menus: this.menusDone, caps: this.caps.length, cave: !!this.caveInfo(),
      raining: this.raining(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings?.dispose(); this.orbs?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.caps[0]) m.geometry.dispose(); });
    this.capGeo?.dispose();
    this.capMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).mushroomCaveChef;
  }
}
