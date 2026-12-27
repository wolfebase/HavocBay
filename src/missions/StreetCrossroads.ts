/**
 * S394 - Street Crossroads. A stranger, a choice, consequences.
 * Every 3-6 real minutes (first one after ~6 s) a marked stranger appears on a
 * nearby sidewalk: stranded motorist, lost child, suspicious briefcase,
 * protester, cat on a ledge, pickpocket, broken-bike courier or a musician.
 * Press E at the gold beacon for a DOM choice: help (paid, remembered), take
 * (paid more, +1 wanted star, victim marked) or pay a few dollars. Helpful
 * NPCs return to the same spot on a later in-game day and remember you:
 * a second help pays double, a second theft doubles the heat.
 * One merged marker mesh + one beam + one prop mesh + one reused
 * CharacterModel. No spawn indoors or while wanted is above 3 stars.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { interiorOcclusion } from '../world/Interiors';
import { CharacterModel, MODELS } from '../entities/CharacterModel';

interface EvDef {
  id: string; title: string; line: string;
  helpLabel: string; takeLabel: string; payLabel: string;
  helpMin: number; helpMax: number; takeMin: number; takeMax: number; pay: number;
}
interface Memory { type: string; x: number; z: number; day: number; helped: number; taken: number; }
interface LiveEvent { def: EvDef; x: number; z: number; y: number; yaw: number; left: number; mem: Memory | null; }

const DEFS: EvDef[] = [
  { id: 'motorist', title: 'Stranded motorist', line: 'Flat tyre, no jack, and the rain is coming. Please?', helpLabel: 'Change the tyre', takeLabel: 'Pocket the loose cash', payLabel: 'Pay for a tow call', helpMin: 40, helpMax: 70, takeMin: 90, takeMax: 140, pay: 10 },
  { id: 'child', title: 'Lost child', line: 'I am looking for Mummy. She said to stay by the lamppost...', helpLabel: 'Help find their parent', takeLabel: 'Take the sweets', payLabel: 'Buy them a snack', helpMin: 50, helpMax: 100, takeMin: 30, takeMax: 60, pay: 5 },
  { id: 'briefcase', title: 'Suspicious briefcase', line: 'It has not moved since the van left. Something inside hums.', helpLabel: 'Return it to the van', takeLabel: 'Open it and take the cash', payLabel: 'Pay the finder fee', helpMin: 60, helpMax: 100, takeMin: 150, takeMax: 220, pay: 15 },
  { id: 'protester', title: 'Protester with leaflets', line: 'Save the bay, one leaflet at a time. Take one?', helpLabel: 'Take leaflets and listen', takeLabel: 'Rip the stall down', payLabel: 'Donate to the cause', helpMin: 25, helpMax: 50, takeMin: 40, takeMax: 80, pay: 5 },
  { id: 'cat', title: 'Cat on a ledge', line: 'Mrrp. The ledge is high, the drop is worse. Help?', helpLabel: 'Rescue the cat', takeLabel: 'Take the cat home', payLabel: 'Pay the neighbour', helpMin: 50, helpMax: 90, takeMin: 120, takeMax: 180, pay: 10 },
  { id: 'pickpocket', title: 'Pickpocket mid-theft', line: 'One hand in a pocket, one eye on the crowd. Caught!', helpLabel: 'Chase the pickpocket', takeLabel: 'Pocket the victim instead', payLabel: 'Pay the victim', helpMin: 60, helpMax: 100, takeMin: 120, takeMax: 180, pay: 10 },
  { id: 'courier', title: 'Delivery driver, broken bike', line: 'Chain snapped three blocks from the drop. My shift is dying!', helpLabel: 'Fix the chain', takeLabel: 'Steal the parcel', payLabel: 'Pay for a replacement chain', helpMin: 40, helpMax: 80, takeMin: 110, takeMax: 160, pay: 10 },
  { id: 'musician', title: 'Musician asking for a coin', line: 'One song, if you will listen. The hat is right there.', helpLabel: 'Watch and sing along', takeLabel: 'Steal the tip jar', payLabel: 'Drop a coin in the hat', helpMin: 30, helpMax: 60, takeMin: 100, takeMax: 150, pay: 5 },
];
const KEY = 'havocbay-crossroads';
const MAX_DIST = 600, EVENT_SECS = 120, FIRST_DELAY = 6, MIN_GAP = 180, MAX_GAP = 360;

function coloured(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
}
function box(w: number, h: number, d: number, hex: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = coloured(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); return g;
}
function cyl(rt: number, rb: number, h: number, seg: number, hex: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = coloured(new THREE.CylinderGeometry(rt, rb, h, seg), hex); g.translate(x, y, z); return g;
}
function mergeParts(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const m = mergeGeometries(parts, false);
  if (!m) return null;
  const mesh = new THREE.Mesh(m, mats.unique({vertexColors: true, roughness: 0.65, metalness: 0.15 }));
  mesh.castShadow = false; mesh.receiveShadow = false;
  return mesh;
}
/** Small per-type prop, built fresh per event (rare) and disposed on resolve. */
function propFor(id: string): THREE.Mesh | null {
  let parts: THREE.BufferGeometry[] = [];
  switch (id) {
    case 'motorist':
      parts = [box(1.8, 0.55, 4.2, 0xb8452e, 0, 0.55, 0), box(1.5, 0.5, 2.0, 0x8a2f22, 0, 1.05, -0.3),
        cyl(0.34, 0.34, 0.22, 10, 0x222222, -0.85, 0.34, 1.35), cyl(0.34, 0.34, 0.22, 10, 0x222222, 0.85, 0.34, 1.35),
        cyl(0.34, 0.34, 0.22, 10, 0x222222, -0.85, 0.34, -1.35), cyl(0.18, 0.18, 0.12, 8, 0x777777, 0.95, 0.18, -1.35)];
      for (const w of parts.slice(2)) w.rotateZ(Math.PI / 2);
      break;
    case 'briefcase':
      parts = [box(0.62, 0.12, 0.42, 0x2e2a26, 0, 0.06, 0), box(0.62, 0.34, 0.42, 0x4a3a26, 0, 0.29, 0),
        box(0.3, 0.06, 0.06, 0xc9a227, 0, 0.5, 0), box(0.1, 0.1, 0.03, 0xd8d8d8, 0, 0.34, 0.22)];
      break;
    case 'cat':
      parts = [box(1.6, 0.28, 0.7, 0x9a958c, 0, 0.14, 0), box(0.42, 0.2, 0.55, 0xd98a3d, -0.3, 0.42, 0),
        box(0.18, 0.16, 0.18, 0xd98a3d, -0.3, 0.6, 0.28), cyl(0.03, 0.03, 0.5, 6, 0xd98a3d, 0.05, 0.5, -0.15)];
      parts[3].rotateX(0.7);
      break;
    case 'protester':
      parts = [box(1.4, 0.08, 0.6, 0x6b4a2e, 0, 0.9, 0), box(0.06, 0.9, 0.06, 0x8a6a44, -0.6, 0.45, 0), box(0.06, 0.9, 0.06, 0x8a6a44, 0.6, 0.45, 0),
        box(1.2, 0.5, 0.05, 0xe8e2d0, 0, 1.15, 0), box(0.4, 0.3, 0.3, 0xd8d8d8, 0.4, 0.15, 0.3)];
      break;
    case 'pickpocket':
      parts = [box(0.5, 0.12, 0.34, 0x3a5a8a, 0, 0.06, 0), box(0.34, 0.08, 0.26, 0xc9a227, 0, 0.16, 0), box(0.2, 0.2, 0.2, 0x8a2f22, 0.45, 0.1, 0.2)];
      break;
    case 'courier':
      parts = [cyl(0.32, 0.32, 0.07, 10, 0x222222, -0.55, 0.32, 0), cyl(0.32, 0.32, 0.07, 10, 0x222222, 0.55, 0.32, 0),
        box(0.08, 0.08, 0.95, 0x888888, 0, 0.45, 0), box(0.5, 0.4, 0.5, 0xc9a227, 0, 0.62, -0.35), cyl(0.05, 0.05, 0.5, 6, 0x444444, 0, 0.75, 0)];
      for (const w of parts.slice(0, 2)) w.rotateX(Math.PI / 2);
      break;
    case 'musician':
      parts = [box(1.0, 0.08, 0.42, 0x8a6a2e, 0, 0.04, 0), box(0.5, 0.35, 0.1, 0x8a5a34, 0.15, 0.35, 0),
        box(0.35, 0.06, 0.3, 0xd8c86a, -0.3, 0.08, 0.1)];
      break;
    default: // lost child: a small sweets bag by the kerb
      parts = [box(0.3, 0.4, 0.16, 0x39e6ff, 0, 0.2, 0), box(0.34, 0.06, 0.2, 0xff5a7a, 0, 0.44, 0)];
  }
  return mergeParts(parts);
}

