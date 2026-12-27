import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -424, CZ = -316; // gate on the pavement 12 m from street z = -328
const NEAR = 300;
const RUN_SECS = 180;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface SealDef { x: number; z: number; name: string; taken: boolean; ring: InstHandle; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class DockgateMoonHeist implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private live = new THREE.Group(); // gate kit, door, container, lookout: only while a run is live
  private restRing: InstHandle | null = null;
  private seals: SealDef[] = [];
  private sealBatch!: InstBatch;
  private doorPivot = new THREE.Group();
  private doorTarget = 0.35;
  private doorNow = 0.35;
  private sealMat = mats.unique({ color: 0x111418, roughness: 0.4, metalness: 0.6, emissive: 0x2fd8ff, emissiveIntensity: 1.2 });
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private mode: '' | 'cut' | 'climb' = '';
  private lastMode: '' | 'cut' | 'climb' = '';
  private runT = 0;
  private sealAcc = 0;
  private nearSeal = -1;
  private completions = 0;
  private starting = false;
  private geos: THREE.BufferGeometry[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private lookout: CharacterModel | null = null;
  private lookX = -430;
  private lookZ = -312;
  private lookDir = 1;

  constructor(private game: Game) {
    (game as any).dockgateMoonHeist = this;
    this.group.name = 'dockgate-moon-heist';
    this.live.name = 'dockgate-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.loadMode();
    this.build();
    this.buildSeals();
    this.spawnLookout();
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private loadMode() {
    try { const s = localStorage.getItem('havocbay-dockgate-mode'); if (s === 'cut' || s === 'climb') this.lastMode = s; } catch { /* first run */ }
    if (this.lastMode === 'cut') this.doorTarget = 0; else if (this.lastMode === 'climb') this.doorTarget = -1.9;
  }

  private build() {
    // One merged gate kit: wall segments either side of a 3 m gap, posts, rails, seal plate.
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      tint(geo, hex); geo.translate(x, y, z); parts.push(geo);
    };
    add(new THREE.BoxGeometry(6.5, 3.2, 0.5), 0x6b5a44, CX - 4.75, 1.6, CZ);
    add(new THREE.BoxGeometry(6.5, 3.2, 0.5), 0x6b5a44, CX + 4.75, 1.6, CZ);
    add(new THREE.BoxGeometry(0.6, 3.6, 0.7), 0x3f4a52, CX - 1.65, 1.8, CZ);
    add(new THREE.BoxGeometry(0.6, 3.6, 0.7), 0x3f4a52, CX + 1.65, 1.8, CZ);
    add(new THREE.BoxGeometry(15, 0.35, 0.6), 0x2f7f8a, CX, 3.35, CZ);
    add(new THREE.BoxGeometry(15, 0.22, 0.55), 0x8a6a3a, CX, 0.11, CZ);
    add(new THREE.BoxGeometry(0.4, 0.4, 0.4), 0xffc833, CX - 1.65, 2.6, CZ + 0.45);
    add(new THREE.BoxGeometry(0.4, 0.4, 0.4), 0xffc833, CX + 1.65, 2.6, CZ + 0.45);
    add(new THREE.BoxGeometry(1.2, 0.3, 0.15), 0x22333a, CX, 2.9, CZ + 0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'dockgate-kit'; kit.userData.noBatch = true;
      this.live.add(kit);
    }
    // Gate door on a hinge, at the west post.
    const doorGeo = new THREE.BoxGeometry(3, 2.7, 0.12);
    this.geos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x2f7f8a, roughness: 0.6, metalness: 0.5 }));
    door.position.set(1.5, 1.35, 0); door.castShadow = false; door.userData.noBatch = true;
    this.doorPivot.position.set(CX - 1.65, 0, CZ);
    this.doorPivot.add(door);
    this.doorPivot.rotation.y = this.doorTarget;
    this.live.add(this.doorPivot);
    // Seal plate on the door (its own emissive material, remembers the last choice).
    const plateGeo = new THREE.BoxGeometry(0.5, 0.5, 0.08);
    this.geos.push(plateGeo);
    const plate = new THREE.Mesh(plateGeo, this.sealMat);
    plate.position.set(1.5, 1.9, 0.12); plate.castShadow = false; plate.userData.noBatch = true;
    this.doorPivot.add(plate);
    // Weathered container behind the gate, in the yard.
    const cp: THREE.BufferGeometry[] = [];
    const cadd = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      tint(g, hex); if (ry) g.rotateY(ry); g.translate(x, y, z); cp.push(g);
    };
    cadd(new THREE.BoxGeometry(6, 2.6, 2.4), 0x2e6b6e, CX, 1.35, CZ + 8);
    cadd(new THREE.BoxGeometry(6.2, 0.25, 2.6), 0x6b5a44, CX, 2.75, CZ + 8);
    cadd(new THREE.BoxGeometry(6.2, 0.2, 2.6), 0x4a3d2e, CX, 0.1, CZ + 8);
    cadd(new THREE.BoxGeometry(0.15, 1.4, 1.8), 0x1d3f42, CX - 3.05, 1.35, CZ + 8);
    cadd(new THREE.BoxGeometry(0.15, 1.4, 1.8), 0x1d3f42, CX + 3.05, 1.35, CZ + 8);
    const cgeo = mergeGeometries(cp, false);
    cp.forEach((g) => g.dispose());
    if (cgeo) {
      this.geos.push(cgeo);
      const cont = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.3 }));
      cont.castShadow = false; cont.receiveShadow = true; cont.matrixAutoUpdate = false; cont.updateMatrix();
      cont.name = 'dockgate-container'; cont.userData.noBatch = true;
      this.live.add(cont);
    }
    // At rest: only the MOON sign. Lamp, floodlight and crates are live-only dressing.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1, text: 'MOON', color: 0x2fd8ff });
    props.add(this.live, 'lamp', { x: CX + 1, z: CZ - 2 });
    props.add(this.live, 'floodlight', { x: CX - 7, z: CZ + 6, rotY: 0.5 });
    props.add(this.live, 'crates', { x: CX - 1, z: CZ + 5, rotY: -0.3 });
  }

  private buildSeals() {
    const defs: Array<[number, number, string]> = [
      [CX - 4, CZ + 6, 'Harbour Seal'], [CX + 4, CZ + 6, 'Rust Seal'], [CX, CZ + 10, 'Moon Seal'],
      [CX - 6, CZ + 4, 'Tide Seal'], [CX + 6, CZ + 4, 'Sodium Seal'], [CX, CZ - 4, 'Gate Seal'],
    ];
    this.sealBatch = inst.batch('orb', defs.length, { owner: this.live, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    for (let i = 0; i < defs.length; i++) {
      const [x, z, name] = defs[i];
      _m.makeTranslation(x, 1.1, z);
      this.sealBatch.setMatrixAt(i, _m);
      this.sealBatch.setColorAt(i, _c.setHex(0x2fd8ff));
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 1.8, color: 0x2fd8ff, owner: this.live, visible: false });
      this.seals.push({ x, z, name, taken: false, ring });
    }
    this.sealBatch.instanceMatrix.needsUpdate = true;
    if (this.sealBatch.instanceColor) this.sealBatch.instanceColor.needsUpdate = true;
    this.sealBatch.visible = false;
  }

  private spawnLookout() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(this.lookX, 0, this.lookZ);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.live.add(m.object);
    this.lookout = m;
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 14, 0.9, CZ - 5.5), Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }

  private async planHeist() {
    if (this.active || this.starting || this.disposed) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car to plan the heist'); return; }
    this.starting = true;
    let pick: string | undefined;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        pick = await dlg.play([
          { who: 'Marisol', text: 'Six moon seals behind the dockgate. Cut the seal and the gate locks behind you - fast, but hot. Climb the wall and stay clean - slow.' },
          { who: 'player', text: 'Pick once and live with it.', choice: [{ label: `Cut the seal - fast, +25 heat`, value: 'cut' }, { label: 'Climb the wall - slow, clean', value: 'climb' }, { label: 'Not tonight', value: 'no' }] },
        ]);
      } catch { /* dialogue unavailable: fall through to a clean climb */ }
    }
    this.starting = false;
    if (this.disposed) return;
    if (pick === 'no') return;
    const mode: 'cut' | 'climb' = pick === 'cut' ? 'cut' : 'climb';
    if (!charge(this.game, PAY.petty, 'dockgate heist entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.begin(mode);
  }

  // On-air test / shortcut: no-argument start runs a clean climb.
  start() { if (!this.active && !this.disposed) this.begin('climb'); }

  private begin(mode: 'cut' | 'climb') {
    if (this.active || this.disposed) return;
    this.active = true; this.mode = mode; this.runT = RUN_SECS; this.sealAcc = 0; this.nearSeal = -1;
    this.live.visible = true; this.sealBatch.visible = true; this.spawnCar();
    if (this.restRing) this.restRing.setVisible(false);
    this.lastMode = mode;
    try { localStorage.setItem('havocbay-dockgate-mode', mode); } catch { /* private mode */ }
    for (const s of this.seals) { s.taken = false; s.ring.setVisible(true); }
    this.refreshSealBatch();
    // The choice stays for the rest of the run: cut locks the gate shut, climb swings it open.
    this.doorTarget = mode === 'cut' ? 0 : -1.9;
    this.sealMat.emissive.setHex(mode === 'cut' ? 0xff4433 : 0x2fd8ff);
    if (mode === 'cut') {
      this.game.wanted.addHeat(25);
      this.game.bus.emit('crime', { kind: 'dockgate-seal-cut', heat: 25, position: this.game.player.position.clone() });
      this.game.hud.toast('SEAL CUT', 'Gate locking behind you - fast, but hot');
      this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', CX, CZ);
    } else {
      this.game.hud.toast('OVER THE WALL', 'Clean entry - seals are slow to crack');
      this.sound('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', CX, CZ);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'dockgate-moon-heist', text: mode === 'cut' ? 'Cut in: take 6 moon seals before the gate locks' : 'Climb in: take 6 moon seals cleanly' });
  }

  private refreshSealBatch() {
    for (let i = 0; i < this.seals.length; i++) {
      const s = this.seals[i];
      _m.makeTranslation(s.x, s.taken ? 0.35 : 1.1, s.z);
      this.sealBatch.setMatrixAt(i, _m);
      this.sealBatch.setColorAt(i, _c.setHex(s.taken ? 0xffc833 : 0x2fd8ff));
    }
    this.sealBatch.instanceMatrix.needsUpdate = true;
    if (this.sealBatch.instanceColor) this.sealBatch.instanceColor.needsUpdate = true;
  }

  private takeSeal(i: number) {
    if (!this.active) return;
    const s = this.seals[i];
    if (!s) return;
    if (s.taken) { // taking a seal twice costs 10 seconds
      this.runT = Math.max(0, this.runT - 10);
      this.game.hud.toast('SEAL ALREADY TAKEN', '-10 seconds - find another one');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', s.x, s.z);
      return;
    }
    s.taken = true; s.ring.setVisible(false);
    this.refreshSealBatch();
    const got = this.seals.filter((v) => v.taken).length;
    this.game.hud.toast(`SEAL ${got}/6`, `${s.name} lifted`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', s.x, s.z);
    if (got >= this.seals.length) this.end(true);
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false; this.sealBatch.visible = false; this.removeCar();
    for (const s of this.seals) s.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'dockgate-moon-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'dockgate moon heist' });
      this.game.hud.toast('MOON HEIST BANKED', `All 6 seals: +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dockgate-moon-heist' });
      this.game.hud.toast('HEIST FAILED', 'The dockgate kept its seals');
    }
  }

  stop() { if (this.active) this.end(false); }

  busy(): boolean { return this.active; }

  debug() {
    const got = this.seals.filter((s) => s.taken).length;
    return { active: this.active, visible: this.group.visible, mode: this.mode, lastMode: this.lastMode, seals: got, timeLeft: Math.max(0, Math.round(this.runT)), completions: this.completions, gate: CX + ',' + CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const s of this.seals) s.ring.remove();
    this.restRing?.remove(); this.restRing = null;
    this.sealBatch.dispose();
    this.sealMat.dispose();
    this.removeCar();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).dockgateMoonHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); if (this.restRing) this.restRing.setVisible(false); return; }
    if (this.restRing) this.restRing.setVisible(!this.active);
    const d = Math.min(dt, 0.05);
    // Gate door and lookout only move while a run is live.
    if (this.active && Math.abs(this.doorTarget - this.doorNow) > 0.01) {
      this.doorNow += Math.sign(this.doorTarget - this.doorNow) * Math.min(1, d * 2.2);
      this.doorPivot.rotation.y = this.doorNow;
    }
    if (this.active && this.lookout) {
      const dir = this.lookDir;
      const nx = this.lookX + dir * 1.6 * d;
      if (nx > -418.5 || nx < -430.5) this.lookDir = -dir;
      else { this.lookX = nx; this.lookout.locomote(1.6); }
      this.lookout.object.position.set(this.lookX, 0, this.lookZ);
      this.lookout.object.rotation.y = this.lookDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.lookout.update(d);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      if (onFoot && interact?.offer && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        interact.offer({ id: 'dockgate-plan', x: CX, y: 1, z: CZ, r: 7, priority: 5, label: `Plan the Dockgate Moon Heist - ${PAY.petty} dollars, 6 seals, 3 minutes`, act: () => void this.planHeist() });
      }
      this.setHud('');
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    // Seal proximity check 10 Hz only while live; offers then go out every frame.
    this.sealAcc += d;
    if (this.sealAcc >= 0.1) {
      this.sealAcc -= 0.1;
      this.nearSeal = -1;
      for (let i = 0; i < this.seals.length; i++) {
        const s = this.seals[i];
        if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 16) { this.nearSeal = i; break; }
      }
    }
    if (onFoot && interact?.offer && this.nearSeal >= 0) {
      const s = this.seals[this.nearSeal];
      const climb = this.mode === 'climb';
      interact.offer({
        id: `dockgate-seal-${this.nearSeal}`, x: s.x, y: 1.1, z: s.z, r: 4, priority: 7,
        ...(climb ? { hold: 2 } : {}),
        label: s.taken ? `Seal already taken - -10 seconds` : climb ? `Crack ${s.name} - slow climb entry` : `Lift ${s.name} - fast cut entry`,
        act: () => this.takeSeal(this.nearSeal),
      });
    }
    const got = this.seals.filter((s) => s.taken).length;
    const next = this.seals.find((s) => !s.taken);
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
    const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
    this.setHud(`DOCKGATE ${got}/6 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.mode === 'cut' ? 'CUT: gate locked' : 'CLIMB: clean'}`);
  }
}
