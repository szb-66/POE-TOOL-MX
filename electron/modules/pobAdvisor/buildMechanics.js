export const KEYSTONE_ALIASES = Object.create(null);
export const KEYSTONE_ZH_LABEL = Object.create(null);

/**
 * PoB Build Mechanics Authoritative Resolver (Layer 2).
 *
 * Single source of truth for JS advisor modules (diagnostics, resistanceMechanics,
 * healthModel, constraintGuard, selfCraftAdvisor, tradeAdvisor, smartConfig).
 *
 * Priority:
 *   1. `snapshot.metrics.mechanicFlags` emitted directly from PoB Lua `modDB:Flag` /
 *      `env.keystonesAdded` / `output.*` (authoritative).
 *   2. Normalized `allocatedKeystones` + `allocatedPassives` + legacy gear/jewel
 *      fallback for older cached snapshots that predate `mechanicFlags`.
 *
 * Preserves the explicit non-CI contract (`27bc1764` / `77909e7f`):
 *   When `metrics.chaosInoculation === false` and there is NO authoritative CI
 *   signal (`mechanicFlags.chaosInoculation`, canonical CI keystone, or
 *   `chaosMaxHitInfinite`), a snapshot with `life === 1 && energyShield > 0`
 *   MUST remain non-CI.
 */

const KEYSTONE_ALIAS_ENTRIES = [
  ['Chaos Inoculation', ['chaos inoculation', '异灵之体', '混沌免疫', 'ci']],
  ['Blood Magic', ['blood magic', '祭血术', '血魔法']],
  ['Eldritch Battery', ['eldritch battery', '异能魔力', '灵能护盾', 'eb']],
  ['The Agnostic', ['the agnostic', 'agnostic', '不可知论']],
  ['Mind Over Matter', ['mind over matter', '心灵升华', 'mom']],
  ['Divine Flesh', ['divine flesh', '神圣血肉']],
  ['Transcendence', ['transcendence', '超然', '超越']],
  ['Melding of the Flesh', ['melding of the flesh', '梅尔丁之肉', '血肉融合']],
  ['Eternal Youth', ['eternal youth', '青春永驻']],
  ["Zealot's Oath", ["zealot's oath", 'zealots oath', '狂热誓言']],
  ['Vaal Pact', ['vaal pact', '瓦尔冥约']],
  ['Ghost Reaver', ['ghost reaver', '幽灵掠夺']],
  ['Wicked Ward', ['wicked ward', '邪恶结界']],
  ['Corrupted Soul', ['corrupted soul', '腐化之魂']],
  ['Ghost Dance', ['ghost dance', '鬼舞', '幽灵舞步']],
  ['Dissolution of the Flesh', ['dissolution of the flesh', '血肉消融']],
  ['Iron Reflexes', ['iron reflexes', '霸体']],
  ['Unwavering Stance', ['unwavering stance', '烈士意志', '坚定不移']],
  ['Acrobatics', ['acrobatics', '移形换影', '杂技']],
  ['Glancing Blows', ['glancing blows', '扫视一击', '双倍格挡', '轻掠打击']],
  ['Necromantic Aegis', ['necromantic aegis', '灵能神盾', '死灵庇护']],
  ['Magebane', ['magebane', '法师克星']],
  ['Resolute Technique', ['resolute technique', '必中', '坚定技巧']],
  ['Elemental Overload', ['elemental overload', '元素超载']],
  ['Precise Technique', ['precise technique', '精确技艺', '精准技术', '精准技艺']],
  ['Avatar of Fire', ['avatar of fire', '火之化身']],
  ['Pain Attunement', ['pain attunement', '苦痛灵曲']],
  ['Ancestral Bond', ['ancestral bond', '先祖魂约']],
  ['Runebinder', ['runebinder', '符文绑定者']],
  ['Minion Instability', ['minion instability', '召唤物不稳定']],
  ['Crimson Dance', ['crimson dance', '玫红之舞', '猩红之舞']],
  ['Perfect Agony', ['perfect agony', '完美苦痛']],
  ['Elemental Equilibrium', ['elemental equilibrium', '元素之相']],
  ['Point Blank', ['point blank', '零点射击']],
  ['Iron Grip', ['iron grip', '钢铁之握']],
  ['Iron Will', ['iron will', '钢铁意志']],
  ['Arrow Dancing', ['arrow dancing', '箭矢闪避']],
  ['Lethe Shade', ['lethe shade', '忘川之影']],
  ['Wind Dancer', ['wind dancer', '风舞者']],
  ['Divine Shield', ['divine shield', '神圣护盾']],
  ['Supreme Ego', ['supreme ego', '至高自我']],
  ['Mortal Conviction', ['mortal conviction', '凡人信念']],
  ['Solipsism', ['solipsism', '唯我论']],
  ['Versatile Combatant', ['versatile combatant', '多面好手']],
  ['Call to Arms', ['call to arms', '武装召唤']],
  ['Hex Master', ['hex master', '诅咒大师']],
  ['Whispers of Doom', ['whispers of doom', '灭世之语']],
  ['Tempered by War', ['tempered by war', '百战淬炼']],
  ['Immortal Ambition', ['immortal ambition', '不朽野望']],
  ['Everlasting Sacrifice', ['everlasting sacrifice', '永恒献祭']],
];

