/**
 * S510 — City caretaker. 8 care stations over existing animals/venues only
 * (dog shelter, cat colonies, wildlife rescue, park lake, pier, farm,
 * aquarium car park, beach) built as ONE merged mesh plus one InstancedMesh
 * of status markers. Stock food + water (5 dollars), then tend the station
 * for 3 rounds of 2 s each, staying at the station: each round pays
 * 40-90 dollars and grants a 10 minute district favour. Stations refill
 * once per in-game day. Work is skipped when the player is > 600 m from
 * every station. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const MAX_DIST = 600;
const OFFER_R = 3.6;
const STOCK_COST = 5;
const ROUNDS = 3;
const ROUND_TIME = 2;
const FAVOUR_SECS = 600;

interface StationDef { name: string; x: number; z: number; tint: number; }
const STATIONS: StationDef[] = [
  { name: 'Dog Shelter', x: 60, z: -511, tint: 0xd98a3a },
  { name: 'Cat Colony', x: -66, z: 24, tint: 0xe8a13a },
  { name: 'Wildlife Rescue', x: -138, z: -530, tint: 0x7ab648 },
  { name: 'Park Lake', x: -184.5, z: -218.7, tint: 0x4a9ad8 },
  { name: 'The Pier', x: 262, z: 640, tint: 0xd86a4a },
  { name: 'Larkin Farm', x: 1006, z: -420, tint: 0x9ac14a },
  { name: 'Aquarium Car Park', x: 205, z: 369, tint: 0x4ad8c8 },
  { name: 'Sunset Beach', x: 82, z: 560, tint: 0xf2d84a },
];

interface Station {
  def: StationDef; y: number; stocked: boolean; rounds: number;
  doneDay: number; favourUntil: number; marker: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
const cyl = (rT: number, rB: number, h: number, seg: number, x: number, y: number, z: number, hex: number) =>
  tint(flat(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z)), hex);

export class CityCaretaker implements System {
  private game: Game;
  private group = new THREE.Group();
  private stations: Station[] = [];
  private markers!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private tending = -1; // station index, -1 idle
  private roundProgress = 0;
  private day = 0;
  private prevTod = -1;
  private markersDirty = true;
  private panel: HTMLElement | null = null;
  private lastPanelText = '';
  private offerLabel = '';
  private offerCache: string[] = [];

  constructor(game: Game) {
    this.game = game;
    (game as any).caretaker = this;
    this.group.name = 'city-caretaker';
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < STATIONS.length; i++) {
      const s = STATIONS[i];
      let y = 0;
      try { y = game.city.heightAt(s.x, s.z); } catch { y = 0; }
      if (!isFinite(y)) y = 0;
      this.stations.push({ def: s, y, stocked: false, rounds: 0, doneDay: -1, favourUntil: 0, marker: i });
      const t = s.tint;
      // kiosk: two posts, pitched roof, counter, water trough, feed bowl, sign board
      parts.push(box(0.14, 2.1, 0.14, s.x - 1.1, y + 1.05, s.z - 0.8, 0x6a4a2e));
      parts.push(box(0.14, 2.1, 0.14, s.x + 1.1, y + 1.05, s.z - 0.8, 0x6a4a2e));
      parts.push(box(3.1, 0.12, 1.8, s.x, y + 2.2, s.z - 0.8, t));
      parts.push(box(2.6, 0.7, 0.9, s.x, y + 0.35, s.z, 0x8a6a4a));
      parts.push(box(1.5, 0.35, 0.6, s.x - 0.4, y + 0.18, s.z + 1.0, 0x3a7ab8)); // water trough
      parts.push(cyl(0.22, 0.16, 0.18, 8, s.x + 0.7, y + 0.09, s.z + 1.0, 0xd8c8a0)); // feed bowl
      parts.push(box(0.9, 0.5, 0.06, s.x, y + 1.55, s.z - 0.72, 0xf2ead8)); // sign
      parts.push(box(0.08, 0.08, 0.08, s.x, y + 2.45, s.z - 0.8, 0xffe9a0)); // lamp dot
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ vertexColors: true }));
      mesh.castShadow = false; mesh.receiveShadow = false; mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    // Status markers: small floating diamond above each station.
    const mg = new THREE.OctahedronGeometry(0.28);
    this.markers = new THREE.InstancedMesh(mg, new THREE.MeshBasicMaterial({ color: 0xffffff }), STATIONS.length);
    this.markers.castShadow = false; this.markers.matrixAutoUpdate = false;
    this.markers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.markers.frustumCulled = false;
    this.group.add(this.markers);
    this.refreshMarkers();
    game.gfx.scene.add(this.group);
    this.makePanel();
  }

  private makePanel() {
    const region = (this.game.hud as any)?.region?.('bc');
    if (!region) return;
    const el = document.createElement('div');
    el.style.cssText = 'pointer-events:none;text-align:center;font:700 14px system-ui;color:#ffe9a0;text-shadow:0 1px 3px #000;';
    el.style.display = 'none';
    region.appendChild(el);
    this.panel = el;
  }

  private setPanel(text: string) {
    if (!this.panel) return;
    if (text !== this.lastPanelText) {
      this.lastPanelText = text;
      this.panel.textContent = text;
      this.panel.style.display = text ? 'block' : 'none';
    }
  }

  private stationState(s: Station): 'fresh' | 'stocked' | 'done' {
    if (s.doneDay === this.day) return 'done';
    return s.stocked ? 'stocked' : 'fresh';
  }

  private refreshMarkers() {
    for (const s of this.stations) {
      const st = this.stationState(s);
      const active = st !== 'done';
      this.dummy.position.set(s.def.x, s.y + 3.1 + Math.sin(s.def.x) * 0.1, s.def.z);
      this.dummy.scale.setScalar(active ? 1 : 0.01);
      this.dummy.updateMatrix();
      this.markers.setMatrixAt(s.marker, this.dummy.matrix);
      this.markers.setColorAt(s.marker, new THREE.Color(st === 'stocked' ? 0x7ab648 : 0xffd94a));
    }
    this.markers.instanceMatrix.needsUpdate = true;
    if (this.markers.instanceColor) this.markers.instanceColor.needsUpdate = true;
    this.markersDirty = false;
  }

  private actFor(idx: number) {
    return () => {
      const s = this.stations[idx];
      if (!s || this.tending >= 0) return;
      const st = this.stationState(s);
      if (st === 'done') { this.game.hud.toast(s.def.name.toUpperCase(), 'tended already today — comes back tomorrow'); return; }
      if (st === 'fresh') {
        if (this.game.player.cash < STOCK_COST) { this.game.hud.toast('CARE STATION', 'need 5 dollars for food and water'); return; }
        this.game.bus.emit('cash', { amount: -STOCK_COST, reason: 'care station stock' });
        s.stocked = true;
        this.game.hud.toast(s.def.name.toUpperCase(), 'stocked — tend it for 3 rounds');
        this.markersDirty = true;
        return;
      }
      // stocked: begin tending
      this.tending = idx;
      this.roundProgress = 0;
      this.game.hud.toast(s.def.name.toUpperCase(), 'tending — stay at the station');
    };
  }

  update(dt: number) {
    // new in-game day: stations refill
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 1) {
      this.day++;
      for (const s of this.stations) { s.stocked = false; s.rounds = 0; }
      this.markersDirty = true;
    }
    this.prevTod = tod;

    const pp = this.game.player.position;
    let nearest = Infinity;
    for (const s of this.stations) {
      const d2 = (pp.x - s.def.x) ** 2 + (pp.z - s.def.z) ** 2;
      if (d2 < nearest * nearest) nearest = Math.sqrt(d2);
    }
    if (nearest > MAX_DIST) { this.setPanel(''); return; }
    this.group.visible = nearest <= MAX_DIST;
    if (this.markersDirty) this.refreshMarkers();

    // Tending: progress while standing at the station, on foot.
    if (this.tending >= 0) {
      const s = this.stations[this.tending];
      const dist = Math.hypot(pp.x - s.def.x, pp.z - s.def.z);
      if (dist > OFFER_R || this.game.player.vehicle || this.game.dead) {
        this.tending = -1;
        this.setPanel('');
      } else {
        this.roundProgress += dt;
        const pct = Math.min(100, Math.round((this.roundProgress / ROUND_TIME) * 100));
        this.setPanel(`${s.def.name} — tending ${s.rounds + 1} of ${ROUNDS} · ${pct}%`);
        if (this.roundProgress >= ROUND_TIME) {
          this.roundProgress = 0;
          s.rounds++;
          const pay = 40 + Math.floor(Math.random() * 51);
          this.game.bus.emit('cash', { amount: pay, reason: 'care station tending' });
          this.game.bus.emit('bark', { text: `${s.def.name} tended — thank you, caretaker`, position: pp, kind: 'care' });
          if (s.rounds >= ROUNDS) {
            s.doneDay = this.day;
            s.stocked = false; s.rounds = 0;
            s.favourUntil = this.game.time + FAVOUR_SECS;
            this.game.hud.toast(s.def.name.toUpperCase(), `district favour for 10 minutes · +${pay} dollars`);
            this.tending = -1;
            this.setPanel('');
            this.markersDirty = true;
          }
        }
        return;
      }
    }

    // Offers, only the nearest station, only on foot.
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    if (this.game.player.vehicle || this.game.dead) return;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.stations.length; i++) {
      const d = Math.hypot(pp.x - this.stations[i].def.x, pp.z - this.stations[i].def.z);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0 || bestD > OFFER_R) return;
    const s = this.stations[best];
    const label = this.stationState(s) === 'fresh'
      ? `${s.def.name} — stock food and water (5 dollars)`
      : this.stationState(s) === 'done'
        ? `${s.def.name} — tended today`
        : `${s.def.name} — tend the station`;
    if (label !== this.offerLabel) { this.offerLabel = label; }
    interact.offer({ id: 'caretaker-' + best, x: s.def.x, y: s.y + 1.2, z: s.def.z, r: OFFER_R, priority: 3, label, act: this.actFor(best) });
  }

  debug() {
    const pp = this.game.player.position;
    let visible = false;
    for (const s of this.stations) if (Math.hypot(pp.x - s.def.x, pp.z - s.def.z) <= MAX_DIST) { visible = true; break; }
    return {
      active: this.stations.some((s) => s.stocked || s.favourUntil > this.game.time),
      visible,
      stations: this.stations.filter((s) => this.stationState(s) === 'done').length,
      stocked: this.stations.filter((s) => s.stocked).length,
      tending: this.tending >= 0 ? this.tending : false,
      favour: this.stations.filter((s) => s.favourUntil > this.game.time).length,
    };
  }
}
