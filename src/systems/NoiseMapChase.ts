import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 246, CZ = 82;
const NEAR = 320;
const RUN_T = 240;
const MAKER_TTL = 20;
const MAX_COPS = 3;
const MAX_MAKERS = 6;
const CRATE_POS: ReadonlyArray<readonly [number, number]> = [[164, 82], [328, 82], [246, 0], [246, 164]];

interface Crate { x: number; z: number; got: boolean; box: InstHandle; ring: InstHandle }
interface Maker { x: number; z: number; ttl: number; loud: number }
interface Cop { v: Vehicle | null; mesh: THREE.Mesh | null; yaw: number; tx: number; tz: number; targetMaker: Maker | null; investigating: boolean; stuck: number }

const _m = new THREE.Matrix4();
const _f = new THREE.Vector3();

function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class NoiseMapChase implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private crates: Crate[] = [];
  private makers: Maker[] = [];
  private cops: Cop[] = [];
  private startRing: InstHandle;
  private startBeam: InstHandle;
  private makerBatch: InstBatch;
  private makerRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private lastMap = '';
  private acc = 0;
  private loudT = 0;
  private loudCd = 0;
  private pulse = 0;
  private fallbackMat: THREE.MeshStandardMaterial | null = null;

  constructor(private game: Game) {
    (game as any).noiseMapChase = this;
    this.group.name = 'noise-map-chase';
    this.game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.startBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.makerBatch = inst.batch('orb', MAX_MAKERS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xff5544 });
    this.makerBatch.visible = false;
    for (let i = 0; i < MAX_MAKERS; i++) this.makerRings.push(inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 8, color: 0xff5544, owner: this.group, visible: false }));
    this.buildCrates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.canvas = document.createElement('canvas');
    this.canvas.width = 148; this.canvas.height = 148;
    this.canvas.style.cssText = 'width:148px;height:148px;border:2px solid #ffd23f;border-radius:8px;background:rgba(8,10,16,.72);pointer-events:none';
    this.game.hud.region('tr').appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'WIPED OUT', 'The loot is still out there.'); });
  }

  private buildCrates() {
    for (const [x, z] of CRATE_POS) {
      const box = inst.add('box', { x, y: 0.7, z, sx: 1.4, sy: 1.4, sz: 1.4, color: 0x8a6a40, owner: this.group, visible: false });
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
      this.crates.push({ x, z, got: false, box, ring });
    }
  }

  busy(): boolean { return this.active; }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private sound() { try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
    if (this.canvas) this.canvas.style.display = s && this.active ? '' : 'none';
  }

  private start() {
    if (this.active) return;
    if (!this.isOpen()) { this.game.hud.toast('NOISE CHASE CLOSED', 'Runs 18:00-02:00'); return; }
    this.active = true; this.timeLeft = RUN_T; this.loudT = 0; this.loudCd = 0;
    this.makers.length = 0;
    for (const c of this.crates) { c.got = false; c.box.setVisible(true); c.ring.setVisible(true); c.ring.setColor(0xffd23f); }
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'noise-map-chase', text: 'Grab 4 crates - throw noise away from them' });
    this.game.hud.toast('NOISE MAP CHASE', 'Throw noise-makers, stay quiet, grab 4 crates');
    this.sound();
  }

  private spawnCops() {
    for (let i = 0; i < MAX_COPS; i++) {
      const x = CX + (i - 1) * 30, z = CZ;
      const cop: Cop = { v: null, mesh: null, yaw: i % 2 ? 0 : Math.PI, tx: CX, tz: CZ, targetMaker: null, investigating: false, stuck: 0 };
      let spawned: Vehicle | null = null;
      try { if (typeof this.game.spawnVehicle === 'function') spawned = this.game.spawnVehicle(i % 2 ? 'suv' : 'sedan', new THREE.Vector3(x, 0.9, z), cop.yaw, 0x1a2f8a); } catch { spawned = null; }
      if (spawned) { spawned.driver = 'ai'; spawned.input.handbrake = false; cop.v = spawned; }
      else {
        if (!this.fallbackMat) this.fallbackMat = mats.unique({ color: 0x1a2f8a, roughness: 0.4, metalness: 0.3 });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 1.2, 4.4), this.fallbackMat);
        mesh.position.set(x, 0.9, z); mesh.rotation.y = cop.yaw; mesh.castShadow = false;
        this.group.add(mesh); cop.mesh = mesh;
      }
      this.cops.push(cop);
    }
  }

  private plantMaker() {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
    const x = p.x + fx * 12, z = p.z + fz * 12;
    if (this.makers.length >= MAX_MAKERS) this.makers.shift();
    this.makers.push({ x, z, ttl: MAKER_TTL, loud: 100 });
    this.pay(PAY.petty, 'noise-maker decoy');
    this.game.hud.toast('NOISE-MAKER PLANTED', `+${PAY.petty} dollars - cops are heading there`);
    this.sound();
  }

  private grab(c: Crate) {
    if (!this.active || c.got) return;
    c.got = true; c.box.setVisible(false); c.ring.setVisible(false);
    const anyInvestigating = this.cops.some((cp) => cp.investigating && cp.targetMaker && cp.targetMaker.ttl > 0);
    this.pay(anyInvestigating ? PAY.job : PAY.petty, anyInvestigating ? 'crate grabbed under cover of noise' : 'crate grabbed');
    this.game.hud.toast('CRATE GRABBED', `+${anyInvestigating ? PAY.job : PAY.petty} dollars - ${this.crates.filter((k) => k.got).length}/4`);
    this.sound();
    if (this.crates.every((k) => k.got)) { this.pay(PAY.gig, 'noise map chase - all four crates'); this.stop(true, 'ALL FOUR CRATES', `+${PAY.gig} dollars bonus`); }
  }

  private stop(pass: boolean, big: string, small: string) {
    if (!this.active && this.cops.length === 0) return;
    this.active = false; this.makers.length = 0;
    for (const c of this.crates) { c.box.setVisible(false); c.ring.setVisible(false); }
    this.clearCops();
    this.setHud('');
    if (this.canvas) this.canvas.style.display = 'none';
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'noise-map-chase' });
    this.game.hud.toast(big, small);
  }

  private clearCops() {
    for (const cp of this.cops) {
      if (cp.v && !cp.v.destroyed && this.game.player.vehicle !== cp.v) { try { this.game.removeVehicle(cp.v); } catch { /* already gone */ } }
      if (cp.mesh) { this.group.remove(cp.mesh); cp.mesh.geometry.dispose(); cp.mesh = null; }
      cp.v = null;
    }
    this.cops.length = 0;
  }

  private playerLoudness(): number {
    const v = this.game.player.vehicle;
    return v ? Math.min(100, Math.abs(v.speed) * 3) : 0;
  }

  private loudestSource(): { x: number; z: number; loud: number; kind: 'maker' | 'player' | 'none' } {
    let best: { x: number; z: number; loud: number; kind: 'maker' | 'player' | 'none' } = { x: this.game.player.position.x, z: this.game.player.position.z, loud: this.playerLoudness(), kind: 'player' };
    for (const m of this.makers) if (m.ttl > 0 && m.loud > best.loud) best = { x: m.x, z: m.z, loud: m.loud, kind: 'maker' };
    return best.loud <= 1 ? { x: CX, z: CZ, loud: 0, kind: 'none' } : best;
  }

  private tick1Hz() {
    if (!this.active) return;
    // age makers
    for (let i = this.makers.length - 1; i >= 0; i--) { this.makers[i].ttl -= 1; if (this.makers[i].ttl <= 0) this.makers.splice(i, 1); }
    // loudest-source penalty
    if (this.loudCd > 0) this.loudCd -= 1;
    const loud = this.loudestSource();
    if (loud.kind === 'player' && loud.loud > 15) {
      this.loudT += 1;
      if (this.loudT >= 5 && this.loudCd <= 0) {
        this.loudT = 0; this.loudCd = 10; this.timeLeft -= 10; this.addHeat(25);
        this.game.hud.toast('TOO LOUD', '-10 seconds, +25 heat - stay quiet');
      }
    } else this.loudT = 0;
    // assign cops to loudest fresh noise, else patrol ring around centre
    for (let i = 0; i < this.cops.length; i++) {
      const cp = this.cops[i];
      if (loud.kind === 'maker') {
        cp.targetMaker = this.makers.find((m) => Math.hypot(m.x - loud.x, m.z - loud.z) < 1) ?? this.makers[0] ?? null;
        if (cp.targetMaker) { cp.tx = cp.targetMaker.x; cp.tz = cp.targetMaker.z; }
        cp.investigating = !!cp.targetMaker && Math.hypot((cp.v?.position.x ?? cp.mesh?.position.x ?? CX) - cp.tx, (cp.v?.position.z ?? cp.mesh?.position.z ?? CZ) - cp.tz) < 30;
        if (cp.targetMaker && cp.investigating && Math.hypot((cp.v?.position.x ?? 0) - cp.tx, (cp.v?.position.z ?? 0) - cp.tz) < 6) cp.targetMaker.ttl = 0;
      } else {
        cp.targetMaker = null; cp.investigating = false;
        const pt = CRATE_POS[(i + Math.floor(this.game.time / 10)) % CRATE_POS.length];
        cp.tx = pt[0]; cp.tz = pt[1];
      }
    }
    this.drawMap();
  }

  private drawMap() {
    const ctx = this.ctx; if (!ctx || !this.canvas) return;
    const key = `${this.makers.length}|${this.cops.length}|${Math.floor(this.game.time)}`;
    if (key === this.lastMap && this.makers.length === 0) return;
    this.lastMap = key;
    const S = 148, c = S / 2, scale = 0.75; // 1 m -> 0.75 px, +/-100 m view
    ctx.clearRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(255,210,63,.25)';
    for (const r of [25, 50, 75, 100]) { ctx.beginPath(); ctx.arc(c, c, r * scale, 0, Math.PI * 2); ctx.stroke(); }
    const px = (x: number) => c + (x - this.game.player.position.x) * scale;
    const pz = (z: number) => c + (z - this.game.player.position.z) * scale;
    for (const m of this.makers) {
      ctx.fillStyle = '#ff5544'; ctx.beginPath(); ctx.arc(px(m.x), pz(m.z), 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,85,68,${0.35 + 0.3 * Math.sin(this.game.time * 6)})`;
      ctx.beginPath(); ctx.arc(px(m.x), pz(m.z), 8 + (MAKER_TTL - m.ttl) * 1.2, 0, Math.PI * 2); ctx.stroke();
    }
    for (const cp of this.cops) {
      const x = cp.v?.position.x ?? cp.mesh?.position.x; const z = cp.v?.position.z ?? cp.mesh?.position.z;
      if (x === undefined || z === undefined) continue;
      ctx.fillStyle = cp.investigating ? '#ffcc33' : '#4499ff'; ctx.fillRect(px(x) - 3, pz(z) - 3, 6, 6);
    }
    for (const k of this.crates) if (!k.got) { ctx.fillStyle = '#ffd23f'; ctx.fillRect(px(k.x) - 3, pz(k.z) - 3, 6, 6); }
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(c, c, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd98a'; ctx.font = '700 11px Rajdhani,sans-serif'; ctx.fillText('NOISE MAP', 6, 14);
  }

  private steerCop(cp: Cop, dt: number) {
    const x = cp.v?.position.x ?? cp.mesh?.position.x ?? CX;
    const z = cp.v?.position.z ?? cp.mesh?.position.z ?? CZ;
    const dx = cp.tx - x, dz = cp.tz - z;
    const dist = Math.hypot(dx, dz);
    if (cp.v) {
      const f = cp.v.forward(_f);
      const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
      const steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      cp.v.input.steer = steer;
      cp.v.input.throttle = dist < 3 ? 0 : Math.abs(ang) > 1.2 ? 0.45 : 1;
      cp.v.input.handbrake = dist < 2.5 && Math.abs(cp.v.speed) < 1;
    } else if (cp.mesh) {
      const want = Math.atan2(dx, dz);
      cp.yaw += wrap(want - cp.yaw) * Math.min(1, dt * 3);
      const sp = dist < 3 ? 0 : 11;
      cp.mesh.position.x += Math.sin(cp.yaw) * sp * dt;
      cp.mesh.position.z += Math.cos(cp.yaw) * sp * dt;
      cp.mesh.rotation.y = cp.yaw;
    }
  }

  private refreshMakers() {
    this.makerBatch.count = this.makers.length;
    this.makerBatch.visible = this.makers.length > 0;
    for (let i = 0; i < MAX_MAKERS; i++) {
      const m = this.makers[i];
      if (m) {
        _m.makeTranslation(m.x, 0.8, m.z);
        this.makerBatch.setMatrixAt(i, _m);
        this.makerRings[i].set(m.x, 0.06, m.z, 6 + (MAKER_TTL - m.ttl) * 0.6);
        this.makerRings[i].setVisible(true);
      } else this.makerRings[i].setVisible(false);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.pulse += dt;
    this.startRing.set(CX, 0.06, CZ, 3.2 + Math.sin(this.pulse * 3) * 0.4);
    this.startBeam.setVisible(!this.active);
    if (!this.active && this.cops.length === 0 && this.makers.length === 0) this.makerBatch.visible = false;
    const p = this.game.player.position;
    const open = this.isOpen();
    if (!this.active) {
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'noise-map-chase-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
          label: open ? 'Start noise chase - 4 crates' : 'Noise chase 18:00-02:00',
          act: () => this.start(),
        });
        this.setHud(open ? 'NOISE MAP CHASE - throw noise, stay quiet' : 'NOISE CHASE 18:00-02:00');
      } else this.setHud('');
      return;
    }
    // active
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.stop(false, 'TIME UP', 'The crates cooled off.'); return; }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    const got = this.crates.filter((c) => c.got).length;
    this.setHud(`NOISE ${got}/4 - ${left}s - loudest ${this.loudestSource().kind.toUpperCase()}`);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    for (const cp of this.cops) this.steerCop(cp, dt);
    this.refreshMakers();
    // nearest ungrabbed crate -> single blip
    let best: Crate | null = null, bd = Infinity;
    for (const c of this.crates) if (!c.got) { const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2; if (d < bd) { bd = d; best = c; } }
    if (best) { this.blip.x = best.x; this.blip.z = best.z; this.game.frameBlips.push(this.blip); }
    // offers
    if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'noise-map-chase-throw', x: p.x, y: 1, z: p.z, r: 3, priority: 2, vehicleOk: true,
        label: `Throw noise-maker (${this.makers.length}/${MAX_MAKERS})`, act: () => this.plantMaker(),
      });
      for (const c of this.crates) if (!c.got && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 20) {
        (this.game as any).interact?.offer({
          id: `noise-map-chase-crate-${c.x}-${c.z}`, x: c.x, y: 1, z: c.z, r: 4, priority: 4, vehicleOk: true,
          label: 'Grab crate', act: () => this.grab(c),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, crates: this.crates.filter((c) => c.got).length, cops: this.cops.length, makers: this.makers.length, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stopSilent();
    this.startRing.remove(); this.startBeam.remove();
    this.makerBatch.dispose();
    for (const h of this.makerRings) h.remove();
    for (const c of this.crates) { c.box.remove(); c.ring.remove(); }
    this.hud?.remove(); this.canvas?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.fallbackMat?.dispose();
    delete (this.game as any).noiseMapChase;
  }

  private stopSilent() {
    this.active = false; this.makers.length = 0;
    for (const c of this.crates) { c.box.setVisible(false); c.ring.setVisible(false); }
    this.clearCops();
  }
}
