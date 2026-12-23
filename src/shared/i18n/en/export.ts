const table: Record<string, string> = {
  导出视频: 'Export video',
  正在导出: 'Exporting',
  导出规格: 'Export size',
  原始分辨率: 'Original resolution',
  开始导出: 'Start export',
  '{done} / {total} 帧': '{done} / {total} frames',
  '已用 {time}': 'Elapsed {time}',
  '正在导出，请先取消导出再关闭窗口。': 'Export in progress. Cancel it before closing the window.',
  导出完成: 'Export complete',
  输出尺寸: 'Output size',
  完成: 'Done',
  '在 Finder 中显示': 'Show in Finder',
  在资源管理器中显示: 'Show in File Explorer',
  导出失败: 'Export failed',
  '导出失败：磁盘空间不足': 'Export failed: not enough disk space',
  '导出失败：{reason}': 'Export failed: {reason}',
  导出已取消: 'Export canceled',
  录制文件里没有视频轨: 'The recording has no video track',
  '此电脑无法解码录制文件的视频（缺少 H.264 解码器）': 'This computer can’t decode the recording (no H.264 decoder)',
  '此电脑不支持 H.264 视频编码（没有可用的硬件或软件编码器），无法导出':
    'This computer can’t encode H.264 video (no hardware or software encoder), so it can’t export',
  '此环境不支持 AAC 编码': 'AAC encoding isn’t supported here',
  取不到源画面: 'Couldn’t read the source frame',
  'export: 未知的输出 id {id}': 'export: unknown output id {id}',
  'export: 输出路径必须是 .mp4 绝对路径': 'export: the output path must be an absolute .mp4 path',
  'export: 输出路径不是用户选定的位置': 'export: the output path isn’t the location you chose'
}
export default table