const _KEYSTONE_INIT_DONE = (() => {
  for (const [canonical, aliases] of KEYSTONE_ALIAS_ENTRIES) {
    KEYSTONE_ALIASES[canonical.toLowerCase()] = canonical;
    for (const alias of aliases) {
      KEYSTONE_ALIASES[String(alias).trim().toLowerCase()] = canonical;
    }
    const zhAlias = aliases.find((a) => /[\u4e00-\u9fff]/.test(a));
    if (zhAlias) {
      KEYSTONE_ZH_LABEL[canonical] = zhAlias;
    }
  }
  KEYSTONE_ZH_LABEL['Chaos Inoculation'] = '异灵之体（CI）';
  return true;
})();

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function canonicalizeKeystoneName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (KEYSTONE_ALIASES[lower]) return KEYSTONE_ALIASES[lower];
  // Strip parenthetical bilingual suffix, e.g. "异灵之体（CI）" or "Chaos Inoculation (CI)"
  const stripped = lower.replace(/[\s（(][^）)]*[）)]\s*$/g, '').trim();
  if (stripped && KEYSTONE_ALIASES[stripped]) return KEYSTONE_ALIASES[stripped];
  return raw;
}

export function isKnownKeystoneName(name) {
  const raw = String(name || '').trim().toLowerCase();
  if (!raw) return false;
  if (KEYSTONE_ALIASES[raw]) return true;
  const stripped = raw.replace(/[\s（(][^）)]*[）)]\s*$/g, '').trim();
  return Boolean(stripped && KEYSTONE_ALIASES[stripped]);
}

function extractMetricsAndSnapshot(snapshotOrMetrics) {
  if (!snapshotOrMetrics || typeof snapshotOrMetrics !== 'object') {
    return { snapshot: {}, metrics: {} };
  }
  if (snapshotOrMetrics.metrics && typeof snapshotOrMetrics.metrics === 'object') {
    return { snapshot: snapshotOrMetrics, metrics: snapshotOrMetrics.metrics };
  }
  return { snapshot: {}, metrics: snapshotOrMetrics };
}

