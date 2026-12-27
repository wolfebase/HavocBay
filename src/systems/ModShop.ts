/**
 * S434 [E3] - Bayside Customs: two drive-in mod garages (Rust Docks + Palm Flats).
 * Drive in under 8 km/h, press E, and fit engine / brakes / tyres / armour /
 * underglow / tint / plate to the car you are driving. Mods apply immediately
 * (powerScale, cloned-spec grip, health cap, brake impulse) and persist per
 * vehicle kind in game.profile namespace 'garage'. One merged shell mesh +
 * one instanced sign mesh for both shops; one additive glow plane per modded car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { glowFitted, glowShows, layUnderCar } from '../fx/UnderCar';
import { inBuilding } from '../ai/Cover';

interface ModState {
  engine: number; brakes: number; tyres: number; armour: number;
  glow: number; tint: number; plate: string;
}

const SHOP_SPOTS: { x: number; z: number; rot: number }[] = [
  { x: -246, z: 164, rot: 0 },
  { x: 328, z: -246, rot: Math.PI },
];
const GLOW_COLOURS = [0xff2244, 0xff8800, 0xffe600, 0x33ff66, 0x00e5ff, 0x3366ff, 0xcc33ff, 0xffffff];
const GLOW_NAMES = ['RED', 'ORANGE', 'AMBER', 'GREEN', 'CYAN', 'BLUE', 'PURPLE', 'WHITE'];
const MAX_ENGINE = 4, MAX_SMALL = 3;

function emptyMods(): ModState {
  return { engine: 0, brakes: 0, tyres: 0, armour: 0, glow: -1, tint: 0, plate: '' };
}

function colouredBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, color: number, x: number, y: number, z: number, rotY: number): void {
  const geo = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.applyMatrix4(new THREE.Matrix4().makeRotationY(rotY).setPosition(x, y, z));
  parts.push(geo);
}

export class ModShop implements System {
  private game: Game;
  private group = new THREE.Group();
  private shops: { x: number; z: number; rot: number }[] = [];
  private glowMats: THREE.MeshBasicMaterial[] = [];
  private glowGeo = new THREE.PlaneGeometry(4.6, 2.8);
  private glows = new Map<Vehicle, THREE.Mesh>();
  private panel!: HTMLDivElement;
  private listEl!: HTMLDivElement;
  private headEl!: HTMLDivElement;
  private open = false;
  private vehicle: Vehicle | null = null;
  private sel = 0;
  private mode: 'main' | 'glow' | 'plate' = 'main';
  private plateDraft = '';
  private plateOrig = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).modShop = this;
    this.shops = SHOP_SPOTS.filter((s) => !this.blocked(s.x, s.z));
    if (this.shops.length === 0) this.shops = SHOP_SPOTS.slice();
    this.buildShops();
    this.buildPanel();
    document.addEventListener('keydown', this.onKey, true);
  }

  private blocked(x: number, z: number): boolean {
    return inBuilding(this.game, x, z) || inBuilding(this.game, x + 4, z + 5)
      || inBuilding(this.game, x - 4, z + 5) || inBuilding(this.game, x + 4, z - 5)
      || inBuilding(this.game, x - 4, z - 5);
  }

  private buildShops(): void {
    const parts: THREE.BufferGeometry[] = [];
    const signMats: THREE.Matrix4[] = [];
    for (const shop of this.shops) {
      const t = new THREE.Matrix4().makeRotationY(shop.rot).setPosition(shop.x, 0, shop.z);
      const add = (w: number, h: number, d: number, c: number, lx: number, ly: number, lz: number) => {
        const geo = new THREE.BoxGeometry(w, h, d);
        const col = new THREE.Color(c);
        const n = geo.attributes.position.count;
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
        geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
        const local = new THREE.Matrix4().makeRotationY(0).setPosition(lx, ly, lz);
        geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(t, local));
        parts.push(geo);
      };
      add(10.4, 0.18, 12.4, 0x3a4046, 0, 0.09, 0); // floor slab
      add(10, 4, 0.3, 0x2f6f6a, 0, 2, -5.85); // back wall
      add(0.3, 4, 12, 0x2f6f6a, -4.85, 2, 0); // side walls
      add(0.3, 4, 12, 0x2f6f6a, 4.85, 2, 0);
      add(10.6, 0.3, 12.6, 0x22262b, 0, 4.15, 0); // roof
      add(0.4, 4, 0.4, 0x8a929a, -3.9, 2, 6); // roller-door posts
      add(0.4, 4, 0.4, 0x8a929a, 3.9, 2, 6);
      add(7.4, 3.6, 0.15, 0xb9c0c7, 0, 1.8, 6); // roller door
      for (let i = 0; i < 5; i++) add(7.4, 0.12, 0.18, 0x5a646d, 0, 0.5 + i * 0.72, 6.05); // slats
      add(5, 0.1, 8, 0xd8b13a, 0, 0.22, 0); // lift pad
      for (const lz of [-3, 0, 3]) add(8, 0.08, 0.4, 0xd8fbff, 0, 3.95, lz); // strip lights
      add(0.08, 0.2, 11, 0x22d3ee, -4.7, 3.6, 0); // neon side strips
      add(0.08, 0.2, 11, 0x22d3ee, 4.7, 3.6, 0);
      add(2.4, 1.1, 0.6, 0x7a4a28, -3.2, 0.55, -5.4); // tool cabinets
      add(2.4, 1.1, 0.6, 0x7a4a28, 3.2, 0.55, -5.4);
      for (let i = 0; i < 3; i++) add(1.2, 0.45, 1.2, i % 2 ? 0x151515 : 0x2a2a2a, -3.2, 0.32 + i * 0.48, 3.4); // tyre stack
      add(10.6, 0.15, 2, 0x8a2f3a, 0, 3.6, 7.2); // awning
      signMats.push(new THREE.Matrix4().multiplyMatrices(t, new THREE.Matrix4().makeRotationY(0).setPosition(0, 4.55, 6.15)));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = false; mesh.name = 'modshop-shells';
      this.group.add(mesh);
    }
    // One instanced sign for both shops, shared canvas texture.
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 128;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#06121c'; ctx.fillRect(0, 0, 1024, 128);
    ctx.font = '900 64px Rajdhani, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 26; ctx.fillStyle = '#bffcff';
    ctx.fillText('BAYSIDE CUSTOMS', 512, 66);
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
    const signs = new THREE.InstancedMesh(new THREE.PlaneGeometry(8, 1.1), new THREE.MeshBasicMaterial({ map: tex }), Math.max(1, signMats.length));
    for (let i = 0; i < signMats.length; i++) signs.setMatrixAt(i, signMats[i]);
    signs.instanceMatrix.needsUpdate = true;
    signs.castShadow = false; signs.name = 'modshop-signs';
    this.group.add(signs);
    for (const c of GLOW_COLOURS) {
      this.glowMats.push(new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    }
    this.group.name = 'modshop';
    this.game.gfx.scene.add(this.group);
  }

  private buildPanel(): void {
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,92vw);' +
      'background:rgba(6,14,20,.92);border:1px solid rgba(34,211,238,.7);border-radius:12px;padding:18px 20px;' +
      'font-family:Rajdhani,system-ui,sans-serif;color:#eafcff;z-index:60;display:none;box-shadow:0 0 40px rgba(34,211,238,.35);';
    this.headEl = document.createElement('div');
    this.headEl.style.cssText = 'font-size:26px;font-weight:700;letter-spacing:.08em;color:#7ff3ff;margin-bottom:4px;';
    this.headEl.textContent = 'BAYSIDE CUSTOMS';
    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:14px;opacity:.75;margin-bottom:12px;';
    hint.textContent = 'W / S select · Enter buy · Esc leave';
    this.listEl = document.createElement('div');
    this.listEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;font-size:18px;';
    this.panel.appendChild(this.headEl);
    this.panel.appendChild(hint);
    this.panel.appendChild(this.listEl);
    document.body.appendChild(this.panel);
  }

  private stateOf(v: Vehicle): ModState {
    const saved = (this.game as any).profile?.get('garage', v.kind, null) as ModState | null;
    if (saved && typeof saved.engine === 'number') return { ...emptyMods(), ...saved };
    const live = v.userData.mods as ModState | undefined;
    return live ? { ...live } : emptyMods();
  }

  private applyMods(v: Vehicle, s: ModState): void {
    if (s.engine > 0) {
      if (v.userData.basePower === undefined) v.userData.basePower = (v as any).powerScale ?? 1;
      (v as any).powerScale = v.userData.basePower * Math.pow(1.08, s.engine);
    }
    if (s.tyres > 0) {
      if (!v.userData.modSpec) {
        v.userData.modSpec = { ...v.spec };
        v.userData.baseGrip = v.spec.grip;
        v.spec = v.userData.modSpec;
      }
      v.spec.grip = v.userData.baseGrip * Math.pow(1.05, s.tyres);
    }
    if (s.armour > 0) {
      const maxHp = 100 * Math.pow(1.15, s.armour);
      const prev = (v.userData.mods as ModState | undefined)?.armour ?? 0;
      (v as any).armourMax = maxHp;
      if (s.armour > prev) v.health = Math.min(maxHp, Math.max(v.health, 0) * Math.pow(1.15, s.armour - prev));
    }
    v.userData.mods = { ...s };
    this.syncGlow(v);
    if ((this.game as any).profile) (this.game as any).profile.set('garage', v.kind, { ...s });
  }

  private syncGlow(v: Vehicle): void {
    const s = v.userData.mods as ModState | undefined;
    let mesh = this.glows.get(v);
    if (!s || s.glow < 0) {
      if (mesh) { this.game.gfx.scene.remove(mesh); this.glows.delete(v); }
      return;
    }
    if (!mesh) {
      mesh = new THREE.Mesh(this.glowGeo, this.glowMats[0]);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 2;
      this.game.gfx.scene.add(mesh);
      this.glows.set(v, mesh);
    }
    mesh.material = this.glowMats[s.glow];
  }

  private charge(price: number): boolean {
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `need ${price} dollars`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason: 'modshop' });
    return true;
  }

  private rows(): { label: string; price: number; maxed: boolean; kind: string }[] {
    const v = this.vehicle; if (!v) return [];
    const s = this.stateOf(v);
    const row = (kind: string, name: string, lvl: number, max: number, price: number) =>
      ({ label: `${name}  L${lvl}/${max}${lvl >= max ? '  MAXED' : ''}`, price, maxed: lvl >= max, kind });
    return [
      row('engine', 'Engine +8% power', s.engine, MAX_ENGINE, PAY.score * (s.engine + 1)),
      row('brakes', 'Brakes', s.brakes, MAX_SMALL, PAY.job * (s.brakes + 1)),
      row('tyres', 'Tyres +5% grip', s.tyres, MAX_SMALL, PAY.job * (s.tyres + 1)),
      row('armour', 'Armour x1.15 health', s.armour, MAX_SMALL, PAY.job * (s.armour + 1)),
      { label: `Underglow  ${s.glow >= 0 ? GLOW_NAMES[s.glow] : 'OFF'}`, price: PAY.gig, maxed: false, kind: 'glow' },
      { label: `Window tint  ${s.tint}/3`, price: PAY.job * (s.tint + 1), maxed: s.tint >= 3, kind: 'tint' },
      { label: `Plate  ${s.plate || '---'}`, price: PAY.petty, maxed: false, kind: 'plate' },
    ];
  }

  private render(): void {
    const v = this.vehicle; if (!v) return;
    this.headEl.textContent = `BAYSIDE CUSTOMS — ${v.spec.name.toUpperCase()}`;
    let html = '';
    if (this.mode === 'glow') {
      GLOW_NAMES.forEach((n, i) => {
        html += `<div style="padding:8px 12px;border-radius:8px;background:${i === this.sel ? 'rgba(34,211,238,.25)' : 'rgba(255,255,255,.05)'};border:1px solid ${i === this.sel ? '#22d3ee' : 'transparent'};">${n} · ${PAY.gig} dollars</div>`;
      });
      html += '<div style="opacity:.7;font-size:14px;">Enter buy · Esc back</div>';
    } else if (this.mode === 'plate') {
      html += `<div style="padding:12px;font-size:24px;letter-spacing:.3em;border:1px solid #22d3ee;border-radius:8px;">${this.plateDraft.padEnd(6, '_')}</div>`;
      html += '<div style="opacity:.75;font-size:14px;">Type 6 letters / digits · Enter saves for 40 dollars · Esc cancels</div>';
    } else {
      this.rows().forEach((r, i) => {
        const afford = this.game.player.cash >= r.price;
        html += `<div style="display:flex;justify-content:space-between;gap:12px;padding:8px 12px;border-radius:8px;background:${i === this.sel ? 'rgba(34,211,238,.25)' : 'rgba(255,255,255,.05)'};border:1px solid ${i === this.sel ? '#22d3ee' : 'transparent'};">` +
          `<span>${r.label}</span><span style="color:${afford ? '#8ef7a8' : '#ff8a8a'}">${r.maxed ? '' : r.price + ' dollars'}</span></div>`;
      });
    }
    this.listEl.innerHTML = html;
  }

  private buy(kind: string): void {
    const v = this.vehicle; if (!v) return;
    const s = this.stateOf(v);
    const price = kind === 'engine' ? PAY.score * (s.engine + 1) : kind === 'glow' ? PAY.gig : kind === 'plate' ? PAY.petty : PAY.job * ((s as any)[kind] + 1);
    if (kind === 'engine' && s.engine >= MAX_ENGINE) return;
    if ((kind === 'brakes' || kind === 'tyres' || kind === 'armour') && s[kind] >= MAX_SMALL) return;
    if (kind === 'tint' && s.tint >= 3) return;
    if (!this.charge(price)) return;
    if (kind === 'engine') s.engine++;
    else if (kind === 'brakes') s.brakes++;
    else if (kind === 'tyres') s.tyres++;
    else if (kind === 'armour') s.armour++;
    else if (kind === 'tint') s.tint++;
    else if (kind === 'glow') { s.glow = this.sel; glowFitted(v, 'modshop'); }
    else if (kind === 'plate') s.plate = this.plateDraft;
    this.applyMods(v, s);
    this.game.hud.toast('FITTED', `${v.spec.name} upgraded at Bayside Customs`);
    this.game.shake = Math.max(this.game.shake, 0.02);
    this.render();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.open) return;
    const code = e.code;
    if (code === 'KeyW' || code === 'KeyS' || code === 'Enter' || code === 'Escape' || code === 'Backspace') {
      e.stopPropagation(); e.preventDefault();
    }
    if (this.mode === 'plate') {
      if (code === 'Escape') { this.mode = 'main'; this.render(); return; }
      if (code === 'Enter') {
        if (this.plateDraft.length === 6 && this.plateDraft !== this.plateOrig) this.buy('plate');
        this.mode = 'main'; this.render(); return;
      }
      if (code === 'Backspace') { this.plateDraft = this.plateDraft.slice(0, -1); this.render(); return; }
      if ((/^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code)) && this.plateDraft.length < 6) {
        this.plateDraft += code.replace(/^Key/, '').replace(/^Digit/, '');
        this.render();
      }
      return;
    }
    if (code === 'Escape') { this.close(); return; }
    const n = this.mode === 'glow' ? GLOW_NAMES.length : this.rows().length;
    if (code === 'KeyW') this.sel = (this.sel - 1 + n) % n;
    else if (code === 'KeyS') this.sel = (this.sel + 1) % n;
    else if (code === 'Enter') {
      if (this.mode === 'glow') { this.buy('glow'); this.mode = 'main'; this.sel = 4; }
      else {
        const r = this.rows()[this.sel];
        if (r && r.kind === 'glow') { this.mode = 'glow'; this.sel = Math.max(0, this.stateOf(this.vehicle!).glow); }
        else if (r && r.kind === 'plate') { this.mode = 'plate'; this.plateDraft = this.plateOrig = this.stateOf(this.vehicle!).plate; }
        else if (r) this.buy(r.kind);
      }
    }
    this.render();
  };

  private openMenu(v: Vehicle): void {
    if (this.open && this.vehicle === v) return;
    this.vehicle = v;
    const saved = this.stateOf(v);
    if (saved.engine || saved.brakes || saved.tyres || saved.armour || saved.glow >= 0 || saved.tint || saved.plate) this.applyMods(v, saved);
    this.open = true; this.sel = 0; this.mode = 'main';
    this.panel.style.display = 'block';
    this.game.hud.toast('BAYSIDE CUSTOMS', 'W / S to browse, Enter to fit');
    this.render();
  }

  private close(): void {
    if (!this.open) return;
    this.open = false; this.vehicle = null; this.mode = 'main';
    this.panel.style.display = 'none';
  }

  fixedUpdate(dt: number): void {
    const pv = this.game.player.vehicle;
    if (this.open) {
      if (pv) { pv.input.throttle = 0; pv.input.steer = 0; pv.input.handbrake = true; }
      else this.close();
      return;
    }
    if (!pv || pv.driver !== 'player' || pv.destroyed || pv.body === undefined || !pv.body.isValid()) return;
    const lvl = (pv.userData.mods as ModState | undefined)?.brakes ?? 0;
    if (lvl <= 0 || Math.abs(pv.speed) < 0.5) return;
    const braking = pv.input.handbrake || (pv.input.throttle < 0 && pv.speed > 1) || (pv as any).braking === true;
    if (!braking) return;
    const lv = pv.body.linvel();
    const spd = Math.hypot(lv.x, lv.z);
    if (spd < 0.5) return;
    const mag = 0.06 * lvl * pv.spec.mass * spd * dt;
    pv.body.applyImpulse({ x: -lv.x / spd * mag, y: 0, z: -lv.z / spd * mag }, true);
  }

  update(dt: number): void {
    const p = this.game.player;
    for (const shop of this.shops) this.game.frameBlips.push({ x: shop.x, z: shop.z, color: '#22d3ee' }); // per-frame list (pushing into the persistent game.blips grew it by thousands a minute: minimap cost climbed to 13 ms)
    if (this.open) {
      this.game.camYaw += dt * 0.35;
      this.game.camPitch += (0.35 - this.game.camPitch) * Math.min(1, dt * 3);
      if (!p.vehicle || p.vehicle !== this.vehicle) this.close();
      return;
    }
    const pv = p.vehicle;
    if (!pv || pv.driver !== 'player' || Math.abs(pv.speed) * 3.6 >= 8) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    for (let i = 0; i < this.shops.length; i++) {
      const shop = this.shops[i];
      const dx = pv.position.x - shop.x, dz = pv.position.z - shop.z;
      if (dx * dx + dz * dz < 64) {
        interact.offer({
          id: 'modshop' + i, x: shop.x, y: 0.18, z: shop.z, r: 8, vehicleOk: true, priority: 5,
          label: 'Customise at Bayside Customs',
          act: () => this.openMenu(pv),
        });
      }
    }
    // Follow glow planes for modded cars near the player; prune stale vehicles.
    let stale: Vehicle[] | null = null;
    for (const [v, mesh] of this.glows) {
      if (!this.game.vehicles.includes(v) || !v.body.isValid()) { (stale ??= []).push(v); continue; }
      const near = v.position.distanceToSquared(p.position) < 600 * 600 && glowShows(v, 'modshop');
      mesh.visible = near;
      if (near) layUnderCar(mesh, v);
    }
    if (stale) for (const v of stale) { const m = this.glows.get(v); if (m) this.game.gfx.scene.remove(m); this.glows.delete(v); }
  }

  debug() {
    const mods = this.vehicle ? Object.values(this.stateOf(this.vehicle)).reduce((a, b) => a + (typeof b === 'number' && b > 0 ? b : 0), 0) : 0;
    return { active: this.open || this.glows.size > 0, visible: this.group.visible, shops: this.shops.length, open: this.open, mods };
  }
}
