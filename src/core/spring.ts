/** 弹簧参数。临界阻尼时 damping = 2 * sqrt(stiffness)。 */
export interface SpringParams {
  stiffness: number
  damping: number
}

export interface SpringState {
  x: number
  v: number
}

/** 临界阻尼弹簧：给定刚度，阻尼取 2*sqrt(k)。 */
export function criticallyDamped(stiffness: number): SpringParams {
  return { stiffness, damping: 2 * Math.sqrt(stiffness) }
}

/**
 * 固定步长半隐式欧拉：先更新速度，再用新速度更新位置。
 * 就地修改 state 并返回它。dt 必须是固定值，结果才可复现。
 */
export function stepSpring(
  state: SpringState,
  target: number,
  params: SpringParams,
  dt: number
): SpringState {
  const a = params.stiffness * (target - state.x) - params.damping * state.v
  state.v += a * dt
  state.x += state.v * dt
  return state
}
