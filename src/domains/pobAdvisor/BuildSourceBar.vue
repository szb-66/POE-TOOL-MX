<template>
  <section class="source-shell">
    <!-- 紧凑单行控制条（已有诊断报告且未展开切换面板时） -->
    <div v-if="compactMode" class="source-strip">
      <div class="source-strip-left">
        <span class="strip-label">
          <el-icon><User /></el-icon>
          <span>当前分析角色</span>
        </span>

        <el-select
          v-if="sourceMode === 'self' && authenticated && filteredCharacters.length"
          v-model="selectedCharacter"
          filterable
          size="small"
          class="strip-char-select"
          :loading="loadingChars"
          placeholder="选择角色"
        >
          <el-option
            v-for="c in filteredCharacters"
            :key="c.name"
            :label="`${c.name} (${c.league})`"
            :value="c.name"
          />
        </el-select>
        <span v-else class="strip-current-label">{{ store.report?.sourceLabel || '当前构筑' }}</span>

        <el-button
          size="small"
          type="primary"
          :loading="store.analyzing"
          :disabled="store.hasActiveTask"
          :title="!canAnalyze ? '当前来源需先补充构筑输入，点击展开切换面板' : ''"
          @click="handleCompactReanalyze"
        >
          <el-icon v-if="!store.analyzing"><Refresh /></el-icon>
          <span>{{ store.analyzing ? '诊断中…' : (canAnalyze ? '重新诊断' : '补充并重新诊断') }}</span>
        </el-button>

        <span class="strip-meta">
          {{ autoSummaryText }}
          <template v-if="analyzedTimeLabel"> · {{ analyzedTimeLabel }}</template>
        </span>
      </div>

      <div class="source-strip-right">
        <el-button
          size="small"
          text
          @click="sourceExpanded = true"
        >
          <el-icon><Operation /></el-icon>
          <span>切换来源 / 高级配置</span>
        </el-button>
      </div>
    </div>

    <!-- 完整选角与高级配置卡片（首次无报告或用户手动展开时） -->
    <div v-else class="source-card">
      <div class="step-header">
        <div class="step-title-group">
          <span class="step-icon-box">
            <el-icon><Compass /></el-icon>
          </span>
          <div>
            <h2>选择角色或导入 PoB，自动完成诊断与寻优</h2>
            <p v-if="store.isOnlineMode">
              通过去标识构筑调用在线 PoB 引擎完成诊断与收益试算，官网取数、市集登录与 AI 解读均在本地客户端执行。
            </p>
            <p v-else>
              后台静默调用本地 PoB 引擎完成配置推导、抗性特殊机制识别与真实收益试算。
            </p>
          </div>
        </div>
        <div class="header-right">
          <el-button v-if="store.report" size="small" text @click="sourceExpanded = false">
            收起选择栏
          </el-button>
        </div>
      </div>

      <div class="primary-flow">
        <template v-if="sourceMode === 'self'">
          <div v-if="!authenticated" class="login-guide">
            <span>尚未登录{{ currentServer.label }}官网账号，登录后即可直接选择角色一键诊断（也可以改用下方{{ store.hasLocalBuilds ? '本地 PoB 存档、' : '' }}粘贴 PoB 码或构筑链接）。</span>
            <el-button size="small" type="primary" plain @click="$router.push(settingsRoute('general'))">前往登录</el-button>
          </div>
          <div v-else class="pick-row">
            <el-select
              v-model="selectedLeague"
              filterable
              class="league-select"
              :loading="loadingChars"
              :disabled="!characters.length"
              placeholder="自动加载赛季中…"
            >
              <el-option v-for="lg in leagues" :key="lg" :label="lg" :value="lg" />
            </el-select>
            <el-select
              v-model="selectedCharacter"
              filterable
              class="char-select"
              :loading="loadingChars"
              :disabled="!selectedLeague"
              placeholder="选择要诊断的角色"
            >
              <el-option
                v-for="c in filteredCharacters"
                :key="c.name"
                :label="`${c.name} · Lv.${c.level} ${classZh(c.class)}`"
                :value="c.name"
              />
            </el-select>
            <el-button :loading="loadingChars" @click="loadCharacters">刷新角色</el-button>
            <el-button type="primary" :loading="store.analyzing" :disabled="!canAnalyze" @click="runAnalyze">
              {{ store.analyzing ? '后台诊断中…' : (store.recalculating ? '后台重算中…' : '一键智能诊断与推荐') }}
            </el-button>
          </div>
        </template>

        <template v-else-if="sourceMode === 'localBuild'">
          <div class="pick-row">
            <el-select
              v-model="localBuildPath"
              filterable
              class="char-select"
              placeholder="选择本地 PoB Builds 目录下的存档"
            >
              <el-option
                v-for="item in store.status.localBuilds"
                :key="item.relativePath"
                :label="item.name"
                :value="item.relativePath"
              />
            </el-select>
            <el-button type="primary" :loading="store.analyzing" :disabled="!canAnalyze" @click="runAnalyze">
              {{ store.analyzing ? '后台诊断中…' : (store.recalculating ? '后台重算中…' : '一键智能诊断与推荐') }}
            </el-button>
          </div>
        </template>

        <template v-else-if="sourceMode === 'other'">
          <div class="pick-row">
            <el-input v-model="forumId" class="league-select" placeholder="输入他人论坛 ID" clearable />
            <el-button :loading="loadingChars" :disabled="!forumId.trim()" @click="loadCharacters">加载角色</el-button>
            <el-select v-model="selectedLeague" filterable class="league-select" :disabled="!characters.length" placeholder="选择赛季">
              <el-option v-for="lg in leagues" :key="lg" :label="lg" :value="lg" />
            </el-select>
            <el-select v-model="selectedCharacter" filterable class="char-select" :disabled="!selectedLeague" placeholder="选择角色">
              <el-option v-for="c in filteredCharacters" :key="c.name" :label="`${c.name} · Lv.${c.level} ${classZh(c.class)}`" :value="c.name" />
            </el-select>
            <el-button type="primary" :loading="store.analyzing" :disabled="!canAnalyze" @click="runAnalyze">
              {{ store.analyzing ? '后台诊断中…' : (store.recalculating ? '后台重算中…' : '一键智能诊断与推荐') }}
            </el-button>
          </div>
        </template>

        <template v-else>
          <div class="code-row">
            <el-input
              v-model="pobCode"
              type="textarea"
              :rows="2"
              placeholder="粘贴 PoB 构筑码、pobb.in 链接或 poe.ninja 角色页链接（也支持完整 XML）"
            />
            <el-button type="primary" :loading="store.analyzing" :disabled="!canAnalyze" @click="runAnalyze">
              {{ store.analyzing ? '后台诊断中…' : (store.recalculating ? '后台重算中…' : '一键智能诊断与推荐') }}
            </el-button>
          </div>
        </template>
      </div>

      <div class="footer-bar">
        <div class="source-switch">
          <span class="muted">来源：</span>
          <el-button link size="small" :type="sourceMode === 'self' ? 'primary' : ''" @click="switchSource('self')">我的角色</el-button>
          <el-tooltip
            :disabled="store.hasLocalBuilds"
            :content="!store.status.pobInstalled ? '需安装并关联本地 PoB 后可用' : '本地 PoB Builds 目录暂无存档'"
            placement="top"
          >
            <span>
              <el-button
                link
                size="small"
                :type="sourceMode === 'localBuild' ? 'primary' : ''"
                :disabled="!store.hasLocalBuilds"
                @click="switchSource('localBuild')"
              >
                本地 PoB 存档 ({{ store.status.localBuilds.length }})
              </el-button>
            </span>
          </el-tooltip>
          <el-button link size="small" :type="sourceMode === 'other' ? 'primary' : ''" @click="switchSource('other')">他人角色</el-button>
          <el-button link size="small" :type="sourceMode === 'code' ? 'primary' : ''" @click="switchSource('code')">PoB 码 / 链接</el-button>
        </div>

        <el-button link size="small" @click="showAdvanced = !showAdvanced">
          {{ showAdvanced ? '收起高级微调' : `自动配置摘要：${autoSummaryText} · 高级微调` }}
          <el-icon class="ml-4"><ArrowUp v-if="showAdvanced" /><ArrowDown v-else /></el-icon>
        </el-button>
      </div>

      <div v-if="showAdvanced" class="advanced-panel">
        <div class="prefs-row">
          <div class="pref-item">
            <span class="pref-label">优化偏好</span>
            <el-radio-group v-model="store.preferences.objective" size="small">
              <el-radio-button value="balanced">均衡提升</el-radio-button>
              <el-radio-button value="dps">极限输出</el-radio-button>
              <el-radio-button value="ehp">生存抗揍</el-radio-button>
            </el-radio-group>
          </div>
          <div class="pref-item">
            <span class="pref-label">目标场景</span>
            <el-radio-group v-model="store.preferences.scenario" size="small">
              <el-radio-button value="pinnacle">终局 Boss</el-radio-button>
              <el-radio-button value="mapping">常规刷图</el-radio-button>
            </el-radio-group>
          </div>
          <div class="pref-item">
            <span class="pref-label">单件预算上限 (D)</span>
            <el-input-number
              v-model="store.preferences.budgetDivine"
              size="small"
              :min="0.5"
              :max="10000"
              :step="5"
              controls-position="right"
            />
          </div>
          <div v-if="sourceMode === 'localBuild' || sourceMode === 'code'" class="pref-item">
            <span class="pref-label">市集赛季</span>
            <el-input v-model="manualLeague" size="small" class="league-mini" placeholder="留空自动读取设置" clearable />
          </div>
        </div>

        <div v-if="(sourceMode === 'self' || sourceMode === 'other') && store.hasLocalBuilds" class="adv-sub-row">
          <el-checkbox v-model="preserveConfig" size="small">
            沿用指定本地 PoB 存档的战斗配置（Config），仅同步官网最新装备与天赋
          </el-checkbox>
          <el-select
            v-if="preserveConfig"
            v-model="preserveLocalBuildPath"
            size="small"
            filterable
            placeholder="选择要沿用 Config 的本地存档"
            class="merge-select"
          >
            <el-option v-for="item in store.status.localBuilds" :key="item.relativePath" :label="item.name" :value="item.relativePath" />
          </el-select>
        </div>

        <div class="adv-sub-row">
          <el-checkbox v-model="enableReference" size="small">
            导入目标 / 参考 PoB（抄作业对比差距）
          </el-checkbox>
          <template v-if="enableReference">
            <el-radio-group v-model="referenceType" size="small">
              <el-radio-button value="code">粘贴参考码</el-radio-button>
              <el-radio-button value="localBuild" :disabled="!store.hasLocalBuilds">本地存档</el-radio-button>
            </el-radio-group>
            <el-input
              v-if="referenceType === 'code'"
              v-model="referenceCode"
              size="small"
              class="ref-input"
              placeholder="粘贴参考 PoB 码、pobb.in 或 poe.ninja 链接"
              clearable
            />
            <el-select v-else v-model="referenceLocalBuildPath" size="small" filterable placeholder="选择参考存档" class="merge-select">
              <el-option v-for="item in store.status.localBuilds" :key="item.relativePath" :label="item.name" :value="item.relativePath" />
            </el-select>
          </template>
        </div>
      </div>
    </div>

    <el-alert v-if="charError" :title="charError" type="error" :closable="false" show-icon class="mt-12" />
    <el-alert v-if="store.error" :title="store.error" type="error" :closable="false" show-icon class="mt-12">
      <template v-if="groupedStoreError.blockingIssues.length">
        <div class="error-section-label">以下项阻断了本次导出（未识别装备/数据）：</div>
        <ul class="error-details-list">
          <li v-for="detail in groupedStoreError.blockingIssues" :key="detail">{{ detail }}</li>
        </ul>
        <p v-if="groupedStoreError.workaroundHint" class="error-workaround">{{ groupedStoreError.workaroundHint }}</p>
      </template>
      <ul v-else-if="store.errorDetails?.length && !groupedStoreError.nonBlockingWarnings.length" class="error-details-list">
        <li v-for="detail in store.errorDetails" :key="detail">{{ detail }}</li>
      </ul>
    </el-alert>
    <el-alert
      v-if="store.error && groupedStoreError.nonBlockingWarnings.length"
      title="以下词缀未找到中文映射（不阻断导出，导入后建议核对 PoB 计算）"
      type="warning"
      :closable="false"
      show-icon
      class="mt-12"
    >
      <ul class="error-details-list">
        <li v-for="detail in groupedStoreError.nonBlockingWarnings" :key="detail">{{ detail }}</li>
      </ul>
    </el-alert>
  </section>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Compass, Operation, Refresh, User } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { settingsRoute } from '@/router/settingsNavigation'
