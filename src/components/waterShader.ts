import * as THREE from "three";

const waterVertexShader = /* glsl */ `
attribute vec4 aWaterColor;
attribute vec3 aWaterMeta;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vMeta;

void main() {
  vColor = aWaterColor;
  vMeta = aWaterMeta;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const waterFragmentShader = /* glsl */ `
uniform float uTime;
uniform float uRainIntensity;
uniform float uStyleMode;
uniform float uLightning;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vMeta;

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// 双层动态 Voronoi Ridge 浅水阳光焦散 (Procedural Caustics)
float causticPattern(vec2 uv, float t) {
  vec2 p1 = uv * 1.48 + vec2(t * 0.34, -t * 0.27);
  vec2 p2 = uv * 1.92 - vec2(t * 0.28, t * 0.39);
  float n1 = abs(valueNoise(p1) - 0.5) * 2.0;
  float n2 = abs(valueNoise(p2) - 0.5) * 2.0;
  float ridgeA = 1.0 - min(n1, n2);
  float ridgeB = 1.0 - max(n1, n2) * 0.85;
  return pow(clamp(ridgeA, 0.0, 1.0), 4.0) + pow(clamp(ridgeB, 0.0, 1.0), 6.0) * 0.45;
}

vec2 rainRippleLayer(vec2 worldXZ, float scale, float t, float seedOffset) {
  vec2 uv = worldXZ * scale;
  vec2 cell = floor(uv);
  vec2 local = fract(uv);
  vec2 rnd = hash22(cell + seedOffset);
  float phase = fract(t * (0.88 + rnd.x * 0.44) + rnd.y * 6.2831);
  vec2 center = 0.2 + 0.6 * rnd;
  vec2 delta = local - center;
  float dist = length(delta) + 0.0001;
  float ringRadius = phase * 0.48;
  float envelope = exp(-abs(dist - ringRadius) * 24.0) * (1.0 - phase) * smoothstep(0.0, 0.08, phase);
  float wave = sin((dist - ringRadius) * 38.0);
  return (delta / dist) * (wave * envelope);
}

vec3 beerLambertFloodColor(float depth) {
  vec3 cShallow = vec3(0.10, 0.65, 0.93); // 清澈浅表径流 #1AA6EC
  vec3 cMedium  = vec3(0.04, 0.35, 0.75); // 中深积水钴蓝 #0A58BE
  vec3 cWarn    = vec3(0.85, 0.47, 0.02); // 0.35m+ 橙红警戒 #D97706
  vec3 cDanger  = vec3(0.78, 0.14, 0.10); // 0.60m+ 危险朱红 #C8231A
  if (depth < 0.26) return mix(cShallow, cMedium, smoothstep(0.02, 0.26, depth));
  if (depth < 0.44) return mix(cMedium, cWarn, smoothstep(0.26, 0.44, depth));
  return mix(cWarn, cDanger, smoothstep(0.44, 0.72, depth));
}

vec3 hydroThermalColor(float depth) {
  vec3 c0 = vec3(0.10, 0.68, 0.96);
  vec3 c1 = vec3(0.04, 0.38, 0.90);
  vec3 c2 = vec3(0.96, 0.56, 0.06);
  vec3 c3 = vec3(0.88, 0.14, 0.14);
  if (depth < 0.18) return mix(c0, c1, smoothstep(0.02, 0.18, depth));
  if (depth < 0.38) return mix(c1, c2, smoothstep(0.18, 0.38, depth));
  return mix(c2, c3, smoothstep(0.38, 0.72, depth));
}

