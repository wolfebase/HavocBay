/**
 * S1230 - Busker Manager: hire the hat, keep the crowd.
 * 18:00-01:00, on foot at the hub (-41,-41), start a 4-minute gig: work 4
 * busker spots in order around the district grid. Hold 1.5 s at each spot to
 * tune the act and collect the hat (PAY.petty, double under 40 s). A heckler
 * drifts through every 25 s and a rival busker steals the crowd - shoo either
 * with a 1 s hold or lose 10 s. Finishing all 4 pays PAY.gig.
 * NightLife's busker hats are static props with only a tip interaction (no
 * reusable API), so this builds local busker peds (R9) and falls back to the
 * (-41,-41) hub; NightLife presence is probed with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -12; // the pavements of street z 0: the middles of these blocks are all built over
const NEAR = 320, PED_NEAR = 160;
const GIG_S = 240, HOLD_S = 1.5, FAST_S = 40;
const THREAT_EVERY = 25, THREAT_WINDOW = 9, PENALTY = 10;

const SPOTS: { name: string; x: number; z: number }[] = [
  { name: 'Kiosk Corner', x: -41, z: -12 },
  { name: 'North Steps', x: -60, z: 12 },
  { name: 'East Cross', x: 41, z: 12 },
  { name: 'South Gate', x: 41, z: -12 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};

export class BuskerManager implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private rings: InstHandle[] = [];
  private buskers: CharacterModel[] = [];
  private threat: CharacterModel | null = null;
  private threatKind: 'heckler' | 'rival' | null = null;
  private threatPos = { x: 0, z: 0 };
  private threatTarget = { x: 0, z: 0 };
  private threatWindow = 0;
  private threatT = THREAT_EVERY;
  private gig: { idx: number; left: number; spotStart: number; earned: number; fast: number } | null = null;
  private doneAt = -10;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).buskerManager = this;
    this.group.name = 'busker-manager';
    this.runGroup.name = 'busker-run-spots';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'busker', name: 'BUSKER GIG', glyph: 'B', bg: '#b8860b',
          rows: () => [{
            t: 'Busker Manager', s: this.gig ? `Spot ${this.gig.idx + 1}/4 - ${Math.ceil(this.gig.left)}s left` : this.inHours() ? 'Open 18:00-01:00 - go to the hub (-41, -41)' : 'Closed - opens 18:00',
            act: () => { if (!this.gig) this.game.hud.toast('BUSKER GIG', 'Head to the hub at (-41, -41) on foot'); },
          }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 1; }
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

  private spotParts(parts: THREE.BufferGeometry[], s: { x: number; z: number }) {
    const hat = new THREE.CylinderGeometry(0.55, 0.55, 0.12, 12); hat.translate(s.x, 0.26, s.z);
    parts.push(tint(flat(hat), 0x2a2a30));
    parts.push(box(1.4, 0.18, 0.5, s.x + 0.9, 0.38, s.z + 0.7, 0x8a5a2a)); // guitar case
    parts.push(box(0.7, 0.5, 0.4, s.x - 1, 0.25, s.z + 0.6, 0x3a3f47)); // amp
    parts.push(box(0.09, 2.2, 0.09, s.x - 1.6, 1.1, s.z, 0x555f6a)); // mic stand
    parts.push(box(0.22, 0.22, 0.22, s.x - 1.6, 2.25, s.z, 0x555f6a)); // mic, unlit
  }
  private build() {
    // At rest: only the BUSKER sign and one 2.5 m ring at the hub. Every hat,
    // guitar case, amp, mic and lamp lives in runGroup (hidden until a gig).
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.6, rotY: 0, text: 'BUSKER', color: 0xffd23f });
    this.frontRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group, visible: true });
    const runParts: THREE.BufferGeometry[] = [];
    for (const s of SPOTS) this.spotParts(runParts, s);
    const geo = mergeGeometries(runParts, false);
    runParts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    SPOTS.forEach((s) => {
      const r = inst.add('ringThin', { x: s.x, y: 0.07, z: s.z, scale: 2.2, color: 0x8a8f96, owner: this.runGroup, visible: false });
      this.rings.push(r);
      props.add(this.runGroup, 'lamp', { x: s.x + 2.6, y: 0, z: s.z - 2.4, scale: 0.87 });
    });
  }

  private spawnBuskers() {
    for (const m of this.buskerModels()) this.group.remove(m.object);
    this.buskerModels().length = 0;
    SPOTS.forEach((s, i) => {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.25 + i * 0.11));
      m.object.position.set(s.x + 1.4, this.ground(s.x + 1.4, s.z + 1), s.z + 1);
      m.object.rotation.y = Math.atan2(CX - s.x, CZ - s.z);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.buskerModels().push(m);
    });
  }
  private buskerModels(): CharacterModel[] { return this.buskers; }

  private startGig() {
    if (this.gig || !this.inHours() || this.disposed) return;
    this.gig = { idx: 0, left: GIG_S, spotStart: this.game.time, earned: 0, fast: 0 };
    this.threatT = THREAT_EVERY;
    this.runGroup.visible = true;
    this.frontRing.setVisible(false);
    this.rings.forEach((r, i) => { r.setVisible(true); r.setColor(i === 0 ? 0xffd23f : 0x8a8f96); });
    this.spawnBuskers();
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'busker-manager', text: 'Busker gig: tune 4 spots in 4 minutes' });
    this.game.hud.toast('BUSKER GIG', `4 spots - hold to tune each hat - finish pays ${PAY.gig} dollars`);
  }

  private completeSpot() {
    const g = this.gig; if (!g || this.disposed) return;
    if (this.game.time - this.doneAt < 1.5) return;
    this.doneAt = this.game.time;
    const spot = SPOTS[g.idx];
    const fast = this.game.time - g.spotStart < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    g.earned += pay; if (fast) g.fast++;
    this.game.bus.emit('cash', { amount: pay, reason: 'busker hat' });
    this.rings[g.idx].setColor(0x3cdc5a);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', spot.x, spot.z);
    this.game.hud.toast(fast ? 'FAST HAT' : 'HAT COLLECTED', `+${pay} dollars${fast ? ' - under 40 seconds, double pay' : ''}`);
    g.idx++;
    if (g.idx >= SPOTS.length) this.finishGig(true);
    else {
      g.spotStart = this.game.time;
      this.rings[g.idx].setColor(0xffd23f);
      this.game.hud.toast(`SPOT ${g.idx + 1}/4`, `${SPOTS[g.idx].name} - follow the blip`);
    }
  }

  private finishGig(ok: boolean) {
    const g = this.gig; this.gig = null;
    this.clearThreat();
    for (const m of this.buskerModels()) this.group.remove(m.object);
    this.buskerModels().length = 0;
    this.runGroup.visible = false;
    this.frontRing.setVisible(true);
    this.rings.forEach((r) => { r.setColor(0x8a8f96); r.setVisible(false); });
    this.setHud('');
    if (!g) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'busker-manager' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'busker gig' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
      this.game.hud.toast('GIG COMPLETE', `+${PAY.gig} dollars gig pay - hats earned ${g.earned} dollars, ${g.fast} fast`);
    } else {
      this.game.hud.toast('GIG LOST', `Time ran out - hats earned ${g.earned} dollars stay yours`);
    }
  }

  private spawnThreat() {
    const g = this.gig; if (!g || this.threatKind) return;
    const spot = SPOTS[g.idx];
    const kind: 'heckler' | 'rival' = (Math.floor(this.game.time / THREAT_EVERY) % 2 === 0) ? 'heckler' : 'rival';
    this.threatKind = kind;
    this.threatWindow = THREAT_WINDOW;
    if (!this.threat) {
      this.threat = new CharacterModel(MODELS.man);
      this.threat.applyLook(randomLook('gang', false, () => 0.4));
      this.threat.whenReady.then(() => { if (!this.disposed) this.threat?.play('walk', 0); }).catch(() => {});
      this.group.add(this.threat.object);
    } else {
      this.threat.whenReady.then(() => { if (!this.disposed) this.threat?.play('walk', 0); }).catch(() => {});
    }
    this.threatPos.x = spot.x + 16; this.threatPos.z = spot.z - 12;
    if (kind === 'heckler') { this.threatTarget.x = spot.x - 14; this.threatTarget.z = spot.z + 10; }
    else { this.threatTarget.x = spot.x; this.threatTarget.z = spot.z; }
    this.threat.object.position.set(this.threatPos.x, this.ground(this.threatPos.x, this.threatPos.z), this.threatPos.z);
    this.threat.object.visible = true;
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', spot.x, spot.z);
    this.game.hud.toast(kind === 'heckler' ? 'HECKLER!' : 'RIVAL BUSKER!', kind === 'heckler' ? 'Hold to shake him off - or lose 10 seconds' : 'He is stealing your crowd - hold to out-play him');
  }

  private shooThreat() {
    if (!this.threatKind || this.disposed) return;
    const kind = this.threatKind;
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', this.threatPos.x, this.threatPos.z);
    this.game.hud.toast(kind === 'heckler' ? 'HECKLER SHAKEN' : 'RIVAL OUT-PLAYED', kind === 'heckler' ? 'The crowd stays with you' : 'Your crowd stays yours');
    this.clearThreat();
  }

  private clearThreat() {
    this.threatKind = null;
    if (this.threat) this.threat.object.visible = false;
  }

  private penaliseThreat() {
    const kind = this.threatKind; if (!kind || !this.gig) return;
    this.gig.left = Math.max(0.5, this.gig.left - PENALTY);
    this.game.hud.toast(kind === 'heckler' ? 'HECKLER WON' : 'CROWD STOLEN', `-10 seconds - ${kind === 'heckler' ? 'he walked away grinning' : 'the rival kept the crowd'}`);
    this.clearThreat();
  }

  private tick1Hz() {
    const g = this.gig; if (!g) return;
    if (this.threatKind) {
      this.threatWindow -= 1;
      if (this.threatWindow <= 0) this.penaliseThreat();
    } else {
      this.threatT -= 1;
      if (this.threatT <= 0) { this.threatT = THREAT_EVERY; this.spawnThreat(); }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    // one blip per frame: hub when idle in hours, current spot during a gig
    if (this.gig) { this.blip.x = SPOTS[this.gig.idx].x; this.blip.z = SPOTS[this.gig.idx].z; this.game.frameBlips.push(this.blip); }
    else if (this.inHours() && near) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }

    if (this.gig) {
      this.gig.left -= dt;
      if (this.gig.left <= 0) { this.finishGig(false); return; }
      const spot = SPOTS[this.gig.idx];
      if (onFoot && (p.x - spot.x) ** 2 + (p.z - spot.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `busker-spot-${this.gig.idx}`, x: spot.x, y: 1, z: spot.z, r: 4, priority: 5, hold: HOLD_S,
          label: `Hold to tune ${spot.name} - hat pays ${PAY.petty} dollars`,
          act: () => this.completeSpot(),
        });
      }
      if (this.threatKind && this.threat && (p.x - this.threatPos.x) ** 2 + (p.z - this.threatPos.z) ** 2 < 625) {
        (this.game as any).interact?.offer({
          id: 'busker-threat', x: this.threatPos.x, y: 1, z: this.threatPos.z, r: 4.5, priority: 9, hold: 1,
          label: this.threatKind === 'heckler' ? 'Hold to shake the heckler off' : 'Hold to out-play the rival',
          act: () => this.shooThreat(),
        });
      }
      this.setHud(`BUSKER GIG ${this.gig.idx + 1}/4 - ${spot.name} - ${Math.ceil(this.gig.left)}s${this.threatKind ? ` - ${this.threatKind === 'heckler' ? 'HECKLER' : 'RIVAL'} ${this.threatWindow}s` : ''}`);
      // threat drifts toward / past the current spot
      if (this.threat && this.threatKind) {
        const dx = this.threatTarget.x - this.threatPos.x, dz = this.threatTarget.z - this.threatPos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.3) {
          const step = Math.min(d, 1.9 * dt);
          this.threatPos.x += (dx / d) * step; this.threatPos.z += (dz / d) * step;
          this.threat.object.position.set(this.threatPos.x, this.ground(this.threatPos.x, this.threatPos.z), this.threatPos.z);
          this.threat.object.rotation.y = Math.atan2(dx, dz);
        }
      }
    } else if (this.inHours() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'busker-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
        label: `Start a busker gig - 4 spots - finish pays ${PAY.gig} dollars`,
        act: () => this.startGig(),
      });
      this.setHud('');
    } else if (!this.inHours() && near && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
      this.setHud('BUSKER GIG - opens 18:00, runs to 01:00');
    } else this.setHud('');

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (!near) return;
    // pulse the current spot ring (one instance per frame, only while gigging)
    if (this.gig) {
      const r = this.rings[this.gig.idx];
      r.setColor(0xffd23f);
      r.set(SPOTS[this.gig.idx].x, 0.07, SPOTS[this.gig.idx].z, 2.2 + Math.sin(this.game.time * 4) * 0.35);
    }
    if (PED_NEAR * PED_NEAR < (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 && this.gig) {
      // still step peds near their own spot if the camera is close to that spot
      for (const m of this.buskerModels()) m.update(dt);
    } else {
      for (const m of this.buskerModels()) m.update(dt);
      if (this.threat && this.threatKind) this.threat.update(dt);
    }
  }

  busy(): boolean { return !!this.gig; }

  debug() {
    return {
      active: !!this.gig,
      visible: this.group.visible,
      gig: !!this.gig,
      spot: this.gig?.idx ?? -1,
      left: this.gig ? Math.ceil(this.gig.left) : 0,
      threat: this.threatKind,
      inHours: this.inHours(),
      nightLife: !!(this.game as any).nightLife,
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.gig) { this.gig = null; }
    for (const m of this.buskerModels()) this.group.remove(m.object);
    this.buskerModels().length = 0;
    if (this.threat) this.group.remove(this.threat.object);
    this.threat = null; this.threatKind = null;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.frontRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).buskerManager;
  }
}
