/**
 * S623 - Pocket Pigeon Post. Four small lofts (the real racing loft at
 * (-104, -120) plus three open-air perches, alley fallback (-37, -218)). Feed a
 * pigeon PAY.petty, it flies a merged-body bird with flapping wings to a
 * random contact's place over 30-60 s, then a dialogue reply brings gossip:
 * 50% a PAY.petty gift, 30% a wanted-free safehouse blip, 20% a rival
 * sighting worth +50 heat (about half a star). One pigeon at a time.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { PLACES } from '../missions/content/places';
import { CONTACTS } from '../missions/content/contacts';

interface Loft { x: number; z: number; name: string; }
interface Dest { key: string; x: number; z: number; }
interface Pt { x: number; y: number; z: number; }

const LOFTS: Loft[] = [
  { x: -104, z: -120, name: 'Midline Racing Loft' },
  { x: -37, z: -218, name: 'Park Perch' },
  { x: -316.5, z: 123, name: 'Rust Docks Perch' },
  { x: 316.5, z: -123, name: 'Palm Flats Perch' },
];
const DESTS: Dest[] = [
  { key: 'vex', x: PLACES.vexHQ.x, z: PLACES.vexHQ.z },
  { key: 'brisk', x: PLACES.briskYard.x, z: PLACES.briskYard.z },
  { key: 'doc', x: PLACES.docClinic.x, z: PLACES.docClinic.z },
  { key: 'lux', x: PLACES.luxBank.x, z: PLACES.luxBank.z },
  { key: 'corva', x: PLACES.briskWarehouse.x, z: PLACES.briskWarehouse.z },
  { key: 'wren', x: PLACES.luxLockup.x, z: PLACES.luxLockup.z },
];
const WOOD = 0x7a5a38, WOOD_D = 0x4a3620, WICKER = 0xb09a68, GREY = 0x8a8f96, GOLD = 0xc9a24a, TEAL = 0x2f6f6a;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PigeonPost implements System {
  static anchor = { x: -41, z: -82, r: 720 }; // lofts span the city; build is one merged mesh
  private group = new THREE.Group();
  private bird = new THREE.Group();
  private birdBody: THREE.Mesh | null = null;
  private wingL: THREE.Mesh | null = null;
  private wingR: THREE.Mesh | null = null;
  private rings: InstHandle[] = [];
  private safeRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23e', size: 9 };
  private safeBlip: Blip = { x: 0, z: 0, color: '#3cdc5a', size: 11 };
  private rivalBlip: Blip = { x: 0, z: 0, color: '#ff5544', size: 10 };
  private flying = false;
  private path: Pt[] = [];
  private segLens: number[] = [];
  private totalLen = 0;
  private travelled = 0;
  private speed = 0;
  private duration = 0;
  private elapsed = 0;
  private dest: Dest | null = null;
  private loft: Loft | null = null;
  private safe: { x: number; z: number; until: number; used: boolean } | null = null;
  private rivalUntil = 0;
  private rivalAt: Dest | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).pigeonPost = this;
    this.group.name = 'pigeon-post';
    this.game.gfx.scene.add(this.group);
    this.bird.name = 'pigeon-post-bird';
    this.bird.visible = false;
    this.game.gfx.scene.add(this.bird);
    this.buildCoops();
    this.buildBird();
    this.safeRing = inst.add('ring', { x: 0, y: 0.1, z: 0, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.flying) this.cancelFlight(); });
  }

  busy(): boolean { return this.flying; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildCoops() {
    const parts: THREE.BufferGeometry[] = [];
    for (const l of LOFTS) {
      const y = this.groundY(l.x, l.z);
      for (const [px, pz] of [[-1.6, -1], [1.6, -1], [-1.6, 1], [1.6, 1]] as const)
        part(parts, new THREE.BoxGeometry(0.14, 2.2, 0.14), WOOD_D, l.x + px, y + 1.1, l.z + pz);
      part(parts, new THREE.BoxGeometry(4.4, 0.14, 3.0), WOOD, l.x, y + 2.3, l.z);
      part(parts, new THREE.BoxGeometry(4.6, 0.08, 3.2), WICKER, l.x, y + 2.45, l.z);
      for (let i = 0; i < 3; i++)
        part(parts, new THREE.BoxGeometry(1.2, 0.8, 1.0), i % 2 ? WOOD : WICKER, l.x - 1.3 + i * 1.3, y + 1.0, l.z - 0.8);
      part(parts, new THREE.BoxGeometry(3.2, 0.1, 0.25), WOOD_D, l.x, y + 1.55, l.z + 0.9);
      part(parts, new THREE.CylinderGeometry(0.35, 0.45, 0.18, 8), GOLD, l.x + 1.1, y + 0.1, l.z + 1.1);
      part(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5), TEAL, l.x - 1.4, y + 0.25, l.z + 1.1);
      this.rings.push(inst.add('ring', { x: l.x, y: y + 0.08, z: l.z, scale: 3.4, color: 0xffd23e, owner: this.group }));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'pigeon-post-coops'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBird() {
    const body = tint(flat(new THREE.BoxGeometry(0.24, 0.13, 0.58)), GREY);
    const head = tint(flat(new THREE.SphereGeometry(0.1, 8, 6).translate(0, 0.05, 0.33)), 0xe8e8e6);
    const tail = tint(flat(new THREE.BoxGeometry(0.32, 0.03, 0.3).translate(0, 0.02, -0.44)), 0x3c4046);
    const beak = tint(flat(new THREE.ConeGeometry(0.035, 0.11, 6).rotateX(Math.PI / 2).translate(0, 0.05, 0.47)), GOLD);
    const geo = mergeGeometries([body, head, tail, beak], false);
    if (geo) {
      this.birdBody = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      this.birdBody.castShadow = false;
      this.bird.add(this.birdBody);
    }
    const wingMat = mats.std({ color: 0xa8adb4, roughness: 0.7 });
    const geoR = flat(new THREE.BoxGeometry(0.62, 0.03, 0.26).translate(0.31, 0, 0));
    const geoL = flat(new THREE.BoxGeometry(0.62, 0.03, 0.26).translate(-0.31, 0, 0));
    this.wingR = new THREE.Mesh(geoR, wingMat);
    this.wingL = new THREE.Mesh(geoL, wingMat);
    this.wingR.position.x = 0.1; this.wingL.position.x = -0.1;
    this.wingR.castShadow = this.wingL.castShadow = false;
    this.bird.add(this.wingR, this.wingL);
    this.bird.scale.setScalar(1.5);
  }

  private nearestLoft(): { loft: Loft; d2: number } {
    const p = this.game.player.position;
    let best = LOFTS[0], bd = Infinity;
    for (const l of LOFTS) { const d2 = (p.x - l.x) ** 2 + (p.z - l.z) ** 2; if (d2 < bd) { bd = d2; best = l; } }
    return { loft: best, d2: bd };
  }

  private release(loft: Loft) {
    if (this.flying || this.game.dead || this.game.player.vehicle) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to feed the bird`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'pigeon post feed' });
    const dest = DESTS[Math.floor(Math.random() * DESTS.length)];
    const gy = this.groundY(loft.x, loft.z), dy = this.groundY(dest.x, dest.z);
    const mx = (loft.x + dest.x) / 2, mz = (loft.z + dest.z) / 2;
    this.path = [
      { x: loft.x, y: gy + 1.6, z: loft.z },
      { x: mx, y: 38, z: mz },
      { x: dest.x, y: 30, z: dest.z },
      { x: dest.x, y: dy + 1.6, z: dest.z },
    ];
    this.segLens = []; this.totalLen = 0;
    for (let i = 0; i < this.path.length - 1; i++) {
      const a = this.path[i], b = this.path[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      this.segLens.push(len); this.totalLen += len;
    }
    const dist = Math.hypot(dest.x - loft.x, dest.z - loft.z);
    this.duration = THREE.MathUtils.clamp(dist / 11, 30, 60);
    this.speed = this.totalLen / this.duration;
    this.travelled = 0; this.elapsed = 0;
    this.dest = dest; this.loft = loft; this.flying = true;
    this.bird.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-post', text: `Letter away to ${CONTACTS[dest.key as keyof typeof CONTACTS].name}` });
    this.game.hud.toast('PIGEON RELEASED', `Letter to ${CONTACTS[dest.key as keyof typeof CONTACTS].name} - reply in about ${Math.round(this.duration)} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(loft.x, 2, loft.z) });
  }

  private cancelFlight() {
    this.flying = false; this.bird.visible = false; this.dest = null;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'pigeon-post' });
    this.setHud('');
  }

  private arrive() {
    const dest = this.dest;
    this.flying = false; this.bird.visible = false; this.dest = null;
    if (!dest) return;
    this.game.bus.emit('mission', { kind: 'pass', id: 'pigeon-post' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    void this.deliver(dest);
  }

  private async deliver(dest: Dest) {
    const roll = Math.random();
    const kind: 'cash' | 'safe' | 'rival' = roll < 0.5 ? 'cash' : roll < 0.8 ? 'safe' : 'rival';
    const name = CONTACTS[dest.key as keyof typeof CONTACTS].name;
    const lines = kind === 'cash'
      ? [{ who: dest.key, text: `Your bird just landed here, so here is the gossip: my cousin owes me and I told him to pay you. ${PAY.petty} dollars, on the house.` }]
      : kind === 'safe'
        ? [{ who: dest.key, text: 'Letter received. Good news - the old loft house out past the blocks is empty and the heat never looks there. Head to the green ring if things get hot.' }]
        : [{ who: dest.key, text: 'Careful - I just saw your rival near here. They spotted the bird, and now they will spot you. Move.' }];
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      try { await d.play(lines); } catch { /* dialogue busy */ }
      if (this.disposed) return;
    }
    if (kind === 'cash') {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pigeon gossip tip' });
      this.game.hud.toast('GOSSIP PAID OFF', `+${PAY.petty} dollars from ${name}`);
    } else if (kind === 'safe') {
      const home = LOFTS.reduce((a, b) => (Math.hypot(b.x - this.game.player.position.x, b.z - this.game.player.position.z) > Math.hypot(a.x - this.game.player.position.x, a.z - this.game.player.position.z) ? b : a));
      this.safe = { x: home.x, z: home.z, until: this.game.time + 240, used: false };
      this.game.hud.toast('SAFEHOUSE MARKED', `${home.name} - green ring, wanted-free for 4 minutes`);
    } else {
      this.rivalAt = dest; this.rivalUntil = this.game.time + 90;
      try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
      this.game.hud.toast('RIVAL SIGHTING', `${name} saw your rival - about half a star of heat`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private moveBird(dt: number) {
    this.travelled += this.speed * dt;
    this.elapsed += dt;
    let rem = Math.min(this.travelled, this.totalLen);
    let px = this.path[0].x, py = this.path[0].y, pz = this.path[0].z, yaw = 0;
    for (let i = 0; i < this.segLens.length; i++) {
      const a = this.path[i], b = this.path[i + 1];
      if (rem <= this.segLens[i]) {
        const f = this.segLens[i] ? rem / this.segLens[i] : 0;
        px = a.x + (b.x - a.x) * f; py = a.y + (b.y - a.y) * f; pz = a.z + (b.z - a.z) * f;
        yaw = Math.atan2(b.x - a.x, b.z - a.z);
        break;
      }
      rem -= this.segLens[i]; px = b.x; py = b.y; pz = b.z;
      yaw = Math.atan2(b.x - a.x, b.z - a.z);
    }
    const bob = Math.sin(this.elapsed * 9) * 0.35;
    this.bird.position.set(px, py + bob, pz);
    this.bird.rotation.set(0, yaw, Math.sin(this.elapsed * 9) * 0.08);
    const flap = Math.sin(this.elapsed * 14) * 0.95;
    if (this.wingR) this.wingR.rotation.z = flap;
    if (this.wingL) this.wingL.rotation.z = -flap;
    if (this.travelled >= this.totalLen) this.arrive();
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const near = this.nearestLoft();
    const camNear = LOFTS.some((l) => (cam.x - l.x) ** 2 + (cam.z - l.z) ** 2 < 600 * 600);
    this.group.visible = camNear || this.flying;
    if (!this.group.visible && !this.flying) { this.setHud(''); return; }

    if (!this.flying && !this.game.dead && !this.game.player.vehicle && near.d2 < 25) {
      (this.game as any).interact?.offer({
        id: 'pigeon-post', x: near.loft.x, y: 1, z: near.loft.z, r: 5, priority: 3,
        label: `Feed pigeon & send a letter - ${PAY.petty} dollars`,
        act: () => this.release(near.loft),
      });
    } else if (this.flying) {
      this.setHud(this.dest ? `Pigeon away to ${CONTACTS[this.dest.key as keyof typeof CONTACTS].name} - ${Math.max(0, Math.ceil(this.duration - this.elapsed))} s` : '');
    }

    if (this.flying) {
      this.moveBird(dt);
      if (this.dest && !this.flying) return;
      if (this.dest) {
        this.blip.x = this.dest.x; this.blip.z = this.dest.z;
        this.blip.color = CONTACTS[this.dest.key as keyof typeof CONTACTS].color;
        this.game.frameBlips.push(this.blip);
      }
    } else if (near.d2 < 150 * 150) {
      this.blip.x = near.loft.x; this.blip.z = near.loft.z; this.blip.color = '#ffd23e';
      this.game.frameBlips.push(this.blip);
      if (!this.safe || this.game.time > this.safe.until) this.setHud('');
    }

    if (this.safe && this.game.time <= this.safe.until) {
      this.safeBlip.x = this.safe.x; this.safeBlip.z = this.safe.z;
      this.game.frameBlips.push(this.safeBlip);
      this.safeRing.set(this.safe.x, this.groundY(this.safe.x, this.safe.z) + 0.1, this.safe.z, 3);
      this.safeRing.setVisible(true);
      if (!this.safe.used && (p.x - this.safe.x) ** 2 + (p.z - this.safe.z) ** 2 < 64) {
        this.safe.used = true;
        if (this.game.wanted.level > 0) {
          try { this.game.wanted.addHeat(-100); } catch { /* wanted not ready */ }
          this.game.hud.toast('SAFEHOUSE', 'The heat goes cold here - one star gone');
        } else {
          this.game.hud.toast('SAFEHOUSE', 'Quiet. Nobody is looking for you here');
        }
      }
      if (!this.flying) this.setHud(`Safehouse: ${Math.max(0, Math.ceil(this.safe.until - this.game.time))} s left`);
    } else {
      this.safe = null;
      this.safeRing.setVisible(false);
    }
    if (this.rivalAt && this.game.time <= this.rivalUntil) {
      this.rivalBlip.x = this.rivalAt.x; this.rivalBlip.z = this.rivalAt.z;
      this.game.frameBlips.push(this.rivalBlip);
    } else this.rivalAt = null;
  }

  debug() {
    return {
      active: this.flying,
      visible: this.bird.visible || this.group.visible,
      flying: this.flying,
      contact: this.dest?.key ?? '',
      remaining: this.flying ? Math.max(0, Math.ceil(this.duration - this.elapsed)) : 0,
      lofts: LOFTS.length,
      safehouse: !!this.safe,
      rival: !!this.rivalAt,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.bird);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.bird.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.rings) h.remove();
    this.safeRing.remove();
    this.hud?.remove();
    delete (this.game as any).pigeonPost;
  }
}
