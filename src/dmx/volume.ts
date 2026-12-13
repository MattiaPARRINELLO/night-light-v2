/**
 * Rendu volumétrique des faisceaux en WebGL2.
 *
 * Le dessin 2D projette des polygones : il donne la bonne direction et la bonne
 * couleur, mais un faisceau reste une surface plate. Ici, chaque pixel de la
 * scène accumule la lumière de chaque cône le long de son rayon de vue, ce qui
 * donne un volume qui s'épaissit avec la distance, s'éteint en s'éloignant de la
 * lentille et laisse une tache au point d'impact.
 *
 * Le module ne touche ni au DOM ni au patch : il reçoit les mêmes données que
 * le simulateur et rend dans une toile hors écran, que l'appelant compose en
 * additif. Sans WebGL2, il renvoie `null` et le rendu 2D garde la main.
 */

import {
  beamGeometry,
  beamIntensity,
  channelValue,
  goboPattern,
  strobeGate,
  type UniverseBlend,
} from "../core/dmx/beam";
import { hslToRgbw } from "../core/dmx/color";
import { FIELD_OF_VIEW_DEG, cameraFor, type SceneView } from "../core/dmx/scene";
import type { Fixture, Patch } from "../core/dmx/types";

/** Nombre maximal de faisceaux rendus par la shader. */
export const VOLUME_MAX_BEAMS = 16;

/** Gain global : au-delà, les croisements saturent trop vite. */
const VOLUME_GAIN = 1.45;

export interface VolumeRenderer {
  /** Toile hors écran à composer en additif sur le simulateur. */
  readonly canvas: HTMLCanvasElement;
  /** Rendu pour une trame ; sans effet si la scène n'a aucun faisceau allumé. */
  draw(
    patch: Patch,
    universe: Uint8Array,
    view: SceneView,
    widthPx: number,
    heightPx: number,
    nowMs: number,
    blend?: UniverseBlend | null,
  ): void;
  dispose(): void;
}

interface BeamBuffers {
  apex: Float32Array;
  axis: Float32Array;
  color: Float32Array;
  impact: Float32Array;
  halfAngle: Float32Array;
  length: Float32Array;
  intensity: Float32Array;
  spotSize: Float32Array;
}

/**
 * Crée le rendu volumétrique, ou `null` si le navigateur n'expose pas WebGL2.
 *
 * Une erreur de compilation ne doit jamais casser la page : le simulateur
 * retombe alors sur son rendu 2D, qui reste complet.
 */
export function createVolumeRenderer(): VolumeRenderer | null {
  if (typeof document === "undefined") return null;

  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (gl === null) return null;

  const program = createProgram(gl);
  if (program === null) return null;

  const uniform: VolumeUniforms = {
    eye: gl.getUniformLocation(program, "uEye"),
    right: gl.getUniformLocation(program, "uRight"),
    up: gl.getUniformLocation(program, "uUp"),
    forward: gl.getUniformLocation(program, "uForward"),
    resolution: gl.getUniformLocation(program, "uResolution"),
    scale: gl.getUniformLocation(program, "uScale"),
    count: gl.getUniformLocation(program, "uCount"),
    apex: gl.getUniformLocation(program, "uApex"),
    axis: gl.getUniformLocation(program, "uAxis"),
    color: gl.getUniformLocation(program, "uColor"),
    halfAngle: gl.getUniformLocation(program, "uHalfAngle"),
    length: gl.getUniformLocation(program, "uLength"),
    intensity: gl.getUniformLocation(program, "uIntensity"),
    impact: gl.getUniformLocation(program, "uImpact"),
    spotSize: gl.getUniformLocation(program, "uSpotSize"),
  };
  if (Object.values(uniform).some((location) => location === null)) {
    gl.deleteProgram(program);
    return null;
  }

  const vao = gl.createVertexArray();
  if (vao === null) {
    gl.deleteProgram(program);
    return null;
  }
  gl.bindVertexArray(vao);
  gl.useProgram(program);
  gl.clearColor(0, 0, 0, 1);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);

  const apex = new Float32Array(VOLUME_MAX_BEAMS * 3);
  const axis = new Float32Array(VOLUME_MAX_BEAMS * 3);
  const color = new Float32Array(VOLUME_MAX_BEAMS * 3);
  const impact = new Float32Array(VOLUME_MAX_BEAMS * 3);
  const halfAngle = new Float32Array(VOLUME_MAX_BEAMS);
  const length = new Float32Array(VOLUME_MAX_BEAMS);
  const intensity = new Float32Array(VOLUME_MAX_BEAMS);
  const spotSize = new Float32Array(VOLUME_MAX_BEAMS);

  const buffers = { apex, axis, color, impact, halfAngle, length, intensity, spotSize };
  if (!selfTest(gl, vao, uniform, buffers)) {
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
    return null;
  }

  return {
    canvas,

    draw(patch, universe, view, widthPx, heightPx, nowMs, blend): void {
      if (widthPx <= 0 || heightPx <= 0) return;

      if (canvas.width !== widthPx || canvas.height !== heightPx) {
        canvas.width = widthPx;
        canvas.height = heightPx;
      }

      const count = collectBeams(patch, universe, nowMs, buffers, blend ?? null);

      const camera = cameraFor(patch.room, view);
      const focal = 1 / Math.tan((degreesToRadians(FIELD_OF_VIEW_DEG)) / 2);
      const scale = (heightPx / 2) * focal;

      gl.viewport(0, 0, widthPx, heightPx);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (count === 0) return;

      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform3f(uniform.eye, camera.eye.x, camera.eye.y, camera.eye.z);
      gl.uniform3f(uniform.right, camera.right.x, camera.right.y, camera.right.z);
      gl.uniform3f(uniform.up, camera.up.x, camera.up.y, camera.up.z);
      gl.uniform3f(uniform.forward, camera.forward.x, camera.forward.y, camera.forward.z);
      gl.uniform2f(uniform.resolution, widthPx, heightPx);
      gl.uniform1f(uniform.scale, scale);
      gl.uniform1i(uniform.count, count);
      gl.uniform3fv(uniform.apex, apex);
      gl.uniform3fv(uniform.axis, axis);
      gl.uniform3fv(uniform.color, color);
      gl.uniform1fv(uniform.halfAngle, halfAngle);
      gl.uniform1fv(uniform.length, length);
      gl.uniform1fv(uniform.intensity, intensity);
      gl.uniform3fv(uniform.impact, impact);
      gl.uniform1fv(uniform.spotSize, spotSize);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },

    dispose(): void {
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
    },
  };
}

