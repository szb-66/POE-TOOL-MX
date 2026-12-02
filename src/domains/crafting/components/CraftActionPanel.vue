<template>
  <el-card class="currency-panel" :class="{ 'details-hidden': !showCraftDetails }">
    <template #header>
      <div class="card-heading">
        <b>3. 手动使用通货、精华、工艺台、化石、花园、古灵、势力与加密工艺</b>
        <el-switch v-model="showCraftDetails" active-text="详细信息显示" />
      </div>
    </template>

    <el-tabs v-model="activeCraftTab">
      <el-tab-pane label="基础通货" name="currency">
        <p class="section-note">点击可用的核心通货、破溃宝珠或污秽通货即可应用；机制已知但概率不足的项保留说明并禁用，不生成猜测结果。</p>
        <div class="currency-grid">
          <button
            v-for="currency in sortedCurrencies"
            :key="currency.id"
            class="currency-card"
            :class="{ disabled: !currency.canApply, destructive: currency.destructive }"
            :disabled="!currency.canApply || store.applying"
            @click="useCurrency(currency)"
          >
            <strong>
              {{ currency.name }}
              <i v-if="currency.supportLevel && currency.supportLevel !== 'supported'">仅说明</i>
            </strong>
            <span>{{ currency.description }}</span>
            <small><b>条件：</b>{{ currency.requirements }}</small>
            <small><b>结果：</b>{{ currency.consequences }}</small>
            <small v-if="currency.cost?.length"><b>消耗：</b>{{ formatCosts(currency.cost) }}</small>
            <small v-if="currency.probabilityModel"><b>概率模型：</b>{{ currency.probabilityModel }}（社区经验值，非官方精确表）</small>
            <em v-if="!currency.canApply">{{ currency.unavailableReason }}</em>
            <div v-if="currency.preview" class="currency-preview">
              <b>希内科拉预览</b>
              <small v-if="currency.preview.state.corruptionOutcome">瓦尔结果：{{ vaalOutcomeLabel(currency.preview.state.corruptionOutcome) }}</small>
              <small v-if="currency.preview.state.vaalImplicit">瓦尔隐式：{{ currency.preview.state.vaalImplicit.rolledText }}</small>
              <small v-if="currency.preview.state.catalystQuality?.type">
                {{ catalystLabel(currency.preview.state.catalystQuality.type) }}品质 {{ currency.preview.state.catalystQuality.amount }}%
              </small>
              <small>
                孔位：{{ currency.preview.state.sockets.map((socket) => socket.color).join('-') || '无孔' }}
                · 连接 {{ currency.preview.state.links.map((group) => group.length).join('+') || '无' }}
              </small>
              <small>
                {{ currency.preview.state.rarity === 'rare' ? '稀有' : currency.preview.state.rarity === 'magic' ? '魔法' : '普通' }}
                · {{ [...currency.preview.state.prefixes, ...currency.preview.state.suffixes].map(affixText).join('；') || '无显式词缀' }}
              </small>
            </div>
          </button>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="`精华 (${store.essences.items.length})`" name="essence" lazy>
        <div class="essence-filters">
          <el-input v-model="essenceQuery" clearable placeholder="搜索精华或保证效果" />
          <el-select v-model="essenceTierFilter" placeholder="全部阶级">
            <el-option label="全部阶级" :value="0" />
            <el-option v-for="tier in 8" :key="tier" :label="tier === 8 ? 'T8 特殊精华' : `T${tier}`" :value="tier" />
          </el-select>
        </div>
        <el-alert
          v-if="store.essences.unresolvedCount"
          :title="`${store.essences.unresolvedCount} 条精华记录无法唯一解析，已禁止应用。`"
          type="warning"
          :closable="false"
        />
        <div v-if="filteredEssences.length" class="essence-grid">
          <button
            v-for="essence in filteredEssences"
            :key="essence.id"
            class="currency-card essence-card"
            :class="{ disabled: !essence.canApply, destructive: essence.destructive }"
            :disabled="!essence.canApply || store.applying"
            @click="useEssence(essence)"
          >
            <strong>{{ essence.name }} <i>{{ essence.essenceTier === 8 ? '特殊 T8' : `T${essence.essenceTier}` }}</i></strong>
            <span class="guaranteed-effect">保证：{{ essence.guaranteedModifier.text }}</span>
            <small><b>条件：</b>{{ essence.requirements }}</small>
            <small><b>结果：</b>{{ essence.consequences }}</small>
            <small v-if="essence.randomModifierLevelCap"><b>随机词缀上限：</b>等级 {{ essence.randomModifierLevelCap }}</small>
            <em v-if="!essence.canApply">{{ essence.unavailableReason }}</em>
          </button>
        </div>
        <el-empty v-else description="没有匹配当前底材的精华" :image-size="48" />
      </el-tab-pane>

      <el-tab-pane :label="`工艺台 (${store.benchCrafts.items.length})`" name="bench" lazy>
        <div class="bench-filters">
          <el-input v-model="benchQuery" clearable placeholder="搜索名称、效果、标签或解锁位置" />
          <el-select v-model="benchAffixFilter">
            <el-option label="全部位置" value="" />
            <el-option label="前缀" value="prefix" />
            <el-option label="后缀" value="suffix" />
          </el-select>
          <el-select v-model="benchKindFilter">
            <el-option label="全部工艺" value="" />
            <el-option label="普通工艺" value="modifier" />
            <el-option label="元工艺" value="meta" />
            <el-option label="腐化定孔" value="corrupted-sockets" />
            <el-option label="腐化定连" value="corrupted-links" />
            <el-option label="腐化定色" value="corrupted-colours" />
            <el-option label="移除动作" value="remove" />
          </el-select>
        </div>
        <el-alert
          v-if="store.benchCrafts.unresolvedCount"
          :title="`${store.benchCrafts.unresolvedCount} 条工艺记录无法唯一映射，已禁止应用。`"
          type="warning"
          :closable="false"
        />
        <div v-if="filteredBenchCrafts.length" class="bench-grid">
          <button
            v-for="craft in filteredBenchCrafts"
            :key="craft.id"
            class="currency-card bench-card"
            :class="{ disabled: !craft.canApply, meta: craft.isMeta, remove: craft.kind === 'remove' }"
            :disabled="!craft.canApply || store.applying"
            @click="useBenchCraft(craft)"
          >
            <strong>{{ craft.name }} <i>{{ benchKindLabel(craft) }}</i></strong>
            <span class="guaranteed-effect">{{ craft.effect }}</span>
            <template v-if="showCraftDetails">
              <small><b>消耗：</b>{{ formatCosts(craft.cost) }}</small>
              <small v-if="craft.replacesExisting"><b>替换：</b>{{ craft.replacedAffix?.text || craft.replacedAffix?.name }}（额外 1 重铸石）</small>
              <small v-if="craft.requiredLevel > 1"><b>物品等级：</b>{{ craft.requiredLevel }}</small>
              <small><b>解锁：</b>{{ craft.unlock }}</small>
              <small><b>结果：</b>{{ craft.consequences }}</small>
              <span class="tags"><i v-for="tag in craft.displayTags" :key="tag.id">{{ tag.label }}</i></span>
            </template>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>
        <el-empty v-else description="没有符合筛选条件的工艺" :image-size="48" />
      </el-tab-pane>

      <el-tab-pane :label="`化石 (${store.fossils.items.length})`" name="fossils" lazy>
        <p class="section-note">选择 1–4 孔混乱共振器并装满不同化石；共振器只重铸稀有装备，且不受任何元工艺保护。</p>
        <div class="resonator-builder">
          <el-radio-group v-model="resonatorSockets">
            <el-radio-button v-for="resonator in store.fossils.resonators" :key="resonator.id" :value="resonator.sockets">
              {{ resonator.sockets }} 孔
            </el-radio-button>
          </el-radio-group>
          <div class="fossil-slots">
            <span v-for="slot in resonatorSockets" :key="slot" :class="{ filled: selectedFossils[slot - 1] }">
              {{ selectedFossils[slot - 1]?.name || '空孔' }}
            </span>
          </div>
          <el-button type="primary" :disabled="Boolean(fossilSelectionReason) || store.applying" @click="useFossils">
            使用{{ selectedResonator?.name || '共振器' }}
          </el-button>
          <small v-if="fossilSelectionReason" class="selection-reason">{{ fossilSelectionReason }}</small>
        </div>
        <el-input v-model="fossilQuery" clearable placeholder="搜索化石、作用或标签后果" class="fossil-search" />
        <div class="fossil-grid">
          <button
            v-for="fossil in filteredFossils"
            :key="fossil.id"
            class="currency-card fossil-card"
            :class="{ selected: selectedFossilIds.includes(fossil.id), disabled: !fossil.selectable }"
            :disabled="!fossil.selectable"
            @click="toggleFossil(fossil)"
          >
            <strong>{{ fossil.name }} <i>{{ fossil.special ? '特殊' : '权重' }}</i></strong>
            <span class="guaranteed-effect">{{ fossil.description }}</span>
            <small><b>当前底材：</b>{{ fossil.consequences }}</small>
            <small v-if="fossil.special === 'bloodstained'"><b>腐化候选：</b>{{ fossil.candidateCount }}</small>
            <em v-if="fossil.unavailableReason">{{ fossil.unavailableReason }}</em>
          </button>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="`花园 (${store.harvest.total})`" name="harvest" lazy>
        <p class="section-note">当前 POE1 3.29 快照的 74 条花园配方都会列出；3.29 已移除追忆物品工艺。憎恨结晶关联 11 条装备工艺和 1 条宝石转换，不能准确改变装备状态的配方会安全禁用。</p>
        <el-alert
          :title="`当前状态可执行 ${store.harvest.executableCount} / ${store.harvest.total} 条；同类倾向重铸采用可审计的 10 倍 / 0.1 倍权重模型。`"
          type="info"
          :closable="false"
        />
        <div class="harvest-filters">
          <el-input v-model="harvestQuery" clearable placeholder="搜索花园工艺、标签或结果" />
          <el-select v-model="harvestCategory">
            <el-option label="全部类别" value="" />
            <el-option
              v-for="category in store.harvest.categories"
              :key="category.id"
              :label="`${category.label} (${category.count})`"
              :value="category.id"
            />
          </el-select>
          <el-checkbox v-model="harvestAvailableOnly">仅可执行</el-checkbox>
        </div>
        <div v-if="filteredHarvest.length" class="harvest-grid">
          <button
            v-for="craft in filteredHarvest"
            :key="craft.id"
            class="currency-card harvest-card"
            :class="{ disabled: !craft.canApply }"
            :disabled="!craft.canApply || store.applying"
            @click="useHarvestCraft(craft)"
          >
            <strong>{{ craft.name }} <i>{{ craft.categoryLabel }}</i></strong>
            <span class="core-function">{{ craft.consequences }}</span>
            <small><b>消耗：</b>{{ formatCosts(craft.cost) }}</small>
            <small v-if="craft.tagLabel"><b>保证标签：</b>{{ craft.tagLabel }}</small>
            <small><b>当前候选：</b>{{ craft.candidateCount }}</small>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>
        <el-empty v-else description="没有符合筛选条件的花园工艺" :image-size="48" />
      </el-tab-pane>

      <el-tab-pane :label="`古灵 (${store.eldritch.total})`" name="eldritch" lazy>
        <p class="section-note">焊界者高阶时支配前缀，灭界者高阶时支配后缀；同阶无支配。直接隐式通货只替换同侧并清除普通固定词缀。</p>
        <el-alert
          :title="`当前：${store.eldritch.dominance.label}，可执行 ${store.eldritch.executableCount} / ${store.eldritch.total} 种通货。冲突石概率为社区实测估计，非官方公布常数。`"
          type="info"
          :closable="false"
        />
        <div class="eldritch-help">
          <b>元工艺边界</b>
          <span>古灵混沌忽略前/后缀锁；古灵崇高遵守无法骰出攻击/法术；古灵无效同时遵守位置锁和标签保护。</span>
        </div>
        <div class="eldritch-grid">
          <button
            v-for="craft in sortedEldritch"
            :key="craft.id"
            class="currency-card eldritch-card"
            :class="{ disabled: !craft.canApply }"
            :disabled="!craft.canApply || store.applying"
            @click="useEldritchCraft(craft)"
          >
            <strong>
              {{ craft.name }}
              <i>
                {{
                  craft.kind === 'implicit'
                    ? `${eldritchSourceLabel(craft.source)} T${craft.tier}`
                    : craft.kind === 'conflict'
                      ? '升降阶'
                      : craft.targetAffixType === 'prefix'
                        ? '前缀'
                        : craft.targetAffixType === 'suffix'
                          ? '后缀'
                          : '需支配'
                }}
              </i>
            </strong>
            <span>{{ craft.description }}</span>
            <small><b>消耗：</b>{{ formatCosts(craft.cost) }}</small>
            <small><b>条件：</b>{{ craft.requirements }}</small>
            <small><b>候选：</b>{{ craft.candidateCount }}</small>
            <small><b>结果：</b>{{ craft.consequences }}</small>
            <small v-if="craft.conflictProbabilities">
              <b>估计升级概率：</b>焊界 {{ formatPercent(craft.conflictProbabilities.exarch) }} / 灭界 {{ formatPercent(craft.conflictProbabilities.eater) }}
            </small>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="`加密 (${store.veiled.total})`" name="veiled" lazy>
        <p class="section-note">加密通货先生成一个占用真实词缀位但没有效果的未揭露词缀；当前版本可直接在物品上进行三选一揭露。</p>
        <el-alert
          :title="`当前可执行 ${store.veiled.executableCount} / ${store.veiled.total} 种加密通货。三选一按真实权重生成，并实时应用 ModGroup 阻断。`"
          type="info"
          :closable="false"
        />
        <div class="veiled-help">
          <b>元工艺边界</b>
          <span>加密崇高石的移除遵守前/后缀无法改变，但忽略无法骰出攻击/施法；加密混沌石保留锁定侧，普通重铸遵守生成标签限制；揭露选项始终忽略攻击/施法限制。</span>
        </div>
        <div class="veiled-grid">
          <button
            v-for="craft in sortedVeiled"
            :key="craft.id"
            class="currency-card veiled-card"
            :class="{ disabled: !craft.canApply, destructive: craft.destructive }"
            :disabled="!craft.canApply || store.applying"
            @click="useVeiledCraft(craft)"
          >
            <strong>{{ craft.name }} <i>{{ craft.kind === 'exalted' ? '移除并添加' : '重铸并保证' }}</i></strong>
            <span>{{ craft.description }}</span>
            <small><b>消耗：</b>{{ formatCosts(craft.cost) }}</small>
            <small><b>条件：</b>{{ craft.requirements }}</small>
            <small><b>候选结果：</b>{{ craft.candidateCount }}</small>
            <small><b>结果：</b>{{ craft.consequences }}</small>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>

        <section v-if="store.veiled.pending" class="unveil-panel">
          <div class="unveil-heading">
            <div>
              <b>未揭露的加密{{ store.veiled.pending.affixType === 'prefix' ? '前缀' : '后缀' }}</b>
              <small>从以下三个真实候选中选择一个；选择前仍可用工艺台占用 ModGroup 来改变候选。</small>
            </div>
            <el-tag type="warning">占用 1 个{{ store.veiled.pending.affixType === 'prefix' ? '前缀' : '后缀' }}位</el-tag>
          </div>
          <el-alert v-if="store.veiled.unveilUnavailableReason" :title="store.veiled.unveilUnavailableReason" type="warning" :closable="false" />
          <div class="unveil-options">
            <button
              v-for="option in store.veiled.options"
              :key="`${option.modifierId}:${option.tierId}`"
              class="unveil-option"
              :disabled="!store.veiled.canUnveil || store.applying"
              @click="chooseVeiledOption(option)"
            >
              <strong><span>{{ option.tierName }}</span>{{ option.name }}</strong>
              <p>{{ option.text }}</p>
              <small>出现等级 {{ option.requiredLevel }} · 单项权重 {{ option.weight }}</small>
              <span class="tags">
                <i v-for="tag in option.displayTags" :key="tag.id">{{ tag.label }}</i>
                <i v-if="!option.displayTags.length">无标签</i>
              </span>
              <em>选择此词缀</em>
            </button>
          </div>
        </section>
      </el-tab-pane>

      <el-tab-pane :label="`势力 (${store.influence.total})`" name="influence" lazy>
        <p class="section-note">六种势力崇高石会给无势力稀有装备添加对应势力词缀；统御宝珠处理尊崇升阶；觉醒者之石会永久销毁供体并合并两种不同势力。</p>
        <el-alert
          :title="`当前可执行 ${store.influence.executableCount} / ${store.influence.total} 种势力通货。候选按底材、物品等级、ModGroup、槽位及元属性实时过滤。`"
          type="info"
          :closable="false"
        />
        <div class="influence-help">
          <b>重要边界</b>
          <span>势力崇高石遵守“无法骰出攻击/法术”；统御宝珠不会影响受前后缀锁保护的词缀；觉醒者之石忽略全部元属性并重骰其他显式词缀。</span>
        </div>
        <div class="influence-grid">
          <button
            v-for="craft in sortedInfluence"
            :key="craft.id"
            class="currency-card influence-card"
            :class="{ disabled: !craft.canApply }"
            :disabled="!craft.canApply || store.applying"
            @click="useInfluenceCraft(craft)"
          >
            <strong>
              {{ craft.name }}
              <i>{{ craft.kind === 'exalted' ? influenceLabel(craft.influence) : craft.kind === 'dominance' ? '移除并升阶' : '双装备合并' }}</i>
            </strong>
            <span>{{ craft.description }}</span>
            <small><b>消耗：</b>{{ formatCosts(craft.cost) }}</small>
            <small><b>条件：</b>{{ craft.requirements }}</small>
            <small><b>当前候选：</b>{{ craft.candidateCount }}</small>
            <small><b>结果：</b>{{ craft.consequences }}</small>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>

        <section class="donor-builder">
          <div class="donor-heading">
            <div>
              <b>觉醒者供体配置</b>
              <small>选择一件同装备类型、不同单势力且具有真实词缀阶级的装备。配置代表从仓库选中该供体，不消耗制作通货。</small>
            </div>
            <el-button v-if="store.session.awakenerDonor" size="small" type="danger" plain @click="clearDonor">清除供体</el-button>
          </div>
          <div class="donor-form">
            <el-select v-model="donorForm.baseId" filterable placeholder="供体底材" @change="loadDonorTiers">
              <el-option v-for="base in store.awakenerDonorOptions.bases" :key="base.id" :label="base.displayName || base.name" :value="base.id" />
            </el-select>
            <el-input-number v-model="donorForm.itemLevel" :min="1" :max="100" @change="loadDonorTiers" />
            <el-select v-model="donorForm.influence" placeholder="供体势力" @change="loadDonorTiers">
              <el-option v-for="entry in store.awakenerDonorOptions.influences" :key="entry.id" :label="entry.label" :value="entry.id" />
            </el-select>
            <el-select v-model="donorTierKey" filterable placeholder="具体势力词缀阶级">
              <el-option
                v-for="entry in store.awakenerDonorOptions.candidates"
                :key="`${entry.modifierId}:${entry.tierId}`"
                :label="`${entry.tierName} · ${entry.text}`"
                :value="`${entry.modifierId}|${entry.tierId}`"
              >
                <span>{{ entry.tierName }} · {{ entry.text }}</span>
                <small>权重 {{ entry.weight }} · 等级 {{ entry.requiredLevel }}</small>
              </el-option>
            </el-select>
            <el-button type="primary" :disabled="!donorTierKey || store.applying" @click="configureDonor">配置供体</el-button>
          </div>
          <article v-if="store.session.awakenerDonor" class="donor-preview">
            <b>{{ influenceLabel(store.session.awakenerDonor.state.influences[0]) }} · {{ store.session.awakenerDonor.base.displayName || store.session.awakenerDonor.base.name }}</b>
            <span>物品等级 {{ store.session.awakenerDonor.itemLevel }} · {{ store.session.awakenerDonor.state.rarity === 'magic' ? '魔法' : '稀有' }}</span>
            <div v-for="affix in donorAffixes" :key="affixKey(affix)">
              <strong>{{ affix.affixType === 'prefix' ? '前缀' : '后缀' }} · {{ affix.tierName }}</strong>
              <p>{{ affix.rolledText || affix.text }}</p>
              <small>{{ affix.displayTags.map((tag) => tag.label).join(' / ') || '无标签' }} · 单项权重 {{ affix.weight }}</small>
            </div>
          </article>
        </section>
      </el-tab-pane>

      <el-tab-pane :label="`野兽 (${store.beastcraft.total})`" name="beast" lazy>
        <div class="beast-heading">
          <div>
            <p class="section-note">装备相关野兽工艺以 POE1 {{ store.beastcraft.ruleset?.patch || '3.29' }} 为规则基线；3.29 已移除二分 / 三分，新的魔符破裂配方因缺少魔符模型而安全禁用。</p>
            <small>增删前后缀的新增池使用主野兽等级，而不是装备物品等级。</small>
          </div>
          <el-input-number v-model="beastLevel" :min="68" :max="100" controls-position="right" @change="reloadBeastcrafts" />
        </div>
        <el-alert
          :title="`当前可执行 ${store.beastcraft.executableCount} / ${store.beastcraft.total} 条装备配方；主野兽等级 ${store.beastcraft.beastLevel}。`"
          type="info"
          :closable="false"
        />
        <div class="beast-grid">
          <button
            v-for="craft in sortedBeastcraft"
            :key="craft.id"
            class="currency-card beast-card"
            :class="{ disabled: !craft.canApply, unsupported: !craft.supported }"
            :disabled="!craft.canApply || store.applying"
            @click="useBeastcraft(craft)"
          >
            <strong>{{ craft.name }} <i>{{ beastCategoryLabel(craft.category) }}</i></strong>
            <span>{{ craft.description }}</span>
            <small>
              <b>主要野兽：</b>{{ craft.beast }}<template v-if="craft.secondaryBeast"> + {{ craft.secondaryBeast }}</template>
            </small>
            <small><b>结果：</b>{{ craft.consequences }}</small>
            <em v-if="!craft.canApply">{{ craft.unavailableReason }}</em>
          </button>
        </div>
      </el-tab-pane>
    </el-tabs>
  </el-card>
