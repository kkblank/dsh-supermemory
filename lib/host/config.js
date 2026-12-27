/**
 * dsh-supermemory 配置 schema 与解析。
 *
 * 本文件是全插件**唯一**允许 `import '@deepseek-ai/schemastery'` 的位置（见契约 §0.1）。
 * 其它模块只从本文件导入 `Config` / `resolveConfig` / `resolvePresetsRoot`。
 *
 * v2：记忆隔离单位改为「人设」，配置字段 `presetsRoot` 改名 `personasRoot`
 * （默认空 → `$DSH_HOME/supermemory/personas`）；`presetsRoot` 作为废弃别名仍接受。
 *
 * v4：新增整编模式（consolidate）的 6 个配置项（契约 §V4.0.4）。它们只从配置文件读，
 * 面板与 `settings.json` 都不提供——既有的 `enabled` / `digestProvider` / `digestModel`
 * 是面板可写的用户设置，两套键互不影响。
 *
 * @module dsh-supermemory/host/config
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

import z from '@deepseek-ai/schemastery'

/**
 * 契约 §2 / §V2.2 的字段表。全部 `.volatile()`，以便设置页热更新时读到最新值。
 * 注意：schemastery 不允许 volatile 字段嵌套在 volatile 字段内；本 schema 是扁平结构。
 *
 * `presetsRoot` 仅为兼容 v1 配置保留；新配置请用 `personasRoot`。
 */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  personasRoot: z.string().default('').volatile(),
  /** @deprecated v2 起改用 `personasRoot`；仍接受。 */
  presetsRoot: z.string().default('').volatile(),
  projectDirName: z.string().default('.dsh/memory').volatile(),
  projectFileName: z.string().default('project-memory.md').volatile(),
  systemPromptMaxBytes: z.number().default(12000).volatile(),
  /**
   * 全局长期记忆（global）的字节预算。v17 起 global 走 systemPrompt.section 注入。
   * 只用于超限告警观测：超出时 warn 一次，但**永不截断**（不变量二）。
   */
  systemPromptGlobalMaxBytes: z.number().default(6000).volatile(),
  injectMaxBytes: z.number().default(32000).volatile(),
  autoDigest: z.boolean().default(true).volatile(),
  digestEveryTurns: z.number().default(5).volatile(),
  digestPressureRatio: z.number().default(0.75).volatile(),
  digestMaxInputBytes: z.number().default(120000).volatile(),
  digestMaxOutputTokens: z.number().default(3000).volatile(),
  digestProvider: z.string().default('').volatile(),
  digestModel: z.string().default('').volatile(),
  /**
   * 子智能体是否注入记忆快照。默认 **false**：子智能体只做一件小事，
   * 不必每轮都背着主人格与长期记忆（与压缩补偿同属「注入范围最小化」策略）。
   * 需要子智能体带记忆时显式配 true。
   */
  injectIntoSubagents: z.boolean().default(false).volatile(),
  /**
   * 上下文压缩后的快照自愈与补偿重写。默认 true。
   * 详见 `lib/host/inject.js` 的压缩补偿说明；置 false 退回「仅内容变化才重写」。
   */
  compactionRecall: z.boolean().default(true).volatile(),
  // ——— 整理器整编模式（契约 §V4.0.4）———
  // 这 6 项刻意**不进 settings.json / 面板**：整编会重写整份 project 记忆，
  // 阈值属于运维旋钮而非用户偏好，只从 cordis.patch.yml 读。
  /** 整编模式总开关。 */
  digestConsolidate: z.boolean().default(true).volatile(),
  /** 触发整编的条目数阈值。 */
  digestConsolidateMinEntries: z.number().default(20).volatile(),
  /** 触发整编的体积阈值（字节）。 */
  digestConsolidateMinBytes: z.number().default(12288).volatile(),
  /** 两次整编的最小间隔（毫秒，默认 6 小时）。 */
  digestConsolidateCooldownMs: z.number().default(21600000).volatile(),
  /**
   * 整编调用的输出 token 上限（整篇重写比追加吃输出）。
   *
   * 默认值按「本地推理模型必须按 reasoning tokens 计」推出来，别按正文长度估：
   * 实测两键整编正文 ≈1683 字节（约 400~600 token），而 reasoning 就要 ≈5942 token，
   * 合计 ≈6.4k——**三键之前 6000 就已经被吃穿**，症状正是 pitfalls §5 记的
   * 「正文写完了却因 `finish_reason=length` 拒绝落盘」。三键的主题表最坏约 24 条
   * ×72 字 ≈ 1.2~1.7k token，合计 ≈8.2k，故取 12000 留约 1.45× 余量。
   */
  digestConsolidateMaxOutputTokens: z.number().default(12000).volatile(),
  /** 落盘前快照保留份数。 */
  digestSnapshotKeep: z.number().default(3).volatile(),
  // ——— 整编分批降精（契约 §V11.0.3）———
  // 同性质：运维旋钮，只从 cordis.patch.yml 读，不进 settings.json / 面板。
  //
  // 为什么需要分档：整编一次要重述整份 project 记忆，思考量与**待重述规模成正比**。
  // 实测 32 条 / 12KB 时 reasoning 已吃掉约 49k tokens，把 16000（当时值）吃穿、
  // 正文零产出；靠调大输出预算只是把悬崖往后推。分批把单轮规模钉进安全区。
  /** 分批降精总开关；false 退回 v11 之前「每次都整份重写」的行为（回滚通道）。 */
  digestTieredConsolidate: z.boolean().default(true).volatile(),
  /**
   * 进入分批的条目数阈值。
   *
   * 取 30 是有依据的：整编触发阈值是 20 条，而实测踩坑的起点是 32 条——20~29 条
   * 整份重写仍然安全，30 条起改分批，把单次规模压在已验证的安全区内。
   */
  digestTier2MinEntries: z.number().default(30).volatile(),
  /** 提高到更大的批的条目数阈值；必须严格大于 `digestTier2MinEntries`。 */
  digestTier3MinEntries: z.number().default(60).volatile(),
  /** 每批最多处理多少个主题（T2 档）。 */
  digestTier2BatchTopics: z.number().default(5).volatile(),
  /** 每批最多处理多少个主题（T3 档）。 */
  digestTier3BatchTopics: z.number().default(8).volatile(),
  // ——— 分层记忆（契约 §V8.5）———
  // 与整编阈值同性质：属于运维旋钮而非用户偏好，只从 cordis.patch.yml 读，
  // 不进 settings.json / 面板。
  /** 分层注入总开关；false 逐字退回 v7 的「全量或全索引」渲染路径（回滚通道）。 */
  tieredInjection: z.boolean().default(true).volatile(),
  /**
   * L0 core 段的常驻字节预算。默认 16384，约占 `injectMaxBytes`（32000）的 51%，**刻意留宽**。
   * 定太小的后果实测过：真实项目记忆 9 KB / 25 条时，8192 的预算会在总预算 24000 只用了一半
   * 的情况下就把 4 条挤进目录，目录里只剩「未分类（4条）」一行——**升级当天就净丢信息**。
   * core 段该收缩的时机是「总量逼近 injectMaxBytes」，不是「超过一个凭空的软上限」。
   */
  projectCoreMaxBytes: z.number().default(16384).volatile(),
  /** L1 主题目录段的常驻字节预算。 */
  projectIndexMaxBytes: z.number().default(3072).volatile(),
  /**
   * 动态预取段的常驻字节预算。
   *
   * v18 起该值只作**安全兜底**，正常不参与决策：选哪些条目由筛选器按条数（`projectRecallTopK`）
   * 决定，这里只防止预取段挤掉 core。实测 12288 时 core 完全不被挤出；而原来的 2048 会把
   * 模型选中的条目静默截断——模型选 8 条共 8195 字节，渲染层从前往后装，最后只注入 1 条。
   */
  projectRecallMaxBytes: z.number().default(12288).volatile(),
  /** 动态预取每次最多带几条。 */
  projectRecallTopK: z.number().default(8).volatile(),
  /** 预取换血的最小间隔（轮），压住 prompt cache 抖动。 */
  projectRecallMinRounds: z.number().default(3).volatile(),
  // ——— 小模型召回筛选（v18，契约 §V18.2）———
  // 与分层 / 整编阈值同性质：运维旋钮，只从 cordis.patch.yml 读，不进 settings.json / 面板。
  /**
   * 召回筛选总开关。开启后用模型判断「本轮该注入哪些记忆条目」，
   * 替代字面检索作为主路径；关闭则退回纯字面检索（v17 及以前的行为）。
   * 失败/超时/格式错误会自动降级到字面检索，不会导致失忆。
   */
  recallFilterEnabled: z.boolean().default(true).volatile(),
  /** 筛选器模型路由。留空则按「settings → 插件配置 → 当前会话 → 宿主默认」四层解析。 */
  recallFilterProvider: z.string().default('').volatile(),
  recallFilterModel: z.string().default('').volatile(),
  /**
   * 筛选器超时（毫秒）。agent/pre-step 是阻塞的，绝不能无限等待；
   * 超时即降级字面检索。
   *
   * 默认 30000（30 秒）而不是 5 秒：召回筛选是**旁路优化**，慢一点只让这一轮的记忆
   * 少几条预取，而误判超时的代价是把整轮降级成字面检索、当轮召回直接失效。实测关闭
   * 思考模式时 420~1240ms，但用户可能选到慢模型或开到高思考档，5 秒太容易踩到。
   * 真正的兜底是「没反应就回退」而不是「快速回退」——宁可多等，也不要白降级。
   */
  recallFilterTimeoutMs: z.number().default(30000).volatile(),
  /** 筛选结果缓存容量（按 query + 候选条目内容指纹哈希）。 */
  recallFilterCacheSize: z.number().default(32).volatile(),
  // ——— 主管 / 专家人格委派（契约 §V13）———
  // 同性质：属于运维旋钮而非用户偏好，只从 cordis.patch.yml 读，不进 settings.json / 面板。
  // 「谁是主管」「专家的专长」是**用户数据**，存在 personas.json 里由面板编辑，不在这里。
  /** 委派总开关；false 时 `delegate_expert` 工具与专家目录一起消失。 */
  delegateEnabled: z.boolean().default(true).volatile(),
  /** 子 agent 后端名；base bundle 注册的是 in-process `spawn`。 */
  delegateProvider: z.string().default('spawn').volatile(),
  /**
   * 新起专家会话的全局默认模型路由（契约 §V20）：provider / model 同时非空才生效。
   * 子字段不嵌套 `.volatile()`（schemastery 不允许），整个对象由顶层 `.volatile()` 热读。
   */
  delegateModel: z.object({
    provider: z.string().default(''),
    model: z.string().default(''),
    reasoningEffort: z.string().default(''),
  }).default({}).volatile(),
  /** 按专家 slug（保留 Unicode 原样）覆盖模型路由；结构同 `delegateModel`，优先级更高。 */
  delegateModelByExpert: z.dict(z.object({
    provider: z.string().default(''),
    model: z.string().default(''),
    reasoningEffort: z.string().default(''),
  })).default({}).volatile(),
  /**
   * 一次委派的超时预算（毫秒）。同步等待模式下工具会阻塞到专家跑完，
   * 故必须声明 `timeoutMs` 交给宿主的 timeout-policy 兜底；默认 15 分钟。
   */
  delegateTimeoutMs: z.number().default(900000).volatile(),
  /** 专家结论返回给主管的字节上限，超出截断并附提示行。 */
  delegateResultMaxBytes: z.number().default(16000).volatile(),
  /** 专家人格目录的注入预算（字节）。 */
  expertDirectoryMaxBytes: z.number().default(2048).volatile(),
  /**
   * 专家子会话是否注入**完整**记忆（soul + user + global + project）。
   *
   * 与 `injectIntoSubagents` 是两个键、两条判据：那个管的是「普通子代理」，
   * 默认 false（子代理只做小事，不必背主人格）；专家是被主管请来干专业活的，
   * 没有专长相关的记忆就等于白请，所以这里默认 true。要省 token 可以单独关掉。
   */
  injectIntoExpertSubagents: z.boolean().default(true).volatile(),
  /** 委派记录 `delegations.jsonl` 的保留行数，超出后重写只留最新。 */
  delegateLogKeep: z.number().default(200).volatile(),
  /**
   * 委派成功后，是否在结论末尾追加一段「记忆沉淀」提示，让主管自己判断要不要
   * 把专家的有用结论写进项目记忆（契约 §V13.9）。
   *
   * **只是提示，绝不自动写**：自动整理的可写范围硬编码为 project 且只在主会话
   * turn/end 触发，专家子会话不触发整理；而「什么值得沉淀」是判断而不是规则，
   * 交给主管在拿到结论时决定，比让整理器事后猜更准，也不会把闲聊灌进记忆。
   */
  delegatePersistHint: z.boolean().default(true).volatile(),
})