function buildGearAndJewelCorpus(snapshot) {
  const parts = [];
  for (const s of Object.values(snapshot?.slots || {})) {
    if (!s || typeof s !== 'object' || s.equipped === false) continue;
    if (s.name) parts.push(String(s.name));
    if (s.title) parts.push(String(s.title));
    if (s.baseName) parts.push(String(s.baseName));
    const slotRaw = s.raw || s.rawText;
    if (slotRaw) parts.push(String(slotRaw));
    if (Array.isArray(s.mods)) {
      for (const m of s.mods) {
        if (m) parts.push(String(m));
      }
    }
  }
  for (const j of (snapshot?.jewels || [])) {
    if (!j || typeof j !== 'object' || j.equipped === false) continue;
    if (j.name) parts.push(String(j.name));
    const jewelRaw = j.raw || j.rawText;
    if (jewelRaw) parts.push(String(jewelRaw));
    if (Array.isArray(j.mods)) {
      for (const m of j.mods) {
        if (m) parts.push(String(m));
      }
    }
  }
  for (const f of (snapshot?.flasks || [])) {
    if (!f || typeof f !== 'object' || f.active === false) continue;
    if (f.name) parts.push(String(f.name));
    const flaskRaw = f.raw || f.rawText;
    if (flaskRaw) parts.push(String(flaskRaw));
    if (Array.isArray(f.mods)) {
      for (const m of f.mods) {
        if (m) parts.push(String(m));
      }
    }
  }
  for (const a of (snapshot?.allocatedAscendancyPassives || [])) {
    if (!a || typeof a !== 'object') continue;
    if (a.name) parts.push(String(a.name));
    const ascLines = Array.isArray(a.stats) ? a.stats : (Array.isArray(a.mods) ? a.mods : []);
    for (const m of ascLines) {
      if (m) parts.push(String(m));
    }
  }
  return parts.join('\n');
}

function hasEnabledSkill(snapshot, pattern) {
  const skills = Array.isArray(snapshot?.skills) ? snapshot.skills : [];
  for (const grp of skills) {
    if (!grp || grp.enabled === false) continue;
    for (const gem of (grp.gems || [])) {
      if (!gem || gem.enabled === false) continue;
      const name = String(gem.name || gem.nameSpec || '');
      if (pattern.test(name)) return true;
    }
  }
  return false;
}

export function collectCanonicalKeystoneSet(snapshotOrMetrics) {
  const { snapshot, metrics } = extractMetricsAndSnapshot(snapshotOrMetrics);
  const set = new Set();
  const addName = (raw) => {
    const canon = canonicalizeKeystoneName(raw);
    if (canon) set.add(canon);
  };

  if (Array.isArray(metrics.allocatedKeystones)) {
    for (const ks of metrics.allocatedKeystones) addName(ks);
  }
  if (Array.isArray(snapshot.allocatedKeystones)) {
    for (const ks of snapshot.allocatedKeystones) addName(ks);
  }
  if (Array.isArray(snapshot.allocatedPassives)) {
    for (const node of snapshot.allocatedPassives) {
      if (!node) continue;
      if (typeof node === 'string') {
        if (isKnownKeystoneName(node)) addName(node);
        continue;
      }
      const nName = node.name || node.dn || '';
      if (node.isKeystone === true || node.type === 'Keystone' || isKnownKeystoneName(nName)) {
        addName(nName);
      }
    }
  }

  // Legacy fallback: detect item-granted keystones in gear/jewel rawText when mechanicFlags is absent
  const hasAuthoritativeFlags = metrics.mechanicFlags && typeof metrics.mechanicFlags === 'object';
  if (!hasAuthoritativeFlags) {
    const corpus = buildGearAndJewelCorpus(snapshot);
    if (corpus) {
      // Exact line-level keystone grants (e.g. Skin of the Lords, Impossible Escape doesn't grant, Forbidden jewels)
      const lines = corpus.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        // Skip "Passives in Radius of ..." (Impossible Escape / Thread of Hope)
        if (/in\s+radius\s+of/i.test(line)) continue;
        const lower = line.toLowerCase();
        if (lower === 'chaos inoculation' || lower === '异灵之体') set.add('Chaos Inoculation');
        if (lower === 'eldritch battery' || lower === '异能魔力') set.add('Eldritch Battery');
        if (lower === 'blood magic' || lower === '祭血术') set.add('Blood Magic');
        if (lower === 'the agnostic' || lower === '不可知论') set.add('The Agnostic');
        if (lower === 'divine flesh' || lower === '神圣血肉') set.add('Divine Flesh');
        if (lower === 'eternal youth' || lower === '青春永驻') set.add('Eternal Youth');
        if (lower === "zealot's oath" || lower === '狂热誓言') set.add("Zealot's Oath");
        if (lower === 'vaal pact' || lower === '瓦尔冥约') set.add('Vaal Pact');
        if (lower === 'ghost reaver' || lower === '幽灵掠夺') set.add('Ghost Reaver');
        if (lower === 'wicked ward' || lower === '邪恶结界') set.add('Wicked Ward');
        if (lower === 'corrupted soul' || lower === '腐化之魂') set.add('Corrupted Soul');
        if (lower === 'ghost dance' || lower === '鬼舞') set.add('Ghost Dance');
        if (lower === 'dissolution of the flesh' || lower === '血肉消融') set.add('Dissolution of the Flesh');
        if (lower === 'iron reflexes' || lower === '霸体') set.add('Iron Reflexes');
        if (lower === 'unwavering stance' || lower === '烈士意志') set.add('Unwavering Stance');
        if (lower === 'acrobatics' || lower === '移形换影') set.add('Acrobatics');
        if (lower === 'glancing blows' || lower === '扫视一击') set.add('Glancing Blows');
        if (lower === 'necromantic aegis' || lower === '灵能神盾') set.add('Necromantic Aegis');
        if (lower === 'magebane' || lower === '法师克星') set.add('Magebane');
        if (lower === 'resolute technique' || lower === '必中') set.add('Resolute Technique');
        if (lower === 'elemental overload' || lower === '元素超载') set.add('Elemental Overload');
        if (lower === 'precise technique' || lower === '精确技艺') set.add('Precise Technique');
        if (lower === 'avatar of fire' || lower === '火之化身') set.add('Avatar of Fire');
        if (lower === 'perfect agony' || lower === '完美苦痛') set.add('Perfect Agony');
        if (lower === 'crimson dance' || lower === '玫红之舞') set.add('Crimson Dance');
      }
      // Known uniques that inherently grant keystones
      if (/the devouring diadem/i.test(corpus)) set.add('Eldritch Battery');
      if (/malachai's simula/i.test(corpus)) set.add('Blood Magic');
      if (/mahuxotl's machination/i.test(corpus)) {
        set.add('Vaal Pact');
        set.add('Corrupted Soul');
        set.add('Eternal Youth');
        set.add('Divine Shield');
        set.add('Everlasting Sacrifice');
      }
    }
  }

  return set;
}

