// 自动保存：改动后防抖 500ms 写 project.json；写入按顺序排队，不并发。
// 关闭窗口前的最后一次保存走 flushNow：直接发 IPC（消息在页面销毁前已投递给主进程，主进程会写完）。

export interface Autosave {
  /** 有改动：重置防抖计时 */
  schedule(): void
  /** 立即保存（排在已有保存之后），返回保存完成的 Promise */
  flush(): Promise<void>
  /** 页面即将关闭：有未保存改动就立刻发出保存请求，不排队、不等待 */
  flushNow(): void
  readonly dirty: boolean
  dispose(): void
}

export function createAutosave(save: () => Promise<void>, delayMs = 500): Autosave {
  let timer: ReturnType<typeof setTimeout> | undefined
  let dirty = false
  let chain: Promise<void> = Promise.resolve()

  const run = (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    if (!dirty) return chain
    dirty = false
    chain = chain.then(save).catch(() => {
      dirty = true // 失败：保留脏标记，下次改动或关闭时再试
    })
    return chain
  }

  return {
    schedule() {
      dirty = true
      clearTimeout(timer)
      timer = setTimeout(() => void run(), delayMs)
    },
    flush: run,
    flushNow() {
      clearTimeout(timer)
      timer = undefined
      if (!dirty) return
      dirty = false
      void save().catch(() => undefined)
    },
    get dirty() {
      return dirty
    },
    dispose() {
      clearTimeout(timer)
      timer = undefined
    }
  }
}
