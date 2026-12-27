/**
 * S1254 - Lightning Rod Run: stand in the storm, steal the sky.
 * Ridge at (1000, -520), hours 11:00-19:00, on foot. An interact offer
 * starts a 4-minute run: ground 4 blipped lightning rods in order, hold to
 * work 2 s at each for PAY.petty (double if charged in under 40 s). A strike
 * every 25 s hits the nearest ungrounded rod - working that rod mid-strike
 * costs 10 s - and a storm warden ped patrols the ridge (caught within 3 m
 * costs 10 s). Finishing all 4 pays PAY.score. One merged kit, 4 rod poles,
 * one warden, one blip, 1 Hz strike check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1000, CZ = -520;
const ROUND_T = 240, HOLD_T = 2, FAST_S = 40, STRIKE_EVERY = 25, PENALTY_S = 10;
const OPEN_H = 11, CLOSE_H = 19, NEAR = 320, PED_SPEED = 2.3;
const ROD_OFF: [number, number][] = [[-22, -14], [18, -20], [26, 12], [-14, 24]];
const COLOUR = 0xffd23f;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class LightningRodRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private rodMats: THREE.MeshStandardMaterial[] = [];
  private poleGeo = new THREE.CylinderGeometry(0.09, 0.14, 7, 8);
  private tips!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private warden: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private grounded = 0;
  private left = 0;
  private rodAge = 0;
  private strikeAcc = 0;
  private strikeIn = STRIKE_EVERY;
  private catchCd = 0;
  private flashT = 0;
  private flashRod = -1;
  private wins = 0;
  private rods: { x: number; y: number; z: number; done: boolean }[] = [];
  private wp = 0;
  private _m = new THREE.Matrix4();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).lightningRodRun = this;
    this.group.name = 'lightning-rod-run';
    game.gfx.scene.add(this.group);
    for (const [ox, oz] of ROD_OFF) {
      this.rods.push({ x: CX + ox, y: this.heightAt(CX + ox, CZ + oz), z: CZ + oz, done: false });
    }
    this.buildKit();
    this.buildRods();
    this.tips = inst.batch('orb', ROD_OFF.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: COLOUR, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: COLOUR, owner: this.group });
    this.beam.setVisible(false);
    this.ensureWarden();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'lightning-rod', name: 'STORM RODS', glyph: 'Z', bg: '#8a5a00',
        rows: () => [
          { t: 'Lightning Rod Run', s: this.active ? `Rod ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `4 rods, each ${PAY.petty} dollars, finish ${PAY.score} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a storm run', s: this.active ? 'Run live' : `Finish pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    const baseY = this.heightAt(CX, CZ);
    box(CX, baseY + 1.5, CZ, 4.4, 3, 3.4, 0x3a4652); // relay hut
    box(CX, baseY + 3.15, CZ, 4.8, 0.3, 3.8, 0x8a5a2a); // hut cap
    box(CX, baseY + 1.6, CZ + 1.76, 3.6, 1.4, 0.08, 0xffd23f); // sign face
    box(CX, baseY + 3.5, CZ, 0.18, 1.2, 0.18, 0x9aa2aa); // antenna
    cyl(CX + 3.4, baseY + 0.55, CZ + 2.4, 0.55, 0.65, 1.1, 0x6b4a2e, 12); // cable drum
    cyl(CX + 3.4, baseY + 1.35, CZ + 2.4, 0.55, 0.65, 0.5, 0xffd23f, 12);
    box(CX - 3.6, baseY + 0.45, CZ + 2.4, 1.3, 0.9, 0.8, 0x2f6a4a); // ground box
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const x = CX + Math.cos(a) * 5.2, z = CZ + Math.sin(a) * 5.2;
      cyl(x, baseY + 0.55, z, 0.06, 0.06, 1.1, 0x7a6a4a, 6); // fence posts
    }
    for (const r of this.rods) { // rod bases + insulators (poles are separate meshes)
      box(r.x, r.y + 0.3, r.z, 1.1, 0.6, 1.1, 0x4a5560);
      cyl(r.x, r.y + 0.7, r.z, 0.22, 0.28, 0.5, 0xc9a227, 8);
      cyl(r.x, r.y + 7.2, r.z, 0.3, 0.3, 0.18, 0x9aa2aa, 8);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.name = 'lightning-rod-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildRods() {
    for (let i = 0; i < this.rods.length; i++) {
      const r = this.rods[i];
      const mat = mats.unique({ color: 0x9aa2aa, roughness: 0.4, metalness: 0.8, emissive: 0x8866ff, emissiveIntensity: 0.25 });
      this.rodMats.push(mat);
      const pole = new THREE.Mesh(this.poleGeo, mat);
      pole.name = `lightning-rod-${i}`;
      pole.position.set(r.x, r.y + 3.5, r.z);
      pole.castShadow = false;
      this.group.add(pole);
    }
  }

  private ensureWarden() {
    if (this.warden) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.42));
      m.object.position.set(CX + 10, this.heightAt(CX + 10, CZ - 10), CZ - 10);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.warden = m;
    } catch { this.warden = null; }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('LIGHTNING ROD RUN', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('LIGHTNING ROD RUN', 'Go to the relay hut first'); return; }
    this.active = true; this.idx = 0; this.grounded = 0; this.left = ROUND_T; this.rodAge = 0;
    this.strikeAcc = 0; this.strikeIn = STRIKE_EVERY; this.catchCd = 0; this.flashT = 0;
    for (const r of this.rods) r.done = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'lightning-rod-run', text: 'Ground 4 lightning rods in 4 minutes' });
    this.game.hud.toast('STORM RUN!', `4 rods in 4 minutes - finish pays ${PAY.score} dollars${this.raining() ? ' - storm is up' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private groundRod() {
    if (!this.active) return;
    const r = this.rods[this.idx];
    if (!r || r.done) return;
    const fast = this.rodAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    r.done = true; this.grounded++; this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'lightning rod grounded' });
    this.game.hud.toast(`ROD GROUNDED ${this.grounded}/4`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.idx >= this.rods.length) { this.finish(); return; }
    this.rodAge = 0;
  }

  private finish() {
    if (!this.active) return;
    this.active = false; this.wins++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'lightning rod run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'lightning-rod-run', text: `All 4 rods grounded - +${PAY.score} dollars` });
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.hud.toast('SKY STOLEN!', `All 4 rods grounded - +${PAY.score} dollars - heat rising`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lightning-rod-run', text: why });
      this.game.hud.toast('RUN LOST', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.setHud('');
  }

  private strikeNearest() {
    const p = this.game.player.position;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.rods.length; i++) {
      if (this.rods[i].done) continue;
      const d = (this.rods[i].x - p.x) ** 2 + (this.rods[i].z - p.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) return;
    const r = this.rods[best];
    this.flashT = 0.4; this.flashRod = best;
    try { (this.game as any).lightning?.strikeNow?.(); } catch { /* lightning optional */ }
    const midCharge = best === this.idx && bestD < 36;
    if (midCharge) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('STRUCK MID-CHARGE!', `Rod ${best + 1} hit - -${PENALTY_S}s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    } else {
      this.game.hud.toast('STRIKE!', `Rod ${best + 1} took a bolt${best === this.idx ? ' - move on!' : ''}`);
      this.sound('/assets/audio/kenney-interface-sounds/impact_001.ogg', 0.4);
    }
    this.strikeIn = STRIKE_EVERY;
  }

  private updateWarden(dt: number) {
    if (!this.warden) return;
    const wps: [number, number][] = [[-26, -20], [28, -18], [28, 18], [-26, 20]];
    const target = wps[this.wp % wps.length];
    const o = this.warden.object;
    const tx = CX + target[0], tz = CZ + target[1];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.wp++; return; }
    o.position.x += (dx / dist) * PED_SPEED * dt;
    o.position.z += (dz / dist) * PED_SPEED * dt;
    o.position.y = this.heightAt(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { if (!this.warden.ready) return; this.warden.play('walk', 0.15); } catch { /* anim optional */ }
    this.warden.update(dt);
  }

  private syncTips() {
    for (let i = 0; i < this.rods.length; i++) {
      const r = this.rods[i];
      const current = this.active && i === this.idx;
      const scale = current ? 0.5 : 0.35;
      this._m.makeTranslation(r.x, r.y + 7.5, r.z);
      this._m.scale(this._s.set(scale, scale, scale));
      this.tips.setMatrixAt(i, this._m);
      this._c.setHex(r.done ? 0x3cdc5a : current ? 0xffe066 : 0x8866ff);
      this.tips.setColorAt(i, this._c);
      const mat = this.rodMats[i];
      if (mat) {
        if (this.flashT > 0 && this.flashRod === i) mat.emissiveIntensity = 4;
        else if (r.done) mat.emissiveIntensity = 0.9;
        else if (current) mat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 5) * 0.35;
        else mat.emissiveIntensity = 0.25;
      }
    }
    this.tips.visible = true;
    this.tips.count = this.rods.length;
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.flashT > 0) this.flashT -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;

    if (!this.active) {
      this.syncTips();
      this.ring.set(CX, this.heightAt(CX, CZ) + 0.08, CZ, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffd23f : 0x5a6a72);
      this.ring.setVisible(true);
      this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'lightning-rod-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: this.open() ? `Start storm run - 4 rods, finish pays ${PAY.score} dollars` : `Lightning Rod Run (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `LIGHTNING ROD RUN - 4 rods in 4 minutes, each ${PAY.petty} dollars (fast under ${FAST_S}s: double), finish ${PAY.score} dollars${this.raining() ? ' - STORM UP' : ''}${this.wins ? ` - runs won ${this.wins}` : ''}`
        : `LIGHTNING ROD RUN - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 150) this.updateWarden(dt);
      return;
    }

    this.left -= dt; this.rodAge += dt;
    if (this.left <= 0) { this.end(false, `Out of time on rod ${this.idx + 1} of 4`); return; }
    const r = this.rods[this.idx];
    if (!r) { this.end(false, 'No rods left'); return; }

    // 1 Hz strike check
    this.strikeAcc += dt;
    if (this.strikeAcc >= 1) {
      this.strikeAcc = 0;
      this.strikeIn -= 1;
      if (this.strikeIn <= 0) this.strikeNearest();
    }

    this.syncTips();
    this.ring.set(r.x, r.y + 0.08, r.z, 3 + Math.sin(this.game.time * 4) * 0.35);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.beam.setTRS(r.x, r.y, r.z, 1.4, 14, 1.4, 0);
    this.beam.setColor(0xffd23f);
    this.beam.setVisible(true);
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'lightning-rod-ground', x: r.x, y: 1.4, z: r.z, r: 4.5, priority: 5, hold: HOLD_T,
        label: `Ground rod ${this.idx + 1}/4 - hold to work, +${this.rodAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.rodAge < FAST_S ? ' (fast double)' : ''}`,
        act: () => this.groundRod(),
      });
    }

    this.updateWarden(dt);
    if (this.warden && this.catchCd <= 0) {
      const o = this.warden.object.position;
      if ((p.x - o.x) ** 2 + (p.z - o.z) ** 2 < 9) {
        this.catchCd = 2.5;
        this.left = Math.max(0, this.left - PENALTY_S);
        this.game.hud.toast('WARDEN CAUGHT YOU!', `Storm warden - -${PENALTY_S}s`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`ROD ${this.idx + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - r.x, p.z - r.z))}m - strike in ${this.strikeIn}s - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, grounded: this.grounded,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), rodAge: +this.rodAge.toFixed(1),
      strikeIn: this.strikeIn, raining: this.raining(), open: this.open(), wins: this.wins,
      warden: !!this.warden, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.tips.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    for (const m of this.rodMats) m.dispose();
    this.rodMats.length = 0;
    this.poleGeo.dispose();
    this.warden = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.poleGeo) m.geometry.dispose(); });
    delete (this.game as any).lightningRodRun;
  }
}
