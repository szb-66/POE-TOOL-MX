import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import { ADVISOR_ERROR_CODES } from '../shared/pobAdvisor.js'
import {
  buildNinjaAccountCandidates,
  isBuildUrlInput,
  parseBuildLink,
  resolveBuildCodeOrLink
} from '../electron/modules/pobAdvisor/buildLinkImport.js'
import { runDiagnostics } from '../electron/modules/pobAdvisor/diagnostics.js'
import { pobLocalizer } from '../electron/modules/pobAdvisor/localizer.js'
import { HeadlessPobRuntime, resolvePobPortableDir } from '../electron/modules/pobAdvisor/runtime.js'
import { PobAdvisorService } from '../electron/modules/pobAdvisor/service.js'
import { inferSmartConfig } from '../electron/modules/pobAdvisor/smartConfig.js'
import { decodePobCode, encodePobCode } from '../electron/modules/pobAdvisor/xmlCodec.js'

function findInstalledPobDir() {
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '流放助手', 'pob-launcher.json')
    if (!fs.existsSync(cfgPath)) return ''
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    return resolvePobPortableDir(cfg)
  } catch {
    return ''
  }
}

const CONNECTED_WITCH_NODES = '3452,4036,4367,5296,5935,5972,6230,6770,7444,7960,8833,8948,9408,9567,10490,11688,11689,11730,12128,12143,12246,13170,13232,15117,15167,15228,16023,16123,18033,19008,19501,19595,19732,20987,21033,21678,21974,21984,22090,22473,22618,23659,24872,25757,25831,26196,26270,26393,26740,27038,27307,27323,27415,27659,28449,28574,28859,29712,30393,30471,32210,32710,32932,33310,33479,33545,33864,33943,34171,34506,34579,35958,36412,36452,36678,36858,37114,37671,39841,40100,40609,41263,41635,43061,44184,45456,45558,46092,46842,46897,46904,47197,47306,48768,48778,49605,50029,51219,51923,52502,54279,54447,55230,55571,55906,56461,57197,57226,57283,58210,58998,60090,60170,60405,60440,60472,61259,61419,61981,63398,63425,63447,63976,64210,64583,65568,65570,65578,65888,65890,65898'

function buildTestXml({
  className = 'Witch',
  ascendClassName = 'Necromancer',
  classId = 3,
  ascendClassId = 3,
  level = 95,
  nodes = CONNECTED_WITCH_NODES,
  itemsXml = '',
  slotsXml = '',
  socketsXml = '',
  skillsXml = '',
  configXml = '',
  mainSocketGroup = 1
} = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PathOfBuilding>',
    `\t<Build level="${level}" targetVersion="3_0" className="${className}" ascendClassName="${ascendClassName}" mainSocketGroup="${mainSocketGroup}"/>`,
    `\t<Tree activeSpec="1"><Spec classId="${classId}" ascendClassId="${ascendClassId}" nodes="${nodes}" treeVersion="3_30"><Sockets>${socketsXml}</Sockets></Spec></Tree>`,
    `\t<Items activeItemSet="1">${itemsXml}<ItemSet id="1">${slotsXml}</ItemSet></Items>`,
    `\t<Skills activeSkillSet="1"><SkillSet id="1">${skillsXml}</SkillSet></Skills>`,
    `\t<Config activeConfigSet="1"><ConfigSet id="1">${configXml}</ConfigSet></Config>`,
    '</PathOfBuilding>'
  ].join('\n')
}

