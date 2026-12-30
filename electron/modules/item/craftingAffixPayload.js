const list = (value) => Array.isArray(value) ? value : []

export function buildCraftingAffixPayload(itemInfo = {}) {
  const craftedMods = list(itemInfo.craftedMods)
  const displayCraftedMods = list(itemInfo.displayCraftedMods)
  return {
    displayName: itemInfo.displayName || itemInfo.name,
    displayBaseName: itemInfo.displayBaseName || itemInfo.baseName,
    displayExplicitMods: list(itemInfo.displayExplicitMods).length ? itemInfo.displayExplicitMods : list(itemInfo.explicitMods),
    displayImplicitMods: list(itemInfo.displayImplicitMods).length ? itemInfo.displayImplicitMods : list(itemInfo.implicitMods),
    ...(displayCraftedMods.length || craftedMods.length
      ? { displayCraftedMods: displayCraftedMods.length ? displayCraftedMods : craftedMods }
      : {}),
    explicitMods: list(itemInfo.explicitMods),
    implicitMods: list(itemInfo.implicitMods),
    ...(craftedMods.length ? { craftedMods } : {}),
    detailedMods: list(itemInfo.detailedMods),
    modifiers: list(itemInfo.modifiers)
  }
}
