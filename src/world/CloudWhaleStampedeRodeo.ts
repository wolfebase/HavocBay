/**
 * S849 - Cloud Whale Stampede Rodeo. Above the cloud deck at (-246, 164),
 * 12:00-16:00, an interact.offer starts a 4-minute rodeo: ride 5 cloud
 * whales in order. Hold to work 1 s under each whale to mount, stay pinned
 * to its back for 5 s for PAY.petty. A buck (40% per whale, at least one)
 * throws you off - hold 1 s at the fin before the grace runs out or lose
 * that whale. A photo finish (20% per whale, at least one) pays double.
 * Finish all 5 in time for PAY.gig. Whale meshes are local (one shared
 * geometry, 5 meshes); CloudWhaleStampede / CloudWhale are consulted with
 * ?. for debug flavour only, never rebuilt or touched.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -246, CZ = 164;          // show spot / start pad
const START_H = 12, END_H = 16;
const NEAR = 600;                   // skip when camera farther than this
const RODEO_SECS = 240;
const COUNT = 5;
const RIDE_SECS = 5;
const BUCK_GRACE = 5;               // seconds to grab the fin after a buck
const WHALE_Y = 58;                 // above the cloud deck
const HOLD = 1;
const SPOTS: { x: number; z: number }[] = [
  { x: -276, z: 144 }, { x: -258, z: 182 }, { x: -236, z: 150 },
  { x: -218, z: 186 }, { x: -246, z: 130 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** One merged cloud-whale body (+Z forward, origin at body centre). */
function whaleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 20, 14).toNonIndexed(); body.deleteAttribute('uv');
  const bp = body.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(bp.count * 3);
  const top = new THREE.Color(0x5f8fc4), belly = new THREE.Color(0xeef3ee), mid = new THREE.Color(0x9dbfd6);
  for (let i = 0; i < bp.count; i++) {
    let x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
    if (z < -0.3) { const f = 1 - Math.min(0.78, (-z - 0.3) / 0.7 * 0.78); x *= f; y *= f; }
    x *= 6.4; y *= 7; z *= 19;
    bp.setXYZ(i, x, y, z);
    const c = y < -1.9 ? belly : y < 1.2 ? mid : top;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  body.setAttribute('color', new THREE.BufferAttribute(col, 3));
  body.computeVertexNormals();
  parts.push(body);
  for (const s of [-1, 1]) {
    const f = new THREE.BoxGeometry(9.5, 0.8, 4.4); f.rotateY(s * 0.28); f.rotateZ(s * 0.12);
    f.translate(s * 4.4, 0.3, -19);
    parts.push(tint(flat(f), 0x4a7aae));
    const fin = new THREE.BoxGeometry(8, 0.7, 4.6); fin.rotateZ(s * 0.55); fin.rotateY(s * -0.35);
    fin.translate(s * 8.2, -3, 3);
    parts.push(tint(flat(fin), 0x6b9cc9));
    parts.push(tint(flat(new THREE.SphereGeometry(0.7, 10, 8).translate(s * 4.7, 1, 13.8)), 0x101820));
  }
  parts.push(tint(flat(new THREE.CylinderGeometry(0.8, 1.1, 1.1, 10).translate(0, 6.8, 11)), 0x3d5f86));
  return mergeGeometries(parts, false)!;
}

type Phase = 'idle' | 'approach' | 'riding' | 'bucked';

