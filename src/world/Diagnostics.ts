import * as THREE from 'three';

/**
 * Reports shader programs that failed to compile/link into game.errors + console, so a broken
 * world material is caught by the test harness instead of silently rendering nothing.
 * Messages name the hook key (customProgramCacheKey) and the meshes using the failed program.
 */
export class ShaderWatch {
  private t = 0;
  private reported = new Set<string>();

  update(dt: number, root?: THREE.Object3D) {
    this.t += dt;
    if (this.t < 3) return;
    this.t = 0;
    const g = (globalThis as any).game;
    const r: THREE.WebGLRenderer | undefined = g?.gfx?.renderer;
    if (!r) return;
    for (const p of (r.info.programs ?? []) as any[]) {
      const d = p.diagnostics;
      if (!d || d.runnable || this.reported.has(p.name + p.cacheKey)) continue;
      this.reported.add(p.name + p.cacheKey);
      const users = new Set<string>(), keys = new Set<string>();
      root?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.material) return;
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
          const props = (r.properties.get(mat) as any) ?? {};
          const progs: Map<string, any> | undefined = props.programs;
          const hit = props.currentProgram === p || (progs && [...progs.values()].includes(p));
          if (!hit) continue;
          users.add(m.name || m.parent?.name || m.type);
          const k = mat.customProgramCacheKey?.();
          if (k && k !== mat.onBeforeCompile.toString()) keys.add(k);
        }
      });
      const log = (d.fragmentShader?.log || d.vertexShader?.log || d.programLog || '').toString().split('\n').slice(0, 4).join(' | ');
      const who = `${p.name}${keys.size ? ' key=' + [...keys].join(',') : ''}${users.size ? ' meshes=' + [...users].slice(0, 6).join(',') : ''}`;
      const msg = `[world] shader failed: ${who}: ${log}`;
      console.error(msg);
      g.errors?.push(msg);
    }
  }
}