/** 解析结果的默认值（同时作为非法值的回退目标）。 */
const DEFAULTS = Object.freeze({
  enabled: true,
  personasRoot: '',
  presetsRoot: '',
  projectDirName: '.dsh/memory',
  projectFileName: 'project-memory.md',
  systemPromptMaxBytes: 12000,
  systemPromptGlobalMaxBytes: 6000,
  injectMaxBytes: 32000,
  autoDigest: true,
  digestEveryTurns: 5,
  digestPressureRatio: 0.75,
  digestMaxInputBytes: 120000,
  digestMaxOutputTokens: 3000,
  digestProvider: '',
  digestModel: '',
  injectIntoSubagents: false,
  compactionRecall: true,
  digestConsolidate: true,
  digestConsolidateMinEntries: 20,
  digestConsolidateMinBytes: 12288,
  digestConsolidateCooldownMs: 21600000,
  digestConsolidateMaxOutputTokens: 12000,
  digestSnapshotKeep: 3,
  digestTieredConsolidate: true,
  digestTier2MinEntries: 30,
  digestTier3MinEntries: 60,
  digestTier2BatchTopics: 5,
  digestTier3BatchTopics: 8,
  tieredInjection: true,
  projectCoreMaxBytes: 16384,
  projectIndexMaxBytes: 3072,
  projectRecallMaxBytes: 12288,
  projectRecallTopK: 8,
  projectRecallMinRounds: 3,
  recallFilterEnabled: true,
  recallFilterProvider: '',
  recallFilterModel: '',
  recallFilterTimeoutMs: 30000,
  recallFilterCacheSize: 32,
  delegateEnabled: true,
  delegateProvider: 'spawn',
  delegateModel: { provider: '', model: '', reasoningEffort: '' },
  delegateModelByExpert: {},
  delegateTimeoutMs: 900000,
  delegateResultMaxBytes: 16000,
  expertDirectoryMaxBytes: 2048,
  injectIntoExpertSubagents: true,
  delegateLogKeep: 200,
  delegatePersistHint: true,
})

