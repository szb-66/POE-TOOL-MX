<template>
  <el-collapse v-model="expandedTopicIds" class="topic-list">
    <el-collapse-item
      v-for="topic in topics"
      :key="topic.id"
      :name="topic.id"
      class="topic-card"
    >
      <template #title>
        <span class="topic-heading">
          <strong>{{ topic.title }}</strong>
          <small>{{ topic.summary }}</small>
        </span>
      </template>
      <div :id="`topic-body-${topic.id}`" class="topic-body">
        <template v-for="(block, index) in topic.blocks" :key="`${topic.id}-${index}`">
          <p v-if="block.type === 'paragraph'">{{ block.text }}</p>
          <h4 v-else-if="block.type === 'heading'">{{ block.text }}</h4>
          <ul v-else-if="block.type === 'list'"><li v-for="item in block.items" :key="item">{{ item }}</li></ul>
          <p v-else-if="block.type === 'callout'" class="topic-callout" :class="block.tone">{{ block.text }}</p>
        </template>
      </div>
    </el-collapse-item>
  </el-collapse>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  topics: { type: Array, required: true },
  defaultExpandedId: { type: String, default: '' }
})

const expandedTopicIds = ref([])

watch(() => props.defaultExpandedId, (topicId) => {
  expandedTopicIds.value = topicId ? [topicId] : []
}, { immediate: true })
</script>

<style scoped lang="less">
.topic-list {
  display: grid;
  gap: 10px;
  border: 0;
}
.topic-card {
  overflow: hidden;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-primary);

  :deep(.el-collapse-item__header) {
    height: auto;
    min-height: 54px;
    padding: 12px 16px;
    border-bottom: 0;
    background: transparent;
    color: var(--text-primary);
    line-height: 1.4;
    &:hover { background: var(--el-fill-color-lighter); }
  }
  :deep(.el-collapse-item__wrap) {
    border-bottom: 0;
    background: transparent;
  }
  :deep(.el-collapse-item__content) {
    padding: 0;
  }
}
.topic-heading {
  display: grid;
  gap: 4px;
  padding-right: 12px;
  text-align: left;
  strong { font-size: 14px; color: var(--text-primary); }
  small { color: var(--text-secondary); font-size: 12px; font-weight: 400; }
}
.topic-body { padding: 4px 18px 18px; border-top: 1px solid var(--border-base); color: var(--text-regular); font-size: 13px; line-height: 1.75; }
.topic-body p { margin: 13px 0 0; }
.topic-body h4 { margin: 17px 0 5px; color: var(--text-primary); }
.topic-body ul { margin: 12px 0 0; padding-left: 21px; }
.topic-body li { margin-bottom: 8px; }
.topic-callout { padding: 10px 12px; border-radius: 7px; background: var(--el-fill-color-light); }
.topic-callout.warning { background: var(--el-color-warning-light-9); }
</style>
