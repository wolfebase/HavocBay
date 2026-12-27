/**
 * S1054 - Cloud Whale Milk Run: milk the whale, dodge the storm.
 * The real CloudWhale (src/world/CloudWhale.ts) flies at 110-140 m, far out
 * of reach on foot, so this run uses a low cloud-whale silhouette drifting
 * an ellipse around (12, -369) at 11:00-17:00; debug() still reports the
 * sky whale via game.cloudWhale?. when it exists. An on-foot interact.offer
 * starts a 4-minute run: 4 udder marks in order, hold 2 s at each to fill a
 * bucket (PAY.petty each, +25% while wanted), finishing pays PAY.big. A
 * storm cell sweeps the path every 25 s (a fill completed mid-storm costs
 * 10 s) and a rival herder ped rides the same path (caught within 3 m
 * costs 10 s). One whale mesh, at most 4 bucket meshes, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 12, CZ = -369; // stand on the x = 0 pavement (was 0, -369: deck stood on street x = 0)
const WX = 0, WZ = -408, RX = 14, RZ = 30; // over the crossing north of the deck: no house within reach of its marks
const LOOP_SECS = 60;
const START_H = 11, END_H = 17, MAX_DIST = 500;
const RUN_SECS = 240, STORM_EVERY = 25, STORM_LEN = 8, STORM_R = 16;
const HOLD_SECS = 2, FILL_RANGE = 3.5, CATCH_R = 3, PENALTY = 10;
const POUR_R = 3.5, POUR_HOLD = 1;

const UDERS: [number, number][] = [[-4.5, 6], [4.5, 6], [-4.5, -6], [4.5, -6]]; // local x, z

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x = 0, y = 0, z = 0) {
  g.translate(x, y, z); list.push(tint(flat(g), hex));
}

function whaleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 24, 16).toNonIndexed(); body.deleteAttribute('uv');
  const bp = body.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(bp.count * 3);
  const top = new THREE.Color(0x7fb2dd), belly = new THREE.Color(0xf2f7f2), mid = new THREE.Color(0xbcd8ea);
  for (let i = 0; i < bp.count; i++) {
    let x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
    if (z < -0.3) { const f = 1 - Math.min(0.8, (-z - 0.3) / 0.7 * 0.8); x *= f; y *= f; }
    x *= 6.5; y *= 3.6; z *= 17;
    bp.setXYZ(i, x, y, z);
    const c = y < -1.2 ? belly : y < 0.8 ? mid : top;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  body.setAttribute('color', new THREE.BufferAttribute(col, 3));
  body.computeVertexNormals();
  parts.push(body);
  for (const s of [-1, 1]) {
    part(parts, new THREE.BoxGeometry(9, 0.7, 4.2), 0x4a7aae, s * 4.2, 0.3, -16.5);
    part(parts, new THREE.BoxGeometry(7, 0.6, 4.4), 0x6b9cc9, s * 7, -1.4, 3);
    part(parts, new THREE.SphereGeometry(0.7, 10, 8), 0x101820, s * 4.6, 0.8, 13.5);
    part(parts, new THREE.SphereGeometry(0.9, 10, 8), 0xe8a0b8, s * 4.5, -3.0, 6); // udder pair front
    part(parts, new THREE.SphereGeometry(0.9, 10, 8), 0xe8a0b8, s * 4.5, -3.0, -6); // udder pair back
  }
  part(parts, new THREE.CylinderGeometry(0.7, 1, 1, 10), 0x3d5f86, 0, 3.5, 10.5);
  part(parts, new THREE.BoxGeometry(3, 1.2, 3.4), 0xd8452e, 0, -4.6, 0); // hanging bucket cart
  return mergeGeometries(parts, false)!;
}

function bucketGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.CylinderGeometry(0.42, 0.32, 0.85, 12), 0x3a7ac8, 0, 0.43, 0);
  part(parts, new THREE.CylinderGeometry(0.46, 0.46, 0.08, 12), 0xe8eef2, 0, 0.86, 0);
  part(parts, new THREE.TorusGeometry(0.42, 0.04, 6, 16).rotateZ(0), 0x22262c, 0, 0.86, 0);
  return mergeGeometries(parts, false)!;
}

function standGeometry(): THREE.BufferGeometry {
  // Deck runs north-south along the x = 0 pavement (x 10.3..13.7), never across the street.
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(3.4, 0.35, 14), 0x3f4a55, CX, 0.18, CZ + 8);
  part(parts, new THREE.BoxGeometry(3.8, 0.18, 14.4), 0x2e6f8a, CX, 0.42, CZ + 8);
  part(parts, new THREE.BoxGeometry(0.25, 2, 2.6), 0x22404f, CX + 1.7, 1.4, CZ + 1.6);
  part(parts, new THREE.BoxGeometry(0.35, 0.25, 2.8), 0xffd23a, CX + 1.7, 2.55, CZ + 1.6);
  for (const dz of [-6.4, 6.4]) part(parts, new THREE.CylinderGeometry(0.14, 0.14, 3.2, 6), 0x8a939c, CX + 1.7, 1.6, CZ + 8 + dz);
  return mergeGeometries(parts, false)!;
}

export class CloudWhaleMilkRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private whale: THREE.Mesh;
  private stormCloud: THREE.Mesh;
  private stormMat = mats.unique({ color: 0x2a3d5c, roughness: 0.9, transparent: true, opacity: 0.85 });
  private buckets: THREE.Mesh[] = [];
  private milk: InstHandle[] = [];
  private ring!: InstHandle;
  private beam!: InstHandle;
  private stormDisc!: InstHandle;
  private rival: CharacterModel;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase = 0;
  private rivalPhase = 0;
  private index = 0;
  private carrying = false;
  private timeLeft = 0;
  private stormTimer = STORM_EVERY;
  private stormLeft = 0;
  private stormPhase = 0;
  private catchCd = 0;
  private wins = 0;
  private mark = { x: CX, z: CZ };
  private stormPos = { x: CX, z: CZ };
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cloudWhaleMilkRun = this;
    this.group.name = 'cloud-whale-milk-run';
    game.gfx.scene.add(this.group);

    const whaleGeo = whaleGeometry();
    this.whale = new THREE.Mesh(whaleGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.05 }));
    this.whale.name = 'cloud-whale-milk'; this.whale.userData.hero = true; this.whale.castShadow = false;
    this.group.add(this.whale);

    const stand = new THREE.Mesh(standGeometry(), mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    stand.name = 'milk-stand'; stand.castShadow = false; stand.receiveShadow = true;
    this.group.add(stand);

    const bGeo = bucketGeometry();
    const bMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(bGeo, bMat);
      m.position.set(CX, 0.5, CZ + 3.5 + i * 3); // buckets run along the north-south deck
      m.castShadow = false;
      this.group.add(m); this.buckets.push(m);
      this.milk.push(inst.add('disc', { x: m.position.x, y: 0.55, z: m.position.z, scale: 0.35, color: 0xfff6d8, owner: this.group, visible: false }));
    }

    this.stormCloud = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), this.stormMat);
    this.stormCloud.name = 'milk-storm-cell'; this.stormCloud.scale.set(16, 4.5, 16);
    this.stormCloud.visible = false; this.stormCloud.castShadow = false;
    this.group.add(this.stormCloud);

    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffd23f, owner: this.group, visible: false });
    this.stormDisc = inst.add('disc', { x: CX, y: 0.08, z: CZ, scale: STORM_R, color: 0x2a4a7a, owner: this.group, visible: false });

    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('worker', false, () => 0.3));
    this.rival.object.visible = false;
    this.group.add(this.rival.object);
    this.rival.whenReady.then(() => { if (!this.disposed) this.rival.play('walk', 0); }).catch(() => {});

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'milk-run', name: 'MILK RUN', glyph: 'M', bg: '#8a6a2a',
        rows: () => [
          { t: 'Cloud Whale Milk Run', s: this.active ? `Bucket ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : '11:00-17:00, finish pays big', c: '#ffd98a' },
          { t: 'Start a milk run', s: this.active ? 'Run live' : `4 buckets, finish pays ${PAY.big} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private wanted() { return this.game.wanted.level > 0; }
  private pathPoint(ph: number, out: THREE.Vector3) { out.set(Math.cos(ph) * RX + WX, 0, Math.sin(ph) * RZ + WZ); return out; }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }
  private groundY(x: number, z: number) { try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* flat fallback */ } return 0; }

  private startRun() {
    if (this.active || !this.openHours() || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.index = 0; this.carrying = false; this.timeLeft = RUN_SECS;
    this.stormTimer = STORM_EVERY; this.stormLeft = 0; this.catchCd = 0;
    this.beam.setVisible(false);
    this.rivalPhase = this.phase - 0.35;
    for (const m of this.milk) m.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-whale-milk', text: 'Milk 4 buckets off the cloud whale' });
    this.game.hud.toast('MILK RUN', `4 buckets in ${RUN_SECS} seconds - hold at each glowing udder mark`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private fill() {
    if (this.carrying || !this.active) return;
    this.carrying = true;
    this.game.hud.toast(`BUCKET ${this.index + 1}/4 FILLED`, 'Carry it to the churn at the stand');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
  }

  private pour() {
    if (!this.carrying || !this.active) return;
    const wanted = this.wanted();
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'cloud whale milk bucket' });
    this.milk[this.index]?.setVisible(true);
    this.game.hud.toast(`BUCKET ${this.index + 1}/4`, wanted ? `+${pay} dollars (wanted +25%)` : `+${pay} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
    this.carrying = false;
    this.index++;
    if (this.index >= 4) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'cloud whale milk run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cloud-whale-milk' });
      this.game.hud.toast('MILK RUN DONE', `All 4 buckets - bonus +${PAY.big} dollars`);
      this.wins++; this.save();
      this.active = false; this.beam.setVisible(false); this.rival.object.visible = false;
    }
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.carrying = false; this.beam.setVisible(false); this.rival.object.visible = false; this.stormLeft = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cloud-whale-milk' });
    this.game.hud.toast(ok ? 'MILK RUN DONE' : 'MILK RUN FAILED', why);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    const open = this.openHours();
    if (!open && !this.active) { this.group.visible = false; this.setHud(''); return; }
    if (!open && this.active) { this.endRun(false, 'The whale grounds at 17:00'); }
    if (camDist > MAX_DIST && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.phase = (this.phase + dt * (Math.PI * 2 / LOOP_SECS)) % (Math.PI * 2);

    const wp = this.pathPoint(this.phase, this.tmp);
    const yaw = Math.atan2(-Math.sin(this.phase) * RZ, Math.cos(this.phase) * RX); // tangent direction
    const wy = 3.4 + Math.sin(this.game.time * 0.7) * 0.35;
    this.whale.position.set(wp.x, wy, wp.z);
    this.whale.rotation.set(Math.cos(this.game.time * 0.6) * 0.03, yaw, Math.sin(this.game.time * 0.5) * 0.04);

    // Current udder mark: whale-local offset rotated by yaw, projected to ground.
    if (this.active && this.carrying) {
      const cy = this.groundY(CX, CZ);
      this.mark.x = CX; this.mark.z = CZ;
      this.ring.set(CX, cy + 0.06, CZ, 2.4 + Math.sin(this.game.time * 5) * 0.3);
      this.ring.setColor(0xffd23f);
      this.ring.setVisible(true);
      this.beam.setTRS(CX, cy, CZ, 1.6, 18, 1.6, 0); this.beam.setColor(0xffd23f); this.beam.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 11;
    } else if (this.active) {
      const [lx, lz] = UDERS[this.index];
      const c = Math.cos(yaw), s = Math.sin(yaw);
      this.mark.x = wp.x + lx * c + lz * s;
      this.mark.z = wp.z - lx * s + lz * c;
      this.ring.set(this.mark.x, 0.06, this.mark.z, 2.4 + Math.sin(this.game.time * 5) * 0.3);
      this.ring.setColor(this.stormLeft > 0 ? 0x6ab4ff : 0xffd23f);
      this.ring.setVisible(true);
      this.beam.setVisible(false);
      this.blip.x = this.mark.x; this.blip.z = this.mark.z; this.blip.color = '#ffd23f'; this.blip.size = 11;
    } else {
      this.ring.setVisible(false);
      this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#ffd23f' : '#888888'; this.blip.size = 8;
      if (camDist < MAX_DIST) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'cloud-whale-milk-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: open ? `Start milk run - 4 buckets, finish pays ${PAY.big} dollars` : 'Whale grounds - open 11:00-17:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(camDist < MAX_DIST ? `CLOUD WHALE MILK - 4 buckets, each ${PAY.petty} dollars${this.wanted() ? ' (+25% while wanted)' : ''}, finish ${PAY.big} dollars - runs won ${this.wins}` : '');
      return;
    }

    // Run timer.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the whale drifts on'); return; }

    // Storm cell sweeps the path every 25 s.
    if (this.stormLeft > 0) {
      this.stormLeft -= dt;
      this.stormPhase = (this.stormPhase + dt * 0.16) % (Math.PI * 2);
      const sp = this.pathPoint(this.stormPhase, this.tmp);
      this.stormPos.x = sp.x; this.stormPos.z = sp.z;
      this.stormCloud.visible = true; this.stormCloud.position.set(sp.x, 13, sp.z);
      this.stormDisc.set(sp.x, 0.08, sp.z, STORM_R); this.stormDisc.setVisible(true);
      if (this.stormLeft <= 0) { this.stormCloud.visible = false; this.stormDisc.setVisible(false); }
    } else {
      this.stormTimer -= dt;
      if (this.stormTimer <= 0) {
        this.stormTimer = STORM_EVERY; this.stormLeft = STORM_LEN;
        this.stormPhase = (this.phase - 0.6 + Math.PI * 2) % (Math.PI * 2);
        this.game.hud.toast('STORM CELL!', 'A storm sweeps the path - fills in it cost 10 seconds');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
      }
    }

    // A storm standing on the player spills the carried bucket.
    if (this.carrying && this.stormLeft > 0 && Math.hypot(this.game.player.position.x - this.stormPos.x, this.game.player.position.z - this.stormPos.z) < STORM_R) {
      this.carrying = false;
      this.game.hud.toast('BUCKET SPILLED!', 'The storm tossed the bucket - milk the same mark again');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }

    // Rival herder rides the same ellipse slightly faster than the whale.
    this.rivalPhase = (this.rivalPhase + dt * (Math.PI * 2 / LOOP_SECS) * 1.18) % (Math.PI * 2);
    const rp = this.pathPoint(this.rivalPhase, this.tmp);
    const ryaw = Math.atan2(-Math.sin(this.rivalPhase) * RZ, Math.cos(this.rivalPhase) * RX);
    this.rival.object.visible = true;
    this.rival.object.position.set(rp.x, 0, rp.z);
    this.rival.object.rotation.y = ryaw;
    if (camDist < 140) { try { this.rival.update(dt); } catch { /* not ready */ } }
    this.catchCd = Math.max(0, this.catchCd - dt);
    const p = this.game.player.position;
    if (this.catchCd <= 0 && Math.hypot(p.x - rp.x, p.z - rp.z) < CATCH_R) {
      this.catchCd = 5; this.timeLeft -= PENALTY;
      this.game.hud.toast('RIVAL HERDER!', 'Caught by the rival - 10 seconds lost');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }

    // Pour offer at the churn while carrying, fill offer at the udder mark otherwise.
    if (!this.game.dead && !this.game.player.vehicle) {
      if (this.carrying && Math.hypot(p.x - CX, p.z - CZ) < POUR_R) {
        (this.game as any).interact?.offer({
          id: 'cloud-whale-milk-pour', x: CX, y: this.groundY(CX, CZ) + 1, z: CZ, r: POUR_R, priority: 6, hold: POUR_HOLD,
          label: `Pour bucket ${this.index + 1}/4 into the churn`,
          act: () => this.pour(),
        });
      } else if (!this.carrying && Math.hypot(p.x - this.mark.x, p.z - this.mark.z) < FILL_RANGE) {
        (this.game as any).interact?.offer({
          id: 'cloud-whale-milk-fill', x: this.mark.x, y: 1, z: this.mark.z, r: 3.5, priority: 6, hold: HOLD_SECS,
          label: `Milk bucket ${this.index + 1}/4 - walk along and hold`,
          act: () => this.fill(),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(this.carrying
      ? `CARRYING BUCKET ${this.index + 1}/4 - pour it into the churn - ${secs}s left${this.stormLeft > 0 ? ' - STORM SWEEPING' : ''}`
      : `MILK BUCKET ${this.index + 1}/4 - ${secs}s left${this.stormLeft > 0 ? ' - STORM SWEEPING' : ''}${this.wanted() ? ' - wanted +25%' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    const sky = (this.game as any).cloudWhale?.position;
    return {
      active: this.active, visible: this.group.visible, index: this.index, carrying: this.carrying,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      storm: this.stormLeft > 0, stormLeft: Math.max(0, Math.round(this.stormLeft * 10) / 10),
      markX: Math.round(this.mark.x), markZ: Math.round(this.mark.z),
      whaleX: Math.round(this.whale.position.x), whaleZ: Math.round(this.whale.position.z),
      wins: this.wins, open: this.openHours(), wanted: this.wanted(),
      skyWhale: sky ? { x: Math.round(sky.x), z: Math.round(sky.z) } : null,
      x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-cloud-whale-milk') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-cloud-whale-milk', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); this.beam.remove(); this.stormDisc.remove(); for (const m of this.milk) m.remove(); } catch { /* gone */ }
    this.milk = [];
    try { this.group.remove(this.rival.object); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.stormMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).cloudWhaleMilkRun;
  }
}
