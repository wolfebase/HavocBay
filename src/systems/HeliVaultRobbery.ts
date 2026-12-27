/**
 * S901 - Heli Vault Robbery. Night-only (20:00-02:00) roof heist at the
 * (533, 41) helipad: board the parked heli, fly to the blipped roof vault
 * on the nearest tall tower, land softly, hold to crack the vault (2 s),
 * then beat the converging ground patrol back to the pad inside 4 minutes.
 * Hard touchdowns (> 8 m/s) cost 10 s of repair. One heli, one patrol car,
 * one blip. The flight is a simple kinematic hover state: the real
 * PlayerHeli / Heliport systems are consulted with ?., but this run owns
 * its own heli so it streams standalone on phones.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Player } from '../entities/Player';
import { buildHeli, animateHeli, type HeliModel } from '../entities/Aircraft';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import { PAY } from './Bank';

const PAD_X = 533, PAD_Z = 41;
const RUN_S = 240;
const CRACK_HOLD = 2;
const REPAIR_S = 10;
const HARD_TOUCH = 8;

type Phase = 'idle' | 'fly' | 'escape' | 'done';

export class HeliVaultRobbery implements System {
  static anchor = { x: PAD_X, z: PAD_Z, r: 80 };

  private group = new THREE.Group();
  private heli: HeliModel;
  private vaultDoor: THREE.Mesh | null = null;
  private vaultRing: ReturnType<typeof inst.add> | null = null;
  private padRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private phase: Phase = 'idle';
  private runT = 0;
  private repairT = 0;
  private cracked = false;
  private landed = true;
  private spool = 0;
  private vel = new THREE.Vector3();
  private prevVy = 0;
  private yaw = Math.PI / 2;
  private patrol: import('../entities/Vehicle').Vehicle | null = null;
  private blip: Blip = { x: 0, z: 0, color: '#ff5a3c', size: 9 };
  private wasVisible = false;

  private groundY = 0.18;
  private vaultX = PAD_X + 90;
  private vaultZ = PAD_Z + 90;
  private vaultY = 32;
  private vaultFallback = false;

  constructor(private game: Game) {
    (game as any).heliVaultRobbery = this;
    this.group.name = 'heli-vault-robbery';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(PAD_X, PAD_Z); if (Number.isFinite(y)) this.groundY = y; } catch { /* flat fallback */ }
    this.pickVault();
    this.buildKit();
    this.heli = buildHeli('civil');
    this.heli.gun.visible = false;
    this.heli.group.position.set(PAD_X, this.groundY + 1.75, PAD_Z);
    this.heli.group.rotation.y = this.yaw;
    this.game.gfx.scene.add(this.heli.group);
    this.padRing = inst.add('ring', { x: PAD_X, y: this.groundY + 0.08, z: PAD_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.vaultRing = inst.add('ring', { x: this.vaultX, y: this.vaultY + 0.08, z: this.vaultZ, scale: 3, color: 0xff5a3c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRun(false, 'You went down'); });
  }

  private pickVault() {
    // Heliport has no public pad accessor (its helis are private), so the
    // item's (533, 41) fallback pad is used; feature lookup is only a check.
    void this.game.feature('Heliport');
    let best: { x: number; z: number; w: number; d: number; h: number; y0?: number } | null = null;
    let bestScore = -Infinity;
    try {
      for (const b of this.game.city.buildings) {
        if (Math.min(b.w, b.d) < 16 || b.h < 20) continue;
        const d = Math.hypot(b.x - PAD_X, b.z - PAD_Z);
        if (d < 35 || d > 240) continue;
        const score = b.h - d * 0.04;
        if (score > bestScore) { bestScore = score; best = b; }
      }
    } catch { /* no city data yet: fallback platform below */ }
    if (best) {
      this.vaultX = best.x; this.vaultZ = best.z;
      this.vaultY = best.h + 0.18; // h = top of the house, also when it stands on columns
    } else {
      this.vaultFallback = true;
      this.vaultX = PAD_X + 90; this.vaultZ = PAD_Z + 90; this.vaultY = 32;
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.getAttribute('position').count;
      const c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const ng = g.index ? g.toNonIndexed() : g; ng.deleteAttribute('uv');
      ng.translate(x, y, z); parts.push(tint(ng, hex));
    };
    // helipad slab + border
    part(new THREE.BoxGeometry(16, 0.4, 16), PAD_X, this.groundY - 0.2, PAD_Z, 0x4a5058);
    part(new THREE.BoxGeometry(14, 0.08, 14), PAD_X, this.groundY + 0.02, PAD_Z, 0x777d86);
    for (const s of [-1, 1]) {
      part(new THREE.BoxGeometry(14, 0.06, 0.9), PAD_X, this.groundY + 0.05, PAD_Z + s * 6.7, 0xf2b705);
      part(new THREE.BoxGeometry(0.9, 0.06, 14), PAD_X + s * 6.7, this.groundY + 0.05, PAD_Z, 0xf2b705);
    }
    part(new THREE.BoxGeometry(1.5, 0.07, 7), PAD_X - 1, this.groundY + 0.05, PAD_Z, 0xffffff);
    part(new THREE.BoxGeometry(1.5, 0.07, 7), PAD_X + 1, this.groundY + 0.05, PAD_Z, 0xffffff);
    // vault platform (fallback tower only) + roof parapet ring hint
    if (this.vaultFallback) part(new THREE.BoxGeometry(20, 1.2, 20), this.vaultX, this.vaultY - 0.6, this.vaultZ, 0x555a62);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // roof vault: steel safe block with a hinged door, built once
    const vault = new THREE.Group();
    const base = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.6, 3.2), mats.std({ color: 0x39424e, roughness: 0.45, metalness: 0.75 }));
    base.position.y = 1.3; base.castShadow = false;
    const trim = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.35, 3.6), mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.8 }));
    trim.position.y = 2.7; trim.castShadow = false;
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.7, 2.1, 0.25), mats.std({ color: 0x8a929c, roughness: 0.35, metalness: 0.85 }));
    door.geometry.translate(0.85, 0, 0); // hinge on the left edge
    door.position.set(-0.85, 1.15, 1.7); door.castShadow = false;
    vault.add(base, trim, door);
    vault.position.set(this.vaultX, this.vaultY, this.vaultZ);
    this.vaultDoor = door;
    this.group.add(vault);
    // floodlight at the pad
    props.add(this.group, 'floodlight', { x: PAD_X + 7.4, y: this.groundY, z: PAD_Z - 7.4, scale: 0.95 });
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private surfaceAt(x: number, z: number): number {
    let y = this.groundY;
    try {
      const v = this.game.city.heightAt(x, z);
      if (Number.isFinite(v)) y = v;
    } catch { /* keep pad ground */ }
    try {
      for (const b of this.game.city.buildings) {
        if (Math.abs(x - b.x) < b.w / 2 && Math.abs(z - b.z) < b.d / 2) {
          const top = b.h + 0.18;
          if (top > y) y = top;
        }
      }
    } catch { /* building lookup best-effort */ }
    return y;
  }

  private board() {
    const g = this.game, p = g.player;
    this.phase = 'fly'; this.runT = RUN_S; this.cracked = false; this.repairT = 0;
    this.vel.set(0, 0, 0); this.landed = true; this.spool = 0;
    if (this.vaultDoor) this.vaultDoor.rotation.y = 0;
    if (this.vaultRing) this.vaultRing.setColor(0xff5a3c);
    p.body.setEnabled(false); p.mesh.visible = false;
    g.camDist = 14;
    g.bus.emit('mission', { kind: 'start', id: 'heli-vault-robbery', text: 'Fly to the red roof vault and crack it' });
    g.bus.emit('toast', { big: 'VAULT RUN', small: 'WASD move - SPACE climb - C descend - SHIFT boost - F bail' });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PAD_X, 3, PAD_Z) });
    const music = (g as any).music; if (music?.available) music.setMood?.('chase');
  }

  private crack() {
    if (this.phase !== 'fly') return;
    this.phase = 'escape'; this.cracked = true;
    if (this.vaultDoor) this.vaultDoor.rotation.y = -1.9;
    if (this.vaultRing) this.vaultRing.setColor(0xffd23f);
    this.game.wanted.addHeat(180);
    this.game.bus.emit('crime', { kind: 'roof-vault-crack', heat: 40, position: new THREE.Vector3(this.vaultX, this.vaultY + 2, this.vaultZ) });
    this.game.bus.emit('mission', { kind: 'objective', id: 'heli-vault-robbery', text: 'Vault cracked - get back to the pad before the patrol arrives' });
    this.game.hud.toast('VAULT CRACKED!', 'Loot secured - the alarm is up, fly home');
    this.spawnPatrol();
  }

  private spawnPatrol() {
    if (this.patrol && !this.patrol.destroyed) return;
    try {
      // spawn 55 m out from the vault, away from the pad, so the player has time to fly home
      const dx = this.vaultX - PAD_X, dz = this.vaultZ - PAD_Z;
      const len = Math.hypot(dx, dz) || 1;
      const sx = this.vaultX + (dx / len) * 55, sz = this.vaultZ + (dz / len) * 55;
      let sy = this.groundY;
      try { const v = this.game.city.heightAt(sx, sz); if (Number.isFinite(v)) sy = v; } catch { /* fallback */ }
      const car = this.game.spawnVehicle('police', new THREE.Vector3(sx, sy + 0.9, sz), Math.atan2(-dx, -dz));
      car.driver = 'ai'; car.siren = true; car.input.handbrake = false;
      this.patrol = car;
    } catch { this.patrol = null; }
  }

  private steerPatrol() {
    const v = this.patrol;
    if (!v || v.destroyed) return;
    const dx = this.vaultX - v.position.x, dz = this.vaultZ - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 18) { this.endRun(false, 'The patrol reached the vault roof'); return; }
    const f = v.forward();
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = Math.abs(crossY) > dist * 0.85 ? 0.3 : 1;
    v.input.handbrake = false;
  }

  private fly(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    this.spool = Math.min(1, this.spool + dt / 2);
    const h = this.heli.group.position;
    const prevVy = this.prevVy;
    if (this.repairT > 0) {
      this.repairT -= dt;
      this.vel.set(0, 0, 0);
      if (this.repairT <= 0) g.hud.toast('REPAIRED', 'Rotors are good - take off again');
    } else if (this.landed) {
      // lift off on climb / any move input, then normal flight
      const climb = inp.down('Space') ? 1 : 0;
      if (climb || inp.axis('KeyA', 'KeyD') !== 0 || inp.axis('KeyS', 'KeyW') !== 0) this.landed = false;
      if (!this.landed) this.flyControls(dt, h);
    } else {
      this.flyControls(dt, h);
    }
    const surf = this.surfaceAt(h.x, h.z);
    const floorY = surf + 1.75;
    if (h.y <= floorY && this.prevVy <= 0.5) {
      const impact = this.vel.length();
      h.y = floorY;
      this.prevVy = 0;
      this.vel.set(0, 0, 0);
      if (!this.landed) {
        this.landed = true;
        if (impact > HARD_TOUCH) {
          this.repairT = REPAIR_S;
          g.shake += 0.25;
          g.hud.toast('HARD LANDING!', `Impact ${Math.round(impact)} m/s - ${REPAIR_S} s of repairs`);
        } else if (this.phase === 'fly' && Math.hypot(h.x - this.vaultX, h.z - this.vaultZ) < 6) {
          g.hud.toast('ON THE VAULT ROOF', 'Hold the prompt to crack the vault');
        } else if (this.phase === 'escape' && Math.hypot(h.x - PAD_X, h.z - PAD_Z) < 6) {
          this.endRun(true, ''); return;
        }
      }
    }
    void prevVy;
    this.prevVy = this.vel.y;
    // heading follows travel; gentle tilt toward horizontal velocity
    if (this.vel.lengthSq() > 4) {
      const targetYaw = Math.atan2(this.vel.x, this.vel.z);
      let d = targetYaw - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, 2.2 * dt);
    }
    const tilt = Math.min(0.3, this.vel.length() * 0.008);
    this.heli.group.rotation.set(-this.vel.y * 0.012, this.yaw, THREE.MathUtils.clamp(-this.vel.x * Math.cos(this.yaw) * 0.012 - this.vel.z * Math.sin(this.yaw) * 0.012, -tilt, tilt), 'YXZ');
    animateHeli(this.heli, this.landed ? 0.25 : this.spool, g.time, dt);
    p.position.copy(h);
    p.body.setTranslation({ x: h.x, y: h.y + Player.HALF_H + Player.RADIUS, z: h.z }, false);
    p.velocity.set(0, 0, 0);
    if (inp.pressed('KeyF')) { inp.consume('KeyF'); this.endRun(false, 'You bailed out'); }
  }

  private flyControls(dt: number, h: THREE.Vector3) {
    const g = this.game, inp = g.input;
    const ix = inp.axis('KeyA', 'KeyD'), iz = inp.axis('KeyS', 'KeyW');
    const climb = (inp.down('Space') ? 1 : 0) - (inp.down('KeyC') || inp.down('ControlLeft') ? 1 : 0);
    const boost = inp.down('ShiftLeft');
    const cy = g.camYaw;
    const wx = Math.cos(cy) * ix - Math.sin(cy) * iz;
    const wz = -Math.sin(cy) * ix - Math.cos(cy) * iz;
    const maxH = boost ? 42 : 26;
    const accel = boost ? 30 : 20;
    this.vel.x += wx * accel * dt; this.vel.z += wz * accel * dt;
    this.vel.y += climb * 22 * dt;
    const horiz = Math.hypot(this.vel.x, this.vel.z);
    if (horiz > maxH) { this.vel.x *= maxH / horiz; this.vel.z *= maxH / horiz; }
    this.vel.y = THREE.MathUtils.clamp(this.vel.y, -14, 13);
    // gentle auto-level when no input
    if (ix === 0 && iz === 0) { this.vel.x *= Math.max(0, 1 - 0.6 * dt); this.vel.z *= Math.max(0, 1 - 0.6 * dt); }
    if (climb === 0) this.vel.y *= Math.max(0, 1 - 1.2 * dt);
    h.x += this.vel.x * dt; h.y += this.vel.y * dt; h.z += this.vel.z * dt;
    h.y = Math.min(h.y, 220);
  }

  private endRun(win: boolean, reason: string) {
    if (this.phase === 'idle') return;
    this.phase = 'done';
    this.clearPatrol();
    this.setHud('');
    const g = this.game, p = g.player;
    // park the heli and put the player beside it
    this.heli.group.position.set(PAD_X, this.groundY + 1.75, PAD_Z);
    this.heli.group.rotation.set(0, Math.PI / 2, 0, 'YXZ');
    this.vel.set(0, 0, 0); this.landed = true; this.spool = 0;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: PAD_X + 3.3, y: this.groundY + Player.HALF_H + Player.RADIUS + 0.05, z: PAD_Z }, true);
    p.velocity.set(0, 0, 0); p.position.set(PAD_X + 3.3, this.groundY, PAD_Z);
    p.mesh.visible = true;
    if (win) {
      g.bus.emit('cash', { amount: PAY.big, reason: 'heli vault robbery' });
      g.wanted.addHeat(120);
      g.bus.emit('mission', { kind: 'pass', id: 'heli-vault-robbery' });
      g.hud.toast('ROBBERY CLEAN!', `+${PAY.big} dollars - you robbed the sky`);
      const music = (g as any).music; if (music?.available) music.setMood?.('calm');
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'heli-vault-robbery' });
      g.hud.toast('RUN FAILED', reason || 'No payout');
    }
    window.setTimeout(() => { if (!this.disposed && this.phase === 'done') this.phase = 'idle'; }, 4000);
  }

  private clearPatrol() {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      this.patrol.input.throttle = 0; this.patrol.input.steer = 0;
      this.game.removeVehicle(this.patrol);
    }
    this.patrol = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, cam = g.gfx.camera.position;
    const nearPad = Math.hypot(cam.x - PAD_X, cam.z - PAD_Z) < 280;
    const nearVault = Math.hypot(cam.x - this.vaultX, cam.z - this.vaultZ) < 140;
    const vis = nearPad || nearVault || this.phase !== 'idle';
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; this.heli.group.visible = vis; }
    if (!vis) return;

    if (this.phase === 'idle') {
      animateHeli(this.heli, 0.12, g.time, dt);
      const p = g.player;
      const flying = (g.feature('PlayerHeli') as { flying?: unknown } | undefined)?.flying ?? (g as any).flying;
      if (this.openHours() && !p.vehicle && !g.dead && !flying && Math.hypot(p.position.x - PAD_X, p.position.z - PAD_Z) < 7) {
        (g as any).interact?.offer({
          id: 'heli-vault-robbery-start', x: PAD_X, y: 1, z: PAD_Z, r: 7, priority: 5,
          label: `Start heli vault robbery - ${PAY.big} dollars`, hold: 1, act: () => this.board(),
        });
      } else if (Math.hypot(p.position.x - PAD_X, p.position.z - PAD_Z) < 7 && !p.vehicle && !g.dead) {
        this.setHud(this.openHours() ? '' : 'HELIPAD VAULT RUNS - 20:00 to 02:00 only');
      } else this.setHud('');
      return;
    }
    if (this.phase === 'done') { animateHeli(this.heli, 0.12, g.time, dt); return; }

    this.runT -= dt;
    if (this.runT <= 0) { this.endRun(false, 'Out of time - the vault crew shut the roof'); return; }
    if (this.phase === 'fly') {
      this.blip.x = this.vaultX; this.blip.z = this.vaultZ; this.blip.color = '#ff5a3c';
      g.frameBlips.push(this.blip);
    } else {
      this.blip.x = PAD_X; this.blip.z = PAD_Z; this.blip.color = '#ffd23f';
      g.frameBlips.push(this.blip);
    }
    this.fly(dt);
    if ((this.phase as string) === 'idle' || (this.phase as string) === 'done') return;
    if (this.phase === 'fly' && this.landed && this.repairT <= 0) {
      const h = this.heli.group.position;
      if (Math.hypot(h.x - this.vaultX, h.z - this.vaultZ) < 6 && h.y < this.vaultY + 3) {
        (g as any).interact?.offer({
          id: 'heli-vault-robbery-crack', x: this.vaultX, y: this.vaultY + 2, z: this.vaultZ, r: 6, priority: 6,
          label: `Crack the roof vault - ${PAY.big} dollars`, hold: CRACK_HOLD, act: () => this.crack(),
        });
      }
    }
    if (this.phase === 'escape' && this.patrol) this.steerPatrol();
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    const where = this.phase === 'fly' ? 'VAULT ROOF' : 'ESCAPE TO THE PAD';
    const extra = this.repairT > 0 ? ` - REPAIR ${Math.ceil(this.repairT)}s` : this.landed ? ' - LANDED' : '';
    this.setHud(`HELI VAULT  ${where}  ${mm}:${String(ss).padStart(2, '0')}${extra}`);
  }

  busy(): boolean { return this.phase === 'fly' || this.phase === 'escape'; }

  debug() {
    return { active: this.phase !== 'idle', phase: this.phase, visible: this.group.visible, cracked: this.cracked, landed: this.landed, open: this.openHours(), vault: [this.vaultX, this.vaultY, this.vaultZ] };
  }

  dispose() {
    this.disposed = true;
    this.clearPatrol();
    this.heli.dispose();
    this.game.gfx.scene.remove(this.heli.group);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.padRing?.remove(); this.vaultRing?.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).heliVaultRobbery;
  }
}
