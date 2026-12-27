import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1246, CZ = 205, GY = 15; // stand on the sidewalk east of the 1230 road
const NEAR = 300;
const CUP_Z = 205;
const CUP0 = 1252; // first cup position (6 m from the stand)
const MAX_DIST = 10; // cup steps 1 m further per hit
const RUN_S = 240;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  geo = geo.toNonIndexed();
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
  geo.applyMatrix4(m);
  parts.push(tint(geo, color));
}

export class CoinTossStreak implements System {
  static anchor = { x: 1234, z: 205, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private pot = 0;
  private streak = 0;
  private best = 0;
  private cupStep = 0; // 0..MAX_DIST, cup x = CUP0 + step
  private aim = 0; // lateral offset of the coin landing, metres from CUP_Z
  private charging = false;
  private chargeT = 0;
  private coin: THREE.Mesh;
  private coinMat = mats.unique({ color: 0xffc93c, metalness: 0.85, roughness: 0.3, emissive: 0x6b4a00, emissiveIntensity: 0.4 });
  private flying = false;
  private flyT = 0;
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private cupGroup = new THREE.Group();
  private cupX = CUP0;
  private aimRing: InstHandle;
  private cupRing: InstHandle;
  private potMat = mats.uniqueBasic({ color: 0xffd23f });
  private potBar: THREE.Mesh;
  private watchers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private open = true;

  constructor(private game: Game) {
    (game as any).coinTossStreak = this;
    this.group.name = 'coin-toss-streak';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.coin = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 20), this.coinMat);
    this.coin.visible = false;
    this.group.add(this.coin);
    this.aimRing = inst.add('ring', { x: CUP0, y: GY + 0.06, z: CUP_Z, scale: 1.1, color: 0xffd23f, owner: this.group });
    this.aimRing.setVisible(false);
    this.cupRing = inst.add('ringThin', { x: CUP0, y: GY + 0.06, z: CUP_Z, scale: 0.9, color: 0x35e0ff, owner: this.group });
    this.potBar = new THREE.Mesh(new THREE.BoxGeometry(1, 0.12, 0.12), this.potMat);
    this.potBar.position.set(CX, GY + 3.4, CZ - 2.2);
    this.group.add(this.potBar);
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-coin-toss') ?? '{}').best) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-coin-toss', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // throwing platform, rail bed, counter and cash box - one merged vertex-coloured mesh
    part(parts, new THREE.BoxGeometry(3.2, 0.18, 2.4), 0x6e6258, CX, GY + 0.09, CZ); // platform
    part(parts, new THREE.BoxGeometry(0.2, 0.14, 0.2), 0x9aa0a8, CX + 2, GY + 0.07, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(0.2, 0.14, 0.2), 0x9aa0a8, CX + 2, GY + 0.07, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(0.2, 0.14, 0.2), 0x9aa0a8, CX + 12, GY + 0.07, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(0.2, 0.14, 0.2), 0x9aa0a8, CX + 12, GY + 0.07, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(13.6, 0.1, 0.16), 0xb8bec6, CX + 7, GY + 0.18, CZ + 1.2);
    part(parts, new THREE.BoxGeometry(13.6, 0.1, 0.16), 0xb8bec6, CX + 7, GY + 0.18, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(2.6, 1.05, 1.2), 0x8a5a3a, CX - 1.6, GY + 0.55, CZ - 2.2); // counter
    part(parts, new THREE.BoxGeometry(2.8, 0.1, 1.4), 0x6b4426, CX - 1.6, GY + 1.12, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(0.9, 0.8, 0.9), 0x2f8f5b, CX - 1.6, GY + 0.4, CZ - 4.2); // cash box
    part(parts, new THREE.BoxGeometry(1.05, 0.12, 1.05), 0xffd23f, CX - 1.6, GY + 0.86, CZ - 4.2);
    part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x3a3f46, CX - 1.6, GY + 1.1, CZ - 4.2);
    // back fence + posts so the lot reads as a fairground corner
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.14, 2, 0.14), 0x7a6a55, CX - 3 + i * 3, GY + 1, CZ - 5.6);
    part(parts, new THREE.BoxGeometry(13.2, 0.16, 0.1), 0x8a5a3a, CX + 3, GY + 1.6, CZ - 5.6);
    part(parts, new THREE.BoxGeometry(13.2, 0.16, 0.1), 0x8a5a3a, CX + 3, GY + 0.7, CZ - 5.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // the moving cup: bowl on a small trolley, on its own group so it can slide
    const cupParts: THREE.BufferGeometry[] = [];
    part(cupParts, new THREE.CylinderGeometry(0.55, 0.38, 0.42, 14), 0x2fd8ff, 0, 0.32, 0);
    part(cupParts, new THREE.CylinderGeometry(0.6, 0.6, 0.08, 14), 0xffd23f, 0, 0.12, 0);
    part(cupParts, new THREE.BoxGeometry(0.16, 0.22, 0.16), 0x3a3f46, -0.35, 0.11, 0);
    part(cupParts, new THREE.BoxGeometry(0.16, 0.22, 0.16), 0x3a3f46, 0.35, 0.11, 0);
    part(cupParts, new THREE.BoxGeometry(0.16, 0.22, 0.16), 0x3a3f46, 0, 0.11, 0.35);
    part(cupParts, new THREE.BoxGeometry(0.16, 0.22, 0.16), 0x3a3f46, 0, 0.11, -0.35);
    const cgeo = mergeGeometries(cupParts, false);
    cupParts.forEach((g) => g.dispose());
    if (cgeo) {
      const cup = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.4 }));
      this.cupGroup.add(cup);
    }
    this.cupGroup.position.set(CUP0, GY, CUP_Z);
    this.group.add(this.cupGroup);

    const acc = 0xffd23f;
    props.add(this.group, 'stall', { x: CX - 1, y: GY, z: CZ + 3.4, rotY: Math.PI, text: 'COIN TOSS\nONE MORE?', color: acc });
    props.add(this.group, 'sign', { x: CX + 2.5, y: GY, z: CZ - 5.6, text: '6 IN A ROW\n8 PAYS BIG', color: acc });
    props.add(this.group, 'lamp', { x: CX - 3.4, y: GY, z: CZ + 1.2 });
    props.add(this.group, 'floodlight', { x: CX + 11, y: GY, z: CZ + 3.2, rotY: -0.6, color: acc });
    props.add(this.group, 'crates', { x: CX + 4, y: GY, z: CZ + 4.4, rotY: 0.3 });
    props.add(this.group, 'bench', { x: CX - 4.5, y: GY, z: CZ + 1.6, rotY: 0.2 });

    const spots: [number, number, number][] = [
      [CX - 3.6, CZ + 2.6, 0.9], [CX - 2.2, CZ + 4.6, 2.6], [CX + 1.2, CZ + 4.8, -0.5], [CX + 9.5, CZ - 3.2, 2.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.watchers.push(m);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 22;
  }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'coin toss entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.running = true;
    this.timeLeft = RUN_S;
    this.pot = 0;
    this.streak = 0;
    this.cupStep = 0;
    this.aim = 0;
    this.charging = false;
    this.flying = false;
    this.coin.visible = false;
    this.busStart();
  }

  private busStart() {
    this.game.bus.emit('mission', { kind: 'start', id: 'coin-toss-streak', text: 'Coin Toss Streak' });
    this.game.hud.toast('COIN TOSS', `${keyHint('A', true)} / ${keyHint('D', true)} aim - hold ${keyHint('E', true)} to charge, release to flip`);
  }

  private endRun(cashed: boolean) {
    if (!this.running) return;
    this.running = false;
    this.charging = false;
    this.flying = false;
    this.coin.visible = false;
    this.aimRing.setVisible(false);
    if (cashed && this.pot > 0) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'coin toss pot' });
      this.game.hud.toast('CASHED OUT', `+${this.pot} dollars - ${this.streak} in a row`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'coin-toss-streak' });
    } else if (this.pot > 0) {
      this.game.hud.toast('POT LOST', `${this.pot} dollars gone - cash out next time`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'coin-toss-streak' });
    }
    this.pot = 0;
    this.streak = 0;
    this.cupStep = 0;
    this.setHud('');
  }

  private toss() {
    const power = Math.min(1, this.chargeT / 1.15);
    this.from.set(CX + 0.4, GY + 1.6, CZ);
    this.to.set(CX + 3.2 + power * 11.5, GY + 0.15, CUP_Z + this.aim);
    this.flying = true;
    this.flyT = 0;
    this.coin.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: this.from });
  }

  private land() {
    const cupX = CUP0 + this.cupStep;
    const hit = Math.abs(this.to.x - cupX) < 0.95 && Math.abs(this.aim) < 0.95;
    if (hit) {
      this.streak++;
      this.pot += PAY.petty;
      this.best = Math.max(this.best, this.streak);
      this.save();
      if (this.cupStep < MAX_DIST) this.cupStep++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.to });
      if (this.streak === 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'coin toss 6 streak' });
        this.game.hud.toast('SIX IN A ROW', `+${PAY.job} dollars bonus - one more?`);
      } else if (this.streak === 8) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'coin toss 8 streak' });
        this.game.hud.toast('EIGHT IN A ROW', `+${PAY.score} dollars bonus - the cup is far now`);
      } else {
        this.game.hud.toast(`IN THE CUP x${this.streak}`, `pot ${this.pot} dollars - cup moves 1 m out`);
      }
    } else {
      this.game.hud.toast('MISS', this.pot > 0 ? `pot ${this.pot} dollars lost` : 'no pot yet - aim and charge again');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: this.to });
      this.pot = 0;
      this.streak = 0;
      this.cupStep = 0;
    }
    this.flying = false;
    this.coin.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.open = this.isOpen();
    const p = this.game.player.position;
    const atStand = !this.game.player.vehicle && !this.game.dead && Math.abs(p.x - CX) < 2.5 && Math.abs(p.z - CZ) < 2.5;

    if (!this.running) {
      if (this.open && atStand) {
        (this.game as any).interact?.offer({
          id: 'coin-toss-streak', x: CX, y: GY + 1, z: CZ, r: 3, priority: 4,
          label: `Coin Toss - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`COIN TOSS - ${PAY.petty} dollars in, cup starts 6 m out, 6 in a row pays ${PAY.job}`);
      } else this.setHud(this.open ? '' : 'COIN TOSS - opens 11:00-22:00');
    } else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); return; }
      // cash box: hold E (offer with hold) banks the pot
      if (!this.game.player.vehicle && Math.abs(p.x - (CX - 1.6)) < 2 && Math.abs(p.z - (CZ - 4.2)) < 2) {
        (this.game as any).interact?.offer({
          id: 'coin-toss-cash', x: CX - 1.6, y: GY + 1, z: CZ - 4.2, r: 2.4, priority: 5, hold: 1,
          label: `Cash out - bank the pot (${this.pot} dollars)`,
          act: () => this.endRun(true),
        });
      }
      if (atStand && !this.flying) {
        this.aim += this.game.input.axis('KeyA', 'KeyD') * d * 2.4;
        this.aim = Math.max(-2.2, Math.min(2.2, this.aim));
        if (this.game.input.down('KeyE')) {
          if (!this.charging) this.chargeT = 0;
          this.charging = true;
          this.chargeT += d;
        } else if (this.charging) {
          this.charging = false;
          this.toss();
        }
      } else if (this.charging) {
        this.charging = false; // walked away mid-charge: cancel, no toss
      }
      if (this.charging || this.flying) this.aimRing.setVisible(true);
      else this.aimRing.setVisible(false);
      if (this.aimRing.visible) {
        const power = this.charging ? Math.min(1, this.chargeT / 1.15) : 1;
        const lx = CX + 3.2 + power * 11.5;
        this.aimRing.set(lx, GY + 0.06, CUP_Z + this.aim, 1.1);
        this.aimRing.setColor(Math.abs(lx - (CUP0 + this.cupStep)) < 0.95 && Math.abs(this.aim) < 0.95 ? 0x3cdc5a : 0xffd23f);
      }
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`POT ${this.pot} dollars  x${this.streak}  cup ${CUP0 + this.cupStep - CX} m out  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
      this.potBar.scale.x = this.pot / Math.max(1, PAY.petty * 8);
      this.potBar.visible = this.pot > 0;
    }

    // coin flight + cup slide, always cheap
    if (this.flying) {
      this.flyT += d / 0.5;
      if (this.flyT >= 1) {
        this.coin.position.copy(this.to);
        this.land();
      } else {
        const t = this.flyT;
        this.coin.position.lerpVectors(this.from, this.to, t);
        this.coin.position.y += Math.sin(t * Math.PI) * 1.6;
        this.coin.rotation.x += d * 18;
      }
    }
    const wantX = CUP0 + this.cupStep;
    if (Math.abs(this.cupX - wantX) > 0.01) {
      this.cupX += Math.sign(wantX - this.cupX) * Math.min(Math.abs(wantX - this.cupX), d * 3);
      this.cupGroup.position.x = this.cupX;
      this.cupRing.set(this.cupX, GY + 0.06, CUP_Z, 0.9);
    }
    this.potBar.visible = this.running && this.pot > 0;
    if (dx * dx + dz * dz < 14400) for (const w of this.watchers) w.update(d);
    if (near) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, pot: this.pot, streak: this.streak, cupStep: this.cupStep, open: this.open, best: this.best };
  }

  busy() { return this.running; }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group);
    this.coin.geometry.dispose();
    this.potBar.geometry.dispose();
    this.cupGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.coinMat.dispose();
    this.potMat.dispose();
    this.aimRing.remove();
    this.cupRing.remove();
    this.hud?.remove();
    delete (this.game as any).coinTossStreak;
  }
}
