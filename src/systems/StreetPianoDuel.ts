/**
 * S1280 - Street Piano Duel: outplay the rival on the Strip.
 * 16:00-22:00, on foot at the Strip piano (352, -152), on the pavement of
 * street z = -164 (Show spot 379, 2, -152), start a 4-minute duel:
 * hold 1.5 s at each of 4 phrases to start a TapBar (4 hits, 3 misses,
 * PAY.petty each, double under 40 s on a phrase; a miss costs 10 s). A rival phrase every 25 s - hitting mid-rival costs
 * 10 s - and a rival busker ped crowds the piano: caught within 3 m of the
 * player costs 10 s. Finishing all 4 pays PAY.big. BuskerManager has no
 * reusable piano/busker API (hats and peds are local to its gig), so this
 * builds one merged piano kit and probes buskerManager with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { TapBar } from '../ui/TapBar';

const CX = 352, CZ = -152;
const NEAR = 320, PED_NEAR = 160;
const DUEL_S = 240, HOLD_S = 1.5, FAST_S = 40;
const RIVAL_EVERY = 25, RIVAL_WINDOW = 9, PED_EVERY = 35, PED_WINDOW = 22, PENALTY = 10;

const PHRASES: { name: string; x: number; z: number }[] = [
  { name: 'Opening Arpeggio', x: 352, z: -152 },
  { name: 'Strip Waltz', x: 364, z: -152 },
  { name: 'Neon Nocturne', x: 352, z: -140 },
  { name: 'Finale Chord', x: 360, z: -144 },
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

export class StreetPianoDuel implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private rival: CharacterModel | null = null;
  private pedActive = false;
  private pedPos = { x: 0, z: 0 };
  private pedTarget = { x: 0, z: 0 };
  private pedTimer = 0;
  private rivalWindow = 0;
  private rivalT = RIVAL_EVERY;
  private pedT = PED_EVERY;
  private duel: { idx: number; left: number; phraseStart: number; earned: number; fast: number } | null = null;
  private bar!: TapBar;
  private barActive = false;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).streetPianoDuel = this;
    this.bar = new TapBar(game);
    this.group.name = 'street-piano-duel';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'piano-duel', name: 'PIANO DUEL', glyph: 'P', bg: '#7a4fd8',
          rows: () => [{
            t: 'Street Piano Duel', s: this.duel ? `Phrase ${this.duel.idx + 1}/4 - ${Math.ceil(this.duel.left)}s left` : this.inHours() ? 'Open 16:00-22:00 - go to the Strip piano (352, -152)' : 'Closed - opens 16:00',
            act: () => { if (!this.duel) this.game.hud.toast('PIANO DUEL', 'Head to the Strip piano at (352, -152) on foot'); },
          }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 22; }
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

  private build() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [
      box(2.3, 0.95, 0.95, CX, gy + 0.55, CZ, 0x18181e), // upright piano body
      box(2.35, 0.08, 1.0, CX, gy + 1.06, CZ, 0x2a2a33), // lid top
      box(2.0, 0.06, 0.35, CX, gy + 1.12, CZ + 0.28, 0xd8d2c4), // white keys
      box(0.12, 0.1, 0.2, CX - 0.75, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.12, 0.1, 0.2, CX - 0.45, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.12, 0.1, 0.2, CX - 0.15, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.12, 0.1, 0.2, CX + 0.15, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.12, 0.1, 0.2, CX + 0.45, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.12, 0.1, 0.2, CX + 0.75, gy + 1.14, CZ + 0.28, 0x111111),
      box(0.09, 0.55, 0.09, CX - 1.0, gy + 0.28, CZ - 0.35, 0x111111), // legs
      box(0.09, 0.55, 0.09, CX + 1.0, gy + 0.28, CZ - 0.35, 0x111111),
      box(0.09, 0.55, 0.09, CX - 1.0, gy + 0.28, CZ + 0.35, 0x111111),
      box(0.09, 0.55, 0.09, CX + 1.0, gy + 0.28, CZ + 0.35, 0x111111),
      box(0.7, 0.45, 0.45, CX + 1.8, gy + 0.28, CZ + 0.6, 0x6b4a2a), // stool
      box(0.7, 0.09, 0.45, CX + 1.8, gy + 0.55, CZ + 0.6, 0x8a5a2a),
      box(0.55, 0.1, 0.55, CX - 1.9, gy + 0.07, CZ + 0.7, 0x2a2a30), // tip hat
      box(0.5, 0.6, 0.04, CX - 0.3, gy + 1.5, CZ - 0.55, 0x555f6a), // music stand
      box(0.45, 0.32, 0.03, CX - 0.3, gy + 1.55, CZ - 0.52, 0xf2ead2), // sheet music
      box(1.6, 0.14, 0.5, CX - 2.6, gy + 0.07, CZ + 1.4, 0x8a5a2a), // guitar-case bench prop
    ];
    for (const s of PHRASES) {
      parts.push(box(0.35, 0.12, 0.35, s.x, this.ground(s.x, s.z) + 0.06, s.z, 0xffd23f)); // note disc
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const s of PHRASES) {
      const r = inst.add('ring', { x: s.x, y: 0.07, z: s.z, scale: 2.2, color: 0x8a8f96, owner: this.group });
      this.rings.push(r);
    }
    props.add(this.group, 'lamp', { x: CX + 2.8, y: gy, z: CZ - 2.2, scale: 0.71 });
    props.add(this.group, 'lamp', { x: 364, y: gy, z: -148 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: -157, text: 'PIANO', color: 0xffd23f });
    props.add(this.group, 'barrier', { x: 352, z: -146, rotY: Math.PI / 2, color: 0xffd23f });
  }

  private startDuel() {
    if (this.duel || !this.inHours() || this.disposed) return;
    this.duel = { idx: 0, left: DUEL_S, phraseStart: this.game.time, earned: 0, fast: 0 };
    this.rivalT = RIVAL_EVERY; this.pedT = PED_EVERY; this.rivalWindow = 0; this.pedActive = false;
    this.clearPed();
    this.rings.forEach((r, i) => r.setColor(i === 0 ? 0xffd23f : 0x8a8f96));
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'street-piano-duel', text: 'Piano duel: play 4 phrases in 4 minutes' });
    this.game.hud.toast('PIANO DUEL', `4 phrases - hold to start the timing bar for each - finish pays ${PAY.big} dollars`);
  }

  private startBar() {
    const d = this.duel; if (!d || this.disposed || this.barActive) return;
    const phrase = PHRASES[d.idx];
    this.barActive = true;
    this.bar.start({
      hits: 4, misses: 3, label: phrase.name, x: phrase.x, y: 1, z: phrase.z,
      done: (ok) => {
        this.barActive = false;
        if (!this.duel || this.disposed) return;
        if (ok) this.hitPhrase();
        else {
          this.duel.left = Math.max(0.5, this.duel.left - PENALTY);
          this.duel.phraseStart = this.game.time;
          this.game.hud.toast('PHRASE MISSED', `${phrase.name} - 10 seconds off, play it again`);
          this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', phrase.x, phrase.z);
        }
      },
    });
  }

  private hitPhrase() {
    const d = this.duel; if (!d || this.disposed) return;
    const phrase = PHRASES[d.idx];
    const fast = this.game.time - d.phraseStart < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    d.earned += pay; if (fast) d.fast++;
    this.game.bus.emit('cash', { amount: pay, reason: 'piano phrase' });
    this.rings[d.idx].setColor(0x3cdc5a);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', phrase.x, phrase.z);
    let midRival = false;
    if (this.rivalWindow > 0) {
      midRival = true;
      d.left = Math.max(0.5, d.left - PENALTY);
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', phrase.x, phrase.z);
    }
    this.game.hud.toast(fast ? 'FAST PHRASE' : 'PHRASE HIT', `+${pay} dollars${fast ? ' - under 40 seconds, double pay' : ''}${midRival ? ' - hit mid-rival phrase: -10 seconds' : ''}`);
    d.idx++;
    if (d.idx >= PHRASES.length) this.finishDuel(true);
    else {
      d.phraseStart = this.game.time;
      this.rings[d.idx].setColor(0xffd23f);
      this.game.hud.toast(`PHRASE ${d.idx + 1}/4`, `${PHRASES[d.idx].name} - follow the blip`);
    }
  }

  private finishDuel(ok: boolean) {
    this.bar.stop(); this.barActive = false;
    const d = this.duel; this.duel = null;
    this.rivalWindow = 0; this.pedActive = false; this.clearPed();
    this.rings.forEach((r) => r.setColor(0x8a8f96));
    this.setHud('');
    if (!d) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'street-piano-duel' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'piano duel complete' });
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
      this.game.hud.toast('DUEL WON', `+${PAY.big} dollars duel pay - phrases earned ${d.earned} dollars, ${d.fast} fast`);
    } else {
      this.game.hud.toast('DUEL LOST', `Time ran out - phrases earned ${d.earned} dollars stay yours`);
    }
  }

  private spawnPed() {
    const d = this.duel; if (!d || this.pedActive) return;
    const spot = PHRASES[d.idx];
    if (!this.rival) {
      this.rival = new CharacterModel(MODELS.man);
      this.rival.applyLook(randomLook('gang', false, () => 0.55));
      this.rival.whenReady.then(() => { if (!this.disposed && this.pedActive) this.rival?.play('walk', 0); }).catch(() => {});
      this.group.add(this.rival.object);
    } else {
      this.rival.whenReady.then(() => { if (!this.disposed && this.pedActive) this.rival?.play('walk', 0); }).catch(() => {});
    }
    this.pedPos.x = spot.x + 12; this.pedPos.z = spot.z + 8;
    this.pedTarget.x = spot.x + 1.6; this.pedTarget.z = spot.z + 1.2;
    this.pedTimer = PED_WINDOW;
    this.pedActive = true;
    if (this.rival) {
      this.rival.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
      this.rival.object.visible = true;
    }
    this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', spot.x, spot.z);
    this.game.hud.toast('RIVAL BUSKER!', 'He is crowding the piano - keep him 3 m away');
  }

  private clearPed() {
    this.pedActive = false;
    if (this.rival) this.rival.object.visible = false;
  }

  private penalisePed() {
    if (!this.pedActive || !this.duel) return;
    this.duel.left = Math.max(0.5, this.duel.left - PENALTY);
    this.game.hud.toast('CROWDING CAUGHT', '-10 seconds - the rival busker stole the piano');
    this.clearPed();
  }

  private tick1Hz() {
    const d = this.duel; if (!d) return;
    if (this.rivalWindow > 0) {
      this.rivalWindow -= 1;
    } else {
      this.rivalT -= 1;
      if (this.rivalT <= 0) { this.rivalT = RIVAL_EVERY; this.rivalWindow = RIVAL_WINDOW; this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', PHRASES[d.idx].x, PHRASES[d.idx].z); this.game.hud.toast('RIVAL PHRASE!', 'The rival is playing - a hit now costs 10 seconds'); }
    }
    if (this.pedActive) {
      this.pedTimer -= 1;
      if (this.pedTimer <= 0) this.clearPed();
    } else {
      this.pedT -= 1;
      if (this.pedT <= 0) { this.pedT = PED_EVERY; this.spawnPed(); }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.duel) {
      this.blip.x = PHRASES[this.duel.idx].x; this.blip.z = PHRASES[this.duel.idx].z;
      this.game.frameBlips.push(this.blip);
    } else if (this.inHours() && near) {
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
    }

    if (this.duel) {
      this.duel.left -= dt;
      if (this.duel.left <= 0) { this.finishDuel(false); return; }
      const phrase = PHRASES[this.duel.idx];
      const payNow = this.game.time - this.duel.phraseStart < FAST_S ? PAY.petty * 2 : PAY.petty;
      if (this.barActive) {
        if (!this.bar.tick(dt)) this.barActive = false;
      } else if (onFoot && (p.x - phrase.x) ** 2 + (p.z - phrase.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `piano-phrase-${this.duel.idx}`, x: phrase.x, y: 1, z: phrase.z, r: 6, priority: 5, hold: HOLD_S,
          label: `Hold to play ${phrase.name} - pays ${payNow} dollars${this.rivalWindow > 0 ? ' (mid-rival: -10 s)' : ''}`,
          act: () => this.startBar(),
        });
      }
      // rival ped crowds the piano: caught within 3 m of the player costs 10 s
      if (this.pedActive) {
        if ((p.x - this.pedPos.x) ** 2 + (p.z - this.pedPos.z) ** 2 < 9) this.penalisePed();
        else if (this.rival) {
          const dx = this.pedTarget.x - this.pedPos.x, dz = this.pedTarget.z - this.pedPos.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.3) {
            const step = Math.min(dist, 2.1 * dt);
            this.pedPos.x += (dx / dist) * step; this.pedPos.z += (dz / dist) * step;
            this.rival.object.position.set(this.pedPos.x, this.ground(this.pedPos.x, this.pedPos.z), this.pedPos.z);
            this.rival.object.rotation.y = Math.atan2(dx, dz);
          }
        }
      }
      this.setHud(`PIANO DUEL ${this.duel.idx + 1}/4 - ${phrase.name} - ${Math.ceil(this.duel.left)}s${this.rivalWindow > 0 ? ` - RIVAL PHRASE ${this.rivalWindow}s` : ''}${this.pedActive ? ' - RIVAL CROWDING' : ''}`);
    } else if (this.inHours() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'piano-duel-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start a piano duel - 4 phrases - finish pays ${PAY.big} dollars`,
        act: () => this.startDuel(),
      });
      this.setHud('');
    } else if (!this.inHours() && near && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
      this.setHud('PIANO DUEL - opens 16:00, runs to 22:00');
    } else this.setHud('');

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (!near) return;
    if (this.duel) {
      const r = this.rings[this.duel.idx];
      r.setColor(0xffd23f);
      r.set(PHRASES[this.duel.idx].x, 0.07, PHRASES[this.duel.idx].z, 2.2 + Math.sin(this.game.time * 4) * 0.35);
    }
    if (this.rival && this.pedActive && (cam.x - this.pedPos.x) ** 2 + (cam.z - this.pedPos.z) ** 2 < PED_NEAR * PED_NEAR) this.rival.update(dt);
  }

  busy(): boolean { return !!this.duel; }

  debug() {
    return {
      active: !!this.duel,
      visible: this.group.visible,
      duel: !!this.duel,
      phrase: this.duel?.idx ?? -1,
      left: this.duel ? Math.ceil(this.duel.left) : 0,
      rivalPhrase: this.rivalWindow,
      pedCrowding: this.pedActive,
      inHours: this.inHours(),
      buskerManager: !!(this.game as any).buskerManager,
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.bar.dispose();
    this.duel = null; this.pedActive = false; this.rivalWindow = 0;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).streetPianoDuel;
  }
}
