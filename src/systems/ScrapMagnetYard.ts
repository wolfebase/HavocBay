import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Scrap Magnet Yard: one magnet crane pulls everything. Switch it on and scrap
// piles slide toward the crane - drag one across a pile ring to bank it - but
// the pull grabs the player too, so step out before it drags you in.
const CX = 1116, CZ = -182, GY = 7.4;
const NEAR = 300;
const RUN_TIME = 240;
const PULL_R = 18; // magnet reaches this far from the crane head
const PULL_PLAYER_R = 12; // player only feels the pull inside this
const PILE_START: readonly (readonly [number, number])[] = [
  [CX - 14, CZ + 6], [CX + 12, CZ - 8], [CX - 9, CZ - 13],
  [CX + 14, CZ + 9], [CX - 17, CZ - 3], [CX + 6, CZ + 16],
];
// Rings sit on the lines from their piles toward the crane, so a pulled pile crosses one.
const RINGS: readonly (readonly [number, number])[] = [
  [CX - 6, CZ + 2.5], [CX + 5.4, CZ - 3.6], [CX - 4.5, CZ - 6.4], [CX + 6.3, CZ + 4.2],
];
const PILE_COLS = [0x8a6a40, 0x6b7f8a, 0x9a4a33, 0x5f6e46, 0xb08d4f, 0x7a6a8a];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

// Merge only after every part shares exactly position/normal/uv (non-indexed):
// a part missing normal/uv, or carrying an extra attribute, makes
// mergeGeometries() fail at that index and lose the whole merged mesh.
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const normed = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of normed) {
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  }
  const merged = mergeGeometries(normed, false);
  normed.forEach((g) => g.dispose());
  parts.forEach((g) => { if (!normed.includes(g)) g.dispose(); });
  return merged;
}

interface Pile { x: number; z: number; rot: number; banked: boolean; moved: boolean }

