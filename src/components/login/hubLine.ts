/**
 * 登录页主视觉：轮毂产线数据采集场景（three.js · 蓝图线框风格）
 * - U 形滚筒输送线 + 支线，轮毂沿线流转
 * - 场景①：轮毂气密性检测 —— 操作员佩戴 VR + 动捕手套，遥操作两台灵巧手机械臂
 * - 场景②：防护堵安装 —— 操作员手持 UMI 设备安装防护堵
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

export type Anchor = 'test' | 'teleop' | 'umi'
export interface HubLineOptions {
  /** 右侧登录区宽度（px），场景居中于剩余区域 */
  reserve: () => number
  onLayout: (pts: Record<Anchor, { x: number; y: number }>) => void
  still?: boolean
}

const BG = 0x10233a
const C = {
  frame: 0x1a3a5d, frameHi: 0x21517d, roller: 0x1a6e77, hub: 0x6f93a8, table: 0x1b4066, arm: 0x295985, skin: 0x203a8a,
  edge: 0x2ed3e6, edgeDim: 0x2b7f99, edgeHub: 0xd8f6ff, roll: 0x3fe0c0, amber: 0xffc15c, ok: 0x45e3a8,
}

/* ---------------- 路径 ---------------- */
type V2 = THREE.Vector2
type Seg = { k: 'l'; a: V2; b: V2 } | { k: 'a'; c: V2; r: number; a0: number; a1: number }
const v2 = (x: number, z: number) => new THREE.Vector2(x, z)
const segLen = (s: Seg) => (s.k === 'l' ? s.a.distanceTo(s.b) : Math.abs(s.a1 - s.a0) * s.r)
function sample(segs: Seg[], s: number): { p: V2; d: V2 } {
  for (const g of segs) {
    const L = segLen(g)
    if (s <= L || g === segs[segs.length - 1]) {
      const t = Math.min(1, Math.max(0, s / L))
      if (g.k === 'l') return { p: g.a.clone().lerp(g.b, t), d: g.b.clone().sub(g.a).normalize() }
      const a = g.a0 + (g.a1 - g.a0) * t, sg = Math.sign(g.a1 - g.a0)
      return { p: v2(g.c.x + g.r * Math.cos(a), g.c.y + g.r * Math.sin(a)), d: v2(-Math.sin(a) * sg, Math.cos(a) * sg) }
    }
    s -= L
  }
  return { p: v2(0, 0), d: v2(1, 0) }
}
const total = (segs: Seg[]) => segs.reduce((n, g) => n + segLen(g), 0)

const R = 1.7, TOP = 0.82, W = 1.0
/** 输送线造型（U 形主线 + 支线）；方向：上料(右上) → 检测 → 回转 → 分流 */
const MAIN: Seg[] = [
  { k: 'l', a: v2(5.6, -R), b: v2(-2.6, -R) },
  { k: 'a', c: v2(-2.6, 0), r: R, a0: Math.PI * 1.5, a1: Math.PI / 2 },
  { k: 'l', a: v2(-2.6, R), b: v2(3.2, R) },
]
const BRANCH: Seg[] = [{ k: 'l', a: v2(0.6, R + W / 2 + 0.05), b: v2(0.6, R + 3.6) }]
/** 轮毂流转路径：合格件在 x=0.6 处转入支线装防护堵后下线；NG 件沿主线直行至返修 */
const BX = 0.6, BEND = R + 3.6, PITCH = 1.25, NH = 16
const PRE = 8.2 + Math.PI * R + (BX + 2.6) + (BEND - R)
const SX = 5.6 - (PRE - NH * PITCH) // 起点微调，使总长恰为节距整数倍，工位停靠对齐
const OKP: Seg[] = [
  { k: 'l', a: v2(SX, -R), b: v2(-2.6, -R) }, MAIN[1],
  { k: 'l', a: v2(-2.6, R), b: v2(BX, R) },
  { k: 'l', a: v2(BX, R), b: v2(BX, BEND) },
]
const NGP: Seg[] = [OKP[0], MAIN[1], { k: 'l', a: v2(-2.6, R), b: v2(3.2, R) }]
const S_DIV = (SX + 2.6) + Math.PI * R + (BX + 2.6)

/* ---------------- 合批 ---------------- */
class Batch {
  fills = new Map<number, THREE.BufferGeometry[]>()
  edges = new Map<string, THREE.BufferGeometry[]>()
  add(g: THREE.BufferGeometry, m: THREE.Matrix4, fill: number, edge: number | null = C.edge, op = 0.55, thr = 32) {
    const f = g.clone(); f.deleteAttribute('uv'); if (!f.index) f.setIndex([...Array(f.attributes.position.count).keys()])
    f.applyMatrix4(m); (this.fills.get(fill) ?? this.fills.set(fill, []).get(fill)!).push(f)
    if (edge !== null) { const k = `${edge}|${op}`; const e = new THREE.EdgesGeometry(g, thr).applyMatrix4(m); (this.edges.get(k) ?? this.edges.set(k, []).get(k)!).push(e) }
  }
  build(): THREE.Group {
    const grp = new THREE.Group()
    for (const [c, gs] of this.fills) grp.add(new THREE.Mesh(mergeGeometries(gs), mat(c)))
    for (const [k, gs] of this.edges) { const [c, op] = k.split('|').map(Number); grp.add(new THREE.LineSegments(mergeGeometries(gs), lineMat(c, op))) }
    return grp
  }
}
const matCache = new Map<number, THREE.Material>()
function mat(c: number) {
  if (!matCache.has(c)) matCache.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.3, emissive: c, emissiveIntensity: 0.15, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
  return matCache.get(c)!
}
const lineCache = new Map<string, THREE.LineBasicMaterial>()
function lineMat(c: number, op: number) {
  const k = `${c}|${op}`
  if (!lineCache.has(k)) lineCache.set(k, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: op }))
  return lineCache.get(k)!
}
const M = (x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(s, s, s))

