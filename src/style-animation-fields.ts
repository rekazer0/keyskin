export const STYLE_ANIM_FIELDS = ["PRESS_ANIM", "RELEASE_ANIM", "SHOW_ANIM", "HIDE_ANIM", "FIRST_PRESS_PANEL_ANIM"] as const

export const isStyleAnimationField = (key: string): boolean =>
  STYLE_ANIM_FIELDS.some(field => field === key) || /^(?:HOLD_ANIM|EVENT\d+)$/.test(key)
