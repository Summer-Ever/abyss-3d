# ABYSS · 深海计划

一个可实时探索的 WebGL 3D 交互作品：位于海底 3000 米的未来主义科研基地。
场景完全由代码程序化生成，不依赖任何外部 3D 模型、贴图或视频。

> **当前状态**：3D 引擎与场景已完成并通过验证；**UI 层尚未实现**（`src/App.tsx` 仍是占位，只挂载画布）。
> 加载屏、导航、Hero 标题、深度/遥测 HUD、3D 锚点标签、科研站监控、生物图鉴、科考任务、水母信息面板、
> 设置面板等界面还没写。引擎侧的接口（`onFrame`、`registerAnchor`、store actions）已经就绪，UI 是纯增量工作。

## 效果预览

截图来自本地无头浏览器的软件渲染（SwiftShader），与真实显卡存在细微差异；UI 层尚未实现，因此截图中没有界面元素。

![全景：科研站穹顶、水母群与上方光柱](docs/screenshots/hero.jpg)

*全景 · 科研站穹顶、水母群与上方光柱*

![近距：穹顶内部结构与舱段](docs/screenshots/station.jpg)

*近距 · 穹顶内部结构、环形甲板与舱段*

![水母花园与基地全景](docs/screenshots/codex.jpg)

*生物图鉴视角 · 水母花园与基地全景*

![潜航器探照灯扫过海床](docs/screenshots/missions.jpg)

*科考任务视角 · 潜航器探照灯扫过海床与热泉*

![深海夜间预设](docs/screenshots/night.jpg)

*深海夜间光照预设*

## 快速开始

```bash
npm install
npm run dev        # 开发服务器，默认 http://localhost:5173
npm run build      # 类型检查 + 生产构建，输出到 dist/
npm run preview    # 预览生产构建
npm run typecheck  # 仅类型检查
```

需要 Node 20+ 与支持 WebGL2 的浏览器。

## 技术栈

- React 19 + TypeScript（strict）+ Vite 8
- Three.js r187（原生命令式引擎，React 不参与逐帧渲染）
- GSAP 3（摄像机飞行、预设过渡）
- Zustand 5（UI 状态；store 的 actions 直接调用引擎方法）

## 目录结构

```
index.html
src/
  main.tsx                 入口
  App.tsx                  挂载引擎（UI 层待实现）
  data/species.ts          水母 / 鱼群图鉴数据
  store/useAbyss.ts        Zustand 状态 + 命令式 actions
  styles/global.css        全局样式（UI 样式待补）
  engine/
    AbyssEngine.ts         引擎主体：初始化、帧循环、拾取、任务、锚点投影
    core/
      CameraRig.ts         轨道摄像机、阻尼、飞行、巡航路径、指针/滚轮/双指输入
      Environment.ts       昼夜光照预设、雾、程序化环境贴图
      PostFX.ts            后处理：Bloom + 自定义终合成（高度雾、折射抖动、色差、暗角、ACES、颗粒）
      Batch.ts             按材质合并几何体，控制 draw call
      shared.ts            共享 uniform、GLSL 片段、资源释放器
      noise.ts             噪声函数
    world/
      Terrain.ts           海床、山脉、岩石、荧光矿脉
      Station.ts           玻璃穹顶科研站（测地线骨架、核心塔、环形甲板、舱室、通道、钻探架、通信阵列）
      Jellyfish.ts         水母（钟体 / 触手 / 光晕，GPU 实例化，状态存于浮点纹理）
      FishSchools.ts       鱼群（Boids 群体运动，InstancedMesh）
      Particles.ts         悬浮颗粒、气泡、热泉烟柱（GPU 环绕相机的粒子场）
      Beams.ts             上方光柱与探照灯光锥
      BlinkLights.ts       闪烁信标灯
      Submersible.ts       潜航器
      Manta.ts             蝠鲼
      Vents.ts             热泉与微生物席
      Reticle.ts           悬停准星
docs/screenshots/         README 预览图
tools/                    本地验证脚本（无头浏览器），未纳入版本库
shots/                    本地验证截图（原图），未纳入版本库
```

## 已实现的内容（引擎侧）

**场景**：玻璃穹顶与金属骨架、可见的基地内部结构（核心塔、环形甲板、舱室、水培舱）、
海底山脉与岩石、发光水母、鱼群、浮游生物与悬浮颗粒、多层海水雾效、上方穿透光柱与探照灯。

**动画**：水母独立游动并带收缩脉冲与触手摆动；鱼群 Boids 群体运动；粒子随水流漂移；
灯光呼吸与闪烁；摄像机带阻尼的轨道运动、电影感飞行过渡、闭合 Catmull-Rom 自动巡航路径。

**交互（引擎已支持，UI 入口未接）**：鼠标拖动 360° 观察、滚轮缩放、双指捏合；
点击水母 / 科研站 / 舱段 / 潜航器 / 鱼群进行拾取；自由探索与自动巡航模式；
白天 / 深海夜间光照预设；粒子数量与渲染质量档位；ESC 返回初始视角。

**性能**：按材质合并几何体 + `InstancedMesh` + 属性实例化，high 档实测约 63 个 draw call、约 48.8 万三角面；
四档质量（low / medium / high / ultra）、动态分辨率与自动降档、DPR 上限、移动端检测。

## 调试参数

在 URL 后追加查询参数：

| 参数 | 作用 |
| --- | --- |
| `?q=low\|medium\|high\|ultra` | 强制质量档位 |
| `?noadapt` | 关闭动态分辨率与自动降档 |
| `?skipintro` | 跳过开场摄像机推进 |
| `?dt=<秒>` | 限制单帧最大时间步长（软件渲染下用于加速模拟） |

开发模式下会挂载 `window.__abyss`（引擎实例）、`window.__abyssStore`、`window.__gsap` 便于调试。

## 验证记录

- 本地使用无头 Chromium（SwiftShader 软件渲染）验证：WebGL2 上下文正常创建，28 个着色器程序编译通过，
  控制台无报错；`hero` / `station` / `codex` / `missions` 四个页面视角与夜间预设均已截图检查。
- 曾在真实显卡上出现「拖动视角时黑屏 / 半屏黑」。根因是着色器中 `pow()` 负底数、零向量 `normalize()`、
  `atan(0, 0)` 等在真实 GPU 上产生 NaN，单个 NaN 像素被 Bloom 的多级模糊扩散成黑块。
  已从两方面修复：所有自定义着色器改用 `spow` / `snorm` 等安全写法（`src/engine/core/shared.ts` 的 `GLSL_SAFE`），
  并在 Bloom 高通输入与终合成输出做非有限值清洗（`src/engine/core/PostFX.ts`）。
  注入 NaN 的负向测试确认：未清洗时一个小 NaN 源会使整帧平均亮度从 59.3 降到 26.6，清洗后仅影响源区域。
- 软件渲染无法复现真实 GPU 的 NaN 行为，因此真实显卡上的修复效果由用户实测确认。
- 交互（拖动 / 滚轮 / 点击拾取 / ESC / 巡航 / 任务流程）、移动端布局与生产构建产物尚未做系统验证。

## 待完成

1. UI 层（见顶部「当前状态」），以及 UI 与 3D 场景的融合方式。
2. 视觉调校：整体色调偏青偏亮、远山未进入画面、夜间与白天预设差异不足。
3. 交互与移动端验证、细节打磨（穿模、摄像机冲突、布局）。
4. 可选：环境音频、字体打包、代码分割（当前主包 981 kB，gzip 后 277 kB）。
