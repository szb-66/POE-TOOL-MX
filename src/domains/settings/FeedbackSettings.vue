<template>
  <section class="feedback-settings" aria-labelledby="feedback-title">
    <div class="feedback-heading">
      <h3 id="feedback-title">问题反馈</h3>
      <el-tag type="info" effect="plain">匿名提交</el-tag>
    </div>

    <el-tabs v-model="activeView" class="feedback-tabs" @tab-change="handleViewChange">
      <el-tab-pane label="提交反馈" name="submit" />
      <el-tab-pane name="mine">
        <template #label>
          <span class="mine-tab-label">
            我的反馈
            <span
              v-if="feedbackRepliesStore.unreadCount > 0"
              class="feedback-unread-dot"
              role="img"
              aria-label="有新回复"
            />
          </span>
        </template>
      </el-tab-pane>
    </el-tabs>

    <el-alert
      v-if="successId"
      class="feedback-success"
      type="success"
      closable
      show-icon
      @close="successId = ''"
    >
      <template #title>
        <span class="success-banner-title">
          反馈已提交，编号 <strong>{{ successId }}</strong>
          <el-button link type="success" @click="copyFeedbackId">复制编号</el-button>
        </span>
      </template>
    </el-alert>

    <template v-if="activeView === 'submit'">
      <div class="submit-workspace" @paste="handleSubmitPaste">
        <el-alert
          v-if="prefillContext"
          class="feedback-prefill"
          type="info"
          show-icon
          @close="prefillContext = null"
        >
          <template #title>
            已自动带入物品分析错误上下文，可直接补充说明后提交
            <template v-if="prefillContext.attachedFileName">（完整物品原文已自动挂为附件「{{ prefillContext.attachedFileName }}」）</template>
            <template v-else-if="prefillContext.truncated">（原始文本超出 2000 字上限已截断）</template>
            <el-button
              v-if="prefillContext.itemTextAttachment?.content"
              link
              type="primary"
              @click="copyPrefillItemText"
            >复制完整物品文本</el-button>
          </template>
        </el-alert>

        <el-row class="feedback-grid app-grid" :gutter="16">
          <el-col :xs="24" :md="16">
            <el-card class="feedback-form-card" shadow="never">
              <el-form label-position="top" @submit.prevent="submitFeedback">
                <el-form-item label="反馈类型" required :error="errors.category">
                  <el-select v-model="form.category" placeholder="请选择反馈类型" @change="errors.category = ''">
                    <el-option v-for="item in categories" :key="item.value" :label="item.label" :value="item.value" />
                  </el-select>
                </el-form-item>

                <el-form-item label="标题" required :error="errors.title">
                  <el-input
                    v-model="form.title"
                    maxlength="80"
                    show-word-limit
                    placeholder="用一句话概括问题"
                    @input="errors.title = ''"
                  />
                </el-form-item>

                <el-form-item label="详细描述" required :error="errors.description">
                  <el-input
                    v-model="form.description"
                    type="textarea"
                    :rows="9"
                    maxlength="2000"
                    show-word-limit
                    resize="vertical"
                    placeholder="请说明操作步骤、预期结果和实际现象（可直接按 Ctrl+V 粘贴截图）"
                    @input="errors.description = ''"
                  />
                </el-form-item>

                <el-form-item label="联系方式（选填）" :error="errors.contact">
                  <el-input
                    v-model="form.contact"
                    maxlength="200"
                    placeholder="QQ、邮箱或其他方便联系的方式"
                    @input="errors.contact = ''"
                  />
                </el-form-item>

                <div v-if="submitError" class="submit-error" role="alert">{{ submitError }}</div>
                <div class="submit-row">
                  <span class="progress-text" aria-live="polite">{{ progressText }}</span>
                  <el-button type="primary" :loading="submitting" :disabled="submitting" @click="submitFeedback">
                    {{ submitting ? '正在提交' : '提交反馈' }}
                  </el-button>
                </div>
              </el-form>
            </el-card>
          </el-col>

          <el-col :xs="24" :md="8" tag="aside" class="feedback-evidence">
            <el-card shadow="never">
              <template #header>
                <div class="evidence-header">
                  <span>附件</span>
                  <span>{{ attachments.length }}/5 · {{ totalSizeText }}</span>
                </div>
              </template>

              <div
                class="attachment-dropzone"
                :class="{ 'is-dragover': submitDragOver, 'is-disabled': submitting }"
                @dragenter.prevent="onSubmitDragEnter"
                @dragover.prevent="onSubmitDragOver"
                @dragleave="onSubmitDragLeave"
                @drop.prevent="handleSubmitDrop"
              >
                <el-button class="attachment-button" :icon="Paperclip" :disabled="submitting" @click="pickAttachments">
                  添加图片或文件
                </el-button>
                <p class="dropzone-tip">支持拖拽文件到此处，或在表单内按 Ctrl+V 直接粘贴截图</p>
              </div>
              <p class="limit-copy">单个不超过 10MB，合计不超过 30MB。支持图片、文本、PDF、Word 和压缩包。</p>

              <div v-if="attachments.length" class="attachment-list">
                <div v-for="item in attachments" :key="item.token" class="attachment-item">
                  <button
                    v-if="item.previewDataUrl"
                    type="button"
                    class="attachment-thumb-btn"
                    title="点击查看大图"
                    @click="openPendingImageViewer(attachments, item)"
                  >
                    <img :src="item.previewDataUrl" :alt="item.name" class="attachment-thumb" />
                  </button>
                  <div v-else class="attachment-file-badge">
                    <el-icon><Document /></el-icon>
                  </div>
                  <div class="attachment-name">
                    <span :title="item.name">{{ item.name }}</span>
                    <small>{{ formatSize(item.size) }}</small>
                  </div>
                  <el-button link type="danger" :disabled="submitting" :aria-label="`移除 ${item.name}`" @click="removeAttachment(item.token)">
                    <el-icon><Delete /></el-icon>
                  </el-button>
                </div>
              </div>
              <el-empty v-else :image-size="40" description="尚未添加附件" />
            </el-card>

            <el-card class="diagnostics-card" shadow="never">
              <div class="basic-diagnostics-strip">
                <div class="basic-diagnostics-copy">
                  <el-tag size="small" type="success" effect="plain">默认附带</el-tag>
                  <span>
                    提交反馈将默认附带<strong>基础诊断</strong>（仅含脱敏运行环境、区服与核心状态，不含截图和账号信息）
                  </span>
                </div>
                <el-button
                  link
                  type="primary"
                  size="small"
                  :loading="diagnosticsPreviewLoading"
                  :disabled="submitting"
                  @click="openDiagnosticPreview"
                >查看将上传的内容</el-button>
              </div>

              <div class="diagnostic-heading-row">
                <strong>附带详细诊断</strong>
                <el-switch v-model="form.includeDetailedDiagnostics" :disabled="submitting || Boolean(diagnosticCapture)" />
              </div>
              <p class="diagnostic-description">
                补充脱敏运行日志、近期查价报错与网络连通性，更易定位复杂问题。默认关闭，不会自动上传账号令牌、Cookie、个人路径或诊断事件中的敏感原值。
              </p>

              <el-alert
                v-if="diagnosticCapture"
                class="diagnostic-capture-alert"
                :type="diagnosticCapture.status === 'active' ? 'warning' : 'info'"
                :closable="false"
                show-icon
                :title="`${captureStatusText}（已自动开启详细诊断）`"
              />

              <div v-if="puzzleEvidence" class="puzzle-evidence-card">
                <div class="puzzle-evidence-head">
                  <el-checkbox v-model="form.includePuzzleEvidence" :disabled="submitting">
                    附带海图识别失败证据
                  </el-checkbox>
                  <el-button
                    link
                    type="danger"
                    size="small"
                    :loading="puzzleEvidenceLoading"
                    :disabled="submitting"
                    @click="discardPuzzleEvidence"
                  >取消并删除本地证据</el-button>
                </div>
                <p class="puzzle-evidence-meta">
                  {{ formatDate(puzzleEvidence.occurredAt) }} · {{ puzzleEvidence.attemptCount }} 次尝试 · 预计 {{ formatSize(puzzleEvidence.estimatedBytes) }}。勾选后将上传完整游戏客户端窗口、仓库画面、实际识别裁剪图和逐次网格指标，不含窗口外桌面内容。
                </p>
              </div>
              <el-alert v-else-if="puzzleEvidenceError" class="puzzle-evidence-alert" type="error" :closable="false" :title="puzzleEvidenceError" />

              <div class="diagnostic-actions">
                <el-button
                  :icon="Download"
                  :loading="diagnosticsExporting"
                  :disabled="submitting || diagnosticCaptureLoading"
                  @click="exportDiagnostics()"
                >导出当前诊断</el-button>
                <el-button
                  v-if="!diagnosticCapture"
                  type="primary"
                  plain
                  :disabled="submitting"
                  :loading="diagnosticCaptureLoading"
                  @click="captureDialogVisible = true"
                >开始诊断会话</el-button>
                <template v-else>
                  <el-button
                    type="warning"
                    plain
                    :disabled="submitting"
                    :loading="diagnosticCaptureLoading || diagnosticsExporting"
                    @click="finishAndExportDiagnosticCapture"
                  >{{ diagnosticCapture.status === 'active' ? '结束并导出' : '导出诊断会话' }}</el-button>
                  <el-button :disabled="submitting" @click="cancelCapture">取消会话</el-button>
                </template>
              </div>
            </el-card>
          </el-col>
        </el-row>
      </div>

      <el-dialog v-model="captureDialogVisible" title="开始诊断会话" width="440px" :close-on-click-modal="false">
        <el-form label-position="top">
          <el-form-item label="受影响模块" required>
            <el-select v-model="captureArea" placeholder="请选择模块" filterable style="width: 100%">
              <el-option v-for="item in captureAreas" :key="item.value" :label="item.label" :value="item.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="问题现象" required>
            <el-select v-model="captureSymptom" placeholder="请选择现象" style="width: 100%">
              <el-option v-for="item in captureSymptoms" :key="item.value" :label="item.label" :value="item.value" />
            </el-select>
          </el-form-item>
          <el-alert
            :closable="false"
            type="info"
            title="会话最长 15 分钟。开始后将自动开启「附带详细诊断」，复现问题后直接提交反馈即可。"
          />
        </el-form>
        <template #footer>
          <el-button @click="captureDialogVisible = false">取消</el-button>
          <el-button
            type="primary"
            :loading="diagnosticCaptureLoading"
            :disabled="!captureArea || !captureSymptom"
            @click="beginCapture"
          >开始</el-button>
        </template>
      </el-dialog>

      <el-dialog
        v-model="diagnosticPreviewVisible"
        title="将随反馈上传的诊断内容（已脱敏）"
        width="min(760px, 92vw)"
        top="6vh"
        class="diagnostic-preview-dialog"
      >
        <div class="preview-toolbar">
          <div class="preview-tier-info">
            <el-tag :type="previewTier === 'detailed' ? 'primary' : 'success'" effect="plain">
              {{ previewTier === 'detailed' ? '详细诊断' : '基础诊断' }}
            </el-tag>
            <span v-if="diagnosticPreview" class="preview-size">
              预计大小：{{ formatSize(diagnosticPreview.byteLength) }}
            </span>
          </div>
          <div class="preview-toolbar-actions">
            <el-radio-group v-model="previewTier" size="small" :disabled="diagnosticsPreviewLoading" @change="loadDiagnosticPreview">
              <el-radio-button value="basic">基础诊断</el-radio-button>
              <el-radio-button value="detailed">详细诊断</el-radio-button>
            </el-radio-group>
            <el-button size="small" :loading="diagnosticsPreviewLoading" @click="loadDiagnosticPreview">刷新</el-button>
          </div>
        </div>

        <el-skeleton v-if="diagnosticsPreviewLoading" :rows="6" animated />
        <el-alert v-else-if="diagnosticPreviewError" type="error" :closable="false" show-icon :title="diagnosticPreviewError" />
        <template v-else-if="diagnosticPreview">
          <div class="preview-summary-grid">
            <div class="preview-summary-item">
              <span class="summary-label">区服模式</span>
              <strong>{{ serverModeLabel(previewSummaryView.serverMode) }}</strong>
            </div>
            <div class="preview-summary-item">
              <span class="summary-label">客户端 / 游戏版本</span>
              <strong>{{ previewSummaryView.appVersion }} / {{ previewSummaryView.gameVersion }}</strong>
            </div>
            <div class="preview-summary-item">
              <span class="summary-label">分析规则</span>
              <strong>{{ previewSummaryView.rulesText }}</strong>
              <small v-if="previewSummaryView.ruleFallbackReason" class="summary-warn">
                熔断回退：{{ previewSummaryView.ruleFallbackReason }}
              </small>
            </div>
            <div class="preview-summary-item">
              <span class="summary-label">汉化状态</span>
              <strong>{{ previewSummaryView.localizationText }}</strong>
            </div>
            <div class="preview-summary-item">
              <span class="summary-label">游戏窗口与权限</span>
              <strong>{{ previewSummaryView.gameWindowText }}</strong>
              <small v-if="previewSummaryView.serverMismatch" class="summary-warn">检测到区服与游戏客户端不一致</small>
            </div>
            <div class="preview-summary-item">
              <span class="summary-label">日志与异常统计</span>
              <strong>{{ previewSummaryView.countsText }}</strong>
              <small v-if="previewSummaryView.hasCrashDumps" class="summary-warn">检测到近期崩溃转储记录</small>
            </div>
          </div>

          <div v-if="previewSummaryView.topFindingCodes.length" class="preview-findings-row">
            <span class="summary-label">近期异常线索：</span>
            <el-tag
              v-for="code in previewSummaryView.topFindingCodes"
              :key="code"
              size="small"
              type="warning"
              effect="plain"
            >{{ code }}</el-tag>
          </div>

          <el-collapse v-model="previewJsonExpanded" class="preview-json-collapse">
            <el-collapse-item name="raw">
              <template #title>
                <div class="preview-json-title">
                  <span>查看脱敏 JSON 原文</span>
                  <small>{{ formatSize(diagnosticPreview.byteLength) }}</small>
                </div>
              </template>
              <div class="preview-json-actions">
                <el-button size="small" link type="primary" @click="copyPreviewJson">复制脱敏 JSON</el-button>
              </div>
              <pre class="diagnostic-json-pre">{{ formattedPreviewJson }}</pre>
            </el-collapse-item>
          </el-collapse>
        </template>

        <template #footer>
          <span class="preview-footer-tip">
            当前提交将实际附带：<strong>{{ effectiveDiagnosticTier === 'detailed' ? '详细诊断' : '基础诊断' }}</strong>
          </span>
          <el-button type="primary" @click="diagnosticPreviewVisible = false">关闭</el-button>
        </template>
      </el-dialog>
    </template>

    <el-row v-else class="conversation-grid app-grid" :gutter="16">
      <el-col :xs="24" :md="9">
        <el-card shadow="never">
          <template #header>
            <div class="conversation-header">
              <strong>我的反馈</strong>
              <el-button :loading="listLoading || conversationLoading" @click="refreshConversations">手动刷新</el-button>
            </div>
          </template>
          <el-alert v-if="listError" type="error" :closable="false" :title="listError" />
          <el-skeleton v-if="listLoading && !conversationItems.length" :rows="4" animated />
          <el-empty v-else-if="!conversationItems.length" description="当前安装尚未提交反馈" />
          <div v-else class="conversation-list">
            <button
              v-for="item in conversationItems"
              :key="item.id"
              type="button"
              class="conversation-item"
              :class="{ active: selectedFeedbackId === item.id }"
              @click="openConversation(item.id)"
            >
              <div class="conversation-item-main">
                <div class="conversation-item-title-row">
                  <span v-if="isConversationUnread(item.id)" class="conversation-item-unread" aria-label="未读回复" />
                  <strong :title="item.title">{{ item.title }}</strong>
                </div>
                <small>{{ item.feedbackId }} · {{ formatDate(item.lastActivityAt || item.createdAt) }}</small>
                <div class="conversation-item-tags">
                  <el-tag v-if="item.status" size="small" :type="feedbackStatusTagType(item.status)" effect="plain">
                    {{ feedbackStatusLabel(item.status) }}
                  </el-tag>
                  <el-tag size="small" :type="item.replyState === 'replied' ? 'success' : 'warning'" effect="plain">
                    {{ replyStateLabel(item.replyState) }}
                  </el-tag>
                  <el-tag
                    v-if="diagnosticTierTagText(item.diagnosticsTier)"
                    size="small"
                    :type="item.diagnosticsTier === 'detailed' ? 'primary' : 'info'"
                    effect="plain"
                  >
                    {{ diagnosticTierTagText(item.diagnosticsTier) }}
                  </el-tag>
                </div>
              </div>
            </button>
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :md="15">
        <el-card class="conversation-card" shadow="never">
          <template #header>
            <div class="conversation-header conversation-detail-header">
              <div class="detail-title-group">
                <strong>对话详情</strong>
                <template v-if="selectedConversationMeta">
                  <el-button
                    v-if="selectedConversationMeta.feedbackId"
                    link
                    size="small"
                    type="primary"
                    class="detail-id-btn"
                    title="点击复制工单编号"
                    @click="copyTextValue(selectedConversationMeta.feedbackId, '反馈编号已复制')"
                  >{{ selectedConversationMeta.feedbackId }}</el-button>
                  <el-tag
                    v-if="selectedConversationMeta.status"
                    size="small"
                    :type="feedbackStatusTagType(selectedConversationMeta.status)"
                    effect="plain"
                  >{{ feedbackStatusLabel(selectedConversationMeta.status) }}</el-tag>
                  <el-tag
                    v-if="selectedConversationMeta.replyState"
                    size="small"
                    :type="selectedConversationMeta.replyState === 'replied' ? 'success' : 'warning'"
                    effect="plain"
                  >{{ replyStateLabel(selectedConversationMeta.replyState) }}</el-tag>
                  <el-tag
                    v-if="diagnosticTierTagText(selectedConversationMeta.diagnosticsTier)"
                    size="small"
                    :type="selectedConversationMeta.diagnosticsTier === 'detailed' ? 'primary' : 'info'"
                    effect="plain"
                  >{{ diagnosticTierTagText(selectedConversationMeta.diagnosticsTier) }}</el-tag>
                </template>
              </div>
              <el-button v-if="selectedFeedbackId" :loading="conversationLoading" @click="loadConversation(selectedFeedbackId)">刷新会话</el-button>
            </div>
          </template>

          <el-empty v-if="!selectedFeedbackId" description="请选择一条反馈" />
          <el-skeleton v-else-if="conversationLoading && !conversationDetail" :rows="6" animated />
          <el-alert v-else-if="conversationError" type="error" :closable="false" :title="conversationError" />

          <template v-if="conversationDetail">
            <div class="conversation-timeline">
              <article class="conversation-message user">
                <header>
                  <strong>我 · 原始问题</strong>
                  <time>{{ formatDate(conversationDetail.feedback.createdAt) }}</time>
                </header>
                <h4>{{ conversationDetail.feedback.title }}</h4>
                <p>{{ conversationDetail.feedback.body }}</p>
                <div v-if="conversationDetail.feedback.attachments?.length" class="message-attachments">
                  <template
                    v-for="(file, fileIdx) in conversationDetail.feedback.attachments"
                    :key="file.id || file.token || file.objectKey || `${file.name}-${fileIdx}`"
                  >
                    <div v-if="isImageAttachment(file)" class="conv-image-card">
                      <button
                        v-if="getConversationImageState(file).status === 'loaded'"
                        type="button"
                        class="conv-image-thumb-btn"
                        :title="`点击查看大图：${file.name}`"
                        @click="openConversationImageViewer(file)"
                      >
                        <img :src="getConversationImageState(file).dataUrl" :alt="file.name" class="conv-image-thumb" />
                        <span class="conv-image-name">{{ file.name }}</span>
                      </button>
                      <div v-else-if="getConversationImageState(file).status === 'loading'" class="conv-image-loading">
                        <span>加载预览中…</span>
                        <small>{{ file.name }}</small>
                      </div>
                      <a
                        v-else
                        class="conv-attachment-link"
                        :href="file.downloadUrl || undefined"
                        target="_blank"
                        rel="noopener noreferrer"
                      >{{ file.name }}</a>
                    </div>
                    <a
                      v-else
                      class="conv-attachment-link"
                      :href="file.downloadUrl || undefined"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <el-tag v-if="attachmentKindLabel(file.kind)" size="small" effect="plain" type="info">{{ attachmentKindLabel(file.kind) }}</el-tag>
                      <span>{{ file.name }}</span>
                    </a>
                  </template>
                </div>
              </article>

              <article
                v-for="message in conversationDetail.messages"
                :key="message.id"
                class="conversation-message"
                :class="message.authorRole"
              >
                <header>
                  <strong>{{ message.authorRole === 'admin' ? '管理员' : '我' }}</strong>
                  <time>{{ formatDate(message.createdAt) }}</time>
                </header>
                <p>{{ message.body }}</p>
                <div v-if="message.attachments?.length" class="message-attachments">
                  <template
                    v-for="(file, fileIdx) in message.attachments"
                    :key="file.id || file.token || file.objectKey || `${file.name}-${fileIdx}`"
                  >
                    <div v-if="isImageAttachment(file)" class="conv-image-card">
                      <button
                        v-if="getConversationImageState(file).status === 'loaded'"
                        type="button"
                        class="conv-image-thumb-btn"
                        :title="`点击查看大图：${file.name}`"
                        @click="openConversationImageViewer(file)"
                      >
                        <img :src="getConversationImageState(file).dataUrl" :alt="file.name" class="conv-image-thumb" />
                        <span class="conv-image-name">{{ file.name }}</span>
                      </button>
                      <div v-else-if="getConversationImageState(file).status === 'loading'" class="conv-image-loading">
                        <span>加载预览中…</span>
                        <small>{{ file.name }}</small>
                      </div>
                      <a
                        v-else
                        class="conv-attachment-link"
                        :href="file.downloadUrl || undefined"
                        target="_blank"
                        rel="noopener noreferrer"
                      >{{ file.name }}</a>
                    </div>
                    <a
                      v-else
                      class="conv-attachment-link"
                      :href="file.downloadUrl || undefined"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <el-tag v-if="attachmentKindLabel(file.kind)" size="small" effect="plain" type="info">{{ attachmentKindLabel(file.kind) }}</el-tag>
                      <span>{{ file.name }}</span>
                    </a>
                  </template>
                </div>
              </article>
            </div>

            <el-form
              class="reply-form"
              :class="{ 'is-dragover': replyDragOver }"
              label-position="top"
              @submit.prevent="sendReply"
              @paste="handleReplyPaste"
              @dragenter.prevent="onReplyDragEnter"
              @dragover.prevent="onReplyDragOver"
              @dragleave="onReplyDragLeave"
              @drop.prevent="handleReplyDrop"
            >
              <el-form-item label="继续回复">
                <el-input
                  v-model="replyBody"
                  type="textarea"
                  :rows="5"
                  maxlength="2000"
                  show-word-limit
                  placeholder="输入 1–2000 字回复（支持 Ctrl+V 粘贴截图或拖拽文件到此区域）"
                />
              </el-form-item>

              <div class="reply-controls-row">
                <el-button :icon="Paperclip" :disabled="replySending" @click="pickReplyAttachments">
                  添加回复附件（{{ replyAttachments.length }}/5）
                </el-button>
                <div class="reply-diagnostic-picker">
                  <span class="reply-diagnostic-label">附带本次诊断：</span>
                  <el-select v-model="replyDiagnosticTier" size="small" :disabled="replySending" style="width: 150px">
                    <el-option label="不附带诊断" value="none" />
                    <el-option label="附带基础诊断" value="basic" />
                    <el-option label="附带详细诊断" value="detailed" />
                  </el-select>
                </div>
              </div>

              <div v-if="replyAttachments.length" class="attachment-list">
                <div v-for="item in replyAttachments" :key="item.token" class="attachment-item">
                  <button
                    v-if="item.previewDataUrl"
                    type="button"
                    class="attachment-thumb-btn"
                    title="点击查看大图"
                    @click="openPendingImageViewer(replyAttachments, item)"
                  >
                    <img :src="item.previewDataUrl" :alt="item.name" class="attachment-thumb" />
                  </button>
                  <div v-else class="attachment-file-badge">
                    <el-icon><Document /></el-icon>
                  </div>
                  <div class="attachment-name">
                    <span :title="item.name">{{ item.name }}</span>
                    <small>{{ formatSize(item.size) }}</small>
                  </div>
                  <el-button link type="danger" :disabled="replySending" @click="removeReplyAttachment(item.token)">
                    <el-icon><Delete /></el-icon>
                  </el-button>
                </div>
              </div>

              <div v-if="replyError" class="submit-error" role="alert">{{ replyError }}</div>
              <div class="submit-row">
                <span class="progress-text">{{ replyProgressText }}</span>
                <el-button type="primary" :loading="replySending" :disabled="replySending || !replyBody.trim()" @click="sendReply">
                  发送回复
                </el-button>
              </div>
            </el-form>
          </template>
        </el-card>
      </el-col>
    </el-row>

    <el-image-viewer
      v-if="imageViewerVisible"
      :url-list="imageViewerUrls"
      :initial-index="imageViewerIndex"
      teleported
      @close="closeImageViewer"
    />
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Delete, Document, Download, Paperclip } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron'
import { useDiagnostics } from '@/composables/useDiagnostics'
import { useFeedbackRepliesStore } from '@/stores/feedbackReplies'
import { useFeedbackDraftStore } from '@/stores/feedbackDraft'
import { getRendererDiagnosticContext } from '@/utils/diagnosticContext'
import { currentServer } from '@/utils/serverContext'