// ===========================================================================
// 1. Build Link Import & Strict SSRF Whitelist (P2-1)
// ===========================================================================
test('P2-1: parseBuildLink supports whitelisted pobb.in / poe.ninja / poedb / maxroll / pastebin links and blocks SSRF', () => {
  assert.equal(isBuildUrlInput('eNrtW1tv...'), false)
  assert.equal(isBuildUrlInput('<PathOfBuilding/>'), false)
  assert.equal(isBuildUrlInput('https://pobb.in/AbCdEf123456'), true)
  assert.equal(isBuildUrlInput('pob://pobbin/AbCdEf123456'), true)

  const p1 = parseBuildLink('https://pobb.in/AbCdEf123456')
  assert.equal(p1.kind, 'rawCode')
  assert.equal(p1.downloadUrl, 'https://pobb.in/pob/AbCdEf123456')

  const p2 = parseBuildLink('https://pobb.in/u/Pohx/RF_Chieftain_330')
  assert.equal(p2.downloadUrl, 'https://pobb.in/pob/u/Pohx/RF_Chieftain_330')

  const p3 = parseBuildLink('pob://pobbin/XyZ_987654')
  assert.equal(p3.downloadUrl, 'https://pobb.in/pob/XyZ_987654')

  const p4 = parseBuildLink('https://poe.ninja/poe1/pob/7a8b9c0d')
  assert.equal(p4.downloadUrl, 'https://poe.ninja/poe1/pob/raw/7a8b9c0d')

  const p5 = parseBuildLink('https://poe.ninja/pob/7a8b9c0d')
  assert.equal(p5.downloadUrl, 'https://poe.ninja/poe1/pob/raw/7a8b9c0d')

  const p6 = parseBuildLink('https://poedb.tw/pob/abc12345')
  assert.equal(p6.downloadUrl, 'https://poedb.tw/pob/abc12345/raw')

  const p7 = parseBuildLink('https://maxroll.gg/poe/pob/test1234')
  assert.equal(p7.downloadUrl, 'https://maxroll.gg/poe/api/pob/test1234')

  // poe.ninja character detail page (both /poe1/builds and /builds, query params ignored, Cyrillic decoded)
  const c1 = parseBuildLink('https://poe.ninja/poe1/builds/covens/character/heygyus-0416/RESURRECTTTTT?i=0&search=class%3DWarden')
  assert.equal(c1.kind, 'poeNinjaCharacter')
  assert.equal(c1.accountName, 'heygyus#0416')
  assert.deepEqual(c1.accountCandidates, ['heygyus#0416', 'heygyus-0416'])
  assert.equal(c1.characterName, 'RESURRECTTTTT')

  const c2 = parseBuildLink('https://poe.ninja/builds/covens/character/Poteitik-3151/%D0%9F%D0%B0%D0%BA%D0%B5%D1%82%D0%BE%D1%81?timemachine=week-1')
  assert.equal(c2.kind, 'poeNinjaCharacter')
  assert.equal(c2.accountName, 'Poteitik#3151')
  assert.equal(c2.characterName, 'Пакетос')

  assert.deepEqual(buildNinjaAccountCandidates('my-dash-acct-1234'), ['my-dash-acct#1234', 'my-dash-acct-1234'])
  assert.deepEqual(buildNinjaAccountCandidates('already%239999'), ['already#9999'])

  // SSRF / non-whitelisted URLs MUST be blocked with friendly Chinese errors (never zlib errors)
  const blockedUrls = [
    'http://127.0.0.1:8080/secret',
    'http://169.254.169.254/latest/meta-data/',
    'file:///C:/Windows/win.ini',
    'https://evil.example.com/pob/12345',
    'https://pobb.in.evil.com/AbCd1234',
    'https://user:pass@pobb.in/AbCd1234',
    'https://pobb.in:8443/AbCd1234',
    'https://pobb.in/../../etc/passwd',
    'https://poe.ninja/poe1/economy/covens/currency'
  ]
  for (const url of blockedUrls) {
    assert.throws(
      () => parseBuildLink(url),
      err => {
        assert.match(err.message, /暂不支持|无法识别|格式无效/)
        assert.doesNotMatch(err.message, /incorrect header check/i)
        return true
      },
      `应拦截非法或非白名单链接: ${url}`
    )
  }

  // Direct decodePobCode on a URL should also give a friendly Chinese hint instead of zlib error
  assert.throws(
    () => decodePobCode('https://example.com/some-page'),
    err => {
      assert.match(err.message, /检测到构筑链接/)
      assert.doesNotMatch(err.message, /incorrect header check/i)
      return true
    }
  )
})

test('P2-1: resolveBuildCodeOrLink fetches pobb.in, handles CF 403 / private profile / proxy wording, and imports poe.ninja character via GGG API', async () => {
  const sampleXml = buildTestXml({ level: 98, ascendClassName: 'Luminary' })
  const sampleCode = encodePobCode(sampleXml)

  // 1. pobb.in happy path
  let fetchedUrl = ''
  const pobbResult = await resolveBuildCodeOrLink('https://pobb.in/TestBuild99', {
    fetchImpl: async url => {
      fetchedUrl = url
      return {
        ok: true,
        status: 200,
        url,
        text: async () => sampleCode
      }
    }
  })
  assert.equal(fetchedUrl, 'https://pobb.in/pob/TestBuild99')
  assert.match(pobbResult.xml, /ascendClassName="Luminary"/)
  assert.equal(pobbResult.label, 'pobb.in (TestBuild99)')

  // 2. poe.ninja short link Cloudflare 403 -> friendly Chinese guidance (NO bypass)
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/pob/Blocked123', {
      fetchImpl: async url => ({
        ok: false,
        status: 403,
        url,
        text: async () => '<html><title>Just a moment...</title></html>'
      })
    }),
    err => {
      assert.match(err.message, /忍者网短链受站点防护限制/)
      assert.match(err.message, /Copy PoB code/)
      return true
    }
  )

  // 3. Network failure wording MUST use 「网络代理 / 加速器」, NEVER banned terms
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/TimeoutTest1', {
      fetchImpl: async () => { throw new Error('fetch failed') }
    }),
    err => {
      assert.match(err.message, /网络代理 \/ 加速器/)
      assert.doesNotMatch(err.message, /VPN|科学上网|梯子/i)
      return true
    }
  )

  // 4. poe.ninja character page -> GGG public character-window + convertBuild
  const calls = []
  const ninjaCharResult = await resolveBuildCodeOrLink(
    'https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove?i=0',
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, body: init?.body })
        if (url.endsWith('/get-items')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              character: { name: 'DrStrangeLove', league: 'Covens', level: 100, class: 'Luminary' },
              items: []
            })
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            character: 0,
            ascendancy: 3,
            hashes: [],
            hashes_ex: [],
            items: [],
            mastery_effects: {},
            skill_overrides: {},
            jewel_data: {}
          })
        }
      },
      convertBuild: async payload => {
        assert.equal(payload.language, 'en')
        assert.equal(payload.items.character.name, 'DrStrangeLove')
        return { code: sampleCode, warnings: ['国际服测试提示'] }
      }
    }
  )
  assert.equal(calls.length, 2)
  assert.match(calls[0].body, /accountName=DrUser%230416/)
  assert.equal(ninjaCharResult.label, 'DrStrangeLove (Covens)')
  assert.equal(ninjaCharResult.league, 'Covens')
  assert.deepEqual(ninjaCharResult.warnings, ['国际服测试提示'])

  // 5. poe.ninja character page private profile (HTTP 403 / error code 6)
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/PrivateGuy-1111/HiddenChar', {
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        text: async () => JSON.stringify({ error: { code: 6, message: 'Forbidden' } })
      })
    }),
    err => {
      assert.equal(err.code, ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT)
      assert.match(err.message, /该玩家的官网角色资料未公开/)
      assert.match(err.message, /Copy PoB code/)
      return true
    }
  )
})

