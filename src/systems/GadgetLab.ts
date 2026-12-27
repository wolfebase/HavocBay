/**
 * S403 - The Gadget Lab. Four roadside kiosks selling four unlockable
 * gadgets in order: grappling hook, propeller hat, remote drone camera
 * and sticky glove. Purchases persist in localStorage.
 * One merged kit mesh + one emissive sign mesh + one drone + one hat +
 * one hook line + one thrown-prop mesh. No per-frame allocation.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const KIOSKS: { x: number; z: number }[] = [
  { x: -41, z: -14 }, { x: 205, z: 41 }, { x: -205, z: -123 }, { x: 287, z: 205 },
];
const GADGETS = [
  { id: 'grapple', name: 'GRAPPLING HOOK', price: 250, desc: 'Q fires a 30 m hook - swing from the anchor' },
  { id: 'hat', name: 'PROPELLER HAT', price: 450, desc: 'Slow fall, hold Space to glide for 3 s' },
  { id: 'drone', name: 'DRONE CAMERA', price: 700, desc: 'Q launches a drone - W/A/S/D + Space fly it 60 m, 2 min' },
  { id: 'glove', name: 'STICKY GLOVE', price: 1000, desc: 'Q grabs and throws a nearby prop within 6 m' },
] as const;
const SIGN_COLS = [0x22d3ee, 0xff9f1c, 0xb388ff, 0x7CFC00];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class GadgetLab implements System {
  private group = new THREE.Group();
  private drone!: THREE.Mesh;
  private hat!: THREE.Group;
  private hatProp!: THREE.Mesh;
  private hook!: THREE.LineSegments;
  private thrown!: THREE.Mesh;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private owned: string[] = [];
  private equipped: string | null = null;
  private tethered = false; private tetherT = 0;
  private anchor = new THREE.Vector3();
  private glide = 3;
  private droneOn = false; private droneT = 0; private droneYaw = 0;
  private dronePos = new THREE.Vector3(); private droneHome = new THREE.Vector3();
  private holdT = 0; private throwVel = new THREE.Vector3(); private throwing = false;
  private dayKey = 0; private lastTod = 16;
  private roofPaid = new Set<string>();
  private wasVisible = false;
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).gadgets = this;
    try {
      const raw = localStorage.getItem('havocbay-gadgets');
      if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) this.owned = arr.filter((s) => typeof s === 'string' && GADGETS.some((g) => g.id === s)); }
    } catch { /* fresh start */ }
    const ui = document.getElementById('ui') ?? document.body;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    ui.appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #22d3ee;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    ui.appendChild(this.hud);
    this.buildKiosks(); this.buildGadgets();
    this.group.visible = false;
    this.group.name = 'gadget-lab';
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.equipped !== null || this.tethered || this.droneOn, visible: this.group.visible,
      owned: this.owned.length, equipped: this.equipped ?? 'none', tethered: this.tethered, drone: this.droneOn };
  }

  private save() { try { localStorage.setItem('havocbay-gadgets', JSON.stringify(this.owned)); } catch { /* private mode */ } }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.18;
  }

  private buildKiosks() {
    const kit: THREE.BufferGeometry[] = []; const signs: THREE.BufferGeometry[] = [];
    KIOSKS.forEach((k, ki) => {
      const gy = this.groundY(k.x, k.z), col = SIGN_COLS[ki];
      kit.push(part(new THREE.BoxGeometry(5, 0.25, 3.4), k.x, gy + 0.12, k.z, 0, 0, 0, 0x3a4150));
      kit.push(part(new THREE.BoxGeometry(4.4, 1.1, 0.25), k.x, gy + 0.55, k.z - 1.55, 0, 0, 0, 0x222833));
      kit.push(part(new THREE.BoxGeometry(4.4, 1.1, 0.25), k.x, gy + 0.55, k.z + 1.55, 0, 0, 0, 0x222833));
      kit.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), k.x - 2.1, gy + 1.3, k.z - 1.55, 0, 0, 0, 0x556070));
      kit.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), k.x + 2.1, gy + 1.3, k.z - 1.55, 0, 0, 0, 0x556070));
      kit.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), k.x - 2.1, gy + 1.3, k.z + 1.55, 0, 0, 0, 0x556070));
      kit.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), k.x + 2.1, gy + 1.3, k.z + 1.55, 0, 0, 0, 0x556070));
      kit.push(part(new THREE.BoxGeometry(5, 0.3, 3.8), k.x, gy + 2.75, k.z, 0, 0, 0, col));
      kit.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.6), k.x, gy + 0.45, k.z, 0, 0, 0, 0x9aa4b0)); // counter
      // display pedestals with one gadget prop each
      kit.push(part(new THREE.BoxGeometry(0.5, 0.9, 0.5), k.x - 1.4, gy + 1.4, k.z, 0, 0, 0, 0x333c4a));
      kit.push(part(new THREE.BoxGeometry(0.5, 0.9, 0.5), k.x, gy + 1.4, k.z, 0, 0, 0, 0x333c4a));
      kit.push(part(new THREE.BoxGeometry(0.5, 0.9, 0.5), k.x + 1.4, gy + 1.4, k.z, 0, 0, 0, 0x333c4a));
      kit.push(part(new THREE.CylinderGeometry(0.12, 0.12, 1.1, 8), k.x - 1.4, gy + 2.4, k.z, 0, 0, 0.6, 0xb8c0cc));
      kit.push(part(new THREE.CylinderGeometry(0.3, 0.35, 0.25, 10), k.x, gy + 1.95, k.z, 0, 0, 0, 0xff9f1c));
      kit.push(part(new THREE.BoxGeometry(0.7, 0.25, 0.5), k.x + 1.4, gy + 1.95, k.z, 0, 0, 0, 0xb388ff));
      // sign board (emissive, both flanks)
      signs.push(part(new THREE.BoxGeometry(4.2, 0.7, 0.15), k.x, gy + 2.35, k.z - 1.7, 0, 0, 0, col));
      signs.push(part(new THREE.BoxGeometry(4.2, 0.7, 0.15), k.x, gy + 2.35, k.z + 1.7, 0, 0, 0, col));
    });
    const merged = mergeGeometries(kit, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2, side: THREE.DoubleSide }));
      mesh.name = 'gadget-kiosks'; mesh.castShadow = false; mesh.matrixAutoUpdate = false; this.group.add(mesh);
    }
    const sm = mergeGeometries(signs, false);
    if (sm) {
      const mesh = new THREE.Mesh(sm, mats.basic({ vertexColors: true }));
      mesh.name = 'gadget-signs'; mesh.castShadow = false; mesh.matrixAutoUpdate = false; this.group.add(mesh);
    }
  }

  private buildGadgets() {
    // drone: body + 4 arms + rotors, one merged mesh
    const dp: THREE.BufferGeometry[] = [];
    dp.push(part(new THREE.BoxGeometry(0.5, 0.16, 0.5), 0, 0, 0, 0, 0, 0, 0x222833));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      dp.push(part(new THREE.BoxGeometry(0.55, 0.08, 0.12), sx * 0.4, 0.05, sz * 0.4, 0, sx * sz * 0.6, 0, 0x39414e));
      dp.push(part(new THREE.CylinderGeometry(0.22, 0.22, 0.03, 10), sx * 0.62, 0.12, sz * 0.62, 0, 0, 0, 0x9be8ff));
    }
    dp.push(part(new THREE.BoxGeometry(0.2, 0.12, 0.1), 0, -0.1, 0.3, 0, 0, 0, 0x11141a));
    const dm = mergeGeometries(dp, false) ?? new THREE.BoxGeometry(0.5, 0.2, 0.5);
    this.drone = new THREE.Mesh(dm, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.5 }));
    this.drone.name = 'gadget-drone'; this.drone.castShadow = false; this.drone.visible = false;
    this.group.add(this.drone);
    // propeller hat: cap + spinning prop on its own mesh
    const hp: THREE.BufferGeometry[] = [];
    hp.push(part(new THREE.SphereGeometry(0.22, 12, 8), 0, 0, 0, 0, 0, 0, 0xff9f1c));
    hp.push(part(new THREE.CylinderGeometry(0.24, 0.26, 0.06, 12), 0, -0.08, 0, 0, 0, 0, 0xff9f1c));
    const hm = mergeGeometries(hp, false) ?? new THREE.BoxGeometry(0.4, 0.2, 0.4);
    const cap = new THREE.Mesh(hm, mats.std({ vertexColors: true, roughness: 0.6 }));
    cap.castShadow = false;
    this.hatProp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.03, 0.08),
      mats.basic({ color: 0x9be8ff, transparent: true, opacity: 0.85 }));
    this.hatProp.position.y = 0.18; this.hatProp.castShadow = false;
    this.hat = new THREE.Group(); this.hat.add(cap, this.hatProp);
    this.hat.name = 'gadget-hat'; this.hat.visible = false; this.group.add(this.hat);
    // grapple line
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.hook = new THREE.LineSegments(hg, new THREE.LineBasicMaterial({ color: 0x9be8ff }));
    this.hook.name = 'gadget-hook'; this.hook.frustumCulled = false; this.hook.visible = false;
    this.group.add(this.hook);
    // thrown prop
    this.thrown = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7),
      mats.std({ color: 0x9a6a3c, roughness: 0.85 }));
    this.thrown.name = 'gadget-thrown'; this.thrown.castShadow = false; this.thrown.visible = false;
    this.group.add(this.thrown);
  }

  private nearestKiosk(): { k: (typeof KIOSKS)[number]; d: number } | null {
    const p = this.game.player.position; let best: { k: (typeof KIOSKS)[number]; d: number } | null = null;
    for (const k of KIOSKS) { const d = Math.hypot(p.x - k.x, p.z - k.z); if (!best || d < best.d) best = { k, d }; }
    return best;
  }

  private buyNext() {
    const g = this.game, next = GADGETS[this.owned.length];
    if (!next) { g.bus.emit('toast', { big: 'GADGET LAB', small: 'All 4 gadgets unlocked' }); return; }
    if (g.player.cash < next.price) { g.bus.emit('toast', { big: next.name, small: `Costs ${next.price} dollars - keep it in your pocket` }); return; }
    g.bus.emit('cash', { amount: -next.price, reason: 'gadget lab' });
    this.owned.push(next.id); this.save(); this.equipped = next.id;
    g.bus.emit('toast', { big: next.name + ' UNLOCKED', small: next.desc });
  }

  private equipNext() {
    if (!this.owned.length) return;
    const i = this.owned.indexOf(this.equipped ?? '');
    this.equipped = this.owned[(i + 1) % this.owned.length];
    const def = GADGETS.find((d) => d.id === this.equipped);
    if (def) this.game.bus.emit('toast', { big: def.name, small: def.desc });
  }

  private fireGrapple() {
    const g = this.game, p = g.player;
    if (this.tethered) { this.tethered = false; this.hook.visible = false; return; }
    const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    let best: THREE.Vector3 | null = null; let bd = 1e9;
    for (const r of g.city.baseJumpRoofs ?? []) {
      const dx = r.x - p.position.x, dz = r.z - p.position.z, d = Math.hypot(dx, dz);
      if (d < 32 && r.roofY > p.position.y + 3 && (dx * fx + dz * fz) / Math.max(0.1, d) > 0.3 && d < bd) { bd = d; best = this.tmp.set(r.x, r.roofY + 0.5, r.z); }
    }
    if (!best) best = this.tmp.set(p.position.x + fx * 20, p.position.y + 11, p.position.z + fz * 20);
    this.anchor.copy(best); this.tethered = true; this.tetherT = 0; this.hook.visible = true;
  }

  private fireDrone() {
    const g = this.game, p = g.player;
    if (this.droneOn) return;
    this.droneOn = true; this.droneT = 120;
    this.dronePos.copy(p.position); this.dronePos.y += 4;
    this.droneHome.copy(this.dronePos); this.droneYaw = p.facing;
    this.drone.visible = true;
    g.bus.emit('toast', { big: 'DRONE CAMERA LIVE', small: 'W/A/S/D fly - Space up - Shift down - 60 m, 2 min' });
  }

  private fireGlove() {
    const g = this.game, p = g.player;
    let best: THREE.Vector3 | null = null; let bd = 6;
    for (const pr of g.city.props) {
      const d = Math.hypot(pr.position.x - p.position.x, pr.position.z - p.position.z);
      if (d < bd) { bd = d; best = pr.position; }
    }
    if (!best) { g.bus.emit('toast', { big: 'STICKY GLOVE', small: 'No prop within 6 m to grab' }); return; }
    this.holdT = 0.45; this.throwing = false;
    this.thrown.position.set(best.x, Math.max(best.y, this.groundY(best.x, best.z) + 0.5), best.z);
    this.thrown.visible = true;
    this.game.shake += 0.01;
  }

  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string) { if (text === this.lastHud) return; this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    // new in-game day (timeOfDay wraps backwards)
    if (g.gfx.timeOfDay < this.lastTod) this.dayKey++;
    this.lastTod = g.gfx.timeOfDay;
    const near = this.nearestKiosk();
    const show = !!near && near.d <= 600;
    if (this.wasVisible !== show) { this.wasVisible = show; if (!this.equipped) this.group.visible = show; }
    if (this.equipped) this.group.visible = true;
    // roof bonus, checked whenever the player is airborne near a hero roof
    if (!p.vehicle && p.position.y > 6) {
      for (const r of g.city.baseJumpRoofs ?? []) {
        if (Math.hypot(p.position.x - r.x, p.position.z - r.z) < 3.5 && Math.abs(p.position.y - r.roofY) < 2.2) {
          const key = `${r.name}:${this.dayKey}`;
          if (!this.roofPaid.has(key)) {
            this.roofPaid.add(key);
            g.bus.emit('cash', { amount: 25, reason: 'grapple roof bonus' });
            g.bus.emit('toast', { big: 'ROOF BONUS', small: `${r.name} - +25 dollars (once per day)` });
          }
          break;
        }
      }
    }
    if (!p.vehicle && !g.dead) {
      if (near && near.d < 3.2) {
        this.setHint(this.owned.length >= GADGETS.length
          ? `GADGET LAB - all 4 unlocked (${this.equipped ?? 'none'} equipped)`
          : `E - Buy ${GADGETS[this.owned.length].name} for ${GADGETS[this.owned.length].price} dollars`);
        if (g.input.pressed('KeyE')) this.buyNext();
      } else if (this.owned.length) {
        this.setHint(this.equipped ? `${this.equipped.toUpperCase()} equipped - E switch - Q use` : 'E - equip a gadget');
        if (g.input.pressed('KeyE')) this.equipNext();
      } else this.setHint('');
      if (g.input.pressed('KeyQ') && this.equipped) {
        if (this.equipped === 'grapple') this.fireGrapple();
        else if (this.equipped === 'drone') this.fireDrone();
        else if (this.equipped === 'glove') this.fireGlove();
        else if (this.equipped === 'hat') this.game.bus.emit('toast', { big: 'PROPELLER HAT', small: 'Hold Space in the air to glide' });
      }
    } else if (!this.equipped) this.setHint('');
    // --- active gadget physics (player velocity is read by Player.update) ---
    if (this.tethered && !p.vehicle) {
      this.tetherT += dt;
      const dx = this.anchor.x - p.position.x, dy = this.anchor.y - p.position.y, dz = this.anchor.z - p.position.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 5 || this.tetherT > 3.5 || p.grounded) { this.tethered = false; this.hook.visible = false; }
      else {
        const pull = 15;
        p.velocity.x += (dx / d * pull - p.velocity.x) * Math.min(1, 6 * dt);
        p.velocity.y += (dy / d * pull - p.velocity.y) * Math.min(1, 6 * dt);
        p.velocity.z += (dz / d * pull - p.velocity.z) * Math.min(1, 6 * dt);
        const pos = this.hook.geometry.getAttribute('position') as THREE.BufferAttribute;
        pos.setXYZ(0, p.position.x, p.position.y + 1.1, p.position.z); pos.setXYZ(1, this.anchor.x, this.anchor.y, this.anchor.z);
        pos.needsUpdate = true;
      }
    }
    if (this.equipped === 'hat') {
      this.hat.visible = true;
      this.hat.position.set(p.position.x, p.position.y + 1.75, p.position.z);
      this.hatProp.rotation.y += dt * 30;
      if (p.grounded) this.glide = 3;
      else if (!p.vehicle) {
        if (p.velocity.y < -2.5) p.velocity.y = -2.5;
        if (g.input.down('Space') && this.glide > 0) { this.glide -= dt; if (p.velocity.y < 3.2) p.velocity.y = 3.2; }
      }
    } else this.hat.visible = false;
    if (this.droneOn) {
      this.droneT -= dt;
      this.droneYaw += ((g.input.down('KeyA') ? 1.6 : 0) - (g.input.down('KeyD') ? 1.6 : 0)) * dt;
      const f = g.input.down('KeyW') ? 1 : 0, b = g.input.down('KeyS') ? 1 : 0;
      this.dronePos.x += Math.sin(this.droneYaw) * (f - b) * 9 * dt;
      this.dronePos.z += Math.cos(this.droneYaw) * (f - b) * 9 * dt;
      if (g.input.down('Space')) this.dronePos.y += 5 * dt;
      if (g.input.down('ShiftLeft') || g.input.down('ShiftRight')) this.dronePos.y -= 5 * dt;
      const fromHome = Math.hypot(this.dronePos.x - this.droneHome.x, this.dronePos.z - this.droneHome.z);
      if (fromHome > 60) { this.dronePos.x = this.droneHome.x + (this.dronePos.x - this.droneHome.x) * (60 / fromHome); this.dronePos.z = this.droneHome.z + (this.dronePos.z - this.droneHome.z) * (60 / fromHome); }
      this.dronePos.y = THREE.MathUtils.clamp(this.dronePos.y, this.groundY(this.dronePos.x, this.dronePos.z) + 1.5, this.droneHome.y + 45);
      this.drone.position.copy(this.dronePos); this.drone.rotation.y = this.droneYaw;
      this.hudT -= dt;
      if (this.hudT <= 0) { this.hudT = 0.2; this.setHud(`DRONE CAM  ${Math.max(0, Math.ceil(this.droneT))}s  ·  ${Math.round(fromHome)} m out`); }
      if (this.droneT <= 0 || p.vehicle || g.dead) { this.droneOn = false; this.drone.visible = false; this.setHud(''); g.bus.emit('toast', { big: 'DRONE RETURNED', small: 'Camera feed ended' }); }
    } else if (!this.tethered) this.setHud('');
    if (this.holdT > 0) {
      this.holdT -= dt;
      this.thrown.position.set(p.position.x + Math.sin(p.facing) * 0.7, p.position.y + 1.1, p.position.z + Math.cos(p.facing) * 0.7);
      if (this.holdT <= 0 && !this.throwing) {
        this.throwing = true;
        this.throwVel.set(Math.sin(p.facing) * 11, 5.5, Math.cos(p.facing) * 11);
      }
    } else if (this.throwing) {
      this.throwVel.y -= 14 * dt;
      this.thrown.position.addScaledVector(this.throwVel, dt);
      this.thrown.rotation.x += dt * 9; this.thrown.rotation.z += dt * 6;
      if (this.thrown.position.y < this.groundY(this.thrown.position.x, this.thrown.position.z) + 0.35) {
        this.throwing = false; this.thrown.visible = false;
        (g as any).fx?.emit?.('debris', this.thrown.position, { count: 8, intensity: 0.4 });
        g.bus.emit('toast', { big: 'STICKY GLOVE', small: 'Prop launched' });
      }
    }
    if (near && near.d <= 600) g.frameBlips.push({ x: near.k.x, z: near.k.z, color: '#22d3ee', size: 1.2 });
  }
}
