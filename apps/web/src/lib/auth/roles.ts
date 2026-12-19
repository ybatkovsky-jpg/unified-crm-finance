/**
 * Матрица ролей и прав (PRODUCT-SPEC п.1).
 * Единый источник правды: middleware (section-RBAC), UI (видимость меню), seed.
 * Пользователь может иметь НЕСКОЛЬКО ролей — права = объединение (union).
 */

export type RoleCode =
  | 'admin'
  | 'director'
  | 'manager_designer'
  | 'technologist'
  | 'supply'
  | 'installer'
  | 'accountant'
  | 'storekeeper';

export type Section =
  | 'crm'
  | 'projects'
  | 'tasks'
  | 'procurement'
  | 'finance'
  | 'accounting'
  | 'analytics'
  | 'settings'
  | 'org'
  | 'learning';

export interface RoleSpec {
  label: string;
  sections: Section[];
  viewAllProjects: boolean;
}

export const ROLE_MATRIX: Record<RoleCode, RoleSpec> = {
  admin: {
    label: 'Админ',
    sections: ['crm', 'projects', 'tasks', 'org', 'procurement', 'finance', 'accounting', 'analytics', 'settings', 'learning'],
    viewAllProjects: true,
  },
  director: {
    label: 'Директор',
    sections: ['crm', 'projects', 'tasks', 'org', 'procurement', 'finance', 'accounting', 'analytics', 'settings', 'learning'],
    viewAllProjects: true,
  },
  manager_designer: {
    label: 'Менеджер-дизайнер',
    sections: ['crm', 'projects', 'tasks', 'org', 'procurement', 'finance', 'analytics', 'learning'],
    viewAllProjects: false,
  },
  technologist: {
    label: 'Технолог',
    sections: ['projects', 'tasks', 'org', 'procurement', 'analytics', 'learning'],
    viewAllProjects: true,
  },
  supply: {
    label: 'Снабженец',
    sections: ['projects', 'tasks', 'org', 'procurement', 'finance', 'analytics', 'learning'],
    viewAllProjects: true,
  },
  installer: {
    label: 'Монтажник',
    sections: ['projects', 'tasks', 'org', 'analytics', 'learning'],
    viewAllProjects: false,
  },
  accountant: {
    label: 'Бухгалтер',
    sections: ['finance', 'accounting', 'analytics', 'procurement', 'tasks', 'org', 'learning'],
    viewAllProjects: true,
  },
  storekeeper: {
    label: 'Кладовщик',
    sections: ['procurement', 'tasks', 'org', 'learning'],
    viewAllProjects: false,
  },
};

export const ALL_ROLES = Object.keys(ROLE_MATRIX) as RoleCode[];

export function isRoleCode(code: string): code is RoleCode {
  return Object.prototype.hasOwnProperty.call(ROLE_MATRIX,code);
}

/** Список ролей → объединение доступных разделов. */
export function effectiveSections(roleCodes: RoleCode[]): Section[] {
  const set = new Set<Section>();
  for (const code of roleCodes) {
    for (const s of ROLE_MATRIX[code].sections) set.add(s);
  }
  return [...set];
}

/** Видит ВСЕ проекты, если хотя бы одна роль это разрешает. */
export function canViewAllProjects(roleCodes: RoleCode[]): boolean {
  return roleCodes.some((c) => ROLE_MATRIX[c]?.viewAllProjects);
}

export function canManageProduction(roleCodes: readonly string[], isProjectManager: boolean): boolean {
  return roleCodes.includes('admin') || roleCodes.includes('director') ||
    roleCodes.includes('supply') || (isProjectManager && roleCodes.includes('manager_designer'));
}

export function canWriteBom(roleCodes: RoleCode[], isProjectManager: boolean): boolean {
  return hasSection(roleCodes, 'projects') &&
    (roleCodes.includes('technologist') || canManageProduction(roleCodes, isProjectManager));
}

/** Есть ли доступ к разделу по любому из ролей. */
export function hasSection(roleCodes: RoleCode[], section: Section): boolean {
  return roleCodes.some((c) => ROLE_MATRIX[c]?.sections.includes(section));
}

/** Exact designer bonus read policy, shared between API and UI.
 * Finance section is mandatory; non-finance officers may read their own order only.
 */
export function canReadDesignerBonus(roleCodes: RoleCode[], isProjectManager: boolean): boolean {
  return hasSection(roleCodes, 'finance') &&
    (isProjectManager || roleCodes.some(role => role === 'admin' || role === 'director' || role === 'accountant'));
}

/** Маппинг пути → раздел (для middleware RBAC). */
export function pathToSection(pathname: string): Section | null {
  if (
    pathname.startsWith('/crm') ||
    pathname.startsWith('/deals') ||
    pathname.startsWith('/contacts') ||
    pathname.startsWith('/contracts')
  ) {
    return 'crm';
  }
  if (pathname === '/learning' || pathname.startsWith('/learning/')) return 'learning';
  if (pathname.startsWith('/projects')) return 'projects';
  if (pathname.startsWith('/tasks')) return 'tasks';
  if (pathname.startsWith('/org')) return 'org';
  if (pathname.startsWith('/procurement')) return 'procurement';
  if (pathname.startsWith('/finance')) return 'finance';
  if (pathname.startsWith('/accounting')) return 'accounting';
  if (pathname.startsWith('/analytics')) return 'analytics';
  if (pathname.startsWith('/settings')) return 'settings';
  return null;
}