export class CloudWhaleStampedeRodeo implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private whales: THREE.Mesh[] = [];
  private rings!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: Phase = 'idle';
  private index = 0;
  private timeLeft = 0;
  private rideLeft = 0;
  private graceLeft = 0;
  private bucked = false;
  private ridden = 0;
  private lost = 0;
  private rodeoWins = 0;
  private stampedeLive = false;
  private photoFlags: boolean[] = [];
  private buckFlags: boolean[] = [];
  private disposed = false;
  private mat = new THREE.Matrix4();
  private _scaleMat = new THREE.Matrix4();
  private _color = new THREE.Color();
  private _trans = { x: 0, y: 0, z: 0 };
  private _cur = { x: 0, y: 0, z: 0 };
  private _wpos = { x: 0, y: 0, z: 0 };

  constructor(private game: Game) {
    (game as any).cloudWhaleStampedeRodeo = this;
    this.group.name = 'cloud-whale-stampede-rodeo';
    game.gfx.scene.add(this.group);
    const geo = whaleGeometry();
    const mat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.05 });
    for (let i = 0; i < COUNT; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.name = `rodeo-whale-${i}`; m.frustumCulled = false; m.castShadow = false; m.visible = false;
      m.userData.noBatch = true;
      this.group.add(m); this.whales.push(m);
    }
    this.rings = inst.batch('ring', COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(8, 8, 8) });
    for (let i = 0; i < COUNT; i++) this.rings.setColorAt(i, new THREE.Color(0x7fd8ff));
    this.rings.visible = false;
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    // No clouds here: flattened orbs read as white discs over the city from the air. CloudDeck draws the real ones.
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRodeo(false, 'You went down mid-rodeo'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'whale-rodeo', name: 'WHALE RODEO', glyph: 'W', bg: '#2e6f8a',
        rows: () => this.phase === 'idle'
          ? [{ t: 'Cloud Whale Rodeo', s: '12:00-16:00, 5 whales, finish pays gig', c: '#ffd23f' },
             { t: 'Start the rodeo', s: `At ${CX}, ${CZ}`, act: () => this.startRodeo() }]
          : [{ t: 'Rodeo live', s: `Whale ${Math.min(this.index + 1, COUNT)}/${COUNT} - ${Math.ceil(this.timeLeft)} s left`, c: '#7fd8ff' }],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      index: this.index, ridden: this.ridden, lost: this.lost, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      wins: this.rodeoWins, stampedeLive: this.stampedeLive, x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private blare() { try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 }); } catch { /* optional */ } }

  /** Consult the sibling whale features with ?. - flavour only. */
  private consultSiblings() {
    try {
      const stampede = this.game.feature<{ debug?: () => { active?: boolean } }>('CloudWhaleStampede');
      this.stampedeLive = typeof stampede?.debug === 'function' ? stampede.debug().active === true : false;
      const whale = this.game.feature<{ debug?: () => { riding?: boolean } }>('CloudWhale');
      if (typeof whale?.debug === 'function' && whale.debug().riding) this.stampedeLive = this.stampedeLive;
    } catch { this.stampedeLive = false; }
  }

  private startRodeo() {
    if (this.disposed || this.phase !== 'idle' || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.toast('WHALE RODEO', 'Go to the start ring first'); return; }
    if (!this.openHours()) { this.toast('WHALE RODEO CLOSED', 'Rodeos run 12:00-16:00'); return; }
    this.consultSiblings();
    this.photoFlags = []; this.buckFlags = [];
    for (let i = 0; i < COUNT; i++) { this.photoFlags.push(Math.random() < 0.2); this.buckFlags.push(Math.random() < 0.4); }
    if (!this.photoFlags.some(Boolean)) this.photoFlags[Math.floor(Math.random() * COUNT)] = true;
    if (!this.buckFlags.some(Boolean)) this.buckFlags[Math.floor(Math.random() * COUNT)] = true;
    this.index = 0; this.timeLeft = RODEO_SECS; this.ridden = 0; this.lost = 0; this.bucked = false;
    this.phase = 'approach';
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-whale-stampede-rodeo', text: 'Ride 5 cloud whales in 4 minutes' });
    this.toast('CLOUD WHALE RODEO', `5 whales, 4 minutes - each ${PAY.petty} dollars, finish ${PAY.gig}${this.stampedeLive ? ' - stampede live overhead' : ''}`);
    this.blare();
  }

  private mount() {
    if (this.phase !== 'approach') return;
    this.phase = 'riding'; this.rideLeft = RIDE_SECS; this.bucked = false;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.toast('ON THE WHALE', `Ride ${RIDE_SECS} s - hold on tight${this.buckFlags[this.index] ? '' : ''}`);
    this.blare();
  }

  private buck() {
    this.phase = 'bucked'; this.graceLeft = BUCK_GRACE; this.bucked = true;
    this.game.player.frozen = false;
    const s = SPOTS[this.index];
    try { this.game.player.body.setTranslation({ x: s.x, y: 0.4, z: s.z }, true); } catch { /* physics optional */ }
    this.game.player.velocity.set(0, 0, 0);
    this.toast('BUCKED OFF!', `Grab the fin - ${BUCK_GRACE} s or lose whale ${this.index + 1}`);
    this.blare();
  }

  private grabFin() {
    if (this.phase !== 'bucked') return;
    this.phase = 'riding'; this.rideLeft = Math.max(this.rideLeft, 2); this.bucked = false;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.toast('FIN GRABBED', 'Back on - ride it out');
  }

  private loseWhale(why: string) {
    this.lost++;
    this.toast('WHALE LOST', `${why} - whale ${this.index + 1} of ${COUNT} gone`);
    this.advance();
  }

  private completeWhale() {
    this.ridden++;
    const photo = this.photoFlags[this.index];
    const payAmt = photo ? PAY.petty * 2 : PAY.petty;
    this.pay(payAmt, 'cloud whale rodeo ride');
    this.game.player.frozen = false;
    this.toast(photo ? `PHOTO FINISH - WHALE ${this.ridden}/${COUNT}` : `WHALE ${this.ridden}/${COUNT} RIDEN`,
      photo ? `Photo finish pays double - +${payAmt} dollars` : `+${payAmt} dollars - next whale blipped`);
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= COUNT) { this.finishRodeo(); return; }
    this.phase = 'approach';
    const s = SPOTS[this.index];
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.buckFlags[this.index] ? '#ff9a3a' : '#ffd23f'; this.blip.size = 11;
  }

  private finishRodeo() {
    if (this.ridden >= COUNT) {
      this.rodeoWins++;
      this.pay(PAY.gig, 'cloud whale rodeo complete');
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-whale-stampede-rodeo', text: `5 whales ridden - +${PAY.gig} dollars` });
      this.toast('RODEO CHAMPION', `All 5 whales - +${PAY.gig} dollars and the herd salutes you`);
      this.blare();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cloud-whale-stampede-rodeo', text: `${this.ridden}/${COUNT} whales ridden` });
      this.toast('RODEO OVER', `${this.ridden}/${COUNT} whales - no gig payout`);
    }
    this.phase = 'idle'; this.setHud('');
  }

  private endRodeo(ok: boolean, why: string) {
    if (this.phase === 'idle') return;
    this.game.player.frozen = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cloud-whale-stampede-rodeo', text: why });
    this.toast('RODEO OVER', why);
    this.phase = 'idle'; this.setHud('');
  }

  private whalePos(i: number, t: number, out: { x: number; y: number; z: number }) {
    const s = SPOTS[i];
    const a = t * 0.35 + i * 1.26;
    out.x = s.x + Math.cos(a) * 12; out.y = WHALE_Y + Math.sin(t * 0.8 + i * 1.7) * 3; out.z = s.z + Math.sin(a) * 12;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    const running = this.phase !== 'idle';
    this.group.visible = camNear || running;
    if (!camNear && !running) { this.setHud(''); return; }
    const p = g.player.position;
    const open = this.openHours();
    const t = g.time;

    // Idle: start ring pulse + offer.
    if (!running) {
      this.startRing.set(CX, 0.06, CZ, 2.4 + Math.sin(t * 3) * 0.3);
      this.startRing.setColor(open ? 0xffd23f : 0x888888);
      this.rings.visible = false;
      for (const w of this.whales) w.visible = false;
      if (camNear && open) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 9; g.frameBlips.push(this.blip); }
      if (!g.dead && !g.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (g as any).interact?.offer({
          id: 'cloud-whale-rodeo-start', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: open ? `Start whale rodeo - 5 whales, finish pays ${PAY.gig} dollars` : 'Whale rodeo closed - 12:00-16:00',
          act: () => this.startRodeo(),
        });
      }
      this.setHud(camNear ? (open ? `CLOUD WHALE RODEO - 5 whales, each ${PAY.petty} dollars, photo finish double, finish ${PAY.gig} dollars - wins ${this.rodeoWins}` : 'CLOUD WHALE RODEO - open 12:00-16:00') : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRodeo(false, 'Out of time - the herd moved on'); return; }
    this.startRing.setVisible(false);
    this.rings.visible = true;
    const cur = this._cur; this.whalePos(this.index, t, cur);

    // Whales: current target over its spot, others circling their own spots.
    for (let i = 0; i < COUNT; i++) {
      const pos = this._wpos; this.whalePos(i, t, pos);
      const w = this.whales[i];
      w.visible = true;
      w.position.set(pos.x, pos.y, pos.z);
      w.rotation.set(Math.sin(t * 0.6 + i) * 0.06, t * 0.35 + i * 1.26 + Math.PI / 2, Math.cos(t * 0.5 + i * 1.7) * 0.05, 'YXZ');
      const target = i === this.index;
      const pulse = target ? 8 + Math.sin(t * 5) * 1.4 : 6;
      this.mat.makeTranslation(SPOTS[i].x, 0.35, SPOTS[i].z);
      this._scaleMat.makeScale(pulse / 8, pulse / 8, pulse / 8); this.mat.multiply(this._scaleMat);
      this.rings.setMatrixAt(i, this.mat);
      this._color.setHex(target ? 0xffd23f : 0x3a5a6e); this.rings.setColorAt(i, this._color);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.rings.instanceColor!.needsUpdate = true;
    g.frameBlips.push(this.blip);

    const interact = (g as any).interact;
    const s = SPOTS[this.index];
    if (this.phase === 'approach') {
      const near = Math.hypot(p.x - s.x, p.z - s.z) < 4.5;
      if (near && !g.player.vehicle && !g.dead && !g.player.frozen) {
        interact?.offer({
          id: `rodeo-mount-${this.index}`, x: s.x, y: 1, z: s.z, r: 4.5, priority: 6, hold: HOLD,
          label: `Ride whale ${this.index + 1}/${COUNT} - hold to work, +${this.photoFlags[this.index] ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.mount(),
        });
      }
      this.setHud(`RODEO - whale ${this.index + 1}/${COUNT} - hold to work under the ring (${Math.round(Math.hypot(p.x - s.x, p.z - s.z))} m) - ${Math.ceil(this.timeLeft)} s left - ridden ${this.ridden}, lost ${this.lost}`);
    } else if (this.phase === 'riding') {
      this.rideLeft -= dt;
      try { this._trans.x = cur.x; this._trans.y = cur.y + 6.6; this._trans.z = cur.z; g.player.body.setTranslation(this._trans, true); } catch { /* physics optional */ }
      g.player.velocity.set(0, 0, 0); g.player.facing = t * 0.35 + this.index * 1.26 + Math.PI / 2;
      if (this.buckFlags[this.index] && this.rideLeft < RIDE_SECS - 2.2) { this.buck(); return; }
      if (this.rideLeft <= 0) this.completeWhale();
      else this.setHud(`RIDING WHALE ${this.index + 1}/${COUNT} - hold on, ${this.rideLeft.toFixed(1)} s - ${Math.ceil(this.timeLeft)} s left`);
    } else if (this.phase === 'bucked') {
      this.graceLeft -= dt;
      if (this.graceLeft <= 0) { this.loseWhale('The fin slipped away'); return; }
      if (Math.hypot(p.x - s.x, p.z - s.z) < 4.5 && !g.player.vehicle && !g.dead) {
        interact?.offer({
          id: `rodeo-fin-${this.index}`, x: s.x, y: 1, z: s.z, r: 4.5, priority: 8, hold: HOLD,
          label: `Grab the fin - hold to work, ${this.graceLeft.toFixed(1)} s left`,
          act: () => this.grabFin(),
        });
      }
      this.setHud(`BUCKED OFF WHALE ${this.index + 1} - grab the fin, ${this.graceLeft.toFixed(1)} s left`);
    }
  }

  dispose() {
    this.disposed = true;
    this.game.player.frozen = false;
    try { this.rings.dispose(); this.startRing.remove(); } catch { /* already gone */ }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).cloudWhaleStampedeRodeo;
  }
}
