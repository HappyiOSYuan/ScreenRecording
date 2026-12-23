import { createApp, type Component } from 'vue'
import { createPinia } from 'pinia'
import './styles/tokens.css'
import './styles/base.css'
import './i18n'
import App from './App.vue'
import CompositorHarness from './dev/CompositorHarness.vue'
import ExportHarness from './dev/ExportHarness.vue'
import CountdownView from './views/CountdownView.vue'
import EditorView from './views/EditorView.vue'
import HudView from './views/HudView.vue'
import PermissionsView from './views/PermissionsView.vue'
import SettingsView from './views/SettingsView.vue'
import UpdateView from './views/UpdateView.vue'

const params = new URLSearchParams(location.search)

// 开发用测试页：index.html?harness=compositor|export 时只渲染对应测试页
const harness = params.get('harness')
// 正式窗口：?view=hud|countdown|editor|permissions|settings|update
const views: Record<string, Component> = {
  hud: HudView,
  countdown: CountdownView,
  editor: EditorView,
  permissions: PermissionsView,
  settings: SettingsView,
  update: UpdateView
}
const view = params.get('view')

if (harness === 'compositor') {
  createApp(CompositorHarness).mount('#app')
} else if (harness === 'export') {
  createApp(ExportHarness).mount('#app')
} else if (view && views[view]) {
  createApp(views[view]).mount('#app')
} else {
  createApp(App).use(createPinia()).mount('#app')
}
