import {
  FILE_IMPORT_MAX_PARTS,
  FILE_IMPORT_MAX_ROWS,
  FILE_IMPORT_MAX_SUPPLEMENTS,
  FILE_IMPORT_PART_BYTES,
} from '../../shared/fileImportJob.js';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const columns =
  'upload_id,state,part_count,total,supplements,inserted,existing,conflicts,retries,error_code,created_at,updated_at';

export async function handleFileImportJobs({ db, userId, method, body, url, res }) {
  const fail = (status, code, error) => res.status(status).json({ success: false, code, error });
  res.setHeader('Cache-Control', 'private, no-store');
  if (!db) return fail(503, 'file_import_unavailable', '后台导入暂不可用');
  const owner = method === 'GET' ? url.searchParams.get('expectedOwnerId') : body?.expectedOwnerId;
  if (owner !== userId) return fail(409, 'import_owner_changed', '账号已切换，请重新打开导入预览');
  const id = method === 'GET' ? url.searchParams.get('uploadId') : body?.uploadId;
  if ((method !== 'GET' || id !== null) && (typeof id !== 'string' || !uuid.test(id))) {
    return fail(400, 'invalid_upload_id', '导入任务编号无效');
  }
  if (method === 'GET') {
    let query = db.from('file_import_jobs').select(columns).eq('user_id', userId);
    if (id) query = query.eq('upload_id', id);
    const { data, error } = await query.order('updated_at', { ascending: false }).limit(id ? 1 : 10);
    if (error) throw error;
    return res.status(200).json({ success: true, jobs: data });
  }
  if (method !== 'POST') return fail(405, 'method_not_allowed', '不支持的操作');
  if (body.action === 'cancelUpload') {
    const { error } = await db.rpc('cancel_file_upload', { p_user_id: userId, p_upload_id: id });
    if (error) throw error;
    return res.status(200).json({ success: true });
  }
  const { part, count, total, supplements, payload } = body;
  if (
    body.action !== 'stage' ||
    ![part, count, total, supplements].every(Number.isSafeInteger) ||
    part < 0 ||
    part >= count ||
    count > FILE_IMPORT_MAX_PARTS ||
    total < 0 ||
    total > FILE_IMPORT_MAX_ROWS ||
    supplements < 0 ||
    supplements > FILE_IMPORT_MAX_SUPPLEMENTS ||
    (!total && !supplements) ||
    typeof payload !== 'string' ||
    !payload ||
    Buffer.byteLength(payload) > FILE_IMPORT_PART_BYTES
  ) {
    return fail(400, 'invalid_upload_part', '导入分片大小或数量无效');
  }
  const { data: state, error } = await db.rpc('stage_file_import_part', {
    p_user_id: userId,
    p_upload_id: id,
    p_part: part,
    p_count: count,
    p_total: total,
    p_supplements: supplements,
    p_payload: payload,
  });
  if (error?.code === '23505') return fail(409, 'import_in_progress', '有其他导入尚未完成，请先查看工作台中的任务');
  if (error?.code === 'PT409') return fail(409, 'file_import_batch_changed', '导入已结束或内容已变化，请重新选择文件');
  if (error?.code === 'P0003') return fail(429, 'import_quota', '导入过于频繁，请稍后再试');
  if (error?.code === '23514') return fail(413, 'import_too_large', '导入数据过大，请按账号拆分文件');
  if (error) throw error;
  return res.status(202).json({ success: true, state });
}
