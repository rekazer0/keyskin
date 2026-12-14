/**
 * Xunfei theme style types (used by `src/xunfei/xunfei-preview.ts`).
 */

/** Hierarchical color definition: normal, pressed, disabled, fallback. */
export interface ColorDefinition {
  normal?: string
  pressed?: string
  disabled?: string
  fallback?: string
}

/** Typography configuration: font family, size, weight, tracking, lineHeight. */
export interface FontDefinition {
  family: string
  size: number
  weight?: number
  tracking?: number
  lineHeight?: number
}

/** 9-patch image slice definition: source rectangle within an atlas plus optional stretch region. */
interface ImageSlice {
  id: string
  sourceFile: string
  sourceRect: [x: number, y: number, width: number, height: number]
  innerRect?: [left: number, top: number, right: number, bottom: number]
  fallbackColor?: string
  metadata?: Record<string, unknown>
}

/** Complete style definition for one semantic component state. */
export interface StyleDefinition {
  id: number | string
  type: "normal" | "text" | "image" | "border"
  label?: string
  colors?: ColorDefinition
  font?: FontDefinition
  background?: ImageSlice
  border?: { color?: string; width?: number }
  shadow?: { color?: string; offsetX?: number; offsetY?: number; blur?: number }
  parentId?: number | string
  metadata?: Record<string, unknown>
}
