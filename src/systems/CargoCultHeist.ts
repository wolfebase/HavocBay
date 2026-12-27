import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 923, CZ = -71;
const NEAR = 300;
const TIME_LIMIT = 360;
const RESET_S = 10;
const TYPE_COLORS = [0xff5544, 0xffd23f, 0x39d98a];
const TYPE_NAMES = ['red shell', 'gold orb', 'green bone'];
export class CargoCultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private gy = 0;
  private blip: Blip = { x: CX, z: CZ + 6, color: '#ff5544', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private doorOpen = false;
  private opened = 0;
  private placed = 0;
  private seq: number[] = [0, 1, 2];
  private timeLeft = TIME_LIMIT;
  private cool = 0;
  private acc = 0;
  private alertT = 0;
  private doorAngle = 0;
  private doorTarget = 0;
  private doorMat = mats.unique({ color: 0xb8a23a, roughness: 0.35, metalness: 0.85, emissive: 0xffd23f, emissiveIntensity: 0.15 });
  private idolMats: THREE.MeshStandardMaterial[] = [];
  private idolMeshes: THREE.Mesh[] = [];
  private offeringMeshes: THREE.Mesh[] = [];
  private placedMeshes: THREE.Mesh[] = [];
  private door!: THREE.Group;
  private altarRing!: InstHandle;
  private nextBeam!: InstHandle;
  private guards: CharacterModel[] = [];
  private guardPos: { x: number; z: number; wp: number; wait: number }[] = [];
  private geoToDispose: THREE.BufferGeometry[] = [];
  private matsToDispose: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).cargoCultHeist = this;
    this.gy = (game.city?.heightAt?.(CX, CZ) ?? 0.8);
    this.group.name = 'cargo-cult-heist';
    this.group.position.y = this.gy;
    game.gfx.scene.add(this.group);
    this.build();
    this.altarRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 4, scale: 3, color: 0xffd23f, owner: this.group });
    this.nextBeam = inst.add('beam', { x: CX, y: this.gy, z: CZ - 6, sx: 1.2, sy: 6, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.nextBeam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnGuards();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 3; }
  busy(): boolean { return this.active; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex); const n = (g.getAttribute('position').count);
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // vault bunker: stepped stone/steel body facing +z (absolute coords at CX,CZ)
    box(CX, 1.1, CZ - 1, 10, 2.2, 4.4, 0x6b7280);
    box(CX, 2.7, CZ - 1.4, 7.6, 1.1, 3.6, 0x4b5563);
    box(CX - 4.6, 0.6, CZ + 0.8, 1.2, 1.2, 1.2, 0x3d4450);
    box(CX + 4.6, 0.6, CZ + 0.8, 1.2, 1.2, 1.2, 0x3d4450);
    box(CX - 3.2, 3.4, CZ - 1.4, 1.6, 0.6, 0.6, 0x8a5a3a);
    box(CX + 3.2, 3.4, CZ - 1.4, 1.6, 0.6, 0.6, 0x8a5a3a);
    // door frame
    box(CX - 1.5, 1.1, CZ + 1.25, 0.4, 2.2, 0.4, 0xd8a02a);
    box(CX + 1.5, 1.1, CZ + 1.25, 0.4, 2.2, 0.4, 0xd8a02a);
    box(CX, 2.35, CZ + 1.25, 3.4, 0.35, 0.4, 0xd8a02a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geoToDispose.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // swinging vault door (own group so it can rotate on its hinge)
    this.door = new THREE.Group();
    this.door.position.set(CX - 1.4, 0, CZ + 1.25);
    const doorGeo = new THREE.BoxGeometry(2.8, 2.1, 0.22);
    this.geoToDispose.push(doorGeo);
    const doorMesh = new THREE.Mesh(doorGeo, this.doorMat);
    doorMesh.position.set(1.4, 1.05, 0);
    this.door.add(doorMesh);
    const knobGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.geoToDispose.push(knobGeo);
    const knob = new THREE.Mesh(knobGeo, mats.basic({ color: 0xfff2a0 }));
    knob.position.set(2.45, 1.05, 0.18);
    this.door.add(knob);
    this.group.add(this.door);
    // idol pedestals (north row) + offering pedestals (south row), one of each shape
    for (let i = 0; i < 3; i++) {
      const x = CX - 6 + i * 6;
      this.makePedestal(x, CZ - 6, 1.1, 0x8a5a3a);
      this.makePedestal(x, CZ + 5, 0.85, 0x4b5563);
      this.makeIdol(i, x, CZ - 6);
      this.makeOfferingSample(i, x, CZ + 5);
    }
    // placed offerings on the altar (hidden until placed)
    for (let i = 0; i < 3; i++) {
      const mesh = this.makeOfferingMesh(i, CX - 1.6 + i * 1.6, 0.55, CZ + 4);
      mesh.visible = false;
      this.group.add(mesh);
      this.placedMeshes.push(mesh);
    }
    props.add(this.group, 'gantry', { x: CX, z: CZ + 12, rotY: Math.PI, text: 'CULT HEIST', color: 0xff5544 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 2.6, text: 'CULT', color: 0xff5544 });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 2, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 2, rotY: -0.2 });
    props.add(this.group, 'pallets', { x: CX - 8, z: CZ + 10, rotY: 0.15 });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ + 10, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 8 });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ - 3, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ - 3, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX, z: CZ + 9, rotY: 0 });
  }

  private makePedestal(x: number, z: number, h: number, hex: number) {
    const geo = new THREE.BoxGeometry(1.1, h, 1.1);
    this.geoToDispose.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: hex, roughness: 0.85 }));
    mesh.position.set(x, h / 2, z);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private idolGeometry(i: number): THREE.BufferGeometry {
    const g = i === 0 ? new THREE.ConeGeometry(0.42, 1.1, 10) : i === 1 ? new THREE.SphereGeometry(0.42, 12, 10) : new THREE.BoxGeometry(0.7, 0.9, 0.7);
    this.geoToDispose.push(g);
    return g;
  }

  private makeIdol(i: number, x: number, z: number) {
    const mat = mats.unique({ color: TYPE_COLORS[i]!, roughness: 0.3, metalness: 0.6, emissive: TYPE_COLORS[i]!, emissiveIntensity: 0.7 });
    this.idolMats.push(mat); this.matsToDispose.push(mat);
    const mesh = new THREE.Mesh(this.idolGeometry(i), mat);
    mesh.position.set(x, 1.1 + 0.55, z);
    mesh.castShadow = false;
    this.group.add(mesh);
    this.idolMeshes.push(mesh);
  }

  private makeOfferingSample(i: number, x: number, z: number) {
    const mat = mats.unique({ color: TYPE_COLORS[i]!, roughness: 0.5, emissive: TYPE_COLORS[i]!, emissiveIntensity: 0.35 });
    this.matsToDispose.push(mat);
    const mesh = new THREE.Mesh(this.idolGeometry(i), mat);
    mesh.scale.setScalar(0.55);
    mesh.position.set(x, 0.85 + 0.24, z);
    mesh.castShadow = false;
    this.group.add(mesh);
    this.offeringMeshes.push(mesh);
  }

  private makeOfferingMesh(i: number, x: number, y: number, z: number): THREE.Mesh {
    const mat = mats.unique({ color: TYPE_COLORS[i]!, roughness: 0.4, emissive: TYPE_COLORS[i]!, emissiveIntensity: 0.6 });
    this.matsToDispose.push(mat);
    const mesh = new THREE.Mesh(this.idolGeometry(i), mat);
    mesh.scale.setScalar(0.7);
    mesh.position.set(x, y, z);
    mesh.castShadow = false;
    return mesh;
  }

  private spawnGuards() {
    const spots: [number, number][] = [[-14, -10], [14, -10], [-14, 10], [14, 10]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.3 + i * 0.13));
      m.object.position.set(CX + spots[i]![0], this.gy, CZ + spots[i]![1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guards.push(m);
      this.guardPos.push({ x: spots[i]![0], z: spots[i]![1], wp: i, wait: 0 });
    }
  }

  private newSequence() {
    this.seq = [0, 1, 2];
    for (let i = this.seq.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.seq[i], this.seq[j]] = [this.seq[j]!, this.seq[i]!];
    }
    // tallest idol pedestal = first in the ritual, then next, then shortest
    const heights = [2.0, 1.5, 1.0];
    for (let rank = 0; rank < 3; rank++) {
      const idx = this.seq[rank]!;
      const mesh = this.idolMeshes[idx]!;
      mesh.position.y = heights[rank]! + 0.55;
      const mat = this.idolMats[idx]!;
      mat.emissiveIntensity = rank === 0 ? 1.4 : 0.7;
    }
  }

  async start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CULT HEIST CLOSED', 'Open 22:00 to 03:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Cult Keeper', text: 'The vault is not locked by a key. It is locked by order. Read the idols, tallest first.' },
          { who: 'player', text: 'Show me the ritual.', choice: [{ label: 'Take the heist', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* no dialogue: fall through and start */ }
    }
    if (this.active || this.disposed) return;
    this.active = true; this.doorOpen = false; this.opened = 0; this.placed = 0;
    this.timeLeft = TIME_LIMIT; this.cool = 0; this.alertT = 0; this.acc = 0;
    this.clearPlaced();
    this.newSequence();
    this.game.bus.emit('mission', { kind: 'start', id: 'cargo-cult-heist', text: 'Place three offerings, tallest idol first, open 3 vaults' });
    this.game.hud.toast('CULT HEIST', 'Read the idols - tallest first - 6 minutes');
  }

  stop() {
    if (!this.active) { this.doorTarget = 0; return; }
    this.active = false; this.doorOpen = false; this.doorTarget = 0; this.placed = 0;
    this.clearPlaced();
    this.nextBeam.setVisible(false);
    this.setHud('');
  }

  private clearPlaced() {
    for (const m of this.placedMeshes) m.visible = false;
  }

  private placeOffering(i: number) {
    if (!this.active || this.doorOpen || this.cool > 0) return;
    if (this.placed >= 3) return;
    if (i === this.seq[this.placed]) {
      const mesh = this.placedMeshes[this.placed]!;
      mesh.visible = true;
      this.placed++;
      this.game.hud.toast('OFFERING ACCEPTED', `${this.placed} of 3 placed`);
      if (this.placed >= 3) {
        this.doorOpen = true; this.doorTarget = -1.9;
        this.game.hud.toast('RITUAL COMPLETE', 'The vault is open - loot it');
      }
    } else {
      this.placed = 0;
      this.clearPlaced();
      this.cool = RESET_S;
      this.alertT = 10;
      this.game.wanted?.addHeat?.(10);
      this.game.hud.toast('WRONG ORDER', 'Ritual reset - 10 seconds, heat rises');
    }
  }

  private loot() {
    if (!this.active || !this.doorOpen) return;
    this.opened++;
    this.doorOpen = false; this.doorTarget = 0; this.placed = 0;
    this.clearPlaced();
    if (this.opened >= 3) {
      this.active = false;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cargo cult heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cargo-cult-heist' });
      this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars`);
      this.setHud('');
    } else {
      this.newSequence();
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cargo-cult-heist' });
      this.game.hud.toast('VAULT LOOTED', `${this.opened} of 3 - new ritual, read the idols`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // door swing
    this.doorAngle += (this.doorTarget - this.doorAngle) * Math.min(1, d * 5);
    if (Math.abs(this.doorAngle) > 0.001) this.door.rotation.y = this.doorAngle;
    if (this.active) {
      this.cool = Math.max(0, this.cool - d);
      this.alertT = Math.max(0, this.alertT - d);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.active = false; this.doorOpen = false; this.doorTarget = 0; this.clearPlaced();
        this.game.bus.emit('mission', { kind: 'fail', id: 'cargo-cult-heist' });
        this.game.hud.toast('TOO SLOW', 'The cult sealed the vault');
        this.setHud('');
      }
      // 1 Hz ritual / timer check only while live
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        if (!this.doorOpen && this.cool <= 0) {
          const idx = this.seq[this.placed]!;
          this.nextBeam.setVisible(true);
          this.nextBeam.setTRS(CX + (-6 + idx * 6), this.gy, CZ - 6, 1.2, 6, 1.2);
          this.setHud(`RITUAL ${this.placed}/3 - ${Math.ceil(this.timeLeft)}s left - tallest idol first`);
        } else if (this.doorOpen) {
          this.setHud(`VAULT OPEN - loot it - ${Math.ceil(this.timeLeft)}s left`);
        } else {
          this.setHud(`RITUAL RESET - ${Math.ceil(this.cool)}s - ${Math.ceil(this.timeLeft)}s left`);
        }
      }
      if (!this.active) this.setHud('');
    } else {
      this.nextBeam.setVisible(false);
      if (this.lastHud) this.setHud('');
    }
    if (this.active || this.open()) this.game.frameBlips.push(this.blip);
    // offers: start / offerings / loot, on foot only
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot) {
      if (!this.active && (p.x - CX) ** 2 + (p.z - (CZ + 8)) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'cargo-cult-start', x: CX, y: this.gy + 1, z: CZ + 8, r: 6, priority: 3, label: this.open() ? 'Start cult heist' : 'Cult heist (22:00-03:00)', act: () => { void this.start(); } });
      }
      if (this.active && !this.doorOpen && this.cool <= 0) {
        for (let i = 0; i < 3; i++) {
          const ox = CX - 6 + i * 6;
          if ((p.x - ox) ** 2 + (p.z - (CZ + 5)) ** 2 < 25) {
            (this.game as any).interact?.offer({ id: `cargo-cult-offering-${i}`, x: ox, y: this.gy + 1, z: CZ + 5, r: 5, priority: 4, label: `Place ${TYPE_NAMES[i]}`, act: () => this.placeOffering(i) });
          }
        }
      }
      if (this.active && this.doorOpen && (p.x - CX) ** 2 + (p.z - (CZ + 2)) ** 2 < 25) {
        (this.game as any).interact?.offer({ id: 'cargo-cult-loot', x: CX, y: this.gy + 1, z: CZ + 2, r: 5, priority: 5, label: 'Loot the vault', act: () => this.loot() });
      }
    }
    // guards patrol the field, only when near
    if (dx * dx + dz * dz < 120 * 120) {
      const way: [number, number][] = [[-14, -10], [14, -10], [14, 10], [-14, 10]];
      for (let i = 0; i < this.guards.length; i++) {
        const gp = this.guardPos[i]!; const m = this.guards[i]!;
        gp.wait -= d;
        if (gp.wait > 0) { m.update(d); continue; }
        const target = way[gp.wp]!;
        const ddx = target[0] - gp.x, ddz = target[1] - gp.z;
        const dist = Math.hypot(ddx, ddz);
        const speed = this.alertT > 0 ? 3.4 : 1.6;
        if (dist < 0.6) { gp.wp = (gp.wp + 1) % 4; gp.wait = 1.5; m.update(d); continue; }
        gp.x += (ddx / dist) * speed * d; gp.z += (ddz / dist) * speed * d;
        m.object.position.set(CX + gp.x, this.gy, CZ + gp.z);
        m.object.rotation.y = Math.atan2(ddx, ddz);
        try { m.locomote(speed); } catch { /* clip unavailable */ }
        m.update(d);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, opened: this.opened, placed: this.placed, doorOpen: this.doorOpen, seq: this.seq.join(','), guards: this.guards.length, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.geoToDispose.includes(m.geometry)) m.geometry.dispose(); });
    for (const g of this.geoToDispose) g.dispose();
    for (const m of this.matsToDispose) m.dispose();
    this.doorMat.dispose();
    this.altarRing?.remove();
    this.nextBeam?.remove();
    this.hud?.remove();
    delete (this.game as any).cargoCultHeist;
  }
}
