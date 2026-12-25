<template>
  <el-card class="action-panel">
    <template #header>
      <div class="panel-heading">
        <div class="panel-title-wrap">
          <b>做装工作台</b>
          <small v-if="store.foreseeing" class="foresee-hint">希内科拉预见生效：悬停任意可执行操作查看确定结果</small>
          <small v-else class="panel-sub">左键直点即用 · 固定槽位不跳动</small>
        </div>
        <el-tag v-if="store.tabLoading" size="small" type="info">加载目录…</el-tag>
      </div>
    </template>

    <el-tabs :model-value="store.activeTab" class="craft-tabs" @tab-change="handleTabChange">
      <!-- 1. Game-Style Fixed-Slot Icon Stash (Currency) -->
      <el-tab-pane label="基础通货" name="currency">
        <div class="stash-container">
          <section
            v-for="group in currencyStashGroups"
            :key="group.id"
            class="stash-group"
            :class="{ 'is-corrupted-group': group.corruptedSection, 'is-dimmed-group': group.jewelleryOnly && !isJewellery }"
          >
            <header class="stash-group-head">
              <span class="stash-group-title">
                <b>{{ group.label }}</b>
                <small v-if="group.jewelleryOnly && !isJewellery">（当前非首饰底材）</small>
              </span>
              <el-button
                v-if="group.jewelleryOnly && !isJewellery"
                link
                size="small"
                class="group-toggle-btn"
                @click="showNonJewelleryCatalysts = !showNonJewelleryCatalysts"
              >
                {{ showNonJewelleryCatalysts ? '收起' : '展开查看' }}
              </el-button>
            </header>

            <div
              v-show="!group.jewelleryOnly || isJewellery || showNonJewelleryCatalysts"
              class="stash-slot-grid"
            >
              <button
                v-for="slot in group.slots"
                :key="slot.id"
                type="button"
                class="stash-slot"
                :class="{
                  unavailable: !slot.canApply,
                  destructive: slot.destructive && slot.canApply,
                  'is-hinekora': slot.id === 'currency:hinekora-lock',
                  'has-estimate': Boolean(slot.probabilityModel)
                }"
                :style="{ '--slot-accent': slot.icon.accent }"
                :aria-disabled="!slot.canApply || store.applying"
                @click="slot.canApply && !store.applying ? useCurrency(slot) : null"
                @mouseenter="onHoverEnter($event, 'currency', slot.id, slot)"
                @mouseleave="onHoverLeave"
              >
                <span class="slot-icon-frame">
                  <img
                    v-if="slot.icon.src"
                    :src="slot.icon.src"
                    :alt="slot.name"
                    class="slot-icon-img"
                  />
                  <i v-if="slot.probabilityModel" class="slot-dot estimate" title="社区估算模型" />
                </span>
                <span class="slot-label">{{ slot.icon.shortLabel }}</span>
              </button>
            </div>
          </section>
        </div>
      </el-tab-pane>

      <!-- 2. Essence -->
      <el-tab-pane :label="tabLabel('精华', store.essences.items?.length)" name="essence">
        <div class="filter-bar essence-filters">
          <el-input v-model="essenceQuery" size="small" clearable placeholder="搜索精华名称或保证词缀" />
          <el-select v-model="essenceTierFilter" size="small" placeholder="全部阶级">
            <el-option label="全部阶级" :value="0" />
            <el-option v-for="tier in 8" :key="tier" :label="tier === 8 ? 'T8 特殊精华' : `T${tier}`" :value="tier" />
          </el-select>
          <el-checkbox v-model="availableOnly.essence" size="small">仅看可用</el-checkbox>
        </div>
        <el-alert
          v-if="store.essences.unresolvedCount"
          :title="`${store.essences.unresolvedCount} 条精华记录无法唯一解析，已禁止应用。`"
          type="warning"
          :closable="false"
          class="compact-alert"
        />
        <div v-if="filteredEssences.length" class="card-grid cols-2">
          <button
            v-for="essence in filteredEssences"
            :key="essence.id"
            type="button"
            class="craft-card essence-card"
            :class="{ disabled: !essence.canApply, destructive: essence.destructive }"
            :aria-disabled="!essence.canApply || store.applying"
            @click="essence.canApply && !store.applying ? useEssence(essence) : null"
            @mouseenter="onHoverEnter($event, 'essence', essence.id, essence)"
            @mouseleave="onHoverLeave"
          >
            <div class="craft-card-head">
              <img v-if="materialIconSrc('essence:' + essence.id)" :src="materialIconSrc('essence:' + essence.id)" class="material-icon" alt="" />
              <strong>{{ essence.displayName || essence.name }}</strong>
              <i class="card-tag">{{ essence.essenceTier === 8 ? '特殊 T8' : `T${essence.essenceTier}` }}</i>
            </div>
            <p class="mod-highlight">{{ essence.guaranteedModifier?.displayText || essence.guaranteedModifier?.text }}</p>
            <small v-if="!essence.canApply" class="reason-line">{{ essence.unavailableReason }}</small>
          </button>
        </div>
        <el-empty v-else description="没有匹配当前筛选条件的精华" :image-size="44" />
      </el-tab-pane>

      <!-- 3. Crafting Bench (with Modifier / Meta / Sockets / Remove grouping) -->
      <el-tab-pane :label="tabLabel('工艺台', store.benchCrafts.items?.length)" name="bench">
        <div class="bench-group-bar">
          <el-radio-group v-model="benchGroup" size="small">
            <el-radio-button value="all">全部</el-radio-button>
            <el-radio-button value="modifier">常规词缀</el-radio-button>
            <el-radio-button value="meta">元工艺</el-radio-button>
            <el-radio-button value="socket">插槽定孔连色</el-radio-button>
            <el-radio-button value="remove">移除</el-radio-button>
          </el-radio-group>
          <el-checkbox v-model="availableOnly.bench" size="small">仅看可用</el-checkbox>
        </div>
        <div class="filter-bar bench-filters">
          <el-input v-model="benchQuery" size="small" clearable placeholder="搜索工艺名称、效果、标签或解锁" />
          <el-select v-if="benchGroup === 'all' || benchGroup === 'modifier'" v-model="benchAffixFilter" size="small" placeholder="全部位置">
            <el-option label="全部位置" value="all" />
            <el-option label="仅前缀" value="prefix" />
            <el-option label="仅后缀" value="suffix" />
          </el-select>
        </div>
        <el-alert
          v-if="store.benchCrafts.unresolvedCount"
          :title="`${store.benchCrafts.unresolvedCount} 条工艺记录无法唯一映射，已禁止应用。`"
          type="warning"
          :closable="false"
          class="compact-alert"
        />
        <div v-if="filteredBenchCrafts.length" class="card-grid cols-1">
          <button
            v-for="craft in filteredBenchCrafts"
            :key="craft.id"
            type="button"
            class="craft-card bench-card"
            :class="{
              disabled: !craft.canApply,
              meta: craft.isMeta,
              remove: craft.kind === 'remove' || craft.kind === 'remove-enchantment',
              socket: craft.kind?.startsWith('corrupted-')
            }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useBenchCraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'bench', craft.id, craft)"
            @mouseleave="onHoverLeave"
          >
            <div class="craft-card-head">
              <strong>{{ craft.displayName || craft.name }}</strong>
              <span class="card-head-right">
                <i v-if="craft.replacesExisting" class="card-tag warn">替换 +1重铸</i>
                <i v-if="craft.requiresVaal" class="card-tag danger">腐化·含瓦尔</i>
                <i class="card-tag">{{ benchKindLabel(craft) }}</i>
              </span>
            </div>
            <p class="mod-highlight">{{ craft.displayEffect || craft.effect }}</p>
            <div class="craft-card-foot">
              <small class="cost-line">消耗：<MaterialCosts :costs="craft.cost" /></small>
              <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
            </div>
          </button>
        </div>
        <el-empty v-else description="没有符合筛选条件的工艺台配方" :image-size="44" />
      </el-tab-pane>

      <!-- 4. Fossils -->
      <el-tab-pane :label="tabLabel('化石', store.fossils.items?.length)" name="fossils">
        <div class="resonator-builder">
          <el-radio-group v-model="resonatorSockets" size="small">
            <el-radio-button v-for="res in store.fossils.resonators" :key="res.id" :value="res.sockets">
              <img v-if="materialIconSrc('resonator:' + res.id)" :src="materialIconSrc('resonator:' + res.id)" class="socket-icon" :alt="res.name" />
              {{ res.sockets }} 孔
            </el-radio-button>
          </el-radio-group>
          <div class="fossil-slots">
            <span v-for="slot in resonatorSockets" :key="slot" :class="{ filled: selectedFossils[slot - 1] }">
              <img v-if="selectedFossils[slot - 1]" :src="materialIconSrc('fossil:' + selectedFossils[slot - 1].id)" class="socket-icon" alt="" />
              {{ selectedFossils[slot - 1]?.name || '空孔' }}
            </span>
          </div>
          <el-button
            size="small"
            type="primary"
            :disabled="Boolean(fossilSelectionReason) || store.applying"
            @click="useFossils"
            @mouseenter="onFossilApplyHover($event)"
            @mouseleave="onHoverLeave"
          >
            使用{{ selectedResonator?.name || '共振器' }}
          </el-button>
          <small v-if="fossilSelectionReason" class="selection-reason">{{ fossilSelectionReason }}</small>
        </div>
        <div class="filter-bar fossil-filters">
          <el-input v-model="fossilQuery" size="small" clearable placeholder="搜索化石、效果或标签权重" />
          <el-checkbox v-model="availableOnly.fossils" size="small">仅看可用</el-checkbox>
        </div>
        <div class="card-grid cols-2">
          <button
            v-for="fossil in filteredFossils"
            :key="fossil.id"
            type="button"
            class="craft-card fossil-card"
            :class="{ selected: selectedFossilIds.includes(fossil.id), disabled: !fossil.selectable }"
            :disabled="!fossil.selectable"
            @click="toggleFossil(fossil)"
            @mouseenter="onHoverEnter($event, 'fossil-info', fossil.id, fossil)"
            @mouseleave="onHoverLeave"
          >
            <div class="craft-card-head">
              <img v-if="materialIconSrc('fossil:' + fossil.id)" :src="materialIconSrc('fossil:' + fossil.id)" class="material-icon" alt="" />
              <strong>{{ fossil.name }}</strong>
              <i class="card-tag">{{ fossil.special ? '特殊' : '权重' }}</i>
            </div>
            <p class="card-desc">{{ fossil.description }}</p>
            <small v-if="fossil.unavailableReason" class="reason-line">{{ fossil.unavailableReason }}</small>
          </button>
        </div>
      </el-tab-pane>

      <!-- 5. Harvest -->
      <el-tab-pane :label="tabLabel('花园', store.harvest.total)" name="harvest">
        <p class="section-note">
          基于当前快照（{{ currentPatchLabel }}）列出全部花园配方；当前可执行 <b>{{ store.harvest.executableCount }}</b> / {{ store.harvest.total }} 条。Augment 工艺遵循先添目标标签词缀再随机移除未保护词缀的真实机制。
        </p>
        <div class="filter-bar harvest-filters">
          <el-input v-model="harvestQuery" size="small" clearable placeholder="搜索花园工艺、标签或结果" />
          <el-select v-model="harvestCategory" size="small" placeholder="全部类别">
            <el-option label="全部类别" value="all" />
            <el-option
              v-for="cat in store.harvest.categories"
              :key="cat.id"
              :label="`${cat.label} (${cat.count})`"
              :value="cat.id"
            />
          </el-select>
          <el-checkbox v-model="availableOnly.harvest" size="small">仅看可用</el-checkbox>
        </div>
        <div v-if="filteredHarvest.length" class="card-grid cols-2">
          <button
            v-for="craft in filteredHarvest"
            :key="craft.id"
            type="button"
            class="craft-card harvest-card"
            :class="{ disabled: !craft.canApply }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useHarvestCraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'harvest', craft.id, craft)"
            @mouseleave="onHoverLeave"
          >
            <div class="craft-card-head">
              <strong>{{ craft.displayName || craft.name }}</strong>
              <i class="card-tag">{{ craft.categoryLabel }}</i>
            </div>
            <p class="card-desc">{{ craft.consequences }}</p>
            <div class="craft-card-foot">
              <small class="cost-line"><MaterialCosts :costs="craft.cost" /></small>
              <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
            </div>
          </button>
        </div>
        <el-empty v-else description="没有符合筛选条件的花园工艺" :image-size="44" />
      </el-tab-pane>

      <!-- 6. Eldritch (焚界者 / 灭界者) -->
      <el-tab-pane :label="tabLabel('古灵', store.eldritch.total)" name="eldritch">
        <div class="info-strip">
          <div>
            <b>当前支配：{{ store.eldritch.dominance?.label || '无支配' }}</b>
            <small>焚界者高阶支配前缀，灭界者高阶支配后缀；余烬/溶液会清除原有底材固有词缀且不可用于追忆装备。</small>
          </div>
          <el-checkbox v-model="availableOnly.eldritch" size="small">仅看可用</el-checkbox>
        </div>
        <div class="card-grid cols-2">
          <button
            v-for="craft in filteredEldritch"
            :key="craft.id"
            type="button"
            class="craft-card icon-craft-card"
            :class="{ disabled: !craft.canApply, [craft.source || '']: Boolean(craft.source) }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useEldritchCraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'eldritch', craft.id, craft)"
            @mouseleave="onHoverLeave"
          >
            <img v-if="materialIconSrc(craft.id)" :src="materialIconSrc(craft.id)" :alt="craft.name" class="card-orb-icon" />
            <div class="icon-card-body">
              <div class="craft-card-head">
                <strong>{{ craft.name }}</strong>
                <i class="card-tag">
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
              </div>
              <p class="card-desc">{{ craft.description }}</p>
              <small v-if="craft.conflictProbabilities" class="prob-line">
                升级估计：焚界 {{ formatPercent(craft.conflictProbabilities.exarch) }} / 灭界 {{ formatPercent(craft.conflictProbabilities.eater) }}
              </small>
              <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
            </div>
          </button>
        </div>
      </el-tab-pane>

      <!-- 7. Veiled (with explicit Open Unveil lock button) -->
      <el-tab-pane :label="tabLabel('加密', store.veiled.total)" name="veiled">
        <div class="info-strip">
          <div>
            <b>加密通货与三选一揭露</b>
            <small>加密通货生成未揭露占位词缀；打开揭露前可先去工艺台打阻断词缀，打开后三个选项将锁定。</small>
          </div>
          <el-checkbox v-model="availableOnly.veiled" size="small">仅看可用</el-checkbox>
        </div>

        <div class="card-grid cols-2">
          <button
            v-for="craft in filteredVeiled"
            :key="craft.id"
            type="button"
            class="craft-card icon-craft-card"
            :class="{ disabled: !craft.canApply, destructive: craft.destructive }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useVeiledCraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'veiled', craft.id, craft)"
            @mouseleave="onHoverLeave"
          >
            <img v-if="materialIconSrc(craft.id)" :src="materialIconSrc(craft.id)" :alt="craft.name" class="card-orb-icon" />
            <div class="icon-card-body">
              <div class="craft-card-head">
                <strong>{{ craft.name }}</strong>
                <i class="card-tag">{{ craft.kind === 'exalted' ? '移除并添加' : '重铸并保证' }}</i>
              </div>
              <p class="card-desc">{{ craft.description }}</p>
              <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
            </div>
          </button>
        </div>

        <!-- Pending Unveil Section -->
        <section v-if="store.veiled.pending" class="unveil-panel">
          <div class="unveil-heading">
            <div>
              <b>未揭露加密{{ store.veiled.pending.affixType === 'prefix' ? '前缀' : '后缀' }}</b>
              <small v-if="!store.veiled.unveilOpened">
                当前合法候选家族：{{ store.veiled.availableFamilyCount }} 组。可在点开前切到「工艺台」添加同组词缀进行阻断，点开后三选一将锁定。
              </small>
              <small v-else>
                揭露选项已锁定，请从以下三个真实候选中选择一条：
              </small>
            </div>
            <el-tag type="warning" size="small">占 1 {{ store.veiled.pending.affixType === 'prefix' ? '前缀' : '后缀' }}位</el-tag>
          </div>

          <!-- Not opened yet: explicit Open Unveil CTA -->
          <div v-if="!store.veiled.unveilOpened" class="unveil-lock-cta">
            <el-button
              type="primary"
              :disabled="!store.veiled.canOpenUnveil || store.applying"
              @click="openUnveil"
            >
              打开揭露界面（锁定三选一）
            </el-button>
            <small v-if="store.veiled.openUnveilUnavailableReason" class="reason-line">
              {{ store.veiled.openUnveilUnavailableReason }}
            </small>
          </div>

          <!-- Opened: locked 3 choices -->
          <template v-else>
            <el-alert
              v-if="store.veiled.unveilUnavailableReason"
              :title="store.veiled.unveilUnavailableReason"
              type="warning"
              :closable="false"
            />
            <div class="unveil-options">
              <button
                v-for="option in store.veiled.options"
                :key="`${option.modifierId}:${option.tierId}`"
                type="button"
                class="unveil-option"
                :disabled="!store.veiled.canUnveil || store.applying"
                @click="chooseVeiledOption(option)"
              >
                <strong><span>{{ option.displayTierName || option.tierName }}</span>{{ option.displayName || option.name }}</strong>
                <p>{{ option.displayText || option.text }}</p>
                <small>等级 {{ option.requiredLevel }} · 权重 {{ option.weight }}</small>
                <span class="tags">
                  <i v-for="tag in option.displayTags" :key="tag.id">{{ tag.label }}</i>
                </span>
                <em>选择此词缀 →</em>
              </button>
            </div>
          </template>
        </section>
      </el-tab-pane>

      <!-- 8. Influence (4 Conqueror Exalted + Dominance + Awakener) -->
      <el-tab-pane :label="tabLabel('势力', store.influence.total)" name="influence">
        <div class="info-strip">
          <div>
            <b>势力通货（4 征服者崇高石 + 统御宝珠 + 觉醒者之石）</b>
            <small>统御宝珠移除一条未受保护的势力词缀，并升阶另一条势力词缀（受锁前/锁后保护侧的势力词缀也可被升阶）。</small>
          </div>
          <el-checkbox v-model="availableOnly.influence" size="small">仅看可用</el-checkbox>
        </div>

        <div class="card-grid cols-2">
          <button
            v-for="craft in filteredInfluence"
            :key="craft.id"
            type="button"
            class="craft-card icon-craft-card"
            :class="{ disabled: !craft.canApply, destructive: craft.destructive }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useInfluenceCraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'influence', craft.id, craft)"
            @mouseleave="onHoverLeave"
          >
            <img v-if="materialIconSrc(craft.id)" :src="materialIconSrc(craft.id)" :alt="craft.name" class="card-orb-icon" />
            <div class="icon-card-body">
              <div class="craft-card-head">
                <strong>{{ craft.name }}</strong>
                <i class="card-tag">
                  {{ craft.kind === 'exalted' ? influenceLabel(craft.influence) : craft.kind === 'dominance' ? '移除并升阶' : '双势力合并' }}
                </i>
              </div>
              <p class="card-desc">{{ craft.description }}</p>
              <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
            </div>
          </button>
        </div>

        <!-- Awakener Donor Config -->
        <section class="donor-builder">
          <div class="donor-heading">
            <div>
              <b>觉醒者供体配置</b>
              <small>选择同装备类型、不同单势力且含一条势力词缀的供体装备（配置不消耗通货，使用觉醒者之石时销毁供体）。</small>
            </div>
            <el-button v-if="store.session.awakenerDonor" size="small" type="danger" plain @click="clearDonor">清除供体</el-button>
          </div>
          <div class="donor-form">
            <el-select v-model="donorForm.baseId" size="small" filterable placeholder="供体底材" @change="loadDonorTiers">
              <el-option v-for="base in store.awakenerDonorOptions.bases" :key="base.id" :label="base.displayName || base.name" :value="base.id" />
            </el-select>
            <el-input-number v-model="donorForm.itemLevel" size="small" :min="1" :max="100" controls-position="right" @change="loadDonorTiers" />
            <el-select v-model="donorForm.influence" size="small" placeholder="供体势力" @change="loadDonorTiers">
              <el-option v-for="entry in store.awakenerDonorOptions.influences" :key="entry.id" :label="entry.label" :value="entry.id" />
            </el-select>
            <el-select v-model="donorTierKey" size="small" filterable placeholder="选择势力词缀阶级">
              <el-option
                v-for="entry in store.awakenerDonorOptions.candidates"
                :key="`${entry.modifierId}:${entry.tierId}`"
                :label="`${entry.displayTierName || entry.tierName} · ${entry.displayText || entry.text}`"
                :value="`${entry.modifierId}|${entry.tierId}`"
              />
            </el-select>
            <el-button size="small" type="primary" :disabled="!donorTierKey || store.applying" @click="configureDonor">配置供体</el-button>
          </div>
          <article v-if="store.session.awakenerDonor" class="donor-preview">
            <b>{{ influenceLabel(store.session.awakenerDonor.state.influences[0]) }} · {{ store.session.awakenerDonor.base.displayName || store.session.awakenerDonor.base.name }}</b>
            <span>物品等级 {{ store.session.awakenerDonor.itemLevel }} · {{ rarityLabel(store.session.awakenerDonor.state.rarity) }}</span>
            <div v-for="(affix, idx) in donorAffixes" :key="affixKey(affix, idx)">
              <strong>{{ affix.affixType === 'prefix' ? '前缀' : '后缀' }} · {{ affix.displayTierName || affix.tierName }}</strong>
              <p>{{ affix.displayText || affix.rolledText || affix.text }}</p>
            </div>
          </article>
        </section>
      </el-tab-pane>

      <!-- 9. Beastcraft -->
      <el-tab-pane :label="tabLabel('野兽', store.beastcraft.total)" name="beast">
        <div class="beast-heading">
          <div>
            <p class="section-note">
              基于当前规则基线（{{ currentPatchLabel }}）；增删前后缀的新增池使用主野兽等级而非装备物品等级。
            </p>
          </div>
          <div class="beast-controls">
            <label>野兽等级</label>
            <el-input-number v-model="beastLevel" size="small" :min="68" :max="100" controls-position="right" style="width: 94px" @change="reloadBeastcrafts" />
            <el-checkbox v-model="availableOnly.beast" size="small">仅看可用</el-checkbox>
          </div>
        </div>
        <div class="card-grid cols-2">
          <button
            v-for="craft in filteredBeastcraft"
            :key="craft.id"
            type="button"
            class="craft-card beast-card"
            :class="{ disabled: !craft.canApply, unsupported: craft.supported === false }"
            :aria-disabled="!craft.canApply || store.applying"
            @click="craft.canApply && !store.applying ? useBeastcraft(craft) : null"
            @mouseenter="onHoverEnter($event, 'beastcraft', craft.id, craft, { beastLevel })"
            @mouseleave="onHoverLeave"
          >
            <div class="craft-card-head">
              <strong>{{ craft.name }}</strong>
              <i class="card-tag">{{ beastCategoryLabel(craft.category) }}</i>
            </div>
            <p class="card-desc">{{ craft.description }}</p>
            <small class="cost-line">
              主野兽：{{ craft.beast }}<template v-if="craft.secondaryBeast"> + {{ craft.secondaryBeast }}</template>
            </small>
            <small v-if="!craft.canApply" class="reason-line">{{ craft.unavailableReason }}</small>
          </button>
        </div>
      </el-tab-pane>

      <!-- 10. Recombinator (3.30.0 Kingsmarch Dual-Mode) -->
      <el-tab-pane label="重铸台" name="recombinator">
        <CraftRecombinatorPanel @error="emit('error', $event)" />
      </el-tab-pane>
    </el-tabs>

    <!-- Single Shared Virtual-Trigger Game Tooltip + Hinekora Live Preview -->
    <el-popover
      :visible="tooltipVisible"
      :virtual-ref="hoveredEl"
      virtual-triggering
      placement="top"
      :width="330"
      :show-arrow="true"
      popper-class="craft-game-tooltip-popper"
      :teleported="true"
    >
      <div v-if="hoveredMeta" class="game-tooltip">
        <header class="gt-head">
          <img v-if="hoveredMeta.iconSrc" :src="hoveredMeta.iconSrc" :alt="hoveredMeta.name" class="gt-icon" />
          <div class="gt-title-col">
            <strong>{{ hoveredMeta.name }}</strong>
            <div class="gt-badges">
              <span v-if="hoveredMeta.probabilityModel" class="gt-badge estimate">社区估算</span>
              <span v-if="hoveredMeta.destructive" class="gt-badge danger">破坏性重铸</span>
              <span v-if="hoveredMeta.requiresVaal" class="gt-badge danger">腐化·双倍含瓦尔</span>
            </div>
          </div>
        </header>

        <p v-if="hoveredMeta.description" class="gt-desc">{{ hoveredMeta.description }}</p>
        <p v-else-if="hoveredMeta.effect" class="gt-desc">{{ hoveredMeta.effect }}</p>

        <div class="gt-meta">
          <div v-if="hoveredMeta.cost?.length"><b>消耗：</b><MaterialCosts :costs="hoveredMeta.cost" /></div>
          <div v-if="hoveredMeta.requirements"><b>条件：</b>{{ hoveredMeta.requirements }}</div>
          <div v-if="hoveredMeta.consequences"><b>结果：</b>{{ hoveredMeta.consequences }}</div>
          <div v-if="hoveredMeta.replacesExisting">
            <b>替换：</b>{{ hoveredMeta.replacedAffix?.displayText || hoveredMeta.replacedAffix?.text || hoveredMeta.replacedAffix?.displayName || hoveredMeta.replacedAffix?.name }}（+1 重铸石）
          </div>
          <div v-if="hoveredMeta.probabilityModelNote" class="gt-model-note">
            <b>模型说明：</b>{{ hoveredMeta.probabilityModelNote }}
          </div>
          <div v-if="hoveredMeta.unlock && hoveredMeta.unlock !== '默认解锁'"><b>解锁：</b>{{ hoveredMeta.unlock }}</div>
        </div>

        <div v-if="hoveredMeta.unavailableReason" class="gt-error">
          不可用：{{ hoveredMeta.unavailableReason }}
        </div>

        <!-- Hinekora's Lock Live Preview Block -->
        <div v-if="store.foreseeing && hoveredMeta.canPreview" class="gt-hinekora">
          <div class="gt-hinekora-head">
            <b>希内科拉预见结果</b>
            <span v-if="previewLoading">推演中…</span>
          </div>
          <template v-if="!previewLoading && previewResult?.ok && previewResult.preview">
            <div v-if="previewResult.preview.event?.summary" class="gt-prev-summary">
              {{ previewResult.preview.event.summary }}
            </div>
            <div v-if="previewResult.preview.state?.corruptionOutcome" class="gt-prev-line">
              瓦尔结果：<b>{{ vaalOutcomeLabel(previewResult.preview.state.corruptionOutcome) }}</b>
            </div>
            <div v-if="previewResult.preview.state?.vaalImplicit" class="gt-prev-line vaal">
              瓦尔隐式：{{ affixText(previewResult.preview.state.vaalImplicit) }}
            </div>
            <div v-if="previewResult.preview.computedStats?.weapon?.dps?.total > 0" class="gt-prev-line">
              总 DPS：<b>{{ formatDps(previewResult.preview.computedStats.weapon.dps.total) }}</b>
            </div>
            <div v-if="previewResult.preview.state?.sockets?.length" class="gt-prev-line">
              孔位：{{ previewResult.preview.state.sockets.map((s) => s.color).join('-') }}
              · 连接 {{ previewResult.preview.state.links.map((g) => g.length).join('+') }}
            </div>
            <div class="gt-prev-affixes">
              <div class="gt-prev-rarity">
                {{ rarityLabel(previewResult.preview.state?.rarity) }} ·
                {{ (previewResult.preview.state?.prefixes?.length || 0) }}前 / {{ (previewResult.preview.state?.suffixes?.length || 0) }}后
              </div>
              <ul>
                <li
                  v-for="(af, idx) in [...(previewResult.preview.state?.prefixes || []), ...(previewResult.preview.state?.suffixes || [])]"
                  :key="idx"
                >
                  [{{ af.affixType === 'prefix' ? '前' : '后' }}] {{ affixText(af) }}
                </li>
                <li v-if="!(previewResult.preview.state?.prefixes?.length || previewResult.preview.state?.suffixes?.length)">
                  无显式词缀
                </li>
              </ul>
            </div>
          </template>
          <div v-else-if="!previewLoading && previewResult && !previewResult.ok" class="gt-prev-err">
            {{ previewResult.reason || '该操作暂不支持预见' }}
          </div>
        </div>
      </div>
    </el-popover>
  </el-card>
