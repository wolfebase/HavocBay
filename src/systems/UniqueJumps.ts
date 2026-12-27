import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

const KEY = 'havocbay-unique-jumps-v1';
const BEST_KEY = 'havocbay-unique-jumps-bests-v1';
const ALL_KEY = 'havocbay-unique-jumps-all-v1';
const ALL_BONUS = 2500;
const MIN_AIR = 1.2;
const MIN_SPEED = 12; // m/s at the lip
const SLOWMO = 0.35;
const SKID_AIR = 2.5; // only the biggest clean landings settle with a tire-smoke streak

/** Unique stunt jumps: hit a `city.ramps[]` ramp at speed, stay airborne > 1.2 s and
 *  land clean (upright, no heavy mid-air hit) to bank it. First clear per ramp pays
 *  and persists; the flight itself runs in 0.35x slow-mo. */
export class UniqueJumps implements System {
  private done = new Set<number>();
  private allBonusPaid = false;
  private bests = new Map<string, number>(); // ramp name -> best clean airtime (s)
  private rings: { mat: THREE.MeshBasicMaterial; mesh: THREE.Mesh }[] = [];
  private labels: { sprite: THREE.Sprite; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; last: string; flashUntil: number; flashMargin: number }[] = [];
  private banner: HTMLDivElement;
  private bannerTitle: HTMLDivElement;
  private bannerBody: HTMLDivElement;
  private bannerUntil = -1;
  private counterEl: HTMLDivElement;
  private candidate = -1;
  private flight = -1;
  private airTime = 0;
  private dirty = false;
  private slowmo = false;
  private skidT = 0;
  private skidDur = 0;
  private skidK = 0;
  private allFxT = 0; // remaining time for the staggered ALL JUMPS firework bursts
  private allFxStage = 0;
  private counterPulseT = 0; // remaining gold-pulse time on the JUMPS counter after a new record
  private static readonly COUNTER_PULSE = 1.6;
  private readonly _allFx = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _wheel = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).uniqueJumps = this;
    this.load();
    this.loadBests();
    try { this.allBonusPaid = localStorage.getItem(ALL_KEY) === '1'; } catch { /* fresh run */ }
    this.buildRings();
    if (this.allComplete()) for (const { mat } of this.rings) mat.color.setHex(0xffd166);
    this.banner = document.createElement('div');
    this.banner.id = 'unique-jump-banner';
    this.banner.innerHTML = `<div id="unique-jump-title">UNIQUE JUMP</div><div id="unique-jump-body"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.banner);
    this.bannerTitle = this.banner.querySelector('#unique-jump-title')!;
    this.bannerBody = this.banner.querySelector('#unique-jump-body')!;
    this.counterEl = document.createElement('div');
    this.counterEl.id = 'unique-jumps-counter';
    if (ui) ui.appendChild(this.counterEl);
    const style = document.createElement('style');
    style.textContent = `
      #unique-jump-banner { position:absolute; left:50%; top:110px; transform:translateX(-50%); min-width:340px; text-align:center;
        background:rgba(8,20,28,.85); border:1px solid rgba(90,220,255,.9); border-radius:10px; padding:10px 20px 12px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 0 30px rgba(60,180,255,.35), 0 4px 24px rgba(0,0,0,.55); }
      #unique-jump-banner.on { opacity:1; }
      #unique-jump-title { font-family:'Bebas Neue'; font-size:32px; letter-spacing:6px; color:#6ee7ff; text-shadow:0 0 16px rgba(60,200,255,.8), 0 2px 8px rgba(0,0,0,.9); }
      #unique-jump-body { font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #unique-jumps-counter { position:absolute; left:26px; bottom:318px; font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#6ee7ff; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(60,180,255,.6); transform-origin:left bottom; }`;
    document.head.appendChild(style);
    this.renderCounter();
    this.game.bus.on('impact', (e) => {
      if (this.flight < 0 || e.vehicle !== this.game.player.vehicle || e.vehicle.grounded !== 0) return;
      if (e.force / Math.max(1, e.vehicle.spec.mass) > 200) this.dirty = true;
    });
    this.game.bus.on('playerDied', () => this.abortFlight());
    this.game.bus.on('playerExitVehicle', () => this.abortFlight());
  }

  private load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
      if (Array.isArray(saved)) for (const i of saved) if (Number.isInteger(i) && i >= 0) this.done.add(i);
    } catch { /* fresh run */ }
  }

  private save() { try { localStorage.setItem(KEY, JSON.stringify([...this.done])); } catch { /* storage unavailable */ } }

  private allComplete(): boolean { const total = this.game.city.ramps.length; return total > 0 && this.done.size >= total; }

  private payAllBonus(v: Vehicle) {
    if (this.allBonusPaid) return;
    this.allBonusPaid = true;
    try { localStorage.setItem(ALL_KEY, '1'); } catch { /* storage unavailable */ }
    this.game.bus.emit('cash', { amount: ALL_BONUS, reason: 'uniqueJumps all complete' });
    this.showBanner('ALL JUMPS COMPLETE!', `${this.game.city.ramps.length}/${this.game.city.ramps.length} RAMPS · +$${ALL_BONUS}`);
    this.game.hud?.toast('ALL JUMPS COMPLETE!', `Every ramp cleared · +$${ALL_BONUS}`, 4);
    (this.game as any).floaters?.spawn('ALL JUMPS!', v.position.clone().add(new THREE.Vector3(0, 3, 0)), '#ffd166', 1.8);
    this.game.shake = Math.max(this.game.shake, 0.05);
    for (const { mat } of this.rings) mat.color.setHex(0xffd166);
    this._allFx.copy(v.position);
    this.allFxStage = 1; this.allFxT = 0.18;
    this.allFxBurst(1, 36, 1.6);
  }

  private allFxBurst(yOff: number, count: number, intensity: number) {
    const fx = (this.game as any).fx;
    if (!fx?.emit) return;
    this._wheel.copy(this._allFx); this._wheel.y += yOff;
    this._dir.set(0, 1, 0);
    fx.emit('sparks', this._wheel, { count, intensity, color: 0xffd166, dir: this._dir });
  }

  private tickAllFx(dt: number) {
    if (this.allFxT <= 0) return;
    this.allFxT -= dt;
    if (this.allFxT > 0) return;
    if (this.allFxStage === 1) { this.allFxStage = 2; this.allFxT = 0.18; this.allFxBurst(3, 28, 1.4); }
    else if (this.allFxStage === 2) { this.allFxStage = 0; this.allFxBurst(1.5, 20, 1.2); }
    else this.allFxStage = 0;
  }

  /** Clear all unique-jump progress (cheat `reset jumps`). Returns ramps cleared. */
  resetJumps(): number {
    const cleared = this.done.size;
    this.done.clear();
    this.bests.clear();
    this.allBonusPaid = false;
    this.counterPulseT = 0;
    for (const lab of this.labels) { lab.flashUntil = 0; lab.flashMargin = 0; }
    this.abortFlight();
    try { localStorage.removeItem(KEY); localStorage.removeItem(BEST_KEY); localStorage.removeItem(ALL_KEY); } catch { /* storage unavailable */ }
    this.refreshLabels();
    this.renderCounter();
    return cleared;
  }

  private loadBests() {
    try {
      const saved = JSON.parse(localStorage.getItem(BEST_KEY) ?? '{}') as unknown;
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [name, v] of Object.entries(saved as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) this.bests.set(name, v);
        }
      }
    } catch { /* fresh run */ }
  }

  private saveBests() {
    try { localStorage.setItem(BEST_KEY, JSON.stringify(Object.fromEntries(this.bests))); } catch { /* storage unavailable */ }
  }

  private recordBest(ramp: { name: string }, air: number): { record: boolean; margin: number } {
    const prev = this.bests.get(ramp.name) ?? 0;
    if (air <= prev) return { record: false, margin: 0 };
    this.bests.set(ramp.name, air);
    this.saveBests();
    return { record: true, margin: air - prev };
  }

  private buildRings() {
    const geo = new THREE.RingGeometry(1.5, 1.9, 28);
    for (const r of this.game.city.ramps) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x6ee7ff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      this._dir.set(Math.sin(r.yaw), 0, Math.cos(r.yaw));
      mesh.position.set(r.position.x + this._dir.x * (r.length + 1.2), r.position.y + r.height + 0.15, r.position.z + this._dir.z * (r.length + 1.2));
      mesh.rotation.x = -Math.PI / 2;
      this.game.gfx.scene.add(mesh);
      markers(this.game).adopt(mesh);
      this.rings.push({ mat, mesh });
      const canvas = document.createElement('canvas');
      canvas.width = 256; canvas.height = 96;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false, toneMapped: false }));
      sprite.scale.set(6, 2.25, 1);
      sprite.position.copy(mesh.position).add(new THREE.Vector3(0, 2.4, 0));
      sprite.visible = false;
      this.game.gfx.scene.add(sprite);
      this.labels.push({ sprite, canvas, ctx: canvas.getContext('2d')!, tex, last: '', flashUntil: 0, flashMargin: 0 });
    }
    this.refreshLabels();
  }

  private flashBest(i: number, margin: number) {
    const lab = this.labels[i];
    if (!lab || margin <= 0) return;
    lab.flashUntil = this.game.time + 3; lab.flashMargin = margin;
    this.refreshLabel(i);
  }

  private tickLabelFlashes() {
    for (let i = 0; i < this.labels.length; i++) {
      const lab = this.labels[i];
      if (lab.flashUntil > 0 && this.game.time >= lab.flashUntil) { lab.flashUntil = 0; lab.flashMargin = 0; this.refreshLabel(i); }
    }
  }

  private refreshLabel(i: number) {
    const lab = this.labels[i]; const ramp = this.game.city.ramps[i];
    if (!lab || !ramp) return;
    const best = this.bests.get(ramp.name);
    if (best === undefined) { lab.sprite.visible = false; lab.last = ''; return; }
    const cleared = this.done.has(i);
    const flashing = lab.flashUntil > this.game.time && lab.flashMargin > 0;
    const text = flashing ? `BEST ${best.toFixed(1)}s · +${lab.flashMargin.toFixed(1)}s` : `BEST ${best.toFixed(1)}s`;
    const key = `${text}|${cleared ? 1 : 0}`;
    if (key === lab.last) { lab.sprite.visible = true; return; }
    lab.last = key;
    const color = cleared ? '#ffd166' : '#6ee7ff';
    const { ctx, canvas } = lab;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(8,20,28,0.78)';
    ctx.beginPath(); ctx.roundRect(flashing ? 14 : 38, 22, flashing ? 228 : 180, 52, 12); ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = color; ctx.font = `${flashing ? 36 : 44}px 'Bebas Neue', Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 49);
    lab.tex.needsUpdate = true;
    lab.sprite.visible = true;
  }

  private refreshLabels() { for (let i = 0; i < this.labels.length; i++) this.refreshLabel(i); }

  private pulseCounter() {
    this.counterPulseT = UniqueJumps.COUNTER_PULSE;
    this.renderCounter();
  }

  private tickCounterPulse(dt: number) {
    if (this.counterPulseT <= 0) return;
    this.counterPulseT -= dt;
    if (this.counterPulseT <= 0) { this.renderCounter(); return; }
    const phase = 1 - this.counterPulseT / UniqueJumps.COUNTER_PULSE;
    const pop = 1 + Math.sin(phase * Math.PI) * 0.18;
    this.counterEl.style.transform = `scale(${pop.toFixed(3)})`;
    this.counterEl.style.color = '#ffd166';
    this.counterEl.style.textShadow = '0 2px 8px rgba(0,0,0,.9), 0 0 18px rgba(255,209,102,.95), 0 0 34px rgba(255,180,40,.7)';
  }

  private renderCounter() {
    this.counterEl.textContent = `JUMPS ${this.done.size}/${this.game.city.ramps.length}`;
    if (this.counterPulseT > 0) {
      this.counterEl.style.color = '#ffd166';
    } else {
      this.counterEl.style.color = this.allComplete() ? '#ffd166' : '#6ee7ff';
      this.counterEl.style.transform = '';
      this.counterEl.style.textShadow = '';
    }
    const lines = this.game.city.ramps.map((r) => {
      const best = this.bests.get(r.name);
      return `${r.name}: ${best !== undefined ? `${best.toFixed(1)}s` : '—'}`;
    });
    this.counterEl.title = lines.length ? `Best air per ramp\n${lines.join('\n')}` : 'Best air per ramp';
  }

  private showBanner(title: string, body: string) {
    this.bannerTitle.textContent = title;
    this.bannerBody.textContent = body;
    this.banner.classList.add('on');
    this.bannerUntil = this.game.time + 3;
  }

  private marginHtml(marginText: string, monster: boolean) {
    return marginText ? `<span style="color:${monster ? '#ffd166' : '#fff'};text-shadow:${monster ? '0 0 14px rgba(255,209,102,.95),0 2px 6px rgba(0,0,0,.9)' : '0 2px 6px rgba(0,0,0,.9)'}">${marginText}</span>` : '';
  }

  private showBannerMargin(title: string, body: string, marginText: string, monster: boolean, suffix = '') {
    this.bannerTitle.textContent = title;
    this.bannerBody.innerHTML = `${body}${this.marginHtml(marginText, monster)}${suffix}`;
    this.banner.classList.add('on');
    this.bannerUntil = this.game.time + 3;
  }

  private setSlowmo(on: boolean) {
    if (on && !this.slowmo && Math.abs(this.game.timeScale - 1) < 0.001) { this.game.timeScale = SLOWMO; this.slowmo = true; }
    else if (!on && this.slowmo && Math.abs(this.game.timeScale - SLOWMO) < 0.001) { this.game.timeScale = 1; this.slowmo = false; }
    else if (on && this.slowmo) return;
    // If another system took over timeScale while we held it, give up without clobbering it.
    if (!on && this.slowmo) this.slowmo = false;
  }

  private abortFlight() {
    this.flight = -1; this.airTime = 0; this.dirty = false; this.candidate = -1; this.skidT = 0;
    this.setSlowmo(false);
  }

  private startSkid(air: number) {
    this.skidDur = Math.min(0.8, 0.4 + (air - SKID_AIR) * 0.12);
    this.skidT = this.skidDur;
    this.skidK = Math.min(1.2, 0.6 + (air - SKID_AIR) * 0.2);
  }

  private tickSkid(v: Vehicle, dt: number) {
    if (this.skidT <= 0) return;
    this.skidT -= dt;
    const fx = (this.game as any).fx;
    if (this.skidT <= 0 || !fx?.emit || v.destroyed || v.grounded < 2 || Math.abs(v.speed) < 3) { this.skidT = 0; return; }
    // Fade linearly over the streak so the smoke dies down as the car settles,
    // and smoke harder when the car is actually sliding (slip 0..1).
    const fade = Math.max(0, Math.min(1, this.skidT / Math.max(0.001, this.skidDur)));
    const slipK = 0.6 + Math.max(0, Math.min(1, v.slip)) * 0.8;
    const intensity = this.skidK * slipK * fade * 0.8;
    const s = v.spec;
    const lv = v.body.linvel();
    this._vel.set(lv.x, 0, lv.z);
    for (const lx of [s.wheelXR, -s.wheelXR]) {
      this._wheel.set(lx, -0.35, -s.wheelZr).applyQuaternion(v.quaternion).add(v.position);
      if (this._wheel.y < 0.12) this._wheel.y = 0.12;
      fx.emit('tireSmoke', this._wheel, { intensity, vel: this._vel });
    }
  }

  private startFlight(idx: number) {
    this.flight = idx; this.airTime = 0; this.dirty = false;
    this.setSlowmo(true);
  }

  private landingBurst(v: Vehicle, air: number) {
    const fx = (this.game as any).fx;
    if (!fx?.emit) return;
    const over = Math.max(0, air - MIN_AIR);
    const k = Math.min(1.6, 0.55 + over * 0.45);
    const dustCount = Math.min(12, 4 + Math.round(air * 3));
    const sparkCount = Math.min(6, 2 + Math.round(air * 1.5));
    const s = v.spec;
    const wheels: [number, number][] = [[s.wheelX, s.wheelZf], [-s.wheelX, s.wheelZf], [s.wheelXR, -s.wheelZr], [-s.wheelXR, -s.wheelZr]];
    v.forward(this._fwd);
    this._dir.copy(this._fwd).multiplyScalar(-1);
    for (const [lx, lz] of wheels) {
      this._wheel.set(lx, -0.35, lz).applyQuaternion(v.quaternion).add(v.position);
      if (this._wheel.y < 0.12) this._wheel.y = 0.12;
      this._vel.copy(this._fwd).multiplyScalar(Math.abs(v.speed) * 0.3);
      fx.emit('dust', this._wheel, { count: dustCount, intensity: k, vel: this._vel });
      fx.emit('sparks', this._wheel, { count: sparkCount, intensity: k * 0.7, dir: this._dir });
    }
  }

  private badLandingPuff(v: Vehicle, air: number) {
    const fx = (this.game as any).fx;
    if (!fx?.emit) return;
    const count = Math.min(8, 3 + Math.round(air * 2));
    const k = Math.min(1, 0.5 + air * 0.15);
    this._wheel.copy(v.position); this._wheel.y = Math.max(0.15, this._wheel.y - 0.35);
    fx.emit('dust', this._wheel, { count, intensity: k, color: 0x9a9a9a });
  }

  private land(v: Vehicle) {
    const idx = this.flight;
    this.flight = -1; this.candidate = -1;
    this.setSlowmo(false);
    const air = this.airTime; this.airTime = 0;
    if (idx < 0 || v.destroyed) return;
    const ramp = this.game.city.ramps[idx];
    if (!ramp) return;
    if (air <= MIN_AIR) return;
    if (this.dirty || v.grounded < 2 || v.upright < 0.55 || Math.abs(v.speed) < 3) {
      this.badLandingPuff(v, air);
      this.game.hud?.toast('CRASHED THE LANDING', `${ramp.name} · ${air.toFixed(1)}s air`, 2.2);
      return;
    }
    this.landingBurst(v, air);
    if (air > SKID_AIR) this.startSkid(air);
    const best = this.recordBest(ramp, air);
    const isRecord = best.record;
    if (isRecord) this.pulseCounter();
    const marginText = isRecord && best.margin > 0 && best.margin < air ? ` · +${best.margin.toFixed(1)}s` : '';
    const monster = best.margin >= 0.5;
    if (isRecord && best.margin < air) this.flashBest(idx, best.margin);
    const first = !this.done.has(idx);
    if (first) {
      this.done.add(idx); this.save(); this.refreshLabel(idx); this.renderCounter();
      const reward = 400 + Math.round(air * 100);
      this.game.bus.emit('cash', { amount: reward, reason: 'uniqueJump' });
      const baseBanner = `${ramp.name.toUpperCase()} · ${air.toFixed(1)}s · +$${reward}${isRecord ? ' · NEW AIR RECORD' : ''}`;
      const baseToast = `${ramp.name} · +$${reward}${isRecord ? ' · NEW AIR RECORD' : ''}`;
      if (isRecord && marginText) {
        this.showBannerMargin(`UNIQUE JUMP ${this.done.size}/${this.game.city.ramps.length}`, baseBanner, marginText, monster);
        this.game.hud?.toast(`UNIQUE JUMP ${this.done.size}/${this.game.city.ramps.length}`, `${baseToast}${this.marginHtml(marginText, monster)}`, 3);
      } else {
        this.showBanner(`UNIQUE JUMP ${this.done.size}/${this.game.city.ramps.length}`, baseBanner);
        this.game.hud?.toast(`UNIQUE JUMP ${this.done.size}/${this.game.city.ramps.length}`, baseToast, 3);
      }
      (this.game as any).floaters?.spawn('UNIQUE JUMP!', v.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '#6ee7ff', 1.5);
      this.game.shake = Math.max(this.game.shake, 0.02);
      if (this.allComplete()) this.payAllBonus(v);
    } else {
      this.game.bus.emit('cash', { amount: 75, reason: 'uniqueJump repeat' });
      if (isRecord) {
        this.renderCounter();
        if (marginText) {
          this.showBannerMargin('NEW AIR RECORD', `${ramp.name.toUpperCase()} · ${air.toFixed(1)}s`, marginText, monster, ' · +$75');
          this.game.hud?.toast('NEW AIR RECORD', `${ramp.name} · ${air.toFixed(1)}s${this.marginHtml(marginText, monster)} · +$75`, 2.2);
        } else {
          this.showBanner('NEW AIR RECORD', `${ramp.name.toUpperCase()} · ${air.toFixed(1)}s · +$75`);
          this.game.hud?.toast('NEW AIR RECORD', `${ramp.name} · ${air.toFixed(1)}s · +$75`, 2.2);
        }
      } else {
        this.game.hud?.toast('JUMP AGAIN', `${ramp.name} · ${air.toFixed(1)}s · +$75`, 2.2);
      }
    }
  }

  update(dt: number) {
    const g = this.game;
    this.tickCounterPulse(dt);
    this.tickLabelFlashes();
    this.tickAllFx(dt);
    if (g.dead) { this.abortFlight(); return; }
    if (this.bannerUntil > 0 && g.time > this.bannerUntil) { this.banner.classList.remove('on'); this.bannerUntil = -1; }
    // Slow-mo ownership lost to pause/photo/cheats — never restore over them.
    if (this.slowmo && Math.abs(g.timeScale - SLOWMO) > 0.001) this.slowmo = false;
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed) { if (this.flight >= 0 || this.candidate >= 0) this.abortFlight(); this.skidT = 0; return; }
    this.tickSkid(pv, dt);
    const ramps = g.city.ramps;
    if (this.flight >= 0) {
      if (pv.grounded >= 2) this.land(pv);
      else if (pv.grounded === 0) {
        this.airTime += dt;
        if (this.airTime > 6) { this.flight = -1; this.setSlowmo(false); this.airTime = 0; } // runaway: drop the slow-mo
      }
      this.updateRings(dt);
      return;
    }
    if (pv.grounded === 0) {
      if (this.candidate >= 0) { const idx = this.candidate; this.candidate = -1; this.startFlight(idx); }
      else this.candidate = -1; // airborne without a ramp candidate: ordinary jump, stay normal
    } else {
      // Arm when crossing the ramp footprint at speed, heading along it.
      this.candidate = -1;
      if (Math.abs(pv.speed) >= MIN_SPEED) {
        pv.forward(this._fwd);
        for (let i = 0; i < ramps.length; i++) {
          const r = ramps[i];
          this._dir.set(Math.sin(r.yaw), 0, Math.cos(r.yaw));
          if (this._fwd.dot(this._dir) < 0.6) continue;
          const rx = pv.position.x - r.position.x, rz = pv.position.z - r.position.z;
          const along = rx * this._dir.x + rz * this._dir.z;
          const lateral = Math.abs(rx * this._dir.z - rz * this._dir.x);
          if (along >= -2 && along <= r.length + 1 && lateral < 5) { this.candidate = i; break; }
        }
      }
    }
    this.updateRings(dt);
  }

  private updateRings(dt: number) {
    const g = this.game;
    const allDone = this.allComplete();
    for (let i = 0; i < this.rings.length; i++) {
      const { mat, mesh } = this.rings[i];
      const done = this.done.has(i);
      mat.color.setHex(allDone ? 0xffd166 : done ? 0x4ade80 : 0x6ee7ff);
      mat.opacity = allDone ? 0.95 : done ? 0.35 : 0.55 + Math.sin(g.time * 4 + i * 1.3) * 0.3;
      const s = allDone ? 1.15 : done ? 1 : 1 + Math.sin(g.time * 4 + i * 1.3) * 0.08;
      mesh.scale.set(s, s, 1);
      const distSq = mesh.position.distanceToSquared(g.player.position);
      if (!done && distSq < 150 * 150) {
        g.frameBlips.push({ x: mesh.position.x, z: mesh.position.z, color: '#6ee7ff' });
      }
      const lab = this.labels[i];
      if (lab) {
        const ramp = g.city.ramps[i];
        if (!ramp || !this.bests.has(ramp.name)) {
          lab.sprite.visible = false;
        } else {
          const dist = Math.sqrt(distSq);
          const opacity = dist <= 120 ? 1 : dist >= 180 ? 0 : 1 - (dist - 120) / 60;
          (lab.sprite.material as THREE.SpriteMaterial).opacity = opacity;
          if (opacity <= 0) {
            lab.sprite.visible = false;
          } else {
            lab.sprite.visible = true;
            lab.sprite.position.y = mesh.position.y + 2.4 + Math.sin(g.time * 2 + i * 1.3) * 0.15;
          }
        }
      }
    }
    void dt;
  }
}
