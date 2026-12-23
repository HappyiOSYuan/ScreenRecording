const table: Record<string, string> = {
  权限引导: 'Permissions',
  开启系统权限: 'Allow system permissions',
  '权限仅用于本地录制画面、记录点击生成缩放和录制人声。': 'Used only on this computer: screen capture, click zooms and voice.',
  屏幕录制: 'Screen Recording',
  必需: 'Required',
  '用于捕获整个屏幕或选定窗口的画面内容。': 'Captures the screen or the window you pick.',
  辅助功能: 'Accessibility',
  自动缩放: 'Auto zoom',
  '用于记录点击位置，生成操作处的自动缩放与点击涟漪。': 'Records clicks for auto zoom and ripples.',
  '如果系统设置里已经打开，请先删除 ScreenRecording，再重新添加。':
    'If it is already on in System Settings, remove ScreenRecording from the list and add it again.',
  可选: 'Optional',
  '用于在录屏时同步录制麦克风声音。': 'Records your voice along with the screen.',
  已开启: 'Allowed',
  未开启: 'Not allowed',
  打开系统设置: 'Open Settings',
  '需先开启「屏幕录制」权限': 'Allow Screen Recording first',
  未开启辅助功能时将不自动生成缩放: 'No auto zoom without Accessibility'
}
export default table