</template>

<script setup>
import MaterialCosts from './MaterialCosts.vue'
import CraftRecombinatorPanel from './CraftRecombinatorPanel.vue'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import { CURRENCY_LAYOUT_GROUPS, getCurrencyIcon, materialIconSrc } from '../currencyIcons.js'
import { formatDps } from '../displayFormat.js'
import {
  INFLUENCE_LABELS,
  JEWELLERY_ITEM_CLASSES,
  affixKey,
  affixText,
  beastCategoryLabel,
  benchKindLabel,
  eldritchSourceLabel,
  formatPercent,
  rarityLabel,
  vaalOutcomeLabel
} from './craftLabels.js'

const emit = defineEmits(['error'])

const store = useCraftingStore()
const showNonJewelleryCatalysts = ref(false)

const availableOnly = reactive({
  essence: false,
  bench: false,
  fossils: false,
  harvest: false,
  eldritch: false,
  veiled: false,
  influence: false,
  beast: false
})

const essenceQuery = ref('')
const essenceTierFilter = ref(0)
const benchGroup = ref('all')
const benchQuery = ref('')
const benchAffixFilter = ref('all')
const fossilQuery = ref('')
const harvestQuery = ref('')
const harvestCategory = ref('all')
const resonatorSockets = ref(1)
const selectedFossilIds = ref([])
const donorForm = reactive({ baseId: '', itemLevel: 86, influence: '' })
const donorTierKey = ref('')
const beastLevel = ref(83)

