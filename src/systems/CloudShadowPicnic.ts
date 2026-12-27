import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1456, CZ = 40; // gentle high east slope, 20 m west of the 1476 road line
const NEAR = 300;
const ROUND_S = 300; // 5 minutes
const NEED = 4;
const PENALTY_S = 10;
const SETUP_COST = 40;
const SHADOW_R = 7.5; // metres: blanket inside this of the shadow centre counts as shade
const SHADE_WINDOW_S = 15; // serve within this of first shade, else a shade miss
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const COURSES = ['Cold soup', 'Grilled greens', 'Cheese and olives', 'Berry cake'];
const DISH_COL = [0xe8f0d8, 0x5fae4a, 0xf0c93f, 0xb03a6b];

export class CloudShadowPicnic implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private shadowGroup = new THREE.Group(); // moving parts only
  private disposed = false;
  private groundY = 0;
  private shadow: THREE.Mesh;
  private shadowMat: THREE.MeshBasicMaterial;
  private basket: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private blanket: THREE.Group | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private left = 0;
  private served = 0;
  private spoils = 0;
  private misses = 0;
  private wins = 0;
  private carrying = false;
  private bx = CX; // blanket ground position
  private bz = CZ;
  private by = 0;
  private shadowX = CX;
  private shadowZ = CZ;
  private shadowY = 0;
  private shade = false; // blanket currently in shade (1 Hz)
  private shadeT = 0; // seconds inside the current shade window
  private inWindow = false;
  private acc = 0; // 1 Hz accumulator
  private shadowDirty = true;
  private blanketDirty = true;
  private cloud = 0.5;

  constructor(private game: Game) {
    (game as any).cloudShadowPicnic = this;
    this.group.name = 'cloud-shadow-picnic';
    this.shadowGroup.name = 'cloud-shadow-picnic-shadow';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.shadowGroup);
    try { const g = this.game.city.heightAt(CX, CZ); if (Number.isFinite(g)) this.groundY = g; } catch { /* flat fallback */ }
    this.by = this.groundY;
    this.shadowMat = mats.uniqueBasic({ color: 0x0a2030, transparent: true, opacity: 0.36, depthWrite: false, side: THREE.DoubleSide });
    this.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2), this.shadowMat);
    this.myGeos.push(this.shadow.geometry);
    this.shadow.scale.set(SHADOW_R, 1, SHADOW_R * 0.82);
    this.shadow.renderOrder = 2;
    this.shadow.userData.hero = true;
    this.shadowGroup.add(this.shadow);
    this.buildDressing();
    this.buildBlanket();
    this.basket = inst.batch('box', NEED, { owner: this.group });
    this.basket.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'picnic', name: 'PICNIC', glyph: 'P', bg: '#2f7a5a',
      rows: () => [{ t: 'Cloud Shadow Picnic', s: this.running ? `${this.served}/${NEED} courses - ${Math.ceil(this.left)}s left` : `11:00-16:00 - chase the shade, ${PAY.gig} dollars` },
        { t: 'Set up a picnic', s: `${SETUP_COST} dollars - eat in the shade`, act: () => this.start() }],
    });
  }

  private gy(x: number, z: number): number {
    try { const g = this.game.city.heightAt(x, z); if (Number.isFinite(g)) return g; } catch { /* keep fallback */ }
    return this.groundY;
  }

  private buildDressing() {
    // tent, lamp and SHADE neon on the slope, 12 m off the road line at x=1476 side of the lot
    props.add(this.group, 'tent', { x: CX, y: this.gy(CX, CZ), z: CZ, rotY: -0.35, color: 0x2f8f6a });
    props.add(this.group, 'lamp', { x: CX - 4, y: this.gy(CX - 4, CZ + 3), z: CZ + 3, rotY: 0.3 });
    props.add(this.group, 'neon', { x: CX + 3, y: this.gy(CX + 3, CZ - 4) + 2.2, z: CZ - 4, rotY: Math.PI, text: 'SHADE', color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX - 6, y: this.gy(CX - 6, CZ - 2), z: CZ - 2, rotY: 0.5 });
    props.add(this.group, 'crates', { x: CX + 6, y: this.gy(CX + 6, CZ + 2), z: CZ + 2, rotY: -0.2 });
    // a parked car on the road, not the slope: 12 m east of the tent, on the 1476 line
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(1476, 0.9, CZ + 9), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.group.userData.parkedCar = v;
    } catch { /* no car today */ }
  }

  private buildBlanket() {
    // checkered blanket: 4 merged cloth panels in two tones + a basket box, one mesh
    const parts: THREE.BufferGeometry[] = [];
    const tones = [0xe8e0cc, 0xc23a3a];
    for (let ix = 0; ix < 2; ix++) for (let iz = 0; iz < 2; iz++) {
      const g = new THREE.BoxGeometry(1.1, 0.06, 1.1).toNonIndexed();
      g.translate(-0.55 + ix * 1.1, 0.03, -0.55 + iz * 1.1);
      parts.push(g);
    }
    const basketGeo = new THREE.BoxGeometry(0.7, 0.45, 0.5).toNonIndexed();
    basketGeo.translate(1.3, 0.22, 0.4); basketGeo.rotateY(-0.3);
    parts.push(basketGeo);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: false, color: 0xe8e0cc, roughness: 0.9 }));
    // two-tone cloth needs vertex colours; recolour the dark squares via a second small mesh instead
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.blanket = new THREE.Group();
    this.blanket.add(mesh);
    const dark: THREE.BufferGeometry[] = [];
    for (const [ix, iz] of [[0, 0], [1, 1]] as const) {
      const g = new THREE.BoxGeometry(1.08, 0.065, 1.08).toNonIndexed();
      g.translate(-0.55 + ix * 1.1, 0.032, -0.55 + iz * 1.1);
      dark.push(g);
    }
    const dGeo = mergeGeometries(dark, false);
    dark.forEach((g) => g.dispose());
    if (dGeo) { this.myGeos.push(dGeo); const dm = new THREE.Mesh(dGeo, mats.std({ color: tones[1], roughness: 0.9 })); dm.castShadow = false; this.blanket.add(dm); }
    this.blanket.position.set(this.bx, this.by + 0.05, this.bz);
    this.blanket.visible = false;
    this.group.add(this.blanket);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 16;
  }

  busy(): boolean { return this.running; }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('PICNIC CLOSED', 'Open 11:00-16:00, when the sun is high'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (this.game.player.cash < SETUP_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${SETUP_COST} dollars to lay out`); return; }
    this.game.bus.emit('cash', { amount: -SETUP_COST, reason: 'picnic setup' });
    this.running = true; this.left = ROUND_S; this.served = 0; this.spoils = 0; this.misses = 0;
    this.carrying = false; this.bx = CX; this.bz = CZ; this.by = this.groundY;
    this.shade = false; this.shadeT = 0; this.inWindow = false; this.acc = 0;
    this.blanketDirty = true; this.shadowDirty = true;
    if (this.blanket) this.blanket.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-shadow-picnic', text: 'Serve 4 courses in the cloud shade' });
    this.game.hud.toast('PICNIC SET UP', 'Carry the blanket into the cloud shade');
    this.chime(0.5);
  }

  private stop(won: boolean) {
    if (!this.running) return;
    this.running = false; this.carrying = false;
    if (this.blanket) this.blanket.visible = false;
    this.setHud('');
    if (won) {
      this.wins++;
      try { localStorage.setItem('havocbay-cloud-shadow-wins', String(this.wins)); } catch { /* private mode */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-shadow-picnic' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cloud shadow picnic' });
      this.game.hud.toast('PICNIC PERFECT', `+${PAY.gig} dollars - 4 courses, all in the shade`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cloud-shadow-picnic' });
      this.game.hud.toast('PICNIC OVER', this.served >= NEED ? 'All courses served' : `${this.served}/${NEED} courses served - the sun won`);
    }
  }

  private carry() {
    if (!this.running || this.carrying) return;
    const p = this.game.player.position;
    this.carrying = true;
    this.bx = p.x; this.bz = p.z; this.by = this.gy(p.x, p.z);
    this.blanketDirty = true;
    this.game.hud.toast('BLANKET IN HAND', 'Lay it down where the shadow is');
    this.chime(0.4);
  }

  private lay() {
    if (!this.running || !this.carrying) return;
    const p = this.game.player.position;
    this.carrying = false;
    this.bx = p.x; this.bz = p.z; this.by = this.gy(p.x, p.z);
    this.inWindow = false; this.shadeT = 0;
    this.blanketDirty = true;
    this.chime(0.4);
  }

  private serve() {
    if (!this.running || this.carrying || this.served >= NEED) return;
    if (this.shade) {
      this.served++;
      this.inWindow = false; this.shadeT = 0;
      this.blanketDirty = true;
      this.game.hud.toast(`COURSE ${this.served}/${NEED} SERVED`, `${COURSES[this.served - 1]} - cool and shaded`);
      this.chime(0.7);
      if (this.served >= NEED) this.stop(true);
    } else {
      this.spoils++;
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('SPOILED IN THE SUN', `${COURSES[this.served]} warmed up - minus ${PENALTY_S} seconds, move the blanket`);
      this.chime(0.3);
    }
  }

  private chime(vol: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: { x: this.bx, y: this.by + 1, z: this.bz } });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private writeBasket() {
    this.basket.count = NEED;
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(this.bx - 0.9 + i * 0.6, this.by + 0.35, this.bz - 0.7);
      this.basket.setMatrixAt(i, _m);
      this.basket.setColorAt(i, _c.setHex(i < this.served ? 0x8a8a8a : DISH_COL[i]));
    }
  }

  private stepShadow(d: number) {
    // the cloud drifts hands-free: a slow Lissajous over the slope, nudged by real weather wind
    const t = this.game.time;
    const wx = (this.game as any).weather?.wind?.x ?? 1.5;
    const wz = (this.game as any).weather?.wind?.z ?? 0.8;
    const nx = CX + Math.sin(t * 0.11) * 38 + Math.sin(t * 0.037) * 12 + wx * 0.6;
    const nz = CZ + Math.cos(t * 0.083) * 26 + Math.sin(t * 0.052) * 10 + wz * 0.6;
    if (Math.abs(nx - this.shadowX) > 0.05 || Math.abs(nz - this.shadowZ) > 0.05) this.shadowDirty = true;
    this.shadowX = nx; this.shadowZ = nz;
    if (this.shadowDirty) {
      this.shadowY = this.gy(nx, nz) + 0.18;
      this.shadow.position.set(nx, this.shadowY, nz);
      this.shadowDirty = false;
    }
    // shade strength follows cloud cover (local mesh fallback: fixed 0.5 when weather is absent)
    const cloud = (this.game as any).weather?.cur?.cloud ?? 0.5;
    if (Math.abs(cloud - this.cloud) > 0.02) {
      this.cloud = cloud;
      this.shadowMat.opacity = 0.18 + cloud * 0.3;
    }
    if (this.carrying && this.blanket) {
      const p = this.game.player.position;
      if (Math.abs(p.x - this.bx) > 0.2 || Math.abs(p.z - this.bz) > 0.2) {
        this.bx = p.x; this.bz = p.z; this.by = this.gy(p.x, p.z);
        this.blanketDirty = true;
      }
    }
  }

  private stepHz() {
    if (!this.running || this.carrying) { this.shade = false; this.inWindow = false; this.shadeT = 0; return; }
    const dx = this.bx - this.shadowX, dz = this.bz - this.shadowZ;
    const nowShade = dx * dx + dz * dz < SHADOW_R * SHADOW_R;
    if (nowShade && !this.inWindow) { this.inWindow = true; this.shadeT = 0; this.game.hud.toast('SHADE ON THE BLANKET', 'Serve now - before the cloud moves on'); }
    if (!nowShade && this.inWindow) {
      // the shadow left without a serve: a shade miss
      this.misses++;
      this.left = Math.max(0, this.left - PENALTY_S);
      this.inWindow = false; this.shadeT = 0;
      this.game.hud.toast('SHADE MISS', `The cloud moved on - minus ${PENALTY_S} seconds`);
    }
    if (this.inWindow) {
      this.shadeT += 1;
      if (this.shadeT >= SHADE_WINDOW_S) { this.inWindow = false; this.shadeT = 0; this.game.hud.toast('SHADE DRIFTING', 'The blanket is losing the shade - carry it again'); }
    }
    this.shade = nowShade;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.stepShadow(d);
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.left = 0; this.stop(false); }
    }
    const bd = this.blanketDirty;
    if (this.blanket && bd) {
      this.blanket.position.set(this.bx, this.by + 0.05, this.bz);
      this.blanket.rotation.y = this.carrying ? 0 : Math.atan2(this.shadowX - this.bx, this.shadowZ - this.bz);
      this.blanketDirty = false;
    }
    if (this.running && bd) this.writeBasket();
    if (!this.running && this.basket.count !== 0) this.basket.count = 0;
    // 1 Hz shade check, only in a picnic
    if (this.running) {
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.stepHz(); }
    }
    if (this.running) {
      this.setHud(`${this.served}/${NEED} courses - ${Math.ceil(this.left)}s left - ${this.shade ? 'IN SHADE' : 'CHASE THE SHADOW'}`);
    } else this.setHud(onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400 ? 'PICNIC 11:00-16:00 - chase the shade' : '');
    if (onFoot && this.open() && !this.running) this.game.frameBlips.push(this.blip);
    if (this.running && onFoot) {
      const dBlanket = (p.x - this.bx) ** 2 + (p.z - this.bz) ** 2;
      if (!this.carrying && dBlanket < 16) {
        (this.game as any).interact?.offer({
          id: 'cloud-shadow-picnic-serve', x: this.bx, y: this.by + 1, z: this.bz, r: 4, priority: this.shade ? 5 : 4,
          label: this.shade ? `Serve ${COURSES[this.served]} in the shade` : `Serve ${COURSES[this.served]} - in the sun it spoils`,
          act: () => this.serve(),
        });
        if (dBlanket < 9) {
          (this.game as any).interact?.offer({
            id: 'cloud-shadow-picnic-carry', x: this.bx, y: this.by + 1, z: this.bz, r: 3, priority: this.shade ? 3 : 5,
            label: 'Carry the blanket to the shade', act: () => this.carry(),
          });
        }
      } else if (this.carrying && dBlanket < 9) {
        (this.game as any).interact?.offer({
          id: 'cloud-shadow-picnic-lay', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 5,
          label: 'Lay the blanket here', act: () => this.lay(),
        });
      }
    } else if (onFoot && !this.running && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'cloud-shadow-picnic-start', x: CX, y: this.groundY + 1, z: CZ, r: 5, priority: 3,
        label: `Set up a picnic - ${PAY.gig} dollars for 4 shaded courses`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      served: this.served, left: Math.round(this.left), shade: this.shade,
      shadow: { x: Math.round(this.shadowX), z: Math.round(this.shadowZ) },
      blanket: { x: Math.round(this.bx), z: Math.round(this.bz), carrying: this.carrying },
      open: this.open(), spoils: this.spoils, misses: this.misses,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    const car = this.group.userData.parkedCar as { destroyed?: boolean } | undefined;
    delete this.group.userData.parkedCar;
    if (car && !car.destroyed && (this.game as any).player?.vehicle !== car) { try { this.game.removeVehicle(car as never); } catch { /* already gone */ } }
    this.basket.dispose();
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.shadowMat.dispose();
    this.blanket = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).cloudShadowPicnic;
  }
}
