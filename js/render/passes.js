// Fullscreen pass helpers and render target factory.
import * as THREE from 'three';

const tri = new THREE.BufferGeometry();
tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

export class Fullscreen {
  constructor(name, fragmentShader, uniforms) {
    this.material = new THREE.ShaderMaterial({
      name, vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
    });
    this.u = this.material.uniforms;
    this.mesh = new THREE.Mesh(tri, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
  }
  render(renderer, target) {
    renderer.setRenderTarget(target);
    renderer.render(this.mesh, cam);
  }
  compile(renderer) { renderer.compile(this.mesh, cam); }
  dispose() { this.material.dispose(); }
}

export function target(name, { type = THREE.HalfFloatType, filter = THREE.LinearFilter, depth = false, ...rest } = {}) {
  const t = new THREE.WebGLRenderTarget(1, 1, { type, minFilter: filter, magFilter: filter, depthBuffer: depth, generateMipmaps: false, ...rest });
  t.texture.name = name;
  return t;
}
