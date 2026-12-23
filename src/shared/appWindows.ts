// 设置窗口与更新小窗：主进程与页面共用的类型。
export type AppWindowView = 'settings' | 'update'

/** 现在不能重启安装的原因：正在录制（含倒计时）或导出 */
export type UpdateBusy = 'recording' | 'exporting' | null