import { currentServer } from '@/utils/serverContext.js'
import { usePobAdvisorStore } from './advisorStore.js'
import { groupPobExportErrors } from '../pobExport/errorGrouping.js'

const props = defineProps({
  authenticated: Boolean,
  accountName: { type: String, default: '' },
  preferredLeague: { type: String, default: '' }
})

const store = usePobAdvisorStore()
const groupedStoreError = computed(() => groupPobExportErrors({
  warnings: store.errorDetails,
  blockingIssues: store.blockingErrorDetails,
  nonBlockingWarnings: store.nonBlockingErrorDetails
}))

const CLASS_ZH_MAP = {
  Witch: '女巫', Necromancer: '死灵师', Occultist: '秘术家', Elementalist: '元素使',
  Shadow: '暗影刺客', Trickster: '欺诈师', Saboteur: '破坏者', Assassin: '刺客',
  Ranger: '游侠', Deadeye: '锐眼', Pathfinder: '追猎者', Warden: '守望者', Raider: '侠客',
  Duelist: '决斗者', Slayer: '处刑者', Gladiator: '卫士', Champion: '冠军',
  Marauder: '野蛮人', Juggernaut: '勇士', Berserker: '暴徒', Chieftain: '酋长',
  Templar: '圣堂武僧', Inquisitor: '判官', Hierophant: '圣宗', Guardian: '守护者',
  Scion: '贵族', Ascendant: '升华使徒', Reliquarian: '守藏者', Luminary: '光明使者'
}
function classZh(name) {
  return CLASS_ZH_MAP[name] || name || ''
}

