/**
 * S1416 - Dead Drop Phone. Five blipped drops on pavements around (-191, -227),
 * open 10:00-22:00, on foot. The phone app lists the
 * five drops; walking to one and using the offer opens a plant-or-swap
 * choice. Planting pays PAY.petty and raises the corner's standing; swapping
 * for a decoy pays PAY.job but adds 25 heat and lowers standing. Standing is
 * saved (R13) and lasts 30 minutes: the street remembers. Resolving all 5
 * pays PAY.gig and starts a fresh round.
 * Perf: one static merged stand mesh, two SharedInst batches (rings + boxes),
 * one unique sign, one blip, 1 Hz standing check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -191, CZ = -227; // hub between the five pavement drops
const OPEN_H = 10, CLOSE_H = 22;
const NEAR = 280;
const PLANT_STANDING = 12, SWAP_STANDING = -18, SWAP_HEAT = 25;
const STAND_MS = 30 * 60 * 1000;
const SAVE_KEY = 'havocbay-deaddrop-phone';

// Every drop on a pavement: at least 12 m from every road line (multiples of 82).
const DROPS: { x: number; z: number; name: string }[] = [
  { x: -234, z: -177, name: 'Corner post' },
  { x: -177, z: -234, name: 'North gate' },
  { x: -177, z: -258, name: 'South fence' },
  { x: -152, z: -234, name: 'East corner' },
  { x: -152, z: -258, name: 'West curb' },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

type DropState = 'pending' | 'planted' | 'swapped';

export class DeadDropPhone implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private boxes!: InstBatch;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private panel: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private states: DropState[] = ['pending', 'pending', 'pending', 'pending', 'pending'];
  private focus = -1;
  private choiceFor = -1;
  private standing = 0;
  private until = 0;
  private plants = 0;
  private swaps = 0;
  private rounds = 0;
  private lastTier = -2;
  private acc = 0;
  private disposed = false;
  private visible = false;
  private lastSound = '';

  constructor(private game: Game) {
    (game as any).deadDropPhone = this;
    this.group.name = 'dead-drop-phone';
    game.gfx.scene.add(this.group);
    this.load();
    this.buildStands();
    this.buildSign();
    this.rings = inst.batch('ring', DROPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    this.boxes = inst.batch('box', DROPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.4, 0.45) });
    this.refreshMarkers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildPanel();
    game.bus.on('playerDied', () => { if (!this.disposed) this.closePanel(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'deaddrop', name: 'DEAD DROP', glyph: 'D', bg: '#b03a1e',
        rows: () => this.rows(),
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.resolvedCount() > 0 && this.resolvedCount() < DROPS.length; }

  debug() {
    return { active: this.busy() || this.choiceFor >= 0, visible: this.visible,
      open: this.open(), standing: this.standing, tier: this.tierName(),
      resolved: this.resolvedCount(), plants: this.plants, swaps: this.swaps,
      rounds: this.rounds, focus: this.focus, choiceFor: this.choiceFor, x: CX, z: CZ };
  }

  start() {
    this.focus = this.states.findIndex((s) => s === 'pending');
    if (this.focus < 0) { this.focus = 0; this.game.hud.toast('ROUND COMPLETE', 'All five drops resolved - next round loading'); return; }
    if (!this.open()) { this.game.hud.toast('DEAD DROPS CLOSED', 'Drops run 10:00-22:00'); return; }
    const d = DROPS[this.focus];
    this.game.hud.toast('DROP PINGED', `${d.name} - walk to the blip, on foot`);

  }

  stop() { this.closePanel(); this.focus = -1; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0.4, y); } catch { /* fallback */ }
    return 0.4;
  }
  private resolvedCount(): number { let n = 0; for (const s of this.states) if (s !== 'pending') n++; return n; }
  private tierName(): string { return this.standing >= 30 ? 'TRUSTED' : this.standing <= -30 ? 'HOSTILE' : 'NEUTRAL'; }
  private tierColor(): number { return this.standing >= 30 ? 0x3cdc5a : this.standing <= -30 ? 0xff4444 : 0xffd23f; }

  private buildStands() {
    const parts: THREE.BufferGeometry[] = [];
    for (const d of DROPS) {
      const gy = this.groundY(d.x + 1.2, d.z);
      const o = { x: d.x + 1.2, y: gy, z: d.z };
      part(parts, new THREE.BoxGeometry(0.9, 0.1, 0.9), 0x39424a, o.x, o.y + 0.05, o.z);
      part(parts, new THREE.BoxGeometry(0.14, 1.15, 0.14), 0x6a737c, o.x, o.y + 0.65, o.z);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.14), 0xb03a1e, o.x, o.y + 1.3, o.z);
      part(parts, new THREE.BoxGeometry(0.55, 0.12, 0.55), 0xd8dde2, o.x, o.y + 0.45, o.z);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'dead-drop-stands';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSign() {
    const gy = this.groundY(-233, -190);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 8), mats.std({ color: 0x39424a, roughness: 0.6, metalness: 0.5 }));
    pole.position.set(-233, gy + 1.7, -190); pole.castShadow = false;
    this.signMat = mats.unique({ color: 0x222222, emissive: this.tierColor(), emissiveIntensity: 1.2, roughness: 0.5 });
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.8, 0.12), this.signMat);
    board.position.set(-233, gy + 3.6, -190); board.castShadow = false; board.name = 'dead-drop-sign';
    this.group.add(pole, board);
  }

  private refreshMarkers() {
    const open = this.open();
    for (let i = 0; i < DROPS.length; i++) {
      const d = DROPS[i], gy = this.groundY(d.x, d.z);
      const col = !open ? 0x666666 : this.states[i] === 'planted' ? 0x3cdc5a : this.states[i] === 'swapped' ? 0xff4444 : this.tierColor();
      _m.makeTranslation(d.x, gy + 0.08, d.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(col));
      if (this.states[i] === 'pending') {
        _m.makeTranslation(d.x + 1.2, this.groundY(d.x + 1.2, d.z) + 0.5, d.z);
      } else {
        _m.makeScale(0.001, 0.001, 0.001);
      }
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, _c.setHex(0xffd23f));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private play(path: string, vol = 0.5) {
    const key = path + vol;
    if (key === this.lastSound) return;
    this.lastSound = key;
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const head = { t: `Corner standing: ${this.tierName()} ${this.standing > 0 ? '+' : ''}${this.standing}`,
      s: this.open() ? `${this.resolvedCount()}/5 resolved this round - plant +${PAY.petty} / swap +${PAY.job} (heat)` : 'Drops run 10:00-22:00', c: '#ffd23f' };
    const out: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [head];
    for (let i = 0; i < DROPS.length; i++) {
      const d = DROPS[i], st = this.states[i];
      out.push({
        t: `${st === 'pending' ? 'OPEN' : st === 'planted' ? 'PLANTED' : 'SWAPPED'} - ${d.name}`,
        s: st === 'pending' ? (this.open() ? `Walk to ${Math.round(Math.hypot(this.game.player.position.x - d.x, this.game.player.position.z - d.z))} m - on foot` : 'Closed until 10:00') : st === 'planted' ? `Planted - corner +${PLANT_STANDING}` : `Swapped - corner ${SWAP_STANDING}, heat +${SWAP_HEAT}`,
        c: st === 'planted' ? '#3cdc5a' : st === 'swapped' ? '#ff4444' : '#ffd23f',
        dim: st !== 'pending', act: () => { if (st === 'pending') { this.focus = i; this.game.hud.toast('DROP PINGED', `${d.name} - walk to the blip, on foot`); } },
      });
    }
    out.push({ t: `Lifetime: ${this.plants} planted, ${this.swaps} swapped, ${this.rounds} rounds`,
      s: 'Standing lasts 30 minutes from your last drop', c: '#9aa3b5' });
    return out;
  }

  private buildPanel() {
    const el = document.createElement('div');
    el.style.cssText = 'pointer-events:auto;text-align:center;font:700 16px Rajdhani,sans-serif;color:#fff;background:rgba(8,12,18,.82);border:1px solid rgba(255,210,63,.6);border-radius:12px;padding:12px 14px;max-width:340px;margin:0 auto;display:none';
    const title = document.createElement('div');
    title.textContent = 'DEAD DROP - plant it or swap it?';
    title.style.cssText = 'font-size:19px;letter-spacing:1px;margin-bottom:4px';
    const sub = document.createElement('div');
    sub.style.cssText = 'font-weight:500;opacity:.85;font-size:13px;margin-bottom:10px';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:center';
    const mk = (label: string, bg: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label; b.style.cssText = `pointer-events:auto;cursor:pointer;font:700 15px Rajdhani,sans-serif;color:#111;background:${bg};border:none;border-radius:8px;padding:9px 14px`;
      b.addEventListener('click', fn);
      return b;
    };
    const plant = mk(`PLANT +${PAY.petty}`, '#3cdc5a', () => this.resolve(this.choiceFor, 'plant'));
    const swap = mk(`SWAP +${PAY.job} (heat +${SWAP_HEAT})`, '#ff8c1a', () => this.resolve(this.choiceFor, 'swap'));
    const cancel = mk('LEAVE', '#9aa3b5', () => this.closePanel());
    row.append(plant, swap, cancel);
    el.append(title, sub, row);
    this.game.hud.region('bc').appendChild(el);
    this.panel = el;
    // Rebuild labels per drop via stored refs.
    (this as any)._panelSub = sub; (this as any)._plantBtn = plant; (this as any)._swapBtn = swap;
  }

  private openPanel(i: number) {
    if (!this.panel || this.states[i] !== 'pending' || !this.open()) return;
    this.choiceFor = i;
    const d = DROPS[i];
    (this as any)._panelSub.textContent = `${d.name} - plant raises standing ${PLANT_STANDING}, swap lowers it ${Math.abs(SWAP_STANDING)} and adds heat`;
    this.panel.style.display = '';
  }

  private closePanel() {
    if (this.panel) this.panel.style.display = 'none';
    this.choiceFor = -1;
  }

  private resolve(i: number, kind: 'plant' | 'swap') {
    if (i < 0 || i >= DROPS.length || this.states[i] !== 'pending') { this.closePanel(); return; }
    const g = this.game;
    this.closePanel();
    this.states[i] = kind === 'plant' ? 'planted' : 'swapped';
    this.until = Date.now() + STAND_MS;
    if (kind === 'plant') {
      this.plants++;
      this.standing = Math.max(-100, Math.min(100, this.standing + PLANT_STANDING));
      g.bus.emit('cash', { amount: PAY.petty, reason: 'dead drop planted' });
      g.bus.emit('toast', { big: 'PACKAGE PLANTED', small: `+${PAY.petty} dollars - corner standing +${PLANT_STANDING} (${this.standing})` });
      this.play('/assets/audio/kenney-interface-sounds/drop_001.ogg');
    } else {
      this.swaps++;
      this.standing = Math.max(-100, Math.min(100, this.standing + SWAP_STANDING));
      g.bus.emit('cash', { amount: PAY.job, reason: 'dead drop swapped' });
      try { g.wanted?.addHeat(SWAP_HEAT); } catch { /* wanted optional */ }
      g.bus.emit('toast', { big: 'DECOY SWAPPED', small: `+${PAY.job} dollars - heat +${SWAP_HEAT}, corner standing ${SWAP_STANDING} (${this.standing})` });
      this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    this.save();
    this.refreshMarkers();
    if (this.resolvedCount() >= DROPS.length) {
      this.rounds++;
      g.bus.emit('cash', { amount: PAY.gig, reason: 'all five dead drops resolved' });
      g.bus.emit('mission', { kind: 'pass', id: 'dead-drop-phone', text: 'All five drops resolved' });
      g.hud.toast('ALL FIVE DROPS DONE', `+${PAY.gig} dollars - the corner remembers your choices`);
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      this.states = ['pending', 'pending', 'pending', 'pending', 'pending'];
      this.focus = -1;
      this.save();
      this.refreshMarkers();
    }
  }

  private checkStanding1Hz() {
    if (this.until > 0 && Date.now() > this.until) { this.until = 0; if (this.standing !== 0) { this.standing = 0; this.save(); } }
    const tier = this.standing >= 30 ? 1 : this.standing <= -30 ? -1 : 0;
    if (tier !== this.lastTier) {
      this.lastTier = tier;
      if (this.signMat) { this.signMat.emissive.setHex(this.tierColor()); }
      if (this.open()) this.refreshMarkers();
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR && !this.busy() && this.choiceFor < 0) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.setHud(''); }
      return;
    }
    this.visible = true; this.group.visible = true;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.checkStanding1Hz(); }
    const g = this.game, p = g.player;
    const open = this.open();
    // One blip: focused drop, else nearest pending, else the hub.
    let bi = this.focus >= 0 && this.states[this.focus] === 'pending' ? this.focus : -1;
    if (bi < 0) {
      let best = 1e12;
      for (let i = 0; i < DROPS.length; i++) {
        if (this.states[i] !== 'pending') continue;
        const d2 = (p.position.x - DROPS[i].x) ** 2 + (p.position.z - DROPS[i].z) ** 2;
        if (d2 < best) { best = d2; bi = i; }
      }
    }
    if (bi >= 0) {
      this.blip.x = DROPS[bi].x; this.blip.z = DROPS[bi].z;
      this.blip.color = open ? '#ffd23f' : '#888888';
      g.frameBlips.push(this.blip);
    } else if (this.focus < 0) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#3cdc5a' : '#888888';
      g.frameBlips.push(this.blip);
    }
    if (!open) { this.setHud(''); this.closePanel(); return; }
    // Pulse the focused ring, cheaply (only when focused).
    if (bi >= 0 && this.focus >= 0) {
      const gy = this.groundY(DROPS[bi].x, DROPS[bi].z);
      _m.makeTranslation(DROPS[bi].x, gy + 0.08, DROPS[bi].z);
      this.rings.setMatrixAt(bi, _m);
    }
    if (!p.vehicle && !g.dead) {
      for (let i = 0; i < DROPS.length; i++) {
        if (this.states[i] !== 'pending') continue;
        const d = DROPS[i];
        if ((p.position.x - d.x) ** 2 + (p.position.z - d.z) ** 2 < 20.25) {
          (g as any).interact?.offer({
            id: `dead-drop-${i}`, x: d.x, y: 1, z: d.z, r: 4.5, priority: 4,
            label: `Dead drop - ${d.name}: plant or swap?`,
            act: () => this.openPanel(i),
          });
          this.setHud(`DEAD DROP ${this.resolvedCount()}/5 - standing ${this.standing > 0 ? '+' : ''}${this.standing} (${this.tierName()}) - plant +${PAY.petty}, swap +${PAY.job} heat +${SWAP_HEAT}`);
          return;
        }
      }
    }
    if (this.busy()) this.setHud(`DEAD DROPS ${this.resolvedCount()}/5 - standing ${this.standing} (${this.tierName()}) - finish all 5 for +${PAY.gig}`);
    else this.setHud('');
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.standing = Math.max(-100, Math.min(100, Number(s.standing) || 0));
      this.until = Number(s.until) || 0;
      this.plants = Number(s.plants) || 0;
      this.swaps = Number(s.swaps) || 0;
      this.rounds = Number(s.rounds) || 0;
      if (this.until > 0 && Date.now() > this.until) { this.standing = 0; this.until = 0; }
    } catch { /* first run */ }
    this.lastTier = this.standing >= 30 ? 1 : this.standing <= -30 ? -1 : 0;
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ standing: this.standing, until: this.until, plants: this.plants, swaps: this.swaps, rounds: this.rounds })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.closePanel();
    this.panel?.remove();
    this.hud?.remove();
    this.rings.dispose();
    this.boxes.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.signMat) this.signMat.dispose();
    delete (this.game as any).deadDropPhone;
  }
}