export class ScrapMagnetYard implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private head = new THREE.Group();
  private headMat = mats.unique({ color: 0xff8a2a, roughness: 0.4, metalness: 0.5, emissive: 0xff4400, emissiveIntensity: 0.15 });
  private piles!: InstBatch;
  private rings!: InstBatch;
  private field: ReturnType<typeof inst.add> | null = null;
  private pilesState: Pile[] = [];
  private ringFilled: boolean[] = [false, false, false, false];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 8 };
  private running = false;
  private timeLeft = 0;
  private magnetOn = false;
  private banked = 0;
  private pulled = false;
  private phase = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).scrapMagnetYard = this;
    this.group.name = 'scrap-magnet-yard';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'scrap-magnet', name: 'SCRAP MAGNET', glyph: 'M', bg: '#c26a2a',
      rows: () => [{ t: 'Scrap Magnet Yard', s: this.running ? `${this.banked}/4 piles - ${Math.ceil(this.timeLeft)}s` : 'Open 09:00-18:00', c: '#ffd23f' },
        { t: 'Start a run', s: `${PAY.petty} dollars entry`, act: () => this.start() }],
    });
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, y: GY, z: CZ - 14, text: 'SCRAP MAGNET', color: 0xff8a2a });
    props.add(this.group, 'stall', { x: CX - 16, y: GY, z: CZ + 12, rotY: 0.4, text: 'SCRAP YARD', color: 0xc26a2a });
    props.add(this.group, 'crates', { x: CX + 17, y: GY, z: CZ + 13, rotY: -0.3 });
    props.add(this.group, 'crates', { x: CX - 17, y: GY, z: CZ - 11, rotY: 0.6 });
    props.add(this.group, 'lamp', { x: CX - 12, y: GY, z: CZ - 13 });
    props.add(this.group, 'lamp', { x: CX + 13, y: GY, z: CZ + 14 });

    // Crane: four legs, tower, jib arm, counterweight, cable - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const leg = (x: number, z: number) => { const g = new THREE.BoxGeometry(0.7, 6, 0.7).toNonIndexed(); g.translate(x, GY + 3, z); parts.push(g); };
    leg(CX - 2.4, CZ - 2.4); leg(CX + 2.4, CZ - 2.4); leg(CX - 2.4, CZ + 2.4); leg(CX + 2.4, CZ + 2.4);
    const cross1 = new THREE.BoxGeometry(5.4, 0.6, 0.6).toNonIndexed(); cross1.translate(CX, GY + 5.4, CZ - 2.4); parts.push(cross1);
    const cross2 = new THREE.BoxGeometry(5.4, 0.6, 0.6).toNonIndexed(); cross2.translate(CX, GY + 5.4, CZ + 2.4); parts.push(cross2);
    const tower = new THREE.BoxGeometry(1.4, 4.2, 1.4).toNonIndexed(); tower.translate(CX, GY + 8, CZ); parts.push(tower);
    const jib = new THREE.BoxGeometry(13, 0.8, 0.8).toNonIndexed(); jib.translate(CX + 3.5, GY + 10.2, CZ); parts.push(jib);
    const brace = new THREE.BoxGeometry(0.3, 3.4, 0.3).toNonIndexed(); brace.rotateZ(0.6); brace.translate(CX + 2, GY + 11.4, CZ); parts.push(brace);
    const weight = new THREE.BoxGeometry(2.4, 2, 1.2).toNonIndexed(); weight.translate(CX - 4.2, GY + 9.4, CZ); parts.push(weight);
    const cab = new THREE.BoxGeometry(1.8, 1.6, 1.6).toNonIndexed(); cab.translate(CX + 1.6, GY + 9.6, CZ); parts.push(cab);
    const cable = new THREE.CylinderGeometry(0.06, 0.06, 4.4, 6).toNonIndexed(); cable.translate(CX + 5.5, GY + 8, CZ); parts.push(cable);
    const merged = mergeParts(parts);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xd8822a, roughness: 0.55, metalness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Magnet head hangs from the jib end, with a glowing underside disc.
    const headParts: THREE.BufferGeometry[] = [];
    const body = new THREE.CylinderGeometry(0.9, 1.1, 1.6, 12).toNonIndexed(); headParts.push(body);
    const ring = new THREE.TorusGeometry(1.05, 0.18, 8, 20).toNonIndexed().rotateX(Math.PI / 2).translate(0, -0.8, 0); headParts.push(ring);
    const hgeo = mergeParts(headParts);
    if (hgeo) {
      const hm = new THREE.Mesh(hgeo, this.headMat);
      hm.castShadow = false; hm.matrixAutoUpdate = false; hm.updateMatrix();
      this.head.add(hm);
    }
    this.head.position.set(CX + 5.5, GY + 5.4, CZ);
    this.group.add(this.head);

    // Six scrap piles: one inst batch of boxes with rusty tones and odd rotations.
    this.pilesState = PILE_START.map(([x, z], i) => ({ x, z, rot: (i % 3 - 1) * 0.45, banked: false, moved: true }));
    this.piles = inst.batch('box', PILE_START.length, { owner: this.group });
    this.refreshPiles(true);
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    this.refreshRings();
    this.field = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: PULL_R, color: 0xff6a2a, owner: this.group, visible: false });
  }

  private refreshPiles(force = false) {
    for (let i = 0; i < this.pilesState.length; i++) {
      const p = this.pilesState[i];
      if (!p.moved && !force) continue;
      _q.setFromAxisAngle(_up, p.rot);
      if (p.banked) _m.compose(_p.set(p.x, GY - 1, p.z), _q, _s.set(0.01, 0.01, 0.01));
      else _m.compose(_p.set(p.x, GY + 0.45, p.z), _q, _s.set(2.2, 0.9, 1.7));
      this.piles.setMatrixAt(i, _m);
      _c.setHex(PILE_COLS[i % PILE_COLS.length]);
      this.piles.setColorAt(i, _c);
      p.moved = false;
    }
  }

  private refreshRings() {
    for (let i = 0; i < RINGS.length; i++) {
      _m.makeTranslation(RINGS[i][0], GY + 0.06, RINGS[i][1]);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(this.ringFilled[i] ? 0x3cdc5a : 0xff8a2a);
      this.rings.setColorAt(i, _c);
    }
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('SCRAP YARD CLOSED', 'Open 09:00 to 18:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'scrap magnet entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.magnetOn = false;
    this.banked = 0; this.pulled = false;
    this.ringFilled = [false, false, false, false];
    this.pilesState = PILE_START.map(([x, z], i) => ({ x, z, rot: (i % 3 - 1) * 0.45, banked: false, moved: true }));
    this.refreshPiles(true); this.refreshRings();
    this.field?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'scrap-magnet-yard', text: 'Pull scrap into the rings - step out of the pull' });
    this.game.hud.toast('MAGNET READY', 'Switch the magnet on, drag scrap to a ring');
    this.setHud(`SCRAP 0/4 - ${Math.ceil(this.timeLeft)}s - magnet off`);
  }

  stop(finished: boolean) {
    if (!this.running) return;
    this.running = false; this.magnetOn = false;
    this.field?.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'abandon', id: 'scrap-magnet-yard' });
  }

  busy() { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: this.game.player.position });
  }

  private toggleMagnet() {
    if (!this.running) return;
    this.magnetOn = !this.magnetOn;
    this.field?.setVisible(this.magnetOn);
    if (this.magnetOn) {
      this.game.hud.toast('MAGNET ON', 'Scrap is pulling - watch your feet');
      this.sound('/assets/audio/kenney-interface-sounds/confirm_001.ogg', 0.55);
    } else {
      this.game.hud.toast('MAGNET OFF', 'Safe to walk');
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.5);
    }
  }

  private selfPull() {
    if (this.pulled) return;
    this.pulled = true;
    this.magnetOn = false;
    this.field?.setVisible(false);
    const taken = takeUpTo(this.game, PAY.petty, 'dragged into the magnet');
    this.game.player.velocity.x = 0; this.game.player.velocity.z = 0;
    this.game.hud.toast('DRAGGED IN!', taken > 0 ? `-${taken} dollars - step out sooner` : 'Magnet off - step out sooner');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
  }

  private bankPile(pile: Pile, ringIdx: number) {
    pile.banked = true; pile.moved = true;
    this.ringFilled[ringIdx] = true;
    this.banked++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'scrap pile banked' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    this.refreshRings();
    if (this.banked >= 4) {
      if (!this.pulled) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean scrap run' });
        this.game.hud.toast('CLEAN YARD', `All 4 piles - bonus ${PAY.score} dollars`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'scrap yard complete' });
        this.game.hud.toast('ALL 4 PILES', `+${PAY.job} dollars`);
      }
      this.stop(true);
      return;
    }
    this.game.hud.toast(`PILE ${this.banked}/4`, `+${PAY.petty} dollars - keep the magnet moving`);
  }

  fixedUpdate(dt: number) {
    if (!this.running || !this.magnetOn || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    const dx = CX - p.x, dz = CZ - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > PULL_PLAYER_R * PULL_PLAYER_R || d2 < 0.01) return;
    const d = Math.sqrt(d2);
    const strength = 1 - d / PULL_PLAYER_R; // strongest at the crane
    const pv = this.game.player.velocity;
    pv.x += (dx / d) * 55 * strength * dt;
    pv.z += (dz / d) * 55 * strength * dt;
    if (d < 3.2) this.selfPull();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.phase += d;
    const p = this.game.player.position;

    // Magnet head sways gently; its glow warns while the pull is live.
    this.head.position.set(CX + 5.5 + Math.sin(this.phase * 0.8) * 0.4, GY + 5.4 + Math.sin(this.phase * 2) * 0.15, CZ + Math.sin(this.phase * 0.6) * 0.4);
    this.headMat.emissiveIntensity = this.magnetOn ? 1.4 + Math.sin(this.phase * 9) * 0.5 : 0.15 + Math.sin(this.phase * 2) * 0.05;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Banked ${this.banked} piles`); this.stop(false); }
      else {
        if (this.magnetOn) {
          // Piles slide toward the crane head, faster the closer they get.
          for (const pile of this.pilesState) {
            if (pile.banked) continue;
            const pdx = CX - pile.x, pdz = CZ - pile.z;
            const dist = Math.hypot(pdx, pdz);
            if (dist > PULL_R || dist < 1.6) continue;
            const speed = 2.2 + (1 - dist / PULL_R) * 4.2;
            pile.x += (pdx / dist) * speed * d;
            pile.z += (pdz / dist) * speed * d;
            pile.moved = true;
            // Crossing a ring banks the pile - that is the whole trick.
            for (let r = 0; r < RINGS.length; r++) {
              if (this.ringFilled[r]) continue;
              const rx = pile.x - RINGS[r][0], rz = pile.z - RINGS[r][1];
              if (rx * rx + rz * rz < 3.0 * 3.0) { this.bankPile(pile, r); break; }
            }
          }
          this.refreshPiles();
        }
        if (!this.game.player.vehicle && !this.game.dead) {
          (this.game as any).interact?.offer({ id: 'scrap-magnet-toggle', x: p.x, y: 1, z: p.z, r: 9, priority: 6, label: this.magnetOn ? 'Switch magnet off' : 'Switch magnet on', act: () => this.toggleMagnet() });
        }
        this.setHud(`SCRAP ${this.banked}/4 - ${Math.ceil(this.timeLeft)}s - magnet ${this.magnetOn ? 'ON - step out!' : 'off'}`);
      }
    } else {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        if (this.isOpen()) (this.game as any).interact?.offer({ id: 'scrap-magnet-yard', x: CX, y: GY + 1, z: CZ, r: 6, priority: 3, label: `Work the magnet - ${PAY.petty} dollars entry`, act: () => this.start() });
        else this.setHud('Scrap yard opens 09:00');
      } else this.setHud('');
      if (this.isOpen()) this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, banked: this.banked, magnetOn: this.magnetOn, pulled: this.pulled, open: this.isOpen(), timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.magnetOn = false;
    this.game.gfx.scene.remove(this.group);
    // Dispose own geometry only: PropKit geometries are shared, so skip prop children.
    for (const o of this.group.children) {
      if (o.userData.prop) continue;
      o.traverse((n) => { const m = n as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    }
    this.headMat.dispose();
    this.piles?.dispose();
    this.rings?.dispose();
    this.field?.remove();
    this.hud?.remove();
    delete (this.game as any).scrapMagnetYard;
  }
}
