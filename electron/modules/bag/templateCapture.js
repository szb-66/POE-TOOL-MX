import fs from 'fs'
import path from 'path'

export const BAG_TEMPLATE_TARGETS = Object.freeze({
  stashTitle: 'stash_title.png',
  inventoryTitle: 'inventory_title.png',
  junfengRewardTitle: 'junfeng_reward_title.png',
  allflameReceiverTitle: 'allflame_receiver_title.png',
  bestiaryBookmarkTitle: 'bestiary_bookmark_title.png',
  faustusMerchantTitle: 'faustus_merchant_title.png'
})

export function resolveTemplateFileName(fileName, isPackaged = true) {
  if (isPackaged) return fileName
  const ext = path.extname(fileName)
  return `${path.basename(fileName, ext)}.dev${ext}`
}

export function assertBagTemplateTarget(type, isPackaged = true) {
  const fileName = BAG_TEMPLATE_TARGETS[type]
  if (!fileName) throw new Error('不支持的模板目标')
  return resolveTemplateFileName(fileName, isPackaged)
}

export function isLegacySharedTemplatePath(templatePath, activeTemplateDir, sharedTemplateDir, platform = process.platform) {
  if (!templatePath || !activeTemplateDir || !sharedTemplateDir) return false
  const normalize = (value) => {
    const resolved = path.resolve(String(value))
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const active = normalize(activeTemplateDir)
  const shared = normalize(sharedTemplateDir)
  if (active === shared) return false
  const target = normalize(templatePath)
  const relative = path.relative(shared, target)
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function savePngAtomically(templateDirectory, type, png, fileSystem = fs, isPackaged = true) {
  const fileName = assertBagTemplateTarget(type, isPackaged)
  if (!Buffer.isBuffer(png) || png.length === 0) throw new Error('模板 PNG 数据为空')
  fileSystem.mkdirSync(templateDirectory, { recursive: true })
  const targetPath = path.join(templateDirectory, fileName)
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const temporaryPath = path.join(templateDirectory, `.${fileName}.${token}.tmp`)
  const backupPath = path.join(templateDirectory, `.${fileName}.${token}.bak`)
  let backedUp = false
  let replaced = false
  try {
    fileSystem.writeFileSync(temporaryPath, png, { flag: 'wx' })
    if (fileSystem.existsSync(targetPath)) {
      fileSystem.copyFileSync(targetPath, backupPath)
      backedUp = true
    }
    fileSystem.renameSync(temporaryPath, targetPath)
    replaced = true
    if (backedUp) {
      try { fileSystem.unlinkSync(backupPath) } catch { /* 备份文件清理失败可忽略 */ }
    }
    return targetPath
  } catch (error) {
    try { if (fileSystem.existsSync(temporaryPath)) fileSystem.unlinkSync(temporaryPath) } catch { /* 临时文件清理失败可忽略 */ }
    try {
      if (replaced && backedUp && fileSystem.existsSync(backupPath)) {
        fileSystem.copyFileSync(backupPath, targetPath)
      }
      if (fileSystem.existsSync(backupPath)) fileSystem.unlinkSync(backupPath)
    } catch (restoreError) {
      console.warn('[template-capture] 回滚旧模板备份失败:', restoreError?.message || restoreError)
    }
    throw error
  }
}