/**
 * 从配置来源取一个原始字段值。
 *
 * 运行时 cordis 传进来的是 `Config` 实例，每个 .volatile() 字段被包装成 `{ get() }`；
 * 单元测试里通常直接传普通对象。两种形态都要支持，且任何读取异常都回退 undefined。
 *
 * @param {unknown} source - Config 实例或普通对象。
 * @param {string} key - 字段名。
 * @returns {unknown} 原始值。
 */
function readField(source, key) {
  if (source === null || typeof source !== 'object') return undefined
  const direct = source[key]
  if (direct !== null && typeof direct === 'object' && typeof direct.get === 'function') {
    try {
      return direct.get()
    } catch {
      return undefined
    }
  }
  if (typeof direct === 'function') {
    try {
      return direct()
    } catch {
      return undefined
    }
  }
  if (direct !== undefined) return direct
  // 兜底：支持 Map 形态 / 自带 get(key) 的容器。
  if (typeof source.get === 'function') {
    try {
      return source.get(key)
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * 读取布尔字段，非布尔回退默认值。
 * @param {unknown} source - 配置来源。
 * @param {string} key - 字段名。
 * @returns {boolean} 解析值。
 */
function readBoolean(source, key) {
  const raw = readField(source, key)
  return typeof raw === 'boolean' ? raw : DEFAULTS[key]
}

/**
 * 读取字符串字段，非字符串回退默认值（空串是合法值）。
 * @param {unknown} source - 配置来源。
 * @param {string} key - 字段名。
 * @returns {string} 解析值。
 */
function readString(source, key) {
  const raw = readField(source, key)
  return typeof raw === 'string' ? raw : DEFAULTS[key]
}

/**
 * 读取数值字段：`Number.isFinite` 校验；可要求取整且不小于 0。
 * @param {unknown} source - 配置来源。
 * @param {string} key - 字段名。
 * @param {{ integer?: boolean, min?: number }} [rules] - 附加规则。
 * @returns {number} 解析值。
 */
function readNumber(source, key, rules = {}) {
  const raw = readField(source, key)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULTS[key]
  let value = rules.integer === true ? Math.trunc(raw) : raw
  if (rules.min !== undefined && value < rules.min) value = rules.min
  return value
}

/** 把模型路由归一成三个字符串字段（缺省 / 非字符串回空串）。 */
function normalizeModelRoute(raw) {
  const obj = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    provider: typeof obj.provider === 'string' ? obj.provider : '',
    model: typeof obj.model === 'string' ? obj.model : '',
    reasoningEffort: typeof obj.reasoningEffort === 'string' ? obj.reasoningEffort : '',
  }
}

/** 读取按专家模型路由表；非对象回 `{}`，key 保持 Unicode 原样。 */
function readModelRouteMap(source, key) {
  const raw = readField(source, key)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([, value]) => value !== null && typeof value === 'object' && !Array.isArray(value))
      .map(([slug, value]) => [slug, normalizeModelRoute(value)]),
  )
}

