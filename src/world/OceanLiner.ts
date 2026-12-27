/**
 * The SS Baydream — a 130 m ocean liner that sails a wide loop through the
 * outer bay and stops at two anchorages (route and stops: FerryStops). Press E
 * at the tender place on the carnival deck or on Sunset Pier while she lies at
 * anchor there, or in the water alongside, to ride the deck for 15 dollars; press E again to step ashore at the next dock
 * (25 dollars for a dock-to-dock leg). Hull, decks, funnels, lifeboats
 * and deck passengers are one merged mesh, portholes one InstancedMesh,
 * wake and funnel smoke are two pooled Points draws. Two moving boxes make
 * her solid near the player; no real lights; hidden beyond 1000 m.
 */
import * as THREE from 'three';
import { LINER_FUNNELS, linerGeometry } from './LinerModel';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { LINER_LAND, LINER_ROUTE as ROUTE, nearLanding, sailLiner } from './FerryStops';
import { mats } from '../render/Mats';

const DWELL = 45, MAX_DIST = 1000;
const SOLID_R = 260; // colliders only while the player is this close
const TICKET = 15, LEG_PAY = 25;

function makePoints(max: number, size: number, rgba: string): { pts: THREE.Points; geo: THREE.BufferGeometry; mat: THREE.ShaderMaterial } {
  const pos = new Float32Array(max * 3); const life = new Float32Array(max);
  for (let i = 0; i < max; i++) pos[i * 3 + 1] = -999;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uPR: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute float aLife; uniform float uPR; varying float vA;
      void main() { vA = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(${size.toFixed(1)} * uPR * 300.0 / max(1.0, -mv.z) * (1.15 - aLife * 0.5), 1.0, 46.0); }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() { float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.15, d) * clamp(vA, 0.0, 1.0) * 0.55;
        gl_FragColor = vec4(${rgba}, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false; pts.renderOrder = 5;
  return { pts, geo, mat };
}

export class OceanLiner implements System {
  static anchor = { x: 230, z: 900, r: 750 };
  readonly position = new THREE.Vector3(ROUTE[0].x, 0, ROUTE[0].z);
  private nav = { x: ROUTE[0].x, z: ROUTE[0].z, yaw: Math.atan2(ROUTE[1].x - ROUTE[0].x, ROUTE[1].z - ROUTE[0].z), v: 0 };
  private hullBody!: RAPIER.RigidBody;
  private group = new THREE.Group();
  private radar: THREE.Mesh;
  private portholes: THREE.InstancedMesh;
  private wake: ReturnType<typeof makePoints>;
  private smoke: ReturnType<typeof makePoints>;
  private ring: THREE.Mesh;
  private hint: HTMLDivElement;
  private heading = 0; private speed = 0; private target = 0;
  private dwell = DWELL; private docked = true; private wasActive = false;
  private aboard = false; private boardedDock = -1; private legPaid = false;
  private wakePos: Float32Array; private wakeVel: Float32Array; private wakeLife = new Float32Array(300); private wakeMax = new Float32Array(300); private wakeHead = 0;
  private smokePos: Float32Array; private smokeVel: Float32Array; private smokeLife = new Float32Array(120); private smokeMax = new Float32Array(120); private smokeHead = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).oceanLiner = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const hull = new THREE.Mesh(linerGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.1 }));
    hull.name = 'ss-baydream'; hull.frustumCulled = false;
    this.group.add(hull);

    // Portholes: two hull rows + one deck row, glowing warm.
    const spots: [number, number, number, number][] = [];
    for (let z = -43; z <= 43; z += 2.9) for (const y of [1.35, 2.75]) { spots.push([8.05, y, z, Math.PI / 2], [-8.05, y, z, -Math.PI / 2]); }
    for (let z = -49; z <= 40; z += 3.4) { spots.push([7.15, 5.9, z, Math.PI / 2], [-7.15, 5.9, z, -Math.PI / 2]); }
    this.portholes = new THREE.InstancedMesh(new THREE.CircleGeometry(0.42, 12), mats.basic({ color: 0xffc878 }), spots.length);
    this.portholes.frustumCulled = false;
    for (let i = 0; i < spots.length; i++) {
      const [x, y, z, ry] = spots[i];
      this.euler.set(0, ry, 0); this.quat.setFromEuler(this.euler); this.pos.set(x, y, z);
      this.mat.compose(this.pos, this.quat, this.scl); this.portholes.setMatrixAt(i, this.mat);
      this.portholes.setColorAt(i, this.tmpColor.setHex(i % 5 === 0 ? 0x7ec8ff : 0xffc878));
    }
    this.group.add(this.portholes);

    // made here (not on first use), so the feature streamer takes the body away with the rest
    this.hullBody = game.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.nav.x, 0, this.nav.z));
    game.world.createCollider(RAPIER.ColliderDesc.cuboid(8, 3.6, 62).setTranslation(0, 0, -2), this.hullBody);
    game.world.createCollider(RAPIER.ColliderDesc.cuboid(6.5, 4.6, 40).setTranslation(0, 8, -6), this.hullBody);
    this.hullBody.setEnabled(false);

    this.radar = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.35, 0.8), mats.std({ color: 0xdde6ee, roughness: 0.4 }));
    this.radar.position.set(0, 28, 30); this.radar.frustumCulled = false;
    this.group.add(this.radar);

    this.wake = makePoints(300, 2.6, 'vec3(0.55,0.75,0.9)');
    this.smoke = makePoints(120, 2.2, 'vec3(0.55,0.55,0.58)');
    this.wakePos = this.wake.geo.getAttribute('position').array as Float32Array;
    this.smokePos = this.smoke.geo.getAttribute('position').array as Float32Array;
    this.wakeVel = new Float32Array(900); this.smokeVel = new Float32Array(360);
    game.gfx.scene.add(this.wake.pts, this.smoke.pts, this.group);

    this.ring = new THREE.Mesh(new THREE.TorusGeometry(4, 0.22, 8, 32), mats.basic({ color: 0xffd23a, transparent: true, opacity: 0.85, depthWrite: false }));
    this.ring.rotation.x = Math.PI / 2; this.ring.frustumCulled = false; this.ring.visible = false;
    game.gfx.scene.add(this.ring);
  }

  debug() {
    return {
      active: this.wasActive, visible: this.group.visible, docked: this.docked, aboard: this.aboard,
      x: +this.position.x.toFixed(1), z: +this.position.z.toFixed(1), heading: +this.heading.toFixed(2),
      speed: +this.speed.toFixed(2), target: this.target, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  /** the tender place on the pier that belongs to the anchorage she lies at */
  private tender() { return LINER_LAND[ROUTE[this.target].dock ?? 0]; }

  /** two boxes that move with the hull, switched on only near the player (never while on board) */
  private solid(on: boolean) {
    if (this.hullBody.isEnabled() !== on) {
      if (on) { this.hullBody.setTranslation({ x: this.nav.x, y: 0, z: this.nav.z }, true); this.hullBody.setRotation(this.yawQ(), true); }
      this.hullBody.setEnabled(on);
    }
    if (on) { this.pos.set(this.nav.x, 0, this.nav.z); this.hullBody.setNextKinematicTranslation(this.pos); this.hullBody.setNextKinematicRotation(this.yawQ()); }
  }
  private yawQ() { return this.quat.set(0, Math.sin(this.nav.yaw / 2), 0, Math.cos(this.nav.yaw / 2)); }

  private board() {
    if (this.game.player.cash < TICKET) { this.toast('SS BAYDREAM', `A deck ticket is ${TICKET} dollars`); return; }
    this.pay(-TICKET, 'liner ticket');
    this.aboard = true; this.boardedDock = this.target; this.legPaid = false;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.toast('SS BAYDREAM', 'Aboard the top deck - E at the next dock to step ashore');
  }

  private disembark() {
    const l = this.tender();
    this.aboard = false; this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(l.x, l.y, l.z));
    if (this.legPaid || this.boardedDock < 0) this.toast('ASHORE', 'The harbour smells like salt and diesel');
    else { this.legPaid = true; this.pay(LEG_PAY, 'liner leg'); this.toast('ASHORE', `${LEG_PAY} dollars for the crossing - the Baydream sails on`); }
  }

  private updatePoints(geo: THREE.BufferGeometry, pos: Float32Array, vel: Float32Array, life: Float32Array, max: Float32Array, dt: number, drag: number): boolean {
    let any = false;
    const la = geo.getAttribute('aLife') as THREE.BufferAttribute;
    for (let i = 0; i < life.length; i++) {
      if (life[i] <= 0) continue;
      any = true;
      life[i] -= dt;
      if (life[i] <= 0) { pos[i * 3 + 1] = -999; continue; }
      vel[i * 3] += -vel[i * 3] * drag * dt; vel[i * 3 + 2] += -vel[i * 3 + 2] * drag * dt;
      pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      (la.array as Float32Array)[i] = life[i] / max[i];
    }
    return any;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const tod = g.gfx.timeOfDay;
    const active = tod >= 6 && tod < 23;
    const distShip = Math.hypot(p.x - this.position.x, p.z - this.position.z);
    const near = distShip <= MAX_DIST || this.aboard;

    // Night: back to the first anchorage, there until 06:00.
    if (!active && this.target !== 0) { this.target = 0; this.dwell = 0; }
    if (!near) {
      this.group.visible = false; this.wake.pts.visible = false; this.smoke.pts.visible = false; this.ring.visible = false;
      this.solid(false); this.setHint(''); return;
    }
    if (!this.wasActive && active) {
      this.wasActive = true;
      this.toast('THE SS BAYDREAM', 'A 130 m liner sails the bay - the tender leaves from the carnival deck and Sunset Pier');
    }
    this.wasActive = this.wasActive || active;

    const wp = ROUTE[this.target];
    this.docked = this.dwell > 0;
    if (this.docked) {
      this.nav.v = 0; this.dwell -= dt;
      if (this.dwell <= 0) this.target = (this.target + 1) % ROUTE.length;
    } else if (sailLiner(this.nav, wp, dt)) {
      if (wp.dock !== undefined) this.dwell = active ? DWELL : 3600;
      else this.target = (this.target + 1) % ROUTE.length;
    }
    this.position.x = this.nav.x; this.position.z = this.nav.z; this.heading = this.nav.yaw; this.speed = this.nav.v;
    this.solid(!this.aboard && distShip < SOLID_R);
    const bob = Math.sin(g.time * 0.9) * 0.35, roll = Math.sin(g.time * 0.7 + 1) * 0.012;
    this.euler.set(Math.sin(g.time * 0.5) * 0.008, this.heading, roll, 'YXZ');
    this.group.position.set(this.position.x, bob, this.position.z);
    this.group.quaternion.setFromEuler(this.euler);
    this.group.visible = true;
    this.radar.rotation.y = g.time * 1.1;

    // Wake at the stern, smoke from both funnels.
    const fwdX = Math.sin(this.heading), fwdZ = Math.cos(this.heading);
    const sailing = this.speed > 1.5;
    if (sailing) {
      for (let k = 0; k < 3; k++) {
        const i = this.wakeHead; this.wakeHead = (this.wakeHead + 1) % 300;
        this.wakePos[i * 3] = this.position.x - fwdX * 66 + (Math.random() - 0.5) * 10;
        this.wakePos[i * 3 + 1] = 0.35; this.wakePos[i * 3 + 2] = this.position.z - fwdZ * 66 + (Math.random() - 0.5) * 10;
        this.wakeVel[i * 3] = -fwdX * 5 + (Math.random() - 0.5) * 2; this.wakeVel[i * 3 + 1] = 0.2;
        this.wakeVel[i * 3 + 2] = -fwdZ * 5 + (Math.random() - 0.5) * 2;
        this.wakeLife[i] = this.wakeMax[i] = 3.5 + Math.random() * 2;
      }
      if ((g.frame ?? 0) % 3 === 0) {
        const i = this.smokeHead; this.smokeHead = (this.smokeHead + 1) % 120;
        const along = LINER_FUNNELS[Math.random() < 0.5 ? 0 : 1] - 1;
        const sx = this.position.x + fwdX * along + (Math.random() - 0.5) * 1.5;
        const sz = this.position.z + fwdZ * along + (Math.random() - 0.5) * 1.5;
        this.smokePos[i * 3] = sx; this.smokePos[i * 3 + 1] = 23.8 + bob; this.smokePos[i * 3 + 2] = sz;
        this.smokeVel[i * 3] = -fwdX * 2 + (Math.random() - 0.5) * 1.2; this.smokeVel[i * 3 + 1] = 3.5 + Math.random(); this.smokeVel[i * 3 + 2] = -fwdZ * 2 + (Math.random() - 0.5) * 1.2;
        this.smokeLife[i] = this.smokeMax[i] = 4 + Math.random() * 3;
      }
    }
    const pr = g.gfx.renderer.getPixelRatio();
    this.wake.mat.uniforms.uPR.value = pr; this.smoke.mat.uniforms.uPR.value = pr;
    this.wake.pts.visible = this.updatePoints(this.wake.geo, this.wakePos, this.wakeVel, this.wakeLife, this.wakeMax, dt, 0.6);
    this.wake.geo.getAttribute('position').needsUpdate = true; this.wake.geo.getAttribute('aLife').needsUpdate = true;
    this.smoke.pts.visible = this.updatePoints(this.smoke.geo, this.smokePos, this.smokeVel, this.smokeLife, this.smokeMax, dt, 0.2);
    this.smoke.geo.getAttribute('position').needsUpdate = true; this.smoke.geo.getAttribute('aLife').needsUpdate = true;

    // Boarding / alighting.
    let hint = '';
    if (this.aboard) {
      const rx = Math.cos(this.heading), rz = -Math.sin(this.heading);
      this.pos.set(this.position.x + rx * 3.4 + fwdX * 8, 13.5 + bob, this.position.z + rz * 3.4 + fwdZ * 8); // open deck beside the bridge, not inside it
      g.player.body.setTranslation({ x: this.pos.x, y: this.pos.y + 0.94, z: this.pos.z }, true);
      g.player.velocity.set(0, 0, 0); g.player.facing = this.heading;
      if (this.docked && g.input.pressed('KeyE')) this.disembark();
      hint = this.docked ? 'E - step ashore' : `SS BAYDREAM - docked in ${Math.max(0, Math.ceil(this.dwell))} s, E to step ashore`;
    } else if (this.docked && !g.player.vehicle && (distShip < 20 || nearLanding(p, this.tender(), 5))) {
      if (g.input.pressed('KeyE')) this.board();
      hint = `E - ride the SS Baydream, ${TICKET} dollars (at anchor for ${Math.max(0, Math.ceil(this.dwell))} s)`;
      const l = this.tender(); this.ring.position.set(l.x, l.y + 0.1, l.z); this.ring.scale.setScalar(0.4);
      this.ring.visible = true; this.ring.rotation.z = g.time * 0.8;
    } else {
      this.ring.visible = false;
      if (distShip < 60 && !this.docked) hint = 'SS BAYDREAM - tender from the carnival deck and Sunset Pier';
    }
    this.setHint(hint);
    if (distShip < 500) g.frameBlips.push({ x: this.position.x, z: this.position.z, color: '#ffd23a', size: 2 });
  }

  private setHint(hint: string) {
    if (hint !== this.hint.textContent) this.hint.textContent = hint;
    const op = hint ? '1' : '0';
    if (this.hint.style.opacity !== op) this.hint.style.opacity = op;
  }
}