/** 单个网格并带描边（可动部件用） */
function part(g: THREE.BufferGeometry, fill: number, edge = C.edge, op = 0.6, thr = 32) {
  const m = new THREE.Mesh(g, mat(fill))
  m.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, thr), lineMat(edge, op)))
  return m
}

/* ---------------- 输送线 ---------------- */
function ribbon(pts: THREE.Vector3[], h: number) {
  const pos: number[] = [], idx: number[] = []
  pts.forEach((p, i) => { pos.push(p.x, p.y, p.z, p.x, p.y + h, p.z); if (i) { const a = i * 2 - 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2) } })
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
  return g
}
function conveyor(b: Batch, segs: Seg[], lines: THREE.Group) {
  const L = total(segs)
  const roller = new THREE.CylinderGeometry(0.055, 0.055, W - 0.06, 14)
  for (let s = 0.1; s < L - 0.05; s += 0.19) {
    const { p, d } = sample(segs, s)
    const n = v2(-d.y, d.x)
    b.add(roller, M(p.x, TOP - 0.055, p.y, Math.atan2(-n.y, n.x), 0, Math.PI / 2), C.roller, C.roll, 0.5, 40)
  }
  // 侧挡板（带上下描边）
  for (const side of [-1, 1]) {
    const pts: THREE.Vector3[] = []
    for (let s = 0; s <= L + 1e-6; s += 0.1) { const { p, d } = sample(segs, Math.min(s, L)); pts.push(new THREE.Vector3(p.x - d.y * side * (W / 2 + 0.02), TOP - 0.13, p.y + d.x * side * (W / 2 + 0.02))) }
    b.add(ribbon(pts, 0.19), new THREE.Matrix4(), C.frameHi, null)
    const fp = pts.map((q) => { const o = q.clone(); return o })
    const strip = ribbon(fp.map((q) => { const { p } = { p: q }; return p.clone().setY(TOP - 0.085) }), 0.035)
    const uv: number[] = []; let acc = 0
    fp.forEach((q, i) => { if (i) acc += q.distanceTo(fp[i - 1]); uv.push(acc, 0, acc, 1) })
    strip.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    // 外移 1 cm 避免与挡板 z-fighting
    const pos = strip.attributes.position as THREE.BufferAttribute
    for (let k = 0; k < pos.count; k++) { const i = k >> 1, { d } = sample(segs, Math.min(i * 0.1, L)); pos.setX(k, pos.getX(k) - d.y * side * 0.012); pos.setZ(k, pos.getZ(k) + d.x * side * 0.012) }
    lines.add(new THREE.Mesh(strip, FLOW))
    for (const dy of [0, 0.19]) lines.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map((q) => q.clone().setY(q.y + dy))), lineMat(C.edge, dy ? 0.95 : 0.5)))
  }
  // 支腿 + 横撑
  const leg = new THREE.BoxGeometry(0.07, TOP - 0.13, 0.07)
  const bar = new THREE.BoxGeometry(W, 0.05, 0.05)
  for (let s = 0.25; s < L; s += 1.45) {
    const { p, d } = sample(segs, s), ang = Math.atan2(-d.x, -d.y) // 横撑沿法向
    for (const side of [-1, 1]) b.add(leg, M(p.x - d.y * side * W / 2, (TOP - 0.13) / 2, p.y + d.x * side * W / 2), C.frame, C.edgeDim, 0.7)
    b.add(bar, M(p.x, 0.24, p.y, ang + Math.PI / 2), C.frame, C.edgeDim, 0.6)
  }
}

/* ---------------- 轮毂 ---------------- */
const hubLathe = new THREE.LatheGeometry([[0.27, 0], [0.36, 0.015], [0.36, 0.05], [0.31, 0.07], [0.31, 0.2], [0.36, 0.22], [0.36, 0.26], [0.27, 0.27]].map(([x, y]) => new THREE.Vector2(x, y)), 36)
function hub(): THREE.Group {
  const g = new THREE.Group()
  g.add(part(hubLathe, C.hub, C.edgeHub, 0.85, 40))
  const face = new THREE.CylinderGeometry(0.29, 0.29, 0.02, 36)
  const f = part(face, 0x5c7f94, C.edgeHub, 0.6, 40); f.position.y = 0.2; g.add(f)
  const c = part(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 18), C.hub, C.edgeHub, 0.9, 40); c.position.y = 0.23; g.add(c)
  for (let i = 0; i < 5; i++) {
    const s = part(new THREE.BoxGeometry(0.05, 0.035, 0.2), C.hub, C.edgeHub, 0.8)
    const a = (i / 5) * Math.PI * 2; s.position.set(Math.sin(a) * 0.17, 0.225, Math.cos(a) * 0.17); s.rotation.y = a; g.add(s)
  }
  return g
}

