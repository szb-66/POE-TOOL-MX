<template>
  <section
    v-if="entry"
    class="market-panel"
    :class="{ 'is-compact': compact }"
    :aria-label="panelTitle"
    @click.stop
  >
    <!-- 顶栏：标题 / 时间戳 / 刷新 / 市集直达 / 收起 -->
    <header class="market-panel__head">
      <div class="market-panel__title-row">
        <span class="market-panel__title">{{ panelTitle }}</span>
        <span v-if="updatedLabel" class="market-panel__time">{{ updatedLabel }}</span>
        <span v-if="entry.result?.fromCache" class="market-panel__badge market-panel__badge--muted">
          {{ isEn ? 'Cached' : '缓存' }}
        </span>
        <span v-if="entry.result?.partial" class="market-panel__badge market-panel__badge--warn">
          {{ isEn ? 'Partial' : '局部结果' }}
        </span>
      </div>

      <div class="market-panel__head-actions">
        <el-button
          v-if="topLevelTradeUrl"
          link
          size="small"
          class="market-link-btn"
          @click="handleOpenUrl(topLevelTradeUrl)"
        >
          {{ isEn ? 'Trade ↗' : '市集 ↗' }}
        </el-button>
        <el-button
          v-if="canRefresh && canResumePartial && entry.status !== 'loading' && entry.status !== 'error'"
          link
          type="primary"
          size="small"
          @click="handleRetryOrResume"
        >
          <span>{{ isEn ? 'Continue' : '继续' }}</span>
        </el-button>
        <el-button
          v-if="canRefresh"
          link
          size="small"
          :disabled="entry.status === 'loading'"
          @click="handleRefresh"
        >
          <el-icon><Refresh /></el-icon>
          <span>{{ isEn ? 'Refresh' : '刷新' }}</span>
        </el-button>
        <el-button
          link
          size="small"
          class="market-close-btn"
          @click="handleClose"
        >
          <el-icon><Close /></el-icon>
          <span>{{ isEn ? 'Hide' : '收起' }}</span>
        </el-button>
      </div>
    </header>

    <!-- #20.4 同势力稀有套装专属 6 老势力快捷切换条 -->
    <div v-if="effectiveStrategyId === 'ch20_influenced_set'" class="influence-bar">
      <span class="influence-bar__label">{{ isEn ? 'Quick pick:' : '单势力独查：' }}</span>
      <el-button
        size="small"
        :type="!entry.specificInfluence ? 'primary' : ''"
        :plain="Boolean(entry.specificInfluence)"
        class="influence-bar__btn"
        @click="handleRunInfluence('')"
      >
        {{ isEn ? 'Auto Top 2' : '智能比价 Top 2' }}
      </el-button>
      <el-button
        v-for="inf in CLASSIC_INFLUENCES"
        :key="inf.key"
        size="small"
        :type="entry.specificInfluence === inf.key ? 'primary' : ''"
        :plain="entry.specificInfluence !== inf.key"
        class="influence-bar__btn"
        @click="handleRunInfluence(inf.key)"
      >
        {{ isEn ? inf.nameEn : inf.nameCn }}
      </el-button>
    </div>

    <!-- 加载态：紧凑单行进度 + 细进度条 + 取消 -->
    <div v-if="entry.status === 'loading'" class="market-progress">
      <div class="market-progress__row">
        <span class="market-progress__text">
          {{ entry.progress?.message || (isEn ? 'Querying official trade...' : '正在查询官方市集实时挂单…') }}
        </span>
        <el-button
          size="small"
          plain
          type="warning"
          @click="handleCancel"
        >
          {{ isEn ? 'Cancel' : '取消' }}
        </el-button>
      </div>
      <el-progress
        :percentage="progressPercent"
        :indeterminate="!progressTotal"
        :stroke-width="3"
        :show-text="false"
      />
    </div>

    <!-- 异常态：未登录引导 / 429 倒计时 / 其他错误重试 -->
    <div v-if="entry.status === 'error' && entry.error" class="market-error" :class="`is-${errorKind}`">
      <el-icon class="market-error__icon"><WarningFilled /></el-icon>
      <span class="market-error__msg">{{ errorDisplayMessage }}</span>
      <div class="market-error__actions">
        <el-button
          v-if="entry.error.code === 'NOT_LOGGED_IN'"
          type="primary"
          size="small"
          plain
          @click="emit('open-login')"
        >
          {{ isEn ? 'Log In' : '登录官网' }}
        </el-button>
        <el-button
          v-else
          size="small"
          plain
          class="market-error__retry-btn"
          :type="useContinueButton ? 'primary' : ''"
          :disabled="retryCountdownSec > 0"
          @click="handleRetryOrResume"
        >
          {{ errorActionLabel }}
        </el-button>
      </div>
    </div>

    <!-- 结果正文：支持实时局部结果与最终结果 -->
    <div v-if="displayResult" class="market-body">
      <!-- 避坑/配方短提醒 -->
      <div v-if="pitfallText" class="market-notice market-notice--warn">
        <el-icon class="market-notice__icon"><Warning /></el-icon>
        <span>{{ pitfallText }}</span>
      </div>

      <!-- 1. A 类：#20.2 / #20.3 配方对比 -->
      <template v-if="resultViewKind === 'recipes'">
        <div
          v-for="(recipe, idx) in visibleRecipes"
          :key="recipe.id"
          class="recipe-block"
          :class="{ 'is-top': idx === 0 }"
        >
          <div class="recipe-block__head">
            <span class="rank-pill" :class="{ 'is-top': idx === 0 }">
              {{ idx === 0 ? (isEn ? '#1 Best' : '#1 推荐') : `#${idx + 1}` }}
            </span>
            <span class="recipe-block__title">{{ isEn ? (recipe.titleEn || recipe.titleCn) : (recipe.titleCn || recipe.titleEn) }}</span>
            <span class="price-total" :class="{ 'is-missing': recipe.totalChaos == null }">
              {{ recipe.totalChaos != null ? `~${formatChaos(recipe.totalChaos)} C` : (isEn ? 'Out of stock' : '暂无在售') }}
            </span>
          </div>

          <p v-if="recipe.formulaCn || recipe.formulaEn" class="recipe-block__formula">
            {{ isEn ? (recipe.formulaEn || recipe.formulaCn) : (recipe.formulaCn || recipe.formulaEn) }}
          </p>

          <div class="part-list">
            <div
              v-for="part in recipe.parts || []"
              :key="`${recipe.id}:${part.id}`"
              class="part-row-wrap"
            >
              <div class="part-row">
                <div class="part-row__info">
                  <span class="part-row__name">
                    {{ isEn ? (part.nameEn || part.nameCn) : (part.nameCn || part.nameEn) }}
                  </span>
                  <span v-if="part.quantity > 1" class="part-row__qty">×{{ part.quantity }}</span>
                  <span v-if="part.suspectedPriceFix" class="part-row__hint">
                    {{ isEn ? 'Skipped likely price-fix' : '已跳过疑似钓鱼单' }}
                  </span>
                  <span v-else-if="part.lowSupply" class="part-row__hint">
                    {{ isEn ? 'Low supply' : '货源偏紧' }}
                  </span>
                </div>

                <div class="part-row__ops">
                  <span class="part-row__price">
                    {{ formatPartPrice(part) }}
                  </span>

                  <el-button
                    v-if="pickPrimaryListing(part.listings)"
                    type="primary"
                    plain
                    size="small"
                    class="market-tp-btn"
                    :loading="isTeleporting(pickPrimaryListing(part.listings))"
                    :disabled="Boolean(store.teleportingListingId) && !isTeleporting(pickPrimaryListing(part.listings))"
                    @click="handleTeleport(pickPrimaryListing(part.listings))"
                  >
                    {{ isEn ? 'Hideout' : '去藏身处' }}
                  </el-button>

                  <el-button
                    v-if="(part.listings || []).length > 1"
                    text
                    size="small"
                    class="market-expand-btn"
                    @click="toggleListings(`${recipe.id}:${part.id}`)"
                  >
                    {{ isEn ? `${part.listings.length} offers` : `${part.listings.length} 条挂单` }}
                    <el-icon class="expand-caret" :class="{ 'is-open': isListingsOpen(`${recipe.id}:${part.id}`) }">
                      <ArrowDown />
                    </el-icon>
                  </el-button>

                  <el-button
                    v-if="part.tradeUrl"
                    link
                    size="small"
                    class="market-link-btn"
                    @click="handleOpenUrl(part.tradeUrl)"
                  >
                    {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                  </el-button>
                </div>
              </div>

              <!-- 展开的前 5 条卖家备选挂单 -->
              <div v-if="isListingsOpen(`${recipe.id}:${part.id}`)" class="seller-listings">
                <div
                  v-for="(offer, oIdx) in (part.listings || []).slice(0, 5)"
                  :key="offer.listingId || oIdx"
                  class="seller-row"
                  :class="{ 'is-suspect': offer.isSuspectedPriceFix }"
                >
                  <span class="seller-row__idx">#{{ oIdx + 1 }}</span>
                  <span class="seller-row__price">{{ formatOfferPrice(offer) }}</span>
                  <span class="seller-row__seller">{{ offer.sellerName || '-' }}</span>
                  <span v-if="offer.isSuspectedPriceFix" class="seller-row__tag">
                    {{ isEn ? 'Price-fix?' : '疑似钓鱼' }}
                  </span>
                  <el-button
                    v-if="offer.canTeleport"
                    type="primary"
                    plain
                    size="small"
                    class="market-tp-btn market-tp-btn--sub"
                    :loading="isTeleporting(offer)"
                    :disabled="Boolean(store.teleportingListingId) && !isTeleporting(offer)"
                    @click="handleTeleport(offer)"
                  >
                    {{ isEn ? 'Hideout' : '去藏身处' }}
                  </el-button>
                </div>
              </div>
            </div>

            <div v-if="npcNoteForRecipe(recipe.id)" class="npc-note">
              <span class="npc-note__tag">{{ isEn ? 'NPC / Self' : 'NPC 购买 / 自备' }}</span>
              <span>{{ npcNoteForRecipe(recipe.id) }}</span>
            </div>
          </div>
        </div>
      </template>

      <!-- 2. A 类：#20.4 同势力稀有套装（Top 2 或单势力 8 槽位） -->
      <template v-else-if="resultViewKind === 'influenced_sets'">
        <div class="market-notice market-notice--info">
          <el-icon class="market-notice__icon"><InfoFilled /></el-icon>
          <span>
            {{ isEn
              ? 'Check vendor preview shows 1 Exalted Orb before accepting (same classic influence, Eldritch excluded, identified OK).'
              : '交易前请先核对商人预览窗是否显示整颗崇高石（全套同一经典老势力，古灵不算，已鉴定即可）。' }}
          </span>
        </div>

        <div
          v-for="(setItem, sIdx) in visibleSets"
          :key="setItem.influenceKey"
          class="recipe-block"
          :class="{ 'is-top': isTopRankedSet(setItem, sIdx) }"
        >
          <div class="recipe-block__head">
            <span
              class="rank-pill"
              :class="{
                'is-top': isTopRankedSet(setItem, sIdx),
                'is-partial': !isSetFullyQueried(setItem)
              }"
            >
              {{ setRankLabel(setItem, sIdx) }}
            </span>
            <span class="recipe-block__title">
              {{ isEn ? `${setItem.nameEn} Rare Set` : `${setItem.nameCn} 稀有全套` }}
            </span>
            <span class="set-slot-count">
              {{ isEn ? `${setItem.queriedSlots}/${setItem.totalSlots} slots` : `已查 ${setItem.queriedSlots}/${setItem.totalSlots} 槽位` }}
            </span>
            <span class="price-total">
              {{ setItem.totalChaos != null ? `~${formatChaos(setItem.totalChaos)} C` : '-' }}
            </span>
          </div>

          <div class="part-list">
            <div
              v-for="slot in setItem.slots || []"
              :key="`${setItem.influenceKey}:${slot.slotId}`"
              class="part-row-wrap"
            >
              <div class="part-row">
                <div class="part-row__info">
                  <span class="part-row__name">
                    {{ isEn ? (slot.labelEn || slot.labelCn) : (slot.labelCn || slot.labelEn) }}
                  </span>
                  <span v-if="slot.suspectedPriceFix" class="part-row__hint">
                    {{ isEn ? 'Skipped price-fix' : '已跳钓鱼单' }}
                  </span>
                </div>

                <div class="part-row__ops">
                  <span class="part-row__price">{{ formatPartPrice(slot) }}</span>

                  <el-button
                    v-if="pickPrimaryListing(slot.listings)"
                    type="primary"
                    plain
                    size="small"
                    class="market-tp-btn"
                    :loading="isTeleporting(pickPrimaryListing(slot.listings))"
                    :disabled="Boolean(store.teleportingListingId) && !isTeleporting(pickPrimaryListing(slot.listings))"
                    @click="handleTeleport(pickPrimaryListing(slot.listings))"
                  >
                    {{ isEn ? 'Hideout' : '去藏身处' }}
                  </el-button>

                  <el-button
                    v-if="(slot.listings || []).length > 1"
                    text
                    size="small"
                    class="market-expand-btn"
                    @click="toggleListings(`${setItem.influenceKey}:${slot.slotId}`)"
                  >
                    {{ isEn ? `${slot.listings.length} offers` : `${slot.listings.length} 条挂单` }}
                    <el-icon class="expand-caret" :class="{ 'is-open': isListingsOpen(`${setItem.influenceKey}:${slot.slotId}`) }">
                      <ArrowDown />
                    </el-icon>
                  </el-button>

                  <el-button
                    v-if="slot.tradeUrl"
                    link
                    size="small"
                    class="market-link-btn"
                    @click="handleOpenUrl(slot.tradeUrl)"
                  >
                    {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                  </el-button>
                </div>
              </div>

              <div v-if="isListingsOpen(`${setItem.influenceKey}:${slot.slotId}`)" class="seller-listings">
                <div
                  v-for="(offer, oIdx) in (slot.listings || []).slice(0, 5)"
                  :key="offer.listingId || oIdx"
                  class="seller-row"
                  :class="{ 'is-suspect': offer.isSuspectedPriceFix }"
                >
                  <span class="seller-row__idx">#{{ oIdx + 1 }}</span>
                  <span class="seller-row__price">{{ formatOfferPrice(offer) }}</span>
                  <span class="seller-row__seller">{{ offer.sellerName || '-' }}</span>
                  <span v-if="offer.isSuspectedPriceFix" class="seller-row__tag">
                    {{ isEn ? 'Price-fix?' : '疑似钓鱼' }}
                  </span>
                  <el-button
                    v-if="offer.canTeleport"
                    type="primary"
                    plain
                    size="small"
                    class="market-tp-btn market-tp-btn--sub"
                    :loading="isTeleporting(offer)"
                    :disabled="Boolean(store.teleportingListingId) && !isTeleporting(offer)"
                    @click="handleTeleport(offer)"
                  >
                    {{ isEn ? 'Hideout' : '去藏身处' }}
                  </el-button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 剪枝淘汰的其他老势力一览（点击可独查） -->
        <div v-if="prunedInfluences.length > 0" class="pruned-strip">
          <span class="pruned-strip__label">{{ isEn ? 'Screened out (click to inspect):' : '已初筛淘汰（点击可独查）：' }}</span>
          <el-button
            v-for="p in prunedInfluences"
            :key="p.influenceKey"
            link
            size="small"
            class="pruned-strip__btn"
            @click="handleRunInfluence(p.influenceKey)"
          >
            {{ isEn ? p.nameEn : p.nameCn }}
            <template v-if="p.slots?.[0]?.robustChaos != null">
              ({{ isEn ? 'Amulet' : '项链' }} {{ formatChaos(p.slots[0].robustChaos) }}C)
            </template>
          </el-button>
        </div>
      </template>

      <!-- 3. A 类：N 选 K 清单（腐化命运卡 / #23 传奇图 / #25.3 污秽通货 / #28/#34/#39 首领门票 / #15 通货 / #22 内脏） -->
      <template v-else-if="resultViewKind === 'pick_list'">
        <div v-if="pickSummaryLine" class="pick-summary">
          {{ pickSummaryLine }}
        </div>

        <div class="part-list">
          <div
            v-for="(item, idx) in visiblePickItems"
            :key="item.subId || item.id || idx"
            class="part-row-wrap"
          >
            <div class="part-row" :class="{ 'is-skip': item.recommendedAction === 'skip' }">
              <div class="part-row__info">
                <span v-if="item.recommendedAction" class="action-pill" :class="`is-${item.recommendedAction}`">
                  {{ item.recommendedAction === 'buy' ? (isEn ? 'Buy' : '推荐补') : (isEn ? 'Skip' : '跳过') }}
                </span>
                <span class="part-row__name">
                  {{ isEn ? (item.nameEn || item.nameCn) : (item.nameCn || item.nameEn) }}
                </span>
                <span v-if="itemExtraMeta(item)" class="part-row__hint">{{ itemExtraMeta(item) }}</span>
                <span v-if="item.suspectedPriceFix" class="part-row__hint">
                  {{ isEn ? 'Skipped price-fix' : '已跳钓鱼单' }}
                </span>
              </div>

              <div class="part-row__ops">
                <span class="part-row__price">{{ formatPickItemPrice(item) }}</span>

                <el-button
                  v-if="pickPrimaryListing(item.listings)"
                  type="primary"
                  plain
                  size="small"
                  class="market-tp-btn"
                  :loading="isTeleporting(pickPrimaryListing(item.listings))"
                  :disabled="Boolean(store.teleportingListingId) && !isTeleporting(pickPrimaryListing(item.listings))"
                  @click="handleTeleport(pickPrimaryListing(item.listings))"
                >
                  {{ isEn ? 'Hideout' : '去藏身处' }}
                </el-button>

                <el-button
                  v-if="(item.listings || []).length > 1"
                  text
                  size="small"
                  class="market-expand-btn"
                  @click="toggleListings(`pick:${item.subId || item.id || idx}`)"
                >
                  {{ isEn ? `${item.listings.length} offers` : `${item.listings.length} 条挂单` }}
                  <el-icon class="expand-caret" :class="{ 'is-open': isListingsOpen(`pick:${item.subId || item.id || idx}`) }">
                    <ArrowDown />
                  </el-icon>
                </el-button>

                <el-button
                  v-if="item.tradeUrl"
                  link
                  size="small"
                  class="market-link-btn"
                  @click="handleOpenUrl(item.tradeUrl)"
                >
                  {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                </el-button>
              </div>
            </div>

            <!-- Boss 多门票子行（#28 / #34 / #39 / 恐惧多碎片首领；单门票已提至主行避免重复） -->
            <div
              v-if="Array.isArray(item.tickets) && item.tickets.length > 0 && !(effectiveStrategyId === 'maven_invitation_missing' && item.tickets.length === 1)"
              class="ticket-sublist"
            >
              <div
                v-for="t in item.tickets"
                :key="`${item.subId}:${t.itemKey}`"
                class="ticket-row"
              >
                <span class="ticket-row__name">
                  {{ isEn ? (t.nameEn || t.nameCn) : (t.nameCn || t.nameEn) }}
                  <em v-if="t.quantity > 1" class="ticket-row__qty">×{{ t.quantity }}</em>
                </span>
                <span class="ticket-row__price">
                  {{ t.totalChaos != null
                    ? `${formatChaos(t.totalChaos)} C`
                    : (t.l1TotalChaos != null ? `~${formatChaos(t.l1TotalChaos)} C` : '') }}
                </span>
                <el-button
                  v-if="pickPrimaryListing(t.listings)"
                  type="primary"
                  plain
                  size="small"
                  class="market-tp-btn market-tp-btn--sub"
                  :loading="isTeleporting(pickPrimaryListing(t.listings))"
                  :disabled="Boolean(store.teleportingListingId) && !isTeleporting(pickPrimaryListing(t.listings))"
                  @click="handleTeleport(pickPrimaryListing(t.listings))"
                >
                  {{ isEn ? 'Hideout' : '去藏身处' }}
                </el-button>
                <el-button
                  v-if="t.tradeUrl"
                  link
                  size="small"
                  class="market-link-btn"
                  @click="handleOpenUrl(t.tradeUrl)"
                >
                  {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                </el-button>
              </div>
            </div>

            <!-- 单条目展开的 Top 5 挂单 -->
            <div v-if="isListingsOpen(`pick:${item.subId || item.id || idx}`)" class="seller-listings">
              <div
                v-for="(offer, oIdx) in (item.listings || []).slice(0, 5)"
                :key="offer.listingId || oIdx"
                class="seller-row"
                :class="{ 'is-suspect': offer.isSuspectedPriceFix }"
              >
                <span class="seller-row__idx">#{{ oIdx + 1 }}</span>
                <span class="seller-row__price">{{ formatOfferPrice(offer) }}</span>
                <span class="seller-row__seller">{{ offer.sellerName || '-' }}</span>
                <span v-if="offer.isSuspectedPriceFix" class="seller-row__tag">
                  {{ isEn ? 'Price-fix?' : '疑似钓鱼' }}
                </span>
                <el-button
                  v-if="offer.canTeleport"
                  type="primary"
                  plain
                  size="small"
                  class="market-tp-btn market-tp-btn--sub"
                  :loading="isTeleporting(offer)"
                  :disabled="Boolean(store.teleportingListingId) && !isTeleporting(offer)"
                  @click="handleTeleport(offer)"
                >
                  {{ isEn ? 'Hideout' : '去藏身处' }}
                </el-button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- 4. B 类单品 / 丝线 / 耗材挂单列表 -->
      <template v-else-if="resultViewKind === 'single_item' && singleItem">
        <div class="single-summary">
          <span class="single-summary__name">
            {{ isEn ? (singleItem.nameEn || singleItem.nameCn) : (singleItem.nameCn || singleItem.nameEn) }}
            <em v-if="singleItem.quantity > 1" class="part-row__qty">×{{ singleItem.quantity }}</em>
          </span>
          <span class="price-total">
            {{ singleItem.robustChaos != null
              ? `~${formatChaos(singleItem.robustChaos)} C`
              : (isEn ? 'No listings' : '暂无在售挂单') }}
          </span>
          <span v-if="singleItem.suspectedPriceFix" class="part-row__hint">
            {{ isEn ? 'Skipped likely price-fix' : '已跳过疑似钓鱼单' }}
          </span>
        </div>

        <div v-if="(singleItem.listings || []).length > 0" class="seller-listings is-flat">
          <div
            v-for="(offer, oIdx) in (singleItem.listings || []).slice(0, 5)"
            :key="offer.listingId || oIdx"
            class="seller-row"
            :class="{ 'is-suspect': offer.isSuspectedPriceFix }"
          >
            <span class="seller-row__idx">#{{ oIdx + 1 }}</span>
            <span class="seller-row__price">{{ formatOfferPrice(offer) }}</span>
            <span class="seller-row__seller">{{ offer.sellerName || '-' }}</span>
            <span v-if="offer.isSuspectedPriceFix" class="seller-row__tag">
              {{ isEn ? 'Price-fix?' : '疑似钓鱼' }}
            </span>
            <el-button
              v-if="offer.canTeleport"
              type="primary"
              plain
              size="small"
              class="market-tp-btn market-tp-btn--sub"
              :loading="isTeleporting(offer)"
              :disabled="Boolean(store.teleportingListingId) && !isTeleporting(offer)"
              @click="handleTeleport(offer)"
            >
              {{ isEn ? 'Hideout' : '去藏身处' }}
            </el-button>
          </div>
        </div>
        <div v-else class="single-empty">
          {{ isEn ? 'No active instant-buyout listings found. Open Trade page to adjust filters.' : '当前无匹配在售挂单，可点击右上角「市集 ↗」放宽条件查看。' }}
        </div>
      </template>
    </div>
  </section>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, Close, InfoFilled, Refresh, Warning, WarningFilled } from '@element-plus/icons-vue'
import { CLASSIC_INFLUENCES, CHALLENGE_STRATEGY_SPECS } from '../../../../shared/challengeMarketSpecs.js'
import { useChallengesStore } from '@/stores/challenges.js'

const props = defineProps({
  queryKey: {
    type: String,
    required: true
  },
  strategyId: {
    type: String,
    default: ''
  },
  specId: {
    type: String,
    default: ''
  },
  title: {
    type: String,
    default: ''
  },
  compact: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['open-login'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')
const expandedListingRows = ref({})
const nowMs = ref(Date.now())
let countdownTimer = null

function stopCountdownTimer() {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

onUnmounted(() => {
  stopCountdownTimer()
})

const entry = computed(() => store.getMarketEntry(props.queryKey))
const effectiveStrategyId = computed(() => props.strategyId || entry.value?.strategyId || '')
const effectiveSpecId = computed(() => props.specId || entry.value?.specId || '')

const displayResult = computed(() => (
  entry.value?.result || entry.value?.progress?.partialResult || null
))

const panelTitle = computed(() => {
  if (props.title) return props.title
  const spec = effectiveStrategyId.value ? CHALLENGE_STRATEGY_SPECS[effectiveStrategyId.value] : null
  if (spec) return isEn.value ? spec.titleEn : spec.titleCn
  const item = displayResult.value?.item
  if (item) return isEn.value ? (item.nameEn || item.nameCn) : (item.nameCn || item.nameEn)
  return isEn.value ? 'Live Trade Check' : '实时市集比价'
})

const updatedLabel = computed(() => {
  const raw = entry.value?.updatedAt
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return isEn.value ? `Updated ${hh}:${mm}` : `更新于 ${hh}:${mm}`
})

const canRefresh = computed(() => {
  if (!effectiveStrategyId.value && !effectiveSpecId.value) return false
  return !CHALLENGE_STRATEGY_SPECS[effectiveStrategyId.value]?.l1Only
})

const singleItem = computed(() => displayResult.value?.item || null)

const topLevelTradeUrl = computed(() => (
  singleItem.value?.tradeUrl || displayResult.value?.tradeUrl || ''
))

const progressTotal = computed(() => Number(entry.value?.progress?.total) || 0)
const progressPercent = computed(() => {
  const total = progressTotal.value
  if (!total) return 40
  const cur = Number(entry.value?.progress?.current) || 0
  return Math.max(5, Math.min(100, Math.round((cur / total) * 100)))
})

const canResumePartial = computed(() => Boolean(
  entry.value?.result?.partial || entry.value?.progress?.partialResult
))

const isRateLimitedError = computed(() => entry.value?.error?.code === 'RATE_LIMITED')

const useContinueButton = computed(() => Boolean(canResumePartial.value || isRateLimitedError.value))

const retryAvailableAt = computed(() => {
  const ts = Number(entry.value?.error?.retryAvailableAt)
  return Number.isFinite(ts) && ts > 0 ? ts : null
})

const retryCountdownSec = computed(() => {
  if (!retryAvailableAt.value) return 0
  const diff = retryAvailableAt.value - nowMs.value
  return diff > 0 ? Math.ceil(diff / 1000) : 0
})

watch(
  retryAvailableAt,
  (targetTs) => {
    stopCountdownTimer()
    nowMs.value = Date.now()
    if (!targetTs || targetTs <= nowMs.value) return
    countdownTimer = setInterval(() => {
      nowMs.value = Date.now()
      if (nowMs.value >= targetTs) {
        stopCountdownTimer()
      }
    }, 250)
  },
  { immediate: true }
)

const errorActionLabel = computed(() => {
  if (useContinueButton.value) {
    if (retryCountdownSec.value > 0) {
      return isEn.value ? `Continue (${retryCountdownSec.value}s)` : `继续 (${retryCountdownSec.value}s)`
    }
    return isEn.value ? 'Continue' : '继续'
  }
  return isEn.value ? 'Retry' : '重试'
})

const errorKind = computed(() => {
  const code = entry.value?.error?.code
  if (code === 'NOT_LOGGED_IN' || code === 'RATE_LIMITED') return 'warn'
  return 'danger'
})

const errorDisplayMessage = computed(() => {
  const err = entry.value?.error
  if (!err) return ''
  if (err.code === 'RATE_LIMITED' && err.retryAfter) {
    if (retryCountdownSec.value > 0) {
      if (canResumePartial.value) {
        return isEn.value
          ? 'Official trade rate-limited. Wait for countdown then click Continue (completed slots are cached).'
          : '官方市集触发频率限制，请等待倒计时结束后点击「继续」（已完成部分已保留，无需重查）。'
      }
      return isEn.value
        ? 'Official trade rate-limited. Wait for countdown then click Continue.'
        : '官方市集触发频率限制，请等待倒计时结束后点击「继续」。'
    }
    if (canResumePartial.value) {
      return isEn.value
        ? 'Rate-limit cooldown finished. Click Continue to fetch remaining slots (completed slots preserved).'
        : '限流冷却已结束，点击「继续」补查剩余部分（已完成部分已保留）。'
    }
    return isEn.value
      ? 'Rate-limit cooldown finished. Click Continue to query again.'
      : '限流冷却已结束，可点击「继续」重新查询。'
  }
  return err.message
})

const pitfallText = computed(() => {
  const res = displayResult.value
  if (!res) return ''
  if (isEn.value) return res.pitfallNoteEn || res.pitfallWarning || ''
  return res.pitfallNoteCn || res.pitfallWarning || ''
})

const resultViewKind = computed(() => {
  const res = displayResult.value
  if (!res) return ''
  if (Array.isArray(res.recipes)) return 'recipes'
  if (Array.isArray(res.sets)) return 'influenced_sets'
  if (res.item) return 'single_item'
  if (Array.isArray(res.items)) return 'pick_list'
  return ''
})

const visibleRecipes = computed(() => (displayResult.value?.recipes || []).slice(0, 3))
const visibleSets = computed(() => (displayResult.value?.sets || []).slice(0, 2))
const prunedInfluences = computed(() => displayResult.value?.prunedOutInfluences || [])

function isSetFullyQueried(setItem) {
  const total = Number(setItem?.totalSlots) || 0
  const queried = Number(setItem?.queriedSlots) || 0
  return total > 0 && queried >= total
}

const allVisibleSetsFullyQueried = computed(() => (
  !displayResult.value?.partial &&
  visibleSets.value.length > 0 &&
  visibleSets.value.every((s) => isSetFullyQueried(s))
))

function isTopRankedSet(setItem, sIdx) {
  return sIdx === 0 && allVisibleSetsFullyQueried.value && isSetFullyQueried(setItem)
}

function setRankLabel(setItem, sIdx) {
  if (!isSetFullyQueried(setItem)) {
    return isEn.value ? 'Partial' : '部分已查'
  }
  if (allVisibleSetsFullyQueried.value) {
    return sIdx === 0 ? (isEn.value ? '#1 Best' : '#1 最便宜') : `#${sIdx + 1}`
  }
  return isEn.value ? 'Queried' : '已查完'
}
const visiblePickItems = computed(() => {
  const items = displayResult.value?.items || []
  if (effectiveStrategyId.value === 'ch23_unique_maps' || effectiveStrategyId.value === 'ch15_currency') {
    return items
  }
  return items.slice(0, 12)
})

const pickSummaryLine = computed(() => {
  const res = displayResult.value
  if (!res) return ''
  if (effectiveStrategyId.value === 'ch23_unique_maps') {
    return isEn.value
      ? `Need ${res.neededCount} more unique maps (skip the ${res.skipCount} most expensive).`
      : `还需补 ${res.neededCount} 张传奇图 · 建议跳过最贵 ${res.skipCount} 张`
  }
  if (effectiveStrategyId.value === 'ch39_uber_boss') {
    return isEn.value
      ? 'Defeating Lv85 Uber Pinnacles also satisfies matching #34 normal pinnacle picks.'
      : '先打 85 级终极巅峰可同步点亮 #34 对应普通巅峰，省一套普通门票'
  }
  if (effectiveStrategyId.value === 'ch19_25_corrupted_card') {
    if (res.allEmpty) {
      const probed = Number(res.probedCount) || (res.items || []).length
      return isEn.value
        ? `Checked ${probed} common corrupted div cards — no active listings right now. Open Trade ↗ to relax filters or buy via Faustus Currency Exchange.`
        : `已核验 ${probed} 张常见腐化命运卡，当前市集均无在售挂单（可点「市集 ↗」调整条件，或直接在游戏内浮士德通货交易所收购）`
    }
    const skipped = Number(res.skippedEmptyCount) || 0
    if (skipped > 0) {
      return isEn.value
        ? `Ranked from ${res.totalPoolCount || 109} corrupted-reward div cards (skipped ${skipped} out-of-stock · progresses #25.5 x15 & #19.2 x50).`
        : `从 ${res.totalPoolCount || 109} 张腐化奖励命运卡中优选（已自动跳过 ${skipped} 张市集无货卡 · 同时推进 #25.5 ×15 与 #19.2 ×50）`
    }
    return isEn.value
      ? `Ranked from ${res.totalPoolCount || 109} corrupted-reward div cards (progresses #25.5 x15 & #19.2 x50).`
      : `从 ${res.totalPoolCount || 109} 张腐化奖励命运卡中优选（同时推进 #25.5 ×15 与 #19.2 ×50）`
  }
  if (effectiveStrategyId.value === 'ch15_currency') {
    return isEn.value
      ? `Instant local ranking · need ${res.neededCount} more currencies (0 official API requests).`
      : `本地行情 0 请求秒排 · 还需补 ${res.neededCount} 种通货（点击「市集 ↗」直达）`
  }
  if (effectiveStrategyId.value === 'maven_invitation_missing') {
    const count = Number(res.missingCount) || 0
    const total = res.totalEstimatedChaos != null ? `~${formatChaos(res.totalEstimatedChaos)} C` : ''
    if (isEn.value) {
      return total
        ? `${count} missing target(s) · Est. total ${total} (claim free invitation from Kirac after witnessing)`
        : `${count} missing target(s) · Claim free invitation from Kirac after witnessing`
    }
    return total
      ? `本组未见证 ${count} 项 · 实价预估合计 ${total}（集齐见证后找藏身处奇拉克免费领邀约）`
      : `本组未见证 ${count} 项（集齐见证后找藏身处奇拉克免费领邀约）`
  }
  return ''
})

const NPC_RECIPE_NOTES = Object.freeze({
  hyrris_bite: {
    zh: '白色鲨齿箭袋 + 稀有黑曜护身符 + 1 机会石（NPC / 点金自备）',
    en: 'Normal Sharktooth Quiver + Rare Onyx Amulet + 1 Orb of Chance'
  },
  combat_focus: {
    zh: '2 枚不同单抗戒指（红玉/蓝玉/黄玉，第一章 NPC 直购）',
    en: '2 different resist rings (Ruby/Sapphire/Topaz from Act 1 NPC)'
  },
  duskdawn: { zh: '1 链结石', en: '1 Orb of Fusing' },
  the_retch: { zh: '1 链结石', en: '1 Orb of Fusing' },
  magna_eclipsis: { zh: '1 链结石', en: '1 Orb of Fusing' },
  arborix: { zh: '1 链结石', en: '1 Orb of Fusing' },
  influenced_onyx_amulet: {
    zh: '1 红 + 1 绿 + 1 蓝技能石（第一章 NPC 几颗知识卷轴直购）',
    en: '1 Red + 1 Green + 1 Blue skill gem (Act 1 NPC)'
  },
  influenced_phys_weapon: {
    zh: '1 磨刀石 + 1 魔法/稀有素布腰带',
    en: '1 Blacksmith\'s Whetstone + 1 Magic/Rare Rustic Sash'
  }
})

function npcNoteForRecipe(recipeId) {
  const entry = NPC_RECIPE_NOTES[recipeId]
  if (!entry) return ''
  return isEn.value ? entry.en : entry.zh
}

function formatChaos(val) {
  const n = Number(val)
  if (!Number.isFinite(n)) return '-'
  if (n >= 100) return String(Math.round(n))
  return n.toFixed(1).replace(/\.0$/, '')
}

function formatPartPrice(part) {
  if (!part) return '-'
  if (part.robustChaos != null) {
    return `${formatChaos(part.robustChaos)} C`
  }
  if (part.l1TotalChaos != null) {
    return `~${formatChaos(part.l1TotalChaos)} C`
  }
  return isEn.value ? 'N/A' : '暂无'
}

function formatPickItemPrice(item) {
  if (item.setChaos != null) return `${formatChaos(item.setChaos)} C/套`
  if (item.totalChaos != null) return `${formatChaos(item.totalChaos)} C`
  if (item.robustChaos != null) return `${formatChaos(item.robustChaos)} C`
  if (item.l1SetChaos != null) return `~${formatChaos(item.l1SetChaos)} C/套`
  if (item.l1TotalChaos != null) return `~${formatChaos(item.l1TotalChaos)} C`
  if (item.l1Chaos != null) return `~${formatChaos(item.l1Chaos)} C`
  if (item.tradeable === false) return isEn.value ? 'Self-farm' : '无门票'
  const isVerifiedEmpty = item.noListings === true ||
    item.verified === true ||
    (displayResult.value?.tier === 'L2' && item.verified !== false)
  if (isVerifiedEmpty) return isEn.value ? 'No listings' : '暂无挂单'
  return isEn.value ? 'N/A' : '待查'
}

function itemExtraMeta(item) {
  if (item.stackSize && (item.x15Chaos != null || item.l1X15Chaos != null)) {
    const x15 = item.x15Chaos ?? item.l1X15Chaos
    return isEn.value
      ? `${item.stackSize}/set · 15 sets ~${formatChaos(x15)}C`
      : `${item.stackSize}张/套 · 15套 ~${formatChaos(x15)}C`
  }
  if (item.stackSize && effectiveStrategyId.value === 'ch19_25_corrupted_card') {
    return isEn.value ? `${item.stackSize}/set` : `${item.stackSize}张/套`
  }
  if (item.quantity > 1 && (effectiveStrategyId.value === 'ch25_tainted_currency' || effectiveStrategyId.value === 'maven_invitation_missing')) {
    const unit = item.unitChaos ?? item.l1UnitChaos
    return unit != null ? `×${item.quantity}（单价 ${formatChaos(unit)}C）` : `×${item.quantity}`
  }
  if (item.noteCn || item.noteEn) {
    return isEn.value ? (item.noteEn || item.noteCn) : (item.noteCn || item.noteEn)
  }
  return ''
}

function formatOfferPrice(offer) {
  if (!offer) return '-'
  const currLabel = offer.currency === 'chaos'
    ? 'C'
    : (offer.currency === 'divine' ? 'D' : offer.currency)
  if (offer.currency !== 'chaos' && offer.chaosPrice != null) {
    return `${offer.amount} ${currLabel} (~${formatChaos(offer.chaosPrice)}C)`
  }
  return `${offer.amount} ${currLabel}`
}

function pickPrimaryListing(listings) {
  if (!Array.isArray(listings) || !listings.length) return null
  const teleportable = listings.filter((l) => l && l.canTeleport)
  if (!teleportable.length) return null
  if (teleportable[0].isSuspectedPriceFix && teleportable[1]) {
    return teleportable[1]
  }
  return teleportable[0]
}

function isTeleporting(listing) {
  if (!listing || !store.teleportingListingId) return false
  const id = String(listing.listingId || listing.hideoutToken || listing.whisperToken || '')
  return Boolean(id && store.teleportingListingId === id)
}

function toggleListings(rowKey) {
  expandedListingRows.value = {
    ...expandedListingRows.value,
    [rowKey]: !expandedListingRows.value[rowKey]
  }
}

function isListingsOpen(rowKey) {
  return Boolean(expandedListingRows.value[rowKey])
}

async function handleTeleport(listing) {
  const res = await store.teleportToHideout(listing)
  if (res?.ok) {
    ElMessage.success(
      res.refreshedToken
        ? (isEn.value ? 'Refreshed token & travelling to hideout' : '已刷新令牌并前往卖家藏身处')
        : (isEn.value ? 'Travelling to seller hideout' : '已发送前往卖家藏身处指令')
    )
    return
  }
  if (res?.code === 'NOT_LOGGED_IN') {
    ElMessage.warning(res.message || (isEn.value ? 'Please log in first' : '请先登录官网账号'))
    emit('open-login')
    return
  }
  if (res?.code !== 'IN_FLIGHT') {
    ElMessage.error(res?.message || (isEn.value ? 'Failed to travel to hideout' : '前往卖家藏身处失败'))
  }
}

async function handleOpenUrl(url) {
  const res = await store.openTradeUrl(url)
  if (!res?.ok) {
    ElMessage.warning(res?.message || (isEn.value ? 'Failed to open trade URL' : '打开市集链接失败'))
  }
}

function buildCarryoverOptions() {
  const opts = {}
  if (entry.value?.specificInfluence) opts.specificInfluence = entry.value.specificInfluence
  if (entry.value?.groupId) opts.groupId = entry.value.groupId
  if (Array.isArray(entry.value?.missingTargetIds) && entry.value.missingTargetIds.length > 0) {
    opts.missingTargetIds = entry.value.missingTargetIds
  }
  return opts
}

function handleRetryOrResume() {
  if (retryCountdownSec.value > 0) return
  void store.runMarketQuery({
    strategyId: effectiveStrategyId.value,
    specId: effectiveSpecId.value,
    queryKey: props.queryKey,
    options: buildCarryoverOptions(),
    forceRefresh: false
  })
}

function handleRefresh() {
  void store.runMarketQuery({
    strategyId: effectiveStrategyId.value,
    specId: effectiveSpecId.value,
    queryKey: props.queryKey,
    options: buildCarryoverOptions(),
    forceRefresh: true
  })
}

function handleRunInfluence(infKey) {
  void store.runMarketQuery({
    strategyId: 'ch20_influenced_set',
    queryKey: props.queryKey,
    options: infKey ? { specificInfluence: infKey } : {},
    forceRefresh: false
  })
}

function handleCancel() {
  void store.cancelMarketQuery(props.queryKey)
}

function handleClose() {
  if (entry.value?.status === 'loading') {
    void store.cancelMarketQuery(props.queryKey)
  }
  store.closeMarketPanel(props.queryKey)
}
</script>

<style scoped lang="less">
.market-panel {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-left: 3px solid var(--brand-color);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;

  &.is-compact {
    padding: 8px 10px;
    gap: 6px;
  }
}

.market-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.market-panel__title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.market-panel__title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.market-panel__time {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
}

.market-panel__badge {
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 1.4;

  &--muted {
    background: var(--surface-2, var(--el-fill-color-light));
    color: var(--text-secondary);
  }

  &--warn {
    background: var(--market-warn-bg, rgba(217, 161, 74, 0.16));
    color: var(--warning-color);
  }
}

.market-panel__head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.influence-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 3px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-lighter);
}

.influence-bar__label {
  font-size: 11px;
  color: var(--text-secondary);
  margin-right: 1px;
  white-space: nowrap;
}

.influence-bar__btn {
  margin-left: 0 !important;
  padding: 1px 6px;
  height: 22px;
  font-size: 11px;
}

.market-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.market-progress__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.market-progress__text {
  font-size: 12px;
  color: var(--text-regular);
  min-width: 0;
}

.market-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--border-radius-sm);
  font-size: 12px;

  &.is-warn {
    background: var(--market-warn-bg, rgba(217, 161, 74, 0.14));
    color: var(--market-warn-text, #E5BC74);
  }

  &.is-danger {
    background: var(--market-danger-bg, rgba(224, 92, 84, 0.14));
    color: var(--market-danger-text, #F09892);
  }
}

.market-error__icon {
  flex: 0 0 auto;
  font-size: 14px;
}

.market-error__msg {
  flex: 1 1 auto;
  min-width: 0;
  line-height: 1.45;
}

.market-error__actions {
  flex: 0 0 auto;
}

.market-error__retry-btn {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  min-width: 78px;
}

.market-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.market-notice {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 9px;
  border-radius: var(--border-radius-sm);
  font-size: 11.5px;
  line-height: 1.45;

  &--warn {
    background: var(--market-warn-bg, rgba(217, 161, 74, 0.12));
    color: var(--market-warn-text, #E5BC74);
  }

  &--info {
    background: var(--surface-2, var(--el-fill-color-lighter));
    color: var(--text-secondary);
  }
}

.market-notice__icon {
  flex: 0 0 auto;
  margin-top: 2px;
  font-size: 13px;
}

.recipe-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));

  &.is-top {
    box-shadow: inset 2px 0 0 var(--brand-color);
  }
}

.recipe-block__head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.rank-pill {
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  background: var(--surface-hover, var(--el-fill-color));
  color: var(--text-secondary);

  &.is-top {
    background: var(--market-top-bg, rgba(217, 161, 74, 0.22));
    color: var(--brand-color);
  }

  &.is-partial {
    background: var(--market-warn-bg, rgba(217, 161, 74, 0.16));
    color: var(--warning-color);
  }
}

.recipe-block__title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  flex: 1 1 auto;
  min-width: 0;
}

.set-slot-count {
  font-size: 11px;
  color: var(--text-secondary);
}

.price-total {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 700;
  color: var(--brand-color);

  &.is-missing {
    color: var(--text-secondary);
    font-weight: 500;
  }
}

.recipe-block__formula {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.part-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.part-row-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border-lighter);

  &:first-child {
    padding-top: 0;
    border-top: none;
  }
}

