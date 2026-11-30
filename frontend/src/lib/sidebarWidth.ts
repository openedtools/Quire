/** The sidebar's width (plan PS2): 12rem to 30rem, 16rem by default, 4rem when collapsed. */
import { BRAND } from '@/lib/brand.generated';

export const SIDEBAR_MIN = 192;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 256;
export const SIDEBAR_COLLAPSED = 64;
export const SIDEBAR_WIDTH_KEY = `${BRAND.slug}.sidebarWidth`;

/** Within 192 to 480 px, and never more than half the window when its width is known. */
export function clampSidebarWidth(px: number, viewport?: number): number {
  const max = viewport ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(viewport / 2))) : SIDEBAR_MAX;
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN, px)));
}

export function parseStoredSidebarWidth(raw: string | null): number {
  const n = raw == null ? NaN : Number(raw);
  return Number.isFinite(n) ? clampSidebarWidth(n) : SIDEBAR_DEFAULT;
}

/** The width everything beside the sidebar lines up with, as the CSS variable `--sidebar-width`. */
export function sidebarCssWidth(collapsed: boolean, width: number): string {
  return `${collapsed ? SIDEBAR_COLLAPSED : width}px`;
}
