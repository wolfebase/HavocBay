/**
 * S812 - Night Ferry Cat Shelter: feed, count, ferry the strays.
 * Fallback night-ferry terminal at (393, 150), open 20:00-23:00. A hold-free
 * offer at the shelter stall starts a 4-minute round: 5 blipped cat spots in
 * order, each a hold-to-work 1 s feed paying PAY.petty. A shy cat (40% per
 * spot) bolts and must be called back with a hold-to-work 1 s offer or the
 * spot is lost after 12 s; a lucky cat (20%) pays double. Completing all 5
 * spots with at least 3 fed pays PAY.job.
 * FerryFleet and DogCompanion expose only debug() (verified) - no spawn or
 * route API - so their state is consulted with ?. for flavour and the dog
 * bonus; cats are procedural mats meshes (at most 5, one blip).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 393, CZ = 150;
const OPEN_H = 20, CLOSE_H = 23;
const ROUND_S = 240, SPOT_N = 5, SHY_P = 0.4, LUCKY_P = 0.2;
const FEED_R = 3.5, START_R = 4.5, SHY_WINDOW = 12, MAX_DIST = 600;
const CANDIDATES: [number, number][] = [[-14, -10], [0, -20], [-18, -15], [4, -24], [2, -10], [-8, 24], [0, -15], [-5, -22]];
const COATS = [0xd98a3a, 0x2b2b30, 0xf2ead8, 0x8a6a4a, 0xcfd4dc];
const NAMES = ['Miso', 'Pep', 'Cloud', 'Rusty', 'Gull'];

interface Spot {
  x: number; z: number; cat: number;
  state: 'pending' | 'current' | 'shy' | 'fed' | 'missed';
  shyRolled: boolean; shy: boolean; lucky: boolean;
  bx: number; bz: number; shyT: number; shyLeft: number;
  fromX: number; fromZ: number;
}

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex), count = n.getAttribute('position').count, a = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

function catGeo(coat: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => parts.push(flatTint(g, hex));
  const body = new THREE.SphereGeometry(0.26, 12, 9); body.scale(0.85, 0.8, 1.45); body.translate(0, 0.26, 0); add(body, coat);
  const head = new THREE.SphereGeometry(0.17, 12, 9); head.translate(0, 0.4, 0.32); add(head, coat);
  const snout = new THREE.BoxGeometry(0.13, 0.09, 0.14); snout.translate(0, 0.36, 0.47); add(snout, 0xf2ead8);
  const nose = new THREE.SphereGeometry(0.035, 6, 5); nose.translate(0, 0.39, 0.55); add(nose, 0xd84a6a);
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.028, 6, 5); eye.translate(s * 0.08, 0.44, 0.45); add(eye, 0x111111);
    const ear = new THREE.ConeGeometry(0.06, 0.13, 6); ear.translate(s * 0.1, 0.55, 0.3); add(ear, coat);
    const leg = new THREE.CylinderGeometry(0.045, 0.04, 0.22, 6); leg.translate(s * 0.13, 0.11, 0.16); add(leg, coat);
    const leg2 = new THREE.CylinderGeometry(0.045, 0.04, 0.22, 6); leg2.translate(s * 0.13, 0.11, -0.16); add(leg2, coat);
  }
  const tail = new THREE.CylinderGeometry(0.03, 0.02, 0.42, 6); tail.rotateX(0.9); tail.translate(0, 0.32, -0.42); add(tail, coat);
  return mergeGeometries(parts, false)!;
}

export class NightFerryCatShelter implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cats: THREE.Group[] = [];
  private spots: Spot[] = [];
  private running = false;
  private timeLeft = 0;
  private idx = 0;
  private fed = 0;
  private dogBonus = false;
  private gy = 0.18;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private best = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 9 };

  constructor(private game: Game) {
    (game as any).nightFerryCatShelter = this;
    this.group.name = 'night-ferry-cat-shelter';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.load();
    this.buildStall();
    for (let i = 0; i < SPOT_N; i++) {
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(catGeo(COATS[i]), mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.name = `ferry-cat-${NAMES[i]}`;
      g.add(mesh); g.visible = false; g.name = `ferry-cat-group-${NAMES[i]}`;
      this.group.add(g); this.cats.push(g);
      if (this.cats.length === SPOT_N) this.realHerd = dress(this.cats, 'cat', { trial: true, owner: this.group, sit: true });
    }
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xffb347, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, true); });
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(flatTint(g, hex));
    };
    const Y = this.gy;
    box(9, 0.2, 6, CX, Y + 0.1, CZ, 0x6a4630); // deck
    box(9.4, 0.12, 0.4, CX, Y + 0.26, CZ - 3, 0xd8262c); // edge trim
    for (const s of [-1, 1]) {
      box(0.35, 2.6, 0.35, CX + s * 4.2, Y + 1.3, CZ - 2.6, 0x3a3c40); // posts
      box(0.35, 2.6, 0.35, CX + s * 4.2, Y + 1.3, CZ + 2.6, 0x3a3c40);
      const lamp = new THREE.SphereGeometry(0.18, 8, 6); lamp.translate(CX + s * 4.2, Y + 2.75, CZ); parts.push(flatTint(lamp, 0xffd45a));
    }
    box(9.4, 0.18, 5.8, CX, Y + 2.95, CZ, 0x2a4a5a); // roof
    box(4.4, 0.9, 0.12, CX, Y + 2.3, CZ - 3.1, 0xffb347); // sign board
    box(4.6, 0.1, 0.2, CX, Y + 1.82, CZ - 3.1, 0x2e3136);
    for (const dx of [-2.6, -0.9, 0.9, 2.6]) box(1.1, 0.55, 0.7, CX + dx, Y + 0.48, CZ - 1.2, 0x7a5a34); // crates
    for (const dx of [-1.4, 1.4]) {
      const bowl = new THREE.CylinderGeometry(0.26, 0.2, 0.11, 10); bowl.translate(CX + dx, Y + 0.3, CZ + 1.4); parts.push(flatTint(bowl, 0x3a7ab8));
      box(0.9, 0.45, 0.9, CX + dx, Y + 0.22, CZ + 1.4, 0x9a8a68); // bed
    }
    box(2.2, 0.55, 0.12, CX - 3.2, Y + 0.28, CZ + 2.4, 0xffd76a); // notice board
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'ferry-cat-stall'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private load() { try { this.best = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-night-ferry-cat') ?? '{}').best) || 0); } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-night-ferry-cat', JSON.stringify({ best: this.best })); } catch { /* storage unavailable */ } }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private ferryNote(): string {
    try {
      const f = this.game.feature<{ debug(): any }>('FerryFleet')?.debug();
      if (f && Array.isArray(f.ferries) && f.ferries.some((x: any) => x?.state === 'dwell')) return 'A ferry is docked - the crew left food out.';
    } catch { /* FerryFleet not streamed in */ }
    return 'The night crew left food out for the strays.';
  }

  private startRound() {
    if (this.running || this.disposed) return;
    const pool = [...CANDIDATES];
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    this.spots = pool.slice(0, SPOT_N).map((c, i) => ({
      x: CX + c[0], z: CZ + c[1], cat: i, state: 'pending' as const,
      shyRolled: false, shy: false, lucky: false, bx: 0, bz: 0, shyT: 0, shyLeft: 0, fromX: 0, fromZ: 0,
    }));
    this.idx = 0; this.fed = 0; this.timeLeft = ROUND_S;
    try { this.dogBonus = this.game.feature<{ debug(): any }>('DogCompanion')?.debug()?.following === true; } catch { this.dogBonus = false; }
    for (const s of this.spots) { const g = this.cats[s.cat]; g.visible = true; g.position.set(s.x, this.gy, s.z); }
    this.spots[0].state = 'current';
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'night-ferry-cats', text: 'Feed the strays' });
    this.game.hud.toast('NIGHT FERRY CATS', `${this.ferryNote()} Feed ${SPOT_N} cats in ${ROUND_S / 60} minutes${this.dogBonus ? ' - your dog helps: luckier cats' : ''}`);
    this.meow(CX, CZ);
  }

  private meow(x: number, z: number) {
    try { this.game.bus.emit('bark', { text: 'MEOW!', position: new THREE.Vector3(x, this.gy + 0.4, z), kind: 'meow' }); } catch { /* bus */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(x, 1, z) });
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private feedCat() {
    if (!this.running || this.disposed) return;
    const s = this.spots[this.idx]; if (!s || s.state !== 'current') return;
    s.lucky = Math.random() < LUCKY_P + (this.dogBonus ? 0.1 : 0);
    const amount = s.lucky ? PAY.petty * 2 : PAY.petty;
    this.pay(amount, 'night ferry cat fed');
    this.fed++;
    this.meow(s.x, s.z);
    this.game.hud.toast(s.lucky ? 'LUCKY CAT!' : 'CAT FED', `${NAMES[s.cat]} eats well - +${amount} dollars${s.lucky ? ' (double)' : ''}`);
    s.state = 'fed';
    this.advance();
  }

  private callBack() {
    if (!this.running || this.disposed) return;
    const s = this.spots[this.idx]; if (!s || s.state !== 'shy') return;
    const g = this.cats[s.cat]; g.position.set(s.x, this.gy, s.z);
    s.state = 'current'; s.shy = false;
    this.game.hud.toast('SHY CAT CALLED BACK', `${NAMES[s.cat]} trusts you now - feed it`);
    this.meow(s.x, s.z);
  }

  private advance() {
    this.idx++;
    if (this.idx >= this.spots.length) { this.finishRound(); return; }
    this.spots[this.idx].state = 'current';
  }

  private finishRound() {
    if (!this.running) return;
    const ok = this.fed >= 3;
    this.running = false;
    if (ok) {
      this.pay(PAY.job, 'night ferry cat round');
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-ferry-cats' });
      this.game.hud.toast('ALL CATS FERRIED', `+${PAY.job} dollars job pay - ${this.fed} of ${SPOT_N} fed`);
      if (this.fed > this.best) { this.best = this.fed; this.save(); }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-ferry-cats' });
      this.game.hud.toast('ROUND OVER', `Only ${this.fed} of ${SPOT_N} fed - the job pay needs 3`);
    }
    this.hideCatsAfter();
  }

  private endRound(timedOut: boolean, silent = false) {
    if (!this.running) return;
    this.running = false;
    if (timedOut && !silent) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-ferry-cats' });
      this.game.hud.toast('TIME UP', `The round ended - ${this.fed} of ${SPOT_N} fed, no job pay`);
    }
    this.hideCatsAfter();
  }

  private hideCatsAfter() {
    // Fed cats stay curled by their bowls; unfed cats wander off.
    for (const s of this.spots) if (s.state !== 'fed') this.cats[s.cat].visible = false;
    this.setHud('');
  }

  private triggerShy(s: Spot) {
    s.shyRolled = true; s.shy = true; s.state = 'shy';
    const ang = Math.random() * Math.PI * 2;
    s.fromX = s.x; s.fromZ = s.z; s.shyT = 0; s.shyLeft = SHY_WINDOW;
    s.bx = s.x + Math.sin(ang) * 8; s.bz = s.z + Math.cos(ang) * 8;
    this.game.hud.toast('SHY CAT!', `${NAMES[s.cat]} bolted - call it back before it vanishes`);
    this.meow(s.x, s.z);
  }

  private offerFeedCall() {
    const p = this.game.player.position;
    const s = this.spots[this.idx]; if (!s) return;
    const offer = (this.game as any).interact?.offer as ((o: any) => void) | undefined;
    if (!offer || this.game.player.vehicle || this.game.dead) return;
    if (s.state === 'current') {
      if (Math.hypot(p.x - s.x, p.z - s.z) < FEED_R) {
        if (!s.shyRolled && Math.random() < SHY_P) { this.triggerShy(s); return; }
        offer({ id: `night-ferry-feed-${s.cat}`, x: s.x, y: 1, z: s.z, r: FEED_R, priority: 4, hold: 1,
          label: `Feed ${NAMES[s.cat]} - ${PAY.petty} dollars`, act: () => this.feedCat() });
      }
    } else if (s.state === 'shy') {
      if (Math.hypot(p.x - s.bx, p.z - s.bz) < FEED_R) {
        offer({ id: `night-ferry-call-${s.cat}`, x: s.bx, y: 1, z: s.bz, r: FEED_R, priority: 5, hold: 1,
          label: `Call ${NAMES[s.cat]} back - hold`, act: () => this.callBack() });
      }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > MAX_DIST) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearTerminal = Math.hypot(p.x - CX, p.z - CZ) < 30;

    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRound(true); }
      else {
        const s = this.spots[this.idx];
        if (s) {
          if (s.state === 'shy') {
            s.shyLeft -= dt;
            const g = this.cats[s.cat];
            if (s.shyT < 1) { s.shyT = Math.min(1, s.shyT + dt / 0.8); g.position.set(s.fromX + (s.bx - s.fromX) * s.shyT, this.gy, s.fromZ + (s.bz - s.fromZ) * s.shyT); }
            else if (s.shyLeft <= 0) {
              s.state = 'missed'; this.cats[s.cat].visible = false;
              this.game.hud.toast('CAT LOST', `${NAMES[s.cat]} slipped away`);
              this.advance();
            }
          } else if (s.state === 'current') {
            const g = this.cats[s.cat];
            g.position.y = this.gy + Math.abs(Math.sin(this.game.time * 3 + s.cat)) * 0.03;
            g.rotation.y = Math.atan2(p.x - g.position.x, p.z - g.position.z);
          }
          this.blip.x = s.state === 'shy' ? s.bx : s.x; this.blip.z = s.state === 'shy' ? s.bz : s.z;
          this.game.frameBlips.push(this.blip);
          this.ring.set(this.blip.x, this.gy + 0.06, this.blip.z, 2.2 + Math.sin(this.game.time * 4) * 0.3);
          this.ring.setColor(s.state === 'shy' ? 0xff6a9a : 0xffb347);
          this.offerFeedCall();
        }
        const s2 = this.spots[this.idx];
        this.setHud(`CATS ${this.fed}/${SPOT_N} fed - ${Math.ceil(this.timeLeft)} s left${s2?.state === 'shy' ? ` - call ${NAMES[s2.cat]} back: ${Math.ceil(s2.shyLeft)} s` : ''}`);
        return;
      }
    }

    // Idle: two cats lounge by the stall in hours; ring marks the start point.
    this.cats[0].visible = this.inHours() && nearTerminal; this.cats[1].visible = this.cats[0].visible;
    if (this.cats[0].visible) {
      this.cats[0].position.set(CX - 1.4, this.gy + Math.abs(Math.sin(this.game.time * 2.4)) * 0.02, CZ + 1.4);
      this.cats[1].position.set(CX + 1.4, this.gy + Math.abs(Math.sin(this.game.time * 2.4 + 1.3)) * 0.02, CZ + 1.4);
      this.cats[1].rotation.y = Math.sin(this.game.time * 0.8) * 0.4;
    }
    for (let i = 2; i < SPOT_N; i++) this.cats[i].visible = this.spots[i]?.state === 'fed';
    this.ring.set(CX, this.gy + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.25);
    this.ring.setColor(this.inHours() ? 0xffb347 : 0x8a8f96);

    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      if (this.inHours()) {
        (this.game as any).interact?.offer({ id: 'night-ferry-cats-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
          label: `Run the cat shelter - ${SPOT_N} cats, ${PAY.job} dollars`, act: () => this.startRound() });
        this.setHud(`NIGHT FERRY CATS: open 20:00-23:00 - feed ${SPOT_N} strays for ${PAY.petty} dollars each, job pays ${PAY.job}${this.best ? ` - best ${this.best}/${SPOT_N}` : ''}`);
      } else {
        this.setHud(`NIGHT FERRY CAT SHELTER: closed - opens 20:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00)`);
      }
    } else this.setHud(nearTerminal && !this.inHours() ? 'NIGHT FERRY CAT SHELTER: closed - opens 20:00' : '');
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running || this.group.visible, visible: this.group.visible, running: this.running,
      fed: this.fed, idx: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), spots: this.spots.length,
      hours: this.inHours(), best: this.best, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.running = false;
    this.ring?.remove();
    this.hud?.remove(); this.hud = null; this.lastHud = '';
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).nightFerryCatShelter;
  }
}