.part-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 26px;

  &.is-skip {
    opacity: 0.72;
  }
}

.part-row__info {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1 1 150px;
  min-width: 0;
}

.part-row__name {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  word-break: break-word;
}

.part-row__qty {
  font-style: normal;
  font-family: var(--font-numeric);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-color);
}

.part-row__hint {
  font-size: 11px;
  color: var(--text-secondary);
}

.part-row__ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.part-row__price {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  min-width: 44px;
  text-align: right;
}

.market-tp-btn {
  min-width: 72px;
  padding: 2px 8px;
  height: 24px;
  font-size: 11.5px;
  margin-left: 0 !important;

  &--sub {
    min-width: 66px;
    height: 22px;
    font-size: 11px;
  }
}

.market-expand-btn {
  padding: 2px 4px;
  height: 22px;
  font-size: 11.5px;
  color: var(--text-secondary);
  margin-left: 0 !important;
}

.expand-caret {
  margin-left: 2px;
  font-size: 11px;
  transition: transform 0.14s ease;

  &.is-open {
    transform: rotate(180deg);
  }
}

.market-link-btn {
  padding: 0 2px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}

.market-close-btn {
  color: var(--text-secondary);
  padding: 0 2px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}

.seller-listings {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 8px;
  margin-left: 8px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-1, var(--bg-primary));

  &.is-flat {
    margin-left: 0;
    background: var(--surface-2, var(--el-fill-color-lighter));
  }
}