// Shared virtual-ref tooltip & Hinekora preview state
const hoveredEl = ref(null)
const hoveredMeta = ref(null)
const tooltipVisible = ref(false)
const previewLoading = ref(false)
const previewResult = ref(null)
let hoverTimer = null
let previewTimer = null
let previewRequestId = 0

const isJewellery = computed(() => JEWELLERY_ITEM_CLASSES.includes(store.session?.base?.itemClass))
const currentPatchLabel = computed(() => (
  store.status?.patch || store.beastcraft?.ruleset?.patch || '当前版本'
))

function tabLabel(name, count) {
  return count ? `${name} (${count})` : name
}


function influenceLabel(influence) {
  return store.influence?.influenceLabels?.[influence] || INFLUENCE_LABELS[influence] || influence
}

// Fixed-slot Currency Stash Grid (NEVER re-sorted by availability!)
const currencyStashGroups = computed(() => {
  const byId = new Map((store.currencies ?? []).map((item) => [item.id, item]))
  const knownIds = new Set()
  const groups = CURRENCY_LAYOUT_GROUPS.map((group) => {
    const slots = group.slots
      .map((slotId) => {
        knownIds.add(slotId)
        const item = byId.get(slotId)
        if (!item) return null
        return {
          ...item,
          icon: getCurrencyIcon(slotId)
        }
      })
      .filter(Boolean)
    return { ...group, slots }
  }).filter((group) => group.slots.length > 0)

  // Include any backend-provided extra currencies at the end without disrupting fixed slots
  const extras = (store.currencies ?? [])
    .filter((item) => !knownIds.has(item.id))
    .map((item) => ({ ...item, icon: getCurrencyIcon(item.id) }))
  if (extras.length) {
    groups.push({ id: 'extra', label: '其他通货', slots: extras })
  }
  return groups
})

