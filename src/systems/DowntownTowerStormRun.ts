import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 317, CZ = 144;
const NEAR = 300;
const DURATION = 180;
const SIGN_Z: number[] = [];
for (let i = 0; i < 6; i++) SIGN_Z.push(132 + i * 4.8);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

/**
 * S4046 Downtown Tower Storm Run.
 * The fun is: the storm is the sequence. Lightning strikes in a fresh random order
 * each storm and only then does that tower sign unlock - you run the signs in
 * storm order, not in a fixed chain. Wrong-order lights cost 10 seconds.
 */
export class DowntownTowerStormRun implements System {
  static anchor = { x: CX, z: CZ, r: 50 };

  private group = new THREE.Group();
  private faces: InstHandle[] = [];
  private ring: InstHandle;
  private bolt: InstHandle;
  private lampMat = mats.unique({ color: 0x2a220f, emissive: 0xffb42e, emissiveIntensity: 0.4 });
  private lampHead!: THREE.Mesh;
  private lampGeo = new THREE.BoxGeometry(0.7, 0.35, 0.7);
  private ped: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb42e', size: 9, job: true };

  private active = false;
  private order: number[] = [];
  private revealed = 0;
  private lit = 0;
  private mistakes = 0;
  private timeLeft = 0;
  private strikeT = 0;
  private tickAcc = 0;
  private boltFlash = 0;
  private wxHeld: string | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).downtownTowerStormRun = this;
    this.group.name = 'downtown-tower-storm-run';
    game.gfx.scene.add(this.group);
    this.build();

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(CX - 0.5, 0, CZ);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);

    this.car = game.spawnVehicle('sedan', new THREE.Vector3(322, 0.9, CZ), 0, 0x2a6fd8);
    this.car.input.handbrake = true;

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffb42e, owner: this.group });
    this.bolt = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.7, sy: 34, sz: 0.7, color: 0xbfe8ff, owner: this.group });
    this.bolt.setVisible(false);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const z of SIGN_Z) {
      parts.push(part(new THREE.BoxGeometry(0.28, 6, 0.28), CX, 3, z, 0x6b7684));
      parts.push(part(new THREE.BoxGeometry(0.35, 0.35, 0.35), CX, 6.1, z, 0x9aa6b4));
      parts.push(part(new THREE.BoxGeometry(0.22, 2.3, 1.7), CX + 0.18, 5, z, 0x1c2733));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.22, 1.7), CX + 0.34, 6.1, z, 0xffb42e));
      parts.push(part(new THREE.BoxGeometry(0.1, 0.22, 1.7), CX + 0.34, 3.9, z, 0xffb42e));
      parts.push(part(new THREE.BoxGeometry(1, 0.4, 1.2), CX, 0.2, z, 0x39414d));
      parts.push(part(new THREE.BoxGeometry(0.12, 5.6, 0.12), CX + 0.32, 3, z - 0.75, 0x4a5563));
      parts.push(part(new THREE.BoxGeometry(0.12, 5.6, 0.12), CX + 0.32, 3, z + 0.75, 0x4a5563));
    }
    parts.push(part(new THREE.BoxGeometry(0.4, 3.6, 0.4), CX - 1.2, 1.8, CZ, 0x6b7684));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(CX - 1.2, 3.8, CZ);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);

    props.add(this.group, 'neon', { x: CX + 0.6, y: 4.4, z: CZ - 2.8, rotY: Math.PI / 2, text: 'STORM', color: 0xffb42e });
    props.add(this.group, 'lamp', { x: CX - 1.6, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX - 1.6, z: CZ + 10.5, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 1.5, z: CZ - 11, rotY: Math.PI / 2 });

    for (const z of SIGN_Z) {
      this.faces.push(inst.add('box', { x: CX + 0.36, y: 5, z, sx: 0.08, sy: 1.9, sz: 1.45, color: 0x24303c, owner: this.group }));
    }
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private shuffle() {
    this.order = [0, 1, 2, 3, 4, 5];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
  }

  start() {
    if (this.active) return;
    if (!charge(this.game, PAY.petty, 'downtown tower storm run')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true;
    this.shuffle();
    this.revealed = 0; this.lit = 0; this.mistakes = 0;
    this.timeLeft = DURATION; this.strikeT = 1.2; this.tickAcc = 0;
    for (const f of this.faces) f.setColor(0x24303c);
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, imm?: boolean) => void } | undefined;
    if (w?.setWeather) { this.wxHeld = w.name ?? 'clear'; w.auto = false; try { w.setWeather('storm', false); } catch { this.wxHeld = null; } }
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-tower-storm-run', text: 'Light the signs in storm order' });
    this.game.hud.toast('STORM LIVE', 'Light signs in the order lightning falls');
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private end(ok: boolean, clean: boolean) {
    this.active = false;
    this.bolt.setVisible(false);
    this.boltFlash = 0;
    if (ok) {
      if (clean) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean storm run' });
        const w = (this.game as any).wanted as { heat?: number; addHeat?: (h: number) => void } | undefined;
        if (w && w.heat !== undefined && w.heat > 0 && w.addHeat) w.addHeat(-25);
        this.game.hud.toast('CLEAN STORM', `+${PAY.gig} dollars, 25 heat cleared`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm run' });
        this.game.hud.toast('STORM DONE', `+${PAY.job} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-tower-storm-run' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-tower-storm-run' });
      this.game.hud.toast('STORM FADES', 'The signs stay dark');
    }
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, imm?: boolean) => void } | undefined;
    if (w?.setWeather && this.wxHeld) { try { w.setWeather(this.wxHeld, false); } catch { /* weather optional */ } w.auto = true; }
    this.wxHeld = null;
    this.setHud('');
  }

  stop() { if (this.active) this.end(false, false); }

  private lightSign(i: number) {
    if (!this.active) return;
    if (i !== this.order[this.lit]) {
      this.mistakes++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG ORDER', '10 seconds lost - follow the lightning');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, SIGN_Z[i]) });
      return;
    }
    if (this.lit >= this.revealed) {
      this.game.hud.toast('WAIT FOR LIGHTNING', 'That sign has not struck yet');
      return;
    }
    this.lit++;
    this.faces[i].setColor(0xffc93f);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 5, SIGN_Z[i]) });
    if (this.lit >= 6) this.end(true, this.mistakes === 0);
  }

  private strikeNext() {
    if (this.revealed >= 6 || this.lit >= 6) return;
    const i = this.order[this.revealed];
    this.revealed++;
    this.bolt.set(CX, 0, SIGN_Z[i], 1);
    this.bolt.setVisible(true);
    this.boltFlash = 0.18;
    this.lampMat.emissiveIntensity = 3;
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 8, SIGN_Z[i]) });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    if (dx * dx + dz * dz < 120 * 120) this.ped.update(dt);
    this.ring.setColor(this.active ? 0xffc93f : 0xffb42e);

    const p = this.game.player.position;
    if (!this.active && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'downtown-tower-storm-run', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: `Start storm run - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      for (let i = 0; i < 6; i++) {
        const z = SIGN_Z[i];
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - z) ** 2 < 25) {
          const next = i === this.order[this.lit];
          (this.game as any).interact?.offer({
            id: `downtown-tower-storm-run-${i}`, x: CX, y: 5, z, r: 5, priority: 4,
            label: next ? (this.lit < this.revealed ? 'Light this sign' : 'Wait - lightning first') : 'Light this sign',
            act: () => this.lightSign(i),
          });
        }
      }
      // Storm check at 10 Hz only while live.
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) {
        this.tickAcc = 0;
        this.timeLeft -= 0.1;
        if (this.timeLeft <= 0) { this.end(false, false); return; }
        this.strikeT -= 0.1;
        if (this.strikeT <= 0 && this.revealed < 6) {
          this.strikeNext();
          this.strikeT = 1.8 + Math.random() * 1.4;
        }
        if (this.lit < 6 && this.lit < this.revealed) {
          const nxt = this.order[this.lit];
          if (this.faces[nxt]) this.faces[nxt].setColor(this.mistakes === 0 ? 0xffd98a : 0xffc93f);
        }
        this.setHud(`STORM ${this.lit}/6 signs - ${Math.max(0, Math.ceil(this.timeLeft))}s - follow the lightning`);
      }
      if (this.boltFlash > 0) {
        this.boltFlash -= dt;
        if (this.boltFlash <= 0) { this.bolt.setVisible(false); this.lampMat.emissiveIntensity = 0.4; }
      } else if (this.lampMat.emissiveIntensity > 0.4) {
        this.lampMat.emissiveIntensity = Math.max(0.4, this.lampMat.emissiveIntensity - dt * 8);
      }
    } else {
      this.setHud('');
      if (this.lampMat.emissiveIntensity > 0.4) this.lampMat.emissiveIntensity = Math.max(0.4, this.lampMat.emissiveIntensity - dt * 8);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lit: this.lit, revealed: this.revealed, timeLeft: Math.max(0, this.timeLeft), order: [...this.order] };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const f of this.faces) f.remove();
    this.faces.length = 0;
    this.ring.remove();
    this.bolt.remove();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.lampGeo) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).downtownTowerStormRun;
  }
}
