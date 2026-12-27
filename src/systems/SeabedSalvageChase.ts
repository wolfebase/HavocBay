import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 900;
const NEAR = 320;
const DIVE_SECS = 240;
const HOLD_SECS = 1.5;
const WORK_R = 4.5;
const SHIFT_EVERY = 25;
const CATCH_R = 3;
const CRATE_OFF: readonly (readonly [number, number])[] = [[-18, -12], [14, -16], [20, 14], [-16, 18]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class SeabedSalvageChase implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crates: THREE.Mesh[] = [];
  private crateGeo: THREE.BoxGeometry | null = null;
  private crateMat: THREE.Material | null = null;
  private rival: CharacterModel | null = null;
  private rivalX = CX; private rivalZ = CZ; private rivalWp = 0; private rivalCatchCd = 0;
  private active = false;
  private elapsed = 0;
  private lifted = 0;
  private prevLiftAt = 0;
  private nextShiftAt = SHIFT_EVERY;
  private currentDir = 0;
  private hzAcc = 0;
  private visible = false;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff7847', size: 10 };

  constructor(private game: Game) {
    (game as any).seabedSalvageChase = this;
    this.group.name = 'seabed-salvage-chase';
    this.game.gfx.scene.add(this.group);
    this.buildWreck();
    this.buildCrates();
    this.ring = inst.add('ring', { x: CX, y: 0.3, z: CZ, scale: 3, color: 0xff7847, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endDive(false, true); });
  }

  busy(): boolean { return this.active; }

  private groundY(x: number, z: number): number {
    try {
      const y = this.game.city.heightAt(x, z);
      const lv = this.game.city.waterLevel(x, z);
      return lv != null ? Math.min(y, lv - 0.3) : y;
    } catch { return -8; }
  }

  private buildWreck() {
    const y = this.groundY(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(16, 3.2, 5.5).rotateY(0.5).rotateZ(0.08);
    hull.translate(CX, y + 1.4, CZ);
    parts.push(tint(hull, 0x4a3b28));
    const bow = new THREE.CylinderGeometry(0.06, 0.06, 9, 6);
    bow.translate(CX - 5, y + 5.5, CZ - 1.5);
    parts.push(tint(bow, 0x2e3a42));
    const bow2 = new THREE.CylinderGeometry(0.06, 0.06, 7, 6).rotateZ(0.5);
    bow2.translate(CX + 4, y + 4.2, CZ + 2);
    parts.push(tint(bow2, 0x2e3a42));
    for (let i = 0; i < 5; i++) {
      const a = i * 1.35 + 0.4;
      const rx = CX + Math.cos(a) * 26, rz = CZ + Math.sin(a) * 20;
      const rock = new THREE.DodecahedronGeometry(1.4 + (i % 3) * 0.5, 0);
      rock.translate(rx, this.groundY(rx, rz) + 0.6, rz);
      parts.push(tint(rock, 0x5a6a72));
    }
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
    mesh.name = 'seabed-salvage-wreck-kit';
    mesh.castShadow = false;
    this.group.add(mesh);
  }

  private buildCrates() {
    this.crateGeo = new THREE.BoxGeometry(1.7, 1.0, 1.3);
    this.crateMat = mats.std({ color: 0xb87333, roughness: 0.6, metalness: 0.5 });
    for (const [dx, dz] of CRATE_OFF) {
      const m = new THREE.Mesh(this.crateGeo, this.crateMat);
      m.position.set(CX + dx, this.groundY(CX + dx, CZ + dz) + 1.0, CZ + dz);
      m.rotation.y = dx * 0.11 + dz * 0.07;
      m.castShadow = false;
      this.group.add(m);
      this.crates.push(m);
    }
  }

  private inWaterMode(): boolean {
    const p = this.game.player;
    if (this.game.dead) return false;
    if ((this.game as any).swimming?.swimming === true) return true;
    if (!p.vehicle) return false;
    const v: any = p.vehicle;
    return v.kind === 'submersible' || (this.game as any).submersible?.active === true || (this.game as any).submersible?.inSub === true;
  }

  private startDive() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.elapsed = 0;
    this.lifted = 0;
    this.prevLiftAt = 0;
    this.nextShiftAt = SHIFT_EVERY;
    this.currentDir = Math.random() * Math.PI * 2;
    this.rivalCatchCd = 0;
    this.rivalX = CX - 30; this.rivalZ = CZ - 20; this.rivalWp = 1;
    for (const c of this.crates) c.visible = true;
    if (!this.rival) {
      this.rival = new CharacterModel(MODELS.man);
      this.rival.applyLook(randomLook('gang', false, () => 0.42));
      this.rival.whenReady.then(() => this.rival?.play('walk', 0)).catch(() => {});
      this.group.add(this.rival.object);
    }
    this.rival.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'seabed-salvage-chase', text: 'Out-dive the rival - pry 4 crates in 4 minutes' });
    this.game.bus.emit('toast', { big: 'SALVAGE CHASE', small: 'Pry the 4 crates in order - watch the current and the rival' });
    this.game.bus.emit('crime', { kind: 'seabed-salvage', heat: 20, position: this.game.player.position.clone() });
    this.ping();
  }

  private lift(i: number) {
    if (!this.active || i !== this.lifted || i >= this.crates.length) return;
    const gap = this.elapsed - this.prevLiftAt;
    const dbl = gap < 40;
    this.prevLiftAt = this.elapsed;
    this.lifted++;
    this.crates[i].visible = false;
    this.game.bus.emit('cash', { amount: dbl ? PAY.petty * 2 : PAY.petty, reason: 'Seabed salvage crate' });
    this.game.bus.emit('toast', { big: `CRATE ${this.lifted} OF 4 LIFTED`, small: dbl ? `Fast lift - double pay +${PAY.petty * 2} dollars` : `+${PAY.petty} dollars - next crate is blipped` });
    this.ping();
    if (this.lifted >= this.crates.length) this.endDive(true);
  }

  private endDive(full: boolean, died = false) {
    if (!this.active) return;
    this.active = false;
    if (this.rival) this.rival.object.visible = false;
    this.setHud('');
    if (died) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seabed-salvage-chase', text: 'Dive cut short' });
      return;
    }
    if (full) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'Seabed salvage chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'seabed-salvage-chase', text: `Chase won - +${PAY.big} dollars` });
      this.game.bus.emit('toast', { big: 'CHASE WON', small: `All 4 crates - +${PAY.big} dollars` });
      this.game.wanted.addHeat(40);
    } else {
      this.game.bus.emit('mission', { kind: this.lifted > 0 ? 'pass' : 'fail', id: 'seabed-salvage-chase', text: this.lifted > 0 ? `Surfaced with ${this.lifted} crate(s)` : 'Dive timed out' });
      this.game.bus.emit('toast', { big: 'DIVE OVER', small: this.lifted > 0 ? `${this.lifted} crate(s) banked - chase the rival next tide` : 'No crates lifted - try again 18:00-23:00' });
    }
    this.ping();
  }

  private ping() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private currentCheck() {
    if (!this.active || this.elapsed < this.nextShiftAt) return;
    this.nextShiftAt += SHIFT_EVERY;
    this.currentDir = Math.random() * Math.PI * 2;
    const c = this.crates[this.lifted];
    const p = this.game.player.position;
    if (c && c.visible && Math.hypot(p.x - c.position.x, p.z - c.position.z) < 8) {
      this.elapsed += 10;
      this.game.bus.emit('toast', { big: 'CURRENT SHIFTED', small: 'Prying mid-shift costs 10 s' });
    } else {
      this.game.bus.emit('toast', { big: 'CURRENT SHIFTED', small: 'New flow - keep prying between shifts' });
    }
    this.ping();
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near || this.active;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    const open = tod >= 18 && tod < 23;
    const interact = (this.game as any).interact;
    this.ring.setVisible(!this.active && open);

    if (!this.active) {
      if (!open) {
        if (Math.hypot(p.x - CX, p.z - CZ) < 20) this.setHud('SEABED SALVAGE CHASE - 18:00-23:00 - dive the wreck, out-dive the rival');
        else this.setHud('');
        return;
      }
      if (interact?.offer && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 16 && this.inWaterMode()) {
        interact.offer({ id: 'seabed-chase-start', x: CX, y: 1, z: CZ, r: 16, priority: 5, vehicleOk: true,
          label: `Salvage chase - 4 crates, ${PAY.big} dollars`, act: () => this.startDive() });
      }
      return;
    }

    this.elapsed += dt;
    if (this.elapsed >= DIVE_SECS) { this.endDive(false); return; }
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.currentCheck(); }
    if (this.rivalCatchCd > 0) this.rivalCatchCd -= dt;

    // Rival patrols a circuit around the wreck.
    if (this.rival && this.rival.object.visible) {
      const tx = CX + Math.cos(this.rivalWp * Math.PI / 4) * 34;
      const tz = CZ + Math.sin(this.rivalWp * Math.PI / 4) * 26;
      const dx = tx - this.rivalX, dz = tz - this.rivalZ;
      const d = Math.hypot(dx, dz);
      if (d < 2) this.rivalWp = (this.rivalWp + 1) % 8;
      else {
        this.rivalX += (dx / d) * 4 * dt;
        this.rivalZ += (dz / d) * 4 * dt;
        this.rival.object.rotation.y = Math.atan2(dx, dz);
      }
      this.rival.object.position.set(this.rivalX, this.groundY(this.rivalX, this.rivalZ), this.rivalZ);
      if (Math.hypot(cam.x - this.rivalX, cam.z - this.rivalZ) < 120) this.rival.update(dt);
      if (Math.hypot(p.x - this.rivalX, p.z - this.rivalZ) < CATCH_R && this.rivalCatchCd <= 0) {
        this.rivalCatchCd = 6;
        this.elapsed += 10;
        this.game.bus.emit('toast', { big: 'RIVAL CAUGHT YOU', small: 'Spotted under the wreck - costs 10 s' });
        this.ping();
      }
    }

    // Hold-to-pry the current crate, in order.
    if (interact?.offer && !this.game.dead && this.lifted < this.crates.length) {
      const c = this.crates[this.lifted];
      if (c.visible && Math.hypot(p.x - c.position.x, p.z - c.position.z) < WORK_R) {
        interact.offer({ id: 'seabed-chase-pry-' + this.lifted, x: c.position.x, y: c.position.y, z: c.position.z, r: WORK_R, priority: 6, vehicleOk: true, hold: HOLD_SECS,
          label: `Pry crate ${this.lifted + 1} of 4 - hold`, act: () => this.lift(this.lifted) });
      }
    }
    if (this.lifted < this.crates.length) {
      this.blip.x = this.crates[this.lifted].position.x;
      this.blip.z = this.crates[this.lifted].position.z;
      this.game.frameBlips.push(this.blip);
    }
    const remain = Math.max(0, Math.ceil(DIVE_SECS - this.elapsed));
    const shiftIn = Math.max(0, Math.ceil(this.nextShiftAt - this.elapsed));
    this.setHud(`SALVAGE CHASE ${this.lifted}/4  TIME ${remain}s  CURRENT SHIFT IN ${shiftIn}s  FLOW ${Math.round(this.currentDir * 57.3)} deg`);
  }

  debug() {
    return { active: this.active, visible: this.visible, lifted: this.lifted, elapsed: Math.round(this.elapsed), timeLeft: this.active ? Math.max(0, Math.ceil(DIVE_SECS - this.elapsed)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.crates.includes(m)) m.geometry.dispose(); });
    this.crateGeo?.dispose();
    this.crates.length = 0;
    delete (this.game as any).seabedSalvageChase;
  }
}
