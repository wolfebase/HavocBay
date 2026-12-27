/**
 * S3406 — Bayline Dance Academy: a 22 x 12 m walk-in studio at block centre (-108, 106).
 * Stone-and-green front with a gold DANCE sign, one parked car at the kerb, six PropKit
 * props in front. Inside, the mirror wall carries six dance bays.
 *
 * The fun: the mirror picks the partner. A Lit Bay class costs PAY.petty and runs 120 s:
 * one bay glows green at a time and only a take on the glowing bay counts. A dark-bay
 * take costs 10 s. Six clean takes bank PAY.job. Also kept: the DJ mix shift (hit the
 * beat six times) and the juice cart smoothie. Open 09:00-22:00.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -108, CZ = 106;
const W = 22, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0xb07840, WALLC = 0x2c2130, DARK = 0x1a1a1e, GOLD = 0xffd76a;
const GREEN = 0x2f8f5b, MIRROR = 0xbfe8ff, CYAN = 0x22d8ff, STEEL = 0x9aa4b0;
const CLASS_TIME = 120, DJ_TIME = 60, DJ_HITS = 6, SMOOTHIE = 6, BAYS = 6, GLOW_S = 5, DARK_COST = 10;
const BAY_X: number[] = [];
for (let i = 0; i < BAYS; i++) BAY_X.push(CX - 8 + i * 3.2);
const BAY_Z = CZ + 4.6;

export class RoomDanceAcademy implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private root = new THREE.Group();
  private room!: Room;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private glowMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private stripGeo = new THREE.BoxGeometry(1.7, 0.07, 0.14);
  private bulbGeo = new THREE.BoxGeometry(0.2, 0.14, 0.2);
  private ring!: InstHandle;
  private bayDiscs: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd76a', size: 8 };
  private car: { destroyed: boolean; input: { handbrake: boolean } } | null = null;
  private djPos = { x: CX + 7.4, z: CZ - 3.8 };
  private juicePos = { x: CX + 7.2, z: CZ + 4.4 };
  private mode: 'none' | 'lit' | 'dj' = 'none';
  private left = 0;
  private takes = 0;
  private litIdx = -1;
  private glowT = 0;
  private taken: boolean[] = [];
  private lockUntil: number[] = [];
  private baysDirty = true;
  private djHits = 0;
  private beatT = 0;
  private juiceUntil = 0;

  constructor(private game: Game) {
    (game as any).dance = this;
    this.root.name = 'dance-academy';
    this.game.gfx.scene.add(this.root);
    this.glowMat = mats.unique({ color: 0x1a331f, emissive: 0x22ff66, emissiveIntensity: 0.35, roughness: 0.4 });
    this.taken = new Array(BAYS).fill(false);
    this.lockUntil = new Array(BAYS).fill(0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ - 6, scale: 2.5, color: GOLD, owner: this.root });
    for (let i = 0; i < BAYS; i++) {
      const h = inst.add('disc', { x: BAY_X[i], y: FY + 0.06, z: BAY_Z, scale: 1.1, color: 0x3a4a3a, owner: this.root });
      h.setVisible(false);
      this.bayDiscs.push(h);
    }
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 5, 0.9, 88.6), Math.PI / 2, GREEN);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* the kerb car is dressing only */ }
  }

  debug() {
    return {
      active: this.mode !== 'none', visible: !this.disposed,
      class: this.mode === 'lit' ? { takes: this.takes, lit: this.litIdx, left: Math.max(0, Math.ceil(this.left)) } : null,
      dj: this.mode === 'dj' ? { hits: this.djHits, left: Math.max(0, Math.ceil(this.left)) } : null,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.mode !== 'none'; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private offer(o: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void }) {
    (this.game as any).interact?.offer(o);
  }

  private build() {
    const r = new Room('Dance', this.game.world, this.root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const X = (u: number) => CX + u, Z = (v: number) => CZ + v;
    // floor + centre dance strip
    k.box(CX, FY - 0.03, CZ, W, 0.06, D, WOOD);
    k.box(CX, FY, CZ, 12.2, 0.03, 5.2, 0x3a1a4a);
    // north wall (door gap at u = 0) and its colliders
    k.box(X(-5.6), FY, Z(-HD), 10.4, H, 0.15, WALLC);
    k.box(X(5.6), FY, Z(-HD), 10.4, H, 0.15, WALLC);
    k.box(X(0), FY + 2.55, Z(-HD), 2.2, H - 2.55, 0.15, WALLC);
    r.solid(X(-5.6), FY, Z(-HD), 5.2, H / 2, 0.08);
    r.solid(X(5.6), FY, Z(-HD), 5.2, H / 2, 0.08);
    r.solid(X(0), FY + 2.55, Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    // south mirror wall: six panels, one over each bay
    k.box(CX, FY, Z(HD), W, 1.0, 0.15, 0x241a2c);
    k.box(CX, FY + 2.55, Z(HD), W, H - 2.55, 0.15, 0x241a2c);
    for (let i = 0; i < BAYS; i++) k.boxC(BAY_X[i], FY + 1.78, Z(HD - 0.04), 2.6, 1.55, 0.05, MIRROR, 0, 0, 0, 1.6, 63);
    r.solid(CX, FY, Z(HD), HW, H / 2, 0.08);
    r.window(CX, FY + 1.8, Z(HD), 0, 1, 10);
    // side walls, west window + impostor
    for (const s of [-1, 1]) {
      k.box(X(s * HW), FY, CZ, 0.15, H, D, WALLC);
      r.solid(X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(X(-HW), FY + 1.05, Z(-2), 0.15, 1.5, 3.4, 0x1a2430);
    pane(r.ext, X(-HW - 0.05), FY + 1.05, Z(-2), 0.03, 1.5, 3.4, 'dance-glass');
    r.impostor(glowPanel(X(-HW - 0.3), FY + 1.05, Z(-2), 0.02, 1.5, 3.4, 0xff9ec8, 'dance-impostor'));
    r.ceiling(X(-HW), Z(-HD), X(HW), Z(HD), FY + H, 0xf4f2ee, true);
    r.panel(X(-5), FY + H, Z(0), 1.4, 0.7, 4.2);
    r.panel(X(5), FY + H, Z(0), 1.4, 0.7, 4.2);
    // studio lamp: cord + shade from the kit, bulb on the shared glow material
    k.box(CX, FY + H - 1.0, CZ, 0.015, 1.0, 0.015, 0x1a1a1c);
    k.prism(CX, FY + H - 1.22, CZ, 0.22, 0.22, DARK, 10);
    // DJ booth (north-east) and juice cart (south-east)
    k.box(this.djPos.x, FY, this.djPos.z, 4.2, 1.05, 1.2, DARK);
    k.box(this.djPos.x, FY + 1.05, this.djPos.z, 4.4, 0.06, 1.4, 0xff4aa8, 0, 1.6);
    r.solid(this.djPos.x, FY, this.djPos.z, 2.1, 0.53, 0.6);
    r.look(this.djPos.x, FY, this.djPos.z + 1.6, Math.PI);
    k.box(this.juicePos.x, FY, this.juicePos.z, 3.4, 0.95, 0.9, 0x2e6a4a);
    k.box(this.juicePos.x, FY + 0.95, this.juicePos.z, 3.6, 0.06, 1.05, 0xd8c8a8);
    r.solid(this.juicePos.x, FY, this.juicePos.z, 1.7, 0.48, 0.45);
    r.look(this.juicePos.x, FY, this.juicePos.z - 1.3, Math.PI);
    // two spin poles
    for (const u of [-4.5, 4.5]) {
      k.prism(X(u), FY, Z(0.5), 0.05, 3.2, STEEL, 8);
      r.solid(X(u), FY, Z(0.5), 0.1, 1.6, 0.1);
    }
    r.door('swing', CX, FY, Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), GOLD);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: Z(-4.4), yaw: 0 }, { x: CX, z: Z(-HD), nx: 0, nz: -1, dist: 35 });
    // bay light strips + studio lamp bulb: all on the one unique glow material
    for (let i = 0; i < BAYS; i++) {
      const strip = new THREE.Mesh(this.stripGeo, this.glowMat);
      strip.position.set(BAY_X[i], FY + 2.72, Z(HD - 0.25));
      strip.castShadow = false;
      r.group.add(strip);
    }
    const bulb = new THREE.Mesh(this.bulbGeo, this.glowMat);
    bulb.position.set(CX, FY + H - 1.32, CZ);
    bulb.castShadow = false;
    r.group.add(bulb);
    // stone shell + green front (facade band, pilasters, stone plinth), flushed to the shared dress material
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a2438);
    for (const s of [-1, 1]) {
      ex.box(X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GREEN);
      ex.box(CX, FY + H + 0.12, Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GREEN);
    }
    roomShell(r, ex, 0xb59a74, false, 2);
    ex.flush(r.ext, 'dance-shell', sharedDressMaterial(), 420, true);
    const front = new DressKit(64);
    front.box(CX, 2.8, Z(-HD) - 0.14, 22.3, 0.9, 0.15, GREEN);
    front.box(CX, 0.0, Z(-HD) - 0.14, 22.4, 0.5, 0.25, 0xb59a74);
    for (const s of [-1, 1]) front.box(X(s * 10.6), FY, Z(-HD) - 0.14, 0.7, H, 0.25, GREEN);
    front.flush(r.ext, 'dance-front', sharedDressMaterial(), 420, true);
    // gold DANCE sign above the front
    this.signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#160a18'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b0'; g.fillText('DANCE', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: this.signTex, emissiveMap: this.signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, Z(-HD) - 0.12);
    sign.rotation.y = Math.PI;
    sign.name = 'dance-sign';
    r.ext.add(sign);
    // six PropKit props on the front yard, clear of the door and the road
    props.add(this.root, 'neon', { x: CX + 6, y: 2.2, z: Z(-HD) - 0.3, rotY: Math.PI, text: 'DANCE', color: GOLD });
    props.add(this.root, 'lamp', { x: CX - 11.5, z: 97.5, rotY: 0.5, color: GOLD });
    props.add(this.root, 'floodlight', { x: CX + 11.5, z: 97.5, rotY: -0.5, color: CYAN });
    props.add(this.root, 'desk', { x: CX - 5, z: 97.8, rotY: 0.3, text: 'SIGN UP', color: GREEN });
    props.add(this.root, 'stall', { x: CX + 5.5, z: 97.8, rotY: -0.3, text: 'COSTUMES', color: 0xff4aa8 });
    props.add(this.root, 'crates', { x: CX + 10, z: 98.2, rotY: 0.4, color: WOOD });
  }

  private startClass() {
    if (this.mode !== 'none' || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'lit bay class')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.mode = 'lit'; this.left = CLASS_TIME; this.takes = 0;
    this.litIdx = -1; this.glowT = 0;
    for (let i = 0; i < BAYS; i++) { this.taken[i] = false; this.lockUntil[i] = 0; }
    this.baysDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'dance-lit-bay', text: 'Lit Bay class - take the glowing bay' });
    this.game.hud.toast('LIT BAY CLASS', `Take the green bay ${BAYS} times in ${CLASS_TIME} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private advanceGlow() {
    this.glowT = GLOW_S;
    for (let n = 0; n < BAYS; n++) {
      const i = (((this.litIdx + 1 + n) % BAYS) + BAYS) % BAYS;
      if (!this.taken[i] && this.game.time >= this.lockUntil[i]) { this.litIdx = i; this.baysDirty = true; return; }
    }
    this.litIdx = -1; this.baysDirty = true;
  }

  private syncBays() {
    if (!this.baysDirty) return;
    this.baysDirty = false;
    for (let i = 0; i < BAYS; i++) {
      const h = this.bayDiscs[i];
      if (!h) continue;
      h.setVisible(this.mode === 'lit');
      if (this.mode !== 'lit') continue;
      h.setColor(this.taken[i] ? GOLD : i === this.litIdx ? 0x22ff66 : 0x3a4a3a);
    }
  }

  private takeBay(i: number) {
    if (this.disposed || this.mode !== 'lit') return;
    if (i === this.litIdx && !this.taken[i]) {
      this.taken[i] = true; this.takes++;
      this.game.shake += 0.004;
      this.game.hud.toast(`BAY ${this.takes}/${BAYS}`, this.takes >= BAYS ? 'Clean class - banking!' : 'Partner found - next green bay');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(BAY_X[i], 1, BAY_Z) });
      if (this.takes >= BAYS) { this.endRun(true); return; }
      this.advanceGlow();
    } else {
      this.left -= DARK_COST;
      this.lockUntil[i] = this.game.time + 3;
      this.game.shake += 0.02;
      this.game.hud.toast('DARK BAY', `No partner there - ${DARK_COST} s off the clock`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(BAY_X[i], 1, BAY_Z) });
    }
    this.baysDirty = true;
    if (this.left <= 0) this.endRun(false);
  }

  private startDj() {
    if (this.mode !== 'none' || !this.open()) return;
    this.mode = 'dj'; this.left = DJ_TIME; this.djHits = 0; this.beatT = 0;
    this.game.hud.toast('DJ MIX SHIFT', `Hit the beat ${DJ_HITS} times in ${DJ_TIME} s`);
  }

  private endRun(paid: boolean) {
    if (this.mode === 'none') return;
    const was = this.mode;
    this.mode = 'none'; this.litIdx = -1; this.baysDirty = true; this.syncBays();
    if (was === 'lit' && paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lit bay class' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dance-lit-bay', text: `6 clean bays - +${PAY.job} dollars` });
      this.game.hud.toast('CLASS BANKED', `6 clean takes - +${PAY.job} dollars`);
    } else if (was === 'lit') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dance-lit-bay', text: 'Lit Bay class run out' });
      this.game.hud.toast('CLASS OVER', 'The bays went dark - no pay this time');
    } else if (paid) {
      const amt = Math.min(200, 100 + Math.ceil(Math.max(0, this.left)) * 0.8);
      this.game.bus.emit('cash', { amount: amt, reason: 'DJ mix shift' });
      this.game.hud.toast('MIX MASTER', `6 hits in the green - +${Math.round(amt)} dollars`);
    } else {
      this.game.hud.toast('SHIFT OVER', 'The beat slipped away - no pay this time');
    }
    this.setHud('');
  }

  private hitBeat() {
    if (this.mode !== 'dj') return;
    this.djHits++;
    this.beatT = 1.4; // next beat window opens in about a second
    this.game.shake += 0.004;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.djPos.x, 1, this.djPos.z) });
    if (this.djHits >= DJ_HITS) this.endRun(true);
  }

  private buySmoothie() {
    if (this.game.time < this.juiceUntil) { this.game.hud.toast('JUICE CART', 'Smoothie brewed - wait a moment'); return; }
    if (!charge(this.game, SMOOTHIE, 'smoothie')) { this.game.hud.toast('JUICE CART', `${SMOOTHIE} dollars needed`); return; }
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 15);
    this.juiceUntil = this.game.time + 30;
    this.game.hud.toast('SMOOTHIE DOWN', '+15 HP');
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    if (this.mode !== 'none' && (Math.hypot(p.x - CX, p.z - CZ) > 12 || this.game.player.vehicle || this.game.dead || !this.open())) {
      this.endRun(false);
    }
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 150 * 150) this.game.frameBlips.push(this.blip);
    this.glowMat.emissiveIntensity = this.mode === 'lit' ? 1.3 + Math.sin(this.game.time * 7) * 0.7
      : this.mode === 'dj' ? 1.0 + Math.sin(this.game.time * 5) * 0.4
      : this.open() ? 0.5 : 0.12;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.mode === 'lit') {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      this.glowT -= dt;
      if (this.glowT <= 0) this.advanceGlow();
      this.syncBays();
      this.setHud(`LIT BAY ${this.takes}/${BAYS} - ${Math.ceil(this.left)} s left - take the green bay`);
      if (onFoot) for (let i = 0; i < BAYS; i++) {
        if (this.dist(BAY_X[i], BAY_Z) < 3) {
          this.offer({ id: `dance-bay-${i}`, x: BAY_X[i], y: 1, z: BAY_Z, r: 2.4, priority: 6,
            label: i === this.litIdx ? `Take lit bay ${this.takes + 1}/${BAYS} - mirror partner free` : `Take dark bay - costs ${DARK_COST} s`,
            act: () => this.takeBay(i) });
        }
      }
      return;
    }
    if (this.mode === 'dj') {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      this.beatT -= dt;
      const inWindow = this.beatT > 0 && this.beatT <= 1.1;
      if (this.beatT <= -1.4) this.beatT = 1.1;
      this.setHud(`DJ SHIFT ${this.djHits}/${DJ_HITS} - ${Math.ceil(this.left)} s left${inWindow ? ' - BEAT!' : ''}`);
      if (onFoot && this.dist(this.djPos.x, this.djPos.z + 1.6) < 3 && inWindow) {
        this.offer({ id: 'dance-dj-beat', x: this.djPos.x, y: 1, z: this.djPos.z + 1.6, r: 2.6, priority: 6,
          label: `Hit the beat ${this.djHits + 1}/${DJ_HITS}`, act: () => this.hitBeat() });
      }
      return;
    }
    this.setHud('');
    if (!onFoot) return;
    if (!this.open()) {
      if (this.dist(CX, CZ - 6) < 6) this.offer({ id: 'dance-closed', x: CX, y: 1, z: CZ - 6, r: 5, priority: 3,
        label: 'BAYLINE DANCE - closed 09:00-22:00', act: () => this.game.hud.toast('BAYLINE DANCE', 'Closed 09:00-22:00') });
      return;
    }
    if (this.dist(CX, CZ - 6) < 6) this.offer({ id: 'dance-lit-start', x: CX, y: 1, z: CZ - 6, r: 5.5, priority: 4,
      label: `Lit Bay class - ${PAY.petty} dollars, ${BAYS} lit bays pay ${PAY.job}`, act: () => this.startClass() });
    if (this.dist(this.djPos.x, this.djPos.z + 1.6) < 3) this.offer({ id: 'dance-dj-start', x: this.djPos.x, y: 1, z: this.djPos.z + 1.6, r: 2.6, priority: 5,
      label: `DJ mix shift - ${DJ_HITS} beats in ${DJ_TIME} s`, act: () => this.startDj() });
    if (this.dist(this.juicePos.x, this.juicePos.z - 1.3) < 3) this.offer({ id: 'dance-juice', x: this.juicePos.x, y: 1, z: this.juicePos.z - 1.3, r: 2.4, priority: 4,
      label: `Smoothie - ${SMOOTHIE} dollars, +15 HP`, act: () => this.buySmoothie() });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mode = 'none';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring?.remove(); } catch { /* already gone */ }
    for (const h of this.bayDiscs) { try { h.remove(); } catch { /* already gone */ } }
    this.bayDiscs.length = 0;
    if (this.car && !(this.game.player.vehicle as any) && !(this.car as any).destroyed) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* no registry */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.game.gfx.scene.remove(this.root);
    this.stripGeo.dispose(); this.bulbGeo.dispose();
    this.glowMat.dispose();
    this.signMat?.dispose(); this.signTex?.dispose();
    delete (this.game as any).dance;
  }
}
