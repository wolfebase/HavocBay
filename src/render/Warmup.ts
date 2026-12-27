import * as THREE from 'three';
import { dynMark } from './DynLight';

/**
 * Shader warm-up. renderer.compileAsync() over the WHOLE scene graph (three's compile walks every object, visible or
 * not, so night-only glows, rain, interiors, pooled props all get their programs) with an off-screen render target
 * bound - the composer renders the scene into one, and render-target programs differ from screen ones (linear output,
 * no tone mapping). With KHR_parallel_shader_compile the driver compiles in the background; the frame only pays the
 * JS side once. Runs on the second frame (behind the attract / loading phase) and again whenever the scene grows by
 * > 3 % (lazily built world parts, spawn pools) during the first few minutes.
 */
export const warmupStats = { passes: 0, programsBefore: -1, programsAfter: 0, jsMs: 0, pending: false, lastNodes: 0 };

export class Warmup {
  private frame = 0;
  private nextCheck = 0;
  private t0 = performance.now();
  private rt: THREE.WebGLRenderTarget | null = null;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.Camera, private target: () => THREE.WebGLRenderTarget | null,
    private composer: () => any = () => null) {}

  /**
   * Post passes that switch on later (rain lens, DOF, sharpen under dynamic resolution) compile their fused effect
   * shader the first time they run: run each once now into the composer's buffers (overwritten by this frame's render).
   */
  private warmPasses() {
    const c = this.composer();
    if (!c?.passes) return;
    for (const p of c.passes) {
      if (p.enabled || !p.fullscreenMaterial) continue;
      p.enabled = true;
      try { p.render(this.renderer, c.inputBuffer, c.outputBuffer, 0, false); } catch { /* best effort */ } finally { p.enabled = false; }
    }
    this.renderer.setRenderTarget(null);
  }

  /** Per frame, before the composer renders. */
  step() {
    this.frame++;
    if (this.frame < 2) return;
    try { dynMark.markNew?.(); } catch { /* the 2 s scan does it */ }
    if (warmupStats.pending) return;
    const t = (performance.now() - this.t0) / 1000;
    if (t > 240 || (warmupStats.passes > 0 && t < this.nextCheck)) return;
    this.nextCheck = t + 2;
    let n = 0;
    this.scene.traverse(() => { n++; });
    if (warmupStats.passes > 0 && n < warmupStats.lastNodes * 1.03) return;
    warmupStats.lastNodes = n;
    this.pass();
  }

  /** before the first frame: compile everything in the background; resolves when the driver is done, or after `maxMs` */
  async ahead(maxMs: number) {
    this.frame = 2;
    this.scene.updateMatrixWorld(true);
    let n = 0;
    this.scene.traverse(() => { n++; });
    warmupStats.lastNodes = n;
    this.pass();
    const t = performance.now();
    while (warmupStats.pending && performance.now() - t < maxMs) await new Promise((r) => setTimeout(r, 50));
  }

  private pass() {
    const R = this.renderer;
    const info = R.info as any;
    if (warmupStats.programsBefore < 0) { warmupStats.programsBefore = info.programs?.length ?? 0; this.warmPasses(); }
    { try { dynMark.mark?.(); } catch { /* the 2 s scan does it */ } }
    const prev = R.getRenderTarget();
    const rt = this.target() ?? (this.rt ??= new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }));
    const t = performance.now();
    R.setRenderTarget(rt);
    let p: Promise<unknown>;
    try { p = R.compileAsync(this.scene, this.camera); } finally { R.setRenderTarget(prev); }
    warmupStats.jsMs += performance.now() - t;
    warmupStats.passes++;
    warmupStats.pending = true;
    p.then(() => { warmupStats.pending = false; warmupStats.programsAfter = info.programs?.length ?? 0; }, () => { warmupStats.pending = false; });
  }
}
