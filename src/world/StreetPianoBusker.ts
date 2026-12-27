/**
 * S689 - Street Piano Busker: change hat, change hat.
 * At the street piano spot (-53, 94; the StreetPiano fallback) hold to start a
 * 3-minute busking set: 4 original songs in order, hold 2 s per song, each pays
 * PAY.petty and the busker changes hat. Finishing all 4 pays PAY.job. A heckler
 * ped boos once at the third song - hold 1 s to play an encore or lose 10 s.
 * Playing steers game.music to the calm mood and restores the old station after.
 * One blip, one ped, idle work only near the spot. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const X = -53, Z = 94;
const NEAR = 300;
const DURATION = 180;
const WORK_HOLD = 2;
const ENCORE_HOLD = 1;
const HECKLER_WINDOW = 12;
const HECKLER_LOSS = 10;

const SONGS: readonly { title: string; hat: number; color: number }[] = [
  { title: 'Harbour Lights Reel', hat: 0xffd23f, color: 0xffd23f },
  { title: 'Change Hat, Change Hat', hat: 0xff6b81, color: 0xff6b81 },
  { title: 'Midnight Ferry Waltz', hat: 0x4ecdc4, color: 0x4ecdc4 },
  { title: 'Bay Breeze Finale', hat: 0xa78bfa, color: 0xa78bfa },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class StreetPianoBusker implements System {
  static anchor = { x: X, z: Z, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private hat!: THREE.Mesh;
  private hatMat!: THREE.MeshStandardMaterial;
  private blip: Blip = { x: X, z: Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private song = 0;
  private timeLeft = 0;
  private wins = 0;
  private heckled = false;
  private heckler: CharacterModel | null = null;
  private hecklerState: 'none' | 'boo' | 'leaving' = 'none';
  private hecklerTimer = 0;
  private hecklerFrom = { x: 0, z: 0 };
  private prevStation: string | null = null;
  private musicHeld = false;

  constructor(private game: Game) {
    (game as any).streetPianoBusker = this;
    this.group.name = 'street-piano-busker';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: X, y: 0.06, z: Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: X, y: 0, z: Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endSet(false, 'Wiped out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'street-piano-busker', name: 'PIANO BUSKER', glyph: 'P', bg: '#6b3a1e',
        rows: () => [
          { t: 'Street Piano Busker', s: this.active ? `Song ${this.song + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `4 songs at -53, 94 - finish pays ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start a busking set', s: this.active ? 'Set live' : `Each song pays ${PAY.petty} dollars`, act: () => this.startSet() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Sheet-music stand, tip hat on the ground, hat rack with spare hats, sign post.
    box(parts, 0.1, 1.15, 0.1, X - 1.6, 0.58, Z - 1.2, 0x4a2a12);
    box(parts, 1.1, 0.7, 0.05, X - 1.6, 1.45, Z - 1.2, 0x2e5240, Math.PI / 5);
    box(parts, 0.9, 0.14, 0.02, X - 1.6, 1.42, Z - 1.18, 0xf5f1e6, Math.PI / 5);
    cyl(parts, 0.42, 0.34, 0.12, X + 1.4, 0.06, Z + 1.1, 0x8a5a2a, 14); // tip hat
    cyl(parts, 0.2, 0.2, 0.16, X + 1.4, 0.18, Z + 1.1, 0x6b3a1e, 12);
    box(parts, 0.12, 1.5, 0.12, X - 2.6, 0.75, Z + 1.4, 0x4a2a12);
    box(parts, 1.3, 0.1, 0.35, X - 2.6, 1.5, Z + 1.4, 0x7a4423);
    for (let i = 0; i < 3; i++) {
      cyl(parts, 0.2, 0.26, 0.08, X - 3.0 + i * 0.4, 1.58, Z + 1.4, [0xff6b81, 0x4ecdc4, 0xa78bfa][i], 12);
      cyl(parts, 0.13, 0.13, 0.16, X - 3.0 + i * 0.4, 1.68, Z + 1.4, [0xff6b81, 0x4ecdc4, 0xa78bfa][i], 10);
    }
    box(parts, 0.12, 2.6, 0.12, X + 2.6, 1.3, Z - 1.4, 0x22242a);
    box(parts, 1.8, 0.55, 0.1, X + 2.6, 2.7, Z - 1.4, 0x1d1633);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
      mesh.name = 'street-piano-busker-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // The hat the busker wears - swapped (colour + hop) after every song.
    this.hatMat = mats.unique({ color: SONGS[0].hat, roughness: 0.6 });
    const hparts: THREE.BufferGeometry[] = [];
    hparts.push(new THREE.CylinderGeometry(0.26, 0.28, 0.07, 14).translate(0, 0.04, 0));
    hparts.push(new THREE.CylinderGeometry(0.15, 0.17, 0.2, 12).translate(0, 0.17, 0));
    const hgeo = mergeGeometries(hparts.map((g) => g.toNonIndexed()), false);
    if (hgeo) {
      this.hat = new THREE.Mesh(hgeo, this.hatMat);
      this.hat.name = 'busker-hat'; this.hat.position.set(X, 1.78, Z); this.hat.castShadow = false;
      this.group.add(this.hat);
    }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-street-piano-busker') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-street-piano-busker', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }

  private music() { return (this.game as any).music as import('../audio/MusicBus').MusicBus | undefined; }

  private startSet() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - X, p.z - Z) > 6) { this.game.hud.toast('STREET PIANO BUSKER', 'Go to the piano spot first'); return; }
    const sp = (this.game as any).streetPiano;
    if (sp?.playing === true) { this.game.hud.toast('STREET PIANO BUSKER', 'Finish the piano set first'); return; }
    this.active = true; this.song = 0; this.timeLeft = DURATION; this.heckled = false;
    this.hecklerState = 'none'; this.hecklerTimer = 0; this.removeHeckler();
    const m = this.music();
    this.prevStation = m?.station ?? null; this.musicHeld = false;
    if (m?.available) { this.musicHeld = true; try { m.setMood('calm'); } catch { /* music optional */ } }
    this.changeHat(0);
    this.blip.color = '#' + SONGS[0].color.toString(16).padStart(6, '0'); this.blip.size = 9;
    this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'street-piano-busker', text: 'Busk 4 songs in 3 minutes' });
    this.game.hud.toast('BUSKING SET', `4 songs, 3 minutes - ${SONGS[0].title} first`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private changeHat(i: number) {
    const s = SONGS[i]; if (!s) return;
    try { this.hatMat.color.setHex(s.hat); } catch { /* hat optional */ }
    this.beam.setColor(s.color); this.ring.setColor(s.color); this.blip.color = '#' + s.color.toString(16).padStart(6, '0');
  }

  private completeSong() {
    if (!this.active || this.hecklerState === 'boo') return;
    const s = SONGS[this.song]; if (!s) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'street piano busker song' });
    this.game.hud.toast(`SONG ${this.song + 1}/4 PLAYED`, `${s.title} - +${PAY.petty} dollars - hat changed!`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.song++;
    if (this.song >= SONGS.length) { this.finishSet(); return; }
    this.changeHat(this.song);
    if (this.song === 2 && !this.heckled) this.spawnHeckler();
  }

  private spawnHeckler() {
    this.heckled = true;
    if (this.heckler) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.61)); } catch { /* default look */ }
    m.object.position.set(X + 6, 0, Z + 5);
    m.object.rotation.y = Math.atan2(X - (X + 6), Z - (Z + 5));
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.heckler = m; this.hecklerState = 'boo'; this.hecklerTimer = HECKLER_WINDOW;
    this.game.hud.toast('A HECKLER BOOS!', 'Play an encore before he storms off - or lose 10 seconds');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private playEncore() {
    if (this.hecklerState !== 'boo') return;
    this.game.hud.toast('ENCORE!', 'The heckler laughs and backs down - the crowd loves it');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.dismissHeckler();
  }

  private dismissHeckler() {
    if (!this.heckler) { this.hecklerState = 'none'; return; }
    this.hecklerState = 'leaving'; this.hecklerTimer = 1.5;
    this.hecklerFrom = { x: this.heckler.object.position.x, z: this.heckler.object.position.z };
  }

  private hecklerLost() {
    this.timeLeft = Math.max(0, this.timeLeft - HECKLER_LOSS);
    this.game.hud.toast('HECKLER WINS', `- ${HECKLER_LOSS} seconds - the crowd drifts`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.dismissHeckler();
  }

  private removeHeckler() {
    if (this.heckler) { this.group.remove(this.heckler.object); this.heckler = null; }
    this.hecklerState = 'none'; this.hecklerTimer = 0;
  }

  private updateHeckler(dt: number) {
    const h = this.heckler; if (!h) return;
    const cam = this.game.gfx.camera.position;
    if (this.hecklerState === 'boo') {
      const tx = X + 3.2, tz = Z + 2.4, dx = tx - h.object.position.x, dz = tz - h.object.position.z, d = Math.hypot(dx, dz);
      if (d > 0.2) {
        const step = Math.min(d, 2.4 * dt);
        h.object.position.x += (dx / d) * step; h.object.position.z += (dz / d) * step;
        h.object.rotation.y = Math.atan2(dx, dz);
      } else h.object.rotation.y = Math.atan2(X - h.object.position.x, Z - h.object.position.z);
      if (Math.hypot(cam.x - h.object.position.x, cam.z - h.object.position.z) < 120) { try { h.update(dt); } catch { /* not ready */ } }
      this.hecklerTimer -= dt;
      if (this.hecklerTimer <= 0) this.hecklerLost();
      return;
    }
    if (this.hecklerState === 'leaving') {
      this.hecklerTimer -= dt;
      const k = 1 - Math.max(0, this.hecklerTimer) / 1.5;
      h.object.position.x = this.hecklerFrom.x + (8 - this.hecklerFrom.x) * k;
      h.object.position.z = this.hecklerFrom.z + (8 - this.hecklerFrom.z) * k;
      h.object.rotation.y = Math.atan2(1, 1);
      if (Math.hypot(cam.x - h.object.position.x, cam.z - h.object.position.z) < 120) { try { h.play('walk', 0.1); h.update(dt); } catch { /* clip optional */ } }
      if (this.hecklerTimer <= 0) this.removeHeckler();
    }
  }

  private finishSet() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'street piano busker set complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'street-piano-busker', text: `All 4 songs played - +${PAY.job} dollars` });
    this.game.hud.toast('SET COMPLETE!', `All 4 songs - +${PAY.job} dollars - sets won ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endSet(true);
  }

  private endSet(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.beam.setVisible(false);
    this.removeHeckler();
    if (this.musicHeld) {
      this.musicHeld = false;
      const m = this.music();
      try {
        if (this.prevStation && m?.station !== this.prevStation) m?.play(this.prevStation);
        else if (!this.prevStation) m?.stop(1.5);
      } catch { /* music optional */ }
    }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'street-piano-busker', text: why }); this.game.hud.toast('SET OVER', why); }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - X, cam.z - Z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    if (this.hat) this.hat.position.y = 1.78 + (this.active ? Math.abs(Math.sin(this.game.time * 6)) * 0.12 : Math.sin(this.game.time * 2) * 0.03);
    const p = this.game.player.position;
    const nearSpot = !this.game.dead && !this.game.player.vehicle && (p.x - X) ** 2 + (p.z - Z) ** 2 < 36;
    const spCount = (() => { try { return (this.game as any).streetPiano?.debug?.().pianos ?? 0; } catch { return 0; } })();

    if (!this.active) {
      this.ring.set(X, 0.06, Z, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (nearSpot) (this.game as any).interact?.offer({
        id: 'street-piano-busker-start', x: X, y: 1, z: Z, r: 4.5, priority: 4,
        label: `Busk a set - 4 songs, finish pays ${PAY.job} dollars`,
        act: () => this.startSet(),
      });
      this.setHud(camNear ? `STREET PIANO BUSKER - 4 songs, each ${PAY.petty} dollars, finish ${PAY.job} dollars${spCount ? ` - ${spCount} street pianos in town` : ''}${this.wins ? ` - sets won ${this.wins}` : ''}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSet(false, 'Out of time'); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(X, 0.06, Z, 2.6 + Math.sin(this.game.time * 5) * 0.2);
    this.ring.setColor(SONGS[this.song]?.color ?? 0xffd23f);
    this.updateHeckler(dt);
    if (nearSpot) {
      if (this.hecklerState === 'boo') {
        (this.game as any).interact?.offer({
          id: 'street-piano-busker-encore', x: X, y: 1, z: Z, r: 4.5, priority: 7, hold: ENCORE_HOLD,
          label: `Play an encore - hold to work, heckler leaves (${Math.ceil(this.hecklerTimer)}s)`,
          act: () => this.playEncore(),
        });
      } else if (this.hecklerState === 'none') {
        const s = SONGS[this.song];
        if (s) (this.game as any).interact?.offer({
          id: `street-piano-busker-song-${this.song}`, x: X, y: 1, z: Z, r: 4.5, priority: 5, hold: WORK_HOLD,
          label: `Play ${s.title} ${this.song + 1}/4 - hold to work, +${PAY.petty} dollars`,
          act: () => this.completeSong(),
        });
      }
    }
    const s = SONGS[this.song];
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.hecklerState === 'boo'
      ? `HECKLER BOOING! Encore in ${Math.ceil(this.hecklerTimer)}s or lose ${HECKLER_LOSS}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${s ? s.title : ''} ${this.song + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - finish pays ${PAY.job} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, song: this.song, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      heckler: this.hecklerState, wins: this.wins };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeHeckler();
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).streetPianoBusker;
  }
}