const LAST_SOURCE_KEY = `pobAdvisor:lastSource:${currentServer.id}`

function readSavedSource() {
  try {
    return JSON.parse(localStorage.getItem(LAST_SOURCE_KEY) || 'null')
  } catch {
    return null
  }
}

function writeSavedSource(patch) {
  try {
    const prev = readSavedSource() || {}
    localStorage.setItem(LAST_SOURCE_KEY, JSON.stringify({ ...prev, ...patch }))
  } catch { /* ignore storage quota */ }
}

const savedSource = readSavedSource()
const sourceMode = ref(savedSource?.sourceMode || (props.authenticated ? 'self' : 'code'))
const sourceExpanded = ref(false)
const showAdvanced = ref(false)
const localBuildPath = ref(savedSource?.localBuildPath || '')
const manualLeague = ref(savedSource?.manualLeague || props.preferredLeague || '')
const forumId = ref(savedSource?.forumId || '')
const characters = ref(Array.isArray(savedSource?.characters) ? savedSource.characters : [])
const loadingChars = ref(false)
const charError = ref('')
const selectedLeague = ref(savedSource?.selectedLeague || '')
const selectedCharacter = ref(savedSource?.selectedCharacter || '')
const pobCode = ref('')

const preserveConfig = ref(Boolean(savedSource?.preserveConfig))
const preserveLocalBuildPath = ref(savedSource?.preserveLocalBuildPath || '')
const codeCharacterHint = ref('')

