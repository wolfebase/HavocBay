import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { onTheHouse, takeUpTo } from '../core/Wallet';
import { inst, type InstBatch } from '../render/SharedInst';

/**
 * S500 [E4] Death drops real cash. Bank already takes 15% on death and
 * spawns one bag; this system makes that same 15% physical: up to 6
 * glowing cash stacks scattered 3-10 m around the death spot on the
 * ground, recoverable by walking over them for 120 s. The Bank bag is
 * parked far away on death so the same money cannot be collected twice.
 * Banked (ATM) cash is never touched - only cash on hand is split.
 */
const MAX_STACKS = 24;
const LIFE_S = 120;
const GOLDEN = 2.399963229728653;

interface Stack {
  active: boolean;
  x: number; z: number; y: number;
  value: number;
  expiresAt: number;
  phase: number;
}

export class CashDrop implements System {
  private stacks: Stack[] = [];
  private mesh: THREE.InstancedMesh;
  private ringMesh: InstBatch;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3(1, 1, 1);
  private lastCash = 0;
  private droppedTotal = 0;
  private recoveredTotal = 0;
  private writtenOff = 0;
  private lastDropped = 0;
  private lastDroppedAt = -1;

  constructor(private game: Game) {
    (game as any).cashDrop = this;
    const stackGeo = new THREE.BoxGeometry(0.72, 0.22, 0.46);
    stackGeo.translate(0, 0.11, 0);
    const stackMat = new THREE.MeshStandardMaterial({
      color: 0x2fbf4a, emissive: 0x2fbf4a, emissiveIntensity: 1.6, roughness: 0.35, metalness: 0.1,
    });
    this.mesh = new THREE.InstancedMesh(stackGeo, stackMat, MAX_STACKS);
    this.mesh.name = 'cashdrop-stacks';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.castShadow = false;
    this.mesh.visible = false;
    this.ringMesh = inst.batch('ring', MAX_STACKS, { base: new THREE.Matrix4().makeScale(0.68, 0.68, 0.68), color: 0x3ddc66 });
    this.ringMesh.name = 'cashdrop-rings';
    this.ringMesh.visible = false;
    this.game.gfx.scene.add(this.mesh);
    for (let i = 0; i < MAX_STACKS; i++) {
      this.stacks.push({ active: false, x: 0, z: 0, y: 0, value: 0, expiresAt: 0, phase: Math.random() * Math.PI * 2 });
      this.tmpM.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(i, this.tmpM);
      this.ringMesh.setMatrixAt(i, this.tmpM);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.game.bus.on('playerDied', () => this.onDeath());
  }

  private groundY(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 0; }
  }

  private isCopCar(v: { kind: string; destroyed: boolean; spec: { lightbar?: boolean } }): boolean {
    return !v.destroyed && (v.kind === 'police' || !!v.spec.lightbar);
  }

