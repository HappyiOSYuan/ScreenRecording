import { defineStore } from 'pinia'
import type { AppInfo } from '@shared/ipc'

export const useAppStore = defineStore('app', {
  state: () => ({ info: null as AppInfo | null }),
  actions: {
    async load(): Promise<void> {
      this.info = await window.api.getAppInfo()
    }
  }
})
