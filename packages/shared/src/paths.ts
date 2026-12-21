export const ADMIN_BASE_PATH = '/masterdoingitfaster';
export const ADMIN_API_PREFIX = `${ADMIN_BASE_PATH}/api`;
export const ADMIN_PAGES = ['overview', 'keys', 'logs', 'settings', 'login'] as const;
export type AdminPage = (typeof ADMIN_PAGES)[number];

export function adminPagePath(page: AdminPage): string {
  return `${ADMIN_BASE_PATH}/${page}`;
}