/**
 * 读取人设目录配置：优先 `personasRoot`，其次废弃别名 `presetsRoot`。
 *
 * 两者都为空/非法时返回空串，由调用方用 `resolvePresetsRoot` 补全默认目录。
 *
 * @param {unknown} source - 配置来源。
 * @returns {{ personasRoot: string, presetsRoot: string }} 两个键同值。
 */
function readPersonasRoot(source) {
  const primary = readField(source, 'personasRoot')
  const legacy = readField(source, 'presetsRoot')
  let value = ''
  if (typeof primary === 'string' && primary.trim() !== '') value = primary.trim()
  else if (typeof legacy === 'string' && legacy.trim() !== '') value = legacy.trim()
  return { personasRoot: value, presetsRoot: value }
}

/**
 * 把 Config 实例（或普通对象）读成普通对象；每次调用都重新读取 volatile 字段的最新值。
 *
 * - `undefined` / `null` / 非对象 → 全默认值。
 * - 数值字段非法 → 回退默认；`digestEveryTurns` 与整编各阈值取整且不低于各自下限。
 * - `personasRoot` 为空串时**原样返回空串**，由调用方用 `resolvePresetsRoot` 补全；
 *   `presetsRoot` 作为废弃别名与 `personasRoot` 返回同一个值。
 *
 * @param {unknown} config - Config 实例或普通对象。
 * @returns {{
 *   enabled: boolean, personasRoot: string, presetsRoot: string,
 *   projectDirName: string, projectFileName: string,
 *   systemPromptMaxBytes: number, systemPromptGlobalMaxBytes: number, injectMaxBytes: number,
 *   autoDigest: boolean, digestEveryTurns: number, digestPressureRatio: number,
 *   digestMaxInputBytes: number, digestMaxOutputTokens: number,
 *   digestProvider: string, digestModel: string, injectIntoSubagents: boolean,
 *   compactionRecall: boolean,
 *   digestConsolidate: boolean, digestConsolidateMinEntries: number, digestConsolidateMinBytes: number,
 *   digestConsolidateCooldownMs: number, digestConsolidateMaxOutputTokens: number, digestSnapshotKeep: number,
 *   digestTieredConsolidate: boolean, digestTier2MinEntries: number, digestTier3MinEntries: number,
 *   digestTier2BatchTopics: number, digestTier3BatchTopics: number,
 *   tieredInjection: boolean, projectCoreMaxBytes: number, projectIndexMaxBytes: number,
 *   projectRecallMaxBytes: number, projectRecallTopK: number, projectRecallMinRounds: number,
 *   recallFilterEnabled: boolean, recallFilterProvider: string, recallFilterModel: string,
 *   recallFilterTimeoutMs: number, recallFilterCacheSize: number,
 *   delegateEnabled: boolean, delegateProvider: string, delegateTimeoutMs: number,
 *   delegateModel: { provider: string, model: string, reasoningEffort: string },
 *   delegateModelByExpert: Record<string, { provider: string, model: string, reasoningEffort: string }>,
 *   delegateResultMaxBytes: number, expertDirectoryMaxBytes: number,
 *   injectIntoExpertSubagents: boolean, delegateLogKeep: number, delegatePersistHint: boolean
 * }} 普通对象形式的解析结果。
 */
