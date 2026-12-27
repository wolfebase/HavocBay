/**
 * S343 - The Rooftop Solar Farm and Battery Yard. Up to three hero roofs
 * (Meridian Spire / Gemini A preferred, read at runtime from
 * city.baseJumpRoofs, never hardcoded heights; fallback deck on block
 * centre (41, -41)) each get 24 sun-tracking instanced solar panels, a
 * battery container, an inverter shed and a cleaning rail. Six
 * technicians run 07:00-19:00 routines (panels at dawn, inverters at
 * midday, batteries at dusk) and a day counter tracks grid export.
 * DO: E at a cleaning rail for a 5-minute repair shift - visit 6 marked
 * panels in order, A/D pick crack / soiling / wiring, hold E for 2 s
 * (wrong pick resets that panel) for 150-300 dollars. E at a battery
 * container for a 3-hit timing-bar charge: a clean run pays 50 dollars
 * and +10 HP. Panel edge glows stay lit at dusk. Panels one
 * InstancedMesh, sheds/containers one merged mesh, technicians one
 * InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const OPEN = 7, CLOSE = 19, SHIFT_TIME = 300, HOLD = 2;
const FAULTS = ['Crack', 'Soiling', 'Wiring'] as const;
const PANELS_PER_ROOF = 24, TECHS = 6, ROWS = 4, COLS = 6;
const DARK = 0x1d2b45, FRAME = 0x9aa6b0, STEEL = 0x6a7078, CONC = 0xa8a39a;
const YELLOW = 0xf2b705, ORANGE = 0xff7a1a, GREEN = 0x3cdc5a, CYAN = 0x38d8ff;

interface RoofSpot { name: string; x: number; z: number; y: number; }
interface PanelSpot { x: number; z: number; y: number; roof: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, 0, hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.34, 0.75, 0.34, -0.12, 0.38, 0, 0x2e3238), box(0.34, 0.75, 0.34, 0.12, 0.38, 0, 0x2e3238),
    box(0.62, 0.7, 0.36, 0, 1.1, 0, 0xffffff), box(0.18, 0.6, 0.18, -0.42, 1.1, 0, 0xdddddd),
    box(0.18, 0.6, 0.18, 0.42, 1.1, 0, 0xdddddd),
    part(new THREE.SphereGeometry(0.19, 8, 6), 0, 1.62, 0, 0, 0, 0, 0xd8b08a),
    part(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.68, 0, 0, 0, 0, YELLOW),
  ];
  return mergeGeometries(parts, false)!;
}

export class SolarFarm implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private panels!: THREE.InstancedMesh;
  private techs!: THREE.InstancedMesh;
  private glows!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private signMat!: THREE.MeshStandardMaterial;
  private roofs: RoofSpot[] = [];
  private spots: PanelSpot[] = [];
  private rails: { x: number; z: number; y: number }[] = [];
  private batteries: { x: number; z: number; y: number }[] = [];
  private techX = new Float32Array(TECHS);
  private techZ = new Float32Array(TECHS);
  private techY = new Float32Array(TECHS);
  private techPhase = new Float32Array(TECHS);
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Color();
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement;
  private pFill: HTMLDivElement; private pMark: HTMLDivElement;
  private mode: 'idle' | 'repair' | 'charge' = 'idle';
  private shiftLeft = 0; private repairIdx = 0; private order: number[] = [];
  private sel = 0; private hold = 0; private lastSel = -10;
  private chargeHits = 0; private chargeSweep = 0; private chargeDir = 1;
  private chargeCd = 0; private exported = 0; private lastDay = -1;
  private lastHint = ''; private lastBody = '';
  private visible = false;

  constructor(private game: Game) {
    (game as any).solarFarm = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8f6ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:470px;background:rgba(8,20,28,.92);border:1px solid #38d8ff;border-radius:10px;padding:12px 16px;color:#d8f6ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(56,216,255,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1d8fb0,#bff6ff)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#14242e;border:1px solid #38d8ff;border-radius:8px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.pickRoofs();
    this.build();
    this.root.name = 'solar-farm';
    this.game.gfx.scene.add(this.root);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.visible, panels: this.spots.length,
      repaired: this.mode === 'repair' ? this.repairIdx : 0, roofs: this.roofs.length,
      roof: this.roofs[0]?.name ?? 'none', exported: Math.round(this.exported), chargeHits: this.chargeHits,
      mode: this.mode, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private pickRoofs() {
    const all = (this.game.city.baseJumpRoofs ?? []).filter((r) => Number.isFinite(r.roofY) && r.roofY > 10);
    const pref = [/meridian/i, /gemini/i, /lattice/i, /helix/i].map((re) => all.find((r) => re.test(r.name))).filter((r): r is NonNullable<typeof r> => !!r);
    const seen = new Set<string>();
    for (const r of [...pref, ...all]) { if (!r || seen.has(r.name)) continue; seen.add(r.name); this.roofs.push({ name: r.name, x: r.x, z: r.z, y: r.roofY }); if (this.roofs.length >= 3) break; }
    if (!this.roofs.length) {
      let y = 0.12; try { const h = this.game.city.heightAt(41, -41); if (Number.isFinite(h)) y = h + 0.12; } catch { /* deck */ }
      this.roofs.push({ name: 'Fallback deck', x: 41, z: -41, y });
    }
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private setHint(text: string) { if (text !== this.lastHint) { this.hint.textContent = text; this.lastHint = text; } this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }
  private nearestRoofDist() {
    const p = this.game.player.position; let best = Infinity;
    for (const r of this.roofs) best = Math.min(best, Math.hypot(p.x - r.x, p.z - r.z));
    return best;
  }
  private onPrimary() {
    const r = this.roofs[0], p = this.game.player.position;
    return Math.abs(p.y - r.y) < 3 && Math.hypot(p.x - r.x, p.z - r.z) < 26;
  }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const kit: THREE.BufferGeometry[] = [];
    const glowPos: { x: number; y: number; z: number }[] = [];
    this.roofs.forEach((r, ri) => {
      // panel field: 6 cols x 4 rows, panel centres on a 2.6 x 2.6 grid offset to -z of centre
      for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) {
        const x = r.x - 7.5 + col * 3, z = r.z - 6 + row * 3.1;
        this.spots.push({ x, z, y: r.y, roof: ri });
        glowPos.push({ x, y: r.y + 0.55, z: z - 1.15 });
        // support legs + mounting frame under the tilted panel
        kit.push(box(0.12, 0.55, 0.12, x - 1, r.y + 0.28, z - 0.8, STEEL));
        kit.push(box(0.12, 0.55, 0.12, x + 1, r.y + 0.28, z - 0.8, STEEL));
        kit.push(box(0.12, 0.55, 0.12, x - 1, r.y + 0.28, z + 0.8, STEEL));
        kit.push(box(0.12, 0.55, 0.12, x + 1, r.y + 0.28, z + 0.8, STEEL));
        kit.push(box(2.3, 0.07, 0.12, x, r.y + 0.56, z - 1.05, FRAME));
      }
      // battery container (west), inverter shed (east), cleaning rail (south edge)
      const bat = { x: r.x - 10.5, z: r.z + 6.5, y: r.y };
      const shed = { x: r.x + 10.5, z: r.z + 6.5, y: r.y };
      this.batteries.push(bat); this.rails.push({ x: r.x, z: r.z + 10.2, y: r.y });
      kit.push(box(4.2, 2.4, 2.4, bat.x, r.y + 1.2, bat.z, ORANGE));
      kit.push(box(4.4, 0.16, 2.6, bat.x, r.y + 2.48, bat.z, 0xcccccc));
      for (let i = 0; i < 4; i++) kit.push(box(0.9, 0.5, 0.06, bat.x - 1.5 + i, r.y + 1.2, bat.z - 1.23, DARK));
      kit.push(box(0.08, 0.5, 0.08, bat.x - 1.9, r.y + 0.25, bat.z - 1.3, GREEN));
      kit.push(box(0.08, 0.5, 0.08, bat.x - 1.9, r.y + 0.25, bat.z + 1.3, GREEN));
      this.solid(bat.x, r.y, bat.z, 2.1, 1.2, 1.2);
      kit.push(box(3, 2.2, 2.4, shed.x, r.y + 1.1, shed.z, 0xd8d2c4));
      kit.push(box(3.3, 0.14, 2.7, shed.x, r.y + 2.27, shed.z, CYAN));
      kit.push(box(1.2, 1.9, 0.08, shed.x, r.y + 0.95, shed.z - 1.23, DARK));
      kit.push(box(0.5, 0.4, 0.08, shed.x - 0.9, r.y + 1.7, shed.z - 1.24, YELLOW));
      kit.push(box(0.5, 0.4, 0.08, shed.x + 0.9, r.y + 1.7, shed.z - 1.24, YELLOW));
      this.solid(shed.x, r.y, shed.z, 1.5, 1.1, 1.2);
      // cleaning rail: twin beams + trolley + hand cart along the south edge
      const rail = this.rails[ri];
      for (const sx of [-1, 1]) { kit.push(box(20, 0.12, 0.12, rail.x, r.y + 2.6, rail.z + sx * 0.55, STEEL)); kit.push(box(0.14, 2.6, 0.14, rail.x - 9.5, r.y + 1.3, rail.z + sx * 0.55, STEEL)); kit.push(box(0.14, 2.6, 0.14, rail.x + 9.5, r.y + 1.3, rail.z + sx * 0.55, STEEL)); }
      kit.push(box(1.6, 0.4, 1.4, rail.x, r.y + 2.42, rail.z, YELLOW));
      kit.push(box(1.2, 0.9, 0.9, rail.x - 4, r.y + 0.45, rail.z, ORANGE));
      kit.push(cyl(0.3, 0.3, 0.12, rail.x - 4.5, r.y + 0.3, rail.z - 0.4, DARK, 10, Math.PI / 2));
      kit.push(cyl(0.3, 0.3, 0.12, rail.x - 3.5, r.y + 0.3, rail.z - 0.4, DARK, 10, Math.PI / 2));
      kit.push(cyl(0.3, 0.3, 0.12, rail.x - 4.5, r.y + 0.3, rail.z + 0.4, DARK, 10, Math.PI / 2));
      kit.push(cyl(0.3, 0.3, 0.12, rail.x - 3.5, r.y + 0.3, rail.z + 0.4, DARK, 10, Math.PI / 2));
      // perimeter caution posts + cable tray from shed to battery
      for (let i = 0; i <= 8; i++) { const x = r.x - 10 + i * 2.5; kit.push(box(0.12, 0.9, 0.12, x, r.y + 0.45, r.z + 11.6, i % 2 ? YELLOW : DARK)); }
      kit.push(box(0.5, 0.16, 1.1, r.x, r.y + 0.1, r.z + 6.5, STEEL));
    });
    const kitMesh = new THREE.Mesh(mergeGeometries(kit)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    kitMesh.castShadow = true; kitMesh.receiveShadow = true; kitMesh.name = 'solarfarm-kit';
    kitMesh.frustumCulled = false;
    this.root.add(kitMesh);
    // panels: tilted frame + glass top in one geometry, sun tilt tracked per frame
    const panelParts: THREE.BufferGeometry[] = [
      box(2.2, 0.09, 1.5, 0, 0, 0, FRAME),
      box(2.0, 0.06, 1.3, 0, 0.06, 0, DARK),
      box(2.0, 0.02, 0.18, 0, 0.1, -0.4, 0x3a6a9a),
      box(2.0, 0.02, 0.18, 0, 0.1, 0.4, 0x3a6a9a),
    ];
    const panelGeo = mergeGeometries(panelParts)!;
    this.panels = new THREE.InstancedMesh(panelGeo, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.55 }), this.spots.length);
    this.panels.name = 'solarfarm-panels'; this.panels.castShadow = true; this.panels.frustumCulled = false;
    this.panels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.panels);
    // dusk edge glows: one small additive sprite per panel row edge
    this.glows = new THREE.InstancedMesh(new THREE.SphereGeometry(0.14, 6, 5),
      mats.basic({ color: 0x66d8ff, transparent: true, opacity: 0.9 }), glowPos.length);
    this.glows.name = 'solarfarm-glows'; this.glows.frustumCulled = false; this.glows.visible = false;
    glowPos.forEach((g, i) => { this.dummy.position.set(g.x, g.y, g.z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); this.glows.setMatrixAt(i, this.dummy.matrix); });
    this.glows.count = glowPos.length;
    this.root.add(this.glows);
    // technicians
    this.techs = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.75 }), TECHS);
    this.techs.name = 'solarfarm-techs'; this.techs.frustumCulled = false;
    this.techs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xf2b705, 0xff7a1a, 0x3cdc5a, 0x38a8d8, 0xe23b2e, 0xb478ff];
    for (let i = 0; i < TECHS; i++) {
      const r = this.roofs[i % this.roofs.length];
      this.techX[i] = r.x - 5 + i * 2; this.techZ[i] = r.z + 5; this.techY[i] = r.y;
      this.techPhase[i] = i * 1.7; this.tmp.setHex(cols[i]); this.techs.setColorAt(i, this.tmp);
    }
    if (this.techs.instanceColor) this.techs.instanceColor.needsUpdate = true;
    this.root.add(this.techs);
    this.folk = dressPeople(this.techs, 'worker', { trial: true, owner: this.techs });
    // day-counter sign on the primary roof
    const tex = canvasTex(760, 92, (g) => {
      g.fillStyle = '#0a1a24'; g.fillRect(0, 0, 760, 92);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#38d8ff'; g.shadowBlur = 16; g.fillStyle = '#d8f6ff'; g.fillText('ROOFTOP SOLAR FARM', 380, 48);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.35), this.signMat);
    sign.position.set(this.roofs[0].x, this.roofs[0].y + 3.1, this.roofs[0].z + 11.9); sign.name = 'solarfarm-sign';
    this.root.add(sign);
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.7),
      mats.basic({ color: 0xffe14a }));
    this.marker.name = 'solarfarm-marker'; this.marker.visible = false;
    this.root.add(this.marker);
    this.layoutPanels(0);
  }

  private layoutPanels(t: number) {
    // gentle sun tracking: tilt follows the hour, panels face south (-z edge)
    const tod = this.game.gfx.timeOfDay;
    const tilt = THREE.MathUtils.clamp((tod - 6) / 12, 0, 1);
    const rx = -0.25 - tilt * 0.35;
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      this.dummy.position.set(s.x, s.y + 0.62, s.z);
      this.dummy.rotation.set(rx, 0, Math.sin(t * 0.6 + i * 0.3) * 0.01);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.panels.setMatrixAt(i, this.dummy.matrix);
    }
    this.panels.instanceMatrix.needsUpdate = true;
  }

  private startRepair() {
    this.mode = 'repair'; this.shiftLeft = SHIFT_TIME; this.repairIdx = 0; this.sel = 0; this.hold = 0; this.lastSel = -10;
    const primary = this.spots.filter((s) => s.roof === 0);
    this.order = [0, 1, 2, 3, 4, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23].slice(0, 6);
    for (let i = this.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp; }
    void primary;
    this.showPanel('PANEL REPAIR SHIFT', 'Visit the 6 marked panels in order - A/D pick the fault, hold E for 2 s');
    this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: 'Follow the pulsing marker - 6 panels, 5 minutes' });
  }
  private endRepair(pay: boolean) {
    const done = this.repairIdx;
    this.mode = 'idle'; this.hold = 0; this.marker.visible = false; this.hidePanel();
    if (pay && done >= 6) {
      const amount = 150 + Math.round(Math.max(0, this.shiftLeft) / SHIFT_TIME * 150);
      this.game.bus.emit('cash', { amount, reason: 'solar panel repair shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `6 panels repaired - +${amount} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${done} of 6 panels - no payout` });
  }
  private updateRepair(dt: number, t: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0 || this.repairIdx >= 6) { this.endRepair(this.shiftLeft > 0); return; }
    const target = this.spots[this.order[this.repairIdx]];
    this.marker.visible = true;
    this.marker.position.set(target.x, target.y + 2.4 + Math.sin(t * 5) * 0.15, target.z);
    this.marker.rotation.y = t * 2; this.marker.rotation.x = t * 1.3;
    const near = this.onPrimary() && this.dist(target.x, target.z) < 2.6;
    if (this.game.input.pressed('KeyA') && t - this.lastSel > 0.2) { this.lastSel = t; this.sel = (this.sel + 2) % 3; }
    if (this.game.input.pressed('KeyD') && t - this.lastSel > 0.2) { this.lastSel = t; this.sel = (this.sel + 1) % 3; }
    const holding = this.game.input.down('KeyE');
    if (near && holding) {
      if (this.sel === this.repairIdx % 3) { this.hold = Math.min(HOLD, this.hold + dt); }
      else { this.hold = 0; if (Math.random() < dt * 3) this.game.shake = Math.max(this.game.shake, 0.008); }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hold >= HOLD) {
      this.hold = 0; this.repairIdx++;
      this.game.bus.emit('toast', { big: 'PANEL FIXED', small: `${FAULTS[(this.repairIdx - 1) % 3]} cleared - ${this.repairIdx} of 6` });
    }
    this.showPanel('PANEL REPAIR', `PANEL ${this.repairIdx + 1}/6: FAULT ${FAULTS[this.repairIdx % 3]} - SELECTED: ${FAULTS[this.sel]} - ${near ? (holding ? (this.sel === this.repairIdx % 3 ? 'REPAIRING' : 'WRONG FAULT') : 'HOLD E') : 'GO TO THE MARKER'} - ${Math.ceil(this.shiftLeft)} s`);
    this.pFill.style.width = `${(this.hold / HOLD * 100).toFixed(1)}%`;
    this.pMark.style.left = '50%';
  }

  private startCharge() {
    this.mode = 'charge'; this.chargeHits = 0; this.chargeSweep = 0; this.chargeDir = 1;
    this.showPanel('BATTERY CHARGE', 'Press E when the sweep is in the green zone - 3 clean hits');
    this.game.bus.emit('toast', { big: 'CHARGING', small: 'Hit E in the green zone, 3 times' });
  }
  private endCharge(ok: boolean) {
    this.mode = 'idle'; this.hidePanel();
    if (ok) {
      this.game.bus.emit('cash', { amount: 50, reason: 'solar battery charge' });
      this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'CHARGED', small: '+50 dollars, +10 HP - clean run' });
      this.chargeCd = 60;
    } else this.game.bus.emit('toast', { big: 'CHARGE MISSED', small: 'The sweep left the green zone' });
  }
  private updateCharge(dt: number) {
    this.chargeSweep += this.chargeDir * dt * 1.1;
    if (this.chargeSweep > 1) { this.chargeSweep = 1; this.chargeDir = -1; }
    if (this.chargeSweep < 0) { this.chargeSweep = 0; this.chargeDir = 1; }
    this.pFill.style.width = '0%';
    this.pMark.style.left = `${(this.chargeSweep * 100).toFixed(1)}%`;
    this.showPanel('BATTERY CHARGE', `HIT ${this.chargeHits}/3 - ${this.chargeSweep >= 0.45 && this.chargeSweep <= 0.62 ? 'IN THE GREEN - PRESS E' : 'WAIT FOR THE GREEN ZONE'}`);
    if (this.game.input.pressed('KeyE')) {
      if (this.chargeSweep >= 0.45 && this.chargeSweep <= 0.62) {
        this.chargeHits++;
        if (this.chargeHits >= 3) { this.endCharge(true); return; }
        this.game.shake = Math.max(this.game.shake, 0.01);
        this.game.bus.emit('toast', { big: 'CHARGE HIT', small: `${this.chargeHits} of 3` });
      } else this.endCharge(false);
    }
  }

  private updateTechs(dt: number, t: number) {
    const hour = this.game.gfx.timeOfDay;
    for (let i = 0; i < TECHS; i++) {
      const r = this.roofs[i % this.roofs.length];
      let tx: number, tz: number;
      if (hour >= 10 && hour < 16) { tx = r.x + 10.5; tz = r.z + 4; }        // inverters at midday
      else if (hour >= 16) { tx = r.x - 10.5; tz = r.z + 4; }                  // batteries at dusk
      else { tx = r.x - 7.5 + (i % 6) * 3; tz = r.z - 6 + Math.floor(i / 6) * 3.1; } // panels at dawn
      const dx = tx - this.techX[i], dz = tz - this.techZ[i], d = Math.hypot(dx, dz);
      if (d > 0.15) { const step = Math.min(d, 1.6 * dt); this.techX[i] += dx / d * step; this.techZ[i] += dz / d * step; }
      this.dummy.position.set(this.techX[i], this.techY[i] + Math.abs(Math.sin(t * 6 + this.techPhase[i])) * 0.05, this.techZ[i]);
      this.dummy.rotation.set(0, d > 0.15 ? Math.atan2(dx, dz) : Math.sin(t * 0.5 + this.techPhase[i]) * 0.4, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.techs.setMatrixAt(i, this.dummy.matrix);
    }
    this.techs.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time, tod = this.game.gfx.timeOfDay;
    const day = Math.floor(tod);
    if (day !== this.lastDay) { if (this.lastDay >= 0 && tod < this.lastDay) this.exported = 0; this.lastDay = day; }
    if (this.isOpen()) this.exported += dt * (14 + Math.sin(tod * 0.6) * 5);
    if (this.chargeCd > 0) this.chargeCd -= dt;
    const pDist = this.nearestRoofDist();
    const cam = this.game.gfx.camera.position;
    let cDist = Infinity; for (const r of this.roofs) cDist = Math.min(cDist, Math.hypot(cam.x - r.x, cam.z - r.z));
    this.visible = Math.min(pDist, cDist) < 1200;
    this.root.visible = this.visible;
    this.glows.visible = this.visible && this.game.gfx.night > 0.3;
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    if (this.visible && cDist < 700) this.layoutPanels(t);
    if (pDist > 600) { this.techs.visible = false; if (this.mode !== 'idle') { if (this.mode === 'repair') this.endRepair(false); else this.endCharge(false); } this.setHint(''); return; }
    this.techs.visible = this.isOpen();
    if (this.isOpen()) this.updateTechs(dt, t);
    if (this.mode === 'repair') { this.updateRepair(dt, t); this.setHint(''); return; }
    if (this.mode === 'charge') { this.updateCharge(dt); this.setHint(''); return; }
    if (!this.onPrimary() || this.game.player.vehicle) { this.setHint(''); return; }
    const rail = this.rails[0], bat = this.batteries[0];
    const nearRail = this.dist(rail.x, rail.z) < 3.2;
    const nearBat = this.dist(bat.x, bat.z) < 3.2;
    if (nearRail) this.setHint(this.isOpen() ? 'E - Start 5-minute panel repair shift' : `RAIL LOCKED - opens ${OPEN}:00`);
    else if (nearBat) this.setHint(this.chargeCd <= 0 ? 'E - Charge the battery (3 timing-bar hits)' : 'BATTERY - on cooldown');
    else this.setHint(this.dist(this.roofs[0].x, this.roofs[0].z) < 26 ? `${this.roofs[0].name} solar farm - ${Math.round(this.exported)} kWh exported today` : '');
    if (!this.game.input.pressed('KeyE')) return;
    if (nearRail && this.isOpen()) this.startRepair();
    else if (nearBat && this.chargeCd <= 0) this.startCharge();
  }
}
