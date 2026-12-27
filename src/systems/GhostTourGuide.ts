/**
 * S690 - Ghost Tour Guide: sell the shivers, keep it clean.
 * At 19:00-23:00 the kiosk at (-18,-30) offers a 4-minute ghost tour:
 * 5 haunted stops in order (nearest venues when game.venues has scanned,
 * fallback diamond around the kiosk). Hold to work 2 s at a stop to tell a
 * story (game.dialogue) for PAY.petty; finishing all 5 pays PAY.gig.
 * A spooked tourist ped flees once per tour (guaranteed at stop 2, else
 * 40% per stop): hold to work 1 s to calm them or lose that stop.
 * No wanted is ever raised. One blip, one ped, idle outside hours.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const KX = -18, KZ = -30;
const TOUR_SECONDS = 240;
const COUNT = 5;
const NEAR = 600;
const SPOOK_SECONDS = 12;
const FALLBACK: { x: number; z: number; name: string }[] = [
  { x: -38, z: -30, name: 'The Lantern Arch' },
  { x: -18, z: -50, name: 'Widow Hall Steps' },
  { x: -38, z: -50, name: 'The Drowned Bell' },
  { x: 2, z: -30, name: 'Sailor Sam Alley' },
  { x: -18, z: -10, name: 'The Clock That Stopped' },
];
const STORIES: string[][] = [
  ['The lantern burned for thirty years with no flame. Sailors swore it lit the way home for the dead - and tonight, it flickers for you.', 'Tourist: I did not see that. Did I?'],
  ['Widow Hall lost its last ghost in 1889, they say. The caretaker still leaves a teacup on the steps, just in case she is thirsty.', 'Tourist: That is... actually sweet. Creepy, but sweet.'],
  ['The bell rang itself the night the harbour flooded. No one touched it. No one wanted to.', 'Tourist: My hair is standing up. I am not even joking.'],
  ['Sailor Sam hid his treasure under the third cobble. The third cobble is gone. The map is gone. Sam is not.', 'Tourist: I am checking my pockets. I am checking all my pockets.'],
  ['This clock stopped at 11:47 the night the whole street went dark. Every watch in Havoc Bay stopped too. Ask the jeweller.', 'Tourist: Eleven forty-seven... that is exactly when I heard that scratching.'],
];
const SPOOK_LINES = [
  'A shape moved behind the fog! A shape!',
  'That whisper had no mouth! I heard it!',
  'The air just went cold. I am leaving. I am leaving now!',
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class GhostTourGuide implements System {
  static anchor = { x: KX, z: KZ, r: 70 };
  private group = new THREE.Group();
  private kioskRing!: InstHandle;
  private stopRing!: InstHandle;
  private ghostOrb!: InstHandle;
  private blip: Blip = { x: KX, z: KZ, color: '#b388ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private stops: { x: number; z: number; name: string }[] = FALLBACK;
  private stopIdx = 0;
  private storiesTold = 0;
  private lost = 0;
  private timeLeft = 0;
  private tours = 0;
  private storyBusy = false;
  private spooked = false;
  private spookLeft = 0;
  private spookTried = false;
  private ped: CharacterModel | null = null;
  private candleMat = mats.unique({ color: 0xffd98a, emissive: 0xffaa33, emissiveIntensity: 1.2 });
  private coach: THREE.Group | null = null;
  private doorTex: THREE.CanvasTexture | null = null;

  constructor(private game: Game) {
    (game as any).ghostTourGuide = this;
    this.group.name = 'ghost-tour-guide';
    this.game.gfx.scene.add(this.group);
    this.buildKiosk();
    props.add(this.group, 'sign', { x: KX, z: KZ, rotY: -2.0, text: 'GHOST', color: 0xb388ff });
    this.kioskRing = inst.add('ring', { x: KX, y: 0.06, z: KZ, scale: 2.5, color: 0xb388ff, owner: this.group, visible: false });
    this.stopRing = inst.add('ring', { x: KX, y: 0.06, z: KZ, scale: 2.2, color: 0xb388ff, owner: this.group, visible: false });
    this.ghostOrb = inst.add('orb', { x: KX, y: 1.6, z: KZ, scale: 0.35, color: 0xd9c2ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d9c2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endTour(false, 'You went down mid-tour'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghost-tour', name: 'GHOST TOUR', glyph: 'G', bg: '#3b235e',
        rows: () => [
          { t: 'Ghost Tour Guide', s: this.active ? `Stop ${this.stopIdx + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '19:00-23:00, 5 stops, finish pays ' + PAY.gig + ' dollars', c: '#d9c2ff' },
          { t: 'Start the tour', s: this.active ? 'Tour live' : 'Kiosk at -18, -30', act: () => this.startTour() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPed();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }

  private buildKiosk() {
    // Kiosk deleted: a horse-less coach on the plaza edge. Black lacquer
    // body, oxblood curtains, brass lanterns, shaft lying ready on the ground.
    const coach = new THREE.Group(); coach.name = 'ghost-tour-coach';
    coach.position.set(KX, 0, KZ); coach.visible = false; this.group.add(coach); this.coach = coach;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.6, 1.05, 1.3), 0x14100d, 0, 1.05, 0); // lacquer body
    part(parts, new THREE.BoxGeometry(2.7, 0.14, 1.4), 0xb8924e, 0, 1.62, 0); // brass trim
    part(parts, new THREE.BoxGeometry(2.7, 0.12, 1.4), 0xb8924e, 0, 0.55, 0);
    part(parts, new THREE.BoxGeometry(2.4, 0.5, 1.2), 0x241c16, 0, 0.3, 0); // underbody
    // curved roof
    const roof = new THREE.CylinderGeometry(0.68, 0.68, 2.6, 12, 1, false, 0, Math.PI);
    roof.rotateZ(Math.PI / 2); roof.translate(0, 1.69, 0);
    parts.push(tint(roof.toNonIndexed(), 0x1c1510));
    // oxblood curtains on both sides
    for (const sz of [-0.67, 0.67]) for (let i = 0; i < 3; i++) part(parts, new THREE.BoxGeometry(0.62, 0.62, 0.04), 0x8d4f3f, -0.7 + i * 0.7, 1.15, sz);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.3 }));
      mesh.name = 'ghost-tour-coach-body'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); coach.add(mesh);
    }
    // four thin wheels: 0.9 m in front, 1.3 m behind
    const wheel = (x: number, z: number, r: number) => {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.12, 16), mats.std({ color: 0x1c1c1c, roughness: 0.6, metalness: 0.3 }));
      w.rotation.x = Math.PI / 2; w.position.set(x, r, z); w.castShadow = false; coach.add(w);
      const hub = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.85 }));
      hub.position.set(x, r, z + 0.08); hub.castShadow = false; coach.add(hub);
    };
    wheel(-1.05, 0.7, 0.45); wheel(-1.05, -0.7, 0.45); wheel(1.05, 0.7, 0.65); wheel(1.05, -0.7, 0.65);
    // two brass lanterns, amber
    for (const z of [-0.72, 0.72]) {
      const cage = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.26, 0.18), mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.85 }));
      cage.position.set(-1.35, 1.35, z); cage.castShadow = false; coach.add(cage);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), this.candleMat);
      glow.position.set(-1.35, 1.35, z); glow.castShadow = false; coach.add(glow);
    }
    // door stands open, step down
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.0, 0.06), mats.std({ color: 0x241c16, roughness: 0.35, metalness: 0.3 }));
    door.position.set(0.55, 1.05, 0.95); door.rotation.y = 0.7; door.castShadow = false; coach.add(door);
    const step = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.45), mats.std({ color: 0x6b4a33, roughness: 0.85 }));
    step.position.set(0.55, 0.35, 0.85); step.castShadow = false; coach.add(step);
    // the tour's name in thin brass letters on the door
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const c = cv.getContext('2d')!; c.fillStyle = '#14100d'; c.fillRect(0, 0, 512, 128);
    c.fillStyle = '#b8924e'; c.font = '700 64px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('GHOST TOUR', 256, 66);
    this.doorTex = new THREE.CanvasTexture(cv); this.doorTex.colorSpace = THREE.SRGBColorSpace;
    const name = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.14), mats.std({ map: this.doorTex, roughness: 0.5, metalness: 0.4 }));
    name.position.set(0.55, 1.3, 1.0); name.rotation.y = 0.7; name.castShadow = false; coach.add(name);
    // shaft lying ready on the ground, as if the horses had just gone
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), mats.std({ color: 0x6b4a33, roughness: 0.85 }));
    shaft.rotation.z = Math.PI / 2; shaft.position.set(-2.9, 0.08, 0.6); shaft.castShadow = false; coach.add(shaft);
    const cross = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.0, 8), mats.std({ color: 0x6b4a33, roughness: 0.85 }));
    cross.rotation.x = Math.PI / 2; cross.position.set(-2.9, 0.08, 0.6); cross.castShadow = false; coach.add(cross);
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.47));
      m.object.position.set(KX + 2.4, 0, KZ + 2.4);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private pickStops(): { x: number; z: number; name: string }[] {
    const out: { x: number; z: number; name: string }[] = [];
    try {
      const list = (this.game as any).venues?.list?.() as Array<{ name: string; cx: number; cz: number }> | undefined;
      if (list?.length) {
        const cand = list.filter((v) => { const d = Math.hypot(v.cx - KX, v.cz - KZ); return d >= 12 && d <= 110; })
          .sort((a, b) => Math.hypot(a.cx - KX, a.cz - KZ) - Math.hypot(b.cx - KX, b.cz - KZ));
        for (const v of cand) {
          if (out.length >= COUNT) break;
          if (out.every((o) => Math.hypot(o.x - v.cx, o.z - v.cz) >= 18)) out.push({ x: Math.round(v.cx), z: Math.round(v.cz), name: v.name });
        }
      }
    } catch { /* venues not scanned yet: fallback below */ }
    for (const f of FALLBACK) {
      if (out.length >= COUNT) break;
      if (out.every((o) => Math.hypot(o.x - f.x, o.z - f.z) >= 18)) out.push(f);
    }
    return out.length ? out : FALLBACK.slice();
  }

  private startTour() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('GHOST TOURS', 'Tours run 19:00-23:00 - come back after dark'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - KX, p.z - KZ) > 8) { this.game.hud.toast('GHOST TOUR', 'Go to the tour kiosk first'); return; }
    this.stops = this.pickStops();
    if (this.coach) this.coach.visible = true;
    this.active = true; this.stopIdx = 0; this.storiesTold = 0; this.lost = 0;
    this.timeLeft = TOUR_SECONDS; this.spooked = false; this.spookTried = false;
    this.showStop();
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-tour-guide', text: 'Ghost tour - 5 haunted stops' });
    this.game.hud.toast('GHOST TOUR!', `5 stops in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(KX, 1, KZ) }); } catch { /* optional */ }
  }

  private currentStop() { return this.stops[this.stopIdx] ?? FALLBACK[0]; }

  private showStop() {
    const s = this.currentStop();
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.spooked ? '#ff5a3a' : '#b388ff'; this.blip.size = 9;
    this.stopRing.set(s.x, 0.06, s.z, 2.2); this.stopRing.setColor(this.spooked ? 0xff5a3a : 0xb388ff); this.stopRing.setVisible(true);
    this.ghostOrb.set(s.x, 1.6, s.z, 0.35); this.ghostOrb.setVisible(true);
    if (this.ped) {
      this.ped.object.position.set(s.x + 1.6, 0, s.z + 1.6);
      this.ped.object.rotation.y = Math.PI;
      this.ped.object.visible = true;
      try { this.ped.play('idle', 0); } catch { /* not ready */ }
    }
  }

  private spook() {
    this.spooked = true; this.spookLeft = SPOOK_SECONDS; this.spookTried = true;
    this.game.hud.toast('SPOOKED TOURIST!', `They are fleeing - calm them in ${SPOOK_SECONDS}s or lose this stop`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    if (this.ped) { try { this.ped.play('run', 0.1); } catch { /* clip optional */ } }
    this.showStop();
  }

  private calm() {
    if (!this.active || !this.spooked) return;
    this.spooked = false;
    this.game.hud.toast('TOURIST CALMED', 'Back in line - now tell the story');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.showStop();
  }

  private async tellStory() {
    if (!this.active || this.spooked || this.storyBusy) return;
    const s = this.currentStop();
    this.storyBusy = true;
    const lines = STORIES[this.stopIdx % STORIES.length];
    try {
      const d = (this.game as any).dialogue;
      if (d && typeof d.play === 'function') {
        await d.play([
          { who: 'guide', text: `${s.name}. ${lines[0]}` },
          { who: 'player', text: lines[1] },
        ]);
      }
    } catch { /* dialogue optional: story still counts */ }
    this.storyBusy = false;
    if (this.disposed || !this.active) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost tour story' });
    this.game.hud.toast(`STOP ${this.stopIdx + 1}/${COUNT}`, `${s.name} told - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) }); } catch { /* optional */ }
    this.storiesTold++;
    this.advance();
  }

  private advance() {
    this.spooked = false; this.spookTried = false; this.storyBusy = false;
    this.stopIdx++;
    if (this.stopIdx >= COUNT) { this.finishTour(); return; }
    // Spooked tourist: guaranteed at stop 2, else 40% - once per stop.
    if (this.stopIdx === 1 || Math.random() < 0.4) this.spook(); else this.showStop();
  }

  private loseStop() {
    this.lost++;
    this.game.hud.toast('STOP LOST', `The tourist fled - no pay for ${this.currentStop().name}`);
    this.advance();
  }

  private finishTour() {
    this.tours++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost tour complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-tour-guide', text: `${this.storiesTold}/${COUNT} stories - +${PAY.gig} dollars` });
    this.game.hud.toast('TOUR COMPLETE!', `${this.storiesTold}/${COUNT} stories, ${this.lost} lost - +${PAY.gig} dollars`);
    this.endTour(true);
  }

  private endTour(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.spooked = false; this.storyBusy = false;
    if (this.coach) this.coach.visible = false;
    this.stopRing.setVisible(false); this.ghostOrb.setVisible(false);
    if (this.ped) this.ped.object.visible = false;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-tour-guide', text: why });
      this.game.hud.toast('TOUR OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - KX, cam.z - KZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      if (this.ped) this.ped.object.visible = false;
      this.kioskRing.set(KX, 0.06, KZ, 2.5);
      this.kioskRing.setVisible(camNear);
      if (camNear) { this.blip.x = KX; this.blip.z = KZ; this.blip.color = this.open() ? '#b388ff' : '#7a6a99'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - KX) ** 2 + (p.z - KZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'ghost-tour-start', x: KX, y: 1, z: KZ, r: 8, priority: 4,
          label: `Start ghost tour - 5 stops, finish pays ${PAY.gig} dollars`,
          act: () => this.startTour(),
        });
      }
      this.setHud(camNear ? (this.open() ? `GHOST TOURS - 5 stops, finish pays ${PAY.gig} dollars - tours banked ${this.tours}` : 'GHOST TOURS CLOSED - back 19:00-23:00') : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endTour(false, `Out of time at stop ${this.stopIdx + 1} of ${COUNT}`); return; }
    if (this.spooked) {
      this.spookLeft -= dt;
      if (this.ped) {
        const px = this.ped.object.position;
        const dx = px.x - this.blip.x, dz = px.z - this.blip.z;
        const d = Math.hypot(dx, dz);
        if (d < 9) { const step = Math.min(2.2 * dt, 9 - d); px.x += (dx / (d || 1)) * step; px.z += (dz / (d || 1)) * step; }
      }
      if (this.spookLeft <= 0) { this.loseStop(); return; }
    }
    this.game.frameBlips.push(this.blip);
    this.stopRing.set(this.blip.x, 0.06, this.blip.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.ghostOrb.set(this.blip.x, 1.6 + Math.sin(this.game.time * 2.2) * 0.25, this.blip.z, 0.35 + Math.sin(this.game.time * 3) * 0.08);
    const s = this.currentStop();
    if (this.spooked && this.ped) {
      const px = this.ped.object.position;
      if ((p.x - px.x) ** 2 + (p.z - px.z) ** 2 < 12.25 && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'ghost-tour-calm', x: px.x, y: 1.3, z: px.z, r: 3.5, priority: 7, hold: 1,
          label: `Calm the spooked tourist - hold to work - ${Math.ceil(this.spookLeft)}s left`,
          act: () => this.calm(),
        });
      }
    } else if (!this.storyBusy && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'ghost-tour-story', x: s.x, y: 1.3, z: s.z, r: 3.5, priority: 6, hold: 2,
        label: `Tell the ${s.name} story ${this.stopIdx + 1}/${COUNT} - hold to work, +${PAY.petty} dollars`,
        act: () => { void this.tellStory(); },
      });
    }
    if (this.ped && Math.hypot(cam.x - KX, cam.z - KZ) < 120) { try { this.ped.update(dt); } catch { /* not ready */ } }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.spooked
      ? `SPOOKED TOURIST - CALM THEM - ${Math.ceil(this.spookLeft)}s - stop ${this.stopIdx + 1}/${COUNT}`
      : `${s.name.toUpperCase()} ${this.stopIdx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m away`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.stopIdx, stories: this.storiesTold,
      lost: this.lost, spooked: this.spooked, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      tours: this.tours, open: this.open(), ped: !!this.ped, x: KX, z: KZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.kioskRing.remove(); this.stopRing.remove(); this.ghostOrb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.candleMat.dispose(); this.doorTex?.dispose(); this.doorTex = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).ghostTourGuide;
  }
}