const enableReference = ref(false)
const referenceType = ref('code')
const referenceCode = ref('')
const referenceLocalBuildPath = ref('')

const compactMode = computed(() => Boolean(store.report) && !sourceExpanded.value)

const autoSummaryText = computed(() => {
  const objMap = { balanced: '均衡提升', dps: '极限输出', ehp: '生存抗揍' }
  const scMap = { pinnacle: '终局 Boss', mapping: '常规刷图' }
  const budget = store.preferences.budgetDivine ? `≤${store.preferences.budgetDivine}D` : '不限预算'
  return `${scMap[store.preferences.scenario] || '终局 Boss'} · ${objMap[store.preferences.objective] || '均衡'} · ${budget}`
})

const analyzedTimeLabel = computed(() => {
  const iso = store.report?.analyzedAt
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
})

watch(() => [store.status.loaded, store.hasLocalBuilds, store.status.localBuilds], ([loaded, hasLocal, builds]) => {
  if (builds.length && !localBuildPath.value) {
    localBuildPath.value = builds[0].relativePath
  }
  if (loaded && !hasLocal) {
    if (sourceMode.value === 'localBuild') {
      sourceMode.value = props.authenticated ? 'self' : 'code'
    }
    if (referenceType.value === 'localBuild') {
      referenceType.value = 'code'
    }
    preserveConfig.value = false
  }
}, { immediate: true })