  private nearCop(x: number, z: number, r: number): boolean {
    for (const v of this.game.vehicles) {
      if (!this.isCopCar(v)) continue;
      const dx = v.position.x - x, dz = v.position.z - z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private onDeath(): void {
    const g = this.game;
    if (onTheHouse(g)) return;
    const before = this.lastCash > 0 ? this.lastCash : Math.max(0, Math.floor(g.player.cash));
    const bankAmt = Math.floor(before * 0.15);
    let total = Math.floor(bankAmt / 10) * 10;
    if (total < 10) return;
    total = Math.min(total, 5000);
    // Bank deducts first when its handler runs earlier; only deduct here
    // when the cash on hand still looks undeducted.
    if (g.player.cash > before - bankAmt + 1) {
      takeUpTo(g, total, 'dropped cash');
    }
    // Park the single Bank bag far away (its update only rewrites y) so the
    // same 15% cannot be recovered twice; it expires on its own timer.
    try {
      const bag = g.gfx.scene.getObjectByName('bank-cash-bag');
      if (bag) { bag.position.x += 2000; bag.position.z += 2000; }
    } catch { /* bag not present */ }
    const p = g.player.position;
    const spots: { x: number; z: number; y: number }[] = [];
    const want = Math.max(1, Math.min(6, Math.ceil(total / 250)));
    for (let i = 0; i < want; i++) {
      let placed = false;
      for (let attempt = 0; attempt < 8 && !placed; attempt++) {
        const ang = GOLDEN * (i + 1) + attempt * 0.7;
        const r = 3 + ((i * 1.7 + attempt * 2.3) % 7.5);
        const x = p.x + Math.cos(ang) * r;
        const z = p.z + Math.sin(ang) * r;
        if (this.nearCop(x, z, 5)) continue;
        let clash = false;
        for (const s of spots) {
          const dx = s.x - x, dz = s.z - z;
          if (dx * dx + dz * dz < 2.25) { clash = true; break; }
        }
        if (clash) continue;
        spots.push({ x, z, y: this.groundY(x, z) });
        placed = true;
      }
    }
    if (!spots.length) return;
    // Split the total evenly in 10-dollar units across accepted spots only.
    const base = Math.floor(total / spots.length / 10) * 10;
    let remainder = total - base * spots.length;
    let spawned = 0;
    for (const s of spots) {
      const slot = this.stacks.find((st) => !st.active);
      if (!slot) break;
      const extra = remainder >= 10 ? 10 : 0;
      if (extra) remainder -= 10;
      slot.active = true;
      slot.x = s.x; slot.z = s.z; slot.y = s.y;
      slot.value = Math.max(10, base + extra);
      slot.expiresAt = g.time + LIFE_S;
      spawned++;
    }
    if (!spawned) return;
    this.droppedTotal += total;
    this.lastDropped = total;
    this.lastDroppedAt = g.time;
    g.hud?.toast('CASH SCATTERED', `${total} dollars in ${spawned} stack${spawned > 1 ? 's' : ''} - grab it before it vanishes`);
    g.shake = Math.max(g.shake, 0.02);
  }

  private collect(slot: Stack): void {
    const g = this.game;
    slot.active = false;
    this.recoveredTotal += slot.value;
    g.bus.emit('cash', { amount: slot.value, reason: 'recovered-cash' });
    g.hud?.toast('CASH RECOVERED', `+${slot.value} dollars`);
    g.shake = Math.max(g.shake, 0.012);
    try {
      this.tmpV.set(slot.x, slot.y + 0.3, slot.z);
      (g as any).fx?.emit?.('sparks', this.tmpV, { count: 10, intensity: 0.7 });
    } catch { /* fx optional */ }
  }

  update(dt: number): void {
    const g = this.game;
    if (!g.dead) this.lastCash = g.player.cash;
    let any = false;
    const pl = g.player;
    const radius = pl.vehicle ? 2.6 : 1.6;
    const r2 = radius * radius;
    for (let i = 0; i < this.stacks.length; i++) {
      const s = this.stacks[i];
      if (!s.active) {
        this.tmpM.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpM);
        this.ringMesh.setMatrixAt(i, this.tmpM);
        continue;
      }
      if (g.time >= s.expiresAt) {
        s.active = false;
        this.writtenOff += s.value;
        this.tmpM.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpM);
        this.ringMesh.setMatrixAt(i, this.tmpM);
        continue;
      }
      any = true;
      const bob = Math.sin(g.time * 2.2 + s.phase) * 0.1;
      this.tmpE.set(0, g.time * 2.4 + s.phase, 0);
      this.tmpQ.setFromEuler(this.tmpE);
      this.tmpV.set(s.x, s.y + bob + 0.3, s.z);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      this.mesh.setMatrixAt(i, this.tmpM);
      const pulse = 1 + Math.sin(g.time * 3 + s.phase) * 0.14;
      this.tmpS.set(pulse, 1, pulse);
      this.tmpV.set(s.x, s.y + 0.06, s.z);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      this.ringMesh.setMatrixAt(i, this.tmpM);
      this.tmpS.set(1, 1, 1);
      const dx = pl.position.x - s.x, dz = pl.position.z - s.z;
      if (!g.dead && dx * dx + dz * dz <= r2 && Math.abs(pl.position.y - s.y) < 3) {
        this.collect(s);
        this.tmpM.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpM);
        this.ringMesh.setMatrixAt(i, this.tmpM);
      } else if (dx * dx + dz * dz < 150 * 150 && Math.abs(pl.position.y - s.y) < 3) {
        g.frameBlips.push({ x: s.x, z: s.z, color: '#4ade80' });
      }
    }
    void dt;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = any;
    this.ringMesh.visible = any;
  }

  debug(): Record<string, unknown> {
    let active = 0;
    for (const s of this.stacks) if (s.active) active++;
    return {
      active: active > 0,
      visible: this.mesh.visible,
      stacks: active,
      dropped: this.droppedTotal,
      recovered: this.recoveredTotal,
      writtenOff: this.writtenOff,
      lastDropped: this.lastDropped,
      lastDroppedAt: this.lastDroppedAt,
    };
  }
}
