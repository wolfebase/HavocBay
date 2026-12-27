import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { districtAt, EXTENT } from '../world/Layout';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

interface ItemDef { key: string; name: string; color: number; hex: string; emoji: string; desc: string }
const ITEMS: ItemDef[] = [
  { key: 'wallet', name: 'Wallet', color: 0x8a5a2a, hex: '#ffd23f', emoji: 'Wallet', desc: 'brown leather, full of cards' },
  { key: 'phone', name: 'Phone', color: 0x22262e, hex: '#4dd8ff', emoji: 'Phone', desc: 'cracked screen, ringing softly' },
  { key: 'keys', name: 'Keys', color: 0xd9b24a, hex: '#7ad37a', emoji: 'Keys', desc: 'on a red keyring with a bottle opener' },
];

interface Post {
  def: ItemDef;
  x: number; z: number;
  district: string;
  dist: number;
  seed: number;
}

const HOLD_S = 1.5;
const WORK_R = 5;
const TIME_LIMIT = 180;
const REFRESH_S = 30;
const FINDER_SPEED = 3.4;

export class LostFoundApp implements System {
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private orb: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23f', size: 9 };
  private posts: Post[] = [];
  private live: { post: Post; deadline: number; finderAt: number } | null = null;
  private finder: CharacterModel | null = null;
  private finderX = 0; private finderZ = 0; private finderSeed = 0;
  private itemMesh: THREE.Mesh | null = null;
  private itemGeo: THREE.BoxGeometry | null = null;
  private acc = 1;
  private refreshAcc = 0;
  private wasOpen = false;
  private opens = 0;
  private recovered = 0;
  private lost = 0;
  private earned = 0;
  private bob = 0;

