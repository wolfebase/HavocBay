/**
 * S3838 - Neon Strip Street Fighter Pit: the Guard Drop.
 * One ring at block court (205, 41), ground y 0, flat. The champion only
 * stumbles while his guard drops, so you strike on the drop, not on a timer.
 * PAY.petty starts a 150-second fight: hold 1 s to strike only while the
 * guard is down. A guarded strike costs 10 seconds. 6 clean strikes pay
 * PAY.job; a loss raises heat. At rest: the PIT sign and one small ring.
 * Show spot: 193,2,41,20,205,2,41.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = 41;
const NEAR = 300;
const GAME_T = 150, TARGET = 6, STRIKE_RANGE = 3.4;
const CYCLE = 5.2, DOWN_T = 1.8; // guard down for 1.8 s of every 5.2 s
const PINK = 0xff2e9e, CYAN = 0x22d3ee, WARM = 0xffd98a, DARK = 0x2b2333, WHITE = 0xf4f2ea, SLAB = 0x454a52;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class StreetFighterPit implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private disposed = false;
  private group = new THREE.Group();
  private kitMat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.12 });
  private glowMat = mats.unique({ color: 0x22d3ee, emissive: 0x22d3ee, emissiveIntensity: 0.7, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide });
  private kit: THREE.Mesh | null = null;
  private veil: THREE.Mesh | null = null;
  private veilGeo: THREE.CircleGeometry | null = null;
  private glowStaticGeo: THREE.BufferGeometry | null = null;
  private lastGroupVisible = true;
  private lastDown = false;
  private lastVeilX = NaN;
  private lastVeilZ = NaN;
  private lastVeilScale = NaN;
  private ring!: InstHandle;
  private lamps: InstBatch | null = null;
  private champ: CharacterModel | null = null;
  private crowd: CharacterModel[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2e9e', size: 9 };
  private fighting = false;
  private timeLeft = GAME_T;
  private strikes = 0;
  private strikeCd = 0;
  private awayT = 0;
  private lastGlow = -1;

  constructor(private game: Game) {
    (game as any).streetFighterPit = this;
    this.group.name = 'street-fighter-pit';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 19px Rajdhani,sans-serif;letter-spacing:2px;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.buildKit();
    this.buildVeil();
    this.buildPeople();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.6, color: PINK, owner: this.group });
    this.lamps = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    if (this.lamps) for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      _m.makeTranslation(CX + Math.cos(a) * 2.65, 1.35, CZ + Math.sin(a) * 2.65);
      this.lamps.setMatrixAt(i, _m);
    }
    props.add(this.group, 'neon', { x: CX - 3.5, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'PIT', color: CYAN });
    props.add(this.group, 'lamp', { x: CX + 8.5, z: CZ + 8.5 });
    props.add(this.group, 'barrier', { x: CX - 8.5, z: CZ + 8.5, rotY: 0.2 });
    props.add(this.group, 'stall', { x: CX + 8.5, z: CZ - 1, rotY: -Math.PI / 2, text: 'PIT', color: PINK });
    props.add(this.group, 'cones', { x: CX - 8, z: CZ + 6, rotY: -0.3 });
    game.gfx.scene.add(this.group);
    try {
      const v = game.spawnVehicle('sedan', new THREE.Vector3(CX - 13, 0.9, CZ - 7), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true; this.car = v;
    } catch { /* car optional */ }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'street-fighter-pit', name: 'PIT', glyph: 'P', bg: '#8e1160',
        rows: () => [
          { t: 'Guard Drop', s: this.fighting ? `${this.strikes}/${TARGET} - ${Math.ceil(this.timeLeft)}s left` : `${PAY.petty} dollars - ${TARGET} clean strikes in 150 seconds`, c: '#22d3ee' },
          { t: this.fighting ? 'Fight live - strike on the drop' : 'Start at the ring', s: this.fighting ? 'Guarded strikes cost 10 seconds' : 'West side of the block court', act: () => this.startFight() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(5.6, 0.35, 5.6), CX, 0.18, CZ, 0, 0, 0, DARK));
    parts.push(part(new THREE.BoxGeometry(6.2, 0.12, 6.2), CX, 0.36, CZ, 0, 0, 0, SLAB));
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      const px = CX + Math.cos(a) * 2.6, pz = CZ + Math.sin(a) * 2.6;
      parts.push(part(new THREE.BoxGeometry(0.22, 1.35, 0.22), px, 1.03, pz, 0, 0, 0, SLAB));
      parts.push(part(new THREE.BoxGeometry(0.4, 0.12, 0.4), px, 1.78, pz, 0, 0, 0, SLAB));
    }
    const ropeCol = [PINK, 0xffd23f, CYAN];
    for (let r = 0; r < 3; r++) {
      const y = 0.85 + r * 0.32;
      for (const [dx, dz, ry] of [[0, 1, 0], [0, -1, 0], [1, 0, Math.PI / 2], [-1, 0, Math.PI / 2]] as const) {
        parts.push(part(new THREE.BoxGeometry(4.6, 0.09, 0.09), CX + dx * 2.6, y, CZ + dz * 2.6, 0, ry, 0, ropeCol[r]));
      }
    }
    // Pink pit front facing the Show spot (west), with trim and a canopy.
    parts.push(part(new THREE.BoxGeometry(0.18, 3.0, 10.4), CX - 3.4, 1.5, CZ, 0, 0, 0, PINK));
    parts.push(part(new THREE.BoxGeometry(0.24, 0.22, 10.7), CX - 3.4, 3.05, CZ, 0, 0, 0, WHITE));
    parts.push(part(new THREE.BoxGeometry(0.24, 0.14, 10.7), CX - 3.4, 0.22, CZ, 0, 0, 0, WHITE));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.18, 11.2), CX - 1.6, 4.5, CZ, 0, 0, 0.12, PINK));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.12, 0.3), CX - 1.6, 4.32, CZ - 5.6, 0, 0, 0, WHITE));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 4.4, 10), CX - 3.4, 2.2, CZ - 4.4 + i * 2.95, 0, 0, 0, DARK));
    // Floodlight folded into the kit: base, mast, crossbar and tilted heads.
    this.floodlight(parts, CX - 8, CZ - 6, Math.atan2(8, 6));
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.kit = new THREE.Mesh(geo, this.kitMat);
    this.kit.name = 'pit-kit';
    this.kit.castShadow = false; this.kit.receiveShadow = true;
    this.group.add(this.kit);
  }

  private floodlight(parts: THREE.BufferGeometry[], x: number, z: number, ry: number) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const at = (lx: number, lz: number) => [x + lx * c + lz * s, z - lx * s + lz * c] as const;
    parts.push(part(new THREE.BoxGeometry(1.1, 0.8, 1.9), x, 0.85, z, 0, ry, 0, WARM));
    parts.push(part(new THREE.BoxGeometry(1.12, 0.1, 1.92), x, 0.72, z, 0, ry, 0, DARK));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.12, 1.8), x, 0.42, z, 0, ry, 0, SLAB));
    const [mx, mz] = at(0, -0.55);
    parts.push(part(new THREE.CylinderGeometry(0.085, 0.085, 5.6, 10), mx, 3.2, mz, 0, 0, 0, SLAB));
    parts.push(part(new THREE.BoxGeometry(1.9, 0.09, 0.09), mx, 5.9, mz, 0, ry, 0, SLAB));
    for (const y of [5.5, 6.05]) for (const lx of [-0.52, 0.52]) {
      const [hx, hz] = at(lx, -0.4);
      parts.push(part(new THREE.BoxGeometry(0.72, 0.42, 0.18), hx, y, hz, 0.3, ry, 0, DARK));
    }
  }

  private buildVeil() {
    // The guard: a disc over the champion plus a ring lamp, one unique material.
    this.veilGeo = new THREE.CircleGeometry(1.35, 24).rotateX(-Math.PI / 2);
    this.veil = new THREE.Mesh(this.veilGeo, this.glowMat);
    this.veil.name = 'guard-veil';
    this.veil.position.set(CX + 1.6, 2.3, CZ);
    this.group.add(this.veil);
    // Pit lamp + floodlight head orb: one merged mesh on the glow material.
    const orbs: THREE.BufferGeometry[] = [];
    for (const [x, y, z] of [[CX, 4.85, CZ], [CX - 8, 6.1, CZ - 6]] as const) {
      const s = new THREE.SphereGeometry(0.26, 12, 10); s.translate(x, y, z); orbs.push(s);
    }
    const merged = mergeGeometries(orbs, false);
    orbs.forEach((o) => o.dispose());
    if (merged) { this.glowStaticGeo = merged; this.group.add(new THREE.Mesh(merged, this.glowMat)); }
  }

  private buildPeople() {
    this.champ = new CharacterModel(MODELS.man);
    this.champ.applyLook(randomLook('gang', false, () => 0.42));
    this.champ.object.position.set(CX + 1.6, 0.35, CZ);
    this.champ.whenReady.then(() => this.champ?.play('idle', 0)).catch(() => {});
    this.group.add(this.champ.object);
    for (let i = 0; i < 8; i++) {
      const female = i % 3 === 1;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', female, () => 0.15 + i * 0.11));
      const a = -0.9 + (i / 8) * 1.8;
      const r = 4.8 + (i % 2) * 1.0;
      m.object.position.set(CX + Math.cos(a) * r, 0, CZ + Math.sin(a) * r);
      m.object.rotation.y = Math.atan2(-Math.cos(a), -Math.sin(a));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.crowd.push(m);
      this.group.add(m.object);
    }
  }

  private guardDown() { return (this.game.time % CYCLE) < DOWN_T; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playChamp(clip: 'idle' | 'punch' | 'hit' | 'dance', once = false) {
    try { this.champ?.play(clip, 0.08, once); } catch { /* not ready */ }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  private startFight() {
    if (this.fighting) return;
    if (!charge(this.game, PAY.petty, 'Guard Drop pit')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the pit`); return; }
    this.fighting = true; this.timeLeft = GAME_T; this.strikes = 0; this.strikeCd = 0; this.awayT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'street-fighter-pit', text: 'Guard Drop - strike only while the guard drops' });
    this.game.bus.emit('toast', { big: 'GUARD DROP', small: `${TARGET} clean strikes in 150 seconds pays ${PAY.job} dollars - guarded strikes cost 10 seconds` });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private strike() {
    if (!this.fighting || this.strikeCd > 0 || !this.champ) return;
    this.strikeCd = 0.7;
    const p = this.game.player;
    if (Math.hypot(p.position.x - this.champ.object.position.x, p.position.z - this.champ.object.position.z) > STRIKE_RANGE) return;
    if (!this.guardDown()) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.bus.emit('toast', { big: 'GUARDED', small: '-10 seconds - wait for the guard to drop' });
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      if (this.timeLeft <= 0) this.endFight(false);
      return;
    }
    this.strikes++;
    p.notifyPunch();
    this.playChamp('hit', true);
    for (const m of this.crowd) { try { m.play('dance', 0.1); } catch { /* not ready */ } }
    this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.55);
    this.game.bus.emit('toast', { big: `CLEAN STRIKE ${this.strikes}/${TARGET}`, small: this.strikes >= TARGET ? 'Guard drop paid!' : 'He stumbles - strike on the drop' });
    if (this.strikes >= TARGET) this.endFight(true);
  }

  private endFight(ok: boolean) {
    if (!this.fighting) return;
    this.fighting = false;
    this.setHud('');
    if (this.champ) { this.champ.object.rotation.z = 0; try { this.champ.play('idle', 0.1); } catch { /* not ready */ } }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'guard drop pit' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'street-fighter-pit' });
      this.game.hud.toast('BELT TAKEN', `+${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'street-fighter-pit' });
      try { this.game.wanted.addHeat(60); } catch { /* wanted optional */ }
      this.game.hud.toast('KNOCKED OUT', 'The crowd posted it - heat up');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  busy() { return this.fighting; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { if (this.lastGroupVisible && !this.fighting) { this.lastGroupVisible = false; this.group.visible = false; } return; }
    if (!this.lastGroupVisible) { this.lastGroupVisible = true; this.group.visible = true; }
    const down = this.guardDown();
    const prevDown = this.lastDown;
    this.lastDown = down;
    const glow = down ? 2.4 : 0.65 + this.game.gfx.night * 0.5;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    if (down !== prevDown) this.glowMat.emissive.setHex(down ? CYAN : PINK);
    if (this.veil && this.champ) {
      const vx = this.champ.object.position.x, vz = this.champ.object.position.z, vs = down ? 1.15 : 1;
      if (vx !== this.lastVeilX || vz !== this.lastVeilZ) { this.lastVeilX = vx; this.lastVeilZ = vz; this.veil.position.set(vx, 2.3, vz); }
      if (vs !== this.lastVeilScale) { this.lastVeilScale = vs; this.veil.scale.setScalar(vs); }
    }
    if (this.champ && this.fighting && down !== prevDown) {
      if (down) this.playChamp('hit', true);
      else this.playChamp('idle');
    }
    if (this.champ) { const tilt = this.fighting && down ? 0.12 : 0; if (this.champ.object.rotation.z !== tilt) this.champ.object.rotation.z = tilt; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;
    if (!this.fighting) {
      if (onFoot && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'street-fighter-pit', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Fight the pit champion - ${PAY.petty} dollars, ${TARGET} clean strikes`,
          act: () => this.startFight(),
        });
      }
      if (this.champ && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
        try { this.champ.update(dt); } catch { /* not ready */ }
        for (const m of this.crowd) { try { m.update(dt); } catch { /* not ready */ } }
      }
      return;
    }
    this.timeLeft -= dt;
    this.strikeCd -= dt;
    const champPos = this.champ?.object.position;
    if (!champPos || !onFoot) {
      this.awayT += dt;
      if (this.awayT > 4) this.endFight(false);
    } else {
      const dx = p.position.x - champPos.x, dz = p.position.z - champPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 12) this.awayT += dt; else this.awayT = 0;
      if (this.awayT > 4) this.endFight(false);
      else {
        const want = d < 1.35 ? -1 : d > 2.0 ? 1 : 0;
        if (want !== 0) {
          const sp = 2.6 * dt * want;
          champPos.x = THREE.MathUtils.clamp(champPos.x + (dx / (d || 1)) * sp, CX - 2.2, CX + 2.2);
          champPos.z = THREE.MathUtils.clamp(champPos.z + (dz / (d || 1)) * sp, CZ - 2.2, CZ + 2.2);
          try { this.champ?.play('walk', 0.1); } catch { /* not ready */ }
        } else {
          try { if (this.champ?.current !== 'idle') this.champ?.play('idle', 0.1); } catch { /* not ready */ }
        }
        if (this.champ) this.champ.object.rotation.y = Math.atan2(dx, dz);
        if (onFoot && d < STRIKE_RANGE && this.strikeCd <= 0) {
          (this.game as any).interact?.offer({
            id: 'pit-strike', x: champPos.x, y: 1, z: champPos.z, r: STRIKE_RANGE, priority: 5, hold: 1,
            label: down ? `Strike now - guard is down! ${this.strikes + 1}/${TARGET}` : `Strike - guard up, ${this.strikes + 1}/${TARGET} (guarded costs 10 s)`,
            act: () => this.strike(),
          });
        }
        const left = Math.max(0, Math.ceil(this.timeLeft));
        this.setHud(`STRIKES ${this.strikes}/${TARGET} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - ${down ? 'GUARD DOWN - STRIKE!' : 'guard up'}`);
      }
    }
    if (this.timeLeft <= 0) this.endFight(false);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      try { this.champ?.update(dt); } catch { /* not ready */ }
      for (const m of this.crowd) { try { m.update(dt); } catch { /* not ready */ } }
    }
  }

  debug() {
    return { active: this.fighting, visible: this.group.visible, strikes: this.strikes, guardDown: this.guardDown(), timeLeft: +this.timeLeft.toFixed(1) };
  }

  dispose() {
    this.disposed = true;
    this.fighting = false;
    this.setHud('');
    this.hud?.remove();
    try { this.ring.remove(); } catch { /* gone */ }
    this.lamps?.dispose();
    this.lamps = null;
    this.game.gfx.scene.remove(this.group);
    this.kit?.geometry.dispose();
    this.veilGeo?.dispose();
    this.glowStaticGeo?.dispose();
    this.glowMat.dispose();
    this.champ = null;
    this.crowd.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    delete (this.game as any).streetFighterPit;
  }
}
