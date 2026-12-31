<template>
  <div class="release-notes-content">
    <div v-if="hasMetaHeader" class="release-notes-meta">
      <div class="release-notes-meta__left">
        <span v-if="viewModel.version" class="release-notes-version">{{ viewModel.version }}</span>
        <span v-if="viewModel.isPrerelease" class="release-notes-beta">Beta</span>
      </div>
      <span v-if="viewModel.releaseDate" class="release-notes-date">{{ viewModel.releaseDate }}</span>
    </div>

    <p v-if="viewModel.summary.length" class="release-notes-summary">
      <InlineContent :nodes="viewModel.summary" />
    </p>

    <ul v-if="viewModel.items.length" class="release-notes-list">
      <li
        v-for="(item, itemIndex) in viewModel.items"
        :key="itemIndex"
        class="release-notes-item"
      >
        <span class="release-notes-kind" :class="`release-notes-kind--${item.kind}`">
          {{ item.kindLabel }}
        </span>
        <div class="release-notes-item__content">
          <div v-if="item.title.length && item.body.length" class="release-notes-item__line">
            <strong class="release-notes-item__title"><InlineContent :nodes="item.title" /></strong>
            <span class="release-notes-item__sep">：</span>
            <span class="release-notes-item__body"><InlineContent :nodes="item.body" /></span>
          </div>
          <div v-else-if="item.title.length" class="release-notes-item__title-only">
            <InlineContent :nodes="item.title" />
          </div>
          <div v-else-if="item.body.length" class="release-notes-item__line">
            <InlineContent :nodes="item.body" />
          </div>

          <ul v-if="item.details.length" class="release-notes-details">
            <li
              v-for="(detail, detailIndex) in item.details"
              :key="detailIndex"
              class="release-notes-detail"
            >
              <InlineContent :nodes="detail" />
            </li>
          </ul>
        </div>
      </li>
    </ul>

    <div v-if="viewModel.paragraphs.length" class="release-notes-paragraphs">
      <p v-for="(paragraph, paragraphIndex) in viewModel.paragraphs" :key="paragraphIndex">
        <InlineContent :nodes="paragraph" />
      </p>
    </div>
  </div>
</template>

<script setup>
import { computed, h } from 'vue'
import {
  buildReleaseNotesViewModel,
  parseReleaseNotesMarkdown
} from '@/utils/releaseNotesMarkdown.js'

const props = defineProps({
  source: {
    type: String,
    default: ''
  },
  version: {
    type: String,
    default: ''
  },
  releaseDate: {
    type: String,
    default: ''
  },
  isPrerelease: {
    type: Boolean,
    default: false
  }
})

const viewModel = computed(() => buildReleaseNotesViewModel(props.source, {
  version: props.version,
  releaseDate: props.releaseDate,
  isPrerelease: props.isPrerelease,
  parseMarkdown: parseReleaseNotesMarkdown
}))

const hasMetaHeader = computed(() => Boolean(viewModel.value.version || viewModel.value.releaseDate))