const MAX_ATTACHMENTS = 5
const MAX_TOTAL_ATTACHMENT_BYTES = 30 * 1024 * 1024

const categories = [
  { label: '功能异常', value: 'bug' },
  { label: '操作问题', value: 'operation' },
  { label: '数据问题', value: 'data' },
  { label: '功能建议', value: 'suggestion' },
  { label: '其他', value: 'other' }
]

const captureAreas = computed(() => {
  const isInternational = currentServer?.id === 'international'
  return [
    { value: 'priceCheck', label: isInternational ? '国际服查价' : '国服查价' },
    { value: 'analysisRules', label: '分析规则热更' },
    { value: 'localization', label: '游戏汉化' },
    { value: 'marketLocalization', label: '市集汉化' },
    { value: 'sanctum', label: '圣所辅助' },
    { value: 'mapTracker', label: '刷图计时' },
    { value: 'faustus', label: '浮士德改价' },
    { value: 'stashValuation', label: '仓库估值' },
    { value: 'pobExport', label: 'POB 导出' },
    { value: 'pobAdvisor', label: 'POB 构筑顾问' },
    { value: 'pobLauncher', label: 'POB 启动助手' },
    { value: 'crafting', label: '做装模拟' },
    { value: 'items', label: '物品制作' },
    { value: 'bag', label: '背包入库' },
    { value: 'map', label: '地图洗图' },
    { value: 'combat', label: '战斗辅助' },
    { value: 'story', label: '剧情指引' },
    { value: 'shop', label: '混沌配方' },
    { value: 'stashPickup', label: '仓库取件' },
    { value: 'junfeng', label: '君锋镇取件' },
    { value: 'puzzle', label: '海图拼图' },
    { value: 'clientEvents', label: '日志事件中心' },
    { value: 'shortcuts', label: '快捷键' },
    { value: 'update', label: '应用更新' },
    { value: 'system', label: '系统环境' }
  ]
})