/**
 * Remplit les tampons d'uniformes avec les faisceaux visibles.
 *
 * Renvoie le nombre de faisceaux réellement écrits, borné par la shader. Un
 * appareil éteint, sans canal lumineux ou masqué par son shutter n'occupe pas
 * de place.
 */
function collectBeams(
  patch: Patch,
  universe: Uint8Array,
  nowMs: number,
  buffers: BeamBuffers,
  blend: UniverseBlend | null,
): number {
  let count = 0;
  const nowSec = nowMs / 1000;

  for (const fixture of patch.fixtures) {
    if (count >= VOLUME_MAX_BEAMS) break;

    const intensity = beamIntensity(fixture, universe);
    if (intensity === null || intensity === 0) continue;

    const gate = strobeGate(fixture, universe, nowSec);
    if (gate <= 0) continue;

    const geometry = beamGeometry(fixture, patch, universe, blend ?? undefined);
    if (geometry === null) continue;

    // Un gobo demande un motif que cette shader ne trace pas : le simulateur
    // 2D garde ces appareils et leur dessine leur découpe.
    if (goboPattern(fixture, universe) !== null) continue;

    const rgb = fixtureRgb(fixture, universe);
    const power = intensity * gate * VOLUME_GAIN;

    const offset = count * 3;
    buffers.apex[offset] = geometry.origin.x;
    buffers.apex[offset + 1] = geometry.origin.y;
    buffers.apex[offset + 2] = geometry.origin.z;
    buffers.axis[offset] = geometry.direction.x;
    buffers.axis[offset + 1] = geometry.direction.y;
    buffers.axis[offset + 2] = geometry.direction.z;
    buffers.color[offset] = rgb.r / 255;
    buffers.color[offset + 1] = rgb.g / 255;
    buffers.color[offset + 2] = rgb.b / 255;
    buffers.impact[offset] = geometry.impact.x;
    buffers.impact[offset + 1] = geometry.impact.y;
    buffers.impact[offset + 2] = geometry.impact.z;
    buffers.halfAngle[count] = geometry.halfAngleRad;
    buffers.length[count] = geometry.length;
    buffers.intensity[count] = power;
    buffers.spotSize[count] = Math.max(
      0.08,
      Math.tan(geometry.halfAngleRad) * geometry.length * 0.55,
    );
    count += 1;
  }

  return count;
}