.seller-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  min-height: 24px;

  &.is-suspect {
    opacity: 0.78;
  }
}

.seller-row__idx {
  font-family: var(--font-numeric);
  color: var(--text-secondary);
  width: 20px;
  flex: 0 0 auto;
}

.seller-row__price {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text-primary);
  min-width: 56px;
  flex: 0 0 auto;
}

.seller-row__seller {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.seller-row__tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--market-warn-bg, rgba(217, 161, 74, 0.16));
  color: var(--warning-color);
  flex: 0 0 auto;
}

.npc-note {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 4px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.npc-note__tag {
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10.5px;
  background: var(--surface-hover, var(--el-fill-color));
  color: var(--text-secondary);
}

.pruned-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.pruned-strip__btn {
  margin-left: 0 !important;
  font-size: 11.5px;
  height: auto;
  padding: 0 2px;
}

.pick-summary {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.action-pill {
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 10.5px;
  font-weight: 600;
  flex: 0 0 auto;

  &.is-buy {
    background: var(--market-buy-bg, rgba(64, 158, 96, 0.16));
    color: var(--success-color);
  }

  &.is-skip {
    background: var(--surface-hover, var(--el-fill-color));
    color: var(--text-secondary);
  }
}

.ticket-sublist {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-left: 14px;
}

.ticket-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-regular);
}

.ticket-row__name {
  flex: 1 1 auto;
  min-width: 0;
}

.ticket-row__qty {
  font-style: normal;
  font-family: var(--font-numeric);
  color: var(--brand-color);
  margin-left: 3px;
}

.ticket-row__price {
  font-family: var(--font-numeric);
  color: var(--text-secondary);
  min-width: 48px;
  text-align: right;
}

.single-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.single-summary__name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.single-empty {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 4px 0;
}
</style>

<style lang="less">
html.app-light-theme .market-panel {
  --market-warn-bg: rgba(196, 129, 26, 0.12);
  --market-warn-text: #7A4B06;
  --market-danger-bg: rgba(178, 61, 56, 0.10);
  --market-danger-text: #9E2E2A;
  --market-top-bg: rgba(128, 96, 37, 0.14);
  --market-buy-bg: rgba(53, 114, 67, 0.12);
}
</style>