test('P2-1b: poe.ninja profile/legacy/raw URL compat, PoE 2 build/link detection, and user-input vs parser/network failure error code split', async () => {
  const sampleXml = buildTestXml({ level: 97, ascendClassName: 'Trickster' })
  const sampleCode = encodePobCode(sampleXml)
  const poe2Xml = '<?xml version="1.0" encoding="UTF-8"?><PathOfBuilding2><Build level="90" className="Monk"/></PathOfBuilding2>'
  const poe2Code = deflateSync(Buffer.from(poe2Xml, 'utf8')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  const nonPobZlibCode = deflateSync(Buffer.from('<OtherRoot><Data/></OtherRoot>', 'utf8')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')

  // 1. Additional valid PoE 1 poe.ninja URL formats
  const prof1 = parseBuildLink('https://poe.ninja/poe1/profile/DrUser-0416/character/DrStrangeLove?i=0#tree')
  assert.equal(prof1.kind, 'poeNinjaCharacter')
  assert.equal(prof1.leagueSlug, '')
  assert.equal(prof1.accountName, 'DrUser#0416')
  assert.deepEqual(prof1.accountCandidates, ['DrUser#0416', 'DrUser-0416'])
  assert.equal(prof1.characterName, 'DrStrangeLove')

  const prof2 = parseBuildLink('poe.ninja/profile/SoloAcct-7788/character/MyChar/')
  assert.equal(prof2.kind, 'poeNinjaCharacter')
  assert.equal(prof2.accountName, 'SoloAcct#7788')
  assert.equal(prof2.characterName, 'MyChar')

  const legacy1 = parseBuildLink('https://poe.ninja/challenge/builds/char/OldAcc-1234/OldHero')
  assert.equal(legacy1.kind, 'poeNinjaCharacter')
  assert.equal(legacy1.leagueSlug, 'challenge')
  assert.equal(legacy1.accountName, 'OldAcc#1234')
  assert.equal(legacy1.characterName, 'OldHero')

  const shortRaw1 = parseBuildLink('https://poe.ninja/poe1/pob/7a8b9c0d/raw')
  assert.equal(shortRaw1.kind, 'rawCode')
  assert.equal(shortRaw1.downloadUrl, 'https://poe.ninja/poe1/pob/raw/7a8b9c0d')

  const shortRaw2 = parseBuildLink('https://poe.ninja/POB/7a8b9c0d/RAW')
  assert.equal(shortRaw2.kind, 'rawCode')
  assert.equal(shortRaw2.downloadUrl, 'https://poe.ninja/poe1/pob/raw/7a8b9c0d')

  // Profile URL end-to-end import via GGG API (league filled from GGG character payload)
  const profImported = await resolveBuildCodeOrLink('https://poe.ninja/poe1/profile/DrUser-0416/character/DrStrangeLove', {
    fetchImpl: async (url) => {
      if (url.endsWith('/get-items')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            character: { name: 'DrStrangeLove', league: 'Mirage', level: 97, class: 'Trickster' },
            items: []
          })
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ hashes: [], hashes_ex: [], items: [] })
      }
    },
    convertBuild: async () => ({ code: sampleCode, warnings: [] })
  })
  assert.equal(profImported.label, 'DrStrangeLove (Mirage)')
  assert.equal(profImported.league, 'Mirage')
  assert.match(profImported.xml, /ascendClassName="Trickster"/)

  // 2. PoE 2 links and PoB2 codes/XML -> POE2_UNSUPPORTED
  for (const poe2Url of [
    'https://poe.ninja/poe2/builds/dawn/character/Player-0001/MonkHero',
    'https://poe.ninja/poe2/profile/Player-0001/character/MonkHero',
    'https://poe.ninja/poe2/pob/AbCd1234',
    'https://poe.ninja/poe2/builds/dawn',
    'pob://poeninja2/AbCd1234'
  ]) {
    assert.throws(
      () => parseBuildLink(poe2Url),
      err => err?.code === ADVISOR_ERROR_CODES.POE2_UNSUPPORTED && /流放之路 2/.test(err.message),
      `PoE2 链接应返回 POE2_UNSUPPORTED: ${poe2Url}`
    )
  }

  for (const poe2Input of [poe2Xml, poe2Code]) {
    await assert.rejects(
      () => resolveBuildCodeOrLink(poe2Input),
      err => err?.code === ADVISOR_ERROR_CODES.POE2_UNSUPPORTED && /Path of Building 2/.test(err.message)
    )
  }

  // Valid pobb.in link serving a PoE 2 build code -> POE2_UNSUPPORTED
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/Poe2Share123', {
      fetchImpl: async (url) => ({ ok: true, status: 200, url, text: async () => poe2Code })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.POE2_UNSUPPORTED && /Path of Building 2/.test(err.message)
  )

  // 3. Expected user input validation failures -> INVALID_BUILD_INPUT (not runtime crash)
  for (const invalidInput of [
    '',
    'just random pasted text',
    '<NotPob><Foo/></NotPob>',
    nonPobZlibCode,
    'https://poe.ninja/poe1/builds/covens',
    'https://poe.ninja/poe1/profile/DrUser-0416',
    'https://poe.ninja/poe1/pob/raw',
    'https://poe.ninja/poe1/builds/char/Acc/Char',
    'https://pobb.in/about',
    'https://evil.example.com/build'
  ]) {
    await assert.rejects(
      () => resolveBuildCodeOrLink(invalidInput),
      err => err?.code === ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT,
      `用户输入无效/不支持链接应返回 INVALID_BUILD_INPUT: ${invalidInput}`
    )
  }

  // 404 expired build link & missing character -> INVALID_BUILD_INPUT; 429 -> RATE_LIMITED
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/Missing123', {
      fetchImpl: async (url) => ({ ok: false, status: 404, url, text: async () => 'Not Found' })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/RateLim123', {
      fetchImpl: async (url) => ({ ok: false, status: 429, url, text: async () => 'Too Many Requests' })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.RATE_LIMITED
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/NoSuchAcc-0001/NoChar', {
      fetchImpl: async () => ({ ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 1, message: 'Resource not found' } }) })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT
  )

  // 4. Reverse guards: real network/upstream/HTML/parser failures MUST keep XML_INVALID
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/HtmlBroken1', {
      fetchImpl: async (url) => ({ ok: true, status: 200, url, text: async () => '<!doctype html><html><body>Unexpected markup</body></html>' })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/CorruptCode1', {
      fetchImpl: async (url) => ({ ok: true, status: 200, url, text: async () => nonPobZlibCode })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://pobb.in/Server500', {
      fetchImpl: async (url) => ({ ok: false, status: 500, url, text: async () => 'Internal Server Error' })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove', {
      fetchImpl: async (url) => {
        if (url.endsWith('/get-items')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ character: { name: 'DrStrangeLove', league: 'Covens' }, items: [] }) }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ hashes: [] }) }
      },
      convertBuild: async () => ({ code: nonPobZlibCode, warnings: [] })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )

  // 5. P1-1 regression: valid PoE 1 XML mentioning <PathOfBuilding2> in comments/Notes/CDATA or with BOM/prolog MUST succeed
  const poe1WithPoe2InNotes = [
    '\uFEFF<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- Not a <PathOfBuilding2> file, just comparing with PoE 2 -->',
    '<PathOfBuilding>',
    '\t<Build level="95" targetVersion="3_0" className="Witch" ascendClassName="Necromancer"/>',
    '\t<Notes><![CDATA[Migrated note mentioning <PathOfBuilding2> root tag]]></Notes>',
    '</PathOfBuilding>'
  ].join('\n')
  const poe1WithPoe2InNotesCode = deflateSync(Buffer.from(poe1WithPoe2InNotes, 'utf8')).toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  const decodedRawPoe1 = await resolveBuildCodeOrLink(poe1WithPoe2InNotes)
  assert.match(decodedRawPoe1.xml, /<PathOfBuilding>/)
  const decodedCodePoe1 = await resolveBuildCodeOrLink(poe1WithPoe2InNotesCode)
  assert.match(decodedCodePoe1.xml, /<PathOfBuilding>/)

  // True PoE 2 root after BOM + declaration + comment MUST still return POE2_UNSUPPORTED
  const poe2WithProlog = '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- PoE 2 build -->\n<PathOfBuilding2><Build/></PathOfBuilding2>'
  await assert.rejects(
    () => resolveBuildCodeOrLink(poe2WithProlog),
    err => err?.code === ADVISOR_ERROR_CODES.POE2_UNSUPPORTED
  )

  // Non-PoB outer root wrapping a nested <PathOfBuilding> tag MUST NOT be misclassified as valid PoE 1
  const nestedFakePob = '<?xml version="1.0"?><Wrapper><PathOfBuilding/></Wrapper>'
  await assert.rejects(
    () => resolveBuildCodeOrLink(nestedFakePob),
    err => err?.code === ADVISOR_ERROR_CODES.INVALID_BUILD_INPUT
  )

  // 6. P1-2 regression: pathofexile.com Cloudflare/gateway HTML 403/404 or non-JSON 403/404 MUST keep XML_INVALID (never swallowed as private/not_found)
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove', {
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        text: async () => '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Cloudflare challenge</body></html>'
      })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID && /访问防护/.test(err.message)
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove', {
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        text: async () => '<html><body><h1>404 Not Found</h1><p>nginx</p></body></html>'
      })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
  await assert.rejects(
    () => resolveBuildCodeOrLink('https://poe.ninja/poe1/builds/covens/character/DrUser-0416/DrStrangeLove', {
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        text: async () => 'Forbidden'
      })
    }),
    err => err?.code === ADVISOR_ERROR_CODES.XML_INVALID
  )
})

