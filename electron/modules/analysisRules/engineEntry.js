import catalogPatches from './catalogPatches.json' with { type: 'json' }
import pobExportPatches from './pobExportPatches.json' with { type: 'json' }
import pobAdvisorPatches from './pobAdvisorPatches.json' with { type: 'json' }
import { isMercenaryWarrantText, parseItemInfo } from '../item/parser.js'
import {
  evaluateAlterationPlan,
  matchAffixes,
  matchEldritchImplicits,
  matchMapRequirements,
  matchSockets
} from '../item/matcher.js'
import { buildCraftingAffixPayload } from '../item/craftingAffixPayload.js'
import { applyCraftingDisplay } from '../item/craftingDisplay.js'
import {
  createPriceCheckModel,
  mergeStatIntoList,
  refreshPseudoStats
} from '../priceCheck/query/modelBuilder.js'
import { buildOfficialTradeQuery } from '../priceCheck/query/tradeQuery.js'
import {
  sanitizePriceCheckModel,
  sanitizePriceCheckOptions
} from '../priceCheck/query/sanitizer.js'
import {
  applyCatalogPatch,
  resolveCatalogStat,
  warmTradeCatalogIndexes
} from '../priceCheck/catalogCore.js'
import { syncModelHabitMetadata } from '../priceCheck/autoSelect.js'
import { applyGameTextPresentation } from '../priceCheck/gameText.js'
import { applyOriginalModifierText } from '../priceCheck/displayText.js'
import { createMercenaryWarrantResolver } from '../priceCheck/mercenary.js'
import {
  createLocalizationDictionary,
  createLocalizationDictionaryBuilder,
  localizationStructureAliases,
  visibleText
} from '../localization/text.js'
import { visceraNameTemplates } from '../localization/viscera.js'
import { itemNamePrefixTemplates } from '../localization/itemNamePrefixes.js'
import { stripItemNameBasePrefixes } from '../../../shared/itemNamePrefixes.js'
import { stripItemNameDecorations } from '../../../shared/itemNameDecoration.js'
import { expandMapAffixTermForMatching } from '../../../shared/crossServerMapAffix.js'
import {
  evaluateCurrencyIdentity,
  evaluateEssenceIdentity,
  getPythonRulesSnapshot
} from '../../../shared/currencyIdentityRules.js'
import { sanitizePobExportPatchSnapshot } from '../../../shared/pobExportPatchRules.js'
import { sanitizePobAdvisorPatchSnapshot } from '../../../shared/pobAdvisorPatchRules.js'

export const ENGINE_API_VERSION = 1
export const DEFAULT_CATALOG_PATCHES = catalogPatches

function getPobExportPatchSnapshot() {
  return sanitizePobExportPatchSnapshot(pobExportPatches)
}

function getPobAdvisorPatchSnapshot() {
  return sanitizePobAdvisorPatchSnapshot(pobAdvisorPatches)
}

export {
  parseItemInfo,
  isMercenaryWarrantText,
  matchAffixes,
  matchSockets,
  matchMapRequirements,
  matchEldritchImplicits,
  evaluateAlterationPlan,
  buildCraftingAffixPayload,
  applyCraftingDisplay,
  createPriceCheckModel,
  buildOfficialTradeQuery,
  sanitizePriceCheckModel,
  sanitizePriceCheckOptions,
  mergeStatIntoList,
  refreshPseudoStats,
  resolveCatalogStat,
  warmTradeCatalogIndexes,
  applyCatalogPatch,
  syncModelHabitMetadata,
  applyGameTextPresentation,
  applyOriginalModifierText,
  createMercenaryWarrantResolver,
  createLocalizationDictionary,
  createLocalizationDictionaryBuilder,
  localizationStructureAliases,
  visibleText,
  visceraNameTemplates,
  itemNamePrefixTemplates,
  stripItemNameBasePrefixes,
  stripItemNameDecorations,
  expandMapAffixTermForMatching,
  evaluateCurrencyIdentity,
  evaluateEssenceIdentity,
  getPythonRulesSnapshot,
  getPobExportPatchSnapshot,
  getPobAdvisorPatchSnapshot
}
