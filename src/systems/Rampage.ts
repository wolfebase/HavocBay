import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City, rng } from '../world/City';
import { WEAPONS } from './Weapons';

const KEY = 'havocbay-rampage-v1';
const DURATION = 90;
const TARGETS = [10, 12, 15];
const TOKEN_COUNT = 8;
const TOKEN_RESPAWN_S = 120;
const MAX_BONUS = 60; // +15 max health per completion, capped
const SURGE_WINDOW = 300; // two surge completions inside this many seconds raise the next surge to x3
const PREVIEW_R = 12; // m: show the next tier/target once a skull token is this close
const DEATH_TOAST_DELAY_MS = 8200;
const RIFLE = WEAPONS.findIndex((w) => w.key === 'rifle');

interface Token { x: number; z: number; group: THREE.Group; icon: THREE.Group; ring: THREE.Mesh; phase: number; hidden: boolean; respawnAt: number; }

interface Record { completed: number; attempts: number; best: number; bonus: number; }

/** Skull tokens: grab one for a 90 s rampage — rifle equipped, infinite ammo, score kills/wrecks.
 *  Reach the target for cash plus a permanent +15 max-health bonus; tokens respawn after 2 min.
 *  Each completion raises the next tier's target (10 → 12 → 15 → 18 …) and scales its reward. */
export class Rampage implements System {
  private tokens: Token[] = [];
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private previewEl: HTMLDivElement;
  private previewToken: Token | null = null;
  private previewVisible = false;
  private previewText = '';
  private active = false;
  private timeLeft = 0;
  private kills = 0;
  private wrecks = 0;
  private target = TARGETS[0];
  private tier = 1;
  private record: Record = { completed: 0, attempts: 0, best: 0, bonus: 0 };
  private snapshot: { ammo: number[]; reserve: number[]; current: number } | null = null;
  private surgeTimes: number[] = []; // in-session only: game.time of each surge completion
  private pendingDeathToast: { score: number; target: number; nextTier: number; nextTarget: number; isRecord: boolean; dueAt: number } | null = null;

  constructor(private game: Game) {
    (game as any).rampage = this;
    this.root = document.createElement('div');
    this.root.id = 'rampage';
    this.root.innerHTML = `<div id="rampage-title">RAMPAGE!</div><div id="rampage-body"></div>`;
    this.previewEl = document.createElement('div');
    this.previewEl.id = 'rampage-preview';
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    try { this.game.hud.region('tr').appendChild(this.previewEl); }
    catch { if (ui) ui.appendChild(this.previewEl); }
    const style = document.createElement('style');
    style.textContent = `
      #rampage { position:absolute; left:50%; top:330px; transform:translateX(-50%); min-width:320px; text-align:center;
        background:rgba(24,4,10,.82); border:1px solid rgba(255,60,70,.85); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 0 28px rgba(255,30,50,.35), 0 4px 24px rgba(0,0,0,.55); }
      #rampage.on { opacity:1; }
      #rampage-title { font-family:'Bebas Neue'; font-size:24px; letter-spacing:6px; color:#ff5a4a; text-shadow:0 2px 10px rgba(255,0,0,.8); }
      #rampage-body { font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #rampage-body .low { color:#ff6b6b; animation:ramp-blink .5s steps(2) infinite; }
      #rampage.surge { border-color:rgba(255,210,62,.95); background:rgba(52,30,4,.9);
        box-shadow:0 0 34px rgba(255,180,0,.55), 0 0 18px rgba(255,40,40,.55), 0 4px 24px rgba(0,0,0,.55); }
      #rampage.surge #rampage-title { color:#ffd23e; text-shadow:0 2px 12px rgba(255,40,40,.9), 0 0 18px rgba(255,180,0,.7); }
      #rampage-body .surge { color:#ffd23e; animation:ramp-surge 1s ease-in-out infinite; }
      @keyframes ramp-surge { 50% { text-shadow:0 0 12px rgba(255,40,40,1), 0 2px 6px rgba(0,0,0,.9); } }
      @keyframes ramp-blink { 50% { opacity:.45; } }
      #rampage-preview { position:static; display:none; max-width:260px; white-space:pre-line;
        font-family:'Bebas Neue'; font-size:17px; letter-spacing:3px; line-height:1.35; color:#ff8a7a; text-align:right;
        background:rgba(24,4,10,.82); border:1px solid rgba(255,60,70,.85); border-radius:8px; padding:5px 12px;
        pointer-events:none; box-shadow:0 0 20px rgba(255,30,50,.35); }
      #rampage-preview.on { display:block; }`;
    document.head.appendChild(style);
    this.titleEl = this.root.querySelector('#rampage-title')!;
    this.bodyEl = this.root.querySelector('#rampage-body')!;
    this.load();
    this.seed();
    this.game.bus.on('pedHit', (e) => { const pv = this.game.player.vehicle; if (!(this.game as any).damage?.innocent && (!e.byVehicle || (pv && e.position.distanceTo(pv.position) < 8))) this.countKill(e.position); });
    this.game.bus.on('vehicleDestroyed', (e) => { if (e.byPlayer !== false) this.countWreck(e.vehicle.position); });
    this.game.bus.on('playerDied', () => this.end(false, true));
  }