// ===========================================================================
// 2. Expanded smartConfig (Rage, Trinity vs Unholy Trinity, Fortify, Elusive, Tailwind, Leeching, Feeding Frenzy)
// ===========================================================================
test('P1-1: smartConfig accurately infers Rage, Trinity (not Unholy Trinity), Fortify, Elusive, Tailwind, Leeching, and Feeding Frenzy', () => {
  // Build A: Melee attack with Rage + Trinity + Fortify + Elusive + Tailwind + Life/ES Leech
  const buildA = {
    summary: { ascendClassName: 'Deadeye', mainSkillName: 'Dominating Blow of Inspiring' },
    metrics: { canGainRage: true, maximumRage: 40, canBeElusive: true, canFortify: true, hasEsLeech: true, hasLifeLeech: true },
    slots: [
      { slotName: 'Gloves', equipped: true, name: 'Spiked Gloves', mods: ['Gain 1 Rage on Melee Hit', 'You have Tailwind if you have dealt a Critical Strike Recently'] }
    ],
    flasks: [],
    skills: [
      {
        index: 1,
        enabled: true,
        isMain: true,
        gems: [
          { name: 'Dominating Blow of Inspiring', enabled: true, isSupport: false },
          { name: 'Trinity', enabled: true, isSupport: true },
          { name: 'Nightblade', enabled: true, isSupport: true },
          { name: 'Fortify', enabled: true, isSupport: true }
        ]
      }
    ],
    allocatedPassives: [{ name: 'Gathering Winds', stats: ['Gain Tailwind on Skill Use'] }],
    config: {}
  }

  const resA = inferSmartConfig(buildA, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resA.configOverrides.multiplierRage, 40)
  assert.equal(resA.configOverrides.configResonanceCount, 50)
  assert.equal(resA.configOverrides.buffFortification, true)
  assert.equal(resA.configOverrides.buffElusive, true)
  assert.equal(resA.configOverrides.buffTailwind, true)
  assert.equal(resA.configOverrides.conditionLeeching, true)
  assert.equal(resA.configOverrides.conditionLeechingLife, true)
  assert.equal(resA.configOverrides.conditionLeechingEnergyShield, true)

  // Manual override turns off Leeching & adjusts Rage to 25
  const resAOverride = inferSmartConfig(buildA, {
    scenario: 'pinnacle',
    hasSavedConfig: false,
    userOverrides: { multiplierRage: 25, conditionLeeching: false, configResonanceCount: 0 }
  })
  assert.equal(resAOverride.configOverrides.multiplierRage, 25)
  assert.equal(resAOverride.configOverrides.conditionLeeching, false)
  assert.equal(resAOverride.configOverrides.conditionLeechingLife, false)
  assert.equal(resAOverride.configOverrides.conditionLeechingEnergyShield, false)
  assert.equal(resAOverride.configOverrides.configResonanceCount, 0)

  // Build B: Unholy Trinity + Summoner with Feeding Frenzy, NO Rage / NO Elemental Trinity / NO Fortify / NO Tailwind
  const buildB = {
    summary: { ascendClassName: 'Necromancer', mainSkillName: 'Raise Spectre' },
    metrics: { canGainRage: false, canBeElusive: false, canFortify: false, hasLifeLeech: false, hasEsLeech: false, hasManaLeech: false },
    slots: [
      { slotName: 'Helmet', equipped: true, name: 'Bone Helmet', mods: ['+30% to Fire Resistance', '+80 to maximum Life'] }
    ],
    flasks: [],
    skills: [
      {
        index: 1,
        enabled: true,
        isMain: true,
        gems: [
          { name: 'Raise Spectre', enabled: true, isSupport: false },
          { name: 'Unholy Trinity', enabled: true, isSupport: true },
          { name: 'Feeding Frenzy', enabled: true, isSupport: true }
        ]
      }
    ],
    allocatedPassives: [],
    config: {}
  }

  const resB = inferSmartConfig(buildB, { scenario: 'pinnacle', hasSavedConfig: false })
  assert.equal(resB.configOverrides.configResonanceCount, undefined, '不洁三体 Unholy Trinity 绝不可自动开启元素三体共鸣')
  assert.equal(resB.configOverrides.multiplierRage, undefined, '无获怒来源绝不可乱开盛怒')
  assert.equal(resB.configOverrides.buffFortification, undefined, '无护体来源绝不可乱开护体')
  assert.equal(resB.configOverrides.buffElusive, undefined)
  assert.equal(resB.configOverrides.buffTailwind, undefined)
  assert.equal(resB.configOverrides.conditionLeeching, undefined)
  assert.equal(resB.configOverrides.feedingFrenzyFeedingFrenzyActive, true, '召唤流携带狂噬辅助应自动开启狂噬 Buff')
})