export class StreetCrossroads implements System {
  private group = new THREE.Group();
  private marker!: THREE.Mesh;
  private beam!: THREE.Mesh;
  private beamMat!: THREE.MeshBasicMaterial;
  private prop: THREE.Mesh | null = null;
  private npcs: (CharacterModel | null)[] = [null, null];
  private npcIdx = 0;
  private event: LiveEvent | null = null;
  private spawnTimer = FIRST_DELAY;
  private memory: Memory[] = [];
  private day = 0; private prevTod = 0;
  private choices = 0; private helped = 0; private taken = 0;
  private menuOpen = false; private markUntil = 0; private markX = 0; private markZ = 0;
  private menu: HTMLDivElement; private titleEl: HTMLDivElement; private lineEl: HTMLDivElement;
  private buttons: HTMLButtonElement[] = [];
  private wasActive = false;

  constructor(private game: Game) {
    (game as any).crossroads = this;
    this.prevTod = game.gfx.timeOfDay;
    try { this.memory = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Memory[]; } catch { this.memory = []; }
    if (!Array.isArray(this.memory)) this.memory = [];

    // marker: ground ring + posts + floating diamond (one merged mesh) + additive beam
    const parts = [
      coloured(new THREE.TorusGeometry(1.7, 0.09, 6, 28), 0xffc93c).rotateX(Math.PI / 2).translate(0, 0.14, 0),
      box(0.14, 1.35, 0.14, 0xffe9a8, -1.4, 0.67, -1.4), box(0.14, 1.35, 0.14, 0xffe9a8, 1.4, 0.67, -1.4),
      box(0.14, 1.35, 0.14, 0xffe9a8, -1.4, 0.67, 1.4), box(0.14, 1.35, 0.14, 0xffe9a8, 1.4, 0.67, 1.4),
      coloured(new THREE.OctahedronGeometry(0.48), 0xffd94d).translate(0, 2.7, 0),
    ];
    const marker = mergeParts(parts);
    if (marker) {
      (marker.material as THREE.MeshStandardMaterial).emissive = new THREE.Color(0xffaa00);
      (marker.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.55;
      this.marker = marker;
    } else this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.6, 0.4), mats.basic({color: 0xffc93c }));
    this.beamMat = mats.uniqueBasic({color: 0xffd94d, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.7, 2.6, 10, 1, true), this.beamMat);
    this.beam.position.y = 1.3; this.beam.renderOrder = 5;
    this.group.add(this.marker, this.beam);
    this.group.visible = false; this.group.name = 'street-crossroads';
    game.gfx.scene.add(this.group);

