<script setup lang="ts">
import { t } from './i18n'
import { onMounted } from 'vue'
import { APP_NAME } from '@shared/app'
import { useAppStore } from './stores/app'

const store = useAppStore()
onMounted(() => store.load())
</script>

<template>
  <main class="app">
    <h1>{{ APP_NAME }}</h1>
    <p v-if="store.info" id="info">
      {{ t('版本 {version}', { version: store.info.version }) }}
    </p>
  </main>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100vh;
  font-family: -apple-system, BlinkMacSystemFont, sans-serif;
  color-scheme: light dark;
  background: #fff;
  color: #1d1d1f;
}
@media (prefers-color-scheme: dark) {
  .app {
    background: #1e1e1e;
    color: #f5f5f7;
  }
}
</style>
