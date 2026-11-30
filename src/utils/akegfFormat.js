export const AKEGF_FORMAT = 'akegf_v1_1';
export const AKEGF_HOME = 'https://www.akedata.wiki/?plugin=akegf&id=home';
export const AKEGF_ARCHIVE_STORAGE_LIMIT = 2 * 1024 * 1024;

export const getAkegfAccountScope = account => [account.region ?? 'cn', account.server_id ?? '1', account.uid];

export function isAkegfArchive(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.hasOwn(value, 'endfield') || /^v1\.[12]$/.test(value.info?.version ?? ''));
}
