import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Coin Flip Vault - the fun is a coin that opens the vault: flip for luck and
// run on tails. Heads opens the next vault door, tails rings the alarm clock
// for 10 seconds and adds heat. No lock-picking: four flips, 4 minutes,
// 20:00-02:00, on foot. Each heads door pays PAY.job; all four pays PAY.heist.
const CX = 448, CZ = 424; // wall west edge 420: 10 m off x=410, doors 9 m off z=410
const NEAR = 320;
const RUN_S = 240, ALARM_S = 10, ALARM_HEAT = 15, FLIP_S = 0.7, ESCAPE_R = 38;
const OPEN_H = 20, CLOSE_H = 2;

const DOORS: { x: number; z: number }[] = [
  { x: 432, z: 419 }, { x: 442, z: 419 }, { x: 452, z: 419 }, { x: 462, z: 419 },
];
const GUARD_PATHS: { x: number; z: number }[][] = [
  [{ x: 428, z: 424 }, { x: 436, z: 424 }, { x: 436, z: 421 }, { x: 428, z: 421 }],
  [{ x: 438, z: 425 }, { x: 446, z: 425 }, { x: 446, z: 422 }, { x: 438, z: 422 }],
  [{ x: 448, z: 425 }, { x: 456, z: 425 }, { x: 456, z: 422 }, { x: 448, z: 422 }],
  [{ x: 458, z: 424 }, { x: 466, z: 424 }, { x: 466, z: 421 }, { x: 458, z: 421 }],
];

const _col = new THREE.Color();
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function wrapAngle(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

interface Door {
  x: number; z: number; pivot: THREE.Group; slab: THREE.Mesh; slabGeo: THREE.BufferGeometry;
  lightMat: THREE.MeshBasicMaterial; ring: InstHandle; open: boolean; openT: number;
}
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; path: { x: number; z: number }[]; wp: number }

