import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { Assets } from '../render/Assets';

interface Nade { body: RAPIER.RigidBody; mesh: THREE.Object3D; fuse: number; enemy?: boolean }

/** KeyG on foot: throw a physics grenade (Rapier dynamic ball, bounces, 2.2 s fuse -> damage.explode(pos, 8, 1)). */
export class Grenades {
  count = 5;
  private nades: Nade[] = [];
  private cd = 0;
  private template: THREE.Object3D | null = null;
  private fallback = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshStandardMaterial({ color: 0x3a4a2a, roughness: 0.6 }));
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    Assets.load('assets/weapons/kenney-blaster-kit/grenade-a.glb').then((g) => {
      this.template = g.scene;
    }).catch(() => {});
  }

  /** shot-style hook so Weapons can tell the HUD what is left */
  get label() { return `G x${this.count}`; }

  update(dt: number, aimPoint: () => THREE.Vector3) {
    const g = this.game, inp = g.input, p = g.player;
    this.cd -= dt;
    if (inp.pressed('KeyG') && !p.vehicle && !g.dead && !(g as any).flying && this.count > 0 && this.cd <= 0) { this.throwOne(aimPoint()); }
    for (let i = this.nades.length - 1; i >= 0; i--) {
      const n = this.nades[i];
      n.fuse -= dt;
      const t = n.body.translation();
      if (n.enemy && n.fuse < 1.75 && n.body.linearDamping() === 0) n.body.setLinearDamping(5); // stays about where it landed: a warning, not a lottery
      n.mesh.position.set(t.x, t.y, t.z);
      const r = n.body.rotation();
      n.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      if (n.fuse <= 0 || t.y < -20) this.detonate(i, new THREE.Vector3(t.x, t.y + 0.15, t.z));
    }
  }

  private throwOne(aim: THREE.Vector3) {
    const g = this.game, p = g.player, w = (g as any).weapons;
    this.count--;
    this.cd = 0.8;
    const from = this.tmp;
    const camDir = g.gfx.camera.getWorldDirection(new THREE.Vector3());
    from.copy(p.position).setY(p.position.y + 1.5).addScaledVector(camDir, 0.5);
    p.facing = Math.atan2(camDir.x, camDir.z);
    p.notifyFired();
    const dir = aim.clone().sub(from);
    const dist = Math.min(40, dir.length());
    dir.normalize();
    const speed = Math.max(7, Math.min(19, 7 + dist * 0.45));
    const vel = dir.multiplyScalar(speed);
    vel.y += 2.6 + dist * 0.06;
    vel.x += p.velocity.x * 0.5; vel.z += p.velocity.z * 0.5;
    const body = g.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(from.x, from.y, from.z).setLinvel(vel.x, vel.y, vel.z)
      .setAngvel({ x: (Math.random() - 0.5) * 12, y: 0, z: (Math.random() - 0.5) * 12 }).setLinearDamping(0.12).setAngularDamping(0.6).setCcdEnabled(true));
    g.world.createCollider(RAPIER.ColliderDesc.ball(0.11).setRestitution(0.45).setFriction(0.7).setDensity(2.5).setCollisionGroups(0x0004fffe), body);
    const mesh = this.template ? (this.template.clone(true)) : this.fallback.clone();
    mesh.scale.setScalar(this.template ? 0.5 : 1);
    mesh.traverse((o) => { o.castShadow = true; });
    g.gfx.scene.add(mesh);
    this.nades.push({ body, mesh, fuse: 2.2 });
    if (w) w.bloom = Math.min(1, (w.bloom ?? 0) + 0.1);
    g.bus.emit('crime', { kind: 'gunfire', heat: 12, position: from.clone() });
  }

  /** an enemy's grenade: slower fuse, smaller blast, never the player's crime. Lands beside the target so stepping away is enough */
  lob(from: THREE.Vector3, target: THREE.Vector3) {
    if (this.nades.length >= 4) return;
    const g = this.game, a = Math.random() * 6.28, tx = target.x + Math.cos(a) * 1.4, tz = target.z + Math.sin(a) * 1.4;
    const x = from.x, y = from.y + 1.7, z = from.z, d = Math.hypot(tx - x, tz - z), T = 0.75 + d * 0.025; // flight time
    const body = g.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinvel((tx - x) / T, (target.y - y) / T + 0.5 * -g.world.gravity.y * T, (tz - z) / T)
      .setAngvel({ x: (Math.random() - 0.5) * 12, y: 0, z: (Math.random() - 0.5) * 12 }).setAngularDamping(2).setCcdEnabled(true));
    g.world.createCollider(RAPIER.ColliderDesc.ball(0.11).setRestitution(0.15).setFriction(1).setDensity(2.5).setCollisionGroups(0x0004fffe), body);
    const mesh = this.template ? this.template.clone(true) : this.fallback.clone();
    mesh.scale.setScalar(this.template ? 0.65 : 1.3);
    g.gfx.scene.add(mesh);
    this.nades.push({ body, mesh, fuse: T + 1.7, enemy: true });
    g.player.danger(4);
    (g as any).missions?.hud?.caption?.('GRENADE', '#ff5a4a', 'get away from it!', 2.2);
  }

  private detonate(i: number, at: THREE.Vector3) {
    const g = this.game, n = this.nades[i];
    this.nades.splice(i, 1);
    g.gfx.scene.remove(n.mesh);
    g.world.removeRigidBody(n.body);
    const dmg = (g as any).damage;
    if (n.enemy) {
      const was = dmg?.innocent;
      if (dmg) dmg.innocent = true;
      try { if (dmg?.explode) dmg.explode(at, 6, 0.55); else g.bus.emit('explosion', { position: at, radius: 6 }); } finally { if (dmg) dmg.innocent = was; }
      return;
    }
    if (dmg?.explode) dmg.explode(at, 8, 1);
    else g.bus.emit('explosion', { position: at, radius: 8 });
    (g as any).weapons?.blast?.(at, 8);
    g.bus.emit('crime', { kind: 'explosion', heat: 60, position: at });
  }
}