const captureSymptoms = [
  { value: 'cannot_start', label: '无法启动' }, { value: 'wrong_result', label: '结果错误' },
  { value: 'stops_during_use', label: '中途停止' }, { value: 'slow_or_stuck', label: '卡顿' },
  { value: 'intermittent', label: '偶发失效' }, { value: 'crash_or_exit', label: '崩溃退出' },
  { value: 'other_unexpected', label: '其他异常' }
]

const STATUS_META = {
  new: { label: '待处理', type: 'info' },
  in_progress: { label: '处理中', type: 'warning' },
  resolved: { label: '已解决', type: 'success' },
  closed: { label: '已关闭', type: 'info' }
}

const form = reactive({
  category: '',
  title: '',
  description: '',
  contact: '',
  includeDetailedDiagnostics: false,
  includePuzzleEvidence: false
})
const errors = reactive({ category: '', title: '', description: '', contact: '' })
const attachments = ref([])
const submitting = ref(false)
const submitError = ref('')
const successId = ref('')
const progress = ref(null)
const activeView = ref('submit')
const conversationItems = ref([])
const listLoading = ref(false)
const listError = ref('')
const selectedFeedbackId = ref('')
const conversationDetail = ref(null)
const conversationLoading = ref(false)
const conversationError = ref('')
const replyBody = ref('')
const replyAttachments = ref([])
const replyDiagnosticTier = ref('none')
const replySending = ref(false)
const replyProgress = ref(null)
const replyError = ref('')
const replyClientMessageId = ref('')
const captureDialogVisible = ref(false)
const captureArea = ref('')
const captureSymptom = ref('')
const puzzleEvidence = ref(null)
const puzzleEvidenceLoading = ref(false)
const puzzleEvidenceError = ref('')
const prefillContext = ref(null)