export class CoinFlipVault implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private opened = 0;
  private alarmT = 0;
  private flipT = 0;
  private flipHeads = false;
  private coin: THREE.Mesh | null = null;
  private coinGeo: THREE.BufferGeometry | null = null;
  private coinMat: THREE.MeshBasicMaterial | null = null;
  private doors: Door[] = [];
  private guards: Guard[] = [];
  private wallGeo: THREE.BufferGeometry | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: DOORS[0].x, z: DOORS[0].z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pedsProbed = false;
  private pedsPresent = false;

  constructor(private game: Game) {
    (game as any).coinFlipVault = this;
    this.group.name = 'coin-flip-vault';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildVault();
    this.buildDoors();
    this.buildGuards();
    this.buildCoin();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - 1, scale: 3.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'coinflipvault', name: 'VAULT FLIP', glyph: 'V', bg: '#8a6a1f',
        rows: () => [{ t: 'Coin Flip Vault', s: this.active ? `${this.opened}/4 doors - ${Math.ceil(this.timeLeft)}s${this.alarmT > 0 ? ' - ALARM!' : ''}` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - flip to open` : `Opens ${OPEN_H}:00`), act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private buildVault() {
    // Facade wall + frames, one merged vertex-coloured mesh. West edge 420
    // (10 m off x=410); doors 9 m off z=410, facing the park at z 424.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
    };
    box(56, 5.2, 1.2, CX, 2.6, 420.6, 0x3a4048); // main wall
    box(56, 0.7, 1.8, CX, 5.5, 420.6, 0x23272e); // cornice
    box(56, 0.25, 2.6, CX, 0.12, 420.4, 0x555b64); // foot
    for (const d of DOORS) {
      box(3.4, 3.6, 0.5, d.x, 1.8, d.z + 0.5, 0x59616b); // frame
      box(3.4, 0.35, 0.6, d.x, 3.72, d.z + 0.5, 0xd8a83c); // gold trim
      box(3.9, 0.25, 1.0, d.x, 0.12, d.z + 0.2, 0x6b7280); // step
    }
    box(5.4, 0.5, 1.2, CX, 0.25, 340.4, 0x8a6a3a); // centre plinth
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.wallGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 419.9, text: 'VAULT', color: 0xffc93c });
    props.add(this.group, 'desk', { x: CX, z: CZ + 0.5, rotY: Math.PI, text: 'FLIP' });
    props.add(this.group, 'lamp', { x: 439, z: 424 });
    props.add(this.group, 'lamp', { x: 457, z: 424 });
    props.add(this.group, 'crates', { x: 443, z: 425, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: 473, z: 425, rotY: 0.1 });
    props.add(this.group, 'pallets', { x: 445, z: 422.5, rotY: -0.15 });
  }

  private buildDoors() {
    for (const d of DOORS) {
      const pivot = new THREE.Group();
      pivot.position.set(d.x - 1.3, 0, d.z + 0.4);
      const slabGeo = new THREE.BoxGeometry(2.6, 3.3, 0.28);
      slabGeo.translate(1.3, 1.65, 0);
      const slab = new THREE.Mesh(slabGeo, mats.std({ color: 0x7d8894, roughness: 0.35, metalness: 0.85 }));
      slab.castShadow = false; slab.userData.noBatch = true;
      const lightMat = mats.uniqueBasic({ color: 0xffd23f });
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.18, 0.12), lightMat);
      lamp.position.set(1.3, 3.45, 0.12); lamp.castShadow = false; lamp.userData.noBatch = true;
      const hubGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.18, 16); hubGeo.rotateX(Math.PI / 2);
      const hub = new THREE.Mesh(hubGeo, mats.std({ color: 0xd8a83c, roughness: 0.3, metalness: 0.9 }));
      hub.position.set(1.3, 1.65, 0.22); hub.castShadow = false;
      pivot.add(slab); pivot.add(lamp); pivot.add(hub);
      this.group.add(pivot);
      const ring = inst.add('ring', { x: d.x, y: 0.06, z: d.z - 0.8, scale: 2.4, color: 0xffd23f, owner: this.group });
      this.doors.push({ x: d.x, z: d.z, pivot, slab, slabGeo, lightMat, ring, open: false, openT: 0 });
    }
  }

  private buildGuards() {
    // Local guard peds (R9): four patrollers on the sidewalk. They are ambience
    // and alarm flavour only - checks happen on flips, never per frame.
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.11)); } catch { /* look optional */ }
      const path = GUARD_PATHS[i];
      m.object.position.set(path[0].x, 0, path[0].z);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ model: m, x: path[0].x, z: path[0].z, yaw: 0, path, wp: 1 });
    }
  }

  private buildCoin() {
    this.coinGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.09, 24);
    this.coinMat = mats.uniqueBasic({ color: 0xffd23f });
    this.coin = new THREE.Mesh(this.coinGeo, this.coinMat);
    this.coin.visible = false; this.coin.castShadow = false; this.coin.userData.noBatch = true;
    this.coin.userData.hero = true;
    this.group.add(this.coin);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }
  private near(x: number, z: number, r: number): boolean { const p = this.game.player.position; return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r; }
  private addHeat(h: number) { try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat optional */ } }
  private playSfx(name: string) { try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ } }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  async start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('VAULT SHUT', `The vault flips ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Guard', text: 'Four vault doors. Flip the coin - heads opens a door, tails rings the alarm.' },
        { who: 'player', text: 'How much?', choice: [{ label: `Flip for ${PAY.job} dollars a door`, value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]).catch(() => undefined);
      if (this.disposed || this.active || pick === 'no') return;
    }
    this.active = true; this.timeLeft = RUN_S; this.idx = 0; this.opened = 0; this.alarmT = 0; this.flipT = 0;
    for (const d of this.doors) { d.open = false; d.openT = 0; d.pivot.rotation.y = 0; d.ring.setColor(0xffd23f); d.ring.setVisible(true); d.lightMat.color.setHex(0xffd23f); }
    if (this.coin) this.coin.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'coin-flip-vault', text: 'Coin Flip Vault: flip 4 doors, run on tails' });
    this.game.hud.toast('COIN FLIP VAULT', `Heads pays ${PAY.job} dollars - all 4 pays ${PAY.heist} dollars`);
    this.playSfx('bong_001.ogg');
  }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private flip() {
    if (!this.active || this.flipT > 0 || this.alarmT > 0 || this.idx >= this.doors.length) return;
    const door = this.doors[this.idx];
    if (!door || !this.near(door.x, door.z, 5)) return;
    this.flipHeads = Math.random() < 0.5;
    this.flipT = FLIP_S;
    if (this.coin) { this.coin.visible = true; this.coin.position.set(door.x, 3.2, door.z - 0.6); }
    this.playSfx('select_001.ogg');
  }

  private resolveFlip() {
    const door = this.doors[this.idx];
    if (!door) return;
    if (this.flipHeads) {
      door.open = true; door.openT = 1; door.ring.setColor(0x3cdc5a); door.lightMat.color.setHex(0x3cdc5a);
      this.opened++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'coin flip vault door' });
      this.game.hud.toast('HEADS - DOOR OPEN', `+${PAY.job} dollars - ${this.opened}/4 doors`);
      this.playSfx('confirmation_001.ogg');
      this.idx++;
      if (this.idx >= this.doors.length) { this.game.bus.emit('cash', { amount: PAY.heist, reason: 'coin flip vault - all four doors' }); this.end(true, ''); }
    } else {
      this.alarmT = ALARM_S;
      this.timeLeft = Math.max(0, this.timeLeft - ALARM_S);
      this.addHeat(ALARM_HEAT);
      door.ring.setColor(0xff4444); door.lightMat.color.setHex(0xff4444);
      this.game.hud.toast('TAILS - ALARM!', `${ALARM_S} seconds off the clock, +${ALARM_HEAT} heat - run or wait it out`);
      this.playSfx('error_001.ogg');
      this.game.bus.emit('crime', { kind: 'vault-alarm', heat: ALARM_HEAT, position: this.game.player.position.clone() });
      if (this.timeLeft <= 0) this.end(false, 'The alarm beat you');
    }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false; this.flipT = 0; this.alarmT = 0;
    if (this.coin) this.coin.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'coin-flip-vault' });
    if (win) this.game.hud.toast('VAULT CLEARED', `All 4 heads - +${PAY.heist} dollars on top of the doors`);
    else if (reason) this.game.hud.toast('VAULT RUN OVER', reason);
  }

  private stepGuards(d: number) {
    const speed = this.alarmT > 0 ? 3.2 : 1.7;
    for (const g of this.guards) {
      const t = g.path[g.wp];
      const dx = t.x - g.x, dz = t.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.6) { g.wp = (g.wp + 1) % g.path.length; continue; }
      const want = Math.atan2(dx, dz);
      g.yaw += wrapAngle(want - g.yaw) * Math.min(1, d * 4);
      g.x += Math.sin(g.yaw) * speed * d; g.z += Math.cos(g.yaw) * speed * d;
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      try { g.model.locomote(speed); } catch { /* clip optional */ }
      g.model.update(d);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.pedsProbed) {
      this.pedsProbed = true;
      const peds = (this.game as any).pedestrians?.peds;
      this.pedsPresent = Array.isArray(peds) && peds.length > 0;
    }
    this.stepGuards(d);
    for (const door of this.doors) {
      if (door.open && door.openT > 0) {
        door.openT = Math.max(0, door.openT - d * 1.6);
        door.pivot.rotation.y = -Math.sin((1 - door.openT) * Math.PI * 0.5) * 1.9;
      }
    }
    if (this.flipT > 0) {
      this.flipT -= d;
      if (this.coin) { this.coin.rotation.x += d * 14; this.coin.rotation.z = Math.sin((FLIP_S - this.flipT) * 9) * 0.4; this.coin.position.y = 3.2 + Math.sin((FLIP_S - this.flipT) * 6) * 0.35; }
      if (this.flipT <= 0) { if (this.coin) this.coin.visible = false; this.resolveFlip(); }
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      if (this.alarmT > 0) {
        this.alarmT -= d;
        if (!this.near(CX, CZ, ESCAPE_R)) { this.alarmT = 0; this.game.hud.toast('ALARM BEHIND YOU', 'You put distance between you and the vault'); }
        else if (this.alarmT <= 0) { this.doors[this.idx]?.ring.setColor(0xffd23f); this.doors[this.idx]?.lightMat.color.setHex(0xffd23f); this.game.hud.toast('ALARM QUIET', 'Flip again when you are ready'); }
      }
      const next = this.doors[this.idx];
      if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
      this.setHud(this.alarmT > 0 ? `ALARM ${Math.ceil(this.alarmT)}s - ${this.opened}/4 doors - ${Math.ceil(this.timeLeft)}s left - RUN` : this.flipT > 0 ? `FLIPPING... ${this.opened}/4 doors - ${Math.ceil(this.timeLeft)}s` : `VAULT ${this.opened}/4 doors - ${Math.ceil(this.timeLeft)}s - flip the blipped door`);
    } else {
      this.setHud(onFoot && this.near(CX, CZ - 1, 10) ? (this.isOpen() ? 'Coin Flip Vault - flip a door' : `Vault opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    }
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(CX, CZ - 1, 6)) inter.offer({ id: 'coinflip-start', x: CX, y: 1, z: CZ - 1, r: 6, priority: 4, label: this.isOpen() ? `Start coin flip vault - 4 doors, ${PAY.heist} dollars for all` : `Vault opens ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.start() });
      return;
    }
    const door = this.doors[this.idx];
    if (door && this.alarmT <= 0 && this.flipT <= 0 && this.near(door.x, door.z, 5)) {
      inter.offer({ id: 'coinflip-flip', x: door.x, y: 1, z: door.z, r: 5, priority: 6, label: `Flip coin - door ${this.idx + 1} of 4 (heads +${PAY.job} dollars, tails alarm)`, act: () => this.flip() });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, opened: this.opened, idx: this.idx, timeLeft: Math.ceil(this.timeLeft), alarmT: Math.ceil(this.alarmT), flipping: this.flipT > 0, open: this.isOpen(), doors: this.doors.length, guards: this.guards.length, pedsPresent: this.pedsPresent };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.flipT = 0; this.alarmT = 0;
    for (const d of this.doors) { d.ring.remove(); d.lightMat.dispose(); d.slabGeo.dispose(); }
    this.doors.length = 0;
    this.guards.length = 0;
    this.startRing?.remove();
    if (this.coinMat) this.coinMat.dispose();
    if (this.coinGeo) this.coinGeo.dispose();
    if (this.wallGeo) this.wallGeo.dispose();
    this.game.gfx.scene.remove(this.group);
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).coinFlipVault;
  }
}