</template>

<script setup>
import { serverStorage as localStorage } from '../../../../shared/serverStorage.js'
import { computed, reactive, ref, watch } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import {
  affixKey,
  affixText,
  beastCategoryLabel,
  benchKindLabel,
  byAvailability,
  catalystLabel,
  eldritchSourceLabel,
  formatCosts,
  formatPercent,
  sourceLabel,
  vaalOutcomeLabel
} from './craftLabels.js'

const emit = defineEmits(['error'])

const store = useCraftingStore()
const showCraftDetails = ref(localStorage.getItem('crafting:show-details') !== 'false')
const CRAFT_TAB_STORAGE_KEY = 'crafting.activeActionTab'
const CRAFT_TABS = ['currency', 'essence', 'bench', 'fossils', 'harvest', 'eldritch', 'veiled', 'influence', 'beast']
const activeCraftTab = ref(readPersistentTab(CRAFT_TAB_STORAGE_KEY, CRAFT_TABS, 'currency'))

const essenceQuery = ref('')
const essenceTierFilter = ref(0)
const benchQuery = ref('')
const benchAffixFilter = ref('')
const benchKindFilter = ref('')
const fossilQuery = ref('')
const harvestQuery = ref('')
const harvestCategory = ref('')
const harvestAvailableOnly = ref(false)
const resonatorSockets = ref(1)
const selectedFossilIds = ref([])
const donorForm = reactive({ baseId: '', itemLevel: 86, influence: '', seed: 20260722 })
const donorTierKey = ref('')
const beastLevel = ref(83)