watch(() => props.authenticated, authed => {
  if (authed && sourceMode.value === 'self' && !characters.value.length && !loadingChars.value) {
    loadCharacters()
  }
})

watch(() => store.prefillCode, code => {
  if (!code) return
  sourceMode.value = 'code'
  pobCode.value = code
  if (store.prefillLeague) manualLeague.value = store.prefillLeague
  codeCharacterHint.value = store.prefillCharacter || ''
  store.prefillCode = ''
  store.prefillCharacter = ''
  runAnalyze()
}, { immediate: true })

const leagues = computed(() => [...new Set(characters.value.map(c => c.league))])
const filteredCharacters = computed(() => characters.value.filter(c => c.league === selectedLeague.value))

watch(selectedLeague, league => {
  const list = characters.value.filter(c => c.league === league)
  if (!list.some(c => c.name === selectedCharacter.value)) {
    selectedCharacter.value = list[0]?.name || ''
  }
})

const canAnalyze = computed(() => {
  if (store.hasActiveTask) return false
  if (sourceMode.value === 'localBuild') return Boolean(store.hasLocalBuilds && localBuildPath.value)
  if (sourceMode.value === 'code') return Boolean(pobCode.value.trim())
  return Boolean(selectedCharacter.value && selectedLeague.value)
})

function handleCompactReanalyze() {
  if (!canAnalyze.value) {
    sourceExpanded.value = true
    return
  }
  runAnalyze()
}

function switchSource(mode) {
  if (mode === 'localBuild' && !store.hasLocalBuilds) return
  sourceMode.value = mode
  charError.value = ''
  if (mode === 'self' && props.authenticated && !characters.value.length && !loadingChars.value) {
    loadCharacters()
  }
}

async function loadCharacters() {
  if (loadingChars.value) return
  if (sourceMode.value === 'self' && !props.authenticated) return
  loadingChars.value = true
  charError.value = ''
  try {
    const res = await electronApi.pobExport.listCharacters({
      source: sourceMode.value,
      forumId: forumId.value.trim()
    })
    if (!res?.success) {
      charError.value = res?.error?.message || '角色列表加载失败'
      return
    }
    characters.value = res.data || []
    const preferred = (selectedLeague.value && leagues.value.includes(selectedLeague.value))
      ? selectedLeague.value
      : (props.preferredLeague && leagues.value.includes(props.preferredLeague)
        ? props.preferredLeague
        : leagues.value[0] || '')
    selectedLeague.value = preferred
    const keptChar = characters.value.find(c => c.league === preferred && c.name === selectedCharacter.value)
    selectedCharacter.value = keptChar?.name || characters.value.find(c => c.league === preferred)?.name || ''
    writeSavedSource({
      sourceMode: sourceMode.value,
      characters: characters.value,
      selectedLeague: selectedLeague.value,
      selectedCharacter: selectedCharacter.value,
      forumId: forumId.value.trim()
    })
  } catch (err) {
    charError.value = err?.message || '角色列表加载异常'
  } finally {
    loadingChars.value = false
  }
}