export function resolveConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const root = readPersonasRoot(source)
  return {
    enabled: readBoolean(source, 'enabled'),
    personasRoot: root.personasRoot,
    presetsRoot: root.presetsRoot,
    projectDirName: readString(source, 'projectDirName'),
    projectFileName: readString(source, 'projectFileName'),
    systemPromptMaxBytes: readNumber(source, 'systemPromptMaxBytes'),
    // v17：global 的字节预算。只用于超限告警，永不截断（不变量二）。
    systemPromptGlobalMaxBytes: readNumber(source, 'systemPromptGlobalMaxBytes', { integer: true, min: 512 }),
    injectMaxBytes: readNumber(source, 'injectMaxBytes'),
    autoDigest: readBoolean(source, 'autoDigest'),
    digestEveryTurns: readNumber(source, 'digestEveryTurns', { integer: true, min: 0 }),
    digestPressureRatio: readNumber(source, 'digestPressureRatio'),
    digestMaxInputBytes: readNumber(source, 'digestMaxInputBytes'),
    digestMaxOutputTokens: readNumber(source, 'digestMaxOutputTokens'),
    digestProvider: readString(source, 'digestProvider'),
    digestModel: readString(source, 'digestModel'),
    injectIntoSubagents: readBoolean(source, 'injectIntoSubagents'),
    compactionRecall: readBoolean(source, 'compactionRecall'),
    // 整编阈值（契约 §V4.0.4）：整数 + 各自下限，非法值回退默认、越界按下限钳制。
    digestConsolidate: readBoolean(source, 'digestConsolidate'),
    digestConsolidateMinEntries: readNumber(source, 'digestConsolidateMinEntries', { integer: true, min: 1 }),
    digestConsolidateMinBytes: readNumber(source, 'digestConsolidateMinBytes', { integer: true, min: 1024 }),
    digestConsolidateCooldownMs: readNumber(source, 'digestConsolidateCooldownMs', { integer: true, min: 0 }),
    digestConsolidateMaxOutputTokens: readNumber(source, 'digestConsolidateMaxOutputTokens', { integer: true, min: 256 }),
    digestSnapshotKeep: readNumber(source, 'digestSnapshotKeep', { integer: true, min: 1 }),
    // 整编分批降精（契约 §V11.0.3）：开关 + 两档阈值 + 两档批量。
    digestTieredConsolidate: readBoolean(source, 'digestTieredConsolidate'),
    digestTier2MinEntries: readNumber(source, 'digestTier2MinEntries', { integer: true, min: 1 }),
    digestTier3MinEntries: readNumber(source, 'digestTier3MinEntries', { integer: true, min: 2 }),
    digestTier2BatchTopics: readNumber(source, 'digestTier2BatchTopics', { integer: true, min: 1 }),
    digestTier3BatchTopics: readNumber(source, 'digestTier3BatchTopics', { integer: true, min: 1 }),
    // 分层记忆（契约 §V8.5）：整数 + 各自下限，非法值回退默认、越界按下限钳制。
    tieredInjection: readBoolean(source, 'tieredInjection'),
    projectCoreMaxBytes: readNumber(source, 'projectCoreMaxBytes', { integer: true, min: 1024 }),
    projectIndexMaxBytes: readNumber(source, 'projectIndexMaxBytes', { integer: true, min: 512 }),
    projectRecallMaxBytes: readNumber(source, 'projectRecallMaxBytes', { integer: true, min: 512 }),
    projectRecallTopK: readNumber(source, 'projectRecallTopK', { integer: true, min: 1 }),
    projectRecallMinRounds: readNumber(source, 'projectRecallMinRounds', { integer: true, min: 0 }),
    // 小模型召回筛选（v18，契约 §V18.2）：开关 + 路由 + 超时 + 缓存容量。
    recallFilterEnabled: readBoolean(source, 'recallFilterEnabled'),
    recallFilterProvider: readString(source, 'recallFilterProvider'),
    recallFilterModel: readString(source, 'recallFilterModel'),
    recallFilterTimeoutMs: readNumber(source, 'recallFilterTimeoutMs', { integer: true, min: 500 }),
    recallFilterCacheSize: readNumber(source, 'recallFilterCacheSize', { integer: true, min: 0 }),
    // 主管 / 专家委派（契约 §V13）：开关 + 后端名 + 三个预算 + 记录保留行数。
    delegateEnabled: readBoolean(source, 'delegateEnabled'),
    delegateProvider: readString(source, 'delegateProvider'),
    delegateModel: normalizeModelRoute(readField(source, 'delegateModel')),
    delegateModelByExpert: readModelRouteMap(source, 'delegateModelByExpert'),
    delegateTimeoutMs: readNumber(source, 'delegateTimeoutMs', { integer: true, min: 1000 }),
    delegateResultMaxBytes: readNumber(source, 'delegateResultMaxBytes', { integer: true, min: 512 }),
    expertDirectoryMaxBytes: readNumber(source, 'expertDirectoryMaxBytes', { integer: true, min: 256 }),
    injectIntoExpertSubagents: readBoolean(source, 'injectIntoExpertSubagents'),
    delegateLogKeep: readNumber(source, 'delegateLogKeep', { integer: true, min: 10 }),
    delegatePersistHint: readBoolean(source, 'delegatePersistHint'),
  }
}