/* ---------------- 机械臂（灵巧手） ---------------- */
interface Arm { root: THREE.Group; yaw: THREE.Group; sh: THREE.Group; el: THREE.Group; wr: THREE.Group; fingers: THREE.Group[]; tip: THREE.Object3D }
function arm(): Arm {
  const root = new THREE.Group()
  const base = part(new THREE.CylinderGeometry(0.15, 0.17, 0.1, 24), C.arm, C.edge, 0.8, 40); base.position.y = 0.05; root.add(base)
  const yaw = new THREE.Group(); yaw.position.y = 0.1; root.add(yaw)
  const col = part(new THREE.CylinderGeometry(0.1, 0.11, 0.24, 20), C.arm, C.edge, 0.7, 40); col.position.y = 0.12; yaw.add(col)
  const sh = new THREE.Group(); sh.position.y = 0.28; yaw.add(sh)
  const j1 = part(new THREE.CylinderGeometry(0.09, 0.09, 0.2, 20), C.frameHi, C.edge, 0.8, 40); j1.rotation.z = Math.PI / 2; sh.add(j1)
  const up = part(new THREE.BoxGeometry(0.1, 0.56, 0.1), C.arm, C.edge, 0.75); up.position.y = 0.28; sh.add(up)
  const el = new THREE.Group(); el.position.y = 0.56; sh.add(el)
  const j2 = part(new THREE.CylinderGeometry(0.075, 0.075, 0.17, 20), C.frameHi, C.edge, 0.8, 40); j2.rotation.z = Math.PI / 2; el.add(j2)
  const fo = part(new THREE.BoxGeometry(0.08, 0.46, 0.08), C.arm, C.edge, 0.75); fo.position.y = 0.23; el.add(fo)
  const wr = new THREE.Group(); wr.position.y = 0.46; el.add(wr)
  const wj = part(new THREE.CylinderGeometry(0.055, 0.055, 0.08, 16), C.frameHi, C.edge, 0.9, 40); wj.position.y = 0.04; wr.add(wj)
  const palm = part(new THREE.BoxGeometry(0.15, 0.15, 0.05), 0x2a5f86, C.edge, 0.9); palm.position.y = 0.155; wr.add(palm)
  const fingers: THREE.Group[] = []
  const seg = new THREE.BoxGeometry(0.028, 0.07, 0.03)
  for (let i = 0; i < 5; i++) {
    const thumb = i === 4
    const f = new THREE.Group()
    if (thumb) { f.position.set(0.085, 0.13, 0.02); f.rotation.z = -0.9 } else f.position.set(-0.054 + i * 0.036, 0.23, 0)
    let parent: THREE.Object3D = f
    for (let k = 0; k < 2; k++) { const s = part(seg, 0x2f6c96, C.edge, 0.9); s.position.y = 0.035; parent.add(s); const n = new THREE.Group(); n.position.y = 0.07; parent.add(n); parent = n }
    wr.add(f); fingers.push(f)
  }
  const tip = new THREE.Object3D(); tip.position.y = 0.26; wr.add(tip)
  return { root, yaw, sh, el, wr, fingers, tip }
}