void main() {
  float depth = vMeta.x;
  if (vColor.a < 0.10 || depth < 0.014 || abs(vNormal.y) < 0.16) discard;

  vec2 vel = clamp(vMeta.yz, -4.0, 4.0);
  float speed = length(vel);
  vec2 flowOffset = vel * uTime * 0.58;
  vec2 p = vWorldPos.xz - flowOffset;

  float p1 = p.x * 1.62 + p.y * 1.15 + uTime * 1.85;
  float p2 = p.x * -1.34 + p.y * 1.72 - uTime * 1.50;
  float p3 = vWorldPos.x * 2.95 + vWorldPos.z * 2.40 + uTime * 2.40;
  float p4 = p.x * 4.10 - p.y * 3.25 - uTime * 2.80;

  float dHx = cos(p1) * 1.62 * 0.09 + cos(p2) * -1.34 * 0.07 + cos(p3) * 2.95 * 0.038 + cos(p4) * 4.10 * 0.024;
  float dHz = cos(p1) * 1.15 * 0.09 + cos(p2) * 1.72 * 0.07 + cos(p3) * 2.40 * 0.038 + cos(p4) * -3.25 * 0.024;

  float rippleStrength = (0.20 + min(0.34, speed * 0.22)) * smoothstep(0.014, 0.075, depth);
  vec2 gradXZ = vec2(dHx, dHz) * rippleStrength;

  if (uRainIntensity > 0.02) {
    vec2 dropA = rainRippleLayer(vWorldPos.xz, 0.78, uTime, 11.7);
    vec2 dropB = rainRippleLayer(vWorldPos.xz + vec2(0.47, 0.31), 1.08, uTime * 1.16, 37.3);
    gradXZ += (dropA + dropB * 0.85) * (0.36 * uRainIntensity) * smoothstep(0.015, 0.06, depth);
  }

  vec3 N = normalize(vNormal + vec3(-gradXZ.x, 0.0, -gradXZ.y));
  if (!gl_FrontFacing) N = -N;

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  float diffuse = 0.66 + 0.34 * max(dot(N, L), 0.0);

  vec3 basePalette = beerLambertFloodColor(depth);
  if (uStyleMode > 1.5) {
    basePalette = hydroThermalColor(depth);
  } else if (uStyleMode > 0.5) {
    // 瑞士白模模式：高纯净度普鲁士钴蓝水体，与暖白石膏建筑形成极致对比
    vec3 clayShallow = vec3(0.14, 0.62, 0.96);
    vec3 clayDeep = vec3(0.03, 0.28, 0.72);
    vec3 clayDanger = vec3(0.86, 0.18, 0.14);
    basePalette = mix(clayShallow, clayDeep, smoothstep(0.03, 0.44, depth));
    basePalette = mix(basePalette, clayDanger, smoothstep(0.42, 0.76, depth) * 0.82);
  }

  // Beer-Lambert 体积吸收与浅水透亮感
  float absorption = 1.0 - exp(-depth * 2.65);
  vec3 shallowTint = mix(basePalette, vec3(0.42, 0.84, 0.98), 0.24 * (1.0 - absorption));
  vec3 deepWater = basePalette * 0.66;
  vec3 waterBody = mix(shallowTint, deepWater, clamp(absorption * 0.72, 0.0, 1.0));

  // 浅水区双层阳光折射焦散
  float caustics = causticPattern(p * 0.88, uTime) * (1.0 - smoothstep(0.05, 0.60, depth)) * (1.0 - uRainIntensity * 0.35);
  waterBody += vec3(0.36, 0.62, 0.86) * caustics * 0.42;

  vec3 baseLit = waterBody * diffuse;

  // Schlick Fresnel 天空镜面反射
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = 0.025 + 0.975 * pow(1.0 - ndotv, 4.5);
  vec3 reflectDir = reflect(-V, N);
  vec3 skyReflect = mix(uSkyHorizon, uSkyZenith, smoothstep(-0.04, 0.72, reflectDir.y));
  skyReflect += vec3(0.80, 0.90, 1.0) * uLightning * 0.55;
  float reflectMix = uStyleMode > 1.5 ? 0.24 : clamp(fresnel * 0.62, 0.06, 0.66);
  vec3 lit = mix(baseLit, skyReflect, reflectMix);

  // 太阳与雷电高光双瓣闪烁
  float specTight = pow(max(dot(N, H), 0.0), 210.0) * 1.95;
  float specBroad = pow(max(dot(N, H), 0.0), 32.0) * 0.28;
  lit += (uSunColor + vec3(uLightning * 0.85)) * (specTight + specBroad) * smoothstep(0.014, 0.075, depth);

  // 迎水岸线梯度白沫 + 流速平流拉丝白浪纹
  float depthGrad = clamp(length(vec2(dFdx(depth), dFdy(depth))) * 14.0, 0.0, 1.0);
  float shore = smoothstep(0.014, 0.032, depth) * (1.0 - smoothstep(0.035, 0.088, depth));
  vec2 flowDir = speed > 0.02 ? vel / speed : vec2(1.0, 0.0);
  vec2 flowUV = vec2(dot(vWorldPos.xz, flowDir) * 0.65 - uTime * (1.3 + speed * 1.7), dot(vWorldPos.xz, vec2(-flowDir.y, flowDir.x)) * 2.6);
  float streakNoise = valueNoise(flowUV) * valueNoise(flowUV * 2.1 + 3.7);
  float rapidFoam = smoothstep(0.20, 1.05, speed) * smoothstep(0.20, 0.54, streakNoise);
  float rainSplashFoam = uRainIntensity * 0.16 * causticPattern(vWorldPos.xz * 2.4, uTime * 2.2);
  float foam = clamp(shore * 0.36 + depthGrad * 0.28 + rapidFoam * 0.54 + rainSplashFoam, 0.0, 0.74);
  lit = mix(lit, vec3(0.97, 0.99, 1.0), foam);

  // 精密测绘警戒等深线 (0.15m 老人涉水阈值 / 0.35m 橙色警戒 / 0.60m 红色危险)
  float elderlyLine = exp(-abs(depth - 0.15) * 120.0) * smoothstep(0.11, 0.15, depth);
  float warnLine = exp(-abs(depth - 0.35) * 95.0) * smoothstep(0.25, 0.35, depth);
  float dangerLine = exp(-abs(depth - 0.60) * 90.0) * smoothstep(0.45, 0.60, depth);
  lit = mix(lit, vec3(0.55, 0.90, 1.0), elderlyLine * 0.36);
  lit = mix(lit, vec3(1.0, 0.72, 0.18), warnLine * 0.56);
  lit = mix(lit, vec3(1.0, 0.30, 0.24), dangerLine * 0.70);

  if (uStyleMode > 1.5) {
    float iso = exp(-abs(fract(depth / 0.15) - 0.5) * 24.0);
    lit = mix(lit, vec3(1.0), iso * 0.28);
  }

  // 提升浅水透明度下限，保证在深灰沥青上积水一眼醒目
  float alpha = clamp(max(vColor.a, 0.72 * smoothstep(0.014, 0.055, depth)) + fresnel * 0.14 + foam * 0.22, 0.0, 0.96);
  if (uStyleMode > 1.5) alpha = clamp(alpha + 0.14, 0.0, 0.95);

  gl_FragColor = vec4(lit, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createPhysicalWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uRainIntensity: { value: 0.25 },
      uStyleMode: { value: 0 },
      uLightning: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-56, 44, 48).normalize() },
      uSunColor: { value: new THREE.Color("#FFF4DE") },
      uSkyZenith: { value: new THREE.Color("#4B86C8") },
      uSkyHorizon: { value: new THREE.Color("#DCE8F4") },
    },
    vertexShader: waterVertexShader,
    fragmentShader: waterFragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