async function runAnalyze() {
  const payload = {
    source: sourceMode.value,
    league: sourceMode.value === 'self' || sourceMode.value === 'other'
      ? selectedLeague.value
      : (manualLeague.value.trim() || props.preferredLeague || '')
  }
  if (sourceMode.value === 'localBuild') {
    payload.localBuildPath = localBuildPath.value
  } else if (sourceMode.value === 'code') {
    payload.code = pobCode.value.trim()
    if (codeCharacterHint.value) {
      payload.character = codeCharacterHint.value
      codeCharacterHint.value = ''
    }
  } else {
    payload.forumId = forumId.value.trim()
    payload.character = selectedCharacter.value
    if (preserveConfig.value && preserveLocalBuildPath.value) {
      payload.preserveConfigSource = { type: 'localBuild', localBuildPath: preserveLocalBuildPath.value }
    }
  }

  if (enableReference.value) {
    if (referenceType.value === 'code' && referenceCode.value.trim()) {
      payload.referenceSource = { type: 'code', code: referenceCode.value.trim() }
    } else if (referenceType.value === 'localBuild' && referenceLocalBuildPath.value) {
      payload.referenceSource = { type: 'localBuild', localBuildPath: referenceLocalBuildPath.value }
    }
  }

  writeSavedSource({
    sourceMode: sourceMode.value,
    localBuildPath: localBuildPath.value,
    manualLeague: manualLeague.value.trim(),
    forumId: forumId.value.trim(),
    selectedLeague: selectedLeague.value,
    selectedCharacter: selectedCharacter.value,
    preserveConfig: preserveConfig.value,
    preserveLocalBuildPath: preserveLocalBuildPath.value
  })
  const ok = await store.analyze(payload)
  if (ok) {
    sourceExpanded.value = false
  }
}

onMounted(() => {
  if (props.authenticated && sourceMode.value === 'self' && !characters.value.length) {
    loadCharacters()
  } else if (!props.authenticated && !savedSource?.sourceMode) {
    sourceMode.value = store.hasLocalBuilds ? 'localBuild' : 'code'
  }
})
</script>

<style scoped lang="less">
.source-shell {
  display: flex;
  flex-direction: column;
}
.source-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
}
.source-strip-left,
.source-strip-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.strip-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}
.strip-char-select {
  width: 220px;
}
.strip-current-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
}
.strip-meta {
  font-size: 12px;
  color: var(--text-secondary);
  padding-left: 8px;
  border-left: 1px solid var(--border-base);
}

.source-card {
  padding: 18px 20px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
}
.step-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.step-title-group {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  h2 { margin: 0 0 3px; font-size: 15.5px; color: var(--text-primary); }
  p { margin: 0; font-size: 12.5px; color: var(--text-secondary); }
}
.step-icon-box {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--brand-color) 38%, transparent);
  background: color-mix(in srgb, var(--brand-color) 13%, transparent);
  color: var(--brand-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 2px;
}
.primary-flow { margin-bottom: 12px; }
.login-guide {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  font-size: 13px;
  color: var(--text-secondary);
}
.pick-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.league-select { width: 190px; }
.char-select { flex: 1; min-width: 240px; }
.code-row {
  display: flex;
  gap: 10px;
  align-items: flex-end;
}
.footer-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border-base);
}
.source-switch {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.muted { font-size: 12px; color: var(--text-secondary); }
.ml-4 { margin-left: 4px; }
.advanced-panel {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.prefs-row, .adv-sub-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.pref-item { display: flex; align-items: center; gap: 8px; }
.pref-label { font-size: 12px; color: var(--text-secondary); }
.league-mini { width: 180px; }
.merge-select { width: 240px; }
.ref-input { flex: 1; min-width: 240px; }
.mt-12 { margin-top: 12px; }
.error-section-label {
  margin-top: 6px;
  font-size: 12px;
  font-weight: 600;
}
.error-workaround {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.6;
  opacity: 0.92;
}
.error-details-list {
  margin: 6px 0 0;
  padding-left: 18px;
  max-height: 200px;
  overflow: auto;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.6;
}

@media (max-width: 960px) {
  .strip-meta {
    border-left: none;
    padding-left: 0;
  }
}
</style>
