/**
 * S1931 - Shakedown Sit-In. Sit in a shop doorway at (-235, 110), 11 m off the
 * x=-246 road centre and 28 m off the z=82 road. The crowd grows hands-free, one sitter per minute, and
 * the shop owes more each minute - but police clear orders arrive. Fold early
 * for PAY.job, obey a clear order under 1 minute for nothing plus a 10 s
 * lockout, or hold the door for 3 minutes: PAY.big and the street stays
 * closed for the rest of the day (lasting choice, G8/G3).
 * game.pedestrians / game.wanted / game.player are all probed with ?. and
 * local CharacterModel sitters are the guarantee, so it works on phones.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -235, CZ = 110;                // shop door (anchor / fallback), on the sidewalk
const DX = CX, DZ = CZ;                   // shop door, 11 m off the x=-246 road, 28 m off the z=82 road
const OPEN_H = 11, CLOSE_H = 19, HOLD_S = 180, MAX_CROWD = 12, NEAR = 300;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Sitter { m: CharacterModel; x: number; z: number; yaw: number; shown: boolean }

export class ShakedownSitIn implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private sitters: Sitter[] = [];
  private rings!: InstBatch;
  private blip: Blip = { x: DX, z: DZ, color: '#ff5a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private closed = false;
  private closedAt = -1e9;
  private hold = 0;          // seconds actually held at the door
  private crowd = 0;         // sitters shown
  private owed = 0;
  private nextGrow = 0;      // elapsed at which the crowd grows
  private clearAt = 0;       // elapsed when the next clear order arrives
  private clearLeft = 0;     // seconds the current order stays open (0 = none)
  private lockout = 0;       // seconds before a new sit-in can start
  private acc = 0;           // 1 Hz accumulator
  private prevH = -1;
  private cityNear = 0;
  private closure = new THREE.Group();
  private doorMat = mats.unique({ color: 0x7a2c1e, roughness: 0.7, emissive: 0xff4400, emissiveIntensity: 0.15 });

  constructor(private game: Game) {
    (game as any).shakedownSitIn = this;
    void (game as any).pedestrians?.peds; void (game as any).wanted?.level; void game.player?.position; // verified first
    this.group.name = 'shakedown-sitin';
    this.closure.name = 'shakedown-closure';
    this.closure.visible = false;
    this.group.add(this.closure);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', MAX_CROWD, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.rings.visible = false;
    for (let i = 0; i < MAX_CROWD; i++) this.layoutRing(i, false);
    this.makeSitters();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'sit-in', name: 'SIT-IN', glyph: 'S', bg: '#b03a1e',
      rows: () => [{ t: 'Shakedown Sit-In', s: this.closed ? 'Street closed today' : this.active ? `Crowd ${this.crowd} - ${Math.ceil(HOLD_S - this.hold)}s to closure` : 'Open 11:00-19:00, on foot', c: '#ffb08a' },
        { t: 'Hold the door', s: `${PAY.big} dollars for 3 minutes`, act: () => this.start() }],
    });
    this.load();
  }

  // ---------------------------------------------------------------- build
  private build() {
    // Shopfront: merged frame, awning, door and window, vertex-coloured.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); g.translate(x, y, z);
      const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g.toNonIndexed());
    };
    push(new THREE.BoxGeometry(0.5, 5, 14), 0x8a4a34, DX + 1.2, 2.5, DZ);            // wall behind the door
    push(new THREE.BoxGeometry(0.3, 3.4, 2.4), 0x2a1a12, DX + 0.9, 1.7, DZ);          // doorway recess
    push(new THREE.BoxGeometry(0.2, 2.6, 1.4), 0x000000, DX + 0.75, 1.3, DZ);         // open door dark
    push(new THREE.BoxGeometry(0.2, 1.2, 2.6), 0xd8322a, DX + 0.6, 3.6, DZ);          // lintel
    push(new THREE.BoxGeometry(3.2, 0.18, 5), 0xc03a26, DX + 0.4, 3.15, DZ, 0.35);     // awning
    push(new THREE.BoxGeometry(0.2, 2, 2.2), 0x9fd8e8, DX + 0.85, 1.5, DZ - 4.5);       // window
    push(new THREE.BoxGeometry(0.2, 2, 2.2), 0x9fd8e8, DX + 0.85, 1.5, DZ + 4.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: DX + 3.4, z: DZ - 6.5, rotY: -Math.PI / 2, text: 'SHAKEDOWN', color: 0xff5a3c });
    props.add(this.group, 'lamp', { x: DX + 1.5, z: DZ - 8.5 });
    props.add(this.group, 'neon', { x: DX + 1.0, y: 4.4, z: DZ, rotY: -Math.PI / 2, text: 'SIT', color: 0xff5a3c });
    props.add(this.group, 'bench', { x: DX + 2.2, z: DZ + 6.2, rotY: -Math.PI / 2 });
    props.add(this.group, 'crates', { x: DX + 3.2, z: DZ + 8.6, rotY: 0.3 });
    // Closure dressing on the sidewalk beside the door (13 m off the x=-246 road, lanes stay open).
    props.add(this.closure, 'barrier', { x: -233, z: DZ - 5, rotY: Math.PI / 2, color: 0xff5a3c });
    props.add(this.closure, 'barrier', { x: -233, z: DZ + 5, rotY: Math.PI / 2, color: 0xff5a3c });
    props.add(this.closure, 'cones', { x: -234, z: DZ - 3.5, rotY: Math.PI / 2 });
  }

  private makeSitters() {
    for (let i = 0; i < MAX_CROWD; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.13 + i * 0.071));
      const spot = this.spot(i);
      m.object.position.set(spot.x, 0, spot.z);
      m.object.rotation.y = spot.yaw;
      m.whenReady.then(() => { if (!this.disposed && this.sitters[i]?.shown) m.play('sit', 0); else m.play('idle', 0); }).catch(() => {});
      m.object.visible = i < 2; // two idle sitters always, so the show spot sees life
      this.group.add(m.object);
      this.sitters.push({ m, x: spot.x, z: spot.z, yaw: spot.yaw, shown: i < 2 });
    }
    this.crowd = 2;
  }

  private spot(i: number) { // arc in front of the door, facing the street (-x)
    const row = Math.floor(i / 4), col = i % 4;
    return { x: DX + 2.2 + row * 1.5 + (col % 2) * 0.3, z: DZ - 5.4 + col * 3.6, yaw: -Math.PI / 2 };
  }

  private layoutRing(i: number, show: boolean) {
    const s = this.spot(i);
    _m.makeTranslation(s.x, 0.06, s.z);
    this.rings.setMatrixAt(i, _m);
    _c.setHex(show ? 0xff5a3c : 0xffffff);
    this.rings.setColorAt(i, _c);
  }

  // ---------------------------------------------------------------- flow
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private nearDoor(r: number) { const p = this.game.player?.position; return !!p && (p.x - DX) ** 2 + (p.z - DZ) ** 2 < r * r; }
  private onFoot(): boolean { return !this.game.player?.vehicle && !this.game.dead; }

  start(force = true) {
    if (this.active || this.disposed || this.lockout > 0 || this.closed) return;
    if (!force && !this.open()) { this.game.hud.toast('SIT-IN CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!force && !this.onFoot()) { this.game.hud.toast('ON FOOT ONLY', 'Sit in the doorway, not in a car'); return; }
    this.active = true; this.hold = 0; this.clearLeft = 0; this.clearAt = 45 + Math.random() * 30;
    this.nextGrow = 60; this.owed = 120; this.cityNear = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'shakedown-sitin', text: 'Hold the door - 3 minutes to close the street' });
    this.game.hud.toast('SIT-IN STARTED', `Hold 3 minutes for ${PAY.big} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: DX, y: 1, z: DZ } });
  }

  stop() { if (this.active) this.end(false, 0, 'Sit-in ended'); }

  private end(won: boolean, pay: number, msg: string) {
    this.active = false; this.clearLeft = 0; this.rings.visible = false;
    for (const s of this.sitters) { s.shown = false; s.m.object.visible = false; }
    this.crowd = 0;
    this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'shakedown sit-in' });
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'shakedown-sitin' });
    this.game.hud.toast(won ? 'STREET CLOSED' : 'SIT-IN OVER', msg);
    if (won) { this.closed = true; this.closedAt = this.game.time; this.closure.visible = true; this.save(); }
    if (this.crowd === 0) for (let i = 0; i < 2; i++) this.showSitter(i, false);
  }

  private showSitter(i: number, sitting: boolean) {
    const s = this.sitters[i]; if (!s) return;
    s.shown = true; s.m.object.visible = true;
    s.m.object.position.set(s.x, 0, s.z); s.m.object.rotation.y = s.yaw;
    if (this.active) s.m.whenReady.then(() => s.m.play('sit', 0)).catch(() => {});
  }

  private fold() {
    if (!this.active) return;
    this.end(false, PAY.job, `Folded at ${Math.round(this.hold)}s - +${PAY.job} dollars`);
  }

  private obey() {
    if (!this.active || this.clearLeft <= 0) return;
    const quick = this.hold < 60;
    this.end(false, quick ? 0 : PAY.job, quick ? 'Cleared fast - nothing owed, 10s lockout' : `Cleared - +${PAY.job} dollars`);
    if (quick) this.lockout = 10;
  }

  private win() {
    this.end(true, PAY.big, `Street closed for the day - +${PAY.big} dollars`);
    try { (this.game as any).wanted?.addHeat?.(-20); } catch { /* wanted optional */ }
  }

  // ---------------------------------------------------------------- update
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.lockout > 0) this.lockout = Math.max(0, this.lockout - d);
    // Day rollover: a closure lasts the rest of its day.
    const h = this.game.gfx.timeOfDay;
    if (this.closed && this.prevH >= 0 && this.prevH < CLOSE_H && h >= CLOSE_H) { this.closed = false; this.closure.visible = false; try { localStorage.removeItem('havocbay-shakedown-sitin-closed'); } catch { /* private */ } }
    if (this.prevH >= CLOSE_H && h < OPEN_H) { this.closed = false; this.closure.visible = false; }
    this.prevH = h;
    // Crowd check: 1 Hz, only near the door.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.nearDoor(24)) {
        const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
        let n = 0; for (const p of peds) if (p.position && (p.position.x - DX) ** 2 + (p.position.z - DZ) ** 2 < 144) n++;
        this.cityNear = n;
      }
    }
    if (this.active) {
      if (this.nearDoor(14) && this.onFoot()) {
        this.hold += d;
        if (this.hold >= this.nextGrow && this.crowd < MAX_CROWD) {
          this.crowd++; this.nextGrow += 60; this.owed += 40 + this.crowd * 10;
          this.showSitter(this.crowd - 1, true); this.layoutRing(this.crowd - 1, true); this.rings.visible = true;
          this.game.hud.toast('CROWD GROWS', `${this.crowd} sitting - shop owes ${this.owed} dollars`);
          try { (this.game as any).wanted?.addHeat?.(2); } catch { /* wanted optional */ }
        }
        if (this.clearLeft <= 0 && this.hold >= this.clearAt) {
          this.clearLeft = 20; this.clearAt = this.hold + 60 + Math.random() * 30;
          this.game.hud.toast('CLEAR ORDER', 'Police: clear the doorway - obey or hold on');
          try { (this.game as any).wanted?.addHeat?.(12); } catch { /* wanted optional */ }
        }
        if (this.hold >= HOLD_S) { this.win(); return; }
      }
      if (this.clearLeft > 0) { this.clearLeft -= d; if (this.clearLeft <= 0) { this.clearLeft = 0; this.setHud(''); } }
      const left = Math.max(0, Math.ceil(HOLD_S - this.hold));
      this.setHud(`SIT-IN crowd ${this.crowd} (+${this.cityNear} near) - ${left}s to closure - owed ${this.owed}${this.clearLeft > 0 ? ` - CLEAR ORDER ${Math.ceil(this.clearLeft)}s` : ''}`);
    } else if (this.closed) {
      this.setHud('');
    }
    // Offers, every frame while near the door.
    if (!this.game.player?.vehicle && !this.game.dead && this.nearDoor(6)) {
      const offer = (this.game as any).interact?.offer;
      if (offer) {
        if (this.active) {
          if (this.clearLeft > 0) offer({ id: 'shakedown-obey', x: DX, y: 1, z: DZ, r: 6, priority: 4, label: 'Obey clear order', act: () => this.obey() });
          offer({ id: 'shakedown-fold', x: DX, y: 1, z: DZ, r: 6, priority: 3, label: `Fold - take ${PAY.job} dollars`, act: () => this.fold() });
        } else if (!this.closed && this.lockout <= 0 && this.open()) {
          offer({ id: 'shakedown-start', x: DX, y: 1, z: DZ, r: 6, priority: 3, label: `Hold the door - ${PAY.big} dollars in 3 min`, act: () => this.start() });
        }
      }
    }
    if (this.nearDoor(120)) this.game.frameBlips.push(this.blip);
    if (this.group.visible && this.nearDoor(160)) for (const s of this.sitters) if (s.shown) s.m.update(d);
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, crowd: this.crowd, hold: Math.round(this.hold), closed: this.closed, open: this.open(), owed: this.owed, cityNear: this.cityNear, clearOrder: this.clearLeft > 0, hour: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { if (localStorage.getItem('havocbay-shakedown-sitin-closed') === '1') { this.closed = true; this.closedAt = this.game.time; this.closure.visible = true; } } catch { /* private mode */ }
  }
  private save() { try { localStorage.setItem('havocbay-shakedown-sitin-closed', '1'); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !o.userData.prop) m.geometry?.dispose?.(); });
    this.rings.dispose();
    this.doorMat.dispose();
    this.hud?.remove();
    delete (this.game as any).shakedownSitIn;
  }
}