function flagOr(mf, key, fallback) {
  if (mf && typeof mf[key] === 'boolean') return mf[key];
  return Boolean(fallback);
}

export function resolveBuildMechanics(snapshotOrMetrics) {
  const { snapshot, metrics } = extractMetricsAndSnapshot(snapshotOrMetrics);
  const mf = (metrics.mechanicFlags && typeof metrics.mechanicFlags === 'object') ? metrics.mechanicFlags : null;
  const dm = (metrics.defenseMechanics && typeof metrics.defenseMechanics === 'object') ? metrics.defenseMechanics : null;
  const keystones = collectCanonicalKeystoneSet(snapshotOrMetrics);
  const corpus = mf ? '' : buildGearAndJewelCorpus(snapshot);

  // Sync keystones set with authoritative mechanicFlags booleans so hasKeystone() always agrees
  if (mf) {
    const FLAG_TO_KEYSTONE = [
      ['chaosInoculation', 'Chaos Inoculation'],
      ['bloodMagic', 'Blood Magic'],
      ['theAgnostic', 'The Agnostic'],
      ['eldritchBattery', 'Eldritch Battery'],
      ['divineFlesh', 'Divine Flesh'],
      ['transcendence', 'Transcendence'],
      ['meldingOfTheFlesh', 'Melding of the Flesh'],
      ['eternalYouth', 'Eternal Youth'],
      ['zealotsOath', "Zealot's Oath"],
      ['vaalPact', 'Vaal Pact'],
      ['ghostReaver', 'Ghost Reaver'],
      ['wickedWard', 'Wicked Ward'],
      ['corruptedSoul', 'Corrupted Soul'],
      ['ghostDance', 'Ghost Dance'],
      ['dissolutionOfTheFlesh', 'Dissolution of the Flesh'],
      ['ironReflexes', 'Iron Reflexes'],
      ['unwaveringStance', 'Unwavering Stance'],
      ['acrobatics', 'Acrobatics'],
      ['glancingBlows', 'Glancing Blows'],
      ['necromanticAegis', 'Necromantic Aegis'],
      ['magebane', 'Magebane'],
      ['resoluteTechnique', 'Resolute Technique'],
      ['elementalOverload', 'Elemental Overload'],
      ['preciseTechnique', 'Precise Technique'],
      ['avatarOfFire', 'Avatar of Fire'],
      ['painAttunement', 'Pain Attunement'],
      ['ancestralBond', 'Ancestral Bond'],
      ['runebinder', 'Runebinder'],
      ['minionInstability', 'Minion Instability'],
      ['crimsonDance', 'Crimson Dance'],
      ['perfectAgony', 'Perfect Agony'],
    ];
    for (const [flagKey, ksName] of FLAG_TO_KEYSTONE) {
      if (mf[flagKey] === true) keystones.add(ksName);
    }
  }

  const lifeVal = toNum(metrics.life, 0);
  const esVal = toNum(metrics.energyShield, 0);
  const manaVal = toNum(metrics.mana, 0);
  const chaosMaxHitInfinite = metrics.chaosMaxHitInfinite === true;

  // 1. Chaos Inoculation — preserve explicit non-CI contract (`27bc1764` / `77909e7f`)
  let chaosInoculation = false;
  if (mf && typeof mf.chaosInoculation === 'boolean') {
    chaosInoculation = mf.chaosInoculation;
  } else if (metrics.chaosInoculation === true || keystones.has('Chaos Inoculation') || (chaosMaxHitInfinite && lifeVal <= 1)) {
    chaosInoculation = true;
  } else if (metrics.chaosInoculation === false) {
    // Explicit false without CI keystone / authoritative flag / infinite chaos max hit -> stay false!
    chaosInoculation = false;
  } else if (lifeVal === 1 && esVal > 0) {
    // Legacy snapshot without chaosInoculation field at all
    chaosInoculation = true;
  }

  const hasExplicitZeroMana = metrics.mana != null && Number.isFinite(Number(metrics.mana)) && Number(metrics.mana) <= 0
    && !(metrics.manaUnreserved != null && Number.isFinite(Number(metrics.manaUnreserved)) && Number(metrics.manaUnreserved) !== 0);
  const bloodMagic = flagOr(
    mf,
    'bloodMagic',
    metrics.bloodMagic === true || keystones.has('Blood Magic') || (hasExplicitZeroMana && lifeVal > 1 && metrics.bloodMagic !== false),
  );
  const theAgnostic = flagOr(mf, 'theAgnostic', keystones.has('The Agnostic'));
  const eldritchBattery = flagOr(mf, 'eldritchBattery', metrics.eldritchBattery === true || keystones.has('Eldritch Battery'));

  let mindOverMatterPct = 0;
  if (mf && Number.isFinite(Number(mf.mindOverMatterPct))) {
    mindOverMatterPct = Math.max(0, Math.min(100, Number(mf.mindOverMatterPct)));
  } else if (Number.isFinite(Number(metrics.mindOverMatterPct))) {
    mindOverMatterPct = Math.max(0, Math.min(100, Number(metrics.mindOverMatterPct)));
  } else if (metrics.mindOverMatter === true || keystones.has('Mind Over Matter')) {
    mindOverMatterPct = 40;
  }
  const mindOverMatter = mindOverMatterPct > 0 || metrics.mindOverMatter === true || keystones.has('Mind Over Matter');

  const divineFlesh = flagOr(
    mf,
    'divineFlesh',
    keystones.has('Divine Flesh') || dm?.divineFlesh === true,
  );
  const transcendence = flagOr(
    mf,
    'transcendence',
    keystones.has('Transcendence') || dm?.transcendence === true,
  );
  const meldingOfTheFlesh = flagOr(
    mf,
    'meldingOfTheFlesh',
    keystones.has('Melding of the Flesh') || (corpus && /melding of the flesh/i.test(corpus)),
  );
  const eternalYouth = flagOr(mf, 'eternalYouth', keystones.has('Eternal Youth'));
  const zealotsOath = flagOr(mf, 'zealotsOath', keystones.has("Zealot's Oath"));
  const vaalPact = flagOr(mf, 'vaalPact', keystones.has('Vaal Pact'));
  const noLifeRegen = flagOr(mf, 'noLifeRegen', vaalPact || zealotsOath);
  const ghostReaver = flagOr(mf, 'ghostReaver', keystones.has('Ghost Reaver'));
  const noEsRecharge = flagOr(mf, 'noEsRecharge', ghostReaver);
  const wickedWard = flagOr(mf, 'wickedWard', keystones.has('Wicked Ward'));
  const corruptedSoul = flagOr(mf, 'corruptedSoul', keystones.has('Corrupted Soul'));
  const allDamageBypassesEs = flagOr(mf, 'allDamageBypassesEs', divineFlesh || theAgnostic);
  const ghostDance = flagOr(mf, 'ghostDance', keystones.has('Ghost Dance'));
  const dissolutionOfTheFlesh = flagOr(
    mf,
    'dissolutionOfTheFlesh',
    keystones.has('Dissolution of the Flesh') || (corpus && /dissolution of the flesh/i.test(corpus)),
  );
  const petrifiedBlood = flagOr(
    mf,
    'petrifiedBlood',
    hasEnabledSkill(snapshot, /\bpetrified\s+blood\b/i)
      || (toNum(metrics.lifeHitPool, 0) > lifeVal * 1.15 && lifeVal > 1),
  );
  const canLeechLifeOnFullLife = flagOr(
    mf,
    'canLeechLifeOnFullLife',
    keystones.has('Immortal Ambition')
      || (corpus && /brutal\s+fervour|soul\s+tether|immortal\s+ambition|petrified\s+blood|life\s+leech\s+effects\s+are\s+not\s+removed\s+when\s+unreserved\s+life\s+is\s+filled/i.test(corpus)),
  );
  const canLeechEsOnFullEs = flagOr(
    mf,
    'canLeechEsOnFullEs',
    corpus && /energy\s+shield\s+leech\s+effects\s+are\s+not\s+removed\s+when\s+energy\s+shield\s+is\s+filled/i.test(corpus),
  );

  // Category 2: Evasion / Armour / Block / Suppression conversion
  const ironReflexes = flagOr(mf, 'ironReflexes', keystones.has('Iron Reflexes'));
  const unwaveringStance = flagOr(mf, 'unwaveringStance', keystones.has('Unwavering Stance'));
  const cannotEvade = flagOr(mf, 'cannotEvade', unwaveringStance);
  const acrobatics = flagOr(mf, 'acrobatics', keystones.has('Acrobatics'));
  const glancingBlows = flagOr(mf, 'glancingBlows', keystones.has('Glancing Blows'));
  const blockDamageTakenPct = mf && Number.isFinite(Number(mf.blockDamageTakenPct))
    ? Number(mf.blockDamageTakenPct)
    : (glancingBlows ? 65 : 0);
  const necromanticAegis = flagOr(mf, 'necromanticAegis', keystones.has('Necromantic Aegis'));
  const magebane = flagOr(mf, 'magebane', keystones.has('Magebane'));

  // Category 3: Accuracy / Crit / Damage conversion
  const resoluteTechnique = flagOr(mf, 'resoluteTechnique', keystones.has('Resolute Technique'));
  const preciseTechnique = flagOr(mf, 'preciseTechnique', keystones.has('Precise Technique'));
  const elementalOverload = flagOr(mf, 'elementalOverload', keystones.has('Elemental Overload'));
  const neverCrit = flagOr(mf, 'neverCrit', resoluteTechnique || preciseTechnique);
  const perfectAgony = flagOr(mf, 'perfectAgony', keystones.has('Perfect Agony'));
  const noCritMultiplier = flagOr(mf, 'noCritMultiplier', elementalOverload || neverCrit);
  const avatarOfFire = flagOr(mf, 'avatarOfFire', keystones.has('Avatar of Fire'));
  const rawDealNo = (mf && mf.dealNoDamage && typeof mf.dealNoDamage === 'object') ? mf.dealNoDamage : {};
  const dealNoDamage = {
    physical: Boolean(rawDealNo.physical || avatarOfFire),
    fire: Boolean(rawDealNo.fire),
    cold: Boolean(rawDealNo.cold || avatarOfFire),
    lightning: Boolean(rawDealNo.lightning || avatarOfFire),
    chaos: Boolean(rawDealNo.chaos || avatarOfFire),
  };
  const painAttunement = flagOr(mf, 'painAttunement', keystones.has('Pain Attunement'));
  const ancestralBond = flagOr(mf, 'ancestralBond', keystones.has('Ancestral Bond'));
  const runebinder = flagOr(mf, 'runebinder', keystones.has('Runebinder'));
  const minionInstability = flagOr(mf, 'minionInstability', metrics.hasMinionInstability === true || keystones.has('Minion Instability'));
  const crimsonDance = flagOr(mf, 'crimsonDance', keystones.has('Crimson Dance'));

  // Category 4: Ailment / Status / Reflect immunities
  const rawAi = (mf && mf.ailmentImmunities && typeof mf.ailmentImmunities === 'object') ? mf.ailmentImmunities : {};
  const freezeAvoid = toNum(metrics.freezeAvoidChance, 0);
  const stunAvoid = toNum(metrics.stunAvoidChance, 0);
  const ailmentImmunities = {
    freeze: typeof rawAi.freeze === 'boolean'
      ? rawAi.freeze
      : (metrics.freezeImmune === true || metrics.actionSpeedCannotBeSlowed === true || freezeAvoid >= 100),
    chill: typeof rawAi.chill === 'boolean' ? rawAi.chill : (metrics.actionSpeedCannotBeSlowed === true),
    shock: Boolean(rawAi.shock),
    ignite: Boolean(rawAi.ignite),
    bleed: Boolean(rawAi.bleed),
    corruptedBlood: typeof rawAi.corruptedBlood === 'boolean'
      ? rawAi.corruptedBlood
      : (metrics.corruptedBloodImmune === true),
    poison: typeof rawAi.poison === 'boolean' ? rawAi.poison : chaosInoculation,
    stun: typeof rawAi.stun === 'boolean'
      ? rawAi.stun
      : (unwaveringStance || stunAvoid >= 100),
    curse: Boolean(rawAi.curse),
    eleReflect: Boolean(rawAi.eleReflect),
    physReflect: Boolean(rawAi.physReflect),
  };

  const flags = {
    chaosInoculation,
    bloodMagic,
    theAgnostic,
    eldritchBattery,
    mindOverMatter,
    mindOverMatterPct,
    divineFlesh,
    transcendence,
    meldingOfTheFlesh,
    eternalYouth,
    zealotsOath,
    vaalPact,
    noLifeRegen,
    ghostReaver,
    noEsRecharge,
    wickedWard,
    corruptedSoul,
    allDamageBypassesEs,
    ghostDance,
    dissolutionOfTheFlesh,
    petrifiedBlood,
    canLeechLifeOnFullLife,
    canLeechEsOnFullEs,
    ironReflexes,
    unwaveringStance,
    cannotEvade,
    acrobatics,
    glancingBlows,
    blockDamageTakenPct,
    necromanticAegis,
    magebane,
    resoluteTechnique,
    neverCrit,
    noCritMultiplier,
    elementalOverload,
    preciseTechnique,
    avatarOfFire,
    dealNoDamage,
    painAttunement,
    ancestralBond,
    runebinder,
    minionInstability,
    crimsonDance,
    perfectAgony,
    ailmentImmunities,
  };

  // Concise active core mechanic badges for diagnostics / UI
  const activeBadges = [];
  const pushBadge = (id, label, desc) => activeBadges.push({ id, label, desc });
  if (chaosInoculation) pushBadge('chaos_inoculation', '异灵之体（CI）', '完全免疫混沌伤害，无需堆叠混沌抗性');
  if (bloodMagic) pushBadge('blood_magic', '祭血术', '移除魔力并以生命施放与保留');
  if (eldritchBattery) pushBadge('eldritch_battery', '异能魔力（EB）', '能量护盾转为保护魔力而非生命');
  if (theAgnostic) pushBadge('the_agnostic', '不可知论', '最大能量护盾归零，以魔力持续回复生命');
  if (mindOverMatter && mindOverMatterPct > 0) {
    pushBadge('mind_over_matter', `心灵升华（${Math.round(mindOverMatterPct)}%）`, '部分伤害由魔力优先承伤');
  }
  if (divineFlesh) pushBadge('divine_flesh', '神圣血肉', '50% 元素伤害转为混沌承受，全部伤害绕过护盾');
  if (transcendence) pushBadge('transcendence', '超然', '护甲转用于减免元素击中伤害');
  if (eternalYouth) pushBadge('eternal_youth', '青春永驻', '护盾充能改为作用于生命');
  if (zealotsOath) pushBadge('zealots_oath', '狂热誓言', '生命秒回转为作用于能量护盾');
  if (vaalPact) pushBadge('vaal_pact', '瓦尔冥约', '禁用常规生命秒回，改为即时/强化生命偷取');
  if (dissolutionOfTheFlesh) pushBadge('dissolution_of_the_flesh', '血肉消融', '受到伤害改为保留生命，需重点防范持续伤');
  if (petrifiedBlood) pushBadge('petrified_blood', '石化之血', '低血时分摊击中伤害，提升一击线');
  if (acrobatics) pushBadge('acrobatics', '移形换影', '法术压制转为法术躲避（上限 75%）');
  if (glancingBlows) pushBadge('glancing_blows', '扫视一击', '格挡率翻倍，格挡时仍承受 65% 伤害');
  if (unwaveringStance) pushBadge('unwavering_stance', '烈士意志', '免疫晕眩，无法闪避');
  if (ironReflexes) pushBadge('iron_reflexes', '霸体', '所有闪避值转化为护甲');
  if (necromanticAegis) pushBadge('necromantic_aegis', '灵能神盾', '盾牌属性全部转移给召唤物');
  if (resoluteTechnique) pushBadge('resolute_technique', '必中', '攻击无法被闪避，且永不暴击');
  if (preciseTechnique) pushBadge('precise_technique', '精确技艺', '命中高于最大生命时获得 40% 更多攻击伤害，永不暴击');
  if (elementalOverload) pushBadge('elemental_overload', '元素超载', '暴击后触发 40% 更多元素伤，不享受暴击伤害加成');
  if (perfectAgony) pushBadge('perfect_agony', '完美苦痛', '暴击伤害加成转为异常状态持续伤害加成');
  if (avatarOfFire) pushBadge('avatar_of_fire', '火之化身', '仅能造成火焰伤害，其余伤害类型清零');

  return {
    authoritative: Boolean(mf),
    keystones,
    allocatedKeystones: Array.from(keystones),
    hasKeystone(name) {
      return keystones.has(canonicalizeKeystoneName(name));
    },
    flags,
    ...flags,
    activeBadges,
    spellDodgeChance: toNum(metrics.spellDodgeChance, 0),
    accuracy: toNum(metrics.accuracy, 0),
    stunAvoidChance: stunAvoid,
    lifeHitPool: toNum(metrics.lifeHitPool, lifeVal),
    requestedNodeCount: Number.isFinite(Number(metrics.requestedNodeCount))
      ? Number(metrics.requestedNodeCount)
      : (Number.isFinite(Number(snapshot?.summary?.requestedNodeCount)) ? Number(snapshot.summary.requestedNodeCount) : null),
    allocatedNodeCount: Number.isFinite(Number(metrics.allocatedNodeCount))
      ? Number(metrics.allocatedNodeCount)
      : (Number.isFinite(Number(snapshot?.summary?.allocatedNodeCount)) ? Number(snapshot.summary.allocatedNodeCount) : null),
  };
}

export default {
  KEYSTONE_ALIASES,
  KEYSTONE_ZH_LABEL,
  canonicalizeKeystoneName,
  isKnownKeystoneName,
  collectCanonicalKeystoneSet,
  resolveBuildMechanics,
};