function renderInlineCodeSegments(text, keyPrefix) {
  const raw = String(text || '')
  if (!raw.includes('`')) return raw
  const parts = raw.split(/(`[^`\n]+`)/g).filter(Boolean)
  return parts.map((part, idx) => {
    if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
      return h('code', { key: `${keyPrefix}-c-${idx}` }, part.slice(1, -1))
    }
    return part
  })
}

const InlineContent = (inlineProps) => inlineProps.nodes.map((node, index) => {
  if (node.type === 'strong') {
    return h('strong', { key: index }, renderInlineCodeSegments(node.value, `s-${index}`))
  }
  if (node.type === 'emphasis') {
    return h('em', { key: index }, renderInlineCodeSegments(node.value, `e-${index}`))
  }
  if (node.type === 'code') return h('code', { key: index }, node.value)
  if (node.type === 'link') {
    return h('a', {
      key: index,
      href: node.href,
      target: '_blank',
      rel: 'noopener noreferrer'
    }, node.value)
  }
  return node.value
})
InlineContent.props = {
  nodes: {
    type: Array,
    default: () => []
  }
}
</script>

<style scoped lang="less">
.release-notes-content {
  min-width: 0;
  color: var(--text-regular, var(--el-text-color-regular));
  font-size: 13px;
  line-height: 1.6;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;

  .release-notes-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-bottom: 10px;
    margin-bottom: 10px;
    border-bottom: 1px solid var(--border-lighter, var(--el-border-color-lighter));
  }

  .release-notes-meta__left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .release-notes-version {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--status-radius, 4px);
    border: 1px solid color-mix(in srgb, var(--brand-color, var(--el-color-primary)) 42%, var(--border-base, var(--el-border-color)));
    background: color-mix(in srgb, var(--brand-color, var(--el-color-primary)) 12%, var(--surface-2, var(--bg-tertiary, transparent)));
    color: var(--text-primary, var(--el-text-color-primary));
    font-family: var(--font-numeric);
    font-size: 12px;
    font-weight: 650;
    line-height: 1;
    white-space: nowrap;
  }

  .release-notes-beta {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--status-radius, 4px);
    border: 1px solid color-mix(in srgb, var(--warning-color, var(--el-color-warning)) 42%, transparent);
    background: color-mix(in srgb, var(--warning-color, var(--el-color-warning)) 10%, transparent);
    color: var(--warning-color, var(--el-color-warning));
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
  }

  .release-notes-date {
    color: var(--text-secondary, var(--el-text-color-secondary));
    font-family: var(--font-numeric);
    font-size: 12px;
    white-space: nowrap;
  }

  .release-notes-summary {
    margin: 0 0 10px;
    color: var(--text-primary, var(--el-text-color-primary));
    font-weight: 500;
    line-height: 1.55;
  }

  .release-notes-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .release-notes-item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 10px;
  }

  .release-notes-kind {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 38px;
    height: 20px;
    margin-top: 1px;
    padding: 0 6px;
    border-radius: var(--status-radius, 4px);
    border: 1px solid var(--border-base, var(--el-border-color));
    background: var(--surface-2, var(--bg-tertiary, var(--el-fill-color-light)));
    color: var(--text-secondary, var(--el-text-color-secondary));
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    user-select: none;
  }

  .release-notes-kind--added {
    color: var(--success-color, var(--el-color-success));
    border-color: color-mix(in srgb, var(--success-color, var(--el-color-success)) 42%, transparent);
    background: color-mix(in srgb, var(--success-color, var(--el-color-success)) 10%, transparent);
  }

  .release-notes-kind--improved,
  .release-notes-kind--upgraded,
  .release-notes-kind--hardened {
    color: var(--info-color, var(--el-color-info));
    border-color: color-mix(in srgb, var(--info-color, var(--el-color-info)) 42%, transparent);
    background: color-mix(in srgb, var(--info-color, var(--el-color-info)) 10%, transparent);
  }

  .release-notes-kind--fixed {
    color: var(--warning-color, var(--el-color-warning));
    border-color: color-mix(in srgb, var(--warning-color, var(--el-color-warning)) 42%, transparent);
    background: color-mix(in srgb, var(--warning-color, var(--el-color-warning)) 10%, transparent);
  }

  .release-notes-item__content {
    min-width: 0;
  }

  .release-notes-item__title-only {
    color: var(--text-primary, var(--el-text-color-primary));
    font-weight: 600;
    line-height: 1.5;
  }

  .release-notes-item__title {
    color: var(--text-primary, var(--el-text-color-primary));
    font-weight: 600;
  }

  .release-notes-item__sep {
    color: var(--text-secondary, var(--el-text-color-secondary));
  }

  .release-notes-details {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .release-notes-detail {
    position: relative;
    padding-left: 11px;
    color: var(--text-regular, var(--el-text-color-regular));
    line-height: 1.55;

    &::before {
      content: '·';
      position: absolute;
      left: 0;
      top: 0;
      color: var(--text-secondary, var(--el-text-color-secondary));
      font-weight: 700;
    }
  }

  .release-notes-paragraphs {
    margin-top: 10px;

    &:first-child {
      margin-top: 0;
    }

    p {
      margin: 0;
      white-space: pre-wrap;
    }

    p + p {
      margin-top: 6px;
    }
  }

  strong {
    color: var(--text-primary, var(--el-text-color-primary));
  }

  code {
    padding: 1px 5px;
    border: 1px solid var(--border-base, var(--el-border-color));
    border-radius: 4px;
    background: var(--bg-tertiary, var(--el-fill-color-light));
    color: var(--text-primary, var(--el-text-color-primary));
    font-family: var(--font-numeric);
    font-size: 0.9em;
  }

  a {
    color: var(--brand-color, var(--el-color-primary));
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }
}
</style>