/** Couleur du faisceau : RVB additif, sinon cran de roue, sinon blanc. */
function fixtureRgb(fixture: Fixture, universe: Uint8Array): { r: number; g: number; b: number } {
  const rouge = channelValue(universe, fixture, "rouge");
  const vert = channelValue(universe, fixture, "vert");
  const bleu = channelValue(universe, fixture, "bleu");
  const blanc = channelValue(universe, fixture, "blanc");

  if (rouge !== null || vert !== null || bleu !== null || blanc !== null) {
    const white = blanc ?? 0;
    return {
      r: clampByte((rouge ?? 0) + white),
      g: clampByte((vert ?? 0) + white),
      b: clampByte((bleu ?? 0) + white),
    };
  }

  const wheelValue = channelValue(universe, fixture, "couleur");
  const wheel = fixture.colorWheel;
  if (wheelValue !== null && wheel !== undefined && wheel.length > 0) {
    const stop = wheel.reduce((best, current) =>
      Math.abs(current.slot - wheelValue) < Math.abs(best.slot - wheelValue) ? current : best,
    );
    const rgbw = hslToRgbw(stop.hue, 1, 0.5);
    return { r: rgbw.r, g: rgbw.g, b: rgbw.b };
  }

  return { r: 255, g: 255, b: 255 };
}

interface VolumeUniforms {
  eye: WebGLUniformLocation | null;
  right: WebGLUniformLocation | null;
  up: WebGLUniformLocation | null;
  forward: WebGLUniformLocation | null;
  resolution: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  count: WebGLUniformLocation | null;
  apex: WebGLUniformLocation | null;
  axis: WebGLUniformLocation | null;
  color: WebGLUniformLocation | null;
  halfAngle: WebGLUniformLocation | null;
  length: WebGLUniformLocation | null;
  intensity: WebGLUniformLocation | null;
  impact: WebGLUniformLocation | null;
  spotSize: WebGLUniformLocation | null;
}

/**
 * Vérifie une fois que la shader produit vraiment de la lumière.
 *
 * Une compilation réussie ne prouve pas que les uniformes sont branchés : un
 * nom mal orthographié donnerait un rendu noir sans erreur. Ce faisceau de
 * contrôle traverse l'axe de la caméra ; s'il ne laisse aucun pixel allumé, le
 * module se désactive et le rendu 2D reprend, plutôt que de vider la salle.
 */