// ===========================================================================
// 3. 3.30 Luminary / Reliquarian Localization, 'Item' Placeholder Cleanup & Corrupted/Talisman Anoint
// ===========================================================================
test('P2-2: Luminary/Reliquarian localized, placeholder Item stripped, and corrupted/talisman anoint recommends Tainted Oil', () => {
  assert.equal(pobLocalizer.className('Luminary'), '光明使者')
  assert.equal(pobLocalizer.className('Reliquarian'), '守藏者')
  assert.equal(pobLocalizer.dpsFieldLabel('MinionDPS'), '召唤物总 DPS')

  assert.equal(pobLocalizer.itemName('Item, Turquoise Amulet'), '青玉护身符')
  assert.equal(pobLocalizer.itemName('Item'), '')
  assert.doesNotMatch(pobLocalizer.itemName('Item, Cobra Talisman'), /\bItem\b/)

  const localized = pobLocalizer.localizeSnapshot({
    summary: { className: 'Scion', ascendClassName: 'Luminary', mainSkillName: 'Molten Strike' },
    metrics: { activeDpsField: 'MinionDPS', fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 50, fireResMax: 75, coldResMax: 75, lightningResMax: 75, chaosResMax: 75 },
    skills: [
      {
        index: 1,
        label: 'Kinetic Blast',
        slot: 'Body Armour',
        activeSkills: [
          { index: 1, name: 'Sacred Wisps' },
          { index: 2, name: 'Kinetic Blast' }
        ],
        gems: []
      }
    ],
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        isUnique: false,
        name: 'Item, Cobra Talisman',
        baseName: 'Cobra Talisman',
        corrupted: true,
        isTalisman: true,
        anoints: [],
        mods: []
      }
    ],
    flasks: []
  })

  assert.equal(localized.summary.ascendClassNameZh, '光明使者')
  assert.equal(localized.skills[0].activeSkills[1].nameZh, '力量爆破')
  assert.doesNotMatch(localized.slots[0].nameZh, /\bItem\b/)

  // Talisman anoint diagnostics
  const talismanDiag = runDiagnostics(localized)
  const talismanAnoint = talismanDiag.findings.find(f => f.title.includes('魔符') && f.title.includes('污秽圣油'))
  assert.ok(talismanAnoint, '腐化魔符未涂油应明确提示需使用污秽圣油')
  assert.doesNotMatch(talismanAnoint.detail, /\bItem\b/)
  assert.match(talismanAnoint.suggestion, /污秽圣油（Tainted Oil）/)

  // Corrupted normal rare amulet with placeholder 'Item, Turquoise Amulet'
  const corruptedAmuletDiag = runDiagnostics({
    metrics: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 50, fireResMax: 75, coldResMax: 75, lightningResMax: 75, chaosResMax: 75 },
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        isUnique: false,
        name: 'Item, Turquoise Amulet',
        baseName: 'Turquoise Amulet',
        baseNameZh: '青玉护身符',
        corrupted: true,
        anoints: []
      }
    ],
    flasks: [],
    skills: []
  })
  const corruptAnoint = corruptedAmuletDiag.findings.find(f => f.title.includes('已腐化项链') && f.title.includes('污秽圣油'))
  assert.ok(corruptAnoint)
  assert.match(corruptAnoint.detail, /「青玉护身符」/)
  assert.doesNotMatch(corruptAnoint.detail, /Item,/)

  // Normal uncorrupted rare amulet with placeholder 'Item, Turquoise Amulet'
  const normalAmuletDiag = runDiagnostics({
    metrics: { fireRes: 75, coldRes: 75, lightningRes: 75, chaosRes: 50, fireResMax: 75, coldResMax: 75, lightningResMax: 75, chaosResMax: 75 },
    slots: [
      {
        slotName: 'Amulet',
        equipped: true,
        isUnique: false,
        name: 'Item, Turquoise Amulet',
        baseName: 'Turquoise Amulet',
        baseNameZh: '青玉护身符',
        corrupted: false,
        anoints: []
      }
    ],
    flasks: [],
    skills: []
  })
  const normalAnoint = normalAmuletDiag.findings.find(f => f.title === '项链尚未涂油（Anoint）')
  assert.ok(normalAnoint)
  assert.match(normalAnoint.detail, /「青玉护身符」/)
  assert.doesNotMatch(normalAnoint.suggestion, /污秽圣油/)
})