/* ---------------- 人物（全息材质） ---------------- */
const uTime = { value: 0 }
function holoMat(base: number, rim: number, op = 0.9) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: true,
    uniforms: { uBase: { value: new THREE.Color(base) }, uRim: { value: new THREE.Color(rim) }, uOp: { value: op }, uTime },
    vertexShader: 'varying vec3 vN; varying float vY; void main(){ vec4 w = modelMatrix*vec4(position,1.); vY = w.y; vN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*viewMatrix*w; }',
    fragmentShader: `uniform vec3 uBase; uniform vec3 uRim; uniform float uOp; uniform float uTime; varying vec3 vN; varying float vY;
      void main(){ float f = pow(1.-abs(normalize(vN).z), 2.0);
        float sh = .75 + .25*clamp(normalize(vN).y*.5+.5, 0., 1.);
        gl_FragColor = vec4(mix(uBase*sh, uRim, f*.8), uOp*(.6+.4*f)); }`,
  })
}
/** 导轨流光：沿 uv.x（路径长度）流动 */
function flowMat(color: number, speed = 1.1, period = 2.4) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uC: { value: new THREE.Color(color) }, uTime, uS: { value: speed }, uP: { value: period } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform vec3 uC; uniform float uTime; uniform float uS; uniform float uP; varying vec2 vUv;
      void main(){ float k = fract(vUv.x/uP - uTime*uS/uP); float a = .1 + pow(smoothstep(0.,.85,k)*smoothstep(1.,.85,k), 1.4)*.6; gl_FragColor = vec4(uC*a, 1.); }`,
  })
}
const FLOW = flowMat(0x2ed3e6)
const SKIN = holoMat(0x223a86, 0x7fa8ff)
const SUIT = holoMat(0x2c3d8f, 0x6d8dff)
const GLOW = new THREE.MeshBasicMaterial({ color: 0x9ff7ff })
const AMBER = new THREE.MeshBasicMaterial({ color: C.amber })
interface Person { root: THREE.Group; arms: { sh: THREE.Group; el: THREE.Group; hand: THREE.Group }[]; head: THREE.Group }
function person(): Person {
  const root = new THREE.Group()
  const cap = (r: number, l: number, m: THREE.Material) => new THREE.Mesh(new THREE.CapsuleGeometry(r, l, 8, 18), m)
  for (const sx of [-0.095, 0.095]) {
    const th = cap(0.08, 0.32, SUIT); th.position.set(sx, 0.66, 0); root.add(th)
    const sh = cap(0.062, 0.32, SUIT); sh.position.set(sx, 0.25, 0); root.add(sh)
    const ft = new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.07, 0.24, 2, 0.03), SUIT); ft.position.set(sx, 0.035, 0.04); root.add(ft)
  }
  const torso = new THREE.Mesh(new THREE.LatheGeometry([[0, 0], [0.16, 0], [0.17, 0.08], [0.15, 0.22], [0.19, 0.42], [0.22, 0.52], [0.12, 0.6], [0, 0.6]].map(([x, y]) => v2(x, y)), 28), SUIT)
  torso.position.y = 0.84; torso.scale.z = 0.68; root.add(torso)
  const neck = cap(0.045, 0.06, SKIN); neck.position.y = 1.47; root.add(neck)
  const head = new THREE.Group(); head.position.y = 1.6; root.add(head)
  head.add(new THREE.Mesh(new THREE.SphereGeometry(0.105, 24, 18), SKIN))
  const hm = holoMat(0x9fc8e0, 0xd8eefa, 0.7)
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.125, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2), hm); helmet.position.y = 0.025; head.add(helmet)
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.012, 32), hm); brim.position.set(0, 0.025, 0.015); head.add(brim)
  const arms: Person['arms'] = []
  for (const sx of [-0.23, 0.23]) {
    const sh = new THREE.Group(); sh.position.set(sx, 1.33, 0); root.add(sh)
    const u = cap(0.058, 0.24, SUIT); u.position.y = -0.16; sh.add(u)
    const el = new THREE.Group(); el.position.y = -0.32; sh.add(el)
    const f = cap(0.05, 0.22, SKIN); f.position.y = -0.14; el.add(f)
    const hand = new THREE.Group(); hand.position.y = -0.3; el.add(hand)
    hand.add(new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), SKIN))
    arms.push({ sh, el, hand })
  }
  return { root, arms, head }
}
/** 动捕手套标记点 */
function gloveMarkers(hand: THREE.Group) {
  for (let i = 0; i < 5; i++) { const d = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), GLOW); const a = -0.9 + i * 0.45; d.position.set(Math.sin(a) * 0.065, -0.03 - Math.cos(a) * 0.03, 0.03); hand.add(d) }
}
/** UMI 手持采集夹爪 */
function umiDevice(): { g: THREE.Group; jaws: THREE.Mesh[] } {
  const g = new THREE.Group()
  const handle = part(new THREE.BoxGeometry(0.05, 0.16, 0.06), 0x306294, C.edge, 0.9); handle.position.set(0, 0.0, 0); g.add(handle)
  const body = part(new THREE.BoxGeometry(0.14, 0.07, 0.16), 0x245a80, C.edge, 0.95); body.position.set(0, -0.09, 0.06); g.add(body)
  const cam = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.02, 16), GLOW); cam.rotation.x = Math.PI / 2; cam.position.set(0, -0.06, 0.15); g.add(cam)
  const jaws: THREE.Mesh[] = []
  for (const sx of [-0.045, 0.045]) { const j = part(new THREE.BoxGeometry(0.02, 0.04, 0.13), 0x2f6c96, C.edge, 0.95); j.position.set(sx, -0.11, 0.2); g.add(j); jaws.push(j) }
  return { g, jaws }
}

function dotTex() {
  const c = document.createElement('canvas'); c.width = c.height = 32
  const x = c.getContext('2d')!, g = x.createRadialGradient(16, 16, 0, 16, 16, 16)
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(160,247,255,.9)'); g.addColorStop(1, 'rgba(46,211,230,0)')
  x.fillStyle = g; x.fillRect(0, 0, 32, 32)
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t
}

/* ---------------- 场景 ---------------- */
export function createHubLine(canvas: HTMLCanvasElement, opt: HubLineOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'default' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
  renderer.setClearColor(new THREE.Color(BG).convertSRGBToLinear(), 1) // 经 OutputPass 再做一次 sRGB 编码，这里预先线性化
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0x9fdcff, 0x0d1c30, 0.7))
  const sun = new THREE.DirectionalLight(0xbfeaff, 1.1); sun.position.set(-4, 10, 6); scene.add(sun)
  const fill = new THREE.DirectionalLight(0x2ed3e6, 0.6); fill.position.set(8, 3, -6); scene.add(fill)

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100)
  const target = new THREE.Vector3(1.6, 0.6, 0.6)
  const dir = new THREE.Vector3(0.62, 0.78, 1).normalize()
  cam.position.copy(target).addScaledVector(dir, 30); cam.lookAt(target); cam.updateMatrixWorld()

  /* 平台 + 网格：按场景内容外包 + 四周等宽留边，保证对称 */
  const PAD = 0.7, X0 = -4.8 - PAD, X1 = 8.9 + PAD, Z0 = -R - 2.6 - PAD, Z1 = BEND + 1.2 + PAD
  const PW = X1 - X0, PD = Z1 - Z0, PCX = (X0 + X1) / 2, PCZ = (Z0 + Z1) / 2
  const b = new Batch(), lines = new THREE.Group()
  b.add(new THREE.BoxGeometry(PW, 0.16, PD), M(PCX, -0.08, PCZ), 0x0d1f36, C.edge, 0.5)
  const grid = new THREE.GridHelper(PW, 30, C.edgeDim, C.edgeDim)
  ;(grid.material as THREE.Material).transparent = true; (grid.material as THREE.Material).opacity = 0.14
  grid.scale.z = PD / PW; grid.position.set(PCX, 0.002, PCZ); scene.add(grid)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShaderMaterial({
    uniforms: { uBase: { value: new THREE.Color(BG).convertSRGBToLinear() }, uLine: { value: new THREE.Color(C.edge) }, uC: { value: v2(PCX, PCZ) }, uTime },
    vertexShader: 'varying vec2 vP; void main(){ vec4 w = modelMatrix*vec4(position,1.); vP = w.xz; gl_Position = projectionMatrix*viewMatrix*w; }',
    fragmentShader: `uniform vec3 uBase; uniform vec3 uLine; uniform vec2 uC; uniform float uTime; varying vec2 vP;
      float grid(vec2 p, float s){ vec2 q = p/s; vec2 g = abs(fract(q-.5)-.5)/fwidth(q); return 1.-min(min(g.x,g.y),1.); }
      void main(){ float d = length((vP-uC)*vec2(.75,1.)); float fade = smoothstep(15., 6., d);
        gl_FragColor = vec4(uBase + uLine*(grid(vP,.5)*.02 + grid(vP,2.)*.06 )*fade, 1.); }`,
  }))
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.17; scene.add(floor)
  // 作业区地标线
  const zone = (x0: number, z0: number, x1: number, z1: number, c: number) => {
    const g = new THREE.BufferGeometry().setFromPoints([v3(x0, 0.01, z0), v3(x1, 0.01, z0), v3(x1, 0.01, z1), v3(x0, 0.01, z1), v3(x0, 0.01, z0)])
    const l = new THREE.Line(g, new THREE.LineDashedMaterial({ color: c, dashSize: 0.18, gapSize: 0.12, transparent: true, opacity: 0.8 })); l.computeLineDistances(); scene.add(l)
  }
  const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
  zone(2.4, -R - 2.6, 8.9, -R - 0.65, C.edge)
  zone(-0.6, R + 1.2, 3.6, R + 4.2, C.amber)

  conveyor(b, MAIN, lines)
  // 首尾端板（封口）
  conveyor(b, BRANCH, lines)
  // 返修料箱（NG）
  b.add(new THREE.BoxGeometry(0.7, 0.36, 0.8), M(3.7, 0.18, R), 0x213551, 0xff8a80, 0.55)

  /* 气密检测工位：工作台 + 检测腔 */
  const TX = 4.3, TZ = -R - 1.55
  b.add(new THREE.BoxGeometry(3.0, 0.08, 1.15), M(TX, 0.78, TZ), C.table, C.edge, 0.8)
  for (const [dx, dz] of [[-1.4, -0.5], [1.4, -0.5], [-1.4, 0.5], [1.4, 0.5]]) b.add(new THREE.BoxGeometry(0.07, 0.74, 0.07), M(TX + dx, 0.37, TZ + dz), C.frame, C.edgeDim, 0.7)
  b.add(new THREE.BoxGeometry(2.9, 0.05, 1.05), M(TX, 0.2, TZ), C.frame, C.edgeDim, 0.5)
  b.add(new THREE.CylinderGeometry(0.46, 0.5, 0.08, 36), M(TX, 0.86, TZ + 0.08), 0x224a73, C.edge, 0.9, 40)
  // 控制柜
  b.add(new THREE.BoxGeometry(0.5, 1.3, 0.45), M(TX + 2.0, 0.65, TZ - 0.15), C.table, C.edge, 0.7)
  // 遥操作站：圆形平台
  const OX = 7.4, OZ = -R - 1.45
  b.add(new THREE.CylinderGeometry(0.62, 0.66, 0.06, 40), M(OX, 0.03, OZ), 0x1a446b, C.edge, 0.9, 40)
  // UMI 工位小桌
  b.add(new THREE.BoxGeometry(0.9, 0.06, 0.7), M(2.75, 0.72, R + 3.35), C.table, C.edge, 0.8)
  for (const [dx, dz] of [[-0.4, -0.3], [0.4, -0.3], [-0.4, 0.3], [0.4, 0.3]]) b.add(new THREE.BoxGeometry(0.05, 0.7, 0.05), M(2.75 + dx, 0.35, R + 3.35 + dz), C.frame, C.edgeDim, 0.7)
  b.add(new THREE.BoxGeometry(0.24, 0.16, 0.24), M(2.6, 0.83, R + 3.3, 0.3), 0x275582, C.edge, 0.7) // 防护堵料盒
  // 左侧目检位小桌
  b.add(new THREE.BoxGeometry(0.8, 0.06, 0.8), M(-3.2, 0.72, R + 1.5), C.table, C.edge, 0.7)
  for (const [dx, dz] of [[-0.35, -0.35], [0.35, -0.35], [-0.35, 0.35], [0.35, 0.35]]) b.add(new THREE.BoxGeometry(0.05, 0.7, 0.05), M(-3.2 + dx, 0.35, R + 1.5 + dz), C.frame, C.edgeDim, 0.7)
  // 上料托盘 / 成品托盘
  const LX = 6.3, LZ = -R, FX = BX, FZ = BEND + 0.72
  for (const [x, z] of [[LX, LZ], [FX, FZ]]) {
    b.add(new THREE.BoxGeometry(0.95, 0.04, 0.95), M(x, 0.11, z), 0x204367, C.edgeDim, 0.8)
    for (const dz of [-0.4, 0, 0.4]) b.add(new THREE.BoxGeometry(0.95, 0.08, 0.12), M(x, 0.045, z + dz), C.frame, C.edgeDim, 0.6)
  }
  scene.add(b.build(), lines)

  /* 检测腔内轮毂 + 脉冲环 */
  const testHub = hub(); testHub.position.set(TX, 0.9, TZ + 0.08); scene.add(testHub)
  const rings: THREE.Mesh[] = []
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.43, 48), new THREE.MeshBasicMaterial({ color: C.ok, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }))
    r.rotation.x = -Math.PI / 2; r.position.set(TX, 0.93, TZ + 0.08); scene.add(r); rings.push(r)
  }
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.47, 0.5, 48, 1, true), holoMat(0x133751, 0x7ff3ff, 0.28)); glass.position.set(TX, 1.15, TZ + 0.08); scene.add(glass)
  const ring = (r0: number, r1: number, c: number, op: number) => { const m = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 72), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false })); m.rotation.x = -Math.PI / 2; return m }
  const padRing = ring(0.5, 0.52, C.edge, 0.55); padRing.position.set(OX, 0.065, OZ); scene.add(padRing)
  // 两台灵巧手机械臂
  const arms = [arm(), arm()]
  arms[0].root.position.set(TX - 0.95, 0.82, TZ - 0.25)
  arms[1].root.position.set(TX + 0.95, 0.82, TZ - 0.25)
  for (const a of arms) scene.add(a.root)

  /* 遥操作员：VR + 动捕手套 */
  const op = person(); op.root.position.set(OX, 0.06, OZ); op.root.rotation.y = -Math.PI / 2 - 0.15; scene.add(op.root)
  const vr = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.09, 0.1), holoMat(0x192551, 0x9ff7ff, 1)); vr.position.set(0, 0.0, 0.11); op.head.add(vr)
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.02, 0.005), GLOW); visor.position.set(0, 0.0, 0.163); op.head.add(visor)
  for (const a of op.arms) gloveMarkers(a.hand)

  /* UMI 操作员：停靠在 03 工位的轮毂上安装防护堵 */
  const BZ = BEND - PITCH
  const um = person(); um.root.position.set(BX + 1.05, 0, BZ + 0.15); um.root.rotation.y = -Math.PI / 2 + 0.25; scene.add(um.root)
  const umi = umiDevice(); um.arms[1].hand.add(umi.g); umi.g.rotation.x = Math.PI; umi.g.position.y = -0.02
  /* 上料工人 */
  const wk = person(); wk.root.position.set(LX + 0.85, 0, LZ + 0.15); wk.root.rotation.y = -Math.PI / 2; scene.add(wk.root)

  // 左侧目检位（第一版布局）
  const qc = person(); qc.root.position.set(-3.9, 0, R + 1.0); qc.root.rotation.y = Math.PI * 0.75; scene.add(qc.root)
  qc.arms.forEach((a) => { a.sh.rotation.x = -0.7; a.el.rotation.x = -0.6 })

  /* 轮毂：带工序状态（合格标记 / 防护堵） */
  type FH = { g: THREE.Group; ok: THREE.Object3D; plugs: THREE.Object3D[] }
  const mkHub = (): FH => {
    const g = hub()
    const ok = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.012, 0.05), new THREE.MeshBasicMaterial({ color: C.ok })); ok.position.set(0, 0.272, 0.315); g.add(ok)
    const plugs: THREE.Object3D[] = []
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + Math.PI / 5
      const q = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.05, 12), AMBER); q.position.set(Math.sin(a) * 0.2, 0.25, Math.cos(a) * 0.2); g.add(q); plugs.push(q)
    }
    return { g, ok, plugs }
  }
  const LM = total(OKP), LNG = total(NGP)
  const flow = Array.from({ length: NH / 2 }, () => { const h = mkHub(); scene.add(h.g); return h })
  // 托盘堆垛：上料（毛坯）/ 成品（已检测 + 已装堵）
  for (let k = 0; k < 3; k++) {
    const raw = mkHub(); raw.ok.visible = false; raw.plugs.forEach((q) => (q.visible = false)); raw.g.position.set(LX, 0.13 + k * 0.27, LZ); raw.g.rotation.y = k; scene.add(raw.g)
    if (k < 2) { const fin = mkHub(); fin.g.position.set(FX, 0.13 + k * 0.27, FZ); fin.g.rotation.y = k * 0.7; scene.add(fin.g) }
  }
  const S_TEST = SX - TX + 0.6, S_UMI = LM - PITCH
  const isNG = (i: number) => i === 3 // 每圈一件 NG
  const OKM = new THREE.MeshBasicMaterial({ color: C.ok }), NGM = new THREE.MeshBasicMaterial({ color: 0xff6e6e })

  /* 遥操作数据流：手套 → 机械臂 */
  const PN = 28
  const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(PN * 3), 3))
  const pts = new THREE.Points(pGeo, new THREE.PointsMaterial({ map: dotTex(), color: 0x9ff7ff, size: 5, sizeAttenuation: false, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }))
  scene.add(pts)
  const curves: THREE.QuadraticBezierCurve3[] = []
  const tmp = new THREE.Vector3()

  /* 后期：泛光 */
  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, cam))
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.3, 0.7)
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

  /* 布局与交互视角：正交视锥居中左侧舞台，支持鼠标微视差与拖拽旋转视角 */
  const BOX = new THREE.Box3(new THREE.Vector3(PCX - PW / 2, -0.16, PCZ - PD / 2), new THREE.Vector3(PCX + PW / 2, 1.6, PCZ + PD / 2))
  const anchorsW: Record<Anchor, THREE.Vector3> = {
    test: v3(TX, 1.82, TZ),
    teleop: v3(OX, 1.98, OZ),
    umi: v3(BX + 0.55, 1.72, BEND - PITCH),
  }

  const baseYaw = Math.atan2(0.62, 1)
  const basePitch = Math.asin(0.78 / Math.hypot(0.62, 0.78, 1))
  let hoverYaw = 0, hoverPitch = 0
  let dragYaw = 0, dragPitch = 0
  let curYaw = 0, curPitch = 0
  let zoom = 1, goalZoom = 1
  let dragging = false, lastX = 0, lastY = 0
  let baseFrustumK = 0.015, viewW = 0, viewH = 0, stageSx = 0, stageSy = 0, boxCx = 0, boxCy = 0

  function applyCameraOrientation(yawOff: number, pitchOff: number) {
    const y = baseYaw + yawOff
    const p = Math.max(0.28, Math.min(1.05, basePitch + pitchOff))
    const cp = Math.cos(p)
    cam.position.set(
      target.x + Math.sin(y) * cp * 30,
      target.y + Math.sin(p) * 30,
      target.z + Math.cos(y) * cp * 30
    )
    cam.lookAt(target)
    cam.updateMatrixWorld()
  }

  const anchorKeys: Anchor[] = ['test', 'teleop', 'umi']
  const anchorOut: Record<Anchor, { x: number; y: number }> = {
    test: { x: 0, y: 0 },
    teleop: { x: 0, y: 0 },
    umi: { x: 0, y: 0 },
  }
  function emitAnchors() {
    if (!viewW || !viewH) return
    for (const key of anchorKeys) {
      tmp.copy(anchorsW[key]).project(cam)
      anchorOut[key].x = ((tmp.x + 1) / 2) * viewW
      anchorOut[key].y = ((1 - tmp.y) / 2) * viewH
    }
    opt.onLayout(anchorOut)
  }

  function updateFrustum() {
    if (!viewW || !viewH) return
    const k = baseFrustumK / zoom
    cam.left = boxCx - stageSx * k
    cam.right = boxCx + (viewW - stageSx) * k
    cam.top = boxCy + stageSy * k
    cam.bottom = boxCy - (viewH - stageSy) * k
    cam.updateProjectionMatrix()
  }

  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    viewW = w; viewH = h
    renderer.setSize(w, h, false); composer.setSize(w, h)
    applyCameraOrientation(curYaw, curPitch)
    const res = opt.reserve(), aw = Math.max(320, w - res), ah = h - 76
    const fw = aw * (res ? 1.02 : 1.04), fh = ah * 0.96
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let i = 0; i < 8; i++) {
      tmp.set(i & 1 ? BOX.max.x : BOX.min.x, i & 2 ? BOX.max.y : BOX.min.y, i & 4 ? BOX.max.z : BOX.min.z).applyMatrix4(cam.matrixWorldInverse)
      x0 = Math.min(x0, tmp.x); x1 = Math.max(x1, tmp.x); y0 = Math.min(y0, tmp.y); y1 = Math.max(y1, tmp.y)
    }
    baseFrustumK = Math.max((x1 - x0) / fw, (y1 - y0) / fh)
    boxCx = (x0 + x1) / 2
    boxCy = (y0 + y1) / 2
    stageSx = aw * 0.5
    stageSy = 38 + ah / 2
    updateFrustum()
    emitAnchors()
  }

  const isInLoginCard = (t: EventTarget | null) => t instanceof Element && !!t.closest('.lg-card')
  const onPointerMove = (e: PointerEvent) => {
    if (!viewW || !viewH) return
    if (dragging) {
      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      lastX = e.clientX; lastY = e.clientY
      dragYaw = Math.max(-0.55, Math.min(0.55, dragYaw - dx * 0.0035))
      dragPitch = Math.max(-0.16, Math.min(0.18, dragPitch + dy * 0.0025))
      return
    }
    if (isInLoginCard(e.target)) return
    const nx = (e.clientX / viewW) * 2 - 1
    const ny = (e.clientY / viewH) * 2 - 1
    hoverYaw = -nx * 0.06
    hoverPitch = ny * 0.032
  }
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || isInLoginCard(e.target)) return
    dragging = true
    lastX = e.clientX; lastY = e.clientY
  }
  const onPointerUp = () => { dragging = false }
  const onWheel = (e: WheelEvent) => {
    if (isInLoginCard(e.target)) return
    goalZoom = Math.max(0.88, Math.min(1.22, goalZoom - e.deltaY * 0.0004))
  }
  const onDblClick = (e: MouseEvent) => {
    if (isInLoginCard(e.target)) return
    dragYaw = 0; dragPitch = 0; goalZoom = 1
  }
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('wheel', onWheel, { passive: true })
  window.addEventListener('dblclick', onDblClick)

  /* 动画 */
  const ease = (x: number) => x * x * (3 - 2 * x)
  const P = 3.4, MV = 1.4 // 节拍：移动 1.4s，停靠作业 2s
  function update(t: number) {
    uTime.value = t
    // 平滑阻尼跟随鼠标微视差与拖拽角度
    const goalYaw = hoverYaw + dragYaw
    const goalPitch = hoverPitch + dragPitch
    const dYaw = goalYaw - curYaw
    const dPitch = goalPitch - curPitch
    const dZoom = goalZoom - zoom
    if (Math.abs(dYaw) > 0.0002 || Math.abs(dPitch) > 0.0002 || Math.abs(dZoom) > 0.0003) {
      curYaw += dYaw * 0.08
      curPitch += dPitch * 0.08
      zoom += dZoom * 0.1
      applyCameraOrientation(curYaw, curPitch)
      updateFrustum()
      emitAnchors()
    }
    // 节拍式输送：所有轮毂同步前进一个节距后停靠
    const cyc = Math.floor(t / P), f = t - cyc * P
    const off = (cyc + ease(Math.min(1, f / MV))) * PITCH
    const dw = f < MV ? -1 : (f - MV) / (P - MV) // 停靠作业进度
    flow.forEach((h, i) => {
      const s = (i * 2 * PITCH + off) % LM, ng = isNG(i) && s > S_DIV // 隔位放置，保持第一版的稀疏节奏
      const { p } = sample(ng ? NGP : OKP, s)
      let sc = ng ? Math.min(1, Math.max(0, (LNG - 0.2 - s) / 0.4)) : Math.min(1, (LM - s) / 0.5) // 末端下线 / 落入返修箱
      if (s < 0.05) sc = dw < 0 ? 0 : ease(Math.min(1, dw * 3)) // 上料
      h.g.position.set(p.x, TOP, p.y); h.g.scale.setScalar(Math.max(0.001, sc)); h.g.rotation.y = i * 1.3
      h.ok.visible = s > S_TEST; (h.ok as THREE.Mesh).material = isNG(i) ? NGM : OKM
      const atUmi = Math.abs(s - S_UMI) < 0.02 && dw >= 0
      const np = ng ? 0 : s > S_UMI + 0.02 ? 5 : atUmi ? Math.min(5, Math.floor(dw * 6)) : 0
      h.plugs.forEach((q, k) => (q.visible = k < np))
    })
    // 遥操作：人手与机械臂同相
    const ph = t * 1.25
    arms.forEach((a, i) => {
      const q = ph + i * 0.9, side = i ? -1 : 1
      a.yaw.rotation.y = side * (Math.PI / 2 - 0.32) + Math.sin(q * 0.5) * 0.1
      a.sh.rotation.x = 0.62 + Math.sin(q) * 0.1
      a.el.rotation.x = 1.15 + Math.sin(q * 0.8 + 1) * 0.14
      a.wr.rotation.x = 0.95 + Math.sin(q * 1.3) * 0.15
      a.fingers.forEach((f, k) => { const c = 0.35 + Math.sin(q * 1.6 + k * 0.4) * 0.3; f.rotation.x = c; (f.children[1] as THREE.Object3D).rotation.x = c * 0.8 })
      const o = op.arms[i]
      o.sh.rotation.x = -1.05 - Math.sin(q) * 0.12; o.sh.rotation.z = (i ? -1 : 1) * 0.12
      o.el.rotation.x = -0.55 - Math.sin(q * 0.8 + 1) * 0.15
    })
    op.head.rotation.y = Math.sin(t * 0.6) * 0.12
    // 气密检测脉冲
    rings.forEach((r, i) => { const k = ((t * 0.4 + i / 3) % 1); r.scale.setScalar(1 + k * 0.6); (r.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.4 })
    // UMI：停靠时逐个按压安装，移动时收回
    const press = dw >= 0 ? Math.abs(Math.sin(dw * Math.PI * 5)) : 0
    const ua = um.arms[1]
    ua.sh.rotation.x = -1.05 - press * 0.18; ua.el.rotation.x = -0.4 + press * 0.15; ua.sh.rotation.z = 0.15
    um.arms[0].sh.rotation.x = -0.5; um.arms[0].el.rotation.x = -0.9
    umi.jaws.forEach((j, i) => { j.position.x = (i ? 1 : -1) * (0.03 + press * 0.025) })
    // 上料工人：停靠时搬运
    const lift = dw >= 0 ? Math.sin(Math.min(1, dw * 1.5) * Math.PI) : 0
    wk.arms.forEach((a) => { a.sh.rotation.x = -0.5 - lift * 0.5; a.el.rotation.x = -0.7 + lift * 0.2 })
    // 数据流
    scene.updateMatrixWorld()
    if (!curves.length) {
      for (let i = 0; i < 2; i++) {
        const a = op.arms[i].hand.getWorldPosition(new THREE.Vector3()), z = arms[i].tip.getWorldPosition(new THREE.Vector3())
        curves.push(new THREE.QuadraticBezierCurve3(a, a.clone().lerp(z, 0.5).setY(Math.max(a.y, z.y) + 0.9), z))
      }
    }
    const arr = pGeo.attributes.position.array as Float32Array
    for (let i = 0; i < PN; i++) {
      const c = curves[i % 2], k = (t * 0.4 + Math.floor(i / 2) / (PN / 2)) % 1
      c.getPoint(k, tmp); arr[i * 3] = tmp.x; arr[i * 3 + 1] = tmp.y; arr[i * 3 + 2] = tmp.z
    }
    pGeo.attributes.position.needsUpdate = true
  }

  let raf = 0, t0 = performance.now(), visible = true
  const loop = () => { raf = requestAnimationFrame(loop); if (!visible) return; update((performance.now() - t0) / 1000); composer.render() }
  const ro = new ResizeObserver(() => { layout(); if (opt.still) { update(3.2); composer.render() } })
  ro.observe(canvas)
  const onVis = () => { visible = !document.hidden }
  document.addEventListener('visibilitychange', onVis)
  layout()
  if (opt.still) { update(3.2); composer.render() } else loop()

  return {
    relayout: layout,
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('dblclick', onDblClick)
      scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.() })
      composer.dispose(); renderer.dispose()
    },
  }
}