function selfTest(
  gl: WebGL2RenderingContext,
  vao: WebGLVertexArrayObject,
  uniform: VolumeUniforms,
  buffers: BeamBuffers,
): boolean {
  const size = 256;

  buffers.apex.set([0, 0, 0], 0);
  buffers.axis.set([0, 1, 0], 0);
  buffers.color.set([1, 1, 1], 0);
  buffers.impact.set([0, 3, 0], 0);
  buffers.halfAngle[0] = 0.5;
  buffers.length[0] = 3;
  buffers.intensity[0] = 2;
  buffers.spotSize[0] = 0.1;

  gl.viewport(0, 0, size, size);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindVertexArray(vao);

  gl.uniform3f(uniform.eye, 0, 0, 5);
  gl.uniform3f(uniform.right, 1, 0, 0);
  gl.uniform3f(uniform.up, 0, 1, 0);
  gl.uniform3f(uniform.forward, 0, 0, -1);
  gl.uniform2f(uniform.resolution, size, size);
  gl.uniform1f(uniform.scale, (size / 2) * (1 / Math.tan(degreesToRadians(FIELD_OF_VIEW_DEG) / 2)));
  gl.uniform1i(uniform.count, 1);
  gl.uniform3fv(uniform.apex, buffers.apex);
  gl.uniform3fv(uniform.axis, buffers.axis);
  gl.uniform3fv(uniform.color, buffers.color);
  gl.uniform1fv(uniform.halfAngle, buffers.halfAngle);
  gl.uniform1fv(uniform.length, buffers.length);
  gl.uniform1fv(uniform.intensity, buffers.intensity);
  gl.uniform3fv(uniform.impact, buffers.impact);
  gl.uniform1fv(uniform.spotSize, buffers.spotSize);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const pixel = new Uint8Array(4);
  gl.readPixels(size / 2, size / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return (pixel[0] ?? 0) + (pixel[1] ?? 0) + (pixel[2] ?? 0) > 8;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
  if (vertex === null) return null;

  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
  if (fragment === null) {
    gl.deleteShader(vertex);
    return null;
  }

  const program = gl.createProgram();
  if (program === null) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    return null;
  }

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;

  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Triangle plein écran sans tampon : `gl_VertexID` suffit.
 *
 * Le fragment reconstruit le rayon de la caméra à partir de la même projection
 * que `core/dmx/scene`, pour que le volume tombe exactement sur les arêtes de
 * la salle et sur les corps dessinés en 2D.
 */
const VERTEX_SOURCE = `#version 300 es
void main() {
  vec2 position = vec2(
    (gl_VertexID == 1) ? 3.0 : -1.0,
    (gl_VertexID == 2) ? 3.0 : -1.0
  );
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;

const int MAX_BEAMS = ${VOLUME_MAX_BEAMS};
const float PI = 3.14159265;

uniform vec3 uEye;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uForward;
uniform vec2 uResolution;
uniform float uScale;
uniform int uCount;

uniform vec3 uApex[MAX_BEAMS];
uniform vec3 uAxis[MAX_BEAMS];
uniform vec3 uColor[MAX_BEAMS];
uniform float uHalfAngle[MAX_BEAMS];
uniform float uLength[MAX_BEAMS];
uniform float uIntensity[MAX_BEAMS];
uniform vec3 uImpact[MAX_BEAMS];
uniform float uSpotSize[MAX_BEAMS];

out vec4 outColor;

/** Distance d'un rayon au segment [a, b], et position normalisée sur le segment. */
float raySegmentDistance(vec3 origin, vec3 direction, vec3 a, vec3 b, out float along) {
  vec3 segment = b - a;
  vec3 offset = origin - a;
  float segmentLength2 = dot(segment, segment);
  float segmentDotRay = dot(segment, direction);
  float rayDotOffset = dot(direction, offset);
  float segmentDotOffset = dot(segment, offset);
  float denominator = segmentLength2 - segmentDotRay * segmentDotRay;

  float s = 0.0;
  if (abs(denominator) > 1e-6) {
    s = clamp((segmentDotOffset - segmentDotRay * rayDotOffset) / denominator, 0.0, 1.0);
  }
  along = s;

  vec3 onSegment = a + segment * s;
  float t = max(0.0, dot(onSegment - origin, direction));
  vec3 onRay = origin + direction * t;
  return length(onSegment - onRay);
}

/** Distance d'un rayon à un point. */
float rayPointDistance(vec3 origin, vec3 direction, vec3 point) {
  float t = max(0.0, dot(point - origin, direction));
  return length(point - (origin + direction * t));
}

/**
 * Compression des hautes lumières qui conserve la teinte.
 *
 * Une somme additive brute pousse chaque canal vers 1 : deux faisceaux colorés
 * qui se croisent virent au blanc dès qu'ils se superposent. Ici la couleur est
 * d'abord rapportée à son canal dominant, puis comprimée. Un croisement reste
 * donc teinté même quand il devient très lumineux, au lieu de blanchir.
 */
vec3 toneMap(vec3 light) {
  float peak = max(max(light.r, light.g), light.b);
  if (peak <= 1e-4) return vec3(0.0);

  // Sous le genou la lumière reste linéaire : les faisceaux faibles gardent
  // leur intensité exacte. Au-delà, la courbe tend vers 1 sans la dépasser.
  float knee = 0.7;
  float mapped = peak;
  if (peak > knee) {
    float over = (peak - knee) / (1.0 - knee);
    mapped = knee + (1.0 - knee) * (1.0 - exp(-over));
  }
  return light * (mapped / peak);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / uScale;
  vec3 direction = normalize(uForward + uRight * uv.x + uUp * uv.y);

  vec3 light = vec3(0.0);

  for (int i = 0; i < MAX_BEAMS; i++) {
    if (i >= uCount) break;

    float along = 0.0;
    float distanceToAxis = raySegmentDistance(uEye, direction, uApex[i], uApex[i] + uAxis[i] * uLength[i], along);

    // Rayon du cône à la position du point le plus proche : l'ouverture réelle
    // du zoom décide de l'épaisseur, pas une constante en pixels.
    float radius = max(0.02, tan(uHalfAngle[i]) * uLength[i] * along);
    float relative = distanceToAxis / radius;

    // Cœur gaussien et halo plus large : deux échelles suffisent à donner
    // l'impression de poussière dans le faisceau sans coûter un raymarch.
    float core = exp(-relative * relative * 3.2);
    float halo = exp(-relative * relative * 0.6) * 0.22;

    // La lumière s'éteint le long du trajet : un peu d'absorption, et une
    // décroissance vers l'impact pour que la lentille reste la source.
    float falloff = (1.0 - 0.35 * along) * exp(-1.1 * along);

    light += uColor[i] * uIntensity[i] * (core + halo) * falloff;

    // Tache d'impact : un point lumineux dans l'espace, vu sous le bon angle
    // quelle que soit la caméra, plutôt qu'un disque collé à l'écran.
    float spotDistance = rayPointDistance(uEye, direction, uImpact[i]);
    float spot = exp(-pow(spotDistance / max(uSpotSize[i], 0.02), 2.0) * 2.4);
    light += uColor[i] * uIntensity[i] * spot * 0.85;
  }

  outColor = vec4(toneMap(light), 1.0);
}
`;

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}