// ===========================================================================
// 4. Live Headless PoB 3.30 Integration Tests (Minion Total DPS, Sub-skill Switch, Offerings, Core Uniques)
// ===========================================================================
test('live Headless PoB 3.30 integration: Minion Total DPS + limit upgrade gain, sub-skill switch, Offering/Buffs, and Core Unique Locks', { timeout: 180_000 }, async t => {
  const pobDir = findInstalledPobDir()
  if (!pobDir) {
    t.skip('本地未安装 PathOfBuildingCommunity-Portable，跳过真实 Headless PoB Batch 2 集成测试')
    return
  }

  const runtime = new HeadlessPobRuntime({
    getPobLauncherState: async () => ({ state: { directory: path.dirname(pobDir) } })
  })

  try {
    // -----------------------------------------------------------------------
    // Case A: Multi-unit Minion Total DPS (Summon Skeletons) + +1 max minion gain
    // -----------------------------------------------------------------------
    const skelXml = buildTestXml({
      itemsXml: [
        '<Item id="1">',
        'Rarity: RARE',
        'Item',
        'Turquoise Amulet',
        'Implicits: 0',
        '+40 to maximum Life',
        'Corrupted',
        '</Item>'
      ].join('\n'),
      slotsXml: '<Slot name="Amulet" itemId="1"/>',
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Summon Skeletons" skillId="SummonSkeletons"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Minion Damage" skillId="SupportMinionDamage"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Feeding Frenzy" skillId="SupportFeedingFrenzy"/>',
        '</Skill>',
        '<Skill enabled="true" slot="Helmet">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Bone Offering" skillId="BoneOffering"/>',
        '</Skill>'
      ].join('')
    })

    const skelSnap = await runtime.call('loadBuildXml', { xml: skelXml, autoSelectMainSkill: true })
    assert.equal(skelSnap.metrics.activeDpsField, 'MinionDPS')
    assert.ok(skelSnap.metrics.minionCount >= 7, `Lv.20 召唤骷髅上限应 >= 7，实得 ${skelSnap.metrics.minionCount}`)
    assert.ok(skelSnap.metrics.minionDps > 0, '单只召唤物 DPS 应大于 0')
    assert.ok(
      Math.abs(skelSnap.metrics.primaryDps - skelSnap.metrics.minionDps * skelSnap.metrics.minionCount) < 1,
      'primaryDps 应精确等于 单只 DPS × 有效召唤数量'
    )

    // Verify Offering serialized as isOffering=true
    const offeringGroup = skelSnap.skills.find(g => g.gems.some(gem => gem.name === 'Bone Offering'))
    assert.ok(offeringGroup, '应序列化骸骨奉献技能组')
    const boneOfferingGem = offeringGroup.gems.find(gem => gem.name === 'Bone Offering')
    assert.equal(boneOfferingGem.isOffering, true)

    // Verify Feeding Frenzy config boosts minion DPS in live PoB
    const skelSmart = inferSmartConfig(skelSnap, { scenario: 'pinnacle', hasSavedConfig: false })
    assert.equal(skelSmart.configOverrides.feedingFrenzyFeedingFrenzyActive, true)
    const skelWithFF = await runtime.call('loadBuildXml', {
      xml: skelXml,
      configOverrides: skelSmart.configOverrides,
      mainSocketGroup: skelSnap.summary.mainSocketGroup
    })
    assert.ok(skelWithFF.metrics.primaryDps > skelSnap.metrics.primaryDps * 1.08, '开启狂噬 Buff 应真实提升召唤物总 DPS')

    // Verify equipping an item that grants +1 maximum Skeletons produces genuine positive DPS gain!
    const plusSkelAmulet = [
      'Rarity: RARE',
      'Minion Plus Amulet',
      'Turquoise Amulet',
      'Implicits: 0',
      '+1 to maximum number of Skeletons',
      '+40 to maximum Life'
    ].join('\n')
    const evPlus = await runtime.call('evaluatePatches', {
      xml: skelXml,
      mainSocketGroup: skelSnap.summary.mainSocketGroup,
      patches: [{ type: 'equipItem', slotName: 'Amulet', rawText: plusSkelAmulet }]
    })
    assert.equal(evPlus.after.minionCount, evPlus.before.minionCount + 1, '+1 骷髅上限应使有效召唤数量 +1')
    assert.ok(evPlus.delta.dpsPct > 5, `+1 最大召唤物数量必须真实体现总 DPS 增益，实得 ${evPlus.delta.dpsPct}%`)

    // -----------------------------------------------------------------------
    // Case B: Single-unit minion (Animate Guardian) stays x1
    // -----------------------------------------------------------------------
    const agXml = buildTestXml({
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Animate Guardian" skillId="AnimateGuardian"/></Skill>'
    })
    const agSnap = await runtime.call('loadBuildXml', { xml: agXml, mainSocketGroup: 1 })
    assert.equal(agSnap.metrics.minionCount, 1, '幻化守卫属于单只召唤物，数量应保持为 1')

    // -----------------------------------------------------------------------
    // Case C: Multi-active sub-skill switching in the same SocketGroup
    // -----------------------------------------------------------------------
    const multiActiveXml = buildTestXml({
      skillsXml: [
        '<Skill enabled="true" slot="Body Armour">',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Fireball" skillId="Fireball"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Arc" skillId="Arc"/>',
        '<Gem enabled="true" level="20" quality="20" nameSpec="Spell Echo" skillId="SupportSpellEcho"/>',
        '</Skill>'
      ].join('')
    })
    const sub1 = await runtime.call('loadBuildXml', { xml: multiActiveXml, mainSocketGroup: 1, mainActiveSkill: 1 })
    const sub2 = await runtime.call('loadBuildXml', { xml: multiActiveXml, mainSocketGroup: 1, mainActiveSkill: 2 })
    assert.ok(Array.isArray(sub1.skills[0].activeSkills) && sub1.skills[0].activeSkills.length >= 2, '同组双主动应序列化 activeSkills 列表')
    assert.equal(sub1.summary.mainActiveSkill, 1)
    assert.equal(sub2.summary.mainActiveSkill, 2)
    assert.notEqual(sub1.summary.mainSkillName, sub2.summary.mainSkillName, '切换 mainActiveSkill 必须真实切换主技能')

    // Verify PobAdvisorService.recalculate forwards (mainSocketGroup, mainActiveSkill) and persists manualMainSkillName
    const service = new PobAdvisorService({
      pobExport: null,
      pobLauncher: { snapshot: () => ({ directory: path.dirname(pobDir) }) },
      runtime,
      userData: ''
    })
    const firstReport = await service.analyze({ source: 'code', code: multiActiveXml, character: 'SubSkillTester', league: 'Covens' })
    const firstActiveName = firstReport.snapshot.summary.mainSkillName
    const otherSub = firstReport.snapshot.skills[0].activeSkills.find(s => s.name !== firstActiveName)
    assert.ok(otherSub)
    const switchedReport = await service.recalculate({ mainSocketGroup: 1, mainActiveSkill: otherSub.index })
    assert.equal(switchedReport.snapshot.summary.mainSkillName, otherSub.name)
    assert.equal(switchedReport.snapshot.summary.mainActiveSkill, otherSub.index)

    // -----------------------------------------------------------------------
    // Case D: Core Mechanic Unique Slot Whitelist (Nimis, Kalandra's Touch, Ashes, Aegis Aurora, Heatshiver, Darkness Enthroned)
    // -----------------------------------------------------------------------
    const coreUniquesXml = buildTestXml({
      itemsXml: [
        '<Item id="1">\nRarity: UNIQUE\nHeatshiver\nLeather Hood\nImplicits: 0\n+25% to Fire Resistance\nGain 1% of Cold Damage as Extra Fire Damage per 1% Chill Effect on Enemy\n</Item>',
        '<Item id="2">\nRarity: UNIQUE\nAshes of the Stars\nOnyx Amulet\nImplicits: 0\n+1 to Level of all Skill Gems\n+25% to Quality of all Skill Gems\n</Item>',
        '<Item id="3">\nRarity: UNIQUE\nNimis\nTopaz Ring\nImplicits: 0\nProjectiles are fired in random directions\nProjectiles Return to you\n</Item>',
        '<Item id="4">\nRarity: UNIQUE\nKalandra\'s Touch\nRing\nImplicits: 0\nReflects your other Ring\n</Item>',
        '<Item id="5">\nRarity: UNIQUE\nAegis Aurora\nChampion Kite Shield\nImplicits: 0\nRecover Energy Shield equal to 2% of Armour when you Block\n</Item>',
        '<Item id="6">\nRarity: UNIQUE\nDarkness Enthroned\nStygian Vise\nImplicits: 0\nHas 2 Abyssal Sockets\n100% increased Effect of Socketed Abyss Jewels\n</Item>'
      ].join('\n'),
      slotsXml: [
        '<Slot name="Helmet" itemId="1"/>',
        '<Slot name="Amulet" itemId="2"/>',
        '<Slot name="Ring 1" itemId="3"/>',
        '<Slot name="Ring 2" itemId="4"/>',
        '<Slot name="Weapon 2" itemId="5"/>',
        '<Slot name="Belt" itemId="6"/>'
      ].join(''),
      skillsXml: '<Skill enabled="true" slot="Body Armour"><Gem enabled="true" level="20" quality="20" nameSpec="Freezing Pulse" skillId="FreezingPulse"/></Skill>'
    })
    await runtime.call('loadBuildXml', { xml: coreUniquesXml, mainSocketGroup: 1 })
    const weightRes = await runtime.call('computeSlotStatWeights', { objective: 'balanced' })
    const bySlot = Object.fromEntries((weightRes.slots || []).map(s => [s.slotName, s]))
    for (const slotName of ['Helmet', 'Amulet', 'Ring 1', 'Ring 2', 'Weapon 2', 'Belt']) {
      assert.equal(bySlot[slotName]?.hasUniqueMechanic, true, `核心机制暗金槽位 ${slotName} 必须被锁槽识别`)
      assert.match(bySlot[slotName]?.uniqueMechanicReason || '', /核心机制暗金/)
    }
  } finally {
    runtime.dispose()
  }
})
