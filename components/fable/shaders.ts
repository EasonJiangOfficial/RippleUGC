/**
 * GLSL for THE RIPPLE FIELD.
 *
 * rippleVertex / rippleFragment: the hero "liquid aurora" water surface.
 *   - A ring buffer of up to MAX_RIPPLES pointer ripples, each a damped
 *     sinusoidal ring  sin(k*d - w*(t-t0)) * exp(-lambda*(t-t0)) * exp(-sigma*d)
 *   - 2-octave fbm ambient drift so the surface breathes without input
 *   - Analytic-ish normals (epsilon gradient of the same height function)
 *   - Fake fresnel rim + thin-film iridescence via cos palette
 *     (cyan -> violet -> gold) + one long anisotropic specular streak
 *     from a low "moon" light.
 *
 * glassDropletVertex / glassDropletFragment: the finale droplet, a fully
 * hand-written glass sphere on a fullscreen quad (no transmission material):
 * analytic entry + exit refraction of a procedural ring field.
 */

export const MAX_RIPPLES = 12;

/**
 * Shared height-field chunk, injected into BOTH vertex and fragment so the
 * fragment can rebuild smooth normals from the exact same function.
 * Coordinates are plane-local units (the hero plane is ~64 x 36 units).
 */
const HEIGHT_GLSL = /* glsl */ `
uniform float uTime;
uniform float uAmbient;
uniform vec4 uRipples[${MAX_RIPPLES}]; // xy: center (plane units)  z: birth time  w: amplitude

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Two octaves, cheap enough to run in the vertex stage too.
float fbm(vec2 p) {
  return vnoise(p) * 0.65 + vnoise(p * 2.13 + 17.7) * 0.35;
}

float surfaceHeight(vec2 p, float t) {
  // Ambient drift: two slow noise fields sliding against each other.
  float h = (fbm(p * 0.16 + vec2(t * 0.045, t * 0.028)) - 0.5) * 0.52;
  h += (fbm(p * 0.46 - vec2(t * 0.030, t * 0.017)) - 0.5) * 0.26;
  // High-frequency chop in the near field only (plane +y is far, -y is near
  // the camera), so the water reads as WATER up close without turning the
  // horizon into noise.
  float nearW = smoothstep(4.0, -14.0, p.y);
  h += (fbm(p * 1.35 + vec2(t * 0.085, -t * 0.052)) - 0.5) * 0.11 * nearW;
  h *= uAmbient;

  // Pointer ripples: damped sinusoidal rings with a soft travelling front.
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 r = uRipples[i];
    float age = t - r.z;
    if (r.w <= 0.0001 || age < 0.0 || age > 6.0) continue;
    float d = length(p - r.xy);
    float k = 4.6;       // spatial frequency
    float omega = 7.2;   // temporal frequency
    float lam = 1.05;    // time damping
    float sigma = 0.14;  // distance damping
    float front = 1.0 - smoothstep(0.0, 1.6, d - (omega / k) * age);
    h += r.w * sin(k * d - omega * age) * exp(-lam * age) * exp(-sigma * d) * front;
  }
  return h;
}
`;

export const rippleVertex = /* glsl */ `
${HEIGHT_GLSL}
varying vec3 vWorldPos;
varying vec2 vPlanePos;

void main() {
  vPlanePos = position.xy;
  vec3 displaced = position;
  displaced.z += surfaceHeight(position.xy, uTime);
  vec4 world = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const rippleFragment = /* glsl */ `
precision highp float;
${HEIGHT_GLSL}
uniform float uFade; // hero scroll-out: 0 on-screen -> darkened as it exits
varying vec3 vWorldPos;
varying vec2 vPlanePos;

// Thin-film palette: a + b * cos(2pi * (c*t + d)), tuned so the sweep passes
// cyan (t~0.8), violet (t~0.15) and gold (t~0.35).
vec3 cosPalette(float t) {
  vec3 a = vec3(0.46, 0.44, 0.46);
  vec3 b = vec3(0.42, 0.40, 0.44);
  vec3 c = vec3(1.0, 1.0, 1.0);
  vec3 d = vec3(0.60, 0.40, 0.10);
  return a + b * cos(6.2831853 * (c * t + d));
}