  recordInfo(): Record { return { ...this.record }; }

  busy(): boolean { return this.active || this.previewVisible; }

  private targetFor(completed: number): number {
    if (completed < TARGETS.length) return TARGETS[completed];
    return TARGETS[TARGETS.length - 1] + (completed - (TARGETS.length - 1)) * 3;
  }

  private pruneSurge(now: number) {
    const cutoff = now - SURGE_WINDOW;
    let i = 0;
    while (i < this.surgeTimes.length && this.surgeTimes[i] <= cutoff) i++;
    if (i > 0) this.surgeTimes.splice(0, i);
  }

  private surgeMult(now: number, level = 0): number {
    if (level >= 5) return 3; // max heat always pays triple, no streak needed
    this.pruneSurge(now);
    return this.surgeTimes.length >= 2 ? 3 : 2;
  }

  private load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record>;
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
      this.record = { completed: n(d.completed), attempts: n(d.attempts), best: n(d.best), bonus: Math.min(MAX_BONUS, n(d.bonus)) };
    } catch { /* fresh record */ }
    (this.game.player as any).maxHealth = 100 + this.record.bonus;
  }

  private save() { try { localStorage.setItem(KEY, JSON.stringify(this.record)); } catch { /* storage unavailable */ } }

  private seed() {
    const R = rng(0x9a17);
    const { PITCH, HALF, BLOCK, SIDEWALK } = City;
    const edge = BLOCK / 2 - SIDEWALK / 2;
    const headMat = new THREE.MeshStandardMaterial({ color: 0xe8e0d0, emissive: 0xff3030, emissiveIntensity: 1.1, roughness: 0.5 });
    const jawMat = new THREE.MeshStandardMaterial({ color: 0xcfc4b0, emissive: 0xff3030, emissiveIntensity: 0.6, roughness: 0.5 });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff4040, transparent: true, opacity: 0.8, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    for (let i = 0; i < TOKEN_COUNT; i++) {
      const bi = Math.floor(R() * (2 * HALF)) - HALF;
      const bj = Math.floor(R() * (2 * HALF)) - HALF;
      const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
      const side = Math.floor(R() * 4), t = (R() - 0.5) * (BLOCK - SIDEWALK - 2);
      const x = side === 0 ? cx - edge : side === 1 ? cx + edge : cx + t;
      const z = side === 0 ? cz + t : side === 1 ? cz + t : side === 2 ? cz - edge : cz + edge;
      const icon = new THREE.Group();
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 12), headMat);
      head.scale.set(1, 1.1, 0.9); head.position.y = 0.62;
      const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.22), jawMat);
      jaw.position.set(0, 0.38, 0.06);
      icon.add(head, jaw);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.72, 24), ringMat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06;
      const group = new THREE.Group();
      group.add(icon, ring);
      group.position.set(x, 0.18, z);
      this.game.gfx.scene.add(group);
      { const mk = markers(this.game); mk.adopt(head); mk.adopt(jaw); mk.adopt(ring); }
      this.tokens.push({ x, z, group, icon, ring, phase: Math.random() * Math.PI * 2, hidden: false, respawnAt: 0 });
    }
  }

  private start() {
    const g = this.game;
    const w = (g as any).weapons as { ammo: number[]; reserve: number[]; current: number } | undefined;
    if (!w) return;
    this.snapshot = { ammo: [...w.ammo], reserve: [...w.reserve], current: w.current };
    w.current = RIFLE >= 0 ? RIFLE : 1;
    this.tier = this.record.completed + 1;
    this.target = this.targetFor(this.record.completed);
    this.previewToken = null;
    this.previewVisible = false;
    this.previewEl.classList.remove('on');
    this.pendingDeathToast = null;
    this.active = true;
    this.timeLeft = DURATION;
    this.kills = 0;
    this.wrecks = 0;
    this.record.attempts++;
    this.save();
    g.bus.emit('mission', { kind: 'start', id: 'rampage', text: `tier ${this.tier} · target ${this.target}` });
    g.hud?.toast('RAMPAGE!', `TIER ${this.tier} · ${this.target} kills/wrecks in ${DURATION}s · infinite ammo`, 3);
    (g as any).floaters?.spawn('RAMPAGE!', g.player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '#ff5a4a', 1.6);
    g.shake = Math.max(g.shake, 0.02);
  }

  private countKill(pos: THREE.Vector3) {
    if (!this.active || this.game.dead) return;
    if (pos.distanceTo(this.game.player.position) > 60) return;
    this.kills++;
    this.checkDone();
  }

  private countWreck(pos: THREE.Vector3) {
    if (!this.active || this.game.dead) return;
    if (pos.distanceTo(this.game.player.position) > 100) return;
    this.wrecks++;
    this.checkDone();
  }

  private checkDone() { if (this.active && this.score >= this.target) this.end(true); }

  private end(won: boolean, died = false) {
    if (!this.active) return;
    this.active = false;
    this.root.classList.remove('on');
    this.root.classList.remove('surge');
    const g = this.game;
    const w = (g as any).weapons as { ammo: number[]; reserve: number[]; current: number } | undefined;
    if (w && this.snapshot) { w.ammo = this.snapshot.ammo; w.reserve = this.snapshot.reserve; w.current = this.snapshot.current; }
    this.snapshot = null;
    const score = this.score;
    const isRecord = score > 0 && score > this.record.best;
    if (score > this.record.best) this.record.best = score;
    if (won) {
      this.record.completed++;
      const gained = this.record.bonus < MAX_BONUS ? Math.min(15, MAX_BONUS - this.record.bonus) : 0;
      this.record.bonus += gained;
      const wanted = g.wanted as { level: number; addHeat?: (h: number) => void } | undefined;
      const surge = !!wanted && wanted.level >= 3;
      const maxHeat = !!wanted && wanted.level >= 5;
      const addHeat = surge && wanted && wanted.level < 5 ? wanted.addHeat : undefined;
      const heatAdded = typeof addHeat === 'function';
      if (heatAdded) addHeat(100);
      const surgeMult = surge ? this.surgeMult(g.time, wanted?.level ?? 0) : 1;
      const reward = (750 + 100 * (this.tier - 1) + 50 * score) * surgeMult;
      if (surge) this.surgeTimes.push(g.time);
      (g.player as any).maxHealth = 100 + this.record.bonus;
      g.player.health = Math.min(100 + this.record.bonus, g.player.health + gained + 50);
      this.save();
      g.bus.emit('mission', { kind: 'pass', id: 'rampage', text: `tier ${this.tier} · ${score} · $${reward}${surge ? (maxHeat ? ` · MAX HEAT x${surgeMult}` : ` · WANTED SURGE x${surgeMult}`) : ''} · next target ${this.targetFor(this.record.completed)}` });
      g.bus.emit('cash', { amount: reward, reason: surge ? 'rampage wanted surge' : 'rampage' });
      g.shake = Math.max(g.shake, 0.03);
      const healthNote = gained > 0 ? `max health +${gained} (now ${100 + this.record.bonus})` : 'max-health bonus maxed';
      g.hud?.toast(`RAMPAGE DONE +$${reward}`, healthNote + (surge ? (maxHeat ? ` · MAX HEAT x${surgeMult} · NO HEAT GAIN` : heatAdded ? ` · WANTED SURGE x${surgeMult} · HEAT +1★` : ` · WANTED SURGE x${surgeMult}`) : ''), 4);
      if (maxHeat) (g as any).floaters?.spawn(`MAX HEAT x${surgeMult}`, g.player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '#ffd23e', 1.8);
      else if (surge) (g as any).floaters?.spawn(`WANTED SURGE x${surgeMult}`, g.player.position.clone().add(new THREE.Vector3(0, 2.2, 0)), '#ff4040', 1.6);
    } else if (died) {
      const nextTier = this.record.completed + 1;
      const nextTarget = this.targetFor(this.record.completed);
      this.save();
      this.pendingDeathToast = { score, target: this.target, nextTier, nextTarget, isRecord, dueAt: performance.now() + DEATH_TOAST_DELAY_MS };
    } else if (!died && score > 0) {
      const reward = 75 * score;
      const nextTier = this.record.completed + 1;
      const nextTarget = this.targetFor(this.record.completed);
      this.save();
      g.bus.emit('mission', { kind: 'fail', id: 'rampage', text: `tier ${nextTier} · ${score}/${this.target} · +$${reward}` });
      g.bus.emit('cash', { amount: reward, reason: 'rampage partial' });
      g.hud?.toast('RAMPAGE FAILED', `${score}/${this.target} · SHORT BY ${this.target - score} · partial +$${reward} · STILL TIER ${nextTier} · NEED ${nextTarget} NEXT`, 3);
    } else if (!died) {
      const nextTier = this.record.completed + 1;
      const nextTarget = this.targetFor(this.record.completed);
      this.save();
      g.bus.emit('mission', { kind: 'fail', id: 'rampage', text: `tier ${nextTier} · 0/${this.target}` });
      g.hud?.toast('RAMPAGE FAILED', `no kills in ${DURATION}s · SHORT BY ${this.target} · STILL TIER ${nextTier} · NEED ${nextTarget} NEXT`, 3);
    }
  }

  private get score() { return this.kills + this.wrecks; }

  update(dt: number) {
    const g = this.game;
    if (this.pendingDeathToast) {
      if (this.active) this.pendingDeathToast = null;
      else if (!g.dead && performance.now() >= this.pendingDeathToast.dueAt) {
        const p = this.pendingDeathToast;
        this.pendingDeathToast = null;
        g.hud?.toast('RAMPAGE FAILED', `${p.score}/${p.target} · SHORT BY ${p.target - p.score} · STILL TIER ${p.nextTier} · NEED ${p.nextTarget} NEXT${p.isRecord ? ` · NEW BEST ${p.score}` : ''}`, 3);
      }
    }
    if (g.dead) { this.previewVisible = false; this.previewEl.classList.remove('on'); return; }
    const pl = g.player;
    const radius = pl.vehicle ? 2.6 : 1.6;
    let preview: Token | null = null;
    let previewD2 = PREVIEW_R * PREVIEW_R;
    for (const t of this.tokens) {
      if (t.hidden) {
        if (g.time >= t.respawnAt) { t.hidden = false; t.group.visible = true; }
        else continue;
      }
      t.icon.rotation.y += dt * 2.6;
      t.icon.position.y = Math.sin(g.time * 2.4 + t.phase) * 0.12;
      const s = 1 + Math.sin(g.time * 3 + t.phase) * 0.14;
      t.ring.scale.set(s, s, 1);
      const dx = pl.position.x - t.x, dz = pl.position.z - t.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 150 * 150 && Math.abs(pl.position.y - 0.18) < 3) g.frameBlips.push({ x: t.x, z: t.z, color: '#ff4040' });
      if (!this.active && g.started && d2 < previewD2 && Math.abs(pl.position.y - 0.18) < 3) { preview = t; previewD2 = d2; }
      if (!this.active && g.started && d2 < radius * radius && Math.abs(pl.position.y - 0.18) < 3) {
        t.hidden = true; t.group.visible = false; t.respawnAt = g.time + TOKEN_RESPAWN_S;
        (g as any).fx?.emit?.('sparks', new THREE.Vector3(t.x, 0.7, t.z), { count: 12, intensity: 0.8 });
        this.start();
      }
    }
    if (this.active || !preview) {
      if (this.previewToken) this.previewToken = null;
      this.previewVisible = false;
      this.previewEl.classList.remove('on');
    } else {
      const tier = this.record.completed + 1;
      const target = this.targetFor(this.record.completed);
      const text = `RAMPAGE NEAR\nTIER ${tier} · TARGET ${target}\nGRAB SKULL · ${Math.round(Math.sqrt(previewD2))}m`;
      if (text !== this.previewText) { this.previewText = text; this.previewEl.textContent = text; }
      this.previewVisible = true;
      this.previewEl.classList.add('on');
      if (this.previewToken !== preview && !pl.vehicle && !(g as any).flying) {
        this.previewToken = preview;
        (g as any).floaters?.spawn(`TIER ${tier} · TARGET ${target}`, new THREE.Vector3(preview.x, 1.4, preview.z), '#ff5a4a', 1.3);
      }
    }
    if (!this.active) return;
    const w = (g as any).weapons as { ammo: number[]; reserve: number[] } | undefined;
    if (w) for (let i = 1; i < WEAPONS.length; i++) { w.reserve[i] = Infinity; if (w.ammo[i] <= 0) w.ammo[i] = WEAPONS[i].mag; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false); return; }
    const low = this.timeLeft < 15 ? ' class="low"' : '';
    const wantedLevel = g.wanted?.level ?? 0;
    const surge = wantedLevel >= 3;
    const maxHeat = wantedLevel >= 5;
    this.root.classList.add('on');
    this.root.classList.toggle('surge', surge);
    this.titleEl.textContent = `RAMPAGE! TIER ${this.tier} · ${this.score}/${this.target}`;
    this.bodyEl.innerHTML = `KILLS ${this.kills} · WRECKS ${this.wrecks} · <span${low}>${Math.ceil(this.timeLeft)}s</span>${surge ? ` · <span class="surge">${maxHeat ? `MAX HEAT x${this.surgeMult(g.time, wantedLevel)} ON COMPLETE` : `SURGE x${this.surgeMult(g.time, wantedLevel)} ON COMPLETE`}</span>` : ''}`;
  }
}