// 诊断预览弹窗状态
const diagnosticPreviewVisible = ref(false)
const previewTier = ref('basic')
const diagnosticPreview = ref(null)
const diagnosticPreviewError = ref('')
const previewJsonExpanded = ref([])

// 拖拽状态
const submitDragOver = ref(false)
const replyDragOver = ref(false)
let submitDragDepth = 0
let replyDragDepth = 0

// 图片灯箱与会话图片预览缓存
const imageViewerVisible = ref(false)
const imageViewerUrls = ref([])
const imageViewerIndex = ref(0)
const conversationImageCache = reactive({})

let removeProgressListener = null
let removeReplyProgressListener = null
let conversationRequestId = 0
let previewRequestId = 0

const {
  diagnosticsExporting,
  diagnosticsPreviewLoading,
  diagnosticCapture,
  diagnosticCaptureLoading,
  captureStatusText,
  startDiagnosticCapture,
  finishAndExportDiagnosticCapture,
  prepareDiagnosticCaptureForFeedback,
  previewDiagnostics,
  exportDiagnostics,
  cancelDiagnosticCapture,
  clearSubmittedDiagnosticCapture
} = useDiagnostics()

const feedbackRepliesStore = useFeedbackRepliesStore()
const feedbackDraftStore = useFeedbackDraftStore()
const route = useRoute()

const effectiveDiagnosticTier = computed(() => (
  form.includeDetailedDiagnostics || Boolean(diagnosticCapture.value) ? 'detailed' : 'basic'
))

const totalSize = computed(() => attachments.value.reduce((sum, item) => sum + Number(item.size || 0), 0))
const totalSizeText = computed(() => formatSize(totalSize.value))

const progressText = computed(() => {
  if (!submitting.value || !progress.value) return ''
  if (progress.value.phase === 'finishing-diagnostics') return '正在结束诊断会话…'
  if (progress.value.phase === 'authenticating') return '正在建立匿名身份…'
  if (progress.value.phase === 'uploading') return `正在上传 ${progress.value.index}/${progress.value.total}：${progress.value.fileName}`
  if (progress.value.phase === 'saving') return '正在保存反馈…'
  return ''
})

const replyProgressText = computed(() => {
  if (!replySending.value || !replyProgress.value) return ''
  if (replyProgress.value.phase === 'authenticating') return '正在建立匿名身份…'
  if (replyProgress.value.phase === 'uploading') return `正在上传 ${replyProgress.value.index}/${replyProgress.value.total}：${replyProgress.value.fileName}`
  if (replyProgress.value.phase === 'saving') return '正在保存回复…'
  return ''
})

const selectedConversationMeta = computed(() => {
  const fromList = conversationItems.value.find(item => item.id === selectedFeedbackId.value)
  const fromDetail = conversationDetail.value?.feedback
  if (!fromList && !fromDetail) return null
  return {
    feedbackId: fromDetail?.feedbackId || fromList?.feedbackId || '',
    status: fromDetail?.status || fromList?.status || '',
    replyState: fromDetail?.replyState || fromList?.replyState || '',
    diagnosticsTier: fromDetail?.diagnosticsTier || fromList?.diagnosticsTier || ''
  }
})

const formattedPreviewJson = computed(() => {
  if (!diagnosticPreview.value?.snapshot) return ''
  try {
    return JSON.stringify(diagnosticPreview.value.snapshot, null, 2)
  } catch {
    return String(diagnosticPreview.value.snapshot)
  }
})

const previewSummaryView = computed(() => {
  const summary = diagnosticPreview.value?.summary || {}
  const snapshot = diagnosticPreview.value?.snapshot || {}
  const serverMode = summary.serverMode || snapshot.server?.mode || snapshot.server?.id || ''
  const appVersion = snapshot.application?.version || '—'
  const gameVersion = summary.gameVersion
    || snapshot.subsystems?.analysisRules?.gameVersion
    || snapshot.subsystems?.priceCheck?.catalogGameVersion
    || snapshot.subsystems?.localization?.sourceGameVersion
    || '—'
  const ruleSource = summary.ruleSource || snapshot.subsystems?.analysisRules?.source || ''
  const ruleReleaseId = summary.ruleReleaseId || snapshot.subsystems?.analysisRules?.releaseId || ''
  const ruleSeq = summary.ruleSeq ?? snapshot.subsystems?.analysisRules?.ruleSeq ?? 0
  const ruleSourceText = ruleSource === 'cloud' ? '云端热更' : (ruleSource === 'builtin' ? '安装包内置' : '未知')
  const ruleVersionPart = ruleReleaseId || (ruleSeq > 0 ? `#${ruleSeq}` : '')
  const rulesText = ruleVersionPart ? `${ruleSourceText} · ${ruleVersionPart}` : ruleSourceText
  const ruleFallbackReason = summary.ruleFallbackReason || snapshot.subsystems?.analysisRules?.fallbackReason || ''

  const locMode = summary.localizationMode || snapshot.subsystems?.localization?.mode || ''
  const localizationText = locMode === 'simplified'
    ? '简体汉化'
    : (locMode === 'traditional' ? '繁体汉化' : (locMode ? String(locMode) : '未启用 / 默认'))

  const gameFound = summary.gameFound ?? snapshot.game?.found
  const displayMode = summary.gameDisplayMode || snapshot.game?.displayMode || ''
  const administrator = summary.administrator ?? snapshot.system?.administrator
  const windowParts = [
    gameFound === true ? '已检测到游戏' : (gameFound === false ? '未检测到游戏' : '窗口未知'),
    displayMode ? displayModeLabel(displayMode) : '',
    administrator === true ? '管理员权限' : (administrator === false ? '普通权限' : '')
  ].filter(Boolean)

  const findingCount = Number(summary.findingCount ?? snapshot.findings?.length ?? 0)
  const errorLogCount = Number(summary.errorLogCount ?? 0)
  const priceCheckErrorCount = Number(summary.priceCheckErrorCount ?? snapshot.priceCheckErrors?.length ?? 0)
  const countsText = previewTier.value === 'detailed'
    ? `线索 ${findingCount} · 错误日志 ${errorLogCount} · 查价报错 ${priceCheckErrorCount}`
    : `异常线索 ${findingCount} 条`

  const rawServerMismatch = summary.serverMismatch ?? snapshot.game?.serverMismatch
  const serverMismatch = typeof rawServerMismatch === 'object' && rawServerMismatch !== null
    ? Boolean(rawServerMismatch.mismatch)
    : Boolean(rawServerMismatch)

  return {
    serverMode,
    appVersion,
    gameVersion,
    rulesText,
    ruleFallbackReason,
    localizationText,
    gameWindowText: windowParts.join(' · ') || '—',
    serverMismatch,
    countsText,
    hasCrashDumps: Boolean(summary.hasCrashDumps),
    topFindingCodes: Array.isArray(summary.topFindingCodes) ? summary.topFindingCodes : []
  }
})

