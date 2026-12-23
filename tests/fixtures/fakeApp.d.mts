export function makeFakeApp(
  dir: string,
  options: { version: string; bundleId: string; name?: string; identity?: string; requirement?: string }
): string
export function makeFeed(feedDir: string, app: string, options: { version: string; arch: string; badSha?: boolean }): void