const donorAffixes = computed(() => (
  store.session?.awakenerDonor
    ? [...store.session.awakenerDonor.state.prefixes, ...store.session.awakenerDonor.state.suffixes]
    : []
))

const filteredEssences = computed(() => {
  const needle = essenceQuery.value.trim().toLocaleLowerCase('zh-CN')
  const list = store.essences.items.filter((entry) => (
    (!essenceTierFilter.value || entry.essenceTier === essenceTierFilter.value) &&
    (!needle || `${entry.name} ${entry.guaranteedModifier.text}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
  return byAvailability(list)
})

const filteredBenchCrafts = computed(() => {
  const needle = benchQuery.value.trim().toLocaleLowerCase('zh-CN')
  const list = store.benchCrafts.items.filter((entry) => (
    (!benchAffixFilter.value || entry.affixType === benchAffixFilter.value) &&
    (!benchKindFilter.value || entry.kind === benchKindFilter.value) &&
    (!needle || `${entry.name} ${entry.effect} ${entry.unlock} ${entry.displayTags.map((tag) => tag.label).join(' ')}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
  return byAvailability(list)
})

const filteredFossils = computed(() => {
  const needle = fossilQuery.value.trim().toLocaleLowerCase('zh-CN')
  const list = store.fossils.items.filter((entry) => (
    !needle || `${entry.name} ${entry.description} ${entry.consequences}`.toLocaleLowerCase('zh-CN').includes(needle)
  ))
  return byAvailability(list)
})

const filteredHarvest = computed(() => {
  const needle = harvestQuery.value.trim().toLocaleLowerCase('zh-CN')
  const list = store.harvest.items.filter((entry) => (
    (!harvestCategory.value || entry.category === harvestCategory.value) &&
    (!harvestAvailableOnly.value || entry.canApply) &&
    (!needle || `${entry.name} ${entry.categoryLabel} ${entry.tagLabel} ${entry.consequences}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
  return byAvailability(list)
})

const sortedCurrencies = computed(() => byAvailability(store.currencies))
const sortedEldritch = computed(() => byAvailability(store.eldritch.items))
const sortedInfluence = computed(() => byAvailability(store.influence.items))
const sortedVeiled = computed(() => byAvailability(store.veiled.items))
const sortedBeastcraft = computed(() => byAvailability(store.beastcraft.items))
const selectedFossils = computed(() => (
  selectedFossilIds.value.map((id) => store.fossils.items.find((entry) => entry.id === id)).filter(Boolean)
))
const selectedResonator = computed(() => store.fossils.resonators.find((entry) => entry.sockets === resonatorSockets.value))
const fossilSelectionReason = computed(() => {
  if (selectedFossilIds.value.length !== resonatorSockets.value) {
    return `${resonatorSockets.value} 孔共振器还需要 ${resonatorSockets.value - selectedFossilIds.value.length} 枚化石`
  }
  const invalid = selectedFossils.value.find((entry) => !entry.selectable)
  if (invalid) return invalid.unavailableReason || `${invalid.name}当前不可用`
  return selectedResonator.value?.unavailableReason || ''
})

watch(resonatorSockets, (count) => {
  selectedFossilIds.value = selectedFossilIds.value.slice(0, count)
})
watch(() => store.currentState?.influences?.join('|'), () => {
  if (store.session) void prepareDonorOptions()
})
watch(showCraftDetails, (value) => localStorage.setItem('crafting:show-details', String(value)))
watch(activeCraftTab, (value) => {
  const normalized = writePersistentTab(CRAFT_TAB_STORAGE_KEY, value, CRAFT_TABS, 'currency')
  if (normalized !== value) activeCraftTab.value = normalized
})

function influenceLabel(influence) {
  return store.influence.influenceLabels?.[influence] || sourceLabel({ source: influence })
}

async function runAction(action, successFallback, errorFallback) {
  try {
    await action()
    ElMessage.success(store.lastEvent?.summary || successFallback)
  } catch (error) {
    ElMessage.error(error?.message || errorFallback)
  }
}

const useCurrency = (currency) => runAction(() => store.applyCurrency(currency.id), `${currency.name}已应用`, `${currency.name}无法使用`)
const useEssence = (essence) => runAction(() => store.applyEssence(essence.id), `${essence.name}已应用`, `${essence.name}无法使用`)
const useBenchCraft = (craft) => runAction(() => store.applyBenchCraft(craft.id), `${craft.name}已应用`, `${craft.name}无法使用`)
const useFossils = () => runAction(() => store.applyFossils({ sockets: resonatorSockets.value, fossilIds: selectedFossilIds.value }), '共振器已应用', '共振器无法使用')
const useHarvestCraft = (craft) => runAction(() => store.applyHarvestCraft(craft.id), `${craft.name}已应用`, `${craft.name}无法使用`)
const useEldritchCraft = (craft) => runAction(() => store.applyEldritchCraft(craft.id), `${craft.name}已应用`, `${craft.name}无法使用`)
const useInfluenceCraft = (craft) => runAction(() => store.applyInfluenceCraft(craft.id), `${craft.name}已应用`, `${craft.name}无法使用`)
const useVeiledCraft = (craft) => runAction(() => store.applyVeiledCraft(craft.id), `${craft.name}已应用`, `${craft.name}无法使用`)
const chooseVeiledOption = (option) => runAction(() => store.selectVeiledOption(option.modifierId, option.tierId), '加密词缀已揭露', '无法揭露所选词缀')
const useBeastcraft = (craft) => runAction(() => store.applyBeastcraft(craft.id, beastLevel.value), `${craft.name}已应用`, `${craft.name}无法使用`)

function toggleFossil(fossil) {
  const index = selectedFossilIds.value.indexOf(fossil.id)
  if (index >= 0) {
    selectedFossilIds.value = selectedFossilIds.value.filter((id) => id !== fossil.id)
  } else if (selectedFossilIds.value.length < resonatorSockets.value) {
    selectedFossilIds.value = [...selectedFossilIds.value, fossil.id]
  } else {
    ElMessage.warning(`当前共振器只有 ${resonatorSockets.value} 个孔`)
  }
}

async function reloadBeastcrafts() {
  try {
    await store.loadBeastcrafts(beastLevel.value)
  } catch (error) {
    ElMessage.error(error?.message || '无法刷新野兽工艺')
  }
}

async function loadDonorTiers() {
  donorTierKey.value = ''
  if (!donorForm.baseId || !donorForm.influence) return
  const base = store.awakenerDonorOptions.bases.find((entry) => entry.id === donorForm.baseId)
  if (base && donorForm.itemLevel < base.requiredLevel) donorForm.itemLevel = base.requiredLevel
  await store.loadAwakenerDonorOptions({
    baseId: donorForm.baseId,
    itemLevel: donorForm.itemLevel,
    influence: donorForm.influence
  })
}

async function prepareDonorOptions() {
  try {
    const options = await store.loadAwakenerDonorOptions({})
    if (!options.bases.some((entry) => entry.id === donorForm.baseId)) donorForm.baseId = options.bases[0]?.id || ''
    if (!options.influences.some((entry) => entry.id === donorForm.influence)) donorForm.influence = options.influences[0]?.id || ''
    await loadDonorTiers()
  } catch (error) {
    emit('error', error?.message || '无法加载觉醒者供体选项')
  }
}

async function configureDonor() {
  try {
    const [modifierId, tierId] = donorTierKey.value.split('|')
    await store.configureAwakenerDonor({ ...donorForm, modifierId, tierId })
    ElMessage.success(store.lastEvent?.summary || '觉醒者供体已配置')
  } catch (error) {
    ElMessage.error(error?.message || '无法配置觉醒者供体')
  }
}

async function clearDonor() {
  try {
    await store.clearAwakenerDonor()
    ElMessage.success('觉醒者供体已清除')
  } catch (error) {
    ElMessage.error(error?.message || '无法清除供体')
  }
}

async function resetForSession({ baseId, itemLevel, seed }) {
  selectedFossilIds.value = []
  donorForm.baseId = baseId
  donorForm.itemLevel = itemLevel
  donorForm.seed = seed
  donorTierKey.value = ''
  await prepareDonorOptions()
}

defineExpose({ resetForSession })
</script>

<style scoped lang="less">
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.currency-panel { position: sticky; top: 10px; }
.currency-panel.details-hidden {
  .currency-card > small,
  .currency-card > em,
  .currency-card > .tags,
  .currency-preview { display: none; }
  .core-function { display: block; }
}
.section-note { margin-top: 0; color: var(--text-secondary); }
.currency-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.essence-filters { display: grid; grid-template-columns: 1fr 150px; gap: 8px; margin-bottom: 10px; }
.bench-filters { display: grid; grid-template-columns: minmax(180px, 1fr) 110px 120px; gap: 8px; margin-bottom: 10px; }
.essence-grid, .bench-grid { display: grid; max-height: 640px; gap: 8px; overflow: auto; padding-right: 3px; }
.resonator-builder { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 9px; margin-bottom: 10px; padding: 10px; border: 1px solid var(--el-border-color); border-radius: 7px; .selection-reason { grid-column: 1 / -1; color: var(--el-color-danger); } }
.fossil-slots { display: flex; gap: 5px; span { min-width: 58px; padding: 5px 7px; border: 1px dashed var(--el-border-color); border-radius: 5px; color: var(--text-secondary); text-align: center; font-size: 11px; &.filled { border-style: solid; border-color: #8876bc; color: #9d8ad2; } } }
.fossil-search { margin-bottom: 9px; }
.fossil-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 640px; gap: 8px; overflow: auto; padding-right: 3px; }
.fossil-card { .guaranteed-effect { min-height: 42px; white-space: pre-line; } strong { display: flex; justify-content: space-between; i { color: var(--text-secondary); font-size: 11px; font-style: normal; } } &.selected { border-color: #8876bc; background: color-mix(in srgb, var(--el-color-primary) 8%, var(--el-bg-color)); } }
.harvest-filters { display: grid; grid-template-columns: minmax(190px, 1fr) 150px auto; align-items: center; gap: 8px; margin: 10px 0; }
.harvest-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 640px; gap: 8px; overflow: auto; padding-right: 3px; }
.harvest-card strong { display: flex; justify-content: space-between; gap: 8px; i { color: #9c84c8; font-size: 11px; font-style: normal; } }
.eldritch-help { display: grid; gap: 3px; margin: 9px 0; padding: 9px 11px; border: 1px solid var(--el-border-color); border-radius: 6px; color: var(--text-secondary); }
.eldritch-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 640px; gap: 8px; overflow: auto; padding-right: 3px; }
.eldritch-card strong { display: flex; justify-content: space-between; gap: 8px; i { color: #da9661; font-size: 11px; font-style: normal; } }
.influence-help { display: grid; gap: 3px; margin: 9px 0; padding: 9px 11px; border: 1px solid #806b45; border-radius: 6px; color: var(--text-secondary); }
.influence-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 540px; gap: 8px; overflow: auto; padding-right: 3px; }
.influence-card strong { display: flex; justify-content: space-between; gap: 8px; i { color: #d6b36c; font-size: 11px; font-style: normal; } }
.veiled-help { display: grid; gap: 3px; margin: 9px 0; padding: 9px 11px; border: 1px solid #755a93; border-radius: 6px; color: var(--text-secondary); }
.veiled-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.veiled-card strong { display: flex; justify-content: space-between; gap: 8px; i { color: #b99bd9; font-size: 11px; font-style: normal; } }
.unveil-panel { display: grid; gap: 10px; margin-top: 14px; padding-top: 13px; border-top: 1px solid #755a93; }
.unveil-heading { display: flex; justify-content: space-between; gap: 12px; div { display: grid; gap: 3px; } small { color: var(--text-secondary); } }
.unveil-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.unveil-option { display: grid; gap: 6px; padding: 11px; border: 1px solid #755a93; border-radius: 7px; background: var(--surface-2); color: var(--text-primary); text-align: left; cursor: pointer; strong { display: grid; gap: 2px; color: #cbb1f0; span { color: #9c84c8; font-size: 11px; } } p { min-height: 44px; margin: 0; color: #b9b9ff; white-space: pre-line; } small { color: var(--text-secondary); } > em { color: #cbb1f0; font-style: normal; text-align: right; } &:hover:not(:disabled) { border-color: #b99bd9; transform: translateY(-1px); } &:disabled { opacity: .55; cursor: not-allowed; } }
.donor-builder { display: grid; gap: 10px; margin-top: 14px; padding-top: 13px; border-top: 1px solid var(--el-border-color); }
.donor-heading { display: flex; justify-content: space-between; gap: 12px; > div { display: grid; gap: 3px; } small { color: var(--text-secondary); } }
.donor-form { display: grid; grid-template-columns: 1fr 120px 120px minmax(220px, 1.5fr) auto; gap: 7px; :deep(.el-input-number) { width: 100%; } }
.donor-preview { display: grid; gap: 4px; padding: 10px 12px; border: 1px solid #c69b53; background: #14120e; color: #ddd; > b { color: #e3bd78; } > span, small { color: #999; } div { margin-top: 4px; padding-top: 6px; border-top: 1px solid #3d3426; } p { margin: 3px 0; color: #b9b9ff; white-space: pre-line; } }
.currency-preview { display: grid; gap: 3px; margin-top: 5px; padding: 7px; border: 1px solid #76549b; border-radius: 5px; background: var(--surface-2); b { color: #cf9cff; } }
.beast-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 9px; p { margin-bottom: 3px; } small { color: var(--text-secondary); } }
.beast-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); max-height: 640px; gap: 8px; overflow: auto; padding-right: 3px; }
.beast-card { strong { display: flex; justify-content: space-between; gap: 8px; i { color: #85b99b; font-size: 11px; font-style: normal; } } &.unsupported { border-style: dashed; } }
.essence-card { strong { display: flex; justify-content: space-between; gap: 8px; i { color: var(--text-secondary); font-size: 11px; font-style: normal; } } .guaranteed-effect { min-height: 0; color: #b9b9ff; } }
.bench-card { strong { display: flex; justify-content: space-between; gap: 8px; i { color: var(--text-secondary); font-size: 11px; font-style: normal; } } .guaranteed-effect { min-height: 0; color: #b9b9ff; } &.meta:not(.disabled) { border-color: #7c70b8; } &.remove:not(.disabled) { border-color: #b76b61; } }
.currency-card { display: flex; flex-direction: column; gap: 5px; padding: 11px; border: 1px solid var(--el-border-color); border-radius: 7px; background: var(--el-bg-color); color: var(--text-primary); text-align: left; cursor: pointer; strong { color: #c69b53; font-size: 15px; } span { min-height: 36px; } small { color: var(--text-secondary); } em { color: var(--el-color-danger); font-style: normal; } &:hover:not(.disabled) { border-color: var(--el-color-primary); transform: translateY(-1px); } &.destructive:not(.disabled) { border-color: #b76b61; } &.disabled { opacity: .55; cursor: not-allowed; } }
.tags { display: inline-flex; flex-wrap: wrap; gap: 3px; i { padding: 1px 5px; border-radius: 3px; background: #28445b; color: #c5e7ff; font-size: 11px; font-style: normal; } }

@media (max-width: 1050px) {
  .currency-panel { position: static; }
  .donor-form { grid-template-columns: 1fr 120px 120px; }
  .donor-form > :nth-child(4) { grid-column: 1 / 3; }
}
@media (max-width: 650px) {
  .card-heading, .donor-heading, .unveil-heading, .beast-heading { align-items: flex-start; flex-direction: column; }
  .currency-grid, .harvest-grid, .eldritch-grid, .influence-grid, .veiled-grid, .unveil-options, .beast-grid { grid-template-columns: 1fr; }
  .bench-filters, .harvest-filters, .donor-form { grid-template-columns: 1fr; }
  .donor-form > :nth-child(4) { grid-column: auto; }
}
</style>
