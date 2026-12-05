<template>
  <section class="source-card">
    <div class="step-header">
      <div class="step-title-group">
        <span class="step-badge">1</span>
        <div>
          <h2>选择角色，其余全部自动配置</h2>
          <p>无需手动启动 PoB 或填写战斗配置；选好角色点击分析，后台自动用 PoB 真实引擎完成配置推导、体检与提升寻优。</p>
        </div>
      </div>
      <div class="header-right">
        <el-tag type="success" effect="plain" size="small">PoB {{ store.status.pobVersion || '已就绪' }}（后台静默运行）</el-tag>
      </div>
    </div>

    <!-- 主流程：默认直接选我的角色，一键开跑 -->
    <div class="primary-flow">
      <template v-if="sourceMode === 'self'">
        <div v-if="!authenticated" class="login-guide">
          <span>尚未登录{{ currentServer.label }}官网账号，登录后即可直接选择角色一键诊断（也可以改用下方本地 PoB 存档）。</span>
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
            placeholder="选择要提升的角色"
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
            placeholder="粘贴 PoB / PoeCharm 构筑导入码，或完整 XML"
          />
          <el-button type="primary" :loading="store.analyzing" :disabled="!canAnalyze" @click="runAnalyze">
            {{ store.analyzing ? '后台诊断中…' : (store.recalculating ? '后台重算中…' : '一键智能诊断与推荐') }}
          </el-button>
        </div>
      </template>
    </div>

    <!-- 轻量底栏：切换其他来源 & 折叠高级配置 -->
    <div class="footer-bar">
      <div class="source-switch">
        <span class="muted">来源：</span>
        <el-button link size="small" :type="sourceMode === 'self' ? 'primary' : ''" @click="switchSource('self')">我的角色</el-button>
        <el-button link size="small" :type="sourceMode === 'localBuild' ? 'primary' : ''" @click="switchSource('localBuild')">
          本地 PoB 存档 ({{ store.status.localBuilds.length }})
        </el-button>
        <el-button link size="small" :type="sourceMode === 'other' ? 'primary' : ''" @click="switchSource('other')">他人角色</el-button>
        <el-button link size="small" :type="sourceMode === 'code' ? 'primary' : ''" @click="switchSource('code')">粘贴 PoB 码</el-button>
      </div>

      <el-button link size="small" @click="showAdvanced = !showAdvanced">
        {{ showAdvanced ? '收起高级微调 ▲' : `自动配置摘要：${autoSummaryText} · 展开微调 ▼` }}
      </el-button>
    </div>

    <!-- 折叠的高级微调区（默认全自动，用户无需关心） -->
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

      <div v-if="(sourceMode === 'self' || sourceMode === 'other') && store.status.localBuilds.length" class="adv-sub-row">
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
            <el-radio-button value="localBuild">本地存档</el-radio-button>
          </el-radio-group>
          <el-input
            v-if="referenceType === 'code'"
            v-model="referenceCode"
            size="small"
            class="ref-input"
            placeholder="粘贴大佬作业 PoB 导入码"
            clearable
          />
          <el-select v-else v-model="referenceLocalBuildPath" size="small" filterable placeholder="选择参考存档" class="merge-select">
            <el-option v-for="item in store.status.localBuilds" :key="item.relativePath" :label="item.name" :value="item.relativePath" />
          </el-select>
        </template>
      </div>
    </div>

    <el-alert v-if="charError" :title="charError" type="error" :closable="false" show-icon class="mt-12" />
    <el-alert v-if="store.error" :title="store.error" type="error" :closable="false" show-icon class="mt-12">
      <ul v-if="store.errorDetails?.length" class="error-details-list">
        <li v-for="detail in store.errorDetails" :key="detail">{{ detail }}</li>
      </ul>
    </el-alert>
  </section>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { electronApi } from '@/api/electron.js'
import { settingsRoute } from '@/router/settingsNavigation'
import { currentServer } from '@/utils/serverContext.js'
import { usePobAdvisorStore } from './advisorStore.js'

const props = defineProps({
  authenticated: Boolean,
  accountName: { type: String, default: '' },
  preferredLeague: { type: String, default: '' }
})

const store = usePobAdvisorStore()

const CLASS_ZH_MAP = {
  Witch: '女巫', Necromancer: '死灵师', Occultist: '秘术家', Elementalist: '元素使',
  Shadow: '暗影刺客', Trickster: '欺诈师', Saboteur: '破坏者', Assassin: '刺客',
  Ranger: '游侠', Deadeye: '锐眼', Pathfinder: '追猎者', Warden: '守望者', Raider: '侠客',
  Duelist: '决斗者', Slayer: '处刑者', Gladiator: '卫士', Champion: '冠军',
  Marauder: '野蛮人', Juggernaut: '勇士', Berserker: '暴徒', Chieftain: '酋长',
  Templar: '圣堂武僧', Inquisitor: '判官', Hierophant: '圣宗', Guardian: '守护者',
  Scion: '贵族', Ascendant: '升华使徒'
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
const sourceMode = ref(savedSource?.sourceMode || (props.authenticated ? 'self' : 'localBuild'))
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

const autoSummaryText = computed(() => {
  const objMap = { balanced: '均衡提升', dps: '极限输出', ehp: '生存抗揍' }
  const scMap = { pinnacle: '终局 Boss', mapping: '常规刷图' }
  const budget = store.preferences.budgetDivine ? `≤${store.preferences.budgetDivine}D` : '不限预算'
  return `${scMap[store.preferences.scenario] || '终局 Boss'} · ${objMap[store.preferences.objective] || '均衡'} · ${budget}`
})

watch(() => store.status.localBuilds, builds => {
  if (builds.length && !localBuildPath.value) {
    localBuildPath.value = builds[0].relativePath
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
  if (store.analyzing || store.recalculating) return false
  if (sourceMode.value === 'localBuild') return Boolean(localBuildPath.value)
  if (sourceMode.value === 'code') return Boolean(pobCode.value.trim())
  return Boolean(selectedCharacter.value && selectedLeague.value)
})

function switchSource(mode) {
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
  await store.analyze(payload)
}

onMounted(() => {
  if (props.authenticated && sourceMode.value === 'self' && !characters.value.length) {
    loadCharacters()
  } else if (!props.authenticated && !savedSource?.sourceMode && store.status.localBuilds.length) {
    sourceMode.value = 'localBuild'
  }
})
</script>

<style scoped lang="less">
.source-card {
  padding: 20px 22px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--bg-primary);
}
.step-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.step-title-group {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  h2 { margin: 0 0 4px; font-size: 16px; }
  p { margin: 0; font-size: 12.5px; color: var(--text-secondary); }
}
.step-badge {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #111;
  font-weight: 700;
  font-size: 13px;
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
  background: var(--bg-secondary);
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
.advanced-panel {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-secondary);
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
.progress-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 13px;
  color: var(--el-color-primary);
}
.mt-12 { margin-top: 12px; }
.error-details-list {
  margin: 6px 0 0;
  padding-left: 18px;
  max-height: 200px;
  overflow: auto;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.6;
}
</style>
