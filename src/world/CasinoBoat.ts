/**
 * S367 — The Casino Boat: a 30 m casino vessel berthed at (320, 640) by the pier,
 * sailing a waypoint loop to Puerto Fortuna (stops: FerryStops) at 10 m/s, rolling
 * gently on the swell. On board: a main-deck casino (4 blackjack tables, 8 slot
 * machines in one InstancedMesh, a bar, 18 seats), a promenade deck, 6 cabin
 * doors, 3 dealers and 10 passengers. Press E at the gangway for a 15 dollar
 * boarding pass; E at a table/slot/bar while aboard plays a DOM minigame
 * (blackjack hit/stand/double, slots 1-in-20, drink heals 20 HP). Open
 * 08:00-20:00; heavy weather cancels the sail. Hull + deck kit is one merged
 * mesh, people one InstancedMesh — 3 draws total. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { CASINO_LAND, CASINO_ROUTE as ROUTE, mustBack, nearLanding, sail } from './FerryStops';

const SPEED = 10, DWELL = 30, FARE = 15, DRINK = 10;
const DECK_Y = 1.4;
const SYMBOLS = ['7', 'BAR', 'CROWN', 'DIAMOND', 'HEART', 'STAR'];
const STAKES = [10, 25, 50, 100, 200];
const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _v = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

interface Station { kind: 'blackjack' | 'slots' | 'bar'; lx: number; lz: number; label: string; }
interface Person { lx: number; lz: number; yaw: number; seat: boolean; phase: number; roam: number; }

function coloured(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count; const a = new Float32Array(n * 3); _c.setHex(hex);
  for (let i = 0; i < n; i++) a.set([_c.r, _c.g, _c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  coloured(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);

export class CasinoBoat implements System {
  private group = new THREE.Group();
  private slots!: THREE.InstancedMesh;
  private peopleMesh!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private panelTitle: HTMLDivElement;
  private panelBody: HTMLDivElement;
  private panelStatus: HTMLDivElement;
  private stations: Station[] = [];
  private people: Person[] = [];
  private x = ROUTE[0][0]; private z = ROUTE[0][1]; private yaw = 0;
  /** somebody is below deck or a job plays there: she waits at the pier (RoomCasinoBoat.ts) */
  hold = false;
  private seg = 0; private dir: 1 | -1 = 1; private state: 'dwell' | 'sail' = 'dwell';
  private dwellT = 12; private astern = false;
  private aboard = false; private departed = false;
  private visible = false; private stormToasted = false;
  private stake = 50; private drinkCdUntil = 0;
  private bjPlayer: number[] = []; private bjDealer: number[] = [];
  private bjStake = 0; private bjPhase: 'bet' | 'play' | 'done' = 'bet'; private bjDone = false;
  private slotT = 0; private openKind: Station['kind'] | null = null;

  constructor(private game: Game) {
    (game as any).casinoBoat = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:pre-line';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:420px;background:rgba(16,10,18,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle = document.createElement('div');
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.panelBody = document.createElement('div');
    this.panelBody.style.cssText = 'font-size:17px;line-height:1.6;text-align:center;min-height:48px';
    this.panelStatus = document.createElement('div');
    this.panelStatus.style.cssText = 'font-size:14px;color:#ffb0a0;text-align:center;min-height:18px;margin-top:4px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.panelTitle, this.panelBody, this.panelStatus, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildKit(); this.buildSlots(); this.buildPeople();
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 46, 1.6);
    this.lamp.position.set(0, 4.6, 0); this.lamp.name = 'casino-boat-lamp';
    this.group.add(this.lamp);
    this.group.name = 'casino-boat';
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.isOpen(), visible: this.visible, sailing: this.state === 'sail',
      players: this.people.length, aboard: this.aboard, x: +this.x.toFixed(1), z: +this.z.toFixed(1),
      seg: this.seg, state: this.state, berthed: this.isOpen() && this.state === 'dwell' && this.seg === 0, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h <= 20; }
  private heavyWeather() {
    const w = (this.game as any).weather;
    return !!w && (w.name === 'storm' || (w.cur && w.cur.rain > 0.6));
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private localToWorld(lx: number, lz: number, out: THREE.Vector3): THREE.Vector3 {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return out.set(this.x + s * lz + c * lx, this.group.position.y + DECK_Y, this.z + c * lz - s * lx);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // hull + bow wedge + deck
    parts.push(box(12, 2.4, 28, 0, 0.2, -1, 0x5a1016));
    const bow = coloured(new THREE.ConeGeometry(6, 5, 4).rotateY(Math.PI / 4).rotateX(Math.PI / 2).scale(1.15, 1, 1).translate(0, 0.2, 15.5), 0x5a1016);
    parts.push(bow);
    parts.push(box(12.2, 0.3, 30, 0, DECK_Y - 0.15, 0, 0x1c1418));
    parts.push(box(12.2, 0.25, 30, 0, DECK_Y + 0.12, 0, 0x3a1420)); // casino carpet deck
    // aft cabin (cabins + glass band) + open casino deck under a canopy
    parts.push(box(11, 3.4, 7.5, 0, DECK_Y + 1.7, -7.25, 0xe8e2d4));
    parts.push(box(11.15, 0.9, 7.65, 0, DECK_Y + 2.3, -7.25, 0x1c2a3a)); // dark glass band
    parts.push(box(11.3, 0.2, 7.8, 0, DECK_Y + 3.5, -7.25, 0x2a1a22));
    parts.push(box(12.2, 0.2, 17.5, 0, DECK_Y + 3.5, 4.25, 0x2a1a22)); // canopy roof over the open deck
    for (const [px, pz] of [[-5.7, -3.5], [5.7, -3.5], [-5.7, 12], [5.7, 12]] as [number, number][])
      parts.push(box(0.16, 3.4, 0.16, px, DECK_Y + 1.7, pz, 0xc9a227));
    for (const s of [-1, 1]) {
      parts.push(box(0.12, 1.0, 7.5, s * 5.65, DECK_Y + 3.95, -7.25, 0xc9a227));
      parts.push(box(0.12, 0.12, 7.5, s * 5.65, DECK_Y + 4.45, -7.25, 0xc9a227));
    }
    // bow wheelhouse + funnel
    parts.push(box(5, 2.2, 3.4, 0, DECK_Y + 1.1, 12.2, 0xe8e2d4));
    parts.push(box(5.15, 0.7, 3.55, 0, DECK_Y + 1.6, 12.2, 0x1c2a3a));
    parts.push(coloured(new THREE.CylinderGeometry(0.7, 0.85, 2.6, 12).translate(-3.4, DECK_Y + 4.6, -9), 0x2456a8));
    parts.push(coloured(new THREE.CylinderGeometry(0.72, 0.72, 0.4, 12).translate(-3.4, DECK_Y + 5.85, -9), 0xd8262c));
    // stern bar + tables + seats (main deck)
    parts.push(box(4.2, 1.1, 1.2, 0, DECK_Y + 0.55, 6.4, 0x4a2a18));
    parts.push(box(4.4, 0.08, 1.35, 0, DECK_Y + 1.14, 6.4, 0xc9a227));
    parts.push(box(0.5, 2.4, 0.5, -2, DECK_Y + 1.2, 5.4, 0x2a1a22)); parts.push(box(0.5, 2.4, 0.5, 2, DECK_Y + 1.2, 5.4, 0x2a1a22));
    for (const [lx, lz] of [[-3.4, -3], [3.4, -3], [-3.4, 3], [3.4, 3]] as [number, number][]) {
      parts.push(box(2.6, 0.8, 1.5, lx, DECK_Y + 0.4, lz, 0x3a2618));
      parts.push(box(2.4, 0.06, 1.3, lx, DECK_Y + 0.83, lz, 0x1f6b4a));
      for (const s of [-1, 1]) parts.push(box(0.45, 0.45, 0.45, lx + s * 1.75, DECK_Y + 0.22, lz, 0x5a1016));
    }
    // 18 seat stools along the sides
    for (let i = 0; i < 9; i++) {
      parts.push(box(0.45, 0.45, 0.45, -5.2, DECK_Y + 0.22, -8 + i * 2, 0x2456a8));
      parts.push(box(0.45, 0.45, 0.45, 5.2, DECK_Y + 0.22, -8 + i * 2, 0x2456a8));
    }
    // cabin doors (stern wall) + gangway plank
    for (let i = 0; i < 6; i++) parts.push(box(1.0, 2.1, 0.12, -4.6 + i * 1.85, DECK_Y + 1.05, -11.45, 0x2456a8));
    parts.push(box(2.2, 0.18, 1.1, -7.1, 0.5, 0, 0x6a4630));
    parts.push(box(0.12, 1.1, 1.1, -8.1, 1.1, 0, 0x3a3c40));
    // neon sign strip on the bow
    parts.push(box(5.4, 0.5, 0.1, 0, DECK_Y + 2.2, 14.05, 0xff3aa8));
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'casino-boat-kit'; mesh.frustumCulled = false; mesh.castShadow = true;
    this.group.add(mesh);
    for (const [lx, lz] of [[-3.4, -3], [3.4, -3], [-3.4, 3], [3.4, 3]] as [number, number][])
      this.stations.push({ kind: 'blackjack', lx, lz, label: 'Blackjack' });
    for (let i = 0; i < 8; i++) this.stations.push({ kind: 'slots', lx: -4.8 + i * 1.37, lz: -6.8, label: `Slots ${i + 1}` });
    this.stations.push({ kind: 'bar', lx: 0, lz: 6.4, label: 'Bar' });
  }

  private buildSlots() {
    const geo = new THREE.BoxGeometry(1.1, 1.9, 0.7);
    const mat = mats.std({ roughness: 0.4, metalness: 0.3 });
    this.slots = new THREE.InstancedMesh(geo, mat, 8);
    this.slots.name = 'casino-boat-slots'; this.slots.frustumCulled = false;
    const cols = [0xff3aa8, 0xffd76a, 0x36d8ff, 0x3fe07a, 0xff8a3a, 0xb46bff, 0xff5a5a, 0x3ad8ff];
    for (let i = 0; i < 8; i++) {
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(-4.8 + i * 1.37, DECK_Y + 0.95, -6.8), _q, _s);
      this.slots.setMatrixAt(i, _m); this.slots.setColorAt(i, _c.setHex(cols[i]));
    }
    if (this.slots.instanceColor) this.slots.instanceColor.needsUpdate = true;
    this.group.add(this.slots);
  }

  private buildPeople() {
    const body = coloured(new THREE.CylinderGeometry(0.24, 0.3, 1.25, 8).translate(0, 0.85, 0), 0x2456a8);
    const head = coloured(new THREE.SphereGeometry(0.21, 10, 8).translate(0, 1.68, 0), 0xe8b58a);
    const geo = mergeGeometries([body, head])!;
    this.peopleMesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), 13);
    this.peopleMesh.name = 'casino-boat-people'; this.peopleMesh.frustumCulled = false;
    const coats = [0xc2262c, 0x1f6b4a, 0xc9a227, 0x6b4a8a, 0x2a2a30, 0x8a5a2a];
    const seats: [number, number, number, boolean][] = [
      [-3.4, -1.8, Math.PI, true], [3.4, -1.8, Math.PI, true], [-3.4, 4.2, Math.PI, true], [3.4, 4.2, Math.PI, true],
      [-1.6, -3, Math.PI / 2, true], [1.6, -3, -Math.PI / 2, true], [-1.6, 3, Math.PI / 2, true], [1.6, 3, -Math.PI / 2, true],
      [-1.6, -4.3, 0, true], [1.6, -4.3, 0, true], // dealers behind the north tables
      [0, 7.6, Math.PI, false], [-4.5, 7.8, 0.4, false], [4.5, 7.8, -0.4, false],
    ];
    seats.forEach(([lx, lz, yaw, seat], i) => {
      this.people.push({ lx, lz, yaw, seat, phase: i * 1.37, roam: i % 3 === 0 ? 2.4 : 0 });
      this.peopleMesh.setColorAt(i, _c.setHex(coats[i % coats.length]));
    });
    if (this.peopleMesh.instanceColor) this.peopleMesh.instanceColor.needsUpdate = true;
    this.group.add(this.peopleMesh);
  }

  private pose(t: number) {
    const y = this.waterY(this.x, this.z) + Math.sin(t * 0.85) * 0.13;
    this.group.position.set(this.x, y, this.z);
    this.group.rotation.set(Math.sin(t * 0.62) * 0.018, this.yaw, Math.sin(t * 0.74 + 1.3) * 0.028);
    this.lamp.intensity = this.game.gfx.night * 260;
    if (this.aboard) {
      const p = this.localToWorld(0, 0, _v);
      this.game.player.teleport(new THREE.Vector3(p.x, p.y + 1.7, p.z));
      this.game.player.facing = this.yaw;
    }
  }

  private updatePeople(t: number) {
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      let lx = p.lx, lz = p.lz;
      if (p.roam) { lx += Math.sin(t * 0.22 + p.phase) * 1.6; lz += Math.cos(t * 0.17 + p.phase) * 1.1; }
      const bob = p.seat ? 0 : Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.06;
      _e.set(Math.sin(t * 0.7 + p.phase) * 0.03, p.yaw + Math.sin(t * 0.5 + p.phase) * 0.1, Math.sin(t * 0.7 + p.phase * 2) * 0.03);
      _q.setFromEuler(_e);
      _m.compose(_v.set(lx, DECK_Y + bob, lz), _q, _s);
      this.peopleMesh.setMatrixAt(i, _m);
    }
    this.peopleMesh.instanceMatrix.needsUpdate = true;
  }

  private move(dt: number) {
    if (!this.isOpen()) return;
    const w = (this.game as any).weather;
    if (w && (w.name === 'storm' || (w.cur && w.cur.rain > 0.85))) {
      if (!this.stormToasted) { this.stormToasted = true; this.game.bus.emit('toast', { big: 'SAIL CANCELLED', small: 'Heavy weather on the bay - the Casino Boat holds her berth' }); }
      return;
    }
    this.stormToasted = false;
    if (this.state === 'dwell') {
      if (this.hold && this.seg === 0) return;
      this.dwellT -= dt;
      if (this.dwellT <= 0) { this.state = 'sail'; const n = ROUTE[this.seg + this.dir]; this.astern = this.atDock() && mustBack(this as any, n[0], n[1]); }
      return;
    }
    const next = ROUTE[this.seg + this.dir];
    if (sail(this as any, next[0], next[1], SPEED, 0.22, dt, this.astern, next === ROUTE[0] || next === ROUTE[ROUTE.length - 1])) {
      this.seg = ROUTE.indexOf(next); this.astern = false;
      if (this.dir === 1 && this.seg === ROUTE.length - 1) { this.dir = -1; this.state = 'dwell'; this.dwellT = DWELL; }
      else if (this.dir === -1 && this.seg === 0) { this.dir = 1; this.state = 'dwell'; this.dwellT = DWELL; }
      else { this.state = 'dwell'; this.dwellT = 6; } // brief waypoint pause, still "sailing" leg to leg
      if (this.state === 'dwell' && (this.seg === 0 || this.seg === ROUTE.length - 1) && this.aboard && this.departed) {
        this.game.bus.emit('toast', { big: 'ARRIVED', small: this.seg === 0 ? 'Docked at the pier - E to alight' : 'Docked at the Fortuna jetty - E to alight' });
      }
    }
  }

  private atDock() { return this.seg === 0 || this.seg === ROUTE.length - 1; }
  /** beside the hull, or at the landing place on the deck of the stop she lies at */
  private canBoard(p: THREE.Vector3): boolean {
    return p.y > -4 && this.state === 'dwell' && this.isOpen() && this.atDock() && (Math.hypot(p.x - this.x, p.z - this.z) < 20 || nearLanding(p, CASINO_LAND[this.seg === 0 ? 0 : 1]));
  }

  private nearestStation(): Station | null {
    if (!this.aboard) return null;
    let best: Station | null = null, bd = 8.5;
    const pp = this.game.player.position;
    for (const s of this.stations) {
      const w = this.localToWorld(s.lx, s.lz, _v);
      const d = Math.hypot(pp.x - w.x, pp.z - w.z);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:7px 12px;margin:3px;background:#2a1420;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.panelBody.appendChild(b);
    return b;
  }
  private stakeRow() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('Stake: '));
    for (const s of STAKES) { const b = this.btn(String(s), () => { this.stake = s; this.openPanel(this.openKind ?? 'blackjack'); }); b.style.borderColor = s === this.stake ? '#ffd76a' : '#c9a227'; }
    this.panelBody.appendChild(document.createElement('br'));
  }
  private takeStake(): boolean {
    if (this.game.player.cash < this.stake) { this.game.bus.emit('toast', { big: 'CASINO BOAT', small: `You need ${this.stake} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -this.stake, reason: 'casino boat stake' });
    return true;
  }
  private settle(payout: number, won: boolean, label: string) {
    if (payout > 0) this.game.bus.emit('cash', { amount: payout, reason: 'casino boat win' });
    this.game.bus.emit('toast', { big: label, small: payout > 0 ? `You won ${payout} dollars` : won ? 'Push - stake returned' : 'The house takes it' });
  }
  private openPanel(kind: Station['kind']) {
    this.openKind = kind; this.panel.style.display = 'block'; this.bjDone = false;
    if (kind === 'blackjack') {
      this.panelTitle.textContent = 'BLACKJACK - ABOARD';
      this.stakeRow(); this.btn('DEAL', () => this.deal());
      this.panelStatus.textContent = 'Deal, then hit, stand or double. Blackjack pays 3:2';
    } else if (kind === 'slots') {
      this.panelTitle.textContent = 'SLOTS - ABOARD';
      this.stakeRow(); this.btn('SPIN', () => this.spin());
      this.panelStatus.textContent = 'Three matching symbols pays 50-200 dollars, about 1 in 20';
    } else {
      this.panelTitle.textContent = 'DECK BAR';
      this.panelBody.innerHTML = '';
      this.btn(`DRINK - ${DRINK} dollars`, () => this.drink());
      this.panelStatus.textContent = 'A deck drink restores 20 HP, one every 30 seconds';
    }
  }
  private closePanel() { this.panel.style.display = 'none'; this.openKind = null; this.bjPhase = 'bet'; }
  private drawCard() { const r = Math.floor(Math.random() * 13) + 1; return r === 1 ? 11 : Math.min(r, 10); }
  private cardVal(cards: number[]) { let v = 0, aces = 0; for (const c of cards) { v += c; if (c === 11) aces++; } while (v > 21 && aces > 0) { v -= 10; aces--; } return v; }
  private deal() {
    if (this.bjPhase === 'play' || !this.takeStake()) return;
    this.bjStake = this.stake;
    this.bjPlayer = [this.drawCard(), this.drawCard()]; this.bjDealer = [this.drawCard(), this.drawCard()];
    this.bjPhase = this.cardVal(this.bjPlayer) === 21 ? 'done' : 'play'; this.bjDone = false;
    this.renderBj();
    if (this.cardVal(this.bjPlayer) === 21) this.finishBj(true);
  }
  private renderBj() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`You: ${this.bjPlayer.join(' ')} = ${this.cardVal(this.bjPlayer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.panelBody.appendChild(document.createTextNode(this.bjPhase === 'play' ? `Dealer: ${this.bjDealer[0]} ?` : `Dealer: ${this.bjDealer.join(' ')} = ${this.cardVal(this.bjDealer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    if (this.bjPhase === 'play') { this.btn('HIT', () => { this.bjPlayer.push(this.drawCard()); if (this.cardVal(this.bjPlayer) > 21) this.finishBj(false); else this.renderBj(); }); this.btn('STAND', () => this.finishBj(false)); this.btn('DOUBLE', () => this.doubleBj()); }
    else this.btn('DEAL AGAIN', () => { this.bjPhase = 'bet'; this.deal(); });
  }
  private doubleBj() {
    if (this.game.player.cash < this.bjStake) { this.panelStatus.textContent = 'Not enough cash to double'; return; }
    this.game.bus.emit('cash', { amount: -this.bjStake, reason: 'blackjack double' });
    this.bjStake *= 2; this.bjPlayer.push(this.drawCard()); this.finishBj(false);
  }
  private finishBj(natural: boolean) {
    if (this.bjPhase === 'done' && this.bjDone) return;
    this.bjDone = true; this.bjPhase = 'done';
    while (this.cardVal(this.bjDealer) < 17) this.bjDealer.push(this.drawCard());
    const pv = this.cardVal(this.bjPlayer), dv = this.cardVal(this.bjDealer);
    let payout = 0, won = false;
    if (pv <= 21 && natural && pv === 21) { payout = Math.floor(this.bjStake * 2.5); won = true; }
    else if (dv > 21 || pv > dv) { payout = this.bjStake * 2; won = true; }
    else if (pv === dv) { payout = this.bjStake; won = true; }
    this.renderBj();
    this.settle(payout, won, payout > this.bjStake ? 'BLACKJACK!' : payout === this.bjStake ? 'PUSH' : 'HOUSE TAKES IT');
    this.panelStatus.textContent = payout === 0 ? `Lost ${this.bjStake} dollars` : `Paid ${payout} dollars`;
  }
  private spin() {
    if (this.slotT > 0 || !this.takeStake()) return;
    this.slotT = 0.9; this.panelStatus.textContent = 'Spinning...';
  }
  private settleSlots() {
    const win = Math.random() < 1 / 20;
    const sym = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    const reels = win ? [sym, sym, sym] : [SYMBOLS[0], SYMBOLS[1], SYMBOLS[2]];
    if (!win && reels[0] === reels[1] && reels[1] === reels[2]) reels[2] = SYMBOLS[1];
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`${reels[0]} | ${reels[1]} | ${reels[2]}`));
    const payout = win ? 50 + Math.floor(Math.random() * 151) : 0;
    this.settle(payout, win, win ? 'JACKPOT!' : 'HOUSE TAKES IT');
    this.panelStatus.textContent = win ? `Three ${sym} - paid ${payout} dollars` : 'No match';
  }
  private drink() {
    if (this.game.time < this.drinkCdUntil) { this.panelStatus.textContent = `Bar is busy - ${Math.ceil(this.drinkCdUntil - this.game.time)} s`; return; }
    if (this.game.player.cash < DRINK) { this.panelStatus.textContent = `You need ${DRINK} dollars`; return; }
    this.game.bus.emit('cash', { amount: -DRINK, reason: 'deck bar drink' });
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
    this.drinkCdUntil = this.game.time + 30;
    this.panelStatus.textContent = 'Drink down - +20 HP';
  }

  private board() {
    if (this.game.player.cash < FARE) { this.game.bus.emit('toast', { big: 'CASINO BOAT', small: `Boarding pass is ${FARE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -FARE, reason: 'casino boat boarding' });
    this.aboard = true; this.departed = false; this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'ALL ABOARD', small: this.dir === 1 ? 'Bound for the Fortuna jetty' : 'Bound for the pier' });
  }
  private alight() {
    this.aboard = false; this.departed = false; this.game.player.frozen = false; this.closePanel();
    const l = CASINO_LAND[this.seg === 0 ? 0 : 1];
    this.game.player.teleport(new THREE.Vector3(l.x, l.y, l.z));
    this.game.bus.emit('toast', { big: 'ASHORE', small: 'Thanks for sailing with the Casino Boat' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, p = g.player.position;
    const cam = g.gfx.camera.position;
    this.visible = Math.hypot(cam.x - this.x, cam.z - this.z) < 900 || this.aboard;
    this.group.visible = this.visible;
    if (Math.hypot(p.x - this.x, p.z - this.z) < 150) g.frameBlips.push({ x: this.x, z: this.z, color: '#ffd76a' });
    this.move(dt);
    this.pose(t);
    if (Math.hypot(cam.x - this.x, cam.z - this.z) < 600 || this.aboard) this.updatePeople(t);
    if (this.state === 'sail') this.departed = true;
    if (this.slotT > 0) { this.slotT -= dt; if (this.slotT <= 0) this.settleSlots(); }
    // hint + interaction
    let text = '';
    if (this.panel.style.display === 'block') text = this.openKind === 'slots' ? 'SLOTS - spinning...' : 'CASINO BOAT - E closes';
    else if (this.aboard && this.state === 'dwell' && (this.seg === 0 || this.seg === ROUTE.length - 1)) text = 'E - alight';
    else if (this.aboard) { const s = this.nearestStation(); text = s ? `E - play ${s.label}` : 'CASINO BOAT - sailing'; }
    else if (!g.player.vehicle && this.canBoard(p))
      text = `E - board the Casino Boat (${FARE} dollars)`;
    this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
    if (g.player.vehicle || this.panel.style.display === 'block') {
      if (g.input.pressed('KeyE') && this.panel.style.display === 'block') this.closePanel();
      return;
    }
    if (!g.input.pressed('KeyE')) return;
    if (this.aboard) {
      if (this.state === 'dwell' && (this.seg === 0 || this.seg === ROUTE.length - 1)) { this.alight(); return; }
      const s = this.nearestStation(); if (s) this.openPanel(s.kind);
      return;
    }
    if (this.canBoard(p)) this.board();
  }
}
