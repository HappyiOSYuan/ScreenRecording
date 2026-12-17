# ScreenRecording — lead-coder-designer 配置（SOP: ~/Desktop/agent-sop/lead-coder-designer）
CODER_ADAPTER="claude"
CODER_MODEL="claude-sonnet-5-5"     # 用户 2026-12-17：与 OpenSvn 相同分工，Sonnet 写代码
CODER_FALLBACK=""
CODER_TIMEOUT_MIN=40

DESIGNER_ADAPTER="agy"
DESIGNER_MODEL="gemini-4-neon-high" # agy 只用 Neon；额度用完停下问用户
DESIGNER_FALLBACK=""
DESIGNER_TIMEOUT_MIN=30
DESIGN_DIR="DesignMockups"

LEAD_BACKUP_CLI="agy"
LEAD_BACKUP_MODEL="gemini-4-neon-high"

SOP_HOME="${SOP_HOME:-${HOME}/.cache/lead-coder-designer}"
DESIGNER_PREAMBLE="重要：只用读文件 / 写文件 / 列目录工具，绝对不要调用任何 shell 命令（包括 ls、cat、find、grep），否则会被拒绝导致任务失败。你是 AGENTS.md 里的设计角色：只做设计。只读写当前目录（及附加目录）里的文件；不改工程代码。"
CODER_PREAMBLE="你是 AGENTS.md 里的编码角色：先读项目根 AGENTS.md，按任务书改代码，只改任务范围内的文件，按收尾清单自检后用简短报告结束，报告第一行写状态：完成 / 部分完成 / 受阻。任务书和代码对不上就停下报「受阻」，写清卡在哪、缺什么，不要自己发挥。不要提交版本库。"