const donorAffixes = computed(() => (
  store.session?.awakenerDonor
    ? [...store.session.awakenerDonor.state.prefixes, ...store.session.awakenerDonor.state.suffixes]
    : []
))

// Filtered lists (fixed stable order — NEVER sorted by availability!)
const filteredEssences = computed(() => {
  const needle = essenceQuery.value.trim().toLocaleLowerCase('zh-CN')
  return (store.essences?.items ?? []).filter((entry) => (
    (!availableOnly.essence || entry.canApply)
    && (!essenceTierFilter.value || entry.essenceTier === essenceTierFilter.value)
    && (!needle || `${entry.name} ${entry.displayName || ''} ${entry.guaranteedModifier?.text || ''} ${entry.guaranteedModifier?.displayText || ''}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
})

const filteredBenchCrafts = computed(() => {
  const needle = benchQuery.value.trim().toLocaleLowerCase('zh-CN')
  return (store.benchCrafts?.items ?? []).filter((entry) => {
    if (availableOnly.bench && !entry.canApply) return false
    if (benchGroup.value === 'modifier' && entry.kind !== 'modifier') return false
    if (benchGroup.value === 'meta' && entry.kind !== 'meta') return false
    if (benchGroup.value === 'socket' && !entry.kind?.startsWith('corrupted-')) return false
    if (benchGroup.value === 'remove' && entry.kind !== 'remove' && entry.kind !== 'remove-enchantment') return false
    if ((benchGroup.value === 'all' || benchGroup.value === 'modifier') && benchAffixFilter.value && benchAffixFilter.value !== 'all' && entry.affixType !== benchAffixFilter.value) return false
    if (needle) {
      const hay = `${entry.name} ${entry.displayName || ''} ${entry.effect} ${entry.displayEffect || ''} ${entry.unlock} ${(entry.displayTags ?? []).map((t) => t.label).join(' ')}`.toLocaleLowerCase('zh-CN')
      if (!hay.includes(needle)) return false
    }
    return true
  })
})

const filteredFossils = computed(() => {
  const needle = fossilQuery.value.trim().toLocaleLowerCase('zh-CN')
  return (store.fossils?.items ?? []).filter((entry) => (
    (!availableOnly.fossils || entry.selectable)
    && (!needle || `${entry.name} ${entry.description} ${entry.consequences}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
})

const filteredHarvest = computed(() => {
  const needle = harvestQuery.value.trim().toLocaleLowerCase('zh-CN')
  return (store.harvest?.items ?? []).filter((entry) => (
    (!availableOnly.harvest || entry.canApply)
    && (!harvestCategory.value || harvestCategory.value === 'all' || entry.category === harvestCategory.value)
    && (!needle || `${entry.name} ${entry.displayName || ''} ${entry.categoryLabel} ${entry.tagLabel} ${entry.consequences}`.toLocaleLowerCase('zh-CN').includes(needle))
  ))
})

const filteredEldritch = computed(() => (store.eldritch?.items ?? []).filter((e) => !availableOnly.eldritch || e.canApply))
const filteredVeiled = computed(() => (store.veiled?.items ?? []).filter((e) => !availableOnly.veiled || e.canApply))
const filteredInfluence = computed(() => (store.influence?.items ?? []).filter((e) => !availableOnly.influence || e.canApply))
const filteredBeastcraft = computed(() => (store.beastcraft?.items ?? []).filter((e) => !availableOnly.beast || e.canApply))

const selectedFossils = computed(() => (
  selectedFossilIds.value.map((id) => (store.fossils?.items ?? []).find((entry) => entry.id === id)).filter(Boolean)
))
const selectedResonator = computed(() => (store.fossils?.resonators ?? []).find((entry) => entry.sockets === resonatorSockets.value))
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

watch(() => [store.activeTab, store.currentState?.influences?.join('|'), store.sessionId], ([tab]) => {
  if (tab === 'influence' && store.sessionId) {
    void prepareDonorOptions()
  }
})

onBeforeUnmount(() => {
  clearTimeout(hoverTimer)
  clearTimeout(previewTimer)
})

async function handleTabChange(tab) {
  onHoverLeave()
  try {
    await store.setActiveTab(String(tab), tab === 'beast' ? { beastLevel: beastLevel.value } : {})
  } catch (error) {
    emit('error', error?.message || '加载工艺目录失败')
  }
}

function onHoverEnter(event, domain, actionId, item, payload = {}) {
  clearTimeout(hoverTimer)
  clearTimeout(previewTimer)
  const targetEl = event.currentTarget
  const canPreview = domain !== 'fossil-info' && Boolean(item?.canApply)
  const iconId = {
    essence: 'essence:' + actionId,
    'fossil-info': 'fossil:' + actionId,
    fossil: 'resonator:' + selectedResonator.value?.id
  }[domain] || actionId

  hoveredEl.value = targetEl
  hoveredMeta.value = {
    name: item.displayName || item.name,
    description: item.description,
    effect: item.displayEffect || item.effect || item.guaranteedModifier?.displayText || item.guaranteedModifier?.text || '',
    cost: item.cost,
    requirements: item.requirements,
    consequences: item.consequences,
    replacesExisting: item.replacesExisting,
    replacedAffix: item.replacedAffix,
    unlock: item.unlock,
    destructive: item.destructive,
    requiresVaal: item.requiresVaal,
    probabilityModel: item.probabilityModel,
    probabilityModelSource: item.probabilityModelSource || '',
    probabilityModelNote: item.probabilityModelNote || '',
    unavailableReason: item.unavailableReason,
    iconSrc: materialIconSrc(iconId),
    canPreview
  }

  previewResult.value = null
  previewLoading.value = false

  hoverTimer = setTimeout(() => {
    tooltipVisible.value = true
  }, 110)

  if (store.foreseeing && canPreview) {
    const reqId = ++previewRequestId
    previewLoading.value = true
    previewTimer = setTimeout(async () => {
      try {
        const res = await store.previewAction({ domain, actionId, payload })
        if (reqId === previewRequestId) {
          previewResult.value = res
        }
      } catch (error) {
        if (reqId === previewRequestId) {
          previewResult.value = { ok: false, reason: error?.message || '预见推演失败' }
        }
      } finally {
        if (reqId === previewRequestId) previewLoading.value = false
      }
    }, 170)
  }
}

function onFossilApplyHover(event) {
  if (fossilSelectionReason.value) return
  onHoverEnter(
    event,
    'fossil',
    'fossil:apply',
    {
      name: selectedResonator.value?.name || `${resonatorSockets.value} 孔共振器`,
      description: `装入化石：${selectedFossils.value.map((f) => f.name).join(' + ')}`,
      canApply: true,
      destructive: true
    },
    { sockets: resonatorSockets.value, fossilIds: selectedFossilIds.value }
  )
}

function onHoverLeave() {
  clearTimeout(hoverTimer)
  clearTimeout(previewTimer)
  previewRequestId += 1
  tooltipVisible.value = false
  previewLoading.value = false
}

// Pure silent execution (NO ElMessage.success spam!) — errors still surface clearly
async function runCraft(action, errorFallback) {
  try {
    await action()
    if (tooltipVisible.value && store.foreseeing) {
      previewResult.value = null
    }
  } catch (error) {
    ElMessage.error(error?.message || errorFallback)
  }
}

const useCurrency = (currency) => runCraft(() => store.applyCurrency(currency.id), `${currency.name}无法使用`)
const useEssence = (essence) => runCraft(() => store.applyEssence(essence.id), `${essence.name}无法使用`)
const useBenchCraft = (craft) => runCraft(() => store.applyBenchCraft(craft.id), `${craft.name}无法使用`)
const useFossils = () => runCraft(() => store.applyFossils({ sockets: resonatorSockets.value, fossilIds: selectedFossilIds.value }), '共振器无法使用')
const useHarvestCraft = (craft) => runCraft(() => store.applyHarvestCraft(craft.id), `${craft.name}无法使用`)
const useEldritchCraft = (craft) => runCraft(() => store.applyEldritchCraft(craft.id), `${craft.name}无法使用`)
const useInfluenceCraft = (craft) => runCraft(() => store.applyInfluenceCraft(craft.id), `${craft.name}无法使用`)
const useVeiledCraft = (craft) => runCraft(() => store.applyVeiledCraft(craft.id), `${craft.name}无法使用`)
const openUnveil = () => runCraft(() => store.openVeiledUnveil(), '无法打开揭露界面')
const chooseVeiledOption = (option) => runCraft(() => store.selectVeiledOption(option.modifierId, option.tierId), '无法揭露所选词缀')
const useBeastcraft = (craft) => runCraft(() => store.applyBeastcraft(craft.id, beastLevel.value), `${craft.name}无法使用`)

function toggleFossil(fossil) {
  const index = selectedFossilIds.value.indexOf(fossil.id)
  if (index >= 0) {
    selectedFossilIds.value = selectedFossilIds.value.filter((id) => id !== fossil.id)
  } else if (selectedFossilIds.value.length < resonatorSockets.value) {
    selectedFossilIds.value = [...selectedFossilIds.value, fossil.id]
  } else {
    ElMessage.warning(`当前共振器最多装入 ${resonatorSockets.value} 枚化石`)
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
    if (!options?.bases?.length) return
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
  } catch (error) {
    ElMessage.error(error?.message || '无法配置觉醒者供体')
  }
}

async function clearDonor() {
  try {
    await store.clearAwakenerDonor()
  } catch (error) {
    ElMessage.error(error?.message || '无法清除供体')
  }
}

async function resetForSession({ baseId, itemLevel }) {
  selectedFossilIds.value = []
  donorForm.baseId = baseId || ''
  donorForm.itemLevel = itemLevel || 86
  donorTierKey.value = ''
  if (store.activeTab === 'influence') {
    await prepareDonorOptions()
  }
}

defineExpose({ resetForSession })
</script>

<style scoped lang="less">
.action-panel {
  position: sticky;
  top: 10px;
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 10px 14px 14px; }
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.panel-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.panel-sub { color: var(--text-secondary); font-size: 12px; }
.foresee-hint { color: #b982f2; font-size: 12px; font-weight: 600; }

.craft-tabs :deep(.el-tabs__header) { margin-bottom: 10px; }
.section-note { margin: 0 0 8px; font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
.compact-alert { margin-bottom: 8px; }

/* Fixed-Slot Currency Stash */
.stash-container {
  display: grid;
  gap: 12px;
}
.stash-group {
  padding: 9px 10px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 7px;
  background: var(--el-fill-color-extra-light);

  &.is-corrupted-group {
    border-color: rgba(201, 65, 65, 0.35);
    background: color-mix(in srgb, #b83232 4%, var(--el-fill-color-extra-light));
  }
  &.is-dimmed-group {
    opacity: 0.82;
  }
}
.stash-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.stash-group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  b { color: var(--text-primary); font-weight: 600; }
  small { color: var(--text-secondary); font-size: 11px; }
}
.group-toggle-btn {
  padding: 1px 7px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
  &:hover { color: var(--brand-color); border-color: var(--brand-color); }
}

.stash-slot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(66px, 1fr));
  gap: 6px;
}
.stash-slot {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 7px 4px 6px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.14s ease, background-color 0.14s ease, transform 0.12s ease, box-shadow 0.14s ease;

  &:hover:not(.unavailable) {
    border-color: var(--slot-accent, var(--brand-color));
    background: var(--surface-hover);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--slot-accent, #c5a46d) 40%, transparent);
    transform: translateY(-1px);
  }
  &:active:not(.unavailable) {
    transform: translateY(0) scale(0.97);
  }
  &.destructive:not(.unavailable) {
    border-color: color-mix(in srgb, #c95a50 55%, var(--el-border-color));
  }
  &.is-hinekora:not(.unavailable) {
    border-color: rgba(199, 146, 234, 0.65);
    box-shadow: inset 0 0 10px rgba(199, 146, 234, 0.14);
  }
  &.unavailable {
    opacity: 0.36;
    cursor: not-allowed;
    .slot-icon-img { filter: grayscale(0.78); }
  }
}
.slot-icon-frame {
  position: relative;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
}
.slot-icon-img {
  width: 34px;
  height: 34px;
  object-fit: contain;
  pointer-events: none;
}
.slot-dot.estimate {
  position: absolute;
  top: -1px;
  right: -1px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #e09c44;
  border: 1px solid var(--surface-2);
}
.slot-label {
  font-size: 11px;
  line-height: 1.15;
  color: var(--text-regular);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* Shared Filters & Info Strips */
.filter-bar {
  display: grid;
  gap: 8px;
  align-items: center;
  margin-bottom: 10px;
}
.essence-filters { grid-template-columns: minmax(0, 1fr) 125px auto; }
.bench-group-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.bench-filters { grid-template-columns: minmax(0, 1fr) 110px; }
.fossil-filters { grid-template-columns: minmax(0, 1fr) auto; }
.harvest-filters { grid-template-columns: minmax(0, 1fr) 145px auto; }

.info-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
  > div { display: grid; gap: 2px; }
  b { font-size: 12px; color: var(--text-primary); }
  small { font-size: 11px; color: var(--text-secondary); }
}

/* Craft Cards */
.card-grid {
  display: grid;
  gap: 7px;
  max-height: 580px;
  overflow: auto;
  padding-right: 3px;
  &.cols-1 { grid-template-columns: 1fr; }
  &.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.craft-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-bg-color);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover:not(.disabled) {
    border-color: var(--brand-color);
    background: var(--surface-hover);
  }
  &.destructive:not(.disabled) { border-color: color-mix(in srgb, #c46258 60%, var(--el-border-color)); }
  &.meta:not(.disabled) { border-color: #7c70b8; }
  &.remove:not(.disabled) { border-color: #b76b61; }
  &.socket:not(.disabled) { border-color: #5b8cb5; }
  &.selected {
    border-color: #9b7ee6;
    background: color-mix(in srgb, #8876bc 14%, var(--el-bg-color));
  }
  &.disabled {
    opacity: 0.44;
    cursor: not-allowed;
  }
  &.unsupported { border-style: dashed; }
}
.icon-craft-card {
  flex-direction: row;
  align-items: flex-start;
  gap: 9px;
}
.card-orb-icon {
  width: 32px;
  height: 32px;
  object-fit: contain;
  flex-shrink: 0;
  margin-top: 2px;
}
.icon-card-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.craft-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  strong { font-size: 13px; color: var(--brand-color); min-width: 0; overflow-wrap: anywhere; }
}
.card-head-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.card-tag {
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--el-fill-color);
  color: var(--text-secondary);
  font-size: 10px;
  font-style: normal;
  white-space: nowrap;
  &.warn { background: rgba(210, 154, 80, 0.2); color: var(--el-color-warning); }
  &.danger { background: rgba(213, 108, 104, 0.2); color: var(--el-color-danger); }
}
.mod-highlight {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: #8f9eff;
  white-space: pre-line;
}
.card-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.38;
  color: var(--text-regular);
  white-space: pre-line;
}
.craft-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.cost-line { font-size: 11px; color: var(--text-secondary); }
.prob-line { font-size: 11px; color: var(--brand-color); }
.reason-line { font-size: 11px; color: var(--el-color-danger); }

.material-icon { width: 32px; height: 32px; flex: none; object-fit: contain; }
.material-icon + strong { flex: 1; }
.socket-icon { width: 22px; height: 22px; object-fit: contain; vertical-align: middle; }
.resonator-builder :deep(.el-radio-button__inner) { padding: 4px 7px; }

/* Resonator */
.resonator-builder {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 9px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
  .selection-reason { grid-column: 1 / -1; color: var(--el-color-danger); font-size: 11px; }
}
.fossil-slots {
  grid-row: 2;
  grid-column: 1 / -1;
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  span {
    min-width: 56px;
    padding: 4px 7px;
    border: 1px dashed var(--el-border-color);
    border-radius: 4px;
    color: var(--text-secondary);
    text-align: center;
    font-size: 11px;
    &.filled { border-style: solid; border-color: #8f78cc; color: #b7a2f0; }
  }
}

/* Unveil */
.unveil-panel {
  display: grid;
  gap: 10px;
  margin-top: 12px;
  padding: 11px 12px;
  border: 1px solid #7c5fa1;
  border-radius: 7px;
  background: color-mix(in srgb, #7c5fa1 9%, var(--el-bg-color));
}
.unveil-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  > div { display: grid; gap: 3px; }
  small { color: var(--text-secondary); font-size: 11px; }
}
.unveil-lock-cta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.unveil-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.unveil-option {
  display: grid;
  gap: 5px;
  padding: 10px;
  border: 1px solid #7c5fa1;
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  strong { display: grid; gap: 2px; font-size: 12px; color: #cbb1f0; span { color: #9c84c8; font-size: 10px; } }
  p { min-height: 36px; margin: 0; font-size: 12px; color: #9aa8ff; white-space: pre-line; }
  small { color: var(--text-secondary); font-size: 11px; }
  > em { color: #cbb1f0; font-style: normal; font-size: 11px; text-align: right; }
  &:hover:not(:disabled) { border-color: #c2a4eb; transform: translateY(-1px); }
  &:disabled { opacity: 0.5; cursor: not-allowed; }
}
.tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 3px;
  i { padding: 1px 5px; border-radius: 3px; background: #263f54; color: #c5e7ff; font-size: 10px; font-style: normal; }
}

/* Awakener Donor */
.donor-builder {
  display: grid;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.donor-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  > div { display: grid; gap: 2px; }
  b { font-size: 12px; }
  small { color: var(--text-secondary); font-size: 11px; }
}
.donor-form {
  display: grid;
  grid-template-columns: 1fr 90px 100px minmax(160px, 1.4fr) auto;
  gap: 6px;
  :deep(.el-input-number) { width: 100%; }
}
.donor-preview {
  display: grid;
  gap: 4px;
  padding: 9px 11px;
  border: 1px solid #a88649;
  border-radius: 5px;
  background: #14120e;
  color: #ddd;
  font-size: 12px;
  > b { color: #e8c776; }
  > span { color: #9c988e; font-size: 11px; }
  div { margin-top: 3px; padding-top: 5px; border-top: 1px solid #352e22; }
  p { margin: 2px 0 0; color: #9daaff; }
}

/* Beast heading */
.beast-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.beast-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  label { font-size: 12px; color: var(--text-secondary); }
}

/* Game Tooltip Popover Content */
.game-tooltip {
  display: grid;
  gap: 6px;
  font-size: 12px;
  line-height: 1.45;
}
.gt-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.gt-icon { width: 28px; height: 28px; object-fit: contain; flex-shrink: 0; }
.gt-title-col {
  display: grid;
  gap: 3px;
  strong { font-size: 13px; color: var(--brand-color); }
}
.gt-badges { display: flex; gap: 4px; flex-wrap: wrap; }
.gt-badge {
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10px;
  &.estimate { background: rgba(224, 156, 68, 0.2); color: #e09c44; }
  &.danger { background: rgba(213, 108, 104, 0.2); color: #e06d69; }
}
.gt-desc { margin: 0; color: var(--text-primary); white-space: pre-line; }
.gt-meta {
  display: grid;
  gap: 3px;
  font-size: 11px;
  color: var(--text-secondary);
  b { color: var(--text-regular); }
}
.gt-model-note {
  padding: 4px 6px;
  border-radius: 4px;
  background: rgba(230, 162, 60, 0.12);
  border: 1px solid rgba(230, 162, 60, 0.35);
  color: var(--text-regular);
  font-size: 11px;
  line-height: 1.45;
}
.gt-error {
  padding: 5px 7px;
  border-radius: 4px;
  background: rgba(213, 108, 104, 0.14);
  color: var(--el-color-danger);
  font-size: 11px;
}
.gt-hinekora {
  display: grid;
  gap: 4px;
  margin-top: 2px;
  padding: 7px 8px;
  border: 1px solid rgba(180, 127, 232, 0.55);
  border-radius: 5px;
  background: rgba(157, 112, 208, 0.1);
}
.gt-hinekora-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  b { color: #cf9cff; font-size: 11px; }
  span { color: var(--text-secondary); font-size: 10px; }
}
.gt-prev-summary { font-size: 11px; color: var(--text-primary); font-weight: 600; }
.gt-prev-line { font-size: 11px; color: var(--text-regular); &.vaal { color: #e37272; } }
.gt-prev-affixes {
  font-size: 11px;
  .gt-prev-rarity { color: var(--brand-color); margin-bottom: 2px; }
  ul { margin: 0; padding-left: 14px; color: #9eaaff; }
}
.gt-prev-err { font-size: 11px; color: var(--text-secondary); }

@media (max-width: 1100px) {
  .action-panel { position: static; }
  .donor-form { grid-template-columns: 1fr 90px 100px; }
  .donor-form > :nth-child(4) { grid-column: 1 / 3; }
}
@media (max-width: 650px) {
  .card-grid.cols-2,
  .unveil-options,
  .essence-filters,
  .bench-filters,
  .harvest-filters,
  .donor-form { grid-template-columns: 1fr; }
  .donor-form > :nth-child(4) { grid-column: auto; }
  .resonator-builder { grid-template-columns: 1fr; }
}
</style>