/**
 * 计算人设目录的绝对路径。
 *
 * `resolved.personasRoot`（或废弃别名 `resolved.presetsRoot`）非空时直接使用；
 * 否则回退 `$DSH_HOME/supermemory/personas`。
 * `dshHome` 缺失时再回退 `process.env.DSH_HOME` 与 `~/.dsh`。
 *
 * 导出名保持 `resolvePresetsRoot` 以兼容 v1 调用方（契约 §V2.2）。
 *
 * @param {{ personasRoot?: string, presetsRoot?: string }} resolved - resolveConfig 的结果。
 * @param {string} [dshHome] - DSH 家目录绝对路径。
 * @returns {string} 人设目录绝对路径。
 */
export function resolvePresetsRoot(resolved, dshHome) {
  const primary = resolved?.personasRoot
  if (typeof primary === 'string' && primary.trim() !== '') return primary.trim()
  const legacy = resolved?.presetsRoot
  if (typeof legacy === 'string' && legacy.trim() !== '') return legacy.trim()

  let home = typeof dshHome === 'string' && dshHome.trim() !== '' ? dshHome.trim() : ''
  if (home === '') {
    const fromEnv = process.env.DSH_HOME
    home = typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv.trim() : join(homedir(), '.dsh')
  }
  return join(home, 'supermemory', 'personas')
}

/**
 * `resolvePresetsRoot` 的 v2 名字（同函数）。
 *
 * @type {(resolved: object, dshHome?: string) => string}
 */
export const resolvePersonasRoot = resolvePresetsRoot