void main() {
  float t = uTime;
  float eps = 0.09;
  float h  = surfaceHeight(vPlanePos, t);
  float hx = surfaceHeight(vPlanePos + vec2(eps, 0.0), t);
  float hy = surfaceHeight(vPlanePos + vec2(0.0, eps), t);
  // Plane is rotated -90deg about X: local (x, y, z) -> world (x, z, -y),
  // so the world normal of the heightfield is:
  vec3 n = normalize(vec3(-(hx - h) / eps, 1.0, (hy - h) / eps));

  vec3 V = normalize(cameraPosition - vWorldPos);
  float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0);

  // Deep water base: near-ink under the camera, blue-cast panel toward the
  // horizon. #05070E family only, so the canvas melts into the page.
  float depth = clamp((9.0 - vWorldPos.z) / 30.0, 0.0, 1.0);
  vec3 inkNear = vec3(0.016, 0.024, 0.050);
  vec3 inkFar  = vec3(0.046, 0.066, 0.128);
  vec3 col = mix(inkNear, inkFar, depth * depth);

  // Wave energy: crests carry the light.
  float energy = clamp(h * 2.4 + 0.16, 0.0, 1.0);

  // Thin-film iridescence, gated to rims + crests so the field stays dark.
  vec3 film = cosPalette(0.74 + h * 1.30 + fres * 0.22 + depth * 0.08);
  col += film * (fres * 0.50 + energy * energy * 0.26) * 0.85;

  // One long specular streak from a low moon: anisotropic half-vector
  // stretch elongates the glitter path across the field. The lobe is kept
  // narrow (high exponent) so crests carry tight, watery highlights instead
  // of an aurora smear.
  vec3 L = normalize(vec3(0.42, 0.15, -1.0));
  vec3 H = normalize(L + V);
  H.x *= 0.38;
  H = normalize(H);
  float spec = pow(clamp(dot(n, H), 0.0, 1.0), 320.0);
  col += vec3(0.78, 0.96, 1.0) * spec * 0.72;
  // A second, tighter glint straight from the same moon for crisp crest tips.
  float glint = pow(clamp(dot(n, normalize(L + V)), 0.0, 1.0), 900.0);
  col += vec3(0.9, 0.98, 1.0) * glint * 0.42;

  // A whisper of the UI aqua on the very tips of crests.
  col += vec3(0.290, 0.910, 0.784) * smoothstep(0.60, 0.95, energy) * 0.05;

  // Horizon fade into the page ink so the canvas has no visible edge,
  // then dither to kill banding in the dark gradient.
  col = mix(col, vec3(0.0196, 0.0275, 0.0549), smoothstep(0.70, 1.0, depth));

  // Scroll-out: the whole surface sinks toward deep ink as the hero leaves,
  // so hero -> grind reads as the light going down with you.
  col = mix(col, vec3(0.010, 0.014, 0.030), uFade);

  col += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;

  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * The finale glass droplet, drawn entirely in one fragment shader on a
 * fullscreen quad. Art direction (locked): the sphere body is NEAR-INK (it
 * refracts darkness); the ONLY things visible through it are the thin
 * concentric backdrop rings bending hard near the rim, a bright fresnel
 * edge, and ONE crisp white specular point. No warm hues anywhere.
 *
 * Method: for each pixel inside the silhouette, analytically refract the
 * eye ray into the sphere (ior 1.45), cross the chord, refract out (reflect
 * on total internal reflection), intersect the backdrop plane and sample a
 * procedural ring field. Rings expand slowly outward; the field's center is
 * dark and it decays to pure ink well before the square canvas edge.
 */
export const glassDropletVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const glassDropletFragment = /* glsl */ `
precision highp float;
uniform float uTime;
uniform float uAspect;
varying vec2 vUv;

const float R = 0.60;        // sphere radius, field units (canvas half = 1)
const float ZB = 1.60;       // backdrop plane distance behind sphere center
const vec3 INK = vec3(0.0196, 0.0275, 0.0549); // #05070E

float dropHash(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// Thin concentric rings expanding slowly outward over pure ink. The
// envelope keeps the field's center dark (the glass refracts darkness) and
// hard-fades to nothing before the square canvas edge (r 1.0 at mid-edges),
// so no ring is ever clipped by the frame.
float ringSignal(float r) {
  float line = smoothstep(0.90, 0.995, sin(r * 34.0 - uTime * 0.85));
  float env = smoothstep(0.22, 0.45, r) * exp(-max(r - 0.45, 0.0) * 1.5);
  env *= 1.0 - smoothstep(0.84, 0.97, r);
  return line * env;
}

// Trace a sphere-surface point through the glass: refract in, cross the
// chord, refract out (reflect on TIR), intersect the backdrop plane at
// z = -ZB, and return the radius sampled in the ring field.
float refractedRadius(vec2 p, float z, float ior) {
  vec3 N = vec3(p, z) / R;
  vec3 I = vec3(0.0, 0.0, -1.0);
  vec3 P1 = vec3(p, z);
  vec3 r1 = refract(I, N, 1.0 / ior);
  vec3 P2 = P1 - 2.0 * dot(P1, r1) * r1;
  vec3 N2 = P2 / R;
  vec3 r2 = refract(r1, -N2, ior);
  if (dot(r2, r2) < 0.25) r2 = reflect(r1, -N2);
  float t = (-ZB - P2.z) / min(r2.z, -0.08);
  vec2 q = P2.xy + r2.xy * t;
  return length(q);
}

void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= uAspect;
  float d = length(p);

  // Backdrop: pure ink + faint thin rings. Zero bloom.
  vec3 col = INK + vec3(0.60, 0.88, 0.84) * ringSignal(d) * 0.24;

  float aa = fwidth(d) * 1.4;
  float mask = 1.0 - smoothstep(R - aa, R + aa, d);
  if (mask > 0.0) {
    float dd = min(d, R - 0.0001);
    vec2 ps = p * (dd / max(d, 0.00001));
    float z = sqrt(R * R - dd * dd);
    vec3 N = vec3(ps, z) / R;

    // Body: darker than the page. Glass full of night.
    vec3 body = INK * 0.55;

    // The backdrop rings seen THROUGH the sphere, with a slight chromatic
    // split (three iors), compressing and inverting toward the rim.
    float sr = ringSignal(refractedRadius(ps, z, 1.446));
    float sg = ringSignal(refractedRadius(ps, z, 1.450));
    float sb = ringSignal(refractedRadius(ps, z, 1.456));
    body += vec3(0.52 * sr, 0.84 * sg, 0.80 * sb) * 0.95;

    // Bright fresnel edge separating the silhouette.
    float fres = pow(1.0 - clamp(z / R, 0.0, 1.0), 6.5);
    body += vec3(0.70, 0.95, 0.90) * fres * 1.15;

    // ONE crisp white specular point from the upper-left key light.
    vec3 L = normalize(vec3(-0.48, 0.62, 0.62));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(clamp(dot(N, H), 0.0, 1.0), 720.0);
    body += vec3(1.0) * spec * 1.6;

    col = mix(col, body, mask);
  }

  col += (dropHash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`;
