/** 属性测试用：固定种子的随机函数；失败时带上种子和输入。 */

export interface Rand {
  (): number
  /** [lo, hi) 的实数 */
  real(lo: number, hi: number): number
  /** [lo, hi] 的整数 */
  int(lo: number, hi: number): number
  bool(p?: number): boolean
  pick<T>(list: readonly T[]): T
  shuffle<T>(list: readonly T[]): T[]
}

/** mulberry32 */
export function seeded(seed: number): Rand {
  let a = seed >>> 0
  const next = (() => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }) as Rand
  next.real = (lo, hi) => lo + next() * (hi - lo)
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1))
  next.bool = (p = 0.5) => next() < p
  next.pick = (list) => list[Math.floor(next() * list.length)]
  next.shuffle = (list) => {
    const out = list.slice()
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1))
      ;[out[i], out[j]] = [out[j], out[i]]
    }
    return out
  }
  return next
}

const fail = (seed: number, input: unknown, err: unknown): Error =>
  new Error(`seed=${seed} 输入=${JSON.stringify(input)}\n${err instanceof Error ? err.message : String(err)}`)

export function forAll<T>(runs: number, gen: (r: Rand) => T, check: (input: T) => void): void {
  for (let seed = 1; seed <= runs; seed++) {
    const input = gen(seeded(seed))
    try {
      check(input)
    } catch (err) {
      throw fail(seed, input, err)
    }
  }
}

export async function forAllAsync<T>(runs: number, gen: (r: Rand) => T, check: (input: T) => Promise<void>): Promise<void> {
  for (let seed = 1; seed <= runs; seed++) {
    const input = gen(seeded(seed))
    try {
      await check(input)
    } catch (err) {
      throw fail(seed, input, err)
    }
  }
}