    const host = game.hud?.region?.('bc') ?? (document.getElementById('ui') ?? document.body);
    this.menu = document.createElement('div');
    this.menu.style.cssText = 'pointer-events:auto;font-family:Rajdhani,sans-serif;color:#ffe9c8;background:rgba(8,13,20,.88);border:1px solid rgba(255,201,60,.7);border-radius:12px;padding:12px 14px;margin:10px auto;max-width:520px;text-align:left;display:none;box-shadow:0 0 24px rgba(255,170,0,.25)';
    this.titleEl = document.createElement('div');
    this.titleEl.style.cssText = 'font-size:22px;font-weight:700;letter-spacing:2px;color:#ffd94d';
    this.lineEl = document.createElement('div');
    this.lineEl.style.cssText = 'font-size:16px;opacity:.92;margin:4px 0 10px;line-height:1.3';
    this.menu.append(this.titleEl, this.lineEl);
    for (let i = 0; i < 4; i++) {
      const b = document.createElement('button');
      b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:8px 10px;font-family:inherit;font-size:17px;font-weight:700;letter-spacing:1px;color:#1a1400;background:#ffc93c;border:none;border-radius:8px;cursor:pointer;text-align:left';
      const idx = i;
      b.addEventListener('click', () => this.resolve(idx));
      this.menu.appendChild(b); this.buttons.push(b);
    }
    host.appendChild(this.menu);
  }

  debug() {
    return { active: this.event !== null, visible: this.group.visible, event: this.event?.def.id ?? null, choices: this.choices, helped: this.helped, taken: this.taken };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private saveMemory() {
    try { localStorage.setItem(KEY, JSON.stringify(this.memory.slice(-16))); } catch { /* private mode */ }
  }
  private findMemory(def: EvDef, x: number, z: number): Memory | null {
    for (const m of this.memory) if (m.type === def.id && Math.hypot(m.x - x, m.z - z) < 8) return m;
    return null;
  }
  private pickSpot(): { x: number; z: number } | null {
    const p = this.game.player.position;
    for (let tries = 0; tries < 10; tries++) {
      const a = Math.random() * Math.PI * 2, d = 25 + Math.random() * 55;
      let x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
      if (Math.random() < 0.5) { z = City.snapRoad(z); x += (Math.random() < 0.5 ? -1 : 1) * 11.5; }
      else { x = City.snapRoad(x); z += (Math.random() < 0.5 ? -1 : 1) * 11.5; }
      x = THREE.MathUtils.clamp(x, -450, 450); z = THREE.MathUtils.clamp(z, -450, 450);
      const dist = Math.hypot(x - p.x, z - p.z);
      if (dist >= 20 && dist <= 85 && Number.isFinite(this.ground(x, z))) return { x, z };
    }
    return { x: -41 + 11.5, z: -41 };
  }
  private ensureNpc(): CharacterModel {
    let npc = this.npcs[this.npcIdx];
    if (!npc) {
      const def = this.npcIdx === 0 ? MODELS.man : MODELS.woman;
      const ph = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 1.25, 8), mats.std({color: 0x8a6a4a, roughness: 0.8 }));
      body.position.y = 0.85; const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), mats.std({color: 0xd8a880, roughness: 0.8 }));
      head.position.y = 1.72; ph.add(body, head);
      npc = new CharacterModel(def, ph);
      this.npcs[this.npcIdx] = npc;
      this.game.gfx.scene.add(npc.object);
    }
    return npc;
  }
  private startEvent(def: EvDef, x: number, z: number) {
    this.npcIdx = 1 - this.npcIdx;
    const npc = this.ensureNpc();
    const y = this.ground(x, z);
    this.event = { def, x, z, y, yaw: Math.atan2(this.game.player.position.x - x, this.game.player.position.z - z), left: EVENT_SECS, mem: this.findMemory(def, x, z) };
    this.group.position.set(x, y, z); this.group.visible = true;
    this.prop?.geometry.dispose(); this.prop?.parent?.remove(this.prop); this.prop = null;
    const prop = propFor(def.id);
    if (prop) { prop.position.set(1.1, 0, 0.6); prop.rotation.y = this.event.yaw; this.group.add(prop); this.prop = prop; }
    npc.object.position.set(x - 1.1, y, z); npc.object.rotation.y = this.event.yaw; npc.object.visible = true;
    try { npc.play('idle', 0); } catch { /* clips not loaded yet */ }
    this.game.frameBlips.push({ x, z, color: '#ffc93c', size: 14 });
    this.game.bus.emit('toast', { big: def.title.toUpperCase(), small: 'A gold beacon marks a stranger nearby. Press E to choose.' });
    this.game.bus.emit('bark', { text: def.line, position: new THREE.Vector3(x, y + 1.6, z), kind: 'crossroads' });
  }
  private endEvent() {
    this.event = null; this.menuOpen = false; this.menu.style.display = 'none'; this.group.visible = false;
    this.prop?.geometry.dispose(); this.prop?.parent?.remove(this.prop); this.prop = null;
    for (const n of this.npcs) if (n) n.object.visible = false;
    this.spawnTimer = MIN_GAP + Math.random() * (MAX_GAP - MIN_GAP);
  }
  private openMenu() {
    if (!this.event) return;
    const ev = this.event, d = ev.def;
    this.menuOpen = true;
    this.titleEl.textContent = `? ${d.title.toUpperCase()}${ev.mem && ev.mem.helped + ev.mem.taken > 0 ? ' - they remember you' : ''}`;
    this.lineEl.textContent = d.line;
    const labels = [`1. ${d.helpLabel} - earn ${d.helpMin}-${d.helpMax} dollars${ev.mem?.helped ? ' (double: remembered!)' : ''}`,
      `2. ${d.takeLabel} - earn more, +1 wanted star`, `3. ${d.payLabel} - pay ${d.pay} dollars`, '4. Walk away - ignore'];
    this.buttons.forEach((b, i) => { b.textContent = labels[i]; b.disabled = i === 2 && this.game.player.cash < d.pay; b.style.opacity = b.disabled ? '0.45' : '1'; });
    this.menu.style.display = 'block';
  }
  private resolve(choice: number) {
    const ev = this.event; if (!ev) return;
    const d = ev.def, p = this.game.player;
    this.choices++;
    if (choice === 0) {
      this.helped++;
      const twice = ev.mem !== null && ev.mem.helped > 0;
      const amt = Math.round((d.helpMin + Math.random() * (d.helpMax - d.helpMin)) * (twice ? 2 : 1));
      this.game.bus.emit('cash', { amount: amt, reason: `helped: ${d.id}` });
      p.health = Math.min(100, p.health + 5);
      this.game.bus.emit('toast', { big: 'YOU HELPED', small: twice ? `They remember your kindness. +${amt} dollars (double!)` : `+${amt} dollars. They will remember this spot.` });
      this.record(ev, true, false);
    } else if (choice === 1) {
      this.taken++;
      const repeat = ev.mem !== null && ev.mem.taken > 0;
      const amt = Math.round(d.takeMin + Math.random() * (d.takeMax - d.takeMin));
      this.game.bus.emit('cash', { amount: amt, reason: `took from: ${d.id}` });
      this.game.bus.emit('crime', { kind: `crossroads-${d.id}`, heat: repeat ? 200 : 100, position: new THREE.Vector3(ev.x, ev.y + 1, ev.z) });
      this.markUntil = this.game.time + 10; this.markX = ev.x; this.markZ = ev.z;
      this.game.bus.emit('toast', { big: 'TAKEN - AND MARKED', small: repeat ? `Second theft here: double heat. +${amt} dollars` : `+${amt} dollars. +1 wanted star. The victim is marked.` });
      this.record(ev, false, true);
    } else if (choice === 2) {
      if (p.cash < d.pay) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Paying costs ${d.pay} dollars` }); return; }
      this.game.bus.emit('cash', { amount: -d.pay, reason: `paid: ${d.id}` });
      p.health = Math.min(100, p.health + 10);
      this.game.bus.emit('toast', { big: 'PAID WITH A SMILE', small: `${d.pay} dollars well spent. +10 health` });
      this.record(ev, false, false, true);
    } else {
      this.game.bus.emit('toast', { big: 'WALKED AWAY', small: 'Some streets keep their secrets.' });
      this.record(ev, false, false);
    }
    this.endEvent();
  }
  private record(ev: LiveEvent, helped: boolean, taken: boolean, paid = false) {
    let m = ev.mem;
    if (!m) { m = { type: ev.def.id, x: ev.x, z: ev.z, day: this.day, helped: 0, taken: 0 }; this.memory.push(m); }
    if (helped) m.helped++; if (taken) m.taken++;
    m.day = this.day; void paid;
    this.saveMemory();
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const tod = g.gfx.timeOfDay;
    if (tod < this.prevTod) this.day++;
    this.prevTod = tod;

    if (this.menuOpen && (!this.event || Math.hypot(p.position.x - this.event.x, p.position.z - this.event.z) > 8 || p.vehicle)) {
      this.menuOpen = false; this.menu.style.display = 'none';
    }
    if (this.menuOpen) {
      if (g.input.pressed('Digit1')) this.resolve(0);
      else if (g.input.pressed('Digit2')) this.resolve(1);
      else if (g.input.pressed('Digit3')) this.resolve(2);
      else if (g.input.pressed('Digit4')) this.resolve(3);
      return;
    }

    if (this.event) {
      const ev = this.event;
      ev.left -= dt;
      const d = Math.hypot(p.position.x - ev.x, p.position.z - ev.z);
      if (ev.left <= 0 || d > MAX_DIST || g.dead) { this.endEvent(); return; }
      const t = g.time;
      this.group.position.y = ev.y + Math.sin(t * 2.2) * 0.08;
      this.group.rotation.y += dt * 0.4;
      this.beamMat.opacity = 0.13 + Math.sin(t * 3.1) * 0.05;
      const npc = this.npcs[this.npcIdx];
      if (npc) {
        npc.object.position.set(ev.x - 1.1, ev.y, ev.z);
        if (d < 6) npc.object.rotation.y = Math.atan2(p.position.x - ev.x, p.position.z - ev.z);
        npc.update(dt);
      }
      g.frameBlips.push({ x: ev.x, z: ev.z, color: '#ffc93c', size: 14 });
      if (t < this.markUntil) g.frameBlips.push({ x: this.markX, z: this.markZ, color: '#ff4444', size: 10 });
      const dist = Math.hypot(p.position.x - ev.x, p.position.z - ev.z);
      const interact: any = (g as any).interact;
      if (dist < 3.2 && !p.vehicle && !g.dead) {
        if (interact && typeof interact.offer === 'function') interact.offer({ id: 'crossroads', x: ev.x, y: ev.y + 1, z: ev.z, r: 3.2, priority: 3, label: `${ev.def.title} - choose how to respond`, act: () => this.openMenu() });
        else if (g.input.pressed('KeyE')) this.openMenu();
      }
      this.wasActive = true;
      return;
    }

    this.wasActive = false;
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0) return;
    // never indoors, never while wanted is above 3, never while driving
    if (g.dead || p.vehicle || (g.wanted?.level ?? 0) > 3) { this.spawnTimer = 15; return; }
    try { if (interiorOcclusion().inside) { this.spawnTimer = 15; return; } } catch { /* occlusion unavailable */ }
    // a remembered stranger returns on a later day, near where you left them
    const returning = this.memory.filter((m) => m.day < this.day && Math.hypot(m.x - p.position.x, m.z - p.position.z) < 150);
    if (returning.length && Math.random() < 0.4) {
      const m = returning[Math.floor(Math.random() * returning.length)];
      const def = DEFS.find((d) => d.id === m.type);
      if (def) { this.startEvent(def, m.x, m.z); return; }
    }
    const def = DEFS[Math.floor(Math.random() * DEFS.length)];
    const spot = this.pickSpot();
    if (!spot) { this.spawnTimer = 30; return; }
    this.startEvent(def, spot.x, spot.z);
  }
}