function lengthOf(value) { return [...String(value || '').trim()].length }

function validate() {
  errors.category = form.category ? '' : '请选择反馈类型'
  errors.title = !lengthOf(form.title) ? '请输入标题' : lengthOf(form.title) > 80 ? '标题不能超过 80 个字符' : ''
  errors.description = !lengthOf(form.description) ? '请输入详细描述' : lengthOf(form.description) > 2000 ? '详细描述不能超过 2000 个字符' : ''
  errors.contact = lengthOf(form.contact) <= 200 ? '' : '联系方式不能超过 200 个字符'
  return !Object.values(errors).some(Boolean)
}

function formatSize(bytes) {
  const num = Number(bytes) || 0
  if (num < 1024) return `${num} B`
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`
  return `${(num / 1024 / 1024).toFixed(1)} MB`
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
    : '—'
}

function replyStateLabel(value) {
  return value === 'replied' ? '已回复' : value === 'followed_up' ? '已追问，等待回复' : '等待回复'
}

function feedbackStatusLabel(value) {
  return STATUS_META[value]?.label || String(value || '')
}

function feedbackStatusTagType(value) {
  return STATUS_META[value]?.type || 'info'
}

function diagnosticTierTagText(tier) {
  if (tier === 'detailed') return '详细诊断'
  if (tier === 'basic') return '基础诊断'
  if (tier === 'legacy') return '旧版诊断'
  return ''
}

function serverModeLabel(mode) {
  if (mode === 'cn') return '国服'
  if (mode === 'international') return '国际服'
  return mode ? String(mode) : '未知'
}

function displayModeLabel(mode) {
  const labels = {
    borderless: '无边框窗口',
    windowed: '窗口化',
    fullscreen: '独占全屏',
    minimized: '已最小化'
  }
  return labels[mode] || String(mode || '')
}

function attachmentKindLabel(kind) {
  const value = String(kind || '')
  if (value === 'diagnostics') return '诊断报告'
  if (value === 'price-check-error') return '查价上下文'
  if (value.startsWith('puzzle-evidence')) return '海图证据'
  return ''
}

function isImageAttachment(file) {
  if (!file) return false
  const mime = String(file.mimeType || '').toLowerCase()
  if (mime.startsWith('image/')) return true
  const name = String(file.name || '').toLowerCase()
  return /\.(png|jpe?g|webp|gif)$/i.test(name)
}

function isConversationUnread(id) {
  return feedbackRepliesStore.unread.some(item => item.id === id)
}

function extractRegisteredAttachments(result) {
  if (!result) return []
  if (Array.isArray(result.attachments)) return result.attachments.filter(Boolean)
  if (result.attachment && typeof result.attachment === 'object') return [result.attachment]
  return []
}

function mergePendingAttachments(targetRef, incoming, setError) {
  const existing = targetRef.value
  const existingTokens = new Set(existing.map(item => item.token))
  const uniqueIncoming = incoming.filter(item => item?.token && !existingTokens.has(item.token))
  if (!uniqueIncoming.length) return true
  const next = [...existing, ...uniqueIncoming]
  if (next.length > MAX_ATTACHMENTS) {
    setError(`最多选择 ${MAX_ATTACHMENTS} 个附件`)
    return false
  }
  if (next.reduce((sum, item) => sum + Number(item.size || 0), 0) > MAX_TOTAL_ATTACHMENT_BYTES) {
    setError('附件合计不能超过 30MB')
    return false
  }
  targetRef.value = next
  return true
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('当前环境不支持读取剪贴板图片'))
      return
    }
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(file)
  })
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('当前环境不支持读取文本文件'))
      return
    }
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取文本文件失败'))
    reader.readAsText(file)
  })
}

function extFromImageMime(mimeType) {
  const lower = String(mimeType || '').toLowerCase()
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg'
  if (lower.includes('webp')) return 'webp'
  if (lower.includes('gif')) return 'gif'
  return 'png'
}

function buildClipboardImageName(file) {
  const mimeType = file?.type || 'image/png'
  const rawName = String(file?.name || '').trim()
  if (rawName && rawName.toLowerCase() !== 'image.png') return rawName
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  return `screenshot-${stamp}.${extFromImageMime(mimeType)}`
}

async function addImageFilesFromMemory(imageFiles, targetRef, setError, { notifySuccess = false } = {}) {
  const added = []
  for (const file of imageFiles) {
    if (targetRef.value.length + added.length >= MAX_ATTACHMENTS) {
      setError(`最多选择 ${MAX_ATTACHMENTS} 个附件`)
      break
    }
    const dataUrl = await readFileAsDataUrl(file)
    const commaIdx = dataUrl.indexOf(',')
    const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
    const mimeType = file.type || 'image/png'
    const name = buildClipboardImageName(file)
    const result = await electronApi.feedback.addClipboardImage?.({ name, mimeType, dataBase64 })
    if (!result?.success) {
      setError(result?.error || '图片附件添加失败，请重试')
      continue
    }
    const items = extractRegisteredAttachments(result).map(item => ({
      ...item,
      previewDataUrl: item.previewDataUrl || dataUrl
    }))
    added.push(...items)
  }
  if (added.length) {
    const merged = mergePendingAttachments(targetRef, added, setError)
    if (merged && notifySuccess && typeof window !== 'undefined') {
      ElMessage.success(added.length > 1 ? `已添加 ${added.length} 张剪贴板图片` : '已粘贴剪贴板截图')
    }
  }
}

async function handlePasteImages(event, targetRef, setError, isBusy) {
  if (isBusy) return
  const clipboardItems = Array.from(event.clipboardData?.items || [])
  const imageFiles = clipboardItems
    .filter(item => item.kind === 'file' && String(item.type || '').startsWith('image/'))
    .map(item => item.getAsFile())
    .filter(Boolean)
  if (!imageFiles.length) return
  event.preventDefault()
  setError('')
  try {
    await addImageFilesFromMemory(imageFiles, targetRef, setError, { notifySuccess: true })
  } catch (error) {
    setError(error?.message || '剪贴板图片处理失败，请重试')
  }
}

function handleSubmitPaste(event) {
  void handlePasteImages(event, attachments, msg => { submitError.value = msg }, submitting.value)
}

function handleReplyPaste(event) {
  void handlePasteImages(event, replyAttachments, msg => { replyError.value = msg }, replySending.value)
}

function resolveDroppedFilePath(file) {
  if (!file) return ''
  if (typeof file.path === 'string' && file.path.trim()) return file.path.trim()
  try {
    const resolved = electronApi.overlay?.getPathForFile?.(file)
    if (typeof resolved === 'string' && resolved.trim()) return resolved.trim()
  } catch { /* 无 Electron webUtils 时回退到内存读取 */ }
  return ''
}

async function handleDroppedFileList(fileList, targetRef, setError, isBusy) {
  if (isBusy) return
  const files = Array.from(fileList || []).filter(Boolean)
  if (!files.length) return
  setError('')

  const filePaths = []
  const fallbackImages = []
  const fallbackTexts = []
  for (const file of files) {
    const localPath = resolveDroppedFilePath(file)
    if (localPath) {
      filePaths.push(localPath)
    } else if (String(file.type || '').startsWith('image/')) {
      fallbackImages.push(file)
    } else if (String(file.type || '').startsWith('text/') || /\.(txt|log|json|md)$/i.test(file.name || '')) {
      fallbackTexts.push(file)
    }
  }

  try {
    if (filePaths.length) {
      const result = await electronApi.feedback.registerDroppedFiles?.(filePaths)
      if (!result?.success) {
        setError(result?.error || '拖拽文件添加失败，请重试')
      } else {
        mergePendingAttachments(targetRef, extractRegisteredAttachments(result), setError)
      }
    }
    if (fallbackImages.length) {
      await addImageFilesFromMemory(fallbackImages, targetRef, setError)
    }
    for (const file of fallbackTexts) {
      if (targetRef.value.length >= MAX_ATTACHMENTS) {
        setError(`最多选择 ${MAX_ATTACHMENTS} 个附件`)
        break
      }
      const content = await readFileAsText(file)
      const result = await electronApi.feedback.addTextAttachment?.({
        name: file.name || 'attachment.txt',
        content,
        mimeType: file.type || 'text/plain'
      })
      if (!result?.success) {
        setError(result?.error || '文本附件添加失败')
        continue
      }
      mergePendingAttachments(targetRef, extractRegisteredAttachments(result), setError)
    }
    if (!filePaths.length && !fallbackImages.length && !fallbackTexts.length) {
      setError('当前拖入的文件类型不受支持或无法读取本地路径，请尝试点击「添加图片或文件」')
    }
  } catch (error) {
    setError(error?.message || '拖拽文件处理失败，请重试')
  }
}

function onSubmitDragEnter() {
  if (submitting.value) return
  submitDragDepth += 1
  submitDragOver.value = true
}
function onSubmitDragOver() {
  if (submitting.value) return
  submitDragOver.value = true
}
function onSubmitDragLeave() {
  submitDragDepth = Math.max(0, submitDragDepth - 1)
  if (submitDragDepth === 0) submitDragOver.value = false
}
function handleSubmitDrop(event) {
  submitDragDepth = 0
  submitDragOver.value = false
  void handleDroppedFileList(event.dataTransfer?.files, attachments, msg => { submitError.value = msg }, submitting.value)
}

function onReplyDragEnter() {
  if (replySending.value) return
  replyDragDepth += 1
  replyDragOver.value = true
}
function onReplyDragOver() {
  if (replySending.value) return
  replyDragOver.value = true
}
function onReplyDragLeave() {
  replyDragDepth = Math.max(0, replyDragDepth - 1)
  if (replyDragDepth === 0) replyDragOver.value = false
}
function handleReplyDrop(event) {
  replyDragDepth = 0
  replyDragOver.value = false
  void handleDroppedFileList(event.dataTransfer?.files, replyAttachments, msg => { replyError.value = msg }, replySending.value)
}

async function pickAttachments() {
  submitError.value = ''
  const result = await electronApi.feedback.pickAttachments()
  if (!result?.success) {
    submitError.value = result?.error || '附件选择失败，请重试'
    return
  }
  if (result.canceled) return
  mergePendingAttachments(attachments, extractRegisteredAttachments(result), msg => { submitError.value = msg })
}

function removeAttachment(token) {
  attachments.value = attachments.value.filter(item => item.token !== token)
}

function openPendingImageViewer(list, targetItem) {
  const urls = list.map(item => item.previewDataUrl).filter(Boolean)
  if (!urls.length) return
  const index = Math.max(0, urls.indexOf(targetItem.previewDataUrl))
  imageViewerUrls.value = urls
  imageViewerIndex.value = index
  imageViewerVisible.value = true
}

function closeImageViewer() {
  imageViewerVisible.value = false
  imageViewerUrls.value = []
  imageViewerIndex.value = 0
}

function attachmentCacheKey(file) {
  return String(file?.objectKey || file?.id || file?.downloadUrl || file?.name || '')
}

function getConversationImageState(file) {
  const key = attachmentCacheKey(file)
  return conversationImageCache[key] || { status: 'idle', dataUrl: '' }
}

function collectConversationImageAttachments(detail) {
  if (!detail) return []
  const list = []
  for (const file of detail.feedback?.attachments || []) {
    if (isImageAttachment(file)) list.push(file)
  }
  for (const msg of detail.messages || []) {
    for (const file of msg.attachments || []) {
      if (isImageAttachment(file)) list.push(file)
    }
  }
  return list
}

async function loadConversationImagePreviews(detail, requestId) {
  if (typeof electronApi.feedback?.previewAttachment !== 'function') return
  const feedbackId = detail?.feedback?.id || selectedFeedbackId.value
  const imageFiles = collectConversationImageAttachments(detail)
  if (!imageFiles.length) return

  await Promise.all(imageFiles.map(async file => {
    const key = attachmentCacheKey(file)
    if (!key) return
    const current = conversationImageCache[key]
    if (current?.status === 'loaded' || current?.status === 'loading') return
    conversationImageCache[key] = { status: 'loading', dataUrl: '' }
    try {
      const result = await electronApi.feedback.previewAttachment({
        feedbackId,
        objectKey: file.objectKey || '',
        downloadUrl: file.downloadUrl || '',
        mimeType: file.mimeType || ''
      })
      if (requestId !== conversationRequestId) return
      if (result?.success && result.dataUrl) {
        conversationImageCache[key] = { status: 'loaded', dataUrl: result.dataUrl }
      } else {
        conversationImageCache[key] = { status: 'error', dataUrl: '' }
      }
    } catch {
      if (requestId === conversationRequestId) {
        conversationImageCache[key] = { status: 'error', dataUrl: '' }
      }
    }
  }))
}

function openConversationImageViewer(targetFile) {
  const targetKey = attachmentCacheKey(targetFile)
  const targetState = conversationImageCache[targetKey]
  if (!targetState?.dataUrl) return
  const allImages = collectConversationImageAttachments(conversationDetail.value)
  const loadedUrls = []
  let activeIdx = 0
  for (const file of allImages) {
    const key = attachmentCacheKey(file)
    const state = conversationImageCache[key]
    if (state?.status === 'loaded' && state.dataUrl) {
      if (key === targetKey) activeIdx = loadedUrls.length
      loadedUrls.push(state.dataUrl)
    }
  }
  if (!loadedUrls.length) return
  imageViewerUrls.value = loadedUrls
  imageViewerIndex.value = activeIdx
  imageViewerVisible.value = true
}

async function openDiagnosticPreview() {
  previewTier.value = effectiveDiagnosticTier.value
  previewJsonExpanded.value = []
  diagnosticPreviewVisible.value = true
  await loadDiagnosticPreview()
}

async function loadDiagnosticPreview() {
  const reqId = ++previewRequestId
  diagnosticPreviewError.value = ''
  const result = await previewDiagnostics({
    tier: previewTier.value,
    captureId: diagnosticCapture.value?.captureId || null
  })
  if (reqId !== previewRequestId) return
  if (!result.success) {
    diagnosticPreview.value = null
    diagnosticPreviewError.value = result.error || '诊断内容预览加载失败'
    return
  }
  diagnosticPreview.value = result
}

async function copyPreviewJson() {
  if (!formattedPreviewJson.value) return
  await electronApi.clipboard.writeText(formattedPreviewJson.value)
  ElMessage.success('脱敏诊断 JSON 已复制')
}

async function beginCapture() {
  if (!await startDiagnosticCapture(captureArea.value, captureSymptom.value)) return
  form.includeDetailedDiagnostics = true
  captureDialogVisible.value = false
  captureArea.value = ''
  captureSymptom.value = ''
}

async function cancelCapture() {
  if (!await cancelDiagnosticCapture()) return
  form.includeDetailedDiagnostics = false
}

async function loadPuzzleEvidenceSummary() {
  puzzleEvidenceLoading.value = true
  puzzleEvidenceError.value = ''
  try {
    const result = await electronApi.feedback.getPuzzleEvidenceSummary()
    if (!result?.success) throw new Error('最近海图识别失败证据暂时无法读取')
    puzzleEvidence.value = result.evidence || null
    if (!puzzleEvidence.value) form.includePuzzleEvidence = false
  } catch (error) {
    puzzleEvidence.value = null
    form.includePuzzleEvidence = false
    puzzleEvidenceError.value = error?.message || '最近海图识别失败证据暂时无法读取'
  } finally {
    puzzleEvidenceLoading.value = false
  }
}

async function discardPuzzleEvidence() {
  const referenceId = puzzleEvidence.value?.referenceId
  if (!referenceId || puzzleEvidenceLoading.value) return
  puzzleEvidenceLoading.value = true
  puzzleEvidenceError.value = ''
  try {
    const result = await electronApi.feedback.discardPuzzleEvidence(referenceId)
    if (!result?.success) throw new Error('本地失败证据删除失败，请稍后重试')
    puzzleEvidence.value = null
    form.includePuzzleEvidence = false
  } catch (error) {
    puzzleEvidenceError.value = error?.message || '本地失败证据删除失败，请稍后重试'
  } finally {
    puzzleEvidenceLoading.value = false
  }
}

function resetForm() {
  form.category = ''
  form.title = ''
  form.description = ''
  form.contact = ''
  form.includeDetailedDiagnostics = false
  form.includePuzzleEvidence = false
  attachments.value = []
  prefillContext.value = null
}

async function attachDraftItemText(itemTextAttachment) {
  if (!itemTextAttachment?.content || typeof electronApi.feedback?.addTextAttachment !== 'function') return ''
  try {
    const result = await electronApi.feedback.addTextAttachment({
      name: itemTextAttachment.fileName || 'price-check-item.txt',
      content: itemTextAttachment.content,
      mimeType: itemTextAttachment.mimeType || 'text/plain'
    })
    if (!result?.success) return ''
    const registered = extractRegisteredAttachments(result)
    if (!registered.length) return ''
    const merged = mergePendingAttachments(attachments, registered, () => {})
    return merged ? (registered[0]?.name || itemTextAttachment.fileName || 'price-check-item.txt') : ''
  } catch {
    return ''
  }
}

async function applyFeedbackDraft(draft) {
  if (!draft) return
  activeView.value = 'submit'
  successId.value = ''
  submitError.value = ''
  form.category = categories.some(entry => entry.value === draft.category) ? draft.category : 'bug'
  form.title = draft.title || ''
  form.description = draft.description || ''
  errors.category = ''
  errors.title = ''
  errors.description = ''
  const nextContext = {
    truncated: Boolean(draft.truncated),
    itemTextAttachment: draft.itemTextAttachment || null,
    attachedFileName: ''
  }
  prefillContext.value = nextContext

  if (draft.itemTextAttachment?.content && draft.autoAttachItemText !== false) {
    const attachedName = await attachDraftItemText(draft.itemTextAttachment)
    if (attachedName && prefillContext.value === nextContext) {
      prefillContext.value = { ...nextContext, attachedFileName: attachedName }
    }
  }

  if (typeof window !== 'undefined') {
    const tip = prefillContext.value?.attachedFileName
      ? `已自动带入物品分析错误上下文，并挂入附件「${prefillContext.value.attachedFileName}」`
      : '已自动带入物品分析错误上下文，可直接补充说明后提交'
    ElMessage.info(tip)
  }
}

async function copyPrefillItemText() {
  const content = prefillContext.value?.itemTextAttachment?.content
  if (!content) return
  await electronApi.clipboard.writeText(content)
  ElMessage.success('完整物品原始文本已复制')
}

async function submitFeedback() {
  if (submitting.value || !validate()) return
  submitting.value = true
  submitError.value = ''
  successId.value = ''
  progress.value = { phase: 'finishing-diagnostics' }
  try {
    const prepared = await prepareDiagnosticCaptureForFeedback()
    if (!prepared.success) {
      submitError.value = prepared.error || '诊断会话结束失败，请重试'
      return
    }
    progress.value = { phase: 'authenticating' }
    const diagnosticTier = (Boolean(prepared.captureId) || form.includeDetailedDiagnostics) ? 'detailed' : 'basic'
    const includePuzzleEvidence = Boolean(form.includePuzzleEvidence && puzzleEvidence.value?.referenceId)
    const result = await electronApi.feedback.submit({
      category: form.category,
      title: form.title,
      description: form.description,
      contact: form.contact,
      diagnosticTier,
      ...(prepared.captureId ? { diagnosticCaptureId: prepared.captureId } : {}),
      includePuzzleEvidence,
      ...(includePuzzleEvidence ? { puzzleFailureEvidenceId: puzzleEvidence.value.referenceId } : {}),
      attachmentTokens: attachments.value.map(item => item.token),
      rendererContext: getRendererDiagnosticContext()
    })
    if (!result?.success) {
      submitError.value = result?.error || '反馈提交失败，请稍后重试'
      if (result?.errorCode === 'FEEDBACK_EVIDENCE_UNAVAILABLE') {
        await loadPuzzleEvidenceSummary()
        puzzleEvidenceError.value = '海图识别失败证据已失效。表单和其他附件已保留；请取消勾选海图证据或重新复现后再提交。'
      }
      return
    }
    successId.value = result.feedbackId
    feedbackRepliesStore.registerSubmitted(result.id)
    clearSubmittedDiagnosticCapture(prepared.captureId)
    puzzleEvidence.value = null
    resetForm()
    activeView.value = 'mine'
    await loadConversations()
    await openConversation(result.id)
  } catch {
    submitError.value = '反馈提交失败，请检查网络后重试'
  } finally {
    submitting.value = false
    progress.value = null
  }
}

async function handleViewChange(name) {
  if (name === 'mine' && !conversationItems.value.length) await loadConversations()
}

let focusingTarget = ''
async function focusFeedbackFromQuery(id) {
  const targetId = String(id || '')
  if (!targetId || (selectedFeedbackId.value === targetId && activeView.value === 'mine') || focusingTarget === targetId) return
  focusingTarget = targetId
  try {
    if (!conversationItems.value.length) await loadConversations()
    if (!conversationItems.value.some(item => item.id === targetId)) return
    activeView.value = 'mine'
    await openConversation(targetId)
  } finally { focusingTarget = '' }
}

async function loadConversations() {
  listLoading.value = true; listError.value = ''
  try {
    const result = await electronApi.feedback.list()
    if (!result?.success) throw new Error(result?.error || '反馈列表加载失败')
    conversationItems.value = result.items || []
    // 兜底：通知跳转时列表可能尚未就绪（启动检查失败后手动刷新等），就绪后重试选中。
    const pendingId = String(route.query.feedbackId || '')
    if (pendingId && selectedFeedbackId.value !== pendingId && conversationItems.value.some(item => item.id === pendingId)) {
      void focusFeedbackFromQuery(pendingId)
    }
  } catch (error) { listError.value = error.message }
  finally { listLoading.value = false }
}

async function refreshConversations() {
  await Promise.all([
    loadConversations(),
    selectedFeedbackId.value ? loadConversation(selectedFeedbackId.value) : Promise.resolve()
  ])
}

async function openConversation(id) {
  selectedFeedbackId.value = id
  conversationDetail.value = null
  conversationError.value = ''
  replyBody.value = ''
  replyAttachments.value = []
  replyDiagnosticTier.value = 'none'
  replyClientMessageId.value = ''
  replyError.value = ''
  await loadConversation(id)
  if (selectedFeedbackId.value === id && conversationDetail.value) {
    const listItem = conversationItems.value.find(item => item.id === id)
    feedbackRepliesStore.markSeen(id, listItem?.adminReplyCount, listItem?.lastMessageAuthor)
  }
}

async function loadConversation(id) {
  if (!id) return
  const requestId = ++conversationRequestId
  conversationLoading.value = true; conversationError.value = ''
  try {
    const result = await electronApi.feedback.conversation(id)
    if (requestId !== conversationRequestId || selectedFeedbackId.value !== id) return
    if (!result?.success) throw new Error(result?.error || '会话加载失败')
    conversationDetail.value = result.conversation
    void loadConversationImagePreviews(result.conversation, requestId)
  } catch (error) {
    if (requestId === conversationRequestId && selectedFeedbackId.value === id) {
      conversationError.value = error.message
    }
  } finally {
    if (requestId === conversationRequestId) {
      conversationLoading.value = false
    }
  }
}

async function pickReplyAttachments() {
  replyError.value = ''
  const result = await electronApi.feedback.pickReplyAttachments()
  if (!result?.success) { replyError.value = result?.error || '附件选择失败'; return }
  if (result.canceled) return
  mergePendingAttachments(replyAttachments, extractRegisteredAttachments(result), msg => { replyError.value = msg })
}

function removeReplyAttachment(token) {
  replyAttachments.value = replyAttachments.value.filter(item => item.token !== token)
}

async function sendReply() {
  const targetFeedbackId = selectedFeedbackId.value
  if (replySending.value || !targetFeedbackId || !replyBody.value.trim()) return
  replySending.value = true; replyError.value = ''; replyProgress.value = { phase: 'authenticating' }
  if (!replyClientMessageId.value) replyClientMessageId.value = crypto.randomUUID()
  const body = replyBody.value
  const attachmentTokens = replyAttachments.value.map(item => item.token)
  const clientMessageId = replyClientMessageId.value
  const diagnosticTier = replyDiagnosticTier.value
  try {
    const result = await electronApi.feedback.reply({
      feedbackId: targetFeedbackId,
      clientMessageId,
      body,
      attachmentTokens,
      diagnosticTier,
      rendererContext: getRendererDiagnosticContext()
    })
    if (!result?.success) {
      if (selectedFeedbackId.value === targetFeedbackId) replyError.value = result?.error || '回复发送失败'
      return
    }
    feedbackRepliesStore.reactivate(targetFeedbackId)
    if (selectedFeedbackId.value === targetFeedbackId) {
      replyBody.value = ''
      replyAttachments.value = []
      replyDiagnosticTier.value = 'none'
      replyClientMessageId.value = ''
    }
    await Promise.all([
      selectedFeedbackId.value === targetFeedbackId ? loadConversation(targetFeedbackId) : Promise.resolve(),
      loadConversations()
    ])
  } catch {
    if (selectedFeedbackId.value === targetFeedbackId) replyError.value = '回复发送失败，请检查网络后重试'
  } finally {
    replySending.value = false; replyProgress.value = null
  }
}

watch(diagnosticCapture, capture => {
  if (capture) form.includeDetailedDiagnostics = true
})

watch([activeView, selectedFeedbackId], ([view, id]) => {
  feedbackRepliesStore.setActiveConversation(view === 'mine' ? id : '')
}, { immediate: true })

watch(() => feedbackRepliesStore.lastRealtimeEvent, async (event) => {
  if (!event) return
  if (activeView.value === 'mine' || conversationItems.value.length) {
    await loadConversations()
  }
  const currentId = selectedFeedbackId.value
  if (!currentId) return
  const targetId = String(event.feedbackId || '')
  const currentCode = String(conversationDetail.value?.feedback?.feedbackId || '')
  if (targetId && (targetId === currentId || (currentCode && targetId === currentCode))) {
    await loadConversation(currentId)
    if (activeView.value === 'mine' && selectedFeedbackId.value === currentId) {
      const listItem = conversationItems.value.find(item => item.id === currentId)
      feedbackRepliesStore.markSeen(currentId, listItem?.adminReplyCount, listItem?.lastMessageAuthor)
    }
  }
})

async function copyTextValue(value, successMessage) {
  if (!value) return
  await electronApi.clipboard.writeText(value)
  ElMessage.success(successMessage)
}

async function copyFeedbackId() {
  if (!successId.value) return
  await electronApi.clipboard.writeText(successId.value)
  ElMessage.success('反馈编号已复制')
}

onMounted(() => {
  removeProgressListener = electronApi.feedback.onProgress(value => { progress.value = value })
  removeReplyProgressListener = electronApi.feedback.onReplyProgress(value => { replyProgress.value = value })
  loadConversations()
  loadPuzzleEvidenceSummary()
})

watch(() => route.query.feedbackId, (id) => {
  if (route.path !== '/settings') return
  void focusFeedbackFromQuery(id)
}, { immediate: true })

watch(() => feedbackDraftStore.draft, (pending) => {
  if (!pending) return
  const consumed = feedbackDraftStore.consumeDraft()
  if (consumed) void applyFeedbackDraft(consumed)
}, { immediate: true })

onBeforeUnmount(() => {
  conversationRequestId += 1
  previewRequestId += 1
  feedbackRepliesStore.setActiveConversation('')
  removeProgressListener?.()
  removeProgressListener = null
  removeReplyProgressListener?.()
  removeReplyProgressListener = null
})
</script>

<style scoped lang="less">
.feedback-settings {
  .feedback-heading {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 16px;

    h3 { margin: 0; color: var(--text-primary); font-size: 18px; }
  }

  .feedback-unread-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-left: 6px;
    border-radius: 50%;
    background: var(--el-color-danger);
  }

  .mine-tab-label { display: inline-flex; align-items: center; }
  .feedback-success, .feedback-prefill { margin-bottom: 16px; }
  .success-banner-title { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .feedback-tabs { margin-bottom: 16px; }
  :deep(.el-card) { background: var(--surface-1, var(--bg-primary)); box-shadow: inset 0 1px rgba(255,255,255,.025); }

  .feedback-grid {
    align-items: start;
  }

  .feedback-form-card :deep(.el-select) { width: 100%; }

  .feedback-evidence {
    display: grid;
    gap: 16px;
  }

  .evidence-header,
  .submit-row,
  .diagnostic-heading-row,
  .attachment-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .evidence-header span:last-child { color: var(--text-secondary); font-size: 12px; }

  .attachment-dropzone {
    padding: 12px;
    border: 1px dashed var(--border-base);
    border-radius: 8px;
    background: var(--surface-2, var(--bg-tertiary));
    text-align: center;
    transition: border-color .18s ease, background-color .18s ease;

    &.is-dragover {
      border-color: var(--el-color-primary);
      background: color-mix(in srgb, var(--el-color-primary) 12%, var(--surface-2));
    }

    &.is-disabled {
      opacity: .65;
      pointer-events: none;
    }
  }

  .attachment-button { width: 100%; }
  .dropzone-tip { margin: 8px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
  .limit-copy { margin: 10px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.6; }

  .attachment-list { display: grid; gap: 8px; margin-top: 12px; }
  .attachment-item {
    padding: 8px 10px;
    border: 1px solid var(--border-base);
    border-radius: 6px;
    background: var(--surface-2, var(--bg-tertiary));
  }
  .attachment-thumb-btn {
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 1px solid var(--border-base);
    border-radius: 6px;
    overflow: hidden;
    background: var(--surface-1, var(--bg-primary));
    cursor: zoom-in;
  }
  .attachment-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .attachment-file-badge {
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    background: color-mix(in srgb, var(--el-color-info) 12%, var(--surface-1));
    color: var(--text-secondary);
  }
  .attachment-name { flex: 1; min-width: 0; display: grid; gap: 3px; }
  .attachment-name span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  .attachment-name small { color: var(--text-secondary); font-size: 12px; }

  .basic-diagnostics-strip {
    padding: 10px 12px;
    margin-bottom: 14px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--el-color-success) 35%, var(--border-base));
    background: color-mix(in srgb, var(--el-color-success) 8%, var(--surface-2));
    display: grid;
    gap: 6px;
    justify-items: start;
  }
  .basic-diagnostics-copy {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--text-regular);
  }
  .diagnostic-heading-row strong { color: var(--text-primary); }
  .diagnostic-description { margin: 8px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.6; }
  .diagnostic-capture-alert { margin-top: 12px; }

  .puzzle-evidence-card {
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--el-color-warning) 40%, var(--border-base));
    background: color-mix(in srgb, var(--el-color-warning) 8%, var(--surface-2));
  }
  .puzzle-evidence-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .puzzle-evidence-meta {
    margin: 6px 0 0;
    color: var(--text-secondary);
    font-size: 12px;
    line-height: 1.55;
  }
  .puzzle-evidence-alert { margin-top: 12px; }

  .submit-row { justify-content: flex-end; min-height: 32px; margin-top: 12px; }
  .progress-text { color: var(--text-secondary); font-size: 13px; margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .submit-error { color: var(--danger-color); background: color-mix(in srgb, var(--el-color-danger) 13%, var(--surface-1)); border: 1px solid var(--el-color-danger); padding: 10px 12px; border-radius: 6px; margin: 12px 0; }
  .diagnostic-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }
  .diagnostic-actions :deep(.el-button) { width: 100%; margin-left: 0; }

  .preview-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 14px;
  }
  .preview-tier-info,
  .preview-toolbar-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .preview-size { color: var(--text-secondary); font-size: 12px; }
  .preview-summary-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .preview-summary-item {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-base);
    background: var(--surface-2, var(--bg-tertiary));
    display: grid;
    gap: 4px;
    strong { font-size: 13px; color: var(--text-primary); word-break: break-word; }
  }
  .summary-label { color: var(--text-secondary); font-size: 12px; }
  .summary-warn { color: var(--el-color-warning); font-size: 12px; }
  .preview-findings-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .preview-json-collapse { margin-top: 8px; }
  .preview-json-title {
    display: flex;
    align-items: center;
    gap: 8px;
    small { color: var(--text-secondary); }
  }
  .preview-json-actions {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 6px;
  }
  .diagnostic-json-pre {
    margin: 0;
    padding: 10px 12px;
    max-height: 320px;
    overflow: auto;
    border-radius: 6px;
    background: var(--surface-2, var(--bg-tertiary));
    border: 1px solid var(--border-base);
    font-size: 12px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .preview-footer-tip {
    margin-right: auto;
    color: var(--text-secondary);
    font-size: 12px;
  }

  .conversation-grid { align-items: start; }
  .conversation-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .conversation-detail-header { flex-wrap: wrap; }
  .detail-title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .detail-id-btn { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
  .conversation-list { display: grid; gap: 8px; }
  .conversation-item {
    width: 100%;
    display: block;
    padding: 12px;
    color: var(--text-primary);
    text-align: left;
    background: var(--surface-2, var(--bg-tertiary));
    border: 1px solid var(--border-base);
    border-radius: 8px;
    cursor: pointer;
    transition: border-color .15s ease, background-color .15s ease;
  }
  .conversation-item.active {
    border-color: var(--el-color-primary);
    background: color-mix(in srgb, var(--el-color-primary) 10%, var(--surface-2));
  }
  .conversation-item-main { min-width: 0; display: grid; gap: 6px; }
  .conversation-item-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .conversation-item-unread {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--el-color-danger);
  }
  .conversation-item strong, .conversation-item small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .conversation-item small, .conversation-message time { color: var(--text-secondary); font-size: 12px; }
  .conversation-item-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  .conversation-timeline { display: grid; gap: 12px; max-height: 520px; overflow-y: auto; padding-right: 4px; }
  .conversation-message { width: min(88%, 680px); padding: 14px; border: 1px solid var(--border-base); border-radius: 10px; background: var(--surface-2, var(--bg-tertiary)); }
  .conversation-message.admin { justify-self: end; border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--border-base)); }
  .conversation-message header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .conversation-message h4 { margin: 10px 0 0; }
  .conversation-message p { margin: 10px 0 0; color: var(--text-regular); line-height: 1.65; white-space: pre-wrap; word-break: break-word; }

  .message-attachments { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; align-items: flex-start; }
  .conv-image-card { display: inline-flex; }
  .conv-image-thumb-btn {
    display: grid;
    gap: 4px;
    width: 112px;
    padding: 4px;
    border: 1px solid var(--border-base);
    border-radius: 6px;
    background: var(--surface-1, var(--bg-primary));
    cursor: zoom-in;
    text-align: left;
  }
  .conv-image-thumb {
    width: 102px;
    height: 76px;
    object-fit: cover;
    border-radius: 4px;
    display: block;
  }
  .conv-image-name {
    font-size: 11px;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .conv-image-loading {
    display: grid;
    gap: 2px;
    padding: 8px 10px;
    border: 1px dashed var(--border-base);
    border-radius: 6px;
    font-size: 12px;
    color: var(--text-secondary);
  }
  .conv-attachment-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border: 1px solid var(--border-base);
    border-radius: 6px;
    background: var(--surface-1, var(--bg-primary));
    color: var(--el-color-primary);
    font-size: 12px;
    text-decoration: none;
  }

  .reply-form {
    margin-top: 18px;
    padding: 18px 12px 12px;
    border-top: 1px solid var(--border-base);
    border-radius: 8px;
    transition: background-color .18s ease, outline-color .18s ease;

    &.is-dragover {
      outline: 1px dashed var(--el-color-primary);
      background: color-mix(in srgb, var(--el-color-primary) 8%, var(--surface-1));
    }
  }
  .reply-controls-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .reply-diagnostic-picker {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .reply-diagnostic-label {
    color: var(--text-secondary);
    font-size: 12px;
  }
}

@media (max-width: 760px) {
  .feedback-settings .preview-summary-grid {
    grid-template-columns: 1fr;
  }
}
</style>
