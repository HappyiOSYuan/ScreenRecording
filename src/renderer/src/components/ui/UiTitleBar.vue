<script setup lang="ts">
// 自画的标题栏（38px）：左右各留 76px 给系统的窗口按钮，整条可拖动。
defineProps<{ title: string }>()
</script>

<template>
  <header class="titlebar">
    <span class="title">{{ title }}</span>
  </header>
</template>

<style scoped>
.titlebar {
  height: 38px;
  flex-shrink: 0;
  display: grid;
  grid-template-columns: 76px 1fr 76px;
  align-items: center;
  padding: 0 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-default);
  -webkit-app-region: drag;
}
.title {
  grid-column: 2;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
