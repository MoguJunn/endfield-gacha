export const MAINTENANCE_CONFIG_KEY = 'site_maintenance_notice';

export const MAINTENANCE_SERVICES = Object.freeze([
  { id: 'account', label: '账号注册、登录、验证、找回与绑定', labelEn: 'Registration, sign-in, verification, recovery and account linking' },
  { id: 'records', label: '云端记录读取、同步、保存及数据工作台', labelEn: 'Cloud records, sync, saving and the data workbench' },
  { id: 'imports', label: '官方记录导入、文件导入保存与导入进度查询', labelEn: 'Official imports, saving file imports and checking import progress' },
  { id: 'statistics', label: '个人分析、全服统计、排名与图鉴更新', labelEn: 'Personal analysis, community statistics, rankings and collection updates' },
  { id: 'saves', label: '模拟器及其他功能的云端存档', labelEn: 'Simulator and other cloud saves' },
  { id: 'support', label: '工单、公告读取、后台管理等在线功能', labelEn: 'Support tickets, announcements and administration' },
  { id: 'api', label: '依赖本站数据库的开放 API、机器人及关联服务', labelEn: 'Database-dependent public APIs, bots and connected services' },
]);

export const DEFAULT_MAINTENANCE_NOTICE = Object.freeze({
  enabled: false,
  showAffectedServices: true,
  allowCollapse: true,
  title: '站点维护',
  titleEn: 'Site maintenance',
  period: '',
  periodEn: '',
  message: '部分服务可能暂时无法访问，请稍后重试。',
  messageEn: 'Some services may be temporarily unavailable. Please try again later.',
  affectedServices: MAINTENANCE_SERVICES.map(service => service.id),
});

export function normalizeMaintenanceNotice(value) {
  let input = value;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { input = null; }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...DEFAULT_MAINTENANCE_NOTICE };
  const result = { ...DEFAULT_MAINTENANCE_NOTICE };
  for (const key of ['enabled', 'showAffectedServices', 'allowCollapse']) {
    if (typeof input[key] === 'boolean') result[key] = input[key];
  }
  for (const key of ['title', 'titleEn', 'period', 'periodEn', 'message', 'messageEn']) {
    if (typeof input[key] === 'string' && input[key].trim()) result[key] = input[key].trim().slice(0, key.startsWith('message') ? 3000 : 200);
  }
  if (Array.isArray(input.affectedServices)) {
    result.affectedServices = MAINTENANCE_SERVICES.map(service => service.id).filter(id => input.affectedServices.includes(id));
  }
  return result;
}
