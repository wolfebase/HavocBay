import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 192, CZ = 350;
const NEAR = 300;
const RUN_SECS = 300;
const CHIPS_PER_VAULT = 2;
const WARM_RATE = 6; // per 1 Hz tick: ~16 s to warm from cold
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _cold = new THREE.Color(0x2266aa);
const _hot = new THREE.Color(0xff4400);

interface Vault { x: number; z: number; name: string; body: THREE.Mesh; ice: THREE.Mesh; iceMat: THREE.MeshStandardMaterial; ring: InstHandle; chips: number; done: boolean; }
const VAULT_DEFS: Array<[number, number, string]> = [
  [180, 354, 'Vault 1'], [187, 354, 'Vault 2'], [197, 354, 'Vault 3'], [204, 354, 'Vault 4'],
];

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class FreezerHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private vaults: Vault[] = [];
  private chipBatch!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private starting = false;
  private runT = 0;
  private acc = 0;
  private idx = 0;
  private warmth = 0;
  private lastWarmthBucket = -1;
  private alarms = 0;
  private completions = 0;
  private geoToDispose: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).freezerHeist = this;
    this.group.name = 'freezer-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bdeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'freezer', name: 'FREEZER', glyph: 'F', bg: '#0e6b8a',
        rows: () => [
          { t: 'Freezer Heist', s: this.active ? `Vault ${this.idx + 1}/4 - warmth ${Math.round(this.warmth)}%` : (this.inHours() ? 'Open 22:00-02:00 - chip 4 ice vaults' : 'Closed - back 22:00'), c: '#35e0ff' },
          { t: 'Start a heist', s: `${PAY.job} dollars per vault, +${PAY.heist} for all 4`, act: () => void this.startHeist() },
        ],
      });
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(34, 4.2, 0.6); flatTint(wall, 0x9fb6c4); wall.translate(CX, 2.1, CZ + 7); parts.push(wall);
    const roof = new THREE.BoxGeometry(34.8, 0.25, 4.2); flatTint(roof, 0x2a6b8a); roof.translate(CX, 4.35, CZ + 7); parts.push(roof);
    const trim = new THREE.BoxGeometry(34.2, 0.3, 0.15); flatTint(trim, 0x35e0ff); trim.translate(CX, 3.9, CZ + 6.65); parts.push(trim);
    const pad = new THREE.BoxGeometry(34, 0.12, 10); flatTint(pad, 0xd8e6ee); pad.translate(CX, 0.06, CZ + 4); parts.push(pad);
    for (const px of [CX - 15, CX + 15]) {
      const post = new THREE.BoxGeometry(0.5, 4.2, 0.5); flatTint(post, 0x5a6b76); post.translate(px, 2.1, CZ + 6.6); parts.push(post);
    }
    for (let i = 0; i < 4; i++) {
      const vent = new THREE.BoxGeometry(2.2, 0.9, 0.12); flatTint(vent, 0x4a7a94); vent.translate(CX - 12 + i * 8, 1.1, CZ + 7.35); parts.push(vent);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.name = 'freezer-room'; kit.userData.noBatch = true;
      this.group.add(kit);
    }
    props.add(this.group, 'gantry', { x: CX, z: CZ - 2, text: 'COLD STORAGE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: 3.3, z: CZ + 4.6, text: 'COLD', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 15.5, z: CZ + 5.5, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: CX + 15.5, z: CZ + 5.5, rotY: -0.25, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: CX - 10, z: CZ + 6 });
    props.add(this.group, 'lamp', { x: CX + 10, z: CZ + 6 });
    const bodyGeo = new THREE.BoxGeometry(1.9, 1.6, 1.0);
    const iceGeo = new THREE.BoxGeometry(2.15, 1.85, 1.2);
    this.geoToDispose.push(bodyGeo, iceGeo);
    const steel = mats.std({ color: 0x3a5a72, roughness: 0.35, metalness: 0.8 });
    for (const [x, z, name] of VAULT_DEFS) {
      const body = new THREE.Mesh(bodyGeo, steel);
      body.position.set(x, 0.85, z); body.castShadow = false; body.userData.noBatch = true;
      const iceMat = mats.unique({ color: 0xa8dcf5, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.82, emissive: 0x2266aa, emissiveIntensity: 0.6 });
      const ice = new THREE.Mesh(iceGeo, iceMat);
      ice.position.set(x, 0.95, z); ice.castShadow = false; ice.userData.noBatch = true;
      this.group.add(body, ice);
      const ring = inst.add('ring', { x, y: 0.08, z, scale: 2.2, color: 0x35e0ff, owner: this.group, visible: false });
      this.vaults.push({ x, z, name, body, ice, iceMat, ring, chips: 0, done: false });
    }
    this.chipBatch = inst.batch('box', VAULT_DEFS.length, { owner: this.group, color: 0xbfeaff });
    this.refreshChips();
  }

  private refreshChips() {
    if (!this.chipBatch) return;
    for (let i = 0; i < this.vaults.length; i++) {
      const v = this.vaults[i];
      const s = v.done ? 0.001 : Math.max(0.25, 0.55 - v.chips * 0.15);
      _m.compose(_p.set(v.x, 1.9, v.z), _q.identity(), _s.set(s, s * 0.6, s));
      this.chipBatch.setMatrixAt(i, _m);
      this.chipBatch.setColorAt(i, _col.setHex(v.done ? 0x22aa44 : 0xbfeaff));
    }
    this.chipBatch.instanceMatrix.needsUpdate = true;
    this.chipBatch.instanceColor.needsUpdate = true;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 2; }
  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(x, 1.5, z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  async start() { await this.startHeist(); }
  stop() { this.end(false); }

  private async startHeist() {
    if (this.active || this.starting || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('FREEZER AT REST', 'The cold room works 22:00 to 02:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car and chip the ice on foot'); return; }
    this.starting = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Wren', text: 'Four vaults, frozen shut. Chip each one twice before the warmth alarm trips - no lock picks, just cold hands and speed.' },
          { who: 'player', text: 'Warmth alarm?', choice: [{ label: 'Deal: minus 10 seconds, plus 15 heat', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') { this.starting = false; return; }
      } catch { /* dialogue unavailable: carry on */ }
    }
    this.starting = false;
    this.begin();
  }

  private begin() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_SECS; this.idx = 0; this.warmth = 0; this.acc = 0; this.alarms = 0; this.lastWarmthBucket = -1;
    for (const v of this.vaults) {
      v.chips = 0; v.done = false; v.ring.setVisible(false);
      v.ice.visible = true; v.ice.scale.setScalar(1);
      v.iceMat.color.set(0xa8dcf5); v.iceMat.emissive.setHex(0x2266aa); v.iceMat.emissiveIntensity = 0.6; v.iceMat.opacity = 0.82;
    }
    this.refreshChips();
    this.game.bus.emit('mission', { kind: 'start', id: 'freezer-heist', text: 'Chip 4 ice vaults before they warm' });
    this.game.hud.toast('FREEZER HEIST LIVE', 'Chip the current vault twice - warmth climbs every second');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', CX, CZ);
  }

  private chipVault() {
    if (!this.active) return;
    const v = this.vaults[this.idx];
    if (!v || v.done) return;
    v.chips++;
    v.ice.scale.setScalar(Math.max(0.55, 1 - v.chips * 0.22));
    this.refreshChips();
    this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg', v.x, v.z);
    if (v.chips < CHIPS_PER_VAULT) { this.game.hud.toast(`VAULT ${this.idx + 1} CRACKED`, 'Ice still holds - chip it once more before it warms'); return; }
    v.done = true; v.ice.visible = false; v.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'freezer vault chipped' });
    this.game.hud.toast(`VAULT CHIPPED ${this.idx + 1}/4`, `+${PAY.job} dollars - next vault before it warms`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.x, v.z);
    this.idx++; this.warmth = 0; this.lastWarmthBucket = -1;
    if (this.idx >= this.vaults.length) this.end(true);
  }

  private warmthTick() {
    if (!this.active) return;
    const v = this.vaults[this.idx];
    if (!v || v.done) return;
    this.warmth += WARM_RATE;
    const bucket = Math.floor(this.warmth / 10);
    if (bucket !== this.lastWarmthBucket) {
      this.lastWarmthBucket = bucket;
      _col.lerpColors(_cold, _hot, Math.min(1, this.warmth / 100));
      v.iceMat.emissive.copy(_col);
      v.iceMat.emissiveIntensity = 0.6 + Math.min(1, this.warmth / 100) * 0.9;
      v.iceMat.color.setHex(this.warmth >= 75 ? 0xffd9a8 : 0xa8dcf5);
    }
    if (this.warmth >= 100) {
      this.warmth = 35; this.alarms++;
      this.runT = Math.max(0, this.runT - 10);
      this.addHeat(15);
      this.game.bus.emit('crime', { kind: 'freezer-warmth-alarm', heat: 0, position: this.game.player.position.clone() });
      this.game.hud.toast('WARMTH ALARM!', '-10 seconds and +15 heat - chip faster');
      this.sound('/assets/audio/kenney-impact-sounds/thud_002.ogg', v.x, v.z);
      if (this.runT <= 0) this.end(false);
    }
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const v of this.vaults) v.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.completions++;
      this.game.bus.emit('mission', { kind: 'pass', id: 'freezer-heist' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'freezer heist complete' });
      this.game.hud.toast('HEIST BANKED', `All 4 vaults: +${PAY.heist} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'freezer-heist' });
      this.game.hud.toast('HEIST FAILED', 'The ice warmed and the crew slipped away');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, vault: this.idx, warmth: Math.round(this.warmth), timeLeft: Math.max(0, Math.round(this.runT)), alarms: this.alarms, completions: this.completions, chipped: this.vaults.filter((v) => v.done).length, panel: `${CX},${CZ}` };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const v of this.vaults) { v.ring.remove(); v.iceMat.dispose(); }
    this.startRing.remove();
    this.chipBatch?.dispose();
    this.setHud(''); this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoToDispose) g.dispose();
    delete (this.game as any).freezerHeist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      const open = this.inHours();
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25;
      this.startRing.setVisible(open && onFoot && atStart);
      if (open && onFoot && atStart && interact?.offer) {
        interact.offer({ id: 'freezer-heist-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, label: `Start freezer heist - 4 ice vaults, finish +${PAY.heist} dollars`, act: () => void this.startHeist() });
      }
      this.setHud(atStart && !open ? 'Freezer heist closed - back 22:00 to 02:00' : '');
      return;
    }
    this.runT -= d;
    if (this.runT <= 0) { this.runT = 0; this.end(false); return; }
    this.acc += d;
    if (this.acc >= 1) { this.acc -= 1; this.warmthTick(); }
    const v = this.vaults[this.idx];
    if (v && !v.done) {
      v.ring.setVisible(true);
      this.blip.x = v.x; this.blip.z = v.z;
      this.game.frameBlips.push(this.blip);
      if (onFoot && interact?.offer && (p.x - v.x) ** 2 + (p.z - v.z) ** 2 < 20.25) {
        interact.offer({ id: `freezer-heist-vault-${this.idx}`, x: v.x, y: 1.2, z: v.z, r: 4.5, priority: 7, hold: 2.5, label: `Chip ${v.name} - hold, warmth ${Math.round(this.warmth)}%`, act: () => this.chipVault() });
      }
    }
    const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
    this.setHud(`FREEZER HEIST ${this.idx}/4 - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${v ? `${v.name.toUpperCase()} WARMTH ${Math.round(this.warmth)}%` : 'DONE'}${this.alarms ? ` - ALARMS ${this.alarms}` : ''}`);
  }
}
