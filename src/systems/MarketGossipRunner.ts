/**
 * S1231 - Market Gossip Runner: carry the rumour, keep it deniable.
 * 07:00-14:00 at the Saturday Rows hall (-123, 369). RoomFarmersMarket is
 * probed with ?. for its stalls; the front points below mirror its 12-stall
 * layout, so the run works even when the hall is streamed out on a phone.
 * An interact.offer (vehicleOk) starts a 4-minute run: whisper 4 rumours in
 * order to blipped stalls, hold 1 s each (PAY.petty, double under 40 s).
 * A stallholder ped checks receipts every 25 s - whispering mid-check costs
 * 10 s - and a cop rumour costs 10 s plus 25 heat. Finish pays PAY.gig.
 * Abandoning at the centre re-draws the rumours, so a clean batch is one
 * re-draw away. One merged market kit, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = 369;
const GX = -108, GZ = 359; // own front: free north-east corner of the hall, 22.7 m from the MARKET door ring (-123, 377)
const NEAR = 320, PED_NEAR = 160;
const RUN_S = 240, HOLD_S = 1, FAST_S = 40;
const CHECK_EVERY = 25, CHECK_WINDOW = 6, PENALTY = 10, COP_HEAT = 25;

// Stall fronts, mirroring RoomFarmersMarket's 12 stalls (front = 1.6 m in).
interface Stall { x: number; z: number; kind: string }
const STALLS: Stall[] = [
  { x: -132, z: 365, kind: 'fruit' }, { x: -123, z: 365, kind: 'flowers' }, { x: -114, z: 365, kind: 'honey' },
  { x: -132, z: 373, kind: 'herbs' }, { x: -123, z: 373, kind: 'fruit' }, { x: -114, z: 373, kind: 'flowers' },
  { x: -132.2, z: 366, kind: 'honey' }, { x: -132.2, z: 369, kind: 'herbs' }, { x: -132.2, z: 372, kind: 'fruit' },
  { x: -113.8, z: 366, kind: 'flowers' }, { x: -113.8, z: 369, kind: 'honey' }, { x: -113.8, z: 372, kind: 'herbs' },
];
const SAFE_RUMOURS = [
  'the honey vendor lost a whole hive to the bees again',
  'a flower stall is watering the roses in gin',
  'the herb seller swears the mint cures everything',
  'someone is selling last week fruit as fresh',
  'the tasting table honey is cut with jam, probably',
  'a stallholder is charging tourists double, quietly',
  'the fruit crates hide a very tired cat',
  'the flower bench is arranging bouquets backwards on purpose',
];
const COP_RUMOURS = [
  'a patrol officer is moonlighting at the flower stall',
  'the honey vendor is tipping off the cops about fights',
  'a detective is buying produce with marked notes',
];

interface Delivery { stall: number; text: string; cop: boolean }

export class MarketGossipRunner implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private kit = new THREE.Group(); // stall signs + gossip board: only while a run is live
  private ring!: InstHandle;
  private startRing!: InstHandle;
  private ped: CharacterModel | null = null;
  private pedPos = { x: CX - 9, z: CZ - 4 };
  private pedHome = 0;
  private run: { idx: number; left: number; spotStart: number; earned: number; fast: number; deliveries: Delivery[]; copWhispered: number } | null = null;
  private checkT = CHECK_EVERY;
  private checkLeft = 0;
  private checkStall = -1;
  private acc = 0;
  private doneAt = -10;
  private marketSeen = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private signMat = mats.unique({ color: 0x5e4426, emissive: 0xffd23f, emissiveIntensity: 0.5, roughness: 0.6 });
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).marketGossipRunner = this;
    this.group.name = 'market-gossip-runner';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.25, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: GX, y: 0.25, z: GZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.spawnPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'gossip-runner', name: 'GOSSIP RUNNER', glyph: 'G', bg: '#8a5a3a',
          rows: () => [{
            t: 'Market Gossip Runner', s: this.run ? `Rumour ${this.run.idx + 1}/4 - ${Math.ceil(this.run.left)}s left` : this.inHours() ? 'Open 07:00-14:00 - gossip sign at (-108, 359)' : 'Closed - opens 07:00',
            act: () => { if (!this.run) this.game.hud.toast('GOSSIP RUNNER', 'Head to the gossip sign at (-108, 359)'); },
          }],
        });
      }
    } catch { /* phone app optional */ }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 14; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: this._v.set(x, 1, z) }); } catch { /* no audio yet */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private marketStalls(): number {
    try {
      const d = (this.game as any).farmersmarket?.debug?.() ?? (this.game as any).farmersMarket?.debug?.() ?? null;
      if (d && typeof d.stalls === 'number') { this.marketSeen = true; return d.stalls; }
    } catch { /* hall not loaded */ }
    return 0;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(flat(g), hex));
    };
    // One sign board + lantern per stall front, plus the central gossip board.
    for (const s of STALLS) {
      box(0.09, 2.3, 0.09, s.x, 1.15, s.z, 0x5e4426);
      box(1.5, 0.42, 0.08, s.x, 2.1, s.z, 0xf2e6c8);
      box(0.22, 0.22, 0.22, s.x, 2.62, s.z, 0xffd9a0);
      box(0.9, 0.5, 0.06, s.x, 1.5, s.z, 0x8a6238);
    }
    box(2.4, 1.4, 0.12, CX, 1.6, CZ + 1.2, 0x8a6238);
    box(2.7, 0.14, 0.4, CX, 2.4, CZ + 1.2, 0x5e4426);
    for (const dx of [-1.15, 1.15]) box(0.12, 3.2, 0.12, CX + dx, 1.6, CZ + 1.2, 0x5e4426);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'gossip-market-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.kit.add(mesh);
    }
    this.kit.name = 'gossip-kit-live-only'; this.kit.visible = false;
    this.group.add(this.kit);
    // At rest: only this GOSSIP sign + the 2.5 m ring at (GX, GZ); the stall signs and
    // gossip board above live in this.kit and appear only while a run is live.
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.6, 0.12), mats.std({ color: 0x5e4426, roughness: 0.8 }));
    post.position.set(GX, 0.8, GZ); post.name = 'gossip-sign-post';
    this.group.add(post);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.25), this.signMat);
    sign.position.set(GX, 1.6, GZ + 0.08); sign.name = 'gossip-runner-sign';
    this.group.add(sign);
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
      m.object.rotation.y = 0;
      m.object.visible = false;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private drawDeliveries(): Delivery[] {
    const order = STALLS.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1)); const t = order[i]; order[i] = order[j]; order[j] = t;
    }
    const picks = order.slice(0, 4);
    const safe = [...SAFE_RUMOURS];
    for (let i = safe.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1)); const t = safe[i]; safe[i] = safe[j]; safe[j] = t;
    }
    const copSlot = Math.random() < 0.35 ? Math.floor(Math.random() * 4) : -1;
    return picks.map((stall, i) => i === copSlot
      ? { stall, text: COP_RUMOURS[Math.floor(Math.random() * COP_RUMOURS.length)], cop: true }
      : { stall, text: safe[i % safe.length], cop: false });
  }

  private startRun() {
    if (this.run || !this.inHours() || this.disposed || this.game.dead) return;
    const deliveries = this.drawDeliveries();
    this.run = { idx: 0, left: RUN_S, spotStart: this.game.time, earned: 0, fast: 0, deliveries, copWhispered: 0 };
    this.checkT = CHECK_EVERY; this.checkLeft = 0; this.checkStall = -1;
    this.showCurrent();
    const cop = deliveries.some((d) => d.cop);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'market-gossip-runner', text: 'Whisper 4 rumours before the stalls close' });
    this.game.hud.toast('GOSSIP RUN', cop ? '4 rumours, 4 minutes - one names a cop. Abandon at the board to re-draw' : `4 rumours, 4 minutes - finish pays ${PAY.gig} dollars`);
  }

  private showCurrent() {
    const r = this.run; if (!r) return;
    const d = r.deliveries[r.idx]; const s = STALLS[d.stall];
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = d.cop ? '#ff5a3a' : '#ffd23f'; this.blip.size = 9;
    this.ring.set(s.x, 0.25, s.z, 2.2); this.ring.setColor(d.cop ? 0xff5a3a : 0xffd23f); this.ring.setVisible(true);
    this.pedHome = d.stall;
  }

  private whisper() {
    const r = this.run; if (!r || this.disposed) return;
    if (this.game.time - this.doneAt < 1.5) return;
    this.doneAt = this.game.time;
    const d = r.deliveries[r.idx]; const s = STALLS[d.stall];
    const fast = this.game.time - r.spotStart < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    r.earned += pay; if (fast) r.fast++;
    this.game.bus.emit('cash', { amount: pay, reason: 'market gossip whisper' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', s.x, s.z);
    let note = fast ? ' - under 40 seconds, double pay' : '';
    if (this.checkLeft > 0) {
      r.left = Math.max(0.5, r.left - PENALTY);
      note += ` - caught mid-check: -${PENALTY}s`;
    }
    if (d.cop) {
      r.copWhispered++;
      r.left = Math.max(0.5, r.left - PENALTY);
      try { this.game.wanted.addHeat(COP_HEAT); } catch { /* wanted not loaded */ }
      note += ` - cop rumour: -${PENALTY}s and +${COP_HEAT} heat`;
    }
    this.game.hud.toast(d.cop ? 'COP NAMED!' : (fast ? 'FAST WHISPER' : 'WHISPERED'), `Rumour ${r.idx + 1}/4 at the ${s.kind} stall - +${pay} dollars${note}`);
    r.idx++;
    if (r.idx >= r.deliveries.length) this.finishRun(true);
    else { r.spotStart = this.game.time; this.showCurrent(); }
  }

  private finishRun(ok: boolean, quiet = false) {
    const r = this.run; this.run = null;
    this.checkLeft = 0; this.checkStall = -1;
    this.ring.setVisible(false);
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (!r) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'market-gossip-runner' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gossip run complete' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
      this.game.hud.toast('RUN COMPLETE', `+${PAY.gig} dollars gig pay - whispers earned ${r.earned} dollars, ${r.fast} fast, ${r.copWhispered} cop${r.copWhispered === 1 ? '' : 's'} named`);
    } else if (!quiet) {
      this.game.hud.toast('RUN LOST', `Time ran out - whispers earned ${r.earned} dollars stay yours`);
    }
  }
  private endRun(ok: boolean, why: string) { if (!this.run) return; if (!ok) this.game.hud.toast('RUN ENDED', why); this.finishRun(ok, !ok); }

  private tick1Hz() {
    if (!this.run) return;
    if (this.checkLeft > 0) {
      this.checkLeft -= 1;
      if (this.checkLeft <= 0) { this.checkStall = -1; this.checkT = CHECK_EVERY; }
      return;
    }
    this.checkT -= 1;
    if (this.checkT <= 0) {
      this.checkT = CHECK_EVERY;
      this.checkLeft = CHECK_WINDOW;
      this.checkStall = this.run.deliveries[this.run.idx].stall;
      const s = STALLS[this.checkStall];
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', s.x, s.z);
      this.game.hud.toast('RECEIPTS CHECK!', `The stallholder is checking receipts at the ${s.kind} stall - whispering now costs ${PENALTY}s`);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near || !!this.run;
    this.kit.visible = !!this.run; // stall signs + gossip board: live only
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.marketStalls() > 0) { /* presence probed with ?.; stall fronts are known geometry */ }

    if (this.run) {
      this.run.left -= dt;
      if (this.run.left <= 0) { this.finishRun(false); return; }
      const d = this.run.deliveries[this.run.idx]; const s = STALLS[d.stall];
      this.blip.x = s.x; this.blip.z = s.z;
      if (near) this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: `gossip-whisper-${this.run.idx}`, x: s.x, y: 1, z: s.z, r: 3.5, priority: 6, hold: HOLD_S,
          label: `Hold to whisper: ${d.text}${d.cop ? ' (COP RUMOUR - risky!)' : ''} - +${PAY.petty} dollars`,
          act: () => this.whisper(),
        });
      }
      if ((p.x - GX) ** 2 + (p.z - GZ) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'gossip-abandon', x: GX, y: 1, z: GZ, r: 5, priority: 3,
          label: 'Abandon run - re-draw the rumours',
          act: () => this.endRun(false, 'Run abandoned - the rumours die with you'),
        });
      }
      this.setHud(`GOSSIP RUN ${this.run.idx + 1}/4 - ${s.kind.toUpperCase()} STALL - ${Math.ceil(this.run.left)}s${this.checkLeft > 0 ? ` - RECEIPTS CHECK ${this.checkLeft}s` : ''}${d.cop ? ' - COP RUMOUR' : ''}`);
      this.ring.set(s.x, 0.25, s.z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
    } else {
      this.ring.setVisible(false);
      this.startRing.set(GX, 0.25, GZ, 2.5 + Math.sin(this.game.time * 3) * 0.25);
      this.startRing.setVisible(near);
      if (this.inHours() && near) { this.blip.x = GX; this.blip.z = GZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && (p.x - GX) ** 2 + (p.z - GZ) ** 2 < 36) {
        const open = this.inHours();
        (this.game as any).interact?.offer({
          id: open ? 'gossip-start' : 'gossip-closed', x: GX, y: 1, z: GZ, r: 5, priority: open ? 4 : 0, vehicleOk: true,
          label: open ? `Start a gossip run - 4 rumours - finish pays ${PAY.gig} dollars` : 'Gossip Runner closed - market opens 07:00',
          act: () => { if (!this.inHours()) { this.game.hud.toast('GOSSIP RUNNER CLOSED', 'Market opens 07:00 - closes 14:00'); return; } this.startRun(); },
        });
      }
      if (!this.inHours() && near && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
        this.setHud('GOSSIP RUN - market opens 07:00, closes 14:00');
      } else if (!this.run) this.setHud('');
    }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (!this.run) { if (this.ped) this.ped.object.visible = false; return; } // stallholder ped: live only
    if (!near && !this.run) return;
    // The one stallholder ped: drifts between stalls, stands at the check.
    const target = this.checkLeft > 0 && this.checkStall >= 0 ? STALLS[this.checkStall] : this.run ? STALLS[this.run.deliveries[this.run.idx].stall] : STALLS[this.pedHome];
    if (this.ped && (cam.x - target.x) ** 2 + (cam.z - target.z) ** 2 < PED_NEAR * PED_NEAR) {
      const dx = target.x - this.pedPos.x, dz = target.z - this.pedPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.4) {
        const step = Math.min(dist, (this.checkLeft > 0 ? 3.2 : 1.6) * dt);
        this.pedPos.x += (dx / dist) * step; this.pedPos.z += (dz / dist) * step;
        this.ped.object.rotation.y = Math.atan2(dx, dz);
      }
      this.ped.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
      this.ped.object.visible = near || !!this.run;
      try { this.ped.update(dt); } catch { /* not ready */ }
    } else if (this.ped) {
      this.ped.object.visible = false;
    }
  }

  busy(): boolean { return !!this.run; }

  debug() {
    return {
      active: !!this.run,
      visible: this.group.visible,
      run: !!this.run,
      idx: this.run?.idx ?? -1,
      left: this.run ? Math.ceil(this.run.left) : 0,
      deliveries: this.run?.deliveries.length ?? 0,
      copWhispered: this.run?.copWhispered ?? 0,
      checkActive: this.checkLeft > 0,
      checkLeft: this.checkLeft,
      ped: !!this.ped,
      market: this.marketStalls() > 0 || this.marketSeen,
      stalls: this.marketStalls() || STALLS.length,
      inHours: this.inHours(),
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.run = null; this.checkLeft = 0; this.checkStall = -1;
    try { this.ring.remove(); this.startRing.remove(); } catch { /* already gone */ }
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.signMat.dispose();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).marketGossipRunner;
  }
}
