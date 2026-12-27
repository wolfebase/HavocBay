/**
 * S393 - The Fortuna Vault Heist: crack Fort Esperanza (existing IslandFort build),
 * work the vault wheel, haul doubloons, escape by boat at Puerto Fortuna or on
 * foot over the Fortuna Bridge anchor. Phases: plan (3 approaches, DOM menu) ->
 * breach (hold E on the vault wheel, guard vision resets the hold) -> haul
 * (6 doubloon piles, 120 s) -> getaway (boat 200 m south = full haul, bridge
 * anchor on foot = half). Caught = busted at the police station, haul lost.
 * Cooldown 15 real minutes. Kit is one DressKit mesh + 6 pile meshes; guards
 * reuse CharacterModel. All work is skipped when idle or the player is > 600 m
 * from the fort.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const FORT = { x: -726, z: 1812 };
const GATE = { x: -701, z: 1812 }; // east gate, FORT.x + 25
const VAULT = { x: -726, z: 1826 }; // vault wheel, in front of the powder magazine (FORT.z + 16)
const QUAY = { x: -590, z: 1762 }; // Puerto Fortuna escape boat
const SEA_EXIT = { x: -590, z: 1962 }; // 200 m south of the quay
const BRIDGE = { x: -410, z: 1718 }; // Fortuna Bridge anchor (foot, half haul)
const HAUL_TIME = 120, GETAWAY_TIME = 180, CATCH_TIME = 1.2;
const GOLD = 0xc9a227, BRASS = 0x9a7b2d, STONE = 0x8d8370, IRON = 0x2b2824, RED = 0xa02028, TEAL = 0x1f6b6b, CREAM = 0xe8e2d2;

type Phase = 'idle' | 'breach' | 'haul' | 'getaway';
interface Approach { id: string; name: string; cost: number; breach: number; alarmDelay: number; guardMul: number; desc: string; }
const APPROACHES: Approach[] = [
  { id: 'sneak', name: 'POWDER MAGAZINE', cost: 0, breach: 6, alarmDelay: 12, guardMul: 0.8, desc: 'Free. Slow wheel, guards wary.' },
  { id: 'ramp', name: 'CANNON RAMP', cost: 200, breach: 4, alarmDelay: 0, guardMul: 1.15, desc: 'Fast climb. Alarm trips at once.' },
  { id: 'worker', name: 'WORKER DISGUISE', cost: 400, breach: 5, alarmDelay: 60, guardMul: 0.55, desc: 'No alarm for 60 s. Guards barely look.' },
];

export class FortunaVaultHeist implements System {
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private panelBody = document.createElement('div');
  private objective = document.createElement('div');
  private kitGroup = new THREE.Group();
  private beacon!: THREE.Mesh;
  private piles: { mesh: THREE.Mesh; x: number; z: number; value: number; taken: boolean }[] = [];
  private guards: { m: CharacterModel; pos: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; speed: number; seeCd: number }[] = [];
  private phase: Phase = 'idle';
  private approach: Approach = APPROACHES[0];
  private breach = 0;
  private alarmIn = -1; private alarmed = false;
  private haul = 0; private haulTimer = 0; private getawayTimer = 0;
  private catchT = 0; private cooldownUntil = 0;
  private boatUsed = false;
  private gy = 0; private visible = false;

  constructor(private game: Game) {
    (game as any).fortunaHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;background:rgba(10,14,18,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelBody.style.cssText = 'font-size:16px;line-height:1.5;text-align:center';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:8px;color:#ffd76a';
    title.textContent = 'THE FORTUNA VAULT - PLAN';
    const close = document.createElement('button');
    close.textContent = 'CANCEL';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(title, this.panelBody, close);
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.objective, this.panel);
    try { this.gy = this.game.city.heightAt(FORT.x, FORT.z); } catch { this.gy = 12; }
    this.build();
    this.buildGuards();
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase, haul: this.haul,
      approach: this.approach.id, breach: +this.breach.toFixed(2), timer: Math.max(0, Math.round(this.haulTimer)),
      pilesLeft: this.piles.filter((p) => !p.taken).length, guards: this.guards.length, alarmed: this.alarmed,
      cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)), boat: this.boatUsed,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private onCooldown() { return Date.now() < this.cooldownUntil; }
  private distToFort(p: THREE.Vector3) { return Math.hypot(p.x - FORT.x, p.z - FORT.z); }

  private build() {
    this.kitGroup.name = 'fortuna-vault-kit';
    this.game.gfx.scene.add(this.kitGroup);
    const k = new DressKit(256);
    const gy = this.gy;
    // Vault door + wheel + plinth inside the courtyard, facing the magazine door.
    k.box(VAULT.x, gy, VAULT.z, 3.4, 2.8, 0.7, IRON);
    k.box(VAULT.x, gy + 2.8, VAULT.z, 3.7, 0.25, 0.9, BRASS, 0, 0.9);
    k.box(VAULT.x - 1.15, gy, VAULT.z, 0.5, 1.1, 0.5, BRASS);
    k.box(VAULT.x + 1.15, gy, VAULT.z, 0.5, 1.1, 0.5, BRASS);
    k.lump(VAULT.x, gy + 1.4, VAULT.z - 0.55, 0.42, 0.42, 0.12, GOLD, 0, 1.6); // wheel hub
    k.box(VAULT.x, gy + 1.4, VAULT.z - 0.55, 1.1, 0.1, 0.1, GOLD, 0, 1.6);
    k.box(VAULT.x, gy + 1.4, VAULT.z - 0.55, 0.1, 1.1, 0.1, GOLD, 0, 1.6);
    k.box(VAULT.x, gy, VAULT.z + 1.1, 4.2, 0.25, 1.6, STONE); // plinth
    // Gate banner posts + hanging banner (east gate).
    for (const s of [-1, 1]) k.box(GATE.x + s * 2.9, gy, GATE.z, 0.35, 4.6, 0.35, BRASS, 0, 0.7);
    k.box(GATE.x, gy + 4.6, GATE.z, 6.1, 0.25, 0.25, GOLD, 0, 0.9);
    k.box(GATE.x, gy + 3.4, GATE.z, 5.4, 2.2, 0.08, TEAL, 0, 0.4);
    k.box(GATE.x, gy + 3.4, GATE.z - 0.07, 5.4, 2.2, 0.03, CREAM, 0, 0.25);
    // Escape boat at the quay (hull, cabin, mast) + a gold guide buoy ring.
    const by = -0.4;
    k.box(QUAY.x, by, QUAY.z, 3.2, 1.2, 8, TEAL);
    k.box(QUAY.x, by + 1.2, QUAY.z - 1.6, 2.4, 1.0, 2.6, CREAM);
    k.box(QUAY.x, by + 2.2, QUAY.z - 1.6, 0.15, 2.2, 0.15, BRASS);
    k.lump(QUAY.x, by + 1.2, QUAY.z + 3.4, 0.3, 0.3, 0.3, RED, 0, 1.2);
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; k.lump(QUAY.x + Math.cos(a) * 5, by + 0.3, QUAY.z + Math.sin(a) * 5, 0.22, 0.22, 0.22, GOLD, 0, 1.4); }
    // Bridge-anchor marker: two brass posts + a flag pole.
    k.box(BRIDGE.x - 1.2, gy, BRIDGE.z, 0.3, 2.2, 0.3, BRASS, 0, 0.8);
    k.box(BRIDGE.x + 1.2, gy, BRIDGE.z, 0.3, 2.2, 0.3, BRASS, 0, 0.8);
    k.box(BRIDGE.x, gy, BRIDGE.z, 0.12, 3.4, 0.12, IRON);
    k.box(BRIDGE.x + 0.8, gy + 3.1, BRIDGE.z, 1.6, 0.7, 0.04, RED, 0, 0.6);
    k.flush(this.kitGroup, 'fortuna-vault', sharedDressMaterial(), 900, true);
    // Pulsing beacon over the vault (one mesh, hidden until a heist is live).
    this.beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.7),
      new THREE.MeshStandardMaterial({ color: GOLD, emissive: GOLD, emissiveIntensity: 2, roughness: 0.3 }));
    this.beacon.position.set(VAULT.x, gy + 4.2, VAULT.z); this.beacon.name = 'fortuna-beacon'; this.beacon.visible = false;
    this.kitGroup.add(this.beacon);
    // Six doubloon piles (hidden until the haul).
    const geo = new THREE.OctahedronGeometry(0.26);
    const mat = new THREE.MeshStandardMaterial({ color: GOLD, emissive: 0xffc433, emissiveIntensity: 1.8, roughness: 0.25, metalness: 0.5 });
    const spots: [number, number][] = [[-2.4, -2.2], [2.4, -2.2], [-2.4, 0.4], [2.4, 0.4], [0, -2.8], [0, 2.4]];
    for (const [dx, dz] of spots) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(VAULT.x + dx, gy + 0.35, VAULT.z + dz); m.name = 'fortuna-pile'; m.visible = false;
      this.kitGroup.add(m);
      this.piles.push({ mesh: m, x: VAULT.x + dx, z: VAULT.z + dz, value: 400 + Math.floor(Math.random() * 801), taken: true });
    }
  }

  private buildGuards() {
    const gy = this.gy;
    const defs: [number, number, number, number, number][] = [
      [-14, -10, 14, -10, 1.3], [-12, 10, 12, 10, 1.1], [-18, 0, 18, 0, 1.2],
    ];
    for (let i = 0; i < defs.length; i++) {
      const [fx, fz, tx, tz, sp] = defs[i];
      const look = randomLook('police', false, () => 0.17 + i * 0.29);
      const m = new CharacterModel(MODELS.man);
      m.applyLook(look);
      m.object.position.set(FORT.x + fx, gy, FORT.z + fz);
      this.kitGroup.add(m.object);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.guards.push({
        m, pos: new THREE.Vector3(FORT.x + fx, gy, FORT.z + fz),
        from: new THREE.Vector3(FORT.x + fx, gy, FORT.z + fz),
        to: new THREE.Vector3(FORT.x + tx, gy, FORT.z + tz), speed: sp, seeCd: 0,
      });
    }
  }

  private openPlan() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('Pick an approach. Cash comes out of your pocket now.'));
    this.panelBody.appendChild(document.createElement('br'));
    for (const a of APPROACHES) {
      const b = document.createElement('button');
      b.textContent = `${a.name} — ${a.cost} dollars · wheel ${a.breach} s · alarm ${a.alarmDelay} s`;
      b.title = a.desc;
      b.style.cssText = 'display:block;margin:8px auto 0;padding:8px 16px;background:#3a2a1f;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
      b.addEventListener('click', () => {
        if (this.game.player.cash < a.cost) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `You need ${a.cost} dollars for ${a.name.toLowerCase()}` }); return; }
        if (a.cost > 0) this.game.bus.emit('cash', { amount: -a.cost, reason: `heist approach: ${a.id}` });
        this.approach = a; this.panel.style.display = 'none';
        this.phase = 'breach'; this.breach = 0; this.alarmIn = a.alarmDelay; this.alarmed = false; this.catchT = 0; this.beacon.visible = true;
        this.game.bus.emit('mission', { kind: 'start', id: 'fortuna-vault', text: a.name });
        this.game.bus.emit('toast', { big: 'HEIST ON', small: `${a.name} ready. HOLD E on the vault wheel. Guards watching.` });
      });
      this.panelBody.appendChild(b);
    }
    this.panel.style.display = 'block';
  }

  private tripAlarm() {
    if (this.alarmed) return;
    this.alarmed = true; this.alarmIn = -1;
    this.game.bus.emit('crime', { kind: 'fortuna-vault', heat: 200, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'ALARM!', small: 'The fort is awake. Grab doubloons and get out.' });
    this.game.shake += 0.12;
  }

  private startHaul() {
    this.phase = 'haul'; this.haulTimer = HAUL_TIME; this.haul = 0;
    for (const p of this.piles) { p.taken = false; p.mesh.visible = true; p.value = 400 + Math.floor(Math.random() * 801); }
    this.game.bus.emit('mission', { kind: 'objective', id: 'fortuna-vault', text: 'Grab the doubloon piles' });
    this.game.bus.emit('toast', { big: 'VAULT OPEN', small: 'Six doubloon piles. 120 seconds. Get them all.' });
  }

  private startGetaway() {
    this.phase = 'getaway'; this.getawayTimer = GETAWAY_TIME; this.boatUsed = false;
    this.game.bus.emit('mission', { kind: 'objective', id: 'fortuna-vault', text: 'Escape by boat or bridge' });
    this.game.bus.emit('toast', { big: 'GETAWAY', small: 'Boat at the Puerto Fortuna quay: sail 200 m south for the full haul. The bridge anchor pays half.' });
  }

  private end(success: boolean, full: boolean) {
    const amount = success ? Math.round(this.haul * (full ? 1 : 0.5)) : 0;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'fortuna vault haul' });
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'fortuna-vault', text: success ? `+$${amount}` : 'haul lost' });
    this.game.bus.emit('toast', { big: success ? (full ? 'HAUL BANKED' : 'ESCAPED ON FOOT') : 'CAUGHT', small: success ? `+${amount} dollars. Next heist in 15 minutes.` : 'The haul is gone. Try again when you are ready.' });
    this.phase = 'idle'; this.breach = 0; this.haul = 0; this.alarmed = false; this.alarmIn = -1; this.catchT = 0; this.beacon.visible = false; this.boatUsed = false;
    for (const p of this.piles) { p.taken = true; p.mesh.visible = false; }
    if (success) this.cooldownUntil = Date.now() + 900000;
    this.hint.style.opacity = '0'; this.objective.style.opacity = '0';
  }

  private failCaught() {
    this.game.bus.emit('crime', { kind: 'fortuna-vault-caught', heat: 100, position: this.game.player.position.clone() });
    if (this.game.player.vehicle) this.game.player.exit();
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, 0.18, -145 + 3.8));
    this.end(false, false);
  }

  private updateGuards(dt: number, hunting: boolean) {
    const p = this.game.player.position;
    for (const g of this.guards) {
      g.seeCd = Math.max(0, g.seeCd - dt);
      let tx = g.to.x, tz = g.to.z;
      if (hunting && this.distToFort(p) < 40) { tx = p.x; tz = p.z; }
      const dx = tx - g.pos.x, dz = tz - g.pos.z, d = Math.hypot(dx, dz);
      const sp = (hunting ? (this.alarmed ? 2.3 : 1.6) : g.speed) * this.approach.guardMul;
      if (d > 0.3) { const s = Math.min(sp * dt, d); g.pos.x += dx / d * s; g.pos.z += dz / d * s; g.m.object.rotation.y = Math.atan2(dx, dz); }
      else if (!hunting) { const tmp = g.from; g.from = g.to; g.to = tmp; }
      g.m.object.position.set(g.pos.x, this.gy, g.pos.z);
      g.m.update(dt);
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.kitGroup.visible;
    const dFort = this.distToFort(p);
    if (dFort < 150) this.game.frameBlips.push({ x: FORT.x, z: FORT.z, color: '#ffd76a' });
    if (this.phase === 'getaway') {
      const dSea = Math.hypot(p.x - SEA_EXIT.x, p.z - SEA_EXIT.z);
      const dBridge = Math.hypot(p.x - BRIDGE.x, p.z - BRIDGE.z);
      if (dSea < 30) this.game.frameBlips.push({ x: SEA_EXIT.x, z: SEA_EXIT.z, color: '#36d8ff' });
      if (dBridge < 30) this.game.frameBlips.push({ x: BRIDGE.x, z: BRIDGE.z, color: '#ffd76a' });
    }
    if (dFort > 600 && this.phase !== 'getaway') { this.hint.style.opacity = '0'; this.objective.style.opacity = '0'; if (this.panel.style.display === 'block') this.panel.style.display = 'none'; return; }
    const onFoot = !this.game.player.vehicle;
    const t = this.game.time;
    if (this.beacon.visible) { this.beacon.rotation.y += dt * 2; this.beacon.position.y = this.gy + 4.2 + Math.sin(t * 3) * 0.15; }
    for (const pl of this.piles) if (!pl.taken && pl.mesh.visible) { pl.mesh.rotation.y += dt * 2.4; pl.mesh.position.y = this.gy + 0.35 + Math.sin(t * 3 + pl.x) * 0.04; }
    let obj = '';
    if (this.phase === 'breach') obj = `BREACH — HOLD E ON THE WHEEL ${Math.ceil(this.approach.breach - this.breach)} s${this.alarmIn >= 0 ? ` · alarm in ${Math.ceil(this.alarmIn)} s` : ' · ALARM!'}`;
    else if (this.phase === 'haul') obj = `HAUL ${this.haul} dollars · ${this.piles.filter((x) => !x.taken).length} piles · ${Math.ceil(this.haulTimer)} s`;
    else if (this.phase === 'getaway') obj = `GETAWAY — haul ${this.haul} dollars · boat south / bridge half`;
    this.objective.textContent = obj;
    this.objective.style.opacity = obj ? '1' : '0';
    // Plan at the east gate.
    const dGate = Math.hypot(p.x - GATE.x, p.z - GATE.z);
    if (this.phase === 'idle' && onFoot && dGate < 3.6) {
      this.hint.textContent = this.onCooldown() ? `HEIST ON COOL-DOWN — ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s` : 'E — Plan the Fortuna Vault heist';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && !this.onCooldown()) this.openPlan();
      return;
    }
    if (this.phase === 'idle') { this.hint.style.opacity = '0'; return; }
    // Guards only move while a heist is live and the player is near the fort.
    if (dFort < 90) this.updateGuards(dt, true);
    if (this.phase === 'breach' && this.alarmIn >= 0) { this.alarmIn -= dt; if (this.alarmIn < 0) this.tripAlarm(); }
    // Guard catch (breach + haul).
    if ((this.phase === 'breach' || this.phase === 'haul') && onFoot) {
      let near = false;
      for (const g of this.guards) if (Math.hypot(p.x - g.pos.x, p.z - g.pos.z) < 2.2) near = true;
      if (near) { this.catchT += dt; if (this.catchT >= CATCH_TIME) { this.failCaught(); return; } }
      else this.catchT = Math.max(0, this.catchT - dt * 2);
    }
    if (this.phase === 'breach') {
      const nearWheel = Math.hypot(p.x - VAULT.x, p.z - VAULT.z) < 2.6;
      // Vision: a guard facing the player within 13 m resets the hold (once per 2 s per guard).
      let spotted = false;
      for (const g of this.guards) {
        if (g.seeCd > 0 || !nearWheel) continue;
        const dx = p.x - g.pos.x, dz = p.z - g.pos.z, d = Math.hypot(dx, dz);
        if (d < 13 && d > 0.01) {
          const facing = (g.m.object.rotation.y, Math.sin(g.m.object.rotation.y) * (dx / d) + Math.cos(g.m.object.rotation.y) * (dz / d));
          if (facing > 0.25) { g.seeCd = 2; spotted = true; }
        }
      }
      if (spotted && this.breach > 0) {
        this.breach = 0;
        this.game.bus.emit('crime', { kind: 'fortuna-spotted', heat: 100, position: p.clone() });
        this.game.bus.emit('toast', { big: 'SPOTTED!', small: 'A guard saw you. The wheel resets. One more star.' });
        this.game.shake += 0.08;
      }
      this.hint.textContent = nearWheel ? (this.breach > 0 ? `HOLD E — TURNING THE WHEEL ${Math.round((this.breach / this.approach.breach) * 100)}%` : `HOLD E — Turn the vault wheel (${this.approach.breach} s)`) : 'Find the vault wheel in the courtyard. Guards are watching.';
      this.hint.style.opacity = '1';
      if (nearWheel && onFoot && this.game.input.down('KeyE')) {
        this.breach += dt;
        if (this.breach >= this.approach.breach) this.startHaul();
      } else this.breach = Math.max(0, this.breach - dt * 1.5);
      return;
    }
    if (this.phase === 'haul') {
      this.haulTimer -= dt;
      let nearPile: typeof this.piles[0] | null = null;
      if (onFoot) for (const pl of this.piles) if (!pl.taken && Math.hypot(p.x - pl.x, p.z - pl.z) < 2) nearPile = pl;
      this.hint.textContent = nearPile ? `E — Grab doubloon pile (${nearPile.value} dollars)` : `Grab doubloon piles — ${Math.ceil(this.haulTimer)} s left`;
      this.hint.style.opacity = '1';
      if (nearPile && this.game.input.pressed('KeyE')) {
        nearPile.taken = true; nearPile.mesh.visible = false; this.haul += nearPile.value;
        (this.game as any).floaters?.spawn?.(`+$${nearPile.value}`, p, '#ffd76a', 1.3);
        if (this.piles.every((x) => x.taken)) this.startGetaway();
      }
      if (this.haulTimer <= 0) { if (this.haul > 0) this.startGetaway(); else this.end(false, false); return; }
      if (dFort > 22 && this.haul > 0) this.startGetaway();
      return;
    }
    // Getaway: boat at the quay, then 200 m south in a boat; bridge anchor pays half.
    this.getawayTimer -= dt;
    const dQuay = Math.hypot(p.x - QUAY.x, p.z - QUAY.z);
    const inBoat = !!(this.game as any).boats?.active;
    if (dQuay < 5 && !this.boatUsed && onFoot) {
      this.hint.textContent = 'E — Board the escape boat';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) { this.boatUsed = true; this.game.bus.emit('toast', { big: 'ESCAPE BOAT', small: 'Board any boat and sail 200 m south to the blue mark.' }); }
    } else {
      this.hint.textContent = this.boatUsed ? 'Sail south to the blue mark for the full haul' : `Reach the bridge anchor on foot for half`;
      this.hint.style.opacity = '1';
    }
    if (inBoat && Math.hypot(p.x - SEA_EXIT.x, p.z - SEA_EXIT.z) < 30) { this.end(true, true); return; }
    if (Math.hypot(p.x - BRIDGE.x, p.z - BRIDGE.z) < 12 && !inBoat) { this.end(true, false); return; }
    if (this.getawayTimer <= 0) this.end(false, false);
  }
}