  constructor(private game: Game) {
    (game as any).lostFoundApp = this;
    this.group.name = 'lost-found';
    game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
      this.orb = inst.add('orb', { x: 0, y: 1, z: 0, scale: 0.45, color: 0xffd23f, owner: this.group, visible: false });
    } catch { this.ring = null; this.orb = null; }
    this.refreshPosts(true);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'lostfound', name: 'LOST & FOUND', glyph: 'L', bg: '#2e6b4a', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  private toast(big: string, small: string) { try { this.game.hud.toast(big, small); } catch { /* optional */ } }
  private pay(amount: number, reason: string) { try { this.game.bus.emit('cash', { amount, reason }); } catch { /* optional */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private makeTarget(): { x: number; z: number } {
    const p = this.game.player.position;
    const limit = EXTENT - 24;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = 100 + Math.random() * 100;
      const x = Math.max(-limit, Math.min(limit, p.x + Math.cos(a) * d));
      const z = Math.max(-limit, Math.min(limit, p.z + Math.sin(a) * d));
      if (Math.hypot(x - p.x, z - p.z) >= 90) return { x, z };
    }
    return { x: Math.max(-limit, Math.min(limit, p.x + 120)), z: p.z };
  }

  private refreshPosts(force = false) {
    if (!force && this.refreshAcc < REFRESH_S) return;
    this.refreshAcc = 0;
    const pp = this.game.player.position;
    const next: Post[] = [];
    for (let i = 0; i < ITEMS.length; i++) {
      const def = ITEMS[i];
      // Keep the live post's target stable; regenerate the others.
      const old = this.posts[i];
      if (this.live && old && this.live.post === old) { next.push(old); continue; }
      const t = this.makeTarget();
      next.push({ def, x: t.x, z: t.z, district: districtAt(t.x, t.z).name, dist: Math.hypot(t.x - pp.x, t.z - pp.z), seed: Math.random() });
    }
    this.posts = next;
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Lost & Found closed', dim: true }];
    const rows: PhoneRow[] = [
      { t: `Recovered: ${this.recovered} · Lost: ${this.lost}`, s: `${this.earned} dollars earned - tap a lost item, follow the blip, hold to recover it`, c: '#ffd23f' },
    ];
    for (let i = 0; i < this.posts.length; i++) {
      const p = this.posts[i];
      if (this.live && this.live.post === p) {
        const left = Math.max(0, Math.ceil(this.live.deadline - this.game.time));
        rows.push({ t: `${p.def.name} - BLIP ON`, s: `${p.district} · ${Math.round(p.dist)} m · ${left} s left - hold at the blip to recover for ${PAY.job} dollars`, c: '#ffd23f', act: () => this.clearLive('Blip cleared - item still out there') });
      } else if (this.live) {
        rows.push({ t: `${p.def.name} - busy`, s: `Another item is live - ${p.district} · about ${Math.round(p.dist)} m`, c: '#888', dim: true });
      } else {
        rows.push({ t: `${p.def.name} - ${p.def.desc}`, s: `Last seen in ${p.district} · about ${Math.round(p.dist)} m - tap to drop the blip`, c: '#ffd23f', act: () => this.start(p) });
      }
    }
    return rows;
  }

  private start(post: Post) {
    if (this.disposed || this.live) return;
    this.live = { post, deadline: this.game.time + TIME_LIMIT, finderAt: this.game.time + 2 + Math.random() * 6 };
    this.blip.x = post.x; this.blip.z = post.z; this.blip.color = post.def.hex;
    this.spawnItem(post);
    this.toast('LOST & FOUND', `${post.def.name} in ${post.district} - follow the blip, ${TIME_LIMIT} s. A finder may race you there.`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private spawnItem(post: Post) {
    this.clearItemMesh();
    try {
      if (!this.itemGeo) this.itemGeo = new THREE.BoxGeometry(0.5, 0.32, 0.12);
      const mesh = new THREE.Mesh(this.itemGeo, mats.std({ color: post.def.color, roughness: 0.6 }));
      mesh.position.set(post.x, 0.35, post.z);
      mesh.rotation.y = Math.random() * Math.PI;
      mesh.castShadow = false;
      this.group.add(mesh);
      this.itemMesh = mesh;
    } catch { this.itemMesh = null; }
  }

  private clearItemMesh() {
    if (this.itemMesh) { this.group.remove(this.itemMesh); this.itemMesh = null; }
  }

  private spawnFinder(post: Post) {
    if (this.finder || this.disposed) return;
    const a = Math.random() * Math.PI * 2;
    this.finderX = post.x + Math.cos(a) * 55;
    this.finderZ = post.z + Math.sin(a) * 55;
    this.finderSeed = Math.random();
    try {
      const female = Math.random() < 0.5;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', female, () => 0.2 + this.finderSeed * 0.6));
      m.object.position.set(this.finderX, 0, this.finderZ);
      m.whenReady.then(() => { if (!this.disposed && this.finder === m) m.play('run', 0); }).catch(() => {});
      this.finder = m;
      this.group.add(m.object);
    } catch { this.finder = null; }
  }

  private removeFinder() {
    if (this.finder) {
      try { this.group.remove(this.finder.object); } catch { /* gone */ }
      this.finder = null;
    }
  }

  private recover() {
    if (!this.live || this.disposed) return;
    const post = this.live.post;
    this.live = null;
    this.removeFinder();
    this.clearItemMesh();
    this.recovered++;
    this.earned += PAY.job;
    this.pay(PAY.job, `lost & found ${post.def.key}`);
    const wasWanted = (() => { try { return (this.game.wanted?.level ?? 0) > 0; } catch { return false; } })();
    if (wasWanted) {
      try { this.game.wanted?.addHeat?.(-50); } catch { /* wanted optional */ }
    }
    this.toast('ITEM RECOVERED', `+${PAY.job} dollars${wasWanted ? ' - wanted level eased by half a star' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.refreshPosts(true);
  }

  private fail(reason: string) {
    if (!this.live) return;
    this.lost++;
    this.live = null;
    this.removeFinder();
    this.clearItemMesh();
    this.toast('ITEM LOST', reason);
    this.refreshPosts(true);
  }

  private clearLive(msg?: string) {
    if (!this.live) return;
    this.live = null;
    this.removeFinder();
    this.clearItemMesh();
    if (msg) this.toast('LOST & FOUND', msg);
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && phone?.app === 'lostfound';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;

    // 1 Hz: refresh distances, rotate posts, expire live item.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.refreshAcc += 1;
      this.refreshPosts();
      const pp = this.game.player.position;
      for (const p of this.posts) p.dist = Math.hypot(p.x - pp.x, p.z - pp.z);
      if (this.live && this.game.time >= this.live.deadline) this.fail('Out of time - the trail went cold.');
    }

    if (!this.live) {
      if (this.ring) this.ring.setVisible(false);
      if (this.orb) this.orb.setVisible(false);
      this.setHud('');
      return;
    }
    const post = this.live.post;
    this.game.frameBlips.push(this.blip);

    // Finder spawns a few seconds in, then runs straight at the blip.
    if (!this.finder && this.game.time >= this.live.finderAt) this.spawnFinder(post);
    let finderDist = Infinity;
    if (this.finder) {
      const dx = post.x - this.finderX, dz = post.z - this.finderZ;
      const d = Math.hypot(dx, dz);
      finderDist = d;
      if (d < 3) {
        this.fail('A finder beat you to it and took the item.');
        return;
      }
      if (d > 0.01) {
        const step = Math.min(d, FINDER_SPEED * dt);
        this.finderX += (dx / d) * step;
        this.finderZ += (dz / d) * step;
        this.finder.object.position.set(this.finderX, 0, this.finderZ);
        this.finder.object.rotation.y = Math.atan2(dx, dz);
        try { this.finder.update(dt); } catch { /* anim optional */ }
      }
    }

    // Item marker: ring + bobbing orb.
    this.bob += dt;
    if (this.ring) {
      this.ring.set(post.x, 0.06, post.z, finderDist < 40 ? 3.2 : 2.4);
      this.ring.setColor(finderDist < 40 ? 0xff6b6b : 0xffd23f);
      this.ring.setVisible(true);
    }
    if (this.orb) {
      this.orb.set(post.x, 1 + Math.sin(this.bob * 4) * 0.15, post.z, 0.45);
      this.orb.setColor(0xffd23f);
      this.orb.setVisible(true);
    }
    if (this.itemMesh) {
      this.itemMesh.rotation.y += dt * 1.2;
      this.itemMesh.position.y = 0.35 + Math.sin(this.bob * 3) * 0.06;
    }

    const pp = this.game.player.position;
    const dist = Math.hypot(post.x - pp.x, post.z - pp.z);
    const left = Math.max(0, Math.ceil(this.live.deadline - this.game.time));
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.setHud(onFoot
      ? `LOST & FOUND - ${post.def.name} · ${Math.round(dist)} m · ${left} s${this.finder ? ` · finder ${Math.round(finderDist)} m away` : ''}`
      : `LOST & FOUND - get out of the vehicle first · ${left} s`);
    if (onFoot && dist <= WORK_R) {
      (this.game as any).interact?.offer({
        id: 'lost-found-recover',
        x: post.x, y: 1, z: post.z, r: WORK_R, priority: 4, hold: HOLD_S,
        label: `Hold to recover the ${post.def.name.toLowerCase()} - +${PAY.job} dollars`,
        act: () => this.recover(),
      });
    }
  }

  busy(): boolean { return this.live !== null; }

  debug() {
    return {
      active: this.live !== null,
      visible: this.wasOpen || this.live !== null,
      opens: this.opens,
      recovered: this.recovered,
      lost: this.lost,
      earned: this.earned,
      live: this.live ? { item: this.live.post.def.key, district: this.live.post.district, x: Math.round(this.live.post.x), z: Math.round(this.live.post.z) } : null,
      finder: this.finder !== null,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = null;
    this.removeFinder();
    this.clearItemMesh();
    if (this.itemGeo) { this.itemGeo.dispose(); this.itemGeo = null; }
    if (this.ring) { try { this.ring.remove(); } catch { /* gone */ } this.ring = null; }
    if (this.orb) { try { this.orb.remove(); } catch { /* gone */ } this.orb = null; }
    this.hud?.remove(); this.hud = null;
    try { this.game.gfx.scene.remove(this.group); } catch { /* scene gone */ }
    delete (this.game as any).lostFoundApp;
  }
}
